export const GROUPS = [
  { id: 'watch', title: 'My Watchlist', badge: 'CUSTOM' },
  { id: 'core', title: 'Öncelikli: Nasdaq · S&P 500 · Ons Altın', badge: 'CORE' },
  { id: 'tech', title: 'US Tech & AI (Hyperliquid)', badge: 'PERP' },
  { id: 'other', title: 'Kripto, FX & Emtia (İkincil)', badge: 'OTHER' },
];

export const MARKETS = [
  // ── GROUP 1: Priority — Nasdaq 100, S&P 500, Ons Altın ────────────────────
  { id: 'xyz100', coin: 'xyz:XYZ100', dex: 'xyz', ticker: 'XYZ100', dexLabel: 'xyz', name: 'Nasdaq 100 (XYZ)', ref: 'NDX', group: 'core', kind: 'perp' },
  { id: 'sp500', coin: 'xyz:SP500', dex: 'xyz', ticker: 'SP500', dexLabel: 'xyz', name: 'S&P 500', ref: 'SPX', group: 'core', kind: 'perp' },
  { id: 'gold', coin: 'xyz:GOLD', dex: 'xyz', ticker: 'GOLD', dexLabel: 'xyz', name: 'Ons Altın (HL Perp)', ref: 'XAU', group: 'core', kind: 'perp' },
  { id: 'spot-nq1', coin: 'SPOT:NQ1', dex: 'classic', ticker: 'NQ1!', dexLabel: 'CME', name: 'Nasdaq 100 Futures', ref: 'NQ=F', group: 'core', kind: 'tradfi', tvSymbol: 'CME_MINI:NQ1!' },
  { id: 'spot-es', coin: 'SPOT:ES1', dex: 'classic', ticker: 'ES1!', dexLabel: 'CME', name: 'S&P 500 Futures', ref: 'ES=F', group: 'core', kind: 'tradfi', tvSymbol: 'CME_MINI:ES1!' },
  { id: 'spot-xau', coin: 'SPOT:XAUUSD', dex: 'classic', ticker: 'XAUUSD', dexLabel: 'Spot', name: 'Ons Altın (Spot)', ref: 'GC=F', group: 'core', kind: 'tradfi', tvSymbol: 'OANDA:XAUUSD' },

  // ── GROUP 2: US Tech & AI (Hyperliquid) ───────────────────────────────────
  { id: 'nvda', coin: 'xyz:NVDA', dex: 'xyz', ticker: 'NVDA', dexLabel: 'xyz', name: 'Nvidia', ref: 'NVDA', group: 'tech', kind: 'perp' },
  { id: 'aapl', coin: 'xyz:AAPL', dex: 'xyz', ticker: 'AAPL', dexLabel: 'xyz', name: 'Apple', ref: 'AAPL', group: 'tech', kind: 'perp' },
  { id: 'msft', coin: 'xyz:MSFT', dex: 'xyz', ticker: 'MSFT', dexLabel: 'xyz', name: 'Microsoft', ref: 'MSFT', group: 'tech', kind: 'perp' },
  { id: 'tsla', coin: 'xyz:TSLA', dex: 'xyz', ticker: 'TSLA', dexLabel: 'xyz', name: 'Tesla', ref: 'TSLA', group: 'tech', kind: 'perp' },
  { id: 'amzn', coin: 'xyz:AMZN', dex: 'xyz', ticker: 'AMZN', dexLabel: 'xyz', name: 'Amazon', ref: 'AMZN', group: 'tech', kind: 'perp' },
  { id: 'meta', coin: 'xyz:META', dex: 'xyz', ticker: 'META', dexLabel: 'xyz', name: 'Meta', ref: 'META', group: 'tech', kind: 'perp' },
  { id: 'googl', coin: 'xyz:GOOGL', dex: 'xyz', ticker: 'GOOGL', dexLabel: 'xyz', name: 'Alphabet (Google)', ref: 'GOOGL', group: 'tech', kind: 'perp' },
  { id: 'amd', coin: 'xyz:AMD', dex: 'xyz', ticker: 'AMD', dexLabel: 'xyz', name: 'AMD', ref: 'AMD', group: 'tech', kind: 'perp' },
  { id: 'nflx', coin: 'xyz:NFLX', dex: 'xyz', ticker: 'NFLX', dexLabel: 'xyz', name: 'Netflix', ref: 'NFLX', group: 'tech', kind: 'perp' },
  { id: 'mu', coin: 'xyz:MU', dex: 'xyz', ticker: 'MU', dexLabel: 'xyz', name: 'Micron', ref: 'MU', group: 'tech', kind: 'perp' },
  { id: 'pltr', coin: 'xyz:PLTR', dex: 'xyz', ticker: 'PLTR', dexLabel: 'xyz', name: 'Palantir', ref: 'PLTR', group: 'tech', kind: 'perp' },
  { id: 'asml', coin: 'xyz:ASML', dex: 'xyz', ticker: 'ASML', dexLabel: 'xyz', name: 'ASML', ref: 'ASML', group: 'tech', kind: 'perp' },
  { id: 'intc', coin: 'xyz:INTC', dex: 'xyz', ticker: 'INTC', dexLabel: 'xyz', name: 'Intel', ref: 'INTC', group: 'tech', kind: 'perp' },
  { id: 'crwd', coin: 'xyz:CRWD', dex: 'xyz', ticker: 'CRWD', dexLabel: 'xyz', name: 'CrowdStrike', ref: 'CRWD', group: 'tech', kind: 'perp' },
  { id: 'qcom', coin: 'xyz:QCOM', dex: 'xyz', ticker: 'QCOM', dexLabel: 'xyz', name: 'Qualcomm', ref: 'QCOM', group: 'tech', kind: 'perp' },
  { id: 'spcx', coin: 'xyz:SPCX', dex: 'xyz', ticker: 'SPCX', dexLabel: 'xyz', name: 'SpaceX', ref: 'SPCX', group: 'tech', kind: 'perp' },
  { id: 'ant', coin: 'xyz:ANT', dex: 'xyz', ticker: 'ANT', dexLabel: 'xyz', name: 'Anthropic', ref: 'ANT', group: 'tech', kind: 'perp' },
  { id: 'oai', coin: 'io:OAI', dex: 'io', ticker: 'OAI', dexLabel: 'io', name: 'OpenAI', ref: 'OAI', group: 'tech', kind: 'perp' },

  // ── GROUP 3: Secondary — Crypto, FX & Commodities ─────────────────────────
  { id: 'btc', coin: 'BTC', dex: '', ticker: 'BTCUSD', dexLabel: 'Hype', name: 'Bitcoin', ref: 'BTC', group: 'other', kind: 'perp' },
  { id: 'eth', coin: 'ETH', dex: '', ticker: 'ETHUSD', dexLabel: 'Hype', name: 'Ethereum', ref: 'ETH', group: 'other', kind: 'perp' },
  { id: 'spot-dxy', coin: 'SPOT:DXY', dex: 'classic', ticker: 'DXY', dexLabel: 'Index', name: 'US Dollar Index', ref: 'ICE', group: 'other', kind: 'tradfi', tvSymbol: 'TVC:DXY' },
  { id: 'eur', coin: 'xyz:EUR', dex: 'xyz', ticker: 'EURUSD', dexLabel: 'xyz', name: 'EUR / USD', ref: 'EUR', group: 'other', kind: 'perp' },
  { id: 'gbp', coin: 'xyz:GBP', dex: 'xyz', ticker: 'GBPUSD', dexLabel: 'xyz', name: 'GBP / USD', ref: 'GBP', group: 'other', kind: 'perp' },
  { id: 'jpy', coin: 'xyz:JPY', dex: 'xyz', ticker: 'USDJPY', dexLabel: 'xyz', name: 'USD / JPY', ref: 'JPY', group: 'other', kind: 'perp' },
  { id: 'brent', coin: 'xyz:BRENTOIL', dex: 'xyz', ticker: 'BRENT', dexLabel: 'xyz', name: 'Brent Oil (HL Perp)', ref: 'CO', group: 'other', kind: 'perp' },
  { id: 'spot-brent', coin: 'SPOT:BRENT', dex: 'classic', ticker: 'BRENT', dexLabel: 'Fut', name: 'Brent Crude (ICE)', ref: 'BZ=F', group: 'other', kind: 'tradfi', tvSymbol: 'TVC:UKOIL' },
];

