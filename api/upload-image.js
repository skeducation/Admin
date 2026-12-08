// Env: IMGBB_API_KEY. Admin session required.
import { send } from './_lib/core.js';
import { requireAdmin } from './_lib/admin.js';
export const config = { api: { bodyParser: false } };
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method_not_allowed' });
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const key = String(process.env.IMGBB_API_KEY || '').trim();
    if (!key) return send(res, 503, { ok: false, error: 'Image hosting is not configured (IMGBB_API_KEY missing)' });
    const contentType = String(req.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
    const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
    if (!allowedTypes.has(contentType)) return send(res, 415, { ok: false, error: 'Unsupported image format. Use JPG, PNG, WebP or GIF.' });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) return send(res, 413, { ok: false, error: 'Banner too large (maximum 4 MB)' });
      chunks.push(chunk);
    }
    if (!size) return send(res, 400, { ok: false, error: 'No image data received. Select the image again.' });
    const image = Buffer.concat(chunks).toString('base64');
    const upstream = await fetch('https://api.imgbb.com/1/upload?key=' + encodeURIComponent(key), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ image })
    });
    const result = await upstream.json().catch(() => ({}));
    const url = result && result.data && (result.data.display_url || result.data.url);
    if (!upstream.ok || !url) {
      const message = String(result?.error?.message || 'Image host rejected the upload').slice(0, 180);
      console.error('ImgBB banner upload rejected:', upstream.status, message);
      return send(res, 502, { ok: false, error: 'Image host error: ' + message });
    }
    return send(res, 200, { ok: true, url });
  } catch (error) {
    console.error('Banner upload handler failed:', error && error.message || error);
    return send(res, 500, { ok: false, error: 'Banner upload server error. Retry once; if it repeats, check Vercel Function Logs.' });
  }
}