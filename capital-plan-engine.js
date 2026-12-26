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
    const known = verifiedCalendar && new Set(verifiedCalendar.days || verifiedCalendar);
    const through = verifiedCalendar && (verifiedCalendar.through || verifiedCalendar.at(-1));
    for (let t = +date(start); t < +date(end); t += DAY) {
      const s = iso(new Date(t)), w = new Date(t).getUTCDay();
      if (known && s <= through ? known.has(s) : w !== 0 && w !== 6) out.push(s);
    }
    return out;
  }
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const finiteOr = (n, fallback) => Number.isFinite(n) ? n : fallback;
  const fmtPctLabel = n => String(+(n * 100).toFixed(2));
  function scenarioSet(ret, depth, timing, opts) {
    const d = clamp(depth, 0, .95);
    const o = opts || {};
    const downDecline = clamp(finiteOr(o.downDecline, .2), 0, .99);
    const sidewaysAmplitude = clamp(finiteOr(o.sidewaysAmplitude, .1), 0, .95);
    const sidewaysCycles = Number.isFinite(o.months) && o.months > 0 ? Math.max(2, Math.round(o.months / 3)) : undefined;
    const sidewaysLabel = sidewaysAmplitude === 0 ? '橫盤 0%' : `橫盤 ±${fmtPctLabel(sidewaysAmplitude)}%`;
    const downLabel = downDecline === 0 ? '下行 0%' : `下行 −${fmtPctLabel(downDecline)}%`;
    return [
      { id:'selected', label:'選定路徑 Selected', returnTotal:ret, depth:d, timing:clamp(timing, .01, .99) },
      { id:'steady', label:'平穩 Steady', returnTotal:ret, depth:0, timing:.5 },
      ...['early','middle','late'].flatMap((name,i) => [d, clamp(d * 1.5,0,.95)].map((v,j) => ({ id:`${name}-${j}`, label:`${['早','中','晚'][i]}期回落 ${Math.round(v*100)}%`, returnTotal:ret, depth:v, timing:[.2,.5,.8][i] }))),
      { id:'sideways', label:sidewaysLabel, returnTotal:0, depth:0, timing:.5, mode:'sideways', amplitude:sidewaysAmplitude, cycles:sidewaysCycles },
      { id:'down', label:downLabel, returnTotal:downDecline === 0 ? 0 : -downDecline, depth:0, timing:.5 }
    ];
  }
  function prices(count, reference, path) {
    if (path && path.mode === 'sideways') {
      const amp = clamp(finiteOr(path.amplitude, .1), 0, .95);
      const cycles = Math.max(1, Math.round(finiteOr(path.cycles, Math.max(2, Math.round(count / 65)))));
      const out = [];
      for (let i = 0; i < count; i++) {
        if (count <= 1 || i === 0 || i === count - 1) out.push(reference);
        else out.push(reference * (1 + amp * Math.sin(2 * Math.PI * cycles * i / (count - 1))));
      }
      return out;
    }
    const endpoint = Math.max(.01, 1 + path.returnTotal), out = [];
    for (let i=0;i<count;i++) {
      const x = count === 1 ? 0 : i/(count-1), width=.2;
      const t=clamp(path.timing,.01,.99);
      const envelope=Math.max(0,Math.min(1,x/t,(1-x)/(1-t)));
      const notch = path.depth * Math.max(0, 1 - Math.abs(x-t)/width) * envelope;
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
    let cash=0, buyingCash=0, shares=0, contributed=0, units=0, nav=1, lastPeriod=-1, bought=false;
    let signal=null, interestTotal=0, dividendTotal=0, feesTotal=0;
    const history=[], timeline=[], navs=[];
    for(let i=0;i<dates.length;i++) {
      const p=periods[i], price=px[i], day=dates[i];
      // Interest belongs to prior cash and accrues before today's external deposit.
      if(i>0 && input.cashInterest>0) { const elapsed=(+date(day)-+date(dates[i-1]))/DAY; const earned=cash*input.cashInterest*elapsed/365; cash+=earned; interestTotal+=earned; }
      if (p!==lastPeriod) {
        lastPeriod=p; bought=false; signal=null;
        const deposit=deposits[p], tranche=strategy==='lump' ? total : p===N-1 ? total-total/N*(N-1) : total/N;
        cash+=deposit; contributed+=deposit; buyingCash+=tranche;
        if(deposit) timeline.push({day,period:p+1,type:'deposit',amount:deposit});
        if(i===0) { units=contributed; nav=1; }
        else { const before=shares*price+cash-deposit; units+=deposit/(before/units || 1); }
      }
      const periodEnd=i===dates.length-1 || periods[i+1]!==p;
      const eligible=strategy==='lump' ? i===0 : strategy==='fixed' ? (i===0 || periods[i-1]!==p) : (signal!==null || periodEnd);
      if(eligible && !bought) {
        // Only released principal and its unused remainder may fund purchases.
        // Interest and dividends remain cash for both funding paths.
        let amount=Math.min(cash,buyingCash), count=Math.max(0,Math.floor(amount/price));
        while(count>0 && count*price+fee(count*price,input.feeRate,input.minFee)>amount+1e-8) count--;
        if(count>0) {
          const gross=count*price, charge=fee(gross,input.feeRate,input.minFee);
          cash-=gross+charge; buyingCash-=gross+charge; shares+=count; feesTotal+=charge;
          timeline.push({day,period:p+1,type:'buy',shares:count,price,fee:charge,reason:strategy==='dynamic'?(signal!==null?`前收盤回落 ${Math.round(signal*100)}%`:'期末補買'):''});
        }
        bought=true;
      }
      // Synthetic monthly dividend entitlement is evaluated after that period's purchase.
      // A period with no shares has zero entitlement. Dividends remain cash.
      if(input.dividendYield>0 && periodEnd) {
        const dividend=shares*price*input.dividendYield/12; cash+=dividend; dividendTotal+=dividend;
        timeline.push({day,period:p+1,type:'dividend',amount:dividend});
      }
      const value=shares*price+cash;
      nav=value/units;
      history.push({day,price,cash,shares,contributed,equity:value,nav});
      navs.push(nav);
      // Only completed closes may create a signal for the next session.
      const hi=Math.max(...px.slice(Math.max(0,i-59),i+1));
      const fall=1-price/hi;
      signal=fall>=input.trigger10 ? input.trigger10 : fall>=input.trigger5 ? input.trigger5 : null;
      if(strategy==='dynamic' && !bought && signal!==null) timeline.push({day,period:p+1,type:'signal',amount:fall});
    }
    const terminal=history[history.length-1], saleGross=shares*terminal.price;
    const exitFee=fee(saleGross,input.exitFeeRate,input.exitMinFee), exitTax=saleGross*input.exitTaxRate;
    const net=terminal.equity-exitFee-exitTax;
    return {funding,strategy,path,dates,history,timeline,shares,cash,contributed,terminalAssets:net,profit:net-contributed,portfolioMDD:drawdown(navs),investedMDD:drawdown(px),feesTotal,interestTotal,dividendTotal,exitFee,exitTax,calendarApprox:!calendar || dates.some(d=>d>calendar.through)};
  }
  function compare(input, calendar) {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(input.start) || !(input.budget>0) || !(input.reference>0)) throw Error('Enter positive budget and manual reference price');
    const paths=scenarioSet(input.returnTotal,input.depth,input.timing,{downDecline:input.downDecline,sidewaysAmplitude:input.sidewaysAmplitude,months:input.months}), selected=paths[0];
    const funding=input.funding==='compare'?['upfront','monthly']:[input.funding];
    const strategies=['lump','fixed','dynamic'];
    const results={};
    for(const s of strategies) for(const f of funding) {
      if(s==='lump' && f==='monthly' && input.months>1) continue;
      const key=`${s}-${f}`;
      results[key]=simulate(input,f,s,selected,calendar);
      const profits=paths.map(p=>p.id==='selected'?results[key].profit:simulate(input,f,s,p,calendar).profit).sort((a,b)=>a-b);
      const mid=Math.floor(profits.length/2);
      results[key].range={min:profits[0],median:profits.length%2?profits[mid]:(profits[mid-1]+profits[mid])/2,max:profits[profits.length-1]};
    }
    return {paths,results};
  }
  root.CapitalPlanEngine={addMonths,sessions,scenarioSet,prices,simulate,compare};
  if(typeof module!=='undefined') module.exports=root.CapitalPlanEngine;
})(typeof window!=='undefined'?window:globalThis);
