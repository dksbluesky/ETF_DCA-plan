(function (root) {
  'use strict';
  const number = value => Number.isFinite(value) ? value.toFixed(2) : '—';
  const band = (low, high) => Number.isFinite(low) && Number.isFinite(high) ? `${number(low)}–${number(high)}` : '—';

  function build(result, reference, completedBars, visibleCandles) {
    const close = completedBars.at(-1)?.close;
    const farWait = result.state === 'WAIT' && result.reason === 'POC 距離現價過遠';
    const tone = result.state === 'TRIGGERED' ? 'triggered' : result.state === 'SETUP forming' ? 'forming' : 'wait';
    const action = tone === 'triggered' ? 'TRIGGERED — consider entry'
      : tone === 'forming' ? 'SETUP forming — wait for retest' : 'WAIT — do nothing';
    const distance = Number.isFinite(result.pocDistance)
      ? `${result.pocDistance >= 0 ? '+' : ''}${(result.pocDistance * 100).toFixed(1)}%${farWait ? ' (too far)' : ''}` : '—';
    const entry = result.state === 'TRIGGERED' ? completedBars.find(b => b.time === result.triggerDate)?.close : null;
    const stop = result.state === 'TRIGGERED' ? result.invalidation : null;
    const target = result.state === 'WAIT' ? null : result.target;
    const risk = Number.isFinite(entry) && Number.isFinite(stop) ? entry - stop : null;
    const rr = result.state === 'TRIGGERED' && risk > 0 && Number.isFinite(target) && target > entry
      ? ((target - entry) / risk).toFixed(2) : '—';
    const visibleLow = visibleCandles.length ? Math.min(...visibleCandles.map(b => b.low)) : null;
    const visibleHigh = visibleCandles.length ? Math.max(...visibleCandles.map(b => b.high)) : null;
    const outsideView = result.pocLow != null && (result.pocLow > visibleHigh || result.pocHigh < visibleLow);
    const quality = result.weak ? 'POC 不明顯（低信心）' : result.pocLow == null ? '—' : '日 K 估算';
    return {
      tone,
      conclusion: `Jay signal: ${action}${result.reason ? ` | ${result.reason}` : ''}`,
      priceLine: `Close ${number(close)} | POC ${band(result.pocLow, result.pocHigh)} | ${distance}`,
      tradeLine: `Entry${Number.isFinite(entry) ? ' (trigger close)' : ''} ${number(entry)} | Stop ${number(stop)} | Target ${number(target)} | R:R ${rr}`,
      referenceLine: `Recent reference POC (not a Jay signal): ${reference ? band(reference.pocLow, reference.pocHigh) : '資料不足'} | Value Area ${reference ? band(reference.valueLow, reference.valueHigh) : '—'}`,
      details: `Jay 整理 ${result.rangeFrom || '—'}～${result.rangeTo || '—'}；高低 ${band(result.rangeLow, result.rangeHigh)}；70% Value Area ${band(result.valueLow, result.valueHigh)}；資料截止 ${result.cutoff || '—'}（台北日期，排除當日）；${quality}。` +
        (reference ? `參考區間 ${reference.from}～${reference.to}（最近 10 個已完成交易日，日 K 估算）。` : '') +
        (outsideView ? 'Jay POC 價帶超出目前圖表價格範圍；請切換較長期間查看水平線。' : '') +
        (Number.isFinite(entry) ? 'R:R 以觸發當日收盤價作參考進場價，實際成交價可能不同。' : '')
    };
  }
  const api = { build };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.JayPocDisplay = api;
})(typeof window !== 'undefined' ? window : globalThis);
