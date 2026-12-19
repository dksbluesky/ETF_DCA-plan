'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function unusedPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForJson(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response.json();
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw lastError || new Error(`Timed out waiting for ${url}`);
}

function contentType(filePath) {
  return ({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json'
  })[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function startStaticServer(rootDirectory) {
  const root = path.resolve(rootDirectory);
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const requested = path.resolve(root, relative);
    if (requested !== root && !requested.startsWith(`${root}${path.sep}`)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    fs.readFile(requested, (error, contents) => {
      if (error) {
        response.writeHead(error.code === 'ENOENT' ? 404 : 500).end(error.message);
        return;
      }
      response.writeHead(200, { 'Content-Type': contentType(requested), 'Cache-Control': 'no-store' });
      response.end(contents);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function connectCdp(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  let nextId = 1;
  socket.onmessage = event => {
    const message = JSON.parse(String(event.data));
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result || {});
  };
  const ready = new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('Chrome DevTools WebSocket connection failed.'));
  });
  return {
    ready,
    close() { socket.close(); },
    async send(method, params = {}) {
      await ready;
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
  };
}

async function main() {
  const rules = fs.readFileSync(path.join(__dirname, 'AGENTS.md'), 'utf8');
  for (const phrase of ['git diff', 'index.html', 'test suite', 'browser console', 'screens', 'portfolio-data.json', 'Active Zone', 'commit', 'push'])
    assert.ok(rules.includes(phrase), `AGENTS.md missing ${phrase}`);
  const browserPath = CHROME_CANDIDATES.find(candidate => fs.existsSync(candidate));
  assert.ok(browserPath, 'Chrome or Edge is required for browser acceptance testing.');

  const outputDirectory = path.resolve(process.env.ACCEPTANCE_OUTPUT || path.join(os.tmpdir(), 'ETF_DCA-plan-ui-acceptance'));
  fs.mkdirSync(outputDirectory, { recursive: true });
  const browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'etf-dca-acceptance-'));
  const server = await startStaticServer(__dirname);
  const serverPort = server.address().port;
  const debugPort = await unusedPort();
  const browser = childProcess.spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--disable-background-networking',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${browserProfile}`,
    'about:blank'
  ], { stdio: 'ignore', windowsHide: true });

  let cdp;
  try {
    await waitForJson(`http://127.0.0.1:${debugPort}/json/version`);
    const target = await fetch(
      `http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent('about:blank')}`,
      { method: 'PUT' }
    ).then(response => response.json());
    cdp = connectCdp(target.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `{
        window.__uiErrors = [];
        window.addEventListener('error', event => window.__uiErrors.push(event.message));
        const nativeError = console.error.bind(console);
        console.error = (...args) => { window.__uiErrors.push(args.map(String).join(' ')); nativeError(...args); };
        const nativeFetch = window.fetch.bind(window);
        window.fetch = (input, init) => String(input).startsWith('https://api.github.com/')
          ? Promise.resolve(new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } }))
          : nativeFetch(input, init);
      }`
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${serverPort}/` });

    const evaluate = async expression => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result?.value;
    };
    const screenshot = async name => {
      const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      const filePath = path.join(outputDirectory, name);
      fs.writeFileSync(filePath, Buffer.from(result.data, 'base64'));
      return filePath;
    };

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await evaluate("document.readyState === 'complete' && typeof openModal === 'function'")) break;
      await delay(100);
    }
    assert.equal(await evaluate("document.readyState === 'complete' && typeof openModal === 'function'"), true, 'production page did not finish loading');

    const ui = await evaluate(`(() => {
      toast = () => {};
      document.getElementById('toast').classList.remove('show');
      S.data = { dca: [
        { id: 'held', ticker: '006208', name: '測試 ETF', type: 'ETF', currentPrice: 191.40,
          entries: [{ id: 'buy', date: '2026-12-01', type: 'buy', shares: 1000, amount: 195731 }],
          dividends: [], watchCriteria: { zoneMode: 'manual', manualZoneLow: 190, manualZoneHigh: 194 } },
        { id: 'sold', ticker: 'SOLD', currentPrice: 10, entries: [], dividends: [] }
      ], direct: [], lastUpdated: null };
      renderAll();
      const dashboard = document.getElementById('dashboard-positions');
      const cards = [...dashboard.querySelectorAll('[data-position-ticker]')].map(e => e.dataset.positionTicker);
      dashboard.querySelector('[data-position-ticker]').click();
      const cardOpenedModal = document.getElementById('chart-overlay').classList.contains('open');
      closeChartModal();
      const charts = ['chart-alloc', 'chart-pnl', 'chart-line', 'chart-div'].every(id => !!document.getElementById(id));
      switchTab('monitor');
      const monitorActive = document.getElementById('tab-monitor').classList.contains('active') &&
        document.querySelector('[data-tab="monitor"]').classList.contains('active');
      const monitorCards = document.querySelectorAll('#monitor-positions .monitor-row').length;
      const zero = Number(breakEvenPrice(191.40, -4331, 1000).toFixed(2));
      const respectsZoneAuthority = positionManualZone({ watchCriteria: {
        activeZoneSource: 'automatic_context', zoneMode: 'manual', manualZoneLow: 190, manualZoneHigh: 194
      } }) === null;
      const aggressiveZone = positionActiveMonitorZone({ watchCriteria: {
        activeZoneSource: 'aggressive_override', zoneMode: 'aggressive_override', zoneLow: 34.47, zoneHigh: 34.75
      } });
      switchTab('dashboard');
      return { tabs: document.querySelectorAll('.tab-btn').length, cards, cardOpenedModal, charts, monitorActive,
        monitorCards, timerStopped: monitorTimer === null, zero, respectsZoneAuthority, aggressiveZone };
    })()`);
    assert.equal(ui.tabs, 5);
    assert.deepEqual(ui.cards, ['006208']);
    assert.equal(ui.cardOpenedModal, true);
    assert.equal(ui.charts, true);
    assert.equal(ui.monitorActive, true);
    assert.equal(ui.monitorCards, 1);
    assert.equal(ui.timerStopped, true);
    assert.equal(ui.zero, 195.73);
    assert.equal(ui.respectsZoneAuthority, true);
    assert.deepEqual(ui.aggressiveZone, { low: 34.47, high: 34.75 });
    console.log('PASS Dashboard charts, held positions, five tabs, Monitor timer, and break-even calculation.');

    const live = await evaluate(`(async () => {
      localStorage.setItem('fugle_key', 'ui-test-only');
      const nativeFetch = window.fetch;
      window.fetch = (input, init) => {
        const url = String(input);
        if (url.includes('api.fugle.tw') && url.includes('/historical/candles/')) {
          const data = Array.from({ length: 65 }, (_, i) => {
            const date = new Date(Date.now() - (64 - i) * 86400000).toISOString().slice(0, 10);
            return { date, open: 191, high: 196, low: 189, close: 191.4 + i / 100, volume: 100000 };
          });
          return Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 }));
        }
        if (url.includes('api.fugle.tw') && url.includes('/intraday/candles/')) {
          const base = url.includes('/00878') ? 26.79 : url.includes('/2330') ? 2000 : 191.4;
          const step = base > 500 ? 5 : base > 100 ? 0.35 : 0.08;
          const data = Array.from({ length: 18 }, (_, i) => {
            const o = base + ((i % 4) - 1.5) * step;
            const c = i === 17 ? base : o + (i % 2 === 0 ? step * 0.8 : -step * 0.6);
            return {
              date: '2026-12-18T' + String(9 + Math.floor((i * 5) / 60)).padStart(2, '0') + ':' + String((i * 5) % 60).padStart(2, '0') + ':00.000+08:00',
              open: o, high: Math.max(o, c) + step * 0.6, low: Math.min(o, c) - step * 0.5, close: c, volume: 120
            };
          });
          return Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 }));
        }
        if (url.includes('api.fugle.tw') && url.includes('/intraday/quote/')) {
          const price = url.endsWith('/00878') ? 26.79 : url.endsWith('/2330') ? 2000 : 191.4;
          return Promise.resolve(new Response(JSON.stringify({ lastPrice: price, referencePrice: url.endsWith('/006208') ? 190.4 : price,
            total: { tradeVolume: 1234 } }), { status: 200 }));
        }
        return nativeFetch(input, init);
      };
      switchTab('monitor');
      await loadMonitorSparks();
      while (monitorRefreshing) await new Promise(resolve => setTimeout(resolve, 10));
      await refreshAllPrices();
      const state = { spark: !!document.querySelector('#monitor-positions svg'),
        updated: document.getElementById('monitor-updated').textContent.includes('最後更新'),
        timer: monitorTimer !== null, dayUp: !!document.querySelector('#monitor-positions .day-up'),
        zoneBar: !!document.querySelector('#monitor-positions .zone-marker'),
        volume: document.getElementById('monitor-positions').textContent.includes('1,234 張'),
        basis: document.getElementById('monitor-defense').textContent.includes('整體防線 Overall Defense') &&
          document.getElementById('monitor-defense').textContent.includes('其他持股固定於目前價格 · 未扣費用') };
      const livePrice = S.data.dca[0].currentPrice;
      const originalQuote = fetchLivePrice;
      fetchLivePrice = async () => { throw new Error('offline'); };
      await refreshAllPrices();
      state.staleRetained = monitorStale.has('006208') && S.data.dca[0].currentPrice === livePrice;
      fetchLivePrice = originalQuote;
      await refreshAllPrices();
      switchTab('dashboard');
      state.stopped = monitorTimer === null;
      state.sameDefense = document.getElementById('dashboard-defense').textContent ===
        document.getElementById('monitor-defense').textContent;
      return state;
    })()`);
    assert.deepEqual(live, { spark: true, updated: true, timer: true, dayUp: true,
      zoneBar: true, volume: true, basis: true, staleRetained: true, stopped: true, sameDefense: true });
    console.log('PASS Mocked Fugle refresh, real-series rendering path, last update, Taiwan day color, and timer cleanup.');

    await evaluate(`(async () => {
      const real = await fetch('portfolio-data.json', { cache: 'no-store' }).then(r => r.json());
      S.data = real;
      renderAll();
      await loadMonitorSparks();
    })()`);
    for (const width of [390, 834, 1440]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
      await delay(350);
      const dash = await evaluate(`(() => {
        const kpiCols = new Set([...document.querySelectorAll('#kpi-row .kpi')].map(el => Math.round(el.getBoundingClientRect().left))).size;
        const posCols = new Set([...document.querySelectorAll('#dashboard-positions .position-card')].map(el => Math.round(el.getBoundingClientRect().left))).size;
        const chartCols = new Set([...document.querySelectorAll('#tab-dashboard .grid-2 .card')].map(el => Math.round(el.getBoundingClientRect().left))).size;
        return { scroll: document.documentElement.scrollWidth > innerWidth,
          charts: ['chart-alloc','chart-pnl','chart-line','chart-div'].every(id => !!document.getElementById(id)),
          kpiCols, posCols, chartCols };
      })()`);
      assert.equal(dash.scroll, false);
      assert.equal(dash.charts, true);
      if (width === 1440) {
        assert.equal(dash.kpiCols, 4);
        assert.equal(dash.posCols, 3);
        assert.equal(dash.chartCols, 2);
      } else if (width === 834) {
        assert.ok(dash.kpiCols >= 3);
        assert.equal(dash.posCols, 2);
        assert.equal(dash.chartCols, 2);
      } else {
        assert.equal(dash.kpiCols, 2);
        assert.equal(dash.posCols, 1);
        assert.equal(dash.chartCols, 1);
      }
      console.log(`SCREENSHOT ${await screenshot(`dashboard-${width}.png`)}`);
      await evaluate("switchTab('monitor')");
      await delay(50);
      const mon = await evaluate(`(() => ({
        scroll: document.documentElement.scrollWidth > innerWidth,
        monCols: new Set([...document.querySelectorAll('#monitor-positions .monitor-row')].map(el => Math.round(el.getBoundingClientRect().left))).size,
        monText: document.getElementById('monitor-positions').textContent,
        candleRects: document.querySelectorAll('#monitor-positions .monitor-5m-plot rect').length,
        cardsWith5M: document.querySelectorAll('#monitor-positions .monitor-5m-badge').length
      }))()`);
      assert.equal(mon.scroll, false);
      assert.equal(mon.monCols, width === 1440 ? 3 : width === 834 ? 2 : 1);
      assert.equal(mon.cardsWith5M, 3);
      assert.ok(mon.candleRects >= 30, 'Monitor cards must render 5M OHLC candlesticks');
      assert.match(mon.monText, /5M/);
      assert.match(mon.monText, /H \d/);
      assert.match(mon.monText, /L \d/);
      assert.equal(mon.monText.includes('Suggested'), false, 'Monitor cards must not show Suggested');
      assert.equal(mon.monText.includes('Floor'), false, 'Monitor cards must not show Floor');
      assert.match(mon.monText, /EFFECTIVE STOP · AUTO TRAIL/);
      assert.match(mon.monText, /EFFECTIVE STOP · AUTO TRAIL · PROVISIONAL/);
      assert.match(mon.monText, /High NT\$199\.85 · 5%/);
      assert.match(mon.monText, /Bias Trail (3\.0% \(reference\)|N\/A \(insufficient data\))/);
      console.log(`SCREENSHOT ${await screenshot(`monitor-${width}.png`)}`);
      if (width === 1440) {
        await evaluate("switchTab('direct')");
        await delay(50);
        const directText = await evaluate("document.getElementById('tab-direct').textContent");
        assert.match(directText, /Bias Trail 3\.0% \(reference\)/);
        assert.equal(directText.includes('Bias Trail N/A'), false);
        console.log(`SCREENSHOT ${await screenshot('direct-1440.png')}`);
      }
      await evaluate("switchTab('dashboard')");
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    await evaluate("openChartModal('006208', '測試 ETF')");
    await delay(1200);
    const expectedBreakEven = await evaluate(`(async () => {
      const { quotes } = await _chartContextPromise;
      const positions = [...S.data.dca.map(pos => ({ pos, calc: dcaCalc })),
        ...S.data.direct.map(pos => ({ pos, calc: directCalc }))];
      const shares = positions.filter(({ pos }) => pos.ticker === '006208')
        .reduce((sum, { pos, calc }) => sum + calc(pos).totalShares, 0);
      const totalReturn = positions.reduce((sum, { pos, calc }) =>
        sum + calc({ ...pos, currentPrice: quotes[pos.ticker]?.price ?? pos.currentPrice }).totalReturn, 0);
      return breakEvenPrice(quotes['006208'].price, totalReturn, shares).toFixed(2);
    })()`);
    const modal = await evaluate(`(() => {
      const band = document.querySelector('#chart-container .chart-zone-band');
      const rect = band?.getBoundingClientRect();
      const tags = [...document.querySelectorAll('#chart-container .chart-price-tag')];
      const tagRects = tags.map(el => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
      const noOverlap = tagRects.every((r, i) => i === 0 || r.top >= tagRects[i - 1].bottom - 1);
      const tagText = tags.map(el => el.textContent).join(' | ');
      return { open: document.getElementById('chart-overlay').classList.contains('open'),
        pocHidden: document.getElementById('jay-poc-panel').style.display === 'none',
        lineCount: _chartDecisionLines.length + _chartPocLines.length,
        levels: document.getElementById('chart-levels').textContent,
        bandVisible: !!band && band.style.display === 'block' && rect.width > 0 && rect.height > 2,
        tagCount: tags.length, noOverlap, tagText,
        indicatorsHidden: _chartLayers?.indicators.every(series => series.options().visible === false),
        signalsHidden: _chartLayers?.resetLayer.style.display === 'none',
        errors: window.__uiErrors };
    })()`);
    assert.equal(modal.open, true);
    assert.equal(modal.pocHidden, true);
    assert.equal(modal.lineCount, 3);
    assert.match(modal.levels, /189\.80.*193\.15/);
    assert.ok(modal.levels.includes(`NT$${expectedBreakEven}`));
    assert.equal(modal.bandVisible, true);
    assert.equal(modal.tagCount, 4);
    assert.equal(modal.noOverlap, true);
    assert.match(modal.tagText, /Zone高 193\.15/);
    assert.match(modal.tagText, /Zone低 189\.80/);
    assert.ok(modal.tagText.includes(`歸零 ${expectedBreakEven}`));
    assert.match(modal.tagText, /現價 /);
    assert.equal(modal.indicatorsHidden, true);
    assert.equal(modal.signalsHidden, true);
    assert.deepEqual(modal.errors, []);
    console.log(`SCREENSHOT ${await screenshot('modal-006208-390.png')}`);
    const pocOpen = await evaluate(`(() => {
      toggleChartPoc();
      return new Promise(resolve => requestAnimationFrame(() => {
        const band = document.querySelector('#chart-container .chart-zone-band');
        const tags = [...document.querySelectorAll('#chart-container .chart-price-tag')].map(el => el.textContent);
        resolve({
          opened: document.getElementById('jay-poc-panel').style.display === 'grid',
          bandVisible: band?.style.display === 'block',
          pocLines: _chartPocLines.length,
          hasPocTag: tags.some(t => t.includes('POC'))
        });
      }));
    })()`);
    assert.equal(pocOpen.opened, true);
    assert.equal(pocOpen.bandVisible, true);
    assert.ok(pocOpen.pocLines > 0);
    assert.equal(pocOpen.hasPocTag, true);
    console.log(`SCREENSHOT ${await screenshot('modal-006208-poc-390.png')}`);
    const pocClose = await evaluate(`(() => {
      toggleChartPoc();
      return new Promise(resolve => requestAnimationFrame(() => {
        const band = document.querySelector('#chart-container .chart-zone-band');
        const tags = [...document.querySelectorAll('#chart-container .chart-price-tag')].map(el => el.textContent);
        resolve({
          closed: document.getElementById('jay-poc-panel').style.display === 'none',
          lines: _chartPocLines.length,
          bandStillVisible: band?.style.display === 'block',
          noPocTag: !tags.some(t => t.includes('POC')),
          hasDecisionTags: tags.some(t => t.includes('Zone高')) && tags.some(t => t.includes('歸零'))
        });
      }));
    })()`);
    assert.deepEqual(pocClose, { closed: true, lines: 0, bandStillVisible: true, noPocTag: true, hasDecisionTags: true });
    const layerToggles = await evaluate(`(() => {
      toggleChartIndicators(); toggleChartSignals();
      const band = document.querySelector('#chart-container .chart-zone-band');
      const on = _chartLayers.indicators.every(series => series.options().visible === true) &&
        _chartLayers.resetLayer.style.display === 'block' && band?.style.display === 'block';
      toggleChartIndicators(); toggleChartSignals();
      return { on, off: _chartLayers.indicators.every(series => series.options().visible === false) &&
        _chartLayers.resetLayer.style.display === 'none' && band?.style.display === 'block' };
    })()`);
    assert.deepEqual(layerToggles, { on: true, off: true });
    await evaluate("closeChartModal(); localStorage.removeItem('fugle_key')");

    const setup = await evaluate(`(async () => {
      stopWatchAutoRefresh();
      window.__origRefreshWatchData = refreshWatchData;
      refreshWatchData = async () => true;
      startWatchAutoRefresh = () => {};
      window.toast = toast = () => {};
      const manualReassessment = {
        threshold: 3,
        minOperationalTicks: 2,
        counter: 0,
        sequenceTimeframe: 'daily',
        trackingBaselinePeriod: '2026-09-01',
        lastCountedPeriod: null,
        latestSnapshot: null,
        snapshots: [],
        manualDraft: { low: 100, high: 102, edited: false, editedAt: null, suggestedForDate: '2026-09-06', editedForDate: null },
        activeManualZone: { low: 100, high: 102 },
        manualZoneSource: 'MANUAL',
        manualAppliedAt: '2026-09-06T01:00:00.000Z',
        readyNotifiedPeriod: null
      };
      const position = {
        id: 'acceptance-position', ticker: 'TEST', name: 'Acceptance Fixture', type: 'ETF',
        currentPrice: 101, trailStop: null, trailHigh: null, entries: [], dividends: [],
        watchCriteria: {
          marketLevelTimeframe: 'daily', zoneMode: 'manual', activeZoneSource: 'manual_reassessment',
          zoneLow: 100, zoneHigh: 102, manualZoneLow: 100, manualZoneHigh: 102,
          volThreshold: 200, stopLossMode: 'manual', stopLossManual: 95,
          starterExecuted: false, manualReassessment
        }
      };
      S.data = { version: 1, dca: [position], direct: [], lastUpdated: null };
      openModal('watch', 'dca|acceptance-position');
      await new Promise(resolve => setTimeout(resolve, 80));
      stopWatchAutoRefresh();
      const candles = Array.from({ length: 30 }, (_, index) => ({
        date: '2026-08-' + String(index + 1).padStart(2, '0'),
        open: 101, high: 103, low: 99, close: 101, volume: 100000
      }));
      _watchCandles = candles;
      _watchMarketCandles = candles;
      _watchPos = position;
      _watchQuote = { state: 'CLOSED', price: 101, officialClose: 101, open: 101, high: 103, low: 99, prev: 101 };
      _watchZoneEngine = { timeframe: 'daily', atr: 2, suggestedZones: { aggressive: { zoneLow: 100, zoneHigh: 101 }, conservative: { zoneLow: 101, zoneHigh: 102 } } };
      _watchListType = 'dca';
      _watchPosId = position.id;
      _watchStatusTab = 'status';
      calcWatchEMA5 = () => 101;
      detectWatchDefaults = () => ({ breakoutDate: candles[0].date, breakoutHigh: 103, breakoutVolLots: 100 });
      checkEarlySignal = () => null;
      const automaticContext = {
        context: 'bullish', automaticZoneEligible: true, zoneType: 'pullback_reversal',
        activeZone: { low: 100, high: 102 }, invalidationLevel: 95,
        reason: 'Deterministic Automatic fixture', evidence: { structure: ['fixture'], ema: [], supportResistance: [], fvg: [] }
      };
      window.EtfDcaMarketContextZone = {
        ...window.EtfDcaMarketContextZone,
        classify: () => JSON.parse(JSON.stringify(automaticContext))
      };
      document.getElementById('wc-zonelow').value = '100';
      document.getElementById('wc-zonehigh').value = '102';
      document.getElementById('wc-stopmode').value = 'manual';
      document.getElementById('wc-stopmanual').value = '95';
      document.getElementById('wc-volth').value = '200';
      recomputeWatchStatus();
      switchWatchMainTab('zone');
      const card = document.getElementById('wc-current-active-zone-card');
      return {
        manualShown: card.textContent.includes('Manual Reassessment Active Zone'),
        returnButtonShown: !!card.querySelector('button[onclick="returnToAutomaticContext()"]'),
        diagnosticAbsent: !document.documentElement.textContent.includes('Temporary LEFT Starter diagnostic'),
        cardHtml: card.innerHTML,
        source: getActiveZoneSource(),
        classified: window.EtfDcaMarketContextZone.classify()
      };
    })()`);
    assert.equal(setup.manualShown, true);
    assert.equal(setup.returnButtonShown, true, JSON.stringify(setup, null, 2));
    assert.equal(setup.diagnosticAbsent, true);
    const manualScreenshot = await screenshot('01-manual-with-automatic-return.png');
    console.log('PASS Manual Reassessment renders a reachable Return to Automatic action.');
    console.log('PASS Temporary LEFT diagnostic is absent from the production DOM.');

    const conservative = await evaluate(`(() => {
      openActiveZoneSelector();
      const button = [...document.querySelectorAll('#wc-active-zone-selector button')]
        .find(item => item.textContent.includes('Conservative Suggested Zone'));
      button.click();
      const position = S.data.dca.find(item => item.id === 'acceptance-position');
      const preserved = position.watchCriteria.manualReassessment;
      return {
        source: position.watchCriteria.activeZoneSource,
        mode: position.watchCriteria.zoneMode,
        cardText: document.getElementById('wc-current-active-zone-card').textContent,
        zoneLow: position.watchCriteria.zoneLow,
        zoneHigh: position.watchCriteria.zoneHigh,
        manualAppliedAt: preserved.manualAppliedAt,
        manualLow: preserved.activeManualZone.low,
        manualHigh: preserved.activeManualZone.high
      };
    })()`);
    assert.equal(conservative.source, 'conservative_override');
    assert.equal(conservative.mode, 'conservative_override');
    assert.match(conservative.cardText, /Manual Conservative Override/);
    assert.deepEqual([conservative.zoneLow, conservative.zoneHigh], [101, 102]);
    assert.deepEqual([conservative.manualLow, conservative.manualHigh, conservative.manualAppliedAt], [100, 102, '2026-09-06T01:00:00.000Z']);
    const conservativeScreenshot = await screenshot('02-conservative-overrides-manual.png');
    console.log('PASS Clicking Conservative changes authority and preserves Manual provenance.');

    const automatic = await evaluate(`(() => {
      document.querySelector('#wc-current-active-zone-card button[onclick="returnToAutomaticContext()"]').click();
      const position = S.data.dca.find(item => item.id === 'acceptance-position');
      const preserved = position.watchCriteria.manualReassessment;
      return {
        source: position.watchCriteria.activeZoneSource,
        mode: position.watchCriteria.zoneMode,
        cardText: document.getElementById('wc-current-active-zone-card').textContent,
        manualAppliedAt: preserved.manualAppliedAt,
        manualLow: preserved.activeManualZone.low,
        manualHigh: preserved.activeManualZone.high
      };
    })()`);
    assert.equal(automatic.source, 'automatic_context');
    assert.equal(automatic.mode, 'automatic_context');
    assert.match(automatic.cardText, /Automatic Zone A/);
    assert.deepEqual([automatic.manualLow, automatic.manualHigh, automatic.manualAppliedAt], [100, 102, '2026-09-06T01:00:00.000Z']);
    const automaticScreenshot = await screenshot('02-returned-to-automatic.png');
    console.log('PASS Clicking Return changes authority to Automatic and preserves Manual provenance.');

    const leftCancel = await evaluate(`(() => {
      switchWatchMainTab('status');
      recomputeWatchStatus();
      const button = [...document.querySelectorAll('#wc-status button')].find(item => item.textContent.includes('Record LEFT Starter executed'));
      if (!button) return { buttonShown: false };
      window.confirm = () => false;
      button.click();
      return { buttonShown: true, executed: S.data.dca[0].watchCriteria.starterExecuted === true };
    })()`);
    assert.deepEqual(leftCancel, { buttonShown: true, executed: false });
    const leftScreenshot = await screenshot('03-left-starter-eligible.png');
    console.log('PASS Eligible LEFT renders the real action; Cancel leaves execution unchanged.');

    const leftConfirm = await evaluate(`(() => {
      window.confirm = () => true;
      const button = [...document.querySelectorAll('#wc-status button')].find(item => item.textContent.includes('Record LEFT Starter executed'));
      button.click();
      return {
        executed: S.data.dca[0].watchCriteria.starterExecuted === true,
        text: document.getElementById('wc-status').textContent,
        buttonStillShown: [...document.querySelectorAll('#wc-status button')].some(item => item.textContent.includes('Record LEFT Starter executed'))
      };
    })()`);
    assert.equal(leftConfirm.executed, true);
    assert.match(leftConfirm.text, /Already executed/);
    assert.equal(leftConfirm.buttonStillShown, false);
    const executedScreenshot = await screenshot('04-left-starter-executed.png');
    console.log('PASS Confirm records LEFT exactly once and removes the action.');

    const right = await evaluate(`(() => {
      checkEarlySignal = () => ({ type: 'H2', daysAgo: 0, date: '2026-08-30', ratio: 0.5, lowVolume: true, precedingH1: null });
      recomputeWatchStatus();
      const text = document.getElementById('wc-status').textContent;
      return {
        hasRightPriority: text.includes('Right-side setup confirmed｜已完成右側確認，右側狀態優先'),
        bottomRight: text.includes('Right-side confirmation supersedes the Left-Side Starter state'),
        leftAlreadyExecutedShown: text.includes('Already executed｜本輪已執行，不可重複建立')
      };
    })()`);
    assert.deepEqual(right, { hasRightPriority: true, bottomRight: true, leftAlreadyExecutedShown: false });
    const rightScreenshot = await screenshot('05-right-priority-after-left.png');
    console.log('PASS RIGHT presentation supersedes an already-executed LEFT Starter.');

    const bridge = await evaluate(`(() => {
      const createdAt = '2026-09-06T01:00:00.000Z';
      const active = window.ExecutionBridgeMonitor.initializeNewBridge({
        version: '1.0', bridgeId: 'acceptance-bridge', ticker: 'TEST', createdAt,
        sourceApplication: 'ETF_DCA-plan', zoneMode: 'automatic_context',
        activeZone: { low: 100, high: 102 }, extensions: { marketContextV1: { context: 'bullish', automaticZoneEligible: true } }
      }, Date.parse(createdAt));
      localStorage.setItem('etfDca.executionBridge.v1', JSON.stringify(active));
      const expired = window.ExecutionBridgeMonitor.reconcileStoredBridge({
        ticker: 'TEST', zoneMode: null, activeZone: null,
        extensions: { marketContextV1: { context: 'range', automaticZoneEligible: false, manualOverride: false } }
      }, Date.parse('2026-09-06T01:05:00.000Z'));
      return { before: active.lifecycle.status, after: expired.lifecycle.status, reason: expired.lifecycle.reason };
    })()`);
    assert.equal(bridge.before, 'ACTIVE');
    assert.equal(bridge.after, 'EXPIRED');
    assert.equal(bridge.reason, 'No valid bullish Active Zone remains.');
    console.log('PASS Existing ACTIVE bridge becomes EXPIRED when no valid Active Long Zone remains.');

    console.log(`SCREENSHOT ${manualScreenshot}`);
    console.log(`SCREENSHOT ${conservativeScreenshot}`);
    console.log(`SCREENSHOT ${automaticScreenshot}`);
    console.log(`SCREENSHOT ${leftScreenshot}`);
    console.log(`SCREENSHOT ${executedScreenshot}`);
    console.log(`SCREENSHOT ${rightScreenshot}`);
    const sugAbsent = await evaluate("document.getElementById('wc-stop-suggestion') === null");
    assert.equal(sugAbsent, true);
    const watchLoad = await evaluate(`(async () => {
      window.__uiErrors = [];
      localStorage.setItem('fugle_key', 'ui-test-only');
      const real = await fetch('portfolio-data.json', { cache: 'no-store' }).then(r => r.json());
      S.data = real;
      const nativeFetch = window.fetch;
      window.fetch = (input, init) => {
        const url = String(input);
        if (url.includes('api.fugle.tw') && url.includes('/historical/candles/')) {
          const data = Array.from({ length: 65 }, (_, i) => {
            const date = new Date(Date.now() - (64 - i) * 86400000).toISOString().slice(0, 10);
            return { date, open: 190.5, high: 193, low: 189.5, close: 191.4, volume: 2100000 };
          });
          return Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 }));
        }
        if (url.includes('api.fugle.tw') && url.includes('/intraday/candles/')) {
          const base = url.includes('/00878') ? 26.79 : url.includes('/2330') ? 2000 : 191.4;
          const step = base > 500 ? 5 : base > 100 ? 0.35 : 0.08;
          const data = Array.from({ length: 18 }, (_, i) => {
            const o = base + ((i % 4) - 1.5) * step;
            const c = i === 17 ? base : o + (i % 2 === 0 ? step * 0.8 : -step * 0.6);
            return {
              date: '2026-12-18T' + String(9 + Math.floor((i * 5) / 60)).padStart(2, '0') + ':' + String((i * 5) % 60).padStart(2, '0') + ':00.000+08:00',
              open: o, high: Math.max(o, c) + step * 0.6, low: Math.min(o, c) - step * 0.5, close: c, volume: 120
            };
          });
          return Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 }));
        }
        if (url.includes('api.fugle.tw') && url.includes('/intraday/quote/')) {
          return Promise.resolve(new Response(JSON.stringify({
            lastPrice: 191.4, closePrice: 191.4, openPrice: 190.5, highPrice: 193, lowPrice: 189.5,
            previousClose: 190.4, isClosed: true, total: { tradeVolume: 2100 }
          }), { status: 200 }));
        }
        return nativeFetch(input, init);
      };
      refreshWatchData = window.__origRefreshWatchData;
      try {
        const pos = (S.data.dca || []).find(p => p.ticker === '006208') || (S.data.direct || []).find(p => p.ticker === '006208');
        const listType = (S.data.dca || []).includes(pos) ? 'dca' : 'direct';
        openModal('watch', listType + '|' + pos.id);
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const txt = document.getElementById('wc-ref')?.textContent || '';
          if (txt && !txt.includes('Refreshing') && !txt.includes('Loading price data')) break;
          await new Promise(r => setTimeout(r, 30));
        }
        stopWatchAutoRefresh();
        const refText = document.getElementById('wc-ref')?.textContent || '';
        const statusText = document.getElementById('wc-status')?.textContent || '';
        closeModal();
        return { refText, statusText, errors: window.__uiErrors };
      } finally {
        window.fetch = nativeFetch;
        localStorage.removeItem('fugle_key');
      }
    })()`);
    assert.equal(watchLoad.refText.includes('Refreshing'), false, 'Entry Watch must not stay stuck on Refreshing');
    assert.match(watchLoad.refText, /Auto-detected reference/);
    assert.match(watchLoad.statusText, /191\.40/);
    assert.deepEqual(watchLoad.errors, []);
    console.log('PASS Entry Watch modal opens and loads status after hours with last close data.');
    console.log('Browser acceptance tests passed.');
  } finally {
    cdp?.close();
    browser.kill();
    await new Promise(resolve => server.close(resolve));
    await delay(100);
    fs.rmSync(browserProfile, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
