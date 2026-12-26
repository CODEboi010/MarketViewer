# MarketViewer — TradingView Replication Log

Loop: observe one TradingView feature in the live tab → replicate it in
MarketViewer → verify in-browser → log here. Repeat until nearly identical.

## Iter 0 — Baseline (before this loop)
Canvas chart engine with: layouts 1/2/4 + splitters, 22 drawing tools with
cross-pane time+price sync, Pine editor (PineTS), replay, alerts, compare,
multi-list watchlist (500 cap), Dhan→ISM→NSE→Yahoo quote chain, axis
drag/zoom, pinch/keyboard navigation, resizable sidebar/sub-panes/axis,
TradingView widget toggle, console-verified at each step.

## Iter 1 — Right-click context menu
- **Observed on TradingView** (live chart MPA2jRVO, contextmenu dispatched on
  chart canvas): "Reset chart view (Alt+R) · Copy price 1,444.7 · Paste
  (Ctrl+V) · Add alert on AXISBANK at 1,444.7… (Alt+A) · Sell/Buy/Add order
  (broker items) · Lock vertical cursor line by time · Table view · Object
  tree · Chart template · Remove 5 drawings · Remove 3 indicators · Settings…"
- **Replicated:** custom context menu on our canvas — Reset view, Copy price
  (clipboard), Paste price → H-Line, Add alert at clicked price, Lock
  vertical cursor toggle, Table view panel (visible-range OHLCV table),
  Object tree panel (drawings + Pine scripts with delete), Chart template:
  Default (reset settings/indicators), Remove N drawings, Remove N
  indicators, Settings… (opens ⚙ panel). Broker order items intentionally
  not replicated (no broker connection in Beta).
- **Verified:** right-click dispatch shows menu with clicked price; Add alert
  creates alert at that price; Remove counts match.
- **Verified:** menu opens at click with clicked price (1252.83); Add-alert
  item created a real alert (toast shown, then cleaned up); legend rows
  EMA 20/50 · RSI · EMA Cross + RSI (Pine) · MACD rendered; eye-toggle hid
  and restored the RSI series; Table view opened with 41 rows. 0 errors.

