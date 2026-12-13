import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRadar } from './radar/engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const DATA_DIR = path.join(__dirname, 'data');
const SNAP_FILE = path.join(DATA_DIR, 'snapshots.json');
const PORT = Number(process.env.PORT || 4173);

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// Tracked Hyperliquid perp markets for server-side rolling 15m/30m/60m/240m OI & Funding snapshots
const TRACKED_HL = [
  { id: 'xyz100', coin: 'xyz:XYZ100', dex: 'xyz' },
  { id: 'sp500', coin: 'xyz:SP500', dex: 'xyz' },
  { id: 'aapl', coin: 'xyz:AAPL', dex: 'xyz' },
  { id: 'tsla', coin: 'xyz:TSLA', dex: 'xyz' },
  { id: 'amzn', coin: 'xyz:AMZN', dex: 'xyz' },
  { id: 'meta', coin: 'xyz:META', dex: 'xyz' },
  { id: 'googl', coin: 'xyz:GOOGL', dex: 'xyz' },
  { id: 'nflx', coin: 'xyz:NFLX', dex: 'xyz' },
  { id: 'amd', coin: 'xyz:AMD', dex: 'xyz' },
  { id: 'mu', coin: 'xyz:MU', dex: 'xyz' },
  { id: 'spcx', coin: 'xyz:SPCX', dex: 'xyz' },
  { id: 'ant', coin: 'xyz:ANT', dex: 'xyz' },
  { id: 'oai', coin: 'io:OAI', dex: 'io' },
  { id: 'nvda', coin: 'xyz:NVDA', dex: 'xyz' },
  { id: 'intc', coin: 'xyz:INTC', dex: 'xyz' },
  { id: 'asml', coin: 'xyz:ASML', dex: 'xyz' },
  { id: 'pltr', coin: 'xyz:PLTR', dex: 'xyz' },
  { id: 'crwd', coin: 'xyz:CRWD', dex: 'xyz' },
  { id: 'msft', coin: 'xyz:MSFT', dex: 'xyz' },
  { id: 'qcom', coin: 'xyz:QCOM', dex: 'xyz' },
  { id: 'gold', coin: 'xyz:GOLD', dex: 'xyz' },
  { id: 'brent', coin: 'xyz:BRENTOIL', dex: 'xyz' },
  { id: 'eur', coin: 'xyz:EUR', dex: 'xyz' },
  { id: 'gbp', coin: 'xyz:GBP', dex: 'xyz' },
  { id: 'jpy', coin: 'xyz:JPY', dex: 'xyz' },
  { id: 'btc', coin: 'BTC', dex: '' },
  { id: 'eth', coin: 'ETH', dex: '' },
];

// Load persisted snapshots
let snapHistory = {};
try {
  if (fs.existsSync(SNAP_FILE)) {
    snapHistory = JSON.parse(fs.readFileSync(SNAP_FILE, 'utf8'));
  }
} catch {
  snapHistory = {};
}

const BOOT_SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));
let bootCtxByDex = {};
let bootCandles15m = {};
let bootFunding24h = {};
let bootWarmAt = 0;

async function hlPostRetry(body, timeout = 12_000) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await fetch('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    if (res.status === 429 && attempt < 3) {
      await BOOT_SLEEP(1400 * 2 ** attempt);
      continue;
    }
    if (!res.ok) throw new Error(`HL ${body.type} HTTP ${res.status}`);
    return res.json();
  }
}

async function collectHlSnapshots() {
  const dexs = ['', 'xyz', 'io'];
  const now = Date.now();
  const cutoff = now - 5 * 3600_000;
  try {
    const results = [];
    for (const dex of dexs) {
      try {
        const [meta, ctxs] = await hlPostRetry({ type: 'metaAndAssetCtxs', dex }, 12_000);
        bootCtxByDex[dex] = [meta, ctxs];
        results.push({ dex, meta, ctxs });
      } catch {
        results.push(null);
      }
      await BOOT_SLEEP(150);
    }

    const ctxByCoin = new Map();
    for (const r of results) {
      if (!r?.meta?.universe || !Array.isArray(r.ctxs)) continue;
      r.meta.universe.forEach((u, i) => {
        if (u?.name && r.ctxs[i]) ctxByCoin.set(u.name, r.ctxs[i]);
      });
    }

    for (const t of TRACKED_HL) {
      const ctx = ctxByCoin.get(t.coin);
      if (!ctx) continue;
      const mark = Number(ctx.markPx);
      const oi = Number(ctx.openInterest);
      const funding = Number(ctx.funding);
      const oiUsd = Number.isFinite(mark) && Number.isFinite(oi) ? oi * mark : null;
      const f = Number.isFinite(funding) ? funding : null;
      const arr = snapHistory[t.id] || [];
      arr.push({ t: now, f, oi: oiUsd });
      while (arr.length > 0 && arr[0].t < cutoff) arr.shift();
      snapHistory[t.id] = arr;
    }

    fs.writeFileSync(SNAP_FILE, JSON.stringify(snapHistory));
  } catch (err) {
    console.error('[snapshots] collect error:', err.message);
  }
}

