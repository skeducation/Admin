import { requireAdmin } from './_lib/admin.js';
import { pushUserAlert, send, readJson } from './_lib/core.js';

export default async function handler(req,res){
  if(req.method!=='POST')return send(res,405,{ok:false});
  const admin=await requireAdmin(req,res);if(!admin)return;
  const b=await readJson(req);
  const type=String(b.type||'chat');
  const title=String(b.title||'HIM APP').slice(0,80);
  const body=String(b.body||'').slice(0,180);
  const uids=Array.isArray(b.uids)?b.uids.map(String).filter(Boolean):[];
  if(!body||(!uids.length&&!b.broadcast))return send(res,400,{ok:false,error:'bad_request'});
  const sent=await pushUserAlert(b.broadcast?[]:uids,title,body,type,b.url||'/chat.html');
  return send(res,200,{ok:true,notificationQueued:!!sent});
}
