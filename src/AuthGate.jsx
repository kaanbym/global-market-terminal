import { useEffect, useState } from 'react';

function fmtAgo(ts, now) {
  if (!ts) return '—';
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 10) return 'şimdi';
  if (sec < 60) return `${sec} sn önce`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} dk önce`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} sa önce`;
  return `${Math.floor(hr / 24)} gün önce`;
}

function fmtClockTr(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('tr-TR', {
    timeZone: 'Europe/Istanbul',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

const TAB_NAMES = {
  radar: 'Radar',
  xyz100: 'XYZ100',
  orderbook: 'Emir Defteri',
  evolution: 'Evrim',
  commentary: 'Yorumlar',
  table: 'Fiyatlar',
  overview: 'Özet & Makas',
  alerts: 'Alarmlar',
  bento: 'Heatmap',
  cockpit: 'Kokpit',
};

export function LoginScreen({ onLoggedIn }) {
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [isOutageMsg, setIsOutageMsg] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (!password.trim() || busy) return;
    setBusy(true);
    setErr('');
    setIsOutageMsg(false);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setIsOutageMsg(Boolean(data.serviceUnavailable || res.status === 503));
        setErr(data.error || 'Giriş yapılamadı.');
        return;
      }
      onLoggedIn(data);
    } catch {
      setIsOutageMsg(true);
      setErr('Sunucuya bağlanılamadı. Lütfen birkaç saniye sonra tekrar deneyin.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">
          <span className="auth-dot" />
          <span className="auth-title">Global Market Terminal</span>
        </div>
        <p className="auth-sub">
          Canlı Hyperliquid emir defteri, pozisyon radarı ve XYZ100 kokpitine erişmek için davet şifrenizi girin.
        </p>
        <form className="auth-form" onSubmit={submit}>
          <label className="auth-lbl" htmlFor="gmt-pass">
            ERİŞİM ŞİFRESİ
          </label>
          <div className="auth-input-row">
            <input
              id="gmt-pass"
              type={showPw ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Şifrenizi girin..."
              autoFocus
              autoComplete="current-password"
            />
            <button
              type="button"
              className="auth-eye"
              onClick={() => setShowPw((v) => !v)}
              tabIndex={-1}
            >
              {showPw ? 'Gizle' : 'Göster'}
            </button>
          </div>
          {err ? (
            <div className={`auth-err ${isOutageMsg ? 'warn' : ''}`}>
              {err}
            </div>
          ) : null}
          <button type="submit" className="auth-submit" disabled={busy || !password.trim()}>
            {busy ? 'Doğrulanıyor...' : 'Terminale Giriş Yap'}
          </button>
        </form>
        <div className="auth-foot dim">
          Özel terminal erişimi · Şifreli oturum
        </div>
      </div>
    </div>
  );
}

export function StealthOutageScreen({ onRetry }) {
  const [retrying, setRetrying] = useState(false);

  async function handleRetry() {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setTimeout(() => setRetrying(false), 600);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card outage">
        <div className="outage-badge">HTTP 503 · UPSTREAM SYNC TIMEOUT</div>
        <h2 className="outage-title">Veri Akışı Geçici Olarak Kesildi</h2>
        <p className="auth-sub">
          Hyperliquid piyasa veri sağlayıcısı ve canlı yayın düğümü ile senkronizasyon kurulamıyor. Sunucu otomatik olarak yeniden bağlanmayı deniyor.
        </p>
        <div className="outage-meta">
          <div>
            <span className="dim">Hata Kodu</span>
            <b>HL-FEED-503</b>
          </div>
          <div>
            <span className="dim">Düğüm</span>
            <b>EU-West / WS-Relay</b>
          </div>
          <div>
            <span className="dim">Durum</span>
            <b className="warn">Yeniden bağlanılıyor…</b>
          </div>
        </div>
        <button type="button" className="auth-submit secondary" onClick={handleRetry} disabled={retrying}>
          {retrying ? 'Bağlantı kontrol ediliyor...' : 'Bağlantıyı Tekrar Dene'}
        </button>
      </div>
    </div>
  );
}

const LIMIT_OPTIONS = [
  { id: 'unlimited', label: 'Sınırsız Cihaz', maxDevices: 0, singleUse: false },
  { id: 'dev1', label: 'Tek Cihaz (1 Aktif)', maxDevices: 1, singleUse: false },
  { id: 'dev2', label: 'Maks. 2 Cihaz', maxDevices: 2, singleUse: false },
  { id: 'dev3', label: 'Maks. 3 Cihaz', maxDevices: 3, singleUse: false },
  { id: 'dev5', label: 'Maks. 5 Cihaz', maxDevices: 5, singleUse: false },
  { id: 'single', label: 'Tek Kullanımlık (1 Giriş)', maxDevices: 1, singleUse: true },
];

function codeToLimitId(c) {
  if (c?.singleUse) return 'single';
  const m = Number(c?.maxDevices) || 0;
  if (m === 1) return 'dev1';
  if (m === 2) return 'dev2';
  if (m === 3) return 'dev3';
  if (m === 5) return 'dev5';
  return 'unlimited';
}

function limitIdToPayload(id) {
  const found = LIMIT_OPTIONS.find((x) => x.id === id) || LIMIT_OPTIONS[0];
  return { maxDevices: found.maxDevices, singleUse: found.singleUse };
}

export function AdminPanelModal({ onClose, onCountsChange }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // Yeni şifre ekleme
  const [newLabel, setNewLabel] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newLimit, setNewLimit] = useState('dev1');

  // Mevcut şifre düzenleme
  const [editId, setEditId] = useState(null);
  const [editCode, setEditCode] = useState('');
  const [editLabel, setEditLabel] = useState('');
  const [editLimit, setEditLimit] = useState('unlimited');
  const [kickOnEdit, setKickOnEdit] = useState(true);

  // Admin şifre değiştirme
  const [showAdminPw, setShowAdminPw] = useState(false);
  const [newAdminPw, setNewAdminPw] = useState('');

  // Kopyalandı bildirimi
  const [copiedId, setCopiedId] = useState(null);

  async function fetchOverview() {
    try {
      const res = await fetch('/api/admin/overview', { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) return;
      const d = await res.json();
      setData(d);
      if (onCountsChange && d?.counts) {
        onCountsChange({
          onlineGuests: d.counts.onlineGuests,
          activeTodayGuests: d.counts.activeGuestSessions,
        });
      }
    } catch {}
  }

  useEffect(() => {
    fetchOverview();
    const id = window.setInterval(fetchOverview, 4000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function flash(text) {
    setMsg(text);
    setErr('');
    setTimeout(() => setMsg((cur) => (cur === text ? '' : cur)), 3200);
  }

  async function postAdmin(endpoint, payload, successText) {
    setBusy(true);
    setErr('');
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || out.error) {
        setErr(out.error || 'İşlem başarısız.');
        return false;
      }
      if (out.overview) {
        setData(out.overview);
        if (onCountsChange && out.overview.counts) {
          onCountsChange({
            onlineGuests: out.overview.counts.onlineGuests,
            activeTodayGuests: out.overview.counts.activeGuestSessions,
          });
        }
      } else {
        await fetchOverview();
      }
      if (successText) flash(successText);
      return true;
    } catch {
      setErr('Sunucuya ulaşılamadı.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function copyShare(codeObj) {
    const url = window.location.origin;
    const text = `${url}\nErişim Şifresi: ${codeObj.code}`;
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(codeObj.id);
      setTimeout(() => setCopiedId((cur) => (cur === codeObj.id ? null : cur)), 1800);
    }).catch(() => {});
  }

  const now = data?.now || Date.now();

  return (
    <div className="adm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="adm-modal" role="dialog" aria-label="Erişim & Online Yönetimi">
        <div className="adm-head">
          <div className="adm-head-l">
            <span className="adm-title">ERİŞİM &amp; CANLI ONLİNE YÖNETİMİ</span>
            <span className="adm-pill live">● {data?.counts?.onlineGuests ?? 0} Online Misafir</span>
          </div>
          <button type="button" className="textbtn" onClick={onClose}>
            Kapat ✕
          </button>
        </div>

        {err ? <div className="adm-banner err">{err}</div> : null}
        {msg ? <div className="adm-banner ok">{msg}</div> : null}

        <div className="adm-body">
          {/* KPI Şeridi + Global Sessiz Kesinti */}
          <div className="adm-top-row">
            <div className="adm-kpis">
              <div className="adm-kpi">
                <span className="dim">Şu An Online</span>
                <b className="up">{data?.counts?.onlineGuests ?? 0}</b>
              </div>
              <div className="adm-kpi">
                <span className="dim">Aktif Oturum</span>
                <b>{data?.counts?.activeGuestSessions ?? 0}</b>
              </div>
              <div className="adm-kpi">
                <span className="dim">Son 24s Giriş</span>
                <b>{data?.counts?.todayLogins ?? 0}</b>
              </div>
              <div className="adm-kpi">
                <span className="dim">Toplam Giriş</span>
                <b>{data?.counts?.totalGuestLogins ?? 0}</b>
              </div>
            </div>

            <div className={`adm-stealth-box ${data?.globalStealthCut ? 'active' : ''}`}>
              <div className="adm-stealth-info">
                <b>Tüm Misafirleri Sessiz Kes (Bakım Maskesi)</b>
                <span className="dim">
                  {data?.globalStealthCut
                    ? 'AKTİF — Misafirler "503 Veri Akışı Kesintisi" görüyor. Sen normal erişiyorsun.'
                    : 'Kapalı — Şifresi olan misafirler canlı terminali görebiliyor.'}
                </span>
              </div>
              <button
                type="button"
                className={`adm-btn ${data?.globalStealthCut ? 'up-btn' : 'danger-btn'}`}
                disabled={busy}
                onClick={() =>
                  postAdmin(
                    '/api/admin/stealth-global',
                    { enabled: !data?.globalStealthCut },
                    !data?.globalStealthCut
                      ? 'Tüm misafir erişimi sessizce kesildi (503 maskesi aktif).'
                      : 'Global misafir erişimi tekrar açıldı.'
                  )
                }
              >
                {data?.globalStealthCut ? 'Erişimi Tekrar Aç' : 'Sessiz Kes (503)'}
              </button>
            </div>
          </div>

          {/* Misafir Şifreleri Yönetimi */}
          <section className="adm-sec">
            <div className="adm-sec-h">
              <span>MİSAFİR ŞİFRELERİ (DEĞİŞTİR / KİŞİYE ÖZEL EKLE / SESSİZ KES)</span>
            </div>
            <div className="adm-codes">
              {(data?.guestCodes || []).map((c) => {
                const isEditing = editId === c.id;
                return (
                  <div key={c.id} className={`adm-code-row ${c.stealthCut ? 'cut' : ''}`}>
                    {isEditing ? (
                      <div className="adm-edit-form">
                        <input
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          placeholder="Etiket"
                        />
                        <input
                          value={editCode}
                          onChange={(e) => setEditCode(e.target.value)}
                          placeholder="Yeni şifre (min 4 kr)"
                        />
                        <select
                          className="adm-select"
                          value={editLimit}
                          onChange={(e) => setEditLimit(e.target.value)}
                          aria-label="Cihaz / kullanım limiti"
                        >
                          {LIMIT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <label className="adm-chk">
                          <input
                            type="checkbox"
                            checked={kickOnEdit}
                            onChange={(e) => setKickOnEdit(e.target.checked)}
                          />
                          <span>Mevcut oturumları düşür</span>
                        </label>
                        <button
                          type="button"
                          className="adm-btn primary-btn"
                          disabled={busy}
                          onClick={async () => {
                            const lim = limitIdToPayload(editLimit);
                            const ok = await postAdmin(
                              '/api/admin/code/update',
                              {
                                id: c.id,
                                label: editLabel,
                                code: editCode,
                                maxDevices: lim.maxDevices,
                                singleUse: lim.singleUse,
                                kickExisting: kickOnEdit,
                              },
                              'Misafir şifresi ve limiti güncellendi.'
                            );
                            if (ok) setEditId(null);
                          }}
                        >
                          Kaydet
                        </button>
                        <button type="button" className="adm-btn" onClick={() => setEditId(null)}>
                          İptal
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="adm-code-meta">
                          <b>{c.label}</b>
                          <code className="adm-code-val">{c.code}</code>
                          {c.singleUse ? (
                            <span className={`adm-tag lim ${c.loginCount >= 1 ? 'full' : ''}`}>
                              {c.loginCount >= 1 ? 'TEK KULLANIM · KULLANILDI' : 'TEK KULLANIMLIK'}
                            </span>
                          ) : c.maxDevices > 0 ? (
                            <span className={`adm-tag lim ${(c.activeCount || 0) >= c.maxDevices ? 'full' : ''}`}>
                              {c.maxDevices === 1 ? 'TEK CİHAZ' : `MAKS ${c.maxDevices}`} ({c.activeCount || 0}/{c.maxDevices})
                            </span>
                          ) : null}
                          <span className="adm-tag">
                            {c.onlineCount > 0 ? <span className="up">● {c.onlineCount} online</span> : '0 online'}
                          </span>
                          <span className="dim">{c.loginCount} giriş</span>
                          {c.stealthCut ? <span className="adm-tag cut">SESSİZ KESİLDİ</span> : null}
                        </div>
                        <div className="adm-code-acts">
                          <button type="button" className="adm-btn" onClick={() => copyShare(c)}>
                            {copiedId === c.id ? '✓ Kopyalandı' : 'Link + Şifre Kopyala'}
                          </button>
                          <button
                            type="button"
                            className="adm-btn"
                            onClick={() => {
                              setEditId(c.id);
                              setEditLabel(c.label);
                              setEditCode(c.code);
                              setEditLimit(codeToLimitId(c));
                              setKickOnEdit(false);
                            }}
                          >
                            Düzenle
                          </button>
                          <button
                            type="button"
                            className={`adm-btn ${c.stealthCut ? 'up-btn' : 'warn-btn'}`}
                            disabled={busy}
                            onClick={() =>
                              postAdmin(
                                '/api/admin/code/update',
                                { id: c.id, stealthCut: !c.stealthCut },
                                !c.stealthCut
                                  ? `"${c.label}" erişimi sessizce kesildi (503).`
                                  : `"${c.label}" erişimi tekrar açıldı.`
                              )
                            }
                          >
                            {c.stealthCut ? 'Erişimi Aç' : 'Sessiz Kes'}
                          </button>
                          {c.id !== 'default' ? (
                            <button
                              type="button"
                              className="adm-btn danger-btn"
                              disabled={busy}
                              onClick={() =>
                                postAdmin('/api/admin/code/delete', { id: c.id }, `"${c.label}" şifresi silindi.`)
                              }
                            >
                              Sil
                            </button>
                          ) : null}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}

              <form
                className="adm-add-code"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const lim = limitIdToPayload(newLimit);
                  const ok = await postAdmin(
                    '/api/admin/code/create',
                    {
                      label: newLabel,
                      code: newCode,
                      maxDevices: lim.maxDevices,
                      singleUse: lim.singleUse,
                    },
                    'Yeni kişi/grup şifresi oluşturuldu.'
                  );
                  if (ok) {
                    setNewLabel('');
                    setNewCode('');
                  }
                }}
              >
                <input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="Yeni etiket (örn: Ahmet, Masa Grubu)"
                />
                <input
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value)}
                  placeholder="Özel şifre (min 4 kr)"
                />
                <select
                  className="adm-select"
                  value={newLimit}
                  onChange={(e) => setNewLimit(e.target.value)}
                  aria-label="Yeni şifre cihaz limiti"
                >
                  {LIMIT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button type="submit" className="adm-btn primary-btn" disabled={busy || !newLabel.trim() || newCode.trim().length < 4}>
                  + Kişiye Özel Şifre Ekle
                </button>
              </form>
            </div>
          </section>

          {/* Canlı Misafir Oturumları */}
          <section className="adm-sec">
            <div className="adm-sec-h">
              <span>CANLI MİSAFİR OTURUMLARI ({data?.sessions?.length ?? 0})</span>
              <span className="dim">4 saniyede bir otomatik yenilenir</span>
            </div>
            {(data?.sessions || []).length === 0 ? (
              <div className="adm-empty dim">Henüz giriş yapmış aktif misafir oturumu yok.</div>
            ) : (
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>Durum</th>
                      <th>Şifre / Etiket</th>
                      <th>Cihaz &amp; IP</th>
                      <th>Ekran</th>
                      <th>Son Aktivite</th>
                      <th>İlk Giriş</th>
                      <th style={{ textAlign: 'right' }}>Kontrol</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.sessions.map((s) => (
                      <tr key={s.sid} className={s.effectiveCut ? 'cut' : ''}>
                        <td>
                          {s.effectiveCut ? (
                            <span className="adm-st cut">503 KESİLDİ</span>
                          ) : s.online ? (
                            <span className="adm-st on">● ONLİNE</span>
                          ) : (
                            <span className="adm-st off">Çevrimdışı</span>
                          )}
                        </td>
                        <td><b>{s.codeLabel}</b></td>
                        <td>
                          <span>{s.device}</span>{' '}
                          <span className="dim">({s.ipMasked})</span>
                        </td>
                        <td>{TAB_NAMES[s.tab] || s.tab}</td>
                        <td>{fmtAgo(s.lastSeenAt, now)}</td>
                        <td className="dim">{fmtClockTr(s.createdAt)}</td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="adm-row-acts">
                            <button
                              type="button"
                              className={`adm-btn ${s.stealthCut ? 'up-btn' : 'warn-btn'}`}
                              disabled={busy}
                              onClick={() =>
                                postAdmin(
                                  '/api/admin/session/stealth',
                                  { sid: s.sid, enabled: !s.stealthCut },
                                  !s.stealthCut
                                    ? 'Oturum sessizce kesildi (503 hata ekranı görür).'
                                    : 'Oturumun erişimi tekrar açıldı.'
                                )
                              }
                            >
                              {s.stealthCut ? 'Erişimi Aç' : 'Sessiz Kes'}
                            </button>
                            <button
                              type="button"
                              className="adm-btn danger-btn"
                              disabled={busy}
                              title="Oturumu sonlandırıp şifre ekranına atar"
                              onClick={() =>
                                postAdmin('/api/admin/session/revoke', { sid: s.sid }, 'Oturum sonlandırıldı.')
                              }
                            >
                              Düşür
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Yönetici Şifresi Değiştirme */}
          <section className="adm-sec compact">
            <div className="adm-sec-h">
              <span>YÖNETİCİ ŞİFRESİ</span>
              <button type="button" className="adm-btn" onClick={() => setShowAdminPw((v) => !v)}>
                {showAdminPw ? 'Gizle' : 'Yönetici Şifremi Değiştir'}
              </button>
            </div>
            {showAdminPw ? (
              <form
                className="adm-add-code"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const ok = await postAdmin(
                    '/api/admin/password',
                    { newPassword: newAdminPw },
                    'Yönetici şifresi güncellendi.'
                  );
                  if (ok) {
                    setNewAdminPw('');
                    setShowAdminPw(false);
                  }
                }}
              >
                <input
                  type="password"
                  value={newAdminPw}
                  onChange={(e) => setNewAdminPw(e.target.value)}
                  placeholder="Yeni yönetici şifresi (min 6 karakter)"
                />
                <button type="submit" className="adm-btn primary-btn" disabled={busy || newAdminPw.trim().length < 6}>
                  Yönetici Şifresini Güncelle
                </button>
              </form>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