let bootWarming = false;
async function warmBootstrapBundle() {
  if (bootWarming) return;
  bootWarming = true;
  try {
    const now = Date.now();
    // 15dk mumlar (Fiyatlar ekranı sparkline + 2G değişim + MT kolonları için, tarayıcı başına 0 ekstra HL isteği)
    for (const t of TRACKED_HL) {
      try {
        const rows = await hlPostRetry({
          type: 'candleSnapshot',
          req: { coin: t.coin, interval: '15m', startTime: now - 180_000_000, endTime: now },
        });
        if (Array.isArray(rows) && rows.length) {
          bootCandles15m[t.id] = rows.map((r) => ({ t: Number(r.t), c: Number(r.c) })).filter((x) => Number.isFinite(x.c));
        }
      } catch {
        /* keep previous cache */
      }
      await BOOT_SLEEP(260);
    }
    // 24s funding geçmişi (Fiyatlar ekranı 1s/4s/24s funding farkları için)
    const fStart = Date.now() - 24 * 3600_000;
    for (const t of TRACKED_HL) {
      try {
        const hist = await hlPostRetry({ type: 'fundingHistory', coin: t.coin, startTime: fStart });
        if (Array.isArray(hist) && hist.length) {
          const sorted = hist.slice().sort((a, b) => a.time - b.time);
          const r60 = Number(sorted[sorted.length - 1]?.fundingRate);
          const r240 = Number(sorted[Math.max(0, sorted.length - 4)]?.fundingRate);
          const rates = sorted.map((x) => Number(x.fundingRate)).filter(Number.isFinite);
          const avg24h = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
          bootFunding24h[t.id] = {
            60: Number.isFinite(r60) ? r60 : null,
            240: Number.isFinite(r240) ? r240 : null,
            avg24h,
          };
        }
      } catch {
        /* keep previous cache */
      }
      await BOOT_SLEEP(260);
    }
    bootWarmAt = Date.now();
  } finally {
    bootWarming = false;
  }
}

// Start background snapshot collector immediately + every 60s
collectHlSnapshots();
setInterval(collectHlSnapshots, 60_000);
// Radar açılış mumlarıyla çakışmaması için 18 sn sonra bootstrap paketini bir kez doldur, sonra her 5 dk tazele
setTimeout(() => {
  warmBootstrapBundle().catch(() => {});
  setInterval(() => warmBootstrapBundle().catch(() => {}), 5 * 60_000);
}, 18_000);

// Classic Spot & Futures cache (4s TTL)
let spotCache = { at: 0, payload: null };

// Pozisyon & Momentum Radarı motoru (Hyperliquid WS: ctx + trades + l2Book)
const radar = createRadar({
  dataDir: DATA_DIR,
  seedSnapshots: () => snapHistory,
  getSpot: () => spotCache.payload,
});
radar.start().catch((err) => console.error('[radar] başlatma hatası:', err));
const radarClients = new Set();
const orderbookClients = new Set();
const xyzClients = new Set();
setInterval(() => {
  if (radarClients.size > 0) {
    const msg = `data: ${JSON.stringify(radar.snapshot())}\n\n`;
    for (const res of radarClients) {
      if (res.destroyed || res.writableEnded) {
        radarClients.delete(res);
        continue;
      }
      try {
        res.write(msg);
      } catch {
        radarClients.delete(res);
      }
    }
  }
  if (orderbookClients.size > 0) {
    const msg = `data: ${JSON.stringify(radar.orderbookSnapshot())}\n\n`;
    for (const res of orderbookClients) {
      if (res.destroyed || res.writableEnded) {
        orderbookClients.delete(res);
        continue;
      }
      try {
        res.write(msg);
      } catch {
        orderbookClients.delete(res);
      }
    }
  }
  if (xyzClients.size > 0) {
    const snap = radar.xyz100Snapshot();
    if (snap) {
      const msg = `data: ${JSON.stringify(snap)}\n\n`;
      for (const res of xyzClients) {
        if (res.destroyed || res.writableEnded) {
          xyzClients.delete(res);
          continue;
        }
        try {
          res.write(msg);
        } catch {
          xyzClients.delete(res);
        }
      }
    }
  }
}, 1000);

