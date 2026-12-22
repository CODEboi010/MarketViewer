/*
 * ============================================================================
 *  app.js — glue (multi-pane edition)
 * ----------------------------------------------------------------------------
 *  Pattern (copy into MarketViewer): state lives OUTSIDE renderers; data changes
 *  bump a per-pane `version`; indicators recompute on version change; pixels
 *  redraw on one rAF loop when dirty. Layouts: 1 / 2-up / 4-grid panes, each
 *  pane is its own FastChart + symbol; click a pane to make it active —
 *  symbol box, watchlist, drawings, replay and alerts target it.
 *  Engine toggle swaps all panes for TradingView's official widget.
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
    engine: 'canvas',          // 'canvas' | 'tv'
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
  const SYNC_DEFAULTS = { symbol: true, timeframe: true, indicators: true, drawings: false, crosshair: true, range: false };
  const SYNC_META = [
    { key: 'symbol', label: 'Symbol', desc: 'Same stock or index on every chart' },
    { key: 'timeframe', label: 'Timeframe', desc: 'Same interval — turn off for multi-timeframe charts' },
    { key: 'indicators', label: 'Indicators', desc: 'Same indicator set on every chart' },
    { key: 'drawings', label: 'Drawings', desc: 'Share drawings across every chart' },
    { key: 'crosshair', label: 'Crosshair', desc: 'Show the crosshair at the same time on all charts' },
    { key: 'range', label: 'Date range', desc: 'Sync scroll and zoom to the same time range' },
  ];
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
  const badge = $('#source-badge');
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
    if (state.engine === 'tv') return;
    const p = activePane(); const b = p?.info; if (!b) return;
    const q = state.quote;
    const freshQ = q && Date.now() - q.at < 20000;
    const realtime = freshQ && q.provider === 'dhan';
    const closed = !realtime && Date.now() / 1000 - b.asOf > 900;
    const status = closed ? 'market closed' : realtime ? 'live' : 'delayed feed';
    badge.textContent = `${b.source}${b.price ? ' · ' + AM.fmtPrice(b.price) : ''} · ${status}`;
    badge.classList.toggle('demo', closed || String(b.source).includes('DEMO'));
  }

  /* ---------------- drawings & alerts storage ---------------- */
  const SYNC_DRAW_KEY = 'am-fast-sync-drawings-v1';
  function loadAllDrawings() { try { return JSON.parse(localStorage.getItem(LS.drawings)) || {}; } catch { return {}; } }
  function saveDrawings(sym, arr) {
    const all = loadAllDrawings(); all[sym] = arr;
    try { localStorage.setItem(LS.drawings, JSON.stringify(all)); } catch { /* ignore */ }
  }
  function loadSyncDrawStore() {
    try { const a = JSON.parse(localStorage.getItem(SYNC_DRAW_KEY)); return Array.isArray(a) ? a : null; } catch { return null; }
  }
  function saveSyncDrawStore(arr) { try { localStorage.setItem(SYNC_DRAW_KEY, JSON.stringify(arr || [])); } catch { /* ignore */ } }
  function loadDrawingsForPane(p) {
    if (!p?.chart) return;
    if (sync.drawings) {
      if (!syncDrawLoaded) { syncDrawStore = cloneDrawings(drawStore[p.symbol] || []); syncDrawLoaded = true; saveSyncDrawStore(syncDrawStore); }
      p.chart.setDrawings(cloneDrawings(syncDrawStore));
      return;
    }
    p.chart.setDrawings(cloneDrawings(drawStore[p.symbol] || []));
  }

  /* Central drawing store: one source of truth per symbol. Every pane showing
     that symbol (any timeframe — anchors are time+price) mirrors it live,
     including mid-drag via onDrawingDrag broadcasts. Undo/redo per symbol.
     When "Drawings" sync is ON, one shared array in am-fast-sync-drawings-v1
     is mirrored to every chart regardless of symbol; turning sync OFF copies
     that shared set into each pane's symbol store so nothing visually changes. */
  const drawStore = loadAllDrawings();
  const drawUndo = {}, drawRedo = {};
  let syncDrawStore = loadSyncDrawStore();
  let syncDrawLoaded = Array.isArray(syncDrawStore);
  if (!Array.isArray(syncDrawStore)) syncDrawStore = [];
  let syncDrawUndo = [], syncDrawRedo = [];
  function cloneDrawings(a) { return JSON.parse(JSON.stringify(a || [])); }
  /* Live mirror while an anchor is being dragged. The stored/undo snapshot is
     only committed by applyDrawings when the drag ends, so the whole drag is a
     single undo step (and a cancelled drag never persists). */
  function broadcastDrawings(sym, arr, srcPane) {
    if (sync.drawings) {
      for (const p of panes) if (p !== srcPane && p.chart) p.chart.setDrawings(cloneDrawings(arr));
      return;
    }
    for (const p of panes) if (p !== srcPane && p.symbol === sym && p.chart) p.chart.setDrawings(cloneDrawings(arr));
  }
  function applyDrawings(sym, arr, srcPane, record = true) {
    if (sync.drawings) {
      const cur = syncDrawStore || [];
      if (record && JSON.stringify(cur) !== JSON.stringify(arr)) {
        syncDrawUndo.push(cloneDrawings(cur));
        if (syncDrawUndo.length > 60) syncDrawUndo.shift();
        syncDrawRedo = [];
      }
      syncDrawStore = cloneDrawings(arr);
      saveSyncDrawStore(syncDrawStore);
      for (const p of panes) if (p !== srcPane && p.chart) p.chart.setDrawings(cloneDrawings(arr));
      return;
    }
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
  function enableDrawingsSync() {
    const a = activePane();
    syncDrawStore = cloneDrawings(a ? (drawStore[a.symbol] || a.chart?.drawings || []) : []);
    syncDrawLoaded = true;
    syncDrawUndo = []; syncDrawRedo = [];
    saveSyncDrawStore(syncDrawStore);
    for (const p of panes) if (p.chart) { p.chart.setDrawings(cloneDrawings(syncDrawStore)); p.chart.dirty = true; }
  }
  function disableDrawingsSync() {
    const canon = cloneDrawings(syncDrawStore);
    const touched = new Set();
    for (const p of panes) {
      touched.add(p.symbol);
      if (p.chart) { p.chart.setDrawings(cloneDrawings(canon)); p.chart.dirty = true; }
    }
    for (const sym of touched) { saveDrawings(sym, cloneDrawings(canon)); drawUndo[sym] = []; drawRedo[sym] = []; }
    if (touched.size) {
      const fresh = loadAllDrawings();
      for (const k of Object.keys(drawStore)) delete drawStore[k];
      Object.assign(drawStore, fresh);
    }
    syncDrawUndo = []; syncDrawRedo = [];
    syncDrawStore = []; syncDrawLoaded = false;
    try { localStorage.removeItem(SYNC_DRAW_KEY); } catch { /* ignore */ }
  }
  let editedDrawing = null, editedDrawingPane = null;
  function closeDrawingEditor() {
    const el = $('#drawing-editor'); if (el) el.hidden = true;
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
    const color = $('#drawing-color'), width = $('#drawing-width'), opacity = $('#drawing-opacity');
    color.value = /^#[0-9a-f]{6}$/i.test(d.color || '') ? d.color : '#4fc3f7';
    width.value = String(d.width || 1.5);
    opacity.value = String(d.opacity ?? 100);
    $('#drawing-lock').textContent = d.locked ? 'Unlock' : 'Lock';
    const pts = p.chart._getPoints(d);
    let x = 20, y = 50;
    try {
      const wrapRect = $('#chart-wrap').getBoundingClientRect();
      const paneRect = p.el.getBoundingClientRect();
      if (pts[0] && p.chart._yFn) {
        const px = p.chart._anchorPx(pts[0], p.chart.visible().start, p.chart._yFn);
        const paneX = paneRect.left - wrapRect.left;
        const paneY = paneRect.top - wrapRect.top;
        x = Math.max(8, Math.min(wrapRect.width - 300, paneX + px.x + 12));
        y = Math.max(35, Math.min(wrapRect.height - 150, paneY + px.y + 12));
      }
    } catch { /* default position */ }
    el.style.left = x + 'px'; el.style.top = y + 'px'; el.hidden = false;
  }
  function updateEditedDrawing() {
    if (!editedDrawing || !editedDrawingPane) return;
    editedDrawing.color = $('#drawing-color').value;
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
    if (sync.drawings) {
      if (!syncDrawUndo.length) { showToast('Nothing to undo'); return; }
      syncDrawRedo.push(cloneDrawings(syncDrawStore));
      applyDrawings(p.symbol, syncDrawUndo.pop(), null, false);
      return;
    }
    const st = drawUndo[p.symbol];
    if (!st?.length) { showToast('Nothing to undo on ' + p.symbol); return; }
    (drawRedo[p.symbol] ||= []).push(cloneDrawings(drawStore[p.symbol] || []));
    applyDrawings(p.symbol, st.pop(), p, false);
    loadDrawingsForPane(p); p.chart.dirty = true;
  }
  function redoDrawings() {
    const p = activePane(); if (!p) return;
    if (sync.drawings) {
      if (!syncDrawRedo.length) { showToast('Nothing to redo'); return; }
      syncDrawUndo.push(cloneDrawings(syncDrawStore));
      applyDrawings(p.symbol, syncDrawRedo.pop(), null, false);
      return;
    }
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
      if (now - (a.lastFired || 0) <= 60000) continue;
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
      a.lastFired = now; changed = true;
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
    const now = performance.now();
    if (now - fpsAt > 500) {
      const fps = Math.round(frames * 1000 / (now - fpsAt));
      const bars = panes.reduce((a, p) => a + p.candles.length, 0);
      if (CFG.showPerfHud && state.engine !== 'tv') hud.textContent = `${fps} fps · draw ${drawMs.toFixed(1)}ms · ${draws} draws/0.5s · ${bars} bars`;
      frames = 0; draws = 0; fpsAt = now;
    }
  }
  requestAnimationFrame(loop);

  /* ---------------- TradingView engine ---------------- */
  let tvScriptPromise = null, tvSeq = 0;
  const TV_INTERVAL = { '1m': '1', '2m': '2', '5m': '5', '15m': '15', '30m': '30', '1H': '60', '1D': 'D', '1W': 'W' };
  function tvSymbol(sym) {
    const s = sym.toUpperCase();
    // Verified live (13 Dec 2026): free widget rejects NSE:*, accepts BSE:* daily end-of-day.
    if (s === 'SENSEX') return 'BSE:SENSEX';
    if (s === 'BTC') return 'BINANCE:BTCUSDT';
    if (s === 'ETH') return 'BINANCE:ETHUSDT';
    if (CFG.knownIndices.includes(s)) return 'NSE:' + s;
    return 'BSE:' + s;
  }
  function loadTvScript() {
    if (window.TradingView) return Promise.resolve();
    if (!tvScriptPromise) {
      tvScriptPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://s3.tradingview.com/tv.js';
        s.onload = resolve; s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    return tvScriptPromise;
  }
  async function renderTvWidget(sym, tf) {
    const my = ++tvSeq;
    try { await loadTvScript(); }
    catch (e) { badge.textContent = 'TradingView failed to load — back to canvas'; setEngine('canvas'); return; }
    if (my !== tvSeq || state.engine !== 'tv') return;
    $('#tv-container').innerHTML = '';
    const tsym = tvSymbol(sym);
    new window.TradingView.widget({
      autosize: true, symbol: tsym,
      interval: tsym.startsWith('BSE:') ? 'D' : (TV_INTERVAL[tf] || '5'),
      timezone: 'Asia/Kolkata', theme: 'dark', style: '1', locale: 'en',
      toolbar_bg: '#0e1217', enable_publishing: false, allow_symbol_change: true,
      container_id: 'tv-container',
    });
  }
  function setEngine(engine) {
    state.engine = engine;
    document.querySelectorAll('#engine-group button').forEach((b) => b.classList.toggle('on', b.dataset.engine === engine));
    $('#panes').hidden = engine === 'tv';
    $('#tv-host').hidden = engine !== 'tv';
    hud.style.display = (engine === 'tv' || !CFG.showPerfHud) ? 'none' : '';
    const p = activePane();
    if (engine === 'tv') { if (p) loadSymbol(p.symbol, state.tf); }
    else { recomputeAll(); if (!panes.some((x) => x.candles.length)) loadAllPanes(); }
  }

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
      isActive: () => p === activePane(),
      onDrawingChange: (arr) => applyDrawings(p.symbol, arr, p),
      onDrawingDrag: (arr) => broadcastDrawings(p.symbol, arr, p),
      onDrawingComplete: (d) => {
        if (p === activePane()) showDrawingEditor(p, d);
        if (p === activePane() && !state.keepDrawing) setTool('');
      },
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
        const commit = () => {
          if (done) return; done = true;
          const txt = inp.value.trim(); inp.remove();
           if (txt) {
             const drawing = { kind: 'text', a: { ...anchor }, text: txt };
             p.chart.addDrawing(drawing);
             showDrawingEditor(p, drawing);
           }
          if (p === activePane() && !state.keepDrawing) setTool('');
        };
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape') { done = true; inp.remove(); if (p === activePane()) setTool(''); }
          e.stopPropagation();
        });
        inp.addEventListener('pointerdown', (e) => e.stopPropagation());
        inp.addEventListener('blur', commit);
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
  /* opts.fresh: ignore existing panes (named-layout load builds from scratch).
     opts.deferLoad: caller loads each pane itself.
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
    n = Math.min(12, Math.max(1, Number(n) || 1));
    state.activeIdx = Math.min(state.activeIdx, n - 1);
    host.className = 'panes layout-' + n;
    host.innerHTML = '';
    panes = [];
    const mk = (i) => {
      const k = keep[i];
      const fallbackSym = PANE_DEFAULTS[i] || CFG.popularSymbols?.[i] || 'TCS';
      const symbol = k?.symbol || (sync.symbol && seed.symbol ? seed.symbol : fallbackSym);
      const init = k || { tf: seed.tf, enabled: seed.enabled, pineOn: seed.pineOn, hiddenInd: seed.hiddenInd };
      const p = createPane(i, symbol, init);
      host.appendChild(p.el); panes[i] = p; return p;
    };
    for (let i = 0; i < n; i++) mk(i);
    const count = $('#layout-count'); if (count) count.value = String(n);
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
  async function loadPane(p, symbol, tf) {
    symbol = (AM.parseSymbols(String(symbol))[0] || String(symbol)).toUpperCase();
    p.symbol = symbol; p.tf = tf;
    const mySeq = ++p.seq;
    if (p.aborter) p.aborter.abort();
    p.aborter = new AbortController();
    const isActive = p === activePane();
    if (isActive) { state.tf = p.tf; syncTfUi(); }
    if (isActive && state.engine === 'canvas') { loadingEl.hidden = false; badge.textContent = 'loading…'; badge.classList.remove('demo'); }
    document.querySelectorAll('.wl-row').forEach((r) => r.classList.toggle('active', r.dataset.sym === p.symbol && isActive));
    try {
      const r = await AM.getCandles(p.symbol, tf, p.aborter.signal);
      if (mySeq !== p.seq) return;
      p.candles = r.candles;
      // Long intervals commonly contain far fewer candles than intraday
      // charts. Fit them into the available plot instead of inheriting a
      // zoomed-in 1m/5m spacing from the previous symbol or timeframe.
      if (['4H', '1W', '1M'].includes(tf)) {
        const plotW = p.chart.plotW();
        p.chart.spacing = Math.max(4, Math.min(18, (plotW / Math.max(1, p.candles.length)) * 0.86));
      } else {
        // Do not carry a zoomed-out long-timeframe spacing into intraday data.
        p.chart.spacing = 9;
      }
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
    if (state.engine === 'tv') {
      p.symbol = symbol;
      loadingEl.hidden = true;
      const ts = tvSymbol(p.symbol);
      badge.textContent = 'TradingView widget · ' + ts +
        (ts.startsWith('BSE:') ? ' · daily, end-of-day (free-widget limit)'
          : CFG.knownIndices.includes(p.symbol) ? ' · NSE indices blocked in free widget, use My chart' : '');
      badge.classList.remove('demo');
      paintLegend(null);
      $('#symbol-input').value = p.symbol;
      document.title = `${p.symbol} ${p.tf} · MarketViewer`;
      renderTvWidget(p.symbol, tf);
      return;
    }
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
  /* Mirror a user pan/zoom on one chart to every other chart as the same
     visible time window (each chart converts it to its own bar spacing). */
  function broadcastTimeRange(src) {
    if (!sync.range || syncingRange || !src) return;
    const r = src.viewRange ? src.viewRange() : null; if (!r) return;
    syncingRange = true;
    try {
      for (const q of panes) if (q.chart && q.chart !== src) q.chart.applyTimeRange(r);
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
      if (state.engine === 'tv') continue;
      delay += 90;
      jobs.push(new Promise((res) => setTimeout(() => {
        // Skip if another timeframe click happened while this staggered load waited.
        if (!cancelled?.() && panes.includes(q) && q.tf === tf) loadPane(q, q.symbol, q.tf).then(res, res); else res();
      }, delay)));
    }
    return Promise.all(jobs);
  }
  function syncSymbolToAll(cancelled) {
    const a = activePane(); if (!a || state.engine === 'tv') return Promise.resolve();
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
    const a = activePane(); if (!a || state.engine === 'tv') return Promise.resolve();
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
    if (key === 'drawings') {
      if (on) enableDrawingsSync(); else disableDrawingsSync();
    } else if (key === 'crosshair' && !on) {
      for (const q of panes) q.chart?.setHoverAt(null);
    } else if (on && a && !opts.silent) {
      if (key === 'indicators') syncIndicatorsToAll();
      else if (key === 'timeframe') { syncTfUi(); job = syncTimeframeToAll(a.tf); }
      else if (key === 'symbol') job = syncSymbolToAll();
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
    $('#replay-toggle').textContent = 'Replay';
  }
  function toggleReplay() {
    const p = activePane(); if (!p) return;
    if (state.replay.on) { exitReplay(); p.version++; recomputePane(p); paintLegend(p.candles[p.candles.length - 1]); return; }
    if (!p.candles.length) return;
    state.replay.on = true;
    state.replay.idx = p.candles.length;
    replayBar.hidden = false;
    replaySlider.max = p.candles.length; replaySlider.min = 10;
    $('#replay-toggle').textContent = '● Replaying';
    replayPaint();
  }

  /* ---------------- quotes & live tick stream ---------------- */
  let ltpFlashTimer = null;
  function updateLtp(sym, price) {
    const p = activePane(); if (!p || p.symbol !== sym) return;
    const prev = state.lastTickPrice;
    const el = $('#ltp-price'), chgEl = $('#ltp-chg'), box = $('#ltp-box');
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
      const cur = p.candles[p.candles.length - 1];
      if (q.asOf && q.asOf < cur.t - (AM.tfSeconds[p.tf] || 300) * 2) continue;   // stale quote: don't rewrite a newer bar
      cur.c = q.price; cur.h = Math.max(cur.h, q.price); cur.l = Math.min(cur.l, q.price);
      if (q.volume != null && Number.isFinite(+q.volume)) cur.v = Math.max(cur.v || 0, +q.volume);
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
    if (state.engine === 'tv' || document.hidden) return;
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
    if (state.engine === 'tv' || document.hidden || state.quote?.provider !== 'dhan' || state.fastPolling) return;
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
  function openNews() { const m = $('#news-modal'); if (!m) return; m.hidden = false; loadNews(activePane()?.symbol); }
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
  // Live symbol search via ISM (/api/ism/search): NSE autocomplete + cache + Yahoo, debounced
  let searchTimer = null, searchAbort = null;
  let searchMarket = 'ALL';
  function renderSearchResults(results) {
    const host = $('#search-results'); if (!host) return;
    const list = (results || []).filter((x) => searchMarket === 'ALL' || (x.exchange || 'NSE').toUpperCase() === searchMarket);
    host.innerHTML = list.length ? list.slice(0, 30).map((x) =>
      `<button class="search-result" data-symbol="${String(x.symbol).replace(/"/g, '&quot;')}"><b>${x.symbol}</b><span>${x.company_name || x.name || ''} · ${x.exchange || 'NSE'}</span></button>`).join('')
      : '<div class="hint">No matching symbols.</div>';
  }
  $('#symbol-input').addEventListener('input', (e) => {
    const q = e.target.value.trim();
    const popup = $('#search-popup'); if (popup) popup.hidden = false;
    const local = (CFG.popularSymbols || []).filter((s) => s.toLowerCase().includes(q.toLowerCase()))
      .map((symbol) => ({ symbol, company_name: CFG.symbolNames?.[symbol] || '', exchange: symbol.includes('NIFTY') || symbol === 'SENSEX' ? 'INDEX' : 'NSE' }));
    renderSearchResults(local);
    clearTimeout(searchTimer);
    if (q.length < 2 || !location.protocol.startsWith('http')) return;
    searchTimer = setTimeout(async () => {
      try {
        if (searchAbort) searchAbort.abort();
        searchAbort = new AbortController();
        const r = await fetch('/api/ism/search?q=' + encodeURIComponent(q), { signal: searchAbort.signal });
        if (!r.ok) return;
        const j = await r.json();
        renderSearchResults([...(j.results || []), ...local]);
        const dl = $('#symbol-suggestions');
        const have = new Set([...dl.options].map((o) => o.value));
        for (const res of (j.results || [])) {
          if (!res.symbol || have.has(res.symbol)) continue;
          have.add(res.symbol);
          const o = document.createElement('option');
          o.value = res.symbol;
          o.label = res.company_name || '';
          dl.appendChild(o);
        }
      } catch { /* keep static suggestions */ }
    }, 300);
  });
  $('#symbol-input').addEventListener('focus', () => {
    $('#search-popup').hidden = false;
    renderSearchResults((CFG.popularSymbols || []).map((symbol) => ({
      symbol, company_name: CFG.symbolNames?.[symbol] || '',
      exchange: symbol.includes('NIFTY') || symbol === 'SENSEX' ? 'INDEX' : 'NSE',
    })));
  });
  $('#search-popup-close')?.addEventListener('click', () => { $('#search-popup').hidden = true; });
  $('#search-popup')?.addEventListener('click', (e) => {
    const filter = e.target.closest('[data-market]');
    if (filter) {
      searchMarket = filter.dataset.market;
      document.querySelectorAll('.search-filters [data-market]').forEach((b) => b.classList.toggle('on', b === filter));
      renderSearchResults([]);
      return;
    }
    const row = e.target.closest('.search-result');
    if (row) { $('#symbol-input').value = row.dataset.symbol; $('#search-popup').hidden = true; loadSymbol(row.dataset.symbol, state.tf); }
  });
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
  $('#news-refresh')?.addEventListener('click', () => loadNews(activePane()?.symbol, true));
  $('#news-top')?.addEventListener('click', openNews);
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
  $('#portfolio-top')?.addEventListener('click', openPortfolio);
  $('#pf-close')?.addEventListener('click', closePortfolio);
  $('#pf-modal')?.addEventListener('click', (e) => { if (e.target === $('#pf-modal')) closePortfolio(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#pf-modal')?.hidden) closePortfolio(); });
  $('#pf-exec')?.addEventListener('click', pfExecuteTrade);
  $('#pf-reset')?.addEventListener('click', () => {
    if (!confirm('Reset the paper portfolio to starting capital and delete all paper trades?')) return;
    portfolio = { startingCash: PF_START, trades: [] };
    savePortfolio(); renderPortfolio(); showToast('Paper portfolio reset');
  });
  $('#calendar-top')?.addEventListener('click', openCalendar);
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
  // Tapping outside the topbar dismisses open dropdown panels and the search popup.
  document.addEventListener('pointerdown', (e) => {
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
      const mw = Math.min(238, window.innerWidth - 16);
      let left = Math.min(r.left, window.innerWidth - 8 - mw);
      left = Math.max(8, left);
      tfMenu.style.position = 'fixed';
      tfMenu.style.left = left + 'px';
      tfMenu.style.right = 'auto';
      tfMenu.style.top = Math.round(r.bottom + 6) + 'px';
      tfMenu.style.width = mw + 'px';
      const cur = tfMenu.querySelector('[data-tf].on') || tfMenu.querySelector('[data-tf]');
      cur?.focus({ preventScroll: true });
    }
  }
  window.addEventListener('resize', () => { if (tfMenu && !tfMenu.hidden) setTfMenu(false); });
  tfBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setTfMenu(tfMenu.hidden);
  });
  tfMenu?.addEventListener('keydown', (e) => {
    const items = [...tfMenu.querySelectorAll('[data-tf]')];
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
    const b = e.target.closest('[data-tf]'); if (!b) return;
    const tf = b.dataset.tf;
    const p = activePane(); if (!p) return;
    setTfMenu(false);
    p.tf = tf; state.tf = tf;
    syncTfUi();
    if (state.engine === 'tv') { loadSymbol(p.symbol, tf); return; }
    // Timeframe sync OFF: only the active chart changes interval.
    loadPane(p, p.symbol, tf);
    if (sync.timeframe) syncTimeframeToAll(tf);
  });
  $('#engine-group').addEventListener('click', (e) => {
    const b = e.target.closest('[data-engine]'); if (!b) return;
    setEngine(b.dataset.engine);
  });
  $('#layout-group').addEventListener('click', (e) => {
    const b = e.target.closest('[data-layout]'); if (b) setLayout(+b.dataset.layout);
  });
  $('#layout-count')?.addEventListener('change', (e) => setLayout(+e.target.value));
  $('#layout-gap')?.addEventListener('input', (e) => {
    const gap = Math.max(0, Number(e.target.value) || 0);
    document.documentElement.style.setProperty('--pane-gap', gap + 'px');
    savedSize.paneGap = gap; saveChartSize();
    panes.forEach((p) => { p.chart.resize(); p.chart.dirty = true; });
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
        const height = Math.min(max, Math.max(90, startH + ev.clientY - startY));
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
    document.querySelectorAll('.rail button[data-tool], #draw-palette button[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === mode));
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
    if (e.target.closest('#draw-toggle')) { const pal = $('#draw-palette'); pal.hidden = !pal.hidden; return; }
    const b = e.target.closest('[data-tool]'); if (!b) return;
    setTool(currentTool === b.dataset.tool ? '' : b.dataset.tool, b.title || b.dataset.tool);
  });
  $('#draw-palette').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]'); if (!b) return;
    const label = b.textContent.replace(/^[^\w]+/, '').trim().split(' (')[0];
    setTool(currentTool === b.dataset.tool ? '' : b.dataset.tool, label);
    $('#draw-palette').hidden = true;
  });
  $('#opt-magnet').addEventListener('change', (e) => { panes.forEach((p) => { p.chart.magnet = e.target.checked; }); syncRailToggles(); });
  $('#opt-hide').addEventListener('change', (e) => { panes.forEach((p) => { p.chart.hideDrawings = e.target.checked; p.chart.dirty = true; }); syncRailToggles(); });
  $('#opt-lock').addEventListener('change', (e) => { panes.forEach((p) => { p.chart.lockDrawings = e.target.checked; }); syncRailToggles(); });
  $('#draw-clear')?.addEventListener('click', () => { const p = activePane(); if (!p) return; p.chart.setDrawings([]); applyDrawings(p.symbol, [], p); });
  $('#drawing-editor-close')?.addEventListener('click', closeDrawingEditor);
  $('#drawing-color')?.addEventListener('input', updateEditedDrawing);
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
  $('#drawing-eyedropper')?.addEventListener('click', async () => {
    try {
      if (!window.EyeDropper) { showToast('Eyedropper is not supported here; use the color picker.'); return; }
      const picked = await new EyeDropper().open();
      if (picked?.sRGBHex) { $('#drawing-color').value = picked.sRGBHex; updateEditedDrawing(); }
    } catch { /* user cancelled */ }
  });
  $('#undo-btn').addEventListener('click', undoDrawings);
  $('#redo-btn').addEventListener('click', redoDrawings);
  document.addEventListener('keydown', (e) => {
    const inField = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inField) { e.preventDefault(); e.shiftKey ? redoDrawings() : undoDrawings(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !inField) { e.preventDefault(); redoDrawings(); return; }
    if (e.key === '/' && !inField) { e.preventDefault(); $('#symbol-input').focus(); $('#symbol-input').select(); return; }
    if (e.key === 'Escape') { setTool(''); hideCtxMenu(); $('#ind-panel').hidden = true; $('#sync-panel').hidden = true; $('#sync-btn')?.setAttribute('aria-expanded', 'false'); $('#settings-panel').hidden = true; $('#layouts-panel').hidden = true; $('#draw-palette').hidden = true; }
  });

  /* ---- Pine editor wiring ---- */
  $('#pine-toggle').addEventListener('click', () => {
    const panel = $('#pine-panel');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) $('#pine-code').focus();
  });
  $('#pine-close').addEventListener('click', () => { $('#pine-panel').hidden = true; });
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

  $('#replay-toggle').addEventListener('click', toggleReplay);
  $('#replay-exit').addEventListener('click', () => { const p = activePane(); exitReplay(); if (p) { p.version++; recomputePane(p); paintLegend(p.candles[p.candles.length - 1]); } });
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
    if (state.toolsPanelMode === mode && !panel.hidden) { panel.hidden = true; state.toolsPanelMode = ''; return; }
    state.toolsPanelMode = mode; panel.hidden = false; renderToolsPanel();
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
  $('#ctp-close').addEventListener('click', () => { $('#chart-tools-panel').hidden = true; state.toolsPanelMode = ''; });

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
    panel.style.left = Math.max(8, Math.min(wr.width - 285, br.left - wr.left - 130)) + 'px';
    panel.style.top = Math.max(40, Math.min(wr.height - 230, br.bottom - wr.top + 6)) + 'px';
    panel.hidden = false;
  }
  function closeIndicatorSettings() { const p = $('#ind-settings-editor'); if (p) p.hidden = true; }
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
    const oldSync = { ...sync };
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
    setLayout(lay.n || 1, { fresh: true, deferLoad: true });
    // Shared-drawings store transitions with the layout's Drawings sync flag.
    if (oldSync.drawings !== sync.drawings) {
      if (sync.drawings) {
        const ai = Math.min(state.activeIdx, panes.length - 1);
        const sym = String(layPanes[ai]?.symbol || panes[ai]?.symbol || '').toUpperCase();
        syncDrawStore = cloneDrawings(drawStore[sym] || []);
        syncDrawLoaded = true; syncDrawUndo = []; syncDrawRedo = [];
        saveSyncDrawStore(syncDrawStore);
      } else {
        syncDrawStore = []; syncDrawLoaded = false; syncDrawUndo = []; syncDrawRedo = [];
        try { localStorage.removeItem(SYNC_DRAW_KEY); } catch { /* ignore */ }
      }
    }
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
    if (!panel.hidden) { renderLayoutsList(); if (!isMobileLayout()) $('#layout-name').focus(); }
  });
  $('#layout-save').addEventListener('click', () => {
    const name = $('#layout-name').value.trim() || prompt('Layout name:', 'My Layout');
    if (!name) return;
    const all = loadLayouts();
    all[name] = {
      n: panes.length,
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
    // active one. Drawings and indicators are copied from the active chart up
    // front (so a quick "None" can never see an empty shared store), Symbol +
    // Timeframe reloads run next, and Date range is linked last so those
    // reloads can't reset the copied scroll/zoom. One toast.
    const seq = ++syncAllSeq;
    const was = { ...sync };
    const cancelled = () => seq !== syncAllSeq;
    for (const m of SYNC_META) sync[m.key] = true;
    saveSync();
    if (!was.drawings) enableDrawingsSync();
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
  $('#alert-top').addEventListener('click', () => {
    $('#settings-panel').hidden = false; closeTopPanels('#settings-panel');
    const sec = $('#alert-cond')?.closest('.set-section');
    if (sec) sec.scrollIntoView({ block: 'nearest' });
    if (!isMobileLayout()) { const inp = $('#alert-price'); inp.focus(); inp.select(); }
    showToast('Alerts for ' + (activePane()?.symbol || '—') + ': add, remove, history');
  });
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
    document.querySelectorAll('#accent-swatches [data-accent]').forEach((b) => {
      const on = b.dataset.accent.toLowerCase() === state.accent;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const custom = $('#accent-custom'); if (custom && custom.value.toLowerCase() !== state.accent) custom.value = state.accent;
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
    state.chartTheme = btn.dataset.chartTheme; applyChartSettings();
  });
  $('#ui-theme-seg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ui-theme]'); if (!btn) return;
    state.uiTheme = btn.dataset.uiTheme === 'dark' ? 'dark' : 'light'; applyChartSettings();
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
    state.chartTheme = 'midnight'; state.uiTheme = 'light'; state.accent = ACCENT_DEFAULT;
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

  if (savedSize.paneGap != null) {
    $('#layout-gap').value = String(savedSize.paneGap);
    document.documentElement.style.setProperty('--pane-gap', savedSize.paneGap + 'px');
  }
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
    setEngine, setTool, setLayout, pollQuotes, runPineFromEditor,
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
    loadSymbol,
    syncWatchlists: (override) => runWatchlistSync({ override, force: true }),
    wlSync: () => JSON.parse(JSON.stringify({ enabled: wlSync.enabled, lists: wlSync.lists, synced: wlSync.synced, lastSync: wlSync.lastSync, mapSize: Object.keys(wlSync.map).length })),
    setTheme: (opts = {}) => {
      if (opts.chartTheme && AM.chartThemes?.[opts.chartTheme]) state.chartTheme = opts.chartTheme;
      if (opts.uiTheme === 'light' || opts.uiTheme === 'dark') state.uiTheme = opts.uiTheme;
      if (/^#[0-9a-f]{6}$/i.test(opts.accent || '')) state.accent = opts.accent.toLowerCase();
      if (opts.customColors && typeof opts.customColors === 'object') state.customColors = { ...opts.customColors };
      applyChartSettings();
      return { chartTheme: state.chartTheme, uiTheme: state.uiTheme, accent: state.accent, customColors: { ...state.customColors } };
    },
    clearCache: () => AM.clearCache(),
  };

  buildThemeGrid();
  applyThemeToChrome();
  syncCustomColorInputs();
  renderTemplatesList();
  renderAlerts();
  syncRailToggles();
  applyChartSettings();
  setLayout(1);
  paintSyncUi();
})();
