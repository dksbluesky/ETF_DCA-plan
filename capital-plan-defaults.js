/* Dated public fallback facts for the Capital Plan only. No account or portfolio access. */
(function(root){
'use strict';
const SEEDS={
 '006208':{close:200.95,date:'2026-12-24',url:'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=20261201&response=html&stockNo=006208',className:'台股 ETF',tax:.001,distribution:8.63,distributionAsOf:'2026-12-10',distributionUrl:'https://www.twse.com.tw/zh/ETFortune-institute/etfInfo/006208',distributionBasis:'分割前每單位，2026 已發放 4.75 + 3.88'},
 '00878':{close:27.71,date:'2026-12-24',url:'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=20261201&response=html&stockNo=00878',className:'台股 ETF',tax:.001,distribution:3.34,distributionAsOf:'2026-12-11',distributionUrl:'https://www.twse.com.tw/zh/ETFortune-institute/etfInfo/00878',distributionBasis:'2026 已發放每單位 0.42 + 0.66 + 1.01 + 1.25'},
 '2330':{close:2120,date:'2026-12-24',url:'https://www.twse.com.tw/rwd/en/afterTrading/STOCK_DAY?date=20261210&response=html&stockNo=2330',className:'普通台股',tax:.003,distribution:24.00008401,distributionAsOf:'2026-10-08',distributionUrl:'https://investor.tsmc.com/schinese/dividends',distributionBasis:'近 12 個月已支付約 NT$24.00008401：2026/01、04、07、10；不含 2026/12 除息、2027/01 才支付之 NT$7'}
};
// Planned dates may change. Replace only from a dated issuer notice; never infer a split ratio.
const SPLITS={'006208':{suspendFrom:'2027-02-17',resumeFrom:'2027-02-23',url:'https://www.fubon.com/financialholdings/news/news_1261218_593222.htm'}};
const CLOSED_DATES=new Set(['2026-12-25','2027-01-01']); // Published TWSE closures only.
const validDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
function completedToday(now=new Date()){const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',hourCycle:'h23'}).format(now));return hour>=16;}
function completed(candles,today,allowToday=false){return (Array.isArray(candles)?candles:[]).filter(c=>{const d=String(c.date||'').slice(0,10),weekday=validDate(d)&&![0,6].includes(new Date(d+'T00:00:00Z').getUTCDay());return weekday&&!CLOSED_DATES.has(d)&&(d<today||d===today&&allowToday)&&Number.isFinite(Number(c.close))&&Number(c.close)>0;}).map(c=>({date:String(c.date).slice(0,10),close:Number(c.close)})).sort((a,b)=>b.date.localeCompare(a.date))[0]||null;}
function stale(day,today){return (Date.parse(today+'T00:00:00Z')-Date.parse(day+'T00:00:00Z'))/86400000>7;}
function newer(found,prior){return found&&(!prior||found.date>=prior.date)?found:prior||null;}
function splitActive(ticker,today){const x=SPLITS[ticker];return !!x&&today>=x.suspendFrom;}
function compatible(ticker,close,today){const x=SPLITS[ticker];return !!close&&(!x||today<x.suspendFrom||close.date>=x.resumeFrom);}
async function fetchClose(ticker,today,key,fetcher=fetch){
 if(!key||!/^\d{4,6}[A-Z]?$/.test(ticker))return null;
 const to=today,from=new Date(Date.parse(today+'T00:00:00Z')-45*86400000).toISOString().slice(0,10);
 const url=`https://api.fugle.tw/marketdata/v1.0/stock/historical/candles/${encodeURIComponent(ticker)}?timeframe=D&from=${from}&to=${to}`;
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 let data;
 try{const response=await fetcher(url,{headers:{'X-API-KEY':key},signal:controller.signal});
   if(!response.ok)throw Error(`Fugle HTTP ${response.status}`);
   data=await response.json();
 }finally{clearTimeout(timer);}
 const close=completed(data.data,today,completedToday());
 return compatible(ticker,close,today)?{...close,kind:'fugle',source:'Fugle 已完成日線收盤',url:'https://developer.fugle.tw'}:null;
}
function fallback(ticker,today,allowToday=completedToday()){const x=SEEDS[ticker];return x&&compatible(ticker,x,today)&&(x.date<today||x.date===today&&allowToday)?{date:x.date,close:x.close,kind:'fallback',source:'TWSE 已核對備援收盤',url:x.url,stale:stale(x.date,today)}:null;}
root.CapitalPlanDefaults={SEEDS,SPLITS,CLOSED_DATES,completedToday,completed,stale,newer,splitActive,compatible,fetchClose,fallback};
if(typeof module!=='undefined')module.exports=root.CapitalPlanDefaults;
})(typeof window!=='undefined'?window:globalThis);
