/*
 * ============================================================================
 *  pine.js — real Pine Script via PineTS (LuxAlgo, open-source, AGPL-3.0)
 * ----------------------------------------------------------------------------
 *  Loads the vendored browser build (vendor/pinets.min.browser.es.js, v0.13.1,
 *  license in vendor/PINETS-LICENSE.txt) and runs native Pine v5/v6 indicator
 *  code against YOUR candles. No server round-trip, no TradingView account.
 *
 *  API used (verified against PineTS README + live in this app):
 *    const ts = new PineTS([{open,high,low,close,volume,openTime(ms)}, ...])
 *    const { plots } = await ts.run(pineSource)
 *    plots["My Plot"].data  -> [{value, time(ms), title, options:{color,style}}]
 *  Overlay vs sub-pane comes from the script's indicator(overlay=...) flag.
 *  Protected/invite-only TradingView scripts can't run anywhere except TV
 *  (their source is hidden) — open-source Pine from the community works as-is.
 * ============================================================================
 */
window.AM = window.AM || {};
(function (AM) {
  let modPromise = null;

  const loadModule = () => {
    if (!modPromise) {
      const url = new URL('vendor/pinets.min.browser.es.js', document.baseURI).href;
      modPromise = import(url);
    }
    return modPromise;
  };

  function parseTitle(code) {
    const m = String(code).match(/\b(?:indicator|strategy)\s*\(\s*["']([^"']+)["']/);
    return m ? m[1] : 'Pine script';
  }
  function parseOverlay(code) {
    // Only the indicator(...) call decides: overlay=false => own pane, else price pane.
    // (A naive whole-file regex would match "overlay=false" inside comments!)
    const src = String(code).replace(/^\s*\/\/.*$/gm, '');
    const m = src.match(/\bindicator\s*\(([\s\S]*?)\)/);
    const args = m ? m[1] : '';
    return !/overlay\s*=\s*false/.test(args);
  }

  async function run(code, candles) {
    const mod = await loadModule();
    const PineTS = mod.PineTS;
    if (!PineTS) throw new Error('PineTS failed to load (vendor/pinets.min.browser.es.js)');
    const input = candles.map((c) => ({ open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v, openTime: c.t * 1000 }));
    const ts = new PineTS(input);
    try { ts.setMaxLoops?.(500000); ts.setExecutionTimeout?.(8000); } catch { /* older/newer API — defaults are fine */ }
    const res = await ts.run(String(code));
    const plotsObj = (res && res.plots) || res || {};
    const timeIdx = new Map(input.map((c, i) => [c.openTime, i]));
    const series = [];
    let drawingObjects = 0;
    for (const [key, plot] of Object.entries(plotsObj)) {
      if (key.startsWith('__')) {  // __labels__/__lines__/__boxes__/__tables__...
        const d = plot?.data;
        if (Array.isArray(d)) for (const bar of d) if (Array.isArray(bar)) drawingObjects += bar.length;
        continue;
      }
      const data = plot?.data || plot;
      if (!Array.isArray(data)) continue;
      const values = new Array(input.length).fill(NaN);
      data.forEach((d, i) => {
        if (d == null) return;
        const v = typeof d === 'number' ? d : (d.value == null ? NaN : Number(d.value));
        let at = i;
        if (d && typeof d === 'object' && d.time != null && timeIdx.has(d.time)) at = timeIdx.get(d.time);
        if (at >= 0 && at < values.length) values[at] = v;
      });
      if (!values.some(Number.isFinite)) continue;
      series.push({
        name: plot.title || key,
        values,
        color: plot.options?.color || null,
        style: plot.options?.style || 'line',
        width: plot.options?.linewidth || 1.4,
      });
    }
    return { title: parseTitle(code), overlay: parseOverlay(code), series, drawingObjects };
  }

  AM.Pine = { run, parseTitle };
})(window.AM);
