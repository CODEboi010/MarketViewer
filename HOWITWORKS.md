# How MarketViewer Works

This document explains the runtime architecture and the path from a symbol
search to pixels on the chart.

## 1. System overview

```text
Browser
  ├─ index.html + style.css
  ├─ app.js          application state and UI events
  ├─ chart.js        canvas renderer and interactions
  ├─ data.js         client data access and cache
  ├─ watchlist.js    lists and quote rows
  ├─ indicators.js   technical calculations
  └─ pine.js         PineTS adapter
          │
          ▼
server.mjs :5173
  ├─ static files
  ├─ /api/candles
  ├─ /api/scan-bars
  ├─ /api/quotes
  ├─ /api/ism/search
  ├─ /api/ism/stock
  ├─ /api/provider
  └─ /api/chart
          │
          ├─ Dhan API, when credentials exist
          ├─ standalone ISM :8787
          ├─ built-in ISM/Yahoo implementation
          ├─ NSE website
          └─ Yahoo Finance
```

There is no bundler. The browser loads the scripts in this order:

```text
config.js → indicators.js → data.js → chart.js → watchlist.js → pine.js → app.js
```

`app.js` is loaded last because it needs all shared `window.AM` modules.

## 1.1 One-click launcher

`Start-MarketViewer.cmd` is a Windows command launcher for the full local
stack. It:

1. Changes to the directory containing the launcher.
2. Verifies that `node` is available.
3. Checks `http://localhost:5173/` and starts `server.mjs` only if needed.
4. Checks `http://127.0.0.1:8787/` and starts
   `indian-stock-api/run-local.mjs` only if needed.
5. Prints the URL `http://localhost:5173/` to open in a browser.

The two Node services run in separate command windows so their logs remain
visible. Close those windows to stop the services. The launcher is optional;
the equivalent manual commands are:

```bash
node indian-stock-api/run-local.mjs
node server.mjs
```

## 2. Application boot sequence

1. `config.js` creates `window.AM_CONFIG`.
2. `indicators.js`, `data.js`, `chart.js`, `watchlist.js`, and `pine.js` attach
   modules to `window.AM`.
3. `app.js` loads persisted chart settings, drawings, alerts, Pine scripts,
   watchlists, and pane split sizes.
4. The initial pane is created with the configured default symbol and
   timeframe.
5. `data.js` requests real candles through `/api/candles`.
6. `chart.js` creates the canvas renderer and starts its requestAnimationFrame
   paint loop.
7. `watchlist.js` renders rows once, then updates only quote text and sparklines.
8. Quote polling starts and updates the active chart, visible watchlist rows,
   and the last-price box.

Application changes update state first. Rendering is then scheduled only for
dirty panes, which prevents pointer movement and hover from recalculating
indicators unnecessarily.

## 3. Candle data flow

The browser calls (the `source` value comes from the persisted source setting):

```text
GET /api/candles?symbol=RELIANCE&tf=5m&source=auto
```

`server.mjs` handles candles as follows:

1. **Automatic** uses Dhan first when credentials are configured. For
   intraday intervals it then requests NSE charting OHLCV (the API used by
   Bharat-SM-Data), followed by Yahoo as a real-data fallback. For history, its
   weekly hot path requests Yahoo's real `1wk` series, then the official NSE
   helper where supported, and finally Yahoo.
2. **Yahoo**, **NSE charting + official history**, and **Dhan** are forced
   choices. The NSE choice uses the NSE charting endpoint for intraday
   intervals and jugaad-data for official EOD history. Each forced source
   requests only its applicable provider; unsupported coverage or missing
   credentials returns a clear error instead of silently substituting another
   source.
3. Normalize every response into:

```js
{
  t,       // Unix timestamp in seconds
  o, h, l, c,
  v        // OHLCV
}
```

4. Return the candles, source label, price, previous close, and as-of time.

The browser applies a maximum candle count from `config.js`, currently 15,000
(enough for every interval's provider maximum — 2m over 60 days is ~5,700
bars, 60m over 2 years ~3,400, 10y daily ~2,470).
If an Automatic or Yahoo server request fails, `data.js` attempts a direct
Yahoo request when the browser environment allows it. Forced NSE/Dhan choices
do not use that fallback. If the applicable real source fails, the promise
rejects and the UI displays `Live data unavailable` with Retry.

There is no synthetic fallback.

### NSE charting intraday data (Bharat-SM-Data API)

For intraday requests, `server.mjs` uses the keyless NSE charting service that
the Bharat-SM-Data 4.x adapter targets:

1. Resolve the equity or NSE index with
   `v1/exchanges/symbolsDynamic`.
2. Build the chart token from the returned scripcode and the current IST date.
3. Request OHLCV bars from `v1/charts/symbolHistoricalData`.
4. Normalize timestamps to Unix seconds and aggregate only real provider bars
   for UI intervals the endpoint does not provide natively.

This path does not replace `jugaad-data`: it is for current/rolling intraday
chart data, while the Python helper remains the historical/EOD provider.
NSE controls the intraday lookback window. A forced NSE request reports an
empty or unsupported result instead of switching providers.

## 4. Timeframe mapping

MarketViewer's timeframe is mapped in `data.js` (`TF_MAP`) to a
provider interval and range, then aggregated to the exact interval when the
provider does not offer it (`step` in seconds, or `months` for multi-month
bars):

| UI timeframe | Yahoo interval | Range | Built by |
|---|---:|---:|---|
| `1m` | `1m` | `7d` | provider |
| `2m` | `2m` | `days:59` | provider |
| `3m` | `1m` | `7d` | aggregate 180 s |
| `5m` | `5m` | `days:59` | provider |
| `10m` | `5m` | `days:59` | aggregate 600 s |
| `15m` | `15m` | `days:59` | provider |
| `30m` | `30m` | `days:59` | provider |
| `45m` | `15m` | `days:59` | aggregate 2700 s |
| `1H` | `60m` | `2y` | provider |
| `2H` | `60m` | `2y` | aggregate 7200 s |
| `3H` | `60m` | `2y` | aggregate 10800 s |
| `4H` | `60m` | `2y` | aggregate 14400 s |
| `1D` | `1d` | `10y` | provider |
| `1W` | `1wk` | `10y` | provider |
| `1M` | `1mo` | `max` | provider |
| `3M` | `1mo` | `max` | aggregate 3 months |
| `6M` | `1mo` | `max` | aggregate 6 months |
| `12M` | `1mo` | `max` | aggregate 12 months |

The table describes Yahoo's native interval mapping and the direct-Yahoo
fallback. With the NSE source selected, native intraday intervals are requested
from NSE charting in seconds (`60`, `300`, `900`, `1800`, or `3600`) and the
same server-side aggregation builds the additional UI intervals.

Every Yahoo range is the provider's maximum for that interval. Yahoo rejects a
range longer than an interval's lookback (sub-hour intervals cap at 60 days,
`1m` at 7 days), so those timeframes request an exact window with
`period1`/`period2` — written as `days:N` in the table and converted by
`yahooRangeParam` in both `server.mjs` and `data.js`. The result is 10 years
of daily bars (~2,470), ~520 weekly bars, 2 years of hourly, and 60 days of
5m/15m/30m (7 days for `1m`).

The same aggregation exists twice: `server.mjs` (`aggIntraday`,
`aggByMonths`, `aggWeeks`, `realCandles`) for the API path, and `data.js`
(`aggCandlesClient`) for the direct-Yahoo fallback. Buckets are built from
real provider candles only, so an aggregation can never invent sub-minute
bars; `1s`–`45s` are listed in the menu but disabled ("live ticks needed")
until a real-time tick feed exists.

