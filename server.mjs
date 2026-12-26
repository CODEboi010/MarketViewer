/*
 * server.mjs — local server (Node built-ins only, zero dependencies)
 * ----------------------------------------------------------------------------
 * Serves the static app + data APIs:
 *   GET  /api/chart?ticker=&interval=&range=   Yahoo candles proxy (delayed feed)
 *   GET  /api/quotes?symbols=RELIANCE,TCS      Quote chain: Dhan → NSE → Yahoo
 *   GET  /api/candles?symbol=&tf=&source=      Selected real candle source
 *   GET  /api/candles/dhan?symbol=&tf=         Dhan intraday/daily candles (real-time feed)
 *   GET  /api/provider                         Which providers are active
 *
 * THE DELAY STORY (honest version):
 *  - Yahoo Finance NSE data is ~15 min delayed (exchange rule). No account needed.
 *  - NSE charting OHLCV and nseindia.com quotes behind this proxy may be delayed;
 *    the website often 403s datacenter IPs — wired best-effort.
 *  - DHAN (free demat account + free API token from web.dhan.co → Profile → DhanHQ APIs)
 *    gives REAL-TIME quotes + intraday candles. Set DHAN_CLIENT_ID / DHAN_ACCESS_TOKEN
 *    in .env (see .env.example) and restart. Docs: https://dhanhq.co/docs/v2
 *    Endpoints used (verified in Dhan's official SDK, dhan-oss/DhanHQ-py):
 *      POST https://api.dhan.co/v2/marketfeed/ohlc   { "NSE_EQ": [securityId,...] }
 *      POST https://api.dhan.co/v2/charts/intraday   { securityId, exchangeSegment, instrument, interval, fromDate, toDate }
 *      POST https://api.dhan.co/v2/charts/historical (daily)
 *    Headers: access-token, client-id, Content-Type/Accept: application/json.
 *    Symbol → securityId comes from Dhan's scrip master CSV (28 MB, cached 12 h).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 5173;

/* ---- tiny .env loader (KEY=VALUE per line, no quotes needed) ---- */
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env file — free delayed providers still work */ }

const DHAN = { clientId: process.env.DHAN_CLIENT_ID || '', accessToken: process.env.DHAN_ACCESS_TOKEN || '' };
const dhanConfigured = Boolean(DHAN.clientId && DHAN.accessToken);
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.md': 'text/markdown', '.json': 'application/json' };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const INDEX_NAME = { NIFTY: 'NIFTY 50', BANKNIFTY: 'NIFTY BANK', FINNIFTY: 'NIFTY FIN SERVICE', SENSEX: 'SENSEX' };

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
async function fetchJson(url, opts = {}, timeoutMs = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    const text = await r.text();
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; e.body = text.slice(0, 300); throw e; }
    return JSON.parse(text);
  } finally { clearTimeout(t); }
}

/* ================= Yahoo (delayed, no account) ================= */
/* Single Yahoo chart implementation (query1/query2 failover lives in
   yahooCandlesAny). Supports:
     - range strings ('10y', '7d', …) or 'days:N' for intraday caps that are
       NOT valid range tokens (Yahoo errors if range exceeds the interval's
       lookback, so 5m/15m/30m request an exact N-day window via period1/2)
     - events=div,split — dividends + splits returned alongside the candles
       (the chart's event-marker circles). */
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
async function yahooCandles(ticker, interval, range) {
  return yahooCandlesHost('query1.finance.yahoo.com', ticker, interval, range);
}
const SERVER_ALIAS = { BAJAJ_AUTO: 'BAJAJ-AUTO', M_M: 'M&M', L_T: 'LT' };
function yahooTicker(sym) {
  const map = { NIFTY: '^NSEI', BANKNIFTY: '^NSEBANK', FINNIFTY: '^CNXFIN', SENSEX: '^BSESN', BTC: 'BTC-USD', ETH: 'ETH-USD' };
  const s = String(sym || '').toUpperCase();
  if (map[s]) return map[s];
  return SERVER_ALIAS[s] || (s.includes('.') ? s : s + '.NS');
}
/* ================= Timeframes (full TradingView interval set) =================
   Yahoo only serves a fixed set of native intervals (1m,2m,5m,15m,30m,60m,1d,1wk,1mo),
   so every other TradingView time interval is built by aggregating REAL provider
   candles: intraday buckets are anchored to the NSE session open (09:15 IST =
   03:45 UTC = 13500 s) and calendar intervals group by IST month/quarter/half/year.
   Nothing here is synthetic — each bar's OHLCV comes from provider bars. */
const TF_YAHOO = {
  /* 'days:N' = exact N-day window via period1/period2 (Yahoo rejects ranges
     beyond an interval's lookback; sub-hour intervals cap at 60 days, 1m at 7). */
  '1m':  { interval: '1m',  range: '7d' },
  '2m':  { interval: '2m',  range: 'days:59' },
  '3m':  { interval: '1m',  range: '7d',  step: 180 },
  '5m':  { interval: '5m',  range: 'days:59' },
  '10m': { interval: '5m',  range: 'days:59', step: 600 },
  '15m': { interval: '15m', range: 'days:59' },
  '30m': { interval: '30m', range: 'days:59' },
  '45m': { interval: '15m', range: 'days:59', step: 2700 },
  '1H':  { interval: '60m', range: '2y' },
  '2H':  { interval: '60m', range: '2y', step: 7200 },
  '3H':  { interval: '60m', range: '2y', step: 10800 },
  '4H':  { interval: '60m', range: '2y', step: 14400 },
  '1D':  { interval: '1d',  range: '10y' },
  '1W':  { interval: '1wk', range: '10y' },
  '1M':  { interval: '1mo', range: 'max' },
  '3M':  { interval: '1mo', range: 'max', months: 3 },
  '6M':  { interval: '1mo', range: 'max', months: 6 },
  '12M': { interval: '1mo', range: 'max', months: 12 },
};
const SESSION_OPEN_UTC_SEC = 13500;   // 09:15 IST in UTC seconds-of-day
const IST_OFFSET_SEC = 19800;         // +05:30
/* Group provider bars into fixed intraday buckets (e.g. 15m x 3 -> 45m bars at
   09:15, 10:00, 10:45 ...). Bucket timestamp = first real bar's timestamp. */
function aggIntraday(cs, step) {
  const out = []; let cur = null, key = null;
  for (const c of cs) {
    const k = Math.floor((c.t - SESSION_OPEN_UTC_SEC) / step);
    if (k !== key) {
      if (cur) out.push(cur);
      key = k;
      cur = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 };
    } else {
      if (c.h > cur.h) cur.h = c.h;
      if (c.l < cur.l) cur.l = c.l;
      cur.c = c.c; cur.v += c.v || 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}
/* Group provider bars by calendar months (IST): 3 → quarters, 6 → halves, 12 → years. */
function aggByMonths(cs, months) {
  const out = []; let cur = null, key = null;
  for (const c of cs) {
    const d = new Date((c.t + IST_OFFSET_SEC) * 1000);
    const k = Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / months);
    if (k !== key) {
      if (cur) out.push(cur);
      key = k;
      cur = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 };
    } else {
      if (c.h > cur.h) cur.h = c.h;
      if (c.l < cur.l) cur.l = c.l;
      cur.c = c.c; cur.v += c.v || 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}
function aggregateCandles(cs, spec) {
  if (spec.step) return aggIntraday(cs, spec.step);
  if (spec.months) return aggByMonths(cs, spec.months);
  return cs;
}
async function yahooCandlesAny(ticker, interval, range) {
  let lastErr = null;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      return await yahooCandlesHost(host, ticker, interval, range);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('yahoo: unreachable');
}
function yahooWindowDays(range) {
  const s = String(range || '');
  if (s.startsWith('days:')) return Number(s.slice(5)) || 60;
  const m = s.match(/^(\d+)(d|mo|y)$/);
  if (!m) return 60;
  const n = Number(m[1]);
  return m[2] === 'd' ? n : m[2] === 'mo' ? n * 30 : n * 365;
}
async function yahooCandlesHost(host, ticker, interval, range, windowEndSec = null) {
  const rangeParam = windowEndSec != null
    ? `period1=${Math.round(windowEndSec - yahooWindowDays(range) * 86400)}&period2=${Math.round(windowEndSec)}`
    : yahooRangeParam(range);
  const j = await fetchJson(`https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&${rangeParam}&includePrePost=false&events=div%2Csplit`,
    { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  const r = j.chart?.result?.[0];
  if (!r) throw new Error('yahoo: no result');
  const q = r.indicators.quote[0];
  const candles = [];
  for (let i = 0; i < (r.timestamp || []).length; i++) {
    if (q.close[i] == null) continue;
    candles.push({ t: r.timestamp[i], o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] || 0 });
  }
  if (!candles.length) {
    // Some symbols' Yahoo series simply ENDS months ago (delisted/merged, or
    // Yahoo stopped updating it — e.g. HEG.NS intraday ends 2026-09 while NSE
    // still trades it daily). The requested window (ending now) is then
    // empty even though real bars exist before the end. Retry once with the
    // same window length ENDING at the last real trade (meta time) — still
    // real provider bars with honest timestamps, never fabricated ones.
    const lastTrade = Number(r.meta?.regularMarketTime);
    if (windowEndSec == null && Number.isFinite(lastTrade) && lastTrade > 0 && lastTrade < Date.now() / 1000) {
      try { return await yahooCandlesHost(host, ticker, interval, range, lastTrade); }
      catch { /* Yahoo refuses historical intraday windows (422) — fall through to the honest empty-series error */ }
    }
    throw new Error('yahoo: empty series');
  }
  /* Corporate-action events for the chart's marker circles (Yahoo returns
     them in the same response when events=div,split is requested). */
  const ev = r.events || {};
  const dividends = Object.values(ev.dividends || {})
    .map((d) => ({ t: d.date, amount: Number(d.amount) }))
    .filter((d) => Number.isFinite(d.t) && Number.isFinite(d.amount))
    .sort((a, b) => a.t - b.t);
  const splits = Object.values(ev.splits || {})
    .map((s) => ({ t: s.date, ratio: s.splitRatio || ((s.numerator ?? 1) + ':' + (s.denominator ?? 1)) }))
    .filter((s) => Number.isFinite(s.t))
    .sort((a, b) => a.t - b.t);
  return { candles, dividends, splits, price: r.meta.regularMarketPrice, prevClose: r.meta.chartPreviousClose, asOf: r.meta.regularMarketTime, currency: r.meta.currency || 'INR' };
}

/* ============ jugaad-data: official historical NSE / niftyindices / AMFI =====
   jugaad_fetch.py (repo root; `pip install jugaad-data`) serves real daily data:
     - equity 1D/1W            -> NSE official daily bars (EQ series, VWAP + delivery %)
     - index (all EOD TFs)     -> niftyindices.com daily bars (history reaches 1999)
     - MF-<code> symbols       -> AMFI mutual-fund NAV (NAV is one value per day)
   Python is optional: Automatic mode falls back to Yahoo if this historical
   path fails. Forced NSE mode reports the real failure instead of substituting.
   Cache layers:
     1. cache/jugaad/*.json — span cache: bars for a [from..to] window, refreshed
        by a ~10-day tail fetch at most every 120 s (keeps the last daily bar live);
        a span is rebuilt only when a request needs OLDER data than cached.
     2. jugaad-data's own pickle cache (fixed windows) — repeat Python runs ~free.
   First load of a new symbol pays the provider (≈16 s for 10 y of NSE daily);
   after that it is served from disk. */
const JD_DIR = path.join(ROOT, 'cache', 'jugaad');
const JD_SCRIPT = path.join(ROOT, 'jugaad_fetch.py');
const JD_TAIL_S = 120;                 // live-tail freshness window (seconds)
const JD_TAIL_DAYS = 10;
const EOD_TFS = new Set(['1D', '1W', '1M', '3M', '6M', '12M']);
const JD_SKIP = new Set(['BTC', 'ETH']);   // Yahoo-only symbols (never on NSE)
/* NSE charting (the API used by Bharat-SM-Data 4.x) supplies current/latest
   OHLCV intraday bars. Jugaad remains the historical/EOD provider above. Base
   intervals are aggregated locally for the app's additional timeframes. */
const NSE_CHART_SPECS = {
  '1m': { chartType: 'I', timeInterval: 60 },
  '2m': { chartType: 'I', timeInterval: 60, step: 120 },
  '3m': { chartType: 'I', timeInterval: 60, step: 180 },
  '5m': { chartType: 'I', timeInterval: 300 },
  '10m': { chartType: 'I', timeInterval: 300, step: 600 },
  '15m': { chartType: 'I', timeInterval: 900 },
  '30m': { chartType: 'I', timeInterval: 1800 },
  '45m': { chartType: 'I', timeInterval: 900, step: 2700 },
  '1H': { chartType: 'I', timeInterval: 3600 },
  '2H': { chartType: 'I', timeInterval: 3600, step: 7200 },
  '3H': { chartType: 'I', timeInterval: 3600, step: 10800 },
  '4H': { chartType: 'I', timeInterval: 3600, step: 14400 },
};
let pyProbe = null;                    // Promise<'python'|'py'|null>, checked once
function pythonBin() {
  if (!pyProbe) {
    pyProbe = (async () => {
      for (const bin of ['python', 'py']) {
        try {
          const ok = await new Promise((res, rej) => {
            const p = spawn(bin, ['--version'], { windowsHide: true });
            let out = '';
            p.on('error', rej);
            p.stdout.on('data', (d) => { out += d; });
            p.stderr.on('data', (d) => { out += d; });
            p.on('close', (code) => res(code === 0 || /Python\s+\d/.test(out)));
          });
          if (ok) return bin;
        } catch { /* try next */ }
      }
      return null;
    })().catch(() => null);
  }
  return pyProbe;
}
function runJd(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    pythonBin().then((bin) => {
      if (!bin) return reject(new Error('python not available'));
      let out = '', err = '', settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
      const p = spawn(bin, ['-u', JD_SCRIPT, ...args], { windowsHide: true, cwd: ROOT });
      const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } done(reject, new Error(`jugaad timeout after ${timeoutMs} ms`)); }, timeoutMs);
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      p.on('error', (e) => { clearTimeout(timer); done(reject, e); });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) return done(reject, new Error((err || out || ('jugaad exit ' + code)).slice(0, 300)));
        try {
          const j = JSON.parse(out);
          if (!j.ok) return done(reject, new Error(j.error || 'jugaad failed'));
          done(resolve, j);
        } catch (e) { done(reject, new Error('jugaad bad JSON: ' + String(e.message || e))); }
      });
    }).catch(reject);
  });
}
const jdInflight = new Map();
const isoDay = (s) => new Date(s * 1000).toISOString().slice(0, 10);
async function saveJd(file, obj) {
  try {
    await fs.promises.mkdir(JD_DIR, { recursive: true });
    await fs.promises.writeFile(file, JSON.stringify(obj));
  } catch { /* cache is best-effort */ }
}
/* Span cache: build(fromS,toS) -> bars (t = epoch sec, ascending). Serves any
   window inside the cached span, refreshing only the recent tail so the last
   daily bar stays live; rebuilds (full) only when OLDER data is requested. */
