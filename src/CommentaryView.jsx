import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtPx, fmtPct, fmtCompact } from './format.js';

// ───────────────────────── paylaşılan canlı yorum deposu ─────────────────────────
let cmState = { data: null, status: 'connecting' };
const cmSubs = new Set();
let cmStarted = false;

function notifyCm() {
  for (const fn of cmSubs) fn();
}

function ensureCmStarted() {
  if (cmStarted || typeof window === 'undefined') return;
  cmStarted = true;
  let es = null;
  let lastPushAt = 0;

  const fetchOnce = async () => {
    try {
      const r = await fetch('/api/commentary', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      cmState = { data: j, status: Date.now() - lastPushAt < 10_000 ? 'live' : 'polling' };
      notifyCm();
    } catch {
      if (!cmState.data) {
        cmState = { ...cmState, status: 'error' };
        notifyCm();
      }
    }
  };

  const openStream = () => {
    if (typeof EventSource === 'undefined' || es) return;
    try {
      const stream = new EventSource('/api/commentary/stream');
      es = stream;
      stream.onmessage = (e) => {
        try {
          const j = JSON.parse(e.data);
          lastPushAt = Date.now();
          cmState = { data: j, status: 'live' };
          notifyCm();
        } catch {}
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
    if (Date.now() - lastPushAt > 12_000) {
      fetchOnce();
      if (!es) openStream();
    }
  }, 6000);
}

function useCommentary() {
  const [, setTick] = useState(0);
  useEffect(() => {
    ensureCmStarted();
    const fn = () => setTick((t) => t + 1);
    cmSubs.add(fn);
    return () => cmSubs.delete(fn);
  }, []);
  return cmState;
}

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const sgnCls = (x, eps = 0) => (!fin(x) ? 'dim' : x > eps ? 'up' : x < -eps ? 'down' : 'flat');
function fmtUsdS(x) {
  if (!fin(x)) return '—';
  const s = fmtCompact(Math.abs(x));
  return (x > 0 ? '+' : x < 0 ? '-' : '') + s;
}
function fmtTrTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString('tr-TR', {
    timeZone: 'Europe/Istanbul',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
function fmtCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
function playChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
  } catch {}
}

export default function CommentaryView() {
  const { data, status } = useCommentary();
  const [filter, setFilter] = useState('all'); // 'all' | 'periodic' | 'alert'
  const [soundOn, setSoundOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState(null);
  const [nowClock, setNowClock] = useState(() => Date.now());
  const prevLatestIdRef = useRef(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowClock(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const lid = data?.latest?.id;
    if (!lid) return;
    if (prevLatestIdRef.current && prevLatestIdRef.current !== lid && soundOn) {
      playChime();
    }
    prevLatestIdRef.current = lid;
  }, [data?.latest?.id, soundOn]);

  const items = useMemo(() => {
    const arr = data?.items || [];
    if (filter === 'all') return arr;
    return arr.filter((x) => x.kind === filter);
  }, [data, filter]);

  const latest = items[0] || data?.latest || null;
  const archive = items.slice(1);
  const pulse = data?.pulse || null;

  const handleGenerateNow = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch('/api/commentary/now', { method: 'POST' });
      if (r.ok) {
        const j = await r.json();
        cmState = { data: j, status: 'live' };
        notifyCm();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async (item, mode = 'full') => {
    if (!item) return;
    const key = `${item.id}:${mode}`;
    try {
      const txt = mode === 'x' ? item.xPost || item.text.slice(0, 275) : item.shareText || item.text;
      await navigator.clipboard.writeText(txt);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 1800);
    } catch {}
  };

  if (!data || !latest) {
    return (
      <p className="loading">
        {status === 'error'
          ? 'Piyasa yorum motoruna ulaşılamadı.'
          : 'Canlı 5 dakikalık piyasa yorum motoru hazırlanıyor...'}
      </p>
    );
  }

  const nextInMs = Math.max(0, (data.nextAt || nowClock) - nowClock);
  const kindBadge = (k) =>
    k === 'alert' ? { txt: '⚡ ACİL KIRILIM', cls: 'warn' } : k === 'manual' ? { txt: 'ANLIK ÜRETİM', cls: 'flat' } : { txt: '5DK PERİYODİK', cls: 'up2' };

  return (
    <div className="radar cm-screen">
      {/* Üst Kontrol Çubuğu */}
      <div className="ob-bar">
        <span className={`status ${status === 'live' ? 'live' : 'polling'}`}>
          OTOMATİK YORUM · 5 DK'DA BİR
        </span>
        <span className="sep">·</span>
        <span
          className={`rd-pill ${data.aiEnabled ? 'up' : 'flat'}`}
          title={
            data.aiEnabled
              ? 'Gemini Flash API bağlı — her 5dk yorum yapay zeka ile doğal dilde üretiliyor'
              : 'Render ortam değişkenlerine GEMINI_API_KEY eklendiğinde Gemini Flash AI otomatik devreye girer'
          }
        >
          {data.aiEnabled ? '✨ GEMINI FLASH AKTİF' : 'YEREL MOTOR'}
        </span>
        <span className="sep">·</span>
        <span className="dim" style={{ fontSize: 11 }}>
          Sonraki: <b style={{ color: 'var(--text)' }}>{fmtCountdown(nextInMs)}</b>
        </span>
        <span className="sep">·</span>
        <span className="dim" style={{ fontSize: 11 }}>
          <b>{data.count}</b> bülten
        </span>

        <span className="rd-spacer" />

        <div className="rd-fbtns" role="group" aria-label="Yorum filtresi">
          {[
            ['all', 'Tümü'],
            ['periodic', '5dk Özetler'],
            ['alert', 'Acil Kırılımlar'],
          ].map(([id, lbl]) => (
            <button key={id} type="button" className={`rd-fbtn ${filter === id ? 'active' : ''}`} onClick={() => setFilter(id)}>
              {lbl}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`textbtn ${soundOn ? 'on' : ''}`}
          onClick={() => setSoundOn((v) => !v)}
          title="Yeni 5dk yorum geldiğinde hafif bildirim sesi çal"
        >
          Ses: {soundOn ? 'Açık' : 'Kapalı'}
        </button>

        <button
          type="button"
          className="textbtn on"
          disabled={busy}
          onClick={handleGenerateNow}
          title="5 dakikayı beklemeden şu anki canlı verilerle yeni yorum üret"
        >
          {busy ? 'Üretiliyor...' : '⚡ Şimdi Yorum Üret'}
        </button>
      </div>

      {/* 2 Sütunlu Tek Ekran Çalışma Alanı */}
      <div className="cm-main">
        {/* SOL ANA ALAN: Öne Çıkan Güncel Yorum + Kronolojik 5dk Akış */}
        <section className="cm-feed">
          {/* En Güncel Yorum Kartı */}
          <article className={`cm-hero ${latest.tone}`}>
            <div className="cm-card-head">
              <div className="cm-head-left">
                <span className={`rd-pill ${latest.tone}`}>{latest.mood}</span>
                <span className={`rd-pill ${kindBadge(latest.kind).cls}`}>{kindBadge(latest.kind).txt}</span>
                {latest.ai ? <span className="rd-pill up">✨ Gemini AI</span> : null}
                {latest.triggerReason ? <span className="cm-trigger">{latest.triggerReason}</span> : null}
              </div>
              <div className="cm-head-right">
                <span className="dim">{fmtTrTime(latest.t)} TRT</span>
                <button
                  type="button"
                  className={`textbtn ${copiedId === `${latest.id}:x` ? 'on' : ''}`}
                  onClick={() => handleCopy(latest, 'x')}
                  title={latest.xPost || '280 karakterlik X özeti kopyala'}
                >
                  {copiedId === `${latest.id}:x` ? '✓ X Kopyalandı' : 'X (280 kr)'}
                </button>
                <button
                  type="button"
                  className={`textbtn ${copiedId === `${latest.id}:full` ? 'on' : ''}`}
                  onClick={() => handleCopy(latest, 'full')}
                  title="Tam paragrafı Telegram veya X için kopyala"
                >
                  {copiedId === `${latest.id}:full` ? '✓ Kopyalandı' : 'Paragrafı Kopyala'}
                </button>
              </div>
            </div>

            <p className="cm-hero-text">{latest.text}</p>

            {latest.highlights?.length ? (
              <div className="cm-chips">
                {latest.highlights.map((h) => (
                  <span key={h.label} className={`cm-chip ${h.tone}`}>
                    <span className="dim">{h.label}</span> <b>{h.val}</b>
                  </span>
                ))}
              </div>
            ) : null}

            {latest.changes?.length ? (
              <div className="cm-diff">
                <span className="dim">Önceki yoruma göre:</span>
                {latest.changes.map((c, idx) => (
                  <span key={idx} className="cm-diff-tag">
                    {c}
                  </span>
                ))}
              </div>
            ) : null}
          </article>

          {/* Geçmiş 5dk Yorum Akışı */}
          <div className="cm-list-head">
            <span>GEÇMİŞ YORUM AKIŞI ({archive.length})</span>
            <span className="dim">Her 5 dakikada yeni bülten otomatik üste düşer</span>
          </div>

          <div className="cm-list">
            {archive.length === 0 ? (
              <div className="cm-empty">
                İlk canlı bülten yayında. <b>{fmtCountdown(nextInMs)}</b> sonra sonraki 5 dakikalık yorum otomatik eklenecek (veya yukarıdan{' '}
                <b>⚡ Şimdi Yorum Üret</b> ile hemen yeni bir kayıt düşebilirsin).
              </div>
            ) : (
              archive.map((item) => (
                <article key={item.id} className={`cm-item ${item.tone}`}>
                  <div className="cm-card-head">
                    <div className="cm-head-left">
                      <b className="cm-time">{fmtTrTime(item.t)} TRT</b>
                      <span className={`rd-pill ${item.tone}`}>{item.mood}</span>
                      {item.kind === 'alert' ? <span className="rd-pill warn">⚡ ACİL</span> : null}
                      {item.ai ? <span className="rd-pill up">✨ AI</span> : null}
                      {item.changes?.length ? (
                        <span className="dim" style={{ fontSize: 10 }}>
                          {item.changes.slice(0, 2).join(' · ')}
                        </span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className={`textbtn ${copiedId === `${item.id}:full` ? 'on' : ''}`}
                      onClick={() => handleCopy(item, 'full')}
                    >
                      {copiedId === `${item.id}:full` ? '✓' : 'Kopyala'}
                    </button>
                  </div>
                  <p className="cm-item-text">{item.text}</p>
                </article>
              ))
            )}
          </div>
        </section>

        {/* SAĞ SÜTUN: Canlı Piyasa Nabzı (Yorumu Okurken Sayıları Anlık Doğrula) */}
        <aside className="cm-side">
          <div className="evo-card">
            <div className="evo-card-t">
              <span>ANLIK PİYASA NABZI</span>
              <span className="dim">4 sn canlı</span>
            </div>
            <div className="cm-pulse-grid">
              {[
                ['XYZ100', pulse?.xyz100?.px, pulse?.xyz100?.b15],
                ['SP500', pulse?.sp500?.px, pulse?.sp500?.b15],
                ['GOLD', pulse?.gold?.px, pulse?.gold?.b15],
                ['BTC', pulse?.btc?.px, pulse?.btc?.b15],
              ].map(([lbl, px, sc]) => (
                <div key={lbl} className="cm-pulse-box">
                  <span className="dim">{lbl}</span>
                  <b>{fmtPx(px)}</b>
                  <span className={sgnCls(sc, 10)}>
                    {fin(sc) ? `${sc > 0 ? '+' : ''}${sc}` : '—'}
                  </span>
                </div>
              ))}
            </div>
            {pulse?.xyz100 ? (
              <div className="cm-kv">
                <span>
                  CVD 15dk <b className={sgnCls(pulse.xyz100.cvd15)}>{fmtUsdS(pulse.xyz100.cvd15)}</b>
                </span>
                <span>
                  Fund <b>{fmtPct(pulse.xyz100.fundApr, 1)}</b>
                </span>
                <span>
                  Basis <b className={sgnCls(pulse.xyz100.basisBps)}>{fin(pulse.xyz100.basisBps) ? `${pulse.xyz100.basisBps > 0 ? '+' : ''}${pulse.xyz100.basisBps}bp` : '—'}</b>
                </span>
                <span>
                  Crowd <b className={sgnCls(pulse.xyz100.crowd, 15)}>{pulse.xyz100.crowd ?? '—'}</b>
                </span>
              </div>
            ) : null}
          </div>

          <div className="evo-card">
            <div className="evo-card-t">
              <span>XYZ100 KRİTİK EŞİKLER</span>
              <span className="dim">Defter + VWAP</span>
            </div>
            <div className="cm-levels">
              <div className="cm-lvl">
                <span className="down">Direnç Duvarı</span>
                <b>{pulse?.resistanceWall ? fmtPx(pulse.resistanceWall.px) : '—'}</b>
                <span className="dim">{pulse?.resistanceWall ? fmtCompact(pulse.resistanceWall.usd) : ''}</span>
              </div>
              <div className="cm-lvl">
                <span className="warn">Gün İçi VWAP</span>
                <b>{fmtPx(pulse?.vwap)}</b>
                <span className="dim">eksen</span>
              </div>
              <div className="cm-lvl">
                <span className="up">Destek Duvarı</span>
                <b>{pulse?.supportWall ? fmtPx(pulse.supportWall.px) : '—'}</b>
                <span className="dim">{pulse?.supportWall ? fmtCompact(pulse.supportWall.usd) : ''}</span>
              </div>
            </div>
          </div>

          <div className="evo-card">
            <div className="evo-card-t">
              <span>LİDER HİSSELER (15DK)</span>
              <span className="dim">Alıcı vs Satıcı</span>
            </div>
            <div className="cm-leaders">
              <div className="cm-lead-col">
                <span className="up" style={{ fontSize: 9.5, fontWeight: 700 }}>↑ EN GÜÇLÜ</span>
                {(pulse?.topLong || []).map((m) => (
                  <div key={m.ticker} className="cm-lead-row">
                    <b>{m.ticker}</b>
                    <span className={sgnCls(m.b15, 10)}>{m.b15 > 0 ? `+${m.b15}` : m.b15}</span>
                  </div>
                ))}
              </div>
              <div className="cm-lead-col">
                <span className="down" style={{ fontSize: 9.5, fontWeight: 700 }}>↓ EN ZAYIF</span>
                {(pulse?.topShort || []).map((m) => (
                  <div key={m.ticker} className="cm-lead-row">
                    <b>{m.ticker}</b>
                    <span className={sgnCls(m.b15, 10)}>{m.b15 > 0 ? `+${m.b15}` : m.b15}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="evo-card">
            <div className="evo-card-t">
              <span>SQUEEZE / TASFİYE RADARI</span>
              <span className="dim">≥ %5</span>
            </div>
            <div className="cm-risks">
              {!(pulse?.risks?.length) ? (
                <span className="dim" style={{ fontSize: 10.5 }}>Şu an belirgin sıkışma/tasfiye baskısı yok.</span>
              ) : (
                pulse.risks.map((r) => (
                  <div key={r.id} className="cm-lead-row">
                    <b>{r.ticker}</b>
                    <span className={`rd-pill ${r.side === 'short' ? 'up' : 'down'}`}>
                      {r.side === 'short' ? 'S-SQZ' : 'L-TASF'} %{r.value}
                    </span>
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
