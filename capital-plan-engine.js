/* Capital Plan: isolated synthetic planning model. No portfolio or network access. */
(function (root) {
  'use strict';
  const DAY = 86400000;
  const iso = d => d.toISOString().slice(0, 10);
  const date = s => new Date(`${s}T00:00:00Z`);
  function addMonths(s, n) {
    const d = date(s), day = d.getUTCDate();
    const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(day, last));
    return iso(first);
  }
  function sessions(start, months, verifiedCalendar) {
    const end = addMonths(start, months), out = [];
    for (let t = +date(start); t < +date(end); t += DAY) {
      const s = iso(new Date(t)), w = new Date(t).getUTCDay();
      if (verifiedCalendar ? verifiedCalendar.includes(s) : w !== 0 && w !== 6) out.push(s);
    }
    return out;
  }
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  function scenarioSet(ret, depth, timing) {
    const d = clamp(depth, 0, .95);
    return [
      { id:'selected', label:'選定路徑 Selected', returnTotal:ret, depth:0, timing:clamp(timing, .05, .95) },
      { id:'steady', label:'平穩 Steady', returnTotal:ret, depth:0, timing:.5 },
      ...['early','middle','late'].flatMap((name,i) => [d, clamp(d * 1.5,0,.95)].map((v,j) => ({ id:`${name}-${j}`, label:`${['早','中','晚'][i]}期回落 ${Math.round(v*100)}%`, returnTotal:ret, depth:v, timing:[.2,.5,.8][i] }))),
      { id:'sideways', label:'橫盤 Sideways', returnTotal:0, depth:0, timing:.5 },
      { id:'down', label:'下行 Down', returnTotal:-Math.min(.5, Math.max(.1, d)), depth:0, timing:.5 }
    ];
  }
  function prices(count, reference, path) {
    const endpoint = Math.max(.01, 1 + path.returnTotal), out = [];
    for (let i=0;i<count;i++) {
      const x = count === 1 ? 0 : i/(count-1), width=.2;
      const notch = path.depth * Math.max(0, 1 - Math.abs(x-path.timing)/width);
      out.push(reference * Math.exp(Math.log(endpoint)*x) * (1-notch));
    }
    return out;
  }
  function fee(amount, rate, min) { return amount > 0 ? Math.max(min, amount*rate) : 0; }
  function drawdown(values) {
    let high=0, worst=0;
    for (const x of values) { high=Math.max(high,x); if(high>0) worst=Math.max(worst,1-x/high); }
    return worst;
  }
  function simulate(input, funding, strategy, path, calendar) {
    const N = input.months, dates=sessions(input.start,N,calendar), px=prices(dates.length,input.reference,path);
    if (!dates.length) throw Error('No simulated sessions in horizon');
    const starts=Array.from({length:N},(_,i)=>addMonths(input.start,i));
    const periods=dates.map(d => { let p=N-1; while(p>0 && d<starts[p]) p--; return p; });
    const total=input.budget, deposits=Array(N).fill(0);
    if(funding==='upfront') deposits[0]=total;
    else for(let i=0;i<N;i++) deposits[i]= i===N-1 ? total-total/N*(N-1) : total/N;
    let cash=0, shares=0, contributed=0, units=0, nav=1, prevValue=0, lastPeriod=-1, bought=false;
    let prevCash=0, signal=null, interestTotal=0, dividendTotal=0, feesTotal=0;
    const history=[], timeline=[], navs=[], invested=[];
    for(let i=0;i<dates.length;i++) {
      const p=periods[i], price=px[i], day=dates[i];
      if (p!==lastPeriod) {
        lastPeriod=p; bought=false; signal=null;
        const deposit=deposits[p]; cash+=deposit; contributed+=deposit;
        if(deposit) timeline.push({day,period:p+1,type:'deposit',amount:deposit});
        if(i===0) { units=contributed; nav=1; }
        else { const before=shares*price+cash-deposit; units+=deposit/(before/units || 1); }
      }
      if(i>0 && input.cashInterest>0) { const elapsed=(+date(day)-+date(dates[i-1]))/DAY; const earned=cash*input.cashInterest*elapsed/365; cash+=earned; interestTotal+=earned; }
      // Synthetic monthly cash dividend: once, on first observed session in each period.
      if(input.dividendYield>0 && (i===0 || p!==periods[i-1])) {
        const dividend=shares*price*input.dividendYield/12; cash+=dividend; dividendTotal+=dividend;
        if(dividend) timeline.push({day,period:p+1,type:'dividend',amount:dividend});
      }
      const periodEnd=i===dates.length-1 || periods[i+1]!==p;
      const eligible=strategy==='lump' ? i===0 : strategy==='fixed' ? (i===0 || periods[i-1]!==p) : (signal!==null || periodEnd);
      if(eligible && !bought) {
        let amount=cash, count=Math.max(0,Math.floor(amount/price));
        while(count>0 && count*price+fee(count*price,input.feeRate,input.minFee)>amount+1e-8) count--;
        if(count>0) {
          const gross=count*price, charge=fee(gross,input.feeRate,input.minFee);
          cash-=gross+charge; shares+=count; feesTotal+=charge;
          timeline.push({day,period:p+1,type:'buy',shares:count,price,fee:charge,reason:strategy==='dynamic'?(signal!==null?`前收盤回落 ${Math.round(signal*100)}%`:'期末補買'):''});
        }
        bought=true;
      }
      const value=shares*price+cash;
      nav=value/units;
      history.push({day,price,cash,shares,contributed,equity:value,nav});
      navs.push(nav); invested.push(shares*price);
      // Only completed closes may create a signal for the next session.
      const hi=Math.max(...px.slice(Math.max(0,i-59),i+1));
      const fall=1-price/hi;
      signal=fall>=input.trigger10 ? input.trigger10 : fall>=input.trigger5 ? input.trigger5 : null;
      if(strategy==='dynamic' && !bought && signal!==null) timeline.push({day,period:p+1,type:'signal',amount:fall});
    }
    const terminal=history[history.length-1], saleGross=shares*terminal.price;
    const exitFee=fee(saleGross,input.exitFeeRate,input.exitMinFee), exitTax=saleGross*input.exitTaxRate;
    const net=terminal.equity-exitFee-exitTax;
    return {funding,strategy,path,dates,history,timeline,shares,cash,contributed,terminalAssets:net,profit:net-contributed,portfolioMDD:drawdown(navs),investedMDD:drawdown(invested),feesTotal,interestTotal,dividendTotal,exitFee,exitTax,calendarApprox:!calendar};
  }
  function compare(input, calendar) {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(input.start) || !(input.budget>0) || !(input.reference>0)) throw Error('Enter positive budget and manual reference price');
    const paths=scenarioSet(input.returnTotal,input.depth,input.timing), selected=paths[0];
    const funding=input.funding==='compare'?['upfront','monthly']:[input.funding];
    const strategies=['lump','fixed','dynamic'];
    const results={};
    for(const s of strategies) for(const f of funding) {
      if(s==='lump' && f==='monthly' && input.months>1) continue;
      const key=`${s}-${f}`;
      results[key]=simulate(input,f,s,selected,calendar);
      const profits=paths.slice(1).map(p=>simulate(input,f,s,p,calendar).profit).sort((a,b)=>a-b);
      results[key].range={min:profits[0],median:profits[Math.floor(profits.length/2)],max:profits[profits.length-1]};
    }
    return {paths,results};
  }
  root.CapitalPlanEngine={addMonths,sessions,scenarioSet,prices,simulate,compare};
  if(typeof module!=='undefined') module.exports=root.CapitalPlanEngine;
})(typeof window!=='undefined'?window:globalThis);
