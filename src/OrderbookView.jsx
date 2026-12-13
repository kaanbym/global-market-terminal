import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtPx, fmtPct, fmtCompact, fmtClock } from './format.js';
import MarketLogo from './MarketLogo.jsx';

// ───────────────────────── paylaşılan canlı emir defteri deposu ─────────────────────────
let obState = { data: null, status: 'connecting' };
const obSubs = new Set();
let obStarted = false;

function notifyOb() {
  for (const fn of obSubs) fn();
}

function ensureObStarted() {
  if (obStarted || typeof window === 'undefined') return;
  obStarted = true;
  let es = null;
  let lastPushAt = 0;

  const fetchOnce = async () => {
    try {
      const r = await fetch('/api/orderbook', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      obState = {
        data: j,
        status: Date.now() - lastPushAt < 3500 ? 'live' : 'polling',
      };
      notifyOb();
    } catch {
      if (!obState.data) {
        obState = { ...obState, status: 'error' };
        notifyOb();
      }
    }
  };

  const openStream = () => {
    if (typeof EventSource === 'undefined' || es) return;
    try {
      const stream = new EventSource('/api/orderbook/stream');
      es = stream;
      stream.onmessage = (e) => {
        try {
          const j = JSON.parse(e.data);
          lastPushAt = Date.now();
          obState = { data: j, status: 'live' };
          notifyOb();
        } catch {
          /* ignore */
        }
      };
      stream.onerror = () => {
        if (stream.readyState === 2) {
          stream.close();
          if (es === stream) es = null;
        }
      };
    } catch {
      es = null;
    }
  };

  fetchOnce();
  openStream();
  window.setInterval(() => {
    if (Date.now() - lastPushAt > 3500) {
      fetchOnce();
      if (!es) openStream();
    }
  }, 2000);
}

function useOrderbook() {
  const [, setTick] = useState(0);
  useEffect(() => {
    ensureObStarted();
    const fn = () => setTick((t) => t + 1);
    obSubs.add(fn);
    return () => obSubs.delete(fn);
  }, []);
  return obState;
}

// ───────────────────────── Direkt Hyperliquid WS (0ms sunucu gecikmesi + seçilebilir adım) ─────────────────────────
const HL_DIRECT_WS = 'wss://api.hyperliquid.xyz/ws';

function fmtStepLabel(v) {
  if (v >= 1) return String(Math.round(v));
  return Number(v.toPrecision(2)).toString();
}

function buildStepOptions(refPx) {
  const px = typeof refPx === 'number' && Number.isFinite(refPx) && refPx > 0 ? refPx : 1000;
  const exp = Math.floor(Math.log10(px));
  const base = 10 ** (exp - 4);
  return [
    { id: 's5', label: fmtStepLabel(base), nSigFigs: null, mantissa: null },
    { id: 's5m2', label: fmtStepLabel(base * 2), nSigFigs: 5, mantissa: 2 },
    { id: 's5m5', label: fmtStepLabel(base * 5), nSigFigs: 5, mantissa: 5 },
    { id: 's4', label: fmtStepLabel(base * 10), nSigFigs: 4, mantissa: null },
    { id: 's3', label: fmtStepLabel(base * 100), nSigFigs: 3, mantissa: null },
  ];
}

function medianVal(arr) {
  if (!arr.length) return 1;
  const s = arr.slice().sort((a, b) => a - b);
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

function zoneOfBps(bps) {
  if (bps <= 10) return 'YAKIN';
  if (bps <= 30) return 'ORTA';
  return 'UZAK';
}

function fmtSz(sz) {
  if (!Number.isFinite(sz)) return '—';
  if (sz >= 1000) return sz.toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (sz >= 10) return sz.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return sz.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function useDirectHlBook(coin, stepSpec, fallbackMid) {
  const [liveBook, setLiveBook] = useState(null);
  const [wsState, setWsState] = useState('connecting');
  const [ticks, setTicks] = useState(0);
  const [lastMsgAt, setLastMsgAt] = useState(0);
  const prevUsdRef = useRef(new Map());
  const wallSeenRef = useRef(new Map());
  const full20Ref = useRef({ bids: [], asks: [] });
  const bboRef = useRef(null);

  useEffect(() => {
    if (!coin || !stepSpec || typeof WebSocket === 'undefined') {
      setLiveBook(null);
      return undefined;
    }

    let dead = false;
    let ws = null;
    let retryTimer = 0;
    let pingTimer = 0;
    let tailTimer = 0;
    let backoff = 800;

    prevUsdRef.current = new Map();
    wallSeenRef.current = new Map();
    full20Ref.current = { bids: [], asks: [] };
    bboRef.current = null;
    setLiveBook(null);
    setTicks(0);

    const subFull = { type: 'l2Book', coin, fast: false };
    const subFast = { type: 'l2Book', coin, fast: true };
    const subBbo = { type: 'bbo', coin };
    if (stepSpec.nSigFigs != null) {
      subFull.nSigFigs = stepSpec.nSigFigs;
      subFast.nSigFigs = stepSpec.nSigFigs;
    }
    if (stepSpec.mantissa != null) {
      subFull.mantissa = stepSpec.mantissa;
      subFast.mantissa = stepSpec.mantissa;
    }

    const rebuildBook = (rawB, rawA, isFastPacket) => {
      if (!Array.isArray(rawB) || !Array.isArray(rawA) || !rawB.length || !rawA.length) return;
      const now = Date.now();
      const parseRaw = (arr) =>
        arr
          .map((lv) => ({ px: Number(lv.px), sz: Number(lv.sz), n: Number(lv.n) || 1 }))
          .filter((l) => Number.isFinite(l.px) && Number.isFinite(l.sz) && l.px > 0 && l.sz > 0);

      const inB = parseRaw(rawB);
      const inA = parseRaw(rawA);
      if (!inB.length || !inA.length) return;

      let mergedB = inB;
      let mergedA = inA;
      if (!isFastPacket || inB.length >= 15) {
        full20Ref.current = { bids: inB, asks: inA };
      } else if (full20Ref.current.bids.length > inB.length) {
        const lastBPx = inB[inB.length - 1].px;
        const lastAPx = inA[inA.length - 1].px;
        mergedB = [...inB, ...full20Ref.current.bids.filter((l) => l.px < lastBPx)].slice(0, 20);
        mergedA = [...inA, ...full20Ref.current.asks.filter((l) => l.px > lastAPx)].slice(0, 20);
      }

      // Gerçek yuvarlanmamış fiyat & spread (100'lük adımda 26,450 sahte mid üretme!)
      const bbo = bboRef.current;
      const bb = bbo?.bb ?? (stepSpec.nSigFigs == null ? mergedB[0].px : fallbackMid || (mergedB[0].px + mergedA[0].px) / 2);
      const ba = bbo?.ba ?? (stepSpec.nSigFigs == null ? mergedA[0].px : fallbackMid || (mergedB[0].px + mergedA[0].px) / 2);
      const trueMid = bbo ? (bbo.bb + bbo.ba) / 2 : stepSpec.nSigFigs == null ? (mergedB[0].px + mergedA[0].px) / 2 : fallbackMid || (mergedB[0].px + mergedA[0].px) / 2;
      const spreadUsd = bbo ? bbo.ba - bbo.bb : stepSpec.nSigFigs == null ? mergedA[0].px - mergedB[0].px : null;
      const spreadBps = spreadUsd != null && trueMid > 0 ? Math.round((spreadUsd / trueMid) * 1e4 * 100) / 100 : null;

      const buildSide = (arr, isBid) => {
        let cum = 0;
        let cumSz = 0;
        return arr.map((lv) => {
          const usd = Math.round(lv.px * lv.sz);
          cum += usd;
          cumSz += lv.sz;
          const bps = Math.round((Math.max(0, isBid ? trueMid - lv.px : lv.px - trueMid) / trueMid) * 1e4 * 10) / 10;
          return { px: lv.px, sz: lv.sz, cumSz, usd, cum: Math.round(cum), bps, n: lv.n };
        });
      };

      const bidsRaw = buildSide(mergedB, true);
      const asksRaw = buildSide(mergedA, false);
      const allUsd = [...bidsRaw, ...asksRaw].map((l) => l.usd).filter((v) => v > 0);
      const med = medianVal(allUsd) || 1;
      const totUsd = allUsd.reduce((a, b) => a + b, 0) || 1;
      const wallCut = Math.max(med * 2.3, totUsd * 0.065);

      const nextPrev = new Map();
      const activeWallKeys = new Set();

      const decorate = (arr, side) =>
        arr.map((l) => {
          const key = `${side}:${l.px}`;
          const oldUsd = prevUsdRef.current.get(key);
          nextPrev.set(key, l.usd);
          const flash =
            oldUsd == null
              ? prevUsdRef.current.size > 0
                ? 'new'
                : null
              : l.usd > oldUsd * 1.02
              ? 'up'
              : l.usd < oldUsd * 0.98
              ? 'down'
              : null;
          const isWall = l.usd >= wallCut;
          let ageSec = 0;
          if (isWall) {
            activeWallKeys.add(key);
            const seen = wallSeenRef.current.get(key);
            if (seen) {
              seen.lastAt = now;
              ageSec = Math.max(0, Math.round((now - seen.firstAt) / 1000));
            } else {
              wallSeenRef.current.set(key, { firstAt: now, lastAt: now });
            }
          }
          return {
            ...l,
            isWall,
            mult: Math.round((l.usd / med) * 10) / 10,
            zone: zoneOfBps(l.bps),
            ageSec,
            persistent: isWall && ageSec >= 20,
            flash,
          };
        });

      const bids = decorate(bidsRaw, 'B');
      const asks = decorate(asksRaw, 'A');
      prevUsdRef.current = nextPrev;
      for (const [k, v] of wallSeenRef.current) {
        if (!activeWallKeys.has(k) && now - v.lastAt > 8000) wallSeenRef.current.delete(k);
      }

      const spanBps = Math.round(Math.max(bids[bids.length - 1]?.bps || 0, asks[asks.length - 1]?.bps || 0) * 10) / 10;
      const actualStep =
        bids.length >= 2 ? Math.abs(bids[0].px - bids[1].px) : asks.length >= 2 ? Math.abs(asks[1].px - asks[0].px) : null;

      setLiveBook({ bids, asks, mid: trueMid, bb, ba, spreadUsd, spreadBps, spanBps, actualStep, at: now });
      setLastMsgAt(now);
      setTicks((t) => t + 1);
    };

    // 6–20. derin kademeleri de 4 sn'de bir taze tut (üst 5 kademe zaten 500ms WS'den akar)
    const refreshDeepTail = async () => {
      if (dead) return;
      try {
        const body = { type: 'l2Book', coin };
        if (stepSpec.nSigFigs != null) body.nSigFigs = stepSpec.nSigFigs;
        if (stepSpec.mantissa != null) body.mantissa = stepSpec.mantissa;
        const r = await fetch('https://api.hyperliquid.xyz/info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
        });
        if (!r.ok || dead) return;
        const j = await r.json();
        if (Array.isArray(j?.levels?.[0]) && Array.isArray(j?.levels?.[1])) {
          rebuildBook(j.levels[0], j.levels[1], false);
        }
      } catch {
        /* ignore transient tail poll */
      }
    };

    const connect = () => {
      if (dead) return;
      setWsState('connecting');
      try {
        ws = new WebSocket(HL_DIRECT_WS);
      } catch {
        setWsState('error');
        return;
      }

      ws.onopen = () => {
        if (dead) return;
        backoff = 800;
        setWsState('live');
        try {
          ws.send(JSON.stringify({ method: 'subscribe', subscription: subBbo }));
          ws.send(JSON.stringify({ method: 'subscribe', subscription: subFull }));
          ws.send(JSON.stringify({ method: 'subscribe', subscription: subFast }));
        } catch {}
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ method: 'ping' }));
            } catch {}
          }
        }, 20_000);
      };

      ws.onmessage = (e) => {
        if (dead) return;
        let msg;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (msg?.channel === 'bbo' && Array.isArray(msg.data?.bbo)) {
          const b0 = Number(msg.data.bbo[0]?.px);
          const a0 = Number(msg.data.bbo[1]?.px);
          if (Number.isFinite(b0) && Number.isFinite(a0) && b0 > 0 && a0 > 0) {
            bboRef.current = { bb: b0, ba: a0 };
          }
          return;
        }
        if (msg?.channel !== 'l2Book' || !msg.data?.levels) return;
        const [rawB, rawA] = msg.data.levels;
        rebuildBook(rawB, rawA, (rawB?.length || 0) <= 6);
      };

      ws.onclose = () => {
        window.clearInterval(pingTimer);
        if (dead) return;
        setWsState('reconnecting');
        retryTimer = window.setTimeout(connect, backoff);
        backoff = Math.min(8000, backoff * 1.8);
      };

      ws.onerror = () => {
        try {
          ws?.close();
        } catch {}
      };
    };

    connect();
    tailTimer = window.setInterval(refreshDeepTail, 4000);

    return () => {
      dead = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(pingTimer);
      window.clearInterval(tailTimer);
      try {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ method: 'unsubscribe', subscription: subBbo }));
          ws.send(JSON.stringify({ method: 'unsubscribe', subscription: subFull }));
          ws.send(JSON.stringify({ method: 'unsubscribe', subscription: subFast }));
        }
        ws?.close();
      } catch {}
    };
  }, [coin, stepSpec?.id]);

  return { liveBook, wsState, ticks, lastMsgAt };
}

