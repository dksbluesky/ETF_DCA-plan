(function (root) {
  'use strict';
  const round = n => Math.round(n * 100) / 100;
  const median = values => { const a = [...values].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  function tick(price, type) {
    if (type === 'ETF') return price < 50 ? .01 : .05;
    return price < 10 ? .01 : price < 50 ? .05 : price < 100 ? .1 : price < 500 ? .5 : price < 1000 ? 1 : 5;
  }
  function profile(bars, low, high, type) {
    const baseTick = tick(median(bars.map(b => b.close)), type);
    const width = Math.max(baseTick, Math.ceil((high - low) / (30 * baseTick)) * baseTick);
    const origin = Math.floor(low / width) * width;
    const count = Math.max(1, Math.ceil((high - origin) / width));
    const bins = Array(count).fill(0);
    for (const b of bars) {
      if (!(b.volume > 0)) continue;
      const first = Math.max(0, Math.floor((b.low - origin) / width));
      const last = Math.min(count - 1, Math.floor((b.high - origin - 1e-9) / width));
      const span = Math.max(b.high - b.low, baseTick);
      for (let i = first; i <= Math.max(first, last); i++) {
        const overlap = b.high === b.low ? baseTick : Math.max(0, Math.min(b.high, origin + (i + 1) * width) - Math.max(b.low, origin + i * width));
        bins[i] += b.volume * overlap / span;
      }
    }
    const total = bins.reduce((a, b) => a + b, 0);
    if (!total) return null;
    const peak = Math.max(...bins), poc = bins.indexOf(peak);
    let left = poc, right = poc, included = peak;
    while (included < .7 * total && (left > 0 || right < count - 1)) {
      if (left > 0 && (right === count - 1 || bins[left - 1] >= bins[right + 1])) included += bins[--left];
      else included += bins[++right];
    }
    return { pocLow: round(origin + poc * width), pocHigh: round(origin + (poc + 1) * width),
      valueLow: round(origin + left * width), valueHigh: round(origin + (right + 1) * width),
      weak: [bins[poc - 1], bins[poc + 1]].some(v => v !== undefined && v >= peak * .9), width: round(width) };
  }
  function recentReference(input, options = {}) {
    const bars = input.filter(b => /^\d{4}-\d\d-\d\d$/.test(b.time) &&
      [b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite)).slice(-10);
    if (bars.length < 10) return null;
    const type = options.securityType === 'ETF' ? 'ETF' : 'Stock';
    const low = Math.min(...bars.map(b => b.low)), high = Math.max(...bars.map(b => b.high));
    const result = profile(bars, low, high, type);
    return result ? { from: bars[0].time, to: bars[9].time, ...result } : null;
  }
  function analyze(input, options = {}) {
    const bars = input.filter(b => /^\d{4}-\d\d-\d\d$/.test(b.time) &&
      [b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite)).slice(-60);
    const cutoff = bars.at(-1)?.time || null;
    if (bars.length < 9) return { state: '資料不足', reason: '至少需 8 日整理與後續觀察資料', cutoff };
    const type = options.securityType === 'ETF' ? 'ETF' : 'Stock';
    const candidates = [];
    for (let end = 7; end < bars.length - 1; end++) for (let size = 8; size <= 20 && size <= end + 1; size++) {
      const start = end - size + 1, part = bars.slice(start, end + 1);
      const low = Math.min(...part.map(b => b.low)), high = Math.max(...part.map(b => b.high));
      if (high <= low || (high - low) / median(part.map(b => b.close)) > .08) continue;
      const span = high - low, edge = .15 * span;
      if (part.filter(b => b.close >= low + edge && b.close <= high - edge).length < Math.ceil(size * .7)) continue;
      if (part.filter(b => b.high >= high - edge).length < 2 || part.filter(b => b.low <= low + edge).length < 2) continue;
      const total = part.reduce((sum, b) => sum + b.volume, 0);
      if (part.filter(b => b.volume > 0).length < 6 || !total || Math.max(...part.map(b => b.volume)) / total > .4) continue;
      const p = profile(part, low, high, type);
      if (!p) continue;
      candidates.push({ start, end, low, high, profile: p });
    }
    candidates.sort((a, b) => b.end - a.end || b.start - a.start);
    const latestClose = bars.at(-1).close;
    let hasNearbyCandidate = false, closestFar = null;
    for (const c of candidates) {
      const pocDistance = latestClose < c.profile.pocLow ? (c.profile.pocLow - latestClose) / latestClose
        : latestClose > c.profile.pocHigh ? (c.profile.pocHigh - latestClose) / latestClose : 0;
      if (Math.abs(pocDistance) > .10) {
        if (!closestFar || Math.abs(pocDistance) < Math.abs(closestFar.pocDistance)) {
          closestFar = { state: 'WAIT', reason: 'POC 距離現價過遠', cutoff, pocDistance,
            rangeFrom: bars[c.start].time, rangeTo: bars[c.end].time, rangeLow: round(c.low), rangeHigh: round(c.high),
            ...c.profile, invalidation: null, target: null };
        }
        continue;
      }
      hasNearbyCandidate = true;
      const t = tick(c.low, type), threshold = Math.max(t, c.low * .003);
      const sweep = bars.findIndex((b, i) => i > c.end && i <= c.end + 10 && b.low <= c.low - threshold);
      if (sweep < 0) continue;
      const returned = bars.slice(sweep, sweep + 4).findIndex(b => b.close >= c.low && b.close <= c.high);
      if (returned < 0) continue;
      const info = { state: 'SETUP forming', reason: '', cutoff, rangeFrom: bars[c.start].time, rangeTo: bars[c.end].time,
        rangeLow: round(c.low), rangeHigh: round(c.high), ...c.profile, sweepDate: bars[sweep].time,
        target: round(c.high), invalidation: null, weak: c.profile.weak, pocDistance };
      const reclaimStart = sweep + returned;
      const reclaim = bars.findIndex((b, i) => i >= reclaimStart && i <= sweep + 10 && b.close > c.profile.pocHigh);
      if (reclaim < 0) { info.reason = '已掃低並回到區間；等待收盤站上 POC'; return info; }
      info.reclaimDate = bars[reclaim].time;
      for (let i = reclaim + 1; i <= Math.min(reclaim + 10, bars.length - 1); i++) {
        const b = bars[i];
        if (b.low <= c.profile.pocHigh + t && b.close > c.profile.pocHigh &&
            (b.close > b.open || b.close > bars[i - 1].close) && c.high > b.close) {
          info.state = 'TRIGGERED'; info.triggerDate = b.time;
          info.invalidation = round(Math.min(...bars.slice(reclaim + 1, i + 1).map(x => x.low)) - t);
          info.reason = '掃低、收盤站回 POC，回測後收盤守住；目標高於觸發價'; return info;
        }
      }
      if (bars.length - 1 > reclaim + 10) continue;
      info.reason = '已收盤站回 POC；等待由上方回測並出現多方反應';
      return info;
    }
    if (closestFar && !hasNearbyCandidate) return closestFar;
    return { state: 'WAIT', reason: candidates.length ? '未成立：未在期限內完成有效掃低及回到區間' : '未成立：無符合條件的整理區', cutoff };
  }
  const api = { analyze, recentReference, profile, tick };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.JayPoc = api;
})(typeof window !== 'undefined' ? window : globalThis);