export function tradeUrl(spec, apiCoin) {
  if (spec.kind === 'tradfi') {
    const sym = spec.tvSymbol || spec.ticker;
    return `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(sym)}`;
  }
  if (spec.kind === 'spot') {
    const pair = spec.name.endsWith(' Spot') ? spec.name.slice(0, -5) : spec.name;
    if (pair.includes('/')) return `https://app.hyperliquid.xyz/trade/${pair}`;
  }
  return `https://app.hyperliquid.xyz/trade/${encodeURIComponent(apiCoin)}`;
}

export const THEMES = [
  { id: 'terminal', label: 'Major', swatch: ['#000000', '#ff9f1a'] },
  { id: 'crimson', label: 'Kırmızı Siyah', swatch: ['#070607', '#ef233c'] },
  { id: 'pro', label: 'Dark Pro', swatch: ['#0c1017', '#3b82f6'] },
  { id: 'light', label: 'Beyaz Açık', swatch: ['#ffffff', '#1d4ed8'] },
];

export const LAYOUTS = [
  { id: 'radar', label: 'Radar' },
  { id: 'xyz100', label: '★ XYZ100' },
  { id: 'orderbook', label: 'Emir Defteri' },
  { id: 'evolution', label: 'Evrim' },
  { id: 'commentary', label: 'Yorumlar' },
  { id: 'table', label: 'Fiyatlar' },
  { id: 'overview', label: 'Özet & Makas' },
  { id: 'alerts', label: 'Alarmlar' },
  { id: 'bento', label: 'Heatmap' },
  { id: 'cockpit', label: 'Kokpit' },
];
