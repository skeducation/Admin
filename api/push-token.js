import { requireAdmin } from './_lib/admin.js';
import { dbSet, dbDel, send, readJson, sha } from './_lib/core.js';
export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'DELETE') return send(res, 405, { ok: false });
  const admin = await requireAdmin(req, res); if (!admin) return;
  const b = await readJson(req);
  if (req.method === 'DELETE') { await dbDel('admin_push_tokens/' + sha(String(b.token || '')).slice(0, 40)); return send(res, 200, { ok: true }); }
  const token = String(b.token || '').trim();
  if (token.length < 50 || token.length > 5000) return send(res, 400, { ok: false, error: 'bad_token' });
  const key = sha(token).slice(0, 40);
  await dbSet('admin_push_tokens/' + key, { token, createdAt: new Date().toISOString(), ua: String((req.headers || {})['user-agent'] || '').slice(0, 160) });
  return send(res, 200, { ok: true });
}
