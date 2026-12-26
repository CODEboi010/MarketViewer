/*
 * ============================================================================
 *  chart.js — canvas chart engine (the fast part)
 * ----------------------------------------------------------------------------
 *  Why this is smooth where a React/DOM chart janks:
 *   1. ONE <canvas>. Candles are pixels, not 1,000 DOM nodes.
 *   2. Only VISIBLE bars are drawn (a 1,000-bar dataset draws ~120 candles).
 *   3. Rendering happens only when `dirty` (pan/zoom/tick/hover) inside a
 *      single requestAnimationFrame loop — never per-event, never per-tick.
 *   4. Indicators are precomputed arrays (indicators.js); drawing just reads.
 *
 *  Tweak: colors below, AXIS_W, min/max spacing. That's the whole surface.
 * ============================================================================
 */
window.AM = window.AM || {};
(function (AM) {
  const AXIS_W = 70, TIME_H = 22, GAP = 8;
  const COL = {
    up: '#26a69a', down: '#ef5350', grid: 'rgba(255,255,255,0.07)',
    text: '#9aa4b2', volUp: 'rgba(38,166,154,0.45)', volDn: 'rgba(239,83,80,0.45)',
    emaFast: '#ffb74d', emaSlow: '#4fc3f7', vwap: '#ba68c8', st: '#26a69a',
    rsi: '#ab47bc', macd: '#4fc3f7', signal: '#ff8a65', last: '#f5c542',
    bb: 'rgba(79,195,247,0.55)', ichTenkan: '#e53935', ichKijun: '#1565c0',
    pp: '#f5c542', piv: 'rgba(245,197,66,0.5)', compare: '#ffd54f', drawing: '#4fc3f7',
    line: '#2962ff', hlc: 'rgba(41,98,255,0.16)', baseUp: 'rgba(38,166,154,0.24)', baseDn: 'rgba(239,83,80,0.24)',
    baseLine: '#787b86',
    sma200: '#f06292', psar: '#66bb6a',
  };
  const CHART_THEMES = {
    midnight: {
      label: 'Midnight', light: false, bg: '#000000', gap: '#1e222d', grid: 'rgba(255,255,255,0.07)', text: '#9aa4b2',
      up: '#26a69a', down: '#ef5350', volUp: 'rgba(38,166,154,0.45)', volDn: 'rgba(239,83,80,0.45)',
      last: '#f5c542', lastText: '#111111', baseUp: 'rgba(38,166,154,0.24)', baseDn: 'rgba(239,83,80,0.24)', baseLine: '#787b86',
      subGrid: 'rgba(255,255,255,0.18)', axis: 'rgba(180,186,198,.28)', crosshair: 'rgba(255,255,255,0.35)',
      hoverBg: '#2a2e35', hoverText: '#ffffff', pillText: '#0b0e11',
    },
    slate: {
      label: 'Slate', light: false, bg: '#0f172a', gap: '#1e293b', grid: 'rgba(148,163,184,0.10)', text: '#94a3b8',
      up: '#2dd4bf', down: '#fb7185', volUp: 'rgba(45,212,191,0.42)', volDn: 'rgba(251,113,133,0.42)',
      last: '#fbbf24', lastText: '#111827', baseUp: 'rgba(45,212,191,0.22)', baseDn: 'rgba(251,113,133,0.22)', baseLine: '#94a3b8',
      subGrid: 'rgba(148,163,184,0.20)', axis: 'rgba(148,163,184,0.30)', crosshair: 'rgba(226,232,240,0.35)',
      hoverBg: '#334155', hoverText: '#f8fafc', pillText: '#0f172a',
    },
    graphite: {
      label: 'Graphite', light: false, bg: '#181a20', gap: '#232733', grid: 'rgba(255,255,255,0.06)', text: '#a1a7b3',
      up: '#00c896', down: '#ff4d6a', volUp: 'rgba(0,200,150,0.42)', volDn: 'rgba(255,77,106,0.42)',
      last: '#ffd166', lastText: '#181a20', baseUp: 'rgba(0,200,150,0.22)', baseDn: 'rgba(255,77,106,0.22)', baseLine: '#a1a7b3',
      subGrid: 'rgba(255,255,255,0.16)', axis: 'rgba(180,186,198,0.26)', crosshair: 'rgba(255,255,255,0.33)',
      hoverBg: '#2d3340', hoverText: '#ffffff', pillText: '#181a20',
    },
    daylight: {
      label: 'Daylight', light: true, bg: '#ffffff', gap: '#eef0f4', grid: 'rgba(19,23,34,0.08)', text: '#787b86',
      up: '#089981', down: '#f23645', volUp: 'rgba(8,153,129,0.32)', volDn: 'rgba(242,54,69,0.32)',
      last: '#2962ff', lastText: '#ffffff', baseUp: 'rgba(8,153,129,0.22)', baseDn: 'rgba(242,54,69,0.22)', baseLine: '#787b86',
      subGrid: 'rgba(19,23,34,0.16)', axis: 'rgba(120,123,134,0.34)', crosshair: 'rgba(19,23,34,0.35)',
      hoverBg: '#e0e3eb', hoverText: '#131722', pillText: '#0b0e11',
    },
    paper: {
      label: 'Paper', light: true, bg: '#f7f2e8', gap: '#e7ddcb', grid: 'rgba(80,65,45,0.10)', text: '#6b6257',
      up: '#0f8a6c', down: '#c2413a', volUp: 'rgba(15,138,108,0.30)', volDn: 'rgba(194,65,58,0.30)',
      last: '#b45309', lastText: '#ffffff', baseUp: 'rgba(15,138,108,0.20)', baseDn: 'rgba(194,65,58,0.20)', baseLine: '#8a7f70',
      subGrid: 'rgba(80,65,45,0.18)', axis: 'rgba(107,98,87,0.32)', crosshair: 'rgba(60,50,35,0.35)',
      hoverBg: '#e7dcc8', hoverText: '#2c2418', pillText: '#1f1a12',
    },
    ocean: {
      label: 'Ocean', light: false, bg: '#06232e', gap: '#0c3340', grid: 'rgba(125,211,252,0.08)', text: '#8fb8c6',
      up: '#22d3ee', down: '#f472b6', volUp: 'rgba(34,211,238,0.38)', volDn: 'rgba(244,114,182,0.38)',
      last: '#fde047', lastText: '#0b1e26', baseUp: 'rgba(34,211,238,0.20)', baseDn: 'rgba(244,114,182,0.20)', baseLine: '#7ca6b4',
      subGrid: 'rgba(125,211,252,0.16)', axis: 'rgba(143,184,198,0.30)', crosshair: 'rgba(224,242,254,0.35)',
      hoverBg: '#12414f', hoverText: '#e0f2fe', pillText: '#06232e',
    },
    forest: {
      label: 'Forest', light: false, bg: '#0b1f16', gap: '#123024', grid: 'rgba(134,239,172,0.07)', text: '#9ab8a8',
      up: '#4ade80', down: '#f87171', volUp: 'rgba(74,222,128,0.36)', volDn: 'rgba(248,113,113,0.36)',
      last: '#facc15', lastText: '#08251a', baseUp: 'rgba(74,222,128,0.20)', baseDn: 'rgba(248,113,113,0.20)', baseLine: '#8ba99a',
      subGrid: 'rgba(134,239,172,0.15)', axis: 'rgba(154,184,168,0.30)', crosshair: 'rgba(220,252,231,0.32)',
      hoverBg: '#1b4231', hoverText: '#ecfdf5', pillText: '#0b1f16',
    },
    sunset: {
      label: 'Sunset', light: false, bg: '#1d1215', gap: '#2c1a1f', grid: 'rgba(253,186,116,0.08)', text: '#c4a99f',
      up: '#fb923c', down: '#e11d48', volUp: 'rgba(251,146,60,0.38)', volDn: 'rgba(225,29,72,0.38)',
      last: '#fde047', lastText: '#241016', baseUp: 'rgba(251,146,60,0.20)', baseDn: 'rgba(225,29,72,0.20)', baseLine: '#a58a80',
      subGrid: 'rgba(253,186,116,0.16)', axis: 'rgba(196,169,159,0.30)', crosshair: 'rgba(255,237,213,0.32)',
      hoverBg: '#3d2329', hoverText: '#fff7ed', pillText: '#1d1215',
    },
    neon: {
      label: 'Neon', light: false, bg: '#0a0a12', gap: '#15152a', grid: 'rgba(168,85,247,0.10)', text: '#a8a2c8',
      up: '#39ff88', down: '#ff2e88', volUp: 'rgba(57,255,136,0.34)', volDn: 'rgba(255,46,136,0.34)',
      last: '#f9e547', lastText: '#0a0a12', baseUp: 'rgba(57,255,136,0.18)', baseDn: 'rgba(255,46,136,0.18)', baseLine: '#8b86a8',
      subGrid: 'rgba(168,85,247,0.20)', axis: 'rgba(168,162,200,0.32)', crosshair: 'rgba(232,121,249,0.38)',
      hoverBg: '#23233d', hoverText: '#f5f3ff', pillText: '#0a0a12',
    },
    mono: {
      label: 'Mono', light: false, bg: '#101010', gap: '#1b1b1b', grid: 'rgba(255,255,255,0.06)', text: '#a3a3a3',
      up: '#e5e5e5', down: '#737373', volUp: 'rgba(229,229,229,0.30)', volDn: 'rgba(115,115,115,0.30)',
      last: '#ffffff', lastText: '#101010', baseUp: 'rgba(229,229,229,0.16)', baseDn: 'rgba(115,115,115,0.16)', baseLine: '#8a8a8a',
      subGrid: 'rgba(255,255,255,0.14)', axis: 'rgba(163,163,163,0.30)', crosshair: 'rgba(255,255,255,0.30)',
      hoverBg: '#2a2a2a', hoverText: '#fafafa', pillText: '#101010',
    },
  };
  const HEX6 = /^#[0-9a-f]{6}$/i;
  function hexToRgba(hex, a) {
    const n = parseInt(String(hex).slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  function hexLuma(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  }
  /* custom = { bg, grid, text, up, down } hex overrides on top of the theme */
  function resolveChartTheme(name, accent, custom) {
    const key = name === 'dark' ? 'midnight' : name === 'light' ? 'daylight' : (CHART_THEMES[name] ? name : 'midnight');
    const p = Object.assign({}, COL, CHART_THEMES[key], { name: key });
    if (/^#[0-9a-f]{6}$/i.test(accent || '')) p.line = accent;
    const c = custom || {};
    if (HEX6.test(c.bg || '')) { p.bg = c.bg; p.gap = c.bg; p.light = hexLuma(c.bg) > 0.5; }
    if (HEX6.test(c.grid || '')) p.grid = c.grid;
    if (HEX6.test(c.text || '')) p.text = c.text;
    if (HEX6.test(c.up || '')) { p.up = c.up; p.volUp = hexToRgba(c.up, 0.42); p.baseUp = hexToRgba(c.up, 0.22); }
    if (HEX6.test(c.down || '')) { p.down = c.down; p.volDn = hexToRgba(c.down, 0.42); p.baseDn = hexToRgba(c.down, 0.22); }
    return p;
  }
  const fmtP = (v) => v >= 10000 ? v.toLocaleString('en-IN', { maximumFractionDigits: 1 }) : v.toFixed(2);

  class FastChart {
    constructor(canvas, opts = {}) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d', { alpha: true });
      this.onHover = opts.onHover || (() => {});
      this.candles = [];
      this.series = {};
      this.events = null;       // {dividends, splits, currency} → marker circles
      this._eventHits = null;   // marker screen positions from the last paint (hover)
      this.spacing = 9;          // px per bar
      this.offset = 0;           // bars scrolled back from the live edge
      this.hover = null;         // {x, y}
      this.hoverIdx = -1;
      this.drag = null;
      this.W = 0; this.H = 0;
      // --- feature state (app.js drives these) ---
      this.type = 'candles';        // TradingView-like chart styles
      this.logScale = false;
      this.drawings = [];           // [{kind:'trend'|'hline', a:{t,p}, b:{t,p}}]
      this.drawingMode = '';        // '' | 'trend' | 'hline' | 'select'
      this.onDrawingChange = opts.onDrawingChange || (() => {});
      this._pendingPoints = [];     // clicks collected for the active multi-click tool
      this._dragDraw = null;        // active endpoint/body drag
      this._selDraw = null;         // last clicked drawing (Delete/Backspace target)
      this._brushPoints = null;     // freehand path being drawn
      this.magnet = false;          // snap anchors to nearest OHLC
      this.hideDrawings = false;
      this.lockDrawings = false;
      this.axisW = AXIS_W;          // resizable price-axis width (drag axis edge)
      this.subFrac = null;          // resizable sub-pane height fraction (drag pane boundary)
      this._resizeDrag = null;
      this.onResize = opts.onResize || null;
      this.theme = opts.theme || 'midnight';   // any key of CHART_THEMES (legacy 'dark'/'light' also accepted)
      this.accent = opts.accent || null;
      this.customColors = opts.customColors || null;   // { bg, grid, text, up, down } hex overrides
      this.showGrid = true;
      this.showLastLine = true;
      this.onDrawingDrag = opts.onDrawingDrag || null;  // live-sync while dragging an anchor
      this.onContextMenu = opts.onContextMenu || null;
      this.lockCursor = false;      // keep crosshair pinned to a bar (TV: Lock vertical cursor line)
      this.onDrawingComplete = opts.onDrawingComplete || null;
      this.onDrawingSelect = opts.onDrawingSelect || null;  // click on a drawing with the select tool
      this.manualScale = null;      // {mn,mx} raw prices when user drags/zooms the price axis
      this.volFrac = null;          // volume height fraction (drag volume zone)
      this.showVolume = true;
      this.scaleMode = opts.scaleMode || 'regular';  // 'regular' | 'log' | 'percent'
      this.tz = opts.tz || undefined;                  // IANA tz for axis labels
      this._axisDrag = null;
      this._toolDrag = null;
      this._pointers = new Map();   // active pointers (pinch zoom/pan)
      this._pinch = null;
      this._spacePan = false;
      this.onTextRequest = opts.onTextRequest || null;
      this._scale = null;           // last draw's price scale (for hit-testing)
      this._timeMap = new Map(); this._stepSec = 300;
      this.onViewChange = opts.onViewChange || null;   // fired after user pan/zoom (time-range sync)
      this.isActiveChart = opts.isActive || null;      // keyboard shortcuts target the active chart only
      this._bind();
      new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    }

    resize() {
      const r = this.cv.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const W = Math.max(50, r.width), H = Math.max(50, r.height);
      if (W === this.W && H === this.H && this.cv.width) return;  // no-op resize: keep pixels
      this.W = W; this.H = H;
      this.cv.width = Math.round(this.W * dpr); this.cv.height = Math.round(this.H * dpr);
      this.cv.style.width = this.W + 'px'; this.cv.style.height = this.H + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.dirty = true;
    }

    palette() { return resolveChartTheme(this.theme, this.accent, this.customColors); }
    setData(candles, series) {
      this.candles = candles || []; this.series = series || {}; this.dirty = true;
      this._timeMap = new Map();
      for (let i = 0; i < this.candles.length; i++) this._timeMap.set(this.candles[i].t, i);
      this._stepSec = this.candles.length > 1 ? Math.abs(this.candles[1].t - this.candles[0].t) || 300 : 300;
    }
    /* Dividend/split events for the marker circles (kept out of setData —
       replay slices candles without losing the event list). */
    setEvents(ev) {
      this.events = ev && ((ev.dividends && ev.dividends.length) || (ev.splits && ev.splits.length)) ? ev : null;
      this._eventHits = null;
      this.dirty = true;
    }
    setDrawings(arr) { this.drawings = Array.isArray(arr) ? arr : []; this._pendingPoints = []; this._selDraw = null; this.dirty = true; }
    addDrawing(d) { this.drawings.push(d); this._emitDrawings(); this.dirty = true; }
    /* Remove the currently selected drawing (set by clicking it with the
       select tool). Returns true when something was deleted. */
    deleteSelectedDrawing() {
      if (!this._selDraw) return false;
      const idx = this.drawings.indexOf(this._selDraw);
      if (idx < 0) { this._selDraw = null; return false; }
      this.drawings.splice(idx, 1);
      this._selDraw = null;
      this._emitDrawings();
      this.dirty = true;
      return true;
    }
    _emitDrawings() { this.onDrawingChange(this.drawings.map((d) => JSON.parse(JSON.stringify(d)))); }
    markDirty() { this.dirty = true; }

    /* ---- chart-type transforms (TradingView chart styles) ---- */
    _isDerived(type = this.type) { return type === 'heikin' || type === 'renko' || type === 'range' || type === 'linebreak'; }
    _deriveBars() {
      const type = this.type, src = this.candles;
      const key = type + '|' + src.length + '|' + (src[src.length - 1]?.t || 0) + '|' + (src[0]?.t || 0);
      if (this._derivedCache?.key === key) return this._derivedCache.bars;
      let bars = src;
      if (src.length) {
        const ranges = [];
        for (let i = Math.max(0, src.length - 20); i < src.length; i++) ranges.push(src[i].h - src[i].l);
        ranges.sort((a, b) => a - b);
        const medRange = ranges[Math.floor(ranges.length / 2)] || src[src.length - 1].c * 0.005;
        if (type === 'heikin') {
          bars = []; let haO = src[0].o, haC = src[0].c;
          for (let i = 0; i < src.length; i++) {
            const c = src[i];
            const close = (c.o + c.h + c.l + c.c) / 4;
            const open = i === 0 ? (c.o + c.c) / 2 : (haO + haC) / 2;
            const high = Math.max(c.h, open, close), low = Math.min(c.l, open, close);
            bars.push({ t: c.t, o: open, h: high, l: low, c: close, v: c.v });
            haO = open; haC = close;
          }
        } else if (type === 'renko') {
          const bs = Math.max(src[src.length - 1].c * 0.002, medRange * 1.0);
          bars = []; let level = src[0].c;
          for (const c of src) {
            let guard = 0;
            while (c.c >= level + bs && guard++ < 40) { const o = level; level += bs; bars.push({ t: c.t, o, h: level, l: o, c: level, v: bs }); }
            guard = 0;
            while (c.c <= level - bs && guard++ < 40) { const o = level; level -= bs; bars.push({ t: c.t, o, h: o, l: level, c: level, v: bs }); }
          }
          if (!bars.length) { const o = level, cc = src[src.length - 1].c; bars.push({ t: src[src.length - 1].t, o, h: Math.max(o, cc), l: Math.min(o, cc), c: cc, v: 1 }); }
        } else if (type === 'range') {
          const rs = Math.max(src[src.length - 1].c * 0.0015, medRange * 1.15);
          bars = []; let bar = null;
          for (const c of src) {
            if (bar && (c.h - bar.l > rs || bar.h - c.l > rs)) { bars.push(bar); bar = null; }
            if (!bar) bar = { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v };
            else { bar.h = Math.max(bar.h, c.h); bar.l = Math.min(bar.l, c.l); bar.c = c.c; bar.v += c.v; }
          }
          if (bar) bars.push(bar);
        } else if (type === 'linebreak') {
          const N = 3, closes = src.map((c) => c.c);
          bars = [{ t: src[0].t, o: src[0].o, h: Math.max(src[0].o, src[0].c), l: Math.min(src[0].o, src[0].c), c: src[0].c, v: src[0].v }];
          for (let i = 1; i < closes.length; i++) {
            const c = closes[i], prevC = bars[bars.length - 1].c;
            const from = Math.max(0, i - N);
            let hi = -Infinity, lo = Infinity;
            for (let j = from; j < i; j++) { if (closes[j] > hi) hi = closes[j]; if (closes[j] < lo) lo = closes[j]; }
            if (c > hi) bars.push({ t: src[i].t, o: prevC, h: Math.max(prevC, c), l: Math.min(prevC, c), c, v: src[i].v });
            else if (c < lo) bars.push({ t: src[i].t, o: prevC, h: Math.max(prevC, c), l: Math.min(prevC, c), c, v: src[i].v });
            else { const b = bars[bars.length - 1]; b.c = c; b.h = Math.max(b.h, c); b.l = Math.min(b.l, c); }
          }
        }
      }
      let dm = null;
      if (bars !== src) { dm = new Map(); for (let i = 0; i < bars.length; i++) if (!dm.has(bars[i].t)) dm.set(bars[i].t, i); }
      this._derivedCache = { key, bars, map: dm };
      return bars;
    }
    bars() {
      if (!this._isDerived()) return this.candles;
      const b = this._deriveBars();
      this._derivedMap = this._derivedCache?.map || null;
      return b;
    }
    _mapForActive() { return (this._isDerived() && this._derivedCache?.map) ? this._derivedCache.map : this._timeMap; }

    plotW() { return this.W - this.axisW; }
    /* Zoom out so every loaded candle fits in one view (~10 years of weekly bars). */
    fitAll() {
      const n = this.bars().length;
      if (!n) return;
      this.offset = 0;
      // visible() keeps a small right-side breathing room. Include that room
      // in the fit calculation, and allow sub-2.5px slots on narrow panes so
      // the 10Y view really contains every weekly bar instead of silently
      // showing only the newest ~300 bars.
      const room = Math.max(2, Math.ceil(n * 0.08));
      this.spacing = Math.min(40, Math.max(1, Math.floor((this.plotW() - 14) / (n + room) * 10) / 10));
      this.manualScale = null;
      this.dirty = true;
      this._notifyView();
    }
    subpane() {
      if (Array.isArray(this.series.subpaneData)) return { data: this.series.subpaneData, data2: this.series.subpaneData2 || null, label: this.series.subpaneLabel || '', lines: this.series.subpaneLines || [30, 70], color: this.series.subpaneColor || COL.rsi };
      if (Array.isArray(this.series.rsi)) return { data: this.series.rsi, label: 'RSI', lines: [30, 70], color: COL.rsi };
      return null;
    }
    panes() {
      const plotH = this.H - TIME_H;
      // Generic sub-panes: series.panes[] (built by app.js: built-in RSI/Stoch/ADX
      // and/or each non-overlay Pine script gets its own pane, like TradingView).
      let subs = Array.isArray(this.series.panes) ? this.series.panes.slice()
        : (this.subpane() ? [this.subpane()] : []);
      subs = subs.map((s) => ({
        ...s,
        plots: s.plots || [{ data: s.data, color: s.color || COL.rsi, style: s.style || 'line' },
          ...(s.data2 ? [{ data: s.data2, color: COL.signal, style: 'line' }] : [])],
      }));
      if (!subs.length) return { priceH: plotH, priceTop: 0, subs: [] };
      const frac = this.subFrac ?? (subs.length === 1 ? 0.2 : 0.16);
      const subH = Math.max(40, Math.round(plotH * frac));
      const priceH = plotH - subs.length * (subH + GAP) + GAP;
      let top = priceH + GAP;
      for (const s of subs) { s.top = top; s.h = subH; top += subH + GAP; }
      return { priceH: Math.max(60, priceH), priceTop: 0, subs };
    }
    /* ---- coordinate helpers (drawings + hit-testing) ---- */
    _idxFloatAtX(x) { const { start } = this.visible(); return start + (x - this.spacing / 2) / this.spacing; }
    _xOfFloat(f, start) { return (f - start) * this.spacing + this.spacing / 2; }
    _priceAtY(y) {
      const s = this._scale; if (!s) return NaN;
      const frac = (s.mxT - s.mnT) * (1 - (y - s.priceTop - s.yIn) / (s.priceH - s.yIn * 2)) + s.mnT;
      if (s.mode === 'percent') return s.base * (1 + frac / 100);
      return s.log ? Math.pow(10, frac) : frac;
    }
    _anchorFromXY(x, y) {
      const seq = this.bars();
      if (!seq.length) return { t: 0, p: NaN };
      const idxF = this._idxFloatAtX(x);
      const idx = Math.round(idxF);
      const n = seq.length;
      let p = this._priceAtY(y);
      if (this.magnet && idx >= 0 && idx < n) {   // snap to nearest OHLC of that bar
        const c = seq[idx];
        let best = c.c, bd = Infinity;
        for (const v of [c.o, c.h, c.l, c.c]) { const dd = Math.abs(v - p); if (dd < bd) { bd = dd; best = v; } }
        return { t: seq[idx].t, p: best };
      }
      // Free placement: continuous time at the fractional bar slot (the exact
      // inverse of _floatIdxForTime), so drags follow the cursor smoothly
      // instead of snapping from bar to bar. Virtual slots beyond the data
      // extrapolate with the average bar step, as before.
      return { t: this.timeAtFloat(idxF), p };
    }
    _getPoints(d) {
      if (d.kind === 'path') return d.points || [];
      const two = ['trend', 'ray', 'extended', 'rect', 'ellipse', 'fib', 'fibext', 'pricerange', 'daterange', 'long', 'short'];
      const three = ['triangle', 'channel', 'pitchfork'];
      const pts = [];
      if (d.a) pts.push(d.a);
      if (two.includes(d.kind) && d.b) pts.push(d.b);
      if (three.includes(d.kind)) { if (d.b) pts.push(d.b); if (d.c) pts.push(d.c); }
      return pts;
    }
    _setPoint(d, i, anchor) {
      if (d.kind === 'path') { d.points[i] = { ...anchor }; return; }
      if (i === 0) d.a = { ...anchor };
      else if (i === 1) d.b = { ...anchor };
      else if (i === 2) d.c = { ...anchor };
      if (i === 0 && ['hline', 'vline', 'text', 'arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight'].includes(d.kind)) d.b = { ...anchor };
    }
    // Float bar index for a time anchor. Real bars resolve through the active
    // series map; virtual bars outside the data extend from the first/last bar
    // (inverse of the anchor extrapolation); times between bars interpolate by
    // timestamp so drawings dragged across gaps stay continuous.
    _floatIdxForTime(t) {
      const seq = this.bars();
      const n = seq.length;
      if (!n) return 0;
      const hit = this._mapForActive().get(t);
      if (hit != null) return hit;
      if (t < seq[0].t) return (t - seq[0].t) / this._stepSec;
      const lastT = seq[n - 1].t;
      if (t > lastT) return (n - 1) + (t - lastT) / this._stepSec;
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (seq[mid].t <= t) lo = mid; else hi = mid; }
      const span = seq[hi].t - seq[lo].t;
      return span > 0 ? lo + (t - seq[lo].t) / span : lo;
    }
    /* Inverse of _floatIdxForTime: timestamp at a (possibly virtual) bar slot.
       Interior slots follow the real bar timestamps; outside the data the
       average bar step extrapolates exactly like anchors and time-axis labels. */
    timeAtFloat(f) {
      const seq = this.bars(); const n = seq.length;
      if (!n) return NaN;
      if (f <= 0) return seq[0].t + f * this._stepSec;
      if (f >= n - 1) return seq[n - 1].t + (f - (n - 1)) * this._stepSec;
      const lo = Math.floor(f), hi = Math.ceil(f);
      if (lo === hi) return seq[lo].t;
      return seq[lo].t + (seq[hi].t - seq[lo].t) * (f - lo);
    }
    /* Visible time window (plot-edge timestamps) for date-range sync. */
    viewRange() {
      const n = this.bars().length; if (!n) return null;
      const { start, end, count } = this.visible();
      const t0 = this.timeAtFloat(start - 0.5), t1 = this.timeAtFloat(end - 0.5);
      if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return null;
      return { t0, t1, count, spacing: this.spacing };
    }
    /* Match another chart's visible time window: same right-edge time, with
       spacing scaled so the same date span fills this chart's plot width. */
    applyTimeRange(r) {
      const n = this.bars().length; const plotW = this.plotW();
      if (!n || plotW <= 0 || !r || !Number.isFinite(r.t0) || !Number.isFinite(r.t1) || r.t1 <= r.t0) return false;
      const f0 = this._floatIdxForTime(r.t0), f1 = this._floatIdxForTime(r.t1);
      const span = f1 - f0;
      if (!(span > 0) || !Number.isFinite(span) || !Number.isFinite(f1)) return false;
      // Subtract a hair so floor(plotW / spacing) lands on the exact bar count
      // when the source spacing is not clamped (avoids a 1-bar rounding drift).
      const spacing = Math.min(40, Math.max(2.5, (plotW - 1e-4) / span));
      const count = Math.max(5, Math.floor(plotW / spacing));
      const margin = Math.min(Math.floor(count * 0.08), Math.max(2, Math.floor(n * 0.08)));
      this.spacing = spacing;
      this.offset = this._clampOffset(n + margin - f1 - 0.5);
      this.dirty = true;
      return true;
    }
    _notifyView() {
      if (!this.onViewChange) return;
      try { this.onViewChange(this); } catch { /* ignore */ }
    }
    /* Offset that keeps the bar slot under pixel x fixed while changing the
       bar spacing. Unlike a bare `n - endAt`, this accounts for the right-side
       breathing-room margin in visible() — without it every wheel tick shifted
       the whole chart by `margin` bars (zooming in jumped into future
       whitespace, zooming out jumped back in time). */
    _anchorOffset(anchorF, x, newSpacing, seqLen) {
      const n = seqLen ?? this.bars().length;
      const plotW = this.plotW();
      const count = Math.max(5, Math.floor(plotW / newSpacing));
      const margin = Math.min(Math.floor(count * 0.08), Math.max(2, Math.floor(n * 0.08)));
      const startF = anchorF - (x - newSpacing / 2) / newSpacing;
      const end = startF + count;
      return this._clampOffset(n + margin - end);
    }
    /* Match another chart's right-edge time while keeping this chart's own
       bar spacing (Sync in layout → Time). */
    applyRightEdgeTime(r) {
      const n = this.bars().length; const plotW = this.plotW();
      if (!n || plotW <= 0 || !r || !Number.isFinite(r.t1)) return false;
      const f1 = this._floatIdxForTime(r.t1);
      if (!Number.isFinite(f1)) return false;
      const count = Math.max(5, Math.floor(plotW / this.spacing));
      const margin = Math.min(Math.floor(count * 0.08), Math.max(2, Math.floor(n * 0.08)));
      this.offset = this._clampOffset(n + margin - f1 - 0.5);
      this.dirty = true;
      return true;
    }
    _anchorPx(a, start, yFn) {
      const f = this._floatIdxForTime(a.t);
      return { x: this._xOfFloat(f, start), y: yFn(a.p) };
    }
    _hitDrawing(x, y, start, yFn) {
      if (this.lockDrawings) return null;
      const segDist = (px, py, ax, ay, bx, by) => {
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
        let t = ((px - ax) * dx + (py - ay) * dy) / L2; t = Math.max(0, Math.min(1, t));
        return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      };
      let best = null;
      this.drawings.forEach((d, di) => {
        if (d.locked) return;
        const pts = this._getPoints(d).map((a) => this._anchorPx(a, start, yFn));
        if (!pts.length) return;
        for (let i = 0; i < pts.length; i++) {
          if (Math.hypot(x - pts[i].x, y - pts[i].y) < 10) { best = { di, which: i }; return; }
        }
        const segs = [];
        for (let i = 0; i + 1 < pts.length; i++) segs.push([pts[i], pts[i + 1]]);
        if ((d.kind === 'triangle' || d.kind === 'channel') && pts.length === 3) segs.push([pts[2], pts[0]]);
        if (d.kind === 'pitchfork' && pts.length === 3) {
          const M = { x: (pts[1].x + pts[2].x) / 2, y: (pts[1].y + pts[2].y) / 2 };
          segs.push([pts[0], M]);
        }
        if (d.kind === 'hline' || d.kind === 'fib' || d.kind === 'fibext') segs.push([{ x: -9999, y: pts[0].y }, { x: 9999, y: pts[0].y }]);
        for (const [P, Q] of segs) if (segDist(x, y, P.x, P.y, Q.x, Q.y) < 6) { best = { di, which: 'both' }; return; }
        // filled shapes: inside-test via bounding box (good enough for grabbing)
        if (['rect', 'ellipse', 'pricerange', 'daterange', 'long', 'short'].includes(d.kind) && pts.length >= 2) {
          const x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
          const y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
          if (x >= x0 && x <= x1 && y >= y0 && y <= y1) best = { di, which: 'both' };
        }
      });
      return best;
    }
    visible() {
      const n = this.bars().length;
      const count = Math.max(5, Math.floor(this.plotW() / this.spacing));
      // Keep a small right-side breathing room, but do not reserve dozens of
      // empty bars when a weekly/monthly series has only a few dozen candles.
      const margin = Math.min(Math.floor(count * 0.08), Math.max(2, Math.floor(n * 0.08)));
      const end = n - this.offset + margin;
      // start may be negative (or past the end) after endless panning: bars keep
      // their true x position and the empty space stays empty.
      return { start: end - count, end, count };
    }
    _offsetBounds(seqLen = this.bars().length) {
      const count = Math.max(5, Math.floor(this.plotW() / this.spacing));
      return { min: -(Math.floor(count * 0.08) + 2), max: Math.max(0, seqLen - 10) };
    }
    /* Endless navigation: panning is no longer pinned to the data edges. The
       cap only exists to keep the bar math numerically sane (1e6 bars is years
       of panning). Home/End still jump to the real data edges. */
    _clampOffset(v) {
      const lim = 1e6;
      return Math.min(lim, Math.max(-lim, Number.isFinite(v) ? v : 0));
    }
    _panPrice(dir) {
      if (!this._scale || !this.bars().length) return;
      const cur = this.manualScale || { mn: this._scale.mn, mx: this._scale.mx };
      const step = (cur.mx - cur.mn) * 0.05 * dir;
      this.manualScale = { mn: cur.mn + step, mx: cur.mx + step };
      this.dirty = true;
    }
    setHoverAt(t) {
      if (t == null) { this.hoverIdx = -1; this.hover = null; this.dirty = true; return; }
      const seq = this.bars();
      let idx = this._mapForActive().get(t);
      if (idx == null && seq.length) idx = Math.min(seq.length - 1, Math.max(0, Math.round((t - seq[0].t) / this._stepSec)));
      if (idx == null) return;
      this.hoverIdx = idx; this.hover = { x: -9999, y: -9999 }; this.dirty = true;
    }
    xOf(i, start) { return (i - start) * this.spacing + this.spacing / 2; }

    draw() {
      const t0 = performance.now();
      const { ctx, W, H } = this;
      this.dirty = false;
      const PAL = this.palette();
      const GRID = PAL.grid;
      const TXT = PAL.text;
      ctx.fillStyle = PAL.bg;
      ctx.fillRect(0, 0, W, H);
      const bars = this.bars();
      const n = bars.length;
      if (!n || this.W < 60) return 0;
      const { start, end } = this.visible();
      const from = Math.max(0, Math.floor(start));   // start can be negative/fractional after endless pan
      const effEnd = Math.min(end, n);
      const { priceH, priceTop, subs } = this.panes();
      const plotW = this.plotW();

      /* price scale from visible bars only (fast + auto-zooms) */
      const useTicks = this.type === 'ticks' && Array.isArray(this.series.ticks) && this.series.ticks.length > 1;
      let tickStart = 0, tickEnd = 0;
      let mn = Infinity, mx = -Infinity, vmax = 0, volumeValues = [];
      if (useTicks) {
        const ticks = this.series.ticks;
        const cnt = Math.max(10, Math.floor(this.plotW() / this.spacing));
        tickEnd = Math.max(0, ticks.length - Math.floor(this.offset));
        tickStart = Math.max(0, tickEnd - cnt);
        for (let i = tickStart; i < tickEnd; i++) { const v = ticks[i].p; if (v < mn) mn = v; if (v > mx) mx = v; }
      } else {
        for (let i = from; i < effEnd; i++) {
          const c = bars[i];
          if (c.l < mn) mn = c.l;
          if (c.h > mx) mx = c.h;
          if (Number.isFinite(+c.v) && c.v > 0) volumeValues.push(+c.v);
        }
        // One auction/block-trade outlier should not flatten every ordinary
        // volume bar. Keep the real values but use a robust 98th-percentile
        // display ceiling, like charting platforms do for readable volume.
        if (volumeValues.length) {
          volumeValues.sort((a, b) => a - b);
          vmax = volumeValues[Math.min(volumeValues.length - 1, Math.floor(volumeValues.length * 0.98))];
        }
        // Robust price scale (same idea): one bad print inside the visible
        // slice must not expand mn/mx so far that every real candle is
        // compressed to a sliver at the pane edge. Outlier bars still draw
        // (clipped by the pane); only the scale ignores them — and only
        // when they are rare (<10% of visible bars, beyond 4x the median
        // close), so genuinely wide-ranging illiquid series keep their range.
        if (effEnd - from >= 20) {
          const closes = [];
          for (let i = from; i < effEnd; i++) closes.push(bars[i].c);
          const med = [...closes].sort((a, b) => a - b)[Math.floor(closes.length / 2)];
          if (Number.isFinite(med) && med > 0) {
            let outN = 0;
            for (let i = from; i < effEnd; i++) if (bars[i].h > med * 4 || bars[i].l < med / 4) outN++;
            if (outN > 0 && outN < closes.length * 0.1) {
              let mn2 = Infinity, mx2 = -Infinity;
              for (let i = from; i < effEnd; i++) {
                const c = bars[i];
                if (c.h > med * 4 || c.l < med / 4) continue;
                if (c.l < mn2) mn2 = c.l;
                if (c.h > mx2) mx2 = c.h;
              }
              if (isFinite(mn2) && isFinite(mx2)) { mn = mn2; mx = mx2; }
            }
          }
        }
      }
      if (!isFinite(mn)) {
        /* Endless navigation: the viewport is entirely past the data. Keep the
           last price scale so the axis stays stable, draw an empty grid, and
           skip everything that expects a visible bar. */
        const keep = this._scale, keepY = this._yFn;
        if (keep && keepY) {
          ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
          for (let g = 0; g <= 4; g++) {
            const pp = keep.mn + (keep.mx - keep.mn) * g / 4, yy = keepY(pp);
            if (this.showGrid) { ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke(); }
            ctx.fillStyle = TXT; ctx.textAlign = 'left';
            ctx.fillText(keep.mode === 'percent' ? ((pp / keep.base - 1) * 100).toFixed(2) + '%' : fmtP(pp), plotW + 8, yy);
          }
          // Drawings stay visible and editable when the whole viewport is
          // past the last candle (endless panning into the future).
          this._paintDrawings(ctx, PAL, start, keepY, plotW, keep.priceTop, keep.priceH);
        }
        ctx.strokeStyle = PAL.axis;
        ctx.beginPath();
        ctx.moveTo(plotW + 0.5, 0); ctx.lineTo(plotW + 0.5, H);
        ctx.moveTo(0, H - TIME_H + 0.5); ctx.lineTo(plotW, H - TIME_H + 0.5);
        ctx.stroke();
        if (bars.length) this._timeAxis(ctx, start, end, bars, plotW, H, TXT);
        return performance.now() - t0;
      }
      const pad = (mx - mn) * 0.07 || 1; mn -= pad; mx += pad;
      if (this.manualScale && !useTicks) { mn = this.manualScale.mn; mx = this.manualScale.mx; }
      const base = useTicks ? this.series.ticks[tickStart].p : (bars[from]?.o || mn);
      const scaleMode = this.scaleMode || (this.logScale ? 'log' : 'regular');
      const yIn = 8;  // px inset so top/bottom axis labels never clip
      const T = scaleMode === 'log' ? (v) => Math.log10(Math.max(v, 1e-9))
        : scaleMode === 'percent' ? (v) => (v / base - 1) * 100
        : (v) => v;
      const mnT = T(mn), mxT = T(mx);
      const y = (p) => priceTop + yIn + (mxT - T(p)) / ((mxT - mnT) || 1) * (priceH - yIn * 2);
      this._scale = { mn, mx, mnT, mxT, priceTop, priceH, yIn, log: scaleMode === 'log', mode: scaleMode, base };
      this._yFn = y;

      /* grid + price axis */
      ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
      for (let g = 0; g <= 4; g++) {
        const p = mn + (mx - mn) * g / 4, yy = y(p);
        if (this.showGrid) { ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke(); }
        ctx.fillStyle = TXT; ctx.textAlign = 'left';
        ctx.fillText(scaleMode === 'percent' ? ((p / base - 1) * 100).toFixed(2) + '%' : fmtP(p), plotW + 8, yy);
      }

      /* volume (bottom of price pane, height resizable by dragging the volume zone) */
      const volH = priceH * (this.volFrac ?? 0.14);
      const bodyW = Math.max(1, this.spacing * 0.62);
      if (!useTicks && this.showVolume) for (let i = from; i < effEnd; i++) {
        const c = bars[i], x = this.xOf(i, start);
         const vh = vmax ? Math.min(1, c.v / vmax) * volH : 0;
        ctx.fillStyle = c.c >= c.o ? PAL.volUp : PAL.volDn;
        ctx.fillRect(x - bodyW / 2, priceTop + priceH - vh, bodyW, vh);
      }

      /* ticks (live numbers stream) / candles / line / area */
      if (useTicks) {
        const ticks = this.series.ticks;
        const dirCol = ticks[tickEnd - 1].p >= ticks[tickStart].p ? PAL.up : PAL.down;
        ctx.beginPath();
        for (let i = tickStart; i < tickEnd; i++) {
          const x = this._xOfFloat(i, tickStart), yy = y(ticks[i].p);
          i === tickStart ? ctx.moveTo(x, yy) : ctx.lineTo(x, yy);
        }
        ctx.strokeStyle = dirCol; ctx.lineWidth = 1.6; ctx.stroke(); ctx.lineWidth = 1;
        const lx = this._xOfFloat(tickEnd - 1, tickStart), ly2 = y(ticks[tickEnd - 1].p);
        ctx.fillStyle = dirCol; ctx.beginPath(); ctx.arc(lx, ly2, 3, 0, Math.PI * 2); ctx.fill();
      } else if (['candles', 'hollow', 'bars', 'hlc'].includes(this.type)) {
        for (let i = from; i < effEnd; i++) {
          const c = bars[i], x = this.xOf(i, start), up = c.c >= c.o, col = up ? PAL.up : PAL.down;
          if (this.type === 'hlc') {
            ctx.strokeStyle = col; ctx.beginPath(); ctx.moveTo(x, y(c.h)); ctx.lineTo(x, y(c.l)); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(x - bodyW, y(c.c)); ctx.lineTo(x + bodyW, y(c.c)); ctx.stroke();
            continue;
          }
          if (this.type === 'bars') {
            ctx.strokeStyle = col; ctx.beginPath(); ctx.moveTo(x, y(c.h)); ctx.lineTo(x, y(c.l)); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(x - bodyW * .7, y(c.o)); ctx.lineTo(x, y(c.o)); ctx.moveTo(x, y(c.c)); ctx.lineTo(x + bodyW * .7, y(c.c)); ctx.stroke();
            continue;
          }
          ctx.strokeStyle = col; ctx.beginPath(); ctx.moveTo(x, y(c.h)); ctx.lineTo(x, y(c.l)); ctx.stroke();
          const top = y(Math.max(c.o, c.c)), hgt = Math.max(1, Math.abs(y(c.o) - y(c.c)));
          if (this.type === 'hollow' && up) {
            ctx.fillStyle = PAL.bg; ctx.fillRect(x - bodyW / 2, top, bodyW, hgt);
            ctx.strokeStyle = col; ctx.strokeRect(x - bodyW / 2, top, bodyW, hgt);
          } else { ctx.fillStyle = col; ctx.fillRect(x - bodyW / 2, top, bodyW, hgt); }
        }
      } else {
        const lineCol = bars[effEnd - 1].c >= bars[from].o ? PAL.up : PAL.down;
        ctx.beginPath();
        for (let i = from; i < effEnd; i++) {
          const x = this.xOf(i, start), yy = y(bars[i].c);
          if (i === start) ctx.moveTo(x, yy);
          else if (this.type === 'step') { ctx.lineTo(x, y(bars[i - 1].c)); ctx.lineTo(x, yy); }
          else ctx.lineTo(x, yy);
        }
        if (this.type === 'area' || this.type === 'baseline') {
          ctx.save();
          ctx.lineTo(this.xOf(effEnd - 1, start), priceTop + priceH); ctx.lineTo(this.xOf(from, start), priceTop + priceH); ctx.closePath();
          const gr = ctx.createLinearGradient(0, priceTop, 0, priceTop + priceH);
          gr.addColorStop(0, this.type === 'baseline' ? 'rgba(38,166,154,0.28)' : lineCol);
          gr.addColorStop(1, this.type === 'baseline' ? 'rgba(38,166,154,0.02)' : lineCol);
          ctx.fillStyle = gr; ctx.fill(); ctx.restore();
          ctx.beginPath();
          for (let i = from; i < effEnd; i++) {
            const x = this.xOf(i, start), yy = y(bars[i].c);
            if (i === start) ctx.moveTo(x, yy);
            else if (this.type === 'step') { ctx.lineTo(x, y(bars[i - 1].c)); ctx.lineTo(x, yy); }
            else ctx.lineTo(x, yy);
          }
        }
        ctx.strokeStyle = lineCol; ctx.lineWidth = 1.6; ctx.stroke(); ctx.lineWidth = 1;
        if (this.type === 'baseline') {
          const bl = bars[from].o, by = y(bl);
          ctx.strokeStyle = PAL.baseLine; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(0, by); ctx.lineTo(plotW, by); ctx.stroke(); ctx.setLineDash([]);
        }
        if (this.type === 'columns') {
          ctx.strokeStyle = lineCol;
          for (let i = from; i < effEnd; i++) {
            const x = this.xOf(i, start), by = y(bars[from].o), cy = y(bars[i].c);
            ctx.fillStyle = bars[i].c >= bars[from].o ? PAL.baseUp : PAL.baseDn;
            ctx.fillRect(x - bodyW / 2, Math.min(by, cy), bodyW, Math.abs(cy - by) || 1);
          }
        }
      }

      /* compare overlay: % change of a second symbol on its own full-pane scale */
      if (Array.isArray(this.series.compare)) {
        let cmn = Infinity, cmx = -Infinity;
        for (let i = from; i < end; i++) { const v = this.series.compare[i]; if (Number.isFinite(v)) { cmn = Math.min(cmn, v); cmx = Math.max(cmx, v); } }
        if (cmn < cmx) {
          const cy = (v) => priceTop + yIn + (cmx - v) / (cmx - cmn) * (priceH - yIn * 2);
          this._line(this.series.compare, start, end, cy, PAL.compare, 1.4, [6, 3]);
        }
      }

      /* overlay lines on the price pane */
      const ip = this.series.indPrefs || {};
      this._line(this.series.emaFast, start, end, y, ip.ema?.fastColor || PAL.emaFast, ip.ema?.width || 1.4);
      this._line(this.series.emaSlow, start, end, y, ip.ema?.slowColor || PAL.emaSlow, ip.ema?.width || 1.4);
      this._line(this.series.vwap, start, end, y, ip.vwap?.color || PAL.vwap, ip.vwap?.width || 1.2);
      this._line(this.series.supertrend, start, end, y, ip.st?.color || PAL.st, ip.st?.width || 1.2, [5, 4]);
      this._line(this.series.sma200, start, end, y, ip.sma200?.color || PAL.sma200, ip.sma200?.width || 1.5);
      if (Array.isArray(this.series.psar)) {
        ctx.fillStyle = ip.psar?.color || PAL.psar;
        for (let i = from; i < end; i++) {
          const v = this.series.psar[i]; if (!Number.isFinite(v)) continue;
          const x = this.xOf(i, start);
          ctx.beginPath(); ctx.arc(x, y(v), 1.9, 0, Math.PI * 2); ctx.fill();
        }
      }
      if (this.series.bb) {
        this._line(this.series.bb.upper, start, end, y, ip.bb?.color || PAL.bb, ip.bb?.width || 1.1);
        this._line(this.series.bb.lower, start, end, y, ip.bb?.color || PAL.bb, ip.bb?.width || 1.1);
      }
      if (this.series.pivots) {
        const pv = this.series.pivots;
        this._line(pv.pp, start, end, y, ip.piv?.color || PAL.pp, 1.4);
        for (const k of ['r1', 's1', 'r2', 's2']) this._line(pv[k], start, end, y, ip.piv?.color || PAL.piv, 1, [4, 4]);
      }
      if (this.series.ichimoku) {
        const ic = this.series.ichimoku;
        // cloud between Senkou A/B (single translucent fill — good enough visually)
        ctx.beginPath(); let pen = false;
        for (let i = from; i < end; i++) {
          const v = ic.spanA[i]; if (!Number.isFinite(v)) { pen = false; continue; }
          const x = this.xOf(i, start); if (!pen) { ctx.moveTo(x, y(v)); pen = true; } else ctx.lineTo(x, y(v));
        }
        for (let i = effEnd - 1; i >= from; i--) { const v = ic.spanB[i]; if (Number.isFinite(v)) ctx.lineTo(this.xOf(i, start), y(v)); }
        ctx.closePath(); ctx.fillStyle = 'rgba(38,166,154,0.13)'; ctx.fill();
        this._line(ic.tenkan, start, end, y, ip.ich?.color || PAL.ichTenkan, 1.2);
        this._line(ic.kijun, start, end, y, ip.ich?.color || PAL.ichKijun, 1.2);
        this._line(ic.spanA, start, end, y, 'rgba(38,166,154,0.7)', 1);
        this._line(ic.spanB, start, end, y, 'rgba(239,83,80,0.7)', 1);
      }

      /* last-price dashed line + axis pill */
      if (this.showLastLine) {
        const last = useTicks ? this.series.ticks[tickEnd - 1].p : bars[n - 1].c, ly = y(last);
        ctx.strokeStyle = PAL.last; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(plotW, ly); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = PAL.last; ctx.fillRect(plotW, ly - 9, this.axisW, 18);
        ctx.fillStyle = PAL.lastText; ctx.font = 'bold 11px system-ui'; ctx.fillText(fmtP(last), plotW + 8, ly); ctx.font = '11px system-ui';
      }

      /* Pine overlay plots (price pane) */
      if (Array.isArray(this.series.pineOverlay)) {
        for (const pl of this.series.pineOverlay) this._line(pl.data, start, end, y, pl.color || PAL.drawing, pl.width || 1.4);
      }

      /* sub-panes (built-in indicator or non-overlay Pine scripts) */
      for (const sub of subs) {
        const top = sub.top, h = sub.h;
        let mn2 = 0, mx2 = 100;
        if (sub.scale !== '0-100') {
          mn2 = Infinity; mx2 = -Infinity;
          for (const pl of sub.plots) for (let i = from; i < end; i++) { const v = pl.data?.[i]; if (Number.isFinite(v)) { mn2 = Math.min(mn2, v); mx2 = Math.max(mx2, v); } }
          for (const lv of (sub.lines || [])) if (Number.isFinite(lv)) { mn2 = Math.min(mn2, lv); mx2 = Math.max(mx2, lv); }
          if (!Number.isFinite(mn2)) continue;
          const pd = (mx2 - mn2) * 0.08 || 1; mn2 -= pd; mx2 += pd;
        }
        const ry = (v) => top + (mx2 - v) / (mx2 - mn2) * h;
        ctx.strokeStyle = GRID; ctx.strokeRect(0, top, plotW, h);
        ctx.strokeStyle = PAL.subGrid; ctx.setLineDash([3, 3]);
        for (const v of (sub.lines || [])) { ctx.beginPath(); ctx.moveTo(0, ry(v)); ctx.lineTo(plotW, ry(v)); ctx.stroke(); }
        ctx.setLineDash([]);
        ctx.fillStyle = TXT;
        for (const v of (sub.lines || [])) ctx.fillText(String(v), plotW + 8, ry(v));
        ctx.fillStyle = sub.plots[0]?.color || PAL.rsi; ctx.textAlign = 'left';
        ctx.fillText(sub.label || '', 8, top + 10);
        for (const pl of sub.plots) {
          if (pl.style && String(pl.style).includes('histogram')) {
            const base = (sub.scale === '0-100') ? ry(50) : ry(Math.max(mn2, Math.min(mx2, 0)));
            ctx.fillStyle = pl.color || PAL.drawing;
            for (let i = from; i < end; i++) {
              const v = pl.data?.[i]; if (!Number.isFinite(v)) continue;
              const x = this.xOf(i, start);
              ctx.fillRect(x - bodyW / 2, Math.min(base, ry(v)), bodyW, Math.max(1, Math.abs(ry(v) - base)));
            }
          } else {
            this._line(pl.data, start, end, ry, pl.color || PAL.drawing, pl.width || 1.4);
          }
        }
      }

      /* user drawings (clipped to price pane) */
      this._paintDrawings(ctx, PAL, start, y, plotW, priceTop, priceH);

      /* MACD mini-bars hook (drawn on price pane bottom if enabled) */
      if (this.series.macd && Array.isArray(this.series.macd.hist)) {
        const m = this.series.macd;
        let mm = 0; for (let i = from; i < end; i++) { const v = Math.abs(m.hist[i] || 0); if (v > mm) mm = v; }
        if (mm > 0) {
          const baseY = priceTop + priceH * 0.86, amp = priceH * 0.1;
          for (let i = from; i < end; i++) {
            const v = m.hist[i]; if (Number.isNaN(v)) continue;
            ctx.fillStyle = v >= 0 ? PAL.volUp : PAL.volDn;
            const x = this.xOf(i, start); ctx.fillRect(x - bodyW / 2, baseY - v / mm * amp, bodyW, Math.abs(v / mm * amp));
          }
        }
      }

      /* time axis (labels extrapolate past the data edges so endless panning
         always shows time moving) */
      const seq = useTicks ? this.series.ticks : bars;
      if (useTicks) this._timeAxis(ctx, tickStart, tickEnd, seq, plotW, H, TXT);
      else this._timeAxis(ctx, start, end, seq, plotW, H, TXT);
      // Clear separators for the price scale and time scale. These are drawn
      // at the actual axis boundaries rather than only around the canvas.
      ctx.strokeStyle = PAL.axis;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotW + 0.5, 0); ctx.lineTo(plotW + 0.5, H);
      ctx.moveTo(0, H - TIME_H + 0.5); ctx.lineTo(plotW, H - TIME_H + 0.5);
      ctx.stroke();

      /* dividend / split marker circles (under the crosshair) */
      if (!useTicks) this._paintEvents(ctx, PAL, start, end, plotW, priceTop, priceH);

      /* crosshair */
      if (this.hover && this.hoverIdx >= start && this.hoverIdx < end) {
        const x = this.xOf(this.hoverIdx, start);
        // Soft dotted lines: pure white on dark palettes, pure black on light
        // ones at reduced opacity, snapped to half-pixel coordinates so the
        // dots land on single pixel rows/columns instead of fading out.
        ctx.strokeStyle = PAL.light ? 'rgba(0,0,0,0.65)' : 'rgba(255,255,255,0.65)';
        ctx.setLineDash([2, 4]); ctx.lineWidth = 1;
        const sx = Math.round(x - 0.5) + 0.5, sy = Math.round(this.hover.y - 0.5) + 0.5;
        ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, H - TIME_H); ctx.stroke();
        if (this.hover.y < H - TIME_H) { ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(plotW, sy); ctx.stroke(); }
        ctx.setLineDash([]);
        const p = this._priceAtY(this.hover.y);
        if (this.hover.y >= priceTop && this.hover.y <= priceTop + priceH) {
          ctx.fillStyle = PAL.hoverBg; ctx.fillRect(plotW, this.hover.y - 9, this.axisW, 18);
          ctx.fillStyle = PAL.hoverText; ctx.textAlign = 'left'; ctx.fillText(fmtP(p), plotW + 8, this.hover.y);
        }
      }
      return performance.now() - t0;
    }

    /* TradingView-style corporate-action circles pinned to the bottom of the
       price pane: D = dividend (blue), S = split (orange). Hovering one shows
       a tooltip with the amount/ratio and the date. Events outside the
       visible window (or the replay slice) are skipped. */
    _paintEvents(ctx, PAL, start, end, plotW, priceTop, priceH) {
      const ev = this.events;
      this._eventHits = null;
      if (!ev || priceH < 34) return;
      const list = [];
      if (Array.isArray(ev.dividends)) for (const d of ev.dividends) list.push({ t: d.t, amount: d.amount, kind: 'dividend' });
      if (Array.isArray(ev.splits)) for (const s of ev.splits) list.push({ t: s.t, ratio: s.ratio, kind: 'split' });
      if (!list.length) return;
      list.sort((a, b) => a.t - b.t);
      const COLOR = { dividend: '#2962ff', split: '#ff9800' };
      const LETTER = { dividend: 'D', split: 'S' };
      const R = 6.5;
      const baseY = priceTop + priceH - 11;
      const cur = ev.currency === 'INR' ? '₹' : (ev.currency ? ev.currency + ' ' : '');
      const fmtDate = (t) => {
        try { return new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }
        catch { return ''; }
      };
      ctx.save();
      ctx.beginPath(); ctx.rect(0, priceTop, plotW, priceH); ctx.clip();
      const hits = [];
      let lastX = -1e9, lastLane = 0;
      for (const e of list) {
        const f = this._floatIdxForTime(e.t);
        if (!(f >= start - 1 && f <= end)) continue;
        const x = this._xOfFloat(f, start);
        if (x < -R - 2 || x > plotW + R + 2) continue;
        let y = baseY, lane = 0;
        if (x - lastX < 2 * R + 4) {          // same-bar crowding: stack up to two
          if (lastLane >= 1) continue;
          lane = 1; y = baseY - 2 * R - 5;
        }
        lastX = x; lastLane = lane;
        const c = COLOR[e.kind];
        ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
        ctx.fillStyle = c; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 8px system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(LETTER[e.kind], x, y + 0.5);
        hits.push({ x, y, e });
      }
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      this._eventHits = hits;
      /* hover tooltip */
      let hovered = null;
      if (this.hover) {
        for (const h of hits) {
          if (Math.abs(this.hover.x - h.x) <= R + 4 && Math.abs(this.hover.y - h.y) <= R + 4) { hovered = h; break; }
        }
      }
      if (hovered) {
        const e = hovered.e;
        const title = e.kind === 'dividend'
          ? `Dividend ${cur}${Number.isFinite(e.amount) ? e.amount.toFixed(2) : ''}`
          : `Split ${e.ratio || ''}`.trim();
        const sub = fmtDate(e.t);
        ctx.font = 'bold 11px system-ui, sans-serif';
        const w1 = ctx.measureText(title).width;
        ctx.font = '10px system-ui, sans-serif';
        const w = Math.max(w1, ctx.measureText(sub).width) + 22;
        const h = 40;
        const bx = Math.max(4, Math.min(plotW - w - 4, hovered.x - w / 2));
        const by = Math.max(priceTop + 2, hovered.y - R - 7 - h);
        ctx.fillStyle = PAL.hoverBg; ctx.fillRect(bx, by, w, h);
        ctx.strokeStyle = PAL.axis; ctx.lineWidth = 1; ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, h - 1);
        ctx.fillStyle = COLOR[e.kind];
        ctx.beginPath(); ctx.arc(bx + 12, by + 14, 4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = PAL.hoverText;
        ctx.font = 'bold 11px system-ui, sans-serif'; ctx.textAlign = 'left';
        ctx.fillText(title, bx + 22, by + 18);
        ctx.fillStyle = PAL.text; ctx.globalAlpha = 0.75;
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(sub, bx + 12, by + 33);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }
    _eventHitAt(x, y) {
      if (!this._eventHits) return false;
      for (const h of this._eventHits) if (Math.abs(h.x - x) <= 8 && Math.abs(h.y - y) <= 8) return true;
      return false;
    }

    /* User drawings + the in-progress preview. Takes the price scale as
       arguments so the empty-viewport branch can keep painting drawings. */
    _paintDrawings(ctx, PAL, start, y, plotW, priceTop, priceH) {
      /* user drawings (clipped to price pane) */
      if (!this.hideDrawings) {
        ctx.save(); ctx.beginPath(); ctx.rect(0, priceTop, plotW, priceH); ctx.clip();
        const P = (a) => this._anchorPx(a, start, y);
        const seg = (A, B, color = this._currentDrawColor || PAL.drawing, dash = null, w = LW) => {
          ctx.strokeStyle = color; ctx.lineWidth = w; ctx.setLineDash(dash || []);
          ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1;
        };
        const withAlpha = (c, a) => {
          const m = /^#([0-9a-f]{6})$/i.exec(c || '');
          if (!m) return c;
          const n = parseInt(m[1], 16);
          return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
        };
         const handles = (color, pts) => {
           ctx.fillStyle = color || PAL.drawing;
           for (const q of pts) { ctx.beginPath(); ctx.arc(q.x, q.y, 4, 0, Math.PI * 2); ctx.fill(); }
         };
        const priceTag = (pt, val) => {
          ctx.font = 'bold 10px system-ui';
          const txt = fmtP(val); const w = ctx.measureText(txt).width + 10;
          ctx.fillStyle = PAL.line;
          const bx = Math.min(Math.max(2, pt.x - w / 2), plotW - w - 2);
          ctx.fillRect(bx, pt.y - 24, w, 14);
          ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText(txt, bx + 5, pt.y - 13);
          ctx.font = '11px system-ui';
        };
        const pills = [];
        let LW = 1.6;
         const drawOne = (d, preview = false) => {
          // _getPoints() returns time/price anchors — convert to pixels before
          // stroking. (Using anchors directly gave every shape NaN coords and
          // made all drawings invisible while creation/persistence worked.)
          const pts = this._getPoints(d).map(P);
           const [A, B, C] = pts;
           if (!A) return;
           ctx.globalAlpha = Math.max(0.2, Math.min(1, Number(d.opacity ?? 100) / 100));
           this._currentDrawColor = d.color || PAL.drawing;
           const DC = d.color || PAL.drawing;
           LW = Math.max(1, Math.min(6, Number(d.width) || 1.6));
          switch (d.kind) {
            case 'hline':
              ctx.setLineDash([6, 4]); seg({ x: 0, y: A.y }, { x: plotW, y: A.y }, DC, [6, 4]); ctx.setLineDash([]);
              if (!preview) pills.push({ type: 'h', y: A.y, p: d.a.p });
              break;
            case 'vline':
              seg({ x: A.x, y: priceTop }, { x: A.x, y: priceTop + priceH }, DC, [6, 4]);
              if (!preview) pills.push({ type: 'v', x: A.x, t: d.a.t });
              break;
            case 'trend': seg(A, B); handles(d.pointColor || DC, [A, B]); if (preview) { priceTag(A, d.a.p); priceTag(B, d.b.p); } break;
            case 'ray': { const dx = B.x - A.x, dy = B.y - A.y; seg(A, { x: B.x + dx * 8, y: B.y + dy * 8 }); handles(d.pointColor || DC, [A, B]); if (preview) { priceTag(A, d.a.p); priceTag(B, d.b.p); } break; }
            case 'extended': { const dx = B.x - A.x, dy = B.y - A.y; seg({ x: A.x - dx * 8, y: A.y - dy * 8 }, { x: B.x + dx * 8, y: B.y + dy * 8 }); handles(d.pointColor || DC, [A, B]); if (preview) { priceTag(A, d.a.p); priceTag(B, d.b.p); } break; }
            case 'rect':
            case 'ellipse': {
              const x0 = Math.min(A.x, B.x), x1 = Math.max(A.x, B.x), y0 = Math.min(A.y, B.y), y1 = Math.max(A.y, B.y);
              ctx.strokeStyle = DC; ctx.lineWidth = LW; ctx.fillStyle = 'rgba(79,195,247,0.07)';
              if (d.kind === 'rect') { ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); }
              else { ctx.beginPath(); ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
              ctx.lineWidth = 1; handles(d.pointColor || DC, [A, B]); break;
            }
            case 'triangle': {
              ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.lineTo(C.x, C.y); ctx.closePath();
              ctx.fillStyle = 'rgba(79,195,247,0.08)'; ctx.fill(); ctx.strokeStyle = DC; ctx.lineWidth = LW; ctx.stroke(); ctx.lineWidth = 1;
              handles(d.pointColor || DC, [A, B, C]); break;
            }
            case 'channel': {
              const D = { x: B.x + (C.x - A.x), y: B.y + (C.y - A.y) };
              ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.lineTo(D.x, D.y); ctx.lineTo(C.x, C.y); ctx.closePath();
              ctx.fillStyle = 'rgba(79,195,247,0.07)'; ctx.fill(); ctx.strokeStyle = DC; ctx.lineWidth = LW; ctx.stroke(); ctx.lineWidth = 1;
              handles(d.pointColor || DC, [A, B, C]); break;
            }
            case 'pitchfork': {
              const M = { x: (B.x + C.x) / 2, y: (B.y + C.y) / 2 };
              const dx = M.x - A.x, dy = M.y - A.y;
              seg(A, { x: A.x + dx * 5, y: A.y + dy * 5 });
              seg(B, { x: B.x + dx * 4, y: B.y + dy * 4 });
              seg(C, { x: C.x + dx * 4, y: C.y + dy * 4 });
              handles(d.pointColor || DC, [A, B, C]); break;
            }
            case 'fib':
            case 'fibext': {
              const levels = d.kind === 'fib' ? [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] : [0, 0.618, 1, 1.272, 1.618, 2.618];
              const x0 = Math.min(A.x, B.x), x1 = Math.max(A.x, B.x);
              ctx.font = '10px system-ui'; ctx.textAlign = 'left';
              for (const lv of levels) {
                const price = d.a.p + (d.b.p - d.a.p) * lv, yy = y(price);
                seg({ x: x0, y: yy }, { x: plotW, y: yy }, lv === 0 || lv === 1 ? DC : withAlpha(DC, 0.55), lv === 0.5 ? null : [5, 4], 1.2);
                ctx.fillStyle = PAL.text;
                ctx.fillText(`${(lv * 100).toFixed(1)}% ${fmtP(price)}`, Math.min(x1 + 6, plotW - 86), yy);
              }
              ctx.font = '11px system-ui';
              handles(d.pointColor || DC, [A, B]); break;
            }
            case 'pricerange': {
              const x0 = Math.min(A.x, B.x), x1 = Math.max(A.x, B.x), y0 = Math.min(A.y, B.y), y1 = Math.max(A.y, B.y);
              ctx.fillStyle = 'rgba(79,195,247,0.13)'; ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
              ctx.strokeStyle = DC; ctx.lineWidth = LW; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
              const pct = d.a.p ? (d.b.p - d.a.p) / d.a.p * 100 : 0;
              ctx.fillStyle = '#fff'; ctx.textAlign = 'center';
              ctx.fillText(`${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`, (x0 + x1) / 2, (y0 + y1) / 2);
              ctx.textAlign = 'left'; handles(d.pointColor || DC, [A, B]); break;
            }
            case 'daterange': {
              const x0 = Math.min(A.x, B.x), x1 = Math.max(A.x, B.x);
              ctx.fillStyle = 'rgba(245,197,66,0.12)'; ctx.fillRect(x0, priceTop, x1 - x0, priceH);
              ctx.strokeStyle = DC; ctx.lineWidth = LW; ctx.strokeRect(x0, priceTop, x1 - x0, priceH);
              const days = Math.round(Math.abs(d.b.t - d.a.t) / 86400);
              ctx.fillStyle = '#fff'; ctx.textAlign = 'center';
              ctx.fillText(`${days}d`, (x0 + x1) / 2, priceTop + 12);
              ctx.textAlign = 'left'; handles(d.pointColor || DC, [A, B]); break;
            }
            case 'long':
            case 'short': {
              const entry = d.a.p, stop = d.b.p;
              const risk = Math.abs(entry - stop) || entry * 0.01;
              const tp = entry + Math.sign(entry - stop || 1) * 1.5 * risk;
              const x0 = A.x, x1 = Math.max(B.x, A.x + 90);
              const yE = y(entry), yS = y(stop), yT = y(tp);
              ctx.fillStyle = 'rgba(38,166,154,0.20)'; ctx.fillRect(x0, Math.min(yE, yT), x1 - x0, Math.abs(yT - yE));
              ctx.fillStyle = 'rgba(239,83,80,0.20)'; ctx.fillRect(x0, Math.min(yE, yS), x1 - x0, Math.abs(yS - yE));
              seg({ x: x0, y: yE }, { x: x1, y: yE }, '#e6e9ee', [5, 4], 1.2);
              seg({ x: x0, y: yS }, { x: x1, y: yS }, PAL.down, null, 1.2);
              seg({ x: x0, y: yT }, { x: x1, y: yT }, PAL.up, null, 1.2);
              ctx.font = '10px system-ui'; ctx.textAlign = 'left';
              ctx.fillStyle = '#26a69a'; ctx.fillText(`Target ${fmtP(tp)} (+1.5R)`, x0 + 6, yT + (yT < yE ? 12 : -4));
              ctx.fillStyle = '#ef5350'; ctx.fillText(`Stop ${fmtP(stop)}`, x0 + 6, yS + (yS > yE ? -4 : 12));
              ctx.fillStyle = '#e6e9ee'; ctx.fillText(`Entry ${fmtP(entry)}`, x0 + 6, yE - 4);
              ctx.font = '11px system-ui';
              handles(d.pointColor || DC, [A, B]); break;
            }
            case 'path': {
              ctx.strokeStyle = DC; ctx.lineWidth = LW; ctx.beginPath();
              pts.forEach((q, i) => i === 0 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y));
              ctx.stroke(); ctx.lineWidth = 1; break;
            }
            case 'text': {
              const txt = String(d.text || '');
              ctx.font = '12px system-ui';
              const w = ctx.measureText(txt).width + 12;
              ctx.fillStyle = 'rgba(28,33,40,0.92)'; ctx.strokeStyle = DC;
              ctx.fillRect(A.x, A.y - 20, w, 20); ctx.strokeRect(A.x, A.y - 20, w, 20);
              ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText(txt, A.x + 6, A.y - 6);
              ctx.font = '11px system-ui'; break;
            }
            case 'arrowUp': case 'arrowDown': case 'arrowLeft': case 'arrowRight': {
              const s = 9, dir = d.kind.slice(5).toLowerCase();
              const v = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir] || [0, -1];
              const vx = v[0], vy = v[1];
              const pv = { x: -vy, y: vx };
              const pt = (along, side) => ({ x: A.x + vx * along + pv.x * side, y: A.y + vy * along + pv.y * side });
              const pts2 = [pt(s, 0), pt(-s * 0.4, s * 0.75), pt(-s * 0.4, s * 0.3), pt(-s, s * 0.3), pt(-s, -s * 0.3), pt(-s * 0.4, -s * 0.3), pt(-s * 0.4, -s * 0.75)];
              ctx.beginPath(); pts2.forEach((q, i) => i === 0 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y)); ctx.closePath();
              ctx.fillStyle = DC; ctx.fill(); break;
            }
             default: seg(A, B || A); break;
           }
           if (!preview) {
             const handled = new Set(['trend', 'ray', 'extended', 'rect', 'ellipse', 'triangle', 'channel', 'pitchfork', 'fib', 'fibext', 'pricerange', 'daterange', 'long', 'short']);
             if (!handled.has(d.kind)) {
               const pv = d.kind === 'path' && pts.length > 2 ? [pts[0], pts[pts.length - 1]] : pts;
               handles(d.pointColor || DC, pv);
             }
           }
           ctx.globalAlpha = 1;
           this._currentDrawColor = null;
         };
        for (const d of this.drawings) drawOne(d);
        // in-progress preview (multi-click tools + brush)
        if (this._brushPoints?.length > 1) drawOne({ kind: 'path', points: this._brushPoints }, true);
        if (this._pendingPoints.length && this.hover && this.drawingMode) {
          const hov = this._anchorFromXY(this.hover.x, this.hover.y);
          const pts = [...this._pendingPoints, hov];
          while (pts.length < 3) pts.push(hov);
          drawOne({ kind: this.drawingMode, a: pts[0], b: pts[1], c: pts[2] }, true);
        }
        ctx.restore();
        for (const pl of pills) {  // axis pills live OUTSIDE the clip
          if (pl.type === 'h') {
            ctx.fillStyle = PAL.drawing; ctx.fillRect(plotW, pl.y - 9, this.axisW, 18);
            ctx.fillStyle = PAL.pillText; ctx.font = 'bold 11px system-ui'; ctx.fillText(fmtP(pl.p), plotW + 8, pl.y); ctx.font = '11px system-ui';
          } else {
            const d = new Date(pl.t * 1000);
            const label = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
            ctx.font = '10px system-ui';
            const w = ctx.measureText(label).width + 10;
            ctx.fillStyle = PAL.drawing; ctx.fillRect(pl.x - w / 2, priceTop, w, 16);
            ctx.fillStyle = PAL.pillText; ctx.textAlign = 'left'; ctx.fillText(label, pl.x - w / 2 + 5, priceTop + 8);
            ctx.font = '11px system-ui';
          }
        }
      }
    }

    /* Time-axis labels. Times are extrapolated past the data edges with the
       average bar step, so panning into empty space still visibly moves time. */
    _timeAxis(ctx, start, end, seq, plotW, H, color) {
      const n = seq.length; if (!n) return;
      const tAt = (i) => { const k = Math.max(0, Math.min(n - 1, i)); return seq[k].t + (i - k) * this._stepSec; };
      const stepSec = this._stepSec;
      const stepBars = Math.max(1, Math.ceil(90 / this.spacing));
      ctx.fillStyle = color; ctx.textAlign = 'center';
      for (let i = Math.ceil(start / stepBars) * stepBars; i < end; i += stepBars) {
        const x = this.xOf(i, start);
        if (x < 0 || x > plotW) continue;
        const d = new Date(tAt(i) * 1000);
        const label = stepSec >= 86400
          ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: this.tz || undefined })
          : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: this.tz || undefined });
        ctx.fillText(label, x, H - TIME_H / 2);
      }
    }

    _line(arr, start, end, yFn, color, width = 1.4, dash = null) {
      if (!Array.isArray(arr)) return;
      const { ctx } = this; let pen = false;
      // start/end are fractional since visible() stopped flooring the offset;
      // integer loop indices are required or every sample reads undefined.
      const s0 = Math.max(0, Math.floor(start)), e0 = Math.min(Math.ceil(end), arr.length);
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []);
      ctx.beginPath();
      for (let i = s0; i < e0; i++) {
        const v = arr[i];
        if (v == null || Number.isNaN(v)) { pen = false; continue; }
        const x = this.xOf(i, start), yy = yFn(v);
        if (!pen) { ctx.moveTo(x, yy); pen = true; } else ctx.lineTo(x, yy);
      }
      ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1;
    }

    _idxFromX(x) {
      const { start } = this.visible();
      return Math.round(start + x / this.spacing - 0.5);
    }

    _capture(id) { try { this.cv.setPointerCapture(id); } catch { /* synthetic/inactive pointer */ } }

    _bind() {
      const cv = this.cv;
      const inPricePane = (y) => this._scale && y >= this._scale.priceTop && y <= this._scale.priceTop + this._scale.priceH;
      cv.addEventListener('pointerdown', (e) => {
        const r = cv.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this._pointers.size === 2) {
          const pts = [...this._pointers.values()];
          this._pinch = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, lastMidX: (pts[0].x + pts[1].x) / 2, lastMidY: (pts[0].y + pts[1].y) / 2 };
          this.drag = null; this._toolDrag = null; this._dragDraw = null; this._brushActive = false; this._brushPoints = null;
          this._capture(e.pointerId);
          return;
        }
        if (this._pointers.size > 2) return;
        // right / middle button drag and Space+drag always pan (TradingView-style)
        if (e.button === 1 || e.button === 2 || this._spacePan) {
          this._capture(e.pointerId); this.drag = { x: e.clientX, y: e.clientY, moved: false }; return;
        }
        if (this.candles.length && this._scale && this._yFn) {
          const { start } = this.visible();
          // axis interactions (TradingView-style): time-axis zoom + price-axis scale + volume height
          if (y >= this.H - TIME_H) {
            const seqLen = (this.type === 'ticks' && Array.isArray(this.series.ticks)) ? this.series.ticks.length : this.candles.length;
            this._axisDrag = { type: 'time', startX: e.clientX, x0: x, startSpacing: this.spacing, anchorF: this._idxFloatAtX(x), seqLen };
            this._capture(e.pointerId); return;
          }
          // resize drags (axis edge / sub-pane boundary) win over pan in select/no-tool mode
          if (!this.drawingMode || this.drawingMode === 'select') {
            if (x >= this.plotW() + 3 && y < this._scale.priceTop + this._scale.priceH) {
              this._axisDrag = { type: 'price', startY: e.clientY, startMn: this._scale.mn, startMx: this._scale.mx, anchorP: this._priceAtY(y) };
              this._capture(e.pointerId); return;
            }
            const volH0 = this._scale.priceH * (this.volFrac ?? 0.14);
            if (this.showVolume && x < this.plotW() && y >= this._scale.priceTop + this._scale.priceH - volH0) {
              this._axisDrag = { type: 'vol', startY: e.clientY, startFrac: this.volFrac ?? 0.14 };
              this._capture(e.pointerId); return;
            }
            if (Math.abs(x - this.plotW()) <= 3 && y < this.H - TIME_H) {
              this._resizeDrag = { type: 'axis', startX: e.clientX, startW: this.axisW };
              this._capture(e.pointerId); return;
            }
            const subsNow = this.panes().subs;
            const by = this._scale.priceTop + this._scale.priceH + GAP / 2;
            if (subsNow.length && Math.abs(y - by) <= 6) {
              this._resizeDrag = { type: 'sub', startY: e.clientY, startFrac: this.subFrac ?? (subsNow.length === 1 ? 0.2 : 0.16), n: subsNow.length };
              this._capture(e.pointerId); return;
            }
          }
          const ONE_POINT = new Set(['hline', 'vline', 'arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight']);
          const THREE_POINT = new Set(['triangle', 'channel', 'pitchfork']);
          const mode = this.drawingMode;
          if (e.altKey && mode === 'select') {
            const hit = this._hitDrawing(x, y, start, this._yFn);
            if (hit) { if (this.drawings[hit.di] === this._selDraw) this._selDraw = null; this.drawings.splice(hit.di, 1); this._emitDrawings(); this.dirty = true; return; }
          }
          if (mode === 'brush' && inPricePane(y)) {
            this._brushPoints = [this._anchorFromXY(x, y)];
            this._brushActive = true;
            this._capture(e.pointerId);
            return;
          }
          if (mode === 'text' && inPricePane(y)) {
            e.preventDefault();   // keep the inline text input focused (no canvas focus steal)
            if (this.onTextRequest) this.onTextRequest(this._anchorFromXY(x, y));
            return;
          }
          if (mode === 'zoom' && inPricePane(y)) {
            const anchorF = this._idxFloatAtX(x);
            this.spacing = Math.min(40, Math.max(2.5, this.spacing * (e.altKey ? 1 / 1.35 : 1.35)));
            this.offset = this._anchorOffset(anchorF, x, this.spacing, this.candles.length);
            this.dirty = true; this._notifyView(); return;
          }
          if (ONE_POINT.has(mode) && inPricePane(y)) {
            const a = this._anchorFromXY(x, y);
            this.drawings.push({ kind: mode, a: { ...a }, b: { ...a } });
            this._emitDrawings();
            if (this.onDrawingComplete) { try { this.onDrawingComplete(this.drawings[this.drawings.length - 1]); } catch { /* ignore */ } }
            this.dirty = true; return;
          }
          if (mode && mode !== 'select' && !ONE_POINT.has(mode) && inPricePane(y)) {
            const a = this._anchorFromXY(x, y);
            this._pendingPoints.push(a);
            const needed = THREE_POINT.has(mode) ? 3 : 2;
            if (this._pendingPoints.length >= needed) {
              const [p0, p1, p2] = this._pendingPoints;
              const d = { kind: mode, a: { ...p0 }, b: { ...p1 } };
              if (p2) d.c = { ...p2 };
              this.drawings.push(d);
              this._pendingPoints = [];
              this._emitDrawings();
              if (this.onDrawingComplete) { try { this.onDrawingComplete(this.drawings[this.drawings.length - 1]); } catch { /* ignore */ } }
            } else if (this._pendingPoints.length === 1) {
              // drag-create support: press-drag-release also completes 2-point tools
              this._toolDrag = { x0: e.clientX, y0: e.clientY, moved: false };
              this._capture(e.pointerId);
            }
            this.dirty = true; return;
          }
          if (mode === 'select') {
            const hit = this._hitDrawing(x, y, start, this._yFn);
            if (hit) {
              const d = this.drawings[hit.di];
              this._selDraw = d;
              this._dragDraw = { ...hit, origPoints: this._getPoints(d).map((q) => ({ ...q })), startAnchor: this._anchorFromXY(x, y) };
              this._capture(e.pointerId);
              if (this.onDrawingSelect) { try { this.onDrawingSelect(d, hit); } catch { /* ignore */ } }
              return;
            }
            this._selDraw = null;   // clicked empty space: nothing selected
          }
        }
        this._capture(e.pointerId); this.drag = { x: e.clientX, y: e.clientY, moved: false };
      });
      cv.addEventListener('pointermove', (e) => {
        const r = cv.getBoundingClientRect();
        const x = e.clientX - r.left, yy = e.clientY - r.top;
        if (this._pointers.has(e.pointerId)) this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this._pinch && this._pointers.size === 2) {
          const pts = [...this._pointers.values()];
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
          const midClientX = (pts[0].x + pts[1].x) / 2;
          const midX = midClientX - r.left;
          const seqLen = (this.type === 'ticks' && Array.isArray(this.series.ticks)) ? this.series.ticks.length : this.candles.length;
          this.offset = this._clampOffset(this.offset + (midClientX - this._pinch.lastMidX) / this.spacing);
          { // two-finger vertical pan (content follows fingers, same flipped sign as drag)
            const midClientY = (pts[0].y + pts[1].y) / 2;
            const dyMid = midClientY - (this._pinch.lastMidY ?? midClientY);
            if (Math.abs(dyMid) > 1 && this._scale) {
              const cur = this.manualScale || { mn: this._scale.mn, mx: this._scale.mx };
              const ppp = (cur.mx - cur.mn) / Math.max(1, this._scale.priceH);
              const shift = dyMid * ppp;
              this.manualScale = { mn: cur.mn + shift, mx: cur.mx + shift };
            }
            this._pinch.lastMidY = midClientY;
          }
          const anchorF = this._idxFloatAtX(midX);
          this.spacing = Math.min(40, Math.max(2.5, this.spacing * (dist / this._pinch.dist)));
          this.offset = this._anchorOffset(anchorF, midX, this.spacing, seqLen);
          this._pinch.dist = dist; this._pinch.lastMidX = midClientX;
          this.dirty = true;
          this._notifyView();
        } else if (this._axisDrag) {
          const ad = this._axisDrag;
          if (ad.type === 'price') {
            const f = Math.exp((e.clientY - ad.startY) * 0.004);
            this.manualScale = { mn: ad.anchorP - (ad.anchorP - ad.startMn) * f, mx: ad.anchorP + (ad.startMx - ad.anchorP) * f };
          } else if (ad.type === 'time') {
            this.spacing = Math.min(40, Math.max(2.5, ad.startSpacing * Math.exp(-(e.clientX - ad.startX) * 0.004)));
            this.offset = this._anchorOffset(ad.anchorF, ad.x0, this.spacing, ad.seqLen);
            this._notifyView();
          } else if (ad.type === 'vol') {
            this.volFrac = Math.min(0.45, Math.max(0.04, ad.startFrac + (ad.startY - e.clientY) / Math.max(1, this.H)));
          }
          this.dirty = true;
        } else if (this._toolDrag) {
          if (Math.hypot(e.clientX - this._toolDrag.x0, e.clientY - this._toolDrag.y0) > 10) this._toolDrag.moved = true;
          this.dirty = true;
        } else if (this._resizeDrag) {
          if (this._resizeDrag.type === 'axis') {
            this.axisW = Math.min(170, Math.max(48, this._resizeDrag.startW + (e.clientX - this._resizeDrag.startX)));
          } else {
            const dy = e.clientY - this._resizeDrag.startY;
            this.subFrac = Math.min(0.45, Math.max(0.05, this._resizeDrag.startFrac - (dy / Math.max(1, this.H)) / this._resizeDrag.n));
          }
          this.dirty = true;
        } else if (this._brushActive && this._brushPoints) {
          const now = this._anchorFromXY(x, yy);
          const { start } = this.visible();
          const lastPx = this._anchorPx(this._brushPoints[this._brushPoints.length - 1], start, this._yFn);
          if (Math.hypot(x - lastPx.x, yy - lastPx.y) > 4) this._brushPoints.push(now);
          this.dirty = true;
        } else if (this._dragDraw) {
          const d = this.drawings[this._dragDraw.di];
          if (!d) this._dragDraw = null;
          else {
            const now = this._anchorFromXY(x, yy);
            if (typeof this._dragDraw.which === 'number') this._setPoint(d, this._dragDraw.which, now);
            else if (this._dragDraw.which === 'both') {
              const now = this._anchorFromXY(x, yy);
              const dt = now.t - this._dragDraw.startAnchor.t, dp = now.p - this._dragDraw.startAnchor.p;
              this._dragDraw.origPoints.forEach((op, i) => this._setPoint(d, i, { t: op.t + dt, p: op.p + dp }));
            } else {
              const dt = now.t - this._dragDraw.startAnchor.t, dp = now.p - this._dragDraw.startAnchor.p;
              this._dragDraw.origPoints.forEach((op, i) => this._setPoint(d, i, { t: op.t + dt, p: op.p + dp }));
            }
            if (this.onDrawingDrag) { try { this.onDrawingDrag(this.drawings.map((q) => JSON.parse(JSON.stringify(q)))); } catch { /* ignore */ } }
            this.dirty = true;
          }
        } else if (this.drag && (Math.abs(e.clientX - this.drag.x) > 2 || Math.abs(e.clientY - (this.drag.y ?? e.clientY)) > 2)) {
          this.drag.moved = true;
          const dx = e.clientX - this.drag.x;
          if (Math.abs(dx) > 2) {
            this.offset = this._clampOffset(this.offset + dx / this.spacing);   // endless pan
            this.drag.x = e.clientX;
            this._notifyView();
          }
          const dyv = e.clientY - (this.drag.y ?? e.clientY);
          if (Math.abs(dyv) > 2 && this._scale) {
            // vertical drag: shift the visible price window (manual scale)
            const cur = this.manualScale || { mn: this._scale.mn, mx: this._scale.mx };
            const ppp = (cur.mx - cur.mn) / Math.max(1, this._scale.priceH);
            const shift = dyv * ppp;
            this.manualScale = { mn: cur.mn + shift, mx: cur.mx + shift };
            this.drag.y = e.clientY;
          }
          this.dirty = true;
        }
        this.hover = { x, y: yy };
        if (!this._resizeDrag && !this._axisDrag && !this.drag && !this._dragDraw && !this._brushActive && !this._toolDrag && !this._pinch && this._scale) {
          if (this._spacePan) { cv.style.cursor = 'grab'; }
          else {
          const pw = this.plotW();
          const by = this._scale.priceTop + this._scale.priceH + GAP / 2;
          const volH = this._scale.priceH * (this.volFrac ?? 0.14);
          const inVol = this.showVolume && x < pw && yy >= this._scale.priceTop + this._scale.priceH - volH && yy < this._scale.priceTop + this._scale.priceH;
          cv.style.cursor = yy >= this.H - TIME_H ? 'ew-resize'
            : Math.abs(x - pw) <= 3 && yy < this.H - TIME_H ? 'ew-resize'
            : (x >= pw + 3 && yy < this._scale.priceTop + this._scale.priceH) ? 'ns-resize'
            : this._eventHitAt(x, yy) ? 'pointer'
            : inVol ? 'ns-resize'
            : (this.panes().subs.length && Math.abs(yy - by) <= 6) ? 'ns-resize' : 'crosshair';
          }
        }
        const idx = this._idxFromX(x);
        if (idx !== this.hoverIdx) {
          this.hoverIdx = idx;
          const hoverSeq = this.type === 'ticks' ? this.series.ticks : this.bars();
          if (hoverSeq[idx]) this.onHover(hoverSeq[idx], idx);
        }
        this.dirty = true;
      });
      const up = (e) => {
        if (e && e.pointerId != null) this._pointers.delete(e.pointerId);
        if (this._pointers.size > 0) { if (this._pointers.size < 2) this._pinch = null; return; }
        this._pinch = null;
        if (this._resizeDrag) { this._resizeDrag = null; try { this.onResize?.({ subFrac: this.subFrac, axisW: this.axisW }); } catch { /* ignore */ } }
        if (this._axisDrag) this._axisDrag = null;
        if (this._toolDrag) {
          const td = this._toolDrag; this._toolDrag = null;
          if (td.moved && this.drawingMode && this._pendingPoints.length === 1 && e) {
            const rr = cv.getBoundingClientRect();
            const rel = this._anchorFromXY(e.clientX - rr.left, e.clientY - rr.top);
            const mode = this.drawingMode;
            const needed = ['triangle', 'channel', 'pitchfork'].includes(mode) ? 3 : 2;
            if (needed === 2) {
              this.drawings.push({ kind: mode, a: { ...this._pendingPoints[0] }, b: { ...rel } });
              this._pendingPoints = [];
              this._emitDrawings();
              if (this.onDrawingComplete) { try { this.onDrawingComplete(this.drawings[this.drawings.length - 1]); } catch { /* ignore */ } }
            } else {
              this._pendingPoints.push(rel);
            }
            this.dirty = true;
          }
        }
        if (this._brushActive) {
          this._brushActive = false;
          if (this._brushPoints?.length > 1) {
            this.drawings.push({ kind: 'path', points: this._brushPoints }); this._emitDrawings();
              if (this.onDrawingComplete) { try { this.onDrawingComplete(this.drawings[this.drawings.length - 1]); } catch { /* ignore */ } }
          }
          this._brushPoints = null; this.dirty = true;
        }
        if (this._dragDraw) { this._dragDraw = null; this._emitDrawings(); }
        this.drag = null;
      };
      cv.addEventListener('pointerup', up);
      cv.addEventListener('pointercancel', up);
      cv.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (this.onContextMenu) {
          const r = cv.getBoundingClientRect();
          const cy = e.clientY - r.top;
          this.onContextMenu(e, { x: e.clientX - r.left, y: cy, price: this._priceAtY(cy) });
        }
      });
      cv.addEventListener('pointerleave', () => {
        if (this.lockCursor) return;   // pinned crosshair stays (TV lock-vertical-cursor)
        this.hover = null; this.hoverIdx = -1; this.dirty = true; this.onHover(null, -1);
      });
      cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        const r = cv.getBoundingClientRect(); const mx = e.clientX - r.left, my = e.clientY - r.top;
        const plotW = this.plotW(); if (plotW <= 0 || !this.candles.length) return;
        // wheel over price axis: scale prices only (manual scale)
        if (mx >= plotW && this._scale) {
          const anchorP = this._priceAtY(my);
          const cur = this.manualScale || { mn: this._scale.mn, mx: this._scale.mx };
          const f = Math.exp(e.deltaY * 0.001);
          this.manualScale = { mn: anchorP - (anchorP - cur.mn) * f, mx: anchorP + (cur.mx - anchorP) * f };
          this.dirty = true; return;
        }
        // shift+wheel / horizontal trackpad scroll: pan time
        if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          const dx = e.shiftKey ? e.deltaY : e.deltaX;
          this.offset = this._clampOffset(this.offset - dx / this.spacing);
          this.dirty = true; this._notifyView(); return;
        }
        // wheel over time axis / chart: zoom time anchored at cursor
        const seqLen = (this.type === 'ticks' && Array.isArray(this.series.ticks)) ? this.series.ticks.length : this.candles.length;
        const anchor = this._idxFloatAtX(mx);
        this.spacing = Math.min(40, Math.max(2.5, this.spacing * Math.exp(-e.deltaY * 0.0012)));
        this.offset = this._anchorOffset(anchor, mx, this.spacing, seqLen);
        this.dirty = true;
        this._notifyView();
      }, { passive: false });
      cv.addEventListener('dblclick', (e) => {
        const r = cv.getBoundingClientRect();
        if (e.clientX - r.left >= this.plotW()) { this.manualScale = null; this.dirty = true; return; }   // dbl-click axis = autoscale
        this.offset = 0; this.spacing = 9; this.manualScale = null; this.dirty = true;
        this._notifyView();
      });
      // Keyboard navigation applies to the active chart; with Date range sync
      // on, its pan/zoom is mirrored to the other charts through onViewChange.
      document.addEventListener('keydown', (e) => {
        if (this.isActiveChart && !this.isActiveChart()) return;
        const tag = document.activeElement?.tagName || '';
        if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
        const bnd = this._offsetBounds();
        if (e.key === ' ') { this._spacePan = true; cv.style.cursor = 'grab'; }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); this.offset = this._clampOffset(this.offset + (e.shiftKey ? 10 : 1)); this.dirty = true; this._notifyView(); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); this.offset = this._clampOffset(this.offset - (e.shiftKey ? 10 : 1)); this.dirty = true; this._notifyView(); }
        else if (e.key === 'ArrowUp' && e.altKey) { e.preventDefault(); this.spacing = Math.min(40, this.spacing * 1.15); this.dirty = true; this._notifyView(); }
        else if (e.key === 'ArrowDown' && e.altKey) { e.preventDefault(); this.spacing = Math.max(2.5, this.spacing / 1.15); this.dirty = true; this._notifyView(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); this._panPrice(-1); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); this._panPrice(1); }
        else if (e.key === 'Home') { this.offset = bnd.max; this.dirty = true; this._notifyView(); }
        else if (e.key === 'End') { this.offset = bnd.min; this.dirty = true; this._notifyView(); }
        else if (e.key === '+' || e.key === '=') { this.spacing = Math.min(40, this.spacing * 1.2); this.dirty = true; this._notifyView(); }
        else if (e.key === '-' || e.key === '_') { this.spacing = Math.max(2.5, this.spacing / 1.2); this.dirty = true; this._notifyView(); }
        else if (e.key === '0') { this.offset = 0; this.spacing = 9; this.manualScale = null; this.dirty = true; this._notifyView(); }
      });
      document.addEventListener('keyup', (e) => {
        if (this.isActiveChart && !this.isActiveChart()) return;
        if (e.key === ' ') { this._spacePan = false; cv.style.cursor = 'crosshair'; }
      });
    }
  }

  AM.FastChart = FastChart;
  AM.fmtPrice = fmtP;
  AM.chartThemes = CHART_THEMES;
  AM.resolveChartTheme = resolveChartTheme;
})(window.AM);
