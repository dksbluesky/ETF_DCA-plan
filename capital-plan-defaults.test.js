const assert=require('node:assert/strict');
const D=require('./capital-plan-defaults');
const day='2026-12-26';
assert.deepEqual(Object.fromEntries(['006208','00878','2330'].map(t=>[t,[D.fallback(t,day).date,D.fallback(t,day).close]])),{'006208':['2026-12-24',200.95],'00878':['2026-12-24',27.71],'2330':['2026-12-24',2120]});
assert.equal(D.fallback('9999',day),null);
assert.equal(D.fallback('006208','2027-01-03').stale,true);
assert.equal(D.completed([{date:'2026-12-26',close:5000},{date:'2026-12-24',close:200.95},{date:'invalid',close:6000},{date:'2026-12-23',close:0}],day).close,200.95);
assert.equal(D.completed([{date:'2026-12-26',close:5000}],day),null);
assert.equal(D.completed([{date:'2026-12-26',close:5000}],day,true),null); // Weekend is never today's completed session.
assert.equal(D.completed([{date:'2026-12-28',close:100}],'2026-12-28',true).close,100);
assert.equal(D.completed([{date:'2026-12-25',close:100}],'2026-12-28',true),null); // published closure
assert.equal(D.fallback('006208','2026-12-24',true).close,200.95); // completed same-day session
assert.equal(D.fallback('006208','2026-12-24',false),null);
assert.equal(D.fallback('006208','2027-02-16').close,200.95);
assert.equal(D.fallback('006208','2027-02-17'),null);
assert.equal(D.compatible('006208',{date:'2027-02-16',close:200.95},'2027-02-17'),false);
assert.equal(D.compatible('006208',{date:'2027-02-23',close:35},'2027-02-23'),true);
assert.equal(D.SEEDS['2330'].distribution,24.00008401);
assert.equal(D.newer({date:'2026-12-23',close:1},D.fallback('006208',day)).close,200.95);
(async()=>{let calls=0;const f=async(url,options)=>{calls++;assert.match(url,/historical\/candles\/2330\?timeframe=D/);assert.equal(options.headers['X-API-KEY'],'test-only-key');return {ok:true,json:async()=>({data:[{date:'2026-12-26',close:9999},{date:'2026-12-24',close:2120}]})};};
assert.equal((await D.fetchClose('2330',day,'test-only-key',f)).close,2120);assert.equal(calls,1);
assert.equal(await D.fetchClose('2330',day,'',f),null);assert.equal(calls,1);
const splitFeed=async()=>({ok:true,json:async()=>({data:[{date:'2027-02-16',close:200.95}]})});
assert.equal(await D.fetchClose('006208','2027-02-23','test-only-key',splitFeed),null);
console.log('Capital Plan dated defaults passed');})().catch(e=>{console.error(e);process.exitCode=1});
