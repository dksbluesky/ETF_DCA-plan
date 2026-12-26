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
