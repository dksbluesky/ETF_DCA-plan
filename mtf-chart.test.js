'use strict';
const assert=require('node:assert/strict');
const M=require('./mtf-chart');
const now=new Date('2026-12-29T21:00:00+08:00');
const raw=(d,h='09:00',o=200,v=100,avg=201)=>({date:d+'T'+h+':00.000+08:00',open:o,high:o+2,low:o-1,close:o+1,volume:v,average:avg});
const norm=M.normalize([raw('2026-12-29','13:30',204,7,203),raw('2026-12-28','09:00',200),raw('2026-12-29','09:00',202,80,202.5)],'5');
assert.equal(M.stamp(norm[0].time),'2026-12-28 09:00');
assert.equal(norm.at(-1).volume,7); assert.deepEqual(M.sessions(norm),['2026-12-28','2026-12-29']);
assert.equal(M.sliceSessions(norm,1).bars.length,2);
assert.deepEqual(M.sessionVwap(norm).map(x=>x.value),[201,202.5,203]);
assert.equal(M.completed(norm[1],'60',new Date('2026-12-29T09:59:59+08:00')),false);
assert.equal(M.openingRange60(norm,'2026-12-29',new Date('2026-12-29T09:59:59+08:00')),null);
assert.equal(M.openingRange60(norm,'2026-12-29',new Date('2026-12-29T10:00:06+08:00')).open,202);
assert.equal(M.completed(norm.at(-1),'5',new Date('2026-12-29T13:30:30+08:00')),false);
assert.equal(M.completed(norm.at(-1),'5',new Date('2026-12-29T13:31:06+08:00')),true);
const fiveClose=M.normalize([raw('2026-12-29','13:20'),raw('2026-12-29','13:30')],'5');
const fifteenClose=M.normalize([raw('2026-12-29','13:15'),raw('2026-12-29','13:30')],'15');
const hourClose=M.normalize([raw('2026-12-29','13:00')],'60');
assert.equal(M.stamp(M.vwapAsOf(fiveClose[0],'5',now)),'2026-12-29 13:25');
assert.equal(M.vwapAsOf(fiveClose[0],'5',now),M.vwapAsOf(fifteenClose[0],'15',now));
assert.equal(M.vwapAsOf(fiveClose[1],'5',now),M.vwapAsOf(hourClose[0],'60',now));
assert.equal(M.vwapAsOf(hourClose[0],'60',now,true),null);

assert.equal(M.priorDaily([{date:'2026-12-29',high:205,low:200},{date:'2026-12-28',high:202.1,low:196.5},{date:'2026-12-25',high:203,low:190}],'2026-12-29').high,202.1);
assert.throws(()=>M.normalize([{...raw('2026-12-29'),volume:'7'}],'5'),/無效/);
assert.throws(()=>M.normalize([{...raw('2026-12-29'),date:'2026-12-29'}],'5'),/時區/);
const calls=[];
const loader=M.createLoader(async (url,init)=>{
  assert.equal(init.headers['X-API-KEY'],'fake-token');
  const u=new URL(url),tf=u.searchParams.get('timeframe'),from=u.searchParams.get('from'),to=u.searchParams.get('to');
  calls.push({tf,from,to,type:u.pathname});
  let data=[];
  if(tf==='D')data=[{date:'2026-12-28',high:202.1,low:196.5}];
  else if(u.pathname.includes('historical')){
    for(let d=from;d<=to;d=M.ymdShift(d,1)){
      if([0,6].includes(new Date(d+'T00:00:00Z').getUTCDay()))continue;
      data.push(raw(d,'09:00'),raw(d,tf==='60'?'13:00':'13:30',204,7,203));
    }
  }else data=[raw('2026-12-29','09:00'),raw('2026-12-29','09:05')];
  return new Response(JSON.stringify({symbol:'006208',timeframe:tf,data}),{status:data.length?200:404});
});
(async()=>{
  for(const tf of ['5','15','60']){
    const result=await loader.load('006208','fake-token',tf,20,now);
    assert.equal(result.dates.length,20);assert.equal(result.latest.session,'2026-12-29');
    assert.equal(result.source,'historical');
    assert.equal(result.latest.volume,7);
    const count=calls.length;
    await loader.load('006208','fake-token',tf,20,now);
    assert.equal(calls.length,count+1,'only current session reloaded');
  }
  assert.deepEqual([...new Set(calls.map(c=>c.tf))],['5','15','60']);
  const prior=await loader.anchors('006208','fake-token','2026-12-29',now);
  assert.equal(prior.prior.high,202.1);assert.equal(prior.or60.open,200);
  const early=await loader.load('006208','fake-token','5',5,new Date('2026-12-29T09:07:00+08:00'));
  assert.equal(early.source,'intraday');assert.equal(early.forming,true);
  const denied=M.createLoader(async()=>new Response('',{status:403}));
  await assert.rejects(denied.load('006208','x','5',5,now),/403/);
  console.log('MTF unit PASS: native windows, 20 sessions, cache, bounds, cumulative VWAP, OR60, timing, errors');
})().catch(e=>{console.error(e);process.exitCode=1;});
