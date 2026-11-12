import { dbGet, dbPatch, sha, send, clientIp, parseCookies, isIpBlocked, isVpnIp, accountKey } from './core.js';

export const COOKIE = 'him_adm';
export const sessionHours = () => +process.env.ADMIN_SESSION_HOURS || 12;

// Optional: ADMIN_ALLOWED_IPS="1.2.3.4,5.6.7.8"  -> ONLY these IPs can reach the admin API at all.
export function ipAllowed(ip) {
  const l = String(process.env.ADMIN_ALLOWED_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return !l.length || l.includes(ip);
}
// CSRF: every POST must carry a custom header + same-origin (a foreign website cannot send this header).
export function sameOrigin(req) {
  if (req.method === 'GET') return true;
  if ((req.headers || {})['x-requested-with'] !== 'him-admin') return false;
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch (e) { return false; }
}
export const setCookie = (res, sid, maxAge) => res.setHeader('Set-Cookie', COOKIE + '=' + sid + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + maxAge);
export const clearCookie = (res) => res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');

// IP allow-list + CSRF + IP block. Returns the IP, or null after sending the error response.
export async function preflight(req, res) {
  const ip = clientIp(req);
  if (!ipAllowed(ip)) { send(res, 403, { ok: false, error: 'ip_not_allowed' }); return null; }
  if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'bad_origin' }); return null; }
  if (await isIpBlocked(ip)) { send(res, 403, { ok: false, error: 'ip_blocked' }); return null; }
  if (await isVpnIp(ip)) { send(res, 403, { ok: false, error: 'vpn_blocked' }); return null; }
  return ip;
}
// Valid admin session cookie required. Returns {ip, h, s} or null after sending 401.
export async function requireAdmin(req, res) {
  const ip = await preflight(req, res); if (!ip) return null;
  const sid = parseCookies(req)[COOKIE] || '';
  if (!/^[a-f0-9]{64}$/.test(sid)) { send(res, 401, { ok: false, error: 'login' }); return null; }
  const h = sha(sid), s = await dbGet('admin_sessions/' + h);
  if (!s || s.ok !== true || !(s.expiresAt > Date.now()) || (process.env.ADMIN_BIND_IP === '1' && s.ip !== ip)) { send(res, 401, { ok: false, error: 'login' }); return null; }
  return { ip, h, s };
}
// Blocks every login session (users) of one account.
export async function blockSessionsWhere(pred) {
  const all = (await dbGet('sessions')) || {}, upd = {};
  Object.entries(all).forEach(([h, s]) => { if (s && pred(s) && s.status !== 'blocked') { upd[h + '/status'] = 'blocked'; upd[h + '/blockedAt'] = new Date().toISOString(); } });
  if (Object.keys(upd).length) await dbPatch('sessions', upd);
  return Object.keys(upd).length / 2;
}
export { accountKey };
