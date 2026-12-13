import { useEffect, useMemo, useRef, useState } from 'react';
import { useRadar } from './Radar.jsx';
import { fmtPx, fmtPct, fmtCompact } from './format.js';
import MarketLogo from './MarketLogo.jsx';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const sgnCls = (x, eps = 0) => (!fin(x) ? 'dim' : x > eps ? 'up' : x < -eps ? 'down' : 'flat');

function fmtBps(x, d = 1) {
  if (!fin(x)) return '—';
  return `${x > 0 ? '+' : ''}${x.toFixed(d)}`;
}

const CORE_IDS = new Set(['xyz100', 'sp500', 'gold']);
const LEADER_IDS = new Set(['xyz100', 'sp500', 'gold', 'nvda', 'aapl', 'msft', 'tsla', 'amzn', 'meta', 'googl', 'amd']);

// Ağırlık moduna ve etkileşimli prim simülasyonuna göre anlık koordinat & evrim hesapla
function projectEvo(m, weightMode, primGravity, simPrimDelta = 0) {
  const e = m.evo;
  if (!e) return null;

  const primEffBps = (e.primEffBps ?? 0) + simPrimDelta;
  const primForce = Math.round(100 * Math.tanh(primEffBps / 10) * 10) / 10;
  const fundForce = e.fundForce ?? 0;
  const crowdForce = fin(m.crowd) ? m.crowd : 0;

  let x;
  let y;
  if (weightMode === 'prim') {
    x = clamp(0.68 * primForce + 0.24 * fundForce + 0.08 * crowdForce, -100, 100);
    y = clamp(0.60 * (e.momForce ?? 0) + 0.40 * (e.flowForce ?? 0), -100, 100);
  } else if (weightMode === 'oi') {
    x = clamp(0.45 * fundForce + 0.25 * primForce + 0.30 * crowdForce, -100, 100);
    const oiSigned = (e.oiScore ?? 0) * sgn(e.momForce || e.flowForce || 1);
    y = clamp(0.45 * oiSigned + 0.35 * (e.momForce ?? 0) + 0.20 * (e.flowForce ?? 0), -100, 100);
  } else {
    x = clamp(0.42 * fundForce + 0.42 * primForce + 0.16 * crowdForce, -100, 100);
    y = e.y ?? 0;
  }

  const primPull = primGravity ? Math.round(clamp(-(primForce * 0.46 + crowdForce * 0.18), -48, 48) * 10) / 10 : 0;
  const primStretched = Math.abs(primEffBps) >= 8 || Math.abs(m.basisZ ?? 0) >= 1.8 || Math.abs(x) >= 50;
  const oppQuad = x * y < -220;

  // Simülasyon aktifse veya ağırlık değiştiyse devam/zıtlaşma olasılığını dinamik güncelle
  let cont = e.contProb ?? 50;
  if (simPrimDelta !== 0) {
    const baseStretch = Math.abs(e.x ?? 0);
    const nextStretch = Math.abs(x);
    cont = clamp(Math.round(cont - (nextStretch - baseStretch) * 0.42 - (oppQuad && !(e.x * e.y < -220) ? 16 : 0)), 8, 92);
  }
  const revProb = 100 - cont;

  let code = e.code;
  let label = e.label;
  let shortLabel = e.shortLabel;
  let tone = e.tone;
  let reason = e.reason;

  if (simPrimDelta !== 0) {
    if (x >= 24 && y <= -10) {
      code = 'REV_DOWN';
      label = 'ZITLAŞMA → AŞAĞI DÖNÜŞ ↓';
      shortLabel = 'ZITLAŞMA ↓';
      tone = 'down';
      reason = `Simüle prim (${fmtBps(primEffBps)} bps) long tarafını aşırı sıkıştırıyor; ivme negatifte → çözülme riski.`;
    } else if (x <= -24 && y >= 10) {
      code = 'REV_UP';
      label = 'ZITLAŞMA → YUKARI SQUEEZE ↑';
      shortLabel = 'SQUEEZE ↑';
      tone = 'up';
      reason = `Simüle iskonto (${fmtBps(primEffBps)} bps) short tarafını sıkıştırıyor; alıcı ivme yukarı → squeeze riski.`;
    } else if (y >= 14 && (primStretched || cont < 46)) {
      code = 'EXHAUST_UP';
      label = 'YORULUYOR / HAREKET BİTİYOR ↘';
      shortLabel = 'YORULMA ↘';
      tone = 'warn';
      reason = `Prim ${fmtBps(primEffBps)} bps seviyesine çıktığında yükseliş aşırı ısınıyor; geri çekilme olasılığı %${revProb}.`;
    } else if (y <= -14 && (primStretched || cont < 46)) {
      code = 'EXHAUST_DOWN';
      label = 'DİP YORULMASI / TEPKİ YAKIN ↗';
      shortLabel = 'DİP TEPKİ ↗';
      tone = 'up2';
      reason = `İskonto ${fmtBps(primEffBps)} bps seviyesinde aşırılaşıyor; spota doğru tepki olasılığı %${revProb}.`;
    } else if (y >= 14 && cont >= 52) {
      code = 'CONT_UP';
      label = 'HAREKET DEVAM EDİYOR ↑';
      shortLabel = 'DEVAM ↑';
      tone = 'up';
      reason = `Prim (${fmtBps(primEffBps)} bps) dengeli aralıkta; mevcut yukarı hareket destekleniyor.`;
    } else if (y <= -14 && cont >= 52) {
      code = 'CONT_DOWN';
      label = 'HAREKET DEVAM EDİYOR ↓';
      shortLabel = 'DEVAM ↓';
      tone = 'down';
      reason = `İskonto (${fmtBps(primEffBps)} bps) kontrollü; satıcı ivme devam ediyor.`;
    } else {
      code = 'BALANCE';
      label = 'DENGEDE / YÖN ARIYOR';
      shortLabel = 'DENGEDE';
      tone = 'flat';
      reason = `Simüle prim ${fmtBps(primEffBps)} bps seviyesinde fiyatlama dengede.`;
    }
  }

  const isRev = code === 'REV_DOWN' || code === 'REV_UP' || code === 'EXHAUST_UP' || code === 'EXHAUST_DOWN';
  const projY = clamp(
    isRev
      ? y + (e.vy ?? 0) * 0.45 + primPull * 0.9 - sgn(y) * 14
      : y + (e.vy ?? 0) * 0.55 + sgn(y || 0) * 14 + primPull * 0.25,
    -94,
    94
  );
  const projX = clamp(x + (e.vx ?? 0) * 0.45 + y * 0.15 + primPull * 0.35, -94, 94);

  const trail = (e.trail || []).map((p, idx, arr) => {
    const frac = arr.length > 1 ? idx / (arr.length - 1) : 1;
    const shiftX = simPrimDelta !== 0 ? (x - (e.x ?? 0)) * frac : 0;
    let tx = p.x;
    let ty = p.y;
    if (weightMode === 'prim') {
      tx = clamp(0.68 * (p.primF ?? 0) + 0.24 * (p.fundF ?? 0) + 0.08 * crowdForce, -100, 100);
    } else if (weightMode === 'oi') {
      tx = clamp(0.45 * (p.fundF ?? 0) + 0.25 * (p.primF ?? 0) + 0.30 * crowdForce, -100, 100);
      ty = clamp(0.55 * p.y + 0.45 * ((p.oiS ?? 0) * sgn(p.y || 1)), -100, 100);
    }
    return { dt: p.dt, x: clamp(tx + shiftX, -100, 100), y: ty };
  });

  return {
    ...e,
    x,
    y,
    projX,
    projY,
    primEffBps,
    primForce,
    primPull,
    primStretched,
    contProb: cont,
    revProb,
    code,
    label,
    shortLabel,
    tone,
    reason,
    trail,
  };
}

