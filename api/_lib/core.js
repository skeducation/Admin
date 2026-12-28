// Shared server helpers (Vercel serverless, Node 18+). No npm packages needed.
// Talks to Firebase Realtime Database with a SERVICE ACCOUNT (env FIREBASE_SERVICE_ACCOUNT),
// so the database rules can stay CLOSED for accounts / sessions / IPs.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
const pbkdf2 = promisify(crypto.pbkdf2);

const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/* ---------------- Google service account ---------------- */
let _sa = null;
export function serviceAccount() {
  if (_sa) return _sa;
  let raw = String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) throw new Error('firebase service account missing');
  if (raw[0] !== '{') {
    try { raw = Buffer.from(raw, 'base64').toString('utf8'); }
    catch (e) { throw new Error('firebase service account invalid json'); }
  }
  let j;
  try { j = JSON.parse(raw); } catch (e) { throw new Error('firebase service account invalid json'); }
  if (!j || !j.client_email || !j.private_key) throw new Error('firebase service account incomplete');
  j.private_key = String(j.private_key).replace(/\\n/g, '\n');
  return (_sa = j);
}
function signJwt(payload, key) {
  const h = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify(payload));
  const s = crypto.createSign('RSA-SHA256').update(h + '.' + p).sign(key);
  return h + '.' + p + '.' + b64u(s);
}
let _tok = { v: '', exp: 0 };
async function accessToken() {
  if (_tok.v && Date.now() < _tok.exp - 60000) return _tok.v;
  const sa = serviceAccount(), now = Math.floor(Date.now() / 1000);
  const jwt = signJwt({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600
  }, sa.private_key);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('google auth failed ' + r.status + (j.error ? ' ' + String(j.error) : ''));
  _tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return _tok.v;
}
/* Firebase Auth custom token (used by the ADMIN site so the browser gets "admin" rights in the database rules) */
export function customToken(uid, claims) {
  const sa = serviceAccount(), now = Math.floor(Date.now() / 1000);
  return signJwt({
    iss: sa.client_email, sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now, exp: now + 3600, uid, claims
  }, sa.private_key);
}

/* ---------------- Realtime Database (REST, service account) ---------------- */
async function dbReq(method, path, body, qs) {
  const base = String(process.env.FIREBASE_DATABASE_URL || '').replace(/\/$/, '');
  if (!/^https:\/\//i.test(base)) throw new Error('firebase database url missing or invalid');
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(base + '/' + path + '.json' + (qs ? '?' + qs : ''), {
        method,
        headers: Object.assign({ Authorization: 'Bearer ' + await accessToken() }, body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      const t = await r.text();
      let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
      if (r.ok) return j;
      last = 'DB ' + method + ' ' + path + ' ' + r.status + (t ? ' ' + t.slice(0, 300) : '');
      if (r.status === 401 || r.status === 408 || r.status === 429 || r.status >= 500) {
        _tok = { v: '', exp: 0 };
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
        continue;
      }
      break;
    } catch (e) {
      last = String(e && e.message || 'DB request failed');
      if (attempt < 2) { await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1))); continue; }
    }
  }
  throw new Error(last || 'DB request failed');
}
export const dbGet = (p, qs) => dbReq('GET', p, undefined, qs);
export const dbSet = (p, v) => dbReq('PUT', p, v);
export const dbPatch = (p, v) => dbReq('PATCH', p, v);
export const dbPush = (p, v) => dbReq('POST', p, v);
export const dbDel = (p) => dbReq('DELETE', p);


