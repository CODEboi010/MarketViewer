# Optimizing the real MarketViewer (Next.js) — diagnosis & patch list

Measured live on this machine, 13 Dec 2026 (single run each, same network).
Numbers are evidence, not guesses — re-measure after each fix with
`ANALYZE=true npm run build` and DevTools Lighthouse.

## The scoreboard

| Metric | askmarkets.ai/charts | investing.com/portfolio | Gap |
|---|---|---|---|
| Total requests | **205** | 87 | 2.4× |
| Transfer size | **2,953 KB** | 902 KB | 3.3× |
| JS requests | **96 files** | 32 | — |
| JS decoded | **6,934 KB** | 973 KB | 7.1× |
| CSS requests | **27 files** | 5 | — |
| CSS decoded | **1,277 KB** | ~0 (shared/cached) | — |
| Webfonts | **10 × woff2, 432 KB** | 0 counted | — |
| DOM nodes | 817 | 1,345 | (you win here) |
| First paint | 904 ms | 1,092 ms | (shell paints fast…) |
| `load` event | **4,015 ms** | 2,688 ms | …but interactive is slow |
| Slowest APIs | candles 1,934 ms, binance-tickers 2,957 ms, deribit `get_instruments` **×9** | — | waterfall |

Two structural tells from the HTML itself:

- `<template data-dgst="BAILOUT_TO_CLIENT_SIDE_RENDERING">` + an empty
  `<div class="am-charts">` — the page server-renders a shell, then downloads
  ~7 MB of JS to build the actual chart. That's the 4 s `load`.
- 20 CSS `<link>`s and ~65 `<script>` tags in the initial HTML for **one**
  route, plus a preloaded Google Tag Manager script competing for bandwidth.

## The patches, in impact order

### 1. Stop shipping the chart engine to everyone upfront
```tsx
// app/(home)/charts/page.tsx
const ChartsWorkspace = dynamic(() => import('@/components/charts/ChartsWorkspace'), {
  ssr: false,
  loading: () => <ChartSkeleton />,
});
```
Lazy-load drawing tools, replay, options desk, and journal panels the same
way (`dynamic()` on interaction). Target: initial `/charts` JS **< 800 KB decoded**.

### 2. Find the 7 MB — bundle analyzer, then hunt the usual suspects
```bash
ANALYZE=true npm run build   # @next/bundle-analyzer
```
Check for: barrel imports (`import { x } from 'lucide-react'` is fine, but
`import * as charts from '…'` / full lodash / moment / date-fns full locales
are not), duplicate chart libs, and `modularizeImports` candidates in
`next.config`. Any shared chunk > 300 KB decoded on `/charts` needs a reason
to exist or a `dynamic()`.

### 3. CSS: 27 files / 1.28 MB decoded is a purge failure
One Tailwind pipeline with correct `content` globs; no per-component global
CSS imports; verify `tailwind.config` isn't safelisting the universe.
Target: **< 150 KB decoded** for the route.

### 4. Fonts: 10 preloaded woff2 (432 KB) for a dark terminal UI
`next/font` with 1 family, 2–3 weights, `display: 'swap'`, `preload: false`
on app routes, subset to latin. Target: **< 100 KB**, zero render-blocking.

### 5. Kill the client-only bailout for the shell
Add `loading.tsx` skeletons + Suspense streaming so header/watchlist paint
from the server while the canvas chunk loads. FCP already paints at 904 ms —
make that paint *useful* instead of an empty box.

### 6. Fix the API waterfall (this one is pure server work, huge win)
- Cache static-ish data server-side: Deribit `get_instruments` is called
  **9 times** — cache it 1 h (`fetch(url, { next: { revalidate: 3600, tags: ['deribit-instruments'] } })`).
- Wrap per-request reads in React `cache()` so components in one render share one fetch.
- Return **one bootstrap payload** per chart load (`candles + meta + watchlist quotes`)
  instead of ~20 sequential proxied calls; set `Cache-Control: s-maxage=5, stale-while-revalidate` per timeframe.
- Client: SWR/React Query with `staleTime` ≥ 15 s — the replica's `data.js`
  cache+dedupe+abort pattern is the reference implementation.

### 7. Keep ticks out of React state
Candle/tick data in a vanilla store (zustand `createStore`, no hook) or refs;
components subscribe with selectors; batch DOM writes through one rAF
(the replica's `app.js` loop is the pattern). `setState` per tick across the
chart page is the classic "smooth on my machine, jank for users" bug.
Memoize watchlist rows (`React.memo`) and **virtualize** any list > 100 rows.

### 8. Third parties out of the critical path
GTM/`gtag` is `<link rel="preload" as="script">` in `<head>` — move to
`@next/third-parties` `<GoogleAnalytics />` or inject after first paint.
Defer PostHog ingest until idle (`requestIdleCallback`).

### 9. Compression & caching audit
Vercel handles Brotli + immutable `_next/static` — if self-hosted, confirm
both, plus `Cache-Control` on API routes from #6. The 46 KB `/api/geo`-style
chatter adds up across 205 requests: every request is also a scheduling cost.

## Targets after the patch

| | Before | Target |
|---|---|---|
| Requests | 205 | < 80 |
| Transfer | 2.95 MB | < 900 KB |
| JS decoded (initial) | 6.93 MB | < 800 KB |
| CSS decoded | 1.28 MB | < 150 KB |
| Fonts | 432 KB | < 100 KB |
| `load` event | 4.0 s | < 2 s |
| Chart interactive | after full hydration | first candle < 1.5 s |

## Where each fix lives in the replica (`MarketViewer/`)

- #1/#2/#3/#4 → this build has no bundle to shrink: 6 files, system fonts,
  one CSS file. Use it as the "what good looks like" reference shape.
- #6 → `data.js` (TTL cache, in-flight dedupe, AbortController).
- #7 → `app.js` rAF loop + `indicators.js` memo-by-version + `watchlist.js`
  patch-in-place rows + `chart.js` visible-range-only canvas drawing.
- #8 → nothing third-party in `index.html` at all.

If you drop your MarketViewer repo path on this machine, the same list becomes
actual commits against your codebase instead of a reference build.