async function jdSpan(kind, id, fromS, toS, build) {
  const safe = String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
  const file = path.join(JD_DIR, `${kind}-${safe}.json`);
  const key = kind + ':' + safe;
  if (jdInflight.has(key)) return jdInflight.get(key);
  const job = (async () => {
    let cached = null;
    try { cached = JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { /* miss */ }
    let bars;
    if (cached && cached.from <= fromS && Math.floor(Date.now() / 1000) - (cached.tailAt || 0) < JD_TAIL_S) {
      bars = cached.bars;
    } else if (cached && cached.from <= fromS) {
      const tailFrom = Math.max(cached.from, (cached.to || fromS) - JD_TAIL_DAYS * 86400);
      const tail = await build(tailFrom, toS);
      const byT = new Map(cached.bars.map((b) => [b.t, b]));
      for (const b of tail) byT.set(b.t, b);
      bars = [...byT.values()].sort((a, b) => a.t - b.t);
      await saveJd(file, { from: cached.from, to: toS, tailAt: Math.floor(Date.now() / 1000), bars });
    } else {
      bars = await build(fromS, toS);
      await saveJd(file, { from: fromS, to: toS, tailAt: Math.floor(Date.now() / 1000), bars });
    }
    return bars.filter((b) => b.t >= fromS && b.t <= toS);
  })().finally(() => jdInflight.delete(key));
  jdInflight.set(key, job);
  return job;
}
const jdStock = (sym) => (f, t) => runJd(['stock', sym, isoDay(f), isoDay(t + 86400)], 120_000).then((j) => j.bars);
const jdIndex = (name) => (f, t) => runJd(['index', name, isoDay(f), isoDay(t + 86400)], 120_000).then((j) => j.bars);
const jdNav = (code, amc) => (f, t) => runJd(['nav', String(code), String(amc), isoDay(f), isoDay(t + 86400)], 180_000).then((j) => j.bars);
/* 'days:N' / 'Ny' / 'Nmo' / 'N' / 'max' -> {fromS,toS} window (seconds). */
function rangeToWindow(range, defRange) {
  const s = String(range || defRange || '10y');
  let days = 3650;
  if (s === 'max') days = 365 * 31;
  else if (s.startsWith('days:')) days = Number(s.slice(5)) || 3650;
  else {
    const m = s.match(/^(\d+)(y|mo|d)$/);
    if (m) days = m[2] === 'y' ? Number(m[1]) * 365 : m[2] === 'mo' ? Number(m[1]) * 30 : Number(m[1]);
  }
  const toS = Math.floor(Date.now() / 1000);
  return { fromS: toS - Math.round(days * 86400), toS };
}
/* Daily bars -> ISO-week bars (IST), timestamp = first trading bar of the week. */
function aggWeekly(cs) {
  const out = []; let cur = null, key = null;
  for (const c of cs) {
    const d = new Date((c.t + IST_OFFSET_SEC) * 1000);
    const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const dow = (new Date(day).getUTCDay() + 6) % 7;              // Mon=0 .. Sun=6
    const thu = day + (3 - dow) * 86400000;                       // Thursday of that week
    const isoYear = new Date(thu).getUTCFullYear();
    const jan4 = Date.UTC(isoYear, 0, 4);
    const k = isoYear * 100 + (1 + Math.round((thu - jan4) / (7 * 86400000)));
    if (k !== key) { if (cur) out.push(cur); key = k; cur = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 }; }
    else { if (c.h > cur.h) cur.h = c.h; if (c.l < cur.l) cur.l = c.l; cur.c = c.c; cur.v += c.v || 0; }
  }
  if (cur) out.push(cur);
  return out;
}
/* End-of-day daily bars -> the requested TF. 1M..12M get MONTHLY base bars
   (the client groups 3/6/12 further — grouping monthly bars is idempotent). */
function eodToTf(bars, tf) {
  if (tf === '1D') return bars;
  if (tf === '1W') return aggWeekly(bars);
  return aggByMonths(bars, 1);
}
/* Dividend/split markers ride along with the Yahoo daily request; cached 24 h
   (they change rarely) because the NSE path doesn't otherwise touch Yahoo. */
const jdEventsMem = new Map();
async function jdYahooEvents(ticker) {
  const hit = jdEventsMem.get(ticker);
  if (hit && Date.now() - hit.at < 86400_000) return hit.ev;
  let ev = null;
  try {
    const y = await yahooCandlesAny(ticker, '1d', '10y');
    ev = { dividends: y.dividends || [], splits: y.splits || [], currency: y.currency };
    jdEventsMem.set(ticker, { at: Date.now(), ev });
  } catch { /* markers are optional */ }
  return ev;
}
function jdResult(candles, source, events) {
  const last = candles[candles.length - 1];
  return {
    candles, events, price: last.c,
    prevClose: candles.length > 1 ? candles[candles.length - 2].c : last.o,
    asOf: Math.floor(Date.now() / 1000), source, currency: 'INR',
  };
}
async function jdStockCandles(sym, tf, rangeOverride) {
  const nse = SERVER_ALIAS[sym] || sym;      // official NSE symbol (L_T -> LT, …)
  const { fromS, toS } = rangeToWindow(rangeOverride, TF_YAHOO[tf].range);
  const [bars0, events] = await Promise.all([
    jdSpan('stk', nse, fromS, toS, jdStock(nse)),
    jdYahooEvents(yahooTicker(sym)),
  ]);
  const bars = eodToTf(bars0, tf);
  if (!bars.length) throw new Error('jugaad: empty series');
  return jdResult(bars, 'NSE official (jugaad-data)', events);
}
async function jdIndexCandles(sym, tf, rangeOverride) {
  const { fromS, toS } = rangeToWindow(rangeOverride, TF_YAHOO[tf].range);
  const bars0 = await jdSpan('idx', sym, fromS, toS, jdIndex(INDEX_NAME[sym]));
  const bars = eodToTf(bars0, tf);
  if (!bars.length) throw new Error('jugaad: empty series');
  return jdResult(bars, 'NSE indices (jugaad-data)', null);
}
/* ---- AMFI mutual funds: AMC map (shipped + live probe), scheme index, NAV ---- */
let amcMap = null;
async function getAmcMap() {
  if (amcMap) return amcMap;
  amcMap = {};
  try { Object.assign(amcMap, JSON.parse(await fs.promises.readFile(path.join(ROOT, 'amfi-amc-map.json'), 'utf8'))); } catch { /* shipped map missing */ }
  try { Object.assign(amcMap, JSON.parse(await fs.promises.readFile(path.join(JD_DIR, 'amcmap.json'), 'utf8'))); } catch { /* no live probe yet */ }
  return amcMap;
}
async function amcCodeFor(amcName) {
  const map = await getAmcMap();
  if (map[amcName]) return map[amcName];
  try {   // an AMC newer than the shipped map — probe AMFI once, cache to disk
    const j = await runJd(['amcmap'], 180_000);
    Object.assign(map, j.map);
    await saveJd(path.join(JD_DIR, 'amcmap.json'), map);
    if (map[amcName]) return map[amcName];
  } catch { /* fall through */ }
  return null;
}
let schemesMem = null;   // { istDate, rows } — one 7-day all-AMC report per IST day
async function amfiSchemes() {
  const istDate = new Date(Date.now() + 19800_000).toISOString().slice(0, 10);
  if (schemesMem && schemesMem.istDate === istDate) return schemesMem.rows;
  const file = path.join(JD_DIR, `schemes-${istDate}.json`);
  try {
    const rows = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    schemesMem = { istDate, rows };
    return rows;
  } catch { /* build below */ }
  const now = Math.floor(Date.now() / 1000);
  const j = await runJd(['schemes', isoDay(now - 7 * 86400), isoDay(now + 86400)], 90_000);
  schemesMem = { istDate, rows: j.rows };
  await saveJd(file, j.rows);
  return j.rows;
}
async function mfScheme(code) {
  const rows = await amfiSchemes();
  let best = null;
  for (const r of rows) if (r.code === code && (!best || r.date > best.date)) best = r;
  return best;
}
const MF_TFS = new Set(['1D', '1W', '1M', '3M', '6M', '12M']);
async function navCandles(sym, tf, rangeOverride) {
  if (!MF_TFS.has(tf)) throw new Error('mutual-fund NAV is published once a day — use 1D, 1W or higher');
  const code = sym.slice(3);
  const rec = await mfScheme(code);
  if (!rec) throw new Error('unknown AMFI scheme ' + code + ' — find it via symbol search');
  const amc = await amcCodeFor(rec.amc);
  if (!amc) throw new Error('AMFI AMC code not found for ' + rec.amc);
  const { fromS, toS } = rangeToWindow(rangeOverride, '10y');
  const bars0 = await jdSpan('nav', code + '-' + amc, fromS, toS, jdNav(code, amc));
  const bars = eodToTf(bars0, tf);
  if (!bars.length) throw new Error('jugaad: empty NAV series');
  return jdResult(bars, 'AMFI NAV (jugaad-data)', null);
}
/* ---- AMFI symbol search (merged into /api/ism/search) and MF quotes ---- */
async function amfiSearch(query) {
  const q = String(query || '').trim().toLowerCase();
  if (q.length < 2) return [];
  try {
    const rows = await amfiSchemes();
    const byCode = new Map();
    for (const r of rows) {
      const cur = byCode.get(r.code);
      if (!cur || r.date > cur.date) byCode.set(r.code, r);
    }
    const hits = [];
    for (const r of byCode.values()) {
      const name = (r.name || '').toLowerCase();
      let score = -1;
      if (r.code === q) score = 0;
      else if (name.startsWith(q)) score = 1;
      else if (name.includes(q)) score = 2;
      if (score >= 0) hits.push({ score, len: name.length, r });
    }
    hits.sort((a, b) => a.score - b.score || a.len - b.len);
    return hits.slice(0, 6).map(({ r }) => {
      const plan = String(r.plan || '').replace(/\s+Plan$/, '');
      const opt = String(r.option || '').replace(/\s+Option$/, '');
      const detail = [plan, opt].filter(Boolean).join(' ');
      return { symbol: 'MF-' + r.code, company_name: r.name + (detail ? ' · ' + detail : ''), exchange: 'MF', source: 'amfi' };
    });
  } catch { return []; }
}
async function mfQuotes(symbols) {
  const out = {};
  if (!symbols.length) return out;
  let rows;
  try { rows = await amfiSchemes(); } catch { return out; }
  const byCode = new Map();
  for (const r of rows) { const a = byCode.get(r.code); if (a) a.push(r); else byCode.set(r.code, [r]); }
  for (const s of symbols) {
    const list = byCode.get(s.slice(3));
    if (!list || !list.length) continue;
    list.sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = list[list.length - 1];
    const prev = list[list.length - 2];
    out[s] = {
      price: last.nav,
      prevClose: prev ? prev.nav : last.nav,
      change: prev ? +(last.nav - prev.nav).toFixed(4) : null,
      changePct: prev ? +(((last.nav - prev.nav) / prev.nav) * 100).toFixed(2) : null,
      open: null, high: null, low: null, volume: null, marketCap: null, peRatio: null,
      asOf: Math.floor(Date.parse(last.date + 'T00:00:00+05:30') / 1000),
      companyName: last.name, source: 'AMFI NAV (jugaad-data)',
    };
  }
  return out;
}

