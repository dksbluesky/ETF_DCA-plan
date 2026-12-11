const assert = require('node:assert/strict');
const { analyze, recentReference, profile, tick } = require('./jay-poc.js');
const { build: buildDisplay } = require('./jay-poc-display.js');

const date = i => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
const bar = (i, low, high, close, volume = 100) => ({ time: date(i), open: close - .2, high, low, close, volume });
const range = Array.from({ length: 8 }, (_, i) => bar(i, i % 2 ? 99 : 100, i % 2 ? 104 : 105, 102));
const sweep = bar(8, 98, 103, 101);
const reclaim = bar(9, 101, 104, 103.8);
const retest = bar(10, 100.2, 104, 103.5);

assert.equal(tick(205, 'ETF'), .05);
assert.equal(tick(205, 'Stock'), .5);
assert.equal(analyze(range.slice(0, 5)).state, '資料不足');
assert.equal(analyze(range.map(b => ({ ...b, volume: 0 })).concat([sweep, reclaim, retest])).state, 'WAIT');
assert.equal(profile(range, 99, 105, 'ETF').pocLow < profile(range, 99, 105, 'ETF').pocHigh, true);
assert.equal(analyze(range.concat([sweep, reclaim, retest]), { securityType: 'ETF' }).state, 'TRIGGERED');
assert.equal(analyze(range.concat([sweep, reclaim]), { securityType: 'ETF' }).state, 'SETUP forming');
assert.equal(analyze(range.concat([bar(8, 97, 98, 97.5), bar(9, 97, 98, 97.5), bar(10, 97, 98, 97.5), bar(11, 97, 98, 97.5)]), { securityType: 'ETF' }).state, 'WAIT');
assert.equal(analyze(range.concat([sweep, reclaim, bar(10, 104, 105, 104.5)]), { securityType: 'ETF' }).state, 'SETUP forming');

// --- Real walk-forward / look-ahead test (replaces the old tautological prefix test) ---
//
// The old test did:
//   analyze(prefix) vs analyze(prefix.concat(future).slice(0, prefix.length))
// The .slice() cut the future bar back off, so both calls got the
// exact same input and the test could never fail.
//
// A real test must NOT slice the future bars away. But it must
// also NOT assert that analyze(full) always equals analyze(prefix):
// analyze() legitimately picks the MOST RECENT valid candidate,
// so a later bar that creates a newer range / sweep can supersede
// an earlier TRIGGERED with a newer SETUP forming. That is
// supersession, not look-ahead leakage.
//
// What must NOT happen is:
// (a) neutral future bars rewriting an already-completed setup's
//     range / POC / trigger / invalidation, and
// (b) the walk-forward log losing a TRIGGERED that was already
//     known on that day.
//
// Test (a): append 5 in-range bars with huge volume (10,000)
// at 102-103, after the trigger. If POC were computed over ALL
// bars instead of only the candidate window, the POC would shift
// to 102-103. It must stay at 100-100.2, with the same trigger.
const base = range.concat([sweep, reclaim, retest]);
const baseResult = analyze(base, { securityType: 'ETF' });
assert.equal(baseResult.state, 'TRIGGERED');
assert.equal(baseResult.triggerDate, date(10));
assert.ok(Math.abs(baseResult.pocDistance) < .05, 'nearby POC should be within 5% of latest close');
const triggeredPanel = buildDisplay(baseResult, recentReference(base, { securityType: 'ETF' }), base, base);
assert.match(triggeredPanel.priceLine, /Close 103\.50.*-3\.2%/);
assert.match(triggeredPanel.tradeLine, /Entry \(trigger close\) 103\.50 \| Stop 100\.15 \| Target 105\.00 \| R:R 0\.45/);
assert.match(triggeredPanel.referenceLine, /Recent reference POC \(not a Jay signal\): .*Value Area/);

const far15 = analyze(base.concat(bar(11, 85, 87, 86)), { securityType: 'ETF' });
assert.equal(far15.state, 'WAIT');
assert.equal(far15.reason, 'POC 距離現價過遠');
assert.ok(Math.abs(far15.pocDistance) > .15);
const waitPanel = buildDisplay(far15, recentReference(base.concat(bar(11, 85, 87, 86)), { securityType: 'ETF' }), base.concat(bar(11, 85, 87, 86)), base);
assert.match(waitPanel.priceLine, /Close 86\.00.*\(too far\)/);
assert.equal(waitPanel.tradeLine, 'Entry — | Stop — | Target — | R:R —');
assert.match(waitPanel.conclusion, /WAIT — do nothing.*POC 距離現價過遠/);