Every Yahoo candle request also asks for `events=div,split`, so dividends
and splits come back in the same response as the candles (`events` on
`/api/candles`, threaded through `AM.getCandles` to `chart.setEvents`). The
renderer draws them as small circles at the bottom of the price pane —
blue **D** for a dividend, orange **S** for a split — stacked in two lanes
when two events share a bar. Hovering a circle shows a tooltip with the
amount (for example `Dividend ₹6.00`) or the split ratio and the date, and
the cursor becomes a pointer over it. Events outside the visible window or
outside a replay slice are skipped. When Dhan serves the candles (it has no
corporate-action feed), the marker events are fetched from Yahoo
separately; `realCandles` still returns them on that path. If a Yahoo
window comes back empty but the response meta carries a `regularMarketTime`
(the symbol's series ended earlier — delisted/merged names, or series Yahoo
stopped updating), `yahooCandlesHost()` retries once with the same window
length ending at that last trade; Yahoo refuses historical intraday windows
(422) for most intervals, in which case the honest empty-series error stands
and the UI offers the daily (NSE) chart instead.

### Official end-of-day data (jugaad-data)

When Python is available, `server.mjs` also spawns `jugaad_fetch.py`
(`pip install jugaad-data`, public-domain, no API key) for real official
end-of-day bars. Automatic mode falls back to Yahoo when this path fails;
forced **NSE charting + official history** mode reports the failure instead of
changing source:

- **Equities `1D`:** NSE's official daily bars (EQ series only; each bar also
  carries `vwap` and delivery %). For `1W`, including the **10Y** button, the
  server first requests Yahoo's real `1wk` series in one fast call; if Yahoo
  cannot resolve that symbol, it falls back to the official daily span and
  aggregates it to ISO weeks.
- **Indices (all non-intraday TFs):** niftyindices.com daily bars — full
  history back to listing (NIFTY 50 reaches 1999). `1M`–`12M` are served as
  monthly bars and grouped client-side. SENSEX is not listed there and goes
  straight to Yahoo; NSE-listed indices use NSE charting for intraday bars.
- **Mutual funds `MF-<code>`:** AMFI NAV bars (one value per day; intraday
  timeframes return an explicit error). AMFI caps a request at ~90 days, so
  the helper downloads fixed 90-day windows anchored at 2000-01-01 (stable
  cache keys), 4-way threaded, and filters to the one scheme code. Symbol
  search and quotes use a daily-cached 7-day all-AMC scheme index; the
  numeric AMC code for a scheme's AMC comes from `amfi-amc-map.json`
  (probed live once, then cached under `cache/jugaad/amcmap.json`).

Caching is layered: a per-symbol span cache in `cache/jugaad/*.json` serves
any window inside the cached span, refreshing only a ~10-day tail at most
every 120 s so the last daily bar stays live (a first load of 10 years of NSE
daily takes ~16 s; later loads are milliseconds). Dividend/split markers on
the NSE path ride along from a parallel Yahoo daily request, cached in
 memory for 24 h. The fast Yahoo weekly path carries its real dividend/split
events in the same response, so the **10Y** button does not wait for a Python
daily refresh. `/api/provider` reports NSE charting, `python`/`jugaad`, and Dhan
availability.

The source dialog in **⚙ Settings** is deliberately large so each option can
show its delay and coverage details. The selected value is saved as
`am-fast-candle-source-v1`; applying it clears the browser candle cache,
immediately clears old bars from every pane, and reloads each pane with the
chosen source. Quotes, news, and fundamentals retain their own provider
chains.

In the UI these intervals sit behind one compact top-bar dropdown button
showing the active interval (for example `5m ▾`). Clicking it opens a
TradingView-style interval menu (`#tf-menu`) grouped into Seconds (disabled),
Minutes, Hours, Days, Weeks and Months; `app.js` (`setTfMenu`) anchors the
menu under the button with fixed positioning and clamps it inside the viewport
so it also fits mobile screens where the selector wraps to its own row. Arrow
keys move between options, Enter/click applies the interval to the active
chart (and to every chart when **Timeframe** sync is on), and Escape or an
outside click closes the menu.

Dhan supports its own intraday and historical intervals. MarketViewer
aggregates Dhan bars for timeframes such as `3m`, `30m`, `4H`, `1W`, and `1M`
when necessary.

Symbols are normalized before requests. Examples:

```text
RELIANCE       → RELIANCE.NS
NSE:RELIANCE   → RELIANCE
RELIANCE.NS    → RELIANCE
NIFTY          → ^NSEI
BANKNIFTY      → ^NSEBANK
SENSEX         → ^BSESN
BTC            → BTC-USD
```

## 5. Quote provider chain

The browser polls:

```text
GET /api/quotes?symbols=RELIANCE,TCS,INFY
```

### With Dhan configured

```text
Dhan batch OHLC
  → NSE website for missing symbols
  → Yahoo daily quote for remaining symbols
```

### Without Dhan configured

```text
standalone ISM /stock/list
  → built-in ISM/Yahoo implementation
  → TradingView scanner (keyless NSE/BSE batch)
  → NSE website for missing symbols
  → Yahoo daily quote for remaining symbols
```

The NSE website provider uses a cookie session against `www.nseindia.in`
(`www.nseindia.com` redirects API traffic there and resets many programmatic
requests). Index quotes come from `/api/allIndices`; stock quotes use
`/api/quote-equity`, which NSE's WAF frequently rejects with 403 for
server-side clients. A 60-second circuit breaker stops retrying NSE on every
poll after a failure. No API key or account is involved.

The server limits fan-out concurrency so a large watchlist does not create an
unbounded request storm. The client polls visible chart/watchlist symbols
frequently and refreshes the complete watchlist less often.

`MF-<code>` symbols are split out before this chain: their quotes come from
the AMFI scheme index (latest NAV as price, previous NAV as prevClose,
`source: 'AMFI NAV (jugaad-data)'`); the same index adds mutual-fund results
(`exchange: 'MF'`) to symbol search, shown under the **Funds** filter.

