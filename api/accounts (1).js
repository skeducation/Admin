// POST {loginId, name, password}: admin creates an account or resets a password (hashed on the server).
import { send, readJson, dbGet, dbSet, dbPatch, makePw, accountKey } from './_lib/core.js';
import { requireAdmin, blockSessionsWhere } from './_lib/admin.js';
export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false });
  try {
    const a = await requireAdmin(req, res); if (!a) return;
    const b = await readJson(req), id = String(b.loginId || '').trim(), pw = String(b.password || ''), name = String(b.name || '').trim().slice(0, 40);
    const n = [...id].length;
    if (/\s/.test(id) || /[\u0000-\u001f\u007f]/.test(id) || n < 4 || n > 24) return send(res, 400, { ok: false, error: 'bad_id' });
    if (pw.length < 6 || pw.length > 64) return send(res, 400, { ok: false, error: 'bad_password' });
    const key = accountKey(id), old = await dbGet('accounts/' + key), now = new Date().toISOString(), rec = await makePw(pw);
    if (old) {
      await dbPatch('accounts/' + key, Object.assign(rec, { name: name || old.name || id, passwordResetAt: now, passwordResetBy: 'admin' }));
      await blockSessionsWhere((s) => accountKey(s.loginId) === key); // old logins of this account end
    } else await dbSet('accounts/' + key, Object.assign({ name: name || id, userId: id, contact: 'admin-created', createdAt: now, createdBy: 'admin' }, rec));
    return send(res, 200, { ok: true, created: !old });
  } catch (e) { return send(res, 500, { ok: false, error: 'server' }); }
}