function closedLabelFor(marketTimeMs) {
  if (!marketTimeMs) return 'Piyasa Kapalı';
  const d = new Date(marketTimeMs);
  const dow = d.getUTCDay();
  if (dow === 5 || dow === 6) return 'Cuma Kapanışı';
  return 'Piyasa Kapalı';
}

async function fetchYahooChart(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=15m&range=5d`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MarketTerminal/1.0)' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Yahoo ${symbol} HTTP ${res.status}`);
  const data = await res.json();
  const r = data?.chart?.result?.[0];
  if (!r) throw new Error(`Yahoo ${symbol} empty`);

  const meta = r.meta || {};
  const ts = r.timestamp || [];
  const closes = r.indicators?.quote?.[0]?.close || [];
  const nowSec = Math.floor(Date.now() / 1000);
  const lastValidTs = (() => {
    for (let i = ts.length - 1; i >= 0; i -= 1) {
      if (closes[i] != null && Number.isFinite(closes[i])) return ts[i];
    }
    return meta.regularMarketTime || nowSec;
  })();
  const refSec = Math.min(nowSec, lastValidTs);
  const t24 = refSec - 86400;
  const t48 = refSec - 172800;

  const spark = [];
  let base2d = null;
  let prevDayBarClose = null;
  const lastDayStr = new Date(lastValidTs * 1000).toISOString().slice(0, 10);
  for (let i = 0; i < ts.length; i += 1) {
    const c = closes[i];
    if (c == null || !Number.isFinite(c)) continue;
    if (ts[i] <= t48) base2d = c;
    if (ts[i] >= t24) spark.push(c);
    if (new Date(ts[i] * 1000).toISOString().slice(0, 10) < lastDayStr) prevDayBarClose = c;
  }

  const price = meta.regularMarketPrice ?? (spark.length ? spark[spark.length - 1] : null);
  // chartPreviousClose 5 günlük aralığın başıdır; gerçek dünkü kapanış previousClose / önceki günün son barıdır
  const prevClose = meta.previousClose ?? meta.regularMarketPreviousClose ?? prevDayBarClose ?? meta.chartPreviousClose ?? null;
  const vol = meta.regularMarketVolume ?? null;
  const marketTime = meta.regularMarketTime ? meta.regularMarketTime * 1000 : lastValidTs ? lastValidTs * 1000 : null;
  const ageMs = marketTime ? Date.now() - marketTime : Infinity;
  const marketClosed = ageMs > 20 * 60_000;
  return {
    price,
    prevClose,
    base2d,
    spark,
    volumeUsd: vol && price ? vol * price : null,
    marketTime,
    marketClosed,
    closedLabel: marketClosed ? closedLabelFor(marketTime) : null,
  };
}