**Quote→bar mutation guards.** Incoming quotes also rewrite the active
pane's last bar (`applyQuoteToPanes()`), which has three guards: the pane
must not be mid-load (`p.loading`, set in `loadPane()` between the symbol
switch and the new candles landing — otherwise the quote would rewrite the
*previous* symbol's last bar still sitting in `p.candles`), the quote must
be within a 0.5×–2× sanity band of that bar's close and not stale, and the
bar is *replaced by a copy* in a fresh array rather than mutated in place,
so the shared `data.js` candle cache can never be poisoned by a live quote.
(Symptom this prevents: clicking through the watchlist rapidly once
stretched a ₹27.79 stock's axis to ~190 and flattened its candles to a
sliver, because a neighbour symbol's ₹171.86 quote had rewritten its last
bar's high — which then stuck, since `h = max(h, price)` only grows.)

Rows do not receive a value until the provider returns a real quote. Quote
history is kept per row for the small sparkline, with a maximum of 48 points.

## 6. Search and stock details

Clicking the **⌕** button (`#search-open-btn`) or focusing `#symbol-input`
opens `#search-popup` as a full-screen dialog (`position: fixed; inset: 0;
z-index: 400`) with a large `#search-popup-input` search bar, market filter
pills, and a responsive card grid of all listed stocks. `baseSearchItems()`
starts from `CFG.popularSymbols`, `CFG.knownIndices`, `CFG.symbolMap` and the
watchlists; `ensureSearchUniverse()` loads `/api/universe` (~2,600 NSE equity
symbols) once and `enrichSearchNames()` fills in real company names from
`/api/quotes` (240 symbols in two 120-symbol batches). `runSearchQuery()`
filters symbols and company names locally, debounces `/api/ism/search` (300 ms)
for matches ≥2 chars, and updates `#symbol-suggestions`. Every result card
carries a `.sr-logo` circular company logo badge — an `<img>` when a `logo`
URL is supplied, otherwise a gradient monogram of the listed company's name
(its first two words' initials, or the symbol's first two characters) with a
deterministic `searchHue()` color; `searchNames` is seeded from
`CFG.symbolNames` and `ismDetailCache` so cached full company names are not
overwritten by shorter autocomplete aliases. Clicking a card sets
`#symbol-input`, closes the popup and loads the symbol; × or `Escape` closes it.

Symbol search calls:

```text
GET /api/ism/search?q=relia
```

Search combines:

- The standalone ISM adapter when available
- NSE autocomplete
- Yahoo search results for `.NS` and `.BO` symbols
- A small local alias cache for common companies

The selected watchlist symbol can request:

```text
GET /api/ism/stock?symbol=RELIANCE
```

The detail card can display company name, price, previous close, open, high,
low, volume, market cap, P/E, dividend yield, book value, EPS, sector,
industry, and 52-week range when the provider supplies them.

## 6.1 Market news

The Market news panel (topbar **News** button) follows the active pane symbol and calls:

```text
GET /api/news?symbol=RELIANCE
```

The server searches Google News RSS for a company-aware query such as
`Reliance Industries India`. If that provider fails, it falls back to Yahoo
Finance search news. Each result is normalized to a title, publisher, link,
and Unix publication time.

The client:

- Displays up to 12 headlines
- Uses text nodes for titles and metadata rather than injecting article HTML
- Opens links with `noopener noreferrer`
- Caches each symbol for five minutes
- Aborts an old news request when the active symbol changes
- Shows a truthful empty or unavailable state instead of placeholder headlines

## 6.2 Company fundamentals

The **Fundamentals** button in the stock-information card opens a modal that
calls:

```text
GET /api/fundamentals?symbol=RELIANCE
```

The server requests Yahoo Finance `quoteSummary` with the `price`,
`summaryDetail`, `defaultKeyStatistics`, `financialData`, and `assetProfile`
modules, then normalizes the response into four metric groups (valuation,
profitability & growth, financial health, analyst view) plus a company
profile. Missing fields render as `—` rather than fabricated values. The modal
can be closed with the × button, the Escape key, or a click on the backdrop,
and results are cached per symbol for the session.

## 7. Client caching and request control

`data.js` uses three protections:

### TTL cache

The same symbol/timeframe is reused for the configured cache lifetime
(`cacheTtlMs`, currently 30 seconds).

### In-flight deduplication

If multiple panes or controls request the same symbol/timeframe at once, they
share one promise instead of issuing duplicate network requests.

### Abort stale requests

When the user changes symbols or timeframes, the previous pane request is
aborted. A slow response for an old symbol cannot overwrite the current pane.

`MARKETVIEWER.clearCache()` clears the client candle cache.

## 8. Pane and rendering model

Each pane has independent state:

```js
{
  symbol,
  tf,
  candles,
  version,
  chart,
  info,
  aborter
}
```

The active pane is the target for:

- Symbol search
- Timeframe changes
- Compare
- Alerts
- Replay
- Drawing tools
- Pine execution
- Watchlist selection

The layout system changes the number of panes from 1 through 16 and assigns
grid rows/columns; the **Layouts ▾** panel renders every arrangement in
`LAYOUT_CATALOG` (55 options across 1–10, 12, 14 and 16 panes) and
`setLayout(n, { layoutId })` applies inline `gridColumn`/`gridRow` spans per
pane. Dragging the boundary strip between two adjacent charts redistributes
the space between them (`initPaneEdgeDrag`: only for simple layouts where
every pane is a 1×1 cell; it rewrites the grid track fractions with a 5%
minimum per track). This replaced the old Gap slider.
Pane loading is staggered so a 16-pane layout does not
create one large burst of network work.

Time navigation is endless: `chart.offset` (bars scrolled back from the live
edge) is not clamped to the data range. Dragging, wheel-pan, pinch, axis drags,
the zoom tool, and the arrow keys all move through `_clampOffset()`, which only
guards against absurd magnitudes. `_offsetBounds()` is still used by `Home` and
`End`, which jump to the real data edges. `visible()` returns an unclamped
window start (it can be negative, or past the end), so panning moves the bars
at their true x position instead of pinning them to an edge; `draw()` clamps
only the loop indices (`from = max(0, floor(start))`), because `offset` stays
fractional: `visible()` no longer floors it, which makes wheel zoom keep the
bar under the cursor exactly in place (the ticks sub-chart floors only where
it indexes its array). Every series that indexes by bar must do the same:
`_line()` floors/ceils its bounds — a fractional start there made each sample
read `undefined`, so EMA/RSI and the other line indicators vanished whenever
the window start was not a whole number. The crosshair is drawn as dotted
lines (2/4 dash) in pure white at 65% opacity on dark palettes and pure black
at 65% on light ones, snapped to half-pixel coordinates so each dot lands on a
single pixel row/column instead of splitting across two and fading out. When the viewport is entirely
past the data, `draw()` keeps the last price scale (so the axis stays stable),
paints an empty grid, and skips series drawing instead of failing on missing
bars. The time axis extrapolates timestamps past the data edges with the
average bar step, so panning always shows time moving. User drawings are still
painted in that empty view (`_paintDrawings`), and clicks there anchor to
virtual bar slots extrapolated the same way (see §11). Static files are served
with `Cache-Control: no-cache` so a plain reload always picks up updated JS.
The price scale is also robust to single bad prints: bars beyond 4× the
visible median close (and under 10% of the slice) are ignored for the
min/max only — they still draw, clipped — mirroring the 98th-percentile
volume ceiling, so one outlier cannot flatten every real candle.

## 9. Canvas renderer

`chart.js` renders a pane to a single canvas. It calculates:

1. Canvas dimensions and device-pixel ratio
2. Visible candle range from offset and spacing
3. Price minimum and maximum
4. Price-to-pixel and time-to-pixel transforms
5. Grid and axis labels
6. Candles or the selected chart style
7. Volume
8. Indicator overlays and sub-panes
9. Drawings
10. Crosshair and cursor state

The chart has separate internal regions:

```text
┌──────────────────────── price plot ───────────────┬ price scale
│                                                   │
├──────────────────────── time-axis boundary ──────┤
│ time labels                                       │
└───────────────────────────────────────────────────┘
```

Thin separators are drawn at the actual price-scale and time-scale boundaries,
not merely around the outside of the canvas.

Navigation changes `offset`, `spacing`, and, when requested, `manualScale`.
Double-clicking the chart resets the pane to automatic scaling and its default
spacing (the dedicated Reset view button was removed).

**10Y view.** `#btn-10y` sets `p._fitOnLoad = true` and calls
`loadSymbol(p.symbol, '1W')` on the active pane; the server first loads ~522–523
real Yahoo weekly bars (2016–2026) in one request, with the official daily/ISO
week path as a fallback. `FastChart.fitAll()` sets `offset = 0` and accounts
for the chart's right-side breathing room while allowing 1 px slots on narrow
panes, so every loaded weekly bar and its dividend/split markers fit in one
chart. `loadPane()` uses the same 1 px lower bound for long timeframes. The
home top bar no longer has a Gap slider, a Yahoo Feed source badge, or a My
chart / TradingView toggle; the pane gap stays a fixed 4 px and the local
canvas chart is the only engine.

### Chart themes

`chart.js` defines ten palettes in `CHART_THEMES` (`midnight`, `slate`,
`graphite`, `daylight`, `paper`, `ocean`, `forest`, `sunset`, `neon`, `mono`)
and resolves them with `AM.resolveChartTheme(name, accent, customColors)`.
Legacy `dark` and `light` names map to `midnight` and `daylight`. Each palette
supplies background, pane gap, grid, text, up/down colors, volume colors,
sub-grid, axis, crosshair, hover colors, last-price colors, and baseline fills;
the accent color overrides the `line`/HLC color. `customColors` is an optional
`{ bg, grid, text, up, down }` map of hex overrides: background also drives the
pane gap and light/dark legend flag, and candle colors regenerate the volume and
baseline shades. `FastChart.palette()` returns the active resolved palette and
`draw()` reads every color from it.

`app.js` keeps `state.chartTheme`, `state.uiTheme`, `state.accent`, and
`state.customColors`, applies chart colors to every pane, and sets CSS custom
properties (`--accent`, `--accent-hover`, `--accent-soft`, `--accent-rgb`,
`--chart-bg`, `--pane-gap-bg`) plus the `body.ui-dark` class for interface
chrome. `reconcileThemeSync()` keeps the two themes paired: a Light interface
uses a light chart palette and a Dark interface a dark one (`chartThemeForUi`
restores the last palette picked for that side, validating that the remembered
palette really belongs to that side). Sync decisions use the palette's own
lightness without custom-color overrides; if a custom background from the
other side would pin the chart background to the wrong lightness, just that
override is dropped so the background follows the toggle. The day/night toggle, the
Interface segment, and the chart swatches all move the chart background and
the surrounding chrome together. The settings panel is organized into Chart, Appearance, Watchlist &
sidebar, and Alerts sections; the Alerts section is also the single alerts
manager (add, remove, clear all, history, clear history, notifications) and the
Import watchlist box lives under Watchlist & sidebar. Named layouts store
`settings.chartTheme`, `settings.uiTheme`, and `settings.accent` alongside the
legacy `settings.theme` value.

### Chart templates

`app.js` defines `BUILTIN_TEMPLATES` (Default, Scalping, Swing, Position,
Technical, Momentum, Clean). Each template lists a chart type, enabled
indicator keys, an optional chart theme and timezone, and chart settings.
`normalizeTemplate()` validates those values against the DOM (indicator
checkboxes, chart type options, chart themes, timezone options) so malformed
custom templates cannot inject unknown keys.

`applyChartTemplate(idOrName)` syncs the indicator checkboxes and
`state.enabled`, updates the settings inputs, applies the chart theme, sets the
chart type on every pane, clears manual price scales, bumps pane versions, and
recomputes indicators. `saveCurrentTemplate(name)` snapshots the current
chart type, enabled indicators, chart theme, and chart settings into
`am-fast-templates-v1`; `deleteCustomTemplate(name)` removes it. Custom
template rows are rendered with text nodes.

## 10. Indicators

`indicators.js` contains pure calculations. Each indicator receives candles
and returns aligned arrays or objects containing aligned arrays. Missing
warm-up values are `NaN` rather than invented prices.

`app.js` calls:

```js
AM.computeAll(candles, enabled, version, preferences)
```

The result is attached to the chart as `series`. `chart.js` decides where each
series is drawn:

- EMA, VWAP, Supertrend, Bollinger, Ichimoku, and Pivots use the price pane
- RSI, Stochastic, and ADX use sub-panes
- MACD uses its histogram/line sub-pane
- Volume uses the volume region

Indicator settings are stored inside the chart-size preference object as
`indPrefs`. Changing a setting increments pane versions and recomputes every
pane immediately.

## 10.5 Multi-pane layout sync

The **Sync** button in the top bar opens a **Sync in layout** popover (same
bottom-sheet treatment on mobile). Sync is per-layout (state in
`am-fast-sync-v1`, defaults symbol/timeframe/indicators/crosshair ON,
time/range OFF) and only applies when 2+ charts are in the layout.

Options:

- **Symbol** — loading/searching a symbol on one chart loads it on the others.
- **Timeframe** — the active chart's timeframe button applies to all charts.
- **Indicators** — the indicator toggles/templates/legend visibility apply to
  all charts (chart type remains global; volume visibility remains chart-wide).
- **Drawings** — not a sync option. Every drawing stays isolated to its symbol
  and is mirrored only to another pane showing that same symbol.
- **Crosshair** — hover time mirrors to other charts by timestamp index.
- **Time** — the right-edge bar time is mirrored (`applyRightEdgeTime`), so
  charts with different timeframes show the same latest moment without
  forcing the same zoom level.
- **Date range** — pan/zoom is mirrored across charts by exact time range
  (`viewRange()` → `applyTimeRange()`), so mixed timeframes stay aligned.

Implementation notes:

- Each pane owns `symbol`, `tf`, `enabled`, `pineOn`, and `hiddenInd`.
  `state.*` is aliased to the active pane on pane switch (`refreshActiveIndAliases`,
  `syncTfUi`) so existing indicator/template code works unchanged.
- `setLayout()` preserves existing pane config by index; new panes seed from the
  active pane. Loads are staggered (90 ms) to avoid provider bursts.
- `loadSymbol()` loads the active pane and, when Symbol sync is ON, loads the
  same symbol on other panes (keeping their own TF when Timeframe sync is OFF).
- `chart.js` exposes `onViewChange` / `viewRange()` / `applyTimeRange()` /
  `applyRightEdgeTime()` for range and time sync; keyboard pan/zoom targets the
  active chart only (`isActive` guard) and is mirrored through `onViewChange`
  when Date range sync is ON (time-only sync broadcasts the right edge via
  `broadcastRightEdge()`).
- **All / None** bulk actions seed from the active chart (symbol+timeframe
  reloads are awaited before range is linked; in-flight "All" is cancelled by
  "None" or any manual toggle).
- Named layouts (`am-fast-layouts-v1`) persist per-pane
  `{symbol,tf,enabled,pineEnabled,hiddenInd}` plus `sync`; loading restores the
  sync state, rebuilds panes, and loads each pane with its own timeframe.
  The layouts list shows per-pane timeframes (e.g. `5m / 1D`).
- The **Layouts ▾** panel puts the arrangement grid first and the **Sync in
  layout** switches at the bottom as pill rows (Symbol, Interval, Crosshair,
  Time, Date range) with info (i) buttons that explain each option.

## 11. Drawings

Drawings are stored by symbol, not by timeframe:

```js
{
  RELIANCE: [
    { kind: 'trend', a: { t, p }, b: { t, p }, color, width, opacity }
  ]
}
```

Anchors use time and price rather than screen coordinates. This allows a
drawing to remain attached when the user changes zoom, pane size, or
timeframe.

Anchors store continuous (fractional-bar) timestamps: `_anchorFromXY()` maps
the cursor through `timeAtFloat()`, the exact inverse of `_floatIdxForTime()`,
so endpoint and body drags follow the cursor smoothly instead of jumping bar
to bar (bar/OHLC snapping happens only with Magnet on). Clicks in the whitespace
after the last candle (or before the first) use virtual bar slots whose
timestamps are extrapolated from the nearest data edge with the average bar step
(`_stepSec`) — the same formula the time axis uses — so drawings can be placed in
future or past empty space. `_floatIdxForTime()` is the inverse mapping: exact
bar timestamps resolve through the active series map, virtual timestamps beyond
the data edge extend from the last/first bar, and timestamps that fall between
bars interpolate by time. That round trip is exact for virtual slots, so
endpoint and body drags stay continuous even when a drawing crosses the last
candle or spans calendar gaps (weekends, overnight sessions). `_paintDrawings()`
takes the price scale as arguments and runs both in the normal render path and
in the fully empty viewport branch, so a drawing made while panned past the data
is visible immediately.

The active chart owns the editing interaction. After a change:

1. The pane updates its drawing array.
2. The central symbol store is updated.
3. Other panes showing the same symbol receive a cloned drawing array.
4. The symbol's undo history is updated.
5. LocalStorage is written.

Clicking a drawing with the Select tool fires `onDrawingSelect` (chart.js) and
also starts a body drag, so the drawing can be moved immediately. The app opens
`#drawing-editor` next to the drawing: a movable popup (drag its title bar)
with points color, line color, weight, opacity, duplicate, lock and delete.
`_paintDrawings()` draws a circle at every anchor (the first/last point for a
brush path) using `d.pointColor`, and applies `d.width` to lines and shapes.
Segment strokes default to the drawing's own color (`_currentDrawColor`), so
the editor's Line color recolors trend/ray/pitchfork and default segments;
fib mid-levels use the same hue at 55% alpha via `withAlpha()`.

The Text tool calls `onTextRequest`; the app shows an inline `.text-input`.
The chart prevents the pointerdown default so the canvas cannot steal focus
before typing, Enter commits, Esc cancels, and an empty blur only drops the
input (the tool stays active). Movable popups (`#drawing-editor`,
`#draw-palette`, `#chart-tools-panel`, `#ind-settings-editor`) share
`makeFloatingDraggable()`/`startPopupDrag()`, which starts from the rendered
rect and saves the last closed position to `am-fast-popup-pos-v1`; the open
paths restore it with `applyPopupPos()`.

### 11.1 Floating draw toolbar

A draggable white pill (`#float-drawbar`) floats inside `#chart-wrap` with a
drag handle (`#fdb-handle`, pointer capture) and buttons for the chosen tools.
The ⚙ button (`#fdb-edit`) opens a tool editor listing all 24 drawing tools;
ticking them changes the bar (minimum 1, with a toast when removing the last).
Position and tool list persist in `am-fast-drawbar-v1` (`{pos, tools}`),
are clamped inside the chart on resize/engine change, and can be reset from
`window.MARKETVIEWER.resetDrawBarPos()`; `drawBar()` and
`setDrawBarTools([...])` expose the state for tests.

The chart context menu also provides an object tree for drawings and Pine
scripts.

## 12. Alerts

Alerts are local, client-side crossing checks. An alert contains:

```js
{
  id,
  sym,
  price,
  dir,        // "above" or "below"
  lastFired
}
```

Each real quote/candle update calls `checkAlerts()`. When the current price
crosses the target, the alert is removed from the active `alerts` array
(one-shot — it cannot fire again), then:

1. A history event is appended with the trigger price and time.
2. The history is capped to the newest 200 events.
3. The three-tone Web Audio buzzer is attempted once.
4. The in-app toast is shown.
5. A browser Notification is attempted if permission is granted.
6. Active alerts and the History tab are rerendered from the pruned array.

Audio can be blocked until the user interacts with the page. Notifications
require browser permission and are never forced.

## 13. Watchlist persistence

The current implementation keeps two watchlist keys for compatibility:

```text
am-fast-watchlist-v1
am-fast-watchlists-v2
```

The multi-list value has this shape:

```js
{
  activeId: "main",
  lists: [
    { id: "main", name: "My Watchlist", symbols: ["RELIANCE", "TCS"] }
  ]
}
```

The legacy single-list key is read when the multi-list key does not exist.
Keeping these keys unchanged preserves existing user watchlists after the
MarketViewer rebrand.

### 13.1 Google Sheets sync

Settings -> Watchlist & sidebar can mirror watchlists from the portfolio
spreadsheet. `runWatchlistSync()` (app.js):

1. Calls `GET /api/sheet?sheet=STOCKS` for each configured list. The server
   fetches the gviz CSV of `PORTFOLIO_SHEET_ID`, caches it for 60 s, and returns
   `{ rows }`. Private sheets are rejected with a 409 explaining the required
   "Anyone with the link can view" sharing setting.
2. Takes column A of each row (skipping the header) as company names, resolves
   each name through `map` (a cached name -> NSE symbol table) or
   `/api/ism/search` for new names (at most 40 lookups per run).
3. Finds or creates the target watchlist, then writes
   `sheet symbols + manually added symbols` with `watchlist.setSymbols()`.
   Symbols written by the previous sync are tracked in `synced`, so removing a
   row from the sheet removes that symbol while manual additions survive.
4. Saves the state under `am-fast-wl-sync-v1` and refreshes the selector and
   quotes.

It runs on load (when the last sync is older than a minute), every 15 minutes
while the tab is visible, and from the **Sync now** button. A failed sync never
touches the lists.

### 13.2 AI Screener

The **🤖 AI Screener** topbar button opens a full-screen workspace
(`#ai-scan-modal`, `.modal-card.ai-scan-card` covering the viewport; closed by
×, Escape, or a backdrop click) without navigating away from the app. It has
two columns on wide screens (conditions on the left, matches on the right) and
stacks on phones. The engine is the
Chartink preset for now (link to
`https://chartink.com/screener/copy-copy-stockman1`; a Chartink page cannot be
scraped safely, so it is only linked). Conditions use Chartink's clause style,
one clause per line; a stock matches when every line holds:

```text
( {cash} ( latest close > 1000 and 1 day ago close < latest close ) )
latest change > 2
{RELIANCE} ( latest close > 100 )
```

The accepted grammar is a practical subset: an optional `{segment}`
(`{cash}`/`{nse}` = all stocks, `{SYMBOL}` narrows the scan; numeric Chartink
IDs are noted as unmapped), optional parentheses, comparisons (`>`, `<`,
`>=`, `<=`, `=`, `==`, `!=`) with arithmetic (`*`, `/`, `+`, `-`) on either
side, joined with `and`/`or`. Values are `[latest|daily|weekly]
[N days/weeks ago]` plus `close`, `open`, `high`, `low`, `volume`,
`change`, or a function: `sma/ema/wma ( src, N )`, `rsi ( N )`,
`macd line/signal ( F, S, Sig )`, `supertrend ( N, Mult )`,
`max/min ( N, src )`, `atr ( N )`.

`aiTokenize()` + `parseAiCond()` build the expression tree; `parseAiField()`
turns each value into an atom. Quote-only atoms (`latest close`,
`previous close`, `latest change`) evaluate instantly through
`aiFieldValue()` against `watchlist.prices`. Anything else marks the scan as
needing history. `runAiScan()` first picks the scan universe: `aiUniverse()` reads the
**All NSE stocks / My watchlists** select, fetching `/api/universe` (the
official NSE `EQUITY_L.csv` master, EQ/BE series, cached a day on the server)
once and falling back to the union of all watchlists if it is unavailable;
`aiTargetSymbols()` then applies `{cash}`/`{SYMBOL}` segments. History scans
fetch daily bars in batches from `GET /api/scan-bars?symbols=…&range=…` via
`aiPrefetchHistories()` (`AI_SCAN_BATCH = 30` symbols per request,
`AI_SCAN_BATCH_WORKERS = 4` concurrent requests, symbols deduped) and evaluate
each symbol as soon as its batch arrives (so only the matching symbols are
kept). The range is 1y, or 2y when a clause asks for a lookback over 180 bars
(`aiHistoryRange`). Each compact row `[t,o,h,l,c,v,del|null]` becomes the same
`{at, daily, weekly, price}` history entry `aiFetchHistory()` builds
(`aiScanRowToHist()`), cached for 15 minutes (`aiHistCache`, keyed by symbol +
range, `AI_HIST_MAX = 3600`), weekly bars are grouped from the daily ones
(`aiWeeklyFromDaily`), and indicators are computed locally on the
daily/weekly series (`aiAtomAt` → `aiSmaFn`, `aiRsi`, `aiMacd`,
`aiSupertrend`, `aiMaxMin`, `aiAtr`). `aiCtx()` patches the last daily/weekly
close with `hist.price` (the row's `p`, the latest traded price returned with
the history) before falling back to the live watchlist quote, so scan results
never depend on whether a quote poll has finished. Progress is shown in the
status line ("Scanning daily history… 240/2630 · 47 matches"), matches stream
into the Matches column while the rest of the universe loads (`aiPaintRows()`,
throttled ~350 ms), the final status paints with "Done in N s", **Stop**
cancels the scan (`aiScanSeq`), and typing a new condition cancels it too. If
a `/api/scan-bars` batch fails, that batch falls back to per-symbol
`aiFetchHistory()` (`/api/candles`). Symbols with no history are counted and
reported.

`renderAiResults()` / `runAiScan()` fill the status line and list each match
as a `.ai-match` row with its price and day change — from the live watchlist
quote when available, otherwise from the daily history the scan already
fetched (`histQuotes`), so universe matches don't show "—". Clicking a row opens that
stock in the embedded screener chart (`#ai-chart-canvas`, a second
`AM.FastChart` fed by `/api/candles`) instead of touching the main layout, and
the filtered list stays on the right. The screener chart has near-parity with
the home chart: a pseudo-pane (`aiPane`, `isScreener`) is run through the same
`recomputePane()` pipeline, so it shares all 18 timeframes, chart types,
built-in indicator toggles (chips in the chart toolbar), grid/last-line
toggles, and drawings — drawing callbacks go through `applyDrawings()` into
the shared per-symbol store, and `showDrawingEditor()` reparents the editor
popup into the modal for screener drawings. The main `loop()` also draws
`aiChart` when it is dirty while the workspace is open; `setData()` only marks
the chart dirty, so without that step the canvas stayed blank.
The workspace is a three-column grid (conditions · chart · matches) on wide
screens, a two-row grid under 1150px, and a single stacked column on phones. Lines that do not parse are reported as
"Unrecognized"; custom Chartink formulas (`^…^`) cannot be evaluated, so
that comparison is false and the formula is listed in the status note
("Skipped: …") while the rest of the scan still runs. **Scan now** runs a scan; **Auto every 5
min** repeats it every five minutes while the market is open in IST.

**Tabs, Extra Options, and the Breakout Scanner.** The side panel carries
three tabs (`data-ai-tab` → `#ai-tab-screener|breakout|extra`, `setAiTab()`).
**Breakout Scanner** (`scanBreakout()`, a port of a supplied Python
`scan_stock` extended with patterns and weekly confirmation) fetches 2 years
of daily bars for the whole universe in one batched pass
(`aiPrefetchHistories(syms, '2y', …, onEntry, onProgress)` → `/api/scan-bars`,
30 symbols per request × 4 concurrent, ~495 bars per symbol — enough for the
260-bar minimum, SMA200, the 52-week high and 20+ weeks of weekly
confirmation). Matches stream into the Matches column while scanning
(`boPaint()`, throttled ~450 ms; the status line shows `done/total` and
elapsed "Done in N s"), and it scores each stock out of 100 — SMA20>50>200 alignment 12,
Supertrend(10,3) bullish 8, close above the exact previous completed IST
week high 10 (`boPrevHighs()` groups bars by IST ISO week/month and excludes
the still-running period only when its key is today's), monthly-high breakout
10, 52-week breakout 12, relative volume ≥1.5× the prior 20d mean 10 plus
delivery confirmation 5 (last `del` % ≥ 50 and delivery-quantity ratio ≥1.3,
from the NSE bars), RSI momentum 8, ADX>25 with +DI>−DI 8 (Python-style:
EWM-smoothed DM over rolling ATR), OBV above its 20d mean 5, and a confirmed
bullish pattern 12. Patterns (`boAllPatterns`: Cup & Handle, Double Bottom,
Double Top, Ascending/Descending Triangle, Flag & Pole) are swing-point
heuristics anchored to a pivot level; only confirmed bullish patterns score.
Weekly confirmation (`boWeeklyConfirm`) requires weekly close > SMA20 with
bullish weekly Supertrend; results at score ≥ the chosen minimum (default
75) with the pattern filter applied paint into the Matches column as
two-line `.bo-row` rows (score chip, pattern + pivot, RSI/ADX/rel-vol/delivery,
entry/SL/T1/T2 with SL = close − 1.5×ATR), and qualifying rows also create
price alerts at entry (`type:'price'`, deduped within 2%). Symbols under 260
daily bars are skipped, matching the Python guard. **Extra Options** mirrors
the home top-bar features inside the workspace (News for the screener-chart
symbol, Portfolio, Calendar, Alerts, Replay, Pine Editor) plus the active
alerts for `#ai-alerts-sym`; the TradingView/My chart engine toggle, live
source badge, and pane-gap slider were removed from both the home top bar and
Extra Options (canvas chart only, fixed 4 px pane gap). The home top bar puts
the same six features behind one **⋮ Menu** button (see below), alongside the
**10Y** button and **⌕** full-screen stock search.

**Server batch loader (`/api/scan-bars`).**
`GET /api/scan-bars?symbols=A,B,C&range=1y|2y|5y` returns real daily bars for
up to `SCAN_MAX_SYMS = 80` validated symbols (`/^[A-Z0-9&_.-]{1,32}$/`) per
request: `{range, count, results: {SYM: {c, p, pc, src}}, errors: {SYM: msg}}`,
where `c` is `[t,o,h,l,c,v,del|null]` rounded to 2 dp (timestamps in ms, `del`
only on NSE-official fallback rows), `p` is the provider's latest traded price
(`meta.regularMarketPrice`) and `pc` the previous daily close
(`candles[length-2].c`). Each symbol is fetched with
`yahooCandlesAny(yahooTicker(sym), '1d', range)` (query1 → query2 failover)
through a global semaphore of `SCAN_CONC = 16` requests and cached in memory
for 15 minutes (`SCAN_TTL_MS`, failures 2 min, `scanMem` up to 8,000 entries,
in-flight requests deduped). If Yahoo fails for a symbol, `scanDiskFallback()`
serves it from the existing official NSE disk cache
(`cache/jugaad/stk-*.json`) when that file covers the window. This is what
makes a 2,630-symbol scan take seconds instead of spawning one ~15 s
`jugaad-data` Python process per uncached symbol; NSE's site/jugaad path is
never called for bulk scans. Measured: 30-symbol 2y batch ~0.4 s cold /
~36 ms warm; full 2,630-symbol 2y universe 20.6 s cold over 88 batches with 0
failures and 0.8 s warm on the server. In the browser, a warm-cache Breakout
scan finishes in ~3–9 s, a cold one in ~7–22 s; an AI Screener history scan
~5–24 s cold and ~0.3–0.9 s warm.

**Add scanned stocks to a watchlist.** Directly under the Matches heading sits
`#ai-wl-bar`: `#ai-wl-source` (`Matched (N)` / `Filtered (N)`), `#ai-wl-target`
(every `watchlist.listsInfo()` entry with its count plus `__new` "＋ New
watchlist…"), `#ai-wl-add`, and `#ai-wl-status`. `runAiScan()` fills `matched`
and `rejected` sets; `runBreakoutScan()` keeps qualifying rows in `results` and
every evaluated row that fails score/pattern/weekly in `filtered` (stocks under
260 bars stay in `skipped`, and failed loads / `evalFailed` are not
classified). `boPaint(results, total, note, filtered, complete)` and
`aiPaint(result, total, note, histQuotes, filtered)` publish symbol lists via
`aiSetResults(matched, filtered, complete)`, which calls `aiWlRefresh()`.
Streaming repaints pass `complete = false`, so the Filtered option stays
disabled (`Filtered (…)`) until the scan finishes. `aiWlRefresh()` rebuilds the
target `<select>` only when asked (`aiWlRefresh(true)` on `openAiScan()`,
`setAiTab()`, and after adding) so streaming progress cannot reset an open
dropdown; `#ai-wl-source` sizes to its text (≤48%) and `#ai-wl-target` takes
the rest, with full text mirrored into `title` tooltips. Saved screeners
persist `filtered` beside `matches` in `am-fast-screeners-v1`
(`clearAiMatchesForActive()` drops both; `storeAiMatchesForActive()` and
`aiLastResults` keep both), and cached loads (`aiPaintCachedMatches()`,
`applySavedScreener()`) restore it for the bar. `aiAddResultsToWatchlist()`
handles a new-list target itself: it prompts with a dated default (`Breakout
DD Mon` / `Screener DD Mon`), checks the 20-list limit, reuses an existing
case-insensitive name or calls `watchlist.createList()`, then adds through
`watchlist.addToList(id, symbols)` — a `Watchlist` method that appends to the
target list without changing `activeId` unless the target is the active list,
dedupes against the target, stops at the 1,000-symbol hard cap, and returns
`{list, added, existing, skipped, capped, invalid}`. The handler then refreshes
`refreshWlSelect()`, `pollQuotes()`, `paintWlDetail()` and the bar, and prints
the exact counts (added / already there / skipped at cap) in `#ai-wl-status`
and a toast; existing-list targets keep the currently active sidebar list
untouched. The bar is styled for light and dark themes
(`body.ui-dark .ai-wl-*`).

**Top-bar Menu and full-page features.** `#extra-menu-btn` (first control in
`#tb-strip` after the mobile Watchlist drawer button) toggles `#extra-menu`
(`.topbar-menu.extra-menu`, `role="menu"`): News, Portfolio, Calendar, Alerts,
Replay, Pine Editor (`[data-action]`). `placeExtraMenu()` positions the menu
`position: fixed` from the button rect and clamps it inside the viewport
(left ≥ 8 px; flips above the button when it would overflow the bottom), so
the mobile strip's horizontal scroll cannot clip it; outside `pointerdown`,
`Escape`, `resize`, and choosing an item close it. Every option opens a
full-screen page (`.feature-page { position: fixed; inset: 0; z-index: 300;
width: 100vw; height: 100dvh; display: flex; flex-direction: column }`) via
`openFeaturePage(action)`:

- `news` / `portfolio` / `calendar` call `openNews()` / `openPortfolio()` /
  `openCalendar()`; their existing modals (`#news-modal`, `#pf-modal`,
  `#cal-modal`) carry the `feature-page` class and sit at z-index 210 (so they
  also open above the AI Screener from Extra Options). The card becomes a
  full-viewport flex column with a fixed header/toolbar and a scrollable body
  whose content is centered up to 1100 px.
- `alerts` (`openAlertsPage()` / `#alerts-page`, z-index 300) moves the real
  `#alerts-section` into `#alerts-page-body` (a comment placeholder stays in
  Settings and the section is moved back on close), so the same DOM, listeners,
  add form, list, and History tabs are used; the subtitle names the active
  symbol and `renderAlerts()` refreshes it.
- `replay` (`openReplayPage()` / `#replay-page`, z-index 300) shows the active
  pane symbol + timeframe, loaded bar count, a start-bar slider (min 10 or bar
  count), playback speed (0.5×–8×), and Start / Exit replay. Start calls
  `enterReplay(idx)` with the chosen bar and speed (syncing `#replay-speed`),
  closes the page and starts replay on the active chart; Exit calls
  `leaveReplay()` and reports that the full chart is restored. While replay is
  active the menu button shows a red dot (`body.replaying #extra-menu-btn::after`).
- `pine` (`openPinePage()` / `#pine-panel.feature-page.pine-page`, z-index 300)
  turns the existing Pine Editor panel into a full page (templates, saved
  script chips, Run); `#pine-close` or `Escape` closes it.

Dark-mode rules (`body.ui-dark #extra-menu-btn`, `.extra-menu`,
`.feature-page`, `.modal.feature-page`) keep the button, menu, and pages
readable in dark themes. On phones `.feature-page-head` keeps the title and
close button on one line (`.feature-page-heading { flex: 1 1 auto }`, close
button `flex: none`) except the Pine header, which wraps.

Named screeners can be saved under **My screeners** (`am-fast-screeners-v1`:
name → `{conds, universe, auto, savedAt, matches, matchQuotes, matchTotal,
scannedAt}`); clicking one reloads its conditions/universe/auto state, shows its
cached matches (rows show the count) and × deletes it; re-saving the same name
updates it. Matches are cached per screener: \`clearAiMatchesForActive()\` drops
the active screener's cache when its next scan starts, and
\`storeAiMatchesForActive()\` replaces it when the scan finishes (a scan
remembered in \`aiLastResults\` is attached even if you save right after
scanning). Loading a screener never mixes another screener's stocks because the
cache lives inside that screener's record. The last-used conditions, universe
and active screener are also kept in `am-fast-screener-state-v1` and restored
on load.

### 13.3 AI Chat (small local model)

The **💬 AI Chat** buttons (home topbar and inside the screener) open one
shared drawer (`#ai-chat`). **Load local model** dynamically imports WebLLM
from jsDelivr and creates an engine in the browser (WebGPU) for Qwen2.5 0.5B
(default) or TinyLlama 1.1B; the download happens once and is cached by the
browser. Chat context (`chatContextData()`) follows the chart in front: the
screener chart (symbol, timeframe, screener conditions) while the workspace is
open, otherwise the active home pane, plus live price/day-change and the last
RSI/EMA/MACD values from the computed series. Replies stream token-by-token
with a 60-second deadline (`chatModelAnswer`): on timeout generation is
interrupted, any partial text is kept, and the answer falls back to the rules
instead of hanging on "…" forever. If no engine is loaded (or it
errors), `chatRuleAnswer()` answers from that same live data with built-in
rules and says so in the status line.

## 14. Other persisted data

MarketViewer uses browser localStorage for:

| Key | Contents |
|---|---|
| `am-fast-drawings-v1` | Drawings grouped by symbol (mirror of the server drawing store) |
| `am-fast-candle-source-v1` | Selected chart candle source: `auto`, `yahoo`, `nse`, or `dhan` |
| `am-fast-alerts-v1` | Active price alerts |
| `am-fast-alert-history-v1` | Triggered alert history |
| `am-fast-splits-v1` | Multi-pane row/column split weights |
| `am-fast-chartsize-v1` | Chart theme, interface theme, accent, custom chart colors, scale, pane sizes, stock-info height, axis width, gaps, and indicator preferences |
| `am-fast-pine-v1` | Saved Pine scripts |
| `am-fast-layouts-v1` | Named layouts |
| `am-fast-drawbar-v1` | Floating draw toolbar position and tool list |
| `am-fast-popup-pos-v1` | Last closed positions of movable chart popups |
| `am-fast-templates-v1` | Custom chart templates |
| `am-fast-watchlist-v1` | Legacy single watchlist |
| `am-fast-watchlists-v2` | Multiple watchlists |
| `am-fast-wl-sync-v1` | Google Sheets sync config, cached name -> symbol map, last sync state |

These are browser-profile-local. They are not sent to the server — with one
exception: drawings now have a permanent server-side store.

**Permanent drawing store (`drawings-store.json`).** `server.mjs` keeps a
dictionary keyed by stock symbol — `{ RELIANCE: [drawings…], INFY: […], … }`
in `drawings-store.json` (runtime-created, gitignored user data), loaded at
startup and rewritten on every change. `GET /api/drawings` returns the
per-symbol dictionary; `PUT /api/drawings {symbol, drawings}` replaces one
symbol's entry (an empty array deletes the key, so drawings persist until
explicitly deleted), and `DELETE /api/drawings?symbol=X` removes it. Incoming
drawings are sanitized server-side to
the fields `chart.js` uses (`kind`, anchors `a`/`b`/`c` as finite `{t, p}`,
`points`, `text`, `color`, `pointColor`, `width`, `opacity`, `locked`);
symbols must match `^[A-Z0-9&^._-]{1,24}$` and bodies are capped at 2 MB.
On the client, `saveDrawings()` writes `localStorage` first (offline cache) and
then debounces a per-symbol `PUT` to the server. At startup async hydration
preserves an existing local symbol entry when both copies exist, so a new
drawing or intentional clear cannot be overwritten by an older server response;
local-only symbols are migrated up, and every pane is refreshed via
`loadDrawingsForPane()`. If the server is unreachable the localStorage copy
simply stays in charge.

**Deleting a selected drawing.** Clicking a drawing with the select tool
records it two ways: `chart._selDraw` (home and screener charts) and the
open drawing editor (`editedDrawing`). The document `keydown` handler
treats **Delete** and **Backspace** (no field focused, no modifiers) as
"delete the selection": the editor's drawing if the editor is open and the
drawing is still on its pane (`deleteEditedDrawing()` → `applyDrawings()`,
so it is one undo step), otherwise `chart.deleteSelectedDrawing()` on the
chart in front (screener chart when the workspace is open, else the active
home pane). Clicking empty space with the select tool clears `_selDraw`;
Escape closes the editor but keeps the selection, so Backspace still works
afterwards. `setDrawings()` clears the selection because programmatically
replaced arrays may be clones with different identities.

## 14.1 Data export

The Export panel builds downloads entirely in the browser:

- `buildChartExport(format)` uses the active pane's effective candles (so a
  replay view exports only the bars visible in replay), reads `state.lastSeries`
  for indicator values, and emits either CSV (`time_utc`, `time_local`, OHLCV,
  and one column per available indicator series) or a JSON document with
  metadata, candles, and aligned series. Non-finite warm-up values become empty
  CSV cells and `null` in JSON.
- `buildWatchlistExport(format)` exports every symbol in the active watchlist
  with the latest real quote values from `watchlist.prices`; missing quotes stay
  empty/`null`.
- `buildPortfolioExport(kind)` uses `pfCompute()` and the paper trade log to
  produce Holdings CSV, Trades CSV, or a combined JSON document.
- CSV text cells are quoted when needed and text starting with `=`, `+`, `-`,
  `@`, tab, or carriage return is prefixed with `'` to prevent spreadsheet
  formula injection.
- `exportData(kind, format)` triggers a local Blob download and shows a toast.

## 15. Pine execution

`pine.js` dynamically imports:

```text
vendor/pinets.min.browser.es.js
```

Before execution, MarketViewer converts each candle into PineTS input:

```js
{
  open,
  high,
  low,
  close,
  volume,
  openTime
}
```

PineTS returns plots. MarketViewer aligns plot timestamps back to candle
indices, preserves plot colors/styles where available, and sends the result
to either the price pane or a sub-pane based on `overlay`.

Scripts execute in the browser. Candle data is not uploaded to a Pine server.

## 16. TradingView embed

When the TradingView engine is selected, the app hides the local canvas and
loads TradingView's official widget script on demand. The widget is an
independent renderer with independent data and studies.

The local engine's drawings, indicators, replay state, and Pine plots are not
automatically transferred into the widget. Switching back restores the local
canvas engine.

## 17. Server implementation

`server.mjs` uses only Node built-ins:

- `node:http` for the server
- `node:fs` for static files
- `node:path` for safe path resolution
- native `fetch` for providers
- `AbortController` for timeouts

It loads `.env` manually and does not require `dotenv`. Static file paths are
normalized and checked so requests cannot escape the project root.

The ISM adapter in `indian-stock-api/` can run independently. The main server
probes `http://127.0.0.1:8787` and prefers it when available; otherwise it
uses its built-in compatible implementation.

## 18. Extending MarketViewer

### Add or change a built-in indicator

1. Add the calculation to `indicators.js`.
2. Add its enabled key to the indicator controls in `index.html`.
3. Add its series handling to `app.js`.
4. Add its rendering logic to `chart.js`.
5. Add settings fields if it needs preferences.

### Add a provider

1. Add provider detection in `/api/provider`.
2. Add candle handling in `realCandles`.
3. Add quote handling in `handleQuotes`.
4. Return a clear `source` label.
5. Preserve the real-data-only failure path.

### Change defaults

Edit `config.js`. It is the first file to check for symbols, timeframes,
polling, cache, candle limits, names, and indicator defaults.

### Change the visual system

- `style.css` controls DOM layout and controls. Accent colors are driven by the
  `--accent*` custom properties on `:root`; dark interface chrome is applied by
  the `body.ui-dark` class using the `--ui-*` custom properties.
- `chart.js` controls canvas geometry, scales, and drawing appearance. To add
  or change a chart theme, edit `CHART_THEMES` and `resolveChartTheme` at the
  top of the file; the settings panel builds its swatches from
  `AM.chartThemes`.
- `config.js` controls performance-related defaults.

## 19. Validation

Run JavaScript syntax checks from `MarketViewer`:

```bash
node --check app.js
node --check chart.js
node --check indicators.js
node --check data.js
node --check watchlist.js
node --check server.mjs
```

Then open the app and check:

- Settings → Market data source shows the selected real provider, delay, and
  coverage details.
- Candles and quotes are not replaced with demo values.
- Browser console has no errors.
- `http://localhost:5173/api/provider` returns JSON.
- `MARKETVIEWER.panes()` returns the active panes.

## 19.1 Responsive layout

`style.css` contains the mobile rules under
`@media (max-width: 820px), (max-height: 500px)`; `app.js` mirrors the same
query with `matchMedia` (`isMobileLayout()`).

- The topbar action buttons live in `#tb-strip`. On desktop the strip is
  `display: contents`, so its children behave like direct topbar items. On
  mobile it becomes a single horizontally scrollable row.
- The **⋮ Menu** button (`#extra-menu-btn`) is the first item in `#tb-strip`
  on mobile (before the rest of the action strip), so the six feature pages
  are reachable without horizontal scrolling; `placeExtraMenu()` positions its
  menu `position: fixed` clamped to the viewport, and full-page `.feature-page`
  areas cover `100dvh` with `.feature-page-head` keeping the title and close
  button on one row (Pine wraps).
- The watchlist drawer is a body class (`wl-open`) plus a backdrop; the
  `#wl-drawer-btn`/`#wl-drawer-close` buttons toggle it via `setWlDrawer()`. A
  `MutationObserver` closes the drawer whenever a topbar panel opens.
- Dropdown panels switch to fixed bottom sheets with their own scrolling, and
  a document-level `pointerdown` handler closes them when a tap lands outside
  the topbar; the full-screen `#search-popup` is excluded and closes via its ×
  button, `Escape`, or picking a stock
- Modals are full-screen on phones (`max-width: 560px`), wide tables scroll
  inside `.pf-table-wrap`, and inputs are forced to 16 px to stop iOS zoom.
- The chart keeps its pointer-event handling (pan, pinch, axis drags); the
  layout only changes around it.
- The stock-information resizer stays available in the mobile drawer (16 px
  tall, `touch-action: none`) and the detail box keeps its saved height
  (`--side-detail-h`), so the stock data below the watchlist can be resized on
  phones too; the same limit is exposed by the Settings slider.
- The AI Screener workspace is always full-screen: two columns above 820 px,
  one stacked column below. On phones (≤820 px wide or ≤500 px tall) the three
  bands are sized `minmax(0, 32dvh) / minmax(120px, 1fr) / minmax(120px, 30dvh)`
  with `.ai-scan-side` scrolling inside its band (`overflow-y: auto`) instead of
  painting over the chart; the add-to-watchlist bar sits above the scrolling
  matches list and keeps its selects usable at 16 px font

## 20. Honest limitations

MarketViewer is a chart viewer, not a broker terminal. It does not place
orders, manage positions, or guarantee exchange-grade real-time data.

Provider availability, throttling, authentication, market hours, and exchange
licensing determine freshness. The application deliberately shows a failure
instead of masking missing data with a generated value.