// ───────────────────────── yardımcılar ─────────────────────────
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const sgnCls = (x, eps = 0) => (!fin(x) ? 'dim' : x > eps ? 'up' : x < -eps ? 'down' : 'flat');
const fmtBps = (x, d = 1) => (fin(x) ? `${x > 0 ? '+' : ''}${x.toFixed(d)}` : '—');
function fmtUsdS(x) {
  if (!fin(x)) return '—';
  const s = fmtCompact(Math.abs(x));
  return (x > 0 ? '+' : x < 0 ? '-' : '') + s;
}

const TOP_CHIPS = ['xyz100', 'nvda', 'sp500', 'gold', 'aapl', 'msft', 'tsla'];

// Kümülatif Derinlik Dağı & Kalın Duvar Radarı (SVG)
function DepthChart({ bids, asks, mid, maxBps, support, resistance, stepLabel }) {
  const W = 620;
  const H = 192;
  const padL = 42;
  const padR = 16;
  const padT = 20;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const cx = padL + plotW / 2;

  const span = Math.max(5, maxBps || 20);
  const maxCum = Math.max(
    1,
    bids.length ? bids[bids.length - 1].cum : 0,
    asks.length ? asks[asks.length - 1].cum : 0
  );

  const xBid = (bps) => cx - (Math.min(bps, span) / span) * (plotW / 2);
  const xAsk = (bps) => cx + (Math.min(bps, span) / span) * (plotW / 2);
  const yCum = (c) => padT + plotH - (c / maxCum) * plotH;

  // Step area paths
  const buildStep = (arr, xFn) => {
    if (!arr.length) return { line: '', area: '' };
    let line = `M${cx.toFixed(1)},${(padT + plotH).toFixed(1)}`;
    let prevY = padT + plotH;
    for (const l of arr) {
      const x = xFn(l.bps);
      const y = yCum(l.cum);
      line += ` L${x.toFixed(1)},${prevY.toFixed(1)} L${x.toFixed(1)},${y.toFixed(1)}`;
      prevY = y;
    }
    const lastX = xFn(arr[arr.length - 1].bps);
    const area = `${line} L${lastX.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
    return { line, area };
  };

  const bidPath = buildStep(bids, xBid);
  const askPath = buildStep(asks, xAsk);

  const ticks =
    span <= 15
      ? [3, 6, 10]
      : span <= 40
      ? [10, 20, 30]
      : span <= 120
      ? [10, 30, 60]
      : [Math.round(span * 0.25), Math.round(span * 0.5), Math.round(span * 0.75)];
  const pickWalls = (arr, xFn) => {
    const sorted = arr
      .filter((l) => l.isWall)
      .sort((a, b) => b.usd - a.usd);
    const chosen = [];
    for (const w of sorted) {
      const wx = xFn(w.bps);
      if (chosen.every((c) => Math.abs(xFn(c.bps) - wx) >= 38)) chosen.push(w);
      if (chosen.length >= 4) break;
    }
    return chosen;
  };
  const wallBids = pickWalls(bids, xBid);
  const wallAsks = pickWalls(asks, xAsk);

  return (
    <div className="ob-depth-wrap">
      <div className="ob-depth-head">
        <span>
          Kümülatif Derinlik & Duvar Haritası (±{span.toFixed(0)} bp{stepLabel ? ` · Adım ${stepLabel}` : ''})
        </span>
        <span className="dim">
          Mid <b style={{ color: 'var(--text)' }}>{fmtPx(mid)}</b> · Maks kümülatif <b>{fmtCompact(maxCum)}</b>
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="ob-depth-svg" preserveAspectRatio="none" role="img" aria-label="Emir defteri derinlik grafiği">
        {/* Yatay kılavuz */}
        {[0.25, 0.5, 0.75, 1].map((f) => {
          const y = padT + plotH * (1 - f);
          return (
            <g key={f}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="var(--border)" strokeDasharray="2 3" />
              <text x={padL - 5} y={y + 3} textAnchor="end" fill="var(--muted)" fontSize="9" fontFamily="var(--font-mono)">
                {fmtCompact(maxCum * f)}
              </text>
            </g>
          );
        })}

        {/* Kademe aralık çizgileri */}
        {ticks
          .filter((t) => t < span * 0.96)
          .map((t) => {
            const xl = xBid(t);
            const xr = xAsk(t);
            return (
              <g key={t}>
                <line x1={xl} x2={xl} y1={padT} y2={padT + plotH} stroke="var(--border)" strokeDasharray={t === 10 ? '4 3' : '2 4'} />
                <line x1={xr} x2={xr} y1={padT} y2={padT + plotH} stroke="var(--border)" strokeDasharray={t === 10 ? '4 3' : '2 4'} />
                <text x={xl} y={H - 7} textAnchor="middle" fill="var(--muted)" fontSize="9" fontFamily="var(--font-mono)">
                  -{t}bp
                </text>
                <text x={xr} y={H - 7} textAnchor="middle" fill="var(--muted)" fontSize="9" fontFamily="var(--font-mono)">
                  +{t}bp
                </text>
              </g>
            );
          })}

        {/* Hava boşluğu uyarısı */}
        {support?.vacuumNear ? (
          <rect
            x={xBid(Math.min(10, span))}
            y={padT}
            width={Math.max(4, cx - xBid(Math.min(10, span)))}
            height={plotH}
            fill="var(--warn)"
            fillOpacity="0.08"
          />
        ) : null}
        {resistance?.vacuumNear ? (
          <rect
            x={cx}
            y={padT}
            width={Math.max(4, xAsk(Math.min(10, span)) - cx)}
            height={plotH}
            fill="var(--warn)"
            fillOpacity="0.08"
          />
        ) : null}

        {/* Alış / Satış alanları */}
        {bidPath.area ? <path d={bidPath.area} fill="var(--up)" fillOpacity="0.18" /> : null}
        {bidPath.line ? <path d={bidPath.line} fill="none" stroke="var(--up)" strokeWidth="1.8" /> : null}
        {askPath.area ? <path d={askPath.area} fill="var(--down)" fillOpacity="0.18" /> : null}
        {askPath.line ? <path d={askPath.line} fill="none" stroke="var(--down)" strokeWidth="1.8" /> : null}

        {/* Kalın Duvar Pinleri */}
        {wallBids.map((w) => {
          const x = xBid(w.bps);
          const y = yCum(w.cum);
          return (
            <g key={`wb-${w.px}`}>
              <line x1={x} x2={x} y1={padT + 8} y2={padT + plotH} stroke="var(--up)" strokeOpacity="0.45" strokeDasharray="2 2" />
              <circle cx={x} cy={y} r="3.8" fill="var(--up)" stroke="var(--bg)" strokeWidth="1.2" />
              <text x={x} y={padT + 7} textAnchor="middle" fill="var(--up)" fontSize="8.5" fontWeight="700" fontFamily="var(--font-mono)">
                {fmtCompact(w.usd)}
              </text>
            </g>
          );
        })}
        {wallAsks.map((w) => {
          const x = xAsk(w.bps);
          const y = yCum(w.cum);
          return (
            <g key={`wa-${w.px}`}>
              <line x1={x} x2={x} y1={padT + 8} y2={padT + plotH} stroke="var(--down)" strokeOpacity="0.45" strokeDasharray="2 2" />
              <circle cx={x} cy={y} r="3.8" fill="var(--down)" stroke="var(--bg)" strokeWidth="1.2" />
              <text x={x} y={padT + 7} textAnchor="middle" fill="var(--down)" fontSize="8.5" fontWeight="700" fontFamily="var(--font-mono)">
                {fmtCompact(w.usd)}
              </text>
            </g>
          );
        })}

        {/* Orta çizgi (MID) */}
        <line x1={cx} x2={cx} y1={padT} y2={padT + plotH} stroke="var(--accent)" strokeWidth="1.2" />
        <text x={cx} y={H - 7} textAnchor="middle" fill="var(--accent)" fontSize="9" fontWeight="700" fontFamily="var(--font-mono)">
          MID
        </text>
      </svg>
    </div>
  );
}

// ───────────────────────── EKRAN: EMİR DEFTERİ & DUVAR RADARI ─────────────────────────
export default function OrderbookView({ q = '' }) {
  const { data, status } = useOrderbook();
  const [selectedId, setSelectedId] = useState('xyz100');
  const [stepId, setStepId] = useState(() => {
    try {
      return window.localStorage.getItem('gmt_ob_step') || 's5';
    } catch {
      return 's5';
    }
  });
  const [unit, setUnit] = useState(() => {
    try {
      return window.localStorage.getItem('gmt_ob_unit') || 'usd';
    } catch {
      return 'usd';
    }
  });
  const [showFusion, setShowFusion] = useState(true);
  const [nowClock, setNowClock] = useState(() => Date.now());

  useEffect(() => {
    try {
      window.localStorage.setItem('gmt_ob_step', stepId);
    } catch {}
  }, [stepId]);

  useEffect(() => {
    try {
      window.localStorage.setItem('gmt_ob_unit', unit);
    } catch {}
  }, [unit]);

  useEffect(() => {
    const id = window.setInterval(() => setNowClock(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  const list = useMemo(() => {
    if (!data?.markets) return [];
    const ql = q.trim().toLowerCase();
    return data.markets.filter((m) => !ql || `${m.ticker} ${m.name} ${m.coin}`.toLowerCase().includes(ql));
  }, [data, q]);

  const sel = useMemo(() => {
    if (!data?.markets?.length) return null;
    return data.markets.find((m) => m.id === selectedId) || list[0] || data.markets[0];
  }, [data, selectedId, list]);

  const stepOptions = useMemo(() => buildStepOptions(sel?.mid || sel?.px || 1000), [sel?.id, Math.floor(Math.log10(Math.max(1e-4, sel?.mid || sel?.px || 1000)))]);
  const activeStepSpec = useMemo(() => stepOptions.find((o) => o.id === stepId) || null, [stepOptions, stepId]);

  const { liveBook, wsState, ticks, lastMsgAt } = useDirectHlBook(
    stepId === 'merged' ? null : sel?.coin,
    stepId === 'merged' ? null : activeStepSpec,
    sel?.mid || sel?.px
  );

  if (!data || !sel) {
    return (
      <p className="loading">
        {status === 'error'
          ? 'Emir defteri sunucusuna ulaşılamadı.'
          : 'Canlı çift kademeli emir defteri (XYZ100, NVDA, Major Hisseler) bağlanıyor...'}
      </p>
    );
  }

  const mergeSide = (rArr, wArr, rawSpan) => {
    if (!rArr?.length) return wArr || [];
    if (!wArr?.length) return rArr;
    const out = rArr.slice();
    let cum = out[out.length - 1]?.cum || 0;
    for (const l of wArr) {
      if (l.bps <= (rawSpan || 0) + 0.4) continue;
      cum += l.usd;
      out.push({ ...l, cum: Math.round(cum) });
    }
    return out;
  };

  const usingDirect = stepId !== 'merged' && liveBook != null;
  const activeBids = usingDirect
    ? liveBook.bids
    : stepId === 'merged'
    ? mergeSide(sel.raw?.bids, sel.wide?.bids, sel.raw?.bidSpanBps)
    : stepId === 's4'
    ? sel.wide?.bids || sel.raw?.bids || []
    : sel.raw?.bids || [];
  const activeAsks = usingDirect
    ? liveBook.asks
    : stepId === 'merged'
    ? mergeSide(sel.raw?.asks, sel.wide?.asks, sel.raw?.askSpanBps)
    : stepId === 's4'
    ? sel.wide?.asks || sel.raw?.asks || []
    : sel.raw?.asks || [];
  const activeMid = usingDirect && fin(liveBook.mid) ? liveBook.mid : sel.mid;
  const activeSpreadBps = usingDirect && fin(liveBook.spreadBps) ? liveBook.spreadBps : sel.spreadBps;
  const activeMaxBps = usingDirect
    ? liveBook.spanBps || 10
    : stepId === 'merged'
    ? sel.maxBps
    : stepId === 's4'
    ? sel.wide?.spanBps || sel.maxBps
    : sel.raw?.spanBps || 10;
  const activeStepLabel =
    stepId === 'merged'
      ? 'Birleşik'
      : liveBook?.actualStep
      ? fmtStepLabel(liveBook.actualStep)
      : activeStepSpec?.label || '—';

  const maxBidUsd = Math.max(1, ...activeBids.map((l) => l.usd));
  const maxAskUsd = Math.max(1, ...activeAsks.map((l) => l.usd));
  const lastAgeSec = lastMsgAt ? Math.max(0, (nowClock - lastMsgAt) / 1000) : null;

  return (
    <div className="radar ob-screen">
      {/* Üst Kontrol Şeridi */}
      <div className="ob-bar">
        <span
          className={`status ${
            stepId !== 'merged' ? (wsState === 'live' ? 'live' : 'polling') : status === 'live' ? 'live' : 'polling'
          }`}
          title={
            stepId !== 'merged'
              ? `Tarayıcı doğrudan Hyperliquid WS (${sel.coin}) 20 kademe + 500ms canlı akış · Toplam ${ticks} güncelleme`
              : 'Sunucu çift çözünürlüklü birleşik defter yayını'
          }
        >
          {stepId !== 'merged'
            ? wsState === 'live'
              ? `DİREKT WS${lastAgeSec != null ? ` · ${lastAgeSec < 10 ? lastAgeSec.toFixed(1) : Math.round(lastAgeSec)}s · #${ticks}` : ' CANLI'}`
              : 'WS BAĞLANIYOR'
            : status === 'live'
            ? 'DEFTER CANLI (WS)'
            : status.toUpperCase()}
        </span>
        <span className="sep">·</span>

        <div className="evo-core-btns" role="group" aria-label="Hızlı ürün seç">
          {TOP_CHIPS.map((id) => {
            const m = data.markets.find((x) => x.id === id);
            if (!m) return null;
            return (
              <button
                key={id}
                type="button"
                className={`rd-focuschip ${sel.id === id ? 'active' : ''}`}
                onClick={() => setSelectedId(id)}
              >
                <MarketLogo id={m.id} ticker={m.ticker} coin={m.coin} size={14} />
                <b>{m.ticker}</b>
                <span className={sgnCls(m.bookScore, 10)}>{m.bookScore > 0 ? `+${m.bookScore}` : m.bookScore}</span>
              </button>
            );
          })}
        </div>

        <span className="rd-spacer" />

        <div className="rd-fbtns" role="group" aria-label="Kademe aralığı seç">
          <span className="dim" style={{ fontSize: 10, padding: '0 4px', alignSelf: 'center' }}>
            Kademe:
          </span>
          {stepOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`rd-fbtn ${stepId === opt.id ? 'active' : ''}`}
              onClick={() => setStepId(opt.id)}
              title={`${sel.ticker} için ${opt.label} fiyat adımlı 20 kademeli canlı Hyperliquid emir defteri`}
            >
              {opt.label}
            </button>
          ))}
          <button
            type="button"
            className={`rd-fbtn ${stepId === 'merged' ? 'active' : ''}`}
            onClick={() => setStepId('merged')}
            title="Ham + Geniş kademeleri tek derinlikte birleştir"
          >
            Birleşik
          </button>
        </div>

        <div className="rd-fbtns" role="group" aria-label="Miktar birimi">
          <button type="button" className={`rd-fbtn ${unit === 'usd' ? 'active' : ''}`} onClick={() => setUnit('usd')}>
            $ USD
          </button>
          <button type="button" className={`rd-fbtn ${unit === 'sz' ? 'active' : ''}`} onClick={() => setUnit('sz')}>
            {sel.ticker}
          </button>
        </div>

        <button
          type="button"
          className={`textbtn ${showFusion ? 'on' : ''}`}
          onClick={() => setShowFusion((v) => !v)}
          title="Defter öngörüsünü Funding, OI ve CVD ile birleştir"
        >
          Fund+OI: {showFusion ? 'Açık' : 'Kapalı'}
        </button>
      </div>

      {/* 3 Sütunlu Tek Ekran Çalışma Alanı */}
      <div className="ob-main">
        {/* SOL SÜTUN: Major Defter Tarayıcısı (XYZ100, NVDA, SP500, GOLD, Major Tech) */}
        <aside className="ob-scanner">
          <div className="ob-pane-head">
            <span>MAJOR DEFTER ({list.length})</span>
            <span className="dim">
              {new Date(nowClock).toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul', hour12: false })} TRT
            </span>
          </div>
          <div className="ob-scan-list">
            {list.map((m) => {
              const nearB = m.support.nearWall;
              const nearA = m.resistance.nearWall;
              const topW =
                nearB && nearA
                  ? nearB.usd >= nearA.usd
                    ? { side: 'B', ...nearB }
                    : { side: 'A', ...nearA }
                  : nearB
                  ? { side: 'B', ...nearB }
                  : nearA
                  ? { side: 'A', ...nearA }
                  : m.walls?.[0]
                  ? { side: m.walls[0].side === 'bid' ? 'B' : 'A', ...m.walls[0] }
                  : null;
              const bidPct = Math.round(((m.bookScore + 100) / 200) * 100);
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`ob-scan-row ${sel.id === m.id ? 'active' : ''} ${m.id === 'xyz100' || m.id === 'nvda' ? 'hot-asset' : ''}`}
                  onClick={() => setSelectedId(m.id)}
                >
                  <div className="ob-scan-top">
                    <span className="tk-cell">
                      <MarketLogo id={m.id} ticker={m.ticker} coin={m.coin} size={15} />
                      <b className="rd-tk">{m.ticker}</b>
                      {m.id === 'xyz100' || m.id === 'nvda' ? <span className="ob-star">★</span> : null}
                    </span>
                    <span style={{ fontWeight: 700 }}>{fmtPx(m.id === sel.id && usingDirect ? activeMid : m.px)}</span>
                    <span className={`ob-score ${sgnCls(m.bookScore, 10)}`}>
                      {m.bookScore > 0 ? `+${m.bookScore}` : m.bookScore}
                    </span>
                  </div>
                  <div className="ob-mini-tug">
                    <div className="ob-tug-b" style={{ width: `${bidPct}%` }} />
                    <div className="ob-tug-a" style={{ width: `${100 - bidPct}%` }} />
                  </div>
                  <div className="ob-scan-bot">
                    <span>
                      Destek <b className={m.support.fragilityTone}>{m.support.fragility}</b> · Direnç{' '}
                      <b className={m.resistance.fragilityTone}>{m.resistance.fragility}</b>
                    </span>
                    {topW ? (
                      <span className={topW.side === 'B' ? 'up' : 'down'}>
                        {topW.side === 'B' ? 'Alış' : 'Satış'} {topW.side === 'B' ? '-' : '+'}
                        {topW.bps}bp {fmtCompact(topW.usd)}
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* ORTA SÜTUN: Kümülatif Derinlik Haritası + Çift Taraflı Canlı Kademe Tablosu */}
        <section className="ob-center">
          <DepthChart
            bids={activeBids}
            asks={activeAsks}
            mid={activeMid}
            maxBps={activeMaxBps}
            support={sel.support}
            resistance={sel.resistance}
            stepLabel={activeStepLabel}
          />

          <div className="ob-ladders">
            {/* Alış (Destek) Kademeleri */}
            <div className="ob-ladder-col">
              <div className="ob-lad-head up">
                <span>
                  ALIŞ KADEMELERİ · ADIM {activeStepLabel} ({activeBids.length})
                </span>
                <span>
                  Toplam{' '}
                  {unit === 'sz'
                    ? `${fmtSz(activeBids[activeBids.length - 1]?.cumSz ?? activeBids.reduce((s, l) => s + (l.sz || 0), 0))} ${sel.ticker}`
                    : fmtCompact(activeBids[activeBids.length - 1]?.cum || 0)}
                </span>
              </div>
              <div className="ob-lad-scroll">
                <table className="ob-lad-table">
                  <thead>
                    <tr>
                      <th>Mesafe</th>
                      <th>Fiyat</th>
                      <th>{unit === 'sz' ? `Miktar (${sel.ticker})` : 'Emir $'}</th>
                      <th>Kümülatif</th>
                      <th style={{ textAlign: 'left' }}>Durum</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeBids.slice(0, 22).map((l, idx) => (
                      <tr
                        key={`b-${l.px}-${idx}`}
                        className={`${l.isWall ? 'ob-wall-row up' : ''} ${l.flash ? `ob-row-flash-${l.flash}` : ''}`}
                      >
                        <td className="num dim">-{l.bps.toFixed(1)}bp</td>
                        <td className="num up" style={{ fontWeight: l.isWall ? 800 : 600 }}>
                          {fmtPx(l.px)}
                        </td>
                        <td className="num ob-barcell">
                          <span className="ob-bgbar up" style={{ width: `${Math.min(100, (l.usd / maxBidUsd) * 100)}%` }} />
                          <span>{unit === 'sz' ? fmtSz(l.sz) : fmtCompact(l.usd)}</span>
                        </td>
                        <td className="num dim">{unit === 'sz' ? fmtSz(l.cumSz ?? l.sz) : fmtCompact(l.cum)}</td>
                        <td style={{ textAlign: 'left' }}>
                          {l.isWall ? (
                            <span className={`rd-pill ${l.persistent ? 'up' : 'up2'}`} title={`Medyanın ${l.mult}× katı · ${l.ageSec} sn`}>
                              {l.persistent ? 'SAĞLAM DUVAR' : 'KALIN'} {l.ageSec > 0 ? `${l.ageSec}s` : ''}
                            </span>
                          ) : (
                            <span className="dim" style={{ fontSize: 9.5 }}>
                              {l.zone}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Satış (Direnç) Kademeleri */}
            <div className="ob-ladder-col">
              <div className="ob-lad-head down">
                <span>
                  SATIŞ KADEMELERİ · ADIM {activeStepLabel} ({activeAsks.length})
                </span>
                <span>
                  Toplam{' '}
                  {unit === 'sz'
                    ? `${fmtSz(activeAsks[activeAsks.length - 1]?.cumSz ?? activeAsks.reduce((s, l) => s + (l.sz || 0), 0))} ${sel.ticker}`
                    : fmtCompact(activeAsks[activeAsks.length - 1]?.cum || 0)}
                </span>
              </div>
              <div className="ob-lad-scroll">
                <table className="ob-lad-table">
                  <thead>
                    <tr>
                      <th>Mesafe</th>
                      <th>Fiyat</th>
                      <th>{unit === 'sz' ? `Miktar (${sel.ticker})` : 'Emir $'}</th>
                      <th>Kümülatif</th>
                      <th style={{ textAlign: 'left' }}>Durum</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeAsks.slice(0, 22).map((l, idx) => (
                      <tr
                        key={`a-${l.px}-${idx}`}
                        className={`${l.isWall ? 'ob-wall-row down' : ''} ${l.flash ? `ob-row-flash-${l.flash}` : ''}`}
                      >
                        <td className="num dim">+{l.bps.toFixed(1)}bp</td>
                        <td className="num down" style={{ fontWeight: l.isWall ? 800 : 600 }}>
                          {fmtPx(l.px)}
                        </td>
                        <td className="num ob-barcell">
                          <span className="ob-bgbar down" style={{ width: `${Math.min(100, (l.usd / maxAskUsd) * 100)}%` }} />
                          <span>{unit === 'sz' ? fmtSz(l.sz) : fmtCompact(l.usd)}</span>
                        </td>
                        <td className="num dim">{unit === 'sz' ? fmtSz(l.cumSz ?? l.sz) : fmtCompact(l.cum)}</td>
                        <td style={{ textAlign: 'left' }}>
                          {l.isWall ? (
                            <span className={`rd-pill ${l.persistent ? 'down' : 'down2'}`} title={`Medyanın ${l.mult}× katı · ${l.ageSec} sn`}>
                              {l.persistent ? 'SAĞLAM DUVAR' : 'KALIN'} {l.ageSec > 0 ? `${l.ageSec}s` : ''}
                            </span>
                          ) : (
                            <span className="dim" style={{ fontSize: 9.5 }}>
                              {l.zone}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>

        {/* SAĞ SÜTUN: Defter Öngörüsü · Funding/OI Sentezi · 3 Kademe Bandı · Destek/Direnç Kırılganlık */}
        <aside className="ob-insights">
          {/* 1. Saf Emir Defteri Öngörüsü */}
          <div className={`evo-card evo-verdict-card ${sel.verdict.tone}`}>
            <div className="ob-ins-head">
              <div className="tk-cell">
                <MarketLogo id={sel.id} ticker={sel.ticker} coin={sel.coin} size={22} />
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <b style={{ fontSize: 14, color: 'var(--ticker)' }}>{sel.ticker}</b>
                    <span style={{ fontWeight: 700 }}>{fmtPx(usingDirect ? activeMid : sel.px)}</span>
                    <span className="dim">Spread {activeSpreadBps}bp</span>
                  </div>
                  <div className="dim" style={{ fontSize: 10 }}>
                    {sel.name} · Mikrokayma <b className={sgnCls(sel.microBps, 0.1)}>{fmtBps(sel.microBps, 2)} bp</b> · Skor{' '}
                    <b className={sgnCls(sel.bookScore, 10)}>{sel.bookScore > 0 ? `+${sel.bookScore}` : sel.bookScore}</b>
                  </div>
                </div>
              </div>
            </div>

            <div className={`evo-big-verdict ${sel.verdict.tone}`}>{sel.verdict.label}</div>
            <p className="evo-reason">{sel.verdict.summary}</p>
          </div>

          {/* 2. Funding + OI + CVD Sentezi (opsiyonel toggle) */}
          {showFusion ? (
            <div className={`evo-card evo-verdict-card ${sel.fusion.tone}`}>
              <div className="evo-card-t">
                <span>Defter + Funding / OI Sentezi</span>
                <span className="dim">Rejim: {sel.fusion.reg15}</span>
              </div>
              <div className={`ob-fusion-title ${sel.fusion.tone}`}>{sel.fusion.label}</div>
              <p className="evo-reason">{sel.fusion.summary}</p>
              <div className="ob-fstats">
                <span>
                  Fund <b>{fmtPct(sel.fusion.fundApr, 1)}</b>
                </span>
                <span>
                  Prim <b className={sgnCls(sel.fusion.primBps)}>{fmtBps(sel.fusion.primBps)}bp</b>
                </span>
                <span>
                  OI 15dk <b className={sgnCls(sel.fusion.oi15)}>{fmtPct(sel.fusion.oi15, 2)}</b>
                </span>
                <span>
                  CVD <b className={sgnCls(sel.fusion.cvd15)}>{fmtUsdS(sel.fusion.cvd15)}</b>
                </span>
              </div>
            </div>
          ) : null}

          {/* 3. 3 Kademe Aralığı Denge Matrisi (Yakın / Orta / Uzak) */}
          <div className="evo-card">
            <div className="evo-card-t">
              <span>Kademe Aralığı Dağılımı (Yakın · Orta · Uzak)</span>
              <span className="dim">Kapsam ±{sel.maxBps}bp</span>
            </div>
            <div className="ob-bands">
              {sel.bands.map((b) => {
                const tot = b.bidUsd + b.askUsd;
                const bidPct = tot > 0 ? Math.round((b.bidUsd / tot) * 100) : 50;
                return (
                  <div key={b.id} className={`ob-band ${!b.covered ? 'dim' : ''}`}>
                    <div className="ob-band-h">
                      <b>{b.label}</b>
                      <span className={sgnCls(b.imb, 8)}>{tot > 0 ? `${b.imb > 0 ? '+' : ''}${b.imb}%` : 'veri dışı'}</span>
                    </div>
                    <div className="ob-band-bar">
                      <div className="ob-tug-b" style={{ width: `${bidPct}%` }} />
                      <div className="ob-tug-a" style={{ width: `${100 - bidPct}%` }} />
                    </div>
                    <div className="ob-band-nums">
                      <span className="up">Alış {fmtCompact(b.bidUsd)}</span>
                      <span className="down">Satış {fmtCompact(b.askUsd)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 4. Destek & Direnç Kuvvet / Kırılganlık */}
          <div className="ob-sr-grid">
            <div className="evo-card">
              <div className="evo-card-t">
                <span className="up">DESTEK KUVVETİ</span>
                <span className={`rd-pill ${sel.support.fragilityTone}`}>{sel.support.fragility}</span>
              </div>
              <div className="ob-sr-score up">
                {sel.support.strength}
                <small className="dim">/100</small>
              </div>
              <div className="ob-sr-meta">
                <span>Yakın pay: %{sel.support.nearSharePct}</span>
                <span>Tek duvar: %{sel.support.concentrationPct}</span>
              </div>
              {sel.support.vacuumNear ? <span className="rd-pill warn">⚠ Yakın destek boşluğu</span> : null}
              {sel.support.singleWallFragile ? <span className="rd-pill down2">⚠ Tek emre bağımlı</span> : null}
              {sel.support.topWall ? (
                <div className="ob-topwall up">
                  Ana duvar: <b>{fmtPx(sel.support.topWall.px)}</b> (-{sel.support.topWall.bps}bp · {fmtCompact(sel.support.topWall.usd)})
                </div>
              ) : null}
            </div>

            <div className="evo-card">
              <div className="evo-card-t">
                <span className="down">DİRENÇ KUVVETİ</span>
                <span className={`rd-pill ${sel.resistance.fragilityTone}`}>{sel.resistance.fragility}</span>
              </div>
              <div className="ob-sr-score down">
                {sel.resistance.strength}
                <small className="dim">/100</small>
              </div>
              <div className="ob-sr-meta">
                <span>Yakın pay: %{sel.resistance.nearSharePct}</span>
                <span>Tek duvar: %{sel.resistance.concentrationPct}</span>
              </div>
              {sel.resistance.vacuumNear ? <span className="rd-pill warn">⚠ Yakın direnç boşluğu</span> : null}
              {sel.resistance.singleWallFragile ? <span className="rd-pill down2">⚠ Tek emre bağımlı</span> : null}
              {sel.resistance.topWall ? (
                <div className="ob-topwall down">
                  Ana duvar: <b>{fmtPx(sel.resistance.topWall.px)}</b> (+{sel.resistance.topWall.bps}bp · {fmtCompact(sel.resistance.topWall.usd)})
                </div>
              ) : null}
            </div>
          </div>

          {/* 5. En Önemli Kalın Emir Duvarları */}
          <div className="evo-card">
            <div className="evo-card-t">
              <span>En Kalın Emir Duvarları (Yakın & Uzak)</span>
              <span className="dim">Medyan ≥2.3×</span>
            </div>
            <div className="ob-walls-list">
              {sel.walls.length === 0 ? (
                <span className="dim" style={{ fontSize: 10.5 }}>
                  Belirgin tekil duvar yok — likidite dengeli dağılmış.
                </span>
              ) : (
                sel.walls.slice(0, 6).map((w, i) => (
                  <div key={`wl-${w.side}-${w.px}-${i}`} className="ob-wall-item">
                    <span className={`rd-pill ${w.side === 'bid' ? 'up' : 'down'}`}>
                      {w.side === 'bid' ? 'DESTEK' : 'DİRENÇ'}
                    </span>
                    <span className="dim">{w.zone}</span>
                    <b>{fmtPx(w.px)}</b>
                    <span className={w.side === 'bid' ? 'up' : 'down'}>
                      {w.side === 'bid' ? '-' : '+'}
                      {w.bps}bp
                    </span>
                    <b>{fmtCompact(w.usd)}</b>
                    <span className="dim">{w.persistent ? `${w.ageSec}s ✓` : `${w.mult}×`}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
