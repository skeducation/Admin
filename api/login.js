// POST {password}. Env: ADMIN_PASSWORD. Sets an HttpOnly session cookie (cannot be faked from the browser console).
import { send, readJson, newSid, sha, safeEq, userAgent, throttleLeft, throttleFail, throttleClear, logAttempt, dbSet, tg } from './_lib/core.js';
import { preflight, setCookie, sessionHours } from './_lib/admin.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false });
  try {
    const ip = await preflight(req, res); if (!ip) return;
    const pw = String(process.env.ADMIN_PASSWORD || '').trim();
    if (!pw) return send(res, 503, { ok: false, error: 'ADMIN_PASSWORD not set' });
    const wait = await throttleLeft('adm', ip);
    if (wait) return send(res, 429, { ok: false, error: 'locked', wait });
    const b = await readJson(req), given = String(b.password || '').trim().slice(0, 200);
    if (!given || !safeEq(given, pw)) {
      await logAttempt({ type: 'admin', ip, loginId: '(admin panel)', reason: 'bad_password', ua: userAgent(req) });
      const lock = await throttleFail('adm', ip, +process.env.MAX_ADMIN_FAILS || 4);
      if (lock) tg('🚨 HIM ADMIN: wrong admin password\nIP: ' + ip + '\nLocked for ' + Math.ceil(lock / 60) + ' min');
      return send(res, 401, { ok: false, error: 'bad', wait: lock || 0 });
    }
    await throttleClear('adm', ip);
    const sid = newSid(), ms = sessionHours() * 3600e3, exp = Date.now() + ms;
    await dbSet('admin_sessions/' + sha(sid), { ok: true, ip, ua: userAgent(req), createdAt: new Date().toISOString(), expiresAt: exp });
    setCookie(res, sid, Math.floor(ms / 1000));
    tg('🔐 HIM ADMIN: login\nIP: ' + ip);
    return send(res, 200, { ok: true, exp });
  } catch (e) { console.error('Admin API failure:', e); return send(res, 500, { ok: false, error: 'server' }); }
}
