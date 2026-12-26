/*
 * ============================================================================
 *  data.js — fast, REAL data layer (no synthetic/demo candles)
 * ----------------------------------------------------------------------------
 *  Three rules that fix MarketViewer' slow API waterfall:
 *   1. CACHE with TTL     — same symbol+timeframe is never refetched twice.
 *   2. IN-FLIGHT DEDUPE   — 5 components asking at once = 1 network request.
 *   3. ABORT STALE        — switching symbols cancels the previous fetch,
 *                           so you never render out-of-order responses.
 *  Data chain (all real market data, never generated):
 *    candles: the selected real source (`auto`, Yahoo, NSE charting/history, or Dhan)
 *             via server.mjs `/api/candles`, with direct Yahoo as a
 *             CORS-permitting fallback only for Automatic/Yahoo.
 *    quotes : Dhan → ISM (standalone original or ported) → NSE → Yahoo.
 *  If every real source is unreachable, getCandles() REJECTS with an honest
 *  error — the UI shows it with a Retry button. There is no mock generator.
 * ============================================================================
 */
window.AM = window.AM || {};
(function (AM) {
  const CFG = window.AM_CONFIG;
  const cache = new Map();    // key -> { at, candles, source, price, prevClose, asOf }
  const inflight = new Map(); // key -> Promise (dedupe)
  const SOURCE_KEY = 'am-fast-candle-source-v1';
  const VALID_SOURCES = new Set(['auto', 'yahoo', 'nse', 'dhan']);
  let candleSource = 'auto';
  let sourceRevision = 0;
  try {
    const savedSource = localStorage.getItem(SOURCE_KEY);
    if (VALID_SOURCES.has(savedSource)) candleSource = savedSource;
  } catch { /* storage unavailable */ }

  /* app timeframe -> Yahoo interval/range (direct fallback; mirrors server.mjs).
     Yahoo only has native 1m,2m,5m,15m,30m,60m,1d,1wk,1mo candles, so the
     remaining TradingView intervals are aggregated from real provider bars
     (intraday buckets anchored to the NSE open 09:15 IST, calendar months).
     Ranges are each interval's provider maximum — 'days:N' requests an
     exact N-day window via period1/period2 because Yahoo rejects ranges
     beyond an interval's lookback (sub-hour caps at 60 days, 1m at 7). */
  const TF_MAP = {
    '1m':  { interval: '1m',  range: '7d'  },
    '2m':  { interval: '2m',  range: 'days:59'  },
    '3m':  { interval: '1m',  range: '7d',  step: 180  },
    '5m':  { interval: '5m',  range: 'days:59'  },
    '10m': { interval: '5m',  range: 'days:59', step: 600  },
    '15m': { interval: '15m', range: 'days:59' },
    '30m': { interval: '30m', range: 'days:59' },
    '45m': { interval: '15m', range: 'days:59', step: 2700 },
    '1H':  { interval: '60m', range: '2y' },
    '2H':  { interval: '60m', range: '2y', step: 7200 },
    '3H':  { interval: '60m', range: '2y', step: 10800 },
    '4H':  { interval: '60m', range: '2y', step: 14400 },
    '1D':  { interval: '1d',  range: '10y'  },
    '1W':  { interval: '1wk', range: '10y'  },
    '1M':  { interval: '1mo', range: 'max' },
    '3M':  { interval: '1mo', range: 'max', months: 3  },
    '6M':  { interval: '1mo', range: 'max', months: 6  },
    '12M': { interval: '1mo', range: 'max', months: 12 },
  };
  const TF_SECONDS = {
    '1m': 60, '2m': 120, '3m': 180, '5m': 300, '10m': 600, '15m': 900, '30m': 1800, '45m': 2700,
    '1H': 3600, '2H': 7200, '3H': 10800, '4H': 14400,
    '1D': 86400, '1W': 604800, '1M': 2592000, '3M': 7776000, '6M': 15552000, '12M': 31536000,
  };
  const SESSION_OPEN_UTC_SEC = 13500;   // 09:15 IST in UTC seconds-of-day
  const IST_OFFSET_SEC = 19800;         // +05:30
  function aggCandlesClient(cs, spec) {
    if (spec.step) {
      const out = []; let cur = null, key = null;
      for (const c of cs) {
        const k = Math.floor((c.t - SESSION_OPEN_UTC_SEC) / spec.step);
        if (k !== key) {
          if (cur) out.push(cur);
          key = k; cur = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 };
        } else {
          if (c.h > cur.h) cur.h = c.h;
          if (c.l < cur.l) cur.l = c.l;
          cur.c = c.c; cur.v += c.v || 0;
        }
      }
      if (cur) out.push(cur);
      return out;
    }
    if (spec.months) {
      const out = []; let cur = null, key = null;
      for (const c of cs) {
        const d = new Date((c.t + IST_OFFSET_SEC) * 1000);
        const k = Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / spec.months);
        if (k !== key) {
          if (cur) out.push(cur);
          key = k; cur = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 };
        } else {
          if (c.h > cur.h) cur.h = c.h;
          if (c.l < cur.l) cur.l = c.l;
          cur.c = c.c; cur.v += c.v || 0;
        }
      }
      if (cur) out.push(cur);
      return out;
    }
    return cs;
  }

  /* ---- provider detection: Dhan (real-time) when server has credentials ---- */
  let providerPromise = null;
  AM.getProvider = function () {
    if (!location.protocol.startsWith('http')) return Promise.resolve({ candles: 'yahoo', quotes: 'yahoo' });
    if (!providerPromise) {
      providerPromise = fetch('/api/provider').then((r) => (r.ok ? r.json() : { candles: 'yahoo', quotes: 'yahoo' })).catch(() => ({ candles: 'yahoo', quotes: 'yahoo' }));
    }
    return providerPromise;
  };

  /* Real quotes for many symbols in ONE call (server picks Dhan → ISM → NSE → Yahoo). */
  AM.getQuotes = async function (symbols, signal) {
    if (!location.protocol.startsWith('http')) throw new Error('quotes need server.mjs');
    const res = await fetch(`/api/quotes?symbols=${encodeURIComponent(symbols.join(','))}`, { signal });
    if (!res.ok) throw new Error('quotes HTTP ' + res.status);
    return res.json();
  };

  function yahooTicker(sym) {
    const s = sym.trim().toUpperCase();
    return CFG.symbolMap[s] || (s.includes('.') ? s : s + '.NS');
  }

  AM.candleSources = ['auto', 'yahoo', 'nse', 'dhan'];
  AM.getCandleSource = () => candleSource;
  AM.setCandleSource = (source) => {
    const next = VALID_SOURCES.has(String(source).toLowerCase()) ? String(source).toLowerCase() : 'auto';
    candleSource = next;
    sourceRevision++;
    try { localStorage.setItem(SOURCE_KEY, candleSource); } catch { /* ignore */ }
    // A user-initiated source apply should never reuse bars fetched by the
    // previous selection, even when they clicked Apply without changing it.
    cache.clear();
    return candleSource;
  };

  function yahooRangeParam(range) {
    const s = String(range || '');
    if (s.startsWith('days:')) {
      const days = Number(s.slice(5));
      if (Number.isFinite(days) && days > 0) {
        const p2 = Math.floor(Date.now() / 1000);
        return `period1=${p2 - Math.round(days * 86400)}&period2=${p2}`;
      }
    }
    return `range=${encodeURIComponent(s || '5d')}`;
  }

  function parseYahoo(json) {
    const r = json?.chart?.result?.[0];
    if (!r) throw new Error('no data');
    const q = r.indicators.quote[0];
    const candles = [];
    for (let i = 0; i < (r.timestamp || []).length; i++) {
      if (q.close[i] == null) continue;
      candles.push({ t: r.timestamp[i], o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] || 0 });
    }
    if (!candles.length) throw new Error('empty series');
    /* Corporate-action events (dividend/split marker circles) — Yahoo returns
       them alongside the candles when events=div,split is requested. */
    const ev = r.events || {};
    const dividends = Object.values(ev.dividends || {})
      .map((d) => ({ t: d.date, amount: Number(d.amount) }))
      .filter((d) => Number.isFinite(d.t) && Number.isFinite(d.amount))
      .sort((a, b) => a.t - b.t);
    const splits = Object.values(ev.splits || {})
      .map((s) => ({ t: s.date, ratio: s.splitRatio || ((s.numerator ?? 1) + ':' + (s.denominator ?? 1)) }))
      .filter((s) => Number.isFinite(s.t))
      .sort((a, b) => a.t - b.t);
    return {
      candles: candles.slice(-CFG.maxCandles), source: 'Yahoo feed',
      events: { dividends, splits, currency: r.meta.currency || 'INR' },
      price: r.meta.regularMarketPrice, prevClose: r.meta.chartPreviousClose, asOf: r.meta.regularMarketTime,
    };
  }

  async function fetchFromServer(symbol, tf, signal, source) {
    if (!location.protocol.startsWith('http')) throw new Error('server not available (file://)');
    const res = await fetch(`/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&source=${encodeURIComponent(source)}`, { signal });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(j.candles) || !j.candles.length) throw new Error(j.error || ('candles HTTP ' + res.status));
    return {
      candles: j.candles.slice(-CFG.maxCandles), source: j.source || 'Yahoo feed',
      events: j.events || null,
      price: j.price ?? j.candles[j.candles.length - 1].c, prevClose: j.prevClose, asOf: j.asOf,
    };
  }

  async function fetchDirectYahoo(symbol, tf, signal) {
    const m = TF_MAP[tf];
    if (!m) throw new Error('unsupported timeframe: ' + tf);
    const ticker = yahooTicker(symbol);
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${m.interval}&${yahooRangeParam(m.range)}&includePrePost=false&events=div%2Csplit`, { signal });
    if (!res.ok) throw new Error('Yahoo HTTP ' + res.status);
    const r = parseYahoo(await res.json());
    const candles = aggCandlesClient(r.candles, m);
    return { ...r, candles: candles.slice(-CFG.maxCandles), price: candles[candles.length - 1].c };
  }

  /*
   * getCandles(symbol, tf, signal) -> { candles, source, price, prevClose, asOf }
   * Real data only. Cached, deduped, abortable. Rejects if no real source answers.
   */
  AM.getCandles = async function (symbol, tf, signal, source = candleSource) {
    const sym = String(symbol).toUpperCase();
    source = VALID_SOURCES.has(String(source).toLowerCase()) ? String(source).toLowerCase() : 'auto';
    const key = sym + '|' + tf + '|' + source + '|' + sourceRevision;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CFG.cacheTtlMs) return hit;

    if (inflight.has(key)) return inflight.get(key);

    const p = (async () => {
      const errors = [];
      try {
        // 1) server chain: Dhan real-time (when configured) → Yahoo (delayed)
        try {
          const r = await fetchFromServer(sym, tf, signal, source);
          const entry = { at: Date.now(), ...r };
          cache.set(key, entry);
          return entry;
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          errors.push(e.message || String(e));
        }
        // 2) direct Yahoo is only a fallback for Automatic/Yahoo. A forced
        // NSE or Dhan choice must fail honestly instead of silently switching
        // to another provider.
        if (source === 'auto' || source === 'yahoo') {
          try {
            const r = await fetchDirectYahoo(sym, tf, signal);
            const entry = { at: Date.now(), ...r };
            cache.set(key, entry);
            return entry;
          } catch (e) {
            if (e.name === 'AbortError') throw e;
            errors.push(e.message || String(e));
          }
        }
        throw new Error(`No live data for ${sym} ${tf} — ${errors[0] || 'all sources unreachable'}. ` +
          (location.protocol.startsWith('http') ? 'Retry in a moment.' : 'Run "node server.mjs" and open http://localhost:5173'));
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  };

  AM.clearCache = () => cache.clear();
  AM.tfSeconds = TF_SECONDS;
})(window.AM);