const shifted = base.map(b => ({ ...b, open: b.open + 157.6, high: b.high + 157.6,
  low: b.low + 157.6, close: b.close + 157.6 }));
const case006208 = analyze(shifted.concat(bar(11, 205, 206, 205.65)), { securityType: 'ETF' });
assert.equal(case006208.state, 'WAIT');
assert.equal(case006208.reason, 'POC 距離現價過遠');
assert.ok(case006208.pocLow > 250 && case006208.pocLow < 265);
assert.ok(case006208.pocDistance > .10);

const recentBars = Array.from({ length: 10 }, (_, n) => {
  const i = n + 11;
  return bar(i, n === 0 || n === 7 ? 180 : 204, n === 0 || n === 7 ? 230 : 209, 205.65);
});
const separateCase = shifted.concat(recentBars);
const jayOnly = analyze(separateCase, { securityType: 'ETF' });
const referenceOnly = recentReference(separateCase, { securityType: 'ETF' });
assert.equal(jayOnly.state, 'WAIT');
assert.equal(jayOnly.reason, 'POC 距離現價過遠');
assert.equal(referenceOnly.from, date(11));
assert.equal(referenceOnly.to, date(20));
assert.ok(referenceOnly.pocLow <= 205.65 && referenceOnly.pocHigh >= 205.65);
assert.ok(referenceOnly.valueLow <= referenceOnly.pocLow && referenceOnly.valueHigh >= referenceOnly.pocHigh);
assert.equal(recentReference(separateCase.slice(0, 9), { securityType: 'ETF' }), null);

// A recent nearby range without a sweep must not erase an older, distant Jay POC.
const nearbyNoSweep = Array.from({ length: 9 }, (_, n) => bar(n + 11, 204, 209, 205.65));
const nearbyPoc = profile(nearbyNoSweep.slice(0, 8), 204, 209, 'ETF');
assert.ok(Math.abs(nearbyPoc.pocLow - 205.65) / 205.65 < .05);
const nearbyFailsFarExists = analyze(shifted.concat(nearbyNoSweep), { securityType: 'ETF' });
assert.equal(nearbyFailsFarExists.state, 'WAIT');
assert.equal(nearbyFailsFarExists.reason, 'POC 距離現價過遠');
assert.ok(nearbyFailsFarExists.pocLow > 250 && nearbyFailsFarExists.pocHigh > nearbyFailsFarExists.pocLow);
assert.ok(Math.abs(nearbyFailsFarExists.pocDistance) > .15);

const futureNeutral = [11, 12, 13, 14, 15].map(i => bar(i, 102, 103, 102.5, 10000));
const withNeutralFuture = analyze(base.concat(futureNeutral), { securityType: 'ETF' });
for (const key of ['state', 'triggerDate', 'rangeFrom', 'rangeTo', 'rangeLow', 'rangeHigh', 'pocLow', 'pocHigh', 'valueLow', 'valueHigh', 'invalidation', 'target', 'sweepDate', 'reclaimDate']) {
  assert.equal(withNeutralFuture[key], baseResult[key], `neutral future bars changed ${key}: ${baseResult[key]} -> ${withNeutralFuture[key]}`);
}

// Test (b): walk-forward replay. Step through day by day, calling
// analyze() only on data up to that day. The state must progress
// 資料不足 -> SETUP forming (sweep) -> SETUP forming (reclaim)
// -> TRIGGERED (retest), and once TRIGGERED on day 10 it must
// stay recorded as TRIGGERED in the log, even after later bars.
const all = base.concat(futureNeutral);
const log = all.map((_, i) => analyze(all.slice(0, i + 1), { securityType: 'ETF' }));
assert.equal(log[8].state, 'SETUP forming'); // up to sweep
assert.equal(log[9].state, 'SETUP forming'); // up to reclaim
assert.equal(log[10].state, 'TRIGGERED');    // up to retest
assert.equal(log[10].triggerDate, date(10));
for (let i = 11; i < log.length; i++) {
  assert.equal(log[i].state, 'TRIGGERED', `walk-forward log lost TRIGGERED on day ${i}`);
  assert.equal(log[i].triggerDate, date(10));
}

console.log('Jay POC synthetic cases and walk-forward replay passed');
