// Admin-only data bridge. Uses the server service account so dashboard reads/writes do not depend on browser RTDB rules.
import { dbGet, dbSet, dbPatch, dbPush, dbDel, send, readJson, accountKey } from './_lib/core.js';
import { requireAdmin, blockSessionsWhere } from './_lib/admin.js';

const clean=(v,n=120)=>String(v==null?'':v).trim().slice(0,n);
const safeKey=v=>/^[A-Za-z0-9_-]{1,120}$/.test(String(v||''));
export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  try{
    const admin=await requireAdmin(req,res); if(!admin)return;
    if(req.method==='GET'){
      const node=clean(req.query&&req.query.node,20);
      if(!['users','accounts','chats','apks'].includes(node))return send(res,400,{ok:false,error:'bad_node'});
      if(node==='chats'&&req.query&&req.query.id){
        const id=clean(req.query.id,120);if(!safeKey(id))return send(res,400,{ok:false,error:'bad_id'});
        return send(res,200,{ok:true,data:(await dbGet('chats/'+id))||{}});
      }
      const [primary,accounts]=node==='users'?await Promise.all([dbGet('users'),dbGet('accounts')]):[await dbGet(node),null];
      if(node==='users'){
        const merged=Object.assign({},accounts||{});
        Object.entries(primary||{}).forEach(([id,u])=>merged[id]=Object.assign({},merged[id]||{},u||{}));
        Object.entries(merged).forEach(([id,u])=>{
          if(!u||typeof u!=='object'){delete merged[id];return;}
          // Never send password hashes, salts or authentication metadata to the browser.
          merged[id]={
            name:clean(u.name||id,100),
            gmail:clean(u.gmail||u.email||'',120),
            loginId:clean(u.loginId||u.gmail||u.email||id,120),
            userId:clean(u.userId||id,120),
            firstSeen:clean(u.firstSeen||u.createdAt||'',40),
            lastSeen:clean(u.lastSeen||'',40),
            blocked:u.blocked===true
          };
        });
        return send(res,200,{ok:true,data:merged});
      }
      if(node==='chats'){
        const summary={};
        Object.entries(primary||{}).forEach(([id,c])=>{if(c&&typeof c==='object')summary[id]={user_name:c.user_name||'',last_message:c.last_message||'',last_sender:c.last_sender||'',last_timestamp:c.last_timestamp||'',admin_read_until:c.admin_read_until||''};});
        return send(res,200,{ok:true,data:summary});
      }
      return send(res,200,{ok:true,data:primary||{}});
    }
    if(req.method!=='POST')return send(res,405,{ok:false,error:'method_not_allowed'});
    const b=await readJson(req),action=clean(b.action,32);
    if(action==='apkSave'){
      const id=clean(b.id,120),item=b.item;
      if(!item||!clean(item.name,80)||!/^https?:\/\//i.test(clean(item.url,2048)))return send(res,400,{ok:false,error:'bad_apk'});
      if(id){if(!safeKey(id))return send(res,400,{ok:false,error:'bad_id'});await dbPatch('apks/'+id,item);return send(res,200,{ok:true,id});}
      const r=await dbPush('apks',Object.assign({},item,{active:true,createdAt:new Date().toISOString()}));
      return send(res,200,{ok:true,id:r&&r.name});
    }
    if(action==='apkUpdate'||action==='apkDelete'){
      const id=clean(b.id,120);if(!safeKey(id))return send(res,400,{ok:false,error:'bad_id'});
      if(action==='apkDelete')await dbDel('apks/'+id);
      else {const patch=b.patch||{};if(!patch||typeof patch!=='object'||Array.isArray(patch))return send(res,400,{ok:false,error:'bad_patch'});await dbPatch('apks/'+id,patch);}
      return send(res,200,{ok:true});
    }
    if(action==='userBlock'||action==='userDelete'){
      const uid=clean(b.uid,120);if(!safeKey(uid))return send(res,400,{ok:false,error:'bad_id'});
      if(action==='userDelete'){
        await Promise.all([dbDel('users/'+uid),dbDel('accounts/'+uid),dbDel('blocked_users/'+uid)]);
        await blockSessionsWhere(session=>accountKey(session.loginId||session.gmail)===uid);
        return send(res,200,{ok:true});
      }
      const blocked=b.blocked===true;
      await Promise.all([dbSet('users/'+uid+'/blocked',blocked),dbSet('accounts/'+uid+'/blocked',blocked)]);
      if(blocked){await dbSet('blocked_users/'+uid,true);await blockSessionsWhere(session=>accountKey(session.loginId||session.gmail)===uid);}
      else await dbDel('blocked_users/'+uid);
      return send(res,200,{ok:true,blocked});
    }
    if(action==='chatSend'){
      const uid=clean(b.uid,120),msg=clean(b.text,4000);if(!safeKey(uid)||!msg)return send(res,400,{ok:false,error:'bad_message'});
      const ts=new Date().toISOString();await dbPush('chats/'+uid+'/messages',{sender:'admin',text:msg,timestamp:ts,admin_read:false});
      await dbPatch('chats/'+uid,{last_message:msg,last_sender:'admin',last_timestamp:ts,admin_typing:null});
      return send(res,200,{ok:true,timestamp:ts});
    }
    if(action==='chatRead'||action==='chatTyping'){
      const uid=clean(b.uid,120);if(!safeKey(uid))return send(res,400,{ok:false,error:'bad_id'});
      const field=action==='chatRead'?'admin_read_until':'admin_typing';
      await dbPatch('chats/'+uid,{[field]:action==='chatRead'?(b.value||new Date().toISOString()):(b.value||null)});
      return send(res,200,{ok:true});
    }
    if(action==='chatDeleteMessage'){
      const uid=clean(b.uid,120),key=clean(b.key,120);if(!safeKey(uid)||!safeKey(key))return send(res,400,{ok:false,error:'bad_id'});
      await dbDel('chats/'+uid+'/messages/'+key);
      const chat=(await dbGet('chats/'+uid))||{},messages=chat.messages||{};
      const latest=Object.entries(messages).sort((a,b)=>String(b[1]&&b[1].timestamp||'').localeCompare(String(a[1]&&a[1].timestamp||'')))[0];
      await dbPatch('chats/'+uid,{last_message:latest?(latest[1].text||'📷 Photo'):'',last_sender:latest?latest[1].sender:'',last_timestamp:latest?latest[1].timestamp:'',admin_read_until:new Date().toISOString()});
      return send(res,200,{ok:true});
    }
    if(action==='chatDelete'){
      const uid=clean(b.uid,120);if(!safeKey(uid))return send(res,400,{ok:false,error:'bad_id'});await dbDel('chats/'+uid);return send(res,200,{ok:true});
    }
    return send(res,400,{ok:false,error:'bad_action'});
  }catch(e){console.error('admin-data:',e&&e.message);return send(res,502,{ok:false,error:'server_error'});}
}