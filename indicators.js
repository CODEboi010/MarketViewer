/*
 * ============================================================================
 *  indicators.js — your "Pine-like" layer, in plain JavaScript
 * ----------------------------------------------------------------------------
 *  Each indicator is a pure function:  candles -> number[] (aligned to candles,
 *  null/NaN where it has no value yet). No framework, no state.
 *
 *  TO ADD YOUR OWN (this replaces writing Pine from scratch):
 *    1. Write a function at the bottom of this file, e.g.
 *         AM.mySupertrend = (c) => { ... return [...] }
 *    2. Call it inside computeAll() and from app.js when toggled on.
 *  Porting a Pine indicator = rewrite its math in the same shape.
 * ============================================================================
 */
window.AM = window.AM || {};
(function (AM) {
  const closes = (c) => c.map((x) => x.c);

  function sma(values, period) {
    const out = new Array(values.length).fill(NaN);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function ema(values, period) {
    const out = new Array(values.length).fill(NaN);
    const k = 2 / (period + 1);
    let prev = 0;
    for (let i = 0; i < values.length; i++) {
      prev = i === 0 ? values[i] : values[i] * k + prev * (1 - k);
      if (i >= period - 1) out[i] = prev;
    }
    return out;
  }

  // Wilder's RSI (same smoothing Pine uses by default)
  function rsi(values, period) {
    const out = new Array(values.length).fill(NaN);
    if (values.length <= period) return out;
    let gain = 0, loss = 0;
    for (let i = 1; i <= period; i++) {
      const d = values[i] - values[i - 1];
      if (d > 0) gain += d; else loss -= d;
    }
    gain /= period; loss /= period;
    out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    for (let i = period + 1; i < values.length; i++) {
      const d = values[i] - values[i - 1];
      gain = (gain * (period - 1) + Math.max(d, 0)) / period;
      loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
    return out;
  }

  function macd(values, fast, slow, signal) {
    const ef = ema(values, fast), es = ema(values, slow);
    const line = values.map((_, i) => (Number.isNaN(ef[i]) || Number.isNaN(es[i]) ? NaN : ef[i] - es[i]));
    const finite = line.map((v) => (Number.isNaN(v) ? ef[fast] || 0 : v));
    const sig = ema(finite, signal).map((v, i) => (Number.isNaN(line[i]) ? NaN : v));
    const hist = line.map((v, i) => (Number.isNaN(v) || Number.isNaN(sig[i]) ? NaN : v - sig[i]));
    return { line, signal: sig, hist };
  }

  function atr(candles, period) {
    const out = new Array(candles.length).fill(NaN);
    let prev = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i], p = candles[i - 1];
      const tr = p ? Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)) : c.h - c.l;
      prev = i === 0 ? tr : (prev * (period - 1) + tr) / period;
      if (i >= period - 1) out[i] = prev;
    }
    return out;
  }

  // Session VWAP: resets each calendar day (good enough for intraday NSE work)
  function vwap(candles) {
    const out = new Array(candles.length).fill(NaN);
    let pv = 0, vv = 0, day = '';
    for (let i = 0; i < candles.length; i++) {
      const d = new Date(candles[i].t * 1000).toDateString();
      if (d !== day) { day = d; pv = 0; vv = 0; }
      const tp = (candles[i].h + candles[i].l + candles[i].c) / 3;
      pv += tp * candles[i].v; vv += candles[i].v;
      out[i] = vv ? pv / vv : NaN;
    }
    return out;
  }

  // Supertrend band (plots the active band like Pine's supertrend output)
  function supertrend(candles, period, factor) {
    const a = atr(candles, period);
    const hl2 = candles.map((c) => (c.h + c.l) / 2);
    const out = new Array(candles.length).fill(NaN);
    let up = NaN, dn = NaN, prevClose = candles.length ? candles[0].c : 0;
    for (let i = 0; i < candles.length; i++) {
      if (Number.isNaN(a[i])) continue;
      const basicUp = hl2[i] - factor * a[i];
      const basicDn = hl2[i] + factor * a[i];
      up = (Number.isNaN(up) || candles[i].c > up) ? basicUp : Math.max(basicUp, up);
      dn = (Number.isNaN(dn) || candles[i].c < dn) ? basicDn : Math.min(basicDn, dn);
      out[i] = candles[i].c > dn ? up : dn;
      prevClose = candles[i].c;
    }
    return out;
  }

  // Bollinger Bands: middle SMA ± k × population σ
  function bollinger(values, period, mult) {
    const mid = sma(values, period);
    const upper = new Array(values.length).fill(NaN), lower = new Array(values.length).fill(NaN);
    for (let i = period - 1; i < values.length; i++) {
      let s = 0;
      for (let j = i - period + 1; j <= i; j++) s += (values[j] - mid[i]) ** 2;
      const sd = Math.sqrt(s / period);
      upper[i] = mid[i] + mult * sd; lower[i] = mid[i] - mult * sd;
    }
    return { mid, upper, lower };
  }

  // Stochastic %K (smoothed) + %D signal
  function stochastic(candles, kPeriod, smoothK, dPeriod) {
    const raw = new Array(candles.length).fill(NaN);
    for (let i = kPeriod - 1; i < candles.length; i++) {
      let hh = -Infinity, ll = Infinity;
      for (let j = i - kPeriod + 1; j <= i; j++) { hh = Math.max(hh, candles[j].h); ll = Math.min(ll, candles[j].l); }
      raw[i] = hh === ll ? 50 : (candles[i].c - ll) / (hh - ll) * 100;
    }
    const k = sma(raw.map((v, i) => (Number.isNaN(v) ? 50 : v)), smoothK).map((v, i) => (Number.isNaN(raw[i]) ? NaN : v));
    const d = sma(k.map((v) => (Number.isNaN(v) ? 50 : v)), dPeriod).map((v, i) => (Number.isNaN(k[i]) ? NaN : v));
    return { k, d };
  }

  // ADX (Wilder) — trend strength 0..100
  function adx(candles, period) {
    const out = new Array(candles.length).fill(NaN);
    if (candles.length <= period * 2) return out;
    let tr = 0, pdm = 0, ndm = 0, dxs = [];
    const dxAt = new Array(candles.length).fill(NaN);
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i], p = candles[i - 1];
      const up = c.h - p.h, dn = p.l - c.l;
      const pd = (up > dn && up > 0) ? up : 0;
      const nd = (dn > up && dn > 0) ? dn : 0;
      const cur = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
      if (i <= period) { tr += cur; pdm += pd; ndm += nd; }
      else { tr = tr - tr / period + cur; pdm = pdm - pdm / period + pd; ndm = ndm - ndm / period + nd; }
      if (i > period && tr > 0) {
        const pdi = pdm / tr * 100, ndi = ndm / tr * 100;
        dxAt[i] = Math.abs(pdi - ndi) / (pdi + ndi || 1) * 100;
      }
    }
    let prev = NaN;
    for (let i = 0; i < candles.length; i++) {
      if (Number.isNaN(dxAt[i])) continue;
      prev = Number.isNaN(prev) ? dxAt[i] : (prev * (period - 1) + dxAt[i]) / period;
      out[i] = prev;
    }
    return out;
  }

  // Ichimoku (9/26/52, displacement 26) — spans plotted shifted like Pine
  function ichimoku(candles) {
    const n = candles.length;
    const mid = (len) => {
      const a = new Array(n).fill(NaN);
      for (let i = len - 1; i < n; i++) {
        let hh = -Infinity, ll = Infinity;
        for (let j = i - len + 1; j <= i; j++) { hh = Math.max(hh, candles[j].h); ll = Math.min(ll, candles[j].l); }
        a[i] = (hh + ll) / 2;
      }
      return a;
    };
    const tenkan = mid(9), kijun = mid(26), spanBraw = mid(52);
    const spanA = new Array(n).fill(NaN), spanB = new Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const src = i - 26;
      if (src >= 0) {
        if (!Number.isNaN(tenkan[src]) && !Number.isNaN(kijun[src])) spanA[i] = (tenkan[src] + kijun[src]) / 2;
        spanB[i] = spanBraw[src];
      }
    }
    return { tenkan, kijun, spanA, spanB };
  }

  // Parabolic SAR (Wilder) — dots that flip above/below price on trend changes
  function psar(candles, step, maxStep) {
    const n = candles.length, out = new Array(n).fill(NaN);
    if (n < 2) return out;
    let up = candles[1].c >= candles[0].c;
    let af = step, ep = up ? candles[0].h : candles[0].l;
    let sar = up ? candles[0].l : candles[0].h;
    for (let i = 1; i < n; i++) {
      sar = sar + af * (ep - sar);
      if (up) {
        if (candles[i].l < sar) { up = false; sar = ep; ep = candles[i].l; af = step; }
        else {
          if (candles[i].h > ep) { ep = candles[i].h; af = Math.min(maxStep, af + step); }
          sar = Math.min(sar, candles[i - 1].l, candles[i].l);
        }
      } else {
        if (candles[i].h > sar) { up = true; sar = ep; ep = candles[i].h; af = step; }
        else {
          if (candles[i].l < ep) { ep = candles[i].l; af = Math.min(maxStep, af + step); }
          sar = Math.max(sar, candles[i - 1].h, candles[i].h);
        }
      }
      out[i] = sar;
    }
    return out;
  }

  // On-Balance Volume — cumulative signed volume
  function obv(candles) {
    const out = new Array(candles.length).fill(NaN);
    let acc = 0;
    for (let i = 0; i < candles.length; i++) {
      if (i > 0) {
        if (candles[i].c > candles[i - 1].c) acc += candles[i].v;
        else if (candles[i].c < candles[i - 1].c) acc -= candles[i].v;
      }
      out[i] = acc;
    }
    return out;
  }

  // Commodity Channel Index (Lambert): (TP − SMA(TP)) / (0.015 × mean deviation)
  function cci(candles, period) {
    const n = candles.length, out = new Array(n).fill(NaN);
    const tp = candles.map((c) => (c.h + c.l + c.c) / 3);
    const ma = sma(tp, period);
    for (let i = period - 1; i < n; i++) {
      let md = 0;
      for (let j = i - period + 1; j <= i; j++) md += Math.abs(tp[j] - ma[i]);
      md /= period;
      out[i] = md === 0 ? 0 : (tp[i] - ma[i]) / (0.015 * md);
    }
    return out;
  }

  // Floor pivots from the previous calendar day (each bar uses its prior day)
  function pivots(candles) {
    const out = { pp: [], r1: [], s1: [], r2: [], s2: [] };
    let curDay = '', pH = null, pL = null, pC = null, tH = -Infinity, tL = Infinity, prevClose = NaN;
    for (const c of candles) {
      const d = new Date(c.t * 1000).toDateString();
      if (d !== curDay) {
        if (curDay !== '') { pH = tH; pL = tL; pC = prevClose; }
        curDay = d; tH = -Infinity; tL = Infinity;
      }
      const pp = pH == null ? NaN : (pH + pL + pC) / 3;
      out.pp.push(pp);
      out.r1.push(Number.isNaN(pp) ? NaN : 2 * pp - pL);
      out.s1.push(Number.isNaN(pp) ? NaN : 2 * pp - pH);
      out.r2.push(Number.isNaN(pp) ? NaN : pp + (pH - pL));
      out.s2.push(Number.isNaN(pp) ? NaN : pp - (pH - pL));
      tH = Math.max(tH, c.h); tL = Math.min(tL, c.l); prevClose = c.c;
    }
    return out;
  }

  /*
   * computeAll — memoized. Recomputes ONLY when the data version changes,
   * never on pan/zoom/hover. This is the single most important perf rule:
   * math on data-change, rendering on pixels-change. They are separate.
   */
  let memoKey = '', memoResult = null, memoVersion = -1;
  AM.computeAll = function (candles, enabled, version, prefs = {}) {
    const key = JSON.stringify(enabled) + '|' + JSON.stringify(prefs) + '|' + candles.length + '|' + (candles[0]?.t || 0);
    if (key === memoKey && version === memoVersion && memoResult) return memoResult;
    const P = window.AM_CONFIG.indicators;
    const I = prefs || {};
    const cl = closes(candles);
    const r = {};
    if (enabled.ema)   r.emaFast = ema(cl, I.ema?.fast || P.emaFast);
    if (enabled.ema)   r.emaSlow = ema(cl, I.ema?.slow || P.emaSlow);
    if (enabled.vwap)  r.vwap = vwap(candles);
    if (enabled.st)    r.supertrend = supertrend(candles, I.st?.period || P.atrPeriod, I.st?.factor || P.stFactor);
    if (enabled.bb)    r.bb = bollinger(cl, I.bb?.period || P.bbPeriod || 20, I.bb?.mult || P.bbMult || 2);
    if (enabled.ich)   r.ichimoku = ichimoku(candles);
    if (enabled.piv)   r.pivots = pivots(candles);
    if (enabled.rsi)   r.rsi = rsi(cl, I.rsi?.period || P.rsiPeriod);
    if (enabled.stoch) r.stoch = stochastic(candles, I.stoch?.k || 14, I.stoch?.smooth || 3, I.stoch?.d || 3);
    if (enabled.adx)   r.adx = adx(candles, I.adx?.period || P.rsiPeriod);
    if (enabled.macd)  r.macd = macd(cl, I.macd?.fast || P.macdFast, I.macd?.slow || P.macdSlow, I.macd?.signal || P.macdSignal);
    if (enabled.sma200) r.sma200 = sma(cl, I.sma200?.period || 200);
    if (enabled.psar)  r.psar = psar(candles, I.psar?.step || 0.02, I.psar?.max || 0.2);
    if (enabled.atr)   r.atr = atr(candles, I.atr?.period || 14);
    if (enabled.obv)   r.obv = obv(candles);
    if (enabled.cci)   r.cci = cci(candles, I.cci?.period || 20);
    memoKey = key; memoVersion = version; memoResult = r;
    return r;
  };

  // Public toolbox for your own indicators (see below)
  AM.indicators = { sma, ema, rsi, macd, vwap, supertrend, bollinger, stochastic, adx, ichimoku, pivots, atr, psar, obv, cci };

  /* --------------------------------------------------------------------------
   *  YOUR CUSTOM INDICATOR GOES HERE — example (uncomment, tweak, enjoy):
   *
   *  AM.myIndicator = function (candles) {
   *    const cl = candles.map(c => c.c);
   *    const fast = AM.sma ? ... : null;   // reuse helpers above if exported
   *    return cl.map((v, i) => v * 1.001); // e.g. a +% offset band
   *  };
   * ------------------------------------------------------------------------ */
})(window.AM);