/* ---------------- User browser push alerts (Firebase Cloud Messaging) ---------------- */
export async function pushUserAlert(uids, title, body, eventType, url) {
  try {
    const sa=serviceAccount();
    const projectId=String(sa.project_id||process.env.FIREBASE_PROJECT_ID||'').trim();
    if(process.env.FIREBASE_PROJECT_ID&&sa.project_id&&process.env.FIREBASE_PROJECT_ID!==sa.project_id)console.warn('FCM project ID env mismatch; using service-account project:',sa.project_id);
    if(!projectId)return false;
    const wanted=Array.isArray(uids)?uids.map(String).filter(Boolean):[];
    const all=await dbGet('user_push_tokens');
    if(!all||typeof all!=='object')return false;
    const entries=[];
    for(const [uid,tokens] of Object.entries(all)){
      if(wanted.length&&!wanted.includes(uid))continue;
      if(tokens&&typeof tokens==='object')for(const [key,v] of Object.entries(tokens))if(v&&v.token)entries.push([uid,key,v]);
    }
    if(!entries.length){console.error('FCM user alert has no registered user tokens');return false;}
    const access=await accessToken();
    let sent=0;
    for(let offset=0;offset<entries.length;offset+=100){
      const batch=entries.slice(offset,offset+100);
      await Promise.all(batch.map(async([uid,key,v])=>{
        const payload={message:{token:v.token,notification:{title:String(title).slice(0,80),body:String(body).slice(0,180)},android:{priority:'HIGH',notification:{channelId:'him_app_alerts',icon:'him_app_icon',sound:'default'}},data:{type:String(eventType||'chat'),url:String(url||'/chat.html')},webpush:{headers:{Urgency:'high'},notification:{icon:'/icons/him-apps-bear.svg?v=3',badge:'/icons/him-apps-bear.svg?v=3',tag:'him-user-'+String(eventType||'chat')+'-'+Date.now()}}}};
        const rr=await fetch('https://fcm.googleapis.com/v1/projects/'+encodeURIComponent(projectId)+'/messages:send',{method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify(payload)});
        const jj=await rr.json().catch(()=>({}));
        if(rr.ok)sent++;
        else if(/UNREGISTERED|registration-token-not-registered|invalid-registration-token/i.test(JSON.stringify(jj)))await dbDel('user_push_tokens/'+uid+'/'+key).catch(()=>{});
        else console.error('FCM user send rejected:',rr.status,JSON.stringify(jj).slice(0,500));
      }));
    }
    if(!sent)console.error('FCM user alert delivered to zero devices; token entries:',entries.length);
    return sent>0;
  }catch(e){console.error('User push failed:',e&&e.message);return false;}
}

/* ---------------- small utilities ---------------- */
export const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const newSid = () => crypto.randomBytes(32).toString('hex');
export function safeEq(a, b) { // constant time, any length
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
}
export function clientIp(req) {
  const h = req.headers || {};
  let ip = h['x-vercel-forwarded-for'] || h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || (req.socket && req.socket.remoteAddress) || '';
  ip = String(ip).trim().replace(/^::ffff:/, '');
  return ip || 'unknown';
}
export const ipKey = (ip) => String(ip).replace(/[.#$\[\]\/:]/g, '_');
export const userAgent = (req) => String((req.headers || {})['user-agent'] || '').slice(0, 200);
export const accountKey = (id) => String(id || '').trim().toLowerCase().replace(/[.#$/\[\]\s]/g, '_');
export function send(res, status, obj) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(obj);
}
export async function readJson(req) {
  let b = req.body;
  if (b === undefined || b === null) {
    const chunks = []; for await (const c of req) chunks.push(c);
    b = Buffer.concat(chunks).toString('utf8');
  }
  if (Buffer.isBuffer(b)) b = b.toString('utf8');
  if (typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch (e) { b = {}; } }
  return b && typeof b === 'object' ? b : {};
}
export function parseCookies(req) {
  const o = {}; String((req.headers || {}).cookie || '').split(/;\s*/).forEach((p) => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1)); });
  return o;
}

/* ---------------- passwords (server side, PBKDF2-SHA256) ---------------- */
export const PW_ITER = 120000;
export async function makePw(pw) {
  const salt = crypto.randomBytes(16).toString('base64');
  const hash = (await pbkdf2(String(pw), Buffer.from(salt, 'base64'), PW_ITER, 32, 'sha256')).toString('base64');
  return { passwordHash: hash, salt, iter: PW_ITER, algo: 'pbkdf2-sha256' };
}
// works for accounts created by the OLD browser code too (same PBKDF2 params, or the very old plain SHA-256 hex)
export async function checkPw(pw, acc) {
  pw = String(pw);
  if (acc && acc.algo === 'pbkdf2-sha256' && acc.salt) {
    const h = (await pbkdf2(pw, Buffer.from(acc.salt, 'base64'), acc.iter || PW_ITER, 32, 'sha256')).toString('base64');
    return { ok: safeEq(h, acc.passwordHash || ''), legacy: false };
  }
  return { ok: !!acc && safeEq(sha(pw), acc.passwordHash || ''), legacy: true };
}
export async function dummyPw() { await pbkdf2('x', Buffer.from('AAAAAAAAAAAAAAAAAAAAAA==', 'base64'), PW_ITER, 32, 'sha256'); }

