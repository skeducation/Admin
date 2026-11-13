import { send, dbGet } from './_lib/core.js';
import { requireAdmin } from './_lib/admin.js';

// Read user/account records with the server-side service account. This avoids
// making the admin browser depend on client-side Realtime Database read rules.
export default async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'method_not_allowed' });
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (String(req.query && req.query.node || '') !== 'users') {
      return send(res, 400, { ok: false, error: 'invalid_node' });
    }
    const [users, accounts] = await Promise.all([dbGet('users'), dbGet('accounts')]);
    return send(res, 200, { ok: true, users: users || {}, accounts: accounts || {} });
  } catch (e) {
    console.error('Admin data read failed:', e);
    return send(res, 500, { ok: false, error: 'database_read_failed' });
  }
}
