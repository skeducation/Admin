// POST {gmail, name, password}: admin creates an account or resets a password using gmail (hashed on the server).
import { send, readJson, dbGet, dbSet, dbPatch, makePw, accountKey } from './_lib/core.js';
import { requireAdmin, blockSessionsWhere } from './_lib/admin.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false });
  try {
    const a = await requireAdmin(req, res); if (!a) return;
    const b = await readJson(req);
    
    // loginId ya gmail dono support karega, trim aur lowercase karke save hoga
    const gmail = String(b.gmail || b.loginId || '').trim().toLowerCase();
    const pw = String(b.password || '');
    const name = String(b.name || '').trim().slice(0, 40);

    // Gmail/Email format validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(gmail)) {
      return send(res, 400, { ok: false, error: 'bad_gmail' });
    }

    if (pw.length < 6 || pw.length > 64) return send(res, 400, { ok: false, error: 'bad_password' });

    const key = accountKey(gmail), old = await dbGet('accounts/' + key), now = new Date().toISOString(), rec = await makePw(pw);
    
    if (old) {
      await dbPatch('accounts/' + key, Object.assign(rec, { name: name || old.name || gmail, gmail, email: gmail, userId: gmail, passwordResetAt: now, passwordResetBy: 'admin' }));
      await blockSessionsWhere((s) => accountKey(s.gmail || s.loginId) === key); // old logins of this account end
    } else {
      await dbSet('accounts/' + key, Object.assign({ 
        name: name || gmail, 
        gmail: gmail,
        email: gmail,
        userId: gmail, // backward compatibility ke liye
        contact: 'admin-created', 
        createdAt: now, 
        createdBy: 'admin' 
      }, rec));
    }
    
    return send(res, 200, { ok: true, created: !old });
  } catch (e) { 
    return send(res, 500, { ok: false, error: 'server' }); 
  }
}
