'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const source = html.slice(html.indexOf('function dcaCalc('), html.indexOf('function totals('));
const pos = { id: 'held', ticker: '006208', currentPrice: 100, trailStop: 2.5, trailHigh: 110,
  watchCriteria: { stopLossManual: null }, transactions: [{ type: 'buy', date: '2026-01-01', shares: 10, costPerShare: 100, totalCost: 1000 }] };
let persisted = 0, rendered = 0;
const context = { S: { data: { dca: [], direct: [pos] }, dirty: false },
  persistLocal: () => { persisted++; }, renderAll: () => { rendered++; }, confirm: () => true };
vm.createContext(context);
vm.runInContext(source, context);

assert.equal(context.trailStopPercent(pos), 5, 'legacy 006208 percentage uses approved 5% default');
assert.equal(context.effectiveStop(pos).price, 104.5);
assert.equal(context.effectiveStop(pos).source, 'Auto Trail');
pos.trailStopUserSet = true;
assert.equal(context.trailStopPercent(pos), 2.5, 'explicit setting takes precedence');
assert.equal(context.effectiveStop(pos).source, 'Manual Trail');
pos.trailStopUserSet = false;
pos.watchCriteria.stopLossManual = 106;
assert.equal(context.effectiveStop(pos).source, 'Auto Trail', 'Active Zone stopLossManual does not affect trail stop');
assert.equal(context.effectiveStop(pos).price, 104.5);
pos.watchCriteria.stopLossManual = null;

// Post-trigger initial highs & provisional 00878
const p006208 = { id: 'p1', ticker: '006208', currentPrice: 191.4, trailStop: 5, trailHigh: 265.45,
  watchCriteria: { stopLossManual: 187.8 }, entries: [{ type: 'buy', shares: 1000, amount: 256435 }] };
const s6208 = context.effectiveStop(p006208);
assert.equal(s6208.high, 199.85);
assert.equal(Number(s6208.price.toFixed(2)), 189.86);
assert.equal(s6208.source, 'Auto Trail', '006208 stopLossManual 187.80 does not affect trail');
const p2330 = { id: 'p2', ticker: '2330', currentPrice: 2000, trailStop: 5, trailHigh: 2575,
  watchCriteria: { stopLossManual: null }, transactions: [{ type: 'buy', shares: 70, totalCost: 174650 }] };
const s2330 = context.effectiveStop(p2330);
assert.equal(s2330.high, 2080);
assert.equal(s2330.price, 1976);
const p00878 = { id: 'p3', ticker: '00878', currentPrice: 26.79, trailStop: 5, trailHigh: 35.51,
  watchCriteria: { stopLossManual: null }, entries: [{ type: 'buy', shares: 1000, amount: 28000 }] };
const s878 = context.effectiveStop(p00878);
assert.equal(s878.high, 27.23);
assert.equal(s878.provisional, true);
assert.equal(Number(s878.price.toFixed(2)), 25.87);

// Intraday break recovering by close does not trigger
const quote = { price: 103, high: 112, low: 101, officialClose: null, state: 'REGULAR', marketDate: '2026-12-16' };
context.updateTrailFromQuote(pos, quote);
assert.equal(pos.trailHigh, 112);
assert.equal(pos.stopTrigger, undefined, 'intraday break does not trigger');
context.updateTrailFromQuote(pos, { ...quote, price: 107, officialClose: 107, state: 'CLOSED' });
assert.equal(pos.stopTrigger, undefined, 'intraday break recovering by close does not trigger');
context.updateTrailFromQuote(pos, { ...quote, price: 105, officialClose: 105, state: 'CLOSED' });
assert.equal(pos.stopTrigger.price, 105);
assert.equal(pos.stopTrigger.source, 'Manual Trail');
assert.equal(pos.stopTriggerHistory.length, 1);
context.updateTrailFromQuote(pos, { ...quote, price: 105, officialClose: 105, state: 'CLOSED' });
assert.equal(pos.stopTriggerHistory.length, 1, 'same close does not duplicate history');

pos.currentPrice = 105;
context.resetTrailStop(pos.id);
assert.equal(pos.trailHigh, 105);
assert.equal(pos.stopTrigger, null);
assert.equal(pos.stopTriggerHistory.length, 1, 'reset keeps trigger history');
assert.equal(context.effectiveStop(pos).source, 'Manual Trail', 'reset marks Manual Trail');
assert.equal(rendered, 1);
assert.ok(persisted >= 2);
assert.equal(context.trailStopStat({ ...pos, currentPrice: 105 }, 0), '', 'zero holdings hide stop card');
const cardHtml = context.trailStopStat(p006208, 1000);
assert.ok(!cardHtml.includes('Suggested'), 'stop card must not show Suggested');
assert.ok(!cardHtml.includes('Floor'), 'stop card must not show Floor');
assert.ok(cardHtml.includes('EFFECTIVE STOP · AUTO TRAIL'));
assert.ok(cardHtml.includes('NT$189.86 · Distance 0.81%'));
assert.ok(cardHtml.includes('High NT$199.85 · 5%'));
assert.ok(cardHtml.includes('Bias Trail N/A (insufficient data)'));
// Bias Trail formula: MAD of close vs MA20 over last 20 completed days * 1.5, clamped [3, 8], excluding current day
assert.equal(context.calcBiasTrailPct(Array.from({ length: 38 }, (_, i) => ({ date: `2026-10-${String(i + 1).padStart(2, '0')}`, close: 100 })), '2026-12-16'), null);
const flatCandles = Array.from({ length: 40 }, (_, i) => ({ date: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), close: 100 }));
assert.equal(context.calcBiasTrailPct(flatCandles, '2026-12-16'), 3, 'clamped to 3% minimum');
const volCandles = Array.from({ length: 40 }, (_, i) => ({ date: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), close: i % 2 === 0 ? 90 : 110 }));
assert.equal(context.calcBiasTrailPct(volCandles, '2026-12-16'), 8, 'clamped to 8% maximum');
const modCandles = Array.from({ length: 39 }, (_, i) => ({ date: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), close: 100 + (i >= 19 ? 8 : 0) }));
const biasWithoutToday = context.calcBiasTrailPct(modCandles, '2026-12-16');
modCandles.push({ date: '2026-12-16', close: 500 }); // incomplete current day must be excluded
const biasMod = context.calcBiasTrailPct(modCandles, '2026-12-16');
assert.equal(biasMod, biasWithoutToday, 'incomplete today excluded');
assert.ok(biasMod > 3 && biasMod < 8, 'intermediate bias computed');
context.dailyCandleCache['006208'] = modCandles;
const cardWithBias = context.trailStopStat(p006208, 1000);
assert.match(cardWithBias, /Bias Trail \d\.\d% \(reference\)/);
const card878 = context.trailStopStat(p00878, 1000);
assert.ok(card878.includes('EFFECTIVE STOP · AUTO TRAIL · PROVISIONAL'));
assert.ok(!card878.includes('Floor'));
const cardTriggered = context.trailStopStat({ ...p006208, stopTrigger: { date: '2026-12-16', price: 105, stop: 189.86, source: 'Auto Trail' } }, 10);
assert.ok(cardTriggered.includes('EFFECTIVE STOP · AUTO TRAIL · TRIGGERED / INVALIDATED (by close)'));
console.log('Trail stop hybrid tests passed.');
