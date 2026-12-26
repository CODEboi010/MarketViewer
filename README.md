# MarketViewer

MarketViewer is a lightweight, TradingView-style charting application for
Indian markets. It runs locally in a browser, uses real market data, supports
multi-chart layouts, indicators, Pine Script, drawings, alerts, watchlists,
replay, comparison overlays, and indicators.

It is intentionally built with browser JavaScript, HTML, CSS, and Node.js
built-ins. There is no frontend framework, build step, tracker, or root-level
package installation.

## About the creator

This is an educational project made by a 14-year-old developer with help from
AI. Read the full story, tools, services, and ways to help in
[`ABOUT.md`](./ABOUT.md).

Anyone interested in making this better can contribute, and please update me
about your improvements.

## Quick start

### Requirements

- Windows, macOS, or Linux
- Node.js 18+; Node.js 20+ is recommended
- Internet access for market data
- Optional: Python 3 with `pip install jugaad-data` — serves official NSE daily
  bars, niftyindices index history (to 1999) and AMFI mutual-fund NAVs. NSE
  intraday charting is built into `server.mjs` through the keyless charting API
  used by Bharat-SM-Data; it does not require a separate package install.
  Without Python, official EOD history is unavailable, but NSE charting and
  Yahoo still serve their supported real candles.

### Start MarketViewer

From the project directory:

```bash
cd MarketViewer
node server.mjs
```

Open:

```text
http://localhost:5173
```

Do not open `index.html` directly with `file://`. The browser needs
`server.mjs` for the local API proxy and provider chain.

### One-click Windows launcher

Windows users can double-click:

```text
Start-MarketViewer.cmd
```

The launcher checks whether ports `5173` and `8787` are already available and
starts only the missing services. Open `http://localhost:5173` after it
finishes. Close the separate server windows to stop the services.

### Optional: start the standalone ISM adapter

The main server can use its built-in ISM-compatible implementation. Running the
vendored adapter gives it priority for search, batch quotes, and stock details:

```bash
cd MarketViewer
node indian-stock-api/run-local.mjs
```

The adapter listens on `http://127.0.0.1:8787`. Start it before
`node server.mjs` when you want to use it explicitly.

### Optional: enable Dhan real-time data

Copy `.env.example` to `.env` and add Dhan credentials:

```env
DHAN_CLIENT_ID=your_client_id
DHAN_ACCESS_TOKEN=your_access_token
```

Then restart `node server.mjs`. With valid credentials, MarketViewer uses
Dhan's authenticated market feed for quotes and intraday candles. Without
credentials, it uses the delayed provider chain described below.

### Hosting it for free (public URL)

You can put MarketViewer on a public HTTPS URL for **$0/year**, with no card
and no signup: run `node server.mjs` on your own PC behind a Cloudflare quick
tunnel (`cloudflared tunnel --url http://localhost:5173` → a
`*.trycloudflare.com` URL, auto-started at Windows logon). For a 24/7 server
that works while your PC is off, [DEPLOY.md](DEPLOY.md) also covers Oracle
Cloud Always Free + Cloudflare Tunnel, systemd services, security notes and
the actual free-tier traps.

## Data policy

MarketViewer does not generate demo candles, seeded prices, random ticks, or
fake watchlist values.

The chart's **Settings → Market data source** dialog lets you choose the candle
provider and shows each provider's delay and coverage before applying it. The
chart also labels the returned source and whether the latest bar is live or
delayed:

- **Dhan (real-time):** authenticated broker data when configured.
- **NSE charting (Bharat-SM-Data API):** keyless NSE OHLCV bars for supported
  intraday intervals. The endpoint resolves the NSE symbol and returns real
  chart bars; MarketViewer normalizes and aggregates them without fabricating
  candles. Its available rolling window is controlled by NSE.
- **NSE official / niftyindices / AMFI (jugaad-data):** official end-of-day data
  via the Python helper (`jugaad_fetch.py`, public-domain `jugaad-data`, no API
  key): NSE equity daily bars (EQ series, with VWAP and delivery %) on `1D`,
  index bars on every non-intraday timeframe with history back to listing, and
  `MF-<code>` mutual-fund NAV charts/quotes from AMFI. First uncached 10-year
  daily load pays the provider (~16 s); results are cached under `cache/jugaad/`.
  The 10-year weekly view uses Yahoo's real weekly series first for fast opening
  and falls back to this official path if Yahoo has no series.
