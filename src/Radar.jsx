import { Fragment, useEffect, useMemo, useState } from 'react';
import { fmtPx, fmtPct, fmtCompact, fmtClock } from './format.js';
import MarketLogo from './MarketLogo.jsx';

// ───────────────────────── paylaşılan canlı veri deposu ─────────────────────────
let radarState = { data: null, status: 'connecting' };
const radarSubs = new Set();
let radarStarted = false;

function notifyRadar() {
  for (const fn of radarSubs) fn();
}

function ensureRadarStarted() {
  if (radarStarted || typeof window === 'undefined') return;
  radarStarted = true;
  let es = null;
  let lastPushAt = 0;

  const fetchOnce = async () => {
    try {
      const r = await fetch('/api/radar', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      radarState = {
        data: j,
        status: Date.now() - lastPushAt < 3500 ? 'live' : 'polling',
      };
      notifyRadar();
    } catch {
      if (!radarState.data) {
        radarState = { ...radarState, status: 'error' };
        notifyRadar();
      }
    }
  };

  const openStream = () => {
    if (typeof EventSource === 'undefined' || es) return;
    try {
      const stream = new EventSource('/api/radar/stream');
      es = stream;
      stream.onmessage = (e) => {
        try {
          const j = JSON.parse(e.data);
          lastPushAt = Date.now();
          radarState = { data: j, status: 'live' };
          notifyRadar();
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

export function useRadar() {
  const [, setTick] = useState(0);
  useEffect(() => {
    ensureRadarStarted();
    const fn = () => setTick((t) => t + 1);
    radarSubs.add(fn);
    return () => radarSubs.delete(fn);
  }, []);
  return radarState;
}

// ───────────────────────── küçük bileşenler ─────────────────────────
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const sgnCls = (x, eps = 0) => (!fin(x) ? 'dim' : x > eps ? 'up' : x < -eps ? 'down' : 'flat');

function fmtUsdS(x) {
  if (!fin(x)) return '—';
  const s = fmtCompact(Math.abs(x));
  return (x > 0 ? '+' : x < 0 ? '-' : '') + s;
}
function fmtBps(x, d = 1) {
  if (!fin(x)) return '—';
  return `${x > 0 ? '+' : ''}${x.toFixed(d)}`;
}

function Spark({ points, width = 56, height = 20, color, zero = false }) {
  const pts = (points || []).map((v, i) => [i, v]).filter(([, v]) => fin(v));
  if (pts.length < 2) return <svg width={width} height={height} className="rd-spark" aria-hidden="true" />;
  let min = Math.min(...pts.map((p) => p[1]));
  let max = Math.max(...pts.map((p) => p[1]));
  if (zero) {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  const span = max - min || 1;
  const n = (points || []).length - 1 || 1;
  const x = (i) => (i / n) * (width - 2) + 1;
  const y = (v) => height - 2 - ((v - min) / span) * (height - 4);
  const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1][1];
  const first = pts[0][1];
  const stroke = color || (last >= first ? 'var(--up)' : 'var(--down)');
  return (
    <svg width={width} height={height} className="rd-spark" aria-hidden="true">
      {zero ? <line x1="0" x2={width} y1={y(0)} y2={y(0)} stroke="var(--border)" strokeDasharray="2 2" /> : null}
      <path d={d} fill="none" stroke={stroke} strokeWidth="1.4" />
    </svg>
  );
}

// −1…+1 merkezli bar
function DivBar({ v, width = 42, title }) {
  const val = fin(v) ? Math.max(-1, Math.min(1, v)) : null;
  const half = width / 2;
  const w = val == null ? 0 : Math.abs(val) * half;
  return (
    <span className="rd-divbar" style={{ width }} title={title}>
      <span className="rd-divbar-mid" />
      {val != null ? (
        <span
          className={`rd-divbar-fill ${val >= 0 ? 'up' : 'down'}`}
          style={{ left: val >= 0 ? half : half - w, width: Math.max(1, w) }}
        />
      ) : null}
    </span>
  );
}

function RegimePill({ r }) {
  if (!r) return <span className="rd-pill dim">—</span>;
  const conf = r.confirm === true ? ' ✓' : r.confirm === false ? ' ✗' : '';
  return (
    <span
      className={`rd-pill ${r.tone || 'flat'}`}
      title={`Güç ${Math.round((r.strength || 0) * 100)}%${r.confirm === true ? ' · taker akışı teyit ediyor' : r.confirm === false ? ' · taker akışı ters (zayıf)' : ''}${r.partial ? ' · geçici ısınma penceresi' : ''}`}
      style={{ opacity: r.code === 'WARM' ? 0.6 : 0.55 + 0.45 * (r.strength || 0) }}
    >
      {r.label}
      {conf}
    </span>
  );
}

function BiasCell({ b }) {
  if (!b || b.score == null) return <span className="rd-bias dim">—</span>;
  const cls = b.score >= 15 ? 'up' : b.score <= -15 ? 'down' : 'flat';
  return (
    <span className={`rd-bias ${cls}`} title={`Skor ${b.score} · güven %${b.conf}`}>
      <b>{b.label}</b>
      <small>
        {b.score > 0 ? '+' : ''}
        {b.score} · %{b.conf}
      </small>
    </span>
  );
}

function CrowdMeter({ v }) {
  if (!fin(v)) return <span className="dim">—</span>;
  return (
    <span className="rd-crowd" title={`Crowding ${v} (−100 short kalabalık … +100 long kalabalık)`}>
      <DivBar v={v / 100} width={28} />
      <span className={`rd-crowd-n ${v >= 40 ? 'up' : v <= -40 ? 'down' : ''}`}>{v > 0 ? `+${v}` : v}</span>
    </span>
  );
}

function RiskCell({ risk }) {
  if (!risk || !risk.side || risk.value < 5) return <span className="dim">—</span>;
  const hot = risk.value >= 45 ? 'hot' : risk.value >= 25 ? 'warm' : '';
  return (
    <span className={`rd-risk ${risk.side} ${hot}`} title={risk.side === 'long' ? 'Long tasfiye riski' : 'Short squeeze riski'}>
      {risk.side === 'long' ? 'L-TASF' : 'S-SQZ'} %{risk.value}
    </span>
  );
}

const REG_ORDER = [
  ['LONG_BUILD', 'Long kuruluyor', 'up'],
  ['SHORT_COVER', 'Short kapanıyor', 'up2'],
  ['ACCUM_long', 'Long birikiyor', 'warn'],
  ['ACCUM_short', 'Short birikiyor', 'warn'],
  ['LONG_UNWIND', 'Long çözülüyor', 'down2'],
  ['SHORT_BUILD', 'Short kuruluyor', 'down'],
];

function GroupCard({ g }) {
  const tone =
    g.headline.includes('LONG') || g.headline.includes('YUKARI')
      ? 'up'
      : g.headline.includes('SHORT') || g.headline.includes('AŞAĞI')
      ? 'down'
      : 'flat';
  return (
    <div className={`rd-gcard ${tone} ${g.id === 'core' ? 'core' : ''}`}>
      <div className="rd-gtitle">
        {g.id === 'core' ? '★ ' : ''}
        {g.title} <span className="dim">({g.n})</span>
      </div>
      <div className={`rd-headline ${tone}`}>{g.headline}</div>
      <div className="rd-gnet">
        <span className="dim">Net pozisyonlanma 15dk</span>
        <DivBar v={g.net / 100} width={120} />
        <b className={sgnCls(g.net, 5)}>{g.net > 0 ? `+${g.net}` : g.net}</b>
      </div>
      <div className="rd-gchips">
        {REG_ORDER.map(([code, label, t]) =>
          g.r15[code] ? (
            <span key={code} className={`rd-pill ${t}`}>
              {label} {g.r15[code]}
            </span>
          ) : null
        )}
      </div>
      <div className="rd-gstats">
        <span>
          Bias 15dk <b className={sgnCls(g.bias15, 10)}>{fin(g.bias15) ? (g.bias15 > 0 ? `+${g.bias15}` : g.bias15) : '—'}</b>
        </span>
        <span>
          Bias 60dk <b className={sgnCls(g.bias60, 10)}>{fin(g.bias60) ? (g.bias60 > 0 ? `+${g.bias60}` : g.bias60) : '—'}</b>
        </span>
        <span>
          Crowding <b className={sgnCls(g.crowd, 30)}>{fin(g.crowd) ? (g.crowd > 0 ? `+${g.crowd}` : g.crowd) : '—'}</b>
        </span>
        <span>
          CVD 15dk <b className={sgnCls(g.cvd15)}>{fmtUsdS(g.cvd15)}</b>
        </span>
      </div>
      <div className="rd-gstats rd-gcounts">
        <span className="up">Long {g.longCount ?? 0}</span>
        <span className="dim">·</span>
        <span className="down">Short {g.shortCount ?? 0}</span>
        <span className="dim">·</span>
        <span className="rd-warn">Çözülme/Squeeze {g.unwindCount ?? 0}</span>
      </div>
    </div>
  );
}

function CrossAssetStrip({ items, onSelect }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <div className="rd-xstrip">
      {items.map((x) => {
        if (x.kind === 'macro') {
          return (
            <div key={x.id} className="rd-xcard">
              <div className="rd-xhead">
                <span className="rd-xtitle">
                  <MarketLogo id="dxy" ticker="DXY" size={15} />
                  <span>{x.title}</span>
                </span>
                <span className={`rd-pill ${x.btcBias15 >= 15 ? 'up3' : x.btcBias15 <= -15 ? 'down3' : 'flat'}`}>
                  BTC Bias {fin(x.btcBias15) ? (x.btcBias15 > 0 ? `+${x.btcBias15}` : x.btcBias15) : '—'}
                </span>
              </div>
              <div className="rd-xrows">
                <span>
                  DXY <b>{fmtPx(x.dxyPx)}</b> <small className={sgnCls(x.dxyChg1d)}>{fmtPct(x.dxyChg1d, 2)}</small>
                </span>
                <span>
                  BTCUSD <b>{fmtPx(x.btcPx)}</b> <small className={sgnCls(x.btcRet15)}>{fmtPct(x.btcRet15, 2)}</small>
                </span>
              </div>
              <div className="rd-xnote">{x.note}</div>
            </div>
          );
        }
        const spreadBps = x.vsSpotBps ?? x.vsOracleBps;
        const spreadCls = sgnCls(spreadBps, 2);
        const logoId = x.marketId || x.id;
        return (
          <div
            key={x.id}
            className={`rd-xcard ${x.priority ? 'priority' : ''}`}
            onClick={x.marketId && onSelect ? () => onSelect(x.marketId) : undefined}
            title={x.marketId ? `${x.title} detay analizini aç` : undefined}
          >
            <div className="rd-xhead">
              <span className="rd-xtitle">
                <MarketLogo id={logoId} ticker={x.perpLabel} size={16} />
                <span>{x.title}</span>
              </span>
              <span className={`rd-pill ${spreadBps != null && spreadBps >= 8 ? 'up' : spreadBps != null && spreadBps <= -8 ? 'down' : 'flat'}`}>
                {fin(spreadBps) ? `${fmtBps(spreadBps)} bps` : '—'}
                {fin(x.vsSpotUsd) ? ` (${x.vsSpotUsd >= 0 ? '+' : '-'}$${Math.abs(x.vsSpotUsd).toFixed(2)})` : ''}
              </span>
            </div>
            <div className="rd-xrows">
              <span>
                {x.perpLabel} <b>{fmtPx(x.perpPx)}</b>
              </span>
              <span>
                {x.refLabel} <b>{fmtPx(x.refPx)}</b>
              </span>
              <span>
                15dk <b className={sgnCls(x.ret15)}>{fmtPct(x.ret15, 2)}</b>
              </span>
            </div>
            <div className="rd-xnote rd-xfoot">
              <span>
                <span className={spreadCls}>{x.note}</span>
                {fin(x.vsOracleBps) && x.vsSpotBps != null ? <span className="dim"> · Oracle {fmtBps(x.vsOracleBps)} bps</span> : null}
                {fin(x.futBasisBps) ? <span className="dim"> · COMEX {fmtBps(x.futBasisBps)} bps</span> : null}
              </span>
              {x.verdict?.label ? <span className={`rd-pill ${x.verdict.tone || 'flat'}`}>{x.verdict.label}</span> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CompBars({ title, b }) {
  if (!b) return null;
  return (
    <div className="rd-comp">
      <div className="rd-comp-title">
        {title}: <BiasCell b={b} />
      </div>
      {b.comps.map((c) => (
        <div key={c.name} className="rd-comp-row">
          <span className="rd-comp-name">
            {c.name} <span className="dim">×{c.w}</span>
          </span>
          <DivBar v={c.v} width={110} />
          <span className={`rd-comp-v ${sgnCls(c.v, 0.05)}`}>{c.v == null ? 'veri yok' : c.v.toFixed(2)}</span>
        </div>
      ))}
    </div>
  );
}

// Sağdan açılan detay paneli (tabloyu kaydırmadan derin analiz)
function DetailDrawer({ m, validation, onClose }) {
  useEffect(() => {
    if (!m) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [m, onClose]);

  if (!m) return null;
  const v15 = validation?.perId?.[`${m.id}:15`];
  const v60 = validation?.perId?.[`${m.id}:60`];
  const flowSpan = m.spark?.flowSpanMin || 60;

  return (
    <div className="rd-drawer-backdrop" onClick={onClose}>
      <aside className="rd-drawer" onClick={(e) => e.stopPropagation()} aria-label={`${m.ticker} detay analizi`}>
        <div className="rd-drawer-head">
          <div className="rd-drawer-id">
            <MarketLogo id={m.id} ticker={m.ticker} coin={m.coin} size={22} />
            <div>
              <div className="rd-drawer-tk">
                <span>{m.ticker}</span>
                <span className="rd-drawer-px">{fmtPx(m.px)}</span>
                <span className={`rd-pill ${m.verdict?.tone || 'flat'}`}>{m.verdict?.label || 'DENGEDE / İZLE'}</span>
              </div>
              <div className="dim" style={{ fontSize: 10.5 }}>
                {m.name} · {m.coin} · 24s {fmtPct(m.chg24, 2)} · OI {fmtCompact(m.oiUsd)}
              </div>
            </div>
          </div>
          <button type="button" className="textbtn" onClick={onClose} aria-label="Detayı kapat">
            ✕ Kapat
          </button>
        </div>

        <div className="rd-drawer-body">
          <p className="rd-story">{m.story}</p>

          <div className="rd-drawer-charts">
            <div>
              <div className="rd-chart-t">Fiyat · 60dk</div>
              <Spark points={m.spark?.px} width={150} height={46} />
            </div>
            <div>
              <div className="rd-chart-t">OI (USD) · {flowSpan}dk</div>
              <Spark points={m.spark?.oi} width={150} height={46} color="var(--blue)" />
            </div>
            <div>
              <div className="rd-chart-t">CVD · {flowSpan}dk</div>
              <Spark points={m.spark?.cvd} width={150} height={46} zero />
            </div>
          </div>

          <table className="rd-wtable">
            <thead>
              <tr>
                <th>Pencere</th>
                <th>Fiyat</th>
                <th>z</th>
                <th>OI</th>
                <th>z</th>
                <th>CVD</th>
                <th>Akış</th>
                <th>Rejim</th>
              </tr>
            </thead>
            <tbody>
              {['5', '15', '60'].map((W) => {
                const w = m.w[W];
                return (
                  <tr key={W}>
                    <td>{W}dk</td>
                    <td className={sgnCls(w.ret)}>{fmtPct(w.ret, 2)}</td>
                    <td className={sgnCls(w.retZ, 0.6)}>{fin(w.retZ) ? w.retZ.toFixed(1) : '—'}</td>
                    <td className={sgnCls(w.oi)}>
                      {fmtPct(w.oi, 2)}
                      {w.oiPartial && fin(w.oi) ? <small className="dim"> ~{Math.max(1, Math.round(w.oiSpanMin))}d</small> : null}
                    </td>
                    <td className={sgnCls(w.oiZ, 0.6)}>{fin(w.oiZ) ? w.oiZ.toFixed(1) : '—'}</td>
                    <td className={sgnCls(w.cvd)}>{fmtUsdS(w.cvd)}</td>
                    <td className={sgnCls(w.flow, 0.05)}>{fin(w.flow) ? `${Math.round(w.flow * 100)}` : '—'}</td>
                    <td>
                      <RegimePill r={m.regime[W]} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="rd-drawer-comps">
            <CompBars title="15dk Eğilim" b={m.bias[15]} />
            <CompBars title="60dk Eğilim" b={m.bias[60]} />
          </div>

          <div className="rd-kv">
            <span>
              Fiyatlama: <span className={`rd-pill ${m.pricing?.tone || 'flat'}`}>{m.pricing?.label || 'ADİL DEĞER'}</span> · Basis{' '}
              <b className={sgnCls(m.basisBps)}>{fmtBps(m.basisBps)} bps</b> (z {fin(m.basisZ) ? m.basisZ.toFixed(1) : '—'}) · HL Prim{' '}
              <b className={sgnCls(m.premBps)}>{fmtBps(m.premBps)} bps</b>
            </span>
            <span>
              Funding APR <b>{fmtPct(m.fundApr, 1)}</b> · Sonraki{' '}
              <b className={sgnCls(m.nextFundApr)}>{fmtPct(m.nextFundApr, 1)}</b> · 24s ort {fmtPct(m.fund24Apr, 1)} · Δ15dk{' '}
              {fmtPct(m.fundVelApr, 2)}
            </span>
            <span>
              Impact Skew: <b className={sgnCls(m.impactSkewBps)}>{fmtBps(m.impactSkewBps, 2)} bps</b> · Defter ±%0.3: alış{' '}
              {fmtCompact(m.bookBidUsd)} / satış {fmtCompact(m.bookAskUsd)} · spread {fmtBps(m.spreadBps, 2)} bps
            </span>
            <span>
              Crowding parçaları: funding {m.crowdParts?.fund ?? '—'} · prim {m.crowdParts?.prem ?? '—'} · OI {m.crowdParts?.oi ?? '—'}
            </span>
            <span>
              Geçmiş isabet: 15dk {v15 ? `%${v15.hit} (${v15.n})` : '—'} · 60dk {v60 ? `%${v60.hit} (${v60.n})` : '—'}
            </span>
          </div>
        </div>
      </aside>
    </div>
  );
}

function RadarStatusBar({ data, status, children }) {
  const uptimeMin = Math.round((data.now - data.startedAt) / 60_000);
  const oiReady = data.markets.filter((m) => m.oiReady).length;
  return (
    <div className="rd-topbar">
      <span className={`status ${status === 'live' ? 'live' : 'polling'}`}>
        RADAR {status === 'live' ? 'CANLI (1sn)' : status === 'polling' ? 'POLLING' : status.toUpperCase()}
      </span>
      <span className="sep">·</span>
      <span className={data.ws === 'live' ? 'status live' : 'status polling'}>HL WS {data.ws === 'live' ? 'BAĞLI' : data.ws}</span>
      <span className="sep">·</span>
      <span title="Sunucu tarafında 5 sn örnekleme, 60 dk OI penceresi için yeterli geçmiş">
        OI: {oiReady}/{data.markets.length}
      </span>
      <span className="sep">·</span>
      <span>{uptimeMin} dk</span>
      <span className="sep">·</span>
      <span>{fmtClock(data.now)}</span>
      {children}
    </div>
  );
}

const SORTS = [
  { id: 'default', label: 'Sıra: Varsayılan' },
  { id: 'b15', label: 'Sıra: |Bias 15dk|' },
  { id: 'b60', label: 'Sıra: |Bias 60dk|' },
  { id: 'risk', label: 'Sıra: Squeeze/Tasfiye Riski' },
  { id: 'crowd', label: 'Sıra: |Crowding|' },
  { id: 'oi15', label: 'Sıra: |OI Δ15dk z|' },
];

const FILTERS = [
  { id: 'all', label: 'Tümü' },
  { id: 'long', label: "Long'a Geçenler" },
  { id: 'short', label: "Short'a Dönenler" },
  { id: 'unwind', label: 'Çözülen / Squeeze' },
  { id: 'risk', label: 'Yüksek Risk' },
];

// ───────────────────────── EKRAN 1: CANLI POZİSYON RADARI (TAM EKRAN TABLO) ─────────────────────────
export default function RadarView({ q = '', onNavigate }) {
  const { data, status } = useRadar();
  const [selectedId, setSelectedId] = useState(null);
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set(['other']));
  const [sort, setSort] = useState('default');
  const [modeFilter, setModeFilter] = useState('all');

  const rows = useMemo(() => {
    if (!data) return [];
    const ql = q.trim().toLowerCase();
    let rs = data.markets.filter((m) => {
      if (ql && !`${m.ticker} ${m.name} ${m.coin} ${m.verdict?.label || ''}`.toLowerCase().includes(ql)) return false;
      if (modeFilter === 'long') return m.verdict?.group === 'long';
      if (modeFilter === 'short') return m.verdict?.group === 'short';
      if (modeFilter === 'unwind') return m.verdict?.group === 'unwind';
      if (modeFilter === 'risk') return (m.risk?.value || 0) >= 25;
      return true;
    });
    const abs = (x) => (fin(x) ? Math.abs(x) : -1);
    if (sort === 'b15') rs = [...rs].sort((a, b) => abs(b.bias[15].score) - abs(a.bias[15].score));
    if (sort === 'b60') rs = [...rs].sort((a, b) => abs(b.bias[60].score) - abs(a.bias[60].score));
    if (sort === 'risk') rs = [...rs].sort((a, b) => (b.risk?.value || 0) - (a.risk?.value || 0));
    if (sort === 'crowd') rs = [...rs].sort((a, b) => abs(b.crowd) - abs(a.crowd));
    if (sort === 'oi15') rs = [...rs].sort((a, b) => abs(b.w[15].oiZ) - abs(a.w[15].oiZ));
    return rs;
  }, [data, q, sort, modeFilter]);

  if (!data) {
    return (
      <p className="loading">
        {status === 'error'
          ? 'Radar sunucusuna ulaşılamadı. Pozisyon Radarı 7/24 Node sunucusu (npm start) gerektirir.'
          : 'Pozisyon Radarı bağlanıyor...'}
      </p>
    );
  }

  const toggleGroup = (gid) =>
    setCollapsedGroups((prev) => {
      const n = new Set(prev);
      if (n.has(gid)) n.delete(gid);
      else n.add(gid);
      return n;
    });

  const selectedMarket = selectedId ? data.markets.find((m) => m.id === selectedId) || null : null;
  const priorityCross = (data.crossAssets || []).filter((x) => x.priority);
  const coreGroup = data.groups.find((g) => g.id === 'core');
  const latestEvent = data.events?.[0] || null;

  const groupsInOrder = data.groups.map((g) => ({ ...g, rows: rows.filter((r) => r.group === g.id) }));
  const flat = sort !== 'default';
  const autoExpand = q.trim().length > 0 || modeFilter !== 'all';

  const renderRow = (m) => {
    const isSel = selectedId === m.id;
    const b15Score = m.bias[15]?.score;
    const rowDir = fin(b15Score) ? (b15Score >= 15 ? 'up' : b15Score <= -15 ? 'down' : 'flat') : 'flat';
    return (
      <tr
        key={m.id}
        className={`rd-row ${rowDir} ${m.group === 'core' ? 'core' : ''} ${isSel ? 'selected' : ''} ${m.stale ? 'stale' : ''}`}
        onClick={() => setSelectedId((cur) => (cur === m.id ? null : m.id))}
        title="Detay grafikleri ve bileşenleri için tıkla"
      >
        <td className="ticker">
          <span className="tk-cell">
            <MarketLogo id={m.id} ticker={m.ticker} coin={m.coin} size={15} />
            <span className="rd-tk">{m.ticker}</span>
          </span>
        </td>
        <td className="num px">{fmtPx(m.px)}</td>
        <td className="rd-sparkcell">
          <Spark points={m.spark?.px} width={36} height={18} />
        </td>
        <td>
          <span className={`rd-pill ${m.verdict?.tone || 'flat'}`}>{m.verdict?.label || 'DENGEDE / İZLE'}</span>
        </td>
        <td>
          <BiasCell b={m.bias[15]} />
        </td>
        <td>
          <BiasCell b={m.bias[60]} />
        </td>
        <td>
          <RegimePill r={m.regime[15]} />
        </td>
        <td>
          <RegimePill r={m.regime[60]} />
        </td>
        <td>
          <CrowdMeter v={m.crowd} />
        </td>
        <td>
          <RiskCell risk={m.risk} />
        </td>
        <td className={`num ${sgnCls(m.w[5].ret)}`}>{fmtPct(m.w[5].ret, 2)}</td>
        <td className={`num ${sgnCls(m.w[15].ret)}`}>{fmtPct(m.w[15].ret, 2)}</td>
        <td className={`num ${sgnCls(m.w[60].ret)}`}>{fmtPct(m.w[60].ret, 2)}</td>
        <td
          className={`num rd-oi ${sgnCls(m.w[15].oi)}`}
          title={
            fin(m.w[15].oiZ)
              ? `z ${m.w[15].oiZ}${m.w[15].oiPartial ? ` (~${m.w[15].oiSpanMin} dk biriken pencere)` : ''}`
              : 'OI geçmişi birikiyor'
          }
        >
          {fmtPct(m.w[15].oi, 2)}
          {m.w[15].oiPartial && fin(m.w[15].oi) ? <small className="dim"> ~{Math.max(1, Math.round(m.w[15].oiSpanMin))}d</small> : null}
        </td>
        <td
          className={`num rd-oi ${sgnCls(m.w[60].oi)}`}
          title={
            fin(m.w[60].oiZ)
              ? `z ${m.w[60].oiZ}${m.w[60].oiPartial ? ` (~${m.w[60].oiSpanMin} dk biriken pencere)` : ''}`
              : 'OI geçmişi birikiyor'
          }
        >
          {fmtPct(m.w[60].oi, 2)}
          {m.w[60].oiPartial && fin(m.w[60].oi) ? <small className="dim"> ~{Math.max(1, Math.round(m.w[60].oiSpanMin))}d</small> : null}
        </td>
        <td
          className={`num ${sgnCls(m.w[15].cvd)}`}
          title={fin(m.w[15].flow) ? `Taker alış payı %${Math.round(((1 + m.w[15].flow) / 2) * 100)}` : ''}
        >
          <span className="rd-cvdcell">
            <span>{fmtUsdS(m.w[15].cvd)}</span>
            <DivBar v={fin(m.w[15].flow) ? m.w[15].flow * 2 : null} width={32} />
          </span>
        </td>
        <td className="ctr" title={fin(m.imb) ? `Defter dengesi ${Math.round(m.imb * 100)}` : ''}>
          <DivBar v={m.imb} width={30} />
        </td>
        <td className={`num ${sgnCls(m.basisBps)}`} title={`Fiyatlama: ${m.pricing?.label || '—'} · HL prim ${fmtBps(m.premBps)} bps`}>
          {fmtBps(m.basisBps)}
          <small className="dim"> z{fin(m.basisZ) ? m.basisZ.toFixed(1) : '—'}</small>
        </td>
        <td
          className="num rd-fund"
          title={`Tahmini sonraki ${fmtPct(m.nextFundApr, 1)} · 24s ort ${fmtPct(m.fund24Apr, 1)} · Δ15dk ${fmtPct(m.fundVelApr, 2)}`}
        >
          {fmtPct(m.fundApr, 1)}
          {fin(m.fundVelApr) && Math.abs(m.fundVelApr) > 0.0005 ? (
            <small className={sgnCls(m.fundVelApr)}>{m.fundVelApr > 0 ? ' ▲' : ' ▼'}</small>
          ) : null}
        </td>
      </tr>
    );
  };

  return (
    <div className="radar rd-screen">
      <RadarStatusBar data={data} status={status}>
        <div className="rd-fbtns" role="group" aria-label="Hızlı senaryo filtresi">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`rd-fbtn ${modeFilter === f.id ? 'active' : ''}`}
              onClick={() => setModeFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <span className="rd-spacer" />
        <select className="select-pill" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sıralama">
          {SORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </RadarStatusBar>

      {/* Kompakt tek satır Öncelikli Şerit (Nasdaq · S&P 500 · Ons Altın + Son Alarm) */}
      <div className="rd-focusbar">
        {coreGroup ? (
          <button
            type="button"
            className={`rd-pulse-pill ${coreGroup.headline.includes('LONG') || coreGroup.headline.includes('YUKARI') ? 'up' : coreGroup.headline.includes('SHORT') || coreGroup.headline.includes('AŞAĞI') ? 'down' : 'flat'}`}
            onClick={() => onNavigate?.('overview')}
            title="Özet & Makas ekranını aç"
          >
            <span>★ ÖNCELİKLİ:</span>
            <b>{coreGroup.headline}</b>
          </button>
        ) : null}

        {priorityCross.map((x) => {
          const spreadBps = x.vsSpotBps ?? x.vsOracleBps;
          return (
            <button
              key={x.id}
              type="button"
              className={`rd-focuschip ${selectedId === x.marketId ? 'active' : ''}`}
              onClick={() => setSelectedId((cur) => (cur === x.marketId ? null : x.marketId))}
              title={`${x.title} · ${x.note} (detay için tıkla)`}
            >
              <MarketLogo id={x.marketId || x.id} ticker={x.perpLabel} size={14} />
              <span className="rd-fck">{x.title}</span>
              <b>{fmtPx(x.perpPx)}</b>
              <span className={sgnCls(spreadBps, 2)}>{fin(spreadBps) ? `${fmtBps(spreadBps)}bp` : ''}</span>
              {x.verdict?.label ? <span className={`rd-pill ${x.verdict.tone || 'flat'}`}>{x.verdict.label}</span> : null}
            </button>
          );
        })}

        <span className="rd-spacer" />

        {latestEvent ? (
          <button
            type="button"
            className={`rd-alertchip rd-alertbtn ${latestEvent.side > 0 ? 'up' : latestEvent.side < 0 ? 'down' : ''}`}
            onClick={() => onNavigate?.('alerts')}
            title="Tüm canlı alarmları aç"
          >
            <span className="rd-warn">⚡</span>
            <MarketLogo id={latestEvent.id} ticker={latestEvent.ticker} size={13} />
            <b>{latestEvent.ticker}</b>
            <span className={latestEvent.side > 0 ? 'up' : latestEvent.side < 0 ? 'down' : ''}>{latestEvent.title}</span>
          </button>
        ) : null}
      </div>

      {/* Tam ekran Radar Tablosu */}
      <div className="rd-tablewrap rd-tablewrap-full">
        <table className="grid rd-table">
          <thead>
            <tr className="cols">
              <th className="ticker">Ticker</th>
              <th>Fiyat</th>
              <th style={{ textAlign: 'center' }}>60dk</th>
              <th style={{ textAlign: 'left' }} title="Pozisyonlanma + Momentum + Risk net özeti">Karar / Senaryo</th>
              <th style={{ textAlign: 'left' }}>Eğilim 15dk</th>
              <th style={{ textAlign: 'left' }}>Eğilim 60dk</th>
              <th style={{ textAlign: 'left' }}>Durum 15dk</th>
              <th style={{ textAlign: 'left' }}>Durum 60dk</th>
              <th style={{ textAlign: 'left' }} title="−100 short kalabalık … +100 long kalabalık">Crowding</th>
              <th style={{ textAlign: 'left' }}>Risk</th>
              <th title="5 dk fiyat değişimi">Δ5dk</th>
              <th>Δ15dk</th>
              <th>Δ60dk</th>
              <th title="Open Interest (kontrat) 15 dk değişim">OI 15dk</th>
              <th title="Open Interest (kontrat) 60 dk değişim">OI 60dk</th>
              <th title="15 dk taker alış − taker satış (USD) + akış barı">CVD 15dk</th>
              <th style={{ textAlign: 'center' }} title="Emir defteri dengesi (mid ±%0.3)">Defter</th>
              <th title="(Mark − Oracle)/Oracle bps, 60dk z-skoru">Basis</th>
              <th title="Anlık funding APR, ▲▼ 15dk yön">Fund</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={19} className="empty-msg">
                  Bu filtreye uyan piyasa yok.
                </td>
              </tr>
            ) : flat ? (
              rows.map(renderRow)
            ) : (
              groupsInOrder.map((g) => {
                if (!g.rows.length) return null;
                const isCol = !autoExpand && collapsedGroups.has(g.id);
                return (
                  <Fragment key={g.id}>
                    <tr className={`group ${g.id === 'core' ? 'core-group' : ''}`}>
                      <td colSpan={19}>
                        <button type="button" className="group-btn" onClick={() => toggleGroup(g.id)}>
                          <span>{isCol ? '▶' : '▼'}</span>
                          <span>
                            {g.id === 'core' ? '★ ' : ''}
                            {g.title}
                          </span>
                          <span className="gcount">({g.rows.length})</span>
                          {isCol && g.secondary ? <span className="gbadge">Tıkla aç</span> : null}
                        </button>
                      </td>
                    </tr>
                    {!isCol ? g.rows.map(renderRow) : null}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <DetailDrawer m={selectedMarket} validation={data.validation} onClose={() => setSelectedId(null)} />
    </div>
  );
}

// ───────────────────────── EKRAN 2: ÖZET & MAKAS (TEK EKRAN KOKPİT ÖZETİ) ─────────────────────────
export function RadarOverviewView() {
  const { data, status } = useRadar();
  const [selectedId, setSelectedId] = useState(null);

  if (!data) {
    return (
      <p className="loading">
        {status === 'error' ? 'Radar sunucusuna ulaşılamadı.' : 'Piyasa özeti yükleniyor...'}
      </p>
    );
  }

  const v = data.validation;
  const primaryGroups = data.groups.filter((g) => !g.secondary);
  const active = data.markets.filter((m) => !m.stale);
  const topLong = [...active]
    .filter((m) => fin(m.bias?.[15]?.score) && m.bias[15].score > 0)
    .sort((a, b) => (b.bias[15].score || 0) - (a.bias[15].score || 0))
    .slice(0, 6);
  const topShort = [...active]
    .filter((m) => fin(m.bias?.[15]?.score) && m.bias[15].score < 0)
    .sort((a, b) => (a.bias[15].score || 0) - (b.bias[15].score || 0))
    .slice(0, 6);
  const topActive = [...active]
    .sort((a, b) => {
      const ra = (a.risk?.value || 0) * 10 + Math.abs(a.w?.[15]?.oiZ || 0) * 10 + Math.abs(a.crowd || 0) * 0.1;
      const rb = (b.risk?.value || 0) * 10 + Math.abs(b.w?.[15]?.oiZ || 0) * 10 + Math.abs(b.crowd || 0) * 0.1;
      return rb - ra;
    })
    .slice(0, 6);

  const selectedMarket = selectedId ? data.markets.find((m) => m.id === selectedId) || null : null;

  const renderLeader = (m, mode) => (
    <button
      key={m.id}
      type="button"
      className="rd-lrow"
      onClick={() => setSelectedId(m.id)}
    >
      <span className="tk-cell">
        <MarketLogo id={m.id} ticker={m.ticker} coin={m.coin} size={16} />
        <b className="rd-tk">{m.ticker}</b>
      </span>
      <span className="rd-lpx">{fmtPx(m.px)}</span>
      <span className={`rd-pill ${m.verdict?.tone || 'flat'}`}>{m.verdict?.label || 'DENGEDE'}</span>
      {mode === 'risk' ? (
        <span className="rd-lval">
          {m.risk?.value >= 5 ? <RiskCell risk={m.risk} /> : <span className={sgnCls(m.w[15].oi)}>OI {fmtPct(m.w[15].oi, 2)}</span>}
        </span>
      ) : (
        <span className={`rd-lval ${sgnCls(m.bias[15]?.score, 10)}`}>
          {m.bias[15]?.score > 0 ? `+${m.bias[15].score}` : m.bias[15]?.score}
          <small className="dim"> · {fmtUsdS(m.w[15]?.cvd)}</small>
        </span>
      )}
    </button>
  );

  return (
    <div className="radar rd-screen">
      <RadarStatusBar data={data} status={status}>
        <span className="rd-spacer" />
        <span className="dim">Herhangi bir karta veya satıra tıklayarak anlık 60dk detay analizini açabilirsin</span>
      </RadarStatusBar>

      <div className="rd-overview-body">
        <div className="rd-groups">
          {primaryGroups.map((g) => (
            <GroupCard key={g.id} g={g} />
          ))}
          <div className="rd-gcard rd-val">
            <div className="rd-gtitle">Sinyal İsabeti (son 24s, |bias|≥15)</div>
            {[15, 60].map((h) => (
              <div key={h} className="rd-valrow">
                <b>{h}dk</b>
                <span>
                  Tümü: {v?.[h]?.all?.n ? `%${v[h].all.hit} isabet · ${v[h].all.n} sinyal · ort ${fmtBps(v[h].all.edgeBps, 1)} bps` : 'veri birikiyor'}
                </span>
                <span>Güçlü (≥40): {v?.[h]?.strong?.n ? `%${v[h].strong.hit} · ${v[h].strong.n}` : '—'}</span>
              </div>
            ))}
            <p className="dim rd-note">
              Her dakika tüm eğilim skorları kaydedilir; 15/60 dk sonra gerçekleşen fiyatla karşılaştırılır.
            </p>
          </div>
        </div>

        <CrossAssetStrip items={data.crossAssets} onSelect={setSelectedId} />

        <div className="rd-leaders">
          <section className="rd-lpanel">
            <div className="rd-lhead up">↑ En Güçlü Long / Alıcı Momentum (15dk)</div>
            <div className="rd-llist">
              {topLong.length ? topLong.map((m) => renderLeader(m, 'long')) : <p className="dim rd-note">Belirgin alıcı sinyal yok.</p>}
            </div>
          </section>

          <section className="rd-lpanel">
            <div className="rd-lhead down">↓ En Güçlü Short / Satıcı Momentum (15dk)</div>
            <div className="rd-llist">
              {topShort.length ? topShort.map((m) => renderLeader(m, 'short')) : <p className="dim rd-note">Belirgin satıcı sinyal yok.</p>}
            </div>
          </section>

          <section className="rd-lpanel">
            <div className="rd-lhead rd-warn">⚡ En Hareketli OI · Squeeze / Çözülme Radarı</div>
            <div className="rd-llist">
              {topActive.length ? topActive.map((m) => renderLeader(m, 'risk')) : <p className="dim rd-note">Veri bekleniyor.</p>}
            </div>
          </section>
        </div>
      </div>

      <DetailDrawer m={selectedMarket} validation={v} onClose={() => setSelectedId(null)} />
    </div>
  );
}

// ───────────────────────── EKRAN 3: CANLI ALARMLAR & REHBER (TEK EKRAN) ─────────────────────────
const ALERT_FILTERS = [
  { id: 'all', label: 'Tüm Alarmlar' },
  { id: 'core', label: '★ Öncelikli (NDX/SP/Altın)' },
  { id: 'up', label: 'Yukarı / Squeeze ↑' },
  { id: 'down', label: 'Aşağı / Tasfiye ↓' },
];
const CORE_IDS = new Set(['xyz100', 'sp500', 'gold']);

export function RadarAlertsView({ q = '' }) {
  const { data, status } = useRadar();
  const [af, setAf] = useState('all');
  const [selectedId, setSelectedId] = useState(null);

  if (!data) {
    return (
      <p className="loading">
        {status === 'error' ? 'Radar sunucusuna ulaşılamadı.' : 'Alarm akışı bağlanıyor...'}
      </p>
    );
  }

  const ql = q.trim().toLowerCase();
  const filteredEvents = (data.events || []).filter((e) => {
    if (af === 'core' && !CORE_IDS.has(e.id)) return false;
    if (af === 'up' && !(e.side > 0)) return false;
    if (af === 'down' && !(e.side < 0)) return false;
    if (ql && !`${e.ticker} ${e.title} ${e.detail}`.toLowerCase().includes(ql)) return false;
    return true;
  });

  const selectedMarket = selectedId ? data.markets.find((m) => m.id === selectedId) || null : null;

  return (
    <div className="radar rd-screen">
      <RadarStatusBar data={data} status={status}>
        <div className="rd-fbtns" role="group" aria-label="Alarm filtresi">
          {ALERT_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`rd-fbtn ${af === f.id ? 'active' : ''}`}
              onClick={() => setAf(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <span className="rd-spacer" />
        <span>{filteredEvents.length} kayıt</span>
      </RadarStatusBar>

      <div className="rd-alerts-layout">
        <div className="rd-alerts-pane">
          <div className="rd-side-title">Canlı Alarm Akışı (Tasfiye · Agresif Giriş · Rejim Değişimi · Hacim Patlaması)</div>
          {filteredEvents.length === 0 ? (
            <p className="dim rd-note" style={{ padding: '12px 0' }}>
              Bu filtreye uyan alarm henüz yok. Piyasa anlık izleniyor.
            </p>
          ) : (
            <ul className="rd-events rd-events-grid">
              {filteredEvents.map((e) => (
                <li
                  key={`${e.t}-${e.id}-${e.type}`}
                  className={`clickable ${e.side > 0 ? 'up' : e.side < 0 ? 'down' : 'flat'}`}
                  onClick={() => setSelectedId(e.id)}
                  title="Ürün detayını aç"
                >
                  <div className="rd-ev-h">
                    <time>{fmtClock(e.t)}</time>
                    <MarketLogo id={e.id} ticker={e.ticker} size={15} />
                    <b>{e.ticker}</b>
                    {fin(e.px) ? <span className="dim">{fmtPx(e.px)}</span> : null}
                    <span className="rd-ev-title">{e.title}</span>
                  </div>
                  <div className="rd-ev-d">{e.detail}</div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <aside className="rd-guide-pane">
          <div className="rd-side-title">Sinyal & Rejim Rehberi (Nasıl Okunur?)</div>
          <ul className="rd-legend">
            <li>
              <span className="rd-pill up">LONG KURULUYOR</span> fiyat ↑ + OI ↑ → yeni long'lar açılıyor
            </li>
            <li>
              <span className="rd-pill down">SHORT KURULUYOR</span> fiyat ↓ + OI ↑ → yeni short'lar açılıyor
            </li>
            <li>
              <span className="rd-pill up2">SHORT KAPANIYOR</span> fiyat ↑ + OI ↓ → short squeeze / kapanış
            </li>
            <li>
              <span className="rd-pill down2">LONG ÇÖZÜLÜYOR</span> fiyat ↓ + OI ↓ → long tasfiyesi / çözülme
            </li>
            <li>
              <span className="rd-pill warn">BİRİKİYOR</span> fiyat yatay + OI ↑ → kırılım yönü taker akışından
            </li>
            <li>✓ / ✗ : taker akışı (CVD) hareketi teyit ediyor / etmiyor</li>
            <li>Eşikler oynaklığa göre z-skoru (|z|≥0.6); tüm piyasalar karşılaştırılabilir.</li>
            <li>Crowding: funding sapması + HL prim + yeni pozisyon birikimi. Aşırı kalabalık taraf ters harekette tasfiye olur → Risk sütunu.</li>
            <li>Eğilim: momentum + taker akışı + defter + pozisyonlanma + ters crowding ağırlıklı skoru. Güven = bileşenlerin uyumu.</li>
          </ul>
        </aside>
      </div>

      <DetailDrawer m={selectedMarket} validation={data.validation} onClose={() => setSelectedId(null)} />
    </div>
  );
}
