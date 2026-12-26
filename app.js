/*
 * ============================================================================
 *  app.js — glue (multi-pane edition)
 * ----------------------------------------------------------------------------
 *  Pattern (copy into MarketViewer): state lives OUTSIDE renderers; data changes
 *  bump a per-pane `version`; indicators recompute on version change; pixels
 *  redraw on one rAF loop when dirty. Layouts: 1 / 2-up / 4-grid panes, each
 *  pane is its own FastChart + symbol; click a pane to make it active —
 *  symbol box, watchlist, drawings, replay and alerts target it.
 *  The local canvas chart is the only chart engine.
 * ============================================================================
 */
(function () {
  const CFG = window.AM_CONFIG;
  const $ = (s) => document.querySelector(s);
  const LS = { drawings: 'am-fast-drawings-v1', alerts: 'am-fast-alerts-v1', alertHistory: 'am-fast-alert-history-v1', splits: 'am-fast-splits-v1', chartSize: 'am-fast-chartsize-v1', templates: 'am-fast-templates-v1' };
  function loadChartSize() { try { return JSON.parse(localStorage.getItem(LS.chartSize)) || {}; } catch { return {}; } }
  const savedSize = loadChartSize();
  function saveChartSize() { try { localStorage.setItem(LS.chartSize, JSON.stringify(savedSize)); } catch { /* ignore */ } }
  const legacyChartTheme = savedSize.theme === 'light' ? 'daylight' : 'midnight';
  const initialChartTheme = savedSize.chartTheme && AM.chartThemes?.[savedSize.chartTheme] ? savedSize.chartTheme : legacyChartTheme;
  const initialAccent = /^#[0-9a-f]{6}$/i.test(savedSize.accent || '') ? savedSize.accent.toLowerCase() : '#2962ff';

  const state = {
    tf: CFG.defaultTimeframe,
    tz: savedSize.tz || 'Asia/Kolkata',
    chartTheme: initialChartTheme,
    uiTheme: savedSize.uiTheme === 'dark' ? 'dark' : 'light',
    accent: initialAccent,
    customColors: { ...(savedSize.customColors || {}) },   // { bg, grid, text, up, down } hex overrides
    enabled: {},
    seq: 0,
    activeIdx: 0,
    replay: { on: false, playing: false, idx: 0, timer: null, speed: 1 },
    ticks: {},               // sym -> [{t,p}] live number stream (tick chart + LTP box)
    quote: null,               // {provider, at}
    lastSeries: {},            // active pane's last computed series
    pineScripts: [],           // [{id,title,code}] — saved Pine scripts (localStorage)
    pineCache: new Map(),      // key id|sym|tf|len|lastT -> PineTS output
    pinePending: new Set(),
    hiddenInd: new Set(),      // indicator legend eye-toggles (keys: ema/vwap/... or 'pine:<id>')
    pineEnabled: true,
    indPrefs: savedSize.indPrefs || {},
    toolsPanelMode: '',        // '' | 'table' | 'tree'
    keepDrawing: !!savedSize.keepDrawing,   // TV "Keep drawing": tool stays active after each drawing
  };
  document.querySelectorAll('[data-ind]').forEach((cb) => { state.enabled[cb.dataset.ind] = cb.checked; });

  /* ---------------- Sync in layout settings ----------------
     Each pane owns its symbol, timeframe, indicator set and drawings. These
     toggles choose which of those follow the active chart to the other charts
     in the layout (TradingView-style). Persisted in localStorage. Defaults
     keep the historical global timeframe/indicators/crosshair behaviour and
     make new multi-chart layouts open on the same symbol. */
  const SYNC_KEY = 'am-fast-sync-v1';
  // Drawings are always isolated by symbol. They are deliberately not a
  // layout-sync option: a line drawn on one stock must never be copied to
  // another stock.
  const SYNC_DEFAULTS = { symbol: true, timeframe: true, indicators: true, crosshair: true, time: false, range: false };
  const SYNC_META = [
    { key: 'symbol', label: 'Symbol', desc: 'Same stock or index on every chart' },
    { key: 'timeframe', label: 'Interval', desc: 'Same interval — turn off for multi-timeframe charts' },
    { key: 'indicators', label: 'Indicators', desc: 'Same indicator set on every chart' },
    { key: 'crosshair', label: 'Crosshair', desc: 'Show the crosshair at the same time on all charts' },
    { key: 'time', label: 'Time', desc: 'Align the time of the rightmost bar on every chart (each chart keeps its own zoom)' },
    { key: 'range', label: 'Date range', desc: 'Sync scroll and zoom to the same time range' },
  ];
  // TradingView's layouts panel shows this subset as pill switches under "Sync in layout".
  const LAYOUT_SYNC_KEYS = ['symbol', 'timeframe', 'crosshair', 'time', 'range'];
  function loadSyncSettings() {
    const out = { ...SYNC_DEFAULTS };
    try {
      const raw = JSON.parse(localStorage.getItem(SYNC_KEY));
      if (raw && typeof raw === 'object') for (const k of Object.keys(SYNC_DEFAULTS)) if (typeof raw[k] === 'boolean') out[k] = raw[k];
    } catch { /* defaults */ }
    return out;
  }
  let sync = loadSyncSettings();
  function saveSync() { try { localStorage.setItem(SYNC_KEY, JSON.stringify(sync)); } catch { /* ignore */ } }

  /* panes[i] = { idx, el, canvas, chart, legendEl, symbol, tf, enabled, pineOn, hiddenInd, candles, version, seq, aborter, info } */
  let panes = [];
  const activePane = () => panes[state.activeIdx];
  const chart = () => activePane()?.chart;   // active pane's chart (legacy name kept short)

  const legend = $('#ohlc-legend');
  const loadingEl = $('#loading');
  /* The topbar "last price" square and the Yahoo Feed badge were removed from
     the topbar; keep a no-op stub so legacy code paths stay safe. */
  const badge = $('#source-badge') || { textContent: '', classList: { toggle() {}, remove() {}, add() {} } };
  let aiChartInfo = null;   // { sym, source, price, asOf } for the screener price pill
  function paintAiBadge() {
    const el = $('#ai-source-badge'); if (!el) return;
    if (!aiChartInfo) { el.textContent = '—'; return; }
    const closed = aiChartInfo.asOf && Date.now() / 1000 - aiChartInfo.asOf > 900;
    el.textContent = `${aiChartInfo.sym} · ${aiChartInfo.source || '—'}${aiChartInfo.price ? ' · ' + AM.fmtPrice(aiChartInfo.price) : ''} · ${closed ? 'market closed' : 'delayed feed'}`;
    el.classList.toggle('demo', !!closed);
  }
  const hud = $('#perf-hud');
  if (!CFG.showPerfHud) hud.style.display = 'none';

  const fmtTime = (t) => new Date(t * 1000).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: state.tz || undefined,
  });

  function showToast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(showToast._t); showToast._t = setTimeout(() => { t.hidden = true; }, 6000);
  }

  /* ---------------- legends & badge ---------------- */
  function istDateNow() { return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })); }
  function isMarketOpenIST() {
    const d = istDateNow(); const day = d.getDay();
    if (day === 0 || day === 6) return false;
    const mins = d.getHours() * 60 + d.getMinutes();
    return mins >= 555 && mins < 930;   // 09:15–15:30 IST
  }
  function ohlcHtml(sym, tf, c) {
    const pal = AM.resolveChartTheme ? AM.resolveChartTheme(state.chartTheme, state.accent, state.customColors) : null;
    const upCol = pal?.up || '#26a69a', dnCol = pal?.down || '#ef5350';
    const chg = ((c.c - c.o) / c.o * 100);
    const col = c.c >= c.o ? upCol : dnCol;
    return `<b>${sym}</b> ${tf} · ${fmtTime(c.t)} IST · ` +
      `O <span style="color:${col}">${AM.fmtPrice(c.o)}</span> H ${AM.fmtPrice(c.h)} L ${AM.fmtPrice(c.l)} C <span style="color:${col}">${AM.fmtPrice(c.c)}</span> · ` +
      `<span style="color:${col}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span> · Vol ${c.v.toLocaleString('en-IN')}` + marketStatusTail(tf, c);
  }
  function marketStatusTail(tf, c) {
    const info = activePane()?.info;
    const fresh = info && Math.abs(Date.now() / 1000 - info.asOf) < 900;
    const open = isMarketOpenIST() && fresh;
    let tail = ` <span class="status-pill ${open ? 'open' : 'closed'}">${open ? 'Market open' : 'Market closed'}</span>`;
    if (open && c) {
      const step = AM.tfSeconds[tf] || 300;
      const nowSec = Math.floor(Date.now() / 1000);
      const remain = step - (((nowSec - c.t) % step) + step) % step;
      if (remain > 0 && remain <= step) tail += ` · ${String(Math.floor(remain / 60)).padStart(2, '0')}:${String(remain % 60).padStart(2, '0')} to bar close`;
    }
    return tail;
  }
  function paintLegend(c, idx) {
    const p = activePane(); if (!p) return;
    if (!c) { legend.textContent = p.symbol + ' · ' + p.tf; return; }
    legend.innerHTML = ohlcHtml(p.symbol, p.tf, c);
  }
  function paintPaneLegend(p, c) {
    if (!p?.legendEl) return;
    p.legendEl.textContent = c ? `${p.symbol} ${p.tf} · ${AM.fmtPrice(c.c)}` : `${p.symbol} ${p.tf}`;
  }
  function paintBadge() {
    const p = activePane(); const b = p?.info; if (!b) return;
    const q = state.quote;
    const freshQ = q && Date.now() - q.at < 20000;
    const realtime = freshQ && q.provider === 'dhan';
    const closed = !realtime && Date.now() / 1000 - b.asOf > 900;
    const status = closed ? 'market closed' : realtime ? 'live' : 'delayed feed';
    badge.textContent = `${b.source}${b.price ? ' · ' + AM.fmtPrice(b.price) : ''} · ${status}`;
    badge.classList.toggle('demo', closed || String(b.source).includes('DEMO'));
    paintAiBadge();
  }

  /* ---------------- drawings & alerts storage ---------------- */
  function loadAllDrawings() { try { return JSON.parse(localStorage.getItem(LS.drawings)) || {}; } catch { return {}; } }
  /* Permanent server store (drawings-store.json via /api/drawings): the
     per-symbol dictionary lives on the server forever — until the symbol's
     drawings are deleted (empty array deletes the key). localStorage stays
     as the offline cache/fallback. Pushes are debounced per symbol. */
  const drawPushTimers = new Map();
  function pushDrawingsToServer(sym, arr) {
    clearTimeout(drawPushTimers.get(sym));
    drawPushTimers.set(sym, setTimeout(() => {
      fetch('/api/drawings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: sym, drawings: arr || [] }) }).catch(() => { /* localStorage still has it */ });
    }, 250));
  }
  function saveDrawings(sym, arr) {
    const all = loadAllDrawings(); all[sym] = arr;
    try { localStorage.setItem(LS.drawings, JSON.stringify(all)); } catch { /* ignore */ }
    pushDrawingsToServer(sym, arr);
  }
  function loadDrawingsForPane(p) {
    if (!p?.chart) return;
    p.chart.setDrawings(cloneDrawings(drawStore[p.symbol] || []));
  }

  /* Central drawing store: one source of truth per symbol. Every pane showing
     that symbol (any timeframe — anchors are time+price) mirrors it live,
     including mid-drag via onDrawingDrag broadcasts. Undo/redo is per symbol. */
  const drawStore = loadAllDrawings();
  const drawUndo = {}, drawRedo = {};
  function cloneDrawings(a) { return JSON.parse(JSON.stringify(a || [])); }
  /* Hydrate from the permanent server store. A local symbol entry wins when
     both copies exist so a just-created drawing, or an intentional clear, can
     never be overwritten by a slower/older server response. Local-only
     symbols are still migrated up. Visible panes are refreshed from the
     merged per-symbol store. */
  (async () => {
    try {
      const r = await fetch('/api/drawings');
      if (!r.ok) return;
      const j = await r.json();
      const server = (j.drawings && typeof j.drawings === 'object') ? j.drawings : {};
      for (const [sym, arr] of Object.entries(server)) {
        if (!Array.isArray(arr)) continue;
        if (!Object.prototype.hasOwnProperty.call(drawStore, sym)) drawStore[sym] = cloneDrawings(arr);
        else if (JSON.stringify(drawStore[sym]) !== JSON.stringify(arr)) pushDrawingsToServer(sym, drawStore[sym]);
      }
      try { localStorage.setItem(LS.drawings, JSON.stringify(drawStore)); } catch { /* ignore */ }
      for (const sym of Object.keys(drawStore)) {
        if (!Object.prototype.hasOwnProperty.call(server, sym)
          || JSON.stringify(drawStore[sym]) !== JSON.stringify(server[sym])) {
          pushDrawingsToServer(sym, drawStore[sym]);
        }
      }
      for (const p of panes) {
        if (!p.chart) continue;
        loadDrawingsForPane(p);
        p.chart.dirty = true;
      }
    } catch { /* server unreachable: the localStorage copy stays in charge */ }
  })();
  /* Live mirror while an anchor is being dragged. The stored/undo snapshot is
     only committed by applyDrawings when the drag ends, so the whole drag is a
     single undo step (and a cancelled drag never persists). */
  function broadcastDrawings(sym, arr, srcPane) {
    for (const p of panes) if (p !== srcPane && p.symbol === sym && p.chart) p.chart.setDrawings(cloneDrawings(arr));
  }
  function applyDrawings(sym, arr, srcPane, record = true) {
    const cur = drawStore[sym] || [];
    if (record && JSON.stringify(cur) !== JSON.stringify(arr)) {
      (drawUndo[sym] ||= []).push(cloneDrawings(cur));
      if (drawUndo[sym].length > 60) drawUndo[sym].shift();
      drawRedo[sym] = [];
    }
    drawStore[sym] = cloneDrawings(arr);
    saveDrawings(sym, arr);
    broadcastDrawings(sym, arr, srcPane);
  }
  let editedDrawing = null, editedDrawingPane = null;
  function closeDrawingEditor() {
    const el = $('#drawing-editor'); if (el) rememberPopupPos(el); if (el) el.hidden = true;
    editedDrawing = null; editedDrawingPane = null;
  }
  function showDrawingEditor(p, d) {
    if (!p?.chart || !d) return;
    $('#search-popup')?.setAttribute('hidden', '');
    $('#ind-panel')?.setAttribute('hidden', '');
    $('#settings-panel')?.setAttribute('hidden', '');
    $('#layouts-panel')?.setAttribute('hidden', '');
    editedDrawing = d; editedDrawingPane = p;
    const el = $('#drawing-editor'); if (!el) return;
    // The editor lives in whichever surface opened it: the main chart wrap,
    // or inside the AI Screener modal for screener-chart drawings.
    const wrapEl = p.isScreener ? $('#ai-scan-modal') : $('#chart-wrap');
    if (wrapEl && el.parentElement !== wrapEl) wrapEl.appendChild(el);
    const color = $('#drawing-color'), pointColor = $('#drawing-point-color'), width = $('#drawing-width'), opacity = $('#drawing-opacity');
    color.value = /^#[0-9a-f]{6}$/i.test(d.color || '') ? d.color : '#4fc3f7';
    pointColor.value = /^#[0-9a-f]{6}$/i.test(d.pointColor || '') ? d.pointColor : color.value;
    width.value = String(d.width || 1.5);
    opacity.value = String(d.opacity ?? 100);
    $('#drawing-lock').textContent = d.locked ? 'Unlock' : 'Lock';
    el.hidden = false;
    if (applyPopupPos(el, wrapEl || $('#chart-wrap'))) return;   // reopen where it was last closed
    const pts = p.chart._getPoints(d);
    let x = 20, y = 50;
    try {
      const wrapRect = (wrapEl || $('#chart-wrap')).getBoundingClientRect();
      const paneRect = p.el.getBoundingClientRect();
      if (pts[0] && p.chart._yFn) {
        const px = p.chart._anchorPx(pts[0], p.chart.visible().start, p.chart._yFn);
        const paneX = paneRect.left - wrapRect.left;
        const paneY = paneRect.top - wrapRect.top;
        x = Math.max(8, Math.min(wrapRect.width - 300, paneX + px.x + 12));
        y = Math.max(35, Math.min(wrapRect.height - 150, paneY + px.y + 12));
      }
    } catch { /* default position */ }
    el.style.left = x + 'px'; el.style.top = y + 'px';
  }
  function updateEditedDrawing() {
    if (!editedDrawing || !editedDrawingPane) return;
    editedDrawing.color = $('#drawing-color').value;
    editedDrawing.pointColor = $('#drawing-point-color').value;
    editedDrawing.width = Number($('#drawing-width').value) || 1.5;
    editedDrawing.opacity = Number($('#drawing-opacity').value) || 100;
    editedDrawingPane.chart.dirty = true;
    applyDrawings(editedDrawingPane.symbol, editedDrawingPane.chart.drawings, editedDrawingPane, false);
  }
  function deleteEditedDrawing() {
    if (!editedDrawing || !editedDrawingPane) return;
    const p = editedDrawingPane, arr = p.chart.drawings.filter((x) => x !== editedDrawing);
    p.chart.setDrawings(cloneDrawings(arr)); applyDrawings(p.symbol, arr, p);
    closeDrawingEditor();
  }
  function duplicateEditedDrawing() {
    if (!editedDrawing || !editedDrawingPane) return;
    const copy = cloneDrawings([editedDrawing])[0];
    const pts = pchartPoints(copy);
    for (const a of pts) { a.t += (AM.tfSeconds[editedDrawingPane.tf] || 300) * 3; a.p *= 1.002; }
    editedDrawingPane.chart.drawings.push(copy);
    applyDrawings(editedDrawingPane.symbol, editedDrawingPane.chart.drawings, editedDrawingPane);
    editedDrawingPane.chart.dirty = true;
    showDrawingEditor(editedDrawingPane, copy);
  }
  function pchartPoints(d) {
    const out = [];
    for (const key of ['a', 'b', 'c']) if (d[key]) out.push(d[key]);
    if (d.points) out.push(...d.points);
    return out;
  }
  function undoDrawings() {
    const p = activePane(); if (!p) return;
    const st = drawUndo[p.symbol];
    if (!st?.length) { showToast('Nothing to undo on ' + p.symbol); return; }
    (drawRedo[p.symbol] ||= []).push(cloneDrawings(drawStore[p.symbol] || []));
    applyDrawings(p.symbol, st.pop(), p, false);
    loadDrawingsForPane(p); p.chart.dirty = true;
  }
  function redoDrawings() {
    const p = activePane(); if (!p) return;
    const st = drawRedo[p.symbol];
    if (!st?.length) { showToast('Nothing to redo on ' + p.symbol); return; }
    (drawUndo[p.symbol] ||= []).push(cloneDrawings(drawStore[p.symbol] || []));
    applyDrawings(p.symbol, st.pop(), p, false);
    loadDrawingsForPane(p); p.chart.dirty = true;
  }

  function loadAlerts() { try { return JSON.parse(localStorage.getItem(LS.alerts)) || []; } catch { return []; } }
  function saveAlerts(a) { try { localStorage.setItem(LS.alerts, JSON.stringify(a)); } catch { /* ignore */ } }
  function loadAlertHistory() { try { return JSON.parse(localStorage.getItem(LS.alertHistory)) || []; } catch { return []; } }
  function saveAlertHistory(a) { try { localStorage.setItem(LS.alertHistory, JSON.stringify(a.slice(-200))); } catch { /* ignore */ } }
  let alerts = loadAlerts();
  let alertHistory = loadAlertHistory();
  let alertTab = 'active';
  let alertAudio = null;
  function requestAlertNotifications() {
    if (!('Notification' in window)) { showToast('Browser notifications are not supported here.'); return; }
    if (Notification.permission === 'granted') { showToast('Alert notifications are enabled.'); return; }
    Notification.requestPermission().then((permission) => {
      showToast(permission === 'granted' ? 'Alert notifications enabled.' : 'Notification permission was not granted.');
    }).catch(() => showToast('Could not request notification permission.'));
  }
  function playAlertBuzzer() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      alertAudio ||= new AudioCtx();
      if (alertAudio.state === 'suspended') alertAudio.resume().catch(() => {});
      const now = alertAudio.currentTime;
      [880, 660, 880].forEach((frequency, i) => {
        const osc = alertAudio.createOscillator();
        const gain = alertAudio.createGain();
        const start = now + i * 0.18;
        osc.type = 'square'; osc.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.16, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.12);
        osc.connect(gain); gain.connect(alertAudio.destination);
        osc.start(start); osc.stop(start + 0.14);
      });
    } catch { /* audio is optional and may be blocked until user interaction */ }
  }
  const ALERT_CONDS = {
    price: { label: 'Price', hint: 'Alert price' },
    pct: { label: 'Day change %', hint: 'e.g. 2 or -1.5' },
    rsi_above: { label: 'RSI crosses above', def: 70, hint: 'RSI level (0–100)' },
    rsi_below: { label: 'RSI crosses below', def: 30, hint: 'RSI level (0–100)' },
    ema_bull: { label: 'EMA 20/50 bullish cross' },
    ema_bear: { label: 'EMA 20/50 bearish cross' },
    price_above_ema: { label: 'Price crosses above EMA 20' },
    price_below_ema: { label: 'Price crosses below EMA 20' },
    price_above_sma200: { label: 'Price crosses above SMA 200' },
    price_below_sma200: { label: 'Price crosses below SMA 200' },
  };
  function alertLabel(a) {
    const type = a.type || 'price';
    const tf = a.tf ? ` · ${a.tf}` : '';
    const v = a.value != null ? a.value : a.price;
    switch (type) {
      case 'pct': return `${a.sym} day change ${a.dir === 'below' ? '≤' : '≥'} ${(+v > 0 ? '+' : '')}${v}%`;
      case 'rsi_above': return `${a.sym} RSI crosses above ${v}${tf}`;
      case 'rsi_below': return `${a.sym} RSI crosses below ${v}${tf}`;
      case 'ema_bull': return `${a.sym} EMA 20/50 bullish cross${tf}`;
      case 'ema_bear': return `${a.sym} EMA 20/50 bearish cross${tf}`;
      case 'price_above_ema': return `${a.sym} price crosses above EMA 20${tf}`;
      case 'price_below_ema': return `${a.sym} price crosses below EMA 20${tf}`;
      case 'price_above_sma200': return `${a.sym} price crosses above SMA 200${tf}`;
      case 'price_below_sma200': return `${a.sym} price crosses below SMA 200${tf}`;
      default: return `${a.sym} ${a.dir === 'above' ? '▲' : '▼'} ${AM.fmtPrice(a.price)}`;
    }
  }
  function renderAlerts() {
    const box = $('#alerts-box'), list = $('#alerts-list'), history = $('#alerts-history');
    if (!box || !list || !history) return;
    $('#alerts-count').textContent = alerts.length ? `(${alerts.length})` : '';
    list.innerHTML = '';
    for (const a of alerts) {
      const row = document.createElement('div'); row.className = 'alert-row';
      const text = document.createElement('span');
      const sym = document.createElement('span'); sym.className = 'a-sym'; sym.textContent = a.sym;
      text.append(sym, document.createTextNode(' ' + alertLabel(a).slice(a.sym.length).trim()));
      const del = document.createElement('button'); del.className = 'a-del'; del.textContent = '×'; del.title = 'Delete alert'; del.type = 'button';
      del.addEventListener('click', () => { alerts = alerts.filter((x) => x.id !== a.id); saveAlerts(alerts); renderAlerts(); });
      row.append(text, del); list.appendChild(row);
    }
    history.innerHTML = '';
    if (!alertHistory.length) {
      history.innerHTML = '<p class="hint">No triggered alerts yet.</p>';
    } else {
      for (const h of alertHistory.slice().reverse()) {
        const row = document.createElement('div'); row.className = 'alert-history-row';
        const left = document.createElement('span');
        left.textContent = `${h.label || alertLabel(h)}${h.detail ? ' → ' + h.detail : h.triggerPrice != null ? ' → ' + AM.fmtPrice(h.triggerPrice) : ''}`;
        const time = document.createElement('span'); time.className = 'history-time';
        time.textContent = new Date(h.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
        row.append(left, time); history.appendChild(row);
      }
    }
    list.hidden = alertTab !== 'active';
    history.hidden = alertTab !== 'history';
    $('#alerts-history-clear').hidden = alertTab !== 'history' || !alertHistory.length;
    document.querySelectorAll('[data-alert-tab]').forEach((b) => b.classList.toggle('on', b.dataset.alertTab === alertTab));
  }
  function checkAlerts(sym, price) {
    if (!alerts.length) return;
    const mine = alerts.filter((a) => a.sym === sym);
    if (!mine.length) return;
    const now = Date.now();
    let changed = false;
    const ctxCache = new Map();
    function getCtx(tf) {
      const key = tf || '';
      if (ctxCache.has(key)) return ctxCache.get(key);
      const p = panes.find((x) => x.symbol === sym && (!tf || x.tf === tf) && x.candles?.length > 2)
        || panes.find((x) => x.symbol === sym && x.candles?.length > 2) || null;
      const c = p ? { p, cl: p.candles.map((x) => x.c) } : null;
      ctxCache.set(key, c); return c;
    }
    function ind(c, key) {
      if (c[key] == null) {
        const I = AM.indicators;
        if (key === 'rsi') c[key] = I.rsi(c.cl, 14);
        else if (key === 'ema20') c[key] = I.ema(c.cl, 20);
        else if (key === 'ema50') c[key] = I.ema(c.cl, 50);
        else if (key === 'sma200') c[key] = I.sma(c.cl, 200);
      }
      return c[key];
    }
    for (const a of mine) {
      const type = a.type || 'price';
      let hit = false, detail = '';
      if (type === 'price') {
        if (price == null) continue;
        hit = a.dir === 'above' ? price >= a.price : price <= a.price;
        if (hit) detail = `now ${AM.fmtPrice(price)}`;
      } else if (type === 'pct') {
        if (price == null) continue;
        const prev = watchlist.prices.get(sym)?.prevClose ?? panes.find((x) => x.symbol === sym)?.info?.prevClose;
        if (!prev) continue;
        const chg = (price - prev) / prev * 100;
        hit = a.dir === 'below' ? chg <= a.value : chg >= a.value;
        if (hit) detail = `now ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`;
      } else {
        const c = getCtx(a.tf); if (!c) continue;
        const i = c.cl.length - 1, j = i - 1;
        const ok = (arr, k) => Array.isArray(arr) && Number.isFinite(arr[k]);
        if (type === 'rsi_above' || type === 'rsi_below') {
          const r = ind(c, 'rsi');
          if (!ok(r, i) || !ok(r, j)) continue;
          hit = type === 'rsi_above' ? (r[j] < a.value && r[i] >= a.value) : (r[j] > a.value && r[i] <= a.value);
          if (hit) detail = `RSI now ${r[i].toFixed(1)}`;
        } else if (type === 'ema_bull' || type === 'ema_bear') {
          const f = ind(c, 'ema20'), s = ind(c, 'ema50');
          if (!ok(f, i) || !ok(s, i) || !ok(f, j) || !ok(s, j)) continue;
          hit = type === 'ema_bull' ? (f[j] <= s[j] && f[i] > s[i]) : (f[j] >= s[j] && f[i] < s[i]);
          if (hit) detail = `EMA20 ${AM.fmtPrice(f[i])} vs EMA50 ${AM.fmtPrice(s[i])}`;
        } else if (type === 'price_above_ema' || type === 'price_below_ema') {
          const e = ind(c, 'ema20');
          if (!ok(e, i) || !ok(e, j)) continue;
          hit = type === 'price_above_ema' ? (c.cl[j] <= e[j] && c.cl[i] > e[i]) : (c.cl[j] >= e[j] && c.cl[i] < e[i]);
          if (hit) detail = `price ${AM.fmtPrice(c.cl[i])} vs EMA20 ${AM.fmtPrice(e[i])}`;
        } else if (type === 'price_above_sma200' || type === 'price_below_sma200') {
          const s = ind(c, 'sma200');
          if (!ok(s, i) || !ok(s, j)) continue;
          hit = type === 'price_above_sma200' ? (c.cl[j] <= s[j] && c.cl[i] > s[i]) : (c.cl[j] >= s[j] && c.cl[i] < s[i]);
          if (hit) detail = `price ${AM.fmtPrice(c.cl[i])} vs SMA200 ${AM.fmtPrice(s[i])}`;
        }
      }
      if (!hit) continue;
      /* One-shot alert: ring once, then remove from active alerts (moved to history). */
      alerts = alerts.filter((x) => x.id !== a.id); changed = true;
      const label = alertLabel(a);
      const msg = `🔔 ${label} — ${detail}`;
      alertHistory.push({ id: now + Math.random(), sym: a.sym, type, label, price: a.price ?? a.value, triggerPrice: price ?? null, dir: a.dir || null, detail, at: now });
      saveAlertHistory(alertHistory);
      playAlertBuzzer();
      showToast(msg);
      try { if (Notification.permission === 'granted') new Notification('MarketViewer alert', { body: msg }); } catch { /* ignore */ }
    }
    if (changed) { saveAlerts(alerts); renderAlerts(); }
  }

  /* ---------------- Pine editor (PineTS) ---------------- */
  const PINE_KEY = 'am-fast-pine-v1';
  function loadPineScriptsLS() { try { return JSON.parse(localStorage.getItem(PINE_KEY)) || []; } catch { return []; } }
  function savePineScripts() { try { localStorage.setItem(PINE_KEY, JSON.stringify(state.pineScripts)); } catch { /* ignore */ } }
  function pineStatus(msg, isErr) {
    const el = $('#pine-status'); if (!el) return;
    el.textContent = msg;
    el.className = 'pine-status' + (isErr ? ' err' : ' ok');
  }
  function pineScale(seriesList) {
    for (const s of seriesList) for (const v of s.values) if (Number.isFinite(v) && (v < -0.5 || v > 100.5)) return 'auto';
    return '0-100';
  }
  function queuePineRun(p, sc, eff, key) {
    if (state.pinePending.has(key)) return;
    state.pinePending.add(key);
    AM.Pine.run(sc.code, eff)
      .then((out) => {
        state.pinePending.delete(key);
        state.pineCache.set(key, out);
        if (panes.includes(p)) { p.version++; recomputePane(p); }
      })
      .catch((err) => {
        state.pinePending.delete(key);
        state.pineCache.set(key, { title: sc.title, overlay: true, series: [] });   // don't loop on broken scripts
        pineStatus(`Error running "${sc.title}": ${(err && err.message) || err}`, true);
      });
  }
  function renderPineChips() {
    const host = $('#pine-chips'); if (!host) return;
    host.innerHTML = '';
    if (!state.pineScripts.length) {
      pineStatus('No Pine scripts loaded. Paste Pine code above and press Run / Add.', false);
    } else {
      pineStatus(`${state.pineScripts.length} Pine script${state.pineScripts.length === 1 ? '' : 's'} loaded. Click a chip to edit or × to remove.`, false);
    }
    for (const sc of state.pineScripts) {
      const chip = document.createElement('span');
      chip.className = 'pine-chip'; chip.title = 'Load this script into the editor';
      const label = document.createElement('span'); label.textContent = '⌨ ' + sc.title;
      label.addEventListener('click', () => { $('#pine-code').value = sc.code; });
      const del = document.createElement('button'); del.textContent = '×'; del.title = 'Remove script'; del.type = 'button';
      del.addEventListener('click', () => {
        state.pineScripts = state.pineScripts.filter((x) => x.id !== sc.id);
        for (const k of [...state.pineCache.keys()]) if (k.startsWith(sc.id + '|')) state.pineCache.delete(k);
        savePineScripts(); renderPineChips();
        panes.forEach((q) => { q.hiddenInd.delete('pine:' + sc.id); q.version++; });
        recomputeAll();
      });
      chip.append(label, del);
      host.appendChild(chip);
    }
  }
  async function runPineFromEditor() {
    const code = $('#pine-code').value.trim();
    if (!code) { pineStatus('Paste some Pine code first.', true); return; }
    const p = activePane(); if (!p?.candles.length) { pineStatus('Chart has no candles yet — wait for load.', true); return; }
    const btn = $('#pine-run'); btn.disabled = true;
    pineStatus('Running via PineTS…');
    try {
      const eff = effCandlesFor(p);
      const out = await AM.Pine.run(code, eff);
      if (!out.series.length) {
        pineStatus(`"${out.title}" ran but produced no plots — check your plot() calls (and that it's an indicator(), not strategy()). Nothing was added.`, true);
        return;
      }
      let sc = state.pineScripts.find((s) => s.code === code);
      if (!sc) {
        sc = { id: 'p' + Date.now(), title: out.title || AM.Pine.parseTitle(code), code };
        state.pineScripts.push(sc); savePineScripts();
      }
      const key = sc.id + '|' + p.symbol + '|' + p.tf + '|' + eff.length + '|' + (eff[eff.length - 1]?.t || 0);
      state.pineCache.set(key, out);
      renderPineChips();
      // Pine scripts are shared: the chart(s) running indicators show the new script.
      (sync.indicators ? panes : [p]).forEach((q) => { q.pineOn = true; });
      panes.forEach((q) => { q.version++; });
      recomputeAll();
      pineStatus(`✓ "${out.title}" — ${out.series.length} plot(s) ${out.overlay ? 'on the price pane' : 'in their own sub-pane'}${out.drawingObjects ? ` · note: script also draws ${out.drawingObjects} label/line/box object(s) (not rendered yet)` : ''}. Saved — it re-runs automatically on symbol/timeframe changes.`, false);
    } catch (err) {
      pineStatus('Error: ' + ((err && err.message) || err), true);
    } finally { btn.disabled = false; }
  }
  state.pineScripts = loadPineScriptsLS();
  renderPineChips();

  /* ---------------- computation ---------------- */
  function effCandlesFor(p) {
    if (p === activePane() && state.replay.on) return p.candles.slice(0, Math.max(1, state.replay.idx));
    return p.candles;
  }
  /* Copy one pane's indicator setup onto another (used by "Indicators" sync). */
  function copyIndState(src, dst) {
    dst.enabled = { ...src.enabled };
    dst.pineOn = src.pineOn;
    dst.hiddenInd = new Set(src.hiddenInd);
    dst.version++;
  }
  /* Built-in + Pine indicator edits target the active chart only, or every
     chart when "Indicators" sync is on. */
  function indTargets() {
    const a = activePane();
    if (sync.indicators) return panes.slice();
    return a ? [a] : [];
  }
  /* state.enabled / state.hiddenInd / state.pineEnabled are aliases of the
     active pane's objects. Refresh them plus the indicator checkboxes. */
  function refreshActiveIndAliases() {
    const p = activePane(); if (!p) return;
    state.enabled = p.enabled; state.hiddenInd = p.hiddenInd; state.pineEnabled = p.pineOn;
    document.querySelectorAll('[data-ind]').forEach((cb) => { cb.checked = !!p.enabled[cb.dataset.ind]; });
  }
  function recomputePane(p) {
    if (!p?.chart) return;
    const eff = effCandlesFor(p);
    const en = p.enabled || {};
    const H = p.hiddenInd || new Set();
    const series = AM.computeAll(eff, en, p.version, state.indPrefs);
    series.indPrefs = state.indPrefs;
    { // indicator-legend eye toggles: hidden series are dropped before sub-pane selection
      if (H.has('ema')) { delete series.emaFast; delete series.emaSlow; }
      if (H.has('vwap')) delete series.vwap;
      if (H.has('st')) delete series.supertrend;
      if (H.has('bb')) delete series.bb;
      if (H.has('ich')) delete series.ichimoku;
      if (H.has('piv')) delete series.pivots;
      if (H.has('rsi')) delete series.rsi;
      if (H.has('stoch')) delete series.stoch;
      if (H.has('adx')) delete series.adx;
      if (H.has('macd')) delete series.macd;
      if (H.has('sma200')) delete series.sma200;
      if (H.has('psar')) delete series.psar;
      if (H.has('atr')) delete series.atr;
      if (H.has('obv')) delete series.obv;
      if (H.has('cci')) delete series.cci;
    }
    series.panes = [];
    const ip = state.indPrefs;
    if (en.rsi && series.rsi) series.panes.push({ label: 'RSI', lines: [ip.rsi?.oversold ?? 30, ip.rsi?.overbought ?? 70], scale: '0-100', plots: [{ data: series.rsi, color: ip.rsi?.color || '#ab47bc' }] });
    if (en.stoch && series.stoch) series.panes.push({ label: 'Stochastic', lines: [20, 80], scale: '0-100', plots: [{ data: series.stoch.k, color: ip.stoch?.kColor || '#4fc3f7' }, { data: series.stoch.d, color: ip.stoch?.dColor || '#ff8a65' }] });
    if (en.adx && series.adx) series.panes.push({ label: 'ADX', lines: [25], scale: '0-100', plots: [{ data: series.adx, color: ip.adx?.color || '#26a69a' }] });
    if (en.atr && series.atr) series.panes.push({ label: 'ATR', lines: [], plots: [{ data: series.atr, color: ip.atr?.color || '#ffb74d' }] });
    if (en.obv && series.obv) series.panes.push({ label: 'OBV', lines: [], plots: [{ data: series.obv, color: ip.obv?.color || '#4fc3f7' }] });
    if (en.cci && series.cci) series.panes.push({ label: 'CCI', lines: [ip.cci?.overbought ?? 100, ip.cci?.oversold ?? -100], plots: [{ data: series.cci, color: ip.cci?.color || '#26a69a' }] });
    // Pine scripts: overlay plots on the price pane, the rest get their own sub-pane
    series.pineOverlay = [];
    for (const sc of (p.pineOn ? state.pineScripts : [])) {
      if (H.has('pine:' + sc.id)) continue;
      const key = sc.id + '|' + p.symbol + '|' + p.tf + '|' + eff.length + '|' + (eff[eff.length - 1]?.t || 0);
      const hit = state.pineCache.get(key);
      if (!hit) { queuePineRun(p, sc, eff, key); continue; }
      if (hit.overlay) {
        for (const s of hit.series) series.pineOverlay.push({ data: s.values, color: s.color || '#4fc3f7', width: s.width, label: s.name });
      } else if (hit.series.length) {
        series.panes.push({ label: hit.title || sc.title, lines: [], scale: pineScale(hit.series), plots: hit.series.map((s) => ({ data: s.values, color: s.color || '#4fc3f7', style: s.style, width: s.width })) });
      }
    }
    series.ticks = state.ticks[p.symbol] || [];
    if (p === activePane()) {
      state.lastSeries = series;
      renderIndLegend();
    }
    p.chart.setData(eff, series);
  }
  function recomputeAll() { panes.forEach(recomputePane); }

  /* ---------------- render loop ---------------- */
  let frames = 0, draws = 0, fpsAt = performance.now(), drawMs = 0;
  function loop() {
    requestAnimationFrame(loop);
    frames++;
    for (const p of panes) if (p.chart?.dirty) { drawMs = p.chart.draw(); draws++; }
    if (aiChart && aiChart.dirty && !$('#ai-scan-modal')?.hidden) { drawMs = aiChart.draw(); draws++; }
    const now = performance.now();
    if (now - fpsAt > 500) {
      const fps = Math.round(frames * 1000 / (now - fpsAt));
      const bars = panes.reduce((a, p) => a + p.candles.length, 0);
      if (CFG.showPerfHud) hud.textContent = `${fps} fps · draw ${drawMs.toFixed(1)}ms · ${draws} draws/0.5s · ${bars} bars`;
      frames = 0; draws = 0; fpsAt = now;
    }
  }
  requestAnimationFrame(loop);

  /* ---------------- pane construction ---------------- */
  const PANE_DEFAULTS = [
    'RELIANCE', 'NIFTY', 'BANKNIFTY', 'SENSEX',
    'TCS', 'INFY', 'HDFCBANK', 'SBIN',
    'ITC', 'ADANIENT', 'ICICIBANK', 'AXISBANK',
  ];
  function createPane(idx, symbol, init) {
    const el = document.createElement('div');
    el.className = 'pane' + (idx === state.activeIdx ? ' active' : '');
    el.innerHTML = `<canvas class="chart-canvas" aria-label="Price chart"></canvas><div class="pane-legend"></div>`;
    const p = {
      idx, el, canvas: el.querySelector('canvas'), legendEl: el.querySelector('.pane-legend'),
      symbol: symbol.toUpperCase(),
      tf: init?.tf || state.tf,
      enabled: { ...(init?.enabled || state.enabled) },
      pineOn: init?.pineOn != null ? !!init.pineOn : state.pineEnabled,
      hiddenInd: new Set(init?.hiddenInd || state.hiddenInd || []),
      candles: [], version: 0, seq: 0, aborter: null, info: null, chart: null,
    };
    p.chart = new AM.FastChart(p.canvas, {
      onHover: (c, hidx) => {
        paintPaneLegend(p, c);
        if (p === activePane()) paintLegend(c || effCandlesFor(p).slice(-1)[0], hidx);
        // Crosshair follows the mouse across charts only when Crosshair sync is on.
        if (sync.crosshair) for (const q of panes) if (q !== p && q.chart) q.chart.setHoverAt(c ? c.t : null);
      },
      onViewChange: (src) => broadcastTimeRange(src),
      isActive: () => p === activePane() && !$('#ai-scan-modal')?.hidden,
      onDrawingChange: (arr) => applyDrawings(p.symbol, arr, p),
      onDrawingDrag: (arr) => broadcastDrawings(p.symbol, arr, p),
      onDrawingComplete: (d) => {
        if (p === activePane()) showDrawingEditor(p, d);
        if (p === activePane() && !state.keepDrawing) setTool('');
      },
      onDrawingSelect: (d) => showDrawingEditor(p, d),
      onContextMenu: (e, info) => showChartCtxMenu(p, e, info),
      onResize: (v) => { Object.assign(savedSize, v); saveChartSize(); },
      onTextRequest: (anchor) => {
        // Inline input instead of prompt() — prompt() is suppressed in many webviews.
        const wrap = $('#chart-wrap'); const ch = p.chart;
         let px = { x: 10, y: 10 };
         try {
           if (ch._yFn) {
             const local = ch._anchorPx(anchor, ch.visible().start, ch._yFn);
             const wr = wrap.getBoundingClientRect(), pr = p.el.getBoundingClientRect();
             px = { x: pr.left - wr.left + local.x, y: pr.top - wr.top + local.y };
           }
         } catch { /* fallback */ }
        const inp = document.createElement('input');
        inp.className = 'text-input'; inp.placeholder = 'Annotation… (Enter ↵)';
        inp.style.left = Math.max(4, Math.min(px.x, wrap.clientWidth - 190)) + 'px';
        inp.style.top = Math.max(4, px.y - 24) + 'px';
        wrap.appendChild(inp); inp.focus();
        let done = false;
        const finish = (save) => {
          if (done) return; done = true;
          const txt = save ? inp.value.trim() : ''; inp.remove();
           if (txt) {
             const drawing = { kind: 'text', a: { ...anchor }, text: txt };
             p.chart.addDrawing(drawing);
             showDrawingEditor(p, drawing);
           }
          if (p === activePane() && !state.keepDrawing) setTool('');
        };
        const commit = () => finish(true);
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape') finish(false);
          e.stopPropagation();
        });
        inp.addEventListener('pointerdown', (e) => e.stopPropagation());
        inp.addEventListener('blur', () => {
          // An empty blur (e.g. focus moving on mouse release) just drops the
          // input and keeps the text tool active so the user can click again.
          if (inp.value.trim()) commit();
          else if (!done) { done = true; inp.remove(); }
        });
      },
    });
    p.chart.type = $('#chart-type')?.value || 'candles';
    p.chart.logScale = $('#log-scale')?.checked || false;
    if (savedSize.subFrac != null) p.chart.subFrac = savedSize.subFrac;
    if (savedSize.axisW) p.chart.axisW = savedSize.axisW;
    p.chart.theme = state.chartTheme;
    p.chart.accent = state.accent;
    p.chart.customColors = state.customColors;
    if (savedSize.showGrid === false) p.chart.showGrid = false;
    if (savedSize.showLastLine === false) p.chart.showLastLine = false;
    if (savedSize.showVolume === false) p.chart.showVolume = false;
    if (savedSize.scaleMode) { p.chart.scaleMode = savedSize.scaleMode; p.chart.logScale = savedSize.scaleMode === 'log'; }
    p.chart.tz = savedSize.tz || 'Asia/Kolkata';
    el.addEventListener('pointerdown', () => { if (state.activeIdx !== idx) setActivePane(idx); });
    return p;
  }
  function syncTfUi() {
    const tf = activePane()?.tf || state.tf;
    const label = document.getElementById('tf-label');
    if (label) label.textContent = tf;
    document.querySelectorAll('#tf-group [data-tf]').forEach((x) => {
      const on = x.dataset.tf === tf;
      x.classList.toggle('on', on);
      x.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  function setActivePane(idx) {
    state.activeIdx = idx;
    panes.forEach((p, i) => p.el.classList.toggle('active', i === idx));
    const p = activePane(); if (!p) return;
    // The global state objects are aliases of whichever chart is active.
    state.enabled = p.enabled; state.hiddenInd = p.hiddenInd; state.pineEnabled = p.pineOn; state.tf = p.tf;
    p.chart.drawingMode = currentTool;   // tools follow the active pane
    $('#symbol-input').value = p.symbol;
    syncTfUi();
    refreshActiveIndAliases();
    indLegendSig = '';
    document.title = `${p.symbol} ${p.tf} · MarketViewer`;
    paintLegend(effCandlesFor(p).slice(-1)[0]);
    paintPaneLegend(p, effCandlesFor(p).slice(-1)[0]);
    paintBadge();
    paintWlDetail(p.symbol);
    loadIsmDetail(p.symbol);
    loadNews(p.symbol);
    recomputePane(p);
  }
  /* Pane split weights (persisted) + drag splitters */
  let splitW = { c2: [0.5, 0.5], r4: [0.5, 0.5], c4a: [0.5, 0.5], c4b: [0.5, 0.5] };
  try { Object.assign(splitW, JSON.parse(localStorage.getItem(LS.splits)) || {}); } catch { /* defaults */ }
  function saveSplits() { try { localStorage.setItem(LS.splits, JSON.stringify(splitW)); } catch { /* ignore */ } }
  function flexW(el, w) { if (el) el.style.flex = `${Math.max(0.001, w)} 1 0`; }
  function makeSplitter(kind, containerEl, apply) {
    const d = document.createElement('div');
    d.className = kind === 'v' ? 'splitter-v' : 'splitter-h';
    d.title = 'Drag to resize'; d.setAttribute('role', 'separator');
    d.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { d.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      const move = (ev) => {
        const r = containerEl.getBoundingClientRect();
        const ratio = kind === 'v' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
        apply(Math.min(0.88, Math.max(0.12, ratio)));
      };
      const up = () => { d.removeEventListener('pointermove', move); d.removeEventListener('pointerup', up); saveSplits(); };
      d.addEventListener('pointermove', move);
      d.addEventListener('pointerup', up);
    });
    return d;
  }
  /* ---- layout catalog (TradingView-style chart arrangements) ----
     Each layout is a CSS grid (cols × rows) tiled by pane cells
     [col, row, colSpan, rowSpan] (1-based). Rows in the layouts panel are grouped
     by pane count: 1–10, 12, 14, 16 (same counts as TradingView's panel). */
  const layoutDef = (id, cols, rows, cells) => ({ id, cols, rows, cells });
  const LAYOUT_CATALOG = (() => {
    const cat = {};
    const add = (n, lay) => { (cat[n] ||= []).push(lay); };
    const grid = (c, r) => {
      const cells = [];
      for (let rr = 1; rr <= r; rr++) for (let cc = 1; cc <= c; cc++) cells.push([cc, rr, 1, 1]);
      return cells;
    };
    const colsN = (n) => grid(n, 1);
    const rowsN = (n) => grid(1, n);
    const tallRight = (n) => [[1, 1, 1, n], ...Array.from({ length: n - 1 }, (_, i) => [2, i + 1, 1, 1])];
    const tallLeft = (n) => [...Array.from({ length: n - 1 }, (_, i) => [1, i + 1, 1, 1]), [2, 1, 1, n]];
    add(1, layoutDef('1', 1, 1, grid(1, 1)));
    add(2, layoutDef('2-cols', 2, 1, grid(2, 1)));
    add(2, layoutDef('2-rows', 1, 2, grid(1, 2)));
    add(3, layoutDef('3-cols', 3, 1, grid(3, 1)));
    add(3, layoutDef('3-rows', 1, 3, grid(1, 3)));
    add(3, layoutDef('3-left-tall', 2, 2, tallRight(2)));
    add(3, layoutDef('3-right-tall', 2, 2, tallLeft(2)));
    add(3, layoutDef('3-top-wide', 2, 2, [[1, 1, 2, 1], [1, 2, 1, 1], [2, 2, 1, 1]]));
    add(3, layoutDef('3-bottom-wide', 2, 2, [[1, 1, 1, 1], [2, 1, 1, 1], [1, 2, 2, 1]]));
    add(4, layoutDef('4-grid', 2, 2, grid(2, 2)));
    add(4, layoutDef('4-rows', 1, 4, rowsN(4)));
    add(4, layoutDef('4-cols', 4, 1, colsN(4)));
    add(4, layoutDef('4-left-tall', 2, 4, tallRight(4)));
    add(4, layoutDef('4-right-tall', 2, 4, tallLeft(4)));
    add(4, layoutDef('4-top-wide', 3, 2, [[1, 1, 3, 1], [1, 2, 1, 1], [2, 2, 1, 1], [3, 2, 1, 1]]));
    add(4, layoutDef('4-bottom-wide', 3, 2, [[1, 1, 1, 1], [2, 1, 1, 1], [3, 1, 1, 1], [1, 2, 3, 1]]));
    add(4, layoutDef('4-two-tall-right-split', 3, 2, [[1, 1, 1, 2], [2, 1, 1, 2], [3, 1, 1, 1], [3, 2, 1, 1]]));
    add(4, layoutDef('4-left-split-two-tall', 3, 2, [[1, 1, 1, 1], [1, 2, 1, 1], [2, 1, 1, 2], [3, 1, 1, 2]]));
    add(4, layoutDef('4-top2-bottom2rows', 2, 3, [[1, 1, 1, 1], [2, 1, 1, 1], [1, 2, 2, 1], [1, 3, 2, 1]]));
    add(5, layoutDef('5-top-wide-bottom4', 4, 2, [[1, 1, 4, 1], [1, 2, 1, 1], [2, 2, 1, 1], [3, 2, 1, 1], [4, 2, 1, 1]]));
    add(5, layoutDef('5-cols', 5, 1, colsN(5)));
    add(5, layoutDef('5-rows', 1, 5, rowsN(5)));
    add(5, layoutDef('5-left-tall', 2, 5, tallRight(5)));
    add(5, layoutDef('5-right-tall', 2, 5, tallLeft(5)));
    add(5, layoutDef('5-top2-bottom3', 6, 2, [[1, 1, 3, 1], [4, 1, 3, 1], [1, 2, 2, 1], [3, 2, 2, 1], [5, 2, 2, 1]]));
    add(5, layoutDef('5-top3-bottom2', 6, 2, [[1, 1, 2, 1], [3, 1, 2, 1], [5, 1, 2, 1], [1, 2, 3, 1], [4, 2, 3, 1]]));
    add(5, layoutDef('5-top4-bottom-wide', 4, 2, [[1, 1, 1, 1], [2, 1, 1, 1], [3, 1, 1, 1], [4, 1, 1, 1], [1, 2, 4, 1]]));
    add(5, layoutDef('5-two-tall-right3', 3, 3, [[1, 1, 1, 3], [2, 1, 1, 3], [3, 1, 1, 1], [3, 2, 1, 1], [3, 3, 1, 1]]));
    add(5, layoutDef('5-left3-two-tall', 3, 3, [[1, 1, 1, 1], [1, 2, 1, 1], [1, 3, 1, 1], [2, 1, 1, 3], [3, 1, 1, 3]]));
    add(6, layoutDef('6-grid-3x2', 3, 2, grid(3, 2)));
    add(6, layoutDef('6-cols', 6, 1, colsN(6)));
    add(6, layoutDef('6-rows', 1, 6, rowsN(6)));
    add(6, layoutDef('6-grid-2x3', 2, 3, grid(2, 3)));
    add(6, layoutDef('6-top2-bottom4', 4, 2, [[1, 1, 2, 1], [3, 1, 2, 1], [1, 2, 1, 1], [2, 2, 1, 1], [3, 2, 1, 1], [4, 2, 1, 1]]));
    add(6, layoutDef('6-top4-bottom2', 4, 2, [[1, 1, 1, 1], [2, 1, 1, 1], [3, 1, 1, 1], [4, 1, 1, 1], [1, 2, 2, 1], [3, 2, 2, 1]]));
    add(7, layoutDef('7-top3-bottom4', 6, 3, [[1, 1, 2, 1], [3, 1, 2, 1], [5, 1, 2, 1], [1, 2, 3, 1], [4, 2, 3, 1], [1, 3, 3, 1], [4, 3, 3, 1]]));
    add(7, layoutDef('7-cols', 7, 1, colsN(7)));
    add(7, layoutDef('7-left-tall', 2, 7, tallRight(7)));
    add(8, layoutDef('8-grid-4x2', 4, 2, grid(4, 2)));
    add(8, layoutDef('8-grid-2x4', 2, 4, grid(2, 4)));
    add(8, layoutDef('8-cols', 8, 1, colsN(8)));
    add(8, layoutDef('8-rows', 1, 8, rowsN(8)));
    add(9, layoutDef('9-grid', 3, 3, grid(3, 3)));
    add(9, layoutDef('9-top4-split', 4, 4, [
      [1, 1, 1, 1], [2, 1, 1, 1], [3, 1, 1, 1], [4, 1, 1, 1],
      [1, 2, 2, 1], [1, 3, 2, 2], [3, 2, 2, 1], [3, 3, 2, 1], [3, 4, 2, 1],
    ]));
    add(9, layoutDef('9-cols', 9, 1, colsN(9)));
    add(9, layoutDef('9-rows', 1, 9, rowsN(9)));
    add(10, layoutDef('10-grid-5x2', 5, 2, grid(5, 2)));
    add(10, layoutDef('10-cols', 10, 1, colsN(10)));
    add(10, layoutDef('10-rows', 1, 10, rowsN(10)));
    add(12, layoutDef('12-grid-6x2', 6, 2, grid(6, 2)));
    add(12, layoutDef('12-grid-3x4', 3, 4, grid(3, 4)));
    add(12, layoutDef('12-cols', 12, 1, colsN(12)));
    add(14, layoutDef('14-grid-2x7', 2, 7, grid(2, 7)));
    add(16, layoutDef('16-grid-8x2', 8, 2, grid(8, 2)));
    add(16, layoutDef('16-grid-4x4', 4, 4, grid(4, 4)));
    return cat;
  })();
  const LAYOUT_BY_ID = new Map();
  for (const arr of Object.values(LAYOUT_CATALOG)) for (const lay of arr) LAYOUT_BY_ID.set(lay.id, lay);
  let currentLayoutId = '1';

  /* opts.fresh: ignore existing panes (named-layout load builds from scratch).
     opts.deferLoad: caller loads each pane itself.
     opts.layoutId: exact arrangement from LAYOUT_CATALOG (defaults to the first
     layout for the requested pane count).
     Otherwise existing indices keep their symbol/timeframe/indicators, new
     panes inherit the active chart (same symbol when Symbol sync is on). */
  function setLayout(n, opts = {}) {
    const host = $('#panes');
    const keep = opts.fresh ? [] : panes.map((p) => ({
      symbol: p.symbol, tf: p.tf, enabled: { ...p.enabled }, pineOn: p.pineOn, hiddenInd: new Set(p.hiddenInd),
    }));
    const seedPane = opts.fresh ? null : (activePane() || panes[panes.length - 1] || null);
    const seed = seedPane ? {
      symbol: seedPane.symbol, tf: seedPane.tf,
      enabled: { ...seedPane.enabled }, pineOn: seedPane.pineOn, hiddenInd: new Set(seedPane.hiddenInd),
    } : {
      symbol: null, tf: state.tf,
      enabled: { ...state.enabled }, pineOn: state.pineEnabled, hiddenInd: new Set(state.hiddenInd),
    };
    n = Math.min(16, Math.max(1, Number(n) || 1));
    let lay = opts.layoutId ? LAYOUT_BY_ID.get(opts.layoutId) : null;
    if (!lay) lay = LAYOUT_CATALOG[n]?.[0];
    if (!lay) { n = 1; lay = LAYOUT_CATALOG[1][0]; }
    n = Math.min(16, lay.cells.length);
    currentLayoutId = lay.id;
    state.activeIdx = Math.min(state.activeIdx, n - 1);
    host.className = 'panes layout-' + n;
    host.dataset.layoutId = lay.id;
    host.style.gridTemplateColumns = `repeat(${lay.cols}, minmax(0, 1fr))`;
    host.style.gridTemplateRows = `repeat(${lay.rows}, minmax(0, 1fr))`;
    host.innerHTML = '';
    panes = [];
    const mk = (i) => {
      const k = keep[i];
      const fallbackSym = PANE_DEFAULTS[i] || CFG.popularSymbols?.[i] || 'TCS';
      const symbol = k?.symbol || (sync.symbol && seed.symbol ? seed.symbol : fallbackSym);
      const init = k || { tf: seed.tf, enabled: seed.enabled, pineOn: seed.pineOn, hiddenInd: seed.hiddenInd };
      const p = createPane(i, symbol, init);
      const cell = lay.cells[i] || [1, 1, 1, 1];
      p.el.style.gridColumn = `${cell[0]} / span ${cell[2]}`;
      p.el.style.gridRow = `${cell[1]} / span ${cell[3]}`;
      host.appendChild(p.el); panes[i] = p; return p;
    };
    for (let i = 0; i < n; i++) mk(i);
    const count = $('#layout-count'); if (count) count.value = String(n);
    renderLayoutsGrid();
    // Avoid firing a dozen provider requests in the same event loop when a
    // large layout is selected; that caused intermittent empty/error panes
    // with Yahoo/ISM rate limits.
    if (!opts.deferLoad) panes.forEach((p, i) => setTimeout(() => {
      if (panes.includes(p)) loadPane(p, p.symbol, p.tf);
    }, i * 90));
    setActivePane(state.activeIdx);
    paintSyncUi();
  }
  function loadAllPanes() {
    panes.forEach((p, i) => setTimeout(() => {
      if (panes.includes(p)) loadPane(p, p.symbol, p.tf);
    }, i * 90));
  }

  /* ---------------- data loading ---------------- */
  async function loadPane(p, symbol, tf, opts = {}) {
    symbol = (AM.parseSymbols(String(symbol))[0] || String(symbol)).toUpperCase();
    const symbolChanged = p._loadedSymbol !== symbol;
    const forceReset = !!opts.resetData;
    p.symbol = symbol; p.tf = tf;
    p.loading = true;   // until THIS symbol's candles land, p.candles still holds the previous symbol's bars (see applyQuoteToPanes)
    const mySeq = ++p.seq;
    if (p.aborter) p.aborter.abort();
    p.aborter = new AbortController();
    // Never leave the previous symbol's candles or drawings visible while a
    // new symbol is loading. Restore only this symbol's persistent drawings
    // immediately, then loadPane verifies them again after candles land.
    if (symbolChanged || forceReset) {
      p.candles = [];
      p.info = null;
      p.chart.setData([], {});
      p.chart.setEvents?.(null);
      p.chart.setDrawings(cloneDrawings(drawStore[symbol] || []));
      p.chart.offset = 0;
      p.chart.hoverIdx = -1;
      p.version++;
      p._loadedSymbol = symbol;
    }
    const isActive = p === activePane();
    if (isActive) { state.tf = p.tf; syncTfUi(); }
    if (isActive) { loadingEl.hidden = false; badge.textContent = 'loading…'; badge.classList.remove('demo'); const errEl = $('#data-error'); if (errEl) errEl.hidden = true; }
    document.querySelectorAll('.wl-row').forEach((r) => r.classList.toggle('active', r.dataset.sym === p.symbol && isActive));
    try {
      const r = await AM.getCandles(p.symbol, tf, p.aborter.signal);
      if (mySeq !== p.seq) return;
      p.candles = r.candles;
      p.loading = false;
      p.chart.setEvents?.(r.events || null);   // dividend/split marker circles
      // Long intervals commonly contain far fewer candles than intraday
      // charts. Fit them into the available plot instead of inheriting a
      // zoomed-in 1m/5m spacing from the previous symbol or timeframe.
      if (['4H', '1W', '1M', '3M', '6M', '12M'].includes(tf)) {
        const plotW = p.chart.plotW();
        p.chart.spacing = Math.max(1, Math.min(18, (plotW / Math.max(1, p.candles.length)) * 0.86));
      } else {
        // Do not carry a zoomed-out long-timeframe spacing into intraday data.
        p.chart.spacing = 9;
      }
      if (p._fitOnLoad) { p._fitOnLoad = false; p.chart.fitAll(); }
      p.version++;
      p.info = { source: r.source, asOf: r.asOf || r.candles[r.candles.length - 1].t, price: r.price || r.candles[r.candles.length - 1].c, prevClose: r.prevClose };
      p.chart.offset = 0; p.chart.hoverIdx = -1;
      if (savedSize.autoScale !== false) p.chart.manualScale = null;
      loadDrawingsForPane(p);
      if (isActive) {
        exitReplay();
        recomputePane(p);
        paintLegend(p.candles[p.candles.length - 1]);
        paintBadge();
        paintWlDetail(p.symbol);
        loadIsmDetail(p.symbol);
        loadNews(p.symbol);
        if (state.toolsPanelMode) renderToolsPanel();
        $('#symbol-input').value = p.symbol;
        document.title = `${p.symbol} ${p.tf} · MarketViewer`;
      } else recomputePane(p);
      if (isActive) { const err = $('#data-error'); if (err) err.hidden = true; }
      paintPaneLegend(p, p.candles[p.candles.length - 1]);
      watchlist.setPrice(p.symbol, p.info.price, r.prevClose, true);
      checkAlerts(p.symbol, p.info.price);
    } catch (e) {
      if (mySeq !== p.seq || e.name === 'AbortError') return;
      if (isActive) {
        badge.textContent = 'data unavailable';
        badge.classList.add('demo');
        loadingEl.hidden = true;
        const err = $('#data-error'), msg = $('#data-error-msg');
        if (err) { err.hidden = false; if (msg) msg.textContent = e.message || String(e); }
        // Intraday can be genuinely unavailable (Yahoo series ended) while
        // the daily chart from NSE still works — offer it in one click.
        const dailyBtn = $('#data-error-daily');
        if (dailyBtn) dailyBtn.hidden = ['1D', '1W', '1M', '3M', '6M', '12M'].includes(tf);
        paintLegend(null);
      }
      paintPaneLegend(p, null);
    } finally {
      if (isActive && mySeq === p.seq) loadingEl.hidden = true;
    }
  }
  /* Load a symbol on the active chart. With Symbol sync ON the same symbol is
     loaded on every chart in the layout; each chart keeps its own timeframe
     unless Timeframe sync is also on. Resolves when the active chart is done. */
  async function loadSymbol(symbol, tf) {
    const p = activePane(); if (!p) return;
    symbol = (AM.parseSymbols(String(symbol))[0] || String(symbol)).toUpperCase();
    tf = tf || p.tf || state.tf;
    p.tf = tf; state.tf = tf; syncTfUi();
    const first = loadPane(p, symbol, tf);
    if (!sync.symbol || panes.length < 2) return first;
    const jobs = [first];
    let delay = 0;
    for (const q of panes) {
      if (q === p) continue;
      const qtf = sync.timeframe ? tf : q.tf;
      delay += 90;
      jobs.push(new Promise((res) => setTimeout(() => {
        if (panes.includes(q)) loadPane(q, symbol, qtf).then(res, res); else res();
      }, delay)));
    }
    return Promise.all(jobs);
  }

  /* ---------------- Sync in layout: range sync + panel ---------------- */
  let syncingRange = false;
  let syncAllSeq = 0;   // cancels a pending "All" callback if the user clicks "None"
  /* Mirror a user pan/zoom on one chart to every other chart.
     Date range ON  -> same visible window (spacing + right edge, so zoom matches).
     Time ON only   -> same right-edge bar time; each chart keeps its own zoom. */
  function broadcastTimeRange(src) {
    if (syncingRange || !src || (!sync.range && !sync.time)) return;
    const r = src.viewRange ? src.viewRange() : null; if (!r) return;
    syncingRange = true;
    try {
      for (const q of panes) if (q.chart && q.chart !== src) {
        if (sync.range) q.chart.applyTimeRange(r);
        else q.chart.applyRightEdgeTime(r);
      }
    } finally { syncingRange = false; }
  }
  function broadcastRightEdge(src) {
    if (syncingRange || !src) return;
    const r = src.viewRange ? src.viewRange() : null; if (!r) return;
    syncingRange = true;
    try {
      for (const q of panes) if (q.chart && q.chart !== src) q.chart.applyRightEdgeTime(r);
    } finally { syncingRange = false; }
  }
  function buildSyncList() {
    const host = $('#sync-list'); if (!host || host.childElementCount) return;
    for (const m of SYNC_META) {
      const row = document.createElement('label'); row.className = 'sync-row';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.dataset.syncKey = m.key;
      const text = document.createElement('span'); text.className = 'sync-text';
      const name = document.createElement('span'); name.className = 'sync-name'; name.textContent = m.label;
      const desc = document.createElement('span'); desc.className = 'sync-desc'; desc.textContent = m.desc;
      text.append(name, desc); row.append(cb, text); host.appendChild(row);
    }
  }
  function paintSyncUi() {
    buildSyncList();
    const on = SYNC_META.filter((m) => sync[m.key]);
    document.querySelectorAll('#sync-list [data-sync-key]').forEach((cb) => {
      const v = !!sync[cb.dataset.syncKey];
      cb.checked = v;
      cb.closest('.sync-row')?.classList.toggle('on', v);
    });
    document.querySelectorAll('#lay-sync-list .lay-switch[data-sync-key]').forEach((sw) => {
      const v = !!sync[sw.dataset.syncKey];
      sw.classList.toggle('on', v);
      sw.setAttribute('aria-checked', v ? 'true' : 'false');
    });
    const cnt = $('#sync-count');
    if (cnt) { cnt.textContent = String(on.length); cnt.hidden = on.length === 0; }
    const btn = $('#sync-btn');
    if (btn) {
      btn.classList.toggle('on', on.length > 0 && panes.length > 1);
      btn.setAttribute('aria-expanded', String(!$('#sync-panel')?.hidden));
    }
    const sum = $('#sync-summary'); if (sum) sum.textContent = on.length ? `${on.length} of ${SYNC_META.length} on` : 'All off';
    const note = $('#sync-layout-note');
    if (note) note.textContent = panes.length > 1 ? `${panes.length} charts in this layout` : '1 chart — add charts to sync';
  }
  /* Turning a sync ON seeds the other charts from the active chart. */
  function syncIndicatorsToAll() {
    const a = activePane(); if (!a) return;
    for (const q of panes) {
      if (q === a) continue;
      copyIndState(a, q);
      recomputePane(q);
    }
  }
  function syncTimeframeToAll(tf, cancelled) {
    const a = activePane(); if (!a) return Promise.resolve();
    const jobs = [];
    let delay = 0;
    for (const q of panes) {
      if (q === a) continue;
      q.tf = tf;
      delay += 90;
      jobs.push(new Promise((res) => setTimeout(() => {
        // Skip if another timeframe click happened while this staggered load waited.
        if (!cancelled?.() && panes.includes(q) && q.tf === tf) loadPane(q, q.symbol, q.tf).then(res, res); else res();
      }, delay)));
    }
    return Promise.all(jobs);
  }
  function syncSymbolToAll(cancelled) {
    const a = activePane(); if (!a) return Promise.resolve();
    const sym = a.symbol;
    const jobs = [];
    let delay = 0;
    for (const q of panes) {
      if (q === a) continue;
      delay += 90;
      jobs.push(new Promise((res) => setTimeout(() => {
        if (cancelled?.() || !panes.includes(q)) { res(); return; }
        // Resolve the timeframe when the load actually runs: Timeframe sync may
        // have been switched on after this Symbol-sync click was scheduled.
        const tf = sync.timeframe ? (activePane()?.tf || q.tf) : q.tf;
        loadPane(q, sym, tf).then(res, res);
      }, delay)));
    }
    return Promise.all(jobs);
  }
  /* "Sync all": load the active chart's symbol + timeframe on every other
     chart in one pass (one reload per chart instead of symbol then timeframe). */
  function syncAllChartsToActive(cancelled) {
    const a = activePane(); if (!a) return Promise.resolve();
    const sym = a.symbol, tf = a.tf;
    const jobs = [];
    let delay = 0;
    for (const q of panes) {
      if (q === a) continue;
      delay += 90;
      jobs.push(new Promise((res) => setTimeout(() => {
        if (!cancelled?.() && panes.includes(q)) loadPane(q, sym, tf).then(res, res); else res();
      }, delay)));
    }
    return Promise.all(jobs);
  }
  function setSyncKey(key, on, opts = {}) {
    if (!(key in SYNC_DEFAULTS)) return null;
    on = !!on;
    const was = !!sync[key];
    if (was === on) { paintSyncUi(); return null; }
    syncAllSeq++; // a manual toggle supersedes any in-flight "Sync all" seeding
    sync[key] = on; saveSync();
    const a = activePane();
    let job = null;
    if (key === 'crosshair' && !on) {
      for (const q of panes) q.chart?.setHoverAt(null);
    } else if (on && a && !opts.silent) {
      if (key === 'indicators') syncIndicatorsToAll();
      else if (key === 'timeframe') { syncTfUi(); job = syncTimeframeToAll(a.tf); }
      else if (key === 'symbol') job = syncSymbolToAll();
      else if (key === 'time') { if (sync.range) broadcastTimeRange(a.chart); else broadcastRightEdge(a.chart); }
      else if (key === 'range') broadcastTimeRange(a.chart);
    }
    paintSyncUi();
    if (!opts.silent && !opts.quiet) {
      const label = SYNC_META.find((m) => m.key === key)?.label || key;
      showToast(on ? `🔗 ${label} sync on — charts linked` : `🔗 ${label} sync off — charts can differ`);
    }
    return job;
  }

  /* ---------------- replay ---------------- */
  const replayBar = $('#replay-bar'), replaySlider = $('#replay-slider'), replayLabel = $('#replay-label');
  function replayPaint() {
    const cs = activePane()?.candles || [];
    const c = cs[Math.min(cs.length - 1, Math.max(0, state.replay.idx - 1))];
    replayLabel.textContent = c ? `${fmtTime(c.t)} IST · bar ${state.replay.idx}/${cs.length} · C ${AM.fmtPrice(c.c)}` : '—';
    replaySlider.value = state.replay.idx;
  }
  function setReplayIdx(n) {
    const p = activePane(); if (!p) return;
    state.replay.idx = Math.max(10, Math.min(p.candles.length, n));
    p.version++;
    p.chart.offset = 0;
    recomputePane(p); replayPaint();
    paintLegend(effCandlesFor(p).slice(-1)[0]);
  }
  function startReplayTimer() {
    stopReplayPlay();
    state.replay.playing = true;
    $('#replay-play').textContent = '⏸ Pause';
    state.replay.timer = setInterval(() => {
      const pp = activePane(); if (!pp || state.replay.idx >= pp.candles.length) { stopReplayPlay(); return; }
      setReplayIdx(state.replay.idx + 1);
    }, Math.max(60, 350 / (state.replay.speed || 1)));
  }
  function stopReplayPlay() {
    state.replay.playing = false;
    if (state.replay.timer) { clearInterval(state.replay.timer); state.replay.timer = null; }
    $('#replay-play').textContent = '▶ Play';
  }
  function exitReplay() {
    if (!state.replay.on) return;
    state.replay.on = false; stopReplayPlay();
    replayBar.hidden = true;
    document.body.classList.remove('replaying');
  }
  function enterReplay(startIdx) {
    const p = activePane(); if (!p || !p.candles.length) return false;
    stopReplayPlay();
    state.replay.on = true;
    replayBar.hidden = false;
    replaySlider.max = p.candles.length; replaySlider.min = 10;
    document.body.classList.add('replaying');
    const n = Math.max(10, Math.min(p.candles.length, Math.round(startIdx ?? p.candles.length)));
    setReplayIdx(n);
    return true;
  }
  function leaveReplay() {
    const p = activePane();
    exitReplay();
    if (p) { p.version++; recomputePane(p); paintLegend(p.candles[p.candles.length - 1]); }
  }
  function toggleReplay() {
    const p = activePane(); if (!p) return;
    if (state.replay.on) { leaveReplay(); return; }
    if (!p.candles.length) return;
    enterReplay(p.candles.length);
  }

  /* ---------------- quotes & live tick stream ---------------- */
  let ltpFlashTimer = null;
  function updateLtp(sym, price) {
    const p = activePane(); if (!p || p.symbol !== sym) return;
    const prev = state.lastTickPrice;
    const el = $('#ltp-price'), chgEl = $('#ltp-chg'), box = $('#ltp-box');
    if (!el || !chgEl || !box) return;   // last-price box removed from the topbar
    const prevClose = p.info?.prevClose;
    el.textContent = AM.fmtPrice(price);
    if (prevClose) {
      const c = (price - prevClose) / prevClose * 100;
      chgEl.textContent = `${c >= 0 ? '+' : ''}${c.toFixed(2)}%`;
      chgEl.style.color = c >= 0 ? '#26a69a' : '#f23645';
    }
    if (prev != null && price !== prev) {
      box.classList.remove('flash-up', 'flash-dn');
      void box.offsetWidth;
      box.classList.add(price > prev ? 'flash-up' : 'flash-dn');
      clearTimeout(ltpFlashTimer);
      ltpFlashTimer = setTimeout(() => box.classList.remove('flash-up', 'flash-dn'), 260);
    }
    state.lastTickPrice = price;
  }
  function appendTick(sym, price, tSec) {
    if (price == null || !Number.isFinite(price)) return;
    const arr = (state.ticks[sym] ||= []);
    arr.push({ t: tSec || Math.floor(Date.now() / 1000), p: price });
    if (arr.length > 1200) arr.shift();
    updateLtp(sym, price);
    const p = activePane();
    if (p && p.symbol === sym && p.chart.type === 'ticks') { p.version++; recomputePane(p); }
  }
  function applyQuoteToPanes(sym, q) {
    let matched = false;
    for (const p of panes) {
      if (p.symbol !== sym || !p.candles.length) continue;
      matched = true;
      if (p.info) { p.info.price = q.price; p.info.asOf = q.asOf || p.info.asOf; if (q.prevClose != null) p.info.prevClose = q.prevClose; }
      appendTick(sym, q.price, q.asOf);
      if (p === activePane() && state.replay.on) continue;
      // Symbol-switch race: p.symbol already names the NEW symbol while
      // p.candles still holds the PREVIOUS symbol's bars until its fetch
      // lands. Mutating that last bar with the new symbol's quote poisons it
      // (e.g. IOB's bar inherited FIRSTCRY's price and stretched its high
      // 6x, flattening the whole chart) — and in-place edits also poison
      // the shared data.js cache array. Never touch bars while loading.
      if (p.loading) continue;
      const cur = p.candles[p.candles.length - 1];
      if (q.asOf && q.asOf < cur.t - (AM.tfSeconds[p.tf] || 300) * 2) continue;   // stale quote: don't rewrite a newer bar
      // Sanity band: a quote many multiples away from the bar it would
      // rewrite is a mismatched/stale feed value, not a trade in this
      // symbol (h only ever grows, so one bad quote would stick forever).
      if (!(q.price > cur.c * 0.5 && q.price < cur.c * 2)) continue;
      // Replace the last bar with a copy in a fresh array — never mutate the
      // (possibly cache-shared) candle object in place.
      const nb = { ...cur, c: q.price, h: Math.max(cur.h, q.price), l: Math.min(cur.l, q.price) };
      if (q.volume != null && Number.isFinite(+q.volume)) nb.v = Math.max(cur.v || 0, +q.volume);
      p.candles = [...p.candles.slice(0, -1), nb];
      p.version++; recomputePane(p);
      if (p === activePane()) { paintBadge(); if (p.chart.hoverIdx < 0) paintLegend(effCandlesFor(p).slice(-1)[0]); paintWlDetail(sym); }
    }
    if (matched) appendTick(sym, q.price, q.asOf);   // one real tick per quote, panes or watchlist
    return matched;
  }
  function applyQuoteMap(quotes) {
    for (const [sym, q] of Object.entries(quotes || {})) {
      if (q.price == null) continue;
      watchlist.setPrice(sym, q.price, q.prevClose, true);
      checkAlerts(sym, q.price);
      applyQuoteToPanes(sym, q);
    }
    if (!$('#pf-modal')?.hidden) renderPortfolio();
  }
  /* REAL quotes only. Visible watchlist rows + chart panes every quotePollMs;
     the whole watchlist (up to 1000 symbols) on a slower fullQuotePollMs cadence. */
  let lastFullPollAt = 0;
  async function pollQuotes(forceFull = false) {
    if (document.hidden) return;
    const now = Date.now();
    const fullDue = forceFull || now - lastFullPollAt > (CFG.fullQuotePollMs || 15000);
    if (fullDue ? state.fullPolling : state.polling) return;
    const vis = watchlist.visibleSymbols ? watchlist.visibleSymbols() : watchlist.symbols;
    const syms = [...new Set([...panes.map((p) => p.symbol), ...(fullDue ? watchlist.symbols : vis)])].filter(Boolean);
    if (!syms.length) return;
    if (fullDue) { state.fullPolling = true; lastFullPollAt = now; } else state.polling = true;
    try {
      const j = await AM.getQuotes(syms);
      state.quote = { provider: j.provider, at: Date.now(), ms: j.ms, missing: j.missing || [] };
      state.quoteError = null;
      applyQuoteMap(j.quotes);
      const ap = activePane(); if (ap) paintWlDetail(ap.symbol);
      paintBadge();
    } catch (e) {
      state.quoteError = { at: Date.now(), message: e.message || String(e) };   // honest offline state — no fake ticks
    } finally { if (fullDue) state.fullPolling = false; else state.polling = false; }
  }
  setInterval(() => pollQuotes(), CFG.quotePollMs || 3000);
  setTimeout(() => pollQuotes(), 600);
  // 1s fast tick poll for the active symbol — only worth it on the real-time (Dhan) feed
  setInterval(async () => {
    if (document.hidden || state.quote?.provider !== 'dhan' || state.fastPolling) return;
    const p = activePane(); if (!p || (p === activePane() && state.replay.on)) return;
    state.fastPolling = true;
    try {
      const j = await AM.getQuotes([p.symbol]);
      const q = j.quotes?.[p.symbol];
      if (q) {
        state.quote = { provider: j.provider, at: Date.now() };
        applyQuoteMap({ [p.symbol]: q });
        paintBadge();
      }
    } catch { /* ignore */ } finally { state.fastPolling = false; }
  }, 1000);

  /* ---------------- watchlist detail card ---------------- */
  const ismDetailCache = new Map();
  function paintWlDetailMeta(sym, j) {
    if (!j || activePane()?.symbol !== sym) return;
    if (j.companyName) $('#wl-detail-name').textContent = j.companyName;
    const parts = [sym + ' · NSE · INR'];
    if (j.sector && j.sector !== 'N/A') parts.push(j.sector);
    if (j.marketCap) parts.push('MCap ₹' + Math.round(j.marketCap / 1e7).toLocaleString('en-IN') + ' Cr');
    if (j.yearHigh && j.yearLow) parts.push(`52W ${AM.fmtPrice(j.yearLow)} – ${AM.fmtPrice(j.yearHigh)}`);
    if (j.peRatio) parts.push('P/E ' + (+j.peRatio).toFixed(1));
    $('#wl-detail-sub').textContent = parts.join(' · ');
  }
  async function loadIsmDetail(sym) {
    if (!sym) return;
    if (ismDetailCache.has(sym)) { paintWlDetailMeta(sym, ismDetailCache.get(sym)); return; }
    try {
      const r = await fetch('/api/ism/stock?symbol=' + encodeURIComponent(sym) + '&res=num');
      if (!r.ok) return;
      const j = await r.json();
      ismDetailCache.set(sym, j);
      paintWlDetailMeta(sym, j);
    } catch { /* offline/file:// — config names fallback */ }
  }
  function paintWlDetail(sym) {
    if (!sym || !$('#wl-detail-name')) return;
    const rec = watchlist.prices.get(sym);
    $('#wl-detail-name').textContent = ismDetailCache.get(sym)?.companyName || CFG.symbolNames?.[sym] || sym;
    $('#wl-detail-sub').textContent = sym + ' · NSE · INR';
    const price = rec?.price;
    $('#wl-detail-price').textContent = price != null ? AM.fmtPrice(price) : '—';
    const chgEl = $('#wl-detail-chg');
    const prevClose = rec?.prevClose ?? rec?.prev;
    if (price != null && prevClose) {
      const c = (price - prevClose) / prevClose * 100;
      chgEl.textContent = `${c >= 0 ? '▲' : '▼'} ${c >= 0 ? '+' : ''}${c.toFixed(2)}%`;
      chgEl.className = 'wl-detail-chg ' + (c >= 0 ? 'up' : 'dn');
    } else { chgEl.textContent = '—'; chgEl.className = 'wl-detail-chg'; }
    const cachedDetail = ismDetailCache.get(sym);
    if (cachedDetail) paintWlDetailMeta(sym, cachedDetail);   // keep sector/mcap sub-line across poll repaints
    const pane = panes.find((x) => x.symbol === sym);
    $('#wl-detail-status').textContent = pane?.info
      ? (Date.now() / 1000 - pane.info.asOf > 900 ? `Market closed · last update ${fmtTime(pane.info.asOf)} IST` :pane.info.source)
      : (state.quote ? `${state.quote.provider} feed` : '—');
    const screener = $('#wl-screener-link');
    if (screener) {
      screener.href = `https://www.screener.in/company/${encodeURIComponent(sym)}/consolidated/`;
      screener.textContent = `Open ${sym} on Screener.in ↗`;
    }
  }
  const newsCache = new Map();
  let newsAbort = null, newsSeq = 0, newsCurrent = null;
  function newsTime(ts) {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    if (!Number.isFinite(d.getTime())) return '';
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: state.tz || 'Asia/Kolkata' });
  }
  function newsDomain(item) {
    try { return new URL(item.publisherUrl || item.link).hostname.replace(/^www\./, ''); } catch { return ''; }
  }
  function newsImage(item) {
    if (item.image) return item.image;
    const dom = newsDomain(item);
    return dom ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(dom)}&sz=64` : '';
  }
  function renderNews(sym, payload) {
    const host = $('#news-body'), status = $('#news-sub');
    if (!host || !status) return;
    newsCurrent = { sym, payload };
    const items = Array.isArray(payload?.news) ? payload.news : [];
    const sel = $('#news-source');
    if (sel) {
      const prev = sel.value;
      const sources = [...new Set(items.map((n) => n.publisher).filter(Boolean))].sort();
      sel.innerHTML = '';
      const all = document.createElement('option'); all.value = 'ALL'; all.textContent = 'All sources'; sel.appendChild(all);
      for (const s of sources) { const o = document.createElement('option'); o.value = s; o.textContent = s; sel.appendChild(o); }
      sel.value = sources.includes(prev) ? prev : 'ALL';
    }
    status.textContent = items.length
      ? `${payload.source || 'Market news'} · ${sym} · ${items.length} headline${items.length === 1 ? '' : 's'}`
      : `No headlines found for ${sym}`;
    paintNews();
  }
  function paintNews() {
    const host = $('#news-body'); if (!host || !newsCurrent) return;
    const all = Array.isArray(newsCurrent.payload?.news) ? newsCurrent.payload.news : [];
    const qtext = ($('#news-search')?.value || '').trim().toLowerCase();
    const src = $('#news-source')?.value || 'ALL';
    const sort = $('#news-sort')?.value || 'newest';
    let items = all.filter((n) => (src === 'ALL' || n.publisher === src)
      && (!qtext || String(n.title).toLowerCase().includes(qtext) || String(n.publisher || '').toLowerCase().includes(qtext)));
    if (sort === 'oldest') items = items.slice().sort((a, b) => (a.providerPublishTime || 0) - (b.providerPublishTime || 0));
    else if (sort === 'source') items = items.slice().sort((a, b) => String(a.publisher).localeCompare(String(b.publisher)) || (b.providerPublishTime || 0) - (a.providerPublishTime || 0));
    else items = items.slice().sort((a, b) => (b.providerPublishTime || 0) - (a.providerPublishTime || 0));
    host.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('p'); empty.className = 'hint';
      empty.textContent = all.length ? 'No headlines match these filters.' : 'Try Refresh or select another symbol.';
      host.appendChild(empty); return;
    }
    for (const item of items) {
      const card = document.createElement('article'); card.className = 'news-card-item';
      const thumb = document.createElement('div'); thumb.className = 'news-thumb';
      thumb.textContent = (item.publisher || '?').trim().charAt(0).toUpperCase();
      const img = newsImage(item);
      if (img) {
        const im = document.createElement('img'); im.loading = 'lazy'; im.alt = ''; im.referrerPolicy = 'no-referrer';
        im.src = img; im.addEventListener('error', () => im.remove());
        thumb.appendChild(im);
      }
      const main = document.createElement('div'); main.className = 'news-main';
      const title = document.createElement('a');
      title.className = 'news-card-title'; title.href = item.link; title.target = '_blank'; title.rel = 'noopener noreferrer'; title.textContent = item.title;
      const meta = document.createElement('div'); meta.className = 'news-card-meta';
      if (item.publisherUrl) {
        const srcLink = document.createElement('a'); srcLink.className = 'news-source-link'; srcLink.href = item.publisherUrl;
        srcLink.target = '_blank'; srcLink.rel = 'noopener noreferrer'; srcLink.textContent = item.publisher || newsDomain(item);
        meta.appendChild(srcLink);
      } else { const s = document.createElement('span'); s.textContent = item.publisher || 'News'; meta.appendChild(s); }
      const dom = newsDomain(item);
      if (dom) { const dd = document.createElement('span'); dd.textContent = dom; meta.appendChild(dd); }
      const t = newsTime(item.providerPublishTime);
      if (t) { const tt = document.createElement('span'); tt.textContent = t; meta.appendChild(tt); }
      main.append(title, meta);
      card.append(thumb, main);
      host.appendChild(card);
    }
  }
  function openNews(sym) { const m = $('#news-modal'); if (!m) return; m.hidden = false; loadNews(sym || activePane()?.symbol); }
  function closeNews() { const m = $('#news-modal'); if (m) m.hidden = true; }
  async function loadNews(sym, force = false) {
    const host = $('#news-body'), status = $('#news-sub');
    if (!host || !status || !sym || !location.protocol.startsWith('http')) return;
    const cached = newsCache.get(sym);
    if (!force && cached && Date.now() - cached.at < 5 * 60 * 1000) { renderNews(sym, cached.payload); return; }
    const seq = ++newsSeq;
    if (newsAbort) newsAbort.abort();
    newsAbort = new AbortController();
    status.textContent = `Loading ${sym} headlines…`;
    host.innerHTML = '';
    try {
      const r = await fetch('/api/news?symbol=' + encodeURIComponent(sym), { signal: newsAbort.signal });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ('news HTTP ' + r.status));
      if (seq !== newsSeq) return;
      newsCache.set(sym, { at: Date.now(), payload: j });
      renderNews(sym, j);
    } catch (e) {
      if (e.name === 'AbortError' || seq !== newsSeq) return;
      status.textContent = 'News unavailable';
      host.innerHTML = '';
      const empty = document.createElement('p'); empty.className = 'hint'; empty.textContent = e.message || 'Try Refresh later.'; host.appendChild(empty);
    }
  }

  /* ---------------- company fundamentals ---------------- */
  const fundCache = new Map();
  const fmtNum = (v, d = 2) => (v == null || !Number.isFinite(+v) ? '—' : (+v).toFixed(d));
  function fmtInr(n, cur = 'INR') {
    if (n == null || !Number.isFinite(+n)) return '—';
    const sym = cur === 'INR' ? '₹' : '';
    const a = Math.abs(+n);
    if (a >= 1e12) return `${sym}${(n / 1e12).toFixed(2)} T`;
    if (a >= 1e9) return `${sym}${(n / 1e9).toFixed(2)} B`;
    if (a >= 1e7) return `${sym}${(n / 1e7).toFixed(2)} Cr`;
    if (a >= 1e5) return `${sym}${(n / 1e5).toFixed(2)} L`;
    return sym + (+n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }
  function fmtPct(v, signed = false) {
    if (v == null || !Number.isFinite(+v)) return '—';
    const x = +v * 100;
    return `${signed && x > 0 ? '+' : ''}${x.toFixed(2)}%`;
  }
  function fundCell(label, value, cls = '') {
    const cell = document.createElement('div'); cell.className = 'fund-cell';
    const l = document.createElement('div'); l.className = 'fund-label'; l.textContent = label;
    const v = document.createElement('div'); v.className = 'fund-value' + (cls ? ' ' + cls : ''); v.textContent = value;
    cell.append(l, v); return cell;
  }
  function fundSection(title, cells) {
    const sec = document.createElement('section');
    const h = document.createElement('div'); h.className = 'fund-section-title'; h.textContent = title;
    const grid = document.createElement('div'); grid.className = 'fund-grid';
    for (const [label, value, cls] of cells) grid.appendChild(fundCell(label, value, cls));
    sec.append(h, grid); return sec;
  }
  function trendClass(v) { return v == null ? '' : (+v > 0 ? 'fund-up' : (+v < 0 ? 'fund-dn' : '')); }
  function renderFundamentals(sym, f) {
    const body = $('#fund-body');
    body.innerHTML = '';
    const cur = f.currency || 'INR';
    $('#fund-title').textContent = `${f.companyName || sym} · Fundamentals`;
    $('#fund-sub').textContent = [sym + (f.exchange ? ' · ' + f.exchange : ''), f.sector, f.industry, f.source].filter(Boolean).join(' · ');
    const rec = f.recommendation ? String(f.recommendation).replace(/_/g, ' ') : '—';
    body.append(
      fundSection('Valuation', [
        ['Market cap', fmtInr(f.marketCap, cur)],
        ['Enterprise value', fmtInr(f.enterpriseValue, cur)],
        ['P/E (trailing)', fmtNum(f.pe)],
        ['P/E (forward)', fmtNum(f.forwardPe)],
        ['PEG ratio', fmtNum(f.peg)],
        ['Price / book', fmtNum(f.pb)],
        ['EPS (trailing)', f.eps == null ? '—' : fmtNum(f.eps)],
        ['EPS (forward)', fmtNum(f.forwardEps)],
        ['Beta', fmtNum(f.beta)],
        ['Dividend yield', f.dividendYield == null ? '—' : fmtNum(f.dividendYield) + '%'],
        ['52W high', f.week52High == null ? '—' : AM.fmtPrice(f.week52High)],
        ['52W low', f.week52Low == null ? '—' : AM.fmtPrice(f.week52Low)],
      ]),
      fundSection('Profitability & growth', [
        ['Revenue (TTM)', fmtInr(f.revenue, cur)],
        ['Revenue growth', fmtPct(f.revenueGrowth, true), trendClass(f.revenueGrowth)],
        ['Earnings growth', fmtPct(f.earningsGrowth, true), trendClass(f.earningsGrowth)],
        ['Gross margin', fmtPct(f.grossMargins)],
        ['Operating margin', fmtPct(f.operatingMargins)],
        ['Net margin', fmtPct(f.profitMargins)],
        ['EBITDA margin', fmtPct(f.ebitdaMargins)],
        ['Return on equity', fmtPct(f.roe)],
        ['Return on assets', fmtPct(f.roa)],
      ]),
      fundSection('Financial health', [
        ['Debt / equity', f.debtToEquity == null ? '—' : fmtNum(f.debtToEquity)],
        ['Current ratio', fmtNum(f.currentRatio)],
        ['Total cash', fmtInr(f.totalCash, cur)],
        ['Total debt', fmtInr(f.totalDebt, cur)],
        ['Operating cash flow', fmtInr(f.operatingCashflow, cur)],
        ['Free cash flow', fmtInr(f.freeCashflow, cur)],
        ['Avg volume', f.avgVolume == null ? '—' : Math.round(f.avgVolume).toLocaleString('en-IN')],
      ]),
      fundSection('Analyst view', [
        ['Recommendation', rec],
        ['Analyst target (mean)', f.targetMean == null ? '—' : fmtInr(f.targetMean, cur)],
        ['Target high', f.targetHigh == null ? '—' : fmtInr(f.targetHigh, cur)],
        ['Target low', f.targetLow == null ? '—' : fmtInr(f.targetLow, cur)],
        ['Analysts covering', f.analysts == null ? '—' : String(f.analysts)],
      ]),
    );
    const profile = document.createElement('section');
    const ph = document.createElement('div'); ph.className = 'fund-section-title'; ph.textContent = 'Company profile';
    const p = document.createElement('div'); p.className = 'fund-profile';
    const bits = [f.sector, f.industry, f.employees ? `${Number(f.employees).toLocaleString('en-IN')} employees` : null, [f.city, f.country].filter(Boolean).join(', ') || null].filter(Boolean);
    p.textContent = bits.join(' · ');
    profile.append(ph, p);
    if (f.summary) {
      const s = document.createElement('p'); s.className = 'fund-summary'; s.style.margin = '6px 0 0'; s.textContent = f.summary;
      profile.appendChild(s);
    }
    if (f.website) {
      const a = document.createElement('a'); a.href = /^https?:\/\//i.test(f.website) ? f.website : 'https://' + f.website; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = f.website; a.style.display = 'inline-block'; a.style.marginTop = '6px'; a.style.fontSize = '12px';
      profile.appendChild(a);
    }
    body.appendChild(profile);
    const note = document.createElement('div'); note.className = 'fund-note';
    note.textContent = `Data: ${f.source || 'Yahoo Finance'}${f.asOf ? ' · as of ' + fmtTime(f.asOf) + ' IST' : ''}. Fundamentals are delayed and informational only, not investment advice.`;
    body.appendChild(note);
  }
  async function openFundamentals(sym) {
    const modal = $('#fund-modal'), body = $('#fund-body');
    if (!modal || !sym) return;
    modal.hidden = false;
    $('#fund-title').textContent = `${sym} · Fundamentals`;
    $('#fund-sub').textContent = '';
    const cached = fundCache.get(sym);
    if (cached) { renderFundamentals(sym, cached); return; }
    body.innerHTML = '<p class="hint">Loading fundamentals…</p>';
    try {
      const r = await fetch('/api/fundamentals?symbol=' + encodeURIComponent(sym));
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ('fundamentals HTTP ' + r.status));
      fundCache.set(sym, j);
      if (!modal.hidden) renderFundamentals(sym, j);
    } catch (e) {
      if (modal.hidden) return;
      body.innerHTML = '';
      const p = document.createElement('p'); p.className = 'hint'; p.textContent = e.message || 'Fundamentals unavailable.'; body.appendChild(p);
    }
  }
  function closeFundamentals() { const m = $('#fund-modal'); if (m) m.hidden = true; }

  /* ---------------- paper portfolio ---------------- */
  const PF_KEY = 'am-fast-portfolio-v1';
  const PF_START = 1000000;
  function loadPortfolio() {
    try {
      const raw = JSON.parse(localStorage.getItem(PF_KEY));
      if (raw && Array.isArray(raw.trades)) {
        return {
          startingCash: Number(raw.startingCash) > 0 ? Number(raw.startingCash) : PF_START,
          trades: raw.trades.filter((t) => t && t.sym && (t.side === 'buy' || t.side === 'sell') && Number.isFinite(+t.qty) && Number.isFinite(+t.price)),
        };
      }
    } catch { /* ignore */ }
    return { startingCash: PF_START, trades: [] };
  }
  let portfolio = loadPortfolio();
  function savePortfolio() { try { localStorage.setItem(PF_KEY, JSON.stringify(portfolio)); } catch { /* ignore */ } }
  function pfLtp(sym) {
    const rec = watchlist.prices.get(sym);
    if (rec?.price != null && Number.isFinite(rec.price)) return rec.price;
    const p = panes.find((x) => x.symbol === sym);
    const c = p?.info?.price ?? p?.candles?.slice(-1)[0]?.c;
    return c != null && Number.isFinite(c) ? c : null;
  }
  function pfMoney(n) {
    const v = Number(n) || 0;
    return `${v < 0 ? '-₹' : '₹'}${Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  function pfCompute() {
    const pos = new Map();
    let cash = portfolio.startingCash, realized = 0;
    for (const t of portfolio.trades) {
      const qty = +t.qty, price = +t.price, val = qty * price;
      if (t.side === 'buy') {
        cash -= val;
        const x = pos.get(t.sym) || { sym: t.sym, qty: 0, cost: 0 };
        x.qty += qty; x.cost += val; pos.set(t.sym, x);
      } else {
        cash += val;
        const x = pos.get(t.sym); if (!x) continue;
        const q = Math.min(qty, x.qty), avg = x.qty ? x.cost / x.qty : 0;
        realized += (price - avg) * q;
        x.qty -= q; x.cost -= avg * q;
        if (x.qty <= 1e-9) pos.delete(t.sym);
      }
    }
    const rows = [];
    let invested = 0, value = 0;
    for (const x of pos.values()) {
      const avg = x.qty ? x.cost / x.qty : 0;
      const ltp = pfLtp(x.sym) ?? avg;
      const val = x.qty * ltp, pnl = val - x.cost;
      invested += x.cost; value += val;
      rows.push({ sym: x.sym, qty: x.qty, avg, ltp, value: val, pnl, pnlPct: x.cost ? pnl / x.cost * 100 : 0 });
    }
    rows.sort((a, b) => b.value - a.value);
    const equity = cash + value;
    return {
      cash, invested, value, unrealized: value - invested, realized, equity,
      totalReturn: equity - portfolio.startingCash,
      totalReturnPct: (equity - portfolio.startingCash) / portfolio.startingCash * 100,
      rows,
    };
  }
  function pfCard(label, value, cls = '') {
    const card = document.createElement('div'); card.className = 'pf-card';
    const l = document.createElement('div'); l.className = 'pf-card-label'; l.textContent = label;
    const v = document.createElement('div'); v.className = 'pf-card-value' + (cls ? ' ' + cls : ''); v.textContent = value;
    card.append(l, v); return card;
  }
  function pfSectionTitle(text) {
    const wrap = document.createElement('div'); wrap.className = 'pf-actions';
    const h = document.createElement('h4'); h.textContent = text; wrap.appendChild(h); return wrap;
  }
  function renderPortfolio() {
    const body = $('#pf-body'); if (!body) return;
    const s = pfCompute();
    const sub = $('#pf-sub');
    if (sub) sub.textContent = `Virtual starting capital ${pfMoney(portfolio.startingCash)} · saved locally in this browser · no real orders are placed`;
    body.innerHTML = '';
    const summary = document.createElement('div'); summary.className = 'pf-summary';
    const upDown = (v) => (v > 0 ? 'fund-up' : v < 0 ? 'fund-dn' : '');
    summary.append(
      pfCard('Equity', pfMoney(s.equity)),
      pfCard('Cash', pfMoney(s.cash)),
      pfCard('Holdings value', pfMoney(s.value)),
      pfCard('Invested', pfMoney(s.invested)),
      pfCard('Unrealized P&L', pfMoney(s.unrealized), upDown(s.unrealized)),
      pfCard('Realized P&L', pfMoney(s.realized), upDown(s.realized)),
      pfCard('Total return', `${pfMoney(s.totalReturn)} (${s.totalReturnPct >= 0 ? '+' : ''}${s.totalReturnPct.toFixed(2)}%)`, upDown(s.totalReturn)),
    );
    body.appendChild(summary);

    body.appendChild(pfSectionTitle(`Holdings (${s.rows.length})`));
    const hWrap = document.createElement('div'); hWrap.className = 'pf-table-wrap';
    if (!s.rows.length) {
      const empty = document.createElement('div'); empty.className = 'pf-empty';
      empty.textContent = 'No open positions yet. Use the form above to place a paper trade.';
      hWrap.appendChild(empty);
    } else {
      const table = document.createElement('table'); table.className = 'pf-table';
      const thead = document.createElement('thead');
      thead.innerHTML = '<tr><th>Symbol</th><th>Qty</th><th>Avg cost</th><th>LTP</th><th>Value</th><th>P&amp;L</th><th>P&amp;L %</th><th></th></tr>';
      const tbody = document.createElement('tbody');
      for (const r of s.rows) {
        const tr = document.createElement('tr');
        const td = (text, cls = '') => { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; return c; };
        tr.append(td(r.sym, 'pf-sym'), td(String(r.qty)), td(AM.fmtPrice(r.avg)), td(AM.fmtPrice(r.ltp)), td(pfMoney(r.value)), td(pfMoney(r.pnl), upDown(r.pnl)), td(`${r.pnl >= 0 ? '+' : ''}${r.pnlPct.toFixed(2)}%`, upDown(r.pnl)));
        const act = document.createElement('td');
        const sell = document.createElement('button'); sell.type = 'button'; sell.className = 'pf-sell-btn'; sell.textContent = 'Sell';
        sell.addEventListener('click', () => {
          $('#pf-sym').value = r.sym; $('#pf-side').value = 'sell'; $('#pf-qty').value = String(r.qty); $('#pf-price').value = ''; $('#pf-qty').focus();
        });
        act.appendChild(sell); tr.appendChild(act); tbody.appendChild(tr);
      }
      table.append(thead, tbody); hWrap.appendChild(table);
    }
    body.appendChild(hWrap);

    const trades = portfolio.trades.slice(-25).reverse();
    body.appendChild(pfSectionTitle(`Recent paper trades (${portfolio.trades.length})`));
    const tWrap = document.createElement('div'); tWrap.className = 'pf-table-wrap';
    if (!trades.length) {
      const empty = document.createElement('div'); empty.className = 'pf-empty'; empty.textContent = 'No paper trades yet.';
      tWrap.appendChild(empty);
    } else {
      const table = document.createElement('table'); table.className = 'pf-table';
      const thead = document.createElement('thead');
      thead.innerHTML = '<tr><th>Time</th><th>Side</th><th>Symbol</th><th>Qty</th><th>Price</th><th>Value</th></tr>';
      const tbody = document.createElement('tbody');
      for (const t of trades) {
        const tr = document.createElement('tr');
        const td = (text, cls = '') => { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; return c; };
        tr.append(
          td(new Date(t.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })),
          td(t.side === 'buy' ? 'BUY' : 'SELL', t.side === 'buy' ? 'pf-buy' : 'pf-sell'),
          td(t.sym, 'pf-sym'), td(String(t.qty)), td(AM.fmtPrice(+t.price)), td(pfMoney(+t.qty * +t.price)),
        );
        tbody.appendChild(tr);
      }
      table.append(thead, tbody); tWrap.appendChild(table);
    }
    body.appendChild(tWrap);
  }
  function openPortfolio() {
    const modal = $('#pf-modal'); if (!modal) return;
    modal.hidden = false;
    const symInp = $('#pf-sym');
    if (symInp && !symInp.value) symInp.value = activePane()?.symbol || '';
    renderPortfolio();
  }
  function closePortfolio() { const m = $('#pf-modal'); if (m) m.hidden = true; }
  function pfExecuteTrade() {
    const sym = ($('#pf-sym')?.value || '').trim().toUpperCase().replace(/\.(NS|BO)$/, '');
    const side = $('#pf-side')?.value === 'sell' ? 'sell' : 'buy';
    const qty = Math.floor(Number($('#pf-qty')?.value));
    if (!sym) { showToast('Enter a symbol'); return; }
    if (!Number.isFinite(qty) || qty <= 0) { showToast('Enter a quantity greater than 0'); return; }
    const typed = parseFloat($('#pf-price')?.value);
    const ltp = pfLtp(sym);
    const price = Number.isFinite(typed) && typed > 0 ? typed : ltp;
    if (!Number.isFinite(price) || price <= 0) { showToast(`No live price for ${sym} — enter a trade price`); return; }
    const s = pfCompute();
    if (side === 'buy') {
      const cost = qty * price;
      if (cost > s.cash + 1e-6) { showToast(`Not enough paper cash: need ${pfMoney(cost)}, have ${pfMoney(s.cash)}`); return; }
    } else {
      const held = s.rows.find((r) => r.sym === sym);
      if (!held || held.qty < qty) { showToast(`You only hold ${held ? held.qty : 0} share(s) of ${sym}`); return; }
    }
    portfolio.trades.push({ id: Date.now() + Math.random(), sym, side, qty, price, at: Date.now() });
    savePortfolio();
    $('#pf-qty').value = ''; $('#pf-price').value = '';
    renderPortfolio();
    showToast(`${side === 'buy' ? '🟢 Bought' : '🔴 Sold'} ${qty} ${sym} @ ${AM.fmtPrice(price)} (paper)`);
  }

  /* ---------------- economic calendar ---------------- */
  let calendarData = null, calendarLoadedAt = 0, calendarLoading = false;
  function calFmtVal(v, unit) {
    if (v == null || !Number.isFinite(+v)) return '—';
    const n = +v;
    let s = Math.abs(n) >= 1000 ? n.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : n.toFixed(Math.abs(n) >= 100 ? 1 : 2).replace(/\.?0+$/, '');
    if (unit === '%') return s + '%';
    if (unit === 'INR') return '₹' + s;
    if (unit === '$') return '$' + s;
    return unit ? s + ' ' + unit : s;
  }
  function renderCalendar() {
    const host = $('#cal-body'); if (!host) return;
    const country = $('#cal-country')?.value || 'ALL';
    const imp = $('#cal-imp')?.value || 'all';
    const upcomingOnly = !!$('#cal-upcoming')?.checked;
    host.innerHTML = '';
    if (!calendarData) { host.innerHTML = '<p class="hint">Loading calendar…</p>'; return; }
    const now = Date.now();
    const rank = { low: 0, medium: 1, high: 2 };
    const minRank = imp === 'high' ? 2 : imp === 'medium' ? 1 : 0;
    const events = (calendarData.events || []).filter((e) => (country === 'ALL' || e.country === country)
      && rank[e.importance] >= minRank && (!upcomingOnly || new Date(e.date).getTime() >= now - 60 * 60 * 1000));
    const sub = $('#cal-sub');
    if (sub) sub.textContent = `${calendarData.source || 'Calendar'} · ${calendarData.from} → ${calendarData.to} · ${events.length} event${events.length === 1 ? '' : 's'} shown · times in IST`;
    if (!events.length) {
      const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'No events match these filters.'; host.appendChild(p); return;
    }
    const groups = new Map();
    for (const e of events) {
      const d = new Date(e.date);
      const key = d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    for (const [day, list] of groups) {
      const sec = document.createElement('section'); sec.className = 'cal-day';
      const h = document.createElement('div'); h.className = 'cal-day-title'; h.textContent = `${day} · ${list.length} event${list.length === 1 ? '' : 's'}`;
      const table = document.createElement('table'); table.className = 'pf-table cal-table';
      const thead = document.createElement('thead');
      thead.innerHTML = '<tr><th>Time</th><th>Country</th><th>Event</th><th>Actual</th><th>Forecast</th><th>Previous</th></tr>';
      const tbody = document.createElement('tbody');
      for (const e of list) {
        const tr = document.createElement('tr'); tr.className = 'cal-row imp-' + e.importance;
        const td = (text, cls = '') => { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; return c; };
        const time = new Date(e.date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
        const timeCell = td(time, 'cal-time');
        const dot = document.createElement('span'); dot.className = 'cal-dot imp-' + e.importance; dot.title = e.importance + ' importance';
        timeCell.prepend(dot);
        const countryCell = document.createElement('td');
        const badge = document.createElement('span'); badge.className = 'cal-badge ' + e.country; badge.textContent = e.country === 'IN' ? 'IN' : 'US';
        countryCell.appendChild(badge);
        const titleCell = document.createElement('td'); titleCell.className = 'cal-event';
        const t = document.createElement('div'); t.className = 'cal-event-title'; t.textContent = e.title;
        const meta = document.createElement('div'); meta.className = 'cal-event-meta'; meta.textContent = [e.period, e.source].filter(Boolean).join(' · ');
        titleCell.append(t, meta);
        tr.append(
          timeCell, countryCell, titleCell,
          td(e.actual != null ? calFmtVal(e.actual, e.unit) : '—', e.actual != null ? 'cal-actual' : 'cal-pending'),
          td(calFmtVal(e.forecast, e.unit)), td(calFmtVal(e.previous, e.unit)),
        );
        tbody.appendChild(tr);
      }
      table.append(thead, tbody);
      const wrap = document.createElement('div'); wrap.className = 'pf-table-wrap cal-wrap'; wrap.appendChild(table);
      sec.append(h, wrap); host.appendChild(sec);
    }
  }
  async function loadCalendar(force = false) {
    if (calendarLoading) return;
    if (!force && calendarData && Date.now() - calendarLoadedAt < 5 * 60 * 1000) { renderCalendar(); return; }
    calendarLoading = true;
    const host = $('#cal-body'); if (host && !calendarData) host.innerHTML = '<p class="hint">Loading calendar…</p>';
    try {
      const r = await fetch('/api/calendar');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ('calendar HTTP ' + r.status));
      calendarData = j; calendarLoadedAt = Date.now();
      renderCalendar();
    } catch (e) {
      if (host) { host.innerHTML = ''; const p = document.createElement('p'); p.className = 'hint'; p.textContent = e.message || 'Calendar unavailable.'; host.appendChild(p); }
    } finally { calendarLoading = false; }
  }
  function openCalendar() { const m = $('#cal-modal'); if (!m) return; m.hidden = false; loadCalendar(); }
  function closeCalendar() { const m = $('#cal-modal'); if (m) m.hidden = true; }

  /* ---------------- watchlist ---------------- */
  const watchlist = new AM.Watchlist($('#wl-list'), {});
  watchlist.render();
  { const sortSel = $('#wl-sort'); if (sortSel) sortSel.value = watchlist.sortMode || 'manual'; }

  /* multi-list controls + symbol suggestions */
  function refreshWlSelect() {
    const sel = $('#wl-list-select'); if (!sel) return;
    sel.innerHTML = '';
    for (const info of watchlist.listsInfo()) {
      const o = document.createElement('option');
      o.value = info.id; o.textContent = `${info.name} (${info.count})`;
      o.selected = info.id === watchlist.activeId;
      sel.appendChild(o);
    }
  }
  (function buildSuggestions() {
    const dl = $('#symbol-suggestions'); if (!dl) return;
    for (const s of CFG.popularSymbols || []) {
      const o = document.createElement('option'); o.value = s; dl.appendChild(o);
    }
  })();
  /* ---- Full-screen stock search: big search bar + all listed stocks with company logos ---- */
  let searchTimer = null, searchAbort = null;
  let searchMarket = 'ALL', searchQuery = '', universePromise = null;
  let searchItems = [];
  const searchNames = new Map(Object.entries(CFG.symbolNames || {}));
  for (const [sym, rec] of ismDetailCache) if (rec?.companyName) searchNames.set(sym, rec.companyName);
  const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function searchHue(sym) { let h = 0; for (const ch of String(sym)) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; }
  function baseSearchItems() {
    const out = [], seen = new Set();
    const add = (symbol, exchange, companyName) => {
      const s = String(symbol || '').trim().toUpperCase();
      if (!s || seen.has(s)) return;
      seen.add(s);
      out.push({ symbol: s, exchange, company_name: companyName || searchNames.get(s) || '' });
    };
    for (const s of CFG.popularSymbols || []) {
      add(s, (CFG.knownIndices || []).includes(s) || s.includes('NIFTY') || s === 'SENSEX' ? 'INDEX' : 'NSE');
    }
    for (const s of CFG.knownIndices || []) add(s, 'INDEX');
    for (const s of Object.keys(CFG.symbolMap || {})) add(s, 'NSE');
    for (const s of watchlist.symbols) add(s, String(s).startsWith('MF-') ? 'MF' : 'NSE');
    return out;
  }
  searchItems = baseSearchItems();
  function searchLogoMarkup(x, hue) {
    if (x.logo) return `<img src="${escHtml(x.logo)}" alt="" loading="lazy" onerror="this.parentNode.textContent=this.parentNode.dataset.initials">`;
    const words = String(x.company_name || '').replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean);
    const letters = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] || String(x.symbol || '?')).slice(0, 2);
    return escHtml(String(letters).toUpperCase() || '?');
  }
  function renderSearchResults(extra) {
    const host = $('#search-results'); if (!host) return;
    const bySym = new Map();
    for (const x of [...(extra || []), ...searchItems]) {
      const s = String(x.symbol || '').trim().toUpperCase();
      if (!s) continue;
      const prev = bySym.get(s);
      const rec = { symbol: s, exchange: x.exchange || 'NSE', company_name: x.company_name || searchNames.get(s) || '', logo: x.logo || prev?.logo };
      if (!prev || (!prev.company_name && rec.company_name) || (!prev.logo && rec.logo)) bySym.set(s, rec);
    }
    const q = searchQuery.toLowerCase();
    let list = [...bySym.values()];
    if (q) list = list.filter((x) => x.symbol.toLowerCase().includes(q) || x.company_name.toLowerCase().includes(q));
    list = list.filter((x) => searchMarket === 'ALL' || x.exchange.toUpperCase() === searchMarket)
      .sort((a, b) => {
        const rank = (x) => {
          const s = x.symbol.toLowerCase(), n = x.company_name.toLowerCase();
          if (!q) return (CFG.popularSymbols || []).includes(x.symbol) ? 0 : 1;
          if (s === q || n.startsWith(q)) return 0;
          if (s.startsWith(q) || n.includes(q)) return 1;
          return 2;
        };
        return rank(a) - rank(b) || a.symbol.localeCompare(b.symbol);
      });
    const cap = $('#search-popup-caption');
    if (cap) cap.textContent = q
      ? list.length.toLocaleString('en-IN') + ' match' + (list.length === 1 ? '' : 'es') + ' for “' + searchQuery + '”'
      : list.length.toLocaleString('en-IN') + ' listed stocks';
    host.innerHTML = list.length ? list.map((x) => {
      const sym = escHtml(x.symbol);
      const ex = String(x.exchange || 'NSE').toUpperCase();
      const name = escHtml(x.company_name || '');
      const tag = ex === 'INDEX' ? 'Index' : ex === 'MF' ? 'Fund' : 'Stock';
      const hue = searchHue(x.company_name || x.symbol);
      const exLabel = ex === 'INDEX' ? 'NSE' : ex === 'MF' ? 'AMFI' : ex;
      const initials = escHtml(searchLogoMarkup(x, hue));
      return `<button class="search-result" data-symbol="${sym}">
        <span class="sr-logo" style="--sr-hue:${hue}" data-initials="${initials}">${initials}</span>
        <span class="sr-main"><span class="sr-sym">${sym}</span><span class="sr-name">${name}<span class="sr-tag">${tag}</span></span></span>
        <span class="sr-ex">${escHtml(exLabel)}<span class="sr-ex-badge" style="--sr-hue:${hue}">${escHtml(exLabel.slice(0, 1))}</span></span>
      </button>`;
    }).join('') : '<div class="hint">No matching stocks.</div>';
  }
  function enrichSearchNames(syms) {
    if (!location.protocol.startsWith('http') || !syms.length) return;
    for (let off = 0; off < Math.min(syms.length, 240); off += 120) {
      const chunk = syms.slice(off, off + 120);
      AM.getQuotes(chunk).then((j) => {
        let changed = false;
        for (const s of chunk) {
          const nm = j.quotes?.[s]?.companyName;
          if (nm && !searchNames.has(s)) { searchNames.set(s, nm); changed = true; }
        }
        if (changed && !$('#search-popup').hidden) renderSearchResults();
      }).catch(() => {});
    }
  }
  function ensureSearchUniverse() {
    if (universePromise) return universePromise;
    universePromise = (async () => {
      try {
        const r = await fetch('/api/universe'); if (!r.ok) return;
        const j = await r.json();
        const seen = new Set(searchItems.map((x) => x.symbol));
        for (const s of j.symbols || []) {
          if (seen.has(s)) continue;
          seen.add(s);
          searchItems.push({ symbol: s, exchange: 'NSE', company_name: searchNames.get(s) || '' });
        }
        renderSearchResults();
        enrichSearchNames((j.symbols || []).slice(0, 240));
      } catch { /* keep local list */ }
    })();
    return universePromise;
  }
  function runSearchQuery(q) {
    searchQuery = q.trim();
    renderSearchResults();
    clearTimeout(searchTimer);
    if (searchQuery.length < 2 || !location.protocol.startsWith('http')) return;
    searchTimer = setTimeout(async () => {
      try {
        if (searchAbort) searchAbort.abort();
        searchAbort = new AbortController();
        const r = await fetch('/api/ism/search?q=' + encodeURIComponent(searchQuery), { signal: searchAbort.signal });
        if (!r.ok) return;
        const j = await r.json();
        for (const res of (j.results || [])) {
          if (res.company_name && res.symbol && !searchNames.has(res.symbol)) searchNames.set(res.symbol, res.company_name);
        }
        renderSearchResults(j.results || []);
        const dl = $('#symbol-suggestions');
        const have = new Set([...dl.options].map((o) => o.value));
        for (const res of (j.results || [])) {
          if (!res.symbol || have.has(res.symbol)) continue;
          have.add(res.symbol);
          const o = document.createElement('option');
          o.value = res.symbol; o.label = res.company_name || '';
          dl.appendChild(o);
        }
      } catch { /* keep local suggestions */ }
    }, 300);
  }
  function openSearchPopup() {
    const popup = $('#search-popup'); if (!popup) return;
    popup.hidden = false;
    const inp = $('#search-popup-input');
    if (inp) { inp.value = $('#symbol-input').value.trim(); inp.focus(); }
    runSearchQuery(inp ? inp.value : '');
    ensureSearchUniverse();
  }
  function closeSearchPopup() { const p = $('#search-popup'); if (p) p.hidden = true; }
  $('#search-open-btn')?.addEventListener('click', (e) => { e.preventDefault(); openSearchPopup(); });
  $('#symbol-input').addEventListener('focus', () => { if ($('#search-popup')?.hidden) openSearchPopup(); });
  $('#symbol-input').addEventListener('input', (e) => {
    const q = e.target.value.trim();
    if ($('#search-popup')?.hidden) openSearchPopup();
    const inp = $('#search-popup-input'); if (inp) inp.value = q;
    runSearchQuery(q);
  });
  $('#search-popup-input')?.addEventListener('input', (e) => runSearchQuery(e.target.value));
  $('#search-popup-close')?.addEventListener('click', closeSearchPopup);
  $('#search-popup')?.addEventListener('click', (e) => {
    const filter = e.target.closest('[data-market]');
    if (filter) {
      searchMarket = filter.dataset.market;
      document.querySelectorAll('.search-filters [data-market]').forEach((b) => b.classList.toggle('on', b === filter));
      renderSearchResults();
      return;
    }
    const row = e.target.closest('.search-result');
    if (row) { $('#symbol-input').value = row.dataset.symbol; closeSearchPopup(); loadSymbol(row.dataset.symbol, state.tf); }
  });
  ensureSearchUniverse();
  refreshWlSelect();
  // Repaint newly scrolled-in rows from the real quote cache immediately, then refresh them.
  let wlScrollTimer = null;
  $('#wl-list').addEventListener('scroll', () => {
    clearTimeout(wlScrollTimer);
    wlScrollTimer = setTimeout(() => {
      for (const sym of watchlist.visibleSymbols()) watchlist._paint(sym, true);
      pollQuotes();
    }, 80);
  }, { passive: true });
  $('#data-error-retry')?.addEventListener('click', () => {
    AM.clearCache();
    const p = activePane();
    if (p) loadPane(p, p.symbol, p.tf);
  });
  $('#data-error-daily')?.addEventListener('click', () => {
    const p = activePane();
    if (p) loadSymbol(p.symbol, '1D');
  });
  $('#news-refresh')?.addEventListener('click', () => loadNews(activePane()?.symbol, true));
  $('#news-close')?.addEventListener('click', closeNews);
  $('#news-modal')?.addEventListener('click', (e) => { if (e.target === $('#news-modal')) closeNews(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#news-modal')?.hidden) closeNews(); });
  $('#news-search')?.addEventListener('input', paintNews);
  $('#news-source')?.addEventListener('change', paintNews);
  $('#news-sort')?.addEventListener('change', paintNews);
  $('#wl-fund-btn')?.addEventListener('click', () => openFundamentals(activePane()?.symbol));
  $('#fund-close')?.addEventListener('click', closeFundamentals);
  $('#fund-modal')?.addEventListener('click', (e) => { if (e.target === $('#fund-modal')) closeFundamentals(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#fund-modal')?.hidden) closeFundamentals(); });
  $('#pf-close')?.addEventListener('click', closePortfolio);
  $('#pf-modal')?.addEventListener('click', (e) => { if (e.target === $('#pf-modal')) closePortfolio(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#pf-modal')?.hidden) closePortfolio(); });
  $('#pf-exec')?.addEventListener('click', pfExecuteTrade);
  $('#pf-reset')?.addEventListener('click', () => {
    if (!confirm('Reset the paper portfolio to starting capital and delete all paper trades?')) return;
    portfolio = { startingCash: PF_START, trades: [] };
    savePortfolio(); renderPortfolio(); showToast('Paper portfolio reset');
  });
  $('#cal-close')?.addEventListener('click', closeCalendar);
  $('#cal-modal')?.addEventListener('click', (e) => { if (e.target === $('#cal-modal')) closeCalendar(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#cal-modal')?.hidden) closeCalendar(); });
  $('#cal-refresh')?.addEventListener('click', () => loadCalendar(true));
  $('#cal-country')?.addEventListener('change', renderCalendar);
  $('#cal-imp')?.addEventListener('change', renderCalendar);
  $('#cal-upcoming')?.addEventListener('change', renderCalendar);
  $('#wl-list-select').addEventListener('change', (e) => {
    watchlist.setActiveList(e.target.value);
    refreshWlSelect();
    paintWlDetail(activePane()?.symbol);
    pollQuotes();
  });
  $('#wl-new').addEventListener('click', () => {
    const name = prompt('New watchlist name:', 'My List');
    if (name === null) return;
    if (watchlist.createList(name.trim() || 'New Watchlist')) { refreshWlSelect(); showToast('New watchlist created — add symbols below.'); }
    else showToast('Maximum 20 watchlists.');
  });
  $('#wl-rename').addEventListener('click', () => {
    const cur = watchlist.listsInfo().find((l) => l.id === watchlist.activeId);
    const name = prompt('Rename watchlist:', cur?.name || '');
    if (name) { watchlist.renameList(watchlist.activeId, name.trim()); refreshWlSelect(); }
  });
  $('#wl-delete').addEventListener('click', () => {
    if (watchlist.listsInfo().length <= 1) { showToast('Keep at least one watchlist.'); return; }
    const cur = watchlist.listsInfo().find((l) => l.id === watchlist.activeId);
    if (confirm(`Delete watchlist "${cur?.name}"?`)) {
      watchlist.deleteList(watchlist.activeId);
      refreshWlSelect(); pollQuotes();
      paintWlDetail(activePane()?.symbol);
    }
  });

  $('#wl-list').addEventListener('click', (e) => {
    const row = e.target.closest('.wl-row'); if (!row) return;
    if (e.target.closest('.wl-x')) { watchlist.remove(row.dataset.sym); refreshWlSelect(); return; }
    loadSymbol(row.dataset.sym, state.tf);
    if (isMobileLayout()) setWlDrawer(false);
  });

  /* ---------------- mobile layout: watchlist drawer + panel dismissal (Feature 11) ---------------- */
  const mobileMQ = window.matchMedia('(max-width: 820px), (max-height: 500px)');
  const isMobileLayout = () => mobileMQ.matches;
  const topPanelSelectors = ['#ind-panel', '#sync-panel', '#settings-panel', '#layouts-panel', '#templates-panel', '#export-panel'];
  function closeTopPanels(except) {
    for (const sel of topPanelSelectors) {
      if (sel === except) continue;
      const p = $(sel); if (p) p.hidden = true;
    }
    $('#sync-btn')?.setAttribute('aria-expanded', String(!$('#sync-panel')?.hidden));
  }
  function setWlDrawer(open) {
    const on = open == null ? !document.body.classList.contains('wl-open') : !!open;
    document.body.classList.toggle('wl-open', on);
    const bd = $('#wl-backdrop'); if (bd) bd.hidden = !on;
    const btn = $('#wl-drawer-btn'); if (btn) { btn.classList.toggle('on', on); btn.setAttribute('aria-expanded', String(on)); }
    if (on) closeTopPanels();
    return on;
  }
  $('#wl-drawer-btn')?.addEventListener('click', () => setWlDrawer());
  $('#wl-drawer-close')?.addEventListener('click', () => setWlDrawer(false));
  $('#wl-backdrop')?.addEventListener('click', () => setWlDrawer(false));
  // Any topbar dropdown opening (button, keyboard, context menu) closes the drawer.
  if (typeof MutationObserver === 'function') {
    const panelObserver = new MutationObserver(() => {
      if (topPanelSelectors.some((sel) => !$(sel)?.hidden)) setWlDrawer(false);
    });
    for (const sel of topPanelSelectors) {
      const el = $(sel); if (el) panelObserver.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    }
  }
  if (mobileMQ.addEventListener) mobileMQ.addEventListener('change', () => { if (!mobileMQ.matches) setWlDrawer(false); });
  // Tapping outside the topbar dismisses open dropdown panels, but the
  // full-screen search popup handles its own clicks.
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('#search-popup') || e.target.closest('#source-modal')) return;
    if (!e.target.closest('.topbar')) {
      closeTopPanels();
      const sp = $('#search-popup'); if (sp && !sp.hidden) sp.hidden = true;
      return;
    }
    // Interacting with another topbar control closes the mobile watchlist drawer.
    if (document.body.classList.contains('wl-open') && !e.target.closest('.ind-panel') && !e.target.closest('#wl-drawer-btn')) setWlDrawer(false);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (topPanelSelectors.some((sel) => !$(sel)?.hidden)) closeTopPanels();
    const sp = $('#search-popup'); if (sp && !sp.hidden) sp.hidden = true;
    if (document.body.classList.contains('wl-open')) setWlDrawer(false);
  });
  function capToast() {
    refreshWlSelect();
    if (watchlist.capped) showToast('Watchlist capped at 1000 symbols. Only visible rows repaint/poll, so it stays smooth — scroll to refresh off-screen rows.');
  }
  $('#wl-add-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#wl-add-input').value; if (!v.trim()) return;
    watchlist.add(v); $('#wl-add-input').value = ''; capToast();
  });
  $('#wl-import-btn').addEventListener('click', async () => {
    const added = watchlist.importText($('#wl-import-text').value);
    capToast();
    if (added.length) { $('#wl-import-text').value = ''; loadSymbol(added[0], state.tf); }
  });
  $('#wl-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const added = watchlist.importText(await f.text());
    capToast();
    if (added.length) loadSymbol(added[0], state.tf);
    e.target.value = '';
  });
  $('#wl-export').addEventListener('click', () => watchlist.exportTxt());
  $('#wl-filter')?.addEventListener('input', (e) => watchlist.setFilter(e.target.value));
  $('#wl-sort')?.addEventListener('change', (e) => watchlist.setSort(e.target.value));

  /* ---------------- Google Sheets -> watchlist sync ---------------- */
  // The sheet must be shared as "Anyone with the link can view"; the server
  // fetches it via /api/sheet and names are resolved to NSE symbols with Yahoo.
  const WLS_KEY = 'am-fast-wl-sync-v1';
  const PORTFOLIO_SHEET_LISTS = [
    { name: 'TOP STOCK', sheet: 'STOCKS' },
    { name: 'MF STOCKS', sheet: 'MF stock' },
  ];
  const wlsDefaults = () => ({
    enabled: true,
    lists: PORTFOLIO_SHEET_LISTS.map((x) => ({ ...x })),
    map: {},       // sheet company name -> NSE symbol
    synced: {},    // list name -> symbols written by the last sync
    lastSync: {},  // list name -> epoch ms
  });
  function normalizeWlSyncLists(lists) {
    const byName = new Map((Array.isArray(lists) ? lists : []).map((l) => [String(l?.name || ''), l]));
    // Keep the two portfolio lists wired to the requested sheet tabs.
    return PORTFOLIO_SHEET_LISTS.map((def) => {
      const prev = byName.get(def.name) || {};
      return { name: def.name, sheet: def.sheet, ...((prev && typeof prev === 'object') ? {} : {}) };
    });
  }
  function loadWlSync() {
    const base = wlsDefaults();
    try {
      const raw = JSON.parse(localStorage.getItem(WLS_KEY));
      if (raw && typeof raw === 'object') {
        const merged = { ...base, ...raw, map: { ...(raw.map || {}) }, synced: { ...(raw.synced || {}) }, lastSync: { ...(raw.lastSync || {}) } };
        merged.lists = normalizeWlSyncLists(raw.lists || merged.lists);
        return merged;
      }
    } catch { /* defaults */ }
    return base;
  }
  let wlSync = loadWlSync();
  function saveWlSync() { try { localStorage.setItem(WLS_KEY, JSON.stringify(wlSync)); } catch { /* ignore */ } }
  function wlSyncStatusText() {
    const parts = wlSync.lists.map((l) => {
      const at = wlSync.lastSync[l.name];
      return at ? `${l.name}: ${new Date(at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : null;
    }).filter(Boolean);
    return parts.length ? 'Last sync · ' + parts.join(' · ') : 'Not synced yet';
  }
  function paintWlSyncStatus(msg) {
    const el = $('#wlsync-status'); if (!el) return;
    el.textContent = msg || wlSyncStatusText();
    const auto = $('#wlsync-auto'); if (auto) auto.checked = !!wlSync.enabled;
  }
  async function resolveSheetName(name) {
    if (wlSync.map[name]) return wlSync.map[name];
    // Try the dedicated resolver first (NSE/Yahoo/TradingView web search), then
    // fall back to the legacy ISM search. Cache hits/misses by original name.
    const queries = [name, name.replace(/\([^)]*\)/g, ' ').replace(/[.\-_,]/g, ' ').replace(/\s+/g, ' ').trim()].filter((v, i, a) => v && a.indexOf(v) === i);
    for (const q of queries) {
      try {
        const r = await fetch('/api/resolve?name=' + encodeURIComponent(q));
        const j = await r.json().catch(() => ({}));
        if (j?.symbol) { wlSync.map[name] = j.symbol; return j.symbol; }
      } catch { /* try next */ }
    }
    for (const q of queries) {
      try {
        const r = await fetch('/api/ism/search?q=' + encodeURIComponent(q));
        const j = await r.json().catch(() => ({}));
        const hit = (j.results || []).find((x) => x.symbol);
        if (hit) { wlSync.map[name] = hit.symbol; return hit.symbol; }
      } catch { /* leave unresolved */ }
    }
    return null;
  }
  let wlSyncRunning = false;
  async function runWatchlistSync(opts = {}) {
    if (wlSyncRunning) return { busy: true };
    if (!wlSync.enabled && !opts.force) return { disabled: true };
    wlSyncRunning = true;
    const activeBefore = watchlist.activeId;
    const out = { lists: {}, errors: [] };
    try {
      paintWlSyncStatus('Syncing…');
      for (const cfg of wlSync.lists) {
        try {
          let rows;
          if (opts.override && Array.isArray(opts.override[cfg.name])) rows = opts.override[cfg.name].map((v) => [v]);
          else {
            const r = await fetch('/api/sheet?sheet=' + encodeURIComponent(cfg.sheet));
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(j.error || ('sheet HTTP ' + r.status));
            rows = j.rows || [];
          }
          const names = [...new Set(rows.map((row) => String(row?.[0] ?? '').trim()).filter((v) => v && !/^stock(\s*name)?$/i.test(v)))];
          let lookups = 0;
          const symbols = [];
          for (const name of names) {
            let sym = wlSync.map[name];
            if (!sym && lookups < 200) { lookups++; sym = await resolveSheetName(name); }
            if (sym) symbols.push(sym);
          }
          let list = watchlist.lists.find((l) => l.name === cfg.name);
          if (!list) { watchlist.createList(cfg.name); list = watchlist.lists.find((l) => l.name === cfg.name); }
          else watchlist.setActiveList(list.id);
          if (!list) throw new Error('could not create list');
          const prev = Array.isArray(wlSync.synced[cfg.name]) ? wlSync.synced[cfg.name] : [];
          const manual = watchlist.symbols.filter((s) => !prev.includes(s));
          const total = watchlist.setSymbols([...symbols, ...manual]);
          wlSync.synced[cfg.name] = symbols;
          wlSync.lastSync[cfg.name] = Date.now();
          out.lists[cfg.name] = { names: names.length, resolved: symbols.length, kept: manual.length, total };
        } catch (e) {
          out.errors.push(`${cfg.name}: ${e.message || e}`);
        }
      }
      saveWlSync();
      if (watchlist.lists.some((l) => l.id === activeBefore)) watchlist.setActiveList(activeBefore);
      refreshWlSelect();
      pollQuotes();
      paintWlSyncStatus(out.errors.length ? 'Sync failed · ' + out.errors[0] : wlSyncStatusText());
      return out;
    } finally {
      wlSyncRunning = false;
    }
  }
  $('#wlsync-now')?.addEventListener('click', () => runWatchlistSync({ force: true }));
  $('#wlsync-auto')?.addEventListener('change', (e) => { wlSync.enabled = e.target.checked; saveWlSync(); paintWlSyncStatus(); });
  paintWlSyncStatus();
  setTimeout(() => {
    const stale = wlSync.lists.some((l) => Date.now() - (wlSync.lastSync[l.name] || 0) > 60 * 1000);
    if (wlSync.enabled && stale) runWatchlistSync();
  }, 2500);
  setInterval(() => { if (!document.hidden && wlSync.enabled) runWatchlistSync(); }, 15 * 60 * 1000);

  /* ---------------- toolbar wiring ---------------- */
  $('#symbol-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#symbol-input').value.trim(); if (!v) return;
    loadSymbol(v, state.tf);
  });
  const tfBtn = $('#tf-btn'), tfMenu = $('#tf-menu');
  function setTfMenu(open) {
    if (!tfBtn || !tfMenu) return;
    tfMenu.hidden = !open;
    tfBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      // Anchor to the button but clamp inside the viewport (works on mobile
      // where the selector wraps to its own row and near the screen edge).
      const r = tfBtn.getBoundingClientRect();
      const mw = Math.min(256, window.innerWidth - 16);
      let left = Math.min(r.left, window.innerWidth - 8 - mw);
      left = Math.max(8, left);
      tfMenu.style.position = 'fixed';
      tfMenu.style.left = left + 'px';
      tfMenu.style.right = 'auto';
      tfMenu.style.top = Math.round(r.bottom + 6) + 'px';
      tfMenu.style.width = mw + 'px';
      tfMenu.style.maxHeight = Math.max(160, window.innerHeight - r.bottom - 16) + 'px';
      const cur = tfMenu.querySelector('[data-tf].on') || tfMenu.querySelector('[data-tf]:not(:disabled)');
      cur?.focus({ preventScroll: true });
    }
  }
  window.addEventListener('resize', () => { if (tfMenu && !tfMenu.hidden) setTfMenu(false); });
  tfBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setTfMenu(tfMenu.hidden);
  });
  tfMenu?.addEventListener('keydown', (e) => {
    const items = [...tfMenu.querySelectorAll('[data-tf]:not(:disabled)')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1 + items.length) % items.length]?.focus(); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1]?.focus(); }
  });
  document.addEventListener('click', (e) => {
    if (!tfMenu || tfMenu.hidden) return;
    if (e.target.closest && e.target.closest('#tf-group')) return;
    setTfMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && tfMenu && !tfMenu.hidden) { setTfMenu(false); tfBtn?.focus(); }
  });
  $('#tf-group').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tf]'); if (!b || b.disabled) return;
    const tf = b.dataset.tf;
    const p = activePane(); if (!p) return;
    setTfMenu(false);
    p.tf = tf; state.tf = tf;
    syncTfUi();
    // Timeframe sync OFF: only the active chart changes interval.
    loadPane(p, p.symbol, tf);
    if (sync.timeframe) syncTimeframeToAll(tf);
  });
  /* ---- top-bar Menu button: News, Portfolio, Calendar, Alerts, Replay, Pine Editor ----
     One button opens the menu; every option opens its own full-page area. */
  const extraBtn = $('#extra-menu-btn'), extraMenu = $('#extra-menu');
  function placeExtraMenu() {
    if (!extraBtn || !extraMenu || extraMenu.hidden) return;
    const r = extraBtn.getBoundingClientRect();
    const mw = extraMenu.offsetWidth, mh = extraMenu.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    // Fixed coordinates: escapes the mobile strip's horizontal scroll clipping
    // and is clamped so the menu never sits past a viewport edge.
    extraMenu.style.position = 'fixed';
    extraMenu.style.right = 'auto';
    extraMenu.style.left = Math.max(8, Math.min(vw - mw - 8, r.right - mw)) + 'px';
    let top = r.bottom + 6;
    if (top + mh > vh - 8) top = Math.max(8, r.top - mh - 6);
    extraMenu.style.top = top + 'px';
  }
  function closeExtraMenu() {
    if (!extraMenu || extraMenu.hidden) return;
    extraMenu.hidden = true;
    extraBtn?.setAttribute('aria-expanded', 'false');
  }
  function openExtraMenu() {
    if (!extraMenu) return;
    extraMenu.hidden = false;
    placeExtraMenu();
    extraBtn?.setAttribute('aria-expanded', 'true');
  }
  extraBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (extraMenu && extraMenu.hidden) openExtraMenu(); else closeExtraMenu();
  });
  extraMenu?.addEventListener('click', (e) => {
    const opt = e.target.closest('[data-action]');
    if (!opt) return;
    closeExtraMenu();
    openFeaturePage(opt.dataset.action);
  });
  document.addEventListener('pointerdown', (e) => {
    if (extraMenu && !extraMenu.hidden && !(e.target.closest && e.target.closest('#extra-menu-btn, #extra-menu'))) closeExtraMenu();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && extraMenu && !extraMenu.hidden) { closeExtraMenu(); extraBtn?.focus(); } });
  window.addEventListener('resize', closeExtraMenu);

  function openFeaturePage(action) {
    if (action === 'news') openNews();
    else if (action === 'portfolio') openPortfolio();
    else if (action === 'calendar') openCalendar();
    else if (action === 'alerts') openAlertsPage();
    else if (action === 'replay') openReplayPage();
    else if (action === 'pine') openPinePage();
  }

  /* ---- Alerts page: re-hosts the existing Alerts section (same DOM, same listeners) ---- */
  const alertsSection = $('#alerts-section');
  const alertsHome = document.createComment('alerts-section-home');
  if (alertsSection?.parentNode) alertsSection.parentNode.insertBefore(alertsHome, alertsSection);
  function openAlertsPage() {
    const page = $('#alerts-page'), body = $('#alerts-page-body');
    if (!page || !body || !alertsSection) return;
    if (alertsSection.parentNode !== body) body.appendChild(alertsSection);
    page.hidden = false;
    const sub = $('#alerts-page-sub');
    if (sub) sub.textContent = `Alerts for ${activePane()?.symbol || 'the active chart'} — price, % change, RSI, EMA and SMA conditions, checked live in this browser and saved locally.`;
    renderAlerts();
  }
  function closeAlertsPage() {
    const page = $('#alerts-page');
    if (page) page.hidden = true;
    if (alertsSection && alertsHome.parentNode) alertsHome.parentNode.insertBefore(alertsSection, alertsHome.nextSibling);
  }
  $('#alerts-page-close')?.addEventListener('click', closeAlertsPage);

  /* ---- Replay page: pick start bar + speed, then replay on the active chart ---- */
  function replayPageStartLabel() {
    const p = activePane(), slider = $('#replay-page-start'), out = $('#replay-page-start-val');
    if (!slider || !out) return;
    const n = +slider.value || 0;
    out.textContent = p?.candles?.length ? `bar ${n} / ${p.candles.length}` : '—';
  }
  function paintReplayPage() {
    const p = activePane();
    const slider = $('#replay-page-start'), sym = $('#replay-page-sym'), bars = $('#replay-page-bars');
    const status = $('#replay-page-status'), startBtn = $('#replay-page-start-btn'), stopBtn = $('#replay-page-stop-btn');
    const len = p?.candles?.length || 0;
    if (sym) sym.textContent = p ? `${p.symbol} · ${p.tf}` : 'No active chart';
    if (bars) bars.textContent = len ? `${len} bars` : 'No bars loaded yet';
    if (slider) {
      const lo = len ? Math.min(10, len) : 10;
      slider.min = String(lo);
      slider.max = String(Math.max(lo, len));
      const cur = state.replay.on && len ? state.replay.idx : Math.round(len * 0.6);
      const want = len ? Math.max(lo, Math.min(len, cur)) : lo;
      slider.value = String(want);
      slider.disabled = len < 11;
    }
    if (status) status.textContent = !len ? 'Load a chart first' : state.replay.on ? `Replaying · bar ${state.replay.idx} / ${len}${state.replay.playing ? ' (playing)' : ''}` : 'Not replaying';
    if (startBtn) {
      startBtn.disabled = len < 11;
      startBtn.textContent = state.replay.on ? '↺ Restart replay' : '▶ Start replay';
    }
    if (stopBtn) stopBtn.hidden = !state.replay.on;
    const sp = $('#replay-page-speed');
    if (sp) sp.value = String(state.replay.speed || 1);
    replayPageStartLabel();
  }
  function openReplayPage() {
    const page = $('#replay-page'); if (!page) return;
    page.hidden = false;
    paintReplayPage();
  }
  function closeReplayPage() { const page = $('#replay-page'); if (page) page.hidden = true; }
  $('#replay-page-close')?.addEventListener('click', closeReplayPage);
  $('#replay-page-start')?.addEventListener('input', replayPageStartLabel);
  $('#replay-page-speed')?.addEventListener('change', (e) => {
    const sp = parseFloat(e.target.value) || 1;
    state.replay.speed = sp;
    const barSpeed = $('#replay-speed'); if (barSpeed) barSpeed.value = String(sp);
    if (state.replay.playing) startReplayTimer();
  });
  $('#replay-page-start-btn')?.addEventListener('click', () => {
    const p = activePane();
    if (!p || !p.candles?.length) { showToast('Load a chart first'); return; }
    const slider = $('#replay-page-start');
    const idx = Math.max(10, Math.min(p.candles.length, Math.round(+slider?.value || p.candles.length)));
    const sp = parseFloat($('#replay-page-speed')?.value) || 1;
    state.replay.speed = sp;
    const barSpeed = $('#replay-speed'); if (barSpeed) barSpeed.value = String(sp);
    closeReplayPage();
    if (enterReplay(idx)) showToast(`Replay started at bar ${state.replay.idx}/${p.candles.length} — use the Replay bar under the chart`);
  });
  $('#replay-page-stop-btn')?.addEventListener('click', () => { closeReplayPage(); leaveReplay(); showToast('Replay ended — full chart restored'); });

  /* ---- Pine Editor page ---- */
  function openPinePage() {
    const panel = $('#pine-panel'); if (!panel) return;
    panel.hidden = false;
    const code = $('#pine-code'); if (code) code.focus();
  }
  function closePinePage() { const panel = $('#pine-panel'); if (panel) panel.hidden = true; }
  $('#pine-close')?.addEventListener('click', closePinePage);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#alerts-page')?.hidden) closeAlertsPage();
    else if (!$('#replay-page')?.hidden) closeReplayPage();
    else if (!$('#pine-panel')?.hidden) closePinePage();
  });
  const layoutGroup = $('#layout-group'); if (layoutGroup) layoutGroup.addEventListener('click', (e) => {
    const b = e.target.closest('[data-layout]'); if (b) setLayout(+b.dataset.layout);
  });
  $('#layout-count')?.addEventListener('change', (e) => setLayout(+e.target.value));
  /* 10Y view: ~10 years of real weekly bars fitted into one chart. */
  $('#btn-10y')?.addEventListener('click', async () => {
    const p = activePane(); if (!p) return;
    p._fitOnLoad = true;
    await loadSymbol(p.symbol, '1W');
    if (p.candles.length) {
      const from = new Date(p.candles[0].t * 1000).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
      showToast(`10Y view — ${p.candles.length} real weekly bars (${from} – now) in one chart`);
    }
  });

  /* ---- sidebar width splitter (persisted) ---- */
  const layoutEl = document.querySelector('.layout');
  if (savedSize.sideW) layoutEl.style.setProperty('--side-w', savedSize.sideW + 'px');
  const sideSplitter = $('#splitter-v');
  sideSplitter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { sideSplitter.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    const startX = e.clientX;
    const startW = parseFloat(getComputedStyle(layoutEl).getPropertyValue('--side-w')) || 300;
    const move = (ev) => {
      const w = Math.min(560, Math.max(180, startW - (ev.clientX - startX)));
      layoutEl.style.setProperty('--side-w', w + 'px');
      if (!move._raf) move._raf = requestAnimationFrame(() => {
        move._raf = 0;
        for (const p of panes) { p.chart.resize(); p.chart.dirty = true; }
      });
    };
    const up = () => {
      savedSize.sideW = parseFloat(layoutEl.style.getPropertyValue('--side-w')) || 300;
      saveChartSize();
      sideSplitter.removeEventListener('pointermove', move);
      sideSplitter.removeEventListener('pointerup', up);
    };
    sideSplitter.addEventListener('pointermove', move);
    sideSplitter.addEventListener('pointerup', up);
  });
  const sideSectionDefaults = { detail: 155, alerts: 180, import: 165 };
  const sideSectionKeys = { detail: 'sideDetailH', alerts: 'sideAlertsH', import: 'sideImportH' };
  for (const [name, fallback] of Object.entries(sideSectionDefaults)) {
    const value = Number(savedSize[sideSectionKeys[name]]) || fallback;
    layoutEl.style.setProperty(`--side-${name}-h`, value + 'px');
  }
  document.querySelectorAll('[data-side-resize]').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const name = handle.dataset.sideResize;
      const cssName = `--side-${name}-h`;
      const startY = e.clientY;
      const startH = parseFloat(getComputedStyle(layoutEl).getPropertyValue(cssName)) || sideSectionDefaults[name];
      handle.classList.add('dragging');
      try { handle.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      const move = (ev) => {
        const max = name === 'detail' ? 360 : name === 'alerts' ? 320 : 340;
        // The handle sits above the section, so dragging up grows it.
        const height = Math.min(max, Math.max(90, startH - (ev.clientY - startY)));
        layoutEl.style.setProperty(cssName, height + 'px');
        for (const p of panes) { p.chart.resize(); p.chart.dirty = true; }
      };
      const up = () => {
        const height = parseFloat(getComputedStyle(layoutEl).getPropertyValue(cssName)) || startH;
        savedSize[sideSectionKeys[name]] = height;
        saveChartSize();
        if (name === 'detail') syncDetailSizeControl(height);
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      // Keyboard: focus the separator and use ↑/↓ (12 px steps, same limits).
      handle.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const name = handle.dataset.sideResize;
        const cssName = `--side-${name}-h`;
        const cur = parseFloat(getComputedStyle(layoutEl).getPropertyValue(cssName)) || sideSectionDefaults[name];
        const max = name === 'detail' ? 360 : name === 'alerts' ? 320 : 340;
        const height = Math.min(max, Math.max(90, cur + (e.key === 'ArrowUp' ? 12 : -12)));
        layoutEl.style.setProperty(cssName, height + 'px');
        savedSize[sideSectionKeys[name]] = height;
        saveChartSize();
        if (name === 'detail') syncDetailSizeControl(height);
        for (const p of panes) { p.chart.resize(); p.chart.dirty = true; }
      });
      handle.addEventListener('dblclick', () => {
        const name = handle.dataset.sideResize;
        layoutEl.style.setProperty(`--side-${name}-h`, sideSectionDefaults[name] + 'px');
        savedSize[sideSectionKeys[name]] = sideSectionDefaults[name];
        saveChartSize();
        if (name === 'detail') syncDetailSizeControl(sideSectionDefaults[name]);
        for (const p of panes) { p.chart.resize(); p.chart.dirty = true; }
      });
    });
  });
  /* stock-info height control (settings) mirrors the drag handle */
  function syncDetailSizeControl(h) {
    const v = Math.round(h);
    const sl = $('#side-detail-size'); if (sl) sl.value = String(v);
    const lbl = $('#side-detail-size-val'); if (lbl) lbl.textContent = v + ' px';
  }
  {
    const slider = $('#side-detail-size');
    const cur = Number(savedSize.sideDetailH) || sideSectionDefaults.detail;
    syncDetailSizeControl(cur);
    slider?.addEventListener('input', (e) => {
      const v = Math.max(90, Math.min(360, Number(e.target.value) || sideSectionDefaults.detail));
      layoutEl.style.setProperty('--side-detail-h', v + 'px');
      syncDetailSizeControl(v);
      savedSize.sideDetailH = v; saveChartSize();
      for (const p of panes) { p.chart.resize(); p.chart.dirty = true; }
    });
  }
  document.querySelectorAll('[data-ind]').forEach((cb) => cb.addEventListener('change', () => {
    const key = cb.dataset.ind;
    const a = activePane();
    if (key === 'volume') {
      // Volume visibility is a chart setting shared by all charts.
      if (a) a.enabled.volume = cb.checked;
      for (const p of panes) p.enabled.volume = cb.checked;
      $('#set-volume').checked = cb.checked;
      applyChartSettings();
      return;
    }
    if (!a) return;
    a.enabled[key] = cb.checked;
    const targets = sync.indicators ? panes.slice() : [a];
    if (sync.indicators) for (const p of panes) {
      p.enabled[key] = cb.checked;
      if (p !== a) p.version++;
    }
    a.version++;
    targets.forEach(recomputePane);
  }));
  $('#remove-indicators')?.addEventListener('click', () => {
    const hadPine = panes.some((p) => p.pineOn && state.pineScripts.length);
    removeAllIndicators();
    state.pineScripts = [];
    state.pineCache.clear();
    savePineScripts();
    renderPineChips();
    if (hadPine) { panes.forEach((p) => { p.version++; recomputePane(p); }); }
    pineStatus('All built-in indicators and Pine scripts removed.');
  });

  let currentTool = '';
  function setTool(mode, label) {
    currentTool = mode;
    for (const p of panes) {
      p.chart.drawingMode = p === activePane() ? mode : '';
      p.chart._pendingPoints = []; p.chart._brushPoints = null; p.chart._brushActive = false;
      p.chart.dirty = true;
    }
    document.querySelectorAll('.rail button[data-tool], #draw-palette button[data-tool], #float-drawbar button[data-tool]').forEach((b) => {
      const on = b.dataset.tool === mode;
      b.classList.toggle('on', on);
      if (b.closest('#float-drawbar')) b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#draw-toggle')?.classList.toggle('on', !!mode && mode !== 'select');
  }
  function syncRailToggles() {
    $('#rail-magnet')?.classList.toggle('on', $('#opt-magnet').checked);
    $('#rail-lock')?.classList.toggle('on', $('#opt-lock').checked);
    $('#rail-hide')?.classList.toggle('on', $('#opt-hide').checked);
    $('#rail-keep')?.classList.toggle('on', !!state.keepDrawing);
  }
  // left rail: drawing tools + toggles (palette checkboxes remain the source of truth)
  document.querySelector('.rail')?.addEventListener('click', (e) => {
    if (e.target.closest('#rail-keep')) {
      state.keepDrawing = !state.keepDrawing;
      savedSize.keepDrawing = state.keepDrawing; saveChartSize();
      syncRailToggles();
      showToast(state.keepDrawing ? '📌 Keep drawing ON — tool stays active after drawing (Esc to exit)' : 'Keep drawing OFF');
      return;
    }
    const tgl = e.target.closest('#rail-magnet,#rail-lock,#rail-hide');
    if (tgl) {
      const map = { 'rail-magnet': '#opt-magnet', 'rail-lock': '#opt-lock', 'rail-hide': '#opt-hide' };
      $(map[tgl.id]).click();
      return;
    }
    if (e.target.closest('#rail-clear')) {
      const p = activePane();
      if (p) { p.chart.setDrawings([]); applyDrawings(p.symbol, [], p); }
      return;
    }
    if (e.target.closest('#draw-toggle')) { const pal = $('#draw-palette'); const opening = pal.hidden; pal.hidden = !pal.hidden; if (opening) applyPopupPos(pal, $('#chart-wrap')); return; }
    const b = e.target.closest('[data-tool]'); if (!b) return;
    setTool(currentTool === b.dataset.tool ? '' : b.dataset.tool, b.title || b.dataset.tool);
  });
  $('#draw-palette').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]'); if (!b) return;
    const label = b.textContent.replace(/^[^\w]+/, '').trim().split(' (')[0];
    setTool(currentTool === b.dataset.tool ? '' : b.dataset.tool, label);
    $('#draw-palette').hidden = true;
  });

  /* ---- floating drawing toolbar (draggable pill on the chart; tools editable) ---- */
  const FDB_KEY = 'am-fast-drawbar-v1';
  const FDB_DEFAULT_TOOLS = ['hline', 'trend', 'brush', 'rect'];
  const FDB_TOOLS = [
    { tool: 'trend', label: 'Trend Line' },
    { tool: 'ray', label: 'Ray' },
    { tool: 'extended', label: 'Extended Line' },
    { tool: 'hline', label: 'Horizontal Line' },
    { tool: 'vline', label: 'Vertical Line' },
    { tool: 'channel', label: 'Parallel Channel' },
    { tool: 'pitchfork', label: 'Pitchfork' },
    { tool: 'fib', label: 'Fib Retracement' },
    { tool: 'fibext', label: 'Fib Extension' },
    { tool: 'rect', label: 'Rectangle' },
    { tool: 'triangle', label: 'Triangle' },
    { tool: 'ellipse', label: 'Ellipse' },
    { tool: 'pricerange', label: 'Price Range' },
    { tool: 'daterange', label: 'Date Range' },
    { tool: 'long', label: 'Long Position' },
    { tool: 'short', label: 'Short Position' },
    { tool: 'brush', label: 'Brush' },
    { tool: 'text', label: 'Text' },
    { tool: 'arrowUp', label: 'Arrow Up' },
    { tool: 'arrowDown', label: 'Arrow Down' },
    { tool: 'arrowLeft', label: 'Arrow Left' },
    { tool: 'arrowRight', label: 'Arrow Right' },
    { tool: 'select', label: 'Cursor / Select' },
    { tool: 'zoom', label: 'Zoom' },
  ];
  const FDB_TOOL_MAP = new Map(FDB_TOOLS.map((t) => [t.tool, t]));
  function fdbSvg(body) {
    return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }
  const FDB_ICONS = {
    trend: '<path d="M5 18 L19 6"/><circle cx="5" cy="18" r="1.7" fill="currentColor" stroke="none"/><circle cx="19" cy="6" r="1.7" fill="currentColor" stroke="none"/>',
    ray: '<path d="M5 18 L20 5"/><path d="M14 5 H20 V11"/><circle cx="5" cy="18" r="1.7" fill="currentColor" stroke="none"/>',
    extended: '<path d="M3 20 L21 4"/><circle cx="9" cy="14.1" r="1.6" fill="currentColor" stroke="none"/><circle cx="15" cy="9.4" r="1.6" fill="currentColor" stroke="none"/>',
    hline: '<path d="M3 12 H21"/><circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none"/>',
    vline: '<path d="M12 3 V21"/><circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none"/>',
    channel: '<path d="M4 15 L15 4"/><path d="M9 20 L20 9"/>',
    pitchfork: '<path d="M4 19 L9 14"/><path d="M8 19 L13 6"/><path d="M12 19 L20 9"/>',
    fib: '<path d="M4 5 H20"/><path d="M4 9.5 H20"/><path d="M4 14.5 H20"/><path d="M4 19 H20"/>',
    fibext: '<path d="M4 6 H13"/><path d="M4 12 H20"/><path d="M4 18 H16"/>',
    rect: '<rect x="4" y="6" width="16" height="12" rx="1.5"/>',
    triangle: '<path d="M12 4 L20 19 H4 Z"/>',
    ellipse: '<ellipse cx="12" cy="12" rx="8" ry="6"/>',
    pricerange: '<path d="M8 7 V17 M5.5 7 H10.5 M5.5 17 H10.5"/><path d="M16 9 V15 M14 9 H18 M14 15 H18"/>',
    daterange: '<path d="M5 8 V16 M19 8 V16"/><path d="M8 12 H16 M13 9 L16 12 L13 15"/>',
    long: '<rect x="4" y="6" width="16" height="12" rx="1.5"/><path d="M8 12 H15 M12 9 L15 12 L12 15"/>',
    short: '<rect x="4" y="6" width="16" height="12" rx="1.5"/><path d="M9 12 H16 M12 9 L9 12 L12 15"/>',
    brush: '<path d="M5 19 C8 15 11 17 13 12 L19 5"/><circle cx="5" cy="19" r="1.5" fill="currentColor" stroke="none"/>',
    text: '<path d="M6 6 H18 M12 6 V19"/>',
    arrowUp: '<path d="M12 20 V5 M6 11 L12 5 L18 11"/>',
    arrowDown: '<path d="M12 4 V19 M6 13 L12 19 L18 13"/>',
    arrowLeft: '<path d="M20 12 H4 M10 6 L4 12 L10 18"/>',
    arrowRight: '<path d="M4 12 H20 M14 6 L20 12 L14 18"/>',
    select: '<path d="M6 3 L18 12 L12.6 13.2 L15 19.5 L12.6 20.6 L10.2 14.2 L6 17.5 Z"/>',
    zoom: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15 L20 20"/>',
  };
  function fdbIcon(tool) { return fdbSvg(FDB_ICONS[tool] || FDB_ICONS.trend); }
  function loadDrawBar() {
    try {
      const raw = JSON.parse(localStorage.getItem(FDB_KEY));
      const pos = raw && raw.pos && Number.isFinite(raw.pos.left) && Number.isFinite(raw.pos.top)
        ? { left: raw.pos.left, top: raw.pos.top } : null;
      const tools = Array.isArray(raw?.tools) ? [...new Set(raw.tools.filter((t) => FDB_TOOL_MAP.has(t)))] : [];
      return { pos, tools };
    } catch { return { pos: null, tools: [] }; }
  }
  const fdb = loadDrawBar();
  if (!fdb.tools.length) fdb.tools = [...FDB_DEFAULT_TOOLS];
  function saveDrawBar() { try { localStorage.setItem(FDB_KEY, JSON.stringify({ pos: fdb.pos, tools: fdb.tools })); } catch { /* ignore */ } }
  function fdbBounds() {
    const bar = $('#float-drawbar'), wrap = $('#chart-wrap');
    if (!bar || !wrap) return null;
    const ww = wrap.clientWidth, wh = wrap.clientHeight, w = bar.offsetWidth, h = bar.offsetHeight;
    if (!ww || !wh || !w || !h) return null;
    return { bar, wrap, ww, wh, w, h };
  }
  /* Clamp inside #chart-wrap. With no saved position the bar sits near the
     horizontal centre, ~24% down from the top of the chart. */
  function clampDrawBar(pos) {
    const b = fdbBounds(); if (!b || b.bar.hidden) return;
    const src = pos || fdb.pos;
    let left, top;
    if (src) { left = src.left; top = src.top; }
    else { left = (b.ww - b.w) / 2; top = b.wh * 0.24; }
    const maxL = Math.max(4, b.ww - b.w - 4), maxT = Math.max(4, b.wh - b.h - 4);
    left = Math.min(maxL, Math.max(4, left)); top = Math.min(maxT, Math.max(4, top));
    b.bar.style.left = Math.round(left) + 'px';
    b.bar.style.top = Math.round(top) + 'px';
  }
  function renderFdbEditor() {
    const host = $('#fdb-editor-list'); if (!host) return;
    host.innerHTML = '';
    for (const t of FDB_TOOLS) {
      const on = fdb.tools.includes(t.tool);
      const lab = document.createElement('label'); lab.classList.toggle('on', on);
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = on; cb.dataset.fdbTool = t.tool;
      const ic = document.createElement('span'); ic.className = 'fdb-ic'; ic.innerHTML = fdbIcon(t.tool);
      const nm = document.createElement('span'); nm.className = 'fdb-tool-name'; nm.textContent = t.label;
      lab.append(cb, ic, nm); host.appendChild(lab);
    }
    const cnt = $('#fdb-count'); if (cnt) cnt.textContent = `${fdb.tools.length} of ${FDB_TOOLS.length} shown`;
  }
  function renderDrawBar() {
    const host = $('#fdb-tools'); if (!host) return;
    host.innerHTML = '';
    for (const tool of fdb.tools) {
      const t = FDB_TOOL_MAP.get(tool); if (!t) continue;
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.tool = tool; b.title = t.label; b.setAttribute('aria-label', t.label);
      const on = currentTool === tool;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.innerHTML = fdbIcon(tool);
      host.appendChild(b);
    }
    renderFdbEditor();
    positionFdbEditor();
  }
  function positionFdbEditor() {
    const ed = $('#fdb-editor'), bar = $('#float-drawbar'), wrap = $('#chart-wrap');
    if (!ed || ed.hidden || !bar || !wrap) return;
    ed.classList.remove('up'); ed.style.left = '0px';
    const br = bar.getBoundingClientRect(), wr = wrap.getBoundingClientRect(), er = ed.getBoundingClientRect();
    if (er.bottom > wr.bottom - 6 && br.top - wr.top > er.height + 14) ed.classList.add('up');
    let left = 0;
    if (er.right > wr.right - 6) left = Math.min(0, wr.right - 6 - er.right);
    if (er.left + left < wr.left + 6) left = wr.left + 6 - er.left;
    ed.style.left = Math.round(left) + 'px';
  }
  function setFdbEditor(open) {
    const ed = $('#fdb-editor'), btn = $('#fdb-edit'); if (!ed) return;
    const on = open == null ? ed.hidden : !!open;
    ed.hidden = !on;
    btn?.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (on) { renderFdbEditor(); positionFdbEditor(); }
  }
  $('#fdb-handle')?.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    const bar = $('#float-drawbar'), wrap = $('#chart-wrap'); if (!bar || !wrap) return;
    e.preventDefault();
    const wr = wrap.getBoundingClientRect(), br = bar.getBoundingClientRect();
    const drag = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: br.left - wr.left, oy: br.top - wr.top, w: br.width, h: br.height, moved: false };
    const handle = e.currentTarget;
    try { handle.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    bar.classList.add('dragging');
    const move = (ev) => {
      if (ev.pointerId !== drag.id) return;
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
      drag.moved = true;
      const maxL = Math.max(4, wrap.clientWidth - drag.w - 4), maxT = Math.max(4, wrap.clientHeight - drag.h - 4);
      const left = Math.min(maxL, Math.max(4, drag.ox + dx)), top = Math.min(maxT, Math.max(4, drag.oy + dy));
      fdb.pos = { left, top };
      bar.style.left = Math.round(left) + 'px'; bar.style.top = Math.round(top) + 'px';
      positionFdbEditor();
    };
    const end = (ev) => {
      if (ev && ev.pointerId !== drag.id) return;
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      bar.classList.remove('dragging');
      if (drag.moved) { saveDrawBar(); clampDrawBar(); }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  });
  $('#fdb-tools')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tool]'); if (!b) return;
    const tool = b.dataset.tool;
    setTool(currentTool === tool ? '' : tool, FDB_TOOL_MAP.get(tool)?.label || tool);
  });
  $('#fdb-edit')?.addEventListener('click', (e) => { e.stopPropagation(); setFdbEditor(); });
  $('#fdb-editor-close')?.addEventListener('click', () => setFdbEditor(false));
  $('#fdb-done')?.addEventListener('click', () => setFdbEditor(false));
  $('#fdb-editor-list')?.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-fdb-tool]'); if (!cb) return;
    const tool = cb.dataset.fdbTool; if (!FDB_TOOL_MAP.has(tool)) return;
    if (cb.checked) {
      if (!fdb.tools.includes(tool)) fdb.tools.push(tool);
    } else {
      if (fdb.tools.length <= 1) { cb.checked = true; showToast('Keep at least one tool in the floating bar'); return; }
      fdb.tools = fdb.tools.filter((t) => t !== tool);
      if (currentTool === tool) setTool('');
    }
    saveDrawBar(); renderDrawBar();
  });
  $('#fdb-reset')?.addEventListener('click', () => {
    fdb.tools = [...FDB_DEFAULT_TOOLS];
    if (currentTool && !fdb.tools.includes(currentTool)) setTool('');
    saveDrawBar(); renderDrawBar(); clampDrawBar();
    showToast('Floating bar tools reset to defaults');
  });
  $('#fdb-reset-pos')?.addEventListener('click', () => {
    fdb.pos = null; saveDrawBar(); clampDrawBar(); positionFdbEditor();
    showToast('Floating bar moved back to its default spot');
  });
  document.addEventListener('pointerdown', (e) => {
    const ed = $('#fdb-editor'); if (!ed || ed.hidden) return;
    if (!e.target.closest || !e.target.closest('#float-drawbar')) setFdbEditor(false);
  }, true);
  window.addEventListener('resize', () => clampDrawBar());
  if (typeof ResizeObserver === 'function') {
    const cw = $('#chart-wrap');
    if (cw) new ResizeObserver(() => clampDrawBar()).observe(cw);
  }
  $('#opt-magnet').addEventListener('change', (e) => { panes.forEach((p) => { p.chart.magnet = e.target.checked; }); syncRailToggles(); });
  $('#opt-hide').addEventListener('change', (e) => { panes.forEach((p) => { p.chart.hideDrawings = e.target.checked; p.chart.dirty = true; }); syncRailToggles(); });
  $('#opt-lock').addEventListener('change', (e) => { panes.forEach((p) => { p.chart.lockDrawings = e.target.checked; }); syncRailToggles(); });
  $('#draw-clear')?.addEventListener('click', () => { const p = activePane(); if (!p) return; p.chart.setDrawings([]); applyDrawings(p.symbol, [], p); });
  $('#drawing-editor-close')?.addEventListener('click', closeDrawingEditor);
  $('#drawing-color')?.addEventListener('input', updateEditedDrawing);
  $('#drawing-point-color')?.addEventListener('input', updateEditedDrawing);
  $('#drawing-width')?.addEventListener('change', updateEditedDrawing);
  $('#drawing-opacity')?.addEventListener('input', updateEditedDrawing);
  $('#drawing-delete')?.addEventListener('click', deleteEditedDrawing);
  $('#drawing-duplicate')?.addEventListener('click', duplicateEditedDrawing);
  $('#drawing-lock')?.addEventListener('click', () => {
    if (!editedDrawing) return;
    editedDrawing.locked = !editedDrawing.locked;
    $('#drawing-lock').textContent = editedDrawing.locked ? 'Unlock' : 'Lock';
    updateEditedDrawing();
  });
  /* Floating popups (drawing settings, all-tools palette, chart tools panel,
     indicator settings) are draggable by their header, and each one reopens
     where it was last closed. Positions persist in am-fast-popup-pos-v1. */
  const POPUP_POS_KEY = 'am-fast-popup-pos-v1';
  function loadPopupPos() { try { return JSON.parse(localStorage.getItem(POPUP_POS_KEY) || '{}'); } catch { return {}; } }
  function savedPopupPos(id) {
    const p = loadPopupPos()[id];
    return p && Number.isFinite(p.left) && Number.isFinite(p.top) ? p : null;
  }
  function savePopupPos(id, left, top) {
    if (!id || !Number.isFinite(left) || !Number.isFinite(top)) return;
    try { const all = loadPopupPos(); all[id] = { left, top }; localStorage.setItem(POPUP_POS_KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
  }
  function clampPopupPos(el, left, top, boundsEl) {
    const maxL = Math.max(4, (boundsEl?.clientWidth || 0) - el.offsetWidth - 4);
    const maxT = Math.max(4, (boundsEl?.clientHeight || 0) - el.offsetHeight - 4);
    return { left: Math.min(maxL, Math.max(4, left)), top: Math.min(maxT, Math.max(4, top)) };
  }
  function applyPopupPos(el, boundsEl) {
    const saved = savedPopupPos(el.id);
    if (!saved) return false;
    const p = clampPopupPos(el, saved.left, saved.top, boundsEl);
    el.style.left = p.left + 'px'; el.style.top = p.top + 'px';
    return true;
  }
  function rememberPopupPos(el) {
    if (!el) return;
    const left = parseFloat(el.style.left), top = parseFloat(el.style.top);
    if (Number.isFinite(left) && Number.isFinite(top)) savePopupPos(el.id, left, top);
  }
  function startPopupDrag(el, handle, e, boundsEl) {
    const startX = e.clientX, startY = e.clientY;
    // Start from the rendered position (some panels are CSS-positioned, e.g.
    // the chart tools panel anchors to the bottom), not from inline styles.
    // Bounds follow the element's current parent (the drawing editor can be
    // reparented into the AI Screener modal).
    const be = el.parentElement || boundsEl;
    const er = el.getBoundingClientRect(), br = be?.getBoundingClientRect();
    const startL = br ? er.left - br.left : (parseFloat(el.style.left) || 0);
    const startT = br ? er.top - br.top : (parseFloat(el.style.top) || 0);
    const move = (ev) => {
      const p = clampPopupPos(el, startL + ev.clientX - startX, startT + ev.clientY - startY, be);
      el.style.left = p.left + 'px'; el.style.top = p.top + 'px';
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.classList.remove('dragging');
      rememberPopupPos(el);
    };
    try { handle.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    handle.classList.add('dragging');
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  }
  function makeFloatingDraggable(el, handle, boundsEl) {
    if (!el || !handle) return;
    handle.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      e.preventDefault();
      startPopupDrag(el, handle, e, boundsEl);
    });
  }
  makeFloatingDraggable($('#drawing-editor'), $('#drawing-editor-title'), $('#chart-wrap'));
  makeFloatingDraggable($('#draw-palette'), $('#draw-palette-head'), $('#chart-wrap'));
  makeFloatingDraggable($('#chart-tools-panel'), $('#chart-tools-panel .ctp-head'), $('#chart-wrap'));
  $('#ind-settings-editor')?.addEventListener('pointerdown', (e) => {
    const head = e.target.closest('.ind-settings-head');
    if (!head || e.target.closest('button')) return;
    e.preventDefault();
    startPopupDrag($('#ind-settings-editor'), head, e, $('#chart-wrap'));
  });
  $('#undo-btn').addEventListener('click', undoDrawings);
  $('#redo-btn').addEventListener('click', redoDrawings);
  document.addEventListener('keydown', (e) => {
    const inField = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '') || !!document.activeElement?.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inField) { e.preventDefault(); e.shiftKey ? redoDrawings() : undoDrawings(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !inField) { e.preventDefault(); redoDrawings(); return; }
    /* Delete / Backspace removes the selected drawing: the one in the open
       drawing editor, else the chart's last-clicked selection. Typing in a
       field (incl. the drawing-text input) never triggers this. */
    if ((e.key === 'Delete' || e.key === 'Backspace') && !inField && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (editedDrawing && editedDrawingPane?.chart?.drawings?.includes(editedDrawing)) {
        e.preventDefault(); deleteEditedDrawing(); showToast('Drawing deleted — Ctrl+Z to undo'); return;
      }
      const p = (!$('#ai-scan-modal')?.hidden && aiChart) ? aiPane : activePane();
      if (p?.chart?.deleteSelectedDrawing?.()) { e.preventDefault(); closeDrawingEditor(); showToast('Drawing deleted — Ctrl+Z to undo'); }
      return;
    }
    if (e.key === '/' && !inField) { e.preventDefault(); $('#symbol-input').focus(); $('#symbol-input').select(); return; }
    if (e.key === 'Escape') { closeSourceModal(); closeDrawingEditor(); setTool(''); hideCtxMenu(); $('#ind-panel').hidden = true; $('#sync-panel').hidden = true; $('#sync-btn')?.setAttribute('aria-expanded', 'false'); $('#settings-panel').hidden = true; $('#layouts-panel').hidden = true; $('#layouts-btn')?.classList.remove('on'); $('#draw-palette').hidden = true; const fdbEd = $('#fdb-editor'); if (fdbEd) fdbEd.hidden = true; $('#fdb-edit')?.setAttribute('aria-expanded', 'false'); }
  });

  /* ---- Pine editor wiring (panel open/close lives with the Menu button code) ---- */
  $('#pine-run').addEventListener('click', runPineFromEditor);
  $('#pine-clear').addEventListener('click', () => {
    state.pineScripts = []; state.pineCache.clear();
    savePineScripts(); renderPineChips();
    pineStatus('All Pine scripts removed.');
    panes.forEach((q) => { q.version++; });
    recomputeAll();
  });

  $('#chart-type').addEventListener('change', (e) => { panes.forEach((p) => { p.chart.type = e.target.value; p.chart.dirty = true; }); });
  $('#log-scale').addEventListener('change', (e) => {
    const radio = document.querySelector(`input[name="scalemode"][value="${e.target.checked ? 'log' : 'regular'}"]`);
    if (radio) { radio.checked = true; }
    applyChartSettings();
  });

  function syncAlertCondUI() {
    const sel = $('#alert-cond'), inp = $('#alert-price'); if (!sel || !inp) return;
    const cond = ALERT_CONDS[sel.value] || ALERT_CONDS.price;
    if (cond.hint) {
      inp.hidden = false; inp.disabled = false;
      inp.placeholder = cond.hint;
      inp.value = cond.def != null ? String(cond.def) : '';
    } else {
      inp.hidden = true; inp.disabled = true; inp.value = '';
    }
  }
  $('#alert-cond')?.addEventListener('change', syncAlertCondUI);
  syncAlertCondUI();
  $('#alert-add').addEventListener('click', () => {
    const inp = $('#alert-price');
    const p = activePane(); if (!p) return;
    const type = $('#alert-cond')?.value || 'price';
    const cond = ALERT_CONDS[type] || ALERT_CONDS.price;
    if (type === 'price') {
      const last = watchlist.prices.get(p.symbol);
      const cur = last ? last.price : (p.candles[p.candles.length - 1]?.c);
      const price = parseFloat(inp.value) || cur;
      if (!price || !p.symbol) return;
      inp.value = '';
      createAlert(p.symbol, price);
      return;
    }
    if (cond.hint) {
      const value = parseFloat(inp.value);
      if (!Number.isFinite(value)) { showToast(`Enter a value for "${cond.label}"`); inp.focus(); return; }
      if ((type === 'rsi_above' || type === 'rsi_below') && (value < 0 || value > 100)) { showToast('RSI level must be between 0 and 100'); inp.focus(); return; }
      inp.value = '';
      createAlert(p.symbol, null, { type, value });
      return;
    }
    createAlert(p.symbol, null, { type });
  });
  document.querySelectorAll('[data-alert-tab]').forEach((b) => b.addEventListener('click', () => {
    alertTab = b.dataset.alertTab;
    renderAlerts();
  }));
  $('#alert-notify-enable')?.addEventListener('click', requestAlertNotifications);
  $('#alerts-clear-all')?.addEventListener('click', () => {
    if (!alerts.length) { showToast('No active alerts to clear'); return; }
    if (!confirm(`Clear all ${alerts.length} active alert${alerts.length === 1 ? '' : 's'}?`)) return;
    alerts = []; saveAlerts(alerts); renderAlerts(); showToast('All active alerts cleared');
  });
  $('#alerts-history-clear')?.addEventListener('click', () => {
    alertHistory = [];
    saveAlertHistory(alertHistory);
    renderAlerts();
  });

  $('#replay-exit').addEventListener('click', leaveReplay);
  $('#replay-slider').addEventListener('input', () => { stopReplayPlay(); setReplayIdx(+replaySlider.value); });
  $('#replay-step').addEventListener('click', () => { stopReplayPlay(); setReplayIdx(state.replay.idx + 1); });
  $('#replay-back').addEventListener('click', () => { stopReplayPlay(); setReplayIdx(state.replay.idx - 10); });
  $('#replay-speed')?.addEventListener('change', (e) => {
    state.replay.speed = parseFloat(e.target.value) || 1;
    if (state.replay.playing) startReplayTimer();
  });
  $('#replay-play').addEventListener('click', () => {
    if (state.replay.playing) { stopReplayPlay(); return; }
    const p = activePane(); if (!p) return;
    if (state.replay.idx >= p.candles.length) setReplayIdx(10);
    startReplayTimer();
  });

  $('#shot-btn').addEventListener('click', () => {
    const p = activePane(); if (!p) return;
    p.canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${p.symbol}-${p.tf}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
  });
  $('#fs-btn').addEventListener('click', () => {
    const el = $('#chart-wrap');
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.();
  });

  /* ---------------- CSV / JSON data export (Feature 10) ---------------- */
  function exportDateStamp() { return new Date().toISOString().slice(0, 10); }
  function sanitizeFile(s) { return String(s || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'export'; }
  function fmtExportTime(tSec, tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date(tSec * 1000));
      const m = {}; for (const p of parts) m[p.type] = p.value;
      return `${m.year}-${m.month}-${m.day} ${m.hour}:${m.minute}:${m.second}`;
    } catch { return new Date(tSec * 1000).toISOString().replace('T', ' ').slice(0, 19); }
  }
  function csvCell(v) {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;   // neutralize spreadsheet formula injection in text cells
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsv(headers, rows) {
    return [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n') + '\r\n';
  }
  const CHART_SERIES_COLUMNS = [
    ['emaFast', 'ema_fast'], ['emaSlow', 'ema_slow'], ['vwap', 'vwap'], ['supertrend', 'supertrend'],
    ['sma200', 'sma200'], ['psar', 'psar'], ['rsi', 'rsi'], ['adx', 'adx'], ['atr', 'atr'], ['obv', 'obv'], ['cci', 'cci'],
  ];
  const CHART_SERIES_GROUPS = [
    ['bb', { mid: 'bb_mid', upper: 'bb_upper', lower: 'bb_lower' }],
    ['stoch', { k: 'stoch_k', d: 'stoch_d' }],
    ['macd', { line: 'macd_line', signal: 'macd_signal', hist: 'macd_hist' }],
    ['ichimoku', { tenkan: 'ichimoku_tenkan', kijun: 'ichimoku_kijun', spanA: 'ichimoku_span_a', spanB: 'ichimoku_span_b' }],
    ['pivots', { pp: 'pivot_pp', r1: 'pivot_r1', s1: 'pivot_s1', r2: 'pivot_r2', s2: 'pivot_s2' }],
  ];
  function chartSeriesColumns(series) {
    const cols = [];
    if (!series) return cols;
    for (const [key, name] of CHART_SERIES_COLUMNS) if (Array.isArray(series[key])) cols.push({ key: name, data: series[key] });
    for (const [key, map] of CHART_SERIES_GROUPS) {
      const g = series[key]; if (!g) continue;
      for (const [sub, name] of Object.entries(map)) if (Array.isArray(g[sub])) cols.push({ key: name, data: g[sub] });
    }
    return cols;
  }
  function buildChartExport(format) {
    const p = activePane(); if (!p) return null;
    const eff = effCandlesFor(p);
    if (!eff.length) return null;
    const series = state.lastSeries || {};
    const cols = chartSeriesColumns(series);
    const tz = state.tz || 'Asia/Kolkata';
    const base = `${sanitizeFile(p.symbol)}-${sanitizeFile(p.tf)}-${exportDateStamp()}`;
    if (format === 'csv') {
      const headers = ['time_utc', 'time_local', 'open', 'high', 'low', 'close', 'volume', ...cols.map((c) => c.key)];
      const rows = eff.map((c, i) => [
        new Date(c.t * 1000).toISOString(), fmtExportTime(c.t, tz), c.o, c.h, c.l, c.c, c.v,
        ...cols.map((col) => { const v = col.data[i]; return Number.isFinite(v) ? v : null; }),
      ]);
      return { filename: `${base}.csv`, mime: 'text/csv;charset=utf-8', content: toCsv(headers, rows) };
    }
    const candles = eff.map((c) => ({ t: c.t, time: new Date(c.t * 1000).toISOString(), o: c.o, h: c.h, l: c.l, c: c.c, v: c.v }));
    const jsonSeries = {};
    for (const col of cols) jsonSeries[col.key] = eff.map((_, i) => { const v = col.data[i]; return Number.isFinite(v) ? v : null; });
    const doc = {
      app: 'MarketViewer', exportedAt: new Date().toISOString(), symbol: p.symbol, timeframe: p.tf, timezone: tz,
      source: p.info?.source || null, bars: eff.length,
      replay: state.replay.on && p === activePane() ? { index: state.replay.idx } : null,
      chartType: p.chart?.type || 'candles', theme: { chart: state.chartTheme, accent: state.accent },
      indicators: Object.keys(state.enabled).filter((k) => state.enabled[k]),
      candles, series: jsonSeries,
    };
    return { filename: `${base}.json`, mime: 'application/json;charset=utf-8', content: JSON.stringify(doc, null, 2) + '\n' };
  }
  function watchlistExportRows() {
    return watchlist.symbols.map((sym) => {
      const rec = watchlist.prices.get(sym) || {};
      const price = Number.isFinite(rec.price) ? rec.price : null;
      const prevClose = Number.isFinite(rec.prevClose) ? rec.prevClose : (Number.isFinite(rec.prev) ? rec.prev : null);
      const change = price != null && prevClose != null ? price - prevClose : null;
      const changePct = change != null && prevClose ? (change / prevClose) * 100 : null;
      return {
        symbol: sym, name: CFG.symbolNames?.[sym] || '', price, prevClose, change, changePct,
        updatedAt: rec.realAt ? new Date(rec.realAt).toISOString() : null,
      };
    });
  }
  function buildWatchlistExport(format) {
    const list = watchlist._activeList?.() || { name: 'Watchlist' };
    const rows = watchlistExportRows();
    const base = `watchlist-${sanitizeFile(list.name || 'watchlist')}-${exportDateStamp()}`;
    if (format === 'csv') {
      const headers = ['symbol', 'name', 'price', 'prev_close', 'change', 'change_pct', 'updated_at'];
      return { filename: `${base}.csv`, mime: 'text/csv;charset=utf-8', content: toCsv(headers, rows.map((r) => [r.symbol, r.name, r.price, r.prevClose, r.change, r.changePct, r.updatedAt || ''])) };
    }
    const doc = { app: 'MarketViewer', exportedAt: new Date().toISOString(), watchlist: list.name || 'Watchlist', count: rows.length, symbols: rows };
    return { filename: `${base}.json`, mime: 'application/json;charset=utf-8', content: JSON.stringify(doc, null, 2) + '\n' };
  }
  function portfolioExportData() {
    const calc = pfCompute();
    return {
      startingCash: portfolio.startingCash,
      summary: {
        cash: calc.cash, invested: calc.invested, holdingsValue: calc.value, unrealizedPnl: calc.unrealized,
        realizedPnl: calc.realized, equity: calc.equity, totalReturn: calc.totalReturn, totalReturnPct: calc.totalReturnPct,
      },
      holdings: calc.rows.map((r) => ({ symbol: r.sym, quantity: r.qty, avgCost: r.avg, ltp: r.ltp, marketValue: r.value, unrealizedPnl: r.pnl, unrealizedPnlPct: r.pnlPct })),
      trades: portfolio.trades.map((t) => ({ id: t.id, at: t.at, time: new Date(t.at).toISOString(), symbol: t.sym, side: t.side, quantity: +t.qty, price: +t.price, value: +t.qty * +t.price })),
    };
  }
  function buildPortfolioExport(kind) {
    const data = portfolioExportData();
    const stamp = exportDateStamp();
    const tz = state.tz || 'Asia/Kolkata';
    if (kind === 'json') {
      const doc = { app: 'MarketViewer', exportedAt: new Date().toISOString(), type: 'paper-portfolio', startingCash: data.startingCash, summary: data.summary, holdings: data.holdings, trades: data.trades };
      return { filename: `portfolio-${stamp}.json`, mime: 'application/json;charset=utf-8', content: JSON.stringify(doc, null, 2) + '\n' };
    }
    if (kind === 'trades') {
      const headers = ['id', 'time_utc', 'time_local', 'symbol', 'side', 'quantity', 'price', 'value'];
      const rows = data.trades.map((t) => [String(t.id), t.time, fmtExportTime(t.at / 1000, tz), t.symbol, t.side, t.quantity, t.price, t.value]);
      return { filename: `portfolio-trades-${stamp}.csv`, mime: 'text/csv;charset=utf-8', content: toCsv(headers, rows) };
    }
    const headers = ['symbol', 'quantity', 'avg_cost', 'ltp', 'market_value', 'unrealized_pnl', 'unrealized_pnl_pct'];
    const rows = data.holdings.map((h) => [h.symbol, h.quantity, h.avgCost, h.ltp, h.marketValue, h.unrealizedPnl, h.unrealizedPnlPct]);
    return { filename: `portfolio-holdings-${stamp}.csv`, mime: 'text/csv;charset=utf-8', content: toCsv(headers, rows) };
  }
  function buildExport(kind, format) {
    if (kind === 'chart') return buildChartExport(format);
    if (kind === 'watchlist') return buildWatchlistExport(format);
    if (kind === 'portfolio') return buildPortfolioExport(format);
    return null;
  }
  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function exportData(kind, format) {
    const built = buildExport(kind, format);
    if (!built) { showToast(kind === 'chart' ? 'No chart data loaded to export' : 'Nothing to export'); return null; }
    downloadFile(built.filename, built.content, built.mime);
    showToast(`Exported ${built.filename}`);
    return { filename: built.filename, bytes: new Blob([built.content]).size, mime: built.mime };
  }
  function renderExportPanel() {
    const p = activePane();
    const effN = p ? effCandlesFor(p).length : 0;
    const ct = $('#exp-chart-title'), cs = $('#exp-chart-sub');
    if (ct) ct.textContent = p ? `Chart data · ${p.symbol} ${p.tf}` : 'Chart data';
    if (cs) cs.textContent = effN ? `${effN} bars · OHLCV${state.replay.on ? ' · replay view' : ''}` : 'No data loaded';
    const list = watchlist._activeList?.();
    const wt = $('#exp-wl-title'), ws = $('#exp-wl-sub');
    if (wt) wt.textContent = `Watchlist · ${list?.name || 'Watchlist'}`;
    if (ws) ws.textContent = `${watchlist.symbols.length} symbols · quotes where available`;
    const calc = pfCompute();
    const ps = $('#exp-pf-sub'); if (ps) ps.textContent = `${calc.rows.length} holding${calc.rows.length === 1 ? '' : 's'} · ${portfolio.trades.length} trade${portfolio.trades.length === 1 ? '' : 's'}`;
    ['#exp-chart-csv', '#exp-chart-json'].forEach((s) => { const b = $(s); if (b) b.disabled = !effN; });
    ['#exp-wl-csv', '#exp-wl-json'].forEach((s) => { const b = $(s); if (b) b.disabled = !watchlist.symbols.length; });
  }
  function setExportPanel(open) {
    const panel = $('#export-panel'); if (!panel) return;
    panel.hidden = open == null ? !panel.hidden : !open;
    if (!panel.hidden) {
      closeTopPanels('#export-panel');
      renderExportPanel();
    }
  }
  $('#export-btn')?.addEventListener('click', () => setExportPanel());
  $('#export-panel')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-export]'); if (!btn) return;
    const [kind, format] = btn.dataset.export.split(':');
    exportData(kind, format);
  });

  /* ---------------- console tweaking API ---------------- */
  /* ---- right-click context menu + table/object-tree panel + indicator legend ---- */
  function createAlert(sym, price, opts = {}) {
    const type = opts.type || 'price';
    const pane = panes.find((x) => x.symbol === sym) || activePane();
    const last = watchlist.prices.get(sym);
    const cur = last ? last.price : (pane?.candles.slice(-1)[0]?.c);
    if (!sym) return;
    if (type === 'price') {
      if (!price) return;
      const dir = cur != null && price < cur ? 'below' : 'above';
      alerts.push({ id: Date.now() + Math.random(), sym, price, dir, type: 'price', lastFired: 0 });
    } else {
      const cond = ALERT_CONDS[type];
      if (!cond) return;
      const rec = { id: Date.now() + Math.random(), sym, type, tf: pane?.tf || state.tf, lastFired: 0 };
      if (cond.hint) {
        if (!Number.isFinite(opts.value)) return;
        rec.value = opts.value;
        if (type === 'pct') rec.dir = opts.value < 0 ? 'below' : 'above';
      }
      alerts.push(rec);
    }
    saveAlerts(alerts); renderAlerts();
    try { if (Notification.permission === 'default') Notification.requestPermission(); } catch { /* ignore */ }
    showToast(`🔔 Alert set: ${alertLabel(alerts[alerts.length - 1])}`);
  }
  function hideCtxMenu() { const m = $('#ctx-menu'); if (m) m.hidden = true; }
  document.addEventListener('pointerdown', (e) => {
    const m = $('#ctx-menu');
    if (m && !m.hidden && !m.contains(e.target)) m.hidden = true;
  }, true);
  function showChartCtxMenu(pane, e, info) {
    const menu = $('#ctx-menu'); const chart = pane.chart; const price = info.price;
    const fmt = (v) => AM.fmtPrice(v);
    const enabledCount = Object.values(state.enabled).filter(Boolean).length + (state.pineEnabled ? state.pineScripts.length : 0);
    const items = [
      { label: 'Reset chart view', key: 'Alt+R', fn: () => { chart.offset = 0; chart.spacing = 9; chart.manualScale = null; chart.dirty = true; } },
      { label: `Copy price ${fmt(price)}`, fn: async () => { try { await navigator.clipboard.writeText(String(Math.round(price * 100) / 100)); showToast('Copied price ' + fmt(price)); } catch { showToast('Clipboard unavailable in this browser'); } } },
      { label: 'Paste price as H-Line', key: 'Ctrl+V', fn: async () => { try { const t = await navigator.clipboard.readText(); const v = parseFloat(t); const last = pane.candles[pane.candles.length - 1]; if (Number.isFinite(v) && last) { pane.chart.addDrawing({ kind: 'hline', a: { t: last.t, p: v }, b: { t: last.t, p: v } }); showToast('H-Line at ' + fmt(v)); } else showToast('Clipboard has no number'); } catch { showToast('Clipboard read blocked by browser'); } } },
      { label: `Add alert on ${pane.symbol} at ${fmt(price)}…`, key: 'Alt+A', fn: () => createAlert(pane.symbol, price) },
      { sep: true },
      { label: 'Lock vertical cursor line by time', checked: !!chart.lockCursor, fn: () => { chart.lockCursor = !chart.lockCursor; chart.dirty = true; showToast(chart.lockCursor ? 'Vertical cursor locked' : 'Vertical cursor unlocked'); } },
      { label: 'Table view', checked: state.toolsPanelMode === 'table', fn: () => toggleToolsPanel('table') },
      { label: 'Object tree', checked: state.toolsPanelMode === 'tree', fn: () => toggleToolsPanel('tree') },
      { label: 'Chart templates…', fn: () => setTemplatesPanel(true) },
      { label: 'Chart template: Default', fn: applyDefaultTemplate },
      { label: 'Export chart data (CSV)', fn: () => exportData('chart', 'csv') },
      { label: 'Export chart data (JSON)', fn: () => exportData('chart', 'json') },
      { sep: true },
      { label: `Remove ${chart.drawings.length} drawing${chart.drawings.length === 1 ? '' : 's'}`, disabled: !chart.drawings.length, fn: () => { chart.setDrawings([]); applyDrawings(pane.symbol, [], pane); } },
      { label: `Remove ${enabledCount} indicator${enabledCount === 1 ? '' : 's'}`, disabled: !enabledCount, fn: removeAllIndicators },
      { sep: true },
      { label: 'Settings…', fn: () => { closeTopPanels('#settings-panel'); $('#settings-panel').hidden = false; } },
    ];
    menu.innerHTML = '';
    for (const it of items) {
      if (it.sep) { const s = document.createElement('div'); s.className = 'ctx-sep'; menu.appendChild(s); continue; }
      const row = document.createElement('div');
      row.className = 'ctx-item' + (it.disabled ? ' disabled' : '');
      const prefix = it.checked === true ? '☑ ' : it.checked === false ? '☐ ' : '';
      row.innerHTML = `<span>${prefix}${it.label}</span>${it.key ? `<span class="ctx-key">${it.key}</span>` : ''}`;
      row.addEventListener('click', () => { hideCtxMenu(); try { it.fn?.(); } catch (err) { showToast(String(err?.message || err)); } });
      menu.appendChild(row);
    }
    const wrap = $('#chart-wrap'); const wr = wrap.getBoundingClientRect();
    menu.hidden = false;
    menu.style.left = Math.min(Math.max(4, e.clientX - wr.left), Math.max(4, wr.width - menu.offsetWidth - 6)) + 'px';
    menu.style.top = Math.min(Math.max(4, e.clientY - wr.top), Math.max(4, wr.height - menu.offsetHeight - 6)) + 'px';
  }
  /* ---- chart templates (Feature 9): one-click chart setup presets ---- */
  const TPL_SETTINGS = (o = {}) => ({ grid: o.grid !== false, lastLine: o.lastLine !== false, volume: o.volume !== false, legend: o.legend !== false, autoScale: o.autoScale !== false, scaleMode: o.scaleMode || 'regular' });
  const BUILTIN_TEMPLATES = [
    { id: 'default', name: 'Default', desc: 'Candles + volume · Midnight', chartType: 'candles', ind: ['volume'], theme: 'midnight', tz: 'Asia/Kolkata', settings: TPL_SETTINGS() },
    { id: 'scalping', name: 'Scalping', desc: 'EMA 20/50 + VWAP + Volume · Slate', chartType: 'candles', ind: ['ema', 'vwap', 'volume'], theme: 'slate', settings: TPL_SETTINGS() },
    { id: 'swing', name: 'Swing', desc: 'EMA 20/50 + RSI + MACD + Volume · Daylight', chartType: 'candles', ind: ['ema', 'rsi', 'macd', 'volume'], theme: 'daylight', settings: TPL_SETTINGS() },
    { id: 'position', name: 'Position', desc: 'SMA 200 + EMA 20/50 + Volume · Paper', chartType: 'candles', ind: ['sma200', 'ema', 'volume'], theme: 'paper', settings: TPL_SETTINGS() },
    { id: 'technical', name: 'Technical', desc: 'Bollinger + RSI + MACD + Volume · Graphite', chartType: 'candles', ind: ['bb', 'rsi', 'macd', 'volume'], theme: 'graphite', settings: TPL_SETTINGS() },
    { id: 'momentum', name: 'Momentum', desc: 'Heikin Ashi + Supertrend + ADX + Volume · Slate', chartType: 'heikin', ind: ['st', 'adx', 'volume'], theme: 'slate', settings: TPL_SETTINGS() },
    { id: 'clean', name: 'Clean', desc: 'Candles only, no grid or volume · Daylight', chartType: 'candles', ind: [], theme: 'daylight', settings: TPL_SETTINGS({ grid: false, volume: false }) },
  ];
  const indicatorKeys = () => [...document.querySelectorAll('[data-ind]')].map((cb) => cb.dataset.ind);
  function loadCustomTemplates() {
    try {
      const arr = JSON.parse(localStorage.getItem(LS.templates) || '[]');
      if (!Array.isArray(arr)) return [];
      return arr.filter((t) => t && typeof t.name === 'string' && t.name.trim()).slice(0, 50);
    } catch { return []; }
  }
  function saveCustomTemplates(list) { try { localStorage.setItem(LS.templates, JSON.stringify(list.slice(0, 50))); } catch { /* ignore */ } }
  function normalizeTemplate(tpl) {
    const keys = new Set(indicatorKeys());
    const s = tpl.settings || {};
    const type = $('#chart-type')?.querySelector(`option[value="${tpl.chartType}"]`) ? tpl.chartType : 'candles';
    const ind = Array.isArray(tpl.ind) ? [...new Set(tpl.ind.filter((k) => keys.has(k)))] : [];
    return {
      chartType: type,
      ind,
      theme: AM.chartThemes?.[tpl.theme] ? tpl.theme : null,
      tz: typeof tpl.tz === 'string' && $('#set-tz')?.querySelector(`option[value="${tpl.tz}"]`) ? tpl.tz : null,
      settings: TPL_SETTINGS(s),
    };
  }
  function findTemplate(idOrName) {
    const q = String(idOrName || '').trim().toLowerCase();
    if (!q) return null;
    const b = BUILTIN_TEMPLATES.find((t) => t.id === q || t.name.toLowerCase() === q);
    if (b) return { tpl: b, builtin: true };
    const c = loadCustomTemplates().find((t) => t.name.trim().toLowerCase() === q);
    return c ? { tpl: c, builtin: false } : null;
  }
  function customTemplateDesc(tpl) {
    const n = normalizeTemplate(tpl);
    const typeLabel = $('#chart-type')?.querySelector(`option[value="${n.chartType}"]`)?.textContent || 'Candles';
    const inds = n.ind.length ? n.ind.map((k) => IND_LABELS[k] || k).join(' + ') : 'No indicators';
    const themeLabel = AM.chartThemes?.[n.theme || state.chartTheme]?.label || 'Midnight';
    return `${typeLabel} · ${inds} · ${themeLabel}`;
  }
  function renderTemplatesList() {
    const host = $('#templates-list'); if (!host) return;
    host.textContent = '';
    const addSection = (label) => { const h = document.createElement('div'); h.className = 'set-sub'; h.textContent = label; host.appendChild(h); };
    const addRow = (tpl, key, builtin) => {
      const row = document.createElement('div'); row.className = 'tpl-row'; row.dataset.tpl = key;
      const n = normalizeTemplate(tpl);
      const pal = AM.resolveChartTheme(n.theme || state.chartTheme, state.accent);
      const sw = document.createElement('span'); sw.className = 'tpl-swatch';
      sw.style.setProperty('--t-bg', pal.bg); sw.style.setProperty('--t-grid', pal.grid);
      sw.style.setProperty('--t-up', pal.up); sw.style.setProperty('--t-down', pal.down);
      sw.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
      const info = document.createElement('span'); info.className = 'tpl-info';
      const nm = document.createElement('span'); nm.className = 'tpl-name'; nm.textContent = tpl.name;
      const ds = document.createElement('span'); ds.className = 'tpl-desc'; ds.textContent = builtin ? (tpl.desc || '') : customTemplateDesc(tpl); ds.title = ds.textContent;
      info.append(nm, ds);
      const apply = document.createElement('button'); apply.type = 'button'; apply.className = 'tpl-apply'; apply.textContent = 'Apply'; apply.dataset.applyTpl = key; apply.title = `Apply template: ${tpl.name}`;
      row.append(sw, info, apply);
      if (!builtin) {
        const del = document.createElement('button'); del.type = 'button'; del.className = 'tpl-del'; del.textContent = '×'; del.title = `Delete template: ${tpl.name}`; del.dataset.delTpl = key;
        row.appendChild(del);
      }
      host.appendChild(row);
    };
    addSection('Built-in');
    for (const t of BUILTIN_TEMPLATES) addRow(t, t.id, true);
    addSection('My templates');
    const custom = loadCustomTemplates();
    if (!custom.length) { const e = document.createElement('div'); e.className = 'tpl-empty'; e.textContent = 'No custom templates yet — configure the chart, then save it above.'; host.appendChild(e); }
    else for (const t of custom) addRow(t, t.name, false);
  }
  function setTemplatesPanel(open) {
    const panel = $('#templates-panel'); if (!panel) return;
    panel.hidden = open == null ? !panel.hidden : !open;
    if (!panel.hidden) {
      closeTopPanels('#templates-panel');
      renderTemplatesList();
    }
  }
  function applyChartTemplate(idOrName) {
    const hit = findTemplate(idOrName);
    if (!hit) { showToast(`Template not found: ${idOrName}`); return null; }
    const tpl = normalizeTemplate(hit.tpl);
    const allowed = new Set(tpl.ind);
    const keys = indicatorKeys();
    // Indicator set follows the active chart, or every chart when Indicators sync is on.
    for (const p of indTargets()) {
      const en = {}; for (const k of keys) en[k] = allowed.has(k);
      p.enabled = en;
      p.pineOn = false;
      p.hiddenInd.clear();
      p.version++;
    }
    refreshActiveIndAliases();
    if (tpl.theme) state.chartTheme = tpl.theme;
    $('#set-grid').checked = tpl.settings.grid;
    $('#set-lastline').checked = tpl.settings.lastLine;
    $('#set-volume').checked = tpl.settings.volume;
    $('#set-legend').checked = tpl.settings.legend;
    $('#set-autoscale').checked = tpl.settings.autoScale;
    const radio = document.querySelector(`input[name="scalemode"][value="${tpl.settings.scaleMode}"]`);
    if (radio) radio.checked = true;
    if (tpl.tz) $('#set-tz').value = tpl.tz;
    applyChartSettings();
    const ct = $('#chart-type'); if (ct) ct.value = tpl.chartType;
    panes.forEach((p) => { p.chart.type = tpl.chartType; p.chart.manualScale = null; p.version++; });
    recomputeAll();
    showToast(`Template "${hit.tpl.name}" applied`);
    return hit.tpl.name;
  }
  function saveCurrentTemplate(rawName) {
    const name = String(rawName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) { showToast('Enter a template name first'); return null; }
    const lower = name.toLowerCase();
    if (BUILTIN_TEMPLATES.some((t) => t.id === lower || t.name.toLowerCase() === lower)) {
      showToast('That name is reserved by a built-in template'); return null;
    }
    const tpl = {
      name,
      chartType: activePane()?.chart.type || $('#chart-type')?.value || 'candles',
      ind: indicatorKeys().filter((k) => state.enabled[k]),
      theme: state.chartTheme,
      settings: {
        grid: $('#set-grid').checked, lastLine: $('#set-lastline').checked, volume: $('#set-volume').checked,
        legend: $('#set-legend').checked, autoScale: $('#set-autoscale').checked,
        scaleMode: document.querySelector('input[name="scalemode"]:checked')?.value || 'regular',
      },
    };
    const list = loadCustomTemplates();
    const i = list.findIndex((t) => t.name.trim().toLowerCase() === lower);
    if (i >= 0) list[i] = tpl; else list.push(tpl);
    saveCustomTemplates(list);
    renderTemplatesList();
    showToast(i >= 0 ? `Template "${name}" updated` : `Template "${name}" saved`);
    return tpl;
  }
  function deleteCustomTemplate(name) {
    const lower = String(name || '').trim().toLowerCase();
    const list = loadCustomTemplates();
    const next = list.filter((t) => t.name.trim().toLowerCase() !== lower);
    if (next.length === list.length) return false;
    saveCustomTemplates(next);
    renderTemplatesList();
    showToast(`Template "${String(name).trim()}" deleted`);
    return true;
  }
  function applyDefaultTemplate() { return applyChartTemplate('default'); }
  $('#templates-btn')?.addEventListener('click', () => setTemplatesPanel());
  $('#templates-list')?.addEventListener('click', (e) => {
    const applyBtn = e.target.closest('[data-apply-tpl]');
    if (applyBtn) { applyChartTemplate(applyBtn.dataset.applyTpl); return; }
    const delBtn = e.target.closest('[data-del-tpl]');
    if (delBtn) { deleteCustomTemplate(delBtn.dataset.delTpl); return; }
  });
  $('#template-save')?.addEventListener('click', () => {
    const inp = $('#template-name');
    const saved = saveCurrentTemplate(inp.value);
    if (saved) inp.value = '';
  });
  $('#template-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#template-save')?.click(); }
  });
  function removeAllIndicators() {
    const targets = indTargets();
    for (const p of targets) {
      for (const k of Object.keys(p.enabled)) p.enabled[k] = false;
      p.pineOn = false;
      p.hiddenInd.clear();
      p.version++;
    }
    refreshActiveIndAliases();
    targets.forEach(recomputePane);
  }
  function toggleToolsPanel(mode) {
    const panel = $('#chart-tools-panel');
    if (state.toolsPanelMode === mode && !panel.hidden) { rememberPopupPos(panel); panel.hidden = true; state.toolsPanelMode = ''; return; }
    state.toolsPanelMode = mode; panel.hidden = false; applyPopupPos(panel, $('#chart-wrap')); renderToolsPanel();
  }
  function renderToolsPanel() {
    const p = activePane(); if (!p) return;
    const body = $('#ctp-body'); const title = $('#ctp-title');
    if ($('#chart-tools-panel').hidden) return;
    if (state.toolsPanelMode === 'table') {
      title.textContent = `Table view — ${p.symbol} ${p.tf}`;
      const cs = effCandlesFor(p); const rows = cs.slice(-40).reverse();
      body.innerHTML = '<table><tr><th>Time</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Volume</th></tr>' +
        rows.map((c) => `<tr><td>${fmtTime(c.t)}</td><td>${AM.fmtPrice(c.o)}</td><td>${AM.fmtPrice(c.h)}</td><td>${AM.fmtPrice(c.l)}</td><td>${AM.fmtPrice(c.c)}</td><td>${c.v.toLocaleString('en-IN')}</td></tr>`).join('') + '</table>';
    } else if (state.toolsPanelMode === 'tree') {
      title.textContent = 'Object tree — ' + p.symbol;
      let html = '';
      const ds = p.chart.drawings;
      html += ds.length
        ? ds.map((d, i) => `<div class="ctp-row"><span>#${i + 1} ${d.kind} · ${AM.fmtPrice(d.a?.p ?? d.points?.[0]?.p ?? 0)}</span><button class="del" data-del-draw="${i}" title="Delete">×</button></div>`).join('')
        : '<div class="ctp-row"><span>No drawings</span></div>';
      for (const sc of state.pineScripts) html += `<div class="ctp-row"><span>⌨ ${sc.title} (Pine${state.hiddenInd.has('pine:' + sc.id) ? ', hidden' : ''})</span><button class="del" data-del-pine="${sc.id}" title="Remove script">×</button></div>`;
      if (!state.pineEnabled && state.pineScripts.length) html += '<div class="ctp-row"><span class="hint">Pine scripts off (template/remove) — re-add via Pine Editor run.</span></div>';
      body.innerHTML = html;
      body.querySelectorAll('[data-del-draw]').forEach((b) => b.addEventListener('click', () => {
        const arr = cloneDrawings(p.chart.drawings); arr.splice(+b.dataset.delDraw, 1);
        p.chart.setDrawings(cloneDrawings(arr)); applyDrawings(p.symbol, arr, p); renderToolsPanel();
      }));
      body.querySelectorAll('[data-del-pine]').forEach((b) => b.addEventListener('click', () => {
        const id = b.dataset.delPine;
        state.pineScripts = state.pineScripts.filter((x) => x.id !== id);
        for (const k of [...state.pineCache.keys()]) if (k.startsWith(id + '|')) state.pineCache.delete(k);
        savePineScripts(); renderPineChips();
        panes.forEach((q) => { q.hiddenInd.delete('pine:' + id); q.version++; }); recomputeAll(); renderToolsPanel();
      }));
    }
  }
  $('#ctp-close').addEventListener('click', () => { const panel = $('#chart-tools-panel'); rememberPopupPos(panel); panel.hidden = true; state.toolsPanelMode = ''; });

  /* indicator legend (eye toggles, TV-style) */
  const IND_LABELS = { ema: 'EMA 20/50', vwap: 'VWAP', volume: 'Volume', st: 'Supertrend', bb: 'Bollinger Bands', ich: 'Ichimoku', piv: 'Pivots', sma200: 'SMA 200', psar: 'Parabolic SAR', rsi: 'RSI', stoch: 'Stochastic', adx: 'ADX', macd: 'MACD', atr: 'ATR', obv: 'OBV', cci: 'CCI' };
  const IND_SETTING_FIELDS = {
    sma200: [['period', 'Length', 'number', 200], ['color', 'Line color', 'color', '#f06292'], ['width', 'Line width', 'number', 1.5]],
    psar: [['step', 'Step (AF)', 'number', 0.02], ['max', 'Max step', 'number', 0.2], ['color', 'Dot color', 'color', '#66bb6a']],
    atr: [['period', 'Length', 'number', 14], ['color', 'Pane color', 'color', '#ffb74d']],
    obv: [['color', 'Pane color', 'color', '#4fc3f7']],
    cci: [['period', 'Length', 'number', 20], ['overbought', 'Overbought line', 'number', 100], ['oversold', 'Oversold line', 'number', -100], ['color', 'Pane color', 'color', '#26a69a']],
    ema: [['fast', 'Fast length', 'number', 20], ['slow', 'Slow length', 'number', 50], ['fastColor', 'Fast color', 'color', '#26a69a'], ['slowColor', 'Slow color', 'color', '#ef5350'], ['width', 'Line width', 'number', 1.4]],
    vwap: [['color', 'Line color', 'color', '#ab47bc'], ['width', 'Line width', 'number', 1.2]],
    st: [['period', 'ATR length', 'number', 10], ['factor', 'Factor', 'number', 3], ['color', 'Line color', 'color', '#ff9800'], ['width', 'Line width', 'number', 1.2]],
    bb: [['period', 'Length', 'number', 20], ['mult', 'Std deviation', 'number', 2], ['color', 'Band color', 'color', '#42a5f5'], ['width', 'Line width', 'number', 1.1]],
    rsi: [['period', 'Length', 'number', 14], ['oversold', 'Oversold line', 'number', 30], ['overbought', 'Overbought line', 'number', 70], ['color', 'Pane color', 'color', '#ab47bc']],
    stoch: [['k', '%K length', 'number', 14], ['smooth', 'Smooth K', 'number', 3], ['d', '%D length', 'number', 3], ['kColor', '%K color', 'color', '#4fc3f7'], ['dColor', '%D color', 'color', '#ff8a65']],
    adx: [['period', 'Length', 'number', 14], ['color', 'Pane color', 'color', '#26a69a']],
    macd: [['fast', 'Fast length', 'number', 12], ['slow', 'Slow length', 'number', 26], ['signal', 'Signal length', 'number', 9]],
    ich: [['color', 'Line color', 'color', '#26a69a']],
    piv: [['color', 'Line color', 'color', '#ffd54f']],
  };
  function openIndicatorSettings(key, button) {
    const panel = $('#ind-settings-editor'); if (!panel) return;
    const wrap = $('#chart-wrap'), wr = wrap.getBoundingClientRect(), br = button.getBoundingClientRect();
    const title = key.startsWith('pine:') ? (state.pineScripts.find((s) => 'pine:' + s.id === key)?.title || 'Pine script') : (IND_LABELS[key] || key);
    const fields = IND_SETTING_FIELDS[key] || [];
    panel.innerHTML = `<div class="ind-settings-head"><span>${title} settings</span><button type="button" data-ind-settings-close>×</button></div>`;
    if (!fields.length) {
      const note = document.createElement('p'); note.className = 'hint';
      note.textContent = key.startsWith('pine:') ? 'Pine inputs are controlled by the script. Edit the script in Pine Editor.' : 'This indicator has no configurable parameters yet.';
      panel.appendChild(note);
    } else {
      const prefs = state.indPrefs[key] || {};
      for (const [field, label, type, fallback] of fields) {
        const row = document.createElement('label'); row.className = 'ind-settings-field';
        const input = document.createElement('input');
        input.type = type; input.dataset.indKey = key; input.dataset.indField = field;
        input.value = prefs[field] ?? fallback;
        if (type === 'number') {
          const frac = field === 'width' || field === 'factor' || field === 'mult';
          const tiny = field === 'step' || field === 'max';
          input.min = field === 'width' ? '0.5' : tiny ? '0.01' : field === 'oversold' ? '-500' : '1';
          input.max = frac || tiny ? '10' : '500';
          input.step = tiny ? '0.01' : frac ? '0.1' : '1';
        }
        row.append(document.createTextNode(label), input); panel.appendChild(row);
      }
    }
    panel.hidden = false;
    if (!applyPopupPos(panel, wrap)) {
      panel.style.left = Math.max(8, Math.min(wr.width - 285, br.left - wr.left - 130)) + 'px';
      panel.style.top = Math.max(40, Math.min(wr.height - 230, br.bottom - wr.top + 6)) + 'px';
    }
  }
  function closeIndicatorSettings() { const p = $('#ind-settings-editor'); if (p) { rememberPopupPos(p); p.hidden = true; } }
  function saveIndicatorField(input) {
    const key = input.dataset.indKey, field = input.dataset.indField;
    const value = input.type === 'number' ? Number(input.value) : input.value;
    if (!key || !field || (input.type === 'number' && !Number.isFinite(value))) return;
    (state.indPrefs[key] ||= {})[field] = value;
    savedSize.indPrefs = state.indPrefs; saveChartSize();
    panes.forEach((p) => p.version++);
    recomputeAll();
  }
  $('#ind-settings-editor')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-ind-settings-close]')) { closeIndicatorSettings(); return; }
  });
  $('#ind-settings-editor')?.addEventListener('change', (e) => {
    const input = e.target.closest('[data-ind-key]'); if (input) saveIndicatorField(input);
  });
  $('#ind-settings-editor')?.addEventListener('input', (e) => {
    const input = e.target.closest('[data-ind-key]');
    if (input?.type === 'color') saveIndicatorField(input);
  });
  let indLegendSig = '';
  function renderIndLegend() {
    const host = $('#ind-legend'); if (!host) return;
    const rows = [];
    for (const k of Object.keys(IND_LABELS)) if (state.enabled[k]) rows.push({ key: k, label: IND_LABELS[k] });
    if (state.pineEnabled) for (const sc of state.pineScripts) rows.push({ key: 'pine:' + sc.id, label: sc.title });
    const sig = rows.map((r) => r.key + (state.hiddenInd.has(r.key) ? ':off' : '')).join('|');
    if (sig === indLegendSig) return;
    indLegendSig = sig;
    host.innerHTML = '';
    for (const r of rows) {
      const off = state.hiddenInd.has(r.key);
      const div = document.createElement('div');
      div.className = 'ind-row' + (off ? ' off' : '');
      div.innerHTML = `<button class="ind-eye" data-key="${r.key}" title="${off ? 'Show' : 'Hide'} indicator">${off ? '🚫' : '👁'}</button><span class="ind-name"></span><button class="ind-settings" data-key="${r.key}" title="Indicator settings">⚙</button><button class="ind-delete" data-key="${r.key}" title="Delete indicator">×</button>`;
      div.querySelector('.ind-name').textContent = r.label;
      host.appendChild(div);
    }
  }
  $('#ind-legend').addEventListener('click', (e) => {
    const settings = e.target.closest('.ind-settings');
    if (settings) { openIndicatorSettings(settings.dataset.key, settings); return; }
    const b = e.target.closest('.ind-eye'); if (!b) return;
    const k = b.dataset.key;
    const a = activePane(); if (!a) return;
    const targets = sync.indicators ? panes.slice() : [a];
    const hide = !a.hiddenInd.has(k);
    for (const p of targets) {
      if (p.hiddenInd.has(k) === hide) continue;
      if (hide) p.hiddenInd.add(k); else p.hiddenInd.delete(k);
      p.version++;
    }
    targets.forEach(recomputePane);
  });
  $('#ind-legend').addEventListener('click', (e) => {
    const b = e.target.closest('.ind-delete'); if (!b) return;
    const key = b.dataset.key;
    const a = activePane(); if (!a) return;
    if (key.startsWith('pine:')) {
      const id = key.slice(5);
      state.pineScripts = state.pineScripts.filter((x) => x.id !== id);
      for (const k of [...state.pineCache.keys()]) if (k.startsWith(id + '|')) state.pineCache.delete(k);
      state.hiddenInd.delete(key);
      savePineScripts();
      renderPineChips();
      panes.forEach((p) => { p.hiddenInd.delete(key); p.version++; });
      recomputeAll();
      return;
    }
    const targets = sync.indicators ? panes.slice() : [a];
    for (const p of targets) {
      p.enabled[key] = false;
      p.hiddenInd.delete(key);
      if (p !== a) p.version++;
    }
    a.version++;
    refreshActiveIndAliases();
    targets.forEach(recomputePane);
  });

  /* ---- layouts panel (arrangement grid + sync in layout + saved layouts) ---- */
  function renderLayoutsGrid() {
    const host = $('#layouts-grid'); if (!host) return;
    host.innerHTML = '';
    const counts = Object.keys(LAYOUT_CATALOG).map(Number).sort((a, b) => a - b);
    for (const n of counts) {
      const row = document.createElement('div'); row.className = 'lay-row';
      const num = document.createElement('span'); num.className = 'lay-n'; num.textContent = String(n);
      const opts = document.createElement('div'); opts.className = 'lay-opts';
      for (const lay of LAYOUT_CATALOG[n]) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'lay-opt'; b.dataset.layoutId = lay.id; b.dataset.n = String(n);
        const desc = lay.cells.length === 1 ? 'single chart' : `${lay.cols}×${lay.rows} grid, ${n} charts`;
        b.title = `${n} chart${n > 1 ? 's' : ''} — ${desc}`;
        b.setAttribute('aria-label', b.title);
        const selected = lay.id === currentLayoutId;
        b.classList.toggle('on', selected);
        b.setAttribute('aria-pressed', selected ? 'true' : 'false');
        const th = document.createElement('span'); th.className = 'lay-thumb';
        th.style.setProperty('--cols', String(lay.cols));
        th.style.setProperty('--rows', String(lay.rows));
        if (Math.max(lay.cols, lay.rows) >= 8) { th.style.setProperty('--tg', '.5px'); th.style.setProperty('--bw', '1px'); }
        if (Math.max(lay.cols, lay.rows) >= 10) { th.style.setProperty('--tg', '0px'); th.style.setProperty('--bw', '.9px'); }
        for (const [c, r, cs, rs] of lay.cells) {
          const i = document.createElement('i');
          i.style.gridColumn = `${c} / span ${cs}`;
          i.style.gridRow = `${r} / span ${rs}`;
          th.appendChild(i);
        }
        b.appendChild(th); opts.appendChild(b);
      }
      row.append(num, opts); host.appendChild(row);
    }
  }

  /* ---- named layouts (save / load / delete) ---- */
  const LAYOUTS_KEY = 'am-fast-layouts-v1';
  function loadLayouts() { try { return JSON.parse(localStorage.getItem(LAYOUTS_KEY)) || {}; } catch { return {}; } }
  function saveLayouts(l) { try { localStorage.setItem(LAYOUTS_KEY, JSON.stringify(l)); } catch { /* ignore */ } }
  function renderLayoutsList() {
    const host = $('#layouts-list'); if (!host) return;
    const all = loadLayouts();
    host.innerHTML = '';
    const names = Object.keys(all);
    if (!names.length) { host.innerHTML = '<p class="hint">No saved layouts yet.</p>'; return; }
    for (const name of names) {
      const lay = all[name];
      const row = document.createElement('div'); row.className = 'ctp-row';
      const span = document.createElement('span');
      const tfs = [...new Set((lay.panes || []).map((p) => p && p.tf).filter(Boolean))];
      const tfLabel = tfs.length ? tfs.join(' / ') : (lay.tf || '');
      span.textContent = `${name} · ${lay.n} chart(s)${tfLabel ? ' · ' + tfLabel : ''}`;
      const load = document.createElement('button'); load.type = 'button'; load.textContent = 'Load';
      const del = document.createElement('button'); del.className = 'del'; del.textContent = '×'; del.title = 'Delete layout';
      load.addEventListener('click', () => { applyNamedLayout(name); $('#layouts-panel').hidden = true; });
      del.addEventListener('click', () => { const a = loadLayouts(); delete a[name]; saveLayouts(a); renderLayoutsList(); });
      row.append(span, load, del);
      host.appendChild(row);
    }
  }
  function applyNamedLayout(name) {
    const lay = loadLayouts()[name]; if (!lay) return;
    const layPanes = Array.isArray(lay.panes) ? lay.panes : [];
    // Layouts saved before sync existed have no `sync` field and leave the
    // current sync toggles untouched.
    if (lay.sync && typeof lay.sync === 'object') {
      for (const k of Object.keys(SYNC_DEFAULTS)) if (typeof lay.sync[k] === 'boolean') sync[k] = lay.sync[k];
      saveSync();
    }
    const st = lay.settings || {};
    if (st.chartTheme && AM.chartThemes?.[st.chartTheme]) state.chartTheme = st.chartTheme;
    else if (st.theme) state.chartTheme = st.theme === 'light' ? 'daylight' : 'midnight';
    if (st.uiTheme === 'light' || st.uiTheme === 'dark') state.uiTheme = st.uiTheme;
    if (/^#[0-9a-f]{6}$/i.test(st.accent || '')) state.accent = st.accent.toLowerCase();
    if (st.scaleMode) savedSize.scaleMode = st.scaleMode;
    if ('showGrid' in st) savedSize.showGrid = st.showGrid;
    if ('showVolume' in st) savedSize.showVolume = st.showVolume;
    if ('showLastLine' in st) savedSize.showLastLine = st.showLastLine;
    if ('showLegend' in st) savedSize.showLegend = st.showLegend;
    if ('autoScale' in st) savedSize.autoScale = st.autoScale;
    if (st.tz) savedSize.tz = st.tz;
    $('#set-grid').checked = savedSize.showGrid !== false;
    $('#set-lastline').checked = savedSize.showLastLine !== false;
    $('#set-volume').checked = savedSize.showVolume !== false;
    $('#set-legend').checked = savedSize.showLegend !== false;
    $('#set-autoscale').checked = savedSize.autoScale !== false;
    document.querySelector(`input[name="scalemode"][value="${savedSize.scaleMode || 'regular'}"]`)?.click();
    if (savedSize.tz) $('#set-tz').value = savedSize.tz;
    applyChartSettings();
    // Seed the fresh panes with the layout's legacy/global timeframe and
    // indicator set, then override each pane with its saved per-chart state.
    const seedTf = lay.tf || layPanes[0]?.tf || state.tf;
    state.tf = seedTf;
    const keys = indicatorKeys();
    const baseEn = {};
    for (const k of keys) baseEn[k] = lay.enabled ? !!lay.enabled[k] : !!(lay.panes?.[0]?.enabled?.[k] ?? state.enabled[k]);
    state.enabled = baseEn;
    state.pineEnabled = lay.pineEnabled !== false;
    state.hiddenInd = new Set();
    const ct = $('#chart-type'); const ctVal = lay.chartType || 'candles';
    if (ct) ct.value = ctVal;
    setLayout(lay.n || 1, { fresh: true, deferLoad: true, layoutId: lay.layoutId });
    const globalEn = lay.enabled && typeof lay.enabled === 'object' ? lay.enabled : null;
    panes.forEach((p, i) => {
      const lp = layPanes[i] || {};
      p.chart.type = ctVal;
      const srcEn = (lp.enabled && typeof lp.enabled === 'object') ? lp.enabled : globalEn;
      const en = {}; for (const k of keys) en[k] = !!(srcEn && srcEn[k]);
      en.volume = savedSize.showVolume !== false;   // volume visibility is chart-wide
      p.enabled = en;
      p.pineOn = lp.pineEnabled != null ? lp.pineEnabled !== false : (lay.pineEnabled !== false);
      p.hiddenInd = new Set(Array.isArray(lp.hiddenInd) ? lp.hiddenInd : []);
      loadPane(p, lp.symbol || p.symbol, lp.tf || lay.tf || state.tf);
    });
    setActivePane(state.activeIdx);
    paintSyncUi();
    showToast(`Layout "${name}" loaded`);
  }
  $('#layouts-btn').addEventListener('click', () => {
    const panel = $('#layouts-panel');
    panel.hidden = !panel.hidden;
    closeTopPanels('#layouts-panel');
    $('#layouts-btn')?.classList.toggle('on', !panel.hidden);
    if (!panel.hidden) {
      renderLayoutsGrid(); renderLayoutsList();
      panel.scrollTop = 0;
      const cur = panel.querySelector('.lay-opt.on') || panel.querySelector('.lay-opt');
      if (cur && !isMobileLayout()) cur.focus({ preventScroll: true });
    }
  });
  $('#layouts-grid')?.addEventListener('click', (e) => {
    const b = e.target.closest('.lay-opt'); if (!b) return;
    setLayout(+b.dataset.n, { layoutId: b.dataset.layoutId });
  });
  $('#lay-sync-list')?.addEventListener('click', (e) => {
    const info = e.target.closest('.lay-info');
    if (info) {
      const key = info.dataset.syncInfo || info.closest('[data-sync-key]')?.dataset.syncKey;
      const meta = SYNC_META.find((m) => m.key === key);
      showToast(`${meta?.label || key}: ${meta?.desc || ''}`);
      return;
    }
    const sw = e.target.closest('.lay-switch');
    const labelRow = sw ? null : e.target.closest('.lay-sync-row');
    const key = sw?.dataset.syncKey || labelRow?.dataset.syncKey;
    if (!key || !(key in SYNC_DEFAULTS)) return;
    setSyncKey(key, !sync[key]);
  });
  $('#layout-save').addEventListener('click', () => {
    const name = $('#layout-name').value.trim() || prompt('Layout name:', 'My Layout');
    if (!name) return;
    const all = loadLayouts();
    all[name] = {
      n: panes.length,
      layoutId: currentLayoutId,
      panes: panes.map((p) => ({
        symbol: p.symbol, tf: p.tf,
        enabled: { ...p.enabled }, pineEnabled: p.pineOn, hiddenInd: [...p.hiddenInd],
      })),
      tf: activePane()?.tf || state.tf,
      enabled: { ...state.enabled },
      pineEnabled: state.pineEnabled,
      sync: { ...sync },
      chartType: activePane()?.chart.type || 'candles',
      settings: {
        theme: AM.resolveChartTheme(state.chartTheme, state.accent).light ? 'light' : 'dark',
        chartTheme: state.chartTheme, uiTheme: state.uiTheme, accent: state.accent,
        scaleMode: savedSize.scaleMode, showGrid: savedSize.showGrid,
        showVolume: savedSize.showVolume, showLastLine: savedSize.showLastLine,
        showLegend: savedSize.showLegend, autoScale: savedSize.autoScale, tz: savedSize.tz,
      },
    };
    saveLayouts(all);
    $('#layout-name').value = '';
    renderLayoutsList();
    showToast(`Layout "${name}" saved`);
  });

  /* ---- Sync in layout panel wiring ---- */
  $('#sync-btn')?.addEventListener('click', () => {
    const panel = $('#sync-panel'); if (!panel) return;
    panel.hidden = !panel.hidden;
    closeTopPanels('#sync-panel');
    paintSyncUi();
    if (!panel.hidden) { const cb = $('#sync-list input:checked') || $('#sync-list input'); if (cb && !isMobileLayout()) cb.focus(); }
  });
  $('#sync-list')?.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-sync-key]'); if (!cb) return;
    setSyncKey(cb.dataset.syncKey, cb.checked);
  });
  $('#sync-all')?.addEventListener('click', async () => {
    // Switch every toggle on immediately, then seed the other charts from the
    // active one. Indicators are copied from the active chart up front, Symbol
    // + Timeframe reloads run next, and Date range is linked last so those
    // reloads cannot reset the copied scroll/zoom. Drawings remain per-symbol.
    // One toast.
    const seq = ++syncAllSeq;
    const was = { ...sync };
    const cancelled = () => seq !== syncAllSeq;
    for (const m of SYNC_META) sync[m.key] = true;
    saveSync();
    if (!was.indicators) syncIndicatorsToAll();
    paintSyncUi();
    if (!was.range) broadcastTimeRange(activePane()?.chart);
    if (!was.symbol && !was.timeframe) {
      await syncAllChartsToActive(cancelled);
    } else {
      if (!was.symbol) await syncSymbolToAll(cancelled);
      if (cancelled()) return;
      if (!was.timeframe) await syncTimeframeToAll(activePane()?.tf, cancelled);
    }
    if (cancelled()) return;
    broadcastTimeRange(activePane()?.chart);
    paintSyncUi(); showToast('🔗 All layout sync options on');
  });
  $('#sync-none')?.addEventListener('click', () => {
    syncAllSeq++;
    for (const m of SYNC_META) if (sync[m.key]) setSyncKey(m.key, false, { silent: true });
    paintSyncUi(); showToast('🔗 Sync off — every chart is independent');
  });

  /* ---- topbar panels, chart settings, ranges, clock ---- */
  $('#ind-toggle').addEventListener('click', () => { $('#ind-panel').hidden = !$('#ind-panel').hidden; closeTopPanels('#ind-panel'); });
  $('#settings-toggle').addEventListener('click', () => { $('#settings-panel').hidden = !$('#settings-panel').hidden; closeTopPanels('#settings-panel'); });

  /* ---- candle source selector ------------------------------------------------
     Source selection is global because all panes use the same real-data
     preference. The large dialog explains delay and coverage before the user
     applies it; applying clears the candle cache and reloads every pane. */
  const CANDLE_SOURCE_META = {
    auto: { label: 'Automatic', summary: 'fastest available real source' },
    yahoo: { label: 'Yahoo Finance', summary: 'real delayed exchange candles' },
    nse: { label: 'NSE charting + official history', summary: 'NSE intraday + official EOD candles' },
    dhan: { label: 'Dhan', summary: 'authenticated real-time candles' },
  };
  let sourceModalReturnFocus = null;
  function selectedCandleSource() {
    return AM.getCandleSource?.() || 'auto';
  }
  function paintSourceSelection(source = selectedCandleSource(), updateSummary = true) {
    const meta = CANDLE_SOURCE_META[source] || CANDLE_SOURCE_META.auto;
    if (updateSummary) {
      const summary = $('#source-settings-summary');
      if (summary) summary.textContent = `${meta.label} · ${meta.summary}`;
      const openBtn = $('#source-settings-open');
      if (openBtn) openBtn.textContent = `Change source · ${meta.label}`;
    }
    document.querySelectorAll('#source-options [data-source-card]').forEach((card) => {
      const on = card.dataset.sourceCard === source;
      card.classList.toggle('selected', on);
      const radio = card.querySelector('input[type="radio"]');
      if (radio) radio.checked = on;
    });
  }
  async function refreshSourceAvailability() {
    const dhanStatus = $('#source-dhan-status');
    const nseStatus = $('#source-nse-status');
    if (dhanStatus) dhanStatus.textContent = 'Checking credentials…';
    if (nseStatus) nseStatus.textContent = 'Checking NSE charting…';
    try {
      const p = await AM.getProvider();
      if (dhanStatus) {
        dhanStatus.textContent = p?.dhanConfigured ? 'Configured · real time' : 'Not configured';
        dhanStatus.classList.toggle('available', !!p?.dhanConfigured);
        dhanStatus.classList.toggle('unavailable', !p?.dhanConfigured);
      }
      if (nseStatus) {
        const charting = !!p?.nseCharting;
        const official = !!p?.jugaad;
        nseStatus.textContent = charting
          ? (official ? 'Available · charting + official EOD' : 'Available · charting; EOD helper off')
          : 'Unavailable';
        nseStatus.classList.toggle('available', charting);
        nseStatus.classList.toggle('unavailable', !charting);
      }
    } catch {
      if (dhanStatus) { dhanStatus.textContent = 'Status unavailable'; dhanStatus.classList.add('unavailable'); }
      if (nseStatus) { nseStatus.textContent = 'Status unavailable'; nseStatus.classList.add('unavailable'); }
    }
  }
  function openSourceModal() {
    const modal = $('#source-modal'); if (!modal) return;
    sourceModalReturnFocus = document.activeElement;
    paintSourceSelection();
    const status = $('#source-modal-status');
    if (status) status.textContent = 'Choose a provider, review its delay and coverage, then click Apply.';
    modal.hidden = false;
    // Keep Settings underneath the overlay so closing the dialog returns the
    // user to the source summary they just opened.
    closeTopPanels('#settings-panel');
    refreshSourceAvailability();
    setTimeout(() => modal.querySelector('input[type="radio"]:checked')?.focus({ preventScroll: true }), 0);
  }
  function closeSourceModal() {
    const modal = $('#source-modal'); if (!modal || modal.hidden) return;
    modal.hidden = true;
    if (sourceModalReturnFocus && typeof sourceModalReturnFocus.focus === 'function') {
      try { sourceModalReturnFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
    sourceModalReturnFocus = null;
  }
  function reloadPanesForSource() {
    AM.clearCache?.();
    const jobs = panes.map((p, i) => new Promise((resolve) => {
      setTimeout(() => {
        if (panes.includes(p)) loadPane(p, p.symbol, p.tf, { resetData: true }).then(resolve, resolve);
        else resolve();
      }, i * 90);
    }));
    return Promise.all(jobs);
  }
  async function applyCandleSource() {
    const source = $('#source-options input[name="candle-source"]:checked')?.value || 'auto';
    const meta = CANDLE_SOURCE_META[source] || CANDLE_SOURCE_META.auto;
    const status = $('#source-modal-status');
    const apply = $('#source-modal-apply');
    if (status) status.textContent = `Applying ${meta.label} and reloading real candles…`;
    if (apply) apply.disabled = true;
    AM.setCandleSource?.(source);
    paintSourceSelection(source);
    closeSourceModal();
    reloadPanesForSource();
    showToast(`${meta.label} selected — reloading chart candles`);
    if (apply) apply.disabled = false;
  }
  $('#source-settings-open')?.addEventListener('click', openSourceModal);
  $('#source-modal-close')?.addEventListener('click', closeSourceModal);
  $('#source-modal-cancel')?.addEventListener('click', closeSourceModal);
  $('#source-modal-apply')?.addEventListener('click', applyCandleSource);
  $('#source-modal')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) closeSourceModal(); });
  $('#source-options')?.addEventListener('change', (e) => {
    if (!e.target.matches('input[name="candle-source"]')) return;
    paintSourceSelection(e.target.value, false);
    const status = $('#source-modal-status');
    if (status) status.textContent = `${CANDLE_SOURCE_META[e.target.value]?.label || 'Source'} selected — click Apply to reload the charts.`;
  });
  paintSourceSelection();

  const ACCENT_DEFAULT = '#2962ff';
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    const n = m ? parseInt(m[1], 16) : 0x2962ff;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function shadeHex(hex, factor) {
    const [r, g, b] = hexToRgb(hex);
    return rgbToHex(r * (1 + factor), g * (1 + factor), b * (1 + factor));
  }
  function normalizeAccent(hex) { return /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? String(hex).toLowerCase() : ACCENT_DEFAULT; }
  function buildThemeGrid() {
    const host = $('#theme-grid'); if (!host) return;
    host.innerHTML = '';
    for (const [key, t] of Object.entries(AM.chartThemes || {})) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'theme-swatch'; btn.dataset.chartTheme = key;
      btn.setAttribute('role', 'radio'); btn.title = `${t.label} chart theme`;
      const prev = document.createElement('span'); prev.className = 'ts-preview';
      prev.style.setProperty('--p-bg', t.bg); prev.style.setProperty('--p-grid', t.grid);
      prev.style.setProperty('--p-up', t.up); prev.style.setProperty('--p-down', t.down);
      prev.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
      const name = document.createElement('span'); name.className = 'ts-name'; name.textContent = t.label;
      btn.append(prev, name); host.appendChild(btn);
    }
  }
  function syncThemeControls() {
    document.querySelectorAll('#theme-grid [data-chart-theme]').forEach((b) => {
      const on = b.dataset.chartTheme === state.chartTheme;
      b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    document.querySelectorAll('#ui-theme-seg [data-ui-theme]').forEach((b) => {
      const on = b.dataset.uiTheme === state.uiTheme;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const dayNight = $('#ui-theme-btn');
    if (dayNight) {
      const dark = state.uiTheme === 'dark';
      dayNight.textContent = dark ? '☀' : '☾';
      dayNight.title = dark ? 'Switch to day mode' : 'Switch to night mode';
      dayNight.setAttribute('aria-pressed', dark ? 'true' : 'false');
    }
    document.querySelectorAll('#accent-swatches [data-accent]').forEach((b) => {
      const on = b.dataset.accent.toLowerCase() === state.accent;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const custom = $('#accent-custom'); if (custom && custom.value.toLowerCase() !== state.accent) custom.value = state.accent;
  }
  /* Interface and chart themes stay in sync: Light interface <-> a light
     chart palette, Dark interface <-> a dark one. The last palette chosen
     for each side is remembered so toggling back restores it. Sync decisions
     use the palette's own lightness (without custom-color overrides), so a
     custom background cannot pin the chart to the wrong side forever. */
  function baseThemeLight(name) {
    return !!AM.resolveChartTheme(name, state.accent).light;
  }
  function chartThemeForUi(uiTheme) {
    const wantLight = uiTheme !== 'dark';
    const key = uiTheme === 'dark' ? 'lastDarkChartTheme' : 'lastLightChartTheme';
    const remembered = savedSize[key];
    if (remembered && AM.chartThemes?.[remembered] && baseThemeLight(remembered) === wantLight) return remembered;
    return uiTheme === 'dark' ? 'midnight' : 'daylight';
  }
  function rememberChartThemeForUi(name) {
    const pal = AM.resolveChartTheme(name, state.accent);
    savedSize[pal.light ? 'lastLightChartTheme' : 'lastDarkChartTheme'] = pal.name;
  }
  function reconcileThemeSync() {
    const wantLight = state.uiTheme !== 'dark';
    state.chartTheme = AM.resolveChartTheme(state.chartTheme, state.accent).name;
    if (baseThemeLight(state.chartTheme) !== wantLight) {
      state.chartTheme = chartThemeForUi(state.uiTheme);
    } else {
      savedSize[wantLight ? 'lastLightChartTheme' : 'lastDarkChartTheme'] = state.chartTheme;
    }
    // A custom bg from the other side would still pin the background to the
    // wrong lightness; drop just that override so the palette background shows.
    const pal = AM.resolveChartTheme(state.chartTheme, state.accent, state.customColors);
    if (!!pal.light !== wantLight && state.customColors?.bg) delete state.customColors.bg;
  }
  function applyThemeToChrome() {
    state.accent = normalizeAccent(state.accent);
    const pal = AM.resolveChartTheme(state.chartTheme, state.accent, state.customColors);
    state.chartTheme = pal.name;
    const root = document.documentElement.style;
    const rgb = hexToRgb(state.accent);
    root.setProperty('--accent', state.accent);
    root.setProperty('--accent-hover', shadeHex(state.accent, -0.14));
    root.setProperty('--accent-soft', `rgba(${rgb.join(', ')}, 0.15)`);
    root.setProperty('--accent-rgb', rgb.join(', '));
    root.setProperty('--chart-bg', pal.bg);
    root.setProperty('--pane-gap-bg', pal.gap || pal.bg);
    document.body.classList.toggle('ui-dark', state.uiTheme === 'dark');
    document.body.dataset.uiTheme = state.uiTheme;
    document.body.dataset.chartTheme = pal.name;
    const wrap = $('#chart-wrap');
    if (wrap) { wrap.classList.toggle('light-theme', !!pal.light); wrap.dataset.chartTheme = pal.name; }
    syncThemeControls();
  }
  function applyChartSettings() {
    state.accent = normalizeAccent(state.accent);
    reconcileThemeSync();
    const pal = AM.resolveChartTheme(state.chartTheme, state.accent, state.customColors);
    state.chartTheme = pal.name;
    const scaleMode = document.querySelector('input[name="scalemode"]:checked')?.value || 'regular';
    const autoScale = $('#set-autoscale').checked;
    const showVolume = $('#set-volume').checked;
    state.tz = $('#set-tz').value;
    state.enabled.volume = showVolume;
    document.querySelectorAll('[data-ind="volume"]').forEach((cb) => { cb.checked = showVolume; });
    for (const p of panes) {
      p.enabled.volume = showVolume;
      p.chart.theme = state.chartTheme;
      p.chart.accent = state.accent;
      p.chart.customColors = state.customColors;
      p.chart.showGrid = $('#set-grid').checked;
      p.chart.showLastLine = $('#set-lastline').checked;
      p.chart.showVolume = showVolume;
      p.chart.scaleMode = scaleMode;
      p.chart.logScale = scaleMode === 'log';
      p.chart.tz = state.tz;
      if (autoScale) p.chart.manualScale = null;
      p.chart.dirty = true;
    }
    if (aiChart) { aiChart.theme = state.chartTheme; aiChart.accent = state.accent; aiChart.customColors = state.customColors; aiChart.dirty = true; }
    applyThemeToChrome();
    $('#log-scale').checked = scaleMode === 'log';
    $('#ohlc-legend').style.display = $('#set-legend').checked ? '' : 'none';
    Object.assign(savedSize, {
      theme: pal.light ? 'light' : 'dark', chartTheme: state.chartTheme, uiTheme: state.uiTheme, accent: state.accent,
      customColors: { ...state.customColors },
      showGrid: $('#set-grid').checked, showLastLine: $('#set-lastline').checked,
      showVolume: $('#set-volume').checked, showLegend: $('#set-legend').checked, autoScale,
      scaleMode, tz: state.tz,
    });
    saveChartSize();
    syncCustomColorInputs();
    const ap = activePane();
    if (ap) { const eff = effCandlesFor(ap); if (eff.length) paintLegend(eff[eff.length - 1]); }
  }
  ['#set-grid', '#set-lastline', '#set-volume', '#set-legend', '#set-autoscale', '#set-tz'].forEach((s) => $(s).addEventListener('change', applyChartSettings));
  document.querySelectorAll('input[name="scalemode"]').forEach((r) => r.addEventListener('change', applyChartSettings));
  $('#theme-grid')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-chart-theme]'); if (!btn) return;
    state.chartTheme = btn.dataset.chartTheme;
    const pal = AM.resolveChartTheme(state.chartTheme, state.accent, state.customColors);
    state.uiTheme = pal.light ? 'light' : 'dark';
    rememberChartThemeForUi(pal.name);
    applyChartSettings();
  });
  $('#ui-theme-seg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ui-theme]'); if (!btn) return;
    state.uiTheme = btn.dataset.uiTheme === 'dark' ? 'dark' : 'light';
    state.chartTheme = chartThemeForUi(state.uiTheme);
    applyChartSettings();
  });
  $('#ui-theme-btn')?.addEventListener('click', () => {
    state.uiTheme = state.uiTheme === 'dark' ? 'light' : 'dark';
    state.chartTheme = chartThemeForUi(state.uiTheme);
    applyChartSettings();
  });
  $('#accent-swatches')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-accent]'); if (!btn) return;
    state.accent = btn.dataset.accent.toLowerCase(); applyChartSettings();
  });
  $('#accent-custom')?.addEventListener('input', (e) => {
    if (!/^#[0-9a-f]{6}$/i.test(e.target.value)) return;
    state.accent = e.target.value.toLowerCase(); applyChartSettings();
  });
  $('#theme-reset')?.addEventListener('click', () => {
    state.chartTheme = 'midnight'; state.uiTheme = 'dark'; state.accent = ACCENT_DEFAULT;
    applyChartSettings(); showToast('Theme reset to defaults');
  });

  /* custom chart colors: hex overrides on top of the selected theme */
  const CC_KEYS = ['bg', 'grid', 'text', 'up', 'down'];
  function colorToHex6(v, fallback) {
    const s = String(v || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) return ('#' + s.slice(1).split('').map((c) => c + c).join('')).toLowerCase();
    const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
    if (m) return rgbToHex(+m[1], +m[2], +m[3]);
    return fallback;
  }
  function syncCustomColorInputs() {
    const pal = AM.resolveChartTheme(state.chartTheme, state.accent, state.customColors);
    for (const k of CC_KEYS) {
      const inp = $('#cc-' + k); if (!inp) continue;
      inp.value = colorToHex6(state.customColors[k] || pal[k], '#000000');
      inp.closest('.cc-item')?.classList.toggle('on', !!state.customColors[k]);
    }
  }
  for (const k of CC_KEYS) {
    $('#cc-' + k)?.addEventListener('input', (e) => {
      if (!/^#[0-9a-f]{6}$/i.test(e.target.value)) return;
      state.customColors[k] = e.target.value.toLowerCase();
      applyChartSettings();
    });
  }
  $('#cc-reset')?.addEventListener('click', () => { state.customColors = {}; applyChartSettings(); showToast('Custom colors reset'); });
  if (savedSize.showGrid === false) $('#set-grid').checked = false;
  if (savedSize.showLastLine === false) $('#set-lastline').checked = false;
  if (savedSize.showVolume === false) $('#set-volume').checked = false;
  if (savedSize.showLegend === false) $('#set-legend').checked = false;
  if (savedSize.autoScale === false) $('#set-autoscale').checked = false;
  if (savedSize.scaleMode) document.querySelector(`input[name="scalemode"][value="${savedSize.scaleMode}"]`)?.click();
  if (savedSize.tz) $('#set-tz').value = savedSize.tz;
  if (savedSize.showLegend === false) $('#ohlc-legend').style.display = 'none';

  setInterval(() => {
    const el = $('#clock');
    if (el) el.textContent = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST · UTC+5:30';
    if (isMarketOpenIST() && chart().hoverIdx < 0) { const eff = effCandlesFor(activePane()); if (eff.length) paintLegend(eff[eff.length - 1]); }
  }, 1000);

  window.MARKETVIEWER = {
    panes: () => panes,
    chart: () => chart(),
    state, watchlist,
    setSymbol: (s, tf) => loadSymbol(s, tf || state.tf),
    setTool, setLayout, pollQuotes, runPineFromEditor,
    alerts: () => alerts,
    alertHistory: () => alertHistory,
    checkAlerts,
    portfolio: () => portfolio,
    pfCompute,
    calendar: () => calendarData,
    theme: () => ({ chartTheme: state.chartTheme, uiTheme: state.uiTheme, accent: state.accent, customColors: { ...state.customColors } }),
    chartThemes: () => AM.chartThemes,
    templates: () => ({ builtin: BUILTIN_TEMPLATES.map((t) => ({ ...t })), custom: loadCustomTemplates() }),
    applyTemplate: (idOrName) => applyChartTemplate(idOrName),
    saveTemplate: (name) => saveCurrentTemplate(name),
    deleteTemplate: (name) => deleteCustomTemplate(name),
    buildExport: (kind, format) => buildExport(kind, format),
    exportData: (kind, format) => exportData(kind, format),
    isMobile: () => isMobileLayout(),
    watchlistDrawer: (open) => setWlDrawer(open),
    sync: () => ({ ...sync }),
    setSync: (key, on) => setSyncKey(key, on, { silent: true }),
    layout: () => ({ id: currentLayoutId, count: panes.length, catalog: Object.fromEntries(Object.entries(LAYOUT_CATALOG).map(([n, arr]) => [n, arr.map((l) => l.id)])) }),
    drawBar: () => ({ pos: fdb.pos ? { ...fdb.pos } : null, tools: [...fdb.tools], defaultTools: [...FDB_DEFAULT_TOOLS], allTools: FDB_TOOLS.map((t) => t.tool) }),
    screenerChart: () => aiChart,
    setDrawBarTools: (list) => {
      const valid = [...new Set((Array.isArray(list) ? list : []).filter((t) => FDB_TOOL_MAP.has(t)))];
      if (!valid.length) return null;
      fdb.tools = valid;
      if (currentTool && !fdb.tools.includes(currentTool)) setTool('');
      saveDrawBar(); renderDrawBar(); clampDrawBar();
      return { pos: fdb.pos ? { ...fdb.pos } : null, tools: [...fdb.tools] };
    },
    resetDrawBarPos: () => { fdb.pos = null; saveDrawBar(); clampDrawBar(); return { pos: null }; },
    loadSymbol,
    syncWatchlists: (override) => runWatchlistSync({ override, force: true }),
    wlSync: () => JSON.parse(JSON.stringify({ enabled: wlSync.enabled, lists: wlSync.lists, synced: wlSync.synced, lastSync: wlSync.lastSync, mapSize: Object.keys(wlSync.map).length })),
    setTheme: (opts = {}) => {
      const hasChart = !!(opts.chartTheme && AM.chartThemes?.[opts.chartTheme]);
      const hasUi = opts.uiTheme === 'light' || opts.uiTheme === 'dark';
      if (hasChart) {
        state.chartTheme = opts.chartTheme;
        const pal = AM.resolveChartTheme(state.chartTheme, state.accent, state.customColors);
        if (!hasUi) state.uiTheme = pal.light ? 'light' : 'dark';
        rememberChartThemeForUi(pal.name);
      }
      if (hasUi) {
        state.uiTheme = opts.uiTheme;
        if (!hasChart) state.chartTheme = chartThemeForUi(state.uiTheme);
      }
      if (/^#[0-9a-f]{6}$/i.test(opts.accent || '')) state.accent = opts.accent.toLowerCase();
      if (opts.customColors && typeof opts.customColors === 'object') state.customColors = { ...opts.customColors };
      applyChartSettings();
      return { chartTheme: state.chartTheme, uiTheme: state.uiTheme, accent: state.accent, customColors: { ...state.customColors } };
    },
    clearCache: () => AM.clearCache(),
  };

  /* ---- pane edge dragging: drag a boundary between two adjacent charts to
     redistribute the space between them (replaces the removed Gap slider).
     Only simple layouts (every pane a 1×1 grid cell) support it. ---- */
  function paneCellSpan(p) {
    const cs = (p.el.style.gridColumn || '').match(/(\d+)\s*\/\s*span\s+(\d+)/);
    const rs = (p.el.style.gridRow || '').match(/(\d+)\s*\/\s*span\s+(\d+)/);
    return { c: cs ? +cs[1] : 1, cs: cs ? +cs[2] : 1, r: rs ? +rs[1] : 1, rs: rs ? +rs[2] : 1 };
  }
  function allSimpleCells() {
    if (!panes.length) return false;
    return panes.every((p) => { const s = paneCellSpan(p); return s.cs === 1 && s.rs === 1; });
  }
  function frFromTemplate(val) {
    if (!val) return null;
    if (val.includes('repeat')) {
      const m = /repeat\((\d+)/.exec(val); if (!m) return null;
      const n = +m[1]; return new Array(n).fill(1 / n);
    }
    return val.split(/\s+/).map((s) => parseFloat(s));
  }
  function cumFr(fr) { const out = []; let s = 0; for (const f of fr) { s += f; out.push(s); } return out; }
  function applyPaneFr(host, axis, fr) {
    const val = fr.map((f) => (Math.max(0, Math.min(1, f)) * 100) + '%').join(' ');
    if (axis === 'col') host.style.gridTemplateColumns = val; else host.style.gridTemplateRows = val;
  }
  function initPaneEdgeDrag() {
    const host = $('#panes');
    if (!host) return;
    let drag = null;
    const start = (e) => {
      if (drag || !allSimpleCells()) return;
      const W = host.clientWidth, H = host.clientHeight;
      if (!W || !H) return;
      const frc = frFromTemplate(host.style.gridTemplateColumns);
      const frr = frFromTemplate(host.style.gridTemplateRows);
      let axis = null, c = 0;
      if (frc && frc.length >= 2) {
        const cumc = cumFr(frc);
        for (let i = 1; i < frc.length; i++) if (e.clientX >= W * cumc[i - 1] && e.clientX < W * cumc[i]) { axis = 'col'; c = i; break; }
      }
      if (!axis && frr && frr.length >= 2) {
        const cumr = cumFr(frr);
        for (let i = 1; i < frr.length; i++) if (e.clientY >= H * cumr[i - 1] && e.clientY < H * cumr[i]) { axis = 'row'; c = i; break; }
      }
      if (!axis) return;
      drag = { axis, c, startX: e.clientX, startY: e.clientY, total: axis === 'col' ? W : H,
        fr: axis === 'col' ? (frc || []).slice() : (frr || []).slice() };
    };
    const move = (e) => {
      if (!drag) return;
      const d = (drag.axis === 'col' ? e.clientX - drag.startX : e.clientY - drag.startY) / drag.total;
      const ia = drag.c - 1, ib = drag.c;
      const origA = drag.fr[ia];
      const others = drag.fr.reduce((s, f, j) => (j !== ia && j !== ib ? s + f : s), 0);
      let a = origA - d;
      const minF = 0.05;
      a = Math.max(minF, Math.min(1 - minF - others, a));
      const b = (origA + drag.fr[ib]) - a;
      drag.fr[ia] = a; drag.fr[ib] = b;
      applyPaneFr(host, drag.axis, drag.fr);
    };
    const end = () => { drag = null; };
    host.addEventListener('pointerdown', start);
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerup', end);
    host.addEventListener('pointercancel', end);
  }
  /* ---- AI Screener (Chartink preset for now; Chartink-style conditions) ----
     One clause per line; a stock matches when every line holds. The accepted
     grammar is a practical subset of Chartink's screener language:
       [ {segment} ] [ ( ] expr [ ) ]
       expr := cmp ( ('and'|'or') cmp )*
       cmp  := value ( > | < | >= | <= | = | == | != ) value
       value:= [latest|daily|weekly] [N day(s)|week(s) ago] field
       field:= close | open | high | low | volume | change
             | sma ( <value> , N ) | ema ( ... ) | wma ( ... ) | rsi ( N )
             | macd line ( F , S , Sig ) | macd signal ( F , S , Sig )
             | supertrend ( N , Mult ) | max ( N , <value> ) | min ( N , <value> )
             | atr ( N ) | <number> [ % ]
     Simple quote fields (latest close, previous close, day change) evaluate
     instantly; anything that needs history fetches daily candles for the
     scanned symbols (cached 15 min, 2y range) and computes the indicators
     locally. {cash}/{nse} mean every stock, {SYMBOL} narrows the scan;
     numeric Chartink security IDs are not mapped. Custom Chartink formulas
     (^...^) remain unsupported. */

  const AI_BASES = new Set(['close', 'open', 'high', 'low', 'volume', 'price', 'last', 'ltp', 'change']);
  const AI_FUNCS = new Set(['sma', 'ema', 'wma', 'rsi', 'macd line', 'macd signal', 'supertrend', 'max', 'min', 'highest', 'lowest', 'atr']);
  function splitAiArgs(s) {
    const out = []; let depth = 0, cur = '';
    for (const ch of String(s)) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  function parseAiField(text) {
    let s = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
    let tf = 'daily';
    const mtf = /^(latest|daily|weekly|monthly)\s+/.exec(s);
    if (mtf) { tf = mtf[1] === 'weekly' ? 'weekly' : mtf[1] === 'monthly' ? 'monthly' : 'daily'; s = s.slice(mtf[0].length); }
    let n = 0, unit = 'day';
    const moff = /^(\d+)\s+(day|days|week|weeks)\s+ago\s+/.exec(s);
    if (moff) { n = Number(moff[1]); unit = /week/.test(moff[2]) ? 'week' : 'day'; s = s.slice(moff[0].length); }
    if (s === 'prev close' || s === 'previous close') return { tf, n: n + 1, unit, base: 'close' };
    const mfn = /^([a-z][a-z ]*?)\s*\(([\s\S]*)\)$/.exec(s);
    if (mfn) {
      const name = mfn[1].trim();
      const atom = { tf, n, unit, fn: name, args: splitAiArgs(mfn[2]) };
      if (!AI_FUNCS.has(name)) atom.bad = name;
      return atom;
    }
    const base = s === 'last' ? 'close' : s === 'ltp' ? 'close' : s;
    return { tf, n, unit, base, bad: AI_BASES.has(base) ? null : base };
  }
  function aiAtomBad(atom, out) {
    if (!atom) return;
    if (atom.bad) { out.push(atom.bad); return; }
    if (atom.fn) for (const a of atom.args) { if (/^-?\d+(?:\.\d+)?$/.test(String(a).trim())) continue; aiAtomBad(parseAiField(a), out); }
  }
  function aiSideBad(side, out) {
    if (!side) return out;
    if (side.k === 'math') { aiSideBad(side.a, out); aiSideBad(side.b, out); }
    else if (side.field) aiAtomBad(parseAiField(side.field), out);
    return out;
  }
  function aiTokenize(src) {
    const toks = [];
    const s = String(src || '').replace(/\.\s*$/, '');   // Chartink clauses often end with ")."
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if ('(){}'.includes(c)) { toks.push({ t: c }); i++; continue; }
      if (c === ',') { toks.push({ t: ',' }); i++; continue; }
      const two = s.slice(i, i + 2);
      if (['>=', '<=', '==', '!='].includes(two)) { toks.push({ t: 'op', v: two }); i += 2; continue; }
      // Numbers first so "-1" is a negative number, while "close - 1" is subtraction.
      const num = /^-?\d[\d,]*(?:\.\d+)?/.exec(s.slice(i));
      if (num) { toks.push({ t: 'num', v: parseFloat(num[0].replace(/,/g, '')) }); i += num[0].length; continue; }
      if ('><=*/+-'.includes(c)) { toks.push({ t: 'op', v: c }); i++; continue; }
      if (c === '%') { toks.push({ t: '%' }); i++; continue; }
      if (c === "'") {
        const j = s.indexOf("'", i + 1);
        if (j < 0) return null;
        toks.push({ t: 'id', v: s.slice(i, j + 1) });
        i = j + 1; continue;
      }
      const id = /^[A-Za-z_^][A-Za-z0-9_.&^-]*/.exec(s.slice(i));
      if (id) { toks.push({ t: 'id', v: id[0].toLowerCase() }); i += id[0].length; continue; }
      return null;
    }
    return toks;
  }
  function aiNormField(s) {
    return String(s).toLowerCase().replace(/\s+/g, ' ').replace(/\s*\(\s*/g, ' ( ').replace(/\s*\)\s*/g, ' )').trim();
  }
  function parseAiCond(line) {
    const raw = aiTokenize(line);
    if (!raw) return null;
    let segment = null;
    const toks = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i].t !== '{') { toks.push(raw[i]); continue; }
      const j = raw.findIndex((x, k) => k > i && x.t === '}');
      if (j < 0) return null;
      segment = raw.slice(i + 1, j).map((x) => (x.v != null ? x.v : x.t)).join(' ').trim().toLowerCase();
      i = j;
    }
    let pos = 0;
    const peek = () => toks[pos];
    const isKw = (v) => peek() && peek().t === 'id' && peek().v === v;
    const eat = (t) => { if (peek() && peek().t === t) return toks[pos++]; return null; };
    function parseValue() {
      const parts = [];
      while (peek()) {
        const tk = peek();
        if (tk.t === 'op' || tk.t === ')') break;
        if (tk.t === '%' && !parts.length) break;
        if (tk.t === 'id' && (tk.v === 'and' || tk.v === 'or')) break;
        pos++;
        if (tk.t === 'num' || tk.t === 'id') parts.push(String(tk.v));
        else if (tk.t === '%') parts.push('%');
        else if (tk.t === '(') {
          let depth = 1; const inner = [];
          while (peek() && depth > 0) {
            const x = toks[pos++];
            if (x.t === '(') depth++;
            else if (x.t === ')') depth--;
            if (depth > 0) inner.push(x.v != null ? String(x.v) : x.t);
          }
          if (depth) return null;
          parts.push('( ' + inner.join(' ') + ' )');
        } else return null;
      }
      const text = aiNormField(parts.join(' '));
      if (!text) return null;
      const bare = text.replace(/\s*%$/, '');
      if (/^-?\d+(?:\.\d+)?$/.test(bare)) return { num: parseFloat(bare) };
      return { field: bare };
    }
    function parseMath() {
      let node = parseValue();
      while (node) {
        const tk = peek();
        if (!tk || tk.t !== 'op' || !'*/+-'.includes(tk.v)) break;
        pos++;
        const right = parseValue();
        if (!right) return null;
        node = { k: 'math', op: tk.v, a: node, b: right };
      }
      return node;
    }
    function parseCmp() {
      const lhs = parseMath();
      const op = eat('op');
      if (!lhs || !op || !['>', '<', '>=', '<=', '=', '==', '!='].includes(op.v)) return null;
      const rhs = parseMath();
      if (!rhs) return null;
      return { k: 'cmp', lhs, rhs, cmp: op.v, bad: aiSideBad(lhs, aiSideBad(rhs, [])) };
    }
    function parsePrimary() {
      if (eat('(')) { const e = parseExpr(); if (!eat(')')) return null; return e; }
      return parseCmp();
    }
    function parseAnd() {
      let node = parsePrimary();
      while (node && isKw('and')) { pos++; const right = parsePrimary(); node = right ? { k: 'and', a: node, b: right } : null; }
      return node;
    }
    function parseExpr() {
      let node = parseAnd();
      while (node && isKw('or')) { pos++; const right = parseAnd(); node = right ? { k: 'or', a: node, b: right } : null; }
      return node;
    }
    const expr = parseExpr();
    if (!expr || pos !== toks.length) return null;
    const unsupported = [];
    (function walk(n) {
      if (!n) return;
      if (n.k === 'and' || n.k === 'or') { walk(n.a); walk(n.b); }
      else if (n.bad && n.bad.length) unsupported.push(...n.bad);
    })(expr);
    return { expr, segment, unsupported: [...new Set(unsupported)] };
  }

  /* ---- quote-only evaluation (instant, no history needed) ---- */
  function aiFieldValue(sym, field) {
    const p = watchlist.prices ? watchlist.prices.get(sym) : null;
    if (!p || p.price == null) return null;
    const ref = p.prevClose ?? p.prev;
    if (field === 'latest close' || field === 'close' || field === 'price' || field === 'latest price' || field === 'last' || field === 'ltp'
      || field === 'daily close' || field === 'daily price' || field === 'weekly close' || field === 'weekly price') return p.price;
    if (field === '1 day ago close' || field === 'previous close' || field === 'prev close' || field === '1 day ago price') return ref == null ? null : ref;
    if (field === 'latest change' || field === 'change') return ref == null ? null : ((p.price - ref) / ref) * 100;
    return null;
  }
  function aiSideValue(sym, side, ctx) {
    if (!side) return null;
    if (side.k === 'math') {
      const a = aiSideValue(sym, side.a, ctx), b = aiSideValue(sym, side.b, ctx);
      if (a == null || b == null) return null;
      if (side.op === '*') return a * b;
      if (side.op === '/') return b ? a / b : null;
      if (side.op === '+') return a + b;
      if (side.op === '-') return a - b;
      return null;
    }
    if (side.num != null) return side.num;
    return ctx ? aiCtxFieldValue(ctx, side.field) : aiFieldValue(sym, side.field);
  }
  function aiCompare(sym, c, ctx) {
    const a = aiSideValue(sym, c.lhs, ctx), b = aiSideValue(sym, c.rhs, ctx);
    if (a == null || b == null) return false;
    if (c.cmp === '>') return a > b;
    if (c.cmp === '<') return a < b;
    if (c.cmp === '>=') return a >= b;
    if (c.cmp === '<=') return a <= b;
    if (c.cmp === '=' || c.cmp === '==') return a === b;
    if (c.cmp === '!=') return a !== b;
    return false;
  }
  function aiEval(sym, node, ctx) {
    if (!node) return false;
    if (node.k === 'and') return aiEval(sym, node.a, ctx) && aiEval(sym, node.b, ctx);
    if (node.k === 'or') return aiEval(sym, node.a, ctx) || aiEval(sym, node.b, ctx);
    return aiCompare(sym, node, ctx);
  }

  /* ---- historical candles for indicator clauses ---- */
  const AI_HIST_TTL = 15 * 60 * 1000;
  const AI_HIST_MAX = 3600;        // whole NSE universe (~2630) + watchlist extras
  const aiHistCache = new Map();   // sym -> { at, daily, weekly }
  function aiWeekKey(t) {
    const dt = new Date(t * 1000);
    const day = (dt.getUTCDay() + 6) % 7;
    const mon = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() - day));
    return mon.toISOString().slice(0, 10);
  }
  function aiWeeklyFromDaily(daily) {
    const out = []; let key = null, cur = null;
    for (const b of daily) {
      const k = aiWeekKey(b.t);
      if (k !== key) {
        if (cur) out.push(cur);
        key = k; cur = { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 };
      } else {
        cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v || 0;
      }
    }
    if (cur) out.push(cur);
    return out;
  }
  async function aiFetchHistory(sym, range = '1y') {
    const key = sym + ':' + range;
    const hit = aiHistCache.get(key);
    if (hit && Date.now() - hit.at < AI_HIST_TTL) return hit;
    const r = await fetch('/api/candles?symbol=' + encodeURIComponent(sym) + '&tf=1D&range=' + range);
    if (!r.ok) throw new Error('candles ' + r.status);
    const j = await r.json();
    const daily = Array.isArray(j.candles) ? j.candles : [];
    if (!daily.length) throw new Error('empty history');
    const entry = { at: Date.now(), daily, weekly: aiWeeklyFromDaily(daily) };
    aiHistCache.set(key, entry);
    if (aiHistCache.size > AI_HIST_MAX) aiHistCache.delete(aiHistCache.keys().next().value);
    return entry;
  }
  /* Batched history for the scanners (AI Screener + Breakout Scanner): one
     /api/scan-bars request loads up to 30 symbols; the server fetches their real
     daily bars in parallel (Yahoo 1d, 15 min memory cache) instead of spawning a
     ~15 s jugaad-data Python process per uncached symbol via /api/candles.
     Loaded entries land in aiHistCache, so repeat scans and switching between
     the Screener and Breakout tabs are instant for AI_HIST_TTL. */
  const AI_SCAN_BATCH = 30, AI_SCAN_BATCH_WORKERS = 4;
  function aiScanRowToHist(row) {
    const daily = row.c.map((a) => (a.length > 6 && a[6] != null
      ? { t: a[0], o: a[1], h: a[2], l: a[3], c: a[4], v: a[5], del: a[6] }
      : { t: a[0], o: a[1], h: a[2], l: a[3], c: a[4], v: a[5] }));
    // row.p = the provider's latest traded price (meta.regularMarketPrice). It
    // can be one session newer than the last daily bar, so carry it on the
    // history entry for aiCtx's latest-close overlay.
    return { at: Date.now(), daily, weekly: aiWeeklyFromDaily(daily), price: row.p != null && Number.isFinite(+row.p) ? +row.p : null };
  }
  async function aiFetchScanBars(syms, range) {
    const r = await fetch('/api/scan-bars?range=' + encodeURIComponent(range) + '&symbols=' + syms.map(encodeURIComponent).join(','));
    if (!r.ok) throw new Error('scan-bars ' + r.status);
    const j = await r.json();
    if (!j || typeof j.results !== 'object' || j.results === null) throw new Error('scan-bars bad payload');
    return j.results;
  }
  /* Loads history for syms in batches, calling onEntry(sym, entry) for every
     symbol (cache hits included) and onProgress(done, total, failed) per batch.
     alive() is polled so Stop (seq bump) cancels further batches. Falls back to
     per-symbol aiFetchHistory if /api/scan-bars is unavailable. */
  async function aiPrefetchHistories(syms, range, alive, onEntry, onProgress) {
    let idx = 0, done = 0, failed = 0;
    const total = syms.length;
    const fresh = (s) => { const h = aiHistCache.get(s + ':' + range); return h && Date.now() - h.at < AI_HIST_TTL ? h : null; };
    const store = (s, h) => {
      if (h) {
        aiHistCache.set(s + ':' + range, h);
        if (aiHistCache.size > AI_HIST_MAX) aiHistCache.delete(aiHistCache.keys().next().value);
        onEntry(s, h);
      } else failed++;
      done++;
    };
    const tick = () => { if (onProgress) onProgress(done, total, failed); };
    const worker = async () => {
      while (alive()) {
        const batch = [];
        while (idx < total && batch.length < AI_SCAN_BATCH) {
          const s = syms[idx++];
          const hit = fresh(s);
          if (hit) store(s, hit); else batch.push(s);
        }
        if (batch.length) {
          let results = null;
          try { results = await aiFetchScanBars(batch, range); }
          catch {
            for (const s of batch) {
              if (!alive()) return;
              let h = null;
              try { h = await aiFetchHistory(s, range); } catch { /* counted as failed */ }
              store(s, h); tick();
            }
            continue;
          }
          if (!alive()) return;
          for (const s of batch) {
            const row = results[s];
            store(s, row && Array.isArray(row.c) && row.c.length ? aiScanRowToHist(row) : null);
          }
        }
        if (!alive()) return;
        tick();
        if (idx >= total) break;
      }
    };
    await Promise.all(Array.from({ length: Math.min(AI_SCAN_BATCH_WORKERS, Math.max(1, total)) }, worker));
    if (alive()) tick();
    return { done, failed };
  }
  function aiCtx(sym, hist) {
    const daily = hist.daily.slice();
    const weekly = hist.weekly.slice();
    daily.__tf = 'daily'; weekly.__tf = 'weekly';
    // Prefer the latest price that arrived with the batched history itself
    // (/api/scan-bars row.p) so scan results never depend on whether the
    // browser's quote poll has finished; single-symbol /api/candles histories
    // (fallback path / cached entries) still use the live watchlist quote.
    const livePrice = hist.price != null && Number.isFinite(hist.price) ? hist.price : (watchlist.prices?.get(sym)?.price ?? null);
    if (livePrice != null) {
      if (daily.length) daily[daily.length - 1] = { ...daily[daily.length - 1], c: livePrice };
      if (weekly.length) weekly[weekly.length - 1] = { ...weekly[weekly.length - 1], c: livePrice };
    }
    return { sym, series: { daily, weekly } };
  }
  function aiShift(atom, tf) {
    if (tf === 'weekly') return atom.unit === 'week' ? atom.n : Math.ceil(atom.n / 5);
    return atom.unit === 'week' ? atom.n * 5 : atom.n;
  }
  function aiBaseVal(base, series, i) {
    const b = series[i]; if (!b) return null;
    if (base === 'close' || base === 'price' || base === 'last' || base === 'ltp') return b.c;
    if (base === 'open') return b.o;
    if (base === 'high') return b.h;
    if (base === 'low') return b.l;
    if (base === 'volume') return b.v;
    if (base === 'change') { const p = series[i - 1]; return p && p.c ? (b.c - p.c) / p.c * 100 : null; }
    return null;
  }
  function aiSrcFn(arg, series) {
    if (arg == null) return null;
    const txt = String(arg).trim();
    if (/^-?\d+(?:\.\d+)?$/.test(txt)) { const k = parseFloat(txt); return () => k; }
    const atom = parseAiField(txt);
    return (i) => aiAtomAt(atom, series, i);
  }
  function aiEmaArr(sf, n, upTo) {
    const out = new Array(upTo + 1).fill(null);
    if (!(n > 0)) return out;
    let sum = 0, cnt = 0, e = null;
    const alpha = 2 / (n + 1);
    for (let k = 0; k <= upTo; k++) {
      const v = sf(k);
      if (v == null) { out[k] = e; continue; }
      if (e == null) { sum += v; cnt++; if (cnt === n) { e = sum / n; out[k] = e; } }
      else { e = v * alpha + e * (1 - alpha); out[k] = e; }
    }
    return out;
  }
  function aiSmaFn(kind, sf, n, i) {
    if (!sf || !(n > 0) || i - n + 1 < 0) return null;
    if (kind === 'ema') return aiEmaArr(sf, n, i)[i];
    if (kind === 'wma') {
      let s = 0, w = 0;
      for (let k = i - n + 1; k <= i; k++) { const v = sf(k); if (v == null) return null; const wt = k - (i - n); s += v * wt; w += wt; }
      return w ? s / w : null;
    }
    let s = 0;
    for (let k = i - n + 1; k <= i; k++) { const v = sf(k); if (v == null) return null; s += v; }
    return s / n;
  }
  function aiRsi(sf, n, i) {
    if (!(n > 0) || i < n) return null;
    let gain = 0, loss = 0;
    for (let k = 1; k <= n; k++) { const a = sf(k - 1), b = sf(k); if (a == null || b == null) return null; const d = b - a; if (d >= 0) gain += d; else loss -= d; }
    let ag = gain / n, al = loss / n;
    for (let k = n + 1; k <= i; k++) { const a = sf(k - 1), b = sf(k); if (a == null || b == null) return null; const d = b - a; ag = (ag * (n - 1) + Math.max(d, 0)) / n; al = (al * (n - 1) + Math.max(-d, 0)) / n; }
    if (al === 0) return 100;
    return 100 - 100 / (1 + ag / al);
  }
  function aiMaxMin(sf, n, i, isMax) {
    if (!sf || !(n > 0) || i - n + 1 < 0) return null;
    let v = isMax ? -Infinity : Infinity;
    for (let k = i - n + 1; k <= i; k++) { const x = sf(k); if (x == null) return null; v = isMax ? Math.max(v, x) : Math.min(v, x); }
    return v;
  }
  function aiAtr(series, n, i) {
    if (!(n > 0) || i < n) return null;
    let sum = 0;
    for (let k = 1; k <= n; k++) { const b = series[k], p = series[k - 1]; if (!b || !p) return null; sum += Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c)); }
    let atr = sum / n;
    for (let k = n + 1; k <= i; k++) { const b = series[k], p = series[k - 1]; if (!b || !p) return null; atr = (atr * (n - 1) + Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c))) / n; }
    return atr;
  }
  function aiMacd(sf, fast, slow, signal, i, which) {
    const ef = aiEmaArr(sf, fast, i), es = aiEmaArr(sf, slow, i);
    const line = ef.map((v, k) => (v == null || es[k] == null ? null : v - es[k]));
    if (which === 'line') return line[i];
    return aiEmaArr((k) => line[k], signal, i)[i];
  }
  function aiSupertrend(series, per, mult, i) {
    if (!(per > 1) || !(mult > 0) || i < per) return null;
    const key = per + ',' + mult;
    series.__stCache = series.__stCache || new Map();
    let arr = series.__stCache.get(key);
    if (!arr) {
      const n = series.length;
      arr = new Array(n).fill(null);
      let atr = null, fu = null, fl = null, dir = 1, trSum = 0;
      for (let k = 1; k < n; k++) {
        const b = series[k], p = series[k - 1];
        const tr = Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c));
        if (k <= per) { trSum += tr; if (k < per) continue; atr = trSum / per; }
        else atr = (atr * (per - 1) + tr) / per;
        const mid = (b.h + b.l) / 2;
        let up = mid + mult * atr, lo = mid - mult * atr;
        if (fu != null) { up = (up < fu || p.c > fu) ? up : fu; lo = (lo > fl || p.c < fl) ? lo : fl; }
        fu = up; fl = lo;
        if (k === per) dir = b.c >= fl ? 1 : -1;
        else dir = b.c > fu ? 1 : b.c < fl ? -1 : dir;
        arr[k] = dir === 1 ? fl : fu;
      }
      series.__stCache.set(key, arr);
    }
    return arr[i] ?? null;
  }
  function aiAtomAt(atom, series, i) {
    if (!atom || atom.bad || !series.length) return null;
    const j = i - aiShift(atom, series.__tf || 'daily');
    if (j < 0) return null;
    if (!atom.fn) return aiBaseVal(atom.base, series, j);
    const src = (k) => aiSrcFn(atom.args[k], series);
    const name = atom.fn;
    if (name === 'sma' || name === 'ema' || name === 'wma') return aiSmaFn(name, src(0), Math.round((src(1) || (() => NaN))(j)), j);
    if (name === 'rsi') {
      const n = Math.round((atom.args.length > 1 ? src(1) : src(0))(j));
      const sf = atom.args.length > 1 ? src(0) : (k) => aiBaseVal('close', series, k);
      return aiRsi(sf, n, j);
    }
    if (name === 'max' || name === 'min' || name === 'highest' || name === 'lowest') {
      const n = Math.round((src(0) || (() => NaN))(j));
      const sf = src(1) || ((k) => aiBaseVal('close', series, k));
      return aiMaxMin(sf, n, j, name === 'max' || name === 'highest');
    }
    if (name === 'macd line' || name === 'macd signal') {
      const a0 = Math.round((src(0) || (() => 12))(j)), a1 = Math.round((src(1) || (() => 26))(j)), a2 = Math.round((src(2) || (() => 9))(j));
      return aiMacd((k) => aiBaseVal('close', series, k), Math.min(a0, a1), Math.max(a0, a1), a2, j, name === 'macd line' ? 'line' : 'signal');
    }
    if (name === 'supertrend') return aiSupertrend(series, Math.round((src(0) || (() => 10))(j)), (src(1) || (() => 3))(j), j);
    if (name === 'atr') return aiAtr(series, Math.round((src(0) || (() => 14))(j)), j);
    return null;
  }
  function aiCtxFieldValue(ctx, field) {
    const atom = parseAiField(field);
    if (!atom || atom.bad) return null;
    const series = ctx.series[atom.tf === 'weekly' ? 'weekly' : 'daily'];
    if (!series || !series.length) return null;
    return aiAtomAt(atom, series, series.length - 1);
  }
  function aiAtomNeedsHist(atom) {
    if (!atom || atom.bad) return false;
    if (atom.fn) return true;
    if (atom.tf !== 'daily') return true;
    if (['open', 'high', 'low', 'volume'].includes(atom.base)) return true;
    return aiShift(atom, 'daily') > 1;
  }
  function aiSideNeedsHist(side) {
    if (!side) return false;
    if (side.k === 'math') return aiSideNeedsHist(side.a) || aiSideNeedsHist(side.b);
    return side.field ? aiAtomNeedsHist(parseAiField(side.field)) : false;
  }
  function aiNeedsHistory(conds) {
    const walk = (nd) => (!nd ? false : nd.k === 'and' || nd.k === 'or' ? walk(nd.a) || walk(nd.b) : aiSideNeedsHist(nd.lhs) || aiSideNeedsHist(nd.rhs));
    return conds.some((c) => walk(c.expr));
  }

  /* ---- Breakout Scanner (port of the user's Python scan_stock, extended) ----
     Daily-candle scoring out of 100 (SMA alignment 12, Supertrend 8, weekly-high
     breakout 10, monthly-high breakout 10, 52-week breakout 12, relative volume
     10 + delivery confirmation 5, RSI momentum 8, ADX trend 8, OBV 5, confirmed
     pattern 12), then weekly confirmation (weekly close above its SMA20 with a
     bullish weekly Supertrend) before a result counts as an alert. Entry = close,
     stop-loss = close − 1.5×ATR, targets = +2R/+3R. Patterns are heuristics over
     real bars — they describe shape, they do not guarantee follow-through. */
  function boRollMean(vals, n) {
    const out = new Array(vals.length).fill(null); let sum = 0;
    for (let i = 0; i < vals.length; i++) {
      sum += vals[i] || 0;
      if (i >= n) sum -= vals[i - n] || 0;
      out[i] = i >= n - 1 ? sum / n : null;
    }
    return out;
  }
  function boAtrArr(cs, n = 14) {
    const tr = cs.map((b, i) => i === 0 ? (b.h - b.l) : Math.max(b.h - b.l, Math.abs(b.h - cs[i - 1].c), Math.abs(b.l - cs[i - 1].c)));
    return boRollMean(tr, n);
  }
  function boRsiArr(cl, n = 14) {
    const out = new Array(cl.length).fill(null);
    let gain = 0, loss = 0, seeded = false;
    for (let i = 1; i < cl.length; i++) {
      const d = cl[i] - cl[i - 1], g = Math.max(d, 0), l = Math.max(-d, 0);
      if (!seeded) {
        gain += g; loss += l;
        if (i === n) { gain /= n; loss /= n; seeded = true; }
        else continue;
      } else { gain = (gain * (n - 1) + g) / n; loss = (loss * (n - 1) + l) / n; }
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
    return out;
  }
  function boSupertrend(cs, per = 10, mult = 3) {
    const n = cs.length, st = new Array(n).fill(null), dir = new Array(n).fill(0);
    const atr = boAtrArr(cs, per);
    let fu = null, fl = null, d = 1;
    for (let i = 1; i < n; i++) {
      if (atr[i] == null) continue;
      const pfu = fu, pfl = fl;
      const mid = (cs[i].h + cs[i].l) / 2;
      let up = mid + mult * atr[i], lo = mid - mult * atr[i];
      if (pfu != null) { up = (up < pfu || cs[i - 1].c > pfu) ? up : pfu; lo = (lo > pfl || cs[i - 1].c < pfl) ? lo : pfl; }
      fu = up; fl = lo;
      if (pfu != null && cs[i].c > pfu) d = 1;
      else if (pfl != null && cs[i].c < pfl) d = -1;
      st[i] = d === 1 ? fl : fu; dir[i] = d;
    }
    return { st, dir };
  }
  function boAdx(cs) {
    const n = cs.length, out = { adx: null, plusDi: null, minusDi: null };
    if (n < 30) return out;
    const atr = boAtrArr(cs, 14);
    const alpha = 1 / 14;
    let sp = null, sm = null, sadx = null;
    for (let i = 1; i < n; i++) {
      const pdm0 = cs[i].h - cs[i - 1].h, mdm0 = cs[i - 1].l - cs[i].l;
      const pdm = (pdm0 > mdm0 && pdm0 > 0) ? pdm0 : 0;
      const mdm = (mdm0 > pdm0 && mdm0 > 0) ? mdm0 : 0;
      sp = sp == null ? pdm : alpha * pdm + (1 - alpha) * sp;
      sm = sm == null ? mdm : alpha * mdm + (1 - alpha) * sm;
      if (atr[i] == null || !atr[i]) continue;
      const pdi = 100 * sp / atr[i], mdi = 100 * sm / atr[i];
      const dx = (pdi + mdi) ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0;
      sadx = sadx == null ? dx : alpha * dx + (1 - alpha) * sadx;
      if (i === n - 1) { out.adx = sadx; out.plusDi = pdi; out.minusDi = mdi; }
    }
    return out;
  }
  function boObv(cs) {
    const obv = []; let total = 0;
    for (let i = 0; i < cs.length; i++) {
      if (i > 0) total += Math.sign(cs[i].c - cs[i - 1].c) * (cs[i].v || 0);
      obv.push(total);
    }
    return obv;
  }
  function boKeyFromMs(ms, unit) {
    const d = new Date(ms + 19800_000);   // IST wall clock read as UTC fields
    const y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = d.getUTCDate();
    if (unit === 'month') return y * 12 + mo;
    const dow = (d.getUTCDay() + 6) % 7;  // Mon=0
    return Math.floor(Date.UTC(y, mo, day - dow) / 86400000);
  }
  /* Exact highs of the last COMPLETED IST week/month (the still-running period
     is excluded when its key matches today's key). */
  function boPrevHighs(daily) {
    const group = (unit) => {
      const out = []; let k = null, cur = null;
      for (const b of daily) {
        const key = boKeyFromMs(b.t * 1000, unit);
        if (key !== k) { if (cur) out.push(cur); k = key; cur = { key, h: b.h }; }
        else if (b.h > cur.h) cur.h = b.h;
      }
      if (cur) out.push(cur);
      const nowKey = boKeyFromMs(Date.now(), unit);
      if (out.length > 1 && out[out.length - 1].key === nowKey) return out[out.length - 2].h;
      return out.length ? out[out.length - 1].h : null;
    };
    return { prevWeekHigh: group('week'), prevMonthHigh: group('month') };
  }
  function boWeeklyConfirm(weekly) {
    if (!weekly || weekly.length < 21) return false;
    const cl = weekly.map((b) => b.c);
    const sma20 = boRollMean(cl, 20)[cl.length - 1];
    if (sma20 == null) return false;
    const st = boSupertrend(weekly, 10, 3);
    return cl[cl.length - 1] > sma20 && st.dir[st.dir.length - 1] === 1;
  }
  function boSwings(cs, look = 5) {
    const hi = [], lo = [];
    for (let i = look; i < cs.length - look; i++) {
      let isH = true, isL = true;
      for (let j = i - look; j <= i + look; j++) {
        if (cs[j].h > cs[i].h) isH = false;
        if (cs[j].l < cs[i].l) isL = false;
        if (!isH && !isL) break;
      }
      if (isH) hi.push({ i, p: cs[i].h });
      if (isL) lo.push({ i, p: cs[i].l });
    }
    return { hi, lo };
  }
  const boMean = (a) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  function boPatCup(cs) {
    const n = cs.length, close = cs[n - 1].c;
    if (n < 50) return null;
    const L0 = Math.max(0, n - 105), L1 = Math.max(L0 + 5, n - 45);
    let li = L0; for (let i = L0; i <= L1; i++) if (cs[i].h > cs[li].h) li = i;
    let bi = li; for (let i = li; i <= n - 6; i++) if (cs[i].l < cs[bi].l) bi = i;
    let ri = bi; for (let i = bi; i <= n - 5; i++) if (cs[i].h > cs[ri].h) ri = i;
    const rimL = cs[li].h, rimR = cs[ri].h, bottom = cs[bi].l;
    const top = Math.max(rimL, rimR);
    const depth = (top - bottom) / top;
    const handleBars = (n - 1) - ri;
    let handleLow = Infinity, handleHigh = 0;
    for (let i = ri; i < n; i++) { handleLow = Math.min(handleLow, cs[i].l); handleHigh = Math.max(handleHigh, cs[i].h); }
    const pull = (rimR - handleLow) / rimR;
    const volHandle = boMean(cs.slice(ri).map((b) => b.v || 0));
    const volCup = boMean(cs.slice(li, ri + 1).map((b) => b.v || 0));
    const ok = (ri - li) >= 30 && (ri - li) <= 110 && depth >= 0.25 && depth <= 0.6
      && Math.abs(rimL - rimR) / top <= 0.06 && bi > li && bi < ri
      && handleBars >= 2 && handleBars <= 20 && pull >= 0.02 && pull <= 0.18 && handleLow > bottom * 1.1
      && (!volCup || !volHandle || volHandle <= volCup * 1.05);
    if (!ok) return null;
    return { id: 'cup', name: 'Cup & Handle', pivot: rimR, confirmed: close >= rimR * 0.99, bullish: true };
  }
  function boPatDouble(cs, bottomMode) {
    const n = cs.length, close = cs[n - 1].c;
    const sw = boSwings(cs, 5);
    const pts = (bottomMode ? sw.lo : sw.hi).filter((q) => q.i >= n - 100);
    if (pts.length < 2) return null;
    const a = pts[pts.length - 2], b = pts[pts.length - 1];
    if (b.i - a.i < 8) return null;
    if (Math.abs(a.p - b.p) / Math.max(a.p, b.p) > 0.035) return null;
    let neck;
    if (bottomMode) { neck = -Infinity; for (let i = a.i; i <= b.i; i++) neck = Math.max(neck, cs[i].h); }
    else { neck = Infinity; for (let i = a.i; i <= b.i; i++) neck = Math.min(neck, cs[i].l); }
    if (bottomMode) {
      if (close < neck * 0.95) return null;
      return { id: 'double_bottom', name: 'Double Bottom', pivot: neck, confirmed: close >= neck * 0.99, bullish: true };
    }
    if (close > neck * 1.05) return null;
    return { id: 'double_top', name: 'Double Top', pivot: neck, confirmed: close <= neck * 1.01, bullish: false };
  }
  function boPatTriangle(cs, ascending) {
    const n = cs.length, close = cs[n - 1].c;
    const W = 70, from = Math.max(0, n - W);
    const sw = boSwings(cs, 5);
    if (ascending) {
      let res = -Infinity; for (let i = from; i < n; i++) res = Math.max(res, cs[i].h);
      const touches = sw.hi.filter((q) => q.i >= from && q.p >= res * 0.985);
      const lows = sw.lo.filter((q) => q.i >= from);
      if (touches.length < 2 || lows.length < 2) return null;
      if (!(lows[lows.length - 1].p > lows[0].p * 1.01)) return null;
      if (close < res * 0.97) return null;
      return { id: 'asc_tri', name: 'Ascending Triangle', pivot: res, confirmed: close >= res * 0.99, bullish: true };
    }
    let sup = Infinity; for (let i = from; i < n; i++) sup = Math.min(sup, cs[i].l);
    const touches = sw.lo.filter((q) => q.i >= from && q.p <= sup * 1.015);
    const highs = sw.hi.filter((q) => q.i >= from);
    if (touches.length < 2 || highs.length < 2) return null;
    if (!(highs[highs.length - 1].p < highs[0].p * 0.99)) return null;
    if (close > sup * 1.03) return null;
    return { id: 'desc_tri', name: 'Descending Triangle', pivot: sup, confirmed: close <= sup * 1.01, bullish: false };
  }
  function boPatFlag(cs) {
    const n = cs.length, close = cs[n - 1].c;
    let best = null;
    for (let pe = Math.max(12, n - 25); pe <= n - 6; pe++) {
      let ps = pe; for (let i = Math.max(0, pe - 12); i <= pe; i++) if (cs[i].c < cs[ps].c) ps = i;
      if (pe - ps < 3 || pe - ps > 12) continue;
      const gain = (cs[pe].c - cs[ps].c) / cs[ps].c;
      if (gain < 0.08) continue;
      let fh = -Infinity, fl2 = Infinity;
      for (let i = pe + 1; i < n; i++) { fh = Math.max(fh, cs[i].h); fl2 = Math.min(fl2, cs[i].l); }
      const flagBars = n - 1 - pe;
      const drift = (close - cs[pe].c) / cs[pe].c;
      const rangeF = (fh - fl2) / fh;
      const volPole = boMean(cs.slice(ps, pe + 1).map((b) => b.v || 0));
      const volFlag = boMean(cs.slice(pe + 1).map((b) => b.v || 0));
      if (flagBars < 4 || flagBars > 25 || drift < -0.10 || drift > 0.03 || rangeF > 0.12) continue;
      if (volPole && volFlag && volFlag > volPole * 0.95) continue;
      if (!best || gain > best.gain) best = { gain, pivot: fh };
    }
    if (!best) return null;
    return { id: 'flag', name: 'Flag & Pole', pivot: best.pivot, confirmed: close >= best.pivot * 0.995, bullish: true };
  }
  function boAllPatterns(cs) {
    const cands = [boPatCup(cs), boPatFlag(cs), boPatTriangle(cs, true), boPatDouble(cs, true), boPatTriangle(cs, false), boPatDouble(cs, false)];
    return cands.filter(Boolean);
  }
  function boPickPattern(patterns) {
    const bullishConfirmed = patterns.find((p) => p.bullish && p.confirmed);
    if (bullishConfirmed) return bullishConfirmed;
    const bullish = patterns.find((p) => p.bullish);
    if (bullish) return bullish;
    return patterns[0] || null;
  }
  function scanBreakout(sym, daily, weekly) {
    if (!daily || daily.length < 260) return { sym, skip: true };
    const n = daily.length, i = n - 1, x = daily[i];
    const cl = daily.map((b) => b.c);
    const sma = (k) => boRollMean(cl, k)[i];
    const sma20 = sma(20), sma50 = sma(50), sma200 = sma(200);
    const atrArr = boAtrArr(daily, 14), atr = atrArr[i];
    const rsi = boRsiArr(cl, 14)[i];
    const st = boSupertrend(daily, 10, 3);
    const { prevWeekHigh, prevMonthHigh } = boPrevHighs(daily);
    let hi252 = null;
    { let m = -Infinity; for (let k = i - 252; k < i; k++) m = Math.max(m, daily[k].h); hi252 = m; }
    const prevVol = daily.slice(i - 20, i).map((b) => b.v || 0);
    const avgVol = boMean(prevVol);
    const relVol = avgVol ? (x.v || 0) / avgVol : 0;
    const delQty = (b) => (b && b.del != null && b.v != null) ? b.v * b.del / 100 : null;
    const lastDq = delQty(x);
    const prevDq = daily.slice(i - 20, i).map(delQty).filter((v) => v != null);
    const relDel = (lastDq != null && prevDq.length >= 10) ? lastDq / boMean(prevDq) : null;
    const delPct = x.del != null ? x.del : null;
    const adxPkg = boAdx(daily);
    const obv = boObv(daily);
    const obvMean20 = boRollMean(obv, 20)[i];
    const patterns = boAllPatterns(daily);
    const pattern = boPickPattern(patterns);
    const weeklyConfirm = boWeeklyConfirm(weekly);
    let score = 0;
    const signals = [];
    if (sma20 != null && sma50 != null && sma200 != null && sma20 > sma50 && sma50 > sma200) { score += 12; signals.push('Bullish SMA Alignment'); }
    if (st.dir[i] === 1 && st.st[i] != null && x.c > st.st[i]) { score += 8; signals.push('Supertrend Bullish'); }
    if (prevWeekHigh != null && x.c > prevWeekHigh) { score += 10; signals.push('Weekly High Breakout'); }
    if (prevMonthHigh != null && x.c > prevMonthHigh) { score += 10; signals.push('Monthly High Breakout'); }
    if (hi252 != null && x.c > hi252) { score += 12; signals.push('52-Week Breakout'); }
    if (relVol >= 1.5) { score += 10; signals.push('High Volume Breakout'); }
    if (delPct != null && delPct >= 50 && relDel != null && relDel >= 1.3) { score += 5; signals.push('Delivery Volume Confirmation'); }
    if (rsi != null && rsi > 55) { score += 4; if (!signals.some((s) => s.includes('RSI'))) signals.push('RSI Momentum'); }
    if (rsi != null && rsi > 60 && rsi < 75) { score += 4; if (!signals.includes('Strong RSI Momentum')) signals.push('Strong RSI Momentum'); }
    if (adxPkg.adx != null && adxPkg.adx > 25 && adxPkg.plusDi > adxPkg.minusDi) { score += 8; signals.push('Strong ADX Trend'); }
    if (obvMean20 != null && obv[i] > obvMean20) { score += 5; signals.push('OBV Accumulation'); }
    const bullConfirmed = patterns.find((p) => p.bullish && p.confirmed);
    if (bullConfirmed) { score += 12; signals.push(bullConfirmed.name + ' Confirmed'); }
    else if (pattern) signals.push(pattern.name + (pattern.confirmed ? ' (bearish)' : ' forming'));
    score = Math.min(100, score);
    const stopLoss = Math.max(x.c - 1.5 * (atr || 0), 0);
    const risk = x.c - stopLoss;
    const pc = daily[i - 1]?.c;
    return {
      sym, score, close: x.c, chg: pc ? ((x.c - pc) / pc) * 100 : null,
      rsi, adx: adxPkg.adx, relVol, delPct, relDel, atr,
      prevWeekHigh, prevMonthHigh, high252: hi252,
      pattern, patterns,
      weeklyConfirm,
      entry: x.c, stopLoss, target1: x.c + 2 * risk, target2: x.c + 3 * risk,
      signals,
      classification: score >= 90 ? 'Exceptional' : score >= 80 ? 'Strong' : score >= 75 ? 'Potential' : 'Watch',
    };
  }
  let boSeq = 0;
  function boStatus(msg) { const el = $('#ai-bo-status'); if (el) el.textContent = msg; }
  async function boUniverse() {
    const mode = $('#ai-bo-universe')?.value || 'watchlist';
    if (mode === 'watchlist') {
      // Actual lists only (not every cached quote key — that can be ~900
      // symbols and each needs a 5y history fetch). MF NAV symbols excluded:
      // this is an equity breakout scan (volume/delivery need real bars).
      const set = new Set();
      for (const l of (watchlist.lists || [])) for (const s of (l.symbols || [])) set.add(s);
      for (const s of (watchlist.symbols || [])) set.add(s);
      return [...set].filter((s) => s && !/^MF-\d+$/.test(s));
    }
    if (aiUniverseCache) return aiUniverseCache;
    try {
      const r = await fetch('/api/universe');
      if (r.ok) { const j = await r.json(); if (Array.isArray(j.symbols) && j.symbols.length) { aiUniverseCache = j.symbols; return aiUniverseCache; } }
    } catch { /* fall back */ }
    return aiWatchlistUnion();
  }
  function boPaint(results, total, note, filtered, complete) {
    const host = $('#ai-scan-results'); if (!host) return;
    host.textContent = '';
    const count = $('#ai-scan-count'); if (count) count.textContent = results.length + ' of ' + total + ' stocks';
    const bc = $('#ai-bo-count'); if (bc) bc.textContent = results.length ? results.length + ' breakout' + (results.length === 1 ? '' : 's') : '';
    aiSetResults(results.map((r) => r.sym), (filtered || []).map((r) => r.sym), !!complete);
    if (!results.length) { host.innerHTML = '<div class="hint"></div>'; host.firstChild.textContent = 'No breakout matches.' + note; return; }
    const f = (v) => v == null || !Number.isFinite(v) ? '—' : AM.fmtPrice(v);
    const n2 = (v) => v == null || !Number.isFinite(v) ? '—' : v.toFixed(1);
    for (const r of results) {
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'ai-match bo-row'; row.dataset.sym = r.sym;
      const pat = r.pattern ? `${r.pattern.name}${r.pattern.confirmed ? ' ✓' : ' (forming)'} · pivot ${f(r.pattern.pivot)}` : 'No pattern';
      row.title = `${r.sym} — breakout score ${r.score}/100 (${r.classification})${r.weeklyConfirm ? ' · weekly confirmed' : ' · NOT weekly-confirmed'}\n${r.signals.join('\n') || 'No signals'}\nEntry ${f(r.entry)} · Stop-loss ${f(r.stopLoss)} · Target 1 ${f(r.target1)} · Target 2 ${f(r.target2)}\nPrev weekly high ${f(r.prevWeekHigh)} · Prev monthly high ${f(r.prevMonthHigh)}`;
      const top = document.createElement('span'); top.className = 'bo-row-top';
      const symEl = document.createElement('span'); symEl.className = 'ai-match-sym'; symEl.textContent = r.sym;
      const sc = document.createElement('span'); sc.className = 'bo-score' + (r.score >= 80 ? ' hi' : ''); sc.textContent = r.score + '/100';
      const patEl = document.createElement('span'); patEl.className = 'bo-pattern'; patEl.textContent = pat;
      const priceEl = document.createElement('span'); priceEl.className = 'ai-match-price'; priceEl.textContent = f(r.close);
      const chgEl = document.createElement('span'); chgEl.className = 'ai-match-chg' + (r.chg == null ? '' : r.chg >= 0 ? ' ai-up' : ' ai-down');
      chgEl.textContent = r.chg == null ? '' : (r.chg >= 0 ? '+' : '') + r.chg.toFixed(2) + '%';
      top.append(symEl, sc, patEl, priceEl, chgEl);
      const sub = document.createElement('span'); sub.className = 'bo-row-sub';
      const delTxt = r.delPct != null ? ` · Del ${r.delPct.toFixed(0)}%` : ' · Del —';
      const relDelTxt = r.relDel != null ? ` (del vol ${r.relDel.toFixed(1)}×)` : '';
      sub.innerHTML = `RSI ${n2(r.rsi)} · ADX ${n2(r.adx)} · RelVol ${r.relVol ? r.relVol.toFixed(2) + '×' : '—'}${delTxt}${relDelTxt} · ${r.weeklyConfirm ? 'Weekly ✓' : 'Weekly ✗'} · ${r.classification}<br>Entry <b></b> · SL <b></b> · T1 <b></b> · T2 <b></b>`;
      const bolds = sub.querySelectorAll('b');
      bolds[0].textContent = f(r.entry); bolds[1].textContent = f(r.stopLoss); bolds[2].textContent = f(r.target1); bolds[3].textContent = f(r.target2);
      row.append(top, sub);
      host.appendChild(row);
    }
  }
  async function runBreakoutScan() {
    const minScore = Number($('#ai-bo-minscore')?.value || 75);
    const patSel = $('#ai-bo-pattern')?.value || 'any';
    const weeklyRequired = $('#ai-bo-weekly')?.checked !== false;
    const syms = await boUniverse();
    if (!syms.length) { boStatus('No symbols to scan — add watchlist symbols or choose All NSE stocks.'); return; }
    const seq = ++boSeq;
    const host = $('#ai-scan-results'); if (host) host.textContent = '';
    aiSetResults([], [], false);
    const stopBtn = $('#ai-bo-stop'); if (stopBtn) stopBtn.hidden = false;
    boStatus('Fetching 2 years of daily history… 0/' + syms.length);
    const t0 = performance.now();
    const results = [], filtered = [];
    let failed = 0, skipped = 0, evalFailed = 0, lastPaint = 0;
    const onEntry = (sym, h) => {
      try {
        const ctx = aiCtx(sym, h);
        const r = scanBreakout(sym, ctx.series.daily, ctx.series.weekly);
        if (!r || r.skip) { skipped++; return; }
        let patOk = patSel === 'any';
        if (patSel === 'pattern_only') patOk = r.patterns.some((p) => p.bullish && p.confirmed);
        else if (patSel !== 'any') patOk = r.patterns.some((p) => p.id === patSel);
        if (r.score >= minScore && patOk && (!weeklyRequired || r.weeklyConfirm)) results.push(r);
        else filtered.push(r);
      } catch { evalFailed++; }
    };
    const onProgress = (done, total, failedN) => {
      if (seq !== boSeq) return;
      boStatus('Scanning… ' + done + '/' + total + ' · ' + results.length + ' breakout' + (results.length === 1 ? '' : 's') + ' so far');
      const now = performance.now();
      if (results.length && now - lastPaint > 450) {
        lastPaint = now;
        boPaint(results.slice().sort((a, b) => b.score - a.score), total, '', null, false);
      }
    };
    // 2 years of daily bars (~495): enough for the 260-bar minimum, SMA200,
    // 52-week highs and 20+ weeks of weekly confirmation.
    const res = await aiPrefetchHistories(syms, '2y', () => seq === boSeq, onEntry, onProgress);
    if (stopBtn) stopBtn.hidden = true;
    if (seq !== boSeq) return;
    results.sort((a, b) => b.score - a.score || b.relVol - a.relVol);
    const noteBits = [];
    if (filtered.length) noteBits.push(filtered.length.toLocaleString('en-IN') + ' filtered out by score/pattern/weekly.');
    if (skipped) noteBits.push(skipped + ' skipped (under 260 daily bars).');
    failed = res.failed + evalFailed;
    if (failed) noteBits.push(failed + ' could not be loaded.');
    boPaint(results, syms.length, noteBits.length ? ' ' + noteBits.join(' ') : '', filtered, true);
    let added = 0;
    if ($('#ai-bo-alerts')?.checked !== false) {
      for (const r of results) {
        if (r.score < 75 || !r.weeklyConfirm) continue;
        const exists = alerts.some((a) => a.sym === r.sym && (a.type || 'price') === 'price' && a.dir === 'above' && Math.abs((a.price || 0) - r.entry) / r.entry < 0.02);
        if (!exists) { alerts.push({ id: Date.now() + Math.random(), sym: r.sym, price: +r.entry.toFixed(2), dir: 'above', type: 'price', lastFired: 0 }); added++; }
      }
      if (added) { saveAlerts(alerts); renderAlerts(); }
    }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    boStatus('Done in ' + secs + ' s: scanned ' + syms.length + ' symbols (2y daily + weekly confirmation' + (weeklyRequired ? ' required' : ' optional') + '), ' + results.length + ' breakout' + (results.length === 1 ? '' : 's') + ' at score ≥ ' + minScore + (added ? '. Created ' + added + ' price alert(s) at entry.' : '.') + (noteBits.length ? ' ' + noteBits.join(' ') : ''));
    if (results.length) showToast('🤖 Breakout scan: ' + results.length + ' match' + (results.length === 1 ? '' : 'es') + ' — top: ' + results[0].sym + ' (' + results[0].score + '/100)');
  }

  /* ---- AI Screener UI ---- */
  function aiStatus(msg) {
    const st = $('#ai-scan-status');
    if (st) st.textContent = msg;
  }
  function aiQuoteBits(sym, histQuotes) {
    const p = watchlist.prices ? watchlist.prices.get(sym) : null;
    if (p && p.price != null) {
      const ref = p.prevClose ?? p.prev;
      const chg = ref ? ((p.price - ref) / ref) * 100 : null;
      return { price: AM.fmtPrice(p.price), chg };
    }
    // Universe matches usually have no live watchlist quote; the scan already
    // fetched their daily history, so show its last close/change instead of —.
    const h = histQuotes?.get(sym);
    if (h && h.price != null) return { price: AM.fmtPrice(h.price), chg: h.chg ?? null };
    return { price: '—', chg: null };
  }
  function aiParseInput() {
    const ta = $('#ai-cond-input');
    const lines = (ta ? ta.value : '').split('\n').map((s) => s.trim()).filter(Boolean);
    if (!lines.length) return { lines, conds: [], bad: [], unsupported: [] };
    const bad = lines.filter((l) => !parseAiCond(l));
    if (bad.length) return { lines, conds: [], bad, unsupported: [] };
    const conds = lines.map(parseAiCond);
    return { lines, conds, bad: [], unsupported: [...new Set(conds.flatMap((c) => c.unsupported))] };
  }
  function aiTargetSymbols(conds, baseSyms) {
    let syms = baseSyms;
    let note = '';
    const segs = [...new Set(conds.map((c) => c.segment).filter(Boolean))];
    if (segs.length > 1) return { syms: [], note: 'Use one {segment} per scan.' };
    const seg = segs[0];
    if (seg && seg !== 'cash' && seg !== 'nse') {
      if (/^\d+$/.test(seg)) note = ' Chartink ID {' + seg + '} is not mapped, so all stocks were scanned.';
      else {
        const want = seg.toUpperCase();
        const hit = syms.filter((s) => s === want || s.startsWith(want));
        if (hit.length) syms = hit;
        else note = ' {' + seg + '} is not in the scanned list, so all symbols were scanned.';
      }
    }
    return { syms, note };
  }
  let aiUniverseCache = null;
  function aiWatchlistUnion() {
    const set = new Set();
    for (const l of (watchlist.lists || [])) for (const s of (l.symbols || [])) set.add(s);
    for (const s of (watchlist.symbols || [])) set.add(s);
    if (watchlist.prices) for (const s of watchlist.prices.keys()) set.add(s);
    return [...set];
  }
  async function aiUniverse() {
    const mode = $('#ai-universe')?.value || 'all';
    if (mode === 'watchlist') return { syms: aiWatchlistUnion(), label: 'watchlist' };
    if (aiUniverseCache) return { syms: aiUniverseCache, label: 'NSE' };
    try {
      const r = await fetch('/api/universe');
      if (r.ok) {
        const j = await r.json();
        if (Array.isArray(j.symbols) && j.symbols.length) { aiUniverseCache = j.symbols; return { syms: aiUniverseCache, label: 'NSE' }; }
      }
    } catch { /* fall back to watchlists */ }
    return { syms: aiWatchlistUnion(), label: 'watchlist (NSE list unavailable)' };
  }
  /* ---- Add scan stocks (matched results or filtered-out stocks) to any
     watchlist, or create a new watchlist and add them to it. ---- */
  const aiResults = { matched: [], filtered: [], complete: false };
  let aiWlSource = '', aiWlTarget = '', aiActiveTab = 'screener';
  function aiWlSetStatus(msg) { const el = $('#ai-wl-status'); if (el) el.textContent = msg || ''; }
  function aiWlRefreshTargets() {
    const sel = $('#ai-wl-target'); if (!sel) return;
    const infos = watchlist.listsInfo();
    sel.textContent = '';
    for (const info of infos) {
      const o = document.createElement('option');
      o.value = info.id;
      o.textContent = info.name + ' (' + info.count.toLocaleString('en-IN') + ')';
      sel.appendChild(o);
    }
    const nw = document.createElement('option');
    nw.value = '__new'; nw.textContent = '＋ New watchlist…';
    sel.appendChild(nw);
    const has = (v) => !!v && [...sel.options].some((o) => o.value === v);
    if (!has(aiWlTarget)) aiWlTarget = has(watchlist.activeId) ? watchlist.activeId : (infos[0]?.id || '__new');
    sel.value = aiWlTarget;
    sel.title = sel.selectedOptions[0]?.textContent || '';
  }
  function aiWlRefresh(rebuildTargets) {
    const src = $('#ai-wl-source'), btn = $('#ai-wl-add'), tgt = $('#ai-wl-target');
    if (!src || !btn) return;
    // Only rebuild the target list on demand: streaming scan progress repaints
    // must never reset an open watchlist dropdown.
    if (!tgt) return;
    if (rebuildTargets || !tgt.options.length) aiWlRefreshTargets();
    const m = aiResults.matched, f = aiResults.filtered, complete = !!aiResults.complete;
    const fmt = (n) => n.toLocaleString('en-IN');
    src.textContent = '';
    const mk = (value, text, enabled) => {
      const o = document.createElement('option');
      o.value = value; o.textContent = text; o.disabled = !enabled;
      src.appendChild(o);
    };
    mk('matched', 'Matched (' + fmt(m.length) + ')', m.length > 0);
    mk('filtered', 'Filtered (' + (complete ? fmt(f.length) : '…') + ')', complete && f.length > 0);
    const usable = (v) => !!v && [...src.options].some((o) => o.value === v && !o.disabled);
    const pick = usable(aiWlSource) ? aiWlSource : usable('matched') ? 'matched' : usable('filtered') ? 'filtered' : 'matched';
    src.value = pick;
    src.title = src.selectedOptions[0]?.textContent || '';
    const n = pick === 'filtered' ? (complete ? f.length : 0) : m.length;
    btn.disabled = !n;
    btn.textContent = n ? '＋ Add ' + fmt(n) + ' to watchlist' : '＋ Add to watchlist';
  }
  function aiSetResults(matched, filtered, complete) {
    aiResults.matched = (matched || []).slice();
    aiResults.filtered = (filtered || []).slice();
    aiResults.complete = !!complete;
    if (!aiResults.matched.length && !aiResults.filtered.length && !aiResults.complete) aiWlSetStatus('');
    aiWlRefresh();
  }
  function aiAddResultsToWatchlist() {
    const src = $('#ai-wl-source'), tgt = $('#ai-wl-target');
    if (!src || !tgt) return;
    const mode = src.value === 'filtered' ? 'filtered' : 'matched';
    if (mode === 'filtered' && !aiResults.complete) { aiWlSetStatus('Filtered-out stocks are ready once the scan finishes.'); return; }
    const syms = (mode === 'filtered' ? aiResults.filtered : aiResults.matched).slice();
    if (!syms.length) { aiWlSetStatus(mode === 'filtered' ? 'No filtered-out stocks to add.' : 'No matched stocks to add.'); return; }
    const fmt = (n) => Number(n).toLocaleString('en-IN');
    let targetId = tgt.value, created = false;
    if (targetId === '__new') {
      if (watchlist.lists.length >= 20) {
        const msg = 'Maximum 20 watchlists — pick an existing watchlist.';
        showToast(msg); aiWlSetStatus(msg); return;
      }
      const def = (aiActiveTab === 'breakout' ? 'Breakout ' : 'Screener ')
        + new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
      const name = prompt('New watchlist name:', def);
      if (name === null) return;
      const clean = (name.trim() || def).slice(0, 40);
      const same = watchlist.lists.find((l) => l.name.toLowerCase() === clean.toLowerCase());
      if (same) targetId = same.id;
      else {
        const list = watchlist.createList(clean);
        if (!list) { showToast('Maximum 20 watchlists — pick an existing watchlist.'); return; }
        created = true; targetId = list.id; aiWlTarget = list.id;
      }
    }
    const res = watchlist.addToList(targetId, syms);
    if (!res) { showToast('Watchlist not found.'); return; }
    aiWlTarget = res.list.id;
    refreshWlSelect();
    pollQuotes();
    paintWlDetail(activePane()?.symbol);
    aiWlRefresh(true);
    const nm = res.list.name;
    let msg;
    if (!res.added) {
      if (!res.existing) {
        msg = 'Could not add to "' + nm + '" — the list is full at 1,000 (' + fmt(res.skipped) + ' skipped).';
      } else if (res.skipped) {
        msg = 'No new stocks added to "' + nm + '" — ' + fmt(res.existing) + ' already there, ' + fmt(res.skipped) + ' skipped because the list is full at 1,000.';
      } else {
        msg = 'All ' + fmt(syms.length) + ' selected stock' + (syms.length === 1 ? ' is' : 's are') + ' already in "' + nm + '".';
      }
    } else {
      msg = created
        ? 'Created watchlist "' + nm + '" with ' + fmt(res.added) + ' stock' + (res.added === 1 ? '' : 's')
        : 'Added ' + fmt(res.added) + ' stock' + (res.added === 1 ? '' : 's') + ' to "' + nm + '"';
      if (res.existing) msg += ' (' + fmt(res.existing) + ' already there)';
      if (res.skipped) msg += ' — list is full at 1,000, ' + fmt(res.skipped) + ' skipped';
      msg += '.';
    }
    if (res.invalid) msg += ' ' + fmt(res.invalid) + ' invalid/duplicate skipped.';
    aiWlSetStatus(msg);
    showToast(msg);
  }
  function aiPaintRows(host, result, histQuotes) {
    host.textContent = '';
    for (const sym of result) {
      const { price, chg } = aiQuoteBits(sym, histQuotes);
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'ai-match'; row.dataset.sym = sym;
      row.title = 'Open ' + sym + ' on the chart';
      row.innerHTML = '<span class="ai-match-sym"></span><span class="ai-match-price"></span><span class="ai-match-chg"></span>';
      row.querySelector('.ai-match-sym').textContent = sym;
      row.querySelector('.ai-match-price').textContent = price;
      const ch = row.querySelector('.ai-match-chg');
      if (chg == null) ch.textContent = '';
      else { ch.textContent = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%'; ch.classList.add(chg >= 0 ? 'ai-up' : 'ai-down'); }
      host.appendChild(row);
    }
  }
  function aiPaint(result, total, note, histQuotes, filtered) {
    const host = $('#ai-scan-results'); if (!host) return;
    host.textContent = '';
    const count = $('#ai-scan-count');
    if (count) count.textContent = result.length + ' of ' + total + ' stocks';
    aiSetResults(result, filtered || [], true);
    if (!result.length) { aiStatus('No stock matches all conditions.' + note); return; }
    aiStatus('Scanned ' + total + ' symbol' + (total === 1 ? '' : 's') + '.' + note);
    aiPaintRows(host, result, histQuotes);
  }
  let aiScanSeq = 0;
  function aiCapList(list) { return list.slice(0, 4).join(', ') + (list.length > 4 ? ', …' : ''); }
  function renderAiResults() {
    aiScanSeq++;   // cancels any in-flight history scan
    aiDeactivateIfEdited();
    const stopBtn = $('#ai-scan-stop'); if (stopBtn) stopBtn.hidden = true;
    const host = $('#ai-scan-results'); if (!host) return;
    host.textContent = '';
    const count = $('#ai-scan-count'); if (count) count.textContent = '';
    aiSetResults([], [], false);
    const p = aiParseInput();
    if (!p.lines.length) { aiStatus('Add at least one condition.'); return; }
    if (p.bad.length) { aiStatus('Unrecognized: ' + p.bad.join(' | ')); return; }
    const skipNote = p.unsupported.length ? ' Skipped: ' + aiCapList(p.unsupported) + ' (custom formulas need Chartink).' : '';
    if (aiNeedsHistory(p.conds)) {
      if (aiPaintCachedMatches()) return;
      aiStatus('This scan uses historical data. Press Scan now (or enable Auto every 5 min) to run it.' + skipNote);
      return;
    }
    const { syms, note } = aiTargetSymbols(p.conds, aiWatchlistUnion());
    if (!syms.length) { aiStatus(note || 'No symbols to scan.'); return; }
    const ok = new Set(syms.filter((s) => p.conds.every((c) => aiEval(s, c.expr))));
    const result = syms.filter((s) => ok.has(s));
    const filtered = syms.filter((s) => !ok.has(s));
    aiPaint(result, syms.length, note + skipNote, null, filtered);
  }
  function aiHistoryRange(conds) {
    let maxN = 0;
    const visitAtom = (atom) => { if (!atom) return; for (const a of (atom.args || [])) { const k = Number(a); if (Number.isFinite(k)) maxN = Math.max(maxN, k); } };
    const visitSide = (side) => {
      if (!side) return;
      if (side.k === 'math') { visitSide(side.a); visitSide(side.b); }
      else if (side.field) visitAtom(parseAiField(side.field));
    };
    const walk = (nd) => {
      if (!nd) return;
      if (nd.k === 'and' || nd.k === 'or') { walk(nd.a); walk(nd.b); }
      else { visitSide(nd.lhs); visitSide(nd.rhs); }
    };
    conds.forEach((c) => walk(c.expr));
    return maxN > 180 ? '2y' : '1y';
  }
  async function runAiScan() {
    const p = aiParseInput();
    if (!p.lines.length || p.bad.length) { renderAiResults(); return; }
    const skipNote = p.unsupported.length ? ' Skipped: ' + aiCapList(p.unsupported) + ' (custom formulas need Chartink).' : '';
    if (!aiNeedsHistory(p.conds)) {
      const { syms, note } = aiTargetSymbols(p.conds, aiWatchlistUnion());
      if (!syms.length) { aiStatus(note || 'No symbols to scan.'); return; }
      clearAiMatchesForActive();
      const ok = new Set(syms.filter((s) => p.conds.every((c) => aiEval(s, c.expr))));
      const result = syms.filter((s) => ok.has(s));
      const filtered = syms.filter((s) => !ok.has(s));
      aiPaint(result, syms.length, note + skipNote, null, filtered);
      storeAiMatchesForActive(result, syms.length, null, filtered);
      return;
    }
    const uni = await aiUniverse();
    const { syms, note } = aiTargetSymbols(p.conds, uni.syms);
    if (!syms.length) { aiStatus(note || 'No symbols to scan.'); return; }
    clearAiMatchesForActive();
    const range = aiHistoryRange(p.conds);
    const seq = ++aiScanSeq;
    const host = $('#ai-scan-results'); if (host) host.textContent = '';
    const count = $('#ai-scan-count'); if (count) count.textContent = '';
    aiSetResults([], [], false);
    const stopBtn = $('#ai-scan-stop'); if (stopBtn) stopBtn.hidden = false;
    aiStatus('Fetching daily history… 0/' + syms.length + ' (' + range + ')');
    const t0 = performance.now();
    const matched = new Set(), rejected = new Set();
    const histQuotes = new Map();
    const onEntry = (k, h) => {
      try {
        const ctx = aiCtx(k, h);
        const daily = ctx.series.daily;
        const lc = daily[daily.length - 1]?.c, pc = daily[daily.length - 2]?.c;
        if (lc != null) histQuotes.set(k, { price: lc, chg: pc ? ((lc - pc) / pc) * 100 : null });
        if (p.conds.every((c) => aiEval(k, c.expr, ctx))) matched.add(k);
        else rejected.add(k);
      } catch { /* unusable history for this symbol — skipped */ }
    };
    let lastPaint = 0, painted = -1;
    const onProgress = (done, total, failed) => {
      if (seq !== aiScanSeq) return;
      aiStatus('Scanning daily history… ' + done + '/' + total + ' · ' + matched.size + ' match' + (matched.size === 1 ? '' : 'es'));
      // Stream matches into the Matches column while the rest of the universe loads.
      const now = performance.now();
      if (matched.size && matched.size !== painted && now - lastPaint > 350) {
        lastPaint = now; painted = matched.size;
        const shown = [...matched];
        if (host) aiPaintRows(host, shown, histQuotes);
        if (count) count.textContent = matched.size + ' of ' + total + ' stocks so far';
        aiSetResults(shown, [], false);
      }
    };
    const res = await aiPrefetchHistories(syms, range, () => seq === aiScanSeq, onEntry, onProgress);
    if (stopBtn) stopBtn.hidden = true;
    if (seq !== aiScanSeq) return;
    const failed = res.failed;
    if (!matched.size && failed === syms.length) { aiStatus('Could not load daily history for any symbol. Check the server and try again.'); return; }
    const failNote = failed ? ' ' + failed + ' symbol' + (failed === 1 ? '' : 's') + ' could not be loaded.' : '';
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const resultSyms = syms.filter((s) => matched.has(s));
    const filteredSyms = syms.filter((s) => rejected.has(s));
    aiPaint(resultSyms, syms.length, note + skipNote + failNote + ' Done in ' + secs + ' s.', histQuotes, filteredSyms);
    storeAiMatchesForActive(resultSyms, syms.length, histQuotes, filteredSyms);
  }

  /* AI Screener opens as its own window (modal), like Fundamentals/News. */
  const aiModal = $('#ai-scan-modal');
  function openAiScan() {
    if (!aiModal) return;
    aiModal.hidden = false;
    closeTopPanels('#ai-scan-modal');
    renderAiResults();
    aiWlRefresh(true);
  }
  function closeAiScan() { if (aiModal) aiModal.hidden = true; }
  $('#ai-scan-btn')?.addEventListener('click', () => { if (aiModal && aiModal.hidden) openAiScan(); else closeAiScan(); });
  $('#ai-scan-close')?.addEventListener('click', closeAiScan);
  aiModal?.addEventListener('click', (e) => { if (e.target === aiModal) closeAiScan(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !aiModal?.hidden) closeAiScan(); });
  $('#ai-scan-now')?.addEventListener('click', () => { runAiScan(); });
  $('#ai-scan-stop')?.addEventListener('click', () => {
    aiScanSeq++;
    const stopBtn = $('#ai-scan-stop'); if (stopBtn) stopBtn.hidden = true;
    aiStatus('Scan stopped.');
  });
  $('#ai-cond-input')?.addEventListener('input', () => renderAiResults());
  /* ---- AI Screener tabs + Extra Options ---- */
  function paintAiExtra() {
    const sym = aiChartSym || activePane()?.symbol || '—';
    const lbl = $('#ai-alerts-sym'); if (lbl) lbl.textContent = sym;
    const host = $('#ai-alerts-list');
    if (host) {
      const mine = alerts.filter((a) => a.sym === sym);
      host.style.whiteSpace = 'pre-line';
      host.textContent = mine.length ? mine.map((a) => alertLabel(a)).join('\n') : 'No alerts for ' + sym + '.';
    }
  }
  function setAiTab(name) {
    aiActiveTab = name;
    document.querySelectorAll('[data-ai-tab]').forEach((b) => {
      const on = b.dataset.aiTab === name;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    for (const t of ['screener', 'breakout', 'extra']) {
      const el = document.getElementById('ai-tab-' + t);
      if (el) el.hidden = t !== name;
    }
    if (name === 'extra') paintAiExtra();
    aiWlRefresh(true);
  }
  document.querySelectorAll('[data-ai-tab]').forEach((b) => b.addEventListener('click', () => setAiTab(b.dataset.aiTab)));
  $('#ai-tab-extra')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ai-extra]'); if (!b) return;
    const act = b.dataset.aiExtra;
    closeAiScan();
    if (act === 'news') openNews(aiChartSym || undefined);
    else openFeaturePage(act);
  });
  $('#ai-bo-run')?.addEventListener('click', () => { runBreakoutScan(); });
  $('#ai-bo-stop')?.addEventListener('click', () => { boSeq++; const b = $('#ai-bo-stop'); if (b) b.hidden = true; boStatus('Scan stopped.'); });
  $('#ai-wl-source')?.addEventListener('change', (e) => { aiWlSource = e.target.value; aiWlRefresh(); });
  $('#ai-wl-target')?.addEventListener('change', (e) => { aiWlTarget = e.target.value; e.target.title = e.target.selectedOptions[0]?.textContent || ''; });
  $('#ai-wl-target')?.addEventListener('pointerdown', aiWlRefreshTargets);
  $('#ai-wl-target')?.addEventListener('focus', aiWlRefreshTargets);
  $('#ai-wl-add')?.addEventListener('click', aiAddResultsToWatchlist);
  aiWlRefresh(true);
  $('#ai-scan-results')?.addEventListener('click', (e) => {
    const row = e.target.closest('.ai-match'); if (!row) return;
    aiOpenChart(row.dataset.sym);
  });
  /* ---- saved screeners (named condition sets) + last-used state ---- */
  const AI_SAVED_KEY = 'am-fast-screeners-v1';
  const AI_STATE_KEY = 'am-fast-screener-state-v1';
  function loadSavedScreeners() {
    try { const o = JSON.parse(localStorage.getItem(AI_SAVED_KEY) || '{}'); return o && typeof o === 'object' ? o : {}; }
    catch { return {}; }
  }
  function persistSavedScreeners(o) { try { localStorage.setItem(AI_SAVED_KEY, JSON.stringify(o)); } catch { /* storage unavailable */ } }
  /* Matches are cached per saved screener (inside its record), so one
     screener's results never show under another. A new scan for the active
     screener clears its cache first and stores the fresh matches (with the
     quotes shown in the rows) when it completes. */
  let aiActiveScreener = null;
  function clearAiMatchesForActive() {
    if (!aiActiveScreener) return;
    const all = loadSavedScreeners();
    const rec = all[aiActiveScreener];
    if (!rec || !Array.isArray(rec.matches)) return;
    delete rec.matches; delete rec.matchQuotes; delete rec.matchTotal; delete rec.scannedAt; delete rec.filtered;
    all[aiActiveScreener] = rec;
    persistSavedScreeners(all);
    renderSavedScreeners();
  }
  function aiMatchQuotes(syms, histQuotes) {
    const mq = {};
    for (const s of syms) {
      const p = watchlist.prices ? watchlist.prices.get(s) : null;
      if (p && p.price != null) {
        const ref = p.prevClose ?? p.prev;
        mq[s] = { price: p.price, chg: ref ? ((p.price - ref) / ref) * 100 : null };
      } else {
        const h = histQuotes?.get(s);
        if (h) mq[s] = h;
      }
    }
    return mq;
  }
  let aiLastResults = null;
  function storeAiMatchesForActive(resultSyms, total, histQuotes, filteredSyms) {
    // Remember the latest scan even before the screener is named, so saving
    // right after a scan keeps its matches (and its filtered-out stocks).
    aiLastResults = {
      conds: $('#ai-cond-input')?.value || '',
      universe: $('#ai-universe')?.value || 'all',
      syms: resultSyms.slice(), filtered: (filteredSyms || []).slice(), total, histQuotes,
    };
    if (!aiActiveScreener || !Array.isArray(resultSyms)) return;
    const all = loadSavedScreeners();
    const rec = all[aiActiveScreener];
    if (!rec) return;
    rec.matches = resultSyms.slice();
    rec.filtered = (filteredSyms || []).slice();
    rec.matchQuotes = aiMatchQuotes(resultSyms, histQuotes);
    rec.matchTotal = total;
    rec.scannedAt = Date.now();
    all[aiActiveScreener] = rec;
    persistSavedScreeners(all);
    renderSavedScreeners();
  }
  function aiPaintCachedMatches() {
    const rec = aiActiveScreener ? loadSavedScreeners()[aiActiveScreener] : null;
    if (!rec || !Array.isArray(rec.matches)) return false;
    const hq = new Map(Object.entries(rec.matchQuotes || {}));
    const when = rec.scannedAt ? new Date(rec.scannedAt).toLocaleString('en-IN') : '';
    aiPaint(rec.matches, rec.matchTotal || rec.matches.length,
      ' (cached results' + (when ? ' from ' + when : '') + ' — Scan now to refresh)', hq, rec.filtered || []);
    return true;
  }
  function aiDeactivateIfEdited() {
    if (!aiActiveScreener) return;
    const rec = loadSavedScreeners()[aiActiveScreener];
    if (!rec) { aiActiveScreener = null; return; }
    if (($('#ai-cond-input')?.value || '') !== rec.conds
      || ($('#ai-universe')?.value || 'all') !== (rec.universe || 'all')) aiActiveScreener = null;
  }
  function saveAiSessionState() {
    try {
      localStorage.setItem(AI_STATE_KEY, JSON.stringify({
        conds: $('#ai-cond-input')?.value || '',
        universe: $('#ai-universe')?.value || 'all',
        active: aiActiveScreener,
      }));
    } catch { /* storage unavailable */ }
  }
  function applySavedScreener(name) {
    const s = loadSavedScreeners()[name];
    if (!s) return false;
    aiActiveScreener = name;
    const ta = $('#ai-cond-input'); if (ta) ta.value = s.conds || '';
    const uni = $('#ai-universe'); if (uni && (s.universe === 'all' || s.universe === 'watchlist')) uni.value = s.universe;
    const auto = $('#ai-auto');
    if (auto) { auto.checked = !!s.auto; auto.dispatchEvent(new Event('change', { bubbles: true })); }
    saveAiSessionState();
    const hasCache = aiPaintCachedMatches();
    if (!hasCache) renderAiResults();
    showToast('Loaded screener "' + name + '"');
    return hasCache;
  }
  function renderSavedScreeners() {
    const host = $('#ai-saved-list'); if (!host) return;
    host.textContent = '';
    const names = Object.keys(loadSavedScreeners()).sort((a, b) => a.localeCompare(b));
    if (!names.length) {
      host.innerHTML = '<span class="hint">No saved screeners yet — name your conditions above and press Save.</span>';
      return;
    }
    for (const name of names) {
      const rec = loadSavedScreeners()[name] || {};
      const row = document.createElement('div'); row.className = 'ai-saved-row';
      const load = document.createElement('button');
      load.type = 'button'; load.className = 'ai-saved-name';
      load.textContent = name + (Array.isArray(rec.matches) ? ' · ' + rec.matches.length + ' match' + (rec.matches.length === 1 ? '' : 'es') : '');
      load.title = Array.isArray(rec.matches) ? 'Load screener (shows its cached matches; Scan now refreshes)' : 'Load screener and scan';
      load.addEventListener('click', () => { const hasCache = applySavedScreener(name); if (!hasCache) runAiScan(); });
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'ai-saved-del'; del.textContent = '×';
      del.title = 'Delete saved screener';
      del.setAttribute('aria-label', 'Delete ' + name);
      del.addEventListener('click', () => {
        if (aiActiveScreener === name) aiActiveScreener = null;
        const cur = loadSavedScreeners(); delete cur[name]; persistSavedScreeners(cur); renderSavedScreeners();
        showToast('Deleted screener "' + name + '"');
      });
      row.append(load, del);
      host.appendChild(row);
    }
  }
  function saveCurrentScreener() {
    const nameEl = $('#ai-save-name');
    const name = (nameEl?.value || '').trim();
    if (!name) { showToast('Give your screener a name first.'); nameEl?.focus(); return; }
    const conds = ($('#ai-cond-input')?.value || '').trim();
    if (!conds) { showToast('Add at least one condition before saving.'); return; }
    const all = loadSavedScreeners();
    const existed = !!all[name];
    // Re-saving under the same name starts fresh: matches cached for the old
    // conditions belong to those conditions, not the new ones.
    const rec = { conds, universe: $('#ai-universe')?.value || 'all', auto: !!$('#ai-auto')?.checked, savedAt: Date.now() };
    if (aiLastResults && aiLastResults.conds === conds && aiLastResults.universe === rec.universe) {
      rec.matches = aiLastResults.syms.slice();
      rec.filtered = (aiLastResults.filtered || []).slice();
      rec.matchQuotes = aiMatchQuotes(aiLastResults.syms, aiLastResults.histQuotes);
      rec.matchTotal = aiLastResults.total;
      rec.scannedAt = Date.now();
    }
    all[name] = rec;
    aiActiveScreener = name;
    persistSavedScreeners(all);
    renderSavedScreeners();
    if (nameEl) nameEl.value = '';
    showToast((existed ? 'Updated' : 'Saved') + ' screener "' + name + '"');
  }
  $('#ai-save-btn')?.addEventListener('click', saveCurrentScreener);
  $('#ai-save-name')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveCurrentScreener(); } });
  $('#ai-cond-input')?.addEventListener('input', () => { aiDeactivateIfEdited(); saveAiSessionState(); });
  $('#ai-universe')?.addEventListener('change', () => { aiDeactivateIfEdited(); saveAiSessionState(); });
  /* restore last-used conditions/universe (+ active saved screener), then list saved screeners */
  try {
    const st = JSON.parse(localStorage.getItem(AI_STATE_KEY) || 'null');
    if (st) {
      const ta = $('#ai-cond-input'); if (ta && st.conds) ta.value = st.conds;
      const uni = $('#ai-universe'); if (uni && (st.universe === 'all' || st.universe === 'watchlist')) uni.value = st.universe;
      if (st.active && loadSavedScreeners()[st.active]) aiActiveScreener = st.active;
    }
  } catch { /* storage unavailable */ }
  renderSavedScreeners();

  /* Embedded screener chart with (near) home-chart parity: same timeframes,
     chart types, built-in indicators (via the shared recomputePane pipeline
     on a pseudo-pane), drawings (per-symbol store, editor popup reparented
     into the modal), grid/last-line toggles. The main layout behind the
     screener is untouched except that drawings/indicators state is shared per
     symbol. */
  let aiChart = null, aiChartSym = null, aiChartTf = '1D', aiChartSeq = 0, aiPane = null;
  function syncAiIndChips() {
    document.querySelectorAll('[data-ai-ind]').forEach((b) => {
      const on = !!aiPane?.enabled?.[b.dataset.aiInd];
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function setAiTool(mode) {
    if (aiChart) aiChart.drawingMode = mode;
    document.querySelectorAll('#ai-chart-tools [data-ai-tool]').forEach((b) => {
      const on = b.dataset.aiTool === mode;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function aiChartInstance() {
    if (aiChart) return aiChart;
    const canvas = $('#ai-chart-canvas');
    if (!canvas) return null;
    aiChart = new AM.FastChart(canvas, {
      isActive: () => !$('#ai-scan-modal')?.hidden,
      onHover: (c) => {
        if (!c) return;
        const sub = $('#ai-chart-sub');
        if (sub) sub.textContent = 'O ' + AM.fmtPrice(c.o) + '  H ' + AM.fmtPrice(c.h) + '  L ' + AM.fmtPrice(c.l) + '  C ' + AM.fmtPrice(c.c);
      },
      onDrawingChange: (arr) => applyDrawings(aiChartSym, arr, aiPane),
      onDrawingDrag: (arr) => broadcastDrawings(aiChartSym, arr, aiPane),
      onDrawingComplete: (d) => { showDrawingEditor(aiPane, d); if (!state.keepDrawing) setAiTool('select'); },
      onDrawingSelect: (d) => showDrawingEditor(aiPane, d),
      onTextRequest: (anchor) => {
        const host = $('#ai-chart-host');
        if (!host || !aiPane) return;
        let px = { x: 10, y: 10 };
        try {
          if (aiChart._yFn) px = aiChart._anchorPx(anchor, aiChart.visible().start, aiChart._yFn);
        } catch { /* fallback */ }
        const inp = document.createElement('input');
        inp.className = 'text-input'; inp.placeholder = 'Annotation… (Enter ↵)';
        inp.style.left = Math.max(4, Math.min(px.x, host.clientWidth - 190)) + 'px';
        inp.style.top = Math.max(4, px.y - 24) + 'px';
        host.appendChild(inp); inp.focus();
        let done = false;
        const finish = (save) => {
          if (done) return; done = true;
          const txt = save ? inp.value.trim() : ''; inp.remove();
          if (txt) {
            const drawing = { kind: 'text', a: { ...anchor }, text: txt };
            aiChart.addDrawing(drawing);
            applyDrawings(aiChartSym, aiChart.drawings, aiPane);
            showDrawingEditor(aiPane, drawing);
          }
          if (!state.keepDrawing) setAiTool('select');
        };
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') finish(true);
          else if (e.key === 'Escape') finish(false);
          e.stopPropagation();
        });
        inp.addEventListener('pointerdown', (e) => e.stopPropagation());
        inp.addEventListener('blur', () => { if (inp.value.trim()) finish(true); else if (!done) { done = true; inp.remove(); } });
      },
    });
    aiChart.theme = state.chartTheme;
    aiChart.accent = state.accent;
    aiChart.customColors = state.customColors;
    aiChart.tz = savedSize.tz || 'Asia/Kolkata';
    aiChart.type = $('#ai-chart-type')?.value || 'candles';
    aiChart.showGrid = $('#ai-chart-grid')?.checked !== false;
    aiChart.showLastLine = $('#ai-chart-last')?.checked !== false;
    const ap = activePane();
    aiPane = {
      isScreener: true,
      el: $('#ai-chart-host'), chart: aiChart,
      symbol: aiChartSym || ap?.symbol || 'RELIANCE', tf: aiChartTf,
      enabled: { ...(ap?.enabled || {}), volume: ap?.enabled?.volume ?? true },
      hiddenInd: new Set(), pineOn: false, version: 1, candles: [],
    };
    aiChart.showVolume = !!aiPane.enabled.volume;
    syncAiIndChips();
    return aiChart;
  }
  async function aiOpenChart(sym, tf) {
    if (!sym) return;
    const ch = aiChartInstance(); if (!ch || !aiPane) return;
    aiChartSym = sym;
    aiChartTf = tf || $('#ai-chart-tf')?.value || aiChartTf;
    aiPane.symbol = sym;
    aiPane.tf = aiChartTf;
    const symEl = $('#ai-chart-sym'); if (symEl) symEl.textContent = sym;
    const tfEl = $('#ai-chart-tf'); if (tfEl) tfEl.value = aiChartTf;
    const empty = $('#ai-chart-empty');
    if (empty) { empty.hidden = false; empty.textContent = 'Loading ' + sym + ' ' + aiChartTf + '…'; }
    const seq = ++aiChartSeq;
    try {
      const source = AM.getCandleSource?.() || 'auto';
      const r = await fetch('/api/candles?symbol=' + encodeURIComponent(sym) + '&tf=' + encodeURIComponent(aiChartTf) + '&source=' + encodeURIComponent(source));
      const j = await r.json();
      if (seq !== aiChartSeq) return;
      if (!Array.isArray(j.candles) || !j.candles.length) throw new Error(j.error || 'no candles');
      aiPane.candles = j.candles;
      aiChartInfo = { sym, source: j.source || '', price: j.candles[j.candles.length - 1]?.c ?? j.price ?? null, asOf: j.asOf || j.candles[j.candles.length - 1]?.t || 0 };
      paintAiBadge();
      ch.setEvents?.(j.events || null);   // dividend/split marker circles
      aiPane.version++;
      ch.setDrawings(cloneDrawings(drawStore[sym] || []));
      ch.type = $('#ai-chart-type')?.value || ch.type || 'candles';
      ch.showGrid = $('#ai-chart-grid')?.checked !== false;
      ch.showLastLine = $('#ai-chart-last')?.checked !== false;
      ch.showVolume = !!aiPane.enabled.volume;
      recomputePane(aiPane);
      ch.offset = 0;
      ch.resize();
      // Short histories (recent listings) would sit as a sliver at the right
      // edge at the default spacing; widen bars so they fill more of the pane.
      ch.spacing = j.candles.length < 80
        ? Math.min(32, Math.max(9, Math.floor(ch.plotW() / Math.max(1, j.candles.length)) || 9))
        : 9;
      ch.dirty = true;
      const last = j.candles[j.candles.length - 1];
      const sub = $('#ai-chart-sub');
      if (sub) sub.textContent = 'O ' + AM.fmtPrice(last.o) + '  H ' + AM.fmtPrice(last.h) + '  L ' + AM.fmtPrice(last.l) + '  C ' + AM.fmtPrice(last.c);
      if (empty) empty.hidden = true;
    } catch (e) {
      if (empty) { empty.hidden = false; empty.textContent = 'Could not load ' + sym + ': ' + String(e.message || e); }
    }
  }
  $('#ai-chart-tf')?.addEventListener('change', () => { if (aiChartSym) aiOpenChart(aiChartSym, $('#ai-chart-tf').value); });
  $('#ai-chart-type')?.addEventListener('change', (e) => { if (aiChart) { aiChart.type = e.target.value; aiChart.dirty = true; } });
  $('#ai-chart-grid')?.addEventListener('change', (e) => { if (aiChart) { aiChart.showGrid = e.target.checked; aiChart.dirty = true; } });
  $('#ai-chart-last')?.addEventListener('change', (e) => { if (aiChart) { aiChart.showLastLine = e.target.checked; aiChart.dirty = true; } });
  $('#ai-chart-tools')?.addEventListener('click', (e) => {
    const clr = e.target.closest('#ai-chart-clear-draw');
    if (clr) {
      if (aiChart && aiPane) { aiChart.setDrawings([]); applyDrawings(aiChartSym, [], aiPane); }
      return;
    }
    const b = e.target.closest('[data-ai-tool]');
    if (b) setAiTool(b.dataset.aiTool);
  });
  $('#ai-chart-inds')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ai-ind]');
    if (!b || !aiPane) return;
    const k = b.dataset.aiInd;
    aiPane.enabled[k] = !aiPane.enabled[k];
    if (k === 'volume' && aiChart) aiChart.showVolume = !!aiPane.enabled.volume;
    syncAiIndChips();
    aiPane.version++;
    recomputePane(aiPane);
  });

  let aiAutoTimer = null;
  const aiAutoCb = $('#ai-auto');
  if (aiAutoCb) aiAutoCb.addEventListener('change', () => {
    if (aiAutoCb.checked) {
      if (!aiAutoTimer) aiAutoTimer = setInterval(() => { if (isMarketOpenIST()) runAiScan(); }, 5 * 60 * 1000);
    } else if (aiAutoTimer) { clearInterval(aiAutoTimer); aiAutoTimer = null; }
  });
  /* ---- AI Chat: small local model in the browser (WebLLM/WebGPU) with a
     data-grounded built-in fallback. Opened from the home topbar and from
     inside the AI Screener; context follows whichever chart is in front. ---- */
  let chatEngine = null, chatLoading = false, chatBusy = false;
  const chatHistory = [];
  function chatStatus(msg) { const el = $('#ai-chat-status'); if (el) el.textContent = msg; }
  function chatAdd(role, text) {
    const host = $('#ai-chat-messages'); if (!host) return null;
    const div = document.createElement('div');
    div.className = 'ai-msg ' + role;
    div.textContent = text;
    host.appendChild(div);
    host.scrollTop = host.scrollHeight;
    return div;
  }
  function openAiChat() {
    const p = $('#ai-chat'); if (!p) return;
    p.hidden = false;
    if (!chatHistory.length) chatAdd('system', 'Ask me about the chart in front of you, a stock price, RSI/EMA/MACD, or the screener conditions. Load the small local model for open-ended chat.');
    setTimeout(() => { const inp = $('#ai-chat-input'); if (inp) { inp.scrollLeft = 0; inp.focus(); } }, 30);
  }
  function closeAiChat() { const p = $('#ai-chat'); if (p) p.hidden = true; }
  $('#ai-chat-btn')?.addEventListener('click', openAiChat);
  $('#ai-chat-open2')?.addEventListener('click', openAiChat);
  $('#ai-chat-close')?.addEventListener('click', closeAiChat);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#ai-chat')?.hidden) closeAiChat(); });
  function chatLastVal(arr) {
    if (!Array.isArray(arr)) return null;
    for (let i = arr.length - 1; i >= 0; i--) if (Number.isFinite(arr[i])) return arr[i];
    return null;
  }
  function chatContextData() {
    const inScreener = !$('#ai-scan-modal')?.hidden;
    const ap = activePane();
    const sym = inScreener && aiChartSym ? aiChartSym : ap?.symbol;
    const p = sym && watchlist.prices ? watchlist.prices.get(sym) : null;
    const ref = p ? (p.prevClose ?? p.prev) : null;
    const chg = p && p.price != null && ref ? ((p.price - ref) / ref) * 100 : null;
    const ser = inScreener && aiChart ? aiChart.series : state.lastSeries;
    return {
      sym, tf: inScreener ? aiChartTf : ap?.tf,
      price: p?.price ?? null, chg,
      rsi: chatLastVal(ser?.rsi),
      emaFast: chatLastVal(ser?.emaFast), emaSlow: chatLastVal(ser?.emaSlow),
      macdHist: chatLastVal(ser?.macd?.hist),
      conds: ($('#ai-cond-input')?.value || '').trim(),
      watchCount: watchlist.symbols?.length || 0,
    };
  }
  function chatRuleAnswer(qText) {
    const q = String(qText || '').toLowerCase();
    const ctx = chatContextData();
    const priceTxt = ctx.price != null ? AM.fmtPrice(ctx.price) : '—';
    const chgTxt = ctx.chg != null ? ((ctx.chg >= 0 ? '+' : '') + ctx.chg.toFixed(2) + '%') : '—';
    const who = ctx.sym || 'the active chart';
    if (/\b(price|ltp|cost|rate|value)\b/.test(q)) return `${who} (${ctx.tf || ''}) last price ${priceTxt} INR, day change ${chgTxt}. (Live quote data; delayed unless Dhan is configured in config.js.)`;
    if (q.includes('rsi')) return ctx.rsi != null
      ? `RSI(14) on ${who} is about ${ctx.rsi.toFixed(1)} — ${ctx.rsi > 70 ? 'overbought territory (above 70).' : ctx.rsi < 30 ? 'oversold territory (below 30).' : 'in the neutral 30–70 band.'}`
      : `RSI is not computed for ${who} right now. Enable RSI in Indicators (home chart) or the RSI chip (screener chart), then ask again.`;
    if (q.includes('ema') || q.includes('trend') || q.includes('moving average')) {
      if (ctx.emaFast != null && ctx.emaSlow != null) return `On ${who}, EMA20 is ${AM.fmtPrice(ctx.emaFast)} and EMA50 is ${AM.fmtPrice(ctx.emaSlow)} — EMA20 is ${ctx.emaFast >= ctx.emaSlow ? 'above' : 'below'} EMA50, so the short-term trend is ${ctx.emaFast >= ctx.emaSlow ? 'up' : 'down'}.`;
      return `EMA20/50 is not computed for ${who} right now. Enable EMA in Indicators and ask again.`;
    }
    if (q.includes('macd')) return ctx.macdHist != null
      ? `MACD histogram on ${who} is ${ctx.macdHist.toFixed(2)} (${ctx.macdHist >= 0 ? 'bullish momentum' : 'bearish momentum'}).`
      : 'MACD is not computed for this chart right now. Enable MACD in Indicators and ask again.';
    if (q.includes('screener') || q.includes('condition') || q.includes('scan')) return ctx.conds
      ? `Your screener conditions:\n${ctx.conds}\n\nA stock matches when every line holds. Indicator clauses (sma, rsi, macd, supertrend, daily/weekly OHLCV) run on real daily history when you press Scan now; custom Chartink ^…^ formulas are skipped.`
      : 'In the AI Screener, type one Chartink-style clause per line, e.g. ( {cash} ( daily close > daily sma ( close,20 ) and daily rsi ( 14 ) > 55 ) ), choose All NSE stocks or My watchlists, then Scan now.';
    if (/\b(buy|sell|should i)\b/.test(q)) return `I can't tell you to buy or sell — this is market data, not financial advice.\n\n${who}: ${priceTxt} INR (${chgTxt}).${ctx.rsi != null ? ` RSI ~${ctx.rsi.toFixed(1)}.` : ''} Check the trend, your risk per trade, and your own plan first.`;
    if (/\b(hello|hi|hey)\b/.test(q)) return `Hello! Ask me about ${who}'s price or trend, its RSI/EMA/MACD values, or how the screener conditions work. Load the small local model above for open-ended chat.`;
    return `${who} (${ctx.tf || ''}): last ${priceTxt} INR, day change ${chgTxt}.${ctx.rsi != null ? ` RSI ~${ctx.rsi.toFixed(1)}.` : ''} Your watchlist has ${ctx.watchCount} symbols. Tip: load the small local model (button above) for free-form questions, or ask me for the price, RSI, EMA trend, MACD, or screener help.`;
  }
  function chatSystemPrompt() {
    const ctx = chatContextData();
    return 'You are a concise trading-chart assistant inside the MarketViewer app. '
      + `Current chart: ${ctx.sym || 'none'} on ${ctx.tf || '-'} timeframe. Last price ${ctx.price != null ? AM.fmtPrice(ctx.price) + ' INR' : 'unknown'}, day change ${ctx.chg != null ? ctx.chg.toFixed(2) + '%' : 'unknown'}`
      + `${ctx.rsi != null ? `, RSI ~${ctx.rsi.toFixed(1)}` : ''}${ctx.emaFast != null && ctx.emaSlow != null ? `, EMA20 ${AM.fmtPrice(ctx.emaFast)} vs EMA50 ${AM.fmtPrice(ctx.emaSlow)}` : ''}. `
      + `${ctx.conds ? `Screener conditions: ${ctx.conds}. ` : ''}Watchlist size: ${ctx.watchCount}. `
      + 'Answer helpfully and briefly in plain text. Never claim to place trades. Add that this is not financial advice when asked for buy/sell calls.';
  }
  async function chatLoadModel() {
    if (chatEngine || chatLoading) return;
    const modelId = $('#ai-chat-model')?.value || 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC';
    chatLoading = true;
    chatStatus('Loading local model…');
    try {
      if (!window.WebGPU || !(await window.WebGPU.requestAdapter().catch(() => null))) {
        // WebLLM needs WebGPU; still try the engine creation below and let it report.
      }
      const webllm = await import('https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.78/+esm');
      chatEngine = await webllm.CreateMLCEngine(modelId, {
        initProgressCallback: (p) => chatStatus(p.text || 'Loading local model…'),
      });
      chatStatus('Local model ready: ' + modelId.split('-q4')[0]);
      chatAdd('system', 'Local model loaded (' + modelId + '). It runs entirely in this browser.');
    } catch (e) {
      chatEngine = null;
      chatStatus('Local model unavailable — using built-in answers');
      chatAdd('system', 'Could not load the local model (' + String(e?.message || e) + '). I will answer from live app data with built-in rules.');
    } finally {
      chatLoading = false;
    }
  }
  $('#ai-chat-load')?.addEventListener('click', () => { chatLoadModel(); });
  /* Ask the local model with streaming replies and a hard deadline: on slow
     hardware the first token can take a while, and without a timeout the
     bubble hangs on "…" forever (seen in the user's recording). On timeout
     generation is interrupted and the caller falls back to built-in rules,
     keeping any partial text already streamed. */
  async function chatModelAnswer(messages, bubble) {
    const deadline = Date.now() + 60000;
    let acc = '';
    const stream = await chatEngine.chat.completions.create({ messages, temperature: 0.4, max_tokens: 400, stream: true });
    for await (const chunk of stream) {
      const piece = chunk?.choices?.[0]?.delta?.content || chunk?.choices?.[0]?.message?.content || '';
      if (piece) {
        acc += piece;
        if (bubble) bubble.textContent = acc;
      }
      if (Date.now() > deadline) {
        try { chatEngine.interruptGenerate?.(); } catch { /* ignore */ }
        const err = new Error('local model timed out');
        err.partial = acc.trim();
        throw err;
      }
    }
    return acc.trim();
  }
  $('#ai-chat-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = $('#ai-chat-input');
    const text = (inp?.value || '').trim();
    if (!text || chatBusy) return;
    inp.value = '';
    chatAdd('user', text);
    chatHistory.push({ role: 'user', content: text });
    chatBusy = true;
    const thinking = chatAdd('assistant', '…');
    try {
      let answer = null;
      if (chatEngine) {
        const messages = [{ role: 'system', content: chatSystemPrompt() }, ...chatHistory.slice(-6)];
        try {
          answer = await chatModelAnswer(messages, thinking);
        } catch (err) {
          if (err?.partial) {
            answer = err.partial;
            chatHistory.push({ role: 'assistant', content: answer });
            if (thinking) thinking.textContent = answer;
            chatStatus('Local model timed out — partial answer shown');
            chatAdd('system', 'The local model stopped after 60s; the answer above may be incomplete.');
            return;
          }
          throw err;
        }
      }
      if (!answer) answer = chatRuleAnswer(text);
      chatHistory.push({ role: 'assistant', content: answer });
      if (thinking) thinking.textContent = answer;
    } catch (err) {
      const answer = chatRuleAnswer(text);
      chatHistory.push({ role: 'assistant', content: answer });
      if (thinking) thinking.textContent = answer;
      chatStatus('Model error — answered from live data instead');
    } finally {
      chatBusy = false;
      const host = $('#ai-chat-messages'); if (host) host.scrollTop = host.scrollHeight;
      inp.scrollLeft = 0;
      inp.focus();
    }
  });
  buildThemeGrid();
  applyThemeToChrome();
  syncCustomColorInputs();
  renderTemplatesList();
  renderAlerts();
  syncRailToggles();
  applyChartSettings();
  setLayout(1);
  renderDrawBar();
  clampDrawBar();
  requestAnimationFrame(() => clampDrawBar());   // layout may settle after first clamp
  initPaneEdgeDrag();
  paintSyncUi();
})();