async function fetchSwissquoteXau() {
  try {
    const res = await fetch(
      'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD',
      {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) return null;
    const arr = await res.json();
    const prices = arr?.[0]?.spreadProfilePrices;
    if (!Array.isArray(prices) || prices.length === 0) return null;
    const best = prices.find((p) => p.spreadProfile === 'prime') || prices[0];
    if (typeof best?.bid === 'number' && typeof best?.ask === 'number') {
      const ts = Number(arr?.[0]?.ts);
      return { price: (best.bid + best.ask) / 2, ts: Number.isFinite(ts) ? ts : null };
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchGoldApiXau() {
  try {
    const res = await fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const d = await res.json();
    return typeof d?.price === 'number' ? d.price : null;
  } catch {
    return null;
  }
}

async function getClassicSpot() {
  const now = Date.now();
  if (spotCache.payload && now - spotCache.at < 4000) {
    return spotCache.payload;
  }

  const [gc, dxy, brent, nq, es, sqXau] = await Promise.all([
    fetchYahooChart('GC=F').catch(() => null),
    fetchYahooChart('DX-Y.NYB').catch(() => null),
    fetchYahooChart('BZ=F').catch(() => null),
    fetchYahooChart('NQ=F').catch(() => null),
    fetchYahooChart('ES=F').catch(() => null),
    fetchSwissquoteXau(),
  ]);

  let spotXau = sqXau?.price ?? null;
  if (spotXau == null) spotXau = await fetchGoldApiXau();

  // Keep XAU/USD spot price accurate while deriving consistent prevClose/2D% without futures basis distortion
  let xauMarket = null;
  if (spotXau != null) {
    const gcDailyPct = gc?.price && gc?.prevClose ? (gc.price - gc.prevClose) / gc.prevClose : null;
    const gc2dPct = gc?.price && gc?.base2d ? (gc.price - gc.base2d) / gc.base2d : null;
    const basis = gc?.price ? spotXau - gc.price : 0;
    const xauTime = sqXau?.ts ?? gc?.marketTime ?? null;
    const xauClosed = xauTime ? now - xauTime > 20 * 60_000 : Boolean(gc?.marketClosed);
    xauMarket = {
      price: spotXau,
      refPrice: gc?.price ?? spotXau,
      prevClose: gcDailyPct != null ? spotXau / (1 + gcDailyPct) : null,
      base2d: gc2dPct != null ? spotXau / (1 + gc2dPct) : null,
      spark: gc?.spark ? gc.spark.map((v) => v + basis) : [],
      volumeUsd: null,
      marketTime: xauTime,
      marketClosed: xauClosed,
      closedLabel: xauClosed ? closedLabelFor(xauTime) : null,
      source: sqXau != null ? 'Swissquote Spot' : 'Gold-API Spot',
    };
  } else if (gc) {
    xauMarket = { ...gc, refPrice: gc.price, source: 'COMEX GC=F' };
  }

  const prev = spotCache.payload?.markets || {};
  const payload = {
    updatedAt: now,
    markets: {
      'spot-nq1': nq ? { ...nq, refPrice: nq.price, source: 'CME NQ=F' } : prev['spot-nq1'] || null,
      'spot-es': es ? { ...es, refPrice: es.price, source: 'CME ES=F' } : prev['spot-es'] || null,
      'spot-xau': xauMarket || prev['spot-xau'] || null,
      'spot-dxy': dxy ? { ...dxy, refPrice: dxy.price, source: 'ICE DXY' } : prev['spot-dxy'] || null,
      'spot-brent': brent ? { ...brent, refPrice: brent.price, source: 'ICE BZ=F' } : prev['spot-brent'] || null,
    },
  };

  spotCache = { at: now, payload };
  return payload;
}

getClassicSpot().catch(() => {});
setInterval(() => getClassicSpot().catch(() => {}), 15_000);

// Short-lived cache for Hyperliquid REST proxy (quantized keys + inflight dedupe prevents 429 across users)
const hlProxyCache = new Map();
const hlInflight = new Map();

function normalizeHlCacheKey(rawBody) {
  try {
    const obj = JSON.parse(rawBody);
    const bucket = (v) => (typeof v === 'number' ? Math.floor(v / 60_000) * 60_000 : v);
    if (obj?.type === 'candleSnapshot' && obj.req) {
      return JSON.stringify({
        type: obj.type,
        coin: obj.req.coin,
        interval: obj.req.interval,
        start: bucket(obj.req.startTime),
        end: bucket(obj.req.endTime),
      });
    }
    if (obj?.type === 'fundingHistory') {
      return JSON.stringify({ type: obj.type, coin: obj.coin, start: bucket(obj.startTime) });
    }
    return JSON.stringify(obj);
  } catch {
    return rawBody;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === '/api/health') {
    const snap = radar.snapshot();
    const oiReady = snap.markets.filter((m) => m.w?.[15]?.oi != null).length;
    const histMin = snap.markets.reduce((mx, m) => Math.max(mx, m.histMin || 0), 0);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(
      JSON.stringify({
        ok: true,
        ws: snap.ws,
        uptimeSec: Math.round(process.uptime()),
        markets: snap.markets.length,
        oiReady,
        histMin,
        bootReady: bootWarmAt > 0,
      })
    );
    return;
  }

  if (url.pathname === '/api/bootstrap') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(
      JSON.stringify({
        updatedAt: bootWarmAt || Date.now(),
        ctxByDex: bootCtxByDex,
        candles15m: bootCandles15m,
        funding24h: bootFunding24h,
      })
    );
    return;
  }

  if (url.pathname === '/api/hl' && req.method === 'POST') {
    try {
      const rawBody = await readBody(req);
      const now = Date.now();
      let parsed = null;
      try {
        parsed = JSON.parse(rawBody);
      } catch {}
      const reqType = parsed?.type || '';
      const cacheKey = normalizeHlCacheKey(rawBody);

      // metaAndAssetCtxs zaten sunucuda taze tutuluyorsa doğrudan dön (0 HL isteği)
      if (reqType === 'metaAndAssetCtxs' && bootCtxByDex[parsed.dex ?? '']) {
        const cachedMeta = hlProxyCache.get(cacheKey);
        if (!cachedMeta || now - cachedMeta.at >= 8_000) {
          const text = JSON.stringify(bootCtxByDex[parsed.dex ?? '']);
          hlProxyCache.set(cacheKey, { at: now, text });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(text);
          return;
        }
      }

      const ttl =
        reqType === 'candleSnapshot' || reqType === 'fundingHistory' || reqType === 'perpDexs' || reqType === 'spotMetaAndAssetCtxs'
          ? 120_000
          : reqType === 'metaAndAssetCtxs'
          ? 10_000
          : 3_000;
      const cached = hlProxyCache.get(cacheKey);
      if (cached && now - cached.at < ttl) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(cached.text);
        return;
      }

      let pending = hlInflight.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const upstream = await fetch('https://api.hyperliquid.xyz/info', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: rawBody,
              signal: AbortSignal.timeout(15_000),
            });
            const text = await upstream.text();
            if (upstream.ok) {
              hlProxyCache.set(cacheKey, { at: Date.now(), text });
              if (hlProxyCache.size > 300) {
                const oldest = hlProxyCache.keys().next().value;
                hlProxyCache.delete(oldest);
              }
              return { status: 200, text };
            }
            if (upstream.status === 429 && attempt < 2) {
              await BOOT_SLEEP(900 * (attempt + 1));
              continue;
            }
            return { status: upstream.status, text };
          }
          return { status: 429, text: '{"error":"rate_limited"}' };
        })().finally(() => hlInflight.delete(cacheKey));
        hlInflight.set(cacheKey, pending);
      }

      const out = await pending;
      if (out.status === 429 && cached) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(cached.text);
        return;
      }
      res.writeHead(out.status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(out.text);
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (url.pathname === '/api/spot') {
    try {
      const payload = await getClassicSpot();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(payload));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (url.pathname === '/api/radar') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(radar.snapshot()));
    return;
  }

  if (url.pathname === '/api/radar/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: 3000\ndata: ${JSON.stringify(radar.snapshot())}\n\n`);
    radarClients.add(res);
    const cleanup = () => radarClients.delete(res);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return;
  }

  if (url.pathname === '/api/orderbook') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(radar.orderbookSnapshot()));
    return;
  }

  if (url.pathname === '/api/orderbook/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: 3000\ndata: ${JSON.stringify(radar.orderbookSnapshot())}\n\n`);
    orderbookClients.add(res);
    const cleanup = () => orderbookClients.delete(res);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return;
  }

  if (url.pathname === '/api/xyz100') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(radar.xyz100Snapshot() || { loading: true }));
    return;
  }

  if (url.pathname === '/api/xyz100/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const snap = radar.xyz100Snapshot();
    if (snap) res.write(`retry: 3000\ndata: ${JSON.stringify(snap)}\n\n`);
    xyzClients.add(res);
    const cleanup = () => xyzClients.delete(res);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return;
  }

  if (url.pathname === '/api/snapshots') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ updatedAt: Date.now(), history: snapHistory }));
    return;
  }

  // Static files from dist/
  let filePath = path.join(DIST_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Build not found. Run npm run build.');
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.on('error', (err) => {
  console.error('Server error:', err);
});

server.listen(PORT, () => {
  console.log(`Market Terminal listening on http://localhost:${PORT}`);
});