/* ================= permanent drawing store (server-side) =================
   Drawings are a dictionary keyed by symbol: { RELIANCE: [drawings...], ... }
   The current client uses only this per-symbol dictionary. A legacy `sync`
   array may still be read/written for older clients, but it is not used by
   MarketViewer's layout or chart code. Persisted to drawings-store.json (user
   data, gitignored) so drawings survive browser storage clears and other
   browsers/devices — they stay until the symbol's drawings are deleted
   (empty array deletes the key). Every drawing is whitelisted to the fields
   chart.js uses ({kind, a/b/c:{t,p}, points, text, color, pointColor, width,
   opacity, locked}); anchors must be finite time+price numbers. */
const DRAW_FILE = path.join(ROOT, 'drawings-store.json');
const drawServer = { drawings: {}, sync: [] };
try {
  const j = JSON.parse(fs.readFileSync(DRAW_FILE, 'utf8'));
  if (j && typeof j === 'object') {
    if (j.drawings && typeof j.drawings === 'object' && !Array.isArray(j.drawings)) drawServer.drawings = j.drawings;
    if (Array.isArray(j.sync)) drawServer.sync = j.sync;
  }
} catch { /* first run: empty store */ }
async function saveDrawServer() {
  try { await fs.promises.writeFile(DRAW_FILE, JSON.stringify(drawServer)); } catch { /* best-effort */ }
}
function sanitizeAnchor(a) {
  return (a && Number.isFinite(a.t) && Number.isFinite(a.p)) ? { t: +a.t, p: +a.p } : null;
}
function sanitizeDrawing(d) {
  if (!d || typeof d !== 'object' || typeof d.kind !== 'string' || !d.kind || d.kind.length > 40) return null;
  const out = { kind: d.kind };
  for (const k of ['a', 'b', 'c']) { const an = sanitizeAnchor(d[k]); if (an) out[k] = an; }
  if (Array.isArray(d.points)) out.points = d.points.slice(0, 5000).map(sanitizeAnchor).filter(Boolean);
  if (typeof d.text === 'string') out.text = d.text.slice(0, 500);
  if (typeof d.color === 'string') out.color = d.color.slice(0, 32);
  if (typeof d.pointColor === 'string') out.pointColor = d.pointColor.slice(0, 32);
  if (Number.isFinite(d.width)) out.width = +d.width;
  if (Number.isFinite(d.opacity)) out.opacity = +d.opacity;
  if (typeof d.locked === 'boolean') out.locked = d.locked;
  return out;
}
function sanitizeDrawings(a) {
  return Array.isArray(a) ? a.slice(0, 2000).map(sanitizeDrawing).filter(Boolean) : null;
}
const DRAW_SYM_RE = /^[A-Z0-9&^._-]{1,24}$/;
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2_000_000) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function yahooCandleResult(y, TF, source = 'Yahoo feed') {
  const candles = aggregateCandles(y.candles, TF);
  return {
    candles, events: { dividends: y.dividends || [], splits: y.splits || [], currency: y.currency },
    price: y.price ?? candles[candles.length - 1].c, prevClose: y.prevClose ?? candles[0].o,
    asOf: y.asOf || candles[candles.length - 1].t, source, currency: y.currency,
  };
}

async function dhanCandleResult(sym, tf) {
  if (!dhanConfigured) throw new Error('Dhan is not configured — add DHAN_CLIENT_ID and DHAN_ACCESS_TOKEN to .env');
  const d = await dhanCandles(sym, tf);
  if (!d.candles?.length) throw new Error('Dhan returned no candles for ' + sym + ' ' + tf);
  /* Dhan has no corporate-action feed — pull marker events from Yahoo
     (10y daily covers every event the chart can show). */
  let events = null;
  try {
    const y = await yahooCandlesAny(yahooTicker(sym), '1d', '10y');
    events = { dividends: y.dividends, splits: y.splits, currency: y.currency };
  } catch { /* markers are optional */ }
  return { ...d, events, price: d.candles[d.candles.length - 1].c, prevClose: d.candles[0].o };
}

async function officialCandleResult(sym, tf, rangeOverride, idxName) {
  // SENSEX is BSE's index and is not listed on niftyindices.com.
  if (idxName && sym !== 'SENSEX' && EOD_TFS.has(tf)) return jdIndexCandles(sym, tf, rangeOverride);
  if (!idxName && !JD_SKIP.has(sym) && (tf === '1D' || tf === '1W')) return jdStockCandles(sym, tf, rangeOverride);
  throw new Error(`NSE official source does not provide ${tf} candles for ${sym}; choose Automatic or Yahoo`);
}

async function realCandles(sym, tf, signal, rangeOverride, preferredSource = 'auto') {
  const TF = TF_YAHOO[tf];
  if (!TF) throw new Error('unsupported timeframe: ' + tf);
  const source = ['auto', 'yahoo', 'nse', 'dhan'].includes(preferredSource) ? preferredSource : 'auto';
  /* Mutual funds: AMFI NAV via the Python helper (neither Dhan nor Yahoo has it). */
  if (/^MF-\d+$/.test(sym)) {
    if (source === 'yahoo' || source === 'dhan') throw new Error(`${source.toUpperCase()} does not provide AMFI NAV candles; choose Automatic or NSE official`);
    return navCandles(sym, tf, rangeOverride);
  }
  const idxName = INDEX_NAME[sym];

  // Forced sources never fall through to another provider.
  if (source === 'yahoo') {
    const y = await yahooCandlesAny(yahooTicker(sym), TF.interval, rangeOverride || TF.range);
    return yahooCandleResult(y, TF);
  }
  if (source === 'dhan') return dhanCandleResult(sym, tf);
  if (source === 'nse') {
    // Keep jugaad-data for historical/EOD candles, and use the NSE charting
    // OHLCV API for intraday candles. This is the current API path used by
    // Bharat-SM-Data's NSE adapter.
    if (NSE_CHART_SPECS[tf]) return nseChartCandleResult(sym, tf, rangeOverride, idxName);
    return officialCandleResult(sym, tf, rangeOverride, idxName);
  }

  // Automatic: authenticated Dhan first when configured.
  if (dhanConfigured) {
    try { return await dhanCandleResult(sym, tf); } catch { /* continue */ }
  }

  /* Weekly history is the 10Y button's hot path. Yahoo already returns real
     exchange weekly OHLCV in one request, including the same corporate-action
     events used by the chart. Do this before the Python/NSE refresh so a first
     chart open does not wait ~15–20 s for an official daily span. */
  if (tf === '1W') {
    try {
      const y = await yahooCandlesAny(yahooTicker(sym), TF.interval, rangeOverride || TF.range);
      return yahooCandleResult(y, TF, 'Yahoo feed (real weekly)');
    } catch { /* official NSE/niftyindices fallback below */ }
  }

  // Automatic uses NSE's real intraday OHLCV feed before Yahoo. Historical
  // daily/weekly/monthly data continues through jugaad-data below.
  if (NSE_CHART_SPECS[tf]) {
    try { return await nseChartCandleResult(sym, tf, rangeOverride, idxName); }
    catch { /* Yahoo remains the final real-data fallback */ }
  }

  /* Automatic official end-of-day path: NSE equities on 1D/1W, indices on
     every non-intraday TF. Yahoo remains the final real-data fallback. */
  try { return await officialCandleResult(sym, tf, rangeOverride, idxName); }
  catch { /* Yahoo below */ }

  const y = await yahooCandlesAny(yahooTicker(sym), TF.interval, rangeOverride || TF.range);
  return yahooCandleResult(y, TF);
}

/* ================= Bulk scan bars (AI Screener / Breakout Scanner) ==========
   GET /api/scan-bars?symbols=A,B,C&range=2y  ->  compact daily bars per symbol.
   Real 1d OHLCV comes from Yahoo (query1 -> query2 failover), fetched in
   parallel under a global concurrency cap and cached in memory for 15 min.
   That lets a full NSE scan (~2600 symbols) finish in seconds instead of
   spawning one ~15 s jugaad-data Python process per uncached symbol. NSE's
   site is never touched here; if Yahoo fails for a symbol, its existing
   on-disk NSE official cache (cache/jugaad/stk-*.json) is used when it covers
   the requested window. Each bar is [t, o, h, l, c, v, del|null]; del is only
   present on NSE-official disk-fallback rows. */
