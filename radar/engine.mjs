// Pozisyon & Momentum Radarı — sunucu tarafı sinyal motoru
// Veri: Hyperliquid public WS (activeAssetCtx + trades + l2Book) + REST (candleSnapshot, fundingHistory, metaAndAssetCtxs)
// Çıktı: piyasa başına 5/15/60 dk pozisyon rejimi, taker akışı (CVD), defter dengesi, basis z, crowding,
//        squeeze/tasfiye riski, 15/60 dk yön eğilimi, alarm akışı ve ileri-getiri doğrulaması.

import fs from 'node:fs';
import path from 'node:path';

const HL_INFO = 'https://api.hyperliquid.xyz/info';
const HL_WS = 'wss://api.hyperliquid.xyz/ws';

const SAMPLE_MS = 5_000; // ctx örnekleme aralığı
const KEEP_MS = 6 * 3600_000; // bellekte tutulan geçmiş
const MINUTE_KEEP_MS = 3 * 3600_000; // dakikalık taker hacim kovaları
const PERSIST_MS = 60_000;
const LOOKUP_TOL_MS = 90_000; // "W dk önce" değeri için tolerans
const BOOK_BAND = 0.003; // defter dengesi: mid ±%0.3
const WINDOWS = [5, 15, 60];

export const RADAR_MARKETS = [
  { id: 'xyz100', coin: 'xyz:XYZ100', ticker: 'XYZ100', name: 'Nasdaq 100 (XYZ)', group: 'core' },
  { id: 'sp500', coin: 'xyz:SP500', ticker: 'SP500', name: 'S&P 500', group: 'core' },
  { id: 'gold', coin: 'xyz:GOLD', ticker: 'GOLD', name: 'Ons Altın', group: 'core' },
  { id: 'nvda', coin: 'xyz:NVDA', ticker: 'NVDA', name: 'Nvidia', group: 'tech' },
  { id: 'aapl', coin: 'xyz:AAPL', ticker: 'AAPL', name: 'Apple', group: 'tech' },
  { id: 'msft', coin: 'xyz:MSFT', ticker: 'MSFT', name: 'Microsoft', group: 'tech' },
  { id: 'tsla', coin: 'xyz:TSLA', ticker: 'TSLA', name: 'Tesla', group: 'tech' },
  { id: 'amzn', coin: 'xyz:AMZN', ticker: 'AMZN', name: 'Amazon', group: 'tech' },
  { id: 'meta', coin: 'xyz:META', ticker: 'META', name: 'Meta', group: 'tech' },
  { id: 'googl', coin: 'xyz:GOOGL', ticker: 'GOOGL', name: 'Alphabet', group: 'tech' },
  { id: 'amd', coin: 'xyz:AMD', ticker: 'AMD', name: 'AMD', group: 'tech' },
  { id: 'nflx', coin: 'xyz:NFLX', ticker: 'NFLX', name: 'Netflix', group: 'tech' },
  { id: 'mu', coin: 'xyz:MU', ticker: 'MU', name: 'Micron', group: 'tech' },
  { id: 'pltr', coin: 'xyz:PLTR', ticker: 'PLTR', name: 'Palantir', group: 'tech' },
  { id: 'asml', coin: 'xyz:ASML', ticker: 'ASML', name: 'ASML', group: 'tech' },
  { id: 'intc', coin: 'xyz:INTC', ticker: 'INTC', name: 'Intel', group: 'tech' },
  { id: 'crwd', coin: 'xyz:CRWD', ticker: 'CRWD', name: 'CrowdStrike', group: 'tech' },
  { id: 'qcom', coin: 'xyz:QCOM', ticker: 'QCOM', name: 'Qualcomm', group: 'tech' },
  { id: 'spcx', coin: 'xyz:SPCX', ticker: 'SPCX', name: 'SpaceX', group: 'tech' },
  { id: 'ant', coin: 'xyz:ANT', ticker: 'ANT', name: 'Anthropic', group: 'tech' },
  { id: 'oai', coin: 'io:OAI', ticker: 'OAI', name: 'OpenAI', group: 'tech' },
  { id: 'btc', coin: 'BTC', ticker: 'BTCUSD', name: 'Bitcoin', group: 'other' },
  { id: 'eth', coin: 'ETH', ticker: 'ETHUSD', name: 'Ethereum', group: 'other' },
  { id: 'eur', coin: 'xyz:EUR', ticker: 'EURUSD', name: 'EUR / USD', group: 'other' },
  { id: 'gbp', coin: 'xyz:GBP', ticker: 'GBPUSD', name: 'GBP / USD', group: 'other' },
  { id: 'jpy', coin: 'xyz:JPY', ticker: 'USDJPY', name: 'USD / JPY', group: 'other' },
  { id: 'brent', coin: 'xyz:BRENTOIL', ticker: 'BRENT', name: 'Brent Oil', group: 'other' },
];

export const RADAR_GROUPS = [
  { id: 'core', title: 'Öncelikli: Nasdaq · S&P 500 · Ons Altın', primary: true },
  { id: 'tech', title: 'US Tech & AI', primary: true },
  { id: 'other', title: 'Kripto, FX & Petrol (İkincil)', secondary: true },
];

export const REGIMES = {
  LONG_BUILD: { label: 'LONG KURULUYOR', dir: 1, tone: 'up' },
  SHORT_BUILD: { label: 'SHORT KURULUYOR', dir: -1, tone: 'down' },
  SHORT_COVER: { label: 'SHORT KAPANIYOR', dir: 0.6, tone: 'up2' },
  LONG_UNWIND: { label: 'LONG ÇÖZÜLÜYOR', dir: -0.6, tone: 'down2' },
  ACCUM: { label: 'POZİSYON BİRİKİYOR', dir: 0, tone: 'warn' },
  DELEV: { label: 'POZİSYON AZALIYOR', dir: 0, tone: 'flat' },
  DRIFT_UP: { label: "OI'SIZ YÜKSELİŞ", dir: 0.3, tone: 'up3' },
  DRIFT_DOWN: { label: "OI'SIZ DÜŞÜŞ", dir: -0.3, tone: 'down3' },
  NEUTRAL: { label: 'NÖTR / YATAY', dir: 0, tone: 'flat' },
  WARM: { label: 'ISINIYOR', dir: 0, tone: 'dim' },
};

// ───────────────────────── yardımcılar ─────────────────────────
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const num = (x) => {
  if (x == null) return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tanh = Math.tanh;
const round = (x, d = 0) => (fin(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);

function std(arr) {
  if (arr.length < 2) return null;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  const v = arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1);
  return Math.sqrt(v);
}
function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}
function idxAtOrBefore(arr, t) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].t <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
function valueAt(arr, key, t, tol = LOOKUP_TOL_MS) {
  let i = idxAtOrBefore(arr, t);
  while (i >= 0 && arr[i].t >= t - tol) {
    const v = arr[i][key];
    if (fin(v)) return v;
    i -= 1;
  }
  return null;
}

async function hlInfo(body, timeout = 12_000) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await fetch(HL_INFO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    if (res.status === 429 && attempt < 3) {
      await sleep(1500 * 2 ** attempt);
      continue;
    }
    if (!res.ok) throw new Error(`HL ${body.type} HTTP ${res.status}`);
    return res.json();
  }
}

// HL faiz bileşeni (funding tabanı): ana dex 0.00125%/s, HIP-3 dex'leri gözlemlenen 0.000625%/s
function baseFunding(coin) {
  return coin.includes(':') ? 0.00000625 : 0.0000125;
}