function MiniTrack({ title, points, color, zero = false, valueText, valueCls = '' }) {
  const pts = (points || []).map((v, i) => [i, v]).filter(([, v]) => fin(v));
  const width = 260;
  const height = 40;
  let path = '';
  let zeroY = null;
  if (pts.length >= 2) {
    let min = Math.min(...pts.map((p) => p[1]));
    let max = Math.max(...pts.map((p) => p[1]));
    if (zero) {
      min = Math.min(min, 0);
      max = Math.max(max, 0);
    }
    const span = max - min || 1;
    const n = (points || []).length - 1 || 1;
    const sx = (i) => (i / n) * (width - 4) + 2;
    const sy = (v) => height - 4 - ((v - min) / span) * (height - 8);
    path = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join(' ');
    if (zero) zeroY = sy(0);
  }
  return (
    <div className="evo-track">
      <div className="evo-track-h">
        <span className="dim">{title}</span>
        <b className={valueCls}>{valueText}</b>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="evo-track-svg" preserveAspectRatio="none" aria-hidden="true">
        {zeroY != null ? <line x1="0" x2={width} y1={zeroY} y2={zeroY} stroke="var(--border-strong)" strokeDasharray="3 3" /> : null}
        {path ? <path d={path} fill="none" stroke={color} strokeWidth="1.7" strokeLinejoin="round" /> : null}
      </svg>
    </div>
  );
}

