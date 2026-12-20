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
 *    candles: Dhan (real-time, if .env) → Yahoo (delayed) via server.mjs
 *             `/api/candles`, with direct Yahoo as a CORS-permitting fallback.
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

  const TF_MAP = {            // app timeframe -> Yahoo interval/range (direct fallback)
    '1m':  { interval: '1m', range: '5d'  },
    '2m':  { interval: '2m', range: '5d'  },
    '3m':  { interval: '5m', range: '5d'  },
    '5m':  { interval: '5m', range: '5d'  },
    '15m': { interval: '15m', range: '5d'  },
    '30m': { interval: '30m', range: '1mo' },
    '1H':  { interval: '60m', range: '1mo' },
    '4H':  { interval: '60m', range: '3mo' },
    '1D':  { interval: '1d',  range: '6mo' },
    '1W':  { interval: '1wk', range: '2y'  },
    '1M':  { interval: '1mo', range: '5y'  },
  };
  const TF_SECONDS = { '1m': 60, '2m': 120, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1H': 3600, '4H': 14400, '1D': 86400, '1W': 604800, '1M': 2592000 };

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
    return {
      candles: candles.slice(-CFG.maxCandles), source: 'Yahoo feed',
      price: r.meta.regularMarketPrice, prevClose: r.meta.chartPreviousClose, asOf: r.meta.regularMarketTime,
    };
  }

  async function fetchFromServer(symbol, tf, signal) {
    if (!location.protocol.startsWith('http')) throw new Error('server not available (file://)');
    const res = await fetch(`/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}`, { signal });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(j.candles) || !j.candles.length) throw new Error(j.error || ('candles HTTP ' + res.status));
    return {
      candles: j.candles.slice(-CFG.maxCandles), source: j.source || 'Yahoo feed',
      price: j.price ?? j.candles[j.candles.length - 1].c, prevClose: j.prevClose, asOf: j.asOf,
    };
  }

  async function fetchDirectYahoo(symbol, tf, signal) {
    const m = TF_MAP[tf] || TF_MAP['5m'];
    const ticker = yahooTicker(symbol);
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${m.interval}&range=${m.range}&includePrePost=false`, { signal });
    if (!res.ok) throw new Error('Yahoo HTTP ' + res.status);
    return parseYahoo(await res.json());
  }

  /*
   * getCandles(symbol, tf, signal) -> { candles, source, price, prevClose, asOf }
   * Real data only. Cached, deduped, abortable. Rejects if no real source answers.
   */
  AM.getCandles = async function (symbol, tf, signal) {
    const sym = String(symbol).toUpperCase();
    const key = sym + '|' + tf;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CFG.cacheTtlMs) return hit;

    if (inflight.has(key)) return inflight.get(key);

    const p = (async () => {
      const errors = [];
      try {
        // 1) server chain: Dhan real-time (when configured) → Yahoo (delayed)
        try {
          const r = await fetchFromServer(sym, tf, signal);
          const entry = { at: Date.now(), ...r };
          cache.set(key, entry);
          return entry;
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          errors.push(e.message || String(e));
        }
        // 2) direct Yahoo (works if server is not in front, e.g. custom static host with CORS)
        try {
          const r = await fetchDirectYahoo(sym, tf, signal);
          const entry = { at: Date.now(), ...r };
          cache.set(key, entry);
          return entry;
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          errors.push(e.message || String(e));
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
