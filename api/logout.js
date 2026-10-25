import { send, dbPatch } from './_lib/core.js';
import { requireAdmin, clearCookie } from './_lib/admin.js';
export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false });
  try { const a = await requireAdmin(req, res); if (a) await dbPatch('admin_sessions/' + a.h, { ok: false, endedAt: new Date().toISOString() }); clearCookie(res); return send(res, 200, { ok: true }); }
  catch (e) { clearCookie(res); return send(res, 200, { ok: true }); }
}
