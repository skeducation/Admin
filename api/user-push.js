import { requireAdmin } from './_lib/admin.js';
import { pushUserAlert, send, readJson, dbSet, dbDel, sha } from './_lib/core.js';

export default async function handler(req,res){
  if(req.method!=='POST' && req.method!=='DELETE')return send(res,405,{ok:false});
  const admin=await requireAdmin(req,res);if(!admin)return;
  if(req.method==='DELETE'){
    const b=await readJson(req); await dbDel('admin_push_tokens/'+sha(String(b.token||'')).slice(0,40)); return send(res,200,{ok:true});
  }
  const raw=await readJson(req);
  if(raw.token){const token=String(raw.token).trim();if(token.length<50||token.length>5000)return send(res,400,{ok:false,error:'bad_token'});const key=sha(token).slice(0,40);await dbSet('admin_push_tokens/'+key,{token,createdAt:new Date().toISOString(),ua:String((req.headers||{})['user-agent']||'').slice(0,160)});return send(res,200,{ok:true});}
  const b=raw;
  const b=raw;
  const type=String(b.type||'chat');
  const title=String(b.title||'HIM APP').slice(0,80);
  const body=String(b.body||'').slice(0,180);
  const uids=Array.isArray(b.uids)?b.uids.map(String).filter(Boolean):[];
  if(!body||(!uids.length&&!b.broadcast))return send(res,400,{ok:false,error:'bad_request'});
  const sent=await pushUserAlert(b.broadcast?[]:uids,title,body,type,b.url||'/chat.html');
  return send(res,200,{ok:true,notificationQueued:!!sent});
}
