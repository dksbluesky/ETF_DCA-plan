/* Read-only, native Fugle chart data. Never shares daily strategy caches. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MtfChart = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const BASE = 'https://api.fugle.tw/marketdata/v1.0/stock';
  const DAY = 86400000;
  const tz = 'Asia/Taipei';
  const date = value => new Intl.DateTimeFormat('en-CA', {timeZone:tz, year:'numeric',month:'2-digit',day:'2-digit'}).format(value);
  const ymdShift = (s,n) => new Date(Date.parse(s+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
  const clock = value => new Intl.DateTimeFormat('en-GB', {timeZone:tz,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(value);
  const stamp = seconds => date(new Date(seconds*1000))+' '+clock(new Date(seconds*1000));
  const ranges = [5,10,20];
  const frames = ['5','15','60'];
  const normalize = (raw,tf) => {
    if (!Array.isArray(raw)) throw new Error('Fugle 回應缺少 K 線陣列');
    const rows = new Map();
    for (const c of raw) {
      if (typeof c.date !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(c.date)) throw new Error('分 K 時區缺失');
      const time = Date.parse(c.date)/1000;
      const b = {time, session:date(new Date(time*1000)),open:c.open,high:c.high,low:c.low,close:c.close,volume:c.volume,average:c.average};
      if (!Number.isSafeInteger(time) || ![b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite) ||
          b.low <= 0 || b.high < Math.max(b.open,b.close,b.low) || b.low > Math.min(b.open,b.close) || b.volume < 0) throw new Error('Fugle K 線價量格式無效');
      const h = clock(new Date(time*1000));
      if (h < '09:00' || h > '13:30') continue;
      rows.set(time,b);
    }
    return [...rows.values()].sort((a,b)=>a.time-b.time);
  };
  const sessions = bars => [...new Set(bars.map(b=>b.session))];
  function sliceSessions(bars,count) {
    const dates = sessions(bars).slice(-count);
    return {bars:bars.filter(b=>dates.includes(b.session)),dates};
  }
  // Native average is cumulative from the session open, not the candle's average.
  // Missing average is left absent, not replaced with an estimated VWAP.
  function sessionVwap(bars) {
    return bars.map(b=>Number.isFinite(b.average)&&b.average>0?{time:b.time,value:b.average}:{time:b.time});
  }
  function completed(bar,tf,now) {
    const start = bar.time*1000;
    if (bar.session < date(now)) return true;
    if (bar.session > date(now)) return false;
    const close = Date.parse(bar.session+'T13:30:00+08:00');
    const end = start===close?close+60000:Math.min(close,start+Number(tf)*60000);
    return now.getTime() >= end+5000;
  }
  // VWAP is cumulative as of the candle's effective end, not its start.
  // 5M/15M have a separate 13:30 match; native 60M includes it in 13:00.
  // Partial live candles have no confirmed end-value; never compare them as completed.
  function vwapAsOf(bar,tf,now,forming=false) {
    if(forming)return null;
    const start=bar.time,auction=Date.parse(bar.session+'T13:30:00+08:00')/1000;
    if(start===auction)return auction;
    const end=start+Number(tf)*60;
    return Math.min(end,tf==='60'?auction:auction-5*60);
  }
  function priorDaily(raw,session) {
    const rows=raw.filter(c=>typeof c.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(c.date) && c.date<session &&
      Number.isFinite(c.high)&&Number.isFinite(c.low)&&c.high>=c.low).sort((a,b)=>a.date.localeCompare(b.date));
    return rows.at(-1)||null;
  }
  function openingRange60(bars,session,now) {
    if (date(now)===session && clock(now)<'10:00') return null;
    const b=bars.find(c=>c.session===session&&clock(new Date(c.time*1000))==='09:00');
    return b&&completed(b,'60',now)?b:null;
  }
  function createLoader(request=(...args)=>fetch(...args)) {
    const historyCache = new Map();
    let lastKey;
    function resetIfKeyChanged(key){ if(lastKey!==key){historyCache.clear();lastKey=key;} }
    async function get(ticker,key,kind,params,signal,allow404=false) {
      const url=BASE+'/'+kind+'/candles/'+encodeURIComponent(ticker)+'?'+new URLSearchParams(params);
      const res=await request(url,{headers:{'X-API-KEY':key},signal,cache:'no-store'});
      if (allow404&&res.status===404) return [];
      if (!res.ok) throw new Error('Fugle HTTP '+res.status);
      const json=await res.json();
      if (json.symbol && json.symbol!==ticker) throw new Error('Fugle 標的與請求不符');
      if (json.timeframe && String(json.timeframe)!==String(params.timeframe)) throw new Error('Fugle 時框與請求不符');
      if(!Array.isArray(json.data)) throw new Error('Fugle 回應缺少資料');
      return json.data;
    }
    async function load(ticker,key,tf,count,now=new Date(),signal) {
      if (!frames.includes(tf)||!ranges.includes(count)) throw new Error('不支援的分鐘時框或範圍');
      if (!key) throw new Error('請先至設定輸入 Fugle API Key');
      resetIfKeyChanged(key);
      const today=date(now), yesterday=ymdShift(today,-1);
      // Extra sessions warm EMA50, even for a short range on 60M.
      const lookback=count===20?60:count===10?42:35;
      const start=ymdShift(today,-lookback);
      const cacheKey=[ticker,tf,today,lookback].join('|');
      let historical=historyCache.get(cacheKey);
      if (!historical) {
        const raw=[];
        for(let from=start;from<=yesterday;) {
          const to=ymdShift(from,6)>yesterday?yesterday:ymdShift(from,6);
          raw.push(...await get(ticker,key,'historical',{timeframe:tf,from,to,sort:'asc'},signal,true));
          from=ymdShift(to,1);
        }
        historical=normalize(raw,tf).filter(b=>b.session<=yesterday);
        if(signal?.aborted) throw new Error('已取消');
        historyCache.set(cacheKey,historical);
        if(historyCache.size>24) historyCache.delete(historyCache.keys().next().value);
      }
      let current=[], source='historical', warning='';
      // Historical data is authoritative only after publication. Prefer it after 16:30.
      if(clock(now)>='16:35'){
        try{
          current=normalize(await get(ticker,key,'historical',{timeframe:tf,from:today,to:today,sort:'asc'},signal,true),tf).filter(b=>b.session===today);
        }catch(e){ if(signal?.aborted)throw e; warning=e.message; }
      }
      if(!current.length && clock(now)>='09:00'){
        try{
          current=normalize(await get(ticker,key,'intraday',{timeframe:tf,sort:'asc'},signal,true),tf).filter(b=>b.session===today);
          if(current.length)source='intraday';
        }catch(e){if(signal?.aborted)throw e;warning=e.message;}
      }
      const all=[...historical,...current].sort((a,b)=>a.time-b.time);
      const visible=sliceSessions(all,count);
      if(!visible.bars.length)throw new Error(warning||'找不到分鐘 K 線；不以日線或合成資料替代');
      return {all,...visible,source,warning,requested:count,latest:visible.bars.at(-1),today,forming:source==='intraday'&&!completed(visible.bars.at(-1),tf,now)};
    }
    async function anchors(ticker,key,session,now,signal,hourBars) {
      const raw=await get(ticker,key,'historical',{timeframe:'D',from:ymdShift(session,-20),to:ymdShift(session,-1),sort:'asc'},signal,true);
      const prior=priorDaily(raw,session);
      let hour=hourBars;
      if(!hour){
        const historical=session<date(now)||clock(now)>='16:35';
        hour=normalize(await get(ticker,key,historical?'historical':'intraday',
          historical?{timeframe:'60',from:session,to:session,sort:'asc'}:{timeframe:'60',sort:'asc'},signal,true),'60');
        if(!hour.length&&session===date(now)&&historical)
          hour=normalize(await get(ticker,key,'intraday',{timeframe:'60',sort:'asc'},signal,true),'60');
      }
      return {prior,or60:openingRange60(hour,session,now)};
    }
    return {load,anchors};
  }
  return {normalize,stamp,date,clock,ymdShift,sessions,sliceSessions,sessionVwap,completed,vwapAsOf,priorDaily,openingRange60,createLoader};
});