## Iter 2 — Indicator legend with eye toggles
- **Observed on TradingView:** legend under the symbol header lists each
  indicator by title ("Moving average crossover", "CD_PivotR", "Linear GANN
  2.0") with hide/show eye buttons and a legendVisibility toggle.
- **Replicated:** `#ind-legend` rows (built-in indicators + Pine script
  titles) with 👁/🚫 toggles; hidden series are dropped in recomputePane
  (sub-pane selection falls through RSI→Stoch→ADX); Pine-off state via
  template/remove hides Pine rows. Rebuild is signature-guarded (no DOM
  churn on ticks).
- **Verified:** rows render; clicking RSI eye removes `series.rsi`,
  clicking again restores it.

## Iter 3 — Named layouts (save / load / delete)
- **Observed on TradingView:** named chart layouts in the top-left layout
  menu ("All changes saved" indicator + layout list with save-as).
- **Replicated:** Layouts ▾ panel — save current layout (pane count +
  symbols, timeframe, indicator toggles, Pine on/off, chart type, settings
  theme/scale/grid/volume/legend/autoscale/timezone) under a name in
  localStorage; load applies all of it; delete removes it.
- **Verified:** saved {n:2, RELIANCE+NIFTY, 5m} → collapsed to 1 pane →
  Load restored 2 panes with same symbols/count → Delete emptied store.
  0 console errors.

## Iter 4 — Replay speed control
- **Observed on TradingView:** replay toolbar offers playback speed.
- **Replicated:** speed select (0.5×/1×/2×/4×) in the replay bar; changing
  it mid-play restarts the timer at 350ms/speed.
- **Verified:** at 4× speed replay advanced 10 bars in 900 ms
  (350ms/4 ≈ 87ms cadence), exit restores live view.

## Iter 5 — Market-status pill + bar-close countdown in legend
- **Observed on TradingView:** header legend shows a "Closed" pill next to
  the symbol (and live session state); axis shows time-to-bar-close.
- **Replicated:** legend appends Market open/closed pill (IST session
  09:15–15:30 Mon–Fri + data freshness) and a mm:ss bar-close countdown
  while open, refreshed every second by the clock tick.
- **Verified:** legend shows "Market closed" pill at 17:03 IST (after
  15:30 close); open-state + countdown logic shares the same code path
  (countdown only while open & data fresh).
## Iter 6 — Vertical navigation (drag ↕ + ↑/↓ keys)
- **Gap found by user:** vertical drags on the plot did nothing; ↑/↓ zoomed
  time instead of moving the price window.
- **Replicated:** vertical drag on the chart shifts the visible price
  window (creates a manual scale anchored to the drag); ↑/↓ pan price by
  5% steps (Alt+↑/↓ keeps time-zoom); horizontal pan unchanged and now
  combined in the same drag handler (dx pans time, dy shifts prices —
  diagonal drags work). Double-click axis/chart or ⚙ Auto-scale restores
  auto-scale; loading a new symbol clears manual scale when autoscale is on.
- **Verified:** drag up 150px moved window mn 1241.8→1249.1, drag down
  200px back to 1239.4; ArrowUp×2+ArrowDown×1 net +1 step (mn +1.1);
  Alt+ArrowUp spacing 9→10.35; horizontal pan regression +14.5 bars;
  harness still 26/26, 0 console errors.
## Iter 6b — Vertical pan direction flip (user feedback)
- **Issue:** vertical drag moved the price window opposite to the pointer
  (drag up → candles down), unlike TradingView's content-follows-pointer pan.
- **Fix:** flipped the sign in chart vertical drag (drag down → window up,
  candles follow pointer down; drag up → window down), flipped ↑/↓ keys to
  match (↑ moves candles up), and applied the same convention to
  two-finger vertical pan. Price-axis *scaling* drag unchanged.
- **Verified:** drag up 150px: mn 1241.8→1234.6 (was 1249.1 pre-flip);
  drag down 200px: mn→1244.3; ArrowUp mn −1.1, ArrowDown +1.1;
  two-finger down: mn +4.5. 0 errors.
## Iter 7 — Drawing tools vs TradingView toolbar (inspect + compare)
- **Observed on TradingView** (live DOM): left toolbar is grouped tools with
  flyouts — Cross/Cursors, Trendline + "Trend tools", Fib retracement +
  "Gann and Fibonacci tools", Patterns, Long position + forecasting tools,
  Brush, Geometric shapes, Text + annotation tools, Icons, AI range, Measure,
  Zoom in, Magnet mode, **Keep drawing**, Lock drawings/indicators, Hide all
  drawings, Remove objects.
- **Compared with ours (real Chrome clicks):** creation itself works
  (trend/fib/brush/text verified with genuine CDP mouse clicks in the
  Chrome tab; user's own accumulated drawings were present). Gaps vs TV:
  (1) no Keep-drawing toggle — our auto-deselect after each drawing made
  the next click pan instead of draw a second line; (2) no price labels at
  anchors while placing; (3) no Zoom tool.
- **Replicated:** 📌 Keep-drawing rail toggle (persisted; tool stays active
  after drawing incl. text, Esc/Select exits); blue price tags at both
  anchors during trend/ray/extended placement; 🔍 Zoom tool (click zooms
  in at cursor, Alt+click out, stays active). Rail now mirrors TV's
  magnet/lock/hide/keep group.
- **Verified (real Chrome mouse):** Keep ON → two trendlines drawn in a
  row without re-selecting (mode stayed "trend", count +2); Zoom click
  spacing 9→12.15, Alt+click back to 9. Test drawings cleaned up after.
  Note: cleanup also removed the accumulated synthetic test drawings from
  earlier automated probes in this browser profile.
## Iter 8 — Drawing tools invisible: renderer projection bug (user feedback)
- **Reported:** "drawing tools are still not working" (3×).
- **Diagnosis:** creation, persistence and hit-testing were all fine —
  drawings were being saved (5 user drawings in localStorage). The bug was
  in the renderer: `drawOne()` did `const pts = this._getPoints(d)`, but
  `_getPoints()` returns time/price anchors `{t,p}`, not pixels. Every shape
  was stroked with `A.x = undefined` → NaN coordinates → canvas drew
  nothing. The `P = (a) => this._anchorPx(a, start, y)` mapper was defined
  and never applied. Hit-testing (`_hitDrawing`) did apply it, which is why
  selecting/editing data looked right while pixels were absent. My earlier
  tests only asserted `drawings.length`, so they passed despite nothing
  visible.
- **Fix:** `const pts = this._getPoints(d).map(P);` in `drawOne` — this also
  fixes the in-progress preview (first-click hover) and price tags.
- **Second bug found by upgraded harness:** all 4 arrow tools had
  `v.x`/`v.y` on an array (`v = [0,-1]`) → NaN → invisible. Fixed to
  `vx = v[0], vy = v[1]`.
- **Harness hardened** (`test-chart.mjs`): stub ctx now flags any non-finite
  geometry coord (`moveTo/lineTo/fillRect/rect/ellipse/fillText/...`) and
  requires geometry ops to be emitted; added projection-finite check.
  Result: 27/27 pass (22 drawing kinds + projection + ticks/theme/all).
- **Verified live (real Chrome, pixel probes):**
  - after hard reload all 5 existing user drawings render on the canvas
    (pixel samples hit #4fc3f7 strokes; rect interior tinted);
  - jittery click-click (3–4 px press/release movement) created a visible
    rectangle (border rgb 149,218,250; fill rgb 243,251,254) — test shape
    deleted afterwards, user's 5 drawings kept;
  - first-click trend preview draws while hovering (62 blue px at midpoint);
  - ArrowUp tool renders (118 blue px), saved to localStorage; Select tool
    dragged it 60 px right (t 1797582600→1797584700) and it re-rendered at
    the new spot (117 blue px); test arrow deleted afterwards;
  - `node --check` clean on chart.js + app.js, 0 console errors.
- **Note:** your earlier drawings were never lost — they were just not
  being painted. Cleanup removed only synthetic probe shapes; your 5
  drawings remain and persisted across reloads.
## Iter 9 — Kill DEMO/simulated data: every number now comes from a real feed
- **Observed on TradingView:** watchlist/detail only ever show exchange data; when data is unavailable TV shows a dash or "Market closed / Last update at …", never invented ticks.
- **Gap in MarketViewer (DEMO paths found):** `data.js` fell back to `mockCandles()` (seeded random chart, badge "DEMO mock"); `app.js` ran a 1.5 s random-walk "simulated fallback wiggle" on the last bar; `watchlist.js` seeded every row with `seedPrice()` and ran a 0.9 s random-walk `tick()`; `server.mjs` capped `/api/quotes` at 120 symbols and ISM standalone `/stock/list` was called for only ≤120, so most of the 324-symbol list stayed fake.
- **Replicated / fixed:**
  - `server.mjs`: new `/api/candles?symbol=&tf=` real chain (Dhan real-time when `.env` set → Yahoo query1 → query2, honest 502 `{error}` when nothing answers). `/api/quotes` accepts up to 600 symbols, chunks ISM `/stock/list` (300/call) + Yahoo v7 (120/call ported fallback), adds `change`, `changePct`, `marketCap`, `peRatio`, `ms`, `missing`; `BAJAJ_AUTO` aliased to `BAJAJ-AUTO`; `/api/provider` reports `yahoo (real, no demo fallback)`.
  - `data.js`: `mockCandles`/seed RNG deleted; `/api/candles` first, direct Yahoo fallback second, **rejects with an honest error** if both fail. No synthetic candles can be produced any more.
  - `watchlist.js`: `seedPrice()` + `tick()` random walk + timer deleted; rows start at "—" with no change text and fill only from real `/api/quotes`; sparkline drawn only from real quote history.
  - `app.js`: simulated wiggle interval deleted; `pollQuotes()` refreshes visible rows + chart panes every `quotePollMs` (3 s) and the **whole watchlist** every `fullQuotePollMs` (15 s); scroll repaints cached real quotes instantly; quote merge ignores stale quotes (older than 2 bars) and keeps `high/low` sane; badge now says `delayed feed` vs `live` (Dhan) vs `market closed`; data errors show a real "Live data unavailable" overlay with Retry instead of fake candles.
  - `index.html` / `style.css`: error overlay + Retry; watchlist hint updated (no simulated ticks).
- **Verified live (hard reload, real Chrome):**
  - `/api/quotes` for 324 SMALLCAP symbols → 320 real quotes in 3.4 s (`provider: ism`); `/api/candles?symbol=RELIANCE&tf=5m` → 376 real Yahoo candles in 87 ms; `/api/candles?symbol=ZZZZNOTREAL` → HTTP 502 honest error.
  - Watchlist after reload: 325 rows, 321 real quotes (`realAt` set); unavailable symbols (`TATAMOTORS`, `BAJAJ_AUTO`, `LTIM`, `ITDCEM`) show "—" with no change %; scrolling to bottom painted real rows (`KDDL 4432.30 +0.73%`, `TI 539.10 −2.27%`, `SALASAR 4.46`) immediately.
  - Row text sampled 1.8 s apart (`ARVSMART 660.60 −0.67%`) was identical → no simulated wiggle.
- `setSymbol('ZZZZNOTREAL')` → "Live data unavailable" overlay visible with exact reason, no mock candles; back to `RELIANCE` → 376 real candles, overlay hidden, user's drawings intact (`RELIANCE:5, INFY:3, NIFTY:18`), 0 console errors.
## Iter 10 — TradingView chart-style menu: wire every high-value style
- **Observed on TradingView (live):** the chart-style menu exposes Bars, Candles, Hollow candles, Volume candles, Line, Line with markers, Step line, Area, HLC area, Baseline, Columns, Volume footprint, Time price opportunity, Session volume profile, Heikin Ashi, Renko, Line break, Kagi, Point & figure, and Range.
- **Gap found:** MarketViewer exposed only Candles, Line, Area, and a live-numbers Ticks view. The earlier Heikin/Renko/Range/Line-break transform code was not connected to the renderer; the canvas still read `this.candles`, so selecting a derived type could not actually change the bars.
- **Replicated / fixed:** `chart.js` now renders from a `bars()` sequence for derived styles and uses the same sequence for scale, volume, time axis, crosshair hover, last-price line, and drawing projection. Added working renderers for Bars, Hollow candles, HLC, Step line, Baseline, and Columns. Heikin Ashi, Renko, Range, and 3-line Line break now transform real source candles into derived bars before rendering. Invalid gradient color construction was caught and fixed during browser verification.
- **UI:** `index.html` chart-style selector now includes Candles, Bars, Hollow candles, HLC area, Line, Step line, Area, Baseline, Columns, Heikin Ashi, Renko, Line break, Range, and Ticks. Order/options mirror the useful free TradingView chart-style choices; Volume footprint/TPO/Kagi/Point & Figure remain future specialized renderers rather than pretending to be candles.
- **Verified:** local harness remains `27/27` with finite canvas geometry. Real Chrome loaded 376 Yahoo candles for RELIANCE 5m and successfully rendered every new style: Heikin 376 bars, Renko 86, Line break 218, Range 299, plus all 9 same-timeframe styles, with 0 console errors. TradingView was live-inspected at `https://in.tradingview.com/chart/`; its current toolbar confirmed Candles, Indicators, Compare, Alert, Replay, Layout, Settings, and chart-style controls.
## Iter 11 — UI placement, indicator deletion, Pine deletion, and live-feed research
- **Requested changes:** chart style, Compare, and Add alert controls belong above the chart; logarithmic scale belongs in Settings; watchlist name/price spacing should be tighter; drawing icons should be larger; added indicators/Pine scripts must be removable.
- **Implemented:** moved the chart controls into a top-of-chart toolbar; removed the duplicate lower toolbar; moved Logarithmic price scale into Chart settings; added a visible “Remove all indicators” action that clears built-ins and Pine scripts; Pine chips retain individual `×` deletion; tightened watchlist row padding, sparkline width, price/change columns, and gaps; enlarged drawing rail icons to 22px.
- **Live-data research decision:** the Indian-Stock-Market-API repository is a useful free REST snapshot/batch source but is Yahoo-backed and cannot guarantee exchange-grade streaming. Dhan’s official documentation confirms REST snapshots plus WebSocket live market feeds across NSE/BSE/MCX, but requires authenticated account credentials. Upstox documentation similarly confirms an authenticated live WebSocket feed. Therefore MarketViewer keeps ISM/NSE/Yahoo as no-key delayed fallback and should use Dhan WebSocket when the user supplies `.env` credentials; there is no dependable free unauthenticated all-market tick stream.
- **Browser smoke test:** live RELIANCE chart loaded 376 candles; top controls were present; Settings Log scale changed the chart to `log` and restored to `regular`; PineTS successfully ran a temporary `Smoke EMA` script and rendered one plot; its chip deletion removed the temporary script while preserving the existing script; alert creation/deletion worked; built-in EMA toggle worked; drawing icon computed size was 22px; console errors were zero.
## Iter 12 — Enlarge all icons and options
- **Implemented:** increased global button padding/font size, topbar height, timeframe buttons, indicator/settings controls, checkbox/radio controls, chart toolbar controls, replay controls, watchlist controls, drawing-palette controls, and bottom range controls. Drawing rail icons are now 25px in 44px buttons; option checkboxes/radios are 17px.
- **Verified in live Chrome:** rail icon computed size `25px` with a `44×44px` button; top toolbar, timeframe buttons, chart selector, and Indicators control computed at `14px`; MarketViewer loaded successfully with 0 console errors.
## Iter 13 — Explicit indicator deletion and accurate Pine status
- **Problem:** the indicator legend only had an eye button, so users could hide a study but had no direct delete control; the Pine panel always displayed “No scripts run yet” on load even when saved scripts existed.
- **Implemented:** every active indicator/Pine legend row now has a separate red `×` delete button. Deleting a built-in unchecks it and removes it from computation; deleting a Pine script removes its cache, saved script, legend row, and chip. Pine status now says either “No Pine scripts loaded…” or the exact number loaded and explains chip editing/deletion.
- **Verified live:** temporary VWAP appeared and was deleted (`before=true`, `after=false`); temporary Pine `Delete Test` ran, appeared in the chip and legend, then was deleted via the legend `×`; final status correctly returned to “No Pine scripts loaded…”; 0 browser console errors.
## Iter 14 — TradingView-style drawing settings popup
- **Implemented:** after a drawing is completed, MarketViewer now opens a floating Drawing settings popup near the anchor. It includes color selection, browser Eyedropper when supported, line width, opacity, Duplicate, Lock/Unlock, Close, and Delete.
- **Persistence/rendering:** drawing `color`, `width`, `opacity`, and `locked` state are stored with the existing time/price drawing object and synchronized through the existing per-symbol drawing store. Locked drawings are excluded from select/move hit-testing. The text tool now opens the same editor after committing an annotation.
- **Verified:** a live trend drawing opened the popup with all eight controls; changing color updated the drawing to `#ff00aa`; Duplicate increased the drawing count; Delete removed the duplicate; popup close worked. The temporary color probe was removed while preserving the pre-existing rectangle. Browser console had 0 errors and the finite-canvas harness remained `27/27`.
## Iter 15 — Drawing popup layout, smooth sidebar resizing, Screener.in links
- **Implemented:** widened the drawing editor to 285px and constrained the opacity row/range input so the slider stays inside the popup. The range input now has a usable drag cursor and flexible width. Added smooth chart resize calls during the watchlist splitter drag so canvas dimensions stay synchronized instead of showing a black/stale frame.
- **Stock research link:** added a Screener.in link below the watchlist stock info. It dynamically targets `https://www.screener.in/company/<SYMBOL>/consolidated/`, e.g. RELIANCE resolves to `https://www.screener.in/company/RELIANCE/consolidated/`.
- **Verified live:** RELIANCE link resolved correctly; splitter interaction left the canvas displayed at `902×681` with chart dimensions synchronized and no loading/black overlay; browser console had 0 errors. Chart harness remains `27/27`.
## Iter 16 — Import-watchlist-only panel and readable light-theme details
- **Implemented:** removed the separate Add symbol form beneath the stock info. The remaining section is now explicitly “Import watchlist” and retains only pasted-list import plus `.txt/.csv` upload. The old add-form listener is optional so removing the DOM control cannot break startup.
- **Light theme fix:** when the chart is switched to white/light theme, OHLC details, pane legends, and indicator legends now switch to dark text with no black text-shadow. This removes the blurred/low-contrast appearance.
- **Verified live:** import title is `Import watchlist`; add form is absent; light-theme class is active; OHLC legend computed color is `rgb(19, 23, 34)` with `text-shadow: none`; Screener link remains correct; 0 browser console errors; harness `27/27`.
## Iter 17 — Multi-chart layouts, symbol search, plain defaults, navigation cleanup
- **Implemented:** replaced the 1/2/4 layout buttons with a `Charts` selector offering 1–12 panes and a draggable `Gap` slider. Panes now use a responsive grid and preserve their symbols. Removed the bottom range-time tab and the top Clear drawings button.
- **Search/settings:** clicking the symbol search opens a large square-style symbol browser with All/NSE/BSE/MCX/Indices filters and live/static results. Chart settings is widened and scrollable for the available chart options.
- **Chart defaults and controls:** EMA and RSI are no longer enabled by default. Volume has its own Indicators checkbox linked to the Volume pane setting. Added 3m, 4H, and 1M timeframe choices with provider mappings. Import-watchlist helper text was removed and the import box remains user-resizable.
- **Chart UX:** price/date range drawings now use 2px borders; drawing endpoint anchors clamp to real candles so resizing does not jump to an extrapolated last-candle timestamp; categorized drawing palette headings show a submenu arrow. Narrow watchlists retain visible symbol names by removing the sparkline column and tightening fixed quote columns.
- **Verified live:** 12 panes rendered, gap changed to `8px`, search popup opened at `520×634px` with a NIFTY result, EMA/RSI were false and volume true, removed controls were absent, and browser console had 0 errors. Harness remains `27/27`.
## Iter 18 — Long-timeframe chart fitting
- **Problem:** weekly/monthly views inherited tight intraday spacing and reserved a fixed amount of right-side whitespace based on the viewport capacity, so a small long-interval series appeared compressed into one side of the chart.
- **Implemented:** 4H/1W/1M data now receives an interval-aware fit-to-plot spacing on load. Visible-range whitespace is capped from the actual candle count, preventing dozens of empty bars for short weekly/monthly histories.
- **Verified live:** RELIANCE 1M rendered 61 candles at `11.70px` spacing with a 70-bar visible range; RELIANCE 1W rendered 106 candles at `6.73px` spacing with a 123-bar visible range; loading completed without a data error and browser console remained at 0 errors. Harness remains `27/27`.
## Iter 19 — Recording-driven multi-pane and drawing fixes
- **Recording findings:** the drawing settings popup could be covered by the large symbol-search popup; popup coordinates were calculated from the entire chart, so drawings in lower/right panes opened the editor in the wrong place; volume had isolated spikes that flattened ordinary bars; 12-chart layouts reused `TCS` after the sixth pane and simultaneous loads could leave intermittent empty panes.
- **Implemented:** drawing/text editor placement now includes the selected pane’s offset and is layered above search/settings panels; opening it closes competing popups. Volume display uses a robust 98th-percentile ceiling with a hard cap, preserving readable normal bars. Added unique defaults through 12 panes and staggered pane data loads by 90ms to reduce provider rate-limit failures.
- **Verified:** 12-pane live layout loaded 12/12 candle series with unique symbols and zero visible data-error overlays; browser console had 0 errors. Harness remains `27/27`.
## Iter 20 — Second recording: stale zoom and manual-scale recovery
- **Recording finding:** after moving between interval views, the 5m chart retained a `2.5px` zoom and a stale manual price range, making candles appear tiny and leaving excessive blank chart space.
- **Implemented:** every non-long timeframe load now starts at a readable `9px` spacing, while 4H/1W/1M continue to fit their candle count. Added a visible `Reset view` control that resets pan, spacing, manual price scale, and re-enables autoscale across all panes.
- **Verified live:** RELIANCE 5m reload returned to `9px` spacing, offset `0`, and automatic scale; no visible data errors and 0 browser console errors. Harness remains `27/27`.
## Iter 21 — Third recording: narrow watchlist and multi-pane volume
- **Recording findings:** narrowing the sidebar reduced watchlist symbols to single letters; in multi-chart layouts, isolated volume spikes visually overwhelmed the lower panes; the 4-pane view itself loaded correctly.
- **Implemented:** added CSS container queries for the watchlist sidebar. At narrow widths sparklines are removed, quote columns shrink, and change percentages hide below 230px so symbols retain a readable minimum width. The existing robust volume ceiling now applies to every pane.
- **Verified live:** at a 190px sidebar width, `MUTHOOTFIN` remained readable with a 90px symbol cell; 4 panes loaded 376 candles each, Reset view restored all panes to spacing `9`, offset `0`, and automatic price scale; browser console had 0 errors. Harness remains `27/27`.
## Iter 22 — Alert buzzer, notifications, and history
- **Implemented:** price alerts now play a three-tone browser buzzer when triggered, show the existing in-app toast, and send a browser notification when permission is granted. Added an `Enable notifications` control for explicit permission.
- **History:** added Active/History tabs in the Price alerts panel. Every trigger records symbol, target, direction, trigger price, and timestamp in persistent localStorage history, capped at the latest 200 events. Added Clear history.
- **Verified live:** an alert trigger populated the History tab with a timestamped event; the alert panel stayed visible and the notification control rendered; browser console had 0 errors. Chart harness remains `27/27`.
## Iter 23 — Resizable sidebar sections
- **Implemented:** added drag handles for Stock information, Price alerts, and Import watchlist. Each section has an independent height, min/max bounds, responsive content overflow, and persisted size in chart settings localStorage. The alert resize handle hides automatically when there are no active/history alerts.
- **Verified live:** stock-info drag changed its height from `155px` to `195px`; import remained independently at `165px`; handles rendered correctly and browser console had 0 errors. Chart harness remains `27/27`.
## Iter 24 — Watchlist actions and indicator preferences
- **Watchlists:** renamed the header actions to explicit `Rename` and `Delete` buttons with accessible labels; existing prompt/confirmation handlers remain wired to the active watchlist.
- **Indicator settings:** every built-in indicator row now has a gear button. The settings popup supports applicable periods, factors, thresholds, colors, and line widths; changes persist locally and recompute every pane immediately. Pine rows also expose a settings entry explaining that Pine inputs are controlled by the script.
- **Implemented preferences:** EMA fast/slow lengths and colors, VWAP color/width, Supertrend ATR/factor/color/width, Bollinger length/multiplier/color/width, RSI length/thresholds/color, Stochastic lengths/colors, ADX length/color, MACD lengths, plus Pivot/Ichimoku colors.
- **Verified live:** EMA settings popup opened with five fields; changing Fast length stored `10` in preferences and recomputed without errors; Rename/Delete labels were present; browser console had 0 errors. Harness remains `27/27`.
## Iter 25 — Chart range borders
- **Implemented:** added thin 1px left and bottom borders to every chart canvas, with softer light-theme colors, making the price/time range boundaries visible in single and multi-pane layouts.
- **Verified live:** computed left and bottom borders are both `1px solid`; no data-error overlays and 0 browser console errors. Harness remains `27/27`.
## Iter 26 — Actual price/time axis separators
- **Correction from recording:** the requested border was at the internal chart-axis boundaries, not only the canvas perimeter.
- **Implemented:** canvas rendering now draws a thin vertical separator at the price-scale boundary (`plotW`) and a thin horizontal separator above the time-scale row (`H - TIME_H`), with dark/light theme contrast.
- **Verified live:** chart canvas rendered at `817×684` with the new axis lines and no visible data errors; browser console had 0 errors. Harness remains `27/27`.
## Iter 27 — Rebrand to MarketViewer
- **Implemented:** changed the active product title, header, dynamic browser titles, alert notifications, server status, export filename, source comments, README files, optimization docs, archived copies, and log branding to `MarketViewer`.
- **Renamed:** project directory `askmarkets-fast` → `MarketViewer`; branded documentation files `OPTIMIZE-ASKMARKETS.md` → `OPTIMIZE-MARKETVIEWER.md`.
- **Compatibility:** retained existing `am-fast-*` localStorage keys so drawings, alerts, watchlists, layouts, Pine scripts, and chart settings remain available after the rebrand.
- **Verified live:** page title and header both show `MarketViewer`; project folder is present under the new name; server listeners are active on ports `5173` and `8787`; 0 browser console errors, 0 visible data-error overlays; chart harness remains `27/27`.
## Iter 28 — GitHub-connected server and final debug loop
- **Runtime:** started `Start-MarketViewer.cmd`; main server is listening on `5173` and the standalone ISM adapter on `8787`.
- **API checks:** `/` returned `200`, `/api/provider` returned `200`, `/api/candles?symbol=RELIANCE&tf=5m` returned `200` with real candles, and the ISM root returned `200`.
- **Browser smoke test:** title/header show `MarketViewer`; one pane loaded 376 candles; source badge showed `Yahoo feed · delayed feed`; there were 0 visible data-error overlays and 0 console errors.
- **Interaction test:** 4 panes loaded 376 candles each; Reset view returned every pane to offset `0`, spacing `9`, and automatic scale; EMA settings opened with five fields; network captured 37 requests with 0 failures.
- **Stress test:** all 12 panes loaded 376 candles each with 0 visible data errors and 0 console errors, then the layout was restored to one pane.
- **Repository:** changes were committed and pushed to `https://github.com/CODEboi010/MarketViewer`; working tree is clean and tracks `origin/main`.
## Iter 29 — Feature 1: Market news panel
- **Server:** added `GET /api/news?symbol=SYMBOL`; it searches Google News RSS with company-aware queries and falls back to Yahoo Finance search news. Results are normalized to title, publisher, link, and publication time.
- **UI:** added a resizable sidebar news box under the stock-information card with a refresh button, loading/empty/error states, and publisher/time metadata.
- **Safety:** titles and metadata are inserted as text nodes; links open with `noopener noreferrer`; stale requests are aborted; each symbol is cached for five minutes.
- **Verified live:** `RELIANCE` returned 12 Google News headlines; the browser rendered 12 items; refresh kept 12; all links are external and safe; 0 console errors; 0 failed network requests.
- **Docs:** README, HOWITWORKS, and ABOUT updated.
## Iter 30 — Feature 2: Company fundamentals
- **Server:** added `GET /api/fundamentals?symbol=SYMBOL`, backed by Yahoo Finance `quoteSummary` (`price`, `summaryDetail`, `defaultKeyStatistics`, `financialData`, `assetProfile`) through the ISM adapter.
- **UI:** added a `Fundamentals` button to the stock-information card and a responsive modal with five sections: Valuation, Profitability & growth, Financial health, Analyst view, and Company profile.
- **Formatting:** Indian-numbering compact currency (Cr/L/B/T), percentages with signed growth coloring, ratio formatting, and `—` for every missing metric.
- **Safety:** modal content is built from text nodes; website links use `noopener noreferrer`; results are cached per symbol for the session.
- **Verified live:** `RELIANCE` returned market cap ₹16.86 T, P/E 20.50, ROE 8.76%, recommendation `strong_buy`; browser modal rendered 33 metric cells and 5 sections, closed via × and Escape, and reopened from cache; 0 console errors.
## Iter 31 — Feature 3: More technical indicators
- **Engine:** added Parabolic SAR (Wilder, step/max step), OBV, CCI, ATR, and SMA 200 to `indicators.js`; exported `psar`, `obv`, and `cci` in the public toolbox.
- **Chart:** added price-pane rendering for SMA 200 and dotted Parabolic SAR; sub-panes now support stacked built-in oscillators instead of only one, and auto-scaled sub-panes include their guide lines in the range calculation.
- **UI:** added five new indicator checkboxes, legend labels, and full settings support (periods, step/max step, ±100 CCI thresholds, colors, widths); numeric inputs accept decimals for step/max step and negative values for oversold thresholds.
- **Verified:** math smoke test produced finite values for all five indicators; browser test enabled all five at once (SMA 200 177 bars, PSAR 375, ATR 363, OBV 376, CCI 357), rendered ATR/OBV/CCI sub-panes, opened PSAR settings, then removed all five cleanly with 0 console errors.
## Iter 32 — Feature 4: Advanced alert conditions
- **New conditions:** day change % above/below, RSI(14) crossing above/below a level, EMA 20/50 bullish/bearish cross, and price crossing above/below EMA 20 or SMA 200 — alongside the existing price above/below alerts.
- **Engine:** `checkAlerts` now normalizes legacy price alerts, evaluates % alerts against previous close, and evaluates indicator-cross alerts on the last two candles of the matching pane/timeframe. All alerts keep the 60-second cooldown and remain backward compatible with existing saved alerts.
- **UI:** added an alert-condition selector to the chart toolbar with dynamic value input (defaults 70/30 for RSI, hidden for cross conditions) and validation. Alert rows and history now describe each condition and show trigger details.
- **Safety:** alert rows and history are rendered with text nodes instead of HTML interpolation.
- **Verified live:** RSI default value 70 populated; cross-condition input hidden; created RSI, EMA-cross, and day-change alerts; day-change alert fired at +0.16% vs +0.11% threshold; RSI-cross alert fired at RSI 24.7; history rendered both triggers with labels and timestamps; 0 console errors.
## Iter 33 — Feature 5: Portfolio and paper trading
- **Model:** added a localStorage-backed paper portfolio (`am-fast-portfolio-v1`) with ₹10,00,000 virtual starting capital and an append-only trade log.
- **Execution:** market-price or custom-price buy/sell with validation for insufficient paper cash, zero quantity, missing symbols, and overselling; toast confirmations and one-click Sell prefill from holdings.
- **Accounting:** average-cost holdings, live LTP from watchlist quotes or pane data, equity, cash, holdings value, invested amount, unrealized P&L, realized P&L, and total return.
- **UI:** added a `💼 Portfolio` toolbar button and responsive modal with summary cards, holdings table, recent trades table, and Reset. The modal refreshes when quotes update without disturbing the trade form.
- **Verified live:** buying 10 RELIANCE at market produced ₹9,87,540 cash and ₹12,460 holdings; selling 4 left qty 6 and ₹9,92,524 cash; overselling and over-budget buys were rejected with clear toasts; a TCS 5@100 → 2@120 round trip realized ₹40 profit with avg cost 100 and cash ₹9,99,740; Reset restored ₹10,00,000; 0 console errors.
## Iter 34 — Feature 6: Economic calendar
- **Server:** added `GET /api/calendar` proxying the TradingView economic calendar for India + US (7 days back to 14 days ahead), normalizing importance to low/medium/high and trimming to title, country, date, actual, forecast, previous, unit, period, and source; US low-impact noise is dropped while all India events are kept; 10-minute cache.
- **UI:** added a `📅 Calendar` toolbar button and modal with country, importance, and upcoming-only filters; events grouped by IST day with time, country badge, importance dot, title, reporting period/source, and actual/forecast/previous values.
- **Verified live:** API returned 173 events (22 India) from 2026-12-13 to 2027-01-03; browser rendered 16 day groups and 173 rows; India filter showed 22 IN-only rows; high-only showed 9 US rows; upcoming-only showed 5; refresh worked; 0 console errors.
## Iter 35 — Feature 7: Watchlist sorting and filtering
- **Watchlist engine:** added `setFilter`, `setSort`, and `_displaySymbols`; render now draws only matching symbols, shows an empty-match message, and `visibleSymbols` returns only rendered rows.
- **Sort modes:** Manual, Symbol A–Z, Symbol Z–A, Price descending/ascending, Top gainers, and Top losers; missing prices always sort last. Price-based sorts throttle a re-sort every 5 seconds as quotes update.
- **UI:** added a filter input and sort dropdown under the watchlist header; the sort mode persists in `am-fast-wl-sort-v1`.
- **Verified live:** filtering `BA` returned only matching symbols (BANKNIFTY, HDFCBANK, BAJAJ, AXISBANK); `ZZZZ` showed the empty-match message; A–Z/Z–A, price ↑/↓, gainers (SBIN +2.70%), and losers (AXISBANK −1.70%) were all correctly ordered; sort persisted and manual order restored; 0 console errors.
## Iter 36 - Feature 8: Theme customization
- **Chart themes:** added five palettes in `chart.js` (`midnight`, `slate`, `graphite`, `daylight`, `paper`) with per-theme background, pane gap, grid, text, up/down candle, volume, axis, crosshair, hover, last-price, and baseline colors; `resolveChartTheme(name, accent)` maps legacy `dark`/`light` names and applies the accent to the HLC/area line; `draw()` now reads every color from the resolved palette.
- **Interface themes:** added a Light/Dark chrome toggle driven by CSS custom properties and `body.ui-dark` overrides covering top bars, toolbars, sidebars, watchlist, news, panels, menus, modals, tables, inputs, and buttons; fixed toolbar buttons that remained white in dark mode.
- **Accent colors:** added five preset swatches plus a custom color picker; accent updates `--accent`, `--accent-hover`, `--accent-soft`, `--accent-rgb`, active controls, focus rings, links, and the chart accent line.
- **Settings and persistence:** replaced the "Black chart background" checkbox with a Theme & appearance section (chart theme swatches, interface toggle, accent swatches, custom picker, Reset) and a Chart settings subsection; preferences persist in `am-fast-chartsize-v1` as `chartTheme`, `uiTheme`, and `accent` with legacy `theme` migration; named layouts now save and restore theme fields, with legacy layouts mapping `theme` to Midnight/Daylight.
- **Verified live:** all five chart themes applied to the canvas, legend OHLC colors, and pane background/gap; custom accent `#ff3366` updated variables, hover shade, and chart line; dark interface verified across settings panel, Fundamentals, Portfolio, and Calendar modals with no bright leftover controls; preferences survived reload; layout save/apply and legacy layouts restored correctly; Reset returned to Midnight + Light + Blue; 4-pane Graphite + Amber test themed all panes; 0 console errors.
- **Docs:** README and HOWITWORKS updated.
## Iter 37 - Feature 9: Chart templates
- **Built-in templates:** added seven one-click presets in `app.js` (`BUILTIN_TEMPLATES`): Default, Scalping (EMA 20/50 + VWAP + Volume, Slate), Swing (EMA 20/50 + RSI + MACD + Volume, Daylight), Position (SMA 200 + EMA 20/50 + Volume, Paper), Technical (Bollinger + RSI + MACD + Volume, Graphite), Momentum (Heikin Ashi + Supertrend + ADX + Volume, Slate), and Clean (no indicators, grid off, volume off, Daylight).
- **Apply logic:** `applyChartTemplate` validates template data with `normalizeTemplate`, syncs indicator checkboxes and `state.enabled`, updates grid/last-line/volume/legend/auto-scale/scale-mode settings, applies the chart theme, sets chart type on all panes, clears manual price scales and hidden-indicator toggles, and recomputes indicators; pane symbols, timeframes, interface theme, accent, and drawings are untouched. `applyDefaultTemplate` now delegates to the Default template.
- **Custom templates:** added a Templates panel with swatch previews and Apply buttons, plus "Save current as template" with name validation (empty and built-in reserved names rejected, same-name overwrite), delete button for custom rows, Enter-to-save, and `am-fast-templates-v1` persistence; rows are rendered with text nodes.
- **UI wiring:** added the `Templates` topbar button and panel, mutual exclusion with the Indicators/Settings/Layouts panels, a "Chart templates..." chart context-menu entry, dark-interface styles, and `MARKETVIEWER.templates()`, `applyTemplate()`, `saveTemplate()`, `deleteTemplate()` dev API.
- **Verified live:** panel listed 7 built-in rows with correct swatches and empty custom state; Swing applied EMA/RSI/MACD/volume + Daylight; Momentum applied Heikin Ashi + Supertrend/ADX + Slate; Clean removed all indicators with grid and volume off; saved custom "My Tech" (Heikin Ashi, volume + Bollinger + RSI + MACD, Graphite, grid off, log scale); reserved name "swing" and blank name were rejected; overwrite updated the custom template; custom template persisted across reload and re-applied correctly; delete restored the empty state; panel toggles and dark UI rendered cleanly; 0 console errors.
- **Docs:** README and HOWITWORKS updated.
## Iter 38 - Feature 10: CSV/JSON data export
- **Chart export:** `buildChartExport` exports the active pane as CSV (`time_utc`, `time_local`, OHLCV, plus enabled indicator columns) or JSON (metadata, source, bar count, replay state, chart type, theme, indicators, candles, and aligned series); EMA fast/slow, VWAP, Supertrend, SMA 200, PSAR, RSI, ADX, ATR, OBV, CCI, Bollinger, Stochastic, MACD, Ichimoku, and Pivots are flattened into columns; warm-up gaps export as empty CSV cells or `null` in JSON.
- **Watchlist export:** CSV/JSON of all symbols in the active watchlist with symbol, name, last price, previous close, change, change %, and quote timestamp where real quotes are available (missing quotes stay blank/null).
- **Portfolio export:** Holdings CSV, Trades CSV, and combined JSON (starting cash, summary, holdings, trade log) built from `pfCompute()` and the paper trade log.
- **UI and safety:** added the `Export` topbar button and panel with chart/watchlist/portfolio sections, dynamic titles and disabled states, mutual exclusion with other topbar panels, chart context-menu export entries, dark-interface styles, local Blob downloads, and CSV formula-injection neutralization for text cells; added `MARKETVIEWER.buildExport()` and `MARKETVIEWER.exportData()` dev API.
- **Verified live:** chart CSV had 377 lines (header + 376 bars) with IST local times, EMA/RSI/MACD columns, and empty warm-up cells; chart JSON had 376 candles matching the pane, 6 indicator series with `null` warm-up counts, source "Yahoo feed"; watchlist export listed 14 symbols with 11 priced; after a paper buy, Holdings CSV/Trades CSV/JSON contained the trade with correct equity and IST timestamp; all 7 export buttons triggered local downloads and downloaded JSON matched the builder; panel toggles and dark UI rendered cleanly; 0 console errors.
- **Docs:** README and HOWITWORKS updated.
## Iter 39 - Feature 11: Mobile responsive improvements
- **Compact topbar:** grouped the topbar actions into `#tb-strip`, which stays `display: contents` on desktop and becomes one horizontally scrollable row on mobile; brand, symbol search, and LTP share the first row and the timeframe tabs scroll on the second, so the header no longer wraps into an unusable stack.
- **Watchlist drawer:** below 820px (or short landscape screens) the right sidebar becomes a slide-up drawer opened from the new `Watchlist` button, with a backdrop, close button, Escape support, and auto-close after tapping a symbol; a MutationObserver closes it whenever a topbar panel opens.
- **Bottom sheets:** Indicators, Settings, Layouts, Templates, and Export panels become fixed bottom sheets with internal scrolling; tapping outside the topbar or pressing Escape dismisses them (also on desktop).
- **Chart-first layout:** the drawing rail and chart toolbar are horizontally scrollable single rows, the chart fills the remaining height, and pinch/pan gestures are untouched.
- **Touch details:** full-screen modals on phones, watchlist/detail/news import sections made scrollable, wide tables kept inside their own scroll containers, 16px inputs to prevent iOS zoom-on-focus, `100dvh` heights, safe-area insets, and a reduced-motion fallback for the drawer.
- **Verified with a 390x844 preview harness (mobile layout), 700x800 tablet width, 844x390 landscape, and a 1280x800 desktop regression:** no page-level horizontal overflow, chart height 618px on a 390x844 screen (was 0px before), drawer open/close via button, backdrop, X, Escape and row tap, panels opening above the drawer, search popup under the topbar, full-screen fundamentals/portfolio/calendar modals with scrolling tables, dark UI, and 0 console errors.
- **Docs:** README and HOWITWORKS updated.
## Iter 40 - Cross-device debug pass: mobile, tablet, computer
- **Mobile (390x844, 360x740, 320x568, 844x390 landscape):** verified the compact layout end to end. Touch pan, two-finger pinch zoom, and drag-to-draw work through synthetic pointer events on the canvas; the watchlist drawer opens and closes via button, backdrop, X, Escape, and row tap; indicator/settings/templates/export sheets stack above the drawer; fundamentals, portfolio, and calendar modals fill the screen with internally scrolling tables; the replay bar wraps, the Pine editor leaves a usable chart, the drawing palette fits, and the long-press context menu is clamped inside the chart. No page-level horizontal overflow at any size.
- **Fix (320px class phones):** the topbar took 4 rows (160px) because the wordmark pushed the LTP to its own row. Below 380px the wordmark is now hidden and the symbol form gets a small flex basis, so the topbar is 3 rows (133px) and the chart grew from 315px to 342px on a 320x568 screen.
- **Tablet (768x1024, 1024x768):** portrait uses the touch layout with a centered 560px watchlist drawer, bottom-sheet settings, and the calendar modal (no overflow); landscape switches to the desktop layout with a 770x484 chart, anchored dropdown panels, and the portfolio modal centered. No overflow in either orientation.
- **Computer (1000x700 real window, 1280x800, 1366x768, 1920x1080):** desktop layout intact - the topbar action strip stays `display: contents` (no reordering regressions), dropdown panels keep their anchors, the chart fills the available height, and there is no horizontal overflow.
- **Bug found and fixed while drawing on the touch layout:** undo/redo updated localStorage and mirrored panes but never the active pane, because `broadcastDrawings` intentionally skips the source pane. `undoDrawings`/`redoDrawings` now reload the active pane from the store; verified 4 -> undo 3 -> redo 4 -> undo 3 with storage in sync.
- **Verified:** 0 console errors at every viewport; harness removed afterwards.
## Iter 41 - Endless chart navigation
- **Offset is no longer clamped to the data:** drag pan, shift/horizontal wheel pan, two-finger pinch pan and zoom, time-axis drag, the zoom tool, wheel zoom, and arrow keys now go through `_clampOffset()`, which only caps at +/-1e6 bars for numeric sanity. Home/End still jump to the real data edges via `_offsetBounds()`.
- **Empty viewport handling:** when the view is entirely past the data, `draw()` now keeps the last price scale (stable axis labels), paints the empty grid and axis separators, and returns before any series code that assumes a visible bar; previously it bailed out with a blank frame and could crash on the first draw after a resize.
- **Verified live:** dragging 9 screenfuls past the old limit reached offset 450 (old max 366); offsets of +/-5000 render with no errors; wheel zoom in empty space no longer snaps back; shift-wheel pan reached -115 (old min -7); Home -> 366, End -> -7; drawing in empty space anchors to the nearest real bar; hover in empty space is safe; returning to offset 0 restores the normal chart; 0 console errors.
- **Docs:** README controls and HOWITWORKS pane/rendering model updated.
## Iter 42 - Endless navigation polish
- **Root cause of the "stuck" feeling:** `visible()` clamped the window start to 0, so once you scrolled past the first bar the oldest candles were pinned to the left edge and culled from the right instead of sliding right. The window start is now unclamped (it can be negative or past the end), bars stay at their true x position, and only the draw loops clamp indices (`from = max(0, start)`); all candle/series loops, `_line`, area/baseline/columns anchors, PSAR, Ichimoku, sub-panes, compare, and MACD mini-bars were updated.
- **Axis feedback:** the time axis now extrapolates timestamps past the data edges using the average bar step (`_timeAxis`), in the normal view and in the fully-empty view, so endlessly panning always shows time moving instead of a frozen blank chart.
- **Stale cache:** static files had no cache headers, so a browser could keep an old `chart.js` after a plain reload. `server.mjs` now sends `Cache-Control: no-cache` for static assets (server restarted).
- **Verified:** at offset 365 the oldest bars now sit on the right with empty space on the left; offsets of +/-5000 show an empty grid with moving extrapolated time labels and a stable price axis; all chart types (candles, hollow, bars, line, area, baseline, columns, Heikin Ashi, Renko) render at empty offsets with sub-pane indicators and 0 console errors.
- **Docs:** HOWITWORKS updated.
## Iter 43 - NSE website provider repair
- **Host fix:** `www.nseindia.com` now redirects API traffic to `www.nseindia.in`, and the `.com` host resets programmatic requests (`ERR_HTTP2_STREAM_ERROR`). `nseFetchJson` now uses the `.in` host first with a `.com` fallback and per-host cookie sessions.
- **Index quotes:** the old `equity-stockIndices` endpoint returns 404 on the current site. Index quotes now come from `/api/allIndices` (index, last, previousClose, open, high, low), cached for 10 s so a batch poll costs one upstream request.
- **Circuit breaker:** a failed NSE attempt skips NSE for 60 s so a blocked WAF never adds latency to every quote poll.
- **Verified live:** with ISM temporarily bypassed, `/api/quotes?symbols=NIFTY,BANKNIFTY` returned NSE-sourced quotes (NIFTY 25728.55 prevClose 25660.25, BANKNIFTY 63909.6 prevClose 63579.75, provider "nse", fresh timestamps); equity quotes fell back to Yahoo as expected. Earlier the same day, `/api/allIndices`, `/api/marketStatus`, pre-open and gainers endpoints answered 200 JSON from the `.in` host.
- **Known limit:** NSE `quote-equity` (stock quotes) is WAF-blocked for server-side clients (403), and after repeated requests Akamai temporarily blocks the whole IP (all endpoints 403). NSE therefore stays a best-effort fallback; Dhan (free token) remains the real-time option.
- **Docs:** README and HOWITWORKS updated.
## Iter 44 - Settings hub: categories, themes, custom colors, alerts manager
- **Settings panel rebuilt** into four categories (Chart, Appearance, Watchlist & sidebar, Alerts) and enlarged to 780px wide / 88vh tall with its own scrolling.
- **Decluttered topbar:** removed the chart toolbar row entirely (Pine Editor moved into the action strip). Chart type now lives in Settings -> Chart, compare was removed (UI and code), and Reset view was removed (double-click on the chart still resets).
- **Market news** moved from the sidebar into a topbar dropdown opened from the new News button in the Alerts/Replay row.
- **More themes:** added Ocean, Forest, Sunset, Neon and Mono (10 total).
- **Custom chart colors:** background, up candle, down candle, grid and text color pickers override any theme (volume/baseline shades derive from the candle colors, background drives the pane gap and legend light/dark flag), with Reset; persisted in `am-fast-chartsize-v1` and exposed through `MARKETVIEWER.setTheme({ customColors })` / `theme()`.
- **Alerts manager:** the sidebar alerts box moved into Settings -> Alerts together with the Add alert controls; added Clear all, kept Active/History tabs, per-alert delete, Clear history and Enable notifications. The Alerts topbar button opens the section.
- **Watchlist & sidebar:** Import watchlist (paste + file upload) moved from the sidebar into Settings, and a Stock info height slider (90-360px) mirrors the drag handle for the detail card below the watchlist.
- **Verified live:** settings sections and controls present at 780x820; chart type changes from the panel; custom colors applied to the palette, legend and persisted storage and restored on reset; stock-info slider sets the CSS variable and persists; import added a symbol; alert add/remove/clear-all/history tab/clear history worked; News panel loads 12 real headlines and closes other panels; alert button opens the section; mobile bottom sheets for Settings and News at 390x844 with no overflow; dark UI clean; 0 console errors.
- **Docs:** README and HOWITWORKS updated.
## Iter 45 - Larger news panel
- **News panel enlarged:** width 350 -> 480px (capped to the viewport), max height 72vh -> 82vh (720px cap), headline list 340 -> 560px, roomier item padding, and 13px headline / 11px meta text.
- **Verified:** panel renders 480x633 with 12 real headlines and a scrollable list; no horizontal overflow; 0 console errors.
## Iter 46 - Calendar-style market news modal
- **News is now a full modal** like the economic calendar (opened from the News button): header with source, symbol and headline count; toolbar with headline search, source filter, sort (newest / oldest / by source) and Refresh; scrollable card list.
- **Cards:** source image, headline linking to the article, publisher linking to its website, domain, and IST publication time. Images use an article thumbnail when the feed supplies one, otherwise the publisher favicon derived from the RSS source URL; a colored initial is shown if the image fails.
- **Server:** `/api/news` items now include `publisherUrl` (Google News `<source url>`, Yahoo link origin) and `image` (media:content / enclosure / Yahoo thumbnail).
- **Filters run client-side** over the cached payload, so switching source/sort/search is instant; empty states distinguish "no headlines" from "no matches".
- **Verified in Chrome:** 12 real headlines rendered, 12/12 source images loaded, source list populated from publishers, search "reliance" narrowed 12 -> 11, source links point at the publisher (indianexpress.com) and headlines at the articles.
## Iter 47 - Portfolio sheets imported as watchlists; larger watchlists
- **Watchlist cap raised:** 500 -> 1000 symbols per list (`watchlist.js`), and the `/api/quotes` batch limit 600 -> 1200 (`server.mjs`) so a full poll covers every symbol; toast, config comments and README updated. Needed because the portfolio sheet has 845 stock rows.
- **Data import:** read the private Google Sheet through the user's logged-in Chrome (gviz HTML view of the STOCKS and MF stock tabs), resolved company names to NSE symbols with Yahoo search (variant retries for long names, name-similarity matching), and created two watchlists in the running app: STOCKS (794 symbols) and MF STOCKS (484 symbols). The existing 325-symbol My Watchlist was left untouched. 28 stock names and 2 fund-holding names could not be resolved and were skipped.
- **Verified:** both lists show the expected counts in the watchlist selector, rows render sorted A-Z, and real quotes populate (e.g. ABB 7507.50, ACC 1076.00); no console errors.
## Iter 48 - Automatic watchlist sync from Google Sheets
- **Sync feature:** Settings -> Watchlist & sidebar now has Google Sheets sync (Auto toggle, Sync now). `runWatchlistSync()` reads the STOCKS and MF stock tabs through the new `GET /api/sheet` route, resolves company names to NSE symbols with a cached map (Yahoo lookup for new names), and mirrors them into the STOCKS and MF STOCKS watchlists.
- **Non-destructive mirroring:** symbols written by the last sync are tracked, so sheet removals remove those symbols while symbols added by hand are kept. A failed sync (e.g. private sheet) leaves the lists untouched. Runs on load, every 15 minutes while visible, and on demand.
- **Server:** `/api/sheet?sheet=NAME` fetches the gviz CSV of the portfolio spreadsheet with a 60 s cache and returns rows; a private sheet yields a 409 with an explanation. The spreadsheet id is a constant in `server.mjs`.
- **Name map:** regenerated the name -> NSE symbol map (1325 sheet names, 1297 resolved) and seeded it into `am-fast-wl-sync-v1`, so existing rows need no lookups.
- **Verified in Chrome:** auto-sync against the private sheet reports "Sync failed · STOCKS: Sheet not accessible - share it as "Anyone with the link can view"" without changing lists; an injected sync payload mirrored additions/removals (794 -> kept 792 + 2 resolved = 794 after adding one manual symbol and removing one synced symbol; MF 484 -> 483), manual symbols survived, and the original lists were restored afterwards (325 / 794 / 484).
- **Docs:** README and HOWITWORKS updated.
## Iter 49 - Keyless TradingView quote provider
- **Web search was unavailable in this session** (HTTP 402), so candidate keyless Indian data sources were probed directly from the machine: TradingView scanner, MoneyControl pricefeed, BSE API, Tickertape and NiftyIndices all answered; Groww returned 404.
- **TradingView scanner provider:** added `tvQuotes()` in `server.mjs` using `scanner.tradingview.com/india/scan` (POST, no account or key) as a batched NSE/BSE quote source in the chain after ISM and before NSE/Yahoo. It maps `SENSEX` to `BSE:SENSEX`, `NIFTYIT` to `NSE:CNXIT`, retries dash-symbols with underscores (`BAJAJ-AUTO` -> `NSE:BAJAJ_AUTO`), and returns price, prevClose, change, %, volume and company name with source "TradingView (NSE)".
- **Verified live:** `/api/quotes?symbols=BAJAJ_AUTO` returned `provider: "tradingview"` with a real Bajaj Auto quote (10337, prevClose 10351) while a bogus symbol stayed missing; a 600-ticker scan takes ~450 ms so the full 1000-symbol watchlist fits in one call; indices NIFTY, BANKNIFTY and SENSEX resolve.
- **Docs:** README data sources and HOWITWORKS quote chain updated.
## Iter 50 - NSE fallback through the lighter marketStatus endpoint
- **Why:** the NSE `.in` website is the only official keyless source, but its Akamai WAF allows or blocks individual endpoints unpredictably (`quote-equity` was consistently 403 while `allIndices`/`marketStatus` alternated between 200 and blocked).
- **Change:** `nseQuote()` for indices now tries `allIndices` first and, if that fails or lacks the index, falls back to the smaller `/api/marketStatus` payload (last price plus variation-derived prevClose, refreshed live during market hours).
- **Verified:** with the market open, `marketStatus` returned NIFTY 50 last 25557.1 and variation -171.45, giving prevClose 25728.55 - exactly the Friday close captured earlier from `allIndices`, so the derived values are consistent. Equity quotes remain WAF-blocked (403) and keep the Yahoo fallback.
## Iter 51 - Draw after the last candle (future-space anchors)
- **Problem:** `_anchorFromXY()` clamped every drawing anchor to the last real bar, so clicks in the right-side whitespace collapsed trend/rect/zone endpoints onto the last candle (a rectangle drawn there had zero width).
- **Fix:** anchors on real bars keep the bar's exact timestamp; clicks after the last bar (or before the first) snap to virtual bar slots whose timestamps are extrapolated from the nearest data edge with `_stepSec`, the same formula `_timeAxis` uses. New `_floatIdxForTime()` inverts the mapping: exact bars resolve through the active series map, virtual bars beyond the edge extend from the last/first bar, and timestamps between bars interpolate between neighbouring bars, so endpoint/body drags crossing the last candle or weekend/overnight gaps stay continuous (exact round trip for virtual slots).
- **Empty viewport:** moved the drawing + preview paint code into `_paintDrawings(ctx, PAL, start, y, plotW, priceTop, priceH)` and call it from the fully-empty viewport branch too, so drawings (and the live preview) stay visible when panned into the empty future.
- **Verified live (Chrome, RELIANCE 5m, 373 bars):** a trend from bar 360 to whitespace bar 378 anchors at x=1453.5 as clicked (previously clamped to the last candle at x=1399.5); a rect at virtual bars 376-383 spans x=1435.5-1498.5; hline/vline in whitespace anchor at virtual bars 380/381; canvas pixels show the trend, rect, hline and vline painted in the whitespace. Select-mode endpoint drag moved the rect endpoint 383 -> 381 -> 383 exactly; a body drag 11 bars left crossed the last candle onto real bars 365/370 (x 1336.5/1381.5) and returned to virtual 376/381 with no jump or expansion. At offset -160 (viewport fully past the data) existing drawings stayed painted, and a new trend drawn at virtual bars 443-477 rendered (midpoint pixel 78,193,245) along with its preview; virtual anchors before bar 0 round-trip (-25). Renko/range/linebreak/Heikin/area chart types render the future trend without NaN. 0 console errors after reload. Pre-existing drawings were left untouched.
- **Docs:** README (drawings list + controls) and HOWITWORKS (section 8, section 11) updated.
## Iter 52 - Sync in layout (TradingView-style multi-chart sync)
- **Goal:** multi-chart layouts needed a TradingView-style "Sync in layout" control so the same stock can be viewed on several charts with different timeframes, while symbol/indicators/drawings/crosshair/date range can be linked selectively.
- **UI:** added a top-bar **🔗 Sync** button with active-count badge and a "Sync in layout" popover (6 checkboxes: Symbol, Timeframe, Indicators, Drawings, Crosshair, Date range; All/None; layout note). Same bottom-sheet treatment on mobile; dark-theme styled. State persists in `am-fast-sync-v1` (defaults: symbol/timeframe/indicators/crosshair ON, drawings/range OFF).
- **Per-pane state:** each pane now owns `symbol`, `tf`, `enabled`, `pineOn`, and `hiddenInd`. `state.*` is aliased to the active pane on pane switch (`refreshActiveIndAliases`, `syncTfUi`) so existing indicator/template/legend code keeps working. `setLayout()` preserves existing pane config by index (new panes seed from the active pane) and staggers loads by 90 ms.
- **Loading/symbols/timeframes:** `loadSymbol()` loads the active pane and, when Symbol sync is ON, loads the same symbol on other panes while preserving each pane's own timeframe unless Timeframe sync is also ON. Timeframe changes apply to the active pane only when Timeframe sync is OFF, or to every pane (keeping symbols) when ON. TV engine remains active-pane-only.
- **Indicators:** when Indicators sync is ON, indicator toggles, templates, remove-all, and legend eye/delete apply to all panes; per-pane recompute/legend rendering stays pane-local. Volume visibility remains chart-wide (`applyChartSettings` + layout apply keep `enabled.volume` consistent across panes). Chart type stays global.
- **Drawings sync:** added a shared drawing store (`am-fast-sync-drawings-v1`) mirrored to every chart regardless of symbol when Drawings sync is ON (mid-drag live mirror, undo/redo over the shared store). Turning OFF copies the shared set back into each pane's per-symbol store so visuals don't change; turning ON seeds from the active chart. Per-symbol drawing stores remain the default when OFF (same-symbol panes still mirror live).
- **Crosshair/date range:** crosshair mirrors by timestamp index only when Crosshair sync is ON (OFF clears hover). `chart.js` now exposes `onViewChange` / `viewRange()` / `applyTimeRange()`; pan/zoom/drag/keyboard/dblclick emit view changes and range sync mirrors by time range so mixed timeframes stay aligned. Keyboard pan/zoom is gated to the active chart (`isActive`) and range sync mirrors it when enabled.
- **All/None & seeding:** turning a sync ON seeds other charts from the active chart. **All** switches toggles on, seeds drawings/indicators up front, reloads symbol/timeframe (awaited, cancelled if superseded by None/manual toggle), then links range last so reloads don't reset zoom. **None** cancels in-flight "All" seeding and turns every option off.
- **Layouts:** named layouts persist per-pane `{symbol,tf,enabled,pineEnabled,hiddenInd}` plus `sync` (back-compat fallback for old layouts). Loading restores sync, rebuilds panes, restores per-pane config, handles drawings-store transitions, loads each pane with its own TF, then paints sync UI. Layout list shows per-pane TFs (e.g. `5m / 1D`).
- **Fix found during audit:** moving a drawing no longer records undo only on pointerup failure path caused by live broadcast mutating the store before commit; `broadcastDrawings()` is now visual-only and the committed store/undo snapshot is written by `applyDrawings()`.
- **Verified live (Chrome, localhost:5173):** sync panel renders (light + dark) with 6 options/count/note; 2-chart RELIANCE+NIFTY with different TFs keeps panes independent with Symbol/Timeframe/Range OFF (wheel + keyboard pan moved only active pane); turning Range ON seeded/aligned ranges and drag/wheel/keyboard/End mirrored across 5m vs 15m; Symbol ON + Timeframe OFF loaded same symbol on both while preserving 5m/1D; Indicators sync ON/OFF behaved per target and legend eye/delete stayed per-pane; drawings sync mirrored/undo-redo across charts, OFF preserved visuals into per-symbol stores, and same-symbol panes still mirrored; All synced differing panes to active RELIANCE 5m with aligned range; All→immediate None cancelled safely without wiping drawings; layout save/load preserved per-pane symbols/TFs/indicators/sync and list showed `5m / 1D`; reload persisted sync UI/state and loading saved layout restored per-pane TFs/symbols/drawings. Mobile bottom-sheet CSS rule confirmed for `#sync-panel`; console showed only expected private-sheet `/api/sheet` 409s.
- **Docs:** README (layouts/sync) and HOWITWORKS (new multi-pane layout sync section) updated.
## Iter 53 - Timeframe dropdown menu (TradingView-style)

- **Goal:** replace the flat row of 11 timeframe buttons in the top bar with a single compact dropdown, matching the reference screenshot.
- **UI:** `index.html` `#tf-group` is now a `5m ▾` button (`#tf-btn` / `#tf-label`) plus a hidden `#tf-menu` popover: "Timeframe" title, 4-column grid of `1m 2m 3m 5m / 15m 30m 1H 4H / 1D 1W 1M`, selected interval highlighted, and a small footer hint. `style.css` adds light + dark styles; mobile keeps the selector compact (no full-width strip) and the button wraps naturally.
- **Behavior (`app.js`):** `tf-btn` toggles the menu; selecting an option uses the existing `[data-tf]` handler (active chart, sync-to-all when Timeframe sync is ON, TV engine path unchanged) and closes the menu. `syncTfUi()` now also updates the button label and `aria-selected` on options, so pane switches and synced timeframe changes keep the label in sync. `setTfMenu()` uses fixed positioning anchored under the button and clamped within the viewport, so the menu never clips on mobile; window resize closes it. Keyboard: Arrow keys/Home/End move focus, Escape closes and returns focus to the button, outside click closes.
- **Verified live (Chrome, localhost:5173):** menu opens under the button on desktop and shows the active interval; choosing `1D`/`15m` updates label, active option, document title and pane timeframe; returning to `5m` restores state; dark theme renders the menu with UI surfaces; external click and Escape close; keyboard arrows move focus; emulated 390×844 mobile viewport shows the menu fully inside the screen (rect 8..246px); no console errors.
- **Docs:** README (timeframe bullet) and HOWITWORKS (§4 timeframe selector) updated.
## Iter 54 - Full timeframe set, exact zoom anchor, layouts panel, floating drawbar, Extra menu, pane edge drag, AI Screener

- **Zoom no longer changes the time range:** `chart.js` adds `_anchorOffset(anchorF, x, newSpacing, seqLen)` and every time-zoom path (wheel, pinch, time-axis drag, zoom tool) uses it, so the bar under the cursor keeps its pixel position. `visible()` now keeps `offset` fractional instead of flooring it (draw loops clamp with `max(0, floor(start))`, the ticks sub-chart floors only where it indexes its array); synthetic wheel tests show 0.0000 bar drift in and out, where the old margin jump shifted the view by up to 7 bars.
- **Full real timeframe set:** `data.js` `TF_MAP` now covers 18 intervals (1m 2m 3m 5m 10m 15m 30m 45m 1H 2H 3H 4H 1D 1W 1M 3M 6M 12M) with `step`/`months` aggregation, mirrored server-side in `server.mjs` (`TF_YAHOO`, `aggIntraday`, `aggByMonths`, `aggWeeks`, `realCandles`). Every non-second interval was fetched live (e.g. 1m=2626, 5m=376, 1H=148, 1D=247, 1W=263, 1M=373, 12M=31 candles); unsupported ones return `unsupported timeframe: <tf>` instead of made-up bars. `1s`–`45s` are listed but disabled ("live ticks needed") until a tick feed exists.
- **Layouts tab redesign:** the Layouts panel now shows an arrangement grid (55 options from `LAYOUT_CATALOG` across 1–10, 12, 14, 16 panes; `setLayout(n, { layoutId })` applies per-pane grid spans) plus **Sync in layout** pill rows at the bottom (Symbol, Interval, Crosshair, Time, Date range) with info (i) buttons. Saved named layouts keep their `layoutId`.
- **Sync "Time":** new sync key (default OFF) aligning the right-edge bar time via `applyRightEdgeTime()` / `broadcastRightEdge()`; Date range still mirrors exact scroll/zoom.
- **Floating draw toolbar:** draggable white pill inside the chart (handle + tool buttons), ⚙ editor with all 24 tools (minimum 1), position/tools persisted in `am-fast-drawbar-v1` and clamped on resize.
- **Topbar cleanup:** removed the chart price square, the "Charts" count select (the layouts panel replaces it), the Gap slider, and the Yahoo feed badge. News/Portfolio/Calendar/Alerts/Replay/Pine Editor moved into a new **Extra ▾** dropdown (clamped to the viewport on phones).
- **Pane edge drag replaces Gap:** dragging the boundary strip between two adjacent charts redistributes their space (only for 1×1-cell layouts; 5% minimum per track). Verified live: a 2-chart layout went from 50/50 to 41.48% / 58.52%.
- **AI Screener:** new **🤖 AI Screener** topbar button and panel. The engine is the Chartink Technical Analysis Scanner preset for now (linked: https://chartink.com/screener/copy-copy-stockman1). Custom text conditions (`price > N`, `change > N%`, optional ignored symbol prefix) are intersected over real watchlist quotes; "Scan now" runs a scan and "Auto every 5 min" repeats it while the market is open in IST. Chartink itself is not scraped (its bot protection is respected).
- **Verified live (Chrome, localhost:5173):** no fresh console errors; timeframe menu switches to 1H and back to 5m; Extra menu lists the six moved buttons and stays inside a 390×844 viewport; layouts sync switch toggles `symbol` and the info button toasts "Symbol: Same stock or index on every chart"; drawbar min-1 rule toasts and keeps the last tool; dark theme styles the Extra menu; mobile has no horizontal overflow and the drawbar stays inside the chart.
- **Docs:** README (timeframes, layouts, floating drawbar, AI Screener) and HOWITWORKS (§4 timeframe table, §8 panes, §10.5 sync, §11.1 drawbar, §13.2 AI Screener, §14 storage) updated.

## Iter 55 - AI Screener opens its own window

- **Change:** the 🤖 AI Screener topbar button now opens a modal window instead of an inline topbar dropdown. The window (`#ai-scan-modal`, `.modal-card.ai-scan-card`) has a title bar ("AI Screener", subtitle, × close), the Chartink preset link, the conditions textarea, Scan now / Auto every 5 min, and the results line, over a dimmed backdrop. It closes with ×, Escape, or a backdrop click, and it is full-screen on phones like the other modals.
- **Code:** index.html moves the markup next to the other modals; app.js removes `#ai-scan-panel` from `topPanelSelectors` and adds `openAiScan()` / `closeAiScan()` (opening also closes any open topbar panel); style.css adds `.ai-scan-card` / `.ai-scan-body` (dark theme comes from the shared `.modal-card` rules).
- **Verified live (Chrome, localhost:5173):** clicking AI Screener shows the centered window (full-screen under the 820px breakpoint), `price > 1000` still matches against live quotes, and × / Escape / backdrop all close it with no console errors.
- **Docs:** README and HOWITWORKS §13.2 updated.

## Iter 56 - AI Screener full-screen workspace, resizable stock information

- **AI Screener is now a big screen:** clicking 🤖 AI Screener opens a full-viewport workspace that overlays the home page without navigating. Wide screens use two columns (conditions editor on the left, matches on the right); phones stack them. The header keeps × / Escape / backdrop close, the Chartink preset link, the conditions textarea, Scan now and Auto every 5 min.
- **Richer results:** matches are listed as rows with the symbol, live price and day change (green/red), plus a status line ("Scanned N watchlist symbols against M conditions") and a "X of Y stocks" counter. Clicking a match loads that symbol on the chart and closes the workspace. Unrecognized condition lines are still reported in the status line.
- **Stock information resizing fixed:** the resizer below the watchlist was `display: none` on screens under 820px (the common case), so the stock data box could not be resized. It is now shown in the mobile drawer too (16px touch target), the detail box keeps `--side-detail-h` there, the grip is drawn as a visible handle, and the separator is focusable with ↑/↓ keyboard resizing (12px steps, 90–360px). Drag and the Settings slider still persist `sideDetailH` in `am-fast-chartsize-v1`.
- **Verified live (Chrome, localhost:5173):** at 800×600 the AI workspace covers the full viewport (800×600) and at 1280×800 it is full-screen with 420px / 860px columns; `price > 1000` rendered "7 of 10 stocks" (13 matches at 1280 with the full watchlist); clicking NIFTY loaded it on the chart and closed the screen. The detail resizer drag changed the box from 105px to 155px and the arrow key to 143px (persisted), with no console errors.
- **Docs:** README (AI Screener, watchlist resizing) and HOWITWORKS (§13.2, §19.1) updated.

## Iter 57 - Chartink-style screener conditions

- **Condition language:** the AI Screener now parses Chartink-style clauses instead of the single `price > N` line. Supported subset: optional `{segment}` (`{cash}`/`{nse}` = all, `{SYMBOL}` narrows the scan, numeric Chartink IDs are noted as unmapped), optional parentheses, comparisons (`>`, `<`, `>=`, `<=`, `=`, `==`, `!=`) between a value and a number, joined by `and`/`or` with the usual precedence. Values: `latest close`, `close`, `price`, `latest price`, `1 day ago close`, `previous close`, `latest change`, `change`.
- **Implementation:** `aiTokenize()` + `parseAiCond()` (recursive-descent parser) build an expression tree; `aiFieldValue()` resolves it against the live quote store (price, previous close, day change) and `aiEval()` evaluates per symbol. Indicator clauses (`sma`, `ema`, `rsi`, `volume`, `open`, `high`, `low`, …) are recognized but reported as unsupported (the app keeps only price/previous close per symbol), so a scan never pretends to have run.
- **UI:** the hint and placeholder show real Chartink clauses, e.g. `( {cash} ( latest close > 1000 and 1 day ago close < latest close ) )`.
- **Verified live (Chrome, localhost:5173):** `( {cash} ( latest close > 1000 and 1 day ago close < latest close ) )` parsed and matched 4 of 10 stocks; `latest close > 2000 or latest close < 10` matched 4; `1 day ago close > latest close` matched the 5 falling stocks; `{RELIANCE} ( latest close > 100 )` scanned only RELIANCE; `latest volume > 100000` and `daily rsi ( 14 ) > 60` reported unsupported; `latest close >` was reported as unrecognized; the old `price > 1000` form still works; no console errors.
- **Docs:** README and HOWITWORKS §13.2 updated.

## Iter 58 - Drawing select popup, Chartink clause parsing, resizable stock info, icon rail, search popup, day/night toggle

- **Click a drawing to edit it:** with the Select tool, a click on a drawing now fires `onDrawingSelect` (chart.js) and starts a body drag at the same time, so it can be moved immediately. The app opens the drawing settings popup beside it.
- **Drawing popup:** movable (drag its title bar), with Points color, Line color, Weight (applied to lines/shapes in `_paintDrawings`, 1–5), Opacity, Duplicate, Lock and Delete. Every drawing paints circles at its anchors (first/last for brush paths) using `pointColor`.
- **Draw palette movable too:** `#draw-palette` got a header (`#draw-palette-head`) and can be dragged like the editor through one shared `makeFloatingDraggable()` helper.
- **Chartink clause parsing hardened:** the tokenizer now accepts `,`, `*`, `/`, `+`, `-`, `^`, quoted strings and a trailing `).`, and comparisons support arithmetic on either side (`latest close > 1 day ago close * 1.02`). Function clauses (`daily sma ( close,20 )`, `daily macd line ( 26,12,9 )`, `daily ^3723('length'='260','output'='val')^`, …) parse as field names, so the long pasted scan reports "Not available in this app: …" instead of "Unrecognized". `daily close` / `weekly close` alias to the live price.
- **Stock information resizing fixed for real:** the resizer moved above the stock info box (it was at the very bottom of the sidebar and hidden below 820px), dragging up grows the box, ↑/↓ work when it is focused, double-click resets to 155px, and the detail height is honored in the mobile drawer. Verified 143 → 183 (drag) → 171 (key) → 155 (reset).
- **Drawing rail restyled:** the left rail is now a TradingView-like icon strip (inline SVG line icons, 40×40 rounded buttons, group separators) instead of emoji glyphs, keeping the same tool ids.
- **Search popup restyled:** result rows show a colored initials logo, symbol, company name, Stock/Index tag, exchange and exchange badge; filter pills are rounded (All/NSE/BSE/MCX/Indices); the popup is wider (720px).
- **Day/night toggle:** a ☾/☀ button at the top right switches the interface theme instantly (same state as Appearance → Interface, persisted in `am-fast-chartsize-v1`). The accent picker still recolors UI chrome outside the chart.
- **Verified live (Chrome, localhost:5173):** popup opens on click, drawing moved by drag, color/weight/duplicate/delete applied, editor and palette both dragged; the full pasted Chartink scan reports unsupported fields; arithmetic conditions evaluate; rail renders 8 tool buttons + 14 SVG icons; search rows show RELIANCE / Reliance Industries / Stock / NSE; theme toggles dark ↔ light and persists; no console errors.
- **Docs:** README (drawings, appearance, AI screener) and HOWITWORKS (§11, §13.2) updated.

## Iter 59 - AI Screener runs indicator conditions on real daily history

- **Goal:** make Chartink indicator clauses actually work instead of only being reported as unsupported.
- **History pipeline:** `runAiScan()` detects when a clause needs more than the live quote (`aiNeedsHistory`), then fetches daily candles for the scanned symbols from `/api/candles?symbol=…&tf=1D&range=2y` with 5 parallel workers, showing progress ("Fetching daily history… 12/822") in the status line. Results are cached for 15 minutes (`aiHistCache`, capped at 900 symbols), typing a new condition cancels the in-flight scan (`aiScanSeq`), and symbols without history are skipped and counted.
- **Indicators:** daily candles are used directly and weekly bars are built by grouping them (`aiWeeklyFromDaily`). `aiAtomAt` evaluates `sma`, `ema`, `wma`, `rsi` (Wilder), `macd line`/`macd signal`, `supertrend` (ATR-based, cached per series), `max`/`min`/`highest`/`lowest` and `atr`, for `daily`/`weekly` series and `N days/weeks ago` offsets, with open/high/low/volume. The last bar's close is patched with the live quote before evaluation.
- **Quote fast path:** `latest close`, `previous close` and `latest change` still evaluate instantly while typing; history scans run on Scan now or the 5-minute auto timer.
- **Server:** `/api/candles` accepts an optional `range` override (`realCandles(sym, tf, signal, rangeOverride)`), so the screener can request 2 years of daily bars while the chart keeps its defaults.
- **Fixed while testing:** the first SuperTrend implementation never flipped direction (0 flips over 495 bars); it was replaced with the standard final-band algorithm (13 flips on RELIANCE, line above price in the current downtrend).
- **Verified live (Chrome, localhost:5173):** `range=2y` returned 495 daily candles; `daily rsi ( 14 ) > 50` matched 4/10, `weekly close > weekly sma ( close,20 )` 6/10, `daily volume > 0 and daily close > 100` 8/10 (indices have no volume), `daily supertrend ( 10 , 3 )` split 5/5 above/below close, `daily max ( 260 , daily high ) > daily close` 10/10, `daily close > daily sma ( close,20 )` 0/10 (all ten were below their 20-day average, checked independently), and custom `^…^` formulas still report unsupported; no console errors.
- **Docs:** README (AI Screener, candles API) and HOWITWORKS §13.2 updated.

## Iter 60 - AI Screener skips unevaluable custom formulas instead of blocking

- **Change:** a Chartink clause containing a custom `^…^` formula no longer stops the whole scan. The comparison evaluates false and the formula is listed in the status note ("Skipped: … (custom formulas need Chartink)"), so all other OR branches still produce matches. This is conservative: it can only miss matches, never invent them.
- **Verified live (Chrome, localhost:5173):** a compound query mixing `{cash}` wrappers, `daily sma ( close,20 )`, `macd line`/`macd signal`, `supertrend` and `daily ^3723('length'='260','output'='val')^` parsed, ran on history and reported "No stock matches all conditions. Skipped: ^3723 …"; no console errors.
- **Docs:** README and HOWITWORKS §13.2 updated.

## Iter 61 - AI Screener scans all NSE stocks (or all watchlists), with Stop

- **Universe:** the AI Screener now has an **All NSE stocks / My watchlists** select (default All NSE stocks). `/api/universe` on the server serves the official NSE equity master (`EQUITY_L.csv`, EQ/BE series, 2624 symbols), cached for a day; `aiUniverse()` caches it in the page and falls back to the union of every watchlist if the master is unavailable. `{SYMBOL}` segments narrow whichever universe is selected.
- **Stop button:** a **Stop** button appears while a history scan runs; it cancels the workers (`aiScanSeq`) and clears the progress state. Typing a new condition still cancels too.
- **Lighter scans:** symbols are evaluated as soon as their history arrives (only matches are kept in memory), concurrency is 6, and the history range is 1y, or 2y only when a clause asks for a lookback over 180 bars (`aiHistoryRange`). History cache keys include the range.
- **Verified live (Chrome, localhost:5173):** `/api/universe` returned 2624 symbols including RELIANCE; a full-universe history scan showed "Fetching daily history… 10/2624 · 1 match", the Stop button was visible and clicking it reported "Scan stopped."; a `{RELIANCE}` scan fetched exactly 1 symbol. Failed candle requests (symbols without provider data) are counted and reported in the final status.
- **Note:** quote-only conditions still run over the quoted symbols (the watchlists + open charts), since live quotes do not exist for the whole market.
- **Docs:** README (AI Screener, API table) and HOWITWORKS §13.2 updated.

## Iter 62 - AI Screener opens the chart inside the screener, filtered list on the right

- **Change:** clicking a filtered stock no longer loads it into the main chart and closes the screener. A second `AM.FastChart` is embedded in the AI workspace (`#ai-chart-canvas`) and loads that symbol from `/api/candles`, with a 5m/15m/1H/1D selector and an OHLC header. The main layout behind the screener is untouched.
- **Layout:** the workspace is now conditions · chart · matches on wide screens; under 1150px the chart shares the top row with the conditions and the matches move to a full-width row below; on phones everything stacks. Verified live at 1280×800, 1000×700 and 390×844 with no vertical overflow.
- **Details:** the embedded chart gets its own keyboard focus guard (`isActive`), so arrow keys do not pan the main chart while the screener is open; the theme/accent/timezone follow the app settings, and the empty state shows loading/error text over the chart area.
- **Docs:** README (AI Screener) and HOWITWORKS §13.2 updated.
## Iter 63 - Fix blank screener chart

- **Bug:** clicking a filtered stock loaded candles into the embedded screener chart, but the area stayed blank white. `FastChart.setData()` only marks the chart dirty; the main panes are painted by the app's single `loop()`, which did not include the screener chart.
- **Fix:** `loop()` in `app.js` now also draws `aiChart` when it is dirty and `#ai-scan-modal` is open. `MARKETVIEWER.screenerChart()` exposes the embedded chart for verification.
- **Verified live (Chrome, localhost:5173, after restarting the server):** selected RELIANCE from a scan; the canvas sampled 40,000 opaque pixels across 33 unique colors in the center region, the header showed RELIANCE, the empty overlay was hidden, and there were no console errors.
- **Docs:** README (AI Screener) and HOWITWORKS §13.2 updated.
## Iter 64 - Text tool fix, popups reopen where closed, synced light/dark themes

- **Text drawing tool:** clicking the chart with the Text tool created the inline input, but the canvas then stole focus on mouse release; the empty blur committed and removed the input before anything could be typed. The chart now prevents the pointerdown default in text mode, Enter commits and Esc cancels, and an empty blur only drops the input while keeping the tool active.
- **Popup positions:** movable popups (`#drawing-editor`, `#draw-palette`, `#chart-tools-panel`, `#ind-settings-editor`) now share `makeFloatingDraggable()`/`startPopupDrag()` with position persistence in `am-fast-popup-pos-v1`. Drags start from the rendered rect (no jump for CSS-positioned panels) and save on release; closing also remembers the position, and each open path restores it with `applyPopupPos()` (clamped inside the chart). `showDrawingEditor()` and the indicator settings editor use the saved spot instead of jumping back to their anchor/button spot after the first close.
- **Theme sync:** `reconcileThemeSync()` keeps interface and chart themes paired — Light interface uses a light chart palette, Dark uses a dark one, remembering the last palette picked for each side (`lastLightChartTheme`/`lastDarkChartTheme`). The day/night toggle, Interface segment, chart swatches, `MARKETVIEWER.setTheme()`, and named layouts all move both together; Reset is now Midnight + Dark. The embedded screener chart follows theme changes too.
- **Verified live (Chrome, localhost:5173):** text click prevented default and kept focus; empty blur removed the input but kept the Text tool; typing "Hello test" + Enter created the drawing and opened its editor. Palette/editor/chart-tools/indicator popups reopened at their dragged positions, and the palette position survived a reload; a first drag of the bottom-anchored chart tools panel moved exactly +60/-20px. Theme toggles switched chart + interface together (Paper ↔ Ocean remembered per side, canvas background pixels matched), with no console errors.
- **Docs:** README (Themes, Drawings) and HOWITWORKS (§9 themes, §11 drawings, §14 storage) updated.
## Iter 65 - Visible crosshair; indicator lines no longer vanish at fractional window starts

- **Crosshair visibility:** both crosshair lines were drawn at the palette alpha (~0.35) with a short 4/4 dash, which is nearly invisible on light palettes (and faint on dark ones). `draw()` now derives a fixed 65% opacity from the theme's crosshair hue, uses a 6/4 dash, and extends the horizontal line across the full plot height instead of only the price pane.
- **Indicator lines disappearing (from the user's screen recording):** EMA/RSI and the other line series flickered in and out while panning/zooming. Root cause: since `visible()` keeps `start` fractional (exact zoom anchoring), `_line()` began its loop at that fractional index, so every `arr[i]` read `undefined` and the line was skipped — visible only when the fraction happened to be 0. `_line()` now floors/ceils its bounds, and the Ichimoku cloud's reverse loop uses the integer `from`/`effEnd` bounds. Histogram series (Volume/MACD) were unaffected because they already loop over the floored `from`.
- **Verified live (Chrome, localhost:5173):** after wheel zooming to a fractional window start (280.116), EMA 20/50 and RSI paint correctly (screenshot checked, 856 fast-EMA and 2140 slow-EMA colored pixels); the horizontal crosshair pixel row differs strongly from the background on the Daylight palette.
- **Docs:** README (Charts) and HOWITWORKS §8 updated.
## Iter 66 - Crisp crosshair lines in dark themes (half-pixel snapping, 75% opacity)

- **Bug:** in dark themes the crosshair lines were still barely visible. At 65% the horizontal pixel row measured only ~83/255 grey on black: the snapped bar-center x and the mouse y are fractional, so each 1px line straddled two pixel rows/columns and lost half its coverage.
- **Fix:** crosshair lines are drawn at 75% opacity and snapped to half-pixel coordinates (`Math.round(v - 0.5) + 0.5`), so each line lands fully on one pixel row/column.
- **Verified live (Chrome, localhost:5173, Midnight theme):** horizontal line pixels measure 191/255 grey on black (was ~83), the vertical column's peak luminance is 573 (191 per channel) with the neighbouring column completely dark, and a screenshot shows both dashed lines clearly across the chart.
- **Docs:** HOWITWORKS §8 updated.
## Iter 67 - Drawing line color actually applies to line segments

- **Bug:** changing a drawing's Line color in the settings popup stored the new color but trend lines kept painting the default blue. The `seg()` helper defaulted its color parameter to the palette drawing color, and trend/ray/pitchfork segments call it without an explicit color.
- **Fix:** `seg()` now defaults to the current drawing's color (`_currentDrawColor`), so Line color recolors trend, ray, extended, pitchfork, and default segments. Fib mid-levels previously hardcoded light blue (`rgba(79,195,247,0.55)`); they now use the drawing hue at 55% alpha via a `withAlpha()` helper.
- **Verified live (Chrome, localhost:5173):** with Line color set to `#ff00ff`, sampled pixels near the strokes found magenta on the trend line (18px in a 7×7 window), the pitchfork median (26px), and the fib 50% level (43px across samples) — previously 0 magenta pixels on the trend line.
- **Docs:** HOWITWORKS §11 updated.
## Iter 68 - Solid white/black crosshair; theme sync hardened against stale custom backgrounds and corrupted remembered themes

- **Crosshair:** lines are now solid pure white on dark palettes and pure black on light palettes (chosen from the resolved palette lightness, so custom backgrounds are respected), keeping the half-pixel snapping from Iter 66.
- **Background stuck black:** theme-sync decisions used the palette lightness *with* custom-color overrides applied — a dark custom background makes every palette report "dark", which corrupts the remembered light/dark chart themes (`lastLightChartTheme`/`lastDarkChartTheme`) and can pin the background black in Light mode. Sync now uses each palette's own lightness, validates remembered themes against the requested side, and drops just the custom `bg` override when it would pin the background to the wrong side.
- **Verified live (Chrome, localhost:5173):** Midnight hover row pixel [255,255,255] vs [0,0,0] off-line; Daylight hover row [0,0,0] vs [255,255,255] off-line. With a custom black background set, toggling to Light drops that override and shows a white background (Daylight), toggling back restores Midnight/black. Seeding swapped remembered themes (`lastLightChartTheme=midnight`) in storage and reloading heals to Daylight with a white background.
- **Docs:** README (Charts) and HOWITWORKS (§8 crosshair, §9 theme sync) updated.
## Iter 69 - Dotted crosshair, full chart parity in the AI Screener, local-model AI chat

- **Crosshair:** solid pure lines replaced with dotted lines (2/4 dash) in pure white/black at 65% opacity, keeping half-pixel snapping — softer than solid, still clearly visible (dark: 166 grey on black on-dots, 0 in gaps; light: 89 grey on white, 255 in gaps).
- **Screener chart parity:** the embedded chart now has all 18 timeframes (seconds disabled, grouped), chart-type selector, built-in indicator chips (EMA/VWAP/Supertrend/BB/RSI/MACD/SMA200/Volume), grid/last toggles, and drawing tools (select/trend/hline/vline/rectangle/fib/brush/text + clear). A pseudo-pane (`aiPane`) runs through the shared `recomputePane()` pipeline; drawings go through `applyDrawings()` into the shared per-symbol store, and the drawing editor popup reparents into the screener modal (`showDrawingEditor` picks its surface from `p.isScreener`); popup drag bounds follow the element's current parent.
- **AI Chat:** one shared drawer (`#ai-chat`) opened from the home topbar (💬 AI Chat) and from inside the screener. **Load local model** imports WebLLM from jsDelivr and creates a browser-local engine (Qwen2.5 0.5B default, TinyLlama 1.1B option; WebGPU, cached after first download). Context follows the chart in front (screener symbol/timeframe/conditions or active home pane, live price/day-change, last RSI/EMA/MACD). Without a loaded engine it answers from built-in rules over the same live data and says so.
- **Verified live (Chrome, localhost:5173):** dotted crosshair pixel checks in both themes; screener chart loads 1H (148 bars), switches type to Line, EMA/RSI chips populate series (148 samples), a trend drawing opens the editor reparented into `#ai-scan-modal` and recolors; chat answers price/RSI/screener questions from both entry points with live data; Load model reaches WebLLM "Start to fetch params" (WebGPU present; full download continues on first use). No console errors.
- **Docs:** README (AI Screener parity, new AI Chat section) and HOWITWORKS (§8, §13.2, §13.3) updated.
## Iter 70 - Save named screeners (+ restore last-used conditions)

- **Saved screeners:** a **My screeners** section in the AI Screener panel lets you name the current conditions (+ universe + Auto setting) and Save (`am-fast-screeners-v1`). Clicking a saved name reloads its conditions/universe/auto state and re-scans; × deletes it; saving the same name updates it. Empty name/conditions are rejected with a toast.
- **Last-used state:** conditions and universe persist on every edit (`am-fast-screener-state-v1`) and are restored when the app loads, so reopening the screener shows your last setup.
- **Verified live (Chrome, localhost:5173):** saved "My EMA Test" (`daily close > daily sma ( close,20 )`, watchlist universe) — stored correctly with toast; clearing the editor and clicking the saved name restored conditions + universe and started a scan; re-saving the same name updated the conditions; deleting emptied the list; after a reload the last-used conditions/universe were restored.
- **Docs:** README (AI Screener) and HOWITWORKS §13.2 updated.
## Iter 71 - Smooth drawing drags: continuous anchor times instead of bar snapping

- **Bug (from the user's screen recording):** while moving a trend line, the line jumped in whole-bar steps instead of following the cursor. `_anchorFromXY()` rounded the cursor's fractional bar index to the nearest bar timestamp, so endpoint drags quantized to bar times and body drags computed their offset from two quantized anchors.
- **Fix:** `_anchorFromXY()` now returns the continuous timestamp at the fractional bar slot via `timeAtFloat()` (the exact inverse of `_floatIdxForTime()`), so drags track the cursor pixel-for-pixel at any zoom. Virtual slots beyond the data still extrapolate with the average bar step. Bar/OHLC snapping now happens only when Magnet is on, which is what that toggle is for.
- **Verified live (Chrome, localhost:5173):** dragging an endpoint in 2px steps advanced its time by ~67s per step (fractional bars; previously 300s bar jumps, 9 of 10 samples off bar timestamps); body-drag midpoint tracked the cursor exactly (+3/+2px per step); with Magnet on, the endpoint still snaps exactly to a bar's OHLC. No console errors.
- **Docs:** HOWITWORKS §11 updated.
## Iter 72 - Video bug pass: chat hang timeout, universe match prices, small-listing chart fit

Reviewed the user's full AI Screener recording (scan → match browsing → drawings/colors → indicator chips → AI Chat model load/send → home) and fixed everything it showed:

- **Chat reply hangs forever:** after sending a message with the local model loaded, the assistant bubble stayed at "…" for 40s+ with no way out. Replies now stream token-by-token with a 60s deadline (`chatModelAnswer`); on timeout generation is interrupted, partial text is kept with a note, otherwise the answer falls back to the live-data rules. The chat input's scrolled placeholder clip is also reset on open/send.
- **Match rows show "—" for most universe stocks:** only watchlist symbols have live quotes, so universe matches had no price/change. The history scan now captures each fetched symbol's last close/day change (`histQuotes`) and `aiPaint()` falls back to it. Verified: GAEL shows 140.86 (+4.04%) and MONOMARK 94.68 (+7.33%).
- **Tiny listings render as a sliver:** symbols with <80 bars (e.g. MONOMARK, 11 bars) sat compressed at the right edge. `aiOpenChart()` now widens spacing (up to 32px/bar) for short histories so they fill more of the pane.
- **Not bugs (checked in the recording):** indicator chips turning off mid-video was the user toggling them while the model loaded; the disconnected candle cluster is the new listing's own early bars; the long black stretches are panning into empty time/price space.
- **Docs:** README (AI Screener) and HOWITWORKS (§13.2, §13.3) updated.
## Iter 73 - Per-screener match cache

- **Change:** each saved screener now caches its own matches (and the price/change shown per row) inside its record in `am-fast-screeners-v1`. Loading a saved screener shows its cached matches with a "(cached results from … — Scan now to refresh)" note instead of another screener's stocks; scan rows list each screener's match count.
- **Lifecycle:** the active screener's cache is cleared when its next scan starts (`clearAiMatchesForActive`) and replaced when the scan completes (`storeAiMatchesForActive`). A stopped or failed scan leaves the cache cleared. The last scan is remembered in memory (`aiLastResults`) so saving right after scanning attaches those matches to the new screener. Editing conditions/universe or re-saving under the same name detaches/refreshes the cache, and the active screener is restored with the session state.
- **Verified live (Chrome, localhost:5173):** scanned-then-saved scr1 (10 matches, 10 quotes) and scr2 (2 matches); loading scr1 showed its 10 rows from cache and scr2 its 2 (NIFTY, BANKNIFTY), each with its own cached timestamp; re-scanning scr2 replaced only its cache while scr1 stayed at 10.
- **Docs:** README (AI Screener) and HOWITWORKS §13.2 updated.

## Iter 74 - Free hosting guide (DEPLOY.md)

- **Change:** new `DEPLOY.md` — a copy-paste deployment guide for running MarketViewer on a public HTTPS URL at **$0/year**: Oracle Cloud Always Free VM (AMD micro, Ubuntu, SSH-only ingress) running `node server.mjs` as a systemd service, behind a Cloudflare Tunnel (Option A: free random `*.trycloudflare.com` URL, no domain; Option B: named tunnel + domain ~$10/yr with `config.yml` + `cloudflared service install`).
- **Contents:** step-by-step Oracle/Node/clone/.env setup with local curl smoke tests, both tunnel options with systemd units (`marketviewer.service`, `mv-tunnel.service`), update/log/backup routines, security notes (no inbound ports, `.env` on server only, app has no login → Cloudflare Access or secret URL), honest data caveats (NSE WAF blocks datacenter IPs, Dhan unaffected), a table of the actual free-tier billing traps, and an alternatives table (home PC + quick tunnel, ARM A1, GCP e2-micro, why static hosts can't run this app).
- **Docs:** README gains a "Hosting it for free" subsection linking DEPLOY.md and a row in the Project files table.
- **Docs:** README + DEPLOY.md only; no code changes, no server restart needed.

## Iter 75 - Live free hosting on this PC (no card): cloudflared quick tunnel

- **Context:** the user has no card, so every cloud VM signup (Oracle, GCP, Render…) is impossible — Oracle was walked up to the signup form and abandoned there. Switched to the no-signup path: host on this PC behind a Cloudflare **quick tunnel** (anonymous free tool, no account, no billing, no expiry).
- **Setup on this machine (all outside the repo):**
  - `C:\Users\Admin\.cloudflared\cloudflared.exe` (v2026.12.2, downloaded from Cloudflare's GitHub releases).
  - `mv-server.ps1` / `mv-tunnel.ps1` — launch `node server.mjs` and the tunnel hidden; the tunnel script clears `tunnel.log` first so the log always holds the current URL.
  - Two `.vbs` launchers in `shell:startup` (`MarketViewer-Server.vbs`, `MarketViewer-Tunnel.vbs`) auto-start both at logon. (`schtasks /SC ONLOGON` as a non-admin returns "Access is denied" — the Startup folder needs no elevation.)
- **Verified live:** server listening on `127.0.0.1:5173` (PID 6340), tunnel up, public URL `https://acdbentity-doctors-overcome-role.trycloudflare.com` returned HTTP 200 with the MarketViewer page and `/api/provider` (`quotes: ism→nse→yahoo`) through the tunnel.
- **Docs:** DEPLOY.md gains a "Fastest path: your own PC (no card, no signup)" section (commands, startup-launcher table, URL-rotation rule); README hosting blurb now leads with the no-card path; Project files row updated.
- **Tradeoffs (documented):** PC must be on and logged in; quick-tunnel URL changes every restart (read it from `C:\Users\Admin\.cloudflared\tunnel.log`); Oracle section kept for 24/7 use with the card/PAYG notes.

## Iter 76 - 10-year history on all charts + dividend/split event markers

- **Change — history:** every timeframe now requests the provider's maximum window. `1D`/`1W` → `10y` (was `1y`/`5y`); the 60m-based intervals → `2y` (was `1mo`/`6mo`); sub-hour → the full 60-day cap (was `5d`/`1mo`) written as a `days:59` token that converts to `period1`/`period2`, because Yahoo **rejects** ranges longer than an interval's lookback (verified: `interval=5m&range=3mo` errors "must be within the last 60 days"). `yahooRangeParam` exists in both `server.mjs` and `data.js`; `TF_YAHOO` and `TF_MAP` mirror each other. `config.js maxCandles` 1,000 → 15,000 (the old cap was silently slicing 10y daily to ~4 years); Dhan 1D window 400d → 3650d (Dhan not configured here, Yahoo fallback unaffected).
- **Verified numbers:** 1D = 2,471 bars back to 2016-12-26, 1W = 523, 1H/2H/4H = ~2 years, 5m = 60 days (3,045), 2m = 5,723, `1M`+ = full listing history (INFY 1M = 373 bars to 1995), `&range=1y` override still returns 247 bars — history scans unchanged. All 18 TFs + override tested through `/api/candles`.
- **Change — events:** Yahoo chart requests now ask for `events=div,split`; `yahooCandlesHost` parses dividends (`t`, `amount`) and splits (`t`, `ratio`) from the same response and `/api/candles` returns them as `events` (`{dividends, splits, currency}`). `data.js` threads them through `fetchFromServer`, `parseYahoo` (direct-Yahoo fallback) and the `getCandles` cache; `app.js` calls `chart.setEvents()` on pane load and in `aiOpenChart`. When Dhan serves the candles (no corporate-action feed there), the markers are fetched from Yahoo separately inside `realCandles`.
- **Rendering (`chart.js`):** TradingView-style circles pinned to the bottom of the price pane — blue `D` for dividends, orange `S` for splits, white letter + white ring — stacked in a second lane when two events share a bar (skipped beyond two), skipped outside the visible window or a replay slice. Hover shows a tooltip (`Dividend ₹6.00` / `Split 2:1` + date, INR-aware via `events.currency`) and the cursor becomes a pointer; marker positions are rebuilt on every paint (`_eventHits`).
- **Verified live in the browser:** RELIANCE 1D loaded 2,471 bars (HUD "2471 bars"), hovering the 5 Jun 2026 marker drew the tooltip `Dividend ₹6.00 · 5 Jun 2026` with the crosshair on that bar; pixel-read the canvas to confirm the circle renders (61 blue + 30 white px behind the HUD); INFY 1M showed 64 markers (63 D + 8 S with lane stacking, `2:1 @ 1997-08-19`…), zooming RELIANCE to spacing 4 revealed a second dividend; zero console errors after a full reload; client `yahooRangeParam` unit-checked (59-day span).
- **Docs:** README (history-depth + marker bullets in Charts, `/api/candles` events row, `maxCandles` note) and HOWITWORKS (§3 candle cap 15,000, §4 table rewritten with provider-max ranges + the `days:N`/period1-period2 explanation, new paragraph on the event-marker pipeline).

## Iter 77 - Official NSE / niftyindices / AMFI data via jugaad-data (Python helper)

- **Change:** new `jugaad_fetch.py` (JSON CLI over the public-domain `jugaad-data` library, `pip install jugaad-data`, no API key) spawned by `server.mjs` (`runJd`, python/`py` probe, timeouts, JSON-only stdout). Subcommands: `stock` (NSE EQ daily bars incl. VWAP + delivery %), `index` (niftyindices daily, history to 1999), `nav` (AMFI NAV, fixed 90-day grid anchored 2000-01-01 because AMFI caps requests at ~90 days, 4-way threaded, filtered to one scheme code), `schemes` (7-day all-AMC index for search/quotes), `amcmap` (AMC name→code probe; shipped static map in `amfi-amc-map.json`, 55 AMCs, refreshed live on miss).
- **Server integration (`server.mjs`):** `realCandles` order is now MF → index EOD TFs → equity 1D/1W (NSE via helper) → Dhan → Yahoo; intraday stays Yahoo. Daily bars become 1W via new ISO-week IST `aggWeekly`, 1M–12M via monthly `aggByMonths(...,1)`. `rangeToWindow` parses `days:N|Ny|Nmo|max`. Span cache `cache/jugaad/*.json` (now gitignored) + 120 s live-tail refresh + in-flight dedupe; dividend/split markers ride a parallel Yahoo daily fetch cached 24 h. `MF-<code>` symbols (e.g. `MF-149366`) get AMFI NAV charts, quotes (latest/prev NAV), and search results (`exchange:'MF'`, client **Funds** filter + `Fund` tag). SENSEX skips the helper (not on niftyindices) and goes straight to Yahoo. `/api/provider` reports `python`/`jugaad`; startup logs helper availability.
- **Verified live:** RELIANCE 1D = NSE official, 2,477 bars, first load 3.1 s (helper cache warm), second load 10 ms; 1W = 522 ISO-week bars; `range=1y` → 247 bars; 5m still Yahoo (3,038 bars); NIFTY 1D = niftyindices 2,477 bars, 1M = 372 bars to 1996; SENSEX → Yahoo fallback; `MF-149366` 1D = AMFI NAV 1,242 bars (19.134 latest candle; 24th NAV 18.974 in quotes), 5m → explicit "NAV is published once a day" error; `/api/quotes` MF entry correct; `/api/ism/search?q=hdfc` returns HDFC equity + 6 AMFI schemes. `node --check` clean on `server.mjs`/`app.js`.
- **Docs:** README (Python requirement, data-policy bullet, `MF-` symbols, project-files rows, `/api/provider` row), HOWITWORKS (new official-EOD section after the events paragraph + MF quote/search note), DEPLOY.md (optional python3 + `pip install jugaad-data`), `.gitignore` (`cache/`, `__pycache__/`).

## Iter 78 - Breakout Scanner (score /100, patterns, weekly confirmation) + AI Screener tabs & home top-bar parity

- **Breakout Scanner (port of the user's Python `scan_stock`, extended to their feature list):** new `scanBreakout()` engine in `app.js` — 5y daily history (`aiFetchHistory(sym,'5y')`, 6 workers, progressive rows, Stop), score /100 (SMA alignment 12, Supertrend 8, exact prev-week-high breakout 10, exact prev-month-high breakout 10, 52-week breakout 12, relative volume 10 + delivery confirmation 5 from NSE `del` bars, RSI momentum 8, ADX 8, OBV 5, confirmed pattern 12); entry = close, SL = close − 1.5×ATR, T1/T2 = +2R/+3R; classifications Exceptional ≥90 / Strong ≥80 / Potential ≥75 / Watch. Exact period highs via `boPrevHighs()` (IST ISO-week/month groups, running period excluded only when it is today's). Patterns (`boAllPatterns`): Cup & Handle, Double Bottom/Top, Ascending/Descending Triangle, Flag & Pole — swing-point heuristics with pivot levels; only confirmed bullish patterns score. Weekly confirmation (weekly close > SMA20 + bullish weekly Supertrend) gates alerts; qualifying rows (≥75 + weekly) create deduped price alerts at entry. Universe = actual watchlist lists (MF- excluded) or All NSE; symbols under 260 bars skipped. Offline unit test (functions extracted from `app.js`): synthetic breakout series → 96/Exceptional with delivery confirmation and pattern; downtrend → 0/Watch; short history → skipped.
- **AI Screener tabs + Extra Options:** side panel is now tabbed (**Screener / Breakout Scanner / Extra Options**, `setAiTab()`). Extra Options mirrors the circled home parameters: News (screener-chart symbol) / Portfolio / Calendar buttons (modals raised to z-index 210 so they open over the workspace), Alerts/Replay/Pine (close workspace, trigger the home control), engine toggle (My chart / TradingView for the home chart), live price/source pill (`#ai-source-badge`, `paintAiBadge()` + `aiChartInfo`), Gap slider, and the active alerts for the screener symbol. This is the user-confirmed placement ("AI Screener tab + home top bar").
- **Home top bar:** the six feature buttons (News, Portfolio, Calendar, Alerts, Replay, Pine Editor) are now direct top-bar buttons instead of the hidden "Extra ▾" dropdown; added the real `#source-badge` price pill (it previously had no DOM element, so `paintBadge()` was a no-op) and a **Gap** slider (`#layout-gap`) sharing `applyPaneGap()` with the screener slider (CSS var + `savedSize.paneGap` + both slider/label sync).
- **Docs:** README (AI Screener bullets: tabs, top-bar controls, Breakout Scanner scoring/patterns/alerts), HOWITWORKS §13.2 (tabs, `boPrevHighs`, scoring table, pattern detectors, weekly confirmation, Extra Options wiring).

## Iter 79 - Permanent per-symbol drawing store (server dictionary) + Delete/Backspace removes the selected drawing

- **Change (server):** new permanent drawing store in `server.mjs` — a dictionary keyed by stock symbol (`{ RELIANCE: [drawings…], … }` plus the shared sync array) persisted to `drawings-store.json` (runtime-created, gitignored user data), loaded at startup. `GET /api/drawings`, `PUT /api/drawings {symbol, drawings}` (empty array deletes the key — drawings stay until deleted), `DELETE /api/drawings?symbol=X`, `PUT /api/drawings/sync`. Incoming drawings are whitelisted to the fields `chart.js` uses (`kind`, finite `{t,p}` anchors `a`/`b`/`c`, `points`, `text`, `color`, `pointColor`, `width`, `opacity`, `locked`); symbol regex `^[A-Z0-9&^._-]{1,24}$`, 2 MB body cap, ≤2000 drawings/symbol.
- **Change (client):** `saveDrawings()` / `saveSyncDrawStore()` still write localStorage first, then debounce a server `PUT` (`pushDrawingsToServer()` / `pushSyncDrawingsToServer()`, also on sync-disable). Startup hydration fetches `/api/drawings`: server entries overwrite the local dictionary, local-only symbols migrate up, a non-empty server sync array wins, panes refresh via `loadDrawingsForPane()`; server-unreachable falls back to localStorage.
- **Delete/Backspace:** `chart.js` now tracks the last clicked drawing (`_selDraw`, set on select-tool hit, cleared on empty-space click / `setDrawings()` / Alt-click) with a `deleteSelectedDrawing()` method. The app keydown handler deletes the selection on **Delete**/**Backspace** (no field focused — contentEditable included in the guard — no modifiers): the editor's drawing when the editor is open (`deleteEditedDrawing()`, one undo step), else the chart-in-front selection. Escape closes the editor but keeps the selection. The editor's existing Delete button is unchanged.
- **Verified:** API test (PUT sanitizes unknown fields/bad anchors, bad symbol → 400, DELETE removes the key, sync PUT/GET, file persisted to disk, test data cleaned up). Browser test with synthetic pointer events on the real chart: trend line created (0→1, applies to server sync store), select-click opens editor + sets `_selDraw`, Escape closes editor keeping selection, **Backspace** deleted it (1→0); recreated, **Delete** deleted via editor (1→0), **Ctrl+Z** restored (→1), select + Delete cleaned up (→0). Server state after: `sync: 0`, dictionary intact (RELIANCE:2 INFY:3 NIFTY:18 BSE:1 JSWHL:2 — the user's pre-existing local drawings migrated to the server on first load). Also live-verified the Iter 78 Breakout Scanner in the same session: at min-score 60 with weekly confirmation required, rows painted progressively (ACUTAAS 73 Double Bottom ✓ pivot 4130, APL LTD 73 Double Bottom ✓, AEGISLOG 69 Cup & Handle ✓, AJAXENGG 67 rel-vol 2.67×, AARTIPHARM 63) with entry/SL/T1/T2 — full 933-symbol first run continues in the background-cache (server span cache warmed; user can re-run).
- **Docs:** README (Drawings persistence bullets, keyboard table row, API rows, `drawings-store.json` file row), HOWITWORKS §14 (permanent store + delete-selection mechanics; corrected the "not sent to the server" note for drawings).

## Iter 80 - Video bugfix: quote race poisoned the last bar (blank/flattened charts), robust price scale, ended-series handling

- **Video reviewed:** `20261225-0427-12.1252862.mp4` (3:06, frames extracted at 3 s intervals + full-res crops). Shown: rapid watchlist clicking with charts going blank or flattened to a sliver (SANSERA, IOB for ~40 s, PFC, HEG), full-height spike lines at the right edge, "Loading candles…" stalls, and "Live data unavailable — yahoo: empty series" overlays for JBCHEPHARM and HEG.
- **Root cause (reproduced in-browser):** a symbol-switch race in `applyQuoteToPanes()`. `loadPane()` sets `p.symbol` immediately but replaces `p.candles` only after the fetch; a quote poll for the new symbol landing in that window passed the symbol guard and rewrote the *previous* symbol's last bar in place (`cur.h = max(cur.h, q.price)`), which also poisoned the shared `data.js` cache array — so the damage stuck across symbol switches. Exhibit adopted from the video: IOB's last bar became O/L 27.79 with H/C **171.86 = FIRSTCRY's price** (full-res crop), stretching the axis to ~190 and flattening all candles; panning the poisoned bar out of view made the chart "heal", matching the video's flickering. Reproduced deterministically: flip `p.symbol` mid-flight + `pollQuotes(true)` → bar h 27.79 → 171.86, scale mx 182.
- **Fixes (`app.js`):** `p.loading` flag set in `loadPane()` until the new symbol's candles land (cleared only on success) — quotes never touch bars while loading; a 0.5×–2× sanity band vs the bar's close (plus the existing staleness guard); and the last bar is now *replaced by a copy* in a fresh array instead of mutated in place, so the candle cache can't be poisoned. Verified: same repro now leaves the bar untouched (h stays 27.79, scale 27.16–27.93), and a rapid-click + pan/zoom torture run (IOB/TCILTD/FIRSTCRY/PFC with full polls) renders normally.
- **Robust price scale (`chart.js`):** mirroring the 98th-percentile volume ceiling, the autoscale now ignores bars beyond 4× the visible median close (rare ones only, <10% of the slice) for min/max — they still draw clipped. Verified by injecting a ₹99,999 outlier bar: scale mx stayed 27.93 instead of exploding.
- **Ended Yahoo series (HEG/JBCHEPHARM):** verified these are real data limits, not server bugs — Yahoo returns meta with zero timestamps (HEG intraday series ends 2026-09 although NSE daily trades to 2026-12-24; JBCHEPHARM ends 2026-07-16 on both, delisted/merged). Server now retries an empty window once ending at `regularMarketTime` (Yahoo 422-refuses historical intraday, so this degrades to the honest empty-series error), and the error overlay gains a **View daily (1D) chart** button (intraday failures only) that opens the official NSE daily chart — verified: HEG 5m error → click → 2,467 daily bars. The error overlay is also now hidden as soon as a new load starts (it previously lingered over the next symbol's chart), and a failed load keeps `p.loading` set so stale-symbol bars stay protected.
- **Docs:** README troubleshooting (View daily button), HOWITWORKS (quote→bar mutation guards in §5, robust price scale in §8, ended-series retry in §4).

## Iter 80.1 - Top-bar Menu → six full-page features (dark-mode + mobile fix) + ~20× faster AI Screener / Breakout scans

- **Menu button + full-page areas:** the six home features (News, Portfolio, Calendar, Alerts, Replay, Pine Editor) now live behind one top-bar **⋮ Menu** button (`#extra-menu-btn` → `#extra-menu`). Each option opens its own full-screen area instead of a small dropdown: News/Portfolio/Calendar reuse `#news-modal` / `#pf-modal` / `#cal-modal` with the new `feature-page` class (fixed `inset:0`, z-index 210, full-viewport flex card with centered body); **Alerts** (`#alerts-page`, z 300) re-hosts the real `#alerts-section` in `#alerts-page-body` (comment placeholder kept in Settings, section moved back on close — same DOM/listeners); **Replay** (`#replay-page`, z 300) shows active symbol/tf, bar count, start-bar slider, speed (0.5×–8×), Start → `enterReplay(idx)` + synced `#replay-speed`, Exit → `leaveReplay()`; **Pine Editor** (`#pine-panel`, z 300) becomes a full page (templates, saved chips, Run). All close via ×/Close or `Escape`.
- **Dark mode + mobile bugfix:** `body.ui-dark` rules for `#extra-menu-btn` (light text `rgb(209,212,220)` on the dark topbar; was unreadable), the menu panel, and every `.feature-page`; `#extra-menu-btn` moved to the front of `#tb-strip` (right after the mobile Watchlist drawer button) so it's reachable at 390 px without horizontal scrolling; `placeExtraMenu()` uses `position: fixed` from the button rect clamped to the viewport; `.feature-page-head` keeps title + close on one line on phones (only Pine wraps). Also fixed breakout `.bo-row` text overflowing the 300 px Matches column (`.ai-match` had `white-space: nowrap`; rows wrap now).
- **Verified (browser, zero console errors):** light/dark button colors, menu in view (`[359,50,214,286]` at 1920×937; `[8,91,214,286]` at 390×844), all six options opened pages at 0,0 covering the viewport (1920×937 / 390×844) and closed cleanly; News 12 items & search filter, Portfolio ₹12,76,88,728.10 equity with 7 rows, Calendar 147 events (US filter → 130), Alerts add/delete/tabs, Replay slider 1500/3001 → start at bar 1500, step 1501, play 1511, stop restores full chart, Pine default EMA Cross + RSI → Run gives 2 plots, chip save/delete.
- **Scan bottleneck:** every scan symbol hit `/api/candles` → `realCandles` → `jdStockCandles` → Python `jugaad-data` (~14–15 s cold per symbol, ~2.4 s tail refresh) — 2,630 NSE symbols would take hours and hammer NSE.
- **New server endpoint** `GET /api/scan-bars?symbols=A,B,C&range=1y|2y|5y` (`server.mjs`): real Yahoo **daily** bars (`yahooCandlesAny(yahooTicker(sym),'1d',range)`, query1→query2 failover), global concurrency semaphore `SCAN_CONC=16`, 15-min memory cache (`SCAN_TTL_MS`, errors 2 min, `scanMem` cap 8,000, in-flight dedupe), max 80 validated symbols/request, compact bars `[t,o,h,l,c,v,del|null]` rounded 2 dp, response `{range,count,results:{SYM:{c,p,pc,src}},errors}`; on Yahoo failure falls back to the existing official NSE disk cache (`cache/jugaad/stk-*.json`) when it covers the window; NSE/jugaad is never called for bulk. `prevClose` = actual previous daily close (`candles[len-2].c`), not Yahoo's range-start `chartPreviousClose`.
- **Client (`app.js`):** `AI_SCAN_BATCH = 30`, `AI_SCAN_BATCH_WORKERS = 4`, `aiScanRowToHist()`, `aiFetchScanBars()`, `aiPrefetchHistories(syms, range, alive, onEntry, onProgress)`; loaded entries populate `aiHistCache` (15-min TTL, `AI_HIST_MAX = 3600`) so repeat scans / tab switches reuse them; a failed batch falls back to per-symbol `aiFetchHistory()`. `aiCtx()` now prefers `hist.price` (the row's `p`, latest traded price returned with the bars) over the watchlist quote so results never depend on quote-poll timing. `runAiScan` streams partial Matches via `aiPaintRows()` (~350 ms throttle, status "Scanning daily history… done/total · N matches", final "Done in N s"). `runBreakoutScan` now scans **2 years** (~495 bars — still ≥260-bar minimum, SMA200, 252-bar high, 20+ weekly-confirm weeks) via the batch loader, streams `boPaint` (~450 ms throttle), and reports "Done in N s: scanned 2630 symbols (2y daily + weekly confirmation required)…".
- **Measured:** server bench (`bench-scan.mjs`): 30-symbol 2y batch 400 ms cold / 36 ms warm; full 2,630-symbol 2y universe **20.6 s cold** (88 batches, 2,630 ok, 0 failed, 51 MB) and **0.76 s warm**. Browser: Breakout all-NSE first run 21.8 s (later cold 6.9–9.2 s, warm 1.6–3.7 s, 10 matches at score ≥ 75); AI Screener `latest close > latest sma(close, 50)` + `latest rsi(14) > 60` all-NSE 24.4 s cold (235 matches), 0.45 s warm; `latest close > latest sma(close, 200)` + `latest rsi(14) > 55` 6.4 s cold with 88 `/api/scan-bars` requests / 53.4 MB and 284 matches, 1.05 s warm; saved `STOCKMAN@24` rescan 208 matches in 0.8 s with zero network requests.
- **Docs:** README (new "Top-bar Menu (full-page features)" section, scan-bars endpoint row, Breakout Scanner 2y/batched text, Alerts/Calendar/News/Replay/Pine entry points, mobile bullet); HOWITWORKS (§13.2 batched history loader, 2y breakout pass, `/api/scan-bars` server block, Top-bar Menu + full-page feature mechanics, §19.1 mobile note).

## Iter 80.2 - Add scan stocks (matched or filtered out) to any watchlist / new watchlist + phone layout fix for AI Screener

- **Watchlist API (`watchlist.js`):** new `addToList(id, symbols)` — appends to the list with that id without switching the sidebar's active list (falls back to the active list), parses/dedupes against the target, enforces the 1,000-symbol hard cap, creates price entries, persists via `_save()` and refreshes rows only when the target is active. Returns `{list, added, existing, skipped, capped, invalid}` so callers can report exact counts.
- **Matches bar (`index.html`, `style.css`, `app.js`):** above the Matches list, `#ai-wl-bar` holds `#ai-wl-source` (Matched (N) / Filtered (N) — the scan-evaluated stocks excluded by conditions, or by breakout score/pattern/weekly; Filtered is disabled as "Filtered (…)" until the scan completes), `#ai-wl-target` (every list with count + "＋ New watchlist…"), `#ai-wl-add` ("＋ Add N to watchlist") and `#ai-wl-status`. Light + dark styles; source sizes to content (≤48%), target takes the rest; titles mirror the selected option so truncated long list names are readable on hover.
- **Scan bookkeeping:** `runAiScan()` keeps `matched` and `rejected` sets; `runBreakoutScan()` splits evaluated rows into `results` / `filtered` (stocks under 260 bars remain `skipped`, load failures and eval errors unclassified); `aiPaint(..., filtered)` and `boPaint(..., filtered, complete)` call `aiSetResults()` which republishes counts and calls `aiWlRefresh()`. Saved screeners persist `filtered` next to `matches` (`clearAiMatchesForActive()` drops it, `storeAiMatchesForActive()` / `aiLastResults` carry it); `aiPaintCachedMatches()` and `applySavedScreener()` restore it. Target options rebuild only on demand (`aiWlRefresh(true)` on openAiScan / setAiTab / after adding) so streaming repaints cannot reset an open dropdown.
- **Add flow (`aiAddResultsToWatchlist()`):** existing list → `watchlist.addToList(id, syms)`; New watchlist → prompt with dated default ("Breakout 25 Dec" / "Screener 25 Dec"), 20-list guard, reuse existing case-insensitive name or `watchlist.createList()` (switches to the new list) then add. After adding: `refreshWlSelect()`, `pollQuotes()`, `paintWlDetail()`, target rebuilt, status + toast report e.g. `Added 88 stocks to "TOP STOCK" (798 already there).`, `Created watchlist "Breakout 25 Dec" with 886 stocks.`, `Added 90 stocks to "TOP STOCK" (884 already there) — list is full at 1,000, 1,206 skipped.`, or `All 208 selected stocks are already in "MF STOCKS".`
- **Phone layout fix (`style.css` mobile media query):** found while QA'ing the bar on a phone — the AI Screener overlapped its own controls/chart/matches because `.ai-scan-side` had `overflow: visible` in an `auto` grid row. Rows are now `minmax(0, 32dvh) / minmax(120px, 1fr) / minmax(120px, 30dvh)` (with a `vh` fallback) and the controls pane scrolls inside its band (`overflow-y: auto; overscroll-behavior: contain`); the bar sits above the scrolling matches list.
- **Verified (browser, desktop 1920×993 + emulated phone 390×844, zero console errors):** adding 208 matched to MF STOCKS (488→652, active list stayed TOP STOCK), 129 added to TOP STOCK (822→951, 79 already there); duplicates second click → "All 208 selected stocks are already in…"; new list from cached matches ("QA Scan Test", 208) and from Breakout filtered ("QA Filtered Test", 968; 888 quotes filled after 2.5 s); Breakout scan on watchlist union 933 symbols in 1.5 s (8 matches, 886 filtered, 37 skipped, 2 failed), full NSE 2630 in 3.5 s (10 matches, 2,180 filtered); cap add to TOP STOCK → 1,000 (+90 added, 884 existing, 1,206 skipped, selector shows TOP STOCK (1,000)); phone workflow (scan → filtered → new list "Mobile Test", 886) with no horizontal overflow and clean bands 270/236/253 px. Restored the backed-up localStorage afterwards (lists back to TOP STOCK 822 / MF STOCKS 488, dark theme); test-created lists/alerts were removed with it.
- **Docs:** README (AI Screener "Add scan stocks to a watchlist" bullet, Watchlists bullet), HOWITWORKS (§13.2 "Add scanned stocks to a watchlist", §19.1 phone bands), `log/LOG.md` this entry. `node --check app.js` / `watchlist.js` clean.

## Iter 80.3 - 10Y one-chart view + full-screen stock search with company logos + one-shot alerts; remove Gap / Yahoo Feed badge / engine toggle

- **Removals:** deleted the **Gap** slider (`#layout-gap`, `#ai-layout-gap`, `applyPaneGap()`, `--pane-gap` setter, `savedSize.paneGap`), the live **Yahoo feed / source badge** (`#source-badge`, `#ai-source-badge`), and the **My chart / TradingView** engine toggle (`#engine-group`, `#ai-engine-group`, `#tv-host`, `setEngine()`, `renderTvWidget()`, `tvSymbol()`, `state.engine` branches) from `index.html`, `style.css`, and `app.js`. The local canvas chart is now the only engine and the pane gap stays a fixed 4 px.
- **10Y view:** new **10Y** top-bar button (`#btn-10y`) sets `p._fitOnLoad` and calls `loadSymbol(p.symbol, '1W')`; `FastChart.fitAll()` (new in `chart.js`) sets `offset = 0` and `spacing = clamp((plotW - 14) / n, 2.5, 40)`, and `loadPane()` lowered long-timeframe minimum spacing from 4 px to 2.5 px. Verified RELIANCE 1W: **522 real weekly bars, 2016-12-29 → 2026-12-21, all 522 visible in one chart** at spacing 2.5 with dividend/split markers; toast shows the first date. (Server already serves 10 y of NSE official daily/weekly bars and Yahoo `max` monthly.)
- **Full-screen stock search:** `#search-popup` moved out of `<header>` to a `position: fixed; inset: 0; z-index: 400` dialog with a large `#search-popup-input` search bar, market filter pills, and a responsive card grid. `baseSearchItems()` (popular + indices + `symbolMap` + watchlists) is merged with `/api/universe` (~2,641 listed stocks) via `ensureSearchUniverse()`; `enrichSearchNames()` fills real company names from `/api/quotes` (240 symbols, 2 batches) and `runSearchQuery()` debounces `/api/ism/search` (300 ms) without overwriting fuller names from `CFG.symbolNames` / `ismDetailCache`. Every card has a `.sr-logo` circular company logo badge (gradient initials of the listed company name, `<img>` when `logo` supplied, `onerror` fallback) plus symbol, company name, tag, and exchange badge. `#search-open-btn` (the ⌕ icon) or focusing `#symbol-input` opens it; ×, `Escape`, or clicking a card closes it (document `pointerdown` now excludes `#search-popup` so filter/result clicks are not dismissed). Verified real pointer clicks on ⌕ → NSE filter → typing "infosys" → INFY card loads INFY and closes the popup, in both dark desktop and emulated 390×844 phone (no horizontal overflow).
- **One-shot alerts:** `checkAlerts()` in `app.js` no longer uses a 60 s `lastFired` cooldown — on trigger it removes the alert from `alerts` (`alerts.filter(x => x.id !== a.id)`), appends one History event, rings the three-tone buzzer once, shows the toast/notification, and rerenders Active/History. Verified `ZZTEST` test alert: first `checkAlerts` → Active 0, History 17→18, toast once; second call → no additional event. Test state restored afterwards.
- **Docs:** README (10Y button, full-screen search/logo badges, one-shot alerts, removed TradingView engine section), HOWITWORKS (§6 full-screen search internals, §8 10Y view + removals, §12 one-shot alerts, §13.2 Extra Options, §19.1 mobile search), `log/LOG.md` this entry. `node --check app.js` / `chart.js` clean; zero browser console errors.

## Iter 80.4 - Hidden auto-start local server at Windows logon (hardened launcher)

- **Startup entry:** `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\MarketViewer-Server.vbs` runs `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File C:\Users\Admin\.cloudflared\mv-server.ps1` via `WScript.Shell.Run ..., 0, False` — silent, no console window or taskbar flash, no admin needed (runs at logon).
- **Launcher (`mv-server.ps1`):** resolves `C:\Program Files\nodejs\node.exe` (or PATH), checks `http://127.0.0.1:5173/api/provider` and skips duplicate starts, launches `node server.mjs` via `Start-Process -WindowStyle Hidden` with stdout/stderr redirected to `mv-server-out.log` / `mv-server-err.log`, waits up to 10 s for the server to answer, and writes status to `mv-server.log`.
- **Verified:** stopped the old server, triggered `MarketViewer-Server.vbs` via `wscript.exe` → new hidden node PID 8260, HTTP 200 on `/api/provider`, EnumWindows shows only a hidden window (`IsWindowVisible=False`); second VBS run logged "Already running; skipped duplicate start." with one node process.
- **Docs:** DEPLOY.md logon-autostart table + stop/restart commands; `log/LOG.md` this entry.

## Iter 80.5 - Fast real 10Y weekly path, per-symbol drawings, and selectable candle sources

- **10Y performance:** `/api/candles?tf=1W` now tries Yahoo's real `1wk`
  10-year series first, returning ~522–523 real weekly bars in one request;
  official NSE/jugaad weekly aggregation remains the fallback. `FastChart.fitAll`
  accounts for right-side breathing room and allows 1 px slots on narrow panes,
  so the complete loaded history fits instead of silently showing only the
  newest bars.
- **Drawing isolation:** removed layout-wide drawing synchronization. Drawings
  remain keyed by symbol, stale symbol candles/drawings clear immediately during
  a switch, and local per-symbol changes/intentional clears win over slower
  server hydration.
- **Candle source setting:** **⚙ Settings → Market data source** opens a large
  responsive dialog with Automatic, Yahoo Finance, NSE official, and Dhan
  choices. Each option states its delay and coverage; the dialog reports local
  Dhan/jugaad availability. `am-fast-candle-source-v1` persists the choice,
  `source=auto|yahoo|nse|dhan` reaches the API, forced choices never silently
  substitute another provider, and applying a choice clears/reloads every pane.
- **Verified:** browser 10Y click on RELIANCE loaded **523** real weekly bars
  (`2016-12-25` → `2026-12-24`) with all bars visible and toast confirmation;
  source dialog measured 784×552 px at 800×600 viewport; Yahoo forced source
  returned 523 bars, official NSE forced source returned 522 bars, and forced
  NSE/Dhan unsupported or unconfigured requests returned explicit 502 errors.
  `node --check app.js`, `server.mjs`, `data.js`, and `chart.js` passed.
- **Docs:** README, HOWITWORKS, and this log updated.

## Iter 80.6 - NSE charting intraday provider via Bharat-SM-Data API

- **Provider integration:** `server.mjs` now resolves NSE equity/index symbols
  through `charting.nseindia.in`, builds the date-based chart token, fetches
  real OHLCV bars, normalizes timestamps, and aggregates unsupported UI
  intervals from those real bars. `jugaad-data` remains the historical/EOD
  provider.
- **Routing:** Automatic mode tries NSE charting before Yahoo for intraday
  intervals. The forced NSE source uses NSE charting for intraday and
  jugaad-data for EOD/history; it never silently changes provider. Yahoo
  remains the explicit broad-coverage choice and final Automatic fallback.
- **Verified:** forced NSE `CSBBANK 5m` returned **1,728** real bars,
  Automatic `CSBBANK 5m` returned the same NSE charting source, and forced NSE
  `CSBBANK 1D` returned **1,754** official jugaad-data bars. `CSBBANK` 1m,
  15m, 1H and `NIFTY` 5m/1H also returned real NSE charting bars. All
  `node --check` checks and `git diff --check` passed.
- **UI/docs:** the source dialog now identifies “NSE charting + official
  history,” reports charting availability separately from the optional Python
  helper, and documents the Bharat-SM-Data-compatible endpoint and rolling
  intraday lookback.

<!-- NEXT -->
