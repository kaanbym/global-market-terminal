import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const COOKIE_NAME = 'gmt_sid';
const ONLINE_TTL_MS = 45_000; // son 45 sn içinde heartbeat/SSE atan kullanıcı online sayılır
const SESSION_TTL_MS = 14 * 24 * 3600_000; // 14 gün
const REDIS_KEY = 'gmt:auth:v1';

function hashSecret(plain, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, 32).toString('hex');
  return { salt, hash };
}

function verifySecret(plain, salt, expectedHash) {
  if (!plain || !salt || !expectedHash) return false;
  try {
    const derived = crypto.scryptSync(String(plain), salt, 32);
    const target = Buffer.from(expectedHash, 'hex');
    if (derived.length !== target.length) return false;
    return crypto.timingSafeEqual(derived, target);
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  const raw = Array.isArray(fwd) ? fwd[0] : (fwd || req.socket?.remoteAddress || '');
  return String(raw).split(',')[0].trim().replace(/^::ffff:/, '');
}

function maskIp(ip) {
  if (!ip) return '—';
  if (ip === '127.0.0.1' || ip === '::1') return 'localhost';
  const v4 = ip.split('.');
  if (v4.length === 4) return `${v4[0]}.${v4[1]}.***.${v4[3]}`;
  return ip.slice(0, 10) + '…';
}

function parseDevice(ua) {
  const s = String(ua || '');
  let os = 'Masaüstü';
  if (/iPhone/i.test(s)) os = 'iPhone';
  else if (/iPad/i.test(s)) os = 'iPad';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/Macintosh|Mac OS/i.test(s)) os = 'Mac';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Linux/i.test(s)) os = 'Linux';

  let br = 'Tarayıcı';
  if (/Edg\//i.test(s)) br = 'Edge';
  else if (/OPR\//i.test(s)) br = 'Opera';
  else if (/Chrome\//i.test(s) && !/Chromium/i.test(s)) br = 'Chrome';
  else if (/Safari\//i.test(s) && !/Chrome/i.test(s)) br = 'Safari';
  else if (/Firefox\//i.test(s)) br = 'Firefox';
  return `${os} · ${br}`;
}

export function createAuthManager({ dataDir, onKickSession }) {
  const authFile = path.join(dataDir, 'auth-state.json');
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL || '';
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || '';

  const defaultAdminPass = process.env.ADMIN_PASSWORD || 'KaanAdmin2026!';
  const defaultGuestPass = process.env.GUEST_PASSWORD || 'GMT2026';

  let state = null;
  const loginAttempts = new Map(); // ip -> { count, resetAt }

  function makeInitialState() {
    const adminCred = hashSecret(defaultAdminPass);
    return {
      secret: process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex'),
      adminHash: adminCred.hash,
      adminSalt: adminCred.salt,
      globalStealthCut: false,
      guestCodes: [
        {
          id: 'default',
          label: 'Genel Arkadaş Şifresi',
          code: defaultGuestPass,
          stealthCut: false,
          disabled: false,
          createdAt: Date.now(),
          loginCount: 0,
        },
      ],
      sessions: {}, // sid -> { sid, role, codeId, codeLabel, createdAt, lastSeenAt, ipMasked, device, tab, stealthCut, revoked }
      stats: {
        totalGuestLogins: 0,
        loginHistory: [], // son 200 giriş timestamp + codeLabel + device
      },
    };
  }

  function loadLocal() {
    try {
      if (fs.existsSync(authFile)) {
        const parsed = JSON.parse(fs.readFileSync(authFile, 'utf8'));
        if (parsed && parsed.secret && parsed.adminHash && Array.isArray(parsed.guestCodes)) {
          state = parsed;
          if (!state.sessions) state.sessions = {};
          if (!state.stats) state.stats = { totalGuestLogins: 0, loginHistory: [] };
          return;
        }
      }
    } catch {
      /* fallback to initial */
    }
    state = makeInitialState();
    saveLocal();
  }

  let saveTimer = null;
  function saveLocal() {
    try {
      fs.writeFileSync(authFile, JSON.stringify(state, null, 2));
    } catch (err) {
      console.error('[auth] disk kayıt hatası:', err.message);
    }
  }

  function persist(immediate = false) {
    if (immediate) {
      saveLocal();
      pushRedis().catch(() => {});
      return;
    }
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveLocal();
      pushRedis().catch(() => {});
    }, 1500);
  }

  async function pushRedis() {
    if (!redisUrl || !redisToken) return;
    await fetch(`${redisUrl}/set/${encodeURIComponent(REDIS_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${redisToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(state),
      signal: AbortSignal.timeout(5000),
    });
  }

  async function pullRedis() {
    if (!redisUrl || !redisToken) return;
    try {
      const res = await fetch(`${redisUrl}/get/${encodeURIComponent(REDIS_KEY)}`, {
        headers: { Authorization: `Bearer ${redisToken}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return;
      const j = await res.json();
      if (!j?.result) return;
      const parsed = typeof j.result === 'string' ? JSON.parse(j.result) : j.result;
      if (parsed && parsed.secret && parsed.adminHash && Array.isArray(parsed.guestCodes)) {
        state = parsed;
        if (!state.sessions) state.sessions = {};
        if (!state.stats) state.stats = { totalGuestLogins: 0, loginHistory: [] };
        saveLocal();
      }
    } catch {
      /* optional */
    }
  }

  loadLocal();
  // Eğer env var ile şifre açıkça değiştirilmişse başlangıçta senkronla (yoksa kayıtlı state korunur)
  pullRedis().catch(() => {});

  function signSid(sid) {
    const mac = crypto.createHmac('sha256', state.secret).update(sid).digest('base64url');
    return `${sid}.${mac}`;
  }

  function verifyCookieValue(val) {
    if (!val || typeof val !== 'string') return null;
    const dot = val.lastIndexOf('.');
    if (dot <= 0) return null;
    const sid = val.slice(0, dot);
    const mac = val.slice(dot + 1);
    const expected = crypto.createHmac('sha256', state.secret).update(sid).digest('base64url');
    try {
      const a = Buffer.from(mac);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      return sid;
    } catch {
      return null;
    }
  }

  function isSecureReq(req) {
    const proto = req.headers['x-forwarded-proto'];
    return proto === 'https' || Boolean(req.socket?.encrypted);
  }

  function buildSetCookie(req, sid) {
    const val = encodeURIComponent(signSid(sid));
    const secure = isSecureReq(req) ? '; Secure' : '';
    const maxAge = Math.floor(SESSION_TTL_MS / 1000);
    return `${COOKIE_NAME}=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  }

  function buildClearCookie(req) {
    const secure = isSecureReq(req) ? '; Secure' : '';
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
  }

  function pruneOldSessions() {
    const cutoff = Date.now() - SESSION_TTL_MS;
    let changed = false;
    for (const [sid, s] of Object.entries(state.sessions)) {
      if ((s.lastSeenAt || s.createdAt || 0) < cutoff) {
        delete state.sessions[sid];
        changed = true;
      }
    }
    if (changed) persist();
  }
  setInterval(pruneOldSessions, 30 * 60_000).unref();

  function isSessionStealthCut(sess) {
    if (!sess || sess.role === 'admin') return false;
    if (state.globalStealthCut) return true;
    if (sess.stealthCut) return true;
    const code = state.guestCodes.find((c) => c.id === sess.codeId);
    if (code && code.stealthCut) return true;
    return false;
  }

  function getSession(req, { touch = false, tab = null } = {}) {
    const cookies = parseCookies(req.headers.cookie);
    const sid = verifyCookieValue(cookies[COOKIE_NAME]);
    if (!sid) return { ok: false, reason: 'no_session' };
    const sess = state.sessions[sid];
    if (!sess || sess.revoked) return { ok: false, reason: 'revoked' };
    if (Date.now() - (sess.lastSeenAt || sess.createdAt || 0) > SESSION_TTL_MS) {
      delete state.sessions[sid];
      persist();
      return { ok: false, reason: 'expired' };
    }
    if (touch) {
      sess.lastSeenAt = Date.now();
      if (tab && typeof tab === 'string') sess.tab = tab.slice(0, 24);
      persist();
    }
    if (isSessionStealthCut(sess)) {
      return { ok: false, reason: 'stealth_cut', session: sess };
    }
    return { ok: true, session: sess };
  }

  function checkRateLimit(ip) {
    const now = Date.now();
    const rec = loginAttempts.get(ip);
    if (!rec || rec.resetAt < now) {
      loginAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    rec.count += 1;
    return rec.count <= 20;
  }

  function attemptLogin(req, passwordRaw) {
    const ip = getClientIp(req);
    if (!checkRateLimit(ip)) {
      return { ok: false, status: 429, error: 'Çok fazla deneme yapıldı. 1 dakika sonra tekrar deneyin.' };
    }
    const pw = String(passwordRaw || '').trim();
    if (!pw) {
      return { ok: false, status: 400, error: 'Lütfen erişim şifresini girin.' };
    }

    const now = Date.now();
    const device = parseDevice(req.headers['user-agent']);
    const ipMasked = maskIp(ip);

    // 1. Önce Yönetici şifresini kontrol et (sessiz kesintiden etkilenmez)
    if (verifySecret(pw, state.adminSalt, state.adminHash)) {
      const sid = crypto.randomBytes(24).toString('base64url');
      const sess = {
        sid,
        role: 'admin',
        codeId: 'admin',
        codeLabel: 'Yönetici',
        createdAt: now,
        lastSeenAt: now,
        ipMasked,
        device,
        tab: 'radar',
        stealthCut: false,
        revoked: false,
      };
      state.sessions[sid] = sess;
      persist(true);
      return { ok: true, status: 200, session: sess, setCookie: buildSetCookie(req, sid) };
    }

    // 2. Misafir şifrelerinden eşleşeni bul
    const matched = state.guestCodes.find((c) => !c.disabled && c.code === pw);
    if (!matched) {
      // Global stealth cut aktifse şifre hatalı bile olsa teknik bakım mesajı verilebilir; değilse normal hatalı şifre
      if (state.globalStealthCut) {
        return {
          ok: false,
          status: 503,
          serviceUnavailable: true,
          error: 'Veri akışı geçici olarak bakım modunda (503). Lütfen daha sonra tekrar deneyin.',
        };
      }
      return { ok: false, status: 401, error: 'Geçersiz erişim şifresi.' };
    }

    // 3. Eğer global sessiz kesinti veya bu şifre sessiz kesilmişse:
    // Kullanıcıya "erişimin kesildi" deme, gerçekçi 503 bakım/sağlayıcı hatası ver!
    if (state.globalStealthCut || matched.stealthCut) {
      return {
        ok: false,
        status: 503,
        serviceUnavailable: true,
        error: 'Hyperliquid veri akışı geçici olarak yanıt vermiyor (503). Lütfen birkaç dakika sonra tekrar deneyin.',
      };
    }

    // 3b. Tek kullanımlık (1 giriş) veya maksimum cihaz limiti kontrolü
    if (matched.singleUse && (matched.loginCount || 0) >= 1) {
      return {
        ok: false,
        status: 403,
        error: 'Bu tek kullanımlık erişim şifresi daha önce kullanılmış.',
      };
    }
    const maxDev = Number(matched.maxDevices) || 0;
    if (maxDev > 0) {
      const activeForCode = Object.values(state.sessions).filter(
        (s) => s.role === 'guest' && !s.revoked && s.codeId === matched.id
      ).length;
      if (activeForCode >= maxDev) {
        return {
          ok: false,
          status: 403,
          error:
            maxDev === 1
              ? 'Bu erişim şifresi şu an başka bir cihazda aktif (tek cihaz limiti).'
              : `Bu erişim şifresi maksimum cihaz limitine ulaştı (${maxDev}/${maxDev}).`,
        };
      }
    }

    // 4. Başarılı misafir girişi
    const sid = crypto.randomBytes(24).toString('base64url');
    const sess = {
      sid,
      role: 'guest',
      codeId: matched.id,
      codeLabel: matched.label,
      createdAt: now,
      lastSeenAt: now,
      ipMasked,
      device,
      tab: 'radar',
      stealthCut: false,
      revoked: false,
    };
    state.sessions[sid] = sess;
    matched.loginCount = (matched.loginCount || 0) + 1;
    state.stats.totalGuestLogins = (state.stats.totalGuestLogins || 0) + 1;
    state.stats.loginHistory = [
      { at: now, codeId: matched.id, codeLabel: matched.label, device, ipMasked },
      ...(state.stats.loginHistory || []),
    ].slice(0, 200);
    persist(true);
    return { ok: true, status: 200, session: sess, setCookie: buildSetCookie(req, sid) };
  }

  function logout(req) {
    const cookies = parseCookies(req.headers.cookie);
    const sid = verifyCookieValue(cookies[COOKIE_NAME]);
    if (sid && state.sessions[sid]) {
      delete state.sessions[sid];
      if (onKickSession) onKickSession(sid);
      persist(true);
    }
    return { setCookie: buildClearCookie(req) };
  }

  function getOnlineCounts() {
    const now = Date.now();
    let onlineGuests = 0;
    let activeTodayGuests = 0;
    const dayAgo = now - 24 * 3600_000;
    for (const s of Object.values(state.sessions)) {
      if (s.role !== 'guest' || s.revoked) continue;
      if (now - (s.lastSeenAt || 0) <= ONLINE_TTL_MS && !isSessionStealthCut(s)) {
        onlineGuests += 1;
      }
      if ((s.lastSeenAt || s.createdAt || 0) >= dayAgo) {
        activeTodayGuests += 1;
      }
    }
    return { onlineGuests, activeTodayGuests };
  }

  function adminOverview() {
    const now = Date.now();
    const dayAgo = now - 24 * 3600_000;
    const sessions = Object.values(state.sessions)
      .filter((s) => !s.revoked)
      .map((s) => {
        const effectiveCut = isSessionStealthCut(s);
        const online = now - (s.lastSeenAt || 0) <= ONLINE_TTL_MS && !effectiveCut;
        return {
          sid: s.sid,
          role: s.role,
          codeId: s.codeId,
          codeLabel: s.codeLabel,
          createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt,
          ipMasked: s.ipMasked,
          device: s.device,
          tab: s.tab || 'radar',
          stealthCut: Boolean(s.stealthCut),
          effectiveCut,
          online,
        };
      })
      .sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
      });

    const guestSessions = sessions.filter((s) => s.role === 'guest');
    const onlineGuests = guestSessions.filter((s) => s.online).length;
    const todayLogins = (state.stats.loginHistory || []).filter((h) => h.at >= dayAgo).length;

    return {
      now,
      globalStealthCut: Boolean(state.globalStealthCut),
      counts: {
        onlineGuests,
        activeGuestSessions: guestSessions.length,
        todayLogins,
        totalGuestLogins: state.stats.totalGuestLogins || 0,
      },
      guestCodes: state.guestCodes.map((c) => ({
        id: c.id,
        label: c.label,
        code: c.code,
        stealthCut: Boolean(c.stealthCut),
        disabled: Boolean(c.disabled),
        maxDevices: Number(c.maxDevices) || 0,
        singleUse: Boolean(c.singleUse),
        createdAt: c.createdAt,
        loginCount: c.loginCount || 0,
        activeCount: guestSessions.filter((s) => s.codeId === c.id).length,
        onlineCount: guestSessions.filter((s) => s.codeId === c.id && s.online).length,
      })),
      sessions: guestSessions,
      recentLogins: (state.stats.loginHistory || []).slice(0, 25),
    };
  }

  function setGlobalStealthCut(enabled) {
    state.globalStealthCut = Boolean(enabled);
    if (state.globalStealthCut && onKickSession) {
      for (const s of Object.values(state.sessions)) {
        if (s.role === 'guest') onKickSession(s.sid);
      }
    }
    persist(true);
    return adminOverview();
  }

  function updateGuestCode({ id, code, label, stealthCut, maxDevices, singleUse, kickExisting = false }) {
    const target = state.guestCodes.find((c) => c.id === id);
    if (!target) return { error: 'Şifre kaydı bulunamadı.' };
    if (typeof label === 'string' && label.trim()) {
      target.label = label.trim().slice(0, 40);
    }
    let codeChanged = false;
    if (typeof code === 'string' && code.trim()) {
      const nextCode = code.trim();
      if (nextCode.length < 4) return { error: 'Şifre en az 4 karakter olmalıdır.' };
      if (verifySecret(nextCode, state.adminSalt, state.adminHash)) {
        return { error: 'Misafir şifresi yönetici şifresiyle aynı olamaz.' };
      }
      if (state.guestCodes.some((c) => c.id !== id && c.code === nextCode)) {
        return { error: 'Bu şifre başka bir kayıtta zaten kullanılıyor.' };
      }
      if (target.code !== nextCode) codeChanged = true;
      target.code = nextCode;
    }
    if (typeof singleUse === 'boolean') {
      target.singleUse = singleUse;
      if (singleUse) target.maxDevices = 1;
    }
    if (maxDevices !== undefined) {
      const n = Math.round(Number(maxDevices));
      if (Number.isFinite(n)) {
        target.maxDevices = Math.max(0, Math.min(50, n));
        if (target.maxDevices === 0) target.singleUse = false;
      }
    }
    if (codeChanged && target.singleUse) {
      target.loginCount = 0;
    }
    if (typeof stealthCut === 'boolean') {
      target.stealthCut = stealthCut;
      if (stealthCut && onKickSession) {
        for (const s of Object.values(state.sessions)) {
          if (s.role === 'guest' && s.codeId === id) onKickSession(s.sid);
        }
      }
    }
    if (kickExisting) {
      for (const [sid, s] of Object.entries(state.sessions)) {
        if (s.role === 'guest' && s.codeId === id) {
          s.revoked = true;
          delete state.sessions[sid];
          if (onKickSession) onKickSession(sid);
        }
      }
    }
    persist(true);
    return { ok: true, overview: adminOverview() };
  }

  function createGuestCode({ label, code, maxDevices = 0, singleUse = false }) {
    const cleanLabel = String(label || '').trim().slice(0, 40);
    const cleanCode = String(code || '').trim();
    if (!cleanLabel) return { error: 'Lütfen bir etiket (örn. kişi veya grup adı) girin.' };
    if (cleanCode.length < 4) return { error: 'Şifre en az 4 karakter olmalıdır.' };
    if (verifySecret(cleanCode, state.adminSalt, state.adminHash)) {
      return { error: 'Misafir şifresi yönetici şifresiyle aynı olamaz.' };
    }
    if (state.guestCodes.some((c) => c.code === cleanCode)) {
      return { error: 'Bu şifre zaten tanımlı.' };
    }
    const isSingle = Boolean(singleUse);
    const parsedMax = isSingle ? 1 : Math.max(0, Math.min(50, Math.round(Number(maxDevices) || 0)));
    const id = 'code_' + crypto.randomBytes(5).toString('hex');
    state.guestCodes.push({
      id,
      label: cleanLabel,
      code: cleanCode,
      stealthCut: false,
      disabled: false,
      maxDevices: parsedMax,
      singleUse: isSingle,
      createdAt: Date.now(),
      loginCount: 0,
    });
    persist(true);
    return { ok: true, overview: adminOverview() };
  }

  function deleteGuestCode(id) {
    if (id === 'default') return { error: 'Ana misafir şifresi silinemez, şifresini değiştirebilirsiniz.' };
    const idx = state.guestCodes.findIndex((c) => c.id === id);
    if (idx < 0) return { error: 'Şifre kaydı bulunamadı.' };
    state.guestCodes.splice(idx, 1);
    for (const [sid, s] of Object.entries(state.sessions)) {
      if (s.role === 'guest' && s.codeId === id) {
        delete state.sessions[sid];
        if (onKickSession) onKickSession(sid);
      }
    }
    persist(true);
    return { ok: true, overview: adminOverview() };
  }

  function setSessionStealthCut(sid, enabled) {
    const s = state.sessions[sid];
    if (!s || s.role === 'admin') return { error: 'Oturum bulunamadı.' };
    s.stealthCut = Boolean(enabled);
    if (s.stealthCut && onKickSession) onKickSession(sid);
    persist(true);
    return { ok: true, overview: adminOverview() };
  }

  function revokeSession(sid) {
    const s = state.sessions[sid];
    if (!s || s.role === 'admin') return { error: 'Oturum bulunamadı.' };
    delete state.sessions[sid];
    if (onKickSession) onKickSession(sid);
    persist(true);
    return { ok: true, overview: adminOverview() };
  }

  function changeAdminPassword(newPassword) {
    const pw = String(newPassword || '').trim();
    if (pw.length < 6) return { error: 'Yönetici şifresi en az 6 karakter olmalıdır.' };
    if (state.guestCodes.some((c) => c.code === pw)) {
      return { error: 'Yönetici şifresi misafir şifresiyle aynı olamaz.' };
    }
    const cred = hashSecret(pw);
    state.adminHash = cred.hash;
    state.adminSalt = cred.salt;
    persist(true);
    return { ok: true };
  }

  return {
    getSession,
    attemptLogin,
    logout,
    getOnlineCounts,
    adminOverview,
    setGlobalStealthCut,
    updateGuestCode,
    createGuestCode,
    deleteGuestCode,
    setSessionStealthCut,
    revokeSession,
    changeAdminPassword,
    isDefaultAdmin: () => !process.env.ADMIN_PASSWORD,
  };
}