const SCAN_RANGES = new Set(['1y', '2y', '5y']);
const SCAN_TTL_MS = 15 * 60 * 1000;
const SCAN_ERR_TTL_MS = 2 * 60 * 1000;
const SCAN_CONC = 16;
const SCAN_MAX_SYMS = 80;
const scanMem = new Map();        // `${sym}:${range}` -> { at, candles?, price?, prevClose?, source?, error? }
const scanInflight = new Map();
let scanActive = 0;
const scanQueue = [];
function scanSlot() {
  if (scanActive < SCAN_CONC) { scanActive++; return Promise.resolve(); }
  return new Promise((resolve) => scanQueue.push(resolve));
}
function scanRelease() {
  const next = scanQueue.shift();
  if (next) next(); else scanActive--;
}
const scanRound = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
async function scanDiskFallback(sym, range) {
  if (INDEX_NAME[sym] || JD_SKIP.has(sym) || /^MF-\d+$/.test(sym)) return null;
  const nse = SERVER_ALIAS[sym] || sym;
  const safe = String(nse).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
  let cached;
  try { cached = JSON.parse(await fs.promises.readFile(path.join(JD_DIR, `stk-${safe}.json`), 'utf8')); } catch { return null; }
  const { fromS, toS } = rangeToWindow(range, '1y');
  if (!cached || !(cached.from <= fromS) || !Array.isArray(cached.bars)) return null;
  const bars = cached.bars.filter((b) => b.t >= fromS && b.t <= toS);
  if (bars.length < 30) return null;
  const candles = bars.map((b) => [b.t, scanRound(b.o), scanRound(b.h), scanRound(b.l), scanRound(b.c), Math.round(b.v || 0), b.del == null ? null : scanRound(b.del)]);
  return {
    at: Date.now(), candles, price: candles[candles.length - 1][4],
    prevClose: candles.length > 1 ? candles[candles.length - 2][4] : null, source: 'NSE official (disk cache)',
  };
}
async function scanBarsOne(sym, range) {
  const key = sym + ':' + range;
  const hit = scanMem.get(key);
  if (hit && Date.now() - hit.at < (hit.error ? SCAN_ERR_TTL_MS : SCAN_TTL_MS)) return hit;
  if (scanInflight.has(key)) return scanInflight.get(key);
  const job = (async () => {
    await scanSlot();
    let entry;
    try {
      const y = await yahooCandlesAny(yahooTicker(sym), '1d', range);
      const candles = y.candles.map((b) => [b.t, scanRound(b.o), scanRound(b.h), scanRound(b.l), scanRound(b.c), Math.round(b.v || 0), null]);
      entry = {
        at: Date.now(), candles,
        price: scanRound(y.price ?? candles[candles.length - 1][4]),
        prevClose: candles.length > 1 ? candles[candles.length - 2][4] : null,
        source: 'Yahoo daily',
      };
    } catch (e) {
      entry = (await scanDiskFallback(sym, range).catch(() => null)) || { at: Date.now(), error: String((e && e.message) || e) };
    } finally {
      scanRelease();
    }
    entry.at = Date.now();
    scanInflight.delete(key);
    scanMem.set(key, entry);
    if (scanMem.size > 8000) scanMem.delete(scanMem.keys().next().value);
    return entry;
  })();
  scanInflight.set(key, job);
  return job;
}
async function handleScanBars(res, url) {
  const range = String(url.searchParams.get('range') || '1y').toLowerCase();
  if (!SCAN_RANGES.has(range)) return json(res, 400, { error: 'range must be 1y, 2y or 5y' });
  const raw = String(url.searchParams.get('symbols') || '').toUpperCase().split(',').map((s) => s.trim()).filter(Boolean);
  const syms = [...new Set(raw)].filter((s) => /^[A-Z0-9&_.-]{1,32}$/.test(s)).slice(0, SCAN_MAX_SYMS);
  if (!syms.length) return json(res, 400, { error: 'symbols is required (comma-separated, max ' + SCAN_MAX_SYMS + ')' });
  const entries = await Promise.all(syms.map((s) => scanBarsOne(s, range)));
  const results = {}, errors = {};
  syms.forEach((s, i) => {
    const e = entries[i];
    if (e && Array.isArray(e.candles) && e.candles.length) results[s] = { c: e.candles, p: e.price, pc: e.prevClose, src: e.source };
    else errors[s] = (e && e.error) || 'no data';
  });
  return json(res, 200, { range, count: Object.keys(results).length, results, errors });
}

/* ================= NSE website (best-effort, cookie session) ================= */
// nseindia.com now redirects API traffic to nseindia.in, and the .in host
// answers while the .com host resets many programmatic requests. Try .in
// first, fall back to .com. No API key or account is involved.
const NSE_HOSTS = ['https://www.nseindia.in', 'https://www.nseindia.com'];
let nseHost = NSE_HOSTS[0];
let nseCookies = '', nseCookieAt = 0;
let nseDownUntil = 0;   // circuit breaker: NSE unreachable/blocked -> skip for 60s
async function nseHomeCookies(host) {
  const home = await fetch(host + '/', { headers: { 'User-Agent': UA, Accept: 'text/html' } });
  const set = typeof home.headers.getSetCookie === 'function' ? home.headers.getSetCookie() : [home.headers.get('set-cookie') || ''];
  return set.filter(Boolean).map((c) => c.split(';')[0]).join('; ');
}
async function nseFetchJson(path, timeoutMs = 15000) {
  let lastErr;
  for (const host of [nseHost, ...NSE_HOSTS.filter((h) => h !== nseHost)]) {
    try {
      if (host !== nseHost || !nseCookies || Date.now() - nseCookieAt > 5 * 60 * 1000) {
        nseCookies = await nseHomeCookies(host); nseCookieAt = Date.now();
      }
      const j = await fetchJson(host + path, { headers: { 'User-Agent': UA, Accept: 'application/json', Cookie: nseCookies, Referer: host + '/' } }, timeoutMs);
      nseHost = host;
      return j;
    } catch (e) { lastErr = e; nseCookies = ''; }
  }
  nseDownUntil = Date.now() + 60000;
  throw lastErr;
}
const NSE_CHART_BASE = 'https://charting.nseindia.in';
const nseChartSymbolMem = new Map();
function nseChartHeaders() {
  return {
    'User-Agent': UA,
    Accept: 'application/json',
    Referer: NSE_CHART_BASE + '/',
  };
}
function istDateKey(t) {
  const d = new Date((Number(t) + IST_OFFSET_SEC) * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function nseChartToken(scripcode) {
  const d = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date()).replaceAll('-', '');
  return Buffer.from(`${scripcode}-${d}`).toString('base64');
}
async function nseChartResolve(sym, idxName) {
  const key = (idxName ? 'IDX:' + idxName : 'EQ:' + sym);
  const hit = nseChartSymbolMem.get(key);
  if (hit && Date.now() - hit.at < 12 * 3600 * 1000) return hit.value;
  if (sym === 'SENSEX') throw new Error('NSE charting does not provide the BSE SENSEX index');
  const query = idxName || SERVER_ALIAS[sym] || sym;
  const segment = idxName ? 'IDX' : 'EQ';
  const url = `${NSE_CHART_BASE}/v1/exchanges/symbolsDynamic?symbol=${encodeURIComponent(query)}&segment=${segment}`;
  const j = await fetchJson(url, { headers: nseChartHeaders() });
  const rows = Array.isArray(j?.data) ? j.data : [];
  const row = rows.find((x) => x && x.symbol && (idxName ? x.type === 'Index' : x.type !== 'Index')) || rows[0];
  if (!row?.symbol || row.scripcode == null) throw new Error(`NSE charting symbol not found: ${sym}`);
  const value = { symbol: row.symbol, scripcode: row.scripcode, type: row.type || (idxName ? 'Index' : 'Equity') };
  nseChartSymbolMem.set(key, { at: Date.now(), value });
  return value;
}
async function nseChartCandleResult(sym, tf, rangeOverride, idxName) {
  const spec = NSE_CHART_SPECS[tf];
  if (!spec) throw new Error(`NSE charting does not provide ${tf} candles`);
  const resolved = await nseChartResolve(sym, idxName);
  const now = Math.floor(Date.now() / 1000);
  // Bharat-SM-Data uses fromDate=0 for the provider's available chart window.
  // Respect an explicit API range when the caller supplied one.
  const fromDate = rangeOverride ? rangeToWindow(rangeOverride, '60d').fromS : 0;
  const qs = new URLSearchParams({
    token: nseChartToken(resolved.scripcode),
    fromDate: String(fromDate),
    toDate: String(now),
    symbol: resolved.symbol,
    symbolType: resolved.type,
    chartType: spec.chartType,
    timeInterval: String(spec.timeInterval),
  });
  const j = await fetchJson(`${NSE_CHART_BASE}/v1/charts/symbolHistoricalData?${qs}`, { headers: nseChartHeaders() });
  const rows = Array.isArray(j?.data) ? j.data : [];
  const raw = rows.map((r) => {
    const ms = Number(r?.time);
    const t = ms > 1e12 ? Math.floor(ms / 1000) : ms;
    const o = Number(r?.open), h = Number(r?.high), l = Number(r?.low), c = Number(r?.close), v = Number(r?.volume || 0);
    return { t, o, h, l, c, v: Number.isFinite(v) ? v : 0 };
  }).filter((b) => Number.isFinite(b.t) && b.t > 0 && [b.o, b.h, b.l, b.c].every(Number.isFinite))
    .sort((a, b) => a.t - b.t);
  if (!raw.length) throw new Error(`NSE charting returned no ${tf} candles for ${sym}`);
  const candles = aggregateCandles(raw, spec);
  if (!candles.length) throw new Error(`NSE charting returned no ${tf} candles for ${sym}`);
  const last = candles[candles.length - 1];
  const lastDay = istDateKey(last.t);
  let prevClose = candles[0].o;
  for (let i = candles.length - 2; i >= 0; i--) {
    if (istDateKey(candles[i].t) !== lastDay) { prevClose = candles[i].c; break; }
  }
  let events = null;
  try { events = await jdYahooEvents(yahooTicker(sym)); } catch { /* markers are optional */ }
  return {
    candles, events, price: last.c, prevClose,
    asOf: last.t, source: 'NSE charting (Bharat-SM-Data API)', currency: 'INR',
  };
}
// allIndices carries every NSE index with last/prevClose/OHLC. 10s cache so a
// batch quote poll for NIFTY + BANKNIFTY + ... costs one upstream request.
let nseIdxCache = { at: 0, data: null };
async function nseIndices() {
  if (nseIdxCache.data && Date.now() - nseIdxCache.at < 10000) return nseIdxCache.data;
  const j = await nseFetchJson('/api/allIndices');
  nseIdxCache = { at: Date.now(), data: j.data || [] };
  return nseIdxCache.data;
}
async function nseQuote(sym) {
  if (INDEX_NAME[sym]) {
    const want = INDEX_NAME[sym];
    try {
      const rows = await nseIndices();
      const row = rows.find((x) => x.index === want || x.indexSymbol === want);
      if (row && row.last != null) return { price: row.last, prevClose: row.previousClose, open: row.open, high: row.high, low: row.low, asOf: Math.floor(Date.now() / 1000), source: 'NSE website' };
    } catch { /* lighter endpoint below */ }
    // marketStatus is a smaller request and often answers when allIndices is blocked.
    const j = await nseFetchJson('/api/marketStatus');
    const row = (j.marketState || []).find((x) => x.index === want && x.last != null);
    if (!row) throw new Error('nse index not found');
    return { price: row.last, prevClose: Number.isFinite(row.variation) ? row.last - row.variation : null, open: null, high: null, low: null, asOf: Math.floor(Date.now() / 1000), source: 'NSE website' };
  }
  const j = await nseFetchJson('/api/quote-equity?symbol=' + encodeURIComponent(sym));
  const p = j.priceInfo || {};
  if (p.lastPrice == null) throw new Error('nse quote empty');
  return { price: p.lastPrice, prevClose: p.previousClose, open: p.open, high: p.intraDayHighLow?.max, low: p.intraDayHighLow?.min, asOf: Math.floor(Date.now() / 1000), source: 'NSE website' };
}

/* ================= Dhan (real-time, free API token) ================= */
let scripMap = null, scripAt = 0;
function parseCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
async function ensureScripMap() {
  if (scripMap && Date.now() - scripAt < 12 * 3600 * 1000) return scripMap;
  const res = await fetch('https://images.dhan.co/api-data/api-scrip-master.csv', { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error('scrip master HTTP ' + res.status);
  const text = await res.text();
  const map = new Map();
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const c = parseCsvLine(lines[i]);
    // cols: 0 EXCH_ID, 1 SEGMENT, 2 SECURITY_ID, 3 INSTRUMENT_NAME, 4 EXPIRY_CODE, 5 TRADING_SYMBOL, 15 SM_SYMBOL_NAME
    const seg = c[1], id = c[2], sym = (c[5] || '').trim().toUpperCase();
    if (!sym || !id) continue;
    if (seg === 'NSE_EQ' && !map.has(sym)) map.set(sym, { id, segment: 'NSE_EQ' });
    else if ((seg === 'IDX_I' || seg === 'NSE_IDX') && !map.has(sym)) map.set(sym, { id, segment: seg });
  }
  scripMap = map; scripAt = Date.now();
  return map;
}
async function dhanPost(endpoint, payload, timeoutMs = 15000) {
  const j = await fetchJson('https://api.dhan.co/v2' + endpoint, {
    method: 'POST',
    headers: { 'access-token': DHAN.accessToken, 'client-id': DHAN.clientId, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ...payload, dhanClientId: DHAN.clientId }),
  }, timeoutMs);
  if (j.status && j.status !== 'success') throw new Error('dhan: ' + (j.remarks || j.status));
  return j.data ?? j;
}
function pickNum(...vals) { for (const v of vals) { const n = Number(v); if (Number.isFinite(n)) return n; } return undefined; }
function parseDhanQuote(data, segment, id) {
  const node = data?.[segment]?.[String(id)] || data?.[segment]?.[id];
  if (!node) return null;
  const o = node.ohlc || node;
  return {
    price: pickNum(node.last_price, node.lastPrice, node.ltp, o.close),
    prevClose: pickNum(node.prev_close, node.previous_close, node.prevClose),
    open: pickNum(o.open), high: pickNum(o.high), low: pickNum(o.low),
    volume: pickNum(node.volume, o.volume),
    asOf: pickNum(node.timestamp, node.exchange_time) || Math.floor(Date.now() / 1000),
    source: 'Dhan (real-time)',
  };
}
async function dhanQuotes(symbols) {
  const map = await ensureScripMap();
  const bySeg = {}; const idBySym = {};
  for (const s of symbols) {
    const e = map.get(s.toUpperCase());
    if (!e) continue;
    (bySeg[e.segment] ||= []).push(Number(e.id));
    idBySym[s.toUpperCase()] = e;
  }
  const out = {};
  if (!Object.keys(bySeg).length) return out;
  const data = await dhanPost('/marketfeed/ohlc', bySeg);
  for (const s of symbols) {
    const e = idBySym[s.toUpperCase()]; if (!e) continue;
    const q = parseDhanQuote(data, e.segment, e.id);
    if (q && q.price != null) out[s.toUpperCase()] = q;
  }
  return out;
}
/* Calendar week (Monday, IST) grouping for provider daily candles. */
function aggWeeks(cs) {
  const out = []; let cur = null, key = null;
  for (const c of cs) {
    const d = new Date((c.t + IST_OFFSET_SEC) * 1000);
    const day = (d.getUTCDay() + 6) % 7;   // Monday = 0
    const k = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day) / (7 * 86400000));
    if (k !== key) {
      if (cur) out.push(cur);
      key = k;
      cur = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 };
    } else {
      if (c.h > cur.h) cur.h = c.h;
      if (c.l < cur.l) cur.l = c.l;
      cur.c = c.c; cur.v += c.v || 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}
