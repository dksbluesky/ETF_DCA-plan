const assert=require('node:assert/strict');
const E=require('./capital-plan-engine');
const base={start:'2026-12-28',months:12,budget:120000,reference:100,returnTotal:0,depth:0,timing:.5,trigger5:.05,trigger10:.1,feeRate:0,minFee:0,exitFeeRate:0,exitMinFee:0,exitTaxRate:0,dividendYield:0,cashInterest:0,funding:'compare'};
for(const months of [1,6,12,36,60]){const x=E.compare({...base,months});assert.equal(x.results['fixed-monthly'].timeline.filter(e=>e.type==='deposit').length,months);assert.ok(x.results['fixed-monthly'].cash>=0);}
let x=E.compare({...base,months:1});assert.equal(x.results['lump-upfront'].terminalAssets,x.results['lump-monthly'].terminalAssets);
assert.equal(x.results['fixed-upfront'].terminalAssets,base.budget);
assert.equal(x.results['fixed-monthly'].terminalAssets,base.budget);
x=E.compare(base);assert.equal(x.results['lump-monthly'],undefined);
const noFuture=x.results['fixed-monthly'];assert.equal(noFuture.timeline[0].amount,10000);assert.equal(noFuture.history[0].contributed,10000);
const fee=E.simulate({...base,budget:100,reference:30,feeRate:.001,minFee:5,exitFeeRate:0,exitMinFee:0},'upfront','lump',E.scenarioSet(0,0,.5)[0]);assert.equal(fee.shares,3);assert.equal(fee.cash,5);assert.equal(fee.feesTotal,5);
const tax=E.simulate({...base,exitTaxRate:.01},'upfront','lump',E.scenarioSet(0,0,.5)[0]);assert.equal(tax.exitTax,1200);assert.equal(tax.profit,-1200);
const dividend=E.simulate({...base,dividendYield:.12},'upfront','lump',E.scenarioSet(0,0,.5)[0]);assert.ok(dividend.dividendTotal>0);assert.equal(dividend.terminalAssets,base.budget+dividend.dividendTotal);
const interest=E.simulate({...base,budget:100.5,reference:100,cashInterest:.365},'upfront','lump',E.scenarioSet(0,0,.5)[0]);assert.ok(interest.interestTotal>0);
for(const timing of [.2,.5,.8]){const p=E.prices(100,100,{returnTotal:.1,depth:.2,timing});assert.equal(p[0],100);assert.ok(Math.abs(p.at(-1)-110)<1e-8);}
const d=E.simulate({...base,months:1,returnTotal:-.2,depth:0},'upfront','dynamic',E.scenarioSet(-.2,0,.5)[0]);const signal=d.timeline.find(e=>e.type==='signal');const buy=d.timeline.find(e=>e.type==='buy');assert.ok(signal&&buy&&buy.day>signal.day);
const fallback=E.simulate(base,'monthly','dynamic',E.scenarioSet(0,0,.5)[0]);assert.equal(fallback.timeline.filter(e=>e.type==='buy').length,12);assert.ok(fallback.timeline.filter(e=>e.type==='buy').every(e=>e.reason==='期末補買'));
assert.equal(E.addMonths('2026-01-31',1),'2026-02-28');
console.log('Capital Plan focused engine acceptance passed');
// Reviewed fairness and timing regressions.
const rising={...base,returnTotal:.24,depth:0,feeRate:0,minFee:0,dividendYield:0,cashInterest:0};
const selected=E.scenarioSet(rising.returnTotal,0,.5)[0];
for(const strategy of ['fixed','dynamic']) {
  const up=E.simulate(rising,'upfront',strategy,selected);
  const monthly=E.simulate(rising,'monthly',strategy,selected);
  assert.deepEqual(up.timeline.filter(e=>e.type==='buy').map(e=>[e.day,e.shares]),monthly.timeline.filter(e=>e.type==='buy').map(e=>[e.day,e.shares]));
  assert.equal(up.timeline.filter(e=>e.type==='buy').length,12);
  assert.equal(up.shares,monthly.shares);
}
const upFixed=E.simulate(rising,'upfront','fixed',selected);
const upLump=E.simulate(rising,'upfront','lump',selected);
assert.notEqual(upFixed.shares,upLump.shares);
assert.ok(upFixed.timeline.filter(e=>e.type==='buy')[0].shares<upLump.timeline.filter(e=>e.type==='buy')[0].shares);
const falling=E.simulate({...base,months:1,returnTotal:-.2},'monthly','fixed',E.scenarioSet(-.2,0,.5)[0]);
assert.ok(Math.abs(falling.investedMDD-.2)<1e-12);
for(const months of [1,12]) {
  const d=E.simulate({...base,months,dividendYield:.12},'upfront','fixed',E.scenarioSet(0,0,.5)[0]);
  assert.equal(d.timeline.filter(e=>e.type==='dividend').length,months);
  assert.ok(d.timeline.filter(e=>e.type==='dividend').every(e=>e.amount>0));
  assert.equal(d.terminalAssets,base.budget+d.dividendTotal);
}
const delayed=E.simulate({...base,months:1,budget:50,reference:100,dividendYield:.12},'upfront','fixed',E.scenarioSet(0,0,.5)[0]);
assert.equal(delayed.timeline.find(e=>e.type==='dividend').amount,0);
for(const timing of [.01,.05,.5,.95,.99]) {
  const shallow=E.prices(200,100,{returnTotal:.2,depth:.1,timing});
  const deep=E.prices(200,100,{returnTotal:.2,depth:.4,timing});
  assert.equal(deep[0],100);assert.ok(Math.abs(deep.at(-1)-120)<1e-10);
  assert.ok(deep.some((v,i)=>v<shallow[i]));
}
const interestPrior=E.simulate({...base,months:2,budget:200,reference:1000,cashInterest:.365},'monthly','fixed',E.scenarioSet(0,0,.5)[0]);
const first=interestPrior.history[0],secondDeposit=interestPrior.timeline.filter(e=>e.type==='deposit')[1];
assert.equal(first.cash,100);
assert.ok(secondDeposit.day>first.day);
const secondDay=interestPrior.history.find(h=>h.day===secondDeposit.day);
const elapsed=(Date.parse(secondDay.day)-Date.parse(interestPrior.history[interestPrior.history.indexOf(secondDay)-1].day))/86400000;
assert.ok(Math.abs(secondDay.cash-(interestPrior.history[interestPrior.history.indexOf(secondDay)-1].cash*(1+.365*elapsed/365)+100))<1e-8);
assert.ok(interestPrior.history.every(h=>Number.isFinite(h.nav)&&h.nav>0));
console.log('Capital Plan reviewed regressions passed');

