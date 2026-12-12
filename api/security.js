// Security centre. Admin session cookie  +  SEC_VIEW_PASSWORD (env) are BOTH required for every call.
import { send, readJson, dbGet, dbSet, dbPatch, dbDel, ipKey, safeEq, userAgent, throttleLeft, throttleFail, throttleClear, logAttempt, forgetIpCache, accountKey, tg } from './_lib/core.js';
import { requireAdmin, blockSessionsWhere } from './_lib/admin.js';

const KEY = /^[a-f0-9]{64}$/, IP = /^[0-9a-fA-F:.]{3,45}$/;
const securityPasswords=()=>[process.env.SECRET_VIEW_PASSWORD,process.env.SEC_VIEW_PASSWORD].map(v=>String(v==null?'':v)).filter(Boolean);

async function gate(req, res, ip, b) {
  const wants = securityPasswords();
  if (!wants.length) { send(res, 503, { ok: false, error: 'SEC_VIEW_PASSWORD not set' }); return false; }
  const wait = await throttleLeft('secpw', ip);
  if (wait) { send(res, 429, { ok: false, error: 'locked', wait }); return false; }
  const given = String(b.secPass ?? b.secretPassword ?? '');
  const matched = given && wants.some(want => safeEq(given, want));
  if (!matched) {
    if (given) {
      await logAttempt({ type: 'admin-security-password', ip, loginId: '(security tab)', reason: 'bad_security_password', ua: userAgent(req) });
      const lock = await throttleFail('secpw', ip, 3);
      if (lock) tg('🚨 HIM ADMIN: wrong SECURITY password (3 times)\nIP: ' + ip);
    }
    send(res, 401, { ok: false, error: 'sec_password' }); return false;
  }
  await throttleClear('secpw', ip); return true;
}
function normalizeIndianPhone(value) {
  const raw = String(value || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return '+91' + digits;
  if (/^91[6-9]\d{9}$/.test(digits)) return '+91' + digits.slice(2);
  return raw.slice(0, 40);
}
async function blockIp(ip, reason) {
  await dbSet('blocked_ips/' + ipKey(ip), { ip, reason: String(reason || '').slice(0, 120), at: new Date().toISOString() });
  forgetIpCache();
  await blockSessionsWhere((s) => s.ip === ip);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false });
  try {
    const a = await requireAdmin(req, res); if (!a) return;
    const b = await readJson(req);
    if (!(await gate(req, res, a.ip, b))) return;
    const act = String(b.action || '');

    if (act === 'unlock') return send(res, 200, { ok: true });

    if (act === 'verified_phones') {
      const [raw, users] = await Promise.all([
        dbGet('verifiedPhoneRecords'),
        dbGet('users')
      ]);
      const archive = raw && typeof raw === 'object' ? { ...raw } : {};
      let migrated = 0;
      // Do not promote legacy users.phone values: only explicit, verified
      // Telegram contact records may appear in this sensitive archive.
      // Also sync explicitly verified Telegram numbers already attached to
      // HIM APP user profiles. The verified flag is required; never archive
      // an unverified or merely typed phone number.
      for (const [uid, u] of Object.entries(users || {})) {
        if (!u || u.telegramPhoneVerified !== true || !u.telegramPhone) continue;
        const digits = String(u.telegramPhone).replace(/\D/g, '');
        const indianDigits = digits.startsWith('91') ? digits.slice(2) : '';
        if (!/^[6-9]\d{9}$/.test(indianDigits)) continue;
        const telegramId = String(u.telegramId || u.telegramUserId || (/^\d+$/.test(String(uid)) ? uid : '')).trim();
        const key = telegramId || ('himapp_' + String(uid).replace(/[^\w-]/g, '_'));
        if (archive[key]) continue;
        const record = {
          telegramId,
          userId: String(uid).slice(0, 160),
          firstName: String(u.telegramFirstName || u.firstName || u.name || '').slice(0, 128),
          lastName: String(u.telegramLastName || u.lastName || '').slice(0, 128),
          username: String(u.telegramUsername || u.username || (users[telegramId] && users[telegramId].username) || '').replace(/^@/, '').slice(0, 64),
          phoneNumber: '+91' + indianDigits,
          verifiedAt: Number(u.telegramPhoneVerifiedAt || u.lastSeen || Date.now()) || Date.now(),
          consent: 'telegram_request_contact'
        };
        archive[key] = record;
        await dbSet('verifiedPhoneRecords/' + key, record);
        migrated++;
      }
      const records = Object.values(archive).filter(r => r && (r.telegramId || r.userId) && r.phoneNumber)
        .map(r => ({
          telegramId: String(r.telegramId || '').slice(0, 80),
          userId: String(r.userId || '').slice(0, 160),
          appUserName: (() => {
            const uid = String(r.userId || '');
            const tid = String(r.telegramId || '');
            const appUser = (uid && users[uid]) || (tid && users[tid]) ||
              Object.values(users || {}).find(u => u && String(u.telegramId || u.telegramUserId || u.telegram_id || '') === tid);
            if (!appUser) return '';
            return String(appUser.appUserName || appUser.himAppName || appUser.displayName || appUser.fullName || appUser.name || [appUser.firstName, appUser.lastName].filter(Boolean).join(' ') || '').trim().slice(0, 160);
          })(),
          firstName: String(r.firstName || '').slice(0, 100),
          lastName: String(r.lastName || '').slice(0, 100),
          contactFirstName: String(r.contactFirstName || '').slice(0, 128),
          contactLastName: String(r.contactLastName || '').slice(0, 128),
          contactPhoneNumber: normalizeIndianPhone(r.contactPhoneNumber),
          contactUserId: String(r.contactUserId || '').slice(0, 80),
          contactVcard: String(r.contactVcard || '').slice(0, 4096),
          username: String(r.username || (r.telegramId && users[r.telegramId] && users[r.telegramId].username) || '').replace(/^@/, '').slice(0, 100),
          phoneNumber: normalizeIndianPhone(r.phoneNumber),
          verifiedAt: Number(r.verifiedAt) || 0,
          consent: r.consent === 'telegram_request_contact'
        }))
        .filter(r => {
          const digits = String(r.phoneNumber || '').replace(/\D/g, '');
          const indian = digits.startsWith('91') ? digits.slice(2) : '';
          return r.consent && (r.telegramId || r.userId) && /^[6-9]\d{9}$/.test(indian);
        })
        .sort((a, b) => b.verifiedAt - a.verifiedAt)
        .slice(0, 2000);
      return send(res, 200, { ok: true, records, total: records.length, migrated });
    }

    if (act === 'overview') {
      const [sess, adm, blk, att] = await Promise.all([dbGet('sessions'), dbGet('admin_sessions'), dbGet('blocked_ips'), dbGet('login_attempts', 'orderBy="$key"&limitToLast=400')]);
      const blockedKeys = new Set(Object.keys(blk || {}));
      const sessions = Object.entries(sess || {}).map(([key, s]) => Object.assign({ key, id: key.slice(0, 12), ipBlocked: blockedKeys.has(ipKey(s.ip || '')) }, s))
        .sort((x, y) => String(y.lastSeen).localeCompare(String(x.lastSeen))).slice(0, 500);
      const adminSessions = Object.entries(adm || {}).map(([key, s]) => Object.assign({ key, id: key.slice(0, 12), current: key === a.h }, s))
        .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))).slice(0, 50);
      const attempts = Object.values(att || {}).sort((x, y) => String(y.at).localeCompare(String(x.at)));
      const by = {};
      attempts.forEach((t) => {
        const o = by[t.ip] || (by[t.ip] = { ip: t.ip, count: 0, last: t.at, ids: [], types: {}, blocked: blockedKeys.has(ipKey(t.ip || '')) });
        o.count++; o.types[t.type] = (o.types[t.type] || 0) + 1;
        if (t.loginId && o.ids.length < 6 && !o.ids.includes(t.loginId)) o.ids.push(t.loginId);
      });
      return send(res, 200, {
        ok: true, me: { ip: a.ip, sid: a.h.slice(0, 12) }, sessions, adminSessions,
        blockedIps: Object.values(blk || {}).sort((x, y) => String(y.at).localeCompare(String(x.at))),
        attempts: attempts.slice(0, 150), attemptsByIp: Object.values(by).sort((x, y) => y.count - x.count).slice(0, 100)
      });
    }

    if (act === 'block_ip') {
      const ip = String(b.ip || '').trim();
      if (!IP.test(ip)) return send(res, 400, { ok: false, error: 'bad_ip' });
      if (ip === a.ip) return send(res, 400, { ok: false, error: 'own_ip' }); // never lock yourself out
      await blockIp(ip, b.reason || 'blocked by admin'); return send(res, 200, { ok: true });
    }
    if (act === 'unblock_ip') {
      const ip = String(b.ip || '').trim(); if (!IP.test(ip)) return send(res, 400, { ok: false, error: 'bad_ip' });
      const k = ipKey(ip);
      await dbDel('blocked_ips/' + k); await Promise.all(['user', 'adm', 'secpw', 'signup'].map((ns) => dbDel('ip_fail/' + ns + '/' + k).catch(() => {})));
      forgetIpCache(); return send(res, 200, { ok: true });
    }
    if (['block_session', 'unblock_session', 'delete_session'].includes(act)) {
      const key = String(b.key || ''); if (!KEY.test(key)) return send(res, 400, { ok: false, error: 'bad_key' });
      const s = await dbGet('sessions/' + key); if (!s) return send(res, 404, { ok: false, error: 'not_found' });
      if (act === 'delete_session') await dbDel('sessions/' + key);
      else if (act === 'unblock_session') await dbPatch('sessions/' + key, { status: 'active' });
      else {
        await dbPatch('sessions/' + key, { status: 'blocked', blockedAt: new Date().toISOString() });
        if (b.alsoIp && s.ip && s.ip !== a.ip) await blockIp(s.ip, 'session ' + key.slice(0, 8) + ' blocked');
      }
      return send(res, 200, { ok: true });
    }
    if (act === 'block_account' || act === 'unblock_account') {
      const id = String(b.loginId || '').trim(); if (!id) return send(res, 400, { ok: false, error: 'bad_id' });
      const k = accountKey(id); if (!(await dbGet('accounts/' + k + '/userId'))) return send(res, 404, { ok: false, error: 'not_found' });
      await dbPatch('accounts/' + k, { blocked: act === 'block_account' });
      if (act === 'block_account') await blockSessionsWhere((s) => accountKey(s.loginId) === k);
      return send(res, 200, { ok: true });
    }
    if (act === 'kill_admin_session') {
      const key = String(b.key || ''); if (!KEY.test(key)) return send(res, 400, { ok: false, error: 'bad_key' });
      await dbPatch('admin_sessions/' + key, { ok: false, endedAt: new Date().toISOString() }); return send(res, 200, { ok: true });
    }
    if (act === 'clear_attempts') { await dbDel('login_attempts'); return send(res, 200, { ok: true }); }
    return send(res, 400, { ok: false, error: 'unknown_action' });
  } catch (e) { return send(res, 500, { ok: false, error: 'server' }); }
}