// ───────────────────────── motor ─────────────────────────
export function createRadar({ dataDir, markets = RADAR_MARKETS, seedSnapshots = null, getSpot = null, log = console } = {}) {
  const FILE = dataDir ? path.join(dataDir, 'radar.json') : null;
  const startedAt = Date.now();
  const byId = new Map();
  const byCoin = new Map();
  for (const spec of markets) {
    const m = {
      spec,
      ctx: null,
      ctxAt: 0,
      cumBuy: 0,
      cumSell: 0,
      tradeStart: Date.now(),
      tids: new Set(),
      tidQ: [],
      minute: new Map(), // minuteTs -> { b, s }
      book: null,
      bookRaw: null,
      bookWide: null,
      bookMega: null,
      wallSeen: new Map(),
      imbEma: null,
      imbAt: 0,
      samples: [],
      candles: [],
      ohlc1m: [],
      ohlc5mDay: [],
      ohlc15m: [],
      ohlc1h: [],
      ohlc1d: [],
      fund24: null,
      sig: null,
      reg15: { code: null, n: 0, announced: null },
      lastFundSign: 0,
      cool: {},
      analysis: null,
    };
    byId.set(spec.id, m);
    byCoin.set(spec.coin, m);
  }

  let events = [];
  let preds = [];
  let outcomes = [];
  let ws = null;
  let wsStatus = 'connecting';
  let lastMsgAt = 0;
  let backoff = 1000;
  let snapshotCache = { at: 0, payload: null };
  let lastMinuteCheck = 0;

  const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || '';
  const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
  const UPSTASH_KEY = 'gmt:radar_state_v1';

  function hydrateState(raw) {
    if (!raw || typeof raw !== 'object') return 0;
    const now = Date.now();
    let count = 0;
    for (const [id, d] of Object.entries(raw.markets || {})) {
      const m = byId.get(id);
      if (!m) continue;
      m.samples = (d.samples || []).filter((s) => s.t >= now - KEEP_MS);
      m.cumBuy = d.cumBuy || 0;
      m.cumSell = d.cumSell || 0;
      for (const [k, v] of d.minute || []) if (Number(k) >= now - MINUTE_KEEP_MS) m.minute.set(Number(k), v);
      m.fund24 = d.fund24 ?? null;
      count += 1;
    }
    events = (raw.events || []).filter((e) => e.t >= now - 24 * 3600_000);
    preds = (raw.preds || []).filter((p) => p.t >= now - 2 * 3600_000);
    outcomes = (raw.outcomes || []).filter((o) => o.t >= now - 24 * 3600_000);
    return count;
  }

  // ── kalıcılık ──
  async function load() {
    if (FILE && fs.existsSync(FILE)) {
      try {
        const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
        const n = hydrateState(raw);
        if (n > 0) {
          log.log(`[radar] geçmiş yüklendi (${n} piyasa)`);
          return;
        }
      } catch (err) {
        log.error('[radar] yükleme hatası:', err.message);
      }
    }
    if (UPSTASH_URL && UPSTASH_TOKEN) {
      try {
        const res = await fetch(`${UPSTASH_URL}/get/${encodeURIComponent(UPSTASH_KEY)}`, {
          headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const j = await res.json();
          if (typeof j?.result === 'string' && j.result.startsWith('{')) {
            const n = hydrateState(JSON.parse(j.result));
            log.log(`[radar] bulut geçmişi yüklendi (${n} piyasa)`);
          }
        }
      } catch (err) {
        log.error('[radar] bulut yükleme hatası:', err.message);
      }
    }
  }

  function persist() {
    if (!FILE && !(UPSTASH_URL && UPSTASH_TOKEN)) return;
    try {
      const out = { savedAt: Date.now(), markets: {}, events: events.slice(0, 300), preds, outcomes };
      for (const [id, m] of byId) {
        // 15 sn çözünürlüğe incelt
        const thin = [];
        let lastT = 0;
        for (const s of m.samples) {
          if (s.t - lastT >= 14_000) {
            thin.push(s);
            lastT = s.t;
          }
        }
        out.markets[id] = {
          samples: thin,
          cumBuy: m.cumBuy,
          cumSell: m.cumSell,
          minute: [...m.minute.entries()],
          fund24: m.fund24,
        };
      }
      const json = JSON.stringify(out);
      if (FILE) {
        const tmp = `${FILE}.tmp`;
        fs.writeFileSync(tmp, json);
        fs.renameSync(tmp, FILE);
      }
      if (UPSTASH_URL && UPSTASH_TOKEN) {
        fetch(`${UPSTASH_URL}/set/${encodeURIComponent(UPSTASH_KEY)}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'text/plain' },
          body: json,
          signal: AbortSignal.timeout(8000),
        }).catch(() => {});
      }
    } catch (err) {
      log.error('[radar] kayıt hatası:', err.message);
    }
  }

  // ── canlı 1dk OHLCV mumu güncelleme (XYZ100 için) ──
  function updateLiveOhlc(m, px, volUsd, ts) {
    if (m.spec.id !== 'xyz100' || !fin(px) || px <= 0) return;
    const minT = Math.floor(ts / 60_000) * 60_000;
    const arr = m.ohlc1m;
    const last = arr[arr.length - 1];
    if (!last || minT > last.t) {
      arr.push({ t: minT, o: last ? last.c : px, h: Math.max(last ? last.c : px, px), l: Math.min(last ? last.c : px, px), c: px, v: volUsd || 0 });
      if (arr.length > 420) arr.shift();
    } else if (minT === last.t) {
      if (px > last.h) last.h = px;
      if (px < last.l) last.l = px;
      last.c = px;
      if (volUsd > 0) last.v += volUsd;
    }
  }

  // ── veri uygulama ──
  function applyCtx(m, ctx) {
    const mark = num(ctx.markPx);
    if (mark == null) return;
    const now = Date.now();
    m.ctx = {
      mark,
      oracle: num(ctx.oraclePx),
      mid: num(ctx.midPx),
      funding: num(ctx.funding),
      oi: num(ctx.openInterest),
      premium: num(ctx.premium),
      impBid: num(ctx.impactPxs?.[0]),
      impAsk: num(ctx.impactPxs?.[1]),
      vol24: num(ctx.dayNtlVlm),
      prevDay: num(ctx.prevDayPx),
    };
    m.ctxAt = now;
    updateLiveOhlc(m, mark, 0, now);
  }

  function applyTrades(m, list) {
    for (const tr of list) {
      const tid = tr.tid;
      if (tid != null) {
        if (m.tids.has(tid)) continue;
        m.tids.add(tid);
        m.tidQ.push(tid);
        if (m.tidQ.length > 5000) m.tids.delete(m.tidQ.shift());
      }
      const time = Number(tr.time);
      // abonelik anlık görüntüsündeki eski işlemler (motor başlamadan önce) sayılmaz
      if (!Number.isFinite(time) || time < m.tradeStart - 1000) continue;
      const px = num(tr.px);
      const sz = num(tr.sz);
      if (px == null || sz == null) continue;
      const usd = px * sz;
      updateLiveOhlc(m, px, usd, time);
      const key = Math.floor(time / 60_000) * 60_000;
      const b = m.minute.get(key) || { b: 0, s: 0, n: 0 };
      b.n = (b.n || 0) + 1;
      if (tr.side === 'B') {
        m.cumBuy += usd;
        b.b += usd;
      } else {
        m.cumSell += usd;
        b.s += usd;
      }
      m.minute.set(key, b);
    }
  }

  const BOOK_FOCUS_IDS = [
    'xyz100',
    'nvda',
    'sp500',
    'gold',
    'aapl',
    'msft',
    'tsla',
    'amzn',
    'meta',
    'googl',
    'amd',
    'pltr',
    'nflx',
    'mu',
    'asml',
  ];
  const BOOK_FOCUS_SET = new Set(BOOK_FOCUS_IDS);

  function parseSideLevels(levels, mid, isBid) {
    const out = [];
    let cum = 0;
    for (const l of levels) {
      const px = num(l.px);
      const sz = num(l.sz);
      if (px == null || sz == null || px <= 0) continue;
      const usd = px * sz;
      cum += usd;
      const bps = isBid ? ((mid - px) / mid) * 1e4 : ((px - mid) / mid) * 1e4;
      out.push({ px, sz, usd: Math.round(usd), cum: Math.round(cum), n: Number(l.n) || 1, bps: round(Math.max(0, bps), 2) });
    }
    return out;
  }

  function applyBook(m, data) {
    const rawBids = data?.levels?.[0];
    const rawAsks = data?.levels?.[1];
    if (!Array.isArray(rawBids) || !Array.isArray(rawAsks) || !rawBids.length || !rawAsks.length) return;
    const bb = num(rawBids[0].px);
    const ba = num(rawAsks[0].px);
    if (bb == null || ba == null || bb <= 0 || ba <= 0) return;
    const mid = (bb + ba) / 2;
    const now = Date.now();
    const bids = parseSideLevels(rawBids, mid, true);
    const asks = parseSideLevels(rawAsks, mid, false);
    if (!bids.length || !asks.length) return;

    const bidStep = bids.length >= 2 ? Math.abs(bids[0].px - bids[1].px) : 0;
    const askStep = asks.length >= 2 ? Math.abs(asks[1].px - asks[0].px) : 0;
    const stepPx = bidStep > 0 && askStep > 0 ? Math.min(bidStep, askStep) : bidStep || askStep || mid * 0.0001;
    const stepBps = round((stepPx / mid) * 1e4, 3);

    const makeBookObj = (bArr, aArr) => {
      const bSpan = bArr[bArr.length - 1]?.bps || 0.1;
      const aSpan = aArr[aArr.length - 1]?.bps || 0.1;
      const sBps = round(Math.max(0.1, (bSpan + aSpan) / 2), 2);
      const b0 = bArr[0];
      const a0 = aArr[0];
      const mPx = b0 && a0 && b0.sz + a0.sz > 0 ? (b0.px * a0.sz + a0.px * b0.sz) / (b0.sz + a0.sz) : mid;
      return {
        mid,
        bb: b0?.px ?? bb,
        ba: a0?.px ?? ba,
        spreadBps: round((((a0?.px ?? ba) - (b0?.px ?? bb)) / mid) * 1e4, 2),
        microBps: round(((mPx - mid) / mid) * 1e4, 2),
        spanBps: sBps,
        stepBps,
        bidSpanBps: round(bSpan, 1),
        askSpanBps: round(aSpan, 1),
        bids: bArr,
        asks: aArr,
        at: now,
      };
    };

    const mergeFastOverlay = (prevBook, freshBids, freshAsks) => {
      if (!prevBook || freshBids.length >= 15 || prevBook.bids.length <= freshBids.length) {
        return makeBookObj(freshBids, freshAsks);
      }
      const stitch = (fresh, prev, isBid) => {
        const lastPx = fresh[fresh.length - 1].px;
        const tail = prev.filter((l) => (isBid ? l.px < lastPx : l.px > lastPx));
        let cum = 0;
        const out = [];
        for (const l of [...fresh, ...tail]) {
          cum += l.usd;
          const bps = isBid ? ((mid - l.px) / mid) * 1e4 : ((l.px - mid) / mid) * 1e4;
          out.push({ ...l, cum: Math.round(cum), bps: round(Math.max(0, bps), 2) });
        }
        return out.slice(0, 20);
      };
      return makeBookObj(stitch(freshBids, prevBook.bids, true), stitch(freshAsks, prevBook.asks, false));
    };

    // Ham (yakın) vs Geniş (nSigFigs:4) defteri adım büyüklüğüne (stepBps) göre ayırt et
    let isWide = false;
    if (BOOK_FOCUS_SET.has(m.spec.id)) {
      if (!m.bookRaw && !m.bookWide) {
        m.bookRaw = makeBookObj(bids, asks);
      } else if (m.bookRaw && !m.bookWide) {
        if (stepBps > (m.bookRaw.stepBps || 0.01) * 1.8) {
          m.bookWide = makeBookObj(bids, asks);
          isWide = true;
        } else if (stepBps < (m.bookRaw.stepBps || 0.01) / 1.8) {
          m.bookWide = m.bookRaw;
          m.bookRaw = makeBookObj(bids, asks);
        } else {
          m.bookRaw = mergeFastOverlay(m.bookRaw, bids, asks);
        }
      } else if (!m.bookRaw && m.bookWide) {
        m.bookRaw = makeBookObj(bids, asks);
      } else {
        const dRaw = Math.abs(Math.log(Math.max(0.001, stepBps) / Math.max(0.001, m.bookRaw.stepBps || 0.01)));
        const dWide = Math.abs(Math.log(Math.max(0.001, stepBps) / Math.max(0.001, m.bookWide.stepBps || 0.01)));
        if (dWide < dRaw) {
          m.bookWide = mergeFastOverlay(m.bookWide, bids, asks);
          isWide = true;
        } else {
          m.bookRaw = mergeFastOverlay(m.bookRaw, bids, asks);
        }
      }
    } else {
      m.bookRaw = mergeFastOverlay(m.bookRaw, bids, asks);
    }

    // Duvar kalıcılığı (wall persistence): kalın emirler ne zamandır yerinde?
    if (BOOK_FOCUS_SET.has(m.spec.id)) {
      const allUsd = [...bids, ...asks].map((l) => l.usd).filter((v) => v > 0);
      const med = median(allUsd) || 1;
      const totUsd = allUsd.reduce((a, b) => a + b, 0) || 1;
      const wallCut = Math.max(med * 2.3, totUsd * 0.065);
      const tag = isWide ? 'W' : 'R';
      const activeKeys = new Set();
      for (const [side, arr] of [
        ['B', bids],
        ['A', asks],
      ]) {
        for (const l of arr) {
          if (l.usd < wallCut) continue;
          const key = `${tag}:${side}:${l.px}`;
          activeKeys.add(key);
          const prev = m.wallSeen.get(key);
          if (prev) {
            prev.lastAt = now;
            if (l.usd > prev.maxUsd) prev.maxUsd = l.usd;
          } else {
            m.wallSeen.set(key, { firstAt: now, lastAt: now, maxUsd: l.usd });
          }
        }
      }
      for (const [k, v] of m.wallSeen) {
        if (k.startsWith(`${tag}:`) && !activeKeys.has(k) && now - v.lastAt > 8000) {
          m.wallSeen.delete(k);
        }
      }
    }

    // Ana radar defter dengesi ham defterden (veya sadece geniş varsa ondan) beslenir
    if (!isWide || !m.bookRaw) {
      let bUsd = 0;
      let aUsd = 0;
      for (const l of bids) {
        if (l.px < mid * (1 - BOOK_BAND)) break;
        bUsd += l.usd;
      }
      for (const l of asks) {
        if (l.px > mid * (1 + BOOK_BAND)) break;
        aUsd += l.usd;
      }
      const tot = bUsd + aUsd;
      const imb = tot > 0 ? (bUsd - aUsd) / tot : 0;
      if (m.imbEma == null) m.imbEma = imb;
      else {
        const a = 1 - Math.exp(-(now - m.imbAt) / 20_000);
        m.imbEma += a * (imb - m.imbEma);
      }
      m.imbAt = now;
      const activeB = isWide ? m.bookWide : m.bookRaw;
      m.book = { imb, bidUsd: bUsd, askUsd: aUsd, spreadBps: activeB?.spreadBps ?? round(((ba - bb) / mid) * 1e4, 2), at: now };
    }
  }

  // ── WebSocket ──
  function connect() {
    wsStatus = 'connecting';
    let sock;
    try {
      sock = new WebSocket(HL_WS);
    } catch (err) {
      log.error('[radar] WS oluşturulamadı:', err.message);
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 30_000);
      return;
    }
    ws = sock;
    sock.onopen = () => {
      wsStatus = 'live';
      backoff = 1000;
      lastMsgAt = Date.now();
      for (const m of byId.values()) {
        m.tradeStart = Math.max(m.tradeStart, 0);
        sock.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'activeAssetCtx', coin: m.spec.coin } }));
        sock.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'trades', coin: m.spec.coin } }));
        // Tam 20 kademe derinlik (fast:false)
        sock.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'l2Book', coin: m.spec.coin } }));
        if (BOOK_FOCUS_SET.has(m.spec.id)) {
          // 500ms canlı üst-5 güncelleme + geniş 20 kademe (nSigFigs:4)
          sock.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'l2Book', coin: m.spec.coin, fast: true } }));
          sock.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'l2Book', coin: m.spec.coin, nSigFigs: 4 } }));
        }
      }
      log.log('[radar] Hyperliquid WS bağlı (çift kademeli emir defteri aktif)');
    };
    sock.onmessage = (e) => {
      lastMsgAt = Date.now();
      if (typeof e.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      const ch = msg.channel;
      const d = msg.data;
      if (ch === 'activeAssetCtx') {
        const m = byCoin.get(d?.coin);
        if (m && d.ctx) applyCtx(m, d.ctx);
      } else if (ch === 'trades') {
        if (!Array.isArray(d) || !d.length) return;
        const m = byCoin.get(d[0].coin);
        if (m) applyTrades(m, d);
      } else if (ch === 'l2Book') {
        const m = byCoin.get(d?.coin);
        if (m) applyBook(m, d);
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      wsStatus = 'reconnecting';
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 30_000);
    };
    sock.onerror = () => {
      try {
        sock.close();
      } catch {
        /* ignore */
      }
    };
  }

  setInterval(() => {
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ method: 'ping' }));
      } catch {
        /* ignore */
      }
    }
    if (ws && Date.now() - lastMsgAt > 60_000 && wsStatus === 'live') {
      log.warn('[radar] WS sessiz, yeniden bağlanılıyor');
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
  }, 30_000);

  // ── REST: ctx yedeği (yalnızca WS sessiz veya eksik piyasa varsa çağrılır) ──
  async function refreshCtxRest() {
    const now = Date.now();
    for (const dex of ['', 'xyz', 'io']) {
      const needs = [...byId.values()].some((m) => {
        const mDex = m.spec.coin.includes(':') ? m.spec.coin.split(':')[0] : '';
        return mDex === dex && (!m.ctx || now - m.ctxAt > 35_000);
      });
      if (!needs) continue;
      try {
        const [meta, ctxs] = await hlInfo({ type: 'metaAndAssetCtxs', dex });
        meta?.universe?.forEach((u, i) => {
          const m = byCoin.get(u?.name);
          if (m && ctxs[i] && Date.now() - m.ctxAt > 20_000) applyCtx(m, ctxs[i]);
        });
      } catch (err) {
        log.error(`[radar] ctx REST (${dex || 'main'}):`, err.message);
      }
    }
  }

  async function warmCandles() {
    const end = Date.now();
    const start = end - KEEP_MS;
    for (const m of byId.values()) {
      try {
        const rows = await hlInfo({ type: 'candleSnapshot', req: { coin: m.spec.coin, interval: '1m', startTime: start, endTime: end } });
        if (Array.isArray(rows)) {
          // kapanış zamanı = açılış + 60 sn
          m.candles = rows.map((r) => ({ t: Number(r.t) + 60_000, c: num(r.c) })).filter((r) => fin(r.c));
          if (m.spec.id === 'xyz100') {
            const parsed = rows
              .map((r) => {
                const o = num(r.o);
                const h = num(r.h);
                const l = num(r.l);
                const c = num(r.c);
                const v = (num(r.v) || 0) * (c || 0);
                return { t: Number(r.t), o, h, l, c, v: Math.round(v) };
              })
              .filter((b) => fin(b.o) && fin(b.h) && fin(b.l) && fin(b.c))
              .sort((a, b) => a.t - b.t);
            // Canlı eklenmiş en güncel 1dk mumu koruyarak birleştir
            const map = new Map(parsed.map((b) => [b.t, b]));
            for (const live of m.ohlc1m) {
              const prev = map.get(live.t);
              if (prev) {
                prev.h = Math.max(prev.h, live.h);
                prev.l = Math.min(prev.l, live.l);
                prev.c = live.c;
                prev.v = Math.max(prev.v, live.v);
              } else {
                map.set(live.t, live);
              }
            }
            m.ohlc1m = [...map.values()].sort((a, b) => a.t - b.t).slice(-420);
          }
          m.sig = null;
        }
      } catch (err) {
        log.error(`[radar] mum ${m.spec.coin}:`, err.message);
      }
      await sleep(220);
    }
    // XYZ100 için 24 saatlik 5dk mumlar (gün içi High/Low/VWAP/açılış bağlamı için)
    const xyz = byId.get('xyz100');
    if (xyz) {
      try {
        const rows5 = await hlInfo({
          type: 'candleSnapshot',
          req: { coin: xyz.spec.coin, interval: '5m', startTime: end - 24 * 3600_000, endTime: end },
        });
        if (Array.isArray(rows5)) {
          xyz.ohlc5mDay = rows5
            .map((r) => {
              const o = num(r.o);
              const h = num(r.h);
              const l = num(r.l);
              const c = num(r.c);
              const v = (num(r.v) || 0) * (c || 0);
              return { t: Number(r.t), o, h, l, c, v: Math.round(v) };
            })
            .filter((b) => fin(b.o) && fin(b.h) && fin(b.l) && fin(b.c))
            .sort((a, b) => a.t - b.t);
        }
      } catch (err) {
        log.error('[radar] xyz100 5m mum:', err.message);
      }
      await refreshXyzHigherTfs();
      await refreshXyzMegaBook();
    }
    seedFromSnapshots();
    for (const m of byId.values()) m.sig = null;
    tick();
  }

  function parseOhlcRows(rows) {
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => {
        const o = num(r.o);
        const h = num(r.h);
        const l = num(r.l);
        const c = num(r.c);
        const v = (num(r.v) || 0) * (c || 0);
        return { t: Number(r.t), o, h, l, c, v: Math.round(v) };
      })
      .filter((b) => fin(b.o) && fin(b.h) && fin(b.l) && fin(b.c))
      .sort((a, b) => a.t - b.t);
  }

  async function refreshXyzHigherTfs() {
    const xyz = byId.get('xyz100');
    if (!xyz) return;
    const end = Date.now();
    const specs = [
      ['15m', end - 4 * 24 * 3600_000, 'ohlc15m'],
      ['1h', end - 14 * 24 * 3600_000, 'ohlc1h'],
      ['1d', end - 60 * 24 * 3600_000, 'ohlc1d'],
    ];
    for (const [interval, startTime, prop] of specs) {
      try {
        const rows = await hlInfo({
          type: 'candleSnapshot',
          req: { coin: xyz.spec.coin, interval, startTime, endTime: end },
        });
        const parsed = parseOhlcRows(rows);
        if (parsed.length) xyz[prop] = parsed;
      } catch (err) {
        log.error(`[radar] xyz100 ${interval} mum:`, err.message);
      }
      await sleep(220);
    }
  }

  async function refreshXyzMegaBook() {
    const xyz = byId.get('xyz100');
    if (!xyz) return;
    try {
      const data = await hlInfo({ type: 'l2Book', coin: xyz.spec.coin, nSigFigs: 3 });
      const rawB = data?.levels?.[0];
      const rawA = data?.levels?.[1];
      if (!Array.isArray(rawB) || !Array.isArray(rawA) || !rawB.length || !rawA.length) return;
      const mid = xyz.ctx?.mark ?? (num(rawB[0].px) + num(rawA[0].px)) / 2;
      if (!fin(mid) || mid <= 0) return;
      const bids = parseSideLevels(rawB, mid, true);
      const asks = parseSideLevels(rawA, mid, false);
      const allUsd = [...bids, ...asks].map((l) => l.usd).filter((v) => v > 0);
      const med = median(allUsd) || 1;
      const totUsd = allUsd.reduce((a, b) => a + b, 0) || 1;
      const wallCut = Math.max(med * 2.0, totUsd * 0.06);
      const tag = (arr) => arr.map((l) => ({ ...l, isWall: l.usd >= wallCut, mult: round(l.usd / med, 1) }));
      xyz.bookMega = { mid, bids: tag(bids), asks: tag(asks), at: Date.now() };
    } catch {
      /* keep previous mega book */
    }
  }

  async function refreshFunding() {
    const startTime = Date.now() - 24 * 3600_000;
    for (const m of byId.values()) {
      try {
        const rows = await hlInfo({ type: 'fundingHistory', coin: m.spec.coin, startTime });
        const rates = (rows || []).map((r) => num(r.fundingRate)).filter(fin);
        if (rates.length) m.fund24 = rates.reduce((a, b) => a + b, 0) / rates.length;
      } catch (err) {
        log.error(`[radar] funding ${m.spec.coin}:`, err.message);
      }
      await sleep(260);
    }
  }

  // Sunucunun mevcut 60 sn OI snapshot geçmişiyle (USD) OI pencerelerini anında doldur
  function seedFromSnapshots() {
    if (typeof seedSnapshots !== 'function') return;
    let hist;
    try {
      hist = seedSnapshots();
    } catch {
      return;
    }
    if (!hist) return;
    for (const [id, arr] of Object.entries(hist)) {
      const m = byId.get(id);
      if (!m || !Array.isArray(arr)) continue;
      const firstT = m.samples.length ? m.samples[0].t : Infinity;
      const seeded = [];
      for (const s of arr) {
        if (!(s.t < firstT - 30_000) || !fin(s.oi)) continue;
        const px = pxAt(m, s.t);
        if (!fin(px)) continue;
        seeded.push({ t: s.t, px, oi: s.oi / px, f: fin(s.f) ? s.f : null, seeded: 1 });
      }
      if (seeded.length) m.samples = [...seeded, ...m.samples];
    }
  }

  // ── fiyat/OI erişimi ──
  function pxAt(m, t) {
    const v = valueAt(m.samples, 'px', t, 30_000);
    if (v != null) return v;
    const i = idxAtOrBefore(m.candles, t);
    // Hyperliquid 1dk mumları işlemsiz dakikaları atlar; önceki mumun kapanışı o andaki gerçek son fiyattır
    if (i >= 0 && t - m.candles[i].t <= 120 * 60_000) return m.candles[i].c;
    return valueAt(m.samples, 'px', t, LOOKUP_TOL_MS);
  }
  const oiAt = (m, t) => valueAt(m.samples, 'oi', t);

  function flowWindow(m, now, W) {
    const from = now - W * 60_000;
    let b = 0;
    let s = 0;
    let n = 0;
    let oldest = m.tradeStart;
    for (const [k, v] of m.minute) {
      if (k < oldest) oldest = k;
      if (k + 60_000 <= from) continue;
      // kısmi kova: pencere başlangıcına düşen dakikayı oransal al
      const frac = k < from ? (k + 60_000 - from) / 60_000 : 1;
      b += v.b * frac;
      s += v.s * frac;
      n += (v.n || 1) * frac;
    }
    const vol = b + s;
    const coverage = clamp((now - oldest) / (W * 60_000), 0, 1);
    const flow = vol > 0 ? (b - s) / vol : null;
    // az işlem / kısa geçmiş → akış sinyalini küçült (1 işlemlik %100 alış yanıltmasın)
    const flowEff = flow != null ? flow * (n / (n + 25)) * coverage : null;
    return { buy: b, sell: s, vol, n: Math.round(n), cvd: b - s, flow, flowEff, coverage, covered: coverage >= 0.9 };
  }

  function computeSigma(m, now) {
    if (m.sig && now - m.sig.at < 30_000) return m.sig;
    const pr = [];
    const orr = [];
    let lp = null;
    let lo = null;
    for (let k = 60; k >= 0; k -= 1) {
      const t = now - k * 60_000;
      const p = pxAt(m, t);
      const o = oiAt(m, t);
      if (fin(p) && fin(lp) && lp > 0) pr.push(Math.log(p / lp));
      if (fin(o) && fin(lo) && lo > 0) orr.push(o / lo - 1);
      lp = p;
      lo = o;
    }
    const sp = pr.length >= 10 ? Math.max(std(pr), 0.00003) : null;
    let so = orr.length >= 8 ? Math.max(std(orr), 0.0002) : null;
    if (so == null && m.samples.length >= 2) {
      const subSteps = [];
      for (let i = 3; i < m.samples.length; i += 3) {
        const s0 = m.samples[i - 3];
        const s1 = m.samples[i];
        const dtMin = (s1.t - s0.t) / 60_000;
        if (fin(s0.oi) && fin(s1.oi) && s0.oi > 0 && s1.oi > 0 && dtMin >= 0.15 && dtMin <= 2.5) {
          subSteps.push((s1.oi / s0.oi - 1) / Math.sqrt(dtMin));
        }
      }
      if (subSteps.length >= 3) so = Math.max(std(subSteps) || 0, 0.00025);
      else so = 0.00035;
    }
    m.sig = { p: sp, o: so, at: now, nP: pr.length, nO: orr.length };
    return m.sig;
  }

  function basisStats(m, now) {
    const from = now - 60 * 60_000;
    const vals = [];
    let i = Math.max(0, idxAtOrBefore(m.samples, from));
    for (; i < m.samples.length; i += 3) {
      const s = m.samples[i];
      if (s.t < from || !fin(s.px) || !fin(s.or) || s.or <= 0) continue;
      vals.push(((s.px - s.or) / s.or) * 1e4);
    }
    if (vals.length < 20) return null;
    const mu = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.max(std(vals) || 0, 0.5);
    return { mu, sd };
  }

  function classify(retZ, oiZ, flow, oiPartial = false) {
    if (retZ == null) return { code: 'WARM', strength: 0, confirm: null };
    if (oiZ == null) {
      if (retZ >= 0.6) {
        return {
          code: 'DRIFT_UP',
          strength: clamp(Math.abs(retZ) / 4, 0, 1),
          confirm: flow != null ? (Math.abs(flow) > 0.05 && sgn(flow) > 0) : null,
          partial: true,
        };
      }
      if (retZ <= -0.6) {
        return {
          code: 'DRIFT_DOWN',
          strength: clamp(Math.abs(retZ) / 4, 0, 1),
          confirm: flow != null ? (Math.abs(flow) > 0.05 && sgn(flow) < 0) : null,
          partial: true,
        };
      }
      return { code: 'NEUTRAL', strength: 0, confirm: null, partial: true };
    }
    const P = 0.6;
    const O = 0.6;
    const pu = retZ >= P;
    const pd = retZ <= -P;
    const ou = oiZ >= O;
    const od = oiZ <= -O;
    let code = 'NEUTRAL';
    if (pu && ou) code = 'LONG_BUILD';
    else if (pd && ou) code = 'SHORT_BUILD';
    else if (pu && od) code = 'SHORT_COVER';
    else if (pd && od) code = 'LONG_UNWIND';
    else if (ou) code = 'ACCUM';
    else if (od) code = 'DELEV';
    else if (pu) code = 'DRIFT_UP';
    else if (pd) code = 'DRIFT_DOWN';
    const strength = clamp(Math.hypot(retZ, oiZ) / 4, 0, 1);
    let confirm = null;
    if (flow != null && ['LONG_BUILD', 'SHORT_BUILD', 'SHORT_COVER', 'LONG_UNWIND', 'DRIFT_UP', 'DRIFT_DOWN'].includes(code)) {
      confirm = Math.abs(flow) > 0.05 && sgn(flow) === sgn(retZ);
    }
    let hint = null;
    if (code === 'ACCUM' && flow != null) hint = flow > 0.12 ? 'long' : flow < -0.12 ? 'short' : null;
    return { code, strength, confirm, hint, partial: oiPartial };
  }

  function regimeDir(r, h) {
    if (!r) return 0;
    if (r.code === 'ACCUM') return r.hint === 'long' ? 0.4 : r.hint === 'short' ? -0.4 : 0;
    let d = REGIMES[r.code]?.dir ?? 0;
    if (h === 60 && (r.code === 'SHORT_COVER' || r.code === 'LONG_UNWIND')) d *= 0.5;
    if (r.confirm === false) d *= 0.5;
    return d === 0 ? 0 : d * Math.max(0.35, r.strength);
  }

  function biasFor(h, a) {
    const w = a.w;
    const avg2 = (x, y) => (x != null && y != null ? (x + y) / 2 : x ?? y);
    const mom =
      h === 15
        ? avg2(w[5].retZ != null ? tanh(w[5].retZ / 2) : null, w[15].retZ != null ? tanh(w[15].retZ / 2) : null)
        : avg2(w[15].retZ != null ? tanh(w[15].retZ / 2) : null, w[60].retZ != null ? tanh(w[60].retZ / 2) : null);
    const flowW = h === 15 ? w[15] : w[60];
    const flow = flowW.flowEff != null && flowW.vol > 0 ? clamp(flowW.flowEff * (h === 15 ? 2.5 : 3), -1, 1) : null;
    const book = a.imb != null ? clamp(a.imb * 1.5, -1, 1) : null;
    const pos = a.regime[h]?.code && a.regime[h].code !== 'WARM' ? regimeDir(a.regime[h], h) : null;
    const crowd = a.crowd != null ? -a.crowd / 100 : null;
    const spec =
      h === 15
        ? [
            ['Momentum', 0.3, mom],
            ['Taker Akışı', 0.25, flow],
            ['Emir Defteri', 0.15, book],
            ['Pozisyonlanma', 0.2, pos],
            ['Kalabalık (ters)', 0.1, crowd],
          ]
        : [
            ['Momentum', 0.25, mom],
            ['Taker Akışı', 0.2, flow],
            ['Emir Defteri', 0.05, book],
            ['Pozisyonlanma', 0.25, pos],
            ['Kalabalık (ters)', 0.25, crowd],
          ];
    let sw = 0;
    let swc = 0;
    let swa = 0;
    const comps = [];
    for (const [name, wt, c] of spec) {
      if (c == null || !fin(c)) {
        comps.push({ name, w: wt, v: null });
        continue;
      }
      sw += wt;
      swc += wt * c;
      swa += wt * Math.abs(c);
      comps.push({ name, w: wt, v: round(c, 2) });
    }
    if (sw === 0) return { score: null, label: 'VERİ YOK', conf: 0, agree: 0, comps };
    const raw = swc / sw;
    const coverage = sw;
    const agree = swa > 0 ? Math.abs(swc) / swa : 0;
    const score = Math.round(100 * tanh(1.8 * raw));
    const conf = calibrateConf(score, agree, coverage, h);
    const label =
      score >= 40 ? '↑ GÜÇLÜ' : score >= 15 ? '↑ ZAYIF' : score <= -40 ? '↓ GÜÇLÜ' : score <= -15 ? '↓ ZAYIF' : '→ NÖTR';
    return { score, label, conf, agree: Math.round(agree * 100), comps };
  }

  function empiricalHitRate(h) {
    const arr = outcomes.filter((o) => o.h === h);
    const n = arr.length;
    if (n === 0) return { rate: 0.5, n: 0 };
    const hits = arr.reduce((s, o) => s + o.hit, 0);
    // Bayesian shrinkage: az örnekte %50 öncüle çek, veri arttıkça gerçek isabete yaklaş
    const priorW = 12;
    const effN = Math.min(n, 48);
    const empirical = hits / n;
    const blended = (priorW * 0.5 + effN * empirical) / (priorW + effN);
    return { rate: blended, n };
  }

  function calibrateConf(score, agree, coverage = 1, h = 15) {
    const mag = clamp(Math.abs(score || 0) / 50, 0.2, 1);
    const internal = clamp(0.18 + 0.62 * agree * coverage * (0.4 + 0.6 * mag), 0.12, 0.85);
    const { rate, n } = empiricalHitRate(h === 60 ? 60 : 15);
    // Gerçek isabet oranı %50 altındaysa güveni aşağı kırparak kartın aşırı iyimser olmasını engelle
    const empFactor = n >= 6 ? clamp(rate / 0.52, 0.55, 1.15) : 0.88;
    return Math.round(clamp(internal * empFactor * 100, 12, 84));
  }

  function analyze(m, now) {
    const c = m.ctx;
    if (!c) return null;
    const sig = computeSigma(m, now);
    const w = {};
    for (const W of WINDOWS) {
      const t0 = now - W * 60_000;
      const pxAgo = pxAt(m, t0);
      const ret = fin(pxAgo) && pxAgo > 0 ? c.mark / pxAgo - 1 : null;
      const retZ = ret != null && sig.p ? clamp(ret / (sig.p * Math.sqrt(W)), -8, 8) : null;
      let oiAgo = oiAt(m, t0);
      let oiSpanMin = W;
      let oiPartial = false;
      if (!fin(oiAgo) && m.samples.length >= 2) {
        const s0 = m.samples.find((s) => fin(s.oi) && s.oi > 0);
        if (s0) {
          const span = (now - s0.t) / 60_000;
          if (span >= 0.25) {
            oiAgo = s0.oi;
            oiSpanMin = round(span, 1);
            oiPartial = true;
          }
        }
      }
      const oiChg = fin(oiAgo) && oiAgo > 0 && fin(c.oi) ? c.oi / oiAgo - 1 : null;
      const oiZ = oiChg != null && sig.o ? clamp(oiChg / (sig.o * Math.sqrt(Math.max(0.4, oiSpanMin))), -8, 8) : null;
      const fl = flowWindow(m, now, W);
      w[W] = {
        ret,
        retZ: round(retZ, 2),
        oi: oiChg,
        oiZ: round(oiZ, 2),
        oiSpanMin,
        oiPartial,
        oiUsdChg: oiChg != null ? c.oi * c.mark - oiAgo * c.mark : null,
        cvd: fl.cvd,
        vol: fl.vol,
        flow: fl.flow != null ? round(fl.flow, 3) : null,
        flowEff: fl.flowEff != null ? round(fl.flowEff, 3) : null,
        trades: fl.n,
        covered: fl.covered,
      };
    }
    const regime = {};
    for (const W of WINDOWS) regime[W] = classify(w[W].retZ, w[W].oiZ, w[W].flowEff, w[W].oiPartial);

    // fiyatlama
    const basisBps = fin(c.oracle) && c.oracle > 0 ? ((c.mark - c.oracle) / c.oracle) * 1e4 : null;
    const bs = basisStats(m, now);
    const basisZ = basisBps != null && bs ? clamp((basisBps - bs.mu) / bs.sd, -8, 8) : null;
    const premBps = fin(c.premium) ? c.premium * 1e4 : null;
    // crowding için 10 dk ortalama prim (anlık prim gürültülü)
    let premAvgBps = premBps;
    {
      const from = now - 10 * 60_000;
      let i = Math.max(0, idxAtOrBefore(m.samples, from));
      let sum = 0;
      let cnt = 0;
      for (; i < m.samples.length; i += 1) {
        const pm = m.samples[i].pm;
        if (m.samples[i].t >= from && fin(pm)) {
          sum += pm;
          cnt += 1;
        }
      }
      if (cnt >= 6) premAvgBps = (sum / cnt) * 1e4;
    }

    // likidite kayması (impact skew) ve saatlik tahmini sonraki funding
    const bidSlip = fin(c.mid) && fin(c.impBid) && c.mid > 0 ? ((c.mid - c.impBid) / c.mid) * 1e4 : null;
    const askSlip = fin(c.mid) && fin(c.impAsk) && c.mid > 0 ? ((c.impAsk - c.mid) / c.mid) * 1e4 : null;
    const impactSkewBps = bidSlip != null && askSlip != null ? round(askSlip - bidSlip, 2) : null;

    let avgPremDec = c.premium;
    {
      const hourStart = Math.floor(now / 3600_000) * 3600_000;
      let i = Math.max(0, idxAtOrBefore(m.samples, hourStart));
      let sum = 0;
      let cnt = 0;
      for (; i < m.samples.length; i += 1) {
        const pm = m.samples[i].pm;
        if (m.samples[i].t >= hourStart && fin(pm)) {
          sum += pm;
          cnt += 1;
        }
      }
      if (cnt > 0) avgPremDec = sum / cnt;
    }

    let pricing = { label: 'ADİL DEĞER', tone: 'flat' };
    if ((premBps != null && premBps >= 8) || (basisZ != null && basisZ >= 2)) {
      pricing = { label: 'AŞIRI PRİMLİ', tone: 'up' };
    } else if ((premBps != null && premBps >= 3) || (basisZ != null && basisZ >= 1)) {
      pricing = { label: 'PRİMLİ', tone: 'up3' };
    } else if ((premBps != null && premBps <= -8) || (basisZ != null && basisZ <= -2)) {
      pricing = { label: 'AŞIRI İSKONTOLU', tone: 'down' };
    } else if ((premBps != null && premBps <= -3) || (basisZ != null && basisZ <= -1)) {
      pricing = { label: 'İSKONTOLU', tone: 'down3' };
    }

    // funding
    const apr = (f) => (fin(f) ? f * 24 * 365 : null);
    const fundApr = apr(c.funding);
    const fund24Apr = apr(m.fund24);
    const f15 = valueAt(m.samples, 'f', now - 15 * 60_000);
    const fundVelApr = fin(f15) && fin(c.funding) ? apr(c.funding - f15) : null;
    const baseApr = apr(baseFunding(m.spec.coin));
    const base8h = baseFunding(m.spec.coin) * 8;
    const predHourly = fin(avgPremDec) ? (avgPremDec + clamp(base8h - avgPremDec, -0.0005, 0.0005)) / 8 : null;
    const nextFundApr = predHourly != null ? predHourly * 24 * 365 : null;

    // crowding (−100 short kalabalık … +100 long kalabalık)
    let fundComp = null;
    if (fundApr != null) {
      fundComp = tanh((fundApr - baseApr) / 0.2);
      if (fund24Apr != null) fundComp = 0.6 * fundComp + 0.4 * tanh((fundApr - fund24Apr) / 0.1);
    }
    const premComp = premAvgBps != null ? tanh(premAvgBps / 12) : null;
    let oiComp = null;
    const r60 = regime[60];
    if (w[60].oiZ != null) {
      const k = tanh(Math.max(0, w[60].oiZ) / 3);
      if (r60.code === 'LONG_BUILD') oiComp = k;
      else if (r60.code === 'SHORT_BUILD') oiComp = -k;
      else if (r60.code === 'ACCUM') oiComp = r60.hint === 'long' ? 0.5 * k : r60.hint === 'short' ? -0.5 * k : 0;
      else oiComp = 0;
    }
    let crowd = null;
    {
      const parts = [
        [0.4, fundComp],
        [0.35, premComp],
        [0.25, oiComp],
      ].filter(([, v]) => v != null);
      const ws = parts.reduce((a, [wt]) => a + wt, 0);
      if (ws > 0) crowd = Math.round((100 * parts.reduce((a, [wt, v]) => a + wt * v, 0)) / ws);
    }

    // squeeze / tasfiye riski
    let risk = { side: null, value: 0 };
    if (crowd != null && w[15].retZ != null) {
      const mom15 = tanh(w[15].retZ / 2);
      const oiDrop = w[15].oiZ != null && w[15].oiZ < 0 ? Math.min(1, -w[15].oiZ / 3) : 0;
      if (crowd > 0) {
        const pressure = Math.max(0, -mom15) * 0.6 + (w[15].retZ < 0 ? oiDrop * 0.4 : 0);
        risk = { side: 'long', value: Math.round(crowd * pressure) };
      } else if (crowd < 0) {
        const pressure = Math.max(0, mom15) * 0.6 + (w[15].retZ > 0 ? oiDrop * 0.4 : 0);
        risk = { side: 'short', value: Math.round(-crowd * pressure) };
      }
    }

    const imb = m.imbEma != null ? round(m.imbEma, 3) : null;
    const a = {
      w,
      regime,
      crowd,
      imb,
    };
    const bias = { 15: biasFor(15, a), 60: biasFor(60, a) };

    const histMin = m.samples.length ? Math.round((now - m.samples[0].t) / 60_000) : 0;
    const out = {
      id: m.spec.id,
      ticker: m.spec.ticker,
      name: m.spec.name,
      group: m.spec.group,
      coin: m.spec.coin,
      px: c.mark,
      oracle: c.oracle,
      chg24: fin(c.prevDay) && c.prevDay > 0 ? c.mark / c.prevDay - 1 : null,
      vol24: c.vol24,
      oiUsd: fin(c.oi) ? c.oi * c.mark : null,
      basisBps: round(basisBps, 2),
      basisZ: round(basisZ, 2),
      premBps: round(premBps, 2),
      premAvgBps: round(premAvgBps, 2),
      impactSkewBps,
      pricing,
      fundApr,
      nextFundApr,
      fund24Apr,
      fundVelApr,
      spreadBps: m.book ? round(m.book.spreadBps, 2) : null,
      bookBidUsd: m.book?.bidUsd ?? null,
      bookAskUsd: m.book?.askUsd ?? null,
      imb,
      w,
      regime: Object.fromEntries(
        WINDOWS.map((W) => [W, { ...regime[W], label: labelFor(regime[W]), tone: REGIMES[regime[W].code]?.tone }])
      ),
      crowd,
      crowdParts: { fund: round(fundComp, 2), prem: round(premComp, 2), oi: round(oiComp, 2) },
      risk,
      bias,
      histMin,
      oiReady: w[60].oiZ != null && !w[60].oiPartial,
      stale: now - m.ctxAt > 60_000,
      updatedAt: m.ctxAt,
    };
    out.verdict = buildVerdict(out);
    out.story = buildStory(out);
    return out;
  }

  function buildVerdict(out) {
    const r15 = out.regime[15];
    const b15 = out.bias[15]?.score;
    const f15 = out.w[15]?.flowEff;
    const rz15 = out.w[15]?.retZ;
    if ((out.risk.side === 'long' && out.risk.value >= 35) || (r15.code === 'LONG_UNWIND' && b15 != null && b15 <= -12)) {
      return { code: 'UNWIND_DOWN', label: 'LONG ÇÖZÜLÜYOR → DÜŞÜŞ', tone: 'down', group: 'unwind' };
    }
    if ((out.risk.side === 'short' && out.risk.value >= 35) || (r15.code === 'SHORT_COVER' && b15 != null && b15 >= 12)) {
      return { code: 'SQUEEZE_UP', label: 'SHORT ÇÖZÜLÜYOR → ÇIKIŞ', tone: 'up', group: 'unwind' };
    }
    if (r15.code === 'LONG_BUILD' && b15 != null && b15 >= 12) {
      return { code: 'LONG_ACTIVE', label: "LONG'A GEÇTİ → YUKARI", tone: 'up', group: 'long' };
    }
    if (r15.code === 'SHORT_BUILD' && b15 != null && b15 <= -12) {
      return { code: 'SHORT_ACTIVE', label: "SHORT'A DÖNDÜ → AŞAĞI", tone: 'down', group: 'short' };
    }
    if (r15.code === 'ACCUM' && ((b15 != null && b15 >= 15) || r15.hint === 'long')) {
      return { code: 'COIL_UP', label: 'BİRİKİM → YUKARI KIRILIM', tone: 'warn', group: 'long' };
    }
    if (r15.code === 'ACCUM' && ((b15 != null && b15 <= -15) || r15.hint === 'short')) {
      return { code: 'COIL_DOWN', label: 'BİRİKİM → AŞAĞI KIRILIM', tone: 'warn', group: 'short' };
    }
    if (rz15 != null && rz15 >= 1.0 && ((f15 != null && f15 < -0.08) || (out.crowd != null && out.crowd >= 65 && b15 != null && b15 < 15))) {
      return { code: 'EXHAUST_TOP', label: 'YORULMA → DÜŞÜŞ RİSKİ', tone: 'down2', group: 'unwind' };
    }
    if (rz15 != null && rz15 <= -1.0 && ((f15 != null && f15 > 0.08) || (out.crowd != null && out.crowd <= -65 && b15 != null && b15 > -15))) {
      return { code: 'ABSORB_BOT', label: 'ABSORPSİYON → TEPKİ', tone: 'up2', group: 'unwind' };
    }
    if (b15 != null && b15 >= 22) {
      return { code: 'MOM_UP', label: 'ALICI MOMENTUM ↑', tone: 'up3', group: 'long' };
    }
    if (b15 != null && b15 <= -22) {
      return { code: 'MOM_DOWN', label: 'SATICI MOMENTUM ↓', tone: 'down3', group: 'short' };
    }
    return { code: 'WAIT', label: 'DENGEDE / İZLE', tone: 'flat', group: 'neutral' };
  }

  function labelFor(r) {
    if (r.code === 'WARM') return r.partial ? 'OI ISINIYOR' : 'ISINIYOR';
    if (r.code === 'ACCUM' && r.hint === 'long') return 'LONG BİRİKİYOR';
    if (r.code === 'ACCUM' && r.hint === 'short') return 'SHORT BİRİKİYOR';
    return REGIMES[r.code]?.label || r.code;
  }

  const pct = (x, d = 2) => (fin(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%` : '—');
  const usd = (x) => {
    if (!fin(x)) return '—';
    const a = Math.abs(x);
    const s = x < 0 ? '-' : '+';
    if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
    if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}K`;
    return `${s}$${a.toFixed(0)}`;
  };

  function buildStory(a) {
    const parts = [];
    if (a.verdict?.label) parts.push(`[${a.verdict.label}]`);
    if (a.pricing?.label && a.pricing.label !== 'ADİL DEĞER') parts.push(`Fiyatlama: ${a.pricing.label}`);
    const r15 = a.regime[15];
    const r60 = a.regime[60];
    if (r15.code !== 'WARM') parts.push(`15dk ${r15.label} (fiyat ${pct(a.w[15].ret)}, OI ${pct(a.w[15].oi)})`);
    else parts.push(`15dk OI geçmişi birikiyor (fiyat ${pct(a.w[15].ret)})`);
    if (r60.code !== 'WARM') parts.push(`60dk ${r60.label} (fiyat ${pct(a.w[60].ret)}, OI ${pct(a.w[60].oi)})`);
    const f = a.w[15].flow;
    if (f != null && a.w[15].vol > 0) {
      const buyShare = Math.round(((1 + f) / 2) * 100);
      const who = f > 0.1 ? 'taker ALICI baskın' : f < -0.1 ? 'taker SATICI baskın' : 'taker akışı dengeli';
      parts.push(`${who} (%${buyShare} alış, CVD ${usd(a.w[15].cvd)})`);
    }
    if (a.imb != null && Math.abs(a.imb) > 0.2) parts.push(a.imb > 0 ? 'defterde alış duvarı' : 'defterde satış duvarı');
    if (a.crowd != null) {
      if (a.crowd >= 40) parts.push(`long tarafı kalabalık (${a.crowd})`);
      else if (a.crowd <= -40) parts.push(`short tarafı kalabalık (${a.crowd})`);
    }
    if (a.risk.value >= 30) parts.push(a.risk.side === 'long' ? `⚠ LONG TASFİYE riski %${a.risk.value}` : `⚠ SHORT SQUEEZE riski %${a.risk.value}`);
    const b15 = a.bias[15];
    const b60 = a.bias[60];
    if (b15.score != null) parts.push(`→ 15dk ${b15.label} (${b15.score}, güven %${b15.conf}) · 60dk ${b60.label} (${b60.score})`);
    return parts.join(' · ');
  }

  // ── alarmlar ──
  function pushEvent(m, type, side, title, detail, coolMs = 180_000) {
    const now = Date.now();
    if (m.cool[type] && now - m.cool[type] < coolMs) return;
    m.cool[type] = now;
    events.unshift({ t: now, id: m.spec.id, ticker: m.spec.ticker, type, side, title, detail, px: m.ctx?.mark ?? null });
    if (events.length > 300) events.length = 300;
  }

  function detectEvents(m, a, now) {
    if (!a) return;
    const w5 = a.w[5];
    const w15 = a.w[15];
    // tasfiye / zorunlu kapanış vekili
    if (w5.oiZ != null && w5.retZ != null) {
      const sharpOiDrop = w5.oiZ <= -2.5 || (w5.oi != null && w5.oi <= -0.015);
      if (sharpOiDrop && Math.abs(w5.retZ) >= 1.5) {
        if (w5.ret < 0)
          pushEvent(m, 'liq', -1, 'LONG TASFİYESİ', `5dk OI ${pct(w5.oi)} (z ${w5.oiZ}), fiyat ${pct(w5.ret)}, CVD ${usd(w5.cvd)}`);
        else pushEvent(m, 'liq', 1, 'SHORT SQUEEZE', `5dk OI ${pct(w5.oi)} (z ${w5.oiZ}), fiyat ${pct(w5.ret)}, CVD ${usd(w5.cvd)}`);
      }
      // agresif yeni pozisyon dalgası
      if (w5.oiZ >= 2.5 && w5.flow != null && w5.trades >= 10) {
        if (w5.flow > 0.2 && w5.ret > 0)
          pushEvent(m, 'entry', 1, 'AGRESİF LONG GİRİŞİ', `5dk OI ${pct(w5.oi)}, fiyat ${pct(w5.ret)}, %${Math.round(((1 + w5.flow) / 2) * 100)} taker alış`);
        else if (w5.flow < -0.2 && w5.ret < 0)
          pushEvent(m, 'entry', -1, 'AGRESİF SHORT GİRİŞİ', `5dk OI ${pct(w5.oi)}, fiyat ${pct(w5.ret)}, %${Math.round(((1 - w5.flow) / 2) * 100)} taker satış`);
      }
    }
    // 15dk rejim değişimi (3 ardışık örnek teyidi)
    const r = a.regime[15];
    const core = ['LONG_BUILD', 'SHORT_BUILD', 'SHORT_COVER', 'LONG_UNWIND'];
    if (r.code === m.reg15.code) m.reg15.n += 1;
    else m.reg15 = { ...m.reg15, code: r.code, n: 1 };
    if (core.includes(r.code) && m.reg15.n >= 3 && r.strength >= 0.3 && m.reg15.announced !== r.code) {
      m.reg15.announced = r.code;
      const dir = REGIMES[r.code].dir > 0 ? 1 : -1;
      pushEvent(m, `reg-${r.code}`, dir, `REJİM → ${r.label}`, `15dk fiyat ${pct(w15.ret)}, OI ${pct(w15.oi)}, akış ${w15.flow != null ? Math.round(w15.flow * 100) : '—'}`, 300_000);
    } else if (!core.includes(r.code) && m.reg15.n >= 12) {
      m.reg15.announced = null;
    }
    // funding yön değişimi
    const fs_ = sgn(m.ctx?.funding ?? 0);
    if (m.lastFundSign && fs_ && fs_ !== m.lastFundSign) {
      pushEvent(m, 'fund', fs_, fs_ > 0 ? 'FUNDING POZİTİFE DÖNDÜ' : 'FUNDING NEGATİFE DÖNDÜ', `Funding APR ${pct(a.fundApr, 1)}`, 600_000);
    }
    if (fs_) m.lastFundSign = fs_;
    // squeeze riski eşiği
    if (a.risk.value >= 45) {
      pushEvent(
        m,
        `risk-${a.risk.side}`,
        a.risk.side === 'long' ? -1 : 1,
        a.risk.side === 'long' ? 'LONG TASFİYE RİSKİ YÜKSEK' : 'SHORT SQUEEZE RİSKİ YÜKSEK',
        `Crowding ${a.crowd}, 15dk fiyat ${pct(w15.ret)}, OI ${pct(w15.oi)} → risk %${a.risk.value}`,
        600_000
      );
    }
  }

  function detectVolumeSpikes(now) {
    const curMin = Math.floor(now / 60_000) * 60_000;
    for (const m of byId.values()) {
      const vols = [];
      for (let k = 2; k <= 61; k += 1) {
        const v = m.minute.get(curMin - k * 60_000);
        vols.push(v ? v.b + v.s : 0);
      }
      const med = median(vols.filter((v) => v > 0));
      const last = m.minute.get(curMin - 60_000);
      if (!last || !med) continue;
      const lv = last.b + last.s;
      if (lv > 5 * med && lv > 50_000) {
        const f = (last.b - last.s) / lv;
        pushEvent(
          m,
          'vol',
          sgn(f),
          f > 0.2 ? 'HACİM PATLAMASI (ALIŞ)' : f < -0.2 ? 'HACİM PATLAMASI (SATIŞ)' : 'HACİM PATLAMASI',
          `1dk hacim ${usd(lv).slice(1)} = medyanın ${(lv / med).toFixed(1)}×, net ${usd(last.b - last.s)}`,
          300_000
        );
      }
    }
  }

  // ── doğrulama ──
  const lastPredAt = new Map();
  function recordPredictions(now) {
    for (const m of byId.values()) {
      const a = m.analysis;
      if (!a || a.stale) continue;
      // Aynı sinyali her dakika tekrar sayma (5 dk'da 1 bağımsız tahmin kaydı)
      const prevT = lastPredAt.get(m.spec.id) || 0;
      if (now - prevT >= 5 * 60_000) {
        lastPredAt.set(m.spec.id, now);
        preds.push({ t: now, id: m.spec.id, px: a.px, b15: a.bias[15].score, b60: a.bias[60].score });
      }
    }
    for (const p of preds) {
      const m = byId.get(p.id);
      if (!m) continue;
      for (const h of [15, 60]) {
        const k = `d${h}`;
        if (p[k] || now < p.t + h * 60_000) continue;
        p[k] = 1;
        const b = p[`b${h}`];
        const fpx = pxAt(m, p.t + h * 60_000);
        // Sadece anlamlı yönlü sinyalleri (|skor| >= 25) ve 2bp ölü bant üstündeki gerçek hareketleri puanla
        if (b == null || !fin(fpx) || !fin(p.px) || Math.abs(b) < 25) continue;
        const fwd = fpx / p.px - 1;
        if (Math.abs(fwd) < 0.0002) continue;
        outcomes.push({ t: p.t, h, id: p.id, b, hit: sgn(b) === sgn(fwd) ? 1 : 0, edge: sgn(b) * fwd * 1e4 });
      }
    }
    preds = preds.filter((p) => now - p.t < 62 * 60_000 || !p.d60);
    preds = preds.filter((p) => now - p.t < 2 * 3600_000);
    outcomes = outcomes.filter((o) => now - o.t < 24 * 3600_000);
  }

  function validationStats() {
    const res = {};
    for (const h of [15, 60]) {
      const all = outcomes.filter((o) => o.h === h);
      const strong = all.filter((o) => Math.abs(o.b) >= 40);
      const agg = (arr) =>
        arr.length
          ? {
              n: arr.length,
              hit: Math.round((arr.reduce((a, o) => a + o.hit, 0) / arr.length) * 100),
              edgeBps: round(arr.reduce((a, o) => a + o.edge, 0) / arr.length, 2),
            }
          : { n: 0, hit: null, edgeBps: null };
      res[h] = { all: agg(all), strong: agg(strong) };
    }
    const perId = {};
    for (const o of outcomes) {
      const k = `${o.id}:${o.h}`;
      const e = perId[k] || { n: 0, hits: 0 };
      e.n += 1;
      e.hits += o.hit;
      perId[k] = e;
    }
    res.perId = Object.fromEntries(Object.entries(perId).map(([k, v]) => [k, { n: v.n, hit: Math.round((v.hits / v.n) * 100) }]));
    return res;
  }

  // ── döngüler ──
  let lastTickAt = 0;
  let warmingCandles = false;
  function tick() {
    const now = Date.now();
    if (lastTickAt && now - lastTickAt > 90_000 && !warmingCandles) {
      warmingCandles = true;
      log.log('[radar] uyku sonrası toparlanma — mum geçmişi tazeleniyor');
      warmCandles()
        .then(() => {
          for (const m of byId.values()) m.sig = null;
        })
        .catch(() => {})
        .finally(() => {
          warmingCandles = false;
        });
    }
    lastTickAt = now;
    for (const m of byId.values()) {
      if (!m.ctx || now - m.ctxAt > 300_000) continue;
      const c = m.ctx;
      m.samples.push({
        t: now,
        px: c.mark,
        or: c.oracle,
        oi: c.oi,
        f: c.funding,
        pm: c.premium,
        cvd: m.cumBuy - m.cumSell,
      });
      while (m.samples.length && m.samples[0].t < now - KEEP_MS) m.samples.shift();
      for (const k of m.minute.keys()) if (k < now - MINUTE_KEEP_MS) m.minute.delete(k);
      try {
        m.analysis = analyze(m, now);
        detectEvents(m, m.analysis, now);
      } catch (err) {
        log.error(`[radar] analiz ${m.spec.id}:`, err.message);
      }
    }
    const curMin = Math.floor(now / 60_000);
    if (curMin !== lastMinuteCheck) {
      lastMinuteCheck = curMin;
      detectVolumeSpikes(now);
      recordPredictions(now);
    }
    snapshotCache.at = 0;
  }

  function sparks(m, now) {
    const px = [];
    for (let k = 59; k >= 0; k -= 1) {
      const t = now - k * 60_000;
      px.push(round(pxAt(m, t), 6));
    }
    const oi = [];
    const cvd = [];
    const prim = [];
    let flowSpanMin = 60;
    if (m.samples.length >= 2) {
      const tStart = Math.max(now - 60 * 60_000, m.samples[0].t);
      const spanMs = Math.max(10_000, now - tStart);
      flowSpanMin = Math.max(1, Math.round(spanMs / 60_000));
      const i0 = Math.max(0, idxAtOrBefore(m.samples, tStart));
      const cvd0 = m.samples[i0]?.cvd ?? 0;
      const N = Math.min(60, m.samples.length);
      for (let k = 0; k < N; k += 1) {
        const t = N === 1 ? now : tStart + (k / (N - 1)) * spanMs;
        const idx = idxAtOrBefore(m.samples, t);
        const s = idx >= 0 ? m.samples[idx] : m.samples[0];
        const mark = m.ctx?.mark || s.px || 0;
        oi.push(fin(s.oi) ? round(s.oi * mark, 0) : null);
        cvd.push(Math.round((s.cvd ?? 0) - cvd0));
        const pBps = fin(s.px) && fin(s.or) && s.or > 0 ? ((s.px - s.or) / s.or) * 1e4 : fin(s.pm) ? s.pm * 1e4 : null;
        prim.push(round(pBps, 2));
      }
    }
    return { px, oi, cvd, prim, flowSpanMin };
  }

  const SPOT_REF_MAP = {
    xyz100: { key: 'spot-nq1', label: 'CME NQ1!' },
    sp500: { key: 'spot-es', label: 'CME ES1!' },
    gold: { key: 'spot-xau', label: 'Spot XAUUSD' },
    brent: { key: 'spot-brent', label: 'ICE Brent' },
  };

  function buildEvolution(m, a, now, spot) {
    const baseApr = baseFunding(m.spec.coin) * 24 * 365;
    const spotSpec = SPOT_REF_MAP[m.spec.id];
    const spotObj = spotSpec ? spot?.[spotSpec.key] : null;
    const spotPx = fin(spotObj?.price) ? spotObj.price : null;
    const spotClosed = Boolean(spotObj?.marketClosed);
    const spotClosedLabel = spotClosed ? spotObj?.closedLabel || 'Piyasa Kapalı' : null;
    const spotSpreadBps = fin(a.px) && fin(spotPx) && spotPx > 0 ? round(((a.px - spotPx) / spotPx) * 1e4, 1) : null;
    const spotSpreadUsd = fin(a.px) && fin(spotPx) ? round(a.px - spotPx, 2) : null;
    const basisBps = fin(a.basisBps) ? a.basisBps : fin(a.premBps) ? a.premBps : 0;
    // CME/ICE kapalıysa bayat Cuma kapanış farkını etkin prime karıştırma; yalnızca canlı HL Oracle basis'i kullan
    const primEffBps = !spotClosed && spotSpreadBps != null ? round(0.6 * basisBps + 0.4 * spotSpreadBps, 1) : round(basisBps, 1);

    const fundForce = round(100 * tanh(((a.fundApr ?? baseApr) - baseApr) / 0.16), 1) ?? 0;
    const primForce = round(100 * tanh((primEffBps ?? 0) / 10), 1) ?? 0;
    const crowdForce = fin(a.crowd) ? a.crowd : 0;

    const rz15 = a.w[15]?.retZ ?? 0;
    const rz5 = a.w[5]?.retZ ?? rz15;
    const momForce = round(100 * tanh((rz15 * 0.65 + rz5 * 0.35) / 1.8), 1) ?? 0;
    const flowForce = a.w[15]?.flowEff != null ? round(100 * clamp(a.w[15].flowEff * 2.5, -1, 1), 1) : 0;
    const oiScore = a.w[15]?.oiZ != null ? round(100 * tanh(a.w[15].oiZ / 2.2), 1) : 0;
    const regForce = round(regimeDir(a.regime[15], 15) * 100, 1) ?? 0;

    const x = round(clamp(0.42 * fundForce + 0.42 * primForce + 0.16 * crowdForce, -100, 100), 1);
    const y = round(clamp(0.45 * momForce + 0.30 * flowForce + 0.25 * regForce, -100, 100), 1);

    // Son 60 dk faz yörüngesi (en fazla 20 nokta)
    const sig = m.sig;
    const trail = [];
    if (m.samples.length >= 2) {
      const tStart = Math.max(now - 60 * 60_000, m.samples[0].t);
      const spanMs = Math.max(15_000, now - tStart);
      const N = Math.min(20, Math.max(3, Math.floor(m.samples.length / 2)));
      for (let k = 0; k < N; k += 1) {
        const t = k === N - 1 ? now : tStart + (k / (N - 1)) * spanMs;
        if (k === N - 1) {
          trail.push({ dt: 0, x, y, fundF: fundForce, primF: primForce, oiS: oiScore, primBps: primEffBps });
          continue;
        }
        const idx = idxAtOrBefore(m.samples, t);
        const s = idx >= 0 ? m.samples[idx] : m.samples[0];
        const sFundF = fin(s.f) ? 100 * tanh((s.f * 24 * 365 - baseApr) / 0.16) : fundForce;
        const sBasis = fin(s.px) && fin(s.or) && s.or > 0 ? ((s.px - s.or) / s.or) * 1e4 : fin(s.pm) ? s.pm * 1e4 : 0;
        const sPrimF = 100 * tanh(sBasis / 10);
        const pxPrev = pxAt(m, t - 10 * 60_000);
        const sRet = fin(s.px) && fin(pxPrev) && pxPrev > 0 ? s.px / pxPrev - 1 : 0;
        const sRetZ = sig?.p ? clamp(sRet / (sig.p * Math.sqrt(10)), -6, 6) : sRet * 500;
        const sMomF = 100 * tanh(sRetZ / 1.8);
        const oiPrev = oiAt(m, t - 10 * 60_000);
        const sOiChg = fin(s.oi) && fin(oiPrev) && oiPrev > 0 ? s.oi / oiPrev - 1 : 0;
        const sOiZ = sig?.o ? clamp(sOiChg / (sig.o * Math.sqrt(10)), -6, 6) : 0;
        const sOiS = 100 * tanh(sOiZ / 2.2);
        const sX = round(clamp(0.45 * sFundF + 0.45 * sPrimF + 0.10 * crowdForce, -100, 100), 1);
        const sY = round(clamp(0.75 * sMomF + 0.25 * clamp(sOiS * sgn(sMomF || 1), -100, 100), -100, 100), 1);
        trail.push({
          dt: Math.round((now - t) / 60_000),
          x: sX,
          y: sY,
          fundF: round(sFundF, 1),
          primF: round(sPrimF, 1),
          oiS: round(sOiS, 1),
          primBps: round(sBasis, 1),
        });
      }
    } else {
      trail.push({ dt: 0, x, y, fundF: fundForce, primF: primForce, oiS: oiScore, primBps: primEffBps });
    }

    // Hız vektörü (son ~10 dk değişim) ve Prim/Basis geri çekim kuvveti
    const refPt = trail.find((p) => p.dt <= 12) || trail[0];
    const vx = round(clamp((x - refPt.x) * 0.7, -35, 35), 1);
    const vy = round(clamp((y - refPt.y) * 0.7, -35, 35), 1);
    const primPull = round(clamp(-(primForce * 0.44 + crowdForce * 0.18), -45, 45), 1);

    // Zıtlaşma ve Devam analizi
    const r15 = a.regime[15]?.code;
    const divOi = Math.abs(momForce) >= 18 && (oiScore <= -18 || r15 === 'LONG_UNWIND' || r15 === 'SHORT_COVER');
    const divFlow = a.regime[15]?.confirm === false;
    const divPrim = (momForce >= 18 && primForce <= -15) || (momForce <= -18 && primForce >= 15);
    const primStretched = Math.abs(primEffBps ?? 0) >= 8 || Math.abs(a.basisZ ?? 0) >= 1.8 || Math.abs(x) >= 50;
    const oppQuad = x * y < -220;

    let cont = 50;
    if ((r15 === 'LONG_BUILD' || r15 === 'SHORT_BUILD') && oiScore >= 12) cont += 20;
    if (a.regime[15]?.confirm === true) cont += 14;
    if (Math.abs(rz5) >= 0.4 && Math.abs(rz15) >= 0.4 && sgn(rz5) === sgn(rz15)) cont += 8;
    if (Math.abs(y) >= 22 && !primStretched && !divOi) cont += 8;
    if (divOi) cont -= 18;
    if (divFlow) cont -= 16;
    if (divPrim) cont -= 10;
    if (primStretched) cont -= Math.min(24, Math.round(Math.abs(x) * 0.36));
    if (oppQuad) cont -= 18;

    const contProb = clamp(Math.round(cont), 10, 92);
    const revProb = 100 - contProb;

    let code = 'BALANCE';
    let label = 'DENGEDE / YÖN ARIYOR';
    let shortLabel = 'DENGEDE';
    let tone = 'flat';
    let reason = 'Funding, OI ve prim dengede; yeni pozisyon dalgası bekleniyor.';

    if ((x >= 22 && y <= -12) || (a.risk?.side === 'long' && a.risk.value >= 30) || (r15 === 'LONG_UNWIND' && x >= 10)) {
      code = 'REV_DOWN';
      label = 'ZITLAŞMA → AŞAĞI DÖNÜŞ ↓';
      shortLabel = 'ZITLAŞMA ↓';
      tone = 'down';
      reason = `Long tarafı primli/kalabalık (prim ${primEffBps >= 0 ? '+' : ''}${primEffBps} bps) iken ivme ve OI aşağı kırıldı — long çözülme riski.`;
    } else if ((x <= -22 && y >= 12) || (a.risk?.side === 'short' && a.risk.value >= 30) || (r15 === 'SHORT_COVER' && x <= -10)) {
      code = 'REV_UP';
      label = 'ZITLAŞMA → YUKARI SQUEEZE ↑';
      shortLabel = 'SQUEEZE ↑';
      tone = 'up';
      reason = `Short tarafı iskontolu/kalabalık (prim ${primEffBps >= 0 ? '+' : ''}${primEffBps} bps) iken alıcı ivme yukarı kırdı — short squeeze baskısı.`;
    } else if (y >= 16 && (primStretched || divOi || divFlow || contProb < 46)) {
      code = 'EXHAUST_UP';
      label = 'YORULUYOR / HAREKET BİTİYOR ↘';
      shortLabel = 'YORULMA ↘';
      tone = 'warn';
      reason = primStretched
        ? `Yukarı hareket aşırı prim (${primEffBps >= 0 ? '+' : ''}${primEffBps} bps) ve yüksek funding bölgesinde; kâr realizasyonu / geri çekilme yakın.`
        : 'Fiyat yükselirken OI veya taker akışı zayıflıyor — yükseliş nefesi daralıyor.';
    } else if (y <= -16 && (primStretched || divOi || divFlow || contProb < 46)) {
      code = 'EXHAUST_DOWN';
      label = 'DİP YORULMASI / TEPKİ YAKIN ↗';
      shortLabel = 'DİP TEPKİ ↗';
      tone = 'up2';
      reason = primStretched
        ? `Satış baskısı aşırı iskonto (${primEffBps >= 0 ? '+' : ''}${primEffBps} bps) bölgesinde; spota doğru tepki alımı potansiyeli artıyor.`
        : 'Fiyat düşerken satış hacmi / OI baskısı zayıflıyor — düşüş ivmesi bitiyor olabilir.';
    } else if (r15 === 'ACCUM' && oiScore >= 18) {
      code = 'COIL';
      label = 'SIKIŞMA / KIRILIM HAZIRLIĞI';
      shortLabel = 'SIKIŞMA';
      tone = 'warn';
      reason = 'Fiyat dar bantta kalırken OI birikiyor; kırılım yönünde sert hızlanma beklenir.';
    } else if (y >= 14 && contProb >= 52) {
      code = 'CONT_UP';
      label = 'HAREKET DEVAM EDİYOR ↑';
      shortLabel = 'DEVAM ↑';
      tone = 'up';
      reason = `OI ve taker akışı yükselişi destekliyor, prim (${primEffBps >= 0 ? '+' : ''}${primEffBps} bps) henüz aşırı ısınmadı.`;
    } else if (y <= -14 && contProb >= 52) {
      code = 'CONT_DOWN';
      label = 'HAREKET DEVAM EDİYOR ↓';
      shortLabel = 'DEVAM ↓';
      tone = 'down';
      reason = `OI ve satıcı akışı düşüşü teyit ediyor, iskonto (${primEffBps >= 0 ? '+' : ''}${primEffBps} bps) kontrollü seviyede.`;
    }

    const isRev = code === 'REV_DOWN' || code === 'REV_UP' || code === 'EXHAUST_UP' || code === 'EXHAUST_DOWN';
    const projY = round(
      clamp(
        isRev ? y + vy * 0.45 + primPull * 0.9 - sgn(y) * 14 : y + vy * 0.55 + sgn(y || 0) * 14 + primPull * 0.22,
        -95,
        95
      ),
      1
    );
    const projX = round(clamp(x + vx * 0.45 + y * 0.16 + primPull * 0.3, -95, 95), 1);

    return {
      x,
      y,
      vx,
      vy,
      projX,
      projY,
      fundForce,
      primForce,
      momForce,
      flowForce,
      oiScore,
      primPull,
      basisBps: round(basisBps, 1),
      spotRefLabel: spotSpec?.label || 'Oracle',
      spotRefPx: spotPx ?? a.oracle ?? null,
      spotClosed,
      spotClosedLabel,
      spotSpreadBps,
      spotSpreadUsd,
      primEffBps,
      divOi,
      divFlow,
      divPrim,
      primStretched,
      contProb,
      revProb,
      code,
      label,
      shortLabel,
      tone,
      reason,
      trail,
    };
  }

  function groupSummary(rows) {
    const out = [];
    for (const g of RADAR_GROUPS) {
      const rs = rows.filter((r) => r.group === g.id && !r.stale);
      const count = (h) => {
        const c = {};
        for (const r of rs) {
          const code = r.regime[h].code === 'ACCUM' && r.regime[h].hint ? `ACCUM_${r.regime[h].hint}` : r.regime[h].code;
          c[code] = (c[code] || 0) + 1;
        }
        return c;
      };
      const avg = (f) => {
        const v = rs.map(f).filter(fin);
        return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
      };
      // OI ağırlıklı net pozisyonlanma: + long tarafına, − short tarafına akış
      let longFlow = 0;
      let shortFlow = 0;
      for (const r of rs) {
        const d = REGIMES[r.regime[15].code]?.dir ?? 0;
        const wgt = Math.log10(Math.max(10, r.oiUsd || 10));
        if (d > 0) longFlow += d * wgt;
        else if (d < 0) shortFlow += -d * wgt;
      }
      const net = longFlow + shortFlow > 0 ? Math.round(((longFlow - shortFlow) / (longFlow + shortFlow)) * 100) : 0;
      const b15 = avg((r) => r.bias[15].score);
      const b60 = avg((r) => r.bias[60].score);
      const cvd15 = Math.round(rs.reduce((a, r) => a + (r.w[15]?.cvd || 0), 0));
      const longCount = rs.filter((r) => r.verdict?.group === 'long').length;
      const shortCount = rs.filter((r) => r.verdict?.group === 'short').length;
      const unwindCount = rs.filter((r) => r.verdict?.group === 'unwind').length;
      const headline =
        net >= 35
          ? 'PİYASA LONG TARAFINA GEÇİYOR'
          : net <= -35
          ? 'PİYASA SHORT TARAFINA DÖNÜYOR'
          : b15 != null && b15 >= 20
          ? 'YUKARI MOMENTUM'
          : b15 != null && b15 <= -20
          ? 'AŞAĞI MOMENTUM'
          : 'KARARSIZ / DENGEDE';
      out.push({
        id: g.id,
        title: g.title,
        primary: Boolean(g.primary),
        secondary: Boolean(g.secondary),
        n: rs.length,
        r15: count(15),
        r60: count(60),
        bias15: b15,
        bias60: b60,
        crowd: avg((r) => r.crowd),
        cvd15,
        longCount,
        shortCount,
        unwindCount,
        net,
        headline,
      });
    }
    return out;
  }

  function buildCrossAssets(rows) {
    const spot = typeof getSpot === 'function' ? getSpot()?.markets || {} : {};
    const byRow = new Map(rows.map((r) => [r.id, r]));

    // 1. Nasdaq 100: HL XYZ100 vs NDX Oracle & CME NQ1!
    const xyz = byRow.get('xyz100');
    const nq = spot['spot-nq1'];
    const ndxVsOracle = xyz?.basisBps ?? null;
    const ndxVsSpot = fin(xyz?.px) && fin(nq?.price) && nq.price > 0 ? round(((xyz.px - nq.price) / nq.price) * 1e4, 1) : null;
    const ndxNote =
      ndxVsSpot != null
        ? ndxVsSpot >= 8
          ? "HL Perp CME'ye göre primli"
          : ndxVsSpot <= -8
          ? "HL Perp CME'ye göre iskontolu"
          : 'HL Perp CME ile uyumlu'
        : ndxVsOracle != null
        ? ndxVsOracle >= 5
          ? 'Oracle üstü primli'
          : ndxVsOracle <= -5
          ? 'Oracle altı iskontolu'
          : 'Oracle ile uyumlu'
        : 'Referans bekleniyor';

    // 2. S&P 500: HL SP500 vs SPX Oracle & CME ES1!
    const sp = byRow.get('sp500');
    const es = spot['spot-es'];
    const spVsOracle = sp?.basisBps ?? null;
    const spVsSpot = fin(sp?.px) && fin(es?.price) && es.price > 0 ? round(((sp.px - es.price) / es.price) * 1e4, 1) : null;
    const spNote =
      spVsSpot != null
        ? spVsSpot >= 8
          ? "HL Perp CME'ye göre primli"
          : spVsSpot <= -8
          ? "HL Perp CME'ye göre iskontolu"
          : 'HL Perp CME ile uyumlu'
        : spVsOracle != null
        ? spVsOracle >= 5
          ? 'Oracle üstü primli'
          : spVsOracle <= -5
          ? 'Oracle altı iskontolu'
          : 'Oracle ile uyumlu'
        : 'Referans bekleniyor';

    // 3. Ons Altın: HL GOLD vs Spot XAUUSD & COMEX GC=F
    const gold = byRow.get('gold');
    const xau = spot['spot-xau'];
    const goldVsSpot = fin(gold?.px) && fin(xau?.price) && xau.price > 0 ? round(((gold.px - xau.price) / xau.price) * 1e4, 1) : null;
    const goldVsUsd = fin(gold?.px) && fin(xau?.price) ? round(gold.px - xau.price, 2) : null;
    const goldFutBasis = fin(xau?.refPrice) && fin(xau?.price) && xau.price > 0 ? round(((xau.refPrice - xau.price) / xau.price) * 1e4, 1) : null;
    const goldNote =
      goldVsSpot != null
        ? goldVsSpot >= 8
          ? 'HL Perp spota göre primli'
          : goldVsSpot <= -8
          ? 'HL Perp spota göre iskontolu'
          : 'Spot XAU ile uyumlu'
        : 'Spot XAU bekleniyor';

    // 4. Makro Bağlam: DXY & BTC (risk iştahı göstergesi)
    const dxy = spot['spot-dxy'];
    const btc = byRow.get('btc');
    const dxyChg1d = fin(dxy?.price) && fin(dxy?.prevClose) && dxy.prevClose > 0 ? dxy.price / dxy.prevClose - 1 : null;
    const btcRet15 = btc?.w?.[15]?.ret ?? null;
    const btcBias15 = btc?.bias?.[15]?.score ?? null;
    let macroNote = 'DXY yatay';
    if (dxyChg1d != null) {
      if (dxyChg1d >= 0.002) macroNote = 'DXY güçlü (Altın/Endeks baskılı)';
      else if (dxyChg1d <= -0.002) macroNote = 'DXY zayıf (Altın/Endeks destekli)';
    }
    if (btcBias15 != null) {
      macroNote += btcBias15 >= 20 ? ' · BTC alıcılı' : btcBias15 <= -20 ? ' · BTC satıcılı' : ' · BTC nötr';
    }

    return [
      {
        id: 'ndx',
        marketId: 'xyz100',
        title: 'Nasdaq 100',
        kind: 'spread',
        priority: true,
        perpLabel: 'HL XYZ100',
        perpPx: xyz?.px ?? null,
        refLabel: nq?.price != null ? 'CME NQ1!' : 'NDX Oracle',
        refPx: nq?.price ?? xyz?.oracle ?? null,
        oraclePx: xyz?.oracle ?? null,
        vsOracleBps: ndxVsOracle,
        vsSpotBps: ndxVsSpot,
        vsSpotUsd: fin(xyz?.px) && fin(nq?.price) ? round(xyz.px - nq.price, 2) : null,
        ret15: xyz?.w?.[15]?.ret ?? null,
        bias15: xyz?.bias?.[15]?.score ?? null,
        verdict: xyz?.verdict ?? null,
        note: ndxNote,
      },
      {
        id: 'sp500',
        marketId: 'sp500',
        title: 'S&P 500',
        kind: 'spread',
        priority: true,
        perpLabel: 'HL SP500',
        perpPx: sp?.px ?? null,
        refLabel: es?.price != null ? 'CME ES1!' : 'SPX Oracle',
        refPx: es?.price ?? sp?.oracle ?? null,
        oraclePx: sp?.oracle ?? null,
        vsOracleBps: spVsOracle,
        vsSpotBps: spVsSpot,
        vsSpotUsd: fin(sp?.px) && fin(es?.price) ? round(sp.px - es.price, 2) : null,
        ret15: sp?.w?.[15]?.ret ?? null,
        bias15: sp?.bias?.[15]?.score ?? null,
        verdict: sp?.verdict ?? null,
        note: spNote,
      },
      {
        id: 'gold',
        marketId: 'gold',
        title: 'Ons Altın',
        kind: 'spread',
        priority: true,
        perpLabel: 'HL GOLD',
        perpPx: gold?.px ?? null,
        refLabel: xau?.price != null ? 'Spot XAUUSD' : 'XAU Oracle',
        refPx: xau?.price ?? gold?.oracle ?? null,
        comexPx: xau?.refPrice ?? null,
        vsSpotBps: goldVsSpot,
        vsSpotUsd: goldVsUsd,
        futBasisBps: goldFutBasis,
        ret15: gold?.w?.[15]?.ret ?? null,
        bias15: gold?.bias?.[15]?.score ?? null,
        verdict: gold?.verdict ?? null,
        note: goldNote,
      },
      {
        id: 'macro',
        marketId: 'btc',
        title: 'DXY & BTC (Bağlam)',
        kind: 'macro',
        dxyPx: dxy?.price ?? null,
        dxyChg1d,
        btcPx: btc?.px ?? null,
        btcRet15,
        btcBias15,
        note: macroNote,
      },
    ];
  }

  function snapshot() {
    const now = Date.now();
    if (snapshotCache.payload && now - snapshotCache.at < 900) return snapshotCache.payload;
    const spot = typeof getSpot === 'function' ? getSpot()?.markets || {} : {};
    const rows = [];
    for (const m of byId.values()) {
      if (!m.analysis) continue;
      // fiyat ve akış alanlarını en güncel ctx ile tazele (örnekler 5 sn'de bir)
      const a = { ...m.analysis, px: m.ctx?.mark ?? m.analysis.px, imb: m.imbEma != null ? round(m.imbEma, 3) : m.analysis.imb };
      a.spark = sparks(m, now);
      a.evo = buildEvolution(m, a, now, spot);
      rows.push(a);
    }
    const payload = {
      now,
      startedAt,
      ws: wsStatus,
      markets: rows,
      groups: groupSummary(rows),
      crossAssets: buildCrossAssets(rows),
      events: events.slice(0, 80),
      validation: validationStats(),
      config: { sampleSec: SAMPLE_MS / 1000, windows: WINDOWS },
    };
    snapshotCache = { at: now, payload };
    return payload;
  }

  // ── Emir Defteri Mikro-Yapı Analizi (Yakın + Geniş Çift Defter) ──
  function zoneOf(bps) {
    if (bps <= 10) return 'YAKIN';
    if (bps <= 30) return 'ORTA';
    return 'UZAK';
  }

  function annotateBook(m, book, tag, now) {
    if (!book) return null;
    const allUsd = [...book.bids, ...book.asks].map((l) => l.usd).filter((v) => v > 0);
    const med = median(allUsd) || 1;
    const totUsd = allUsd.reduce((a, b) => a + b, 0) || 1;
    const wallCut = Math.max(med * 2.3, totUsd * 0.065);
    const mapSide = (arr, side) =>
      arr.map((l) => {
        const isWall = l.usd >= wallCut;
        const seen = m.wallSeen.get(`${tag}:${side}:${l.px}`);
        const ageSec = seen ? Math.max(0, Math.round((now - seen.firstAt) / 1000)) : 0;
        return {
          ...l,
          isWall,
          mult: round(l.usd / med, 1),
          zone: zoneOf(l.bps),
          ageSec,
          persistent: isWall && ageSec >= 20,
        };
      });
    return {
      mid: book.mid,
      bb: book.bb,
      ba: book.ba,
      spreadBps: book.spreadBps,
      microBps: book.microBps,
      spanBps: book.spanBps,
      bidSpanBps: book.bidSpanBps,
      askSpanBps: book.askSpanBps,
      bidTotal: book.bids.length ? book.bids[book.bids.length - 1].cum : 0,
      askTotal: book.asks.length ? book.asks[book.asks.length - 1].cum : 0,
      bids: mapSide(book.bids, 'B'),
      asks: mapSide(book.asks, 'A'),
      at: book.at,
    };
  }

  function mergeDepth(rawBook, wideBook) {
    if (!rawBook && !wideBook) return { bids: [], asks: [], maxBps: 0 };
    if (!wideBook) return { bids: rawBook.bids, asks: rawBook.asks, maxBps: rawBook.spanBps };
    if (!rawBook) return { bids: wideBook.bids, asks: wideBook.asks, maxBps: wideBook.spanBps };
    const mergeSide = (rArr, wArr, rawSpan) => {
      const out = rArr.map((l) => ({ ...l, src: 'raw' }));
      let cum = out.length ? out[out.length - 1].cum : 0;
      for (const l of wArr) {
        if (l.bps <= rawSpan + 0.4) continue;
        cum += l.usd;
        out.push({ ...l, cum: Math.round(cum), src: 'wide' });
      }
      return out;
    };
    const bids = mergeSide(rawBook.bids, wideBook.bids, rawBook.bidSpanBps);
    const asks = mergeSide(rawBook.asks, wideBook.asks, rawBook.askSpanBps);
    const maxBps = round(Math.max(bids[bids.length - 1]?.bps || 0, asks[asks.length - 1]?.bps || 0), 1);
    return { bids, asks, maxBps };
  }

  function analyzeOrderbook(m, now) {
    const raw = annotateBook(m, m.bookRaw, 'R', now);
    const wide = annotateBook(m, m.bookWide, 'W', now);
    const primary = raw || wide;
    if (!primary) return null;

    const merged = mergeDepth(raw, wide);
    const a = m.analysis;

    // 3 kademe aralığı: Yakın (0–10 bps), Orta (10–30 bps), Uzak (30–80 bps)
    const bandSpec = [
      { id: 'near', label: 'Yakın (0–10 bp)', min: 0, max: 10 },
      { id: 'mid', label: 'Orta (10–30 bp)', min: 10, max: 30 },
      { id: 'far', label: 'Uzak (30–80 bp)', min: 30, max: 85 },
    ];
    const bands = bandSpec.map((b) => {
      const bidUsd = Math.round(merged.bids.filter((l) => l.bps >= b.min && l.bps < b.max).reduce((s, l) => s + l.usd, 0));
      const askUsd = Math.round(merged.asks.filter((l) => l.bps >= b.min && l.bps < b.max).reduce((s, l) => s + l.usd, 0));
      const tot = bidUsd + askUsd;
      const imb = tot > 0 ? Math.round(((bidUsd - askUsd) / tot) * 100) : 0;
      return { ...b, bidUsd, askUsd, imb, covered: merged.maxBps >= b.min + 2 };
    });

    // Destek & Direnç kuvveti + kırılganlık (konsantrasyon, 15dk hacme oran, hava boşluğu)
    const vol15 = a?.w?.[15]?.vol || 0;
    const refFlow = Math.max(vol15 * 0.35, 100_000);
    const evalSide = (levels, oppLevels, nearUsd, midUsd) => {
      const tot = levels.length ? levels[levels.length - 1].cum : 0;
      const oppTot = oppLevels.length ? oppLevels[oppLevels.length - 1].cum : 0;
      const nearMidUsd = nearUsd + midUsd;
      const maxLvl = levels.reduce((best, l) => (!best || l.usd > best.usd ? l : best), null);
      const concentrationPct = tot > 0 && maxLvl ? Math.round((maxLvl.usd / tot) * 100) : 0;
      const nearSharePct = tot > 0 ? Math.round((nearUsd / tot) * 100) : 0;
      const ratioVsOpp = tot + oppTot > 0 ? tot / (tot + oppTot) : 0.5;
      const depthVsFlow = clamp(Math.log10(1 + (nearMidUsd / refFlow) * 4) / 1.4, 0, 1);

      // Hava boşluğu: yakın (0–10 bp) toplam derinliğin <%10'u ise ilk katman zayıf/boşluklu
      const vacuumNear = tot > 0 && nearSharePct < 10 && merged.maxBps > 20;
      const singleWallFragile = concentrationPct >= 52;

      let strength = Math.round(
        clamp(ratioVsOpp * 52 + depthVsFlow * 38 + (nearSharePct >= 15 ? 12 : 0) - (singleWallFragile ? 14 : 0) - (vacuumNear ? 16 : 0), 8, 98)
      );
      let fragility = 'ORTA';
      let fragilityTone = 'warn';
      if (strength >= 64 && !vacuumNear && !singleWallFragile) {
        fragility = 'SAĞLAM';
        fragilityTone = 'up';
      } else if (strength <= 40 || vacuumNear || (singleWallFragile && ratioVsOpp < 0.48)) {
        fragility = 'KIRILGAN';
        fragilityTone = 'down';
      }

      const walls = levels.filter((l) => l.isWall);
      const nearWall = walls.find((l) => l.bps <= 12) || null;
      return {
        strength,
        fragility,
        fragilityTone,
        totalUsd: tot,
        nearUsd,
        nearMidUsd,
        concentrationPct,
        nearSharePct,
        vacuumNear,
        singleWallFragile,
        topWall: maxLvl ? { px: maxLvl.px, usd: maxLvl.usd, bps: maxLvl.bps, zone: maxLvl.zone, ageSec: maxLvl.ageSec, persistent: maxLvl.persistent, mult: maxLvl.mult } : null,
        nearWall: nearWall ? { px: nearWall.px, usd: nearWall.usd, bps: nearWall.bps, zone: nearWall.zone, ageSec: nearWall.ageSec, persistent: nearWall.persistent, mult: nearWall.mult } : null,
      };
    };

    const support = evalSide(merged.bids, merged.asks, bands[0].bidUsd, bands[1].bidUsd);
    const resistance = evalSide(merged.asks, merged.bids, bands[0].askUsd, bands[1].askUsd);

    // En belirgin duvarlar (yakın + geniş birleşik)
    const walls = [
      ...merged.bids.filter((l) => l.isWall).map((l) => ({ side: 'bid', ...l })),
      ...merged.asks.filter((l) => l.isWall).map((l) => ({ side: 'ask', ...l })),
    ]
      .sort((x, y) => y.usd / (1 + y.bps * 0.08) - x.usd / (1 + x.bps * 0.08))
      .slice(0, 10);

    // Defter Skoru (−100 satış baskılı … +100 alış baskılı)
    const nearImb = bands[0].imb;
    const midImb = bands[1].imb;
    const farImb = bands[2].imb;
    const bookScore = Math.round(
      clamp(nearImb * 0.50 + midImb * 0.32 + farImb * 0.18 + (primary.microBps || 0) * 4, -100, 100)
    );

    // Saf Defter Öngörüsü
    let code = 'BALANCED';
    let label = 'DEFTER DENGELİ / YATAY';
    let tone = 'flat';
    let summary = 'Alış ve satış kademeleri dengeli dağılmış; net duvar baskısı henüz oluşmadı.';

    if (support.nearWall && resistance.nearWall && Math.abs(bookScore) < 22) {
      code = 'PINNED_RANGE';
      label = 'ÇİFT TARAFLI DUVAR · BANT SIKIŞMASI';
      tone = 'warn';
      summary = `Yakında hem destek (-${support.nearWall.bps}bp) hem direnç (+${resistance.nearWall.bps}bp) duvarı var; kırılan duvar yönünde hızlanma beklenir.`;
    } else if (bookScore >= 24 && resistance.fragility === 'KIRILGAN') {
      code = 'CLEAR_UP';
      label = 'DESTEK SAĞLAM · ÜSTÜ BOŞ (YUKARI AÇIK) ↑';
      tone = 'up';
      summary = `Yakın/orta destek kuvvetli (${support.strength}/100), yukarıda direnç kırılgan (${resistance.strength}/100) — alıcı gelirse rahat yukarı gider.`;
    } else if (bookScore <= -24 && support.fragility === 'KIRILGAN') {
      code = 'FRAGILE_DOWN';
      label = 'DİRENÇ AĞIR · ALTI KIRILGAN (DÜŞÜŞ RİSKİ) ↓';
      tone = 'down';
      summary = `Satış kademeleri baskın (${resistance.strength}/100), alt destek kırılgan (${support.strength}/100) — satış gelirse hızlı aşağı sarkabilir.`;
    } else if (resistance.nearWall && bookScore <= -14) {
      code = 'WALL_CAP';
      label = 'YAKIN DİRENÇ DUVARI BASKILI ↓';
      tone = 'down';
      summary = `+${resistance.nearWall.bps} bp mesafede ${usd(resistance.nearWall.usd).slice(1)} satış duvarı fiyatı baskılıyor; aşılmadıkça yükseliş zor.`;
    } else if (support.nearWall && bookScore >= 14) {
      code = 'WALL_FLOOR';
      label = 'YAKIN DESTEK DUVARI GÜÇLÜ ↑';
      tone = 'up';
      summary = `-${support.nearWall.bps} bp mesafede ${usd(support.nearWall.usd).slice(1)} alış duvarı taban oluşturuyor; tepki/devam zemini sağlam.`;
    } else if (bookScore >= 18) {
      code = 'BID_TILT';
      label = 'ALIŞ KADEMELERİ AĞIR BASIYOR ↑';
      tone = 'up3';
      summary = `Yakın (%${nearImb > 0 ? `+${nearImb}` : nearImb}) ve orta (%${midImb > 0 ? `+${midImb}` : midImb}) kademelerde alış likiditesi üstün.`;
    } else if (bookScore <= -18) {
      code = 'ASK_TILT';
      label = 'SATIŞ KADEMELERİ AĞIR BASIYOR ↓';
      tone = 'down3';
      summary = `Yakın (%${nearImb > 0 ? `+${nearImb}` : nearImb}) ve orta (%${midImb > 0 ? `+${midImb}` : midImb}) kademelerde satış baskısı üstün.`;
    }

    // Funding + OI + CVD ile Sentez (Füzyon Çıkarımı)
    const bias15 = a?.bias?.[15]?.score ?? null;
    const fundApr = a?.fundApr ?? null;
    const primBps = a?.basisBps ?? null;
    const oi15 = a?.w?.[15]?.oi ?? null;
    const cvd15 = a?.w?.[15]?.cvd ?? null;
    const reg15 = a?.regime?.[15]?.label ?? '—';
    const crowd = a?.crowd ?? null;

    let fusionLabel = 'DEFTER + POZİSYON DENGEDE';
    let fusionTone = 'flat';
    let fusionSummary = 'Defter dengesi ve Funding/OI sinyalleri nötr bölgede; teyitli kırılım izlenmeli.';

    if (bookScore >= 15 && bias15 != null && bias15 >= 15) {
      fusionLabel = '★ TAM UYUM → YUKARI (DEFTER + OI/AKIŞ)';
      fusionTone = 'up';
      fusionSummary = `Alış duvarları (${support.fragility}) + pozitif 15dk eğilim (+${bias15}) aynı yönde; yukarı hareket likiditeyle destekleniyor.`;
    } else if (bookScore <= -15 && bias15 != null && bias15 <= -15) {
      fusionLabel = '★ TAM UYUM → AŞAĞI (DEFTER + OI/AKIŞ)';
      fusionTone = 'down';
      fusionSummary = `Satış baskısı (${resistance.fragility} direnç) + negatif 15dk eğilim (${bias15}) birleşiyor; aşağı baskı kuvvetli.`;
    } else if (bookScore >= 18 && cvd15 != null && cvd15 < 0) {
      fusionLabel = '⚡ EMİLİM (ABSORPSİYON) → TEPKİ ADAYI ↑';
      fusionTone = 'up2';
      fusionSummary = `Satıcılar (CVD ${usd(cvd15)}) agresif vuruyor ama alt kademede alış duvarı emiyor; duvar dayanırsa yukarı tepki gelebilir.`;
    } else if (bookScore <= -18 && cvd15 != null && cvd15 > 0) {
      fusionLabel = '⚡ DİRENÇTE EMİLİM / RET RİSKİ ↓';
      fusionTone = 'warn';
      fusionSummary = `Alıcılar (CVD ${usd(cvd15)}) yukarı zorluyor ancak kalın satış duvarı fiyatı tutuyor; long crowding varsa geri dönüş riski artar.`;
    } else if (bias15 != null && bias15 >= 20 && support.fragility === 'KIRILGAN') {
      fusionLabel = '⚠ KIRILGAN YÜKSELİŞ (ALT DESTEK İNCE)';
      fusionTone = 'warn';
      fusionSummary = `Fiyat/eğilim yukarı (+${bias15}) fakat alt kademedeki destek ince (${support.strength}/100); ani kâr satışında hızlı sarkma riski var.`;
    } else if (bias15 != null && bias15 <= -20 && resistance.fragility === 'KIRILGAN') {
      fusionLabel = '⚠ KIRILGAN DÜŞÜŞ (ÜST DİRENÇ BOŞ)';
      fusionTone = 'up2';
      fusionSummary = `Fiyat aşağı (${bias15}) ancak üstteki satış kademesi ince (${resistance.strength}/100); short kapanışında sert sıçrama olabilir.`;
    }

    return {
      id: m.spec.id,
      ticker: m.spec.ticker,
      name: m.spec.name,
      coin: m.spec.coin,
      group: m.spec.group,
      px: m.ctx?.mark ?? primary.mid,
      mid: primary.mid,
      spreadBps: primary.spreadBps,
      microBps: primary.microBps,
      maxBps: merged.maxBps,
      hasWide: Boolean(wide),
      bands,
      support,
      resistance,
      walls,
      bookScore,
      verdict: { code, label, tone, summary },
      fusion: {
        label: fusionLabel,
        tone: fusionTone,
        summary: fusionSummary,
        fundApr,
        primBps,
        oi15,
        cvd15,
        reg15,
        bias15,
        crowd,
      },
      raw,
      wide,
      updatedAt: primary.at,
    };
  }

  let obCache = { at: 0, payload: null };
  function orderbookSnapshot() {
    const now = Date.now();
    if (obCache.payload && now - obCache.at < 200) return obCache.payload;
    const markets = [];
    for (const id of BOOK_FOCUS_IDS) {
      const m = byId.get(id);
      if (!m) continue;
      const ob = analyzeOrderbook(m, now);
      if (ob) markets.push(ob);
    }
    const payload = { now, ws: wsStatus, markets };
    obCache = { at: now, payload };
    return payload;
  }

  // ── XYZ100 (Nasdaq 100) Özel Çok-Ufuklu Öngörü & 1dk/5dk Mum Motoru ──
  const fmtPx = (x) => (fin(x) ? x.toLocaleString('en-US', { maximumFractionDigits: x >= 1000 ? 1 : 2 }) : '—');
  const fmtCompact = (x) => (fin(x) ? usd(Math.abs(x)).slice(1) : '—');
  const NDX_WEIGHTS = [
    { id: 'nvda', w: 14 },
    { id: 'aapl', w: 13 },
    { id: 'msft', w: 12 },
    { id: 'amzn', w: 9 },
    { id: 'googl', w: 8 },
    { id: 'meta', w: 6 },
    { id: 'tsla', w: 6 },
    { id: 'amd', w: 4 },
    { id: 'nflx', w: 3 },
    { id: 'asml', w: 3 },
    { id: 'pltr', w: 3 },
    { id: 'mu', w: 2.5 },
    { id: 'qcom', w: 2.5 },
    { id: 'intc', w: 2 },
  ];

  function aggregate5m(bars1m, base5m) {
    const map = new Map();
    for (const b of base5m || []) map.set(b.t, { ...b });
    for (const b of bars1m || []) {
      const k = Math.floor(b.t / 300_000) * 300_000;
      const cur = map.get(k);
      if (!cur) {
        map.set(k, { t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 });
      } else {
        if (b.h > cur.h) cur.h = b.h;
        if (b.l < cur.l) cur.l = b.l;
        cur.c = b.c;
        cur.v = Math.max(cur.v, (cur.v || 0) + (b.v || 0) * 0.25);
      }
    }
    return [...map.values()].sort((a, b) => a.t - b.t);
  }

  function calcEma(vals, period) {
    if (!vals.length) return [];
    const k = 2 / (period + 1);
    const out = [vals[0]];
    for (let i = 1; i < vals.length; i += 1) {
      out.push(vals[i] * k + out[i - 1] * (1 - k));
    }
    return out;
  }

  function calcRsi(closes, period = 14) {
    if (closes.length < period + 1) return null;
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i += 1) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) gains += d;
      else losses -= d;
    }
    let avgG = gains / period;
    let avgL = losses / period;
    for (let i = period + 1; i < closes.length; i += 1) {
      const d = closes[i] - closes[i - 1];
      avgG = (avgG * (period - 1) + Math.max(0, d)) / period;
      avgL = (avgL * (period - 1) + Math.max(0, -d)) / period;
    }
    if (avgL === 0) return 100;
    const rs = avgG / avgL;
    return round(100 - 100 / (1 + rs), 1);
  }

  function calcAtr(bars, period = 14) {
    if (bars.length < 2) return null;
    const trs = [];
    for (let i = 1; i < bars.length; i += 1) {
      const b = bars[i];
      const pc = bars[i - 1].c;
      trs.push(Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc)));
    }
    const slice = trs.slice(-period);
    if (!slice.length) return null;
    return slice.reduce((a, b) => a + b, 0) / slice.length;
  }

  function analyzeCandleSeries(bars, vwapRef) {
    if (!bars || bars.length < 5) {
      return {
        bars: [],
        ema9: null,
        ema21: null,
        rsi14: null,
        atr: null,
        atrBps: null,
        volRatio: null,
        trend: 'VERİ BİRİKİYOR',
        trendTone: 'flat',
        score: 0,
        patterns: [],
        lastBar: null,
        summary: 'Mum geçmişi yükleniyor.',
      };
    }
    const closes = bars.map((b) => b.c);
    const e9Arr = calcEma(closes, 9);
    const e21Arr = calcEma(closes, 21);
    const ema9 = round(e9Arr[e9Arr.length - 1], 2);
    const ema21 = round(e21Arr[e21Arr.length - 1], 2);
    const rsi14 = calcRsi(closes, 14);
    const atr = calcAtr(bars, 14);
    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2];
    const atrBps = atr != null && last.c > 0 ? round((atr / last.c) * 1e4, 2) : null;

    // Hacim oranı (son tamamlanan + aktif mum vs son 20 ortalama)
    const volSlice = bars.slice(-22, -2).map((b) => b.v || 0).filter((v) => v > 0);
    const avgVol = volSlice.length ? volSlice.reduce((a, b) => a + b, 0) / volSlice.length : 0;
    const recentVol = Math.max(prev.v || 0, last.v || 0);
    const volRatio = avgVol > 0 ? round(recentVol / avgVol, 2) : null;

    // Son tamamlanan mum anatomisi (fitil/gövde analizi)
    const refBar = prev || last;
    const range = Math.max(0.01, refBar.h - refBar.l);
    const body = Math.abs(refBar.c - refBar.o);
    const upperWick = refBar.h - Math.max(refBar.o, refBar.c);
    const lowerWick = Math.min(refBar.o, refBar.c) - refBar.l;
    const dir = refBar.c >= refBar.o ? 1 : -1;
    const bodyPct = Math.round((body / range) * 100);
    const upperWickPct = Math.round((upperWick / range) * 100);
    const lowerWickPct = Math.round((lowerWick / range) * 100);

    // Formasyon ve mikro-yapı tespiti
    const patterns = [];
    let patScore = 0;

    // Ardışık mum serisi
    let streak = 0;
    const lastDir = last.c >= last.o ? 1 : -1;
    for (let i = bars.length - 1; i >= Math.max(0, bars.length - 6); i -= 1) {
      const d = bars[i].c >= bars[i].o ? 1 : -1;
      if (d === lastDir) streak += 1;
      else break;
    }
    if (streak >= 3) {
      patterns.push({
        label: lastDir > 0 ? `${streak} Ardışık Yeşil Mum` : `${streak} Ardışık Kırmızı Mum`,
        tone: lastDir > 0 ? 'up' : 'down',
      });
      patScore += lastDir * Math.min(25, streak * 7);
    }

    if (upperWickPct >= 52 && upperWick > body * 1.4) {
      patterns.push({ label: 'Üst Fitil Reddi (Satış Baskısı)', tone: 'down2' });
      patScore -= 22;
    }
    if (lowerWickPct >= 52 && lowerWick > body * 1.4) {
      patterns.push({ label: 'Alt Fitil Emilimi (Alıcı Tepkisi)', tone: 'up2' });
      patScore += 22;
    }
    if (bodyPct >= 70 && atr && range >= atr * 1.15) {
      patterns.push({ label: dir > 0 ? 'Güçlü Alıcı Gövdesi' : 'Güçlü Satıcı Gövdesi', tone: dir > 0 ? 'up' : 'down' });
      patScore += dir * 24;
    }

    // Dar bant sıkışma (son 3 mum aralığı ATR'nin %65'inden küçük)
    const last3AvgR = bars.slice(-4, -1).reduce((s, b) => s + (b.h - b.l), 0) / 3;
    if (atr && atr > 0 && last3AvgR < atr * 0.65) {
      patterns.push({ label: 'Dar Bant Sıkışma (Kırılım Yakın)', tone: 'warn' });
    }
    if (volRatio != null && volRatio >= 1.8) {
      patterns.push({ label: `Hacim Patlaması (${volRatio}×)`, tone: lastDir > 0 ? 'up' : 'down' });
      patScore += lastDir * 12;
    }
    if (rsi14 != null && rsi14 >= 72) {
      patterns.push({ label: `RSI Aşırı Alım (${rsi14})`, tone: 'warn' });
      patScore -= 10;
    } else if (rsi14 != null && rsi14 <= 28) {
      patterns.push({ label: `RSI Aşırı Satım (${rsi14})`, tone: 'up2' });
      patScore += 10;
    }

    // Trend & toplam mum skoru (−100..+100)
    const emaDiffBps = ema9 && ema21 ? ((ema9 - ema21) / ema21) * 1e4 : 0;
    const vsEma9Bps = ema9 ? ((last.c - ema9) / ema9) * 1e4 : 0;
    const vsVwapBps = vwapRef ? ((last.c - vwapRef) / vwapRef) * 1e4 : 0;
    const emaScore = clamp(tanh(emaDiffBps / 5) * 40 + tanh(vsEma9Bps / 5) * 25, -60, 60);
    const vwapScore = clamp(tanh(vsVwapBps / 10) * 20, -20, 20);
    const score = Math.round(clamp(emaScore + vwapScore + patScore * 0.65, -100, 100));

    let trend = 'YATAY / SIKIŞMA';
    let trendTone = 'flat';
    if (ema9 > ema21 && last.c >= ema9) {
      trend = 'EMA9 > EMA21 · YUKARI';
      trendTone = 'up';
    } else if (ema9 < ema21 && last.c <= ema9) {
      trend = 'EMA9 < EMA21 · AŞAĞI';
      trendTone = 'down';
    } else if (ema9 > ema21) {
      trend = 'YUKARI TRENDDE GERİ ÇEKİLME';
      trendTone = 'up3';
    } else if (ema9 < ema21) {
      trend = 'AŞAĞI TRENDDE TEPKİ';
      trendTone = 'down3';
    }

    const summary =
      patterns.length > 0
        ? `${trend} · ${patterns
            .slice(0, 2)
            .map((p) => p.label)
            .join(' · ')}`
        : `${trend} · RSI ${rsi14 ?? '—'}, ATR ${atr != null ? atr.toFixed(1) : '—'} pt`;

    // Grafik için son 54 mum + EMA9/EMA21 çizgileri
    const sliceN = 54;
    const startIdx = Math.max(0, bars.length - sliceN);
    const chartBars = [];
    for (let i = startIdx; i < bars.length; i += 1) {
      chartBars.push({
        t: bars[i].t,
        o: round(bars[i].o, 2),
        h: round(bars[i].h, 2),
        l: round(bars[i].l, 2),
        c: round(bars[i].c, 2),
        v: Math.round(bars[i].v || 0),
        e9: round(e9Arr[i], 2),
        e21: round(e21Arr[i], 2),
      });
    }

    return {
      bars: chartBars,
      ema9,
      ema21,
      rsi14,
      atr: atr != null ? round(atr, 2) : null,
      atrBps,
      volRatio,
      trend,
      trendTone,
      score,
      patterns: patterns.slice(0, 4),
      lastBar: {
        o: round(refBar.o, 2),
        h: round(refBar.h, 2),
        l: round(refBar.l, 2),
        c: round(refBar.c, 2),
        dir,
        bodyPct,
        upperWickPct,
        lowerWickPct,
      },
      summary,
    };
  }

  let xyzCache = { at: 0, payload: null };
  function xyz100Snapshot() {
    const now = Date.now();
    if (xyzCache.payload && now - xyzCache.at < 900) return xyzCache.payload;
    const xyz = byId.get('xyz100');
    if (!xyz?.analysis) return null;

    const a = xyz.analysis;
    const px = xyz.ctx?.mark ?? a.px;
    const spot = typeof getSpot === 'function' ? getSpot()?.markets || {} : {};
    const ob = analyzeOrderbook(xyz, now);

    // 1dk ve 5dk mum serileri + Gün içi VWAP / High / Low
    const bars1m = xyz.ohlc1m || [];
    const bars5mAll = aggregate5m(bars1m, xyz.ohlc5mDay);
    const dayStart = now - 24 * 3600_000;
    const dayBars = bars5mAll.filter((b) => b.t >= dayStart);
    const refDayBars = dayBars.length >= 5 ? dayBars : bars1m;

    let dayHigh = px;
    let dayLow = px;
    let dayOpen = xyz.ctx?.prevDay || (refDayBars[0]?.o ?? px);
    let pvSum = 0;
    let vSum = 0;
    let eqSum = 0;
    for (const b of refDayBars) {
      if (b.h > dayHigh) dayHigh = b.h;
      if (b.l < dayLow) dayLow = b.l;
      const tp = (b.h + b.l + b.c) / 3;
      eqSum += tp;
      if (b.v > 0) {
        pvSum += tp * b.v;
        vSum += b.v;
      }
    }
    const vwap = round(vSum > 0 ? pvSum / vSum : refDayBars.length ? eqSum / refDayBars.length : px, 2);
    const vsVwapBps = vwap > 0 ? round(((px - vwap) / vwap) * 1e4, 1) : 0;
    const daySpan = Math.max(0.01, dayHigh - dayLow);
    const rangePosPct = Math.round(clamp(((px - dayLow) / daySpan) * 100, 0, 100));

    const c1m = analyzeCandleSeries(bars1m, vwap);
    const c5m = analyzeCandleSeries(bars5mAll, vwap);

    // 15dk · 30dk · 60dk · 120dk · 240dk · 1G mum agregasyonu + canlı fiyatla son bar güncelleme
    const aggregateTfBars = (srcBars, bucketMs) => {
      if (!Array.isArray(srcBars) || !srcBars.length) return [];
      const map = new Map();
      for (const b of srcBars) {
        const k = Math.floor(b.t / bucketMs) * bucketMs;
        const cur = map.get(k);
        if (!cur) {
          map.set(k, { t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 });
        } else {
          if (b.h > cur.h) cur.h = b.h;
          if (b.l < cur.l) cur.l = b.l;
          cur.c = b.c;
          cur.v += b.v || 0;
        }
      }
      const arr = [...map.values()].sort((a, b) => a.t - b.t);
      if (fin(px) && arr.length) {
        const curBucket = Math.floor(now / bucketMs) * bucketMs;
        const last = arr[arr.length - 1];
        if (last.t === curBucket) {
          if (px > last.h) last.h = px;
          if (px < last.l) last.l = px;
          last.c = px;
        } else if (curBucket > last.t) {
          arr.push({ t: curBucket, o: last.c, h: Math.max(last.c, px), l: Math.min(last.c, px), c: px, v: 0 });
        }
      }
      return arr;
    };

    const bars15m = aggregateTfBars(xyz.ohlc15m?.length ? xyz.ohlc15m : bars5mAll, 15 * 60_000);
    const bars30m = aggregateTfBars(bars15m, 30 * 60_000);
    const bars60m = aggregateTfBars(xyz.ohlc1h?.length ? xyz.ohlc1h : bars15m, 60 * 60_000);
    const bars120m = aggregateTfBars(bars60m, 120 * 60_000);
    const bars240m = aggregateTfBars(bars60m, 240 * 60_000);
    const bars1d = aggregateTfBars(xyz.ohlc1d?.length ? xyz.ohlc1d : bars60m, 24 * 3600_000);

    const c15m = analyzeCandleSeries(bars15m, vwap);
    const c30m = analyzeCandleSeries(bars30m, vwap);
    const c60m = analyzeCandleSeries(bars60m, vwap);
    const c120m = analyzeCandleSeries(bars120m, vwap);
    const c240m = analyzeCandleSeries(bars240m, vwap);
    const c1d = analyzeCandleSeries(bars1d, vwap);

    // Çoklu zaman dilimi duvar motoru (15dk · 30dk · 60dk · 120dk · 240dk · 1G):
    // Her zaman diliminin kendi yapısal High/Low + Hacim POC duvarı + o menzildeki canlı emir defteri duvarı
    const rawBids = ob?.raw?.bids || [];
    const rawAsks = ob?.raw?.asks || [];
    const wideBids = ob?.wide?.bids || [];
    const wideAsks = ob?.wide?.asks || [];
    const megaBids = xyz.bookMega?.bids || [];
    const megaAsks = xyz.bookMega?.asks || [];

    const pickBookWall = (levels, isBid, minBps, maxBps) => {
      if (!levels?.length || !fin(px) || px <= 0) return null;
      const inBand = levels.filter((l) => {
        const bps = isBid ? ((px - l.px) / px) * 1e4 : ((l.px - px) / px) * 1e4;
        return bps >= minBps && bps <= maxBps;
      });
      if (!inBand.length) return null;
      const best = inBand.reduce((a1, b1) => (b1.usd > a1.usd ? b1 : a1), inBand[0]);
      const bps = round(((best.px - px) / px) * 1e4, 1);
      return { px: round(best.px, 1), usd: Math.round(best.usd), bps, isWall: Boolean(best.isWall) };
    };

    const computeTfWall = (id, label, bars, lookbackBars, bookPoolBids, bookPoolAsks, minBps, maxBps) => {
      const slice = (bars || []).slice(-lookbackBars);
      let high = null;
      let low = null;
      let poc = null;
      let maxV = -1;
      for (const b of slice) {
        if (high == null || b.h > high) high = b.h;
        if (low == null || b.l < low) low = b.l;
        if ((b.v || 0) > maxV) {
          maxV = b.v || 0;
          poc = (b.h + b.l + b.c) / 3;
        }
      }
      const bookSup = pickBookWall(bookPoolBids, true, minBps, maxBps);
      const bookRes = pickBookWall(bookPoolAsks, false, minBps, maxBps);
      const structSup = fin(low) ? { px: round(low, 1), bps: round(((low - px) / px) * 1e4, 1) } : null;
      const structRes = fin(high) ? { px: round(high, 1), bps: round(((high - px) / px) * 1e4, 1) } : null;
      const pocObj = fin(poc) ? { px: round(poc, 1), bps: round(((poc - px) / px) * 1e4, 1) } : null;
      // Birincil duvar: o zaman diliminin menzilinde canlı defter duvarı varsa defter, yoksa yapısal seviye
      const support = bookSup
        ? { ...bookSup, src: 'Defter', structPx: structSup?.px ?? null }
        : structSup
        ? { ...structSup, usd: null, src: 'Yapı', structPx: structSup.px }
        : null;
      const resistance = bookRes
        ? { ...bookRes, src: 'Defter', structPx: structRes?.px ?? null }
        : structRes
        ? { ...structRes, usd: null, src: 'Yapı', structPx: structRes.px }
        : null;
      return { id, label, support, resistance, bookSup, bookRes, structSup, structRes, poc: pocObj };
    };

    const tfWalls = [
      computeTfWall('m15', '15dk', bars15m, 16, [...rawBids, ...wideBids], [...rawAsks, ...wideAsks], 1, 25),
      computeTfWall('m30', '30dk', bars30m, 16, [...wideBids, ...rawBids], [...wideAsks, ...rawAsks], 5, 45),
      computeTfWall('m60', '60dk', bars60m, 24, [...wideBids, ...megaBids], [...wideAsks, ...megaAsks], 12, 95),
      computeTfWall('m120', '120dk', bars120m, 18, [...megaBids, ...wideBids], [...megaAsks, ...wideAsks], 25, 190),
      computeTfWall('m240', '240dk', bars240m, 18, megaBids, megaAsks, 45, 360),
      computeTfWall('d1', '1 Gün', bars1d, 14, megaBids, megaAsks, 90, 780),
    ];

    // Ağırlıklı Nasdaq-100 Bileşenleri (Mag-7 + Yarı İletkenler)
    const constituents = [];
    let wSum5 = 0;
    let wRet5Sum = 0;
    let wSum15 = 0;
    let wRet15Sum = 0;
    let wSum60 = 0;
    let wRet60Sum = 0;
    let wBiasSum = 0;
    let wBiasW = 0;
    let up5 = 0;
    let down5 = 0;
    let up15 = 0;
    let down15 = 0;
    let up60 = 0;
    let down60 = 0;
    let totalCvd15 = 0;

    for (const item of NDX_WEIGHTS) {
      const cm = byId.get(item.id);
      const ca = cm?.analysis;
      if (!ca) continue;
      const r5 = ca.w[5]?.ret;
      const r15 = ca.w[15]?.ret;
      const r60 = ca.w[60]?.ret;
      const b15 = ca.bias?.[15]?.score;
      const cvd15 = ca.w[15]?.cvd || 0;
      totalCvd15 += cvd15;
      if (fin(r5)) {
        wRet5Sum += r5 * item.w;
        wSum5 += item.w;
        if (r5 > 0.0001) up5 += 1;
        else if (r5 < -0.0001) down5 += 1;
      }
      if (fin(r15)) {
        wRet15Sum += r15 * item.w;
        wSum15 += item.w;
        if (r15 > 0.0001) up15 += 1;
        else if (r15 < -0.0001) down15 += 1;
      }
      if (fin(r60)) {
        wRet60Sum += r60 * item.w;
        wSum60 += item.w;
        if (r60 > 0.0001) up60 += 1;
        else if (r60 < -0.0001) down60 += 1;
      }
      if (fin(b15)) {
        wBiasSum += b15 * item.w;
        wBiasW += item.w;
      }
      constituents.push({
        id: ca.id,
        ticker: ca.ticker,
        coin: ca.coin,
        name: ca.name,
        weight: item.w,
        px: cm.ctx?.mark ?? ca.px,
        ret5: r5,
        ret15: r15,
        ret60: r60,
        cvd15,
        bias15: b15,
        regime15: ca.regime[15]?.label,
        verdict: ca.verdict,
      });
    }

    const wRet5 = wSum5 > 0 ? wRet5Sum / wSum5 : null;
    const wRet15 = wSum15 > 0 ? wRet15Sum / wSum15 : null;
    const wRet60 = wSum60 > 0 ? wRet60Sum / wSum60 : null;
    const wBias15 = wBiasW > 0 ? Math.round(wBiasSum / wBiasW) : 0;
    const lead5Bps = fin(wRet5) && fin(a.w[5]?.ret) ? round((wRet5 - a.w[5].ret) * 1e4, 1) : null;
    const lead15Bps = fin(wRet15) && fin(a.w[15]?.ret) ? round((wRet15 - a.w[15].ret) * 1e4, 1) : null;

    let leadLabel = 'Bileşenler & Endeks Uyumlu';
    let leadTone = 'flat';
    if (lead15Bps != null && lead15Bps >= 5) {
      leadLabel = `Lider Hisseler Önde (+${lead15Bps}bp) → Endekse Yukarı Çekim`;
      leadTone = 'up';
    } else if (lead15Bps != null && lead15Bps <= -5) {
      leadLabel = `Lider Hisseler Zayıf (${lead15Bps}bp) → Endekse Satış Baskısı`;
      leadTone = 'down';
    }

    // Makro & Çapraz Etkenler
    const nq = spot['spot-nq1'];
    const dxy = spot['spot-dxy'];
    const sp = byId.get('sp500')?.analysis;
    const gold = byId.get('gold')?.analysis;
    const btc = byId.get('btc')?.analysis;
    const cmeClosed = Boolean(nq?.marketClosed);
    const cmeClosedLabel = cmeClosed ? nq?.closedLabel || 'Cuma Kapanışı' : null;
    const dxyClosed = Boolean(dxy?.marketClosed);
    const cmeSpreadBps = fin(nq?.price) && nq.price > 0 ? round(((px - nq.price) / nq.price) * 1e4, 1) : null;
    const cmeSpreadUsd = fin(nq?.price) ? round(px - nq.price, 2) : null;
    const dxyChg1d = fin(dxy?.price) && fin(dxy?.prevClose) && dxy.prevClose > 0 ? dxy.price / dxy.prevClose - 1 : null;

    // Makro rüzgar skoru (−100 Nasdaq karşıtı … +100 Nasdaq destekli)
    const macroParts = [];
    if (fin(sp?.bias?.[15]?.score)) macroParts.push(sp.bias[15].score * 0.55);
    if (!dxyClosed && fin(dxyChg1d)) macroParts.push(clamp(-tanh(dxyChg1d / 0.004) * 55, -55, 55));
    if (fin(btc?.bias?.[15]?.score)) macroParts.push(btc.bias[15].score * 0.25);
    const macroScore = macroParts.length ? Math.round(clamp(macroParts.reduce((s, v) => s + v, 0) / Math.max(1, macroParts.length * 0.65), -100, 100)) : 0;

    // ── 3 ZAMAN UFKU ÖNGÖRÜSÜ: 5dk · 15dk · 60dk ──
    const bookNear = ob ? clamp(ob.bands[0].imb * 0.75 + (ob.microBps || 0) * 6, -100, 100) : 0;
    const bookMid = ob ? clamp(ob.bands[1].imb * 0.7 + ob.bookScore * 0.3, -100, 100) : 0;
    const bookFar = ob ? clamp(ob.bands[2].imb * 0.7 + ob.bookScore * 0.3, -100, 100) : 0;
    const flow5 = a.w[5]?.flowEff != null ? clamp(a.w[5].flowEff * 250, -100, 100) : 0;
    const constScore5 = clamp((wRet5 != null ? tanh((wRet5 * 1e4) / 12) * 70 : 0) + (lead5Bps != null ? tanh(lead5Bps / 8) * 35 : 0), -100, 100);
    const constScore15 = clamp(wBias15 * 0.65 + (lead15Bps != null ? tanh(lead15Bps / 10) * 40 : 0), -100, 100);
    // CME kapalıysa bayat Cuma farkı yerine canlı HL Oracle basis'ini kullan
    const activeBasisBps = !cmeClosed && cmeSpreadBps != null ? cmeSpreadBps : a.basisBps ?? null;
    const primDrag = activeBasisBps != null ? clamp(-tanh(activeBasisBps / 22) * 38, -38, 38) : 0;
    const crowdRev = fin(a.crowd) ? clamp(-a.crowd * 0.55, -55, 55) : 0;
    const vwapBias = clamp(tanh(vsVwapBps / 18) * 50, -50, 50);

    function buildHorizon(min, title, comps, atrStep, extraNote) {
      let sw = 0;
      let swv = 0;
      let swa = 0;
      const drivers = [];
      for (const [name, wt, val] of comps) {
        if (!fin(val)) continue;
        sw += wt;
        swv += wt * val;
        swa += wt * Math.abs(val);
        drivers.push({
          name,
          val: Math.round(val),
          tone: val >= 14 ? 'up' : val <= -14 ? 'down' : 'flat',
        });
      }
      const score = sw > 0 ? Math.round(clamp(swv / sw, -100, 100)) : 0;
      const agree = swa > 0 ? Math.abs(swv) / swa : 0;
      const conf = calibrateConf(score, agree, Math.min(1, sw), min === 60 ? 60 : 15);

      let verdict = 'YATAY / SIKIŞMA BEKLENİYOR';
      let tone = 'flat';
      if (score >= 34) {
        verdict = 'YUKARI DEVAM / ALICI BASKILI ↑';
        tone = 'up';
      } else if (score >= 14) {
        verdict = 'HAFİF YUKARI EĞİLİM ↗';
        tone = 'up3';
      } else if (score <= -34) {
        verdict = 'AŞAĞI BASKI / SATICI AĞIRLIKLI ↓';
        tone = 'down';
      } else if (score <= -14) {
        verdict = 'HAFİF AŞAĞI EĞİLİM ↘';
        tone = 'down3';
      }

      const halfRange = Math.max(px * 0.0004, atrStep);
      const tiltPts = (score / 100) * halfRange * 0.55;
      const targetPx = round(px + tiltPts, 1);
      const rangeLow = round(px + tiltPts - halfRange, 1);
      const rangeHigh = round(px + tiltPts + halfRange, 1);

      return {
        horizonMin: min,
        title,
        score,
        conf,
        agree: Math.round(agree * 100),
        verdict,
        tone,
        targetPx,
        rangeLow,
        rangeHigh,
        halfRangePts: round(halfRange, 1),
        drivers,
        summary: extraNote(score, drivers),
      };
    }

    const atr1 = c1m.atr || px * 0.0003;
    const atr5 = c5m.atr || atr1 * 2.2;

    const h5 = buildHorizon(
      5,
      '5 dk Sonra Beklenti',
      [
        ['1dk Mum Yapısı', 0.3, c1m.score],
        ['Yakın Defter (0–10bp)', 0.25, bookNear],
        ['5dk Taker Akışı', 0.25, flow5],
        ['Mag-7 5dk Öncü', 0.2, constScore5],
      ],
      atr1 * 2.1,
      (sc) => {
        const wallHint =
          sc > 10 && ob?.resistance?.nearWall
            ? ` Yukarıda +${ob.resistance.nearWall.bps}bp (${fmtPx(ob.resistance.nearWall.px)}) satış duvarına dikkat.`
            : sc < -10 && ob?.support?.nearWall
            ? ` Aşağıda -${ob.support.nearWall.bps}bp (${fmtPx(ob.support.nearWall.px)}) alış duvarı ilk tampon.`
            : '';
        return `${c1m.summary}.${wallHint}`;
      }
    );

    const h15 = buildHorizon(
      15,
      '15 dk Sonra Beklenti',
      [
        ['5dk Mum Trendi', 0.25, c5m.score],
        ['15dk Pozisyon & CVD', 0.25, a.bias?.[15]?.score ?? 0],
        ['Bileşen Liderliği', 0.25, constScore15],
        ['Orta Defter & Prim', 0.25, bookMid * 0.6 + primDrag * 0.4],
      ],
      atr5 * 1.7,
      (sc) => {
        const cmeNote = cmeClosed
          ? ` CME kapalı (${cmeClosedLabel}); prim hesabında canlı HL Oracle baz alındı.`
          : cmeSpreadBps != null && cmeSpreadBps >= 15
          ? ` HL Perp CME'ye göre +${cmeSpreadBps}bp primli; ivme kesilirse makas kapanışı baskısı gelebilir.`
          : cmeSpreadBps != null && cmeSpreadBps <= -15
          ? ` HL Perp CME'ye göre ${cmeSpreadBps}bp iskontolu; spota doğru yukarı çekim potansiyeli var.`
          : '';
        return `15dk rejim ${a.regime[15]?.label}, bileşen genişliği ${up15}↑/${down15}↓.${cmeNote}${sc >= 14 ? ' Alıcı taraf üstün.' : sc <= -14 ? ' Satıcı taraf üstün.' : ' Net kırılım için hacim bekleniyor.'}`;
      }
    );

    const h60 = buildHorizon(
      60,
      '60 dk Sonra Olası Senaryo',
      [
        ['Gün İçi VWAP & 60dk OI', 0.3, vwapBias * 0.5 + (a.bias?.[60]?.score ?? 0) * 0.5],
        ['Funding / Prim & Crowding', 0.3, primDrag * 0.5 + crowdRev * 0.5],
        ['Bileşen 60dk + Makro', 0.25, (wRet60 != null ? tanh((wRet60 * 1e4) / 25) * 60 : 0) + macroScore * 0.4],
        ['Uzak Defter (30–80bp)', 0.15, bookFar],
      ],
      atr5 * 3.3,
      (sc) => {
        const vwapTxt = vsVwapBps >= 5 ? `VWAP üstü (+${vsVwapBps}bp)` : vsVwapBps <= -5 ? `VWAP altı (${vsVwapBps}bp)` : 'VWAP ekseninde';
        const dxyTxt = dxyClosed
          ? 'DXY kapalı (Cuma kapanışı)'
          : dxyChg1d != null
          ? dxyChg1d >= 0.002
            ? 'DXY güçlü (endeks baskılı)'
            : dxyChg1d <= -0.002
            ? 'DXY zayıf (endeks destekli)'
            : 'DXY yatay'
          : 'DXY nötr';
        return `Gün içi ${vwapTxt}, aralık konumu %${rangePosPct}; ${dxyTxt}. ${sc >= 14 ? 'Ana eğilim yukarı devam yönünde.' : sc <= -14 ? 'Kâr realizasyonu / aşağı çözülme riski önde.' : 'Gün içi bantta çift yönlü salınım olası.'}`;
      }
    );

    // Kritik Seviyeler Merdiveni
    const rawLevels = [
      { label: 'Gün Yüksek', px: round(dayHigh, 1), tone: 'down3' },
      ob?.resistance?.topWall ? { label: `Ana Direnç Duvarı (${fmtCompact(ob.resistance.topWall.usd)})`, px: round(ob.resistance.topWall.px, 1), tone: 'down' } : null,
      ob?.resistance?.nearWall ? { label: `Yakın Direnç (${fmtCompact(ob.resistance.nearWall.usd)})`, px: round(ob.resistance.nearWall.px, 1), tone: 'down2' } : null,
      { label: '● ANLIK XYZ100', px: round(px, 1), tone: 'accent', current: true },
      { label: 'Gün İçi VWAP', px: round(vwap, 1), tone: 'warn' },
      ob?.support?.nearWall ? { label: `Yakın Destek (${fmtCompact(ob.support.nearWall.usd)})`, px: round(ob.support.nearWall.px, 1), tone: 'up2' } : null,
      ob?.support?.topWall ? { label: `Ana Destek Duvarı (${fmtCompact(ob.support.topWall.usd)})`, px: round(ob.support.topWall.px, 1), tone: 'up' } : null,
      { label: 'Gün Düşük', px: round(dayLow, 1), tone: 'up3' },
    ]
      .filter((x) => x && fin(x.px))
      .sort((a1, b1) => b1.px - a1.px)
      .map((l) => ({ ...l, bps: round(((l.px - px) / px) * 1e4, 1) }));

    // Gün İçi Ana Tez & İptal Koşulu
    const thesis = [
      `XYZ100 gün içi %${rangePosPct} bandında (${fmtPx(dayLow)}–${fmtPx(dayHigh)}) ve VWAP'a göre ${vsVwapBps >= 0 ? '+' : ''}${vsVwapBps} bp konumda.`,
      `${leadLabel} (15dk genişlik ${up15}↑/${down15}↓, bileşen CVD ${usd(totalCvd15)}).`,
      ob ? `Defter skoru ${ob.bookScore > 0 ? '+' : ''}${ob.bookScore} (Destek ${ob.support.fragility} ${ob.support.strength}/100 · Direnç ${ob.resistance.fragility} ${ob.resistance.strength}/100).` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const invalidation =
      h15.score >= 12
        ? `Fiyat ${fmtPx(ob?.support?.nearWall?.px || vwap)} altına sarkıp 5dk kapanış yaparsa ve NVDA/Mag-7 CVD negatife dönerse yukarı senaryo bozulur.`
        : h15.score <= -12
        ? `Fiyat ${fmtPx(ob?.resistance?.nearWall?.px || vwap)} üstünde 5dk kapanış yapıp yakın satış duvarını yutarsa aşağı senaryo iptal olur.`
        : `Üstte ${fmtPx(ob?.resistance?.nearWall?.px || c5m.ema9 || px)} veya altta ${fmtPx(ob?.support?.nearWall?.px || vwap)} kırılımı yönü netleştirecektir.`;

    const payload = {
      now,
      ws: wsStatus,
      px,
      oracle: a.oracle,
      chg24: a.chg24,
      oiUsd: a.oiUsd,
      vol24: a.vol24,
      fundApr: a.fundApr,
      nextFundApr: a.nextFundApr,
      basisBps: a.basisBps,
      basisZ: a.basisZ,
      crowd: a.crowd,
      risk: a.risk,
      w: a.w,
      regime: a.regime,
      verdict: a.verdict,
      intraday: {
        open: round(dayOpen, 1),
        high: round(dayHigh, 1),
        low: round(dayLow, 1),
        vwap,
        vsVwapBps,
        rangePosPct,
        thesis,
        invalidation,
        levels: rawLevels,
      },
      candles: {
        m1: c1m,
        m5: c5m,
        m15: c15m,
        m30: c30m,
        m60: c60m,
        m120: c120m,
        m240: c240m,
        d1: c1d,
      },
      tfWalls,
      horizons: { h5, h15, h60 },
      constituents: {
        items: constituents,
        wRet5,
        wRet15,
        wRet60,
        wBias15,
        lead5Bps,
        lead15Bps,
        leadLabel,
        leadTone,
        up5,
        down5,
        up15,
        down15,
        up60,
        down60,
        totalCvd15,
      },
      macro: {
        cmePx: nq?.price ?? null,
        cmeClosed,
        cmeClosedLabel,
        cmeSpreadBps,
        cmeSpreadUsd,
        sp500: sp ? { px: sp.px, ret15: sp.w[15]?.ret, bias15: sp.bias?.[15]?.score } : null,
        dxy: dxy ? { px: dxy.price, chg1d: dxyChg1d, closed: dxyClosed, closedLabel: dxy.closedLabel || null } : null,
        gold: gold ? { px: gold.px, ret15: gold.w[15]?.ret, bias15: gold.bias?.[15]?.score } : null,
        btc: btc ? { px: btc.px, ret15: btc.w[15]?.ret, bias15: btc.bias?.[15]?.score } : null,
        macroScore,
      },
      orderbook: ob
        ? {
            bookScore: ob.bookScore,
            spreadBps: ob.spreadBps,
            microBps: ob.microBps,
            bands: ob.bands,
            support: ob.support,
            resistance: ob.resistance,
            verdict: ob.verdict,
          }
        : null,
    };
    xyzCache = { at: now, payload };
    return payload;
  }

  async function start() {
    await load();
    connect();
    await refreshCtxRest();
    tick();
    setInterval(tick, SAMPLE_MS);
    setInterval(refreshCtxRest, 30_000);
    setInterval(persist, PERSIST_MS);
    setInterval(() => refreshXyzHigherTfs().catch(() => {}), 5 * 60_000);
    setInterval(() => refreshXyzMegaBook().catch(() => {}), 20_000);
    warmCandles().then(() => {
      for (const m of byId.values()) m.sig = null;
      tick();
      refreshFunding();
    });
    setInterval(refreshFunding, 30 * 60_000);
    const bye = () => {
      persist();
      process.exit(0);
    };
    process.once('SIGTERM', bye);
    process.once('SIGINT', bye);
  }

  return { start, snapshot, orderbookSnapshot, xyz100Snapshot };
}
