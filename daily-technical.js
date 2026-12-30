/* Shared daily-only reference model. No trading strategy writes. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.DailyTechnical=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  function computeDailyTechnical(completedBars){
    const technicalBars=completedBars.slice(-60);
    const dates=completedBars.map(b=>b.time);
    const highs=[],lows=[];
    for(let i=2;i<technicalBars.length-2;i++){
      const bar=technicalBars[i];
      if([1,2].every(n=>bar.high>=technicalBars[i-n].high&&bar.high>=technicalBars[i+n].high))highs.push(bar);
      if([1,2].every(n=>bar.low<=technicalBars[i-n].low&&bar.low<=technicalBars[i+n].low))lows.push(bar);
    }
    const latestClose=completedBars.at(-1)?.close;
    const resistanceAnchor=[...highs].reverse().find(c=>c.high>latestClose)?.high;
    const resistanceCandidate=resistanceAnchor!=null?Math.max(...highs.map(c=>c.high).filter(high=>high<resistanceAnchor&&high>=resistanceAnchor*.97),-Infinity):null;
    const resistanceLow=resistanceAnchor!=null?Math.max(Number.isFinite(resistanceCandidate)?resistanceCandidate:resistanceAnchor*.985,resistanceAnchor-latestClose*.03):null;
    const supportAnchor=[...lows].reverse().find(c=>c.low<latestClose)?.low;
    const supportCandidate=supportAnchor!=null?Math.min(...lows.map(c=>c.low).filter(low=>low>supportAnchor&&low<=supportAnchor*1.03),Infinity):null;
    const supportHigh=supportAnchor!=null?Math.min(Number.isFinite(supportCandidate)?supportCandidate:supportAnchor*1.015,supportAnchor+latestClose*.03):null;
    const sig=(arr,key)=>arr.filter((b,i)=>{
      const prev=arr[i-1],next=arr[i+1];
      if(!prev&&!next)return false;
      const ref=Math.max(prev?Math.abs(b[key]-prev[key])/prev[key]:0,next?Math.abs(next[key]-b[key])/b[key]:0);
      return ref>=.02;
    });
    const sigHighs=sig(highs,'high'),sigLows=sig(lows,'low');
    const lastTwo=a=>a.length>=2?[a[a.length-2],a[a.length-1]]:null;
    const spanPair=arr=>arr.length>=3?[arr[arr.length-3],arr[arr.length-1]]:lastTwo(arr);
    const hPair=spanPair(sigHighs),lPair=spanPair(sigLows);
    const lowerHighs=sigHighs.length>=2&&sigHighs.at(-1).high<sigHighs.at(-2).high;
    const higherLows=sigLows.length>=2&&sigLows.at(-1).low>sigLows.at(-2).low;
    let state='range',pair=null,priceKey='high';
    if(lowerHighs&&!higherLows){state='down';pair=hPair;priceKey='high';}
    else if(higherLows&&!lowerHighs){state='up';pair=lPair;priceKey='low';}
    else if(lowerHighs&&higherLows){state='turning';pair=hPair;priceKey='high';}
    else if(hPair){pair=hPair;priceKey='high';}
    let trend=null;
    if(pair){
      const [start,end]=pair;
      const startIdx=technicalBars.indexOf(start),endIdx=technicalBars.indexOf(end);
      const slopePerTradingDay=(end[priceKey]-start[priceKey])/Math.max(1,endIdx-startIdx);
      let confirmed=false;
      for(let i=endIdx+1;i<technicalBars.length;i++){
        const linePrice=end[priceKey]+slopePerTradingDay*(i-endIdx),bar=technicalBars[i];
        const touched=priceKey==='high'?bar.high>=linePrice*.995&&bar.close<linePrice:bar.low<=linePrice*1.005&&bar.close>linePrice;
        if(touched){confirmed=true;break;}
      }
      const opp=priceKey==='high'?sigLows:sigHighs,oppKey=priceKey==='high'?'low':'high';
      let channelOffset=null;
      if(opp.length){
        for(const b of opp){
          const idx=technicalBars.indexOf(b);
          if(idx<startIdx)continue;
          const d=b[oppKey]-(start[priceKey]+slopePerTradingDay*(idx-startIdx));
          if(channelOffset==null||(priceKey==='high'?d<channelOffset:d>channelOffset))channelOffset=d;
        }
        if(channelOffset==null)channelOffset=0;
      }
      trend={state,confirmed,priceKey,anchorA:{date:start.time,price:start[priceKey]},anchorB:{date:end.time,price:end[priceKey]},slopePerTradingDay,channelOffset};
    }
    return {asOfDate:dates.at(-1)||null,dates,trend,resistance:resistanceAnchor==null?null:{low:resistanceLow,high:resistanceAnchor},support:supportAnchor==null?null:{low:supportAnchor,high:supportHigh}};
  }
  // Merge only observed session dates; weekend/holiday calendar days never become bars.
  function projectDailyTechnical(model,minuteBars,clock){
    const ordinal=new Map(model.dates.map((d,i)=>[d,i]));
    const sessions=[...new Set(minuteBars.map(b=>b.session))].sort();
    // Preserve the exact original ordinal between daily anchors; do not insert a
    // missing session inside the daily model and silently distort its slope.
    const before=sessions.filter(d=>d<model.dates[0]);
    const after=sessions.filter(d=>d>model.dates.at(-1));
    before.forEach((d,i)=>ordinal.set(d,i-before.length));
    after.forEach((d,i)=>ordinal.set(d,model.dates.length+i));
    if(!model.trend)return {trend:[],channel:[],ordinal};
    const t=model.trend,base=ordinal.get(t.anchorB.date),start=ordinal.get(t.anchorA.date);
    const trend=[],channel=[];
    for(const bar of minuteBars){
      if(!ordinal.has(bar.session))continue;
      const [h,m]=clock(new Date(bar.time*1000)).split(':').map(Number);
      const coord=ordinal.get(bar.session)+(h*60+m-540)/270-.5;
      // Original line starts at anchor A, then extends right. No fabricated setup before A.
      if(coord<start)continue;
      const value=t.anchorB.price+t.slopePerTradingDay*(coord-base);
      trend.push({time:bar.time,value});
      if(t.channelOffset!=null)channel.push({time:bar.time,value:value+t.channelOffset});
    }
    return {trend,channel,ordinal};
  }
  const trendStateLabel={down:'Downtrend',up:'Uptrend',turning:'Turning?',range:'Range'};
  return {computeDailyTechnical,projectDailyTechnical,trendStateLabel};
});
