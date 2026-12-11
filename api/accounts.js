// POST {gmail, name, password, secretPassword}: admin creates an account or resets a password.
// The same server-side Secret View Password used by Security Centre and VIP tools is required.
import { send, readJson, dbGet, dbSet, dbPatch, makePw, accountKey, safeEq, ipKey, throttleLeft, throttleFail, throttleClear, logAttempt, userAgent, tg } from './_lib/core.js';
import { requireAdmin, blockSessionsWhere } from './_lib/admin.js';

const securityPasswords=()=>[process.env.SECRET_VIEW_PASSWORD,process.env.SEC_VIEW_PASSWORD].map(v=>String(v==null?'':v)).filter(Boolean);

async function authorizeReset(req,res,admin,body){
  const wants=securityPasswords(),ip=admin.ip||'unknown';
  if(!wants.length){send(res,503,{ok:false,error:'security_not_configured'});return false;}
  const wait=await throttleLeft('secpw',ip);
  if(wait){send(res,429,{ok:false,error:'locked',wait});return false;}
  const given=String(body.secretPassword??body.secPass??'');
  if(!given||!wants.some(w=>safeEq(given,w))){
    if(given){
      await logAttempt({type:'admin-security-password',ip,loginId:'(password reset)',reason:'bad_security_password',ua:userAgent(req)});
      const lock=await throttleFail('secpw',ip,3);
      if(lock)tg('🚨 HIM ADMIN: wrong SECURITY password during account password reset\\nIP: '+ip);
    }
    send(res,401,{ok:false,error:'security_password'});return false;
  }
  await throttleClear('secpw',ip);
  return true;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false });
  try {
    const a = await requireAdmin(req, res); if (!a) return;
    const b = await readJson(req);
    if (!(await authorizeReset(req,res,a,b))) return;

    const gmail = String(b.gmail || b.loginId || '').trim().toLowerCase();
    const pw = String(b.password || '');
    const name = String(b.name || '').trim().slice(0, 40);
    const emailRegex = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
    if (!emailRegex.test(gmail)) return send(res, 400, { ok: false, error: 'bad_gmail' });
    if (pw.length < 6 || pw.length > 64) return send(res, 400, { ok: false, error: 'bad_password' });

    const key = accountKey(gmail), old = await dbGet('accounts/' + key), now = new Date().toISOString(), rec = await makePw(pw);
    if (old) {
      await dbPatch('accounts/' + key, Object.assign(rec, { name: name || old.name || gmail, gmail, email: gmail, userId: gmail, passwordResetAt: now, passwordResetBy: 'admin' }));
      await blockSessionsWhere((s) => accountKey(s.gmail || s.loginId) === key);
    } else {
      await dbSet('accounts/' + key, Object.assign({
        name: name || gmail, gmail, email: gmail, userId: gmail,
        contact: 'admin-created', createdAt: now, createdBy: 'admin'
      }, rec));
    }
    return send(res, 200, { ok: true, created: !old });
  } catch (e) {
    console.error('Account create/reset failed:',e&&e.message||e);
    return send(res, 500, { ok: false, error: 'server' });
  }
}
