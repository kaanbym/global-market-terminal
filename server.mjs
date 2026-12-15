import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRadar } from './radar/engine.mjs';
import { buildCommentaryEntry, polishWithGeminiIfConfigured } from './radar/commentary.mjs';
import { createAuthManager } from './radar/auth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const DATA_DIR = path.join(__dirname, 'data');
const SNAP_FILE = path.join(DATA_DIR, 'snapshots.json');
const COMMENTARY_FILE = path.join(DATA_DIR, 'commentary.json');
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
const commentaryClients = new Set();

// ── Bant Genişliği Optimizasyonu: Gzip HTTP & Gzip SSE Yardımcıları ──
function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
}

function sendCompressed(req, res, status, contentType, body, extraHeaders = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
    ...extraHeaders,
  };
  if (buf.length > 512 && acceptsGzip(req)) {
    const gz = zlib.gzipSync(buf, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }
  headers['Content-Length'] = buf.length;
  res.writeHead(status, headers);
  res.end(buf);
}

function createSseClient(req, res, clientSet, sid) {
  const useGzip = acceptsGzip(req);
  const headers = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    Vary: 'Accept-Encoding',
  };
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, headers);

  let gz = null;
  if (useGzip) {
    gz = zlib.createGzip({ level: 5 });
    gz.pipe(res);
    gz.on('error', () => {});
  }

  let closed = false;
  const client = {
    send(chunk) {
      if (closed || res.destroyed || res.writableEnded) return false;
      try {
        if (gz) {
          gz.write(chunk);
          gz.flush(zlib.constants.Z_SYNC_FLUSH);
        } else {
          res.write(chunk);
        }
        return true;
      } catch {
        return false;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      clientSet.delete(client);
      unreg();
      try {
        if (gz) gz.end();
        else res.end();
      } catch {}
    },
    isClosed() {
      return closed || res.destroyed || res.writableEnded;
    },
  };

  clientSet.add(client);
  const unreg = registerSse(sid, client);
  const cleanup = () => {
    closed = true;
    clientSet.delete(client);
    unreg();
    if (gz) {
      try {
        gz.destroy();
      } catch {}
    }
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
  return client;
}

function broadcastSet(clientSet, payloadObj) {
  if (clientSet.size === 0) return;
  const msg = `data: ${JSON.stringify(payloadObj)}\n\n`;
  for (const c of Array.from(clientSet)) {
    if (c.isClosed() || !c.send(msg)) {
      clientSet.delete(c);
    }
  }
}

function orderbookSlim() {
  const snap = radar.orderbookSnapshot();
  if (!snap?.markets) return snap;
  return {
    ...snap,
    // raw/wide kademeler aktif sembolde doğrudan tarayıcı Hyperliquid WS'ten akıyor (0 Render trafiği)
    markets: snap.markets.map(({ raw, wide, ...rest }) => rest),
  };
}

// ── Erişim Kontrolü, Online Takibi ve Sessiz Kesinti (Stealth Cut) ──
const sseBySid = new Map(); // sid -> Set<client>
function registerSse(sid, client) {
  if (!sid) return () => {};
  let set = sseBySid.get(sid);
  if (!set) {
    set = new Set();
    sseBySid.set(sid, set);
  }
  set.add(client);
  return () => {
    set.delete(client);
    if (set.size === 0) sseBySid.delete(sid);
  };
}
function kickSseForSid(sid) {
  const set = sseBySid.get(sid);
  if (!set) return;
  for (const c of Array.from(set)) {
    try {
      if (typeof c.close === 'function') c.close();
      else c.end();
    } catch {}
  }
  sseBySid.delete(sid);
}
const auth = createAuthManager({ dataDir: DATA_DIR, onKickSession: kickSseForSid });

// ── Dinamik Canlı Piyasa Yorum Akışı (Ayarlanabilir Dakika + On/Off + Acil Kırılım) ──
const COMMENTARY_CFG_FILE = path.join(DATA_DIR, 'commentary-config.json');
let commentaryEnabled = true;
let commentaryIntervalMin = 5;
let commentaryTimer = null;
let commentaryItems = [];
let nextCommentaryAt = null;
let lastAlertCommentaryAt = 0;
let lastManualCommentaryAt = 0;

try {
  if (fs.existsSync(COMMENTARY_CFG_FILE)) {
    const cfg = JSON.parse(fs.readFileSync(COMMENTARY_CFG_FILE, 'utf8'));
    if (typeof cfg?.enabled === 'boolean') commentaryEnabled = cfg.enabled;
    const m = Number(cfg?.intervalMin);
    if (Number.isFinite(m) && m >= 1 && m <= 180) commentaryIntervalMin = Math.round(m);
  }
} catch {
  /* varsayılan: açık, 5 dk */
}

function saveCommentaryConfig() {
  try {
    fs.writeFileSync(
      COMMENTARY_CFG_FILE,
      JSON.stringify({ enabled: commentaryEnabled, intervalMin: commentaryIntervalMin })
    );
  } catch {
    /* ignore */
  }
}

try {
  if (fs.existsSync(COMMENTARY_FILE)) {
    const raw = JSON.parse(fs.readFileSync(COMMENTARY_FILE, 'utf8'));
    if (Array.isArray(raw)) commentaryItems = raw.slice(0, 48);
  }
} catch {
  commentaryItems = [];
}

function buildCommentaryPulse() {
  const r = radar.snapshot();
  const ob = radar.orderbookSnapshot();
  const xyzS = radar.xyz100Snapshot();
  const byId = new Map((r?.markets || []).map((m) => [m.id, m]));
  const obById = new Map((ob?.markets || []).map((b) => [b.id, b]));
  const xyz = byId.get('xyz100');
  const sp = byId.get('sp500');
  const gold = byId.get('gold');
  const btc = byId.get('btc');
  const xyzOb = obById.get('xyz100');
  const tech = (r?.markets || []).filter((m) => m.group === 'tech');
  const risks = (r?.markets || [])
    .filter((m) => m.risk?.value >= 5)
    .sort((a, b) => b.risk.value - a.risk.value)
    .slice(0, 5)
    .map((m) => ({ id: m.id, ticker: m.ticker, side: m.risk.side, value: m.risk.value, crowd: m.crowd }));
  const topShort = tech
    .slice()
    .sort((a, b) => (a.bias?.[15]?.score ?? 0) - (b.bias?.[15]?.score ?? 0))
    .slice(0, 4)
    .map((m) => ({ ticker: m.ticker, b15: m.bias?.[15]?.score ?? 0, cvd15: m.w?.[15]?.cvd || 0, reg: m.regime?.[15]?.label }));
  const topLong = tech
    .slice()
    .sort((a, b) => (b.bias?.[15]?.score ?? 0) - (a.bias?.[15]?.score ?? 0))
    .slice(0, 4)
    .map((m) => ({ ticker: m.ticker, b15: m.bias?.[15]?.score ?? 0, cvd15: m.w?.[15]?.cvd || 0, reg: m.regime?.[15]?.label }));
  return {
    ws: r?.ws || 'connecting',
    xyz100: xyz ? { px: xyz.px, b15: xyz.bias?.[15]?.score, b60: xyz.bias?.[60]?.score, cvd15: xyz.w?.[15]?.cvd, fundApr: xyz.fundApr, basisBps: xyz.basisBps, crowd: xyz.crowd } : null,
    sp500: sp ? { px: sp.px, b15: sp.bias?.[15]?.score } : null,
    gold: gold ? { px: gold.px, b15: gold.bias?.[15]?.score, b60: gold.bias?.[60]?.score } : null,
    btc: btc ? { px: btc.px, b15: btc.bias?.[15]?.score } : null,
    vwap: xyzS?.intraday?.vwap ?? null,
    supportWall: xyzOb?.support?.nearWall || xyzOb?.support?.topWall || null,
    resistanceWall: xyzOb?.resistance?.nearWall || xyzOb?.resistance?.topWall || null,
    supportStrength: xyzOb?.support?.strength ?? null,
    resistanceStrength: xyzOb?.resistance?.strength ?? null,
    risks,
    topShort,
    topLong,
  };
}

function commentaryPayload() {
  return {
    now: Date.now(),
    autoEnabled: commentaryEnabled,
    intervalMin: commentaryIntervalMin,
    intervalSec: commentaryIntervalMin * 60,
    nextAt: commentaryEnabled ? nextCommentaryAt : null,
    aiEnabled: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    count: commentaryItems.length,
    latest: commentaryItems[0] || null,
    items: commentaryItems,
    pulse: buildCommentaryPulse(),
  };
}

function broadcastCommentary() {
  broadcastSet(commentaryClients, commentaryPayload());
}

function scheduleNextCommentary(delayMs = commentaryIntervalMin * 60_000) {
  if (commentaryTimer) {
    clearTimeout(commentaryTimer);
    commentaryTimer = null;
  }
  if (!commentaryEnabled) {
    nextCommentaryAt = null;
    return;
  }
  const wait = Math.max(1000, delayMs);
  nextCommentaryAt = Date.now() + wait;
  commentaryTimer = setTimeout(async () => {
    commentaryTimer = null;
    if (!commentaryEnabled) {
      nextCommentaryAt = null;
      return;
    }
    await generateCommentary('periodic').catch(() => {});
    if (commentaryEnabled) {
      scheduleNextCommentary(commentaryIntervalMin * 60_000);
      broadcastCommentary();
    }
  }, wait);
}

async function generateCommentary(kind = 'periodic', triggerReason = null) {
  const radarSnap = radar.snapshot();
  const obSnap = radar.orderbookSnapshot();
  const xyzSnap = radar.xyz100Snapshot();
  const prev = commentaryItems[0] || null;
  let entry = buildCommentaryEntry({ radarSnap, obSnap, xyzSnap, prevEntry: prev, kind, triggerReason });
  if (!entry) return null;
  entry.intervalMin = commentaryIntervalMin;
  entry = await polishWithGeminiIfConfigured(entry, prev);
  commentaryItems.unshift(entry);
  if (commentaryItems.length > 48) commentaryItems.length = 48;
  try {
    fs.writeFileSync(COMMENTARY_FILE, JSON.stringify(commentaryItems));
  } catch {
    /* ignore disk write failure */
  }
  broadcastCommentary();
  return entry;
}

// Otomatik yorum açıksa 14 sn sonra ilk yorumu üret, ardından seçilen dakikada bir devam et
if (commentaryEnabled) {
  scheduleNextCommentary(14_000);
}

// Kritik rejim kırılımlarında acil bülten (sadece otomatik yorum AÇIKKEN, 3 dk soğuma süresiyle)
setInterval(() => {
  if (!commentaryEnabled) return;
  const now = Date.now();
  if (now - lastAlertCommentaryAt < 3 * 60_000 || !commentaryItems.length) return;
  const r = radar.snapshot();
  const xyz = r?.markets?.find((m) => m.id === 'xyz100');
  const prev = commentaryItems[0]?.metrics;
  if (!xyz || !prev) return;
  const b15 = xyz.bias?.[15]?.score ?? 0;
  let reason = null;
  if (prev.b15 <= -15 && b15 >= 35) reason = `XYZ100 sert yukarı döndü (${prev.b15} → +${b15})`;
  else if (prev.b15 >= 15 && b15 <= -35) reason = `XYZ100 sert aşağı kırıldı (+${prev.b15} → ${b15})`;
  else {
    const highRisk = r.markets.find((m) => (m.id === 'xyz100' || m.id === 'nvda' || m.id === 'sp500') && m.risk?.value >= 28);
    if (highRisk) reason = `${highRisk.ticker} ${highRisk.risk.side === 'short' ? 'Short Squeeze' : 'Long Tasfiye'} riski %${highRisk.risk.value}`;
  }
  if (reason) {
    lastAlertCommentaryAt = now;
    generateCommentary('alert', reason).catch(() => {});
  }
}, 30_000);

// Canlı nabız (pulse) güncellemesi: yorum sekmesi açıkken her 10 sn (yeni yorum üretilince anında düşer)
setInterval(() => {
  if (commentaryClients.size > 0) broadcastCommentary();
}, 10_000);

// XYZ100 canlı kokpit akışı: her 2.5 sn (gzip SSE)
setInterval(() => {
  if (xyzClients.size > 0) {
    const snap = radar.xyz100Snapshot();
    if (snap) broadcastSet(xyzClients, snap);
  }
}, 2500);

// Radar & Emir Defteri tarayıcı akışı: her 3 sn (gzip SSE; aktif defter kademesi doğrudan tarayıcı HL WS'ten akar)
setInterval(() => {
  if (radarClients.size > 0) {
    broadcastSet(radarClients, radar.snapshot());
  }
  if (orderbookClients.size > 0) {
    broadcastSet(orderbookClients, orderbookSlim());
  }
}, 3000);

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

  // ── Auth Endpoints (herkese açık) ──
  const sendJson = (status, obj, extraHeaders = {}) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(JSON.stringify(obj));
  };

  if (url.pathname === '/api/auth/me' && req.method === 'GET') {
    const chk = auth.getSession(req, { touch: true });
    if (!chk.ok) {
      if (chk.reason === 'stealth_cut') {
        sendJson(503, { ok: false, serviceUnavailable: true, code: 'HL-FEED-503' });
        return;
      }
      sendJson(200, { authenticated: false });
      return;
    }
    const s = chk.session;
    const counts = s.role === 'admin' ? auth.getOnlineCounts() : null;
    sendJson(200, {
      authenticated: true,
      role: s.role,
      label: s.codeLabel,
      counts,
    });
    return;
  }

  if (url.pathname === '/api/auth/login' && req.method === 'POST') {
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw || '{}');
      const r = auth.attemptLogin(req, body.password);
      if (!r.ok) {
        sendJson(r.status || 401, {
          ok: false,
          serviceUnavailable: Boolean(r.serviceUnavailable),
          error: r.error,
        });
        return;
      }
      const counts = r.session.role === 'admin' ? auth.getOnlineCounts() : null;
      sendJson(
        200,
        {
          ok: true,
          authenticated: true,
          role: r.session.role,
          label: r.session.codeLabel,
          counts,
        },
        { 'Set-Cookie': r.setCookie }
      );
    } catch {
      sendJson(400, { ok: false, error: 'Geçersiz istek.' });
    }
    return;
  }

  if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
    const r = auth.logout(req);
    sendJson(200, { ok: true }, { 'Set-Cookie': r.setCookie });
    return;
  }

  if (url.pathname === '/api/auth/ping' && req.method === 'POST') {
    let tab = null;
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw || '{}');
      tab = body?.tab || null;
    } catch {}
    const chk = auth.getSession(req, { touch: true, tab });
    if (!chk.ok) {
      if (chk.reason === 'stealth_cut') {
        sendJson(503, { ok: false, serviceUnavailable: true, code: 'HL-FEED-503' });
        return;
      }
      sendJson(401, { ok: false, unauthorized: true });
      return;
    }
    const counts = chk.session.role === 'admin' ? auth.getOnlineCounts() : null;
    sendJson(200, { ok: true, role: chk.session.role, counts });
    return;
  }

  // ── Tüm diğer /api/* uç noktaları oturum zorunludur ──
  let authSession = null;
  if (url.pathname.startsWith('/api/')) {
    const chk = auth.getSession(req, { touch: false });
    if (!chk.ok) {
      if (chk.reason === 'stealth_cut') {
        sendJson(503, { ok: false, serviceUnavailable: true, code: 'HL-FEED-503' });
        return;
      }
      sendJson(401, { ok: false, unauthorized: true });
      return;
    }
    authSession = chk.session;
  }

  // ── Yönetici (Admin) Uç Noktaları ──
  if (url.pathname.startsWith('/api/admin/')) {
    if (!authSession || authSession.role !== 'admin') {
      sendJson(403, { ok: false, error: 'Yetkisiz erişim.' });
      return;
    }
    if (url.pathname === '/api/admin/overview' && req.method === 'GET') {
      sendJson(200, auth.adminOverview());
      return;
    }
    try {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : {};
      if (url.pathname === '/api/admin/stealth-global' && req.method === 'POST') {
        sendJson(200, { ok: true, overview: auth.setGlobalStealthCut(body.enabled) });
        return;
      }
      if (url.pathname === '/api/admin/code/create' && req.method === 'POST') {
        const r = auth.createGuestCode(body);
        sendJson(r.error ? 400 : 200, r);
        return;
      }
      if (url.pathname === '/api/admin/code/update' && req.method === 'POST') {
        const r = auth.updateGuestCode(body);
        sendJson(r.error ? 400 : 200, r);
        return;
      }
      if (url.pathname === '/api/admin/code/delete' && req.method === 'POST') {
        const r = auth.deleteGuestCode(body.id);
        sendJson(r.error ? 400 : 200, r);
        return;
      }
      if (url.pathname === '/api/admin/session/stealth' && req.method === 'POST') {
        const r = auth.setSessionStealthCut(body.sid, body.enabled);
        sendJson(r.error ? 400 : 200, r);
        return;
      }
      if (url.pathname === '/api/admin/session/revoke' && req.method === 'POST') {
        const r = auth.revokeSession(body.sid);
        sendJson(r.error ? 400 : 200, r);
        return;
      }
      if (url.pathname === '/api/admin/password' && req.method === 'POST') {
        const r = auth.changeAdminPassword(body.newPassword);
        sendJson(r.error ? 400 : 200, r);
        return;
      }
    } catch {
      sendJson(400, { ok: false, error: 'Geçersiz istek.' });
      return;
    }
    sendJson(404, { ok: false, error: 'Bilinmeyen yönetici işlemi.' });
    return;
  }

  if (url.pathname === '/api/bootstrap') {
    sendCompressed(
      req,
      res,
      200,
      'application/json; charset=utf-8',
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
          sendCompressed(req, res, 200, 'application/json; charset=utf-8', text);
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
        sendCompressed(req, res, 200, 'application/json; charset=utf-8', cached.text);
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
        sendCompressed(req, res, 200, 'application/json; charset=utf-8', cached.text);
        return;
      }
      sendCompressed(req, res, out.status, 'application/json; charset=utf-8', out.text);
    } catch (err) {
      sendCompressed(req, res, 502, 'application/json; charset=utf-8', JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (url.pathname === '/api/spot') {
    try {
      const payload = await getClassicSpot();
      sendCompressed(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(payload));
    } catch (err) {
      sendCompressed(req, res, 502, 'application/json; charset=utf-8', JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (url.pathname === '/api/radar') {
    sendCompressed(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(radar.snapshot()));
    return;
  }

  if (url.pathname === '/api/radar/stream') {
    const client = createSseClient(req, res, radarClients, authSession?.sid);
    client.send(`retry: 4000\ndata: ${JSON.stringify(radar.snapshot())}\n\n`);
    return;
  }

  if (url.pathname === '/api/orderbook') {
    sendCompressed(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(orderbookSlim()));
    return;
  }

  if (url.pathname === '/api/orderbook/stream') {
    const client = createSseClient(req, res, orderbookClients, authSession?.sid);
    client.send(`retry: 4000\ndata: ${JSON.stringify(orderbookSlim())}\n\n`);
    return;
  }

  if (url.pathname === '/api/xyz100') {
    sendCompressed(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(radar.xyz100Snapshot() || { loading: true }));
    return;
  }

  if (url.pathname === '/api/xyz100/stream') {
    const client = createSseClient(req, res, xyzClients, authSession?.sid);
    const snap = radar.xyz100Snapshot();
    if (snap) client.send(`retry: 4000\ndata: ${JSON.stringify(snap)}\n\n`);
    return;
  }

  if (url.pathname === '/api/commentary' && req.method === 'GET') {
    if (commentaryItems.length === 0 && commentaryEnabled) {
      await generateCommentary('periodic').catch(() => {});
    }
    sendCompressed(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(commentaryPayload()));
    return;
  }

  if (url.pathname === '/api/commentary/config' && req.method === 'POST') {
    try {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : {};
      let changed = false;
      if (typeof body.enabled === 'boolean' && body.enabled !== commentaryEnabled) {
        commentaryEnabled = body.enabled;
        changed = true;
      }
      if (body.intervalMin !== undefined) {
        const parsed = Math.round(Number(body.intervalMin));
        if (Number.isFinite(parsed)) {
          const clamped = Math.max(1, Math.min(180, parsed));
          if (clamped !== commentaryIntervalMin) {
            commentaryIntervalMin = clamped;
            changed = true;
          }
        }
      }
      if (changed || body.reschedule) {
        saveCommentaryConfig();
        if (commentaryEnabled) {
          scheduleNextCommentary(commentaryIntervalMin * 60_000);
        } else {
          scheduleNextCommentary(0);
        }
        broadcastCommentary();
      }
      sendCompressed(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(commentaryPayload()));
    } catch {
      sendCompressed(req, res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Geçersiz yorum ayarı.' }));
    }
    return;
  }

  if (url.pathname === '/api/commentary/now' && req.method === 'POST') {
    const now = Date.now();
    if (now - lastManualCommentaryAt >= 12_000 || commentaryItems.length === 0) {
      lastManualCommentaryAt = now;
      await generateCommentary('manual', 'Manuel anlık yorum').catch(() => {});
    }
    sendCompressed(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(commentaryPayload()));
    return;
  }

  if (url.pathname === '/api/commentary/stream') {
    if (commentaryItems.length === 0 && commentaryEnabled) {
      await generateCommentary('periodic').catch(() => {});
    }
    const client = createSseClient(req, res, commentaryClients, authSession?.sid);
    client.send(`retry: 5000\ndata: ${JSON.stringify(commentaryPayload())}\n\n`);
    return;
  }

  if (url.pathname === '/api/snapshots') {
    sendCompressed(req, res, 200, 'application/json; charset=utf-8', JSON.stringify({ updatedAt: Date.now(), history: snapHistory }));
    return;
  }

  // Static files from dist/ (gzip + immutable cache for hashed /assets/*)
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
  const contentType = MIME[ext] || 'application/octet-stream';
  const isHashedAsset = url.pathname.startsWith('/assets/');
  const cacheHeader = isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache';
  if (ext === '.js' || ext === '.css' || ext === '.html' || ext === '.svg' || ext === '.json') {
    sendCompressed(req, res, 200, contentType, fs.readFileSync(filePath), { 'Cache-Control': cacheHeader });
    return;
  }
  res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': cacheHeader });
  fs.createReadStream(filePath).pipe(res);
});

server.on('error', (err) => {
  console.error('Server error:', err);
});

server.listen(PORT, () => {
  console.log(`Market Terminal listening on http://localhost:${PORT}`);
});
