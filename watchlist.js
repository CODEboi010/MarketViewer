/*
 * ============================================================================
 *  watchlist.js — importable watchlist (the thing TradingView paywalls)
 * ----------------------------------------------------------------------------
 *  - Import: paste symbols, or upload a TradingView "Download list as TXT"
 *    file / any .txt / .csv. Parses NSE:RELIANCE, RELIANCE.NS, plain names.
 *  - Export: downloads the same TradingView format (re-importable anywhere).
 *  - Rendering: rows are built ONCE; quote updates patch textContent only.
 *  - REAL quotes only: rows stay at "—" until the live quote chain answers.
 *    No seeded prices, no random-walk ticks (the old demo behaviour is gone).
 * ============================================================================
 */
window.AM = window.AM || {};
(function (AM) {
  const LS_KEY = 'am-fast-watchlist-v1';
  const LS_KEY2 = 'am-fast-watchlists-v2';   // multi-list storage {activeId, lists:[{id,name,symbols}]}
  const LS_SORT = 'am-fast-wl-sort-v1';

  function parseSymbols(text) {
    const seen = new Set(); const out = [];
    const tokens = String(text).split(/[\s,;]+/);
    for (let raw of tokens) {
      let s = raw.trim().toUpperCase().replace(/["']/g, '');
      if (!s) continue;
      s = s.split(':').pop();                       // NSE:RELIANCE -> RELIANCE
      s = s.replace(/\.NS$|\.BO$/, '');              // RELIANCE.NS -> RELIANCE
      if (!/^[A-Z0-9&^._\-]{1,20}$/.test(s)) continue;
      if (seen.has(s)) continue;
      seen.add(s); out.push(s);
    }
    return out;
  }

  const emptyEntry = () => ({ price: null, prev: null, prevClose: null, hist: [], realAt: 0, meta: null });

  class Watchlist {
    constructor(listEl) {
      this.el = listEl;
      this._loadLists();
      this.prices = new Map();   // sym -> { price, prev, prevClose, hist:[], realAt, meta }
      this.rows = new Map();     // sym -> { row, priceEl, chgEl, chgPctEl, sparkCtx }
      this.filterText = '';
      try { this.sortMode = localStorage.getItem(LS_SORT) || 'manual'; } catch (e) { this.sortMode = 'manual'; }
      this._resortTimer = null;
      this.symbols.forEach((s) => this.prices.set(s, emptyEntry()));
      this.render();
    }
    setFilter(text) { this.filterText = String(text || '').trim().toUpperCase(); this.render(); }
    setSort(mode) {
      this.sortMode = mode || 'manual';
      try { localStorage.setItem(LS_SORT, this.sortMode); } catch (e) {}
      this.render();
    }
    _isPriceSort() { return ['priceDesc', 'priceAsc', 'gainers', 'losers'].includes(this.sortMode); }
    _displaySymbols() {
      const q = this.filterText;
      const list = q ? this.symbols.filter((s) => s.includes(q)) : this.symbols.slice();
      const mode = this.sortMode || 'manual';
      if (mode === 'manual') return list;
      if (mode === 'az') return list.sort((a, b) => a.localeCompare(b));
      if (mode === 'za') return list.sort((a, b) => b.localeCompare(a));
      const metric = (s) => {
        const p = this.prices.get(s);
        if (!p || p.price == null || !Number.isFinite(p.price)) return null;
        if (mode === 'priceDesc' || mode === 'priceAsc') return p.price;
        const ref = p.prevClose ?? p.prev;
        return ref ? ((p.price - ref) / ref) * 100 : null;
      };
      const dir = (mode === 'priceAsc' || mode === 'losers') ? 1 : -1;
      return list.sort((a, b) => {
        const va = metric(a), vb = metric(b);
        if (va == null && vb == null) return a.localeCompare(b);
        if (va == null) return 1;
        if (vb == null) return -1;
        if (va === vb) return a.localeCompare(b);
        return (va - vb) * dir;
      });
    }

    _activeList() { return this.lists.find((l) => l.id === this.activeId) || this.lists[0]; }
    _loadLists() {
      try {
        const v = JSON.parse(localStorage.getItem(LS_KEY2));
        if (v && Array.isArray(v.lists) && v.lists.length) {
          this.lists = v.lists; this.activeId = v.activeId;
          const act = this._activeList();
          if (act) { this.activeId = act.id; this.symbols = act.symbols; return; }
        }
      } catch (e) {}
      let syms = null;
      try { const legacy = JSON.parse(localStorage.getItem(LS_KEY)); if (Array.isArray(legacy) && legacy.length) syms = legacy; } catch (e) {}
      if (!syms) syms = [...window.AM_CONFIG.starterWatchlist];
      this.lists = [{ id: 'main', name: 'My Watchlist', symbols: syms }];
      this.activeId = 'main';
      this.symbols = syms;
    }
    _save() {
      const act = this._activeList(); if (act) act.symbols = this.symbols;
      try { localStorage.setItem(LS_KEY2, JSON.stringify({ activeId: this.activeId, lists: this.lists })); } catch (e) {}
      try { localStorage.setItem(LS_KEY, JSON.stringify(this.symbols)); } catch (e) {}
    }
    listsInfo() { return this.lists.map((l) => ({ id: l.id, name: l.name, count: (l.id === this.activeId ? this.symbols : l.symbols).length })); }
    setActiveList(id) {
      const t = this.lists.find((l) => l.id === id);
      if (!t || id === this.activeId) return;
      this._save();
      this.activeId = id; this.symbols = t.symbols;
      for (const s of this.symbols) if (!this.prices.has(s)) this.prices.set(s, emptyEntry());
      this._save(); this.render();
    }
    createList(name) {
      if (this.lists.length >= 20) return null;
      this._save();
      const l = { id: 'wl' + Date.now(), name: (name || 'New Watchlist').slice(0, 40), symbols: [] };
      this.lists.push(l); this.activeId = l.id; this.symbols = l.symbols;
      this._save(); this.render();
      return l;
    }
    deleteList(id) {
      if (this.lists.length <= 1) return false;
      this._save();
      this.lists = this.lists.filter((l) => l.id !== id);
      if (this.activeId === id) {
        this.activeId = this.lists[0].id; this.symbols = this.lists[0].symbols;
        for (const s of this.symbols) if (!this.prices.has(s)) this.prices.set(s, emptyEntry());
      }
      this._save(); this.render();
      return true;
    }
    renameList(id, name) {
      const t = this.lists.find((l) => l.id === id);
      if (t && name) { t.name = name.slice(0, 40); this._save(); }
    }

    render() {
      this.el.innerHTML = '';
      this.rows.clear();
      const frag = document.createDocumentFragment();
      const visible = this._displaySymbols();
      for (const sym of visible) {
        const row = document.createElement('button');
        row.className = 'wl-row'; row.dataset.sym = sym; row.type = 'button';
        row.innerHTML = `<span class="wl-sym">${sym}</span><canvas class="wl-spark" width="46" height="15" aria-hidden="true"></canvas><span class="wl-right"><span class="wl-price">—</span><span class="wl-chg"></span></span><span class="wl-x" title="Remove">×</span>`;
        this.rows.set(sym, {
          row, priceEl: row.querySelector('.wl-price'), chgEl: row.querySelector('.wl-chg'),
          sparkCtx: row.querySelector('.wl-spark').getContext('2d'),
        });
        frag.appendChild(row);
      }
      if (!visible.length) {
        const empty = document.createElement('div'); empty.className = 'wl-empty hint';
        empty.textContent = this.symbols.length ? `No symbols match “${this.filterText}”.` : 'This watchlist is empty.';
        frag.appendChild(empty);
      }
      this.el.appendChild(frag);
      visible.forEach((s) => this._paint(s));
      // Visibility tracking: only on-screen rows repaint on ticks (IO is cheap,
      // no layout reads). This is what makes 500-symbol lists stay smooth.
      if (this._io) this._io.disconnect();
      if ('IntersectionObserver' in window) {
        this._io = new IntersectionObserver((entries) => {
          for (const e of entries) e.target._visible = e.isIntersecting;
        }, { root: this.el, threshold: 0 });
        this.rows.forEach(({ row }) => this._io.observe(row));
      }
    }

    visibleSymbols() {
      return [...this.rows.keys()].filter((s) => this.rows.get(s)?.row._visible !== false);
    }

    _paint(sym, force = false) {
      const r = this.rows.get(sym); if (!r) return;
      if (!force && r.row._visible === false) return;   // off-screen: data already updated, skip DOM/canvas work
      const p = this.prices.get(sym);
      const has = p && p.price != null && Number.isFinite(p.price);
      if (!has) {
        r.priceEl.textContent = '—';
        r.chgEl.textContent = '';
        r.chgEl.className = 'wl-chg';
        const ctx0 = r.sparkCtx; if (ctx0) ctx0.clearRect(0, 0, 46, 15);
        return;
      }
      const ref = p.prevClose ?? p.prev;
      const chg = ref ? ((p.price - ref) / ref) * 100 : 0;
      r.priceEl.textContent = AM.fmtPrice(p.price);
      r.chgEl.textContent = ref ? (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%' : '—';
      r.chgEl.className = 'wl-chg ' + (!ref ? '' : chg >= 0 ? 'up' : 'dn');
      // sparkline from REAL quote history only (≤48 points, only this row)
      const ctx = r.sparkCtx;
      if (ctx) {
        ctx.clearRect(0, 0, 46, 15);
        const hist = p.hist || [];
        if (hist.length > 1) {
          const W = 46, H = 15;
          let mn = Infinity, mx = -Infinity;
          for (const v of hist) { mn = Math.min(mn, v); mx = Math.max(mx, v); }
          if (mx === mn) mx = mn + 1;
          ctx.beginPath();
          hist.forEach((v, i) => {
            const x = i / (hist.length - 1) * (W - 2) + 1;
            const y = H - 2 - (v - mn) / (mx - mn) * (H - 4);
            i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
          });
          ctx.strokeStyle = chg >= 0 ? '#089981' : '#f23645';
          ctx.lineWidth = 1.2; ctx.stroke(); ctx.lineWidth = 1;
        }
      }
    }

    _pushHist(p) { if (!p.hist) p.hist = []; if (p.hist[p.hist.length - 1] !== p.price) p.hist.push(p.price); if (p.hist.length > 48) p.hist.shift(); }

    /* Called with REAL quotes from /api/quotes. `real` kept for compatibility. */
    setPrice(sym, price, prevClose, real = false) {
      if (price == null || !Number.isFinite(+price)) return;
      sym = String(sym).toUpperCase(); price = +price;
      let p = this.prices.get(sym);
      if (!p) { p = emptyEntry(); this.prices.set(sym, p); }
      const hadPrice = p.price != null;
      if (prevClose != null && Number.isFinite(+prevClose)) p.prevClose = +prevClose;
      if (!hadPrice && p.prevClose != null) p.prev = p.prevClose;
      p.prev = p.prevClose ?? (hadPrice ? p.price : price);
      p.price = price;
      if (real) p.realAt = Date.now();
      this._pushHist(p);
      this._paint(sym);
      if (this._isPriceSort() && !this._resortTimer) {
        this._resortTimer = setTimeout(() => { this._resortTimer = null; if (this._isPriceSort()) this.render(); }, 5000);
      }
    }

    add(symbols) {
      const list = parseSymbols(Array.isArray(symbols) ? symbols.join(' ') : symbols);
      let changed = false;
      for (const s of list) {
        if (this.symbols.length >= 1000) { this.capped = true; break; }   // hard cap: keeps storage/DOM sane
        if (!this.symbols.includes(s)) { this.symbols.push(s); if (!this.prices.has(s)) this.prices.set(s, emptyEntry()); changed = true; }
      }
      if (changed) { this._save(); this.render(); }
      return list;
    }

    /* Add symbols to any list by id without switching the sidebar view (the
       active list is used when id is missing/unknown). Returns exact counts so
       callers can report what happened: { list, added, existing, skipped, capped, invalid }. */
    addToList(id, symbols) {
      const act = this._activeList();
      if (act) act.symbols = this.symbols;
      const t = (id && this.lists.find((l) => l.id === id)) || act;
      if (!t) return null;
      const mine = t.id === this.activeId;
      const dest = mine ? this.symbols : (t.symbols || (t.symbols = []));
      const raw = Array.isArray(symbols) ? symbols.map((s) => String(s)) : String(symbols || '').split(/[\s,;]+/);
      const parsed = parseSymbols(raw.join(' '));
      const have = new Set(dest);
      let added = 0, existing = 0, skipped = 0, capped = false;
      for (const s of parsed) {
        if (have.has(s)) { existing++; continue; }
        if (dest.length >= 1000) { capped = true; skipped++; continue; }   // same hard cap as add()
        dest.push(s); have.add(s); added++;
        if (mine && !this.prices.has(s)) this.prices.set(s, emptyEntry());
      }
      if (added) {
        this._save();
        if (mine) this.render();
      }
      return { list: t, added, existing, skipped, capped, invalid: raw.length - parsed.length };
    }

    /* Replace the active list's symbols in place (used by the Google Sheets
       sync). Keeps the array identity shared with the list object. */
    setSymbols(symbols) {
      const next = [...new Set((symbols || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))].slice(0, 1000);
      this.symbols.length = 0;
      this.symbols.push(...next);
      for (const s of next) if (!this.prices.has(s)) this.prices.set(s, emptyEntry());
      for (const s of [...this.prices.keys()]) if (!next.includes(s)) this.prices.delete(s);
      this._save(); this.render();
      return next.length;
    }

    remove(sym) {
      this.symbols = this.symbols.filter((s) => s !== sym);
      this.prices.delete(sym); this._save(); this.render();
    }

    importText(text) { return this.add(text); }

    exportTxt() {
      const lines = this.symbols.map((s) => window.AM_CONFIG.exportPrefix(s) + s);
      const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'marketviewer-watchlist.txt'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
  }

  AM.Watchlist = Watchlist;
  AM.parseSymbols = parseSymbols;
})(window.AM);