// ───────────────────────── EKRAN: POZİSYON & FİYATLAMA EVRİM HARİTASI ─────────────────────────
export default function EvolutionMapView({ q = '' }) {
  const { data, status } = useRadar();
  const [selectedId, setSelectedId] = useState('xyz100');
  const [scope, setScope] = useState('leaders'); // 'core' | 'leaders' | 'all'
  const [windowMin, setWindowMin] = useState(60); // 15 | 30 | 60
  const [weightMode, setWeightMode] = useState('balanced'); // 'balanced' | 'prim' | 'oi'
  const [primGravity, setPrimGravity] = useState(true);
  const [simPrimDelta, setSimPrimDelta] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [hovered, setHovered] = useState(null);

  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const nodesRef = useRef([]);
  const hoveredIdRef = useRef(null);

  // Seçili varlık değiştiğinde simülasyon kaydırıcısını canlı değere sıfırla
  const handleSelect = (id) => {
    setSelectedId(id);
    setSimPrimDelta(0);
  };

  const visibleMarkets = useMemo(() => {
    if (!data?.markets) return [];
    const ql = q.trim().toLowerCase();
    return data.markets.filter((m) => {
      if (!m.evo || m.stale) return false;
      if (ql) return `${m.ticker} ${m.name} ${m.coin}`.toLowerCase().includes(ql);
      if (scope === 'core') return CORE_IDS.has(m.id);
      if (scope === 'leaders') return LEADER_IDS.has(m.id) || m.id === selectedId;
      return true;
    });
  }, [data, q, scope, selectedId]);

  const projected = useMemo(() => {
    return visibleMarkets.map((m) => ({
      m,
      e: projectEvo(m, weightMode, primGravity, m.id === selectedId ? simPrimDelta : 0),
    }));
  }, [visibleMarkets, weightMode, primGravity, selectedId, simPrimDelta]);

  const selectedEntry = useMemo(() => {
    const found = projected.find((p) => p.m.id === selectedId);
    if (found) return found;
    const raw = data?.markets?.find((m) => m.id === selectedId);
    if (raw?.evo) return { m: raw, e: projectEvo(raw, weightMode, primGravity, simPrimDelta) };
    return projected[0] || null;
  }, [projected, data, selectedId, weightMode, primGravity, simPrimDelta]);

  // Sağ panel hızlı geçiş listesi (3 öncelikli + en yüksek zıtlaşma/dönüş riskli 2 ürün)
  const quickList = useMemo(() => {
    if (!data?.markets) return [];
    const core = ['xyz100', 'sp500', 'gold']
      .map((id) => data.markets.find((m) => m.id === id))
      .filter((m) => m?.evo);
    const revWatch = data.markets
      .filter((m) => m.evo && !m.stale && !CORE_IDS.has(m.id))
      .sort((a, b) => (b.evo.revProb || 0) - (a.evo.revProb || 0))
      .slice(0, 3);
    return [...core, ...revWatch];
  }, [data]);

  // 60fps Animasyonlu HiDPI Faz Uzayı Canvas Motoru
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    // Arka plan akış partikülleri (piyasa fiziğini sezdirir)
    const particles = Array.from({ length: 42 }, (_, i) => ({
      x: ((i * 37) % 190) - 95,
      y: ((i * 53) % 190) - 95,
      phase: (i * 0.41) % 1,
    }));

    const readPalette = () => {
      const s = getComputedStyle(document.documentElement);
      const get = (k, fb) => s.getPropertyValue(k).trim() || fb;
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      return {
        isLight,
        bg: get('--bg', '#000'),
        surface: get('--surface', '#111'),
        border: get('--border', '#2a2a2a'),
        borderStrong: get('--border-strong', '#444'),
        text: get('--text', '#eee'),
        muted: get('--muted', '#888'),
        up: get('--up', '#3ee07a'),
        down: get('--down', '#ff5d54'),
        warn: get('--warn', '#f59e0b'),
        accent: get('--accent', '#ff9f1a'),
        blue: get('--blue', '#38bdf8'),
        mono: get('--font-mono', 'monospace'),
      };
    };

    let rafId = 0;
    let lastTs = performance.now();
    let animTime = 0;

    const draw = (nowTs) => {
      const dtSec = Math.min(0.05, (nowTs - lastTs) / 1000);
      lastTs = nowTs;
      if (playing) animTime += dtSec;

      const rect = wrap.getBoundingClientRect();
      const W = Math.max(320, Math.floor(rect.width));
      const H = Math.max(300, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
        canvas.width = Math.floor(W * dpr);
        canvas.height = Math.floor(H * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const pal = readPalette();

      // Kenar boşlukları
      const padL = 44;
      const padR = 26;
      const padT = 34;
      const padB = 34;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const toX = (vx) => padL + ((clamp(vx, -100, 100) + 100) / 200) * plotW;
      const toY = (vy) => padT + ((100 - clamp(vy, -100, 100)) / 200) * plotH;
      const cx = toX(0);
      const cy = toY(0);

      // 1. Zemin
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, W, H);

      // 2. 4 Kadran & Aşırı Prim/İskonto Risk Bölgeleri
      const alphaSoft = pal.isLight ? 0.07 : 0.08;
      const alphaHot = pal.isLight ? 0.13 : 0.14;
      const xPos52 = toX(52);
      const xNeg52 = toX(-52);

      // Sağ üst iç: Yukarı Devam
      ctx.fillStyle = pal.isLight ? `rgba(21,128,61,${alphaSoft})` : `rgba(62,224,122,${alphaSoft})`;
      ctx.fillRect(cx, padT, xPos52 - cx, cy - padT);
      // Sağ üst dış (x > 52): Aşırı Prim / Yorulma
      ctx.fillStyle = pal.isLight ? `rgba(217,119,6,${alphaHot})` : `rgba(245,158,11,${alphaHot})`;
      ctx.fillRect(xPos52, padT, padL + plotW - xPos52, cy - padT);
      // Sağ alt: Long Çözülüyor / Zıtlaşma ↓
      ctx.fillStyle = pal.isLight ? `rgba(220,38,38,${alphaHot})` : `rgba(255,93,84,${alphaHot})`;
      ctx.fillRect(cx, cy, padL + plotW - cx, padT + plotH - cy);
      // Sol alt iç: Aşağı Devam
      ctx.fillStyle = pal.isLight ? `rgba(220,38,38,${alphaSoft})` : `rgba(255,93,84,${alphaSoft})`;
      ctx.fillRect(xNeg52, cy, cx - xNeg52, padT + plotH - cy);
      // Sol alt dış (x < -52): Aşırı İskonto / Squeeze Birikimi
      ctx.fillStyle = pal.isLight ? `rgba(2,132,199,${alphaHot})` : `rgba(56,189,248,${alphaHot})`;
      ctx.fillRect(padL, cy, xNeg52 - padL, padT + plotH - cy);
      // Sol üst: Short Kapanıyor / Squeeze ↑
      ctx.fillStyle = pal.isLight ? `rgba(21,128,61,${alphaHot})` : `rgba(62,224,122,${alphaHot})`;
      ctx.fillRect(padL, padT, cx - padL, cy - padT);

      // 3. Izgara & Prim Eşik Çizgileri
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      for (const v of [-75, -50, -25, 25, 50, 75]) {
        const gx = toX(v);
        const gy = toY(v);
        ctx.beginPath();
        ctx.setLineDash(Math.abs(v) === 50 ? [4, 4] : [1, 4]);
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, padT + plotH);
        ctx.moveTo(padL, gy);
        ctx.lineTo(padL + plotW, gy);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Dış çerçeve ve ana eksenler
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(padL, padT, plotW, plotH);
      ctx.beginPath();
      ctx.moveTo(cx, padT);
      ctx.lineTo(cx, padT + plotH);
      ctx.moveTo(padL, cy);
      ctx.lineTo(padL + plotW, cy);
      ctx.stroke();

      // 4. Hareketli Akış Alanı (Piyasa Fiziği: aşırı prim/iskontoda geri çekim kıvrımı)
      for (const pt of particles) {
        if (playing) {
          // Faz uzayı akış vektörü: içte trend devam, dış aşırı prim/iskontoda geri kıvrılma
          let fx = pt.y * 0.14;
          let fy = pt.y * 0.12;
          if (primGravity) {
            if (pt.x > 48) fy -= (pt.x - 42) * 0.42;
            if (pt.x < -48) fy += (-pt.x - 42) * 0.42;
            fx -= pt.x * 0.08;
          }
          pt.x += fx * dtSec * 0.9;
          pt.y += fy * dtSec * 0.9;
          pt.phase += dtSec * 0.25;
          if (pt.phase >= 1 || Math.abs(pt.x) > 97 || Math.abs(pt.y) > 97) {
            pt.x = ((Math.sin(pt.phase * 91 + nowTs * 0.001 + pt.y) * 90) % 94);
            pt.y = ((Math.cos(pt.phase * 73 + nowTs * 0.001 + pt.x) * 90) % 94);
            pt.phase = 0;
          }
        }
        const sx = toX(pt.x);
        const sy = toY(pt.y);
        const a = Math.sin(pt.phase * Math.PI) * (pal.isLight ? 0.25 : 0.22);
        ctx.fillStyle = pt.y >= 0 ? pal.up : pal.down;
        ctx.globalAlpha = Math.max(0, a);
        ctx.beginPath();
        ctx.arc(sx, sy, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 5. Kadran Başlıkları ve Eksen Etiketleri
      ctx.font = `700 10px ${pal.mono}`;
      ctx.globalAlpha = pal.isLight ? 0.72 : 0.58;
      ctx.fillStyle = pal.up;
      ctx.textAlign = 'left';
      ctx.fillText('SHORT KAPANIYOR · SQUEEZE ↑', padL + 8, padT + 15);
      ctx.fillText('YUKARI DEVAM', cx + 8, padT + 15);
      ctx.fillStyle = pal.warn;
      ctx.textAlign = 'right';
      ctx.fillText('AŞIRI PRİM / YORULMA ↘', padL + plotW - 8, padT + 15);
      ctx.fillStyle = pal.down;
      ctx.textAlign = 'right';
      ctx.fillText('LONG ÇÖZÜLÜYOR · ZITLAŞMA ↓', padL + plotW - 8, padT + plotH - 8);
      ctx.textAlign = 'left';
      ctx.fillStyle = pal.blue;
      ctx.fillText('AŞIRI İSKONTO / SQUEEZE BİRİKİMİ ↗', padL + 8, padT + plotH - 8);
      ctx.fillStyle = pal.down;
      ctx.textAlign = 'right';
      ctx.fillText('AŞAĞI DEVAM', cx - 8, padT + plotH - 8);
      ctx.globalAlpha = 1;

      // Eksen başlıkları
      ctx.font = `600 10px ${pal.mono}`;
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'center';
      ctx.fillText('↑ OI & ALICI İVMESİ (YÜKSELİŞ)', cx, padT - 12);
      ctx.fillText('↓ OI & SATICI İVMESİ (DÜŞÜŞ)', cx, padT + plotH + 22);
      ctx.textAlign = 'left';
      ctx.fillText('← İSKONTOLU / SHORT KALABALIK (Funding & Prim −)', padL, padT + plotH + 22);
      ctx.textAlign = 'right';
      ctx.fillText('(Funding & Prim +) PRİMLİ / LONG KALABALIK →', padL + plotW, padT + plotH + 22);

      // 6. Her Varlık İçin Kuyruklu Yıldız İzi + Prim Halosu + Evrim Vektörü
      const toneColor = (t) =>
        t === 'up' || t === 'up2' || t === 'up3'
          ? pal.up
          : t === 'down' || t === 'down2' || t === 'down3'
          ? pal.down
          : t === 'warn'
          ? pal.warn
          : pal.blue;

      const hitNodes = [];
      // Seçili olanı en üstte çizmek için sırala
      const ordered = [...projected].sort((a, b) => {
        const sa = a.m.id === selectedId ? 2 : CORE_IDS.has(a.m.id) ? 1 : 0;
        const sb = b.m.id === selectedId ? 2 : CORE_IDS.has(b.m.id) ? 1 : 0;
        return sa - sb;
      });

      for (const { m, e } of ordered) {
        if (!e) continue;
        const isSel = m.id === selectedId;
        const isCore = CORE_IDS.has(m.id);
        const isHov = m.id === hoveredIdRef.current;
        const col = toneColor(e.tone);
        const hx = toX(e.x);
        const hy = toY(e.y);
        const px = toX(e.projX);
        const py = toY(e.projY);

        // İz penceresine göre filtrele
        const tr = (e.trail || []).filter((p) => p.dt <= windowMin);
        const pts = tr.length >= 2 ? tr : [{ dt: windowMin, x: e.x - (e.vx || 0), y: e.y - (e.vy || 0) }, { dt: 0, x: e.x, y: e.y }];

        // 6a. Hareket İzi (Comet Tail)
        for (let i = 1; i < pts.length; i += 1) {
          const p0 = pts[i - 1];
          const p1 = pts[i];
          const frac = i / (pts.length - 1);
          ctx.beginPath();
          ctx.moveTo(toX(p0.x), toY(p0.y));
          ctx.lineTo(toX(p1.x), toY(p1.y));
          ctx.strokeStyle = col;
          ctx.globalAlpha = (isSel ? 0.9 : isCore ? 0.65 : 0.32) * (0.18 + 0.82 * frac);
          ctx.lineWidth = (isSel ? 3.2 : isCore ? 2.2 : 1.3) * (0.4 + 0.6 * frac);
          ctx.lineCap = 'round';
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Seçili varlığın izi boyunca akan parlak sinyal noktası
        if ((isSel || isCore) && pts.length >= 2) {
          const u = (animTime * (isSel ? 0.55 : 0.35) + (isCore ? 0.2 : 0)) % 1;
          const segF = u * (pts.length - 1);
          const idx = Math.min(pts.length - 2, Math.floor(segF));
          const sub = segF - idx;
          const ax = toX(pts[idx].x + (pts[idx + 1].x - pts[idx].x) * sub);
          const ay = toY(pts[idx].y + (pts[idx + 1].y - pts[idx].y) * sub);
          ctx.beginPath();
          ctx.arc(ax, ay, isSel ? 3.2 : 2.1, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.globalAlpha = isSel ? 0.9 : 0.6;
          ctx.fill();
          ctx.globalAlpha = 1;
        }

        // 6b. Prim / Basis Çekim Vektörü (seçili veya güçlü primli öncelikli varlık için)
        if (primGravity && (isSel || (isCore && Math.abs(e.primEffBps ?? 0) >= 6))) {
          const pullTargetX = toX(e.x * 0.35);
          ctx.beginPath();
          ctx.setLineDash([2, 4]);
          ctx.moveTo(hx, hy);
          ctx.lineTo(pullTargetX, hy);
          ctx.strokeStyle = (e.primEffBps ?? 0) >= 0 ? pal.warn : pal.blue;
          ctx.globalAlpha = isSel ? 0.72 : 0.35;
          ctx.lineWidth = isSel ? 1.5 : 1;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }

        // 6c. İleri Evrim Yörüngesi ("Neye Evrilecek?" — animasyonlu kesikli ok + hedef halkası)
        if (isSel || isCore || isHov) {
          const dx = px - hx;
          const dy = py - hy;
          const dist = Math.hypot(dx, dy);
          if (dist > 6) {
            // Yumuşak yön konisi (sadece seçili için)
            if (isSel) {
              const ang = Math.atan2(dy, dx);
              const spread = 0.24;
              ctx.beginPath();
              ctx.moveTo(hx, hy);
              ctx.lineTo(hx + Math.cos(ang - spread) * dist, hy + Math.sin(ang - spread) * dist);
              ctx.lineTo(hx + Math.cos(ang + spread) * dist, hy + Math.sin(ang + spread) * dist);
              ctx.closePath();
              ctx.fillStyle = col;
              ctx.globalAlpha = pal.isLight ? 0.14 : 0.15;
              ctx.fill();
              ctx.globalAlpha = 1;
            }

            // Akan kesikli evrim vektörü
            ctx.beginPath();
            ctx.setLineDash([5, 4]);
            ctx.lineDashOffset = -(animTime * 22);
            ctx.moveTo(hx, hy);
            ctx.lineTo(px, py);
            ctx.strokeStyle = col;
            ctx.globalAlpha = isSel ? 0.95 : 0.58;
            ctx.lineWidth = isSel ? 2.2 : 1.4;
            ctx.stroke();
            ctx.setLineDash([]);

            // Ok ucu
            const ang = Math.atan2(dy, dx);
            const hl = isSel ? 8 : 5.5;
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(px - hl * Math.cos(ang - 0.45), py - hl * Math.sin(ang - 0.45));
            ctx.lineTo(px - hl * Math.cos(ang + 0.45), py - hl * Math.sin(ang + 0.45));
            ctx.closePath();
            ctx.fillStyle = col;
            ctx.fill();

            // 15dk hedef halkası (seçili varlık için)
            if (isSel) {
              const pulseR = 6 + Math.sin(animTime * 4) * 2;
              ctx.beginPath();
              ctx.arc(px, py, pulseR, 0, Math.PI * 2);
              ctx.strokeStyle = col;
              ctx.globalAlpha = 0.65;
              ctx.lineWidth = 1.2;
              ctx.stroke();
            }
            ctx.globalAlpha = 1;
          }
        }

        // 6d. Prim/Basis Nabız Halosu (prim büyüdükçe halka genişler)
        const primMag = Math.min(1, Math.abs(e.primEffBps ?? 0) / 22);
        const baseR = isSel ? 9 : isCore ? 7.5 : 5;
        if (primMag > 0.12 || isSel) {
          const haloPulse = (animTime * 1.4 + (isCore ? 0.3 : 0.7)) % 1;
          const haloR = baseR + 4 + haloPulse * (8 + primMag * 12);
          ctx.beginPath();
          ctx.arc(hx, hy, haloR, 0, Math.PI * 2);
          ctx.strokeStyle = (e.primEffBps ?? 0) >= 2 ? pal.warn : (e.primEffBps ?? 0) <= -2 ? pal.blue : col;
          ctx.globalAlpha = (1 - haloPulse) * (isSel ? 0.75 : 0.45);
          ctx.lineWidth = isSel ? 2 : 1.3;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        // 6e. Ana Varlık Noktası
        ctx.beginPath();
        ctx.arc(hx, hy, baseR, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.lineWidth = isSel || isHov ? 2.4 : 1.4;
        ctx.strokeStyle = isSel ? pal.accent : pal.isLight ? '#ffffff' : '#0b0d12';
        ctx.stroke();

        // Etiket
        const showLabel = isSel || isCore || isHov || scope !== 'all';
        if (showLabel) {
          ctx.font = `${isSel || isCore ? '700 11px' : '600 9.5px'} ${pal.mono}`;
          ctx.textAlign = hx > padL + plotW - 90 ? 'right' : 'left';
          const lx = hx > padL + plotW - 90 ? hx - baseR - 6 : hx + baseR + 6;
          const ly = hy + 3.5;
          const txt = isSel || isCore ? `${m.ticker} · ${e.shortLabel}` : m.ticker;
          const tw = ctx.measureText(txt).width;
          const rx = ctx.textAlign === 'right' ? lx - tw - 4 : lx - 4;
          ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.85)' : 'rgba(10,12,16,0.78)';
          ctx.fillRect(rx, ly - 10, tw + 8, 13.5);
          ctx.fillStyle = isSel ? pal.accent : isCore ? pal.text : pal.muted;
          ctx.fillText(txt, lx, ly);
        }

        hitNodes.push({ id: m.id, m, e, x: hx, y: hy, r: baseR + 7 });
      }

      nodesRef.current = hitNodes;
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [projected, selectedId, windowMin, primGravity, playing, scope]);

  // Fare etkileşimi (hover + tıklama)
  const findNodeAt = (evt) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = evt.clientX - rect.left;
    const my = evt.clientY - rect.top;
    let best = null;
    let bestD = Infinity;
    for (const n of nodesRef.current) {
      const d = Math.hypot(mx - n.x, my - n.y);
      if (d <= n.r + 6 && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best ? { ...best, mx, my } : null;
  };

  if (!data) {
    return (
      <p className="loading">
        {status === 'error' ? 'Radar sunucusuna ulaşılamadı.' : 'Evrim Haritası verileri yükleniyor...'}
      </p>
    );
  }

  const selM = selectedEntry?.m;
  const selE = selectedEntry?.e;
  const primGaugePct = selE ? clamp(((selE.primEffBps ?? 0) + 30) / 60, 0, 1) * 100 : 50;
  const spotGaugePct =
    selE && fin(selE.spotSpreadBps) ? clamp(((selE.spotSpreadBps + simPrimDelta) + 30) / 60, 0, 1) * 100 : null;

  return (
    <div className="radar evo-screen">
      {/* Üst Kontrol Şeridi */}
      <div className="evo-bar">
        <div className="evo-core-btns" role="group" aria-label="Öncelikli varlık seç">
          {['xyz100', 'sp500', 'gold'].map((id) => {
            const m = data.markets.find((x) => x.id === id);
            if (!m?.evo) return null;
            return (
              <button
                key={id}
                type="button"
                className={`rd-focuschip ${selectedId === id ? 'active' : ''}`}
                onClick={() => handleSelect(id)}
              >
                <MarketLogo id={m.id} ticker={m.ticker} coin={m.coin} size={14} />
                <b>{m.ticker}</b>
                <span className={`rd-pill ${m.evo.tone || 'flat'}`}>{m.evo.shortLabel}</span>
              </button>
            );
          })}
        </div>

        <span className="sep">|</span>

        <div className="rd-fbtns" role="group" aria-label="Kapsam">
          {[
            ['core', '★ Öncelikli (3)'],
            ['leaders', 'Liderler (11)'],
            ['all', 'Tümü'],
          ].map(([id, lbl]) => (
            <button key={id} type="button" className={`rd-fbtn ${scope === id ? 'active' : ''}`} onClick={() => setScope(id)}>
              {lbl}
            </button>
          ))}
        </div>

        <div className="rd-fbtns" role="group" aria-label="İz süresi">
          {[15, 30, 60].map((w) => (
            <button key={w} type="button" className={`rd-fbtn ${windowMin === w ? 'active' : ''}`} onClick={() => setWindowMin(w)}>
              {w}dk
            </button>
          ))}
        </div>

        <div className="rd-fbtns" role="group" aria-label="Ağırlık modu">
          {[
            ['balanced', 'Dengeli'],
            ['prim', 'Prim Odaklı'],
            ['oi', 'OI Odaklı'],
          ].map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              className={`rd-fbtn ${weightMode === id ? 'active' : ''}`}
              onClick={() => setWeightMode(id)}
              title="Eksendeki Funding, Prim ve OI ağırlığını değiştir"
            >
              {lbl}
            </button>
          ))}
        </div>

        <span className="rd-spacer" />

        <button
          type="button"
          className={`textbtn ${primGravity ? 'on' : ''}`}
          onClick={() => setPrimGravity((v) => !v)}
          title="Aşırı prim/iskontoda spota geri çekim kuvvetini grafikte göster"
        >
          Prim Çekimi: {primGravity ? 'Açık' : 'Kapalı'}
        </button>

        <button type="button" className="textbtn" onClick={() => setPlaying((v) => !v)}>
          {playing ? '⏸ Duraklat' : '▶ Canlı'}
        </button>
      </div>

      {/* Ana 2 Sütunlu Tek Ekran */}
      <div className="evo-main">
        {/* Sol: 60fps Animasyonlu Faz Uzayı Canvas */}
        <div
          ref={wrapRef}
          className="evo-canvas-wrap"
          onMouseMove={(e) => {
            const hit = findNodeAt(e);
            hoveredIdRef.current = hit?.id || null;
            setHovered(hit);
          }}
          onMouseLeave={() => {
            hoveredIdRef.current = null;
            setHovered(null);
          }}
          onClick={(e) => {
            const hit = findNodeAt(e);
            if (hit) handleSelect(hit.id);
          }}
        >
          <canvas ref={canvasRef} className="evo-canvas" />

          <div className="evo-canvas-badge">
            <span>● CANLI FAZ UZAYI</span>
            <span className="dim">Halka = Prim/İskonto · Ok = 15dk Evrim</span>
          </div>

          {hovered ? (
            <div
              className="evo-tooltip"
              style={{
                left: Math.min(hovered.mx + 14, (wrapRef.current?.clientWidth || 600) - 230),
                top: Math.max(10, hovered.my - 14),
              }}
            >
              <div className="evo-tt-h">
                <MarketLogo id={hovered.m.id} ticker={hovered.m.ticker} coin={hovered.m.coin} size={15} />
                <b>{hovered.m.ticker}</b>
                <span>{fmtPx(hovered.m.px)}</span>
                <span className={`rd-pill ${hovered.e.tone}`}>{hovered.e.shortLabel}</span>
              </div>
              <div className="evo-tt-row">
                <span>Devam %{hovered.e.contProb}</span>
                <span>Zıtlaşma %{hovered.e.revProb}</span>
              </div>
              <div className="evo-tt-row dim">
                <span>Prim {fmtBps(hovered.e.primEffBps)} bps</span>
                <span>OI 15dk {fmtPct(hovered.m.w[15]?.oi, 2)}</span>
                <span>Fund {fmtPct(hovered.m.fundApr, 1)}</span>
              </div>
            </div>
          ) : null}
        </div>

        {/* Sağ: Evrim Kararı + Prim/Makas Etkileşimi + 3'lü Senkron İz */}
        <aside className="evo-side">
          {selM && selE ? (
            <>
              {/* 1. Seçili Varlık Evrim Kartı */}
              <div className={`evo-card evo-verdict-card ${selE.tone}`}>
                <div className="evo-vcard-h">
                  <div className="tk-cell">
                    <MarketLogo id={selM.id} ticker={selM.ticker} coin={selM.coin} size={22} />
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <b style={{ fontSize: 14, color: 'var(--ticker)' }}>{selM.ticker}</b>
                        <span style={{ fontWeight: 700 }}>{fmtPx(selM.px)}</span>
                        <span className={sgnCls(selM.w[15]?.ret)}>{fmtPct(selM.w[15]?.ret, 2)} (15dk)</span>
                      </div>
                      <div className="dim" style={{ fontSize: 10 }}>
                        {selM.name} · OI {fmtCompact(selM.oiUsd)} · Rejim: {selM.regime[15]?.label}
                      </div>
                    </div>
                  </div>
                </div>

                <div className={`evo-big-verdict ${selE.tone}`}>{selE.label}</div>

                {/* Devam vs Zıtlaşma Olasılık Barı */}
                <div className="evo-prob">
                  <div className="evo-prob-lbls">
                    <span className="up">▶ Hareket Devam: %{selE.contProb}</span>
                    <span className="rd-warn">↺ Zıtlaşma / Bitiş: %{selE.revProb}</span>
                  </div>
                  <div className="evo-prob-bar">
                    <div className="evo-prob-cont" style={{ width: `${selE.contProb}%` }} />
                    <div className="evo-prob-rev" style={{ width: `${selE.revProb}%` }} />
                  </div>
                </div>

                <p className="evo-reason">{selE.reason}</p>

                <div className="evo-flags">
                  {selE.divOi ? <span className="rd-pill down2">⚠ Fiyat–OI Zıtlaşması</span> : null}
                  {selE.divFlow ? <span className="rd-pill down2">⚠ Taker CVD Zıtlaşması</span> : null}
                  {selE.divPrim ? <span className="rd-pill warn">⚠ Fiyat–Prim Zıtlaşması</span> : null}
                  {selE.primStretched ? <span className="rd-pill warn">🔥 Aşırı Prim/Funding</span> : null}
                  {!selE.divOi && !selE.divFlow && !selE.primStretched ? (
                    <span className="rd-pill up3">✓ OI, Akış & Prim Uyumlu</span>
                  ) : null}
                </div>
              </div>

              {/* 2. Prim & Makas Etkileşimi + Canlı Simülatör */}
              <div className="evo-card">
                <div className="evo-card-t">
                  <span>
                    Prim & Makas Etkileşimi (HL Perp ↔ {selE.spotRefLabel})
                    {selE.spotClosed ? (
                      <span className="rd-pill warn" style={{ marginLeft: 6, fontSize: 9.5 }} title="Vadeli/spot borsa şu an kapalı — etkin primde yalnızca canlı HL Oracle baz alındı">
                        KAPALI · {selE.spotClosedLabel || 'Cuma Kapanışı'}
                      </span>
                    ) : null}
                  </span>
                  <span className={`rd-pill ${selE.primEffBps >= 8 ? 'warn' : selE.primEffBps <= -8 ? 'up2' : 'flat'}`}>
                    Etkin Prim: {fmtBps(selE.primEffBps)} bps
                  </span>
                </div>

                <div className="evo-gauge-wrap">
                  <div className="evo-gauge-scale">
                    <span>-30bp İskonto</span>
                    <span>0 Adil Değer</span>
                    <span>+30bp Prim</span>
                  </div>
                  <div className="evo-gauge">
                    <span className="evo-gauge-mid" />
                    <span
                      className={`evo-gauge-dot ${(selE.primEffBps ?? 0) >= 0 ? 'warn' : 'blue'}`}
                      style={{ left: `${primGaugePct}%` }}
                      title={`Etkin Prim: ${fmtBps(selE.primEffBps)} bps`}
                    />
                    {!selE.spotClosed && spotGaugePct != null ? (
                      <span
                        className="evo-gauge-spot"
                        style={{ left: `${spotGaugePct}%` }}
                        title={`${selE.spotRefLabel} farkı: ${fmtBps((selE.spotSpreadBps ?? 0) + simPrimDelta)} bps`}
                      />
                    ) : null}
                  </div>
                </div>

                <div className="evo-kvgrid">
                  <div>
                    <span className="dim">Oracle Basis</span>
                    <b className={sgnCls(selE.basisBps)}>
                      {fmtBps(selE.basisBps)} bps <small className="dim">z{fin(selM.basisZ) ? selM.basisZ.toFixed(1) : '—'}</small>
                    </b>
                  </div>
                  <div>
                    <span className="dim">
                      {selE.spotRefLabel} {selE.spotClosed ? '(Kapalı · Cuma)' : 'Fark'}
                    </span>
                    <b className={selE.spotClosed ? 'dim' : sgnCls(selE.spotSpreadBps)}>
                      {fin(selE.spotSpreadBps) ? `${fmtBps(selE.spotSpreadBps)} bps` : '—'}
                      {fin(selE.spotSpreadUsd) ? ` (${selE.spotSpreadUsd >= 0 ? '+' : '-'}$${Math.abs(selE.spotSpreadUsd).toFixed(2)})` : ''}
                    </b>
                  </div>
                  <div>
                    <span className="dim">Funding → Sonraki</span>
                    <b>
                      {fmtPct(selM.fundApr, 1)} → <span className={sgnCls(selM.nextFundApr)}>{fmtPct(selM.nextFundApr, 1)}</span>
                    </b>
                  </div>
                  <div>
                    <span className="dim">Prim Çekim Kuvveti</span>
                    <b className={sgnCls(selE.primPull, 3)}>
                      {selE.primPull <= -4
                        ? `↘ Aşağı (${selE.primPull})`
                        : selE.primPull >= 4
                        ? `↗ Yukarı (+${selE.primPull})`
                        : '→ Dengede'}
                    </b>
                  </div>
                </div>

                {/* Etkileşimli Prim Stres Testi Slider */}
                <div className="evo-sim">
                  <div className="evo-sim-h">
                    <span>Prim Stres Testi (Ne Olursa Zıtlaşır?):</span>
                    <b className={simPrimDelta !== 0 ? 'rd-warn' : 'dim'}>
                      {simPrimDelta === 0 ? 'Canlı Veri' : `${simPrimDelta > 0 ? '+' : ''}${simPrimDelta} bps simüle`}
                    </b>
                    {simPrimDelta !== 0 ? (
                      <button type="button" className="rd-fbtn" onClick={() => setSimPrimDelta(0)}>
                        Sıfırla
                      </button>
                    ) : null}
                  </div>
                  <input
                    type="range"
                    min={-25}
                    max={25}
                    step={1}
                    value={simPrimDelta}
                    onChange={(e) => setSimPrimDelta(Number(e.target.value))}
                    aria-label="Prim farkı stres testi"
                  />
                </div>
              </div>

              {/* 3. Senkronize 3'lü İz: Fiyat · OI · Prim */}
              <div className="evo-card">
                <div className="evo-card-t">
                  <span>Senkron 3'lü İz (Fiyat · OI · Prim · son {selM.spark?.flowSpanMin || 60}dk)</span>
                </div>
                <div className="evo-tracks">
                  <MiniTrack
                    title="Fiyat"
                    points={selM.spark?.px}
                    color="var(--up)"
                    valueText={fmtPx(selM.px)}
                    valueCls={sgnCls(selM.w[60]?.ret)}
                  />
                  <MiniTrack
                    title="Open Interest"
                    points={selM.spark?.oi}
                    color="var(--blue)"
                    valueText={fmtPct(selM.w[15]?.oi, 2)}
                    valueCls={sgnCls(selM.w[15]?.oi)}
                  />
                  <MiniTrack
                    title="Prim (bps)"
                    points={selM.spark?.prim}
                    color="var(--warn)"
                    zero
                    valueText={`${fmtBps(selE.basisBps)} bp`}
                    valueCls={sgnCls(selE.basisBps)}
                  />
                </div>
              </div>

              {/* 4. Hızlı Geçiş: Öncelikli 3'lü + Zıtlaşma Radarındakiler */}
              <div className="evo-card evo-quick">
                <div className="evo-card-t">
                  <span>Öncelikli & En Yüksek Dönüş / Zıtlaşma Adayları</span>
                </div>
                <div className="evo-qlist">
                  {quickList.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`evo-qrow ${m.id === selectedId ? 'active' : ''}`}
                      onClick={() => handleSelect(m.id)}
                    >
                      <span className="tk-cell">
                        <MarketLogo id={m.id} ticker={m.ticker} coin={m.coin} size={14} />
                        <b className="rd-tk">{m.ticker}</b>
                      </span>
                      <span className={sgnCls(m.evo.primEffBps)}>{fmtBps(m.evo.primEffBps)}bp</span>
                      <span className={`rd-pill ${m.evo.tone}`}>{m.evo.shortLabel}</span>
                      <span className="dim">D:{m.evo.contProb}% / Z:{m.evo.revProb}%</span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