// Phase 5: independent downtrend decline & deterministic sideways range oscillations.
{
  const defaultPaths = E.scenarioSet(0.1, 0.35, 0.5, { months: 12 });
  const defDown = defaultPaths.find(p => p.id === 'down');
  const defSide = defaultPaths.find(p => p.id === 'sideways');
  assert.equal(defDown.label, '下行 −20%');
  assert.equal(defDown.returnTotal, -0.2);
  assert.equal(defDown.depth, 0);
  assert.equal(defSide.label, '橫盤 ±10%');
  assert.equal(defSide.amplitude, 0.1);
  assert.equal(defSide.cycles, 4);

  // Downtrend must be completely decoupled from intraperiod pullback depth.
  const downAtDepth0 = E.scenarioSet(0.1, 0, 0.5, { downDecline: 0.25, months: 12 }).find(p => p.id === 'down');
  const downAtDepth40 = E.scenarioSet(0.1, 0.4, 0.5, { downDecline: 0.25, months: 12 }).find(p => p.id === 'down');
  assert.deepEqual(downAtDepth0, downAtDepth40);
  assert.deepEqual(E.prices(100, 100, downAtDepth0), E.prices(100, 100, downAtDepth40));

  // Changing downDecline / sidewaysAmplitude must not affect other scenarios.
  const otherBase = E.scenarioSet(0.1, 0.2, 0.5, { downDecline: 0.1, sidewaysAmplitude: 0.05, months: 12 }).filter(p => p.id !== 'down' && p.id !== 'sideways');
  const otherChanged = E.scenarioSet(0.1, 0.2, 0.5, { downDecline: 0.35, sidewaysAmplitude: 0.25, months: 12 }).filter(p => p.id !== 'down' && p.id !== 'sideways');
  assert.deepEqual(otherBase, otherChanged);

  // Downtrend -10% / -20% / -30%: labels, price endpoints, MDD, both funding modes.
  let prevLumpProfit = Infinity, prevFixedMonthlyProfit = Infinity;
  for (const d of [0.1, 0.2, 0.3]) {
    const label = `下行 −${Math.round(d * 100)}%`;
    const paths = E.scenarioSet(0, 0.2, 0.5, { downDecline: d, months: 12 });
    const down = paths.find(p => p.id === 'down');
    assert.equal(down.label, label);
    const px = E.prices(260, 100, down);
    assert.equal(px[0], 100);
    assert.ok(Math.abs(px.at(-1) - 100 * (1 - d)) < 1e-8);
    const up = E.simulate({ ...base, downDecline: d }, 'upfront', 'lump', down);
    const mo = E.simulate({ ...base, downDecline: d }, 'monthly', 'fixed', down);
    assert.ok(Math.abs(up.investedMDD - d) < 1e-10);
    assert.ok(up.profit < prevLumpProfit);
    assert.ok(mo.profit < prevFixedMonthlyProfit);
    prevLumpProfit = up.profit;
    prevFixedMonthlyProfit = mo.profit;
  }

  // Range on compare() reflects updated downDecline.
  const cmp10 = E.compare({ ...base, downDecline: 0.1 });
  const cmp30 = E.compare({ ...base, downDecline: 0.3 });
  assert.ok(cmp30.results['lump-upfront'].range.min < cmp10.results['lump-upfront'].range.min);

  // Downtrend valid input limits / clamping.
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { downDecline: 0 }).find(p => p.id === 'down').label, '下行 0%');
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { downDecline: -0.2 }).find(p => p.id === 'down').returnTotal, 0);
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { downDecline: 0.99 }).find(p => p.id === 'down').returnTotal, -0.99);
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { downDecline: 1.5 }).find(p => p.id === 'down').returnTotal, -0.99);
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { downDecline: NaN }).find(p => p.id === 'down').returnTotal, -0.2);

  // Sideways oscillation: deterministic, repeated range, starts & ends at reference across all horizons.
  for (const months of [1, 6, 12, 36, 60]) {
    const inp = { ...base, months, sidewaysAmplitude: 0.1 };
    const cmp = E.compare(inp);
    const side = cmp.paths.find(p => p.id === 'sideways');
    assert.equal(side.label, '橫盤 ±10%');
    const sessionCount = E.sessions(inp.start, months).length;
    const px1 = E.prices(sessionCount, inp.reference, side);
    const px2 = E.prices(sessionCount, inp.reference, side);
    assert.deepEqual(px1, px2); // deterministic
    assert.equal(px1[0], inp.reference);
    assert.equal(px1.at(-1), inp.reference);
    assert.ok(Math.max(...px1) > inp.reference * 1.09);
    assert.ok(Math.min(...px1) < inp.reference * 0.91);
    assert.ok(Math.max(...px1) <= inp.reference * 1.1 + 1e-10);
    assert.ok(Math.min(...px1) >= inp.reference * 0.9 - 1e-10);
    // Both funding modes run cleanly and preserve invariants.
    const lumpUp = E.simulate(inp, 'upfront', 'lump', side);
    assert.equal(lumpUp.terminalAssets, inp.budget);
    assert.ok(lumpUp.investedMDD > 0.17); // ~18.18% peak-to-trough on ±10%
    for (const f of ['upfront', 'monthly']) {
      for (const s of ['fixed', 'dynamic']) {
        const res = E.simulate(inp, f, s, side);
        assert.ok(res.cash >= 0);
        assert.ok(Number.isFinite(res.terminalAssets));
        assert.ok(res.history.every(h => Number.isFinite(h.nav) && h.nav > 0));
      }
    }
  }

  // Sideways editable amplitude & clamping.
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { sidewaysAmplitude: 0 }).find(p => p.id === 'sideways').label, '橫盤 0%');
  const flatSide = E.prices(100, 100, E.scenarioSet(0, 0.2, 0.5, { sidewaysAmplitude: 0, months: 12 }).find(p => p.id === 'sideways'));
  assert.ok(flatSide.every(v => v === 100));
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { sidewaysAmplitude: -0.5 }).find(p => p.id === 'sideways').amplitude, 0);
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { sidewaysAmplitude: 1.5 }).find(p => p.id === 'sideways').amplitude, 0.95);
  assert.equal(E.scenarioSet(0, 0.2, 0.5, { sidewaysAmplitude: NaN }).find(p => p.id === 'sideways').amplitude, 0.1);
  const side20 = E.scenarioSet(0, 0.2, 0.5, { sidewaysAmplitude: 0.2, months: 12 }).find(p => p.id === 'sideways');
  assert.equal(side20.label, '橫盤 ±20%');
  const px20 = E.prices(260, 100, side20);
  assert.ok(Math.max(...px20) > 119.5 && Math.min(...px20) < 80.5);
  const clampedHigh = E.prices(260, 100, E.scenarioSet(0, 0.2, 0.5, { sidewaysAmplitude: 2, months: 12 }).find(p => p.id === 'sideways'));
  assert.ok(clampedHigh.every(v => v >= 5 - 1e-10));

  // No future lookahead in Dynamic DCA: every trigger-based buy must be strictly preceded by a causal signal
  // computed solely from completed closes <= signal.day.
  const side1Y = E.scenarioSet(0, 0.2, 0.5, { sidewaysAmplitude: 0.1, months: 12 }).find(p => p.id === 'sideways');
  const inpSide = { ...base, months: 12, sidewaysAmplitude: 0.1 };
  const origDyn = E.simulate(inpSide, 'monthly', 'dynamic', side1Y);
  const origBuys = origDyn.timeline.filter(e => e.type === 'buy');
  const signals = origDyn.timeline.filter(e => e.type === 'signal');
  assert.ok(origBuys.some(b => b.reason.startsWith('前收盤回落')));
  for (const b of origBuys.filter(e => e.reason.startsWith('前收盤回落'))) {
    const priorSig = signals.filter(s => s.period === b.period && s.day < b.day).at(0);
    assert.ok(priorSig && priorSig.day < b.day);
    const sigIdx = origDyn.history.findIndex(h => h.day === priorSig.day);
    const windowHigh = Math.max(...origDyn.history.slice(Math.max(0, sigIdx - 59), sigIdx + 1).map(h => h.price));
    const actualFall = 1 - origDyn.history[sigIdx].price / windowHigh;
    assert.ok(Math.abs(actualFall - priorSig.amount) < 1e-12);
    const buyIdx = origDyn.history.findIndex(h => h.day === b.day);
    assert.equal(b.price, origDyn.history[buyIdx].price);
  }
  assert.deepEqual(E.prices(1, 100, side1Y), [100]);
  assert.deepEqual(E.prices(2, 100, side1Y), [100, 100]);
  console.log('Capital Plan Phase 5 acceptance passed');
}
