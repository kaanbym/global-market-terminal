import { useEffect, useState } from 'react';
import { fmtPx, fmtPct, fmtCompact } from './format.js';
import MarketLogo from './MarketLogo.jsx';

// ───────────────────────── paylaşılan canlı XYZ100 veri deposu ─────────────────────────
let xyzState = { data: null, status: 'connecting' };
const xyzSubs = new Set();
let xyzStarted = false;

function notifyXyz() {
  for (const fn of xyzSubs) fn();
}

function ensureXyzStarted() {
  if (xyzStarted || typeof window === 'undefined') return;
  xyzStarted = true;
  let es = null;
  let lastPushAt = 0;

  const fetchOnce = async () => {
    try {
      const r = await fetch('/api/xyz100', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      if (j && !j.loading) {
        xyzState = { data: j, status: Date.now() - lastPushAt < 3500 ? 'live' : 'polling' };
        notifyXyz();
      }
    } catch {
      if (!xyzState.data) {
        xyzState = { ...xyzState, status: 'error' };
        notifyXyz();
      }
    }
  };

  const openStream = () => {
    if (typeof EventSource === 'undefined' || es) return;
    try {
      const stream = new EventSource('/api/xyz100/stream');
      es = stream;
      stream.onmessage = (e) => {
        try {
          const j = JSON.parse(e.data);
          if (j && !j.loading) {
            lastPushAt = Date.now();
            xyzState = { data: j, status: 'live' };
            notifyXyz();
          }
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

function useXyz100() {
  const [, setTick] = useState(0);
  useEffect(() => {
    ensureXyzStarted();
    const fn = () => setTick((t) => t + 1);
    xyzSubs.add(fn);
    return () => xyzSubs.delete(fn);
  }, []);
  return xyzState;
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
function fmtHHMM(t) {
  if (!t) return '';
  return new Date(t).toLocaleTimeString('tr-TR', {
    timeZone: 'Europe/Istanbul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

const TF_LIST = [
  { id: 'm1', label: '1dk' },
  { id: 'm5', label: '5dk' },
  { id: 'm15', label: '15dk' },
  { id: 'm30', label: '30dk' },
  { id: 'm60', label: '60dk' },
  { id: 'm120', label: '120dk' },
  { id: 'm240', label: '240dk' },
  { id: 'd1', label: '1G' },
];

function fmtBarTime(ts, tf) {
  if (!ts) return '';
  const d = new Date(ts);
  if (tf === 'd1') {
    return d.toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit' });
  }
  if (tf === 'm120' || tf === 'm240') {
    const dt = d.toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit' });
    const tm = d.toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit', hour12: false });
    return `${dt} ${tm}`;
  }
  return fmtHHMM(ts);
}

// ───────────────────────── Canlı 1dk – 1G Mum Grafiği + Çoklu TF Duvarları (SVG) ─────────────────────────
function CandleChart({ series, tf, vwap, currentPx, nearSup, nearRes, tfWall, showWalls }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const bars = series?.bars || [];
  const W = 640;
  const H = 250;
  const padL = 8;
  const padR = 58;
  const padT = 14;
  const padB = 22;
  const volH = 38;
  const plotW = W - padL - padR;
  const priceH = H - padT - padB - volH - 6;

  if (bars.length < 3) {
    return (
      <div className="xyz-chart-empty dim">
        {TF_LIST.find((x) => x.id === tf)?.label || tf} mum geçmişi yükleniyor...
      </div>
    );
  }

  const isHigherTf = tf !== 'm1' && tf !== 'm5';
  const activeBookRes = isHigherTf && tfWall?.bookRes ? tfWall.bookRes : nearRes;
  const activeBookSup = isHigherTf && tfWall?.bookSup ? tfWall.bookSup : nearSup;
  const structRes = isHigherTf ? tfWall?.structRes : null;
  const structSup = isHigherTf ? tfWall?.structSup : null;
  const pocPx = isHigherTf ? tfWall?.poc?.px : null;
  const tfLabel = tfWall?.label || TF_LIST.find((x) => x.id === tf)?.label || '';

  let minP = Math.min(...bars.map((b) => b.l));
  let maxP = Math.max(...bars.map((b) => b.h));
  const maxRel = tf === 'd1' ? 0.12 : tf === 'm240' || tf === 'm120' ? 0.05 : tf === 'm60' || tf === 'm30' ? 0.025 : 0.01;
  if (!isHigherTf && fin(vwap) && Math.abs((vwap - currentPx) / currentPx) < maxRel) {
    minP = Math.min(minP, vwap);
    maxP = Math.max(maxP, vwap);
  }
  if (showWalls) {
    if (fin(activeBookSup?.px) && Math.abs((activeBookSup.px - currentPx) / currentPx) < maxRel) minP = Math.min(minP, activeBookSup.px);
    if (fin(activeBookRes?.px) && Math.abs((activeBookRes.px - currentPx) / currentPx) < maxRel) maxP = Math.max(maxP, activeBookRes.px);
    if (fin(structSup?.px) && Math.abs((structSup.px - currentPx) / currentPx) < maxRel) minP = Math.min(minP, structSup.px);
    if (fin(structRes?.px) && Math.abs((structRes.px - currentPx) / currentPx) < maxRel) maxP = Math.max(maxP, structRes.px);
  }
  const padSpan = (maxP - minP || currentPx * 0.001) * 0.09;
  minP -= padSpan;
  maxP += padSpan;
  const spanP = maxP - minP || 1;
  const maxV = Math.max(1, ...bars.map((b) => b.v || 0));

  const stepX = plotW / bars.length;
  const candleW = Math.max(2.5, Math.min(8, stepX * 0.66));
  const xAt = (i) => padL + (i + 0.5) * stepX;
  const yAt = (p) => padT + ((maxP - p) / spanP) * priceH;
  const yVol = (v) => padT + priceH + 6 + volH - (v / maxV) * volH;

  const linePath = (key) =>
    bars
      .map((b, i) => (fin(b[key]) ? `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(b[key]).toFixed(1)}` : ''))
      .filter(Boolean)
      .join(' ');

  const e9Path = linePath('e9');
  const e21Path = linePath('e21');
  const hb = hoverIdx != null && bars[hoverIdx] ? bars[hoverIdx] : bars[bars.length - 1];

  const yTicks = [0, 0.33, 0.66, 1].map((f) => maxP - f * spanP);
  const xTicks = [0, Math.floor(bars.length * 0.25), Math.floor(bars.length * 0.5), Math.floor(bars.length * 0.75), bars.length - 1];

  // Yatay çizgiler (mumların arkasında) + çakışmayan etiket pill'leri (mumların önünde)
  const overlayLines = [];
  const leftLabels = [];
  const rightLabels = [];
  const inRange = (p) => fin(p) && p >= minP && p <= maxP;

  if (!isHigherTf && inRange(vwap)) {
    const y = yAt(vwap);
    overlayLines.push({ key: 'vwap', y, stroke: 'var(--accent)', w: 1.2, dash: '5 3', op: 0.9 });
    leftLabels.push({ key: 'vwap', y: y + 9, text: `VWAP ${fmtPx(vwap)}`, fill: 'var(--accent)' });
  }
  if (showWalls && isHigherTf && inRange(pocPx)) {
    const y = yAt(pocPx);
    overlayLines.push({ key: 'poc', y, stroke: 'var(--accent)', w: 1.1, dash: '4 3', op: 0.9 });
    leftLabels.push({ key: 'poc', y: y - 3, text: `${tfLabel.toUpperCase()} POC ${fmtPx(pocPx)}`, fill: 'var(--accent)' });
  }
  if (showWalls && inRange(structRes?.px) && (!activeBookRes || Math.abs(structRes.px - activeBookRes.px) > spanP * 0.04)) {
    const y = yAt(structRes.px);
    overlayLines.push({ key: 'sres', y, stroke: 'var(--down)', w: 1, dash: '6 3', op: 0.55 });
    leftLabels.push({ key: 'sres', y: y + 9, text: `${tfLabel.toUpperCase()} YAPI DİRENÇ ${fmtPx(structRes.px)}`, fill: 'var(--down)' });
  }
  if (showWalls && inRange(structSup?.px) && (!activeBookSup || Math.abs(structSup.px - activeBookSup.px) > spanP * 0.04)) {
    const y = yAt(structSup.px);
    overlayLines.push({ key: 'ssup', y, stroke: 'var(--up)', w: 1, dash: '6 3', op: 0.55 });
    leftLabels.push({ key: 'ssup', y: y - 3, text: `${tfLabel.toUpperCase()} YAPI DESTEK ${fmtPx(structSup.px)}`, fill: 'var(--up)' });
  }
  if (showWalls && inRange(activeBookRes?.px)) {
    const y = yAt(activeBookRes.px);
    overlayLines.push({ key: 'bres', y, stroke: 'var(--down)', w: 1.15, dash: '3 2', op: 0.95 });
    rightLabels.push({ key: 'bres', y: y - 3, text: `DİRENÇ DUVARI ${fmtPx(activeBookRes.px)} (${fmtCompact(activeBookRes.usd)})`, fill: 'var(--down)' });
  }
  if (showWalls && inRange(activeBookSup?.px)) {
    const y = yAt(activeBookSup.px);
    overlayLines.push({ key: 'bsup', y, stroke: 'var(--up)', w: 1.15, dash: '3 2', op: 0.95 });
    rightLabels.push({ key: 'bsup', y: y + 9, text: `DESTEK DUVARI ${fmtPx(activeBookSup.px)} (${fmtCompact(activeBookSup.usd)})`, fill: 'var(--up)' });
  }

  const deoverlap = (items) => {
    const minY = padT + 10;
    const maxY = padT + priceH - 3;
    const gap = 13;
    const sorted = [...items].sort((a, b) => a.y - b.y).map((it) => ({ ...it, y: Math.max(minY, Math.min(maxY, it.y)) }));
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].y - sorted[i - 1].y < gap) sorted[i].y = sorted[i - 1].y + gap;
    }
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (sorted[i].y > maxY) sorted[i].y = maxY;
      if (i > 0 && sorted[i].y - sorted[i - 1].y < gap) sorted[i - 1].y = Math.max(minY, sorted[i].y - gap);
    }
    return sorted;
  };
  const placedLeft = deoverlap(leftLabels);
  const placedRight = deoverlap(rightLabels);

  return (
    <div className="xyz-chart-box">
      <div className="xyz-chart-ohlc">
        <span className="dim">{fmtBarTime(hb.t, tf)}</span>
        <span>
          A <b>{fmtPx(hb.o)}</b>
        </span>
        <span>
          Y <b className="up">{fmtPx(hb.h)}</b>
        </span>
        <span>
          D <b className="down">{fmtPx(hb.l)}</b>
        </span>
        <span>
          K <b className={hb.c >= hb.o ? 'up' : 'down'}>{fmtPx(hb.c)}</b>
        </span>
        <span className="dim">Hacim {fmtCompact(hb.v)}</span>
        <span style={{ color: 'var(--warn)' }}>EMA9 {fmtPx(series.ema9)}</span>
        <span style={{ color: 'var(--blue)' }}>EMA21 {fmtPx(series.ema21)}</span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="xyz-chart-svg"
        preserveAspectRatio="none"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * W - padL;
          const idx = Math.max(0, Math.min(bars.length - 1, Math.floor(relX / stepX)));
          setHoverIdx(idx);
        }}
      >
        {/* Fiyat ızgarası */}
        {yTicks.map((p, k) => {
          const y = yAt(p);
          return (
            <g key={k}>
              <line x1={padL} x2={padL + plotW} y1={y} y2={y} stroke="var(--border)" strokeDasharray="2 3" />
              <text x={W - 4} y={y + 3} textAnchor="end" fill="var(--muted)" fontSize="9" fontFamily="var(--font-mono)">
                {fmtPx(p)}
              </text>
            </g>
          );
        })}

        {/* Duvar, Yapı ve POC yatay çizgileri */}
        {overlayLines.map((ln) => (
          <line
            key={ln.key}
            x1={padL}
            x2={padL + plotW}
            y1={ln.y}
            y2={ln.y}
            stroke={ln.stroke}
            strokeOpacity={ln.op}
            strokeWidth={ln.w}
            strokeDasharray={ln.dash}
          />
        ))}

        {/* Hacim çubukları */}
        <line x1={padL} x2={padL + plotW} y1={padT + priceH + 3} y2={padT + priceH + 3} stroke="var(--border)" />
        {bars.map((b, i) => {
          const x = xAt(i);
          const up = b.c >= b.o;
          const vy = yVol(b.v || 0);
          const vh = Math.max(1, padT + priceH + 6 + volH - vy);
          return (
            <rect
              key={`v-${b.t}`}
              x={x - candleW / 2}
              y={vy}
              width={candleW}
              height={vh}
              fill={up ? 'var(--up)' : 'var(--down)'}
              fillOpacity={hoverIdx === i ? 0.6 : 0.25}
            />
          );
        })}

        {/* Mumlar (Fitil + Gövde) */}
        {bars.map((b, i) => {
          const x = xAt(i);
          const up = b.c >= b.o;
          const col = up ? 'var(--up)' : 'var(--down)';
          const yH = yAt(b.h);
          const yL = yAt(b.l);
          const yO = yAt(b.o);
          const yC = yAt(b.c);
          const top = Math.min(yO, yC);
          const bh = Math.max(1.5, Math.abs(yC - yO));
          return (
            <g key={`c-${b.t}`}>
              <line x1={x} x2={x} y1={yH} y2={yL} stroke={col} strokeWidth={hoverIdx === i ? 1.8 : 1.1} />
              <rect x={x - candleW / 2} y={top} width={candleW} height={bh} fill={col} stroke={hoverIdx === i ? 'var(--text)' : 'none'} strokeWidth="0.8" />
            </g>
          );
        })}

        {/* EMA9 & EMA21 */}
        {e21Path ? <path d={e21Path} fill="none" stroke="var(--blue)" strokeWidth="1.25" strokeOpacity="0.85" /> : null}
        {e9Path ? <path d={e9Path} fill="none" stroke="var(--warn)" strokeWidth="1.35" strokeOpacity="0.92" /> : null}

        {/* Çakışmayan Duvar / POC Etiketleri (mumların üzerinde, koyu zeminli) */}
        {placedLeft.map((lb) => {
          const w = lb.text.length * 5.05 + 8;
          return (
            <g key={`ll-${lb.key}`}>
              <rect x={padL + 3} y={lb.y - 8.5} width={w} height={11} rx="2" fill="var(--bg)" fillOpacity="0.86" />
              <text x={padL + 7} y={lb.y} fill={lb.fill} fontSize="8" fontWeight="700" fontFamily="var(--font-mono)">
                {lb.text}
              </text>
            </g>
          );
        })}
        {placedRight.map((lb) => {
          const w = lb.text.length * 5.05 + 8;
          return (
            <g key={`rl-${lb.key}`}>
              <rect x={padL + plotW - w - 2} y={lb.y - 8.5} width={w} height={11} rx="2" fill="var(--bg)" fillOpacity="0.86" />
              <text x={padL + plotW - 6} y={lb.y} textAnchor="end" fill={lb.fill} fontSize="8" fontWeight="700" fontFamily="var(--font-mono)">
                {lb.text}
              </text>
            </g>
          );
        })}

        {/* Anlık fiyat çizgisi */}
        {fin(currentPx) && currentPx >= minP && currentPx <= maxP ? (
          <g>
            <line x1={padL} x2={padL + plotW} y1={yAt(currentPx)} y2={yAt(currentPx)} stroke="var(--text)" strokeOpacity="0.4" strokeDasharray="2 2" />
            <rect x={padL + plotW + 2} y={yAt(currentPx) - 7} width={54} height={14} rx="2" fill="var(--accent)" />
            <text x={padL + plotW + 29} y={yAt(currentPx) + 3} textAnchor="middle" fill="var(--accent-fg)" fontSize="9" fontWeight="800" fontFamily="var(--font-mono)">
              {fmtPx(currentPx)}
            </text>
          </g>
        ) : null}

        {/* Zaman ekseni */}
        {xTicks.map((idx, k) => (
          <text
            key={k}
            x={k === 0 ? padL : k === xTicks.length - 1 ? padL + plotW : xAt(idx)}
            y={H - 5}
            textAnchor={k === 0 ? 'start' : k === xTicks.length - 1 ? 'end' : 'middle'}
            fill="var(--muted)"
            fontSize="9"
            fontFamily="var(--font-mono)"
          >
            {fmtBarTime(bars[idx]?.t, tf)}
          </text>
        ))}
      </svg>
    </div>
  );
}

// ───────────────────────── EKRAN: ★ XYZ100 (NASDAQ 100) ÖZEL KOKPİTİ ─────────────────────────
export default function Xyz100View() {
  const { data, status } = useXyz100();
  const [tf, setTf] = useState('m1'); // 'm1' | 'm5' | 'm15' | 'm30' | 'm60' | 'm120' | 'm240' | 'd1'
  const [showWalls, setShowWalls] = useState(true);
  const [levelsTab, setLevelsTab] = useState('tf'); // 'tf' (15dk–1G Duvarlar) | 'live' (Anlık Seviyeler)

  if (!data || !data.horizons) {
    return (
      <p className="loading">
        {status === 'error'
          ? 'XYZ100 canlı motoruna ulaşılamadı.'
          : 'XYZ100 (Nasdaq 100) canlı mumları ve çok-ufuklu öngörü motoru bağlanıyor...'}
      </p>
    );
  }

  const activeSeries = data.candles?.[tf] || data.candles?.m1;
  const tfWalls = data.tfWalls || [];
  const activeTfWall = tfWalls.find((w) => w.id === tf) || null;
  const horizons = [data.horizons.h5, data.horizons.h15, data.horizons.h60];
  const { intraday, constituents, macro, orderbook } = data;

  return (
    <div className="radar xyz-screen">
      {/* Üst Kompakt XYZ100 Şeridi */}
      <div className="xyz-bar">
        <div className="tk-cell">
          <MarketLogo id="xyz100" ticker="XYZ100" size={18} />
          <b style={{ fontSize: 13, color: 'var(--ticker)' }}>XYZ100 · NASDAQ 100</b>
          <b style={{ fontSize: 14 }}>{fmtPx(data.px)}</b>
          <span className={sgnCls(data.chg24)}>{fmtPct(data.chg24, 2)} (24s)</span>
        </div>

        <span className="sep">|</span>
        <span>
          VWAP <b>{fmtPx(intraday.vwap)}</b>{' '}
          <small className={sgnCls(intraday.vsVwapBps, 2)}>({fmtBps(intraday.vsVwapBps)}bp)</small>
        </span>
        <span className="sep">·</span>
        <span title={macro.cmeClosed ? 'CME şu an kapalı — Cuma kapanış fiyatı, prim hesabına katılmıyor' : 'Canlı CME NQ=F vadeli farkı'}>
          CME NQ1! <b>{fmtPx(macro.cmePx)}</b>{' '}
          {macro.cmeClosed ? (
            <span className="rd-pill warn" style={{ fontSize: 9, padding: '1px 5px', marginLeft: 2 }}>
              KAPALI · {macro.cmeClosedLabel || 'Cuma'}
            </span>
          ) : (
            <small className={sgnCls(macro.cmeSpreadBps, 2)}>({fmtBps(macro.cmeSpreadBps)}bp)</small>
          )}
        </span>
        <span className="sep">·</span>
        <span>
          Fund <b>{fmtPct(data.fundApr, 1)}</b>
        </span>
        <span className="sep">·</span>
        <span>
          OI 15dk <b className={sgnCls(data.w[15]?.oi)}>{fmtPct(data.w[15]?.oi, 2)}</b>
        </span>
        <span className="sep">·</span>
        <span>
          CVD 15dk <b className={sgnCls(data.w[15]?.cvd)}>{fmtUsdS(data.w[15]?.cvd)}</b>
        </span>

        <span className="rd-spacer" />

        <div className="xyz-dayrange" title={`Gün içi aralık: ${fmtPx(intraday.low)} – ${fmtPx(intraday.high)} (%${intraday.rangePosPct})`}>
          <span className="dim">Gün: {fmtPx(intraday.low)}</span>
          <span className="xyz-dr-track">
            <span className="xyz-dr-dot" style={{ left: `${intraday.rangePosPct}%` }} />
          </span>
          <span className="dim">{fmtPx(intraday.high)}</span>
        </div>

        <span className={`status ${status === 'live' ? 'live' : 'polling'}`}>
          {status === 'live' ? 'CANLI 1sn' : status.toUpperCase()}
        </span>
      </div>

      {/* SATIR 1: 5 dk · 15 dk · 60 dk ÖNGÖRÜ KARTLARI */}
      <div className="xyz-horizons">
        {horizons.map((h) => (
          <div key={h.horizonMin} className={`xyz-hcard ${h.tone}`}>
            <div className="xyz-hcard-top">
              <span className="xyz-htitle">⏱ {h.title}</span>
              <span className={`rd-pill ${h.tone}`}>{h.verdict}</span>
              <span
                className={`xyz-hscore ${sgnCls(h.score, 10)}`}
                title={`Kalibreli güven %${h.conf} (bileşen uyumu %${h.agree ?? h.conf} · gerçekleşen isabet ve sinyal gücüyle ölçekli)`}
              >
                {h.score > 0 ? `+${h.score}` : h.score} <small className="dim">· %{h.conf} güven</small>
              </span>
            </div>

            <div className="xyz-hrange">
              <span>
                Beklenen Aralık: <b>{fmtPx(h.rangeLow)}</b> – <b>{fmtPx(h.rangeHigh)}</b>
              </span>
              <span className="dim">
                Hedef <b style={{ color: 'var(--text)' }}>{fmtPx(h.targetPx)}</b> (±{h.halfRangePts} pt)
              </span>
            </div>

            <div className="xyz-hdrivers">
              {h.drivers.map((d) => (
                <span key={d.name} className={`xyz-dchip ${d.tone}`}>
                  {d.name}: <b>{d.val > 0 ? `+${d.val}` : d.val}</b>
                </span>
              ))}
            </div>

            <p className="xyz-hsum">{h.summary}</p>
          </div>
        ))}
      </div>

      {/* SATIR 2: 3 SÜTUNLU ANALİZ ALANI (1dk/5dk Mumlar | Bileşenler & Makro | Gün İçi Tez & Kritik Seviyeler) */}
      <div className="xyz-main">
        {/* SOL SÜTUN: Canlı 1dk – 1G Mum Grafiği + Mum Anatomisi & Formasyonlar */}
        <section className="xyz-col xyz-candle-col">
          <div className="xyz-col-head">
            <span>CANLI MUM & DUVARLAR</span>
            <div className="rd-fbtns" role="group" aria-label="Mum zaman dilimi">
              {TF_LIST.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`rd-fbtn ${tf === item.id ? 'active' : ''}`}
                  onClick={() => setTf(item.id)}
                  title={`${item.label} mumları ve duvarları`}
                >
                  {item.label}
                </button>
              ))}
              <button type="button" className={`rd-fbtn ${showWalls ? 'active' : ''}`} onClick={() => setShowWalls((v) => !v)}>
                Duvarlar
              </button>
            </div>
          </div>

          <CandleChart
            series={activeSeries}
            tf={tf}
            vwap={intraday.vwap}
            currentPx={data.px}
            nearSup={orderbook?.support?.nearWall || orderbook?.support?.topWall}
            nearRes={orderbook?.resistance?.nearWall || orderbook?.resistance?.topWall}
            tfWall={activeTfWall}
            showWalls={showWalls}
          />

          {/* Seçili Zaman Dilimi + 5dk / Duvar Teknik Karşılaştırması */}
          <div className="xyz-cmeta-grid">
            {(tf === 'm1' || tf === 'm5'
              ? [
                  ['1DK MUM DETAYI', data.candles.m1],
                  ['5DK MUM DETAYI', data.candles.m5],
                ]
              : [
                  [`${(TF_LIST.find((x) => x.id === tf)?.label || tf).toUpperCase()} MUM DETAYI`, activeSeries],
                  ['5DK MUM DETAYI', data.candles.m5],
                ]
            ).map(([lbl, s]) =>
              s ? (
                <div key={lbl} className="xyz-cmeta-card">
                  <div className="xyz-cmeta-h">
                    <b>{lbl}</b>
                    <span className={`rd-pill ${s.trendTone}`}>{s.trend}</span>
                  </div>
                  <div className="xyz-cmeta-stats">
                    <span>
                      RSI14 <b className={s.rsi14 >= 70 ? 'down' : s.rsi14 <= 30 ? 'up' : ''}>{s.rsi14 ?? '—'}</b>
                    </span>
                    <span>
                      ATR <b>{s.atr ?? '—'} pt</b> <small className="dim">({s.atrBps ?? '—'}bp)</small>
                    </span>
                    <span>
                      Hacim <b className={s.volRatio >= 1.6 ? 'up' : ''}>{s.volRatio ? `${s.volRatio}×` : '—'}</b>
                    </span>
                  </div>
                  {s.lastBar ? (
                    <div className="xyz-cmeta-wick dim">
                      Son mum: Gövde <b>%{s.lastBar.bodyPct}</b> · Üst fitil <b>%{s.lastBar.upperWickPct}</b> · Alt fitil{' '}
                      <b>%{s.lastBar.lowerWickPct}</b>
                    </div>
                  ) : null}
                  <div className="evo-flags">
                    {s.patterns?.length ? (
                      s.patterns.map((p) => (
                        <span key={p.label} className={`rd-pill ${p.tone}`}>
                          {p.label}
                        </span>
                      ))
                    ) : (
                      <span className="dim" style={{ fontSize: 10 }}>
                        Belirgin ekstrem formasyon yok · normal akış
                      </span>
                    )}
                  </div>
                </div>
              ) : null
            )}
          </div>
        </section>

        {/* ORTA SÜTUN: Nasdaq-100 Bileşen Liderleri (Mag-7 + Yarı İletkenler) & Makro */}
        <section className="xyz-col xyz-const-col">
          <div className="xyz-col-head">
            <span>NASDAQ-100 BİLEŞEN LİDERLERİ (MAG-7 & SEMIS)</span>
            <span className={sgnCls(constituents.lead15Bps, 3)}>
              15dk: {constituents.up15}↑ / {constituents.down15}↓
            </span>
          </div>

          <div className={`xyz-lead-banner ${constituents.leadTone}`}>
            <div>
              <b>{constituents.leadLabel}</b>
              <div className="dim" style={{ fontSize: 10 }}>
                Ağırlıklı 5dk <b className={sgnCls(constituents.wRet5)}>{fmtPct(constituents.wRet5, 2)}</b> · 15dk{' '}
                <b className={sgnCls(constituents.wRet15)}>{fmtPct(constituents.wRet15, 2)}</b> · 60dk{' '}
                <b className={sgnCls(constituents.wRet60)}>{fmtPct(constituents.wRet60, 2)}</b> · Top CVD{' '}
                <b className={sgnCls(constituents.totalCvd15)}>{fmtUsdS(constituents.totalCvd15)}</b>
              </div>
            </div>
          </div>

          <div className="xyz-const-scroll">
            <table className="ob-lad-table xyz-ctable">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Hisse</th>
                  <th>Ağırlık</th>
                  <th>Fiyat</th>
                  <th>5dk</th>
                  <th>15dk</th>
                  <th>CVD 15dk</th>
                  <th>Bias</th>
                </tr>
              </thead>
              <tbody>
                {constituents.items.map((c) => (
                  <tr key={c.id}>
                    <td style={{ textAlign: 'left' }}>
                      <span className="tk-cell">
                        <MarketLogo id={c.id} ticker={c.ticker} coin={c.coin} size={14} />
                        <b className="rd-tk">{c.ticker}</b>
                      </span>
                    </td>
                    <td className="num dim">%{c.weight}</td>
                    <td className="num">{fmtPx(c.px)}</td>
                    <td className={`num ${sgnCls(c.ret5)}`}>{fmtPct(c.ret5, 2)}</td>
                    <td className={`num ${sgnCls(c.ret15)}`}>{fmtPct(c.ret15, 2)}</td>
                    <td className={`num ${sgnCls(c.cvd15)}`}>{fmtUsdS(c.cvd15)}</td>
                    <td className={`num ${sgnCls(c.bias15, 10)}`}>{fin(c.bias15) ? (c.bias15 > 0 ? `+${c.bias15}` : c.bias15) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Makro Rüzgarlar Şeridi */}
          <div className="xyz-macro-box">
            <div className="evo-card-t">
              <span>MAKRO RÜZGARLAR (NASDAQ ETKİSİ)</span>
              <span className={`rd-pill ${macro.macroScore >= 15 ? 'up' : macro.macroScore <= -15 ? 'down' : 'flat'}`}>
                Makro Skor {macro.macroScore > 0 ? `+${macro.macroScore}` : macro.macroScore}
              </span>
            </div>
            <div className="xyz-macro-grid">
              <span>
                SP500 <b>{fmtPx(macro.sp500?.px)}</b>{' '}
                <small className={sgnCls(macro.sp500?.ret15)}>{fmtPct(macro.sp500?.ret15, 2)}</small>
              </span>
              <span>
                DXY <b>{fmtPx(macro.dxy?.px)}</b>{' '}
                <small className={sgnCls(macro.dxy?.chg1d != null ? -macro.dxy.chg1d : null)}>{fmtPct(macro.dxy?.chg1d, 2)}</small>
              </span>
              <span>
                GOLD <b>{fmtPx(macro.gold?.px)}</b>{' '}
                <small className={sgnCls(macro.gold?.ret15)}>{fmtPct(macro.gold?.ret15, 2)}</small>
              </span>
              <span>
                BTC <b>{fmtPx(macro.btc?.px)}</b>{' '}
                <small className={sgnCls(macro.btc?.ret15)}>{fmtPct(macro.btc?.ret15, 2)}</small>
              </span>
            </div>
          </div>
        </section>

        {/* SAĞ SÜTUN: Gün İçi Tez · Çoklu TF Duvarları (15dk–1G) & Kritik Seviyeler · Defter */}
        <aside className="xyz-col xyz-thesis-col">
          <div className="evo-card evo-verdict-card">
            <div className="evo-card-t">
              <span>BUGÜNKÜ VERİLER IŞIĞINDA ÖZET TEZ</span>
              <span className={`rd-pill ${data.verdict?.tone || 'flat'}`}>{data.verdict?.label}</span>
            </div>
            <p className="evo-reason">{intraday.thesis}</p>
            <div className="xyz-inval">
              <b className="rd-warn">⚠ İptal / Ters Senaryo:</b> <span>{intraday.invalidation}</span>
            </div>
          </div>

          {/* Çoklu Zaman Dilimi Duvarları (15dk–1G) + Anlık Kritik Seviyeler */}
          <div className="evo-card xyz-levels-card">
            <div className="evo-card-t">
              <span>{levelsTab === 'tf' ? 'DUVARLAR (15DK – 1 GÜN)' : 'KRİTİK SEVİYELER (ANLIK)'}</span>
              <div className="rd-fbtns" role="group" aria-label="Seviye görünümü">
                <button
                  type="button"
                  className={`rd-fbtn ${levelsTab === 'tf' ? 'active' : ''}`}
                  onClick={() => setLevelsTab('tf')}
                >
                  15dk–1G
                </button>
                <button
                  type="button"
                  className={`rd-fbtn ${levelsTab === 'live' ? 'active' : ''}`}
                  onClick={() => setLevelsTab('live')}
                >
                  Anlık
                </button>
              </div>
            </div>

            {levelsTab === 'tf' && tfWalls.length ? (
              <div className="xyz-tfw-wrap">
                <div className="xyz-tfw-head">
                  <span>TF</span>
                  <span className="up">Destek Duvarı</span>
                  <span className="down">Direnç Duvarı</span>
                  <span>POC</span>
                </div>
                {tfWalls.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className={`xyz-tfw-row ${tf === w.id ? 'active' : ''}`}
                    onClick={() => {
                      setTf(w.id);
                      setShowWalls(true);
                    }}
                    title={`${w.label} grafiğini ve duvarlarını aç${w.structSup ? ` · Yapı Destek: ${fmtPx(w.structSup.px)}` : ''}${w.structRes ? ` · Yapı Direnç: ${fmtPx(w.structRes.px)}` : ''}`}
                  >
                    <b className="xyz-tfw-lbl">{w.label}</b>
                    <span className="xyz-tfw-cell up">
                      <b>{w.support ? fmtPx(w.support.px) : '—'}</b>
                      <small className="dim">
                        {w.support?.usd ? fmtCompact(w.support.usd) : w.support ? `${fmtBps(w.support.bps, 0)}bp` : ''}
                      </small>
                    </span>
                    <span className="xyz-tfw-cell down">
                      <b>{w.resistance ? fmtPx(w.resistance.px) : '—'}</b>
                      <small className="dim">
                        {w.resistance?.usd ? fmtCompact(w.resistance.usd) : w.resistance ? `${fmtBps(w.resistance.bps, 0)}bp` : ''}
                      </small>
                    </span>
                    <span className="xyz-tfw-poc dim">{w.poc ? fmtPx(w.poc.px) : '—'}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="xyz-levels">
                {intraday.levels.map((l, idx) => (
                  <div key={`${l.label}-${idx}`} className={`xyz-lvl ${l.current ? 'current' : ''}`}>
                    <span className={l.tone === 'accent' ? 'rd-warn' : l.tone?.startsWith('up') ? 'up' : l.tone?.startsWith('down') ? 'down' : 'rd-warn'}>
                      {l.label}
                    </span>
                    <b>{fmtPx(l.px)}</b>
                    <span className={`num ${l.current ? 'dim' : sgnCls(l.bps, 0.5)}`}>
                      {l.current ? 'ANLIK' : `${fmtBps(l.bps)}bp`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* XYZ100 Emir Defteri & Pozisyon Özet Kartı */}
          {orderbook ? (
            <div className="evo-card">
              <div className="evo-card-t">
                <span>XYZ100 DEFTER & KALABALIK ÖZETİ</span>
                <span className={sgnCls(orderbook.bookScore, 10)}>
                  Skor {orderbook.bookScore > 0 ? `+${orderbook.bookScore}` : orderbook.bookScore}
                </span>
              </div>
              <div className="xyz-ob-mini">
                {orderbook.bands.map((b) => {
                  const tot = b.bidUsd + b.askUsd;
                  const bp = tot > 0 ? Math.round((b.bidUsd / tot) * 100) : 50;
                  return (
                    <div key={b.id} className="ob-band">
                      <div className="ob-band-h">
                        <span>{b.label}</span>
                        <b className={sgnCls(b.imb, 8)}>{b.imb > 0 ? `+${b.imb}%` : `${b.imb}%`}</b>
                      </div>
                      <div className="ob-mini-tug">
                        <div className="ob-tug-b" style={{ width: `${bp}%` }} />
                        <div className="ob-tug-a" style={{ width: `${100 - bp}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="ob-fstats">
                <span>
                  Destek <b className={orderbook.support.fragilityTone}>{orderbook.support.fragility} ({orderbook.support.strength})</b>
                </span>
                <span>
                  Direnç <b className={orderbook.resistance.fragilityTone}>{orderbook.resistance.fragility} ({orderbook.resistance.strength})</b>
                </span>
                <span>
                  Crowding <b className={sgnCls(data.crowd, 30)}>{fin(data.crowd) ? (data.crowd > 0 ? `+${data.crowd}` : data.crowd) : '—'}</b>
                </span>
              </div>
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
