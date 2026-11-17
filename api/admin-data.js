import { send, readJson, dbGet, dbSet, dbPatch, dbPush, dbDel } from './_lib/core.js';
import { requireAdmin } from './_lib/admin.js';
const ID_RE=/^[-\w]{1,120}$/;
const clean=(v,n)=>String(v==null?'':v).trim().slice(0,n);
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const https=v=>{try{return new URL(String(v||'')).protocol==='https:'}catch(e){return false}};
async function getVipNode(){
 const apks=await dbGet('apks')||{};
 const rows=Object.entries(apks).filter(([,x])=>x&&x.name).map(([id,x])=>({id,name:x.name,active:x.active!==false,vipEnabled:x.vipEnabled===true}));
 const codes=await dbGet('vipCodes')||{};
 const list=Object.entries(codes).map(([h,x])=>({id:h,scope:x.scope,apkId:x.apkId||'',validUntil:x.validUntil||0,maxDevices:x.maxDevices||1,createdAt:x.createdAt||'',revoked:x.revoked===true,claimed:Object.keys(x.devices||{}).length,usedAt:x.usedAt||0}));
 return{apks:rows,codes:list};
}
async function getNode(node,id){
 if(node==='users'){const [users,accounts]=await Promise.all([dbGet('users'),dbGet('accounts')]);return{users:users||{},accounts:accounts||{}}}
 if(node==='chats'){const all=id?await dbGet('chats/'+id):await dbGet('chats','orderBy=%22last_timestamp%22&limitToLast=100');if(id)return{chats:all||{}};const chats={};Object.entries(obj(all)).forEach(([k,v])=>{if(v&&typeof v==='object')chats[k]={user_name:v.user_name||'',last_message:v.last_message||'',last_sender:v.last_sender||'',last_timestamp:v.last_timestamp||'',admin_read_until:v.admin_read_until||''}});return{chats}}
 if(node==='vip')return await getVipNode();
 const paths={apks:'apks',banners:'banners',ratings:'ratings',settings:'settings'};
 if(!paths[node])throw Error('invalid_node');
 return{data:(await dbGet(paths[node]))||{}};
}
async function write(b){
 const a=clean(b.action,40),id=clean(b.id,120),uid=clean(b.uid,120);
 if(a==='setVip'){
  if(!id||!ID_RE.test(id))throw Error('bad_id');
  const apk=await dbGet('apks/'+id);if(!apk||typeof apk!=='object')throw Error('not_found');
  const enabled=b.enabled===true;await dbSet('apks/'+id+'/vipEnabled',enabled);return{vipEnabled:enabled};
 }
 if(a==='generateVip'){
  const crypto=await import('node:crypto');
  const scope=b.scope==='all'?'all':'single';
  const apkId=scope==='single'?clean(b.apkId,120):'';
  if(scope==='single'&&!ID_RE.test(apkId))throw Error('select_batch');
  if(scope==='single'){const apk=await dbGet('apks/'+apkId);if(!apk||apk.vipEnabled!==true)throw Error('batch_not_vip');}
  const hours=Math.max(1,Math.min(87600,Number(b.hours)||24)),maxDevices=1;
  const plain='VIP-'+crypto.randomBytes(10).toString('hex').toUpperCase().match(/.{1,4}/g).join('-');
  const hash=crypto.createHash('sha256').update(plain).digest('hex'),now=Date.now(),validUntil=now+hours*3600000;
  await dbSet('vipCodes/'+hash,{scope,apkId,validUntil,maxDevices,createdAt:new Date(now).toISOString(),revoked:false,usedAt:0,usedBy:'',devices:{}});
  return{key:plain,scope,apkId,validUntil,maxDevices};
 }
 if(a==='revokeVip'){
  if(!/^[a-f0-9]{64}$/.test(id))throw Error('bad_code');await dbSet('vipCodes/'+id+'/revoked',true);return{};
 }
 if(a.startsWith('apk')){
  if(id&&!ID_RE.test(id))throw Error('bad_id');
  if(a==='apkSave'){const x=obj(b.item);if(!clean(x.name,80)||!https(x.url))throw Error('invalid_apk');if(typeof x.vipEnabled==='boolean')x.vipEnabled=x.vipEnabled===true;if(id)await dbPatch('apks/'+id,x);else{const r=await dbPush('apks',{...x,active:true,createdAt:new Date().toISOString()});return{id:r&&r.name}}return{}}
  if(!id)throw Error('bad_id');
  if(a==='apkUpdate'){const p=obj(b.patch),x={};['pin','active','vipEnabled'].forEach(k=>{if(typeof p[k]==='boolean')x[k]=p[k]});if(!Object.keys(x).length)throw Error('invalid_patch');await dbPatch('apks/'+id,x);return{}}
  if(a==='apkDelete'){await dbDel('apks/'+id);return{}}
 }
 if(a==='userBlock'||a==='userDelete'){
  if(!uid||!ID_RE.test(uid))throw Error('bad_user_id');
  if(a==='userBlock'){const blocked=b.blocked===true;await Promise.all([dbPatch('users/'+uid,{blocked}),dbPatch('accounts/'+uid,{blocked}),blocked?dbSet('blocked_users/'+uid,true):dbDel('blocked_users/'+uid)]);return{blocked}}
  await Promise.all([dbDel('users/'+uid),dbDel('accounts/'+uid),dbDel('blocked_users/'+uid)]);return{}
 }
 if(a.startsWith('chat')){
  if(!uid||!ID_RE.test(uid))throw Error('bad_user_id');const base='chats/'+uid;
  if(a==='chatSend'){const text=clean(b.text,4000);if(!text)throw Error('empty_message');const timestamp=new Date().toISOString();const r=await dbPush(base+'/messages',{sender:'admin',text,timestamp,admin_read:false});await dbPatch(base,{last_message:text,last_sender:'admin',last_timestamp:timestamp,admin_typing:null});return{timestamp,key:r&&r.name}}
  if(a==='chatRead'||a==='chatTyping'){await dbPatch(base,{[a==='chatRead'?'admin_read_until':'admin_typing']:clean(b.value,50)||new Date().toISOString()});return{}}
  if(a==='chatDelete'){await dbDel(base);return{}}
  if(a==='chatDeleteMessage'){const key=clean(b.key,120);if(!ID_RE.test(key))throw Error('bad_message_id');await dbDel(base+'/messages/'+key);const ms=obj(await dbGet(base+'/messages'));const rows=Object.entries(ms).sort((x,y)=>String(x[1]?.timestamp||'').localeCompare(String(y[1]?.timestamp||'')));const last=rows.length?rows[rows.length-1][1]:null;await dbPatch(base,{last_message:last?.text||'',last_sender:last?.sender||'',last_timestamp:last?.timestamp||''});return{}}
 }
 if(a==='bannerSave'){const x=obj(b.item);if(!https(x.image))throw Error('invalid_image_url');const r=await dbPush('banners',{image:x.image,title:clean(x.title,100),subtitle:clean(x.subtitle,200),createdAt:new Date().toISOString()});return{id:r&&r.name}}
 if(a==='bannerDelete'){if(!id||!ID_RE.test(id))throw Error('bad_id');await dbDel('banners/'+id);return{}}
 if(a==='settingsSave'){const m=obj(b.maintenance),domain=clean(b.domain,2048);if(domain&&!https(domain))throw Error('invalid_domain');await Promise.all([dbSet('settings/domain',domain),dbSet('settings/maintenance',{enabled:m.enabled===true,reason:clean(m.reason,500)})]);return{}}
 if(a==='joinPopupSave'){const v=obj(b.value),url=clean(v.url,2048);if(!https(url))throw Error('invalid_join_url');await dbSet('settings/joinPopup/main',{enabled:v.enabled!==false,url,title:clean(v.title,60),text:clean(v.text,160)});return{}}
 throw Error('unknown_action');
}
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 try{const admin=await requireAdmin(req,res);if(!admin)return;
  if(req.method==='GET'){const node=clean(req.query&&req.query.node,30),id=clean(req.query&&req.query.id,120);if(id&&!ID_RE.test(id))return send(res,400,{ok:false,error:'bad_id'});return send(res,200,{ok:true,...await getNode(node,id)})}
  if(req.method==='POST')return send(res,200,{ok:true,...await write(await readJson(req))});
  return send(res,405,{ok:false,error:'method_not_allowed'});
 }catch(e){console.error('Admin data API failed:',e&&e.message);const msg=String(e&&e.message||'');const safeDetail=/^(DB (GET|PUT|PATCH|POST|DELETE) (users|accounts|apks|chats)(\/[^ ]*)? \d{3}|FIREBASE_DATABASE_URL env not set|FIREBASE_SERVICE_ACCOUNT env not set|Google auth failed)$/.test(msg)?msg:undefined;const known=['invalid_node','bad_id','bad_user_id','bad_message_id','invalid_apk','invalid_patch','empty_message','invalid_image_url','invalid_domain','invalid_join_url','unknown_action','not_found','select_batch','batch_not_vip','bad_code'];return send(res,known.includes(msg)?400:500,{ok:false,error:known.includes(msg)?msg:'database_operation_failed',...(safeDetail?{detail:safeDetail}:{})})}
}
