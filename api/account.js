// GET: list all accounts | POST: admin creates an account or resets a password
import { send, readJson, dbGet, dbSet, dbPatch, dbList, makePw, accountKey } from './_lib/core.js';
import { requireAdmin, blockSessionsWhere } from './_lib/admin.js';

export default async function handler(req, res) {
  try {
    const a = await requireAdmin(req, res); 
    if (!a) return;

    // 1. GET Request: Admin panel ke liye saare registered users ki list fetch karna
    if (req.method === 'GET') {
      const keys = await dbList('accounts/');
      const accounts = [];
      for (const k of keys) {
        const acc = await dbGet(k);
        if (acc) {
          accounts.push({
            loginId: acc.userId || k.replace('accounts/', ''),
            name: acc.name,
            contact: acc.contact || 'user-signup',
            createdAt: acc.createdAt,
            createdBy: acc.createdBy || 'user'
          });
        }
      }
      return send(res, 200, { ok: true, accounts });
    }

    // 2. POST Request: Admin dwara naya account create karna ya password reset karna
    if (req.method === 'POST') {
      const b = await readJson(req);
      const id = String(b.loginId || '').trim();
      const pw = String(b.password || '');
      const name = String(b.name || '').trim().slice(0, 40);
      
      const n = [...id].length;
      if (/\s/.test(id) || /[\u0000-\u001f\u007f]/.test(id) || n < 4 || n > 24) {
        return send(res, 400, { ok: false, error: 'bad_id' });
      }
      if (pw.length < 6 || pw.length > 64) {
        return send(res, 400, { ok: false, error: 'bad_password' });
      }

      const key = accountKey(id);
      const old = await dbGet('accounts/' + key);
      const now = new Date().toISOString();
      const rec = await makePw(pw);

      if (old) {
        await dbPatch('accounts/' + key, Object.assign(rec, { 
          name: name || old.name || id, 
          passwordResetAt: now, 
          passwordResetBy: 'admin' 
        }));
        await blockSessionsWhere((s) => accountKey(s.loginId) === key); // Purane sessions end ho jayenge
      } else {
        await dbSet('accounts/' + key, Object.assign({ 
          name: name || id, 
          userId: id, 
          contact: 'admin-created', 
          createdAt: now, 
          createdBy: 'admin' 
        }, rec));
      }
      return send(res, 200, { ok: true, created: !old });
    }

    return send(res, 405, { ok: false });
  } catch (e) { 
    return send(res, 500, { ok: false, error: 'server' }); 
  }
}