- **ISM original (delayed):** the standalone Indian-Stock-Market-API adapter.
- **ISM/Yahoo (delayed):** the built-in ISM-compatible Yahoo implementation.
- **NSE website:** best-effort NSE quote fallback (no API key; NSE's WAF often blocks server-side requests).
- **TradingView (NSE):** keyless NSE/BSE quotes from TradingView's scanner, used when ISM has no value.
- **Yahoo (delayed):** Yahoo Finance fallback.
- **Live data unavailable:** all real sources failed; use Retry.

Unauthenticated Indian exchange data is normally delayed. MarketViewer labels
that state honestly as `delayed feed` or `market closed`. It does not claim
exchange-grade real time without authenticated Dhan credentials.

### Candle source selection

The large **Market data source** dialog is available from **⚙ Settings**. It
offers:

- **Automatic** — Dhan when configured, otherwise NSE charting for intraday
  bars and the fastest real Yahoo / official-NSE path for history.
- **Yahoo Finance** — real exchange candles, normally delayed by about 15
  minutes.
- **NSE charting + official history** — NSE charting OHLCV for intraday bars,
  plus official NSE/niftyindices/AMFI end-of-day candles; the first uncached
  10-year daily refresh can take about 16–20 seconds.
- **Dhan** — authenticated real-time candles when Dhan credentials are present.

The choice is saved in `am-fast-candle-source-v1`. Applying it clears the
browser candle cache and reloads every pane. A forced source never silently
switches providers: unsupported coverage or missing credentials produces an
honest chart error. Quotes, company details, news, and scanner batches keep
their own provider behavior.

## Main features

### Charts

- Candles, bars, hollow candles, HLC area, line, step line, area, baseline,
  columns, Heikin Ashi, Renko, line break, range, and live-number ticks
- Timeframes: `1m`, `2m`, `3m`, `5m`, `10m`, `15m`, `30m`, `45m`, `1H`,
  `2H`, `3H`, `4H`, `1D`, `1W`, `1M`, `3M`, `6M`, and `12M` (seconds
  `1s`–`45s` are listed but disabled — they need a live tick feed), picked
  from a compact TradingView-style dropdown (`5m ▾`) in the top bar that
  opens a grouped interval menu (keyboard navigable; closes on Escape or
  outside click). Every non-second interval is built from real provider
  candles (aggregation server-side and in the direct-Yahoo fallback), so no
  synthetic sub-minute data is ever used.
- History depth: 10 years of daily and weekly bars (~2,470 daily candles /
  ~522–523 weekly candles), 2 years of hourly, and each provider's supported
  intraday window. Yahoo's window is 60 days for 2m/5m/10m/15m/30m/45m and
  7 days for 1m/3m; NSE charting controls its own rolling window.
- **10Y** button in the top bar switches the active chart to 1W and zooms out
  so all ~10 years of real weekly bars fit in one chart (2016–2026 for NSE
  equities). It uses one fast real Yahoo weekly request, with dividend/split
  markers and an official-NSE fallback when Yahoo cannot resolve a symbol.
- Dividend and split markers: small circles on the bottom of the price pane
  (blue **D** for dividend, orange **S** for split, TradingView-style) with
  hover tooltips showing the amount, for example `Dividend ₹6.00`, or the
  split ratio and the date
- Regular, logarithmic, and percent price scales
- Automatic or manual price scaling
- Grid, last-price line, volume pane, legend, timezone, and theme settings
  (all in the **⚙ Settings** panel, grouped into Chart, Appearance,
  Watchlist &amp; sidebar, and Alerts categories; chart type is selected there too)
- PNG screenshot and fullscreen chart
- Thin internal price-axis and time-axis separators
- Crosshair (solid white lines on dark themes, solid black on light themes) and synchronized time position across multi-pane layouts

### Theme customization

- Ten chart themes — **Midnight**, **Slate**, **Graphite**, **Daylight**,
  **Paper**, **Ocean**, **Forest**, **Sunset**, **Neon**, and **Mono** — each
  with its own background, pane gap, grid, text, up/down candle, volume, axis,
  crosshair, and last-price colors
- Custom color overrides for chart background, up candle, down candle, grid,
  and axis text on top of any theme (volume/area shades are derived from the
  candle colors); **Reset custom colors** returns to the pure theme
- Interface chrome (Light or Dark) stays in sync with the chart palette:
  switching to Light also picks a light chart theme (Daylight, or your last
  light pick such as Paper), and Dark picks a dark one (Midnight, or your last
  dark pick). Picking a chart swatch switches the interface to match. Dark
  chrome restyles the top bars, sidebars, panels, menus, modals, tables, and
  inputs
- Accent color presets (Blue, Violet, Emerald, Amber, Rose) plus a custom color
  picker; the accent recolors active controls, links, focus rings, and the
  chart's HLC/area line
- Legend OHLC values follow the active chart palette
- Preferences persist in `am-fast-chartsize-v1`; legacy `theme: 'dark'|'light'`
  values migrate automatically, and named layouts save and restore chart
  theme, interface theme, and accent
- Open via the **⚙** topbar button → **Appearance**; **Reset** returns to
  Midnight + Dark + Blue
- A **☾ / ☀** toggle at the top right of the topbar switches day/night mode
  instantly (same setting as Appearance → Interface)

### Chart templates

- Seven built-in one-click presets: Default, Scalping, Swing, Position,
  Technical, Momentum, and Clean
- Applying a template sets chart type, active indicators, chart theme, grid,
  last-price line, volume pane, legend, auto-scale, and price scale mode; pane
  symbols, timeframes, interface theme, accent color, and drawings are left
  untouched
- Save the current chart setup as a named custom template; saving again with
  the same name updates it, and × deletes it
- Built-in template names are reserved; custom templates persist in
  `am-fast-templates-v1`
- Open via the **Templates ▾** topbar button or chart context menu →
  **Chart templates…**

### Data export

- Export active-pane chart data as CSV or JSON: OHLCV bars plus enabled
  indicator columns (EMA fast/slow, VWAP, Supertrend, SMA 200, PSAR, RSI, ADX,
  ATR, OBV, CCI, Bollinger Bands, Stochastic, MACD, Ichimoku, and Pivots)
- Chart CSV includes UTC and selected-timezone timestamps; JSON includes
  symbol, timeframe, timezone, provider source, bar count, chart type, theme,
  enabled indicators, candles, and aligned indicator series (warm-up gaps are
  empty cells in CSV and `null` in JSON)
- Export the active watchlist as CSV or JSON with symbol, name, last price,
  previous close, change, change %, and quote timestamp where available
- Export the paper portfolio as Holdings CSV, Trades CSV, or a combined JSON
  document with starting cash, summary, holdings, and trade log
- Files are generated locally in the browser; no data is uploaded
- Open via the **Export ▾** topbar button or chart context menu → **Export
  chart data (CSV/JSON)**

### Mobile and small screens

- Below 820 px (or on short screens under 500 px tall, such as phones in
  landscape) the interface switches to a compact touch layout: a three-row
  topbar with a swipeable action strip, a scrollable drawing rail, and a
  horizontally scrollable chart toolbar
- The watchlist becomes a slide-up drawer opened from **☰ Watchlist** (tap a
  row, the backdrop, ✕, or press `Escape` to close)
- The **⋮ Menu** button sits first in the action strip (right after the
  Watchlist button), so News / Portfolio / Calendar / Alerts / Replay / Pine
  Editor are reachable without scrolling; each opens a full-screen page whose
  header keeps the title and close button on one line
- Indicators, Settings, Layouts, Templates, and Export panels open as bottom
  sheets; tapping outside or pressing `Escape` dismisses them
- Modals go full-screen on phones, tables scroll inside their own containers,
  and forms use 16 px inputs to prevent iOS zoom-on-focus
- Safe-area insets are respected on notched devices, and the chart keeps
  pinch-zoom and one-finger pan

### Layouts

- 1 through 16 chart panes
- Each pane has its own symbol, timeframe, candles, indicators, and drawings
- Click a pane to make it active
- The active pane receives symbol changes, alerts, replay, and drawing
  actions
- **Layouts ▾ panel:** arrangement grid for counts 1, 2, 3, 4, 5, 6, 7, 8,
  9, 10, 12, 14, 16 with per-count arrangement thumbnails; clicking one
  re-tiles the panes (inline grid spans). Bottom "Sync in layout" pill rows
  (Symbol, Interval, Crosshair, Time, Date range) with info icons, matching
  the reference. Saved named layouts store the arrangement (`layoutId`).
- **Sync in layout** (🔗 Sync): choose what is linked across charts — Symbol,
  Timeframe, Indicators, Crosshair, Time, or Date range (All/None). Drawings
  are intentionally never synced between symbols.
  Time aligns the right-edge bar time; Date range also matches zoom.
- Pane gaps, column widths, row heights, sidebar width, axis width, and sidebar
  section heights are resizable and persisted
- Dragging the boundary strip between two adjacent charts redistributes the
  space between them (simple 1×1 layouts only)
- Named layouts save and restore per-pane symbols/timeframes/indicators plus
  the sync state, chart type, chart settings, and theme (chart theme, interface
  theme, accent)

### Floating draw toolbar

- A draggable white pill inside the chart with a drag handle (dots) and tool
  buttons (default: Horizontal Line, Trend Line, Brush, Rectangle)
- ⚙ opens a tool editor: tick the tools that should appear in the bar
  (minimum 1); position and tool choices persist in
  `am-fast-drawbar-v1`
- `window.MARKETVIEWER.setDrawBarTools([...])` / `drawBar()` for tests

### Top-bar Menu (full-page features)

- One **⋮ Menu** button (`#extra-menu-btn`) in the top bar opens a compact
  menu with six features: **News, Portfolio, Calendar, Alerts, Replay, Pine
  Editor**
- Every option opens its own full-screen page over the app — not a small
  dropdown panel — closed with its × / Close button or `Escape`
- **News / Portfolio / Calendar** reuse their full-screen modals; **Alerts**
  opens a full page hosting the real alerts manager (add/remove alerts, Active
  and History tabs, clear, notifications); **Replay** opens a full page to pick
  the start bar and playback speed, then enters replay on the active chart
  (Exit restores the full chart); **Pine Editor** opens the editor as a full
  page (templates, saved scripts, Run)
- The menu is positioned from the button and clamped inside the viewport, so it
  is never clipped by the mobile top-bar strip, and it is styled for light and
  dark themes
- On phones the Menu button sits first in the action strip, right after the
  Watchlist drawer button, so it is reachable without scrolling

### AI Screener

- Topbar **🤖 AI Screener** button opens a full-screen AI Screener workspace
  over the app (no page navigation) with the Chartink Technical Analysis
  Scanner preset link (https://chartink.com/screener/copy-copy-stockman1)
- Chartink-style conditions, one clause per line, e.g.
  `( {cash} ( latest close > 1000 and 1 day ago close < latest close ) )`
  or `latest change > 2`. Supports `latest close`, `1 day ago close`,
  `latest change`, `daily close`/`weekly close` aliases, numbers,
  arithmetic (`* / + -`), `>` `<` `>=` `<=` `=` `!=`, `and`/`or`,
  parentheses and an optional `{cash}` / `{SYMBOL}` segment. A stock matches
  when it satisfies every line.
- Indicator clauses run on real daily history: `daily open/high/low/volume`,
  `weekly ...`, `N days/weeks ago ...`, `sma`, `ema`, `wma`, `rsi`,
  `macd line`, `macd signal`, `supertrend`, `max`, `min` and `atr` (e.g.
  `daily close > daily sma ( close,20 ) and daily rsi ( 14 ) > 55`). History is
  fetched per symbol on demand (daily candles, cached for 15 minutes, weekly
  bars built from it), with progress shown while scanning. Custom
  Chartink formulas (`^...^`) cannot be evaluated and are skipped with a note
  in the status line instead of blocking the whole scan
- The scan universe is **All NSE stocks** by default (the official NSE equity
  master, ~2600 symbols, via `/api/universe`) or **My watchlists**; a
  `{SYMBOL}` segment narrows either. **Stop** cancels a running scan. The
  history range is 1y, or 2y when a clause asks for a lookback over 180 bars
- **Save your screeners:** name your conditions (plus universe and Auto
  setting) under **My screeners** and press Save; click a saved name to reload
  it (its cached matches appear instantly) and press Scan now to refresh, or ×
  to delete it. Each saved screener caches its own matches in
  `am-fast-screeners-v1` (cleared when its next scan starts, replaced when it
  finishes), so results from one screener never show under another. Your
  last-used conditions/universe are restored when you reopen the screener
  (`am-fast-screener-state-v1`)
- "Scan now" runs the scan; "Auto every 5 min" re-scans every 5 minutes
  while the market is open (IST)
- Matches are listed on the right with their price and day change (from the
  scan's own daily history for universe stocks, which have no watchlist quote);
  clicking one
  opens its chart inside the screener, so you can flip through filtered stocks
  without leaving the screen or changing the main layout behind it. The
  embedded chart repaints through the app's main render loop and has near-parity
  with the home chart: all 18 timeframes (seconds disabled), chart types
  (candles/bars/line/area/Renko/…), built-in indicator chips (EMA, VWAP,
  Supertrend, BB, RSI, MACD, SMA 200, Volume), grid/last-line toggles, and
  drawing tools (select/trend/hline/vline/rectangle/fib/brush/text) that share
  the same per-symbol drawing store and settings popup as the home chart
- Clicking the **⌕** search icon (or focusing the top-bar symbol box) opens a
  **full-screen search popup** with a large search bar, market filter pills
  (All / NSE / BSE / MCX / Indices / Funds), and all ~2,600 NSE listed stocks
  in a card grid; every card shows the company's logo badge (initials derived
  from its listed company name, or a logo image when supplied) alongside the
  symbol, company name, and exchange. Typing filters symbols and company names
  instantly and enriches matches with live `/api/ism/search` and real quote
  company names. Clicking a card loads that symbol on the chart and closes the
  popup (`Escape` or × also closes it)
- The workspace side panel is tabbed: **Screener** (conditions above),
  **Breakout Scanner**, and **Extra Options**. On the home top bar the six
  features (News / Portfolio / Calendar / Alerts / Replay / Pine Editor) live
  behind one **⋮ Menu** button, each opening a full-page area
- **Breakout Scanner** implements a daily-candle breakout score out of 100
  (bullish SMA alignment, Supertrend, weekly-high and monthly-high breakouts
  against the exact highs of the last completed IST week/month, 52-week
  breakout, relative volume with delivery-volume confirmation from NSE
  delivery %, RSI momentum, ADX trend strength, OBV accumulation, and a
  confirmed pattern) over 2 years of daily bars (~495 per stock — enough for
  the 260-bar minimum, SMA200 and the 52-week high), then requires weekly
  confirmation (weekly close above SMA20 with bullish weekly Supertrend)
  before a stock counts as an alert. Recognized patterns: Cup & Handle,
  Double Bottom, Double Top, Ascending/Descending Triangle, and Flag & Pole
  (heuristic shape detectors over real bars; the pivot level is shown).
  Rows show score, pattern, RSI/ADX, relative and delivery volume, and the
  trade plan — entry (close), stop-loss (close − 1.5×ATR), targets (+2R/+3R).
  Qualifying breakouts (score ≥ 75, weekly-confirmed) create price alerts at
  entry. Daily history for all ~2,600 NSE stocks is fetched in batches
  (`/api/scan-bars`, 30 symbols per request, 4 requests in parallel, 15-minute
  cache), so a cold all-market scan takes about 20 s and a warm one a few
  seconds; matches stream into the list while scanning and the status line
  reports elapsed time. The AI Screener history scan uses the same batch loader
  (cached daily bars evaluate again in under a second). No screener guarantees
  a successful breakout; false breakouts and low liquidity are the user's to
  judge
- **Add scan stocks to a watchlist:** the bar above the Matches column picks
  which stocks to add — **Matched (N)** (the rows shown) or **Filtered (N)**
  (stocks the scan evaluated and excluded: Screener conditions that failed, or
  Breakout Scanner stocks that missed the minimum score / pattern / weekly
  filter once the scan finishes) — then the target watchlist (every list with
  its live count) or **＋ New watchlist…** (prompts for a name, defaulting to
  e.g. "Breakout 25 Dec"; the list is created and filled in one step and
  becomes the active list). **＋ Add N to watchlist** adds them without
  switching away from the list you are viewing; duplicates are skipped and the
  1,000-symbol cap is respected, with the exact added / already-there / skipped
  counts reported in the bar and a toast, after which the list selector, counts
  and quotes refresh. Stocks skipped for insufficient history (<260 bars) or
  failed loads are not counted as filtered out. Saved screeners cache their
  filtered-out stocks alongside their matches, so the bar also works on cached
  results

### AI Chat

- **💬 AI Chat** buttons on the home topbar and inside the AI Screener open the
  same chat drawer, with context from the chart in front of you (symbol,
  timeframe, live price/day change, RSI/EMA/MACD values, screener conditions)
- **Load local model** downloads a small model (Qwen2.5 0.5B by default, or
  TinyLlama 1.1B) via WebLLM and runs it entirely in your browser (WebGPU);
  nothing is sent to a server. First load downloads the model once and caches it
- Until a model is loaded (or if WebGPU/CDN is unavailable), answers fall back
  to built-in rules over live app data: prices, RSI/EMA trend, MACD, screener
  help, and buy/sell disclaimers

### Indicators

Built-in indicators:

- EMA 20/50
- VWAP
- Supertrend
- Bollinger Bands
- Ichimoku
- Pivot Points
- RSI
- Stochastic
- ADX
- MACD histogram
- Volume
- SMA 200
- Parabolic SAR (dots with step / max step settings)
- ATR (Average True Range)
- OBV (On-Balance Volume)
- CCI (Commodity Channel Index with ±100 guide lines)

Multiple built-in oscillators can now be stacked in separate sub-panes at the
same time (for example RSI + ATR + OBV). Each sub-pane has its own scale, guide
lines, label, and resizable height.

Every active indicator has an eye toggle, delete control, and settings gear.
Depending on the indicator, settings include lengths, factors, thresholds,
colors, and line widths. Preferences are saved locally and recomputed across
all panes.

### Price alerts

- Price above/below a level
- Day change % above/below a threshold (relative to previous close)
- RSI(14) crossing above or below a level (e.g. 70 / 30)
- EMA 20/50 bullish or bearish cross
- Price crossing above/below EMA 20 or SMA 200
- Alerts are checked against live quotes and loaded pane candles
- **One-shot alerts:** an alert rings once on trigger, moves to History, and
  is removed from Active alerts so it cannot ring again
- Sound buzzer, toast, optional browser notifications, and a trigger history
- Indicator alerts use the timeframe active when the alert was created
- **⋮ Menu → Alerts** opens a full-page alerts manager (the same one also
  available in Settings → Alerts): add an alert, remove one, clear all active
  alerts, switch between Active and History, clear history, and enable browser
  notifications

### Economic calendar

- **⋮ Menu → Calendar** opens a full-page real India + US economic calendar
- Events grouped by day with times converted to IST
- Importance dots (low / medium / high) with high-impact rows highlighted
- Actual, forecast, and previous values with units and reporting period
- Filters for country, importance, and upcoming-only events
- Source and reporting agency shown for each event
- Served by `GET /api/calendar` with a 10-minute server cache

### Paper portfolio

- Virtual portfolio with ₹10,00,000 starting capital
- Buy and sell NSE symbols at the live quote (or at a custom fill price)
- Average-cost holdings with live valuation, unrealized and realized P&L
- Summary cards for equity, cash, holdings value, invested amount, and total return
- One-click **Sell** prefill from any holding row
- Validation for insufficient paper cash and overselling
- Trade history and full reset, saved in browser localStorage only
- Clearly labelled as paper trading — no real orders are placed

### Drawings

The drawing palette includes:

- Trend line, ray, extended line, horizontal line, vertical line
- Parallel channel and pitchfork
- Fibonacci retracement and extension
- Rectangle, triangle, and ellipse
- Price range and date range
- Long and short position tools
- Brush and text annotation
- Arrow up, arrow down, arrow left, and arrow right
- Select/move mode

Drawings support:

- Click-click placement with live preview
- Brush click-drag placement
- Text annotation: click the chart, type, press Enter (Esc cancels)
- Anchor and body movement in Select mode
- Alt-click deletion
- Clicking a drawing in Select mode opens a movable settings popup and starts a
  drag, so the drawing can be repositioned right away
- Movable popups (drawing settings, all-tools palette, chart tools panel,
  indicator settings) reopen where they were last closed; positions persist in
  `am-fast-popup-pos-v1`
- Magnet snap to OHLC
- Hide and lock controls
- Undo and redo
- Popup editor: points (corner circle) color, line color, weight, opacity,
  duplicate, lock, and delete
- Per-symbol persistence across timeframes and panes. Drawings are isolated to
  their stock and stored permanently on the server as a dictionary keyed by
  stock symbol
  (`drawings-store.json`: `{ "RELIANCE": [ {kind, a:{t,p}, b:{t,p}, …} ], … }`,
  via `GET/PUT/DELETE /api/drawings`) — they survive browser-storage clears
  and are kept until you delete them. `localStorage` (`am-fast-drawings-v1`)
  mirrors the same dictionary as an offline cache; local changes and intentional
  clears are preserved during server hydration, and local-only symbols are
  migrated up
- Delete a selected drawing with the **Delete** or **Backspace** key (or the
  Delete button in its editor popup, or Alt-click). Typing in a text field
  never triggers it. `Ctrl+Z` brings a deleted drawing back
- Drawing in the empty space after the last candle (or before the first): anchors
  use virtual future/past bar slots, so lines and zones placed in the right-side
  whitespace stay where placed, resize/drag smoothly, and remain visible when
  panned into the empty future

### Watchlists

- A search box filters symbols instantly; an empty-match state is shown instead of a blank list
- Sort modes: Manual, Symbol A–Z, Symbol Z–A, Price ↓, Price ↑, Top gainers, Top losers
- Price-based sorts re-order automatically as live quotes arrive (throttled every 5 seconds)
- Rows without a live price sort to the bottom
- The chosen sort mode is saved locally; the filter is session-only
- Only rendered rows are painted and polled, so filtering also reduces quote work
- The stock information box below the list is resizable: drag its grip, focus
  the grip and press ↑/↓, or use the Settings slider. The height is saved
  (`sideDetailH`) and works in the mobile drawer too

- Multiple named watchlists
- Create, rename, switch, and delete watchlists
- Up to 20 lists and 1000 symbols per list
- Scan results can be added straight to any list (or a brand-new list) from the
  AI Screener / Breakout Scanner Matches column — matched stocks or the stocks
  filtered out by the scan (see AI Screener)
- Import pasted symbols (from the **⚙ Settings** panel)
- Upload `.txt` or `.csv` (from the **⚙ Settings** panel)
- Optional Google Sheets sync (Settings → Watchlist & sidebar): keeps the
  `STOCKS` and `MF STOCKS` lists in step with the portfolio spreadsheet on
  load, every 15 minutes, or with **Sync now**. Company names are resolved to
  NSE symbols (cached mapping, Yahoo lookup for new names); symbols you add by
  hand are preserved. The sheet must be shared as "Anyone with the link can
  view". Synced state lives in `am-fast-wl-sync-v1`
- TradingView-style symbols such as `NSE:RELIANCE`
- Yahoo symbols such as `RELIANCE.NS`
- Mutual-fund symbols `MF-<code>` (e.g. `MF-149366`) — the symbol-search
  **Funds** filter finds them by scheme name; charts and quotes show AMFI NAV
  (published once a day, so intraday timeframes are rejected)
- Plain symbols such as `RELIANCE`
- Export as `marketviewer-watchlist.txt`
- Real quote polling only; rows remain `—` until a real quote arrives
- Sparkline history from received real quotes
- Stock detail card with price, change, source, sector, valuation, and 52-week
  information when the provider returns it
- Screener.in link for the selected symbol

### Market news

- Real headline panel for the active symbol, opened full-page from **⋮ Menu → News**
- Google News RSS search with Yahoo Finance search fallback
- Publisher and publication time
- Refresh button and five-minute client cache
- Headlines open in a new tab
- No generated or placeholder news

### Company fundamentals

- **Fundamentals** button in the stock-information card opens a detailed modal for the active symbol
- **Valuation:** market cap, enterprise value, trailing/forward P/E, PEG, price/book, EPS, beta, dividend yield, 52-week range
- **Profitability & growth:** revenue, revenue/earnings growth, gross/operating/net/EBITDA margins, ROE, ROA
- **Financial health:** debt/equity, current ratio, total cash, total debt, operating and free cash flow, average volume
- **Analyst view:** recommendation, mean/high/low price target, analyst count
- **Company profile:** sector, industry, employees, location, business summary, website
- Sourced from Yahoo Finance quoteSummary via the ISM adapter; cached per symbol in the browser for the session

### Alerts

Price alerts can be created from the Alerts section in Settings or from the
chart context menu. When an alert crosses its target, MarketViewer rings once,
deletes it from Active alerts (so it never fires again), and:

- Shows an in-app toast
- Plays a three-tone browser buzzer when audio is allowed
- Sends a browser notification when permission is granted
- Records the trigger in the History tab

Alert history stores the target, trigger price, direction, symbol, and time.
The latest 200 history events are retained locally. The alert panel also has
an Enable notifications button and Clear history action.

### Replay

- **⋮ Menu → Replay** opens a full page showing the active chart, its loaded
  bars, a start-bar slider, playback speed, and Start / Exit buttons
- Bar-by-bar replay with slider
- Play, pause, step forward, step backward, speed selection, and exit
- Replay affects the active pane without changing stored candles

### Pine Editor

**⋮ Menu → Pine Editor** opens the editor as a full-page area. The Pine Editor
runs open-source Pine v5/v6 indicator code locally through the
vendored PineTS browser runtime:

- `overlay=true` plots on the price pane
- `overlay=false` plots in a sub-pane
- Multiple plots and histogram styles are supported
- Scripts are saved locally and rerun on symbol/timeframe changes
- Script chips can be edited, hidden, or removed
- Drawing objects are counted but `label`, `line`, and `box` rendering is
  limited
- `strategy()` execution is not simulated
- Protected or invite-only TradingView scripts cannot run because their source
  is unavailable

Example:

```pine
//@version=6
indicator("EMA Cross", overlay=true)

fast = ta.ema(close, 9)
slow = ta.ema(close, 21)

plot(fast, "Fast EMA", color.blue)
plot(slow, "Slow EMA", color.red)
```

## Controls and shortcuts

### Mouse, pointer, and touch

- Drag the chart to pan
- Pan and zoom endlessly past the first and last candle - the view is not
  clamped to the data, and `Home`/`End` jump back to the data edges
- Draw beyond the data: place and edit drawings in the whitespace after the last
  candle, or while panned into the empty future or past
- Wheel over the chart to zoom around the cursor
- Drag the price axis to set a manual scale
- Wheel over the price axis to zoom prices
- Double-click the price axis to restore auto-scale
- Drag the time axis to zoom time
- Drag the volume boundary to resize volume
- Right-drag or middle-drag to pan
- Shift-wheel or horizontal trackpad scroll to pan time
- Two-finger pinch to zoom/pan
- Space-drag to pan even while a drawing tool is selected

### Keyboard

| Key | Action |
|---|---|
| `←` / `→` | Scroll time |
| `Shift` + `←` / `→` | Scroll time faster |
| `↑` / `↓` | Zoom |
| `+` / `-` | Zoom |
| `Home` | Jump to the oldest visible area |
| `End` | Jump to the newest area |
| `0` | Reset view |
| `Ctrl+Z` | Undo drawing |
| `Ctrl+Y` | Redo drawing |
| `Delete` / `Backspace` | Delete the selected drawing |
| `Escape` | Cancel the active tool (and close the drawing editor) |

## Project files

| File or directory | Purpose |
|---|---|
| `index.html` | Application markup and controls |
| `style.css` | Layout, themes, panels, controls, and responsive styles |
| `app.js` | Application state, event wiring, panes, alerts, layouts, settings, and persistence |
| `chart.js` | Canvas renderer, scales, navigation, axes, volume, hit testing, and drawings |
| `data.js` | Client data API, timeframe mapping, cache, request dedupe, and stale-request cancellation |
| `watchlist.js` | Watchlist lists, import/export, rows, sparklines, and quote rendering |
| `indicators.js` | Built-in indicator calculations and memoization |
| `pine.js` | PineTS loader and Pine script execution adapter |
| `config.js` | Defaults, timeframes, symbols, polling, cache, and indicator defaults |
| `server.mjs` | Static server and real-data API proxy (incl. permanent drawing store) |
| `drawings-store.json` | Created at runtime: permanent per-symbol drawing dictionary (user data, gitignored) |
| `jugaad_fetch.py` | Python helper (JSON CLI) for official NSE / niftyindices / AMFI data via `jugaad-data` |
| `amfi-amc-map.json` | Shipped AMFI AMC name → code map (probed live, refreshed on miss) |
| `indian-stock-api/` | Vendored standalone ISM adapter |
| `vendor/` | PineTS browser runtime and license |
| `HOWITWORKS.md` | Detailed architecture and runtime explanation |
| `DEPLOY.md` | Free public-hosting guide: PC + Cloudflare quick tunnel (no card), and Oracle Always Free + Tunnel |
| `OPTIMIZE-MARKETVIEWER.md` | Performance notes and optimization history |
| `log/LOG.md` | Iteration and verification diary |
| `ABOUT.md` | Creator story, acknowledgements, services, and AI disclosure |
| `Start-MarketViewer.cmd` | One-click Windows launcher |

## Configuration

Edit `config.js` for:

- Default symbol and timeframe
- Quote polling intervals
- Candle cache lifetime
- Maximum candle count (`maxCandles`, 15,000 — one per interval's provider maximum)
- Performance HUD visibility
- Default indicator periods
- Symbol aliases and index mappings
- Starter watchlist
- Popular search symbols
- Display names

The application does not require a build step. Refresh the browser after
editing source files.

## Local API

`server.mjs` exposes:

| Endpoint | Purpose |
|---|---|
| `GET /api/provider` | Reports active Dhan, ISM, NSE charting, Python/jugaad, quote, and candle providers |
| `GET /api/candles?symbol=RELIANCE&tf=5m&source=auto` | Returns real candles, corporate-action events (`events.dividends` / `events.splits` for the chart marker circles), and metadata. `source` is `auto`, `yahoo`, `nse`, or `dhan`; `range=2y` overrides the provider range. Forced sources do not fall back silently. |
| `GET /api/universe` | NSE equity master list (official `EQUITY_L.csv`, cached for a day) |
| `GET /api/scan-bars?symbols=RELIANCE,TCS&range=2y` | Batched daily bars for the AI Screener / Breakout Scanner (real Yahoo `1d` bars, max 80 symbols per request, 16-way server concurrency, 15-minute memory cache, falls back to the NSE official disk cache; `range` = `1y` / `2y` / `5y`) |
| `GET /api/candles/dhan?symbol=RELIANCE&tf=5m` | Direct Dhan candle request |
| `GET /api/quotes?symbols=RELIANCE,TCS` | Batch real quotes |
| `GET/PUT/DELETE /api/drawings` | Permanent per-symbol drawing dictionary (`PUT {symbol, drawings}`; empty array/`DELETE` removes the symbol) |
| `GET /api/ism/search?q=reliance` | Company/symbol search |
| `GET /api/ism/stock?symbol=RELIANCE` | Stock detail data |
| `GET /api/news?symbol=RELIANCE` | Real market headlines |
| `GET /api/sheet?sheet=STOCKS` | Rows of a sheet from the portfolio spreadsheet (CSV via gviz) |
| `GET /api/fundamentals?symbol=RELIANCE` | Company fundamentals and profile |
| `GET /api/calendar` | India + US economic calendar events |
| `GET /api/chart?ticker=RELIANCE.NS&interval=5m&range=5d` | Yahoo chart proxy |

All market-data failures are returned to the UI rather than replaced with
random or demo data.

## Useful DevTools API

The active page exposes `window.MARKETVIEWER`:

```js
MARKETVIEWER.setSymbol('TCS', '15m');
MARKETVIEWER.setLayout(4);
MARKETVIEWER.setTool('trend');
MARKETVIEWER.panes();
MARKETVIEWER.chart();
MARKETVIEWER.alerts();
MARKETVIEWER.pollQuotes();
MARKETVIEWER.runPineFromEditor();
MARKETVIEWER.theme();
MARKETVIEWER.setTheme({ chartTheme: 'slate', uiTheme: 'dark', accent: '#7c4dff' });
MARKETVIEWER.templates();
MARKETVIEWER.applyTemplate('swing');
MARKETVIEWER.saveTemplate('My setup');
MARKETVIEWER.buildExport('chart', 'csv');
MARKETVIEWER.exportData('chart', 'json');
MARKETVIEWER.syncWatchlists();
MARKETVIEWER.wlSync();
MARKETVIEWER.clearCache();
```

## Troubleshooting

### The page says `Live data unavailable`

1. Confirm `node server.mjs` is running.
2. Open `http://localhost:5173`, not `file://`.
3. Check internet access.
4. Click Retry.
5. Try another symbol or timeframe. Some symbols have no intraday history on
   Yahoo (their series ended — e.g. delisted/merged names, or symbols Yahoo
   stopped updating): the error overlay's **View daily (1D) chart** button
   opens the official NSE daily chart instead, which still works for those.

### Quotes show `—`

That means no real quote has arrived yet. Wait for the next polling cycle,
confirm the symbol is valid, and review the selected source under
**Settings → Market data source**. MarketViewer does not invent a price.

### Dhan is not being used

Check that `.env` is beside `server.mjs`, the variable names are exactly
`DHAN_CLIENT_ID` and `DHAN_ACCESS_TOKEN`, and restart the server.

### The ISM adapter is not used

Start it separately:

```bash
node indian-stock-api/run-local.mjs
```

The main server still has a built-in fallback implementation when the adapter
is unavailable.

### Browser notifications or buzzer do not work

Allow notification permission, click the page once so the browser permits
audio, and use the Price alerts Enable notifications button. Browser privacy
settings may block either feature.

### Saved settings disappeared

Do not clear site data or localStorage. MarketViewer stores watchlists,
drawings, alerts, layouts, Pine scripts, pane sizes, and chart preferences in
the browser profile.

## Limitations

- Market data quality and delay depend on the provider.
- No broker orders or trading execution are placed.
- Dhan requires an account and valid authenticated credentials.
- NSE and Yahoo may block or throttle datacenter requests.
- The free TradingView embed has its own symbol and data restrictions.
- PineTS is not the full TradingView runtime.
- Protected TradingView scripts cannot be recovered or executed.

## License and third-party components

MarketViewer's application code is plain local project code. PineTS is
vendored under its own license; see `vendor/PINETS-LICENSE.txt`. The
`indian-stock-api/` directory contains the vendored ISM adapter and its
license/readme information. Review provider terms before deploying or
redistributing market data.

The original MarketViewer project code is released under the MIT License; see
[`LICENSE`](./LICENSE). This does not relicense PineTS, the ISM adapter, or
market-data providers. Those components retain their own licenses and terms.