const DHAN_TF = {
  '1m': [1, 1], '2m': [1, 2], '3m': [1, 3], '5m': [5, 1], '10m': [5, 2], '15m': [15, 1], '30m': [15, 2], '45m': [15, 3],
  '1H': [60, 1], '2H': [60, 2], '3H': [60, 3], '4H': [60, 4],
};
const DHAN_CAL_MONTHS = { '3M': 3, '6M': 6, '12M': 12 };
async function dhanCandles(sym, tf) {
  const map = await ensureScripMap();
  const e = map.get(sym.toUpperCase());
  if (!e) throw new Error('symbol not in Dhan scrip master: ' + sym);
  const fmt = (d) => d.toISOString().slice(0, 10);
  const now = new Date();
  let data, candles = [];
  const toArr = (d) => {
    const root = Array.isArray(d?.open) ? d : (d?.data && Array.isArray(d.data.open) ? d.data : null);
    if (!root) return null;
    return root.open.map((_, i) => ({ t: Number(root.timestamp?.[i]) || 0, o: root.open[i], h: root.high[i], l: root.low[i], c: root.close[i], v: root.volume?.[i] || 0 }));
  };
  if (tf === '1D' || tf === '1W' || tf === '1M' || tf in DHAN_CAL_MONTHS) {
    const from = new Date(now - 3650 * 864e5);   // 10 years of daily history (Dhan serves what it has)
    data = await dhanPost('/charts/historical', { securityId: e.id, exchangeSegment: e.segment, instrument: 'EQUITY', expiryCode: 0, oi: false, fromDate: fmt(from), toDate: fmt(now) });
    candles = toArr(data) || [];
    if (tf === '1W') candles = aggWeeks(candles);
    else if (tf === '1M') candles = aggByMonths(candles, 1);
    else if (tf in DHAN_CAL_MONTHS) candles = aggByMonths(candles, DHAN_CAL_MONTHS[tf]);
  } else {
    const spec = DHAN_TF[tf];
    if (!spec) throw new Error('unsupported tf for Dhan: ' + tf);
    const from = new Date(now - 10 * 864e5);
    data = await dhanPost('/charts/intraday', { securityId: e.id, exchangeSegment: e.segment, instrument: 'EQUITY', interval: spec[0], oi: false, fromDate: fmt(from), toDate: fmt(now) });
    candles = toArr(data) || [];
    // Align aggregated buckets to the session open (Dhan 1m/5m/15m/60m bars are session-aligned).
    if (spec[1] > 1) candles = aggIntraday(candles, spec[0] * 60 * spec[1]);
  }
  candles = candles.filter((c) => c.t > 0).sort((a, b) => a.t - b.t);
  return { candles, source: 'Dhan (real-time feed)', asOf: candles.length ? candles[candles.length - 1].t : undefined };
}

/* Run async fn over items with bounded concurrency (quote fan-out). */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

/* ================= Indian-Stock-Market-API (ISM) provider =================
 * Ported from https://github.com/0xramm/Indian-Stock-Market-API (MIT, v3.0):
 * Yahoo crumb handshake + v7 batch quote + v10 quoteSummary detail + search.
 * Same underlying Yahoo data (delayed ~15 min) — its wins: ONE batch call for
 * many symbols, company-name search, rich detail for the watchlist card.
 * Original project also vendored in indian-stock-api/ (run it standalone too). */