/* ---------------- IP block + brute-force throttle ---------------- */
const _blkCache = new Map();
export async function isIpBlocked(ip) {
  const extra = String(process.env.BLOCKED_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (extra.includes(ip)) return true;
  const k = ipKey(ip), c = _blkCache.get(k);
  if (c && Date.now() - c.t < 15000) return c.v;
  try {
    const v = !!(await dbGet('blocked_ips/' + k));
    _blkCache.set(k, { t: Date.now(), v });
    return v;
  } catch (e) {
    // The IP-block list is an optional security node. A transient Firebase
    // read failure must not turn every authenticated Admin/VIP API call into HTTP 500.
    console.error('IP block lookup failed:', e && e.message || e);
    _blkCache.set(k, { t: Date.now(), v: false });
    return false;
  }
}
export const forgetIpCache = () => _blkCache.clear();

// Best-effort IP intelligence: block confirmed VPN/proxy/Tor exit IPs. Provider outages fail open.
const _vpnCache = new Map();
export async function isVpnIp(ip) {
  ip = String(ip || '').trim();
  if (!ip || ip === 'unknown' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip) || ip === '::1') return false;
  const cached = _vpnCache.get(ip);
  if (cached && Date.now() - cached.t < 5 * 60e3) return cached.v;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 2500);
  try {
    const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip) + '?fields=success,security', {signal:controller.signal,headers:{Accept:'application/json'}});
    if (!r.ok) { _vpnCache.set(ip, {v:false,t:Date.now()}); return false; }
    const d = await r.json();
    if (d.success !== true || !d.security) { _vpnCache.set(ip, {v:false,t:Date.now()}); return false; }
    const blocked = d.security.vpn === true || d.security.proxy === true || d.security.tor === true;
    _vpnCache.set(ip,{v:blocked,t:Date.now()});
    if (_vpnCache.size > 3000) _vpnCache.clear();
    return blocked;
  } catch(e) { _vpnCache.set(ip, {v:false,t:Date.now()}); return false; }
  finally { clearTimeout(timer); }
}

// ns = "user" | "adm" | "secpw" | "signup" : separate counters
export async function throttleLeft(ns, ip) {
  const r = await dbGet('ip_fail/' + ns + '/' + ipKey(ip));
  return r && r.lockUntil > Date.now() ? Math.ceil((r.lockUntil - Date.now()) / 1000) : 0;
}
export async function throttleFail(ns, ip, max, windowMs) {
  const k = 'ip_fail/' + ns + '/' + ipKey(ip), r = (await dbGet(k)) || {}, now = Date.now();
  windowMs = windowMs || 15 * 60e3;
  let count = r.windowStart && now - r.windowStart < windowMs ? (r.count || 0) + 1 : 1;
  const windowStart = count === 1 ? now : r.windowStart;
  let strikes = r.strikes || 0, lockUntil = 0;
  if (count >= max) { strikes++; lockUntil = now + Math.min(24 * 3600e3, 15 * 60e3 * Math.pow(2, strikes - 1)); count = 0; }
  await dbSet(k, { ip, count, windowStart, strikes, lockUntil, last: now });
  return lockUntil ? Math.ceil((lockUntil - now) / 1000) : 0;
}
export const throttleClear = (ns, ip) => dbDel('ip_fail/' + ns + '/' + ipKey(ip)).catch(() => {});
export async function logAttempt(o) {
  try { await dbPush('login_attempts', Object.assign({ at: new Date().toISOString() }, o)); } catch (e) {}
}

/* ---------------- Telegram alerts (env TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID) ---------------- */
export async function tg(text) {
  const t = process.env.TELEGRAM_BOT_TOKEN, c = process.env.TELEGRAM_CHAT_ID;
  if (!t || !c) return false;
  try {
    const r = await fetch('https://api.telegram.org/bot' + t + '/sendMessage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: c, text: String(text).slice(0, 3500) }) });
    return r.ok;
  } catch (e) { return false; }
}

/* ---------------- Firebase web config from env (served by /api/config) ---------------- */
export function webConfig() {
  const e = process.env;
  return {
    apiKey: e.FIREBASE_API_KEY || '', authDomain: e.FIREBASE_AUTH_DOMAIN || '', databaseURL: e.FIREBASE_DATABASE_URL || '',
    projectId: e.FIREBASE_PROJECT_ID || '', storageBucket: e.FIREBASE_STORAGE_BUCKET || '',
    messagingSenderId: e.FIREBASE_MESSAGING_SENDER_ID || '', appId: e.FIREBASE_APP_ID || ''
  };
}
