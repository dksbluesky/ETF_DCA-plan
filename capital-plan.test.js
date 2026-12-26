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