let crumbCache = { crumb: null, cookie: '', expiresAt: 0 };
async function getYahooCrumb(force = false) {
  if (!force && crumbCache.crumb && Date.now() < crumbCache.expiresAt) return crumbCache;
  const cookieRes = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA } });
  const setCookies = typeof cookieRes.headers.getSetCookie === 'function' ? cookieRes.headers.getSetCookie() : [cookieRes.headers.get('set-cookie') || ''];
  const cookie = setCookies.filter(Boolean).map((c) => String(c).split(';')[0]).join('; ');
  const crumbRes = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: cookie } });
  const crumb = (await crumbRes.text()).trim();
  crumbCache = { crumb, cookie, expiresAt: Date.now() + 50 * 60 * 1000 };
  return crumbCache;
}
async function yahooAuthed(buildUrl) {
  let { crumb, cookie } = await getYahooCrumb();
  let res = await fetch(buildUrl(crumb), { headers: { 'User-Agent': UA, Cookie: cookie, Accept: 'application/json' } });
  if (res.status === 401) {
    ({ crumb, cookie } = await getYahooCrumb(true));
    res = await fetch(buildUrl(crumb), { headers: { 'User-Agent': UA, Cookie: cookie, Accept: 'application/json' } });
  }
  return res;
}
const yRaw = (f) => (f && typeof f === 'object' ? f.raw ?? null : f ?? null);
const ISM_CACHE = { 'indian oil': 'IOC', ioc: 'IOC', reliance: 'RELIANCE', 'reliance industries': 'RELIANCE', tcs: 'TCS', 'tata consultancy': 'TCS', infosys: 'INFY', infy: 'INFY', 'hdfc bank': 'HDFCBANK', hdfc: 'HDFCBANK', 'icici bank': 'ICICIBANK', icici: 'ICICIBANK', itc: 'ITC', 'bharti airtel': 'BHARTIARTL', airtel: 'BHARTIARTL', sbi: 'SBIN', 'state bank': 'SBIN', wipro: 'WIPRO', 'hindustan unilever': 'HINDUNILVR', hul: 'HINDUNILVR', maruti: 'MARUTI', 'maruti suzuki': 'MARUTI', 'asian paints': 'ASIANPAINT', 'bajaj finance': 'BAJFINANCE', titan: 'TITAN', 'larsen toubro': 'LT', lt: 'LT', ongc: 'ONGC', ntpc: 'NTPC', 'power grid': 'POWERGRID', 'coal india': 'COALINDIA', adani: 'ADANIENT', 'adani enterprises': 'ADANIENT', 'sun pharma': 'SUNPHARMA', 'dr reddy': 'DRREDDY', cipla: 'CIPLA', mahindra: 'M&M', 'm&m': 'M&M' };
function ismSearchCache(query) {
  const q = query.toLowerCase().trim(); const out = [];
  if (Object.prototype.hasOwnProperty.call(ISM_CACHE, q)) return [{ symbol: ISM_CACHE[q], company_name: query, source: 'cache' }];
  for (const [k, sym] of Object.entries(ISM_CACHE)) if (q.includes(k) || k.includes(q)) out.push({ symbol: sym, company_name: k.replace(/\b\w/g, (c) => c.toUpperCase()), source: 'cache' });
  return out;
}
async function ismSearchPorted(query) {
  const [nseResults, yahooResults] = await Promise.all([
    (async () => { try { const j = await nseFetchJson(`/api/search/autocomplete?q=${encodeURIComponent(query)}`); return (j.symbols || []).filter((i) => i.result_sub_type === 'equity' || i.result_sub_type == null).map((i) => ({ symbol: (i.symbol || '').replace(/\.(NS|BO)$/, ''), company_name: i.symbol_info || i.symbol, source: 'nse_api' })); } catch { return []; } })(),
    (async () => { try { const j = await fetchJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=15`, { headers: { 'User-Agent': UA } }); return (j.quotes || []).filter((q) => q.symbol && (q.symbol.endsWith('.NS') || q.symbol.endsWith('.BO'))).map((q) => ({ symbol: q.symbol.replace(/\.(NS|BO)$/, ''), company_name: q.longname || q.shortname || q.symbol, source: 'yahoo' })); } catch { return []; } })(),
  ]);
  const seen = new Set(); const results = [];
  for (const r of [...nseResults, ...ismSearchCache(query), ...yahooResults]) {
    if (r.symbol && !seen.has(r.symbol)) { seen.add(r.symbol); results.push(r); }
  }
  return results.slice(0, 15);
}
function ismQuoteField(q) {
  return { price: q.regularMarketPrice ?? null, prevClose: q.regularMarketPreviousClose ?? null, open: q.regularMarketOpen ?? null, high: q.regularMarketDayHigh ?? null, low: q.regularMarketDayLow ?? null, volume: q.regularMarketVolume ?? null, asOf: q.regularMarketTime ?? null, companyName: q.longName || q.shortName || null, source: 'ISM/Yahoo (delayed)' };
}
function yahooQuoteOut(q, sym, source) {
  const price = q.regularMarketPrice ?? null;
  if (price == null) return null;
  const prevClose = q.regularMarketPreviousClose ?? null;
  return {
    price, prevClose,
    change: prevClose != null ? price - prevClose : null,
    changePct: prevClose ? (price - prevClose) / prevClose * 100 : null,
    open: q.regularMarketOpen ?? null, high: q.regularMarketDayHigh ?? null, low: q.regularMarketDayLow ?? null,
    volume: q.regularMarketVolume ?? null, asOf: q.regularMarketTime ?? null,
    companyName: q.longName || q.shortName || null, source,
  };
}
async function ismQuotesPorted(symbols, sourceLabel = 'ISM/Yahoo (delayed)') {
  const out = {};
  for (let off = 0; off < symbols.length; off += 120) {
    const chunk = symbols.slice(off, off + 120);
    const tickers = chunk.map(yahooTicker);
    const res = await yahooAuthed((crumb) => `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(tickers.join(','))}&crumb=${encodeURIComponent(crumb)}`);
    if (!res.ok) throw new Error('ism batch HTTP ' + res.status);
    const data = await res.json();
    const byTicker = {};
    for (const q of data?.quoteResponse?.result || []) byTicker[q.symbol] = q;
    chunk.forEach((s, i) => { const q = byTicker[tickers[i]]; const o = q && yahooQuoteOut(q, s, sourceLabel); if (o) out[s] = o; });
  }
  const missing = symbols.filter((s) => !out[s] && !s.includes('.'));
  if (missing.length && missing.length <= 40) {
    try {
      const bt = missing.map((s) => s + '.BO');
      const r2 = await yahooAuthed((crumb) => `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(bt.join(','))}&crumb=${encodeURIComponent(crumb)}`);
      if (r2.ok) {
        const d2 = await r2.json();
        for (const q of d2?.quoteResponse?.result || []) {
          const sym = q.symbol.replace(/\.BO$/, '');
          const o = yahooQuoteOut(q, sym, sourceLabel);
          if (o && !out[sym] && missing.includes(sym)) out[sym] = o;
        }
      }
    } catch { /* best effort */ }
  }
  return out;
}
async function ismDetailPorted(sym) {
  const ticker = yahooTicker(sym);
  const modules = 'price,summaryDetail,defaultKeyStatistics,assetProfile';
  const res = await yahooAuthed((crumb) => `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=${modules}&crumb=${encodeURIComponent(crumb)}`);
  if (!res.ok) return null;
  const result = (await res.json())?.quoteSummary?.result?.[0];
  if (!result) return null;
  const { price = {}, summaryDetail = {}, defaultKeyStatistics = {}, assetProfile = {} } = result;
  if (yRaw(price.regularMarketPrice) === null) return null;
  return {
    symbol: sym, companyName: price.longName || price.shortName || sym, currency: price.currency || 'INR',
    price: yRaw(price.regularMarketPrice), prevClose: yRaw(price.regularMarketPreviousClose),
    open: yRaw(price.regularMarketOpen) ?? yRaw(summaryDetail.open), high: yRaw(price.regularMarketDayHigh), low: yRaw(price.regularMarketDayLow),
    yearHigh: yRaw(summaryDetail.fiftyTwoWeekHigh), yearLow: yRaw(summaryDetail.fiftyTwoWeekLow),
    volume: yRaw(price.regularMarketVolume), marketCap: yRaw(price.marketCap) ?? yRaw(summaryDetail.marketCap),
    peRatio: yRaw(summaryDetail.trailingPE),
    dividendYield: yRaw(summaryDetail.dividendYield) !== null ? yRaw(summaryDetail.dividendYield) * 100 : null,
    bookValue: yRaw(defaultKeyStatistics.bookValue), eps: yRaw(defaultKeyStatistics.trailingEps),
    sector: assetProfile.sector || 'N/A', industry: assetProfile.industry || 'N/A',
    asOf: yRaw(price.regularMarketTime), source: 'ISM/Yahoo (delayed)',
  };
}

/* ---- Standalone-original bridge: prefer the unmodified repo running locally
 * (node indian-stock-api/run-local.mjs on :8787, or wrangler dev). The ported
 * implementations above remain as automatic fallback when it's unreachable. ---- */
const ISM_BASE = (process.env.ISM_BASE || 'http://127.0.0.1:8787').replace(/\/+$/, '');
let ismProbe = { at: 0, ok: false };
async function ismStandaloneUp() {
  if (Date.now() - ismProbe.at < 30000) return ismProbe.ok;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 900);
    const r = await fetch(ISM_BASE + '/', { signal: ctl.signal });
    clearTimeout(t);
    ismProbe = { at: Date.now(), ok: r.ok };
  } catch { ismProbe = { at: Date.now(), ok: false }; }
  return ismProbe.ok;
}
async function ismFetchJson(path) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(ISM_BASE + path, { signal: ctl.signal });
    if (!r.ok) throw new Error('ISM HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
async function tvSymbolSearch(query) {
  try {
    const u = `https://symbol-search.tradingview.com/symbol_search/v3/?text=${encodeURIComponent(query)}&hl=1&exchange=NSE&lang=en&search_type=undefined&domain=production&sort_by_country=IN`;
    const j = await fetchJson(u, { headers: { 'User-Agent': UA, Accept: 'application/json', Origin: 'https://in.tradingview.com' } });
    const out = [];
    for (const it of (j?.symbols || [])) {
      const sym = String(it.symbol || '').replace(/<[^>]+>/g, '').toUpperCase();
      const ex = String(it.exchange || '').toUpperCase();
      const type = String(it.type || '').toLowerCase();
      if (!sym) continue;
      if (ex && !/^(NSE|BSE)$/.test(ex)) continue;
      if (type && !/stock|equity|common/.test(type)) continue;
      out.push({ symbol: sym.replace(/\.(NS|BO)$/, ''), company_name: it.description || sym, source: 'tradingview' });
    }
    return out.slice(0, 10);
  } catch { return []; }
}

function cleanResolveName(name) {
  return String(name || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[.\-_,]/g, ' ')
    .replace(/\b(ltd|limited|pvt|private|plc|inc|co|company|corp|corporation|india|indian|the)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function resolveSymbolName(name) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  const variants = [...new Set([raw, cleanResolveName(raw), raw.replace(/[.\-_,]/g, ' ').replace(/\s+/g, ' ').trim()])].filter((v) => v.length >= 2);
  const seen = new Set(); const results = [];
  for (const v of variants) {
    const [ism, tv] = await Promise.all([ismSearch(v).catch(() => []), tvSymbolSearch(v).catch(() => [])]);
    for (const r of [...ism, ...tv]) {
      const sym = String(r.symbol || '').toUpperCase().replace(/\.(NS|BO)$/, '');
      if (!sym || seen.has(sym)) continue;
      seen.add(sym); results.push({ ...r, symbol: sym });
    }
    if (results.length) break; // first variant that yields candidates
  }
  // prefer exact-ish name match, else first NSE-ish result
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const q = norm(cleanResolveName(raw) || raw);
  const score = (r) => {
    const n = norm(r.company_name || r.symbol || '');
    if (!q || !n) return 0;
    if (n === q) return 100;
    if (n.includes(q) || q.includes(n)) return 80;
    const qWords = new Set(q.split(' ').filter(w => w.length > 2));
    const nWords = new Set(n.split(' ').filter(w => w.length > 2));
    let inter = 0; for (const w of qWords) if (nWords.has(w)) inter++;
    return inter * 10;
  };
  results.sort((a, b) => score(b) - score(a) || String(a.symbol).length - String(b.symbol).length);
  const best = results[0] || null;
  if (!best) return null;
  const s = score(best);
  // Require a confident name match to avoid wrong-symbol mappings.
  // >=80: strong substring match; >=30: at least 3 meaningful words overlap.
  // Also accept exact symbol match.
  const qSym = norm(raw).replace(/\s+/g, '');
  const bestSym = norm(best.symbol).replace(/\s+/g, '');
  if (s < 30 && qSym !== bestSym) return null;
  return best;
}
async function ismSearch(query) {
  const mfP = amfiSearch(query);          // AMFI schemes via the Python helper ([] when it fails)
  let results = null;
  if (await ismStandaloneUp()) {
    try {
      const j = await ismFetchJson('/search?q=' + encodeURIComponent(query));
      const hits = (j.results || []).map((r) => ({ symbol: r.symbol, company_name: r.company_name, source: 'ism-original' })).filter((r) => r.symbol);
      if (hits.length) results = hits.slice(0, 15);
    } catch { /* fall back to port */ }
  }
  if (!results) results = await ismSearchPorted(query);
  const mf = await mfP.catch(() => []);
  return [...results, ...mf].slice(0, 20);
}
async function ismQuotes(symbols) {
  if (await ismStandaloneUp()) {
    try {
      const normal = symbols.filter((s) => !ISM_INDICES.has(s));
      const out = {};
      for (let off = 0; off < normal.length; off += 300) {
        const chunk = normal.slice(off, off + 300);
        const j = await ismFetchJson('/stock/list?symbols=' + encodeURIComponent(chunk.join(',')) + '&res=num');
        for (const st of (j.stocks || [])) {
          if (st.error || st.last_price == null) continue;
          const price = Number(st.last_price);
          const chg = Number(st.change);
          const pct = Number(st.percent_change);
          out[String(st.symbol).toUpperCase()] = {
            price, prevClose: Number.isFinite(chg) ? price - chg : null,
            change: Number.isFinite(chg) ? chg : null,
            changePct: Number.isFinite(pct) ? pct : (Number.isFinite(chg) && price - chg ? chg / (price - chg) * 100 : null),
            open: null, high: null, low: null,
            volume: st.volume ?? null, marketCap: st.market_cap ?? null, peRatio: st.pe_ratio ?? null,
            asOf: Math.floor(Date.now() / 1000),
            companyName: st.company_name || null, source: 'ISM original (delayed)',
          };
        }
      }
      const missing = symbols.filter((s) => !out[s]);
      if (missing.length) Object.assign(out, await ismQuotesPorted(missing, 'ISM/Yahoo (delayed)'));
      return out;
    } catch { /* fall back to port */ }
  }
  return ismQuotesPorted(symbols);
}
async function ismDetail(sym) {
  if (await ismStandaloneUp()) {
    try {
      const j = await ismFetchJson('/stock?symbol=' + encodeURIComponent(sym) + '&res=num');
      const d = j.data || {};
      const num = (v) => (typeof v === 'number' ? v : (v == null || v === 'N/A' ? null : Number(v)));
      return {
        symbol: j.symbol || sym, companyName: d.company_name || sym, currency: d.currency || 'INR',
        price: num(d.last_price), prevClose: num(d.previous_close), open: num(d.open),
        high: num(d.day_high), low: num(d.day_low), yearHigh: num(d.year_high), yearLow: num(d.year_low),
        volume: num(d.volume), marketCap: num(d.market_cap), peRatio: num(d.pe_ratio),
        dividendYield: num(d.dividend_yield), bookValue: num(d.book_value), eps: num(d.earnings_per_share),
        sector: d.sector || 'N/A', industry: d.industry || 'N/A',
        asOf: d.last_update ? Math.floor(Date.parse(d.last_update) / 1000) || null : null,
        source: 'ISM original (delayed)',
      };
    } catch { /* fall back to port */ }
  }
  return ismDetailPorted(sym);
}

/* ================= Market news ================= */
const NEWS_QUERY = { NIFTY: 'Nifty 50 India', BANKNIFTY: 'Nifty Bank India', FINNIFTY: 'Nifty Financial Services India', SENSEX: 'BSE Sensex India', RELIANCE: 'Reliance Industries India', TCS: 'Tata Consultancy Services India', HDFCBANK: 'HDFC Bank India', INFY: 'Infosys India' };
function decodeXml(s) {
  return String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
function xmlTag(block, tag) {
  const m = String(block).match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return decodeXml(m?.[1] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
async function googleNews(sym) {
  const query = NEWS_QUERY[sym] || `${sym} India stock`;
  const r = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`, { headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, text/xml' } });
  if (!r.ok) throw new Error('Google News HTTP ' + r.status);
  const text = await r.text();
  const news = [...text.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => {
    const block = m[1];
    const published = Date.parse(xmlTag(block, 'pubDate'));
    const srcTag = block.match(/<source\b([^>]*)>([\s\S]*?)<\/source>/i);
    const publisherUrl = decodeXml(srcTag?.[1]?.match(/url=["']([^"']+)["']/i)?.[1] || '');
    const image = block.match(/<media:content\b[^>]*url=["']([^"']+)["']/i)?.[1]
      || block.match(/<enclosure\b[^>]*url=["']([^"']+)["']/i)?.[1]
      || block.match(/<media:thumbnail\b[^>]*url=["']([^"']+)["']/i)?.[1] || null;
    return { title: xmlTag(block, 'title'), publisher: xmlTag(block, 'source') || 'Google News', publisherUrl, image, link: xmlTag(block, 'link'), providerPublishTime: Number.isFinite(published) ? Math.floor(published / 1000) : null };
  }).filter((n) => n.title && /^https?:\/\//i.test(n.link)).slice(0, 12);
  return { symbol: sym, source: 'Google News RSS', news };
}
async function yahooNews(sym) {
  const query = NEWS_QUERY[sym] || sym;
  const j = await fetchJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&newsCount=12&quotesCount=0`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  });
  const origin = (link) => { try { return new URL(link).origin; } catch { return ''; } };
  const news = (j.news || []).map((n) => ({
    title: String(n.title || '').trim(),
    publisher: String(n.publisher || 'Yahoo Finance').trim(),
    publisherUrl: origin(n.link),
    image: n.thumbnail?.resolutions?.slice(-1)[0]?.url || null,
    link: String(n.link || '').trim(),
    providerPublishTime: Number(n.providerPublishTime) || null,
  })).filter((n) => n.title && /^https?:\/\//i.test(n.link)).slice(0, 12);
  return { symbol: sym, source: 'Yahoo Finance search', news };
}
async function marketNews(sym) {
  try { return await googleNews(sym); }
  catch { return yahooNews(sym); }
}

/* ================= TradingView scanner (keyless NSE quotes) ================= */
// scanner.tradingview.com answers without an account or API key and covers
// NSE/BSE symbols in one batched request. Some symbols differ from NSE naming
// (dashes become underscores, NIFTYIT is CNXIT), so misses are retried.
const TV_TICKER = { SENSEX: 'BSE:SENSEX', NIFTYIT: 'NSE:CNXIT' };
async function tvScan(tickers) {
  if (!tickers.length) return [];
  const j = await fetchJson('https://scanner.tradingview.com/india/scan', {
    method: 'POST',
    headers: { 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbols: { tickers }, columns: ['close', 'change', 'change_abs', 'volume', 'name', 'description'] }),
  }, 12000);
  return Array.isArray(j.data) ? j.data : [];
}
function tvRowQuote(row) {
  const [close, changePct, changeAbs, volume, name, description] = row.d || [];
  if (close == null) return null;
  return {
    price: close, prevClose: changeAbs != null ? close - changeAbs : null,
    change: changeAbs ?? null, changePct: changePct ?? null,
    open: null, high: null, low: null, volume: volume ?? null,
    companyName: description || name || null,
    asOf: Math.floor(Date.now() / 1000), source: 'TradingView (NSE)',
  };
}
async function tvQuotes(symbols) {
  const out = {};
  const want = symbols.filter((s) => !/^(BTC|ETH)$/.test(s));
  if (!want.length) return out;
  const tick = (s) => TV_TICKER[s] || ('NSE:' + s);
  const apply = (rows, tickerOf) => {
    for (const row of rows) {
      const sym = tickerOf.get(row.s); if (!sym || out[sym]) continue;
      const q = tvRowQuote(row); if (q) out[sym] = q;
    }
  };
  apply(await tvScan(want.map(tick)), new Map(want.map((s) => [tick(s), s])));
  const miss = want.filter((s) => !out[s] && /-/.test(s));
  if (miss.length) {
    const tk = (s) => 'NSE:' + s.replace(/-/g, '_');
    apply(await tvScan(miss.map(tk)), new Map(miss.map((s) => [tk(s), s])));
  }
  return out;
}

/* ================= Google Sheets (portfolio watchlist sync) ================= */
// The portfolio sheet. It must be shared as "Anyone with the link can view" -
// Google refuses gviz access to private sheets without OAuth.
const PORTFOLIO_SHEET_ID = '1o3lvUKpu6xAMa0z4v-kQNpIYBfiqVfiqf1P3jAxvWUQ';
const sheetCache = new Map();
async function fetchSheetRows(sheet) {
  const hit = sheetCache.get(sheet);
  if (hit && Date.now() - hit.at < 60 * 1000) return hit.data;
  const target = `https://docs.google.com/spreadsheets/d/${PORTFOLIO_SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheet)}`;
  const r = await fetch(target, { headers: { 'User-Agent': UA, Accept: 'text/csv, text/plain, */*' } });
  const text = await r.text();
  if (!r.ok || /^\s*<!DOCTYPE html/i.test(text) || /ACCESS_DENIED|not publicly viewable/i.test(text)) {
    const e = new Error('Sheet not accessible - share it as "Anyone with the link can view"');
    e.status = 409;
    throw e;
  }
  const rows = text.split(/\r?\n/).filter((l) => l.trim()).map(parseCsvLine);
  const data = { rows, count: rows.length };
  sheetCache.set(sheet, { at: Date.now(), data });
  return data;
}
/* NSE equity master list (the official EQUITY_L.csv archive). Cached for a
   day; it is a plain public file, no session or WAF workaround involved. */
let nseMasterCache = { at: 0, symbols: [] };
async function nseEquityMaster() {
  if (nseMasterCache.symbols.length && Date.now() - nseMasterCache.at < 24 * 3600 * 1000) return nseMasterCache;
  const r = await fetch('https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv', { headers: { 'User-Agent': UA, Accept: 'text/csv, text/plain, */*' } });
  if (!r.ok) throw new Error('NSE master ' + r.status);
  const text = await r.text();
  const symbols = [];
  const seen = new Set();
  for (const line of text.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const cols = line.split(',');
    const sym = (cols[0] || '').trim().toUpperCase();
    const series = (cols[2] || '').trim().toUpperCase();
    if (!sym || seen.has(sym)) continue;
    if (series && !['EQ', 'BE'].includes(series)) continue;
    seen.add(sym); symbols.push(sym);
  }
  if (!symbols.length) throw new Error('empty NSE master');
  nseMasterCache = { at: Date.now(), symbols };
  return nseMasterCache;
}

/* ================= Company fundamentals ================= */
async function yahooFundamentals(sym) {
  const ticker = yahooTicker(sym);
  const modules = 'price,summaryDetail,defaultKeyStatistics,financialData,assetProfile';
  const res = await yahooAuthed((crumb) => `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=${modules}&crumb=${encodeURIComponent(crumb)}`);
  if (!res.ok) return null;
  const result = (await res.json())?.quoteSummary?.result?.[0];
  if (!result) return null;
  const { price = {}, summaryDetail = {}, defaultKeyStatistics = {}, financialData = {}, assetProfile = {} } = result;
  const n = yRaw;
  return {
    symbol: sym,
    companyName: price.longName || price.shortName || sym,
    currency: price.currency || 'INR',
    exchange: price.exchangeName || null,
    sector: assetProfile.sector || null,
    industry: assetProfile.industry || null,
    website: assetProfile.website || null,
    summary: assetProfile.longBusinessSummary || null,
    employees: n(assetProfile.fullTimeEmployees),
    city: assetProfile.city || null,
    country: assetProfile.country || null,
    price: n(price.regularMarketPrice),
    prevClose: n(price.regularMarketPreviousClose),
    marketCap: n(price.marketCap) ?? n(summaryDetail.marketCap),
    enterpriseValue: n(defaultKeyStatistics.enterpriseValue),
    pe: n(summaryDetail.trailingPE),
    forwardPe: n(summaryDetail.forwardPE) ?? n(defaultKeyStatistics.forwardPE),
    peg: n(defaultKeyStatistics.pegRatio),
    pb: n(defaultKeyStatistics.priceToBook),
    eps: n(defaultKeyStatistics.trailingEps),
    forwardEps: n(defaultKeyStatistics.forwardEps),
    dividendYield: n(summaryDetail.dividendYield) !== null ? n(summaryDetail.dividendYield) * 100 : null,
    beta: n(summaryDetail.beta) ?? n(defaultKeyStatistics.beta),
    week52High: n(summaryDetail.fiftyTwoWeekHigh),
    week52Low: n(summaryDetail.fiftyTwoWeekLow),
    volume: n(price.regularMarketVolume),
    avgVolume: n(summaryDetail.averageVolume) ?? n(summaryDetail.averageDailyVolume10Day),
    revenue: n(financialData.totalRevenue),
    revenueGrowth: n(financialData.revenueGrowth),
    grossMargins: n(financialData.grossMargins),
    operatingMargins: n(financialData.operatingMargins),
    profitMargins: n(financialData.profitMargins),
    ebitdaMargins: n(financialData.ebitdaMargins),
    roe: n(financialData.returnOnEquity),
    roa: n(financialData.returnOnAssets),
    debtToEquity: n(financialData.debtToEquity),
    currentRatio: n(financialData.currentRatio),
    totalCash: n(financialData.totalCash),
    totalDebt: n(financialData.totalDebt),
    freeCashflow: n(financialData.freeCashflow),
    operatingCashflow: n(financialData.operatingCashflow),
    earningsGrowth: n(financialData.earningsGrowth),
    targetMean: n(financialData.targetMeanPrice),
    targetHigh: n(financialData.targetHighPrice),
    targetLow: n(financialData.targetLowPrice),
    recommendation: financialData.recommendationKey || null,
    analysts: n(financialData.numberOfAnalystOpinions),
    asOf: n(price.regularMarketTime),
    source: 'ISM/Yahoo (delayed)',
  };
}

/* ================= Economic calendar ================= */
let calendarCache = { key: '', at: 0, data: null };
const CAL_IMP = { 1: 'high', 0: 'medium', '-1': 'low' };
async function economicCalendar(from, to) {
  const key = `${from}|${to}`;
  if (calendarCache.key === key && Date.now() - calendarCache.at < 10 * 60 * 1000) return calendarCache.data;
  const r = await fetch(`https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&countries=IN,US`, {
    headers: { 'User-Agent': UA, Origin: 'https://www.tradingview.com', Referer: 'https://www.tradingview.com/', Accept: 'application/json' },
  });
  if (!r.ok) throw new Error('Calendar HTTP ' + r.status);
  const j = await r.json();
  const events = (j.result || []).map((e) => ({
    id: String(e.id || ''), title: String(e.title || '').trim(), country: e.country, currency: e.currency || null,
    date: e.date, importance: CAL_IMP[e.importance] || 'low',
    actual: e.actual ?? null, forecast: e.forecast ?? null, previous: e.previous ?? null,
    unit: e.unit || '', period: e.period || '', source: e.source || '',
  })).filter((e) => e.title && e.date && (e.country === 'IN' || e.importance !== 'low'))
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  const data = { source: 'TradingView economic calendar', from, to, count: events.length, events };
  calendarCache = { key, at: Date.now(), data };
  return data;
}

/* ================= routes ================= */
async function handleQuotes(res, url) {
  const t0 = Date.now();
  const raw = (url.searchParams.get('symbols') || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const symbols = [...new Set(raw)].slice(0, 1200);
  if (!symbols.length) return json(res, 400, { error: 'no symbols' });
  // MF-<code> symbols quote from the AMFI scheme index (NAV); everything else
  // runs the Dhan → ISM → NSE → Yahoo chain below.
  const mfSyms = symbols.filter((s) => s.startsWith('MF-'));
  const rest = symbols.filter((s) => !s.startsWith('MF-'));
  // 1) Dhan — real-time, if configured. Missing symbols fall through individually.
  if (dhanConfigured) {
    try {
      const quotes = await dhanQuotes(rest);
      const missing = rest.filter((s) => !quotes[s]);
      await mapLimit(missing, 6, async (s) => { try { quotes[s] = await nseQuote(s); } catch { /* yahoo below */ } });
      await mapLimit(rest.filter((s) => !quotes[s]), 6, async (s) => {
        try { const y = await yahooCandlesAny(yahooTicker(s), '1d', '1d'); const last = y.candles[y.candles.length - 1]; if (last) quotes[s] = { price: y.price ?? last.c, prevClose: y.prevClose ?? last.o, open: last.o, high: last.h, low: last.l, volume: last.v, asOf: y.asOf, source: 'Yahoo (delayed)' }; } catch { /* skip */ }
      });
      Object.assign(quotes, await mfQuotes(mfSyms));
      return json(res, 200, { provider: 'dhan', at: Date.now(), ms: Date.now() - t0, quotes, missing: symbols.filter((s) => !quotes[s]) });
    } catch (e) { /* fall through to ISM/NSE/Yahoo */ }
  }
  const quotes = {}; let ismOk = false, nseOk = false, tvOk = false;
  // 2) ISM batch: one /stock/list call per 300 symbols (standalone original) +
  //    Yahoo v7 batch for indices & stragglers (delayed ~15 min, exchange rule).
  try {
    const ism = await ismQuotes(rest.filter((s) => !quotes[s]));
    for (const [s, q] of Object.entries(ism)) { quotes[s] = q; ismOk = true; }
  } catch { /* fall through */ }
  // 3) TradingView scanner: keyless NSE/BSE quotes in one batch.
  try {
    const tv = await tvQuotes(rest.filter((s) => !quotes[s]).slice(0, 1000));
    for (const [s, q] of Object.entries(tv)) { quotes[s] = q; tvOk = true; }
  } catch { /* fall through */ }
  // 4) NSE website per remaining symbol (best effort - NSE's WAF often blocks
  //    server-side requests; the breaker stops retrying every poll).
  if (Date.now() >= nseDownUntil) {
    const afterIsm = rest.filter((s) => !quotes[s]);
    await mapLimit(afterIsm, 6, async (s) => { try { quotes[s] = await nseQuote(s); nseOk = true; } catch { /* next */ } });
  }
  // 5) Yahoo chart per remaining symbol (delayed but reliable), 6-way parallel.
  await mapLimit(rest.filter((s) => !quotes[s]), 6, async (s) => {
    try { const y = await yahooCandlesAny(yahooTicker(s), '1d', '1d'); const last = y.candles[y.candles.length - 1]; if (last) quotes[s] = { price: y.price ?? last.c, prevClose: y.prevClose ?? last.o, open: last.o, high: last.h, low: last.l, volume: last.v, asOf: y.asOf, source: 'Yahoo (delayed)' }; } catch { /* skip */ }
  });
  Object.assign(quotes, await mfQuotes(mfSyms));
  json(res, 200, { provider: ismOk ? 'ism' : tvOk ? 'tradingview' : nseOk ? 'nse' : 'yahoo', at: Date.now(), ms: Date.now() - t0, quotes, missing: symbols.filter((s) => !quotes[s]) });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/chart') {
      const ticker = url.searchParams.get('ticker') || 'RELIANCE.NS';
      const interval = url.searchParams.get('interval') || '5m';
      const range = url.searchParams.get('range') || '5d';
      const target = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}&includePrePost=false`;
      const upstream = await fetch(target, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      res.writeHead(upstream.status, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=30' });
      return res.end(await upstream.text());
    }
    if (url.pathname === '/api/scan-bars') return handleScanBars(res, url);
    if (url.pathname === '/api/candles') {
      const sym = (url.searchParams.get('symbol') || 'RELIANCE').toUpperCase().replace(/\.(NS|BO)$/, '');
      const tf = url.searchParams.get('tf') || '5m';
      const range = url.searchParams.get('range') || '';
      const source = String(url.searchParams.get('source') || 'auto').toLowerCase();
      if (!['auto', 'yahoo', 'nse', 'dhan'].includes(source)) return json(res, 400, { error: 'source must be auto, yahoo, nse, or dhan' });
      try {
        const r = await realCandles(sym, tf, undefined, range || undefined, source);
        return json(res, 200, { symbol: sym, tf, requestedSource: source, source: r.source, price: r.price, prevClose: r.prevClose, asOf: r.asOf, events: r.events, candles: r.candles });
      } catch (e) {
        return json(res, 502, { error: `No live candles for ${sym} ${tf}: ${String(e.message || e)}` });
      }
    }
    if (url.pathname === '/api/universe') {
      try {
        const m = await nseEquityMaster();
        return json(res, 200, { symbols: m.symbols, count: m.symbols.length, source: 'NSE equity master', asOf: m.at });
      } catch (e) {
        return json(res, 502, { error: 'No NSE symbol master: ' + String(e.message || e) });
      }
    }
    if (url.pathname === '/api/drawings' && req.method === 'GET') {
      return json(res, 200, { drawings: drawServer.drawings, sync: drawServer.sync });
    }
    if (url.pathname === '/api/drawings' && req.method === 'PUT') {
      const body = await readJsonBody(req).catch(() => null);
      if (!body) return json(res, 400, { error: 'invalid JSON body' });
      const sym = String(body.symbol || '').toUpperCase();
      if (!DRAW_SYM_RE.test(sym)) return json(res, 400, { error: 'bad symbol' });
      const arr = sanitizeDrawings(body.drawings);
      if (!arr) return json(res, 400, { error: 'drawings must be an array' });
      if (arr.length) drawServer.drawings[sym] = arr; else delete drawServer.drawings[sym];
      await saveDrawServer();
      return json(res, 200, { ok: true, symbol: sym, count: arr.length });
    }
    if (url.pathname === '/api/drawings' && req.method === 'DELETE') {
      const sym = String(url.searchParams.get('symbol') || '').toUpperCase();
      if (!DRAW_SYM_RE.test(sym)) return json(res, 400, { error: 'bad symbol' });
      delete drawServer.drawings[sym];
      await saveDrawServer();
      return json(res, 200, { ok: true, symbol: sym });
    }
    if (url.pathname === '/api/drawings/sync' && req.method === 'PUT') {
      const body = await readJsonBody(req).catch(() => null);
      if (!body) return json(res, 400, { error: 'invalid JSON body' });
      const arr = sanitizeDrawings(body.drawings);
      if (!arr) return json(res, 400, { error: 'drawings must be an array' });
      drawServer.sync = arr;
      await saveDrawServer();
      return json(res, 200, { ok: true, count: arr.length });
    }
    if (url.pathname === '/api/provider') {
      const py = await pythonBin().catch(() => null);
      return json(res, 200, {
        dhanConfigured, ism: true, ismStandalone: await ismStandaloneUp(), ismBase: ISM_BASE,
        python: py, jugaad: Boolean(py),
        nseCharting: true, bharatSmData: true,
        quotes: dhanConfigured ? 'dhan' : 'ism→nse→yahoo (+AMFI NAV for MF- symbols)',
        candles: (dhanConfigured ? 'dhan→' : '') + 'nse-charting(Bharat-SM-Data API, intraday)→jugaad(NSE/niftyindices/AMFI EOD)→yahoo (real, no demo fallback)',
      });
    }
    if (url.pathname === '/api/ism/search') {
      const q = url.searchParams.get('q') || '';
      return json(res, 200, { status: 'success', query: q, results: await ismSearch(q) });
    }
    if (url.pathname === '/api/resolve') {
      const name = url.searchParams.get('name') || url.searchParams.get('q') || '';
      if (!name.trim()) return json(res, 400, { error: 'name is required' });
      const hit = await resolveSymbolName(name);
      return json(res, 200, { status: 'success', name, symbol: hit?.symbol || null, company_name: hit?.company_name || null, source: hit?.source || null });
    }
    if (url.pathname === '/api/ism/stock') {
      const sym = (url.searchParams.get('symbol') || 'RELIANCE').toUpperCase().replace(/\.(NS|BO)$/, '');
      const d = await ismDetail(sym);
      if (!d) return json(res, 404, { status: 'error', message: 'No data for ' + sym });
      return json(res, 200, d);
    }
    if (url.pathname === '/api/news') {
      const sym = (url.searchParams.get('symbol') || 'NIFTY').toUpperCase().replace(/\.(NS|BO)$/, '');
      try { return json(res, 200, await marketNews(sym)); }
      catch (e) { return json(res, 502, { error: `No news for ${sym}: ${String(e.message || e)}`, symbol: sym, news: [] }); }
    }
    if (url.pathname === '/api/sheet') {
      const sheet = url.searchParams.get('sheet') || '';
      if (!sheet) return json(res, 400, { error: 'sheet is required' });
      try { return json(res, 200, { sheet, ...(await fetchSheetRows(sheet)) }); }
      catch (e) { return json(res, e.status || 502, { error: String(e.message || e), sheet }); }
    }
    if (url.pathname === '/api/calendar') {
      const now = new Date();
      const from = url.searchParams.get('from') || new Date(now.getTime() - 7 * 864e5).toISOString().slice(0, 10);
      const to = url.searchParams.get('to') || new Date(now.getTime() + 14 * 864e5).toISOString().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return json(res, 400, { error: 'from/to must be YYYY-MM-DD' });
      try { return json(res, 200, await economicCalendar(from, to)); }
      catch (e) { return json(res, 502, { error: `Calendar unavailable: ${String(e.message || e)}`, events: [] }); }
    }
    if (url.pathname === '/api/fundamentals') {
      const sym = (url.searchParams.get('symbol') || '').toUpperCase().replace(/\.(NS|BO)$/, '');
      if (!sym) return json(res, 400, { error: 'symbol is required' });
      try {
        const d = await yahooFundamentals(sym);
        if (!d) return json(res, 404, { error: `No fundamentals for ${sym}`, symbol: sym });
        return json(res, 200, d);
      } catch (e) {
        return json(res, 502, { error: `Fundamentals unavailable for ${sym}: ${String(e.message || e)}`, symbol: sym });
      }
    }
    if (url.pathname === '/api/quotes') return handleQuotes(res, url);
    if (url.pathname === '/api/candles/dhan') {
      if (!dhanConfigured) return json(res, 503, { error: 'Dhan not configured — set DHAN_CLIENT_ID / DHAN_ACCESS_TOKEN in .env' });
      const sym = (url.searchParams.get('symbol') || 'RELIANCE').toUpperCase();
      const tf = url.searchParams.get('tf') || '5m';
      return json(res, 200, await dhanCandles(sym, tf));
    }
  } catch (e) {
    return json(res, 502, { error: String(e.message || e) });
  }
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`MarketViewer -> http://localhost:${PORT}  (Dhan real-time: ${dhanConfigured ? 'ON' : 'off — add .env for no-delay quotes'})`);
  // Warm the optional Python probe in the background so the first chart request
  // doesn't pay for it. Missing python just means Yahoo serves everything.
  pythonBin().then((bin) => console.log(`jugaad-data helper: ${bin ? 'python via ' + bin : 'NOT AVAILABLE (pip install jugaad-data) — Yahoo fallback only'}`)).catch(() => {});
});
