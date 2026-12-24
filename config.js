/*
 * ============================================================================
 *  config.js — TWEAK ME FIRST
 *  Every knob for the fast chart lives here. Change a value, reload, done.
 * ============================================================================
 */
window.AM_CONFIG = {
  // What you see when the page opens
  defaultSymbol: 'RELIANCE',          // NSE ticker (no exchange suffix needed)
  defaultTimeframe: '5m',             // 1m | 5m | 15m | 1H | 1D

  // Performance knobs (the whole point of this build)
  tickMs: 1500,                       // DEPRECATED (was: simulated last-bar wiggle) — no simulated ticks any more
  watchlistTickMs: 900,               // DEPRECATED (was: simulated watchlist wiggle) — no simulated ticks any more
  quotePollMs: 3000,                  // real quote polling for visible watchlist rows + chart panes
  fullQuotePollMs: 15000,             // refresh the WHOLE watchlist (up to 1000 symbols) from the real quote chain
  cacheTtlMs: 30_000,                 // candle cache lifetime (kills refetch storms)
  maxCandles: 15000,                  // cap fetched bars — covers each interval's provider maximum (2m@60d ≈ 13.5k, 60m@2y ≈ 3.5k, 10y daily ≈ 2.5k)
  showPerfHud: true,                  // FPS / render-ms overlay (bottom-left)

  // Indicator defaults (periods)
  indicators: { emaFast: 20, emaSlow: 50, rsiPeriod: 14, macdFast: 12, macdSlow: 26, macdSignal: 9, atrPeriod: 10, stFactor: 3 },

  // Symbol translation: what you type  ->  what Yahoo calls it
  // NIFTY/BANKNIFTY un-suffixed would 404, so map them to index tickers.
  symbolMap: {
    NIFTY: '^NSEI', BANKNIFTY: '^NSEBANK', FINNIFTY: '^CNXFIN',
    SENSEX: '^BSESN', BTC: 'BTC-USD', ETH: 'ETH-USD',
  },
  knownIndices: ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX'],

  // Starter watchlist (stored to localStorage after first run)
  starterWatchlist: ['NIFTY', 'BANKNIFTY', 'RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'SBIN', 'TMPV', 'ITC', 'ADANIENT'],

  // Symbol search suggestions (topbar autocomplete) — extend freely
  popularSymbols: ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX', 'RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'SBIN', 'ITC', 'ADANIENT', 'TMPV', 'HCLTECH', 'AXISBANK', 'BAJFINANCE', 'LT', 'SUNPHARMA', 'NTPC', 'COALINDIA', 'ONGC', 'MARUTI', 'TITAN', 'ULTRACEM', 'WIPRO', 'ADANIPORTS', 'ASIANPAINT', 'GRASIM', 'POWERGRID', 'TATAPOWER', 'DLF', 'BEL', 'SBILIFE', 'INDUSINDBK', 'BAJAJFINSV', 'HINDUNILVR', 'BRITANNIA', 'EICHERMOT', 'M&M', 'HEROMOTOCO', 'TATASTEEL', 'JSWSTEEL', 'ADANIGREEN', 'IOC', 'BPCL', 'CIPLA', 'DIVISLAB', 'DRREDDY', 'APOLLOHOSP', 'MAXHEALTH', 'ZOMATO', 'PAYTM', 'NYKAA', 'IRCTC', 'HAL', 'VBL', 'DABUR', 'MARICO', 'BERGEPAINT', 'PIDILITIND', 'SIEMENS', 'ABB', 'Cummins', 'BHARTIARTL', 'IDEA'],

  // Display names for the watchlist detail card
  symbolNames: {
    NIFTY: 'Nifty 50', BANKNIFTY: 'Nifty Bank', FINNIFTY: 'Nifty Financial Services', SENSEX: 'BSE Sensex',
    RELIANCE: 'Reliance Industries', TCS: 'Tata Consultancy Services', HDFCBANK: 'HDFC Bank', INFY: 'Infosys',
    SBIN: 'State Bank of India', ITC: 'ITC Limited', ADANIENT: 'Adani Enterprises', TMPV: 'Tata Motors Passenger Vehicles',
    HCLTECH: 'HCL Technologies', AXISBANK: 'Axis Bank', BAJFINANCE: 'Bajaj Finance', LT: 'Larsen & Toubro',
    SUNPHARMA: 'Sun Pharmaceutical', NTPC: 'NTPC Limited', COALINDIA: 'Coal India', ONGC: 'Oil & Natural Gas Corp',
  },

  // TradingView-style export prefix per symbol type
  exportPrefix: (sym) => (window.AM_CONFIG.knownIndices.includes(sym) ? 'NSE:' : 'NSE:'),
};
