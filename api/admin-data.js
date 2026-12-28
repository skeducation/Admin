import crypto from 'node:crypto';
import { send, readJson, dbGet, dbSet, dbPatch, dbPush, dbDel, pushUserAlert, makePw } from './_lib/core.js';
import { requireAdmin } from './_lib/admin.js';
const ID_RE=/^[-\w]{1,120}$/;
// Firebase Realtime Database keys may contain dots and other ordinary characters;
// only Firebase-forbidden path characters/control bytes must be rejected for user IDs.
const USER_KEY_RE=/^[^.#$\[\]\/\u0000-\u001F\u007F]{1,128}$/;
const clean=(v,n)=>String(v==null?'':v).trim().slice(0,n);
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const https=v=>{try{return new URL(String(v||'')).protocol==='https:'}catch(e){return false}};
const imageSource=v=>{const s=String(v==null?'':v).trim();return https(s)||(/^data:image\/(?:webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)&&s.length<=500000)};
const securityPasswords=()=>[process.env.SECRET_VIEW_PASSWORD,process.env.SEC_VIEW_PASSWORD].map(v=>String(v==null?'':v)).filter(Boolean);
const vipSecretOk=v=>{const given=String(v==null?'':v),wants=securityPasswords();if(!given||!wants.length)return false;return wants.some(want=>{if(given.length!==want.length)return false;try{return crypto.timingSafeEqual(Buffer.from(given),Buffer.from(want))}catch(e){return false}})};
const validityMs=(value,unit)=>{const n=Math.max(1,Math.min(525600,Number(value)||0));if(unit==='lifetime')return 0;if(unit==='minutes')return n*60000;if(unit==='hours')return n*3600000;if(unit==='days')return n*86400000;throw Error('invalid_validity')};
async function recordVipAccessHistory(uid,siteId,meta){
 const targetUid=clean(uid,160),targetSite=clean(siteId,120);if(!targetUid||!ID_RE.test(targetSite))return;
 try{const [u,a]=await Promise.all([dbGet('users/'+targetUid),dbGet('accounts/'+targetUid)]),user={...obj(a),...obj(u)},now=Date.now();
  await dbPush('vipAccessHistory',{userId:targetUid,userName:clean(user.name||user.displayName||user.loginId,160),userEmail:clean(user.gmail||user.email||user.loginId,200),mobile:clean(user.mobile||user.phone||'',40),siteId:targetSite,siteName:clean(meta?.siteName||'',160),accessType:'VIP Access',grantMethod:clean(meta?.method||'admin',40),grantedAt:new Date(now).toISOString(),expiresAt:Number(meta?.expiresAt)||0,lifetime:meta?.lifetime===true,status:'active'});
 }catch(e){console.error('VIP access history save failed:',e&&e.message||e);}
}
async function getVipNode(){
 // VIP is a dashboard made from several independent nodes. One missing or
 // temporarily failing optional node must never blank the existing VIP data.
 const safeGet=async(path,fallback)=>{try{const v=await dbGet(path);return v==null?fallback:v}catch(e){console.error('VIP node read failed:',path,e&&e.message||e);return fallback;}};
 const [apksRaw,rawSubscriptions,paymentRaw]=await Promise.all([
   safeGet('apks',{}),safeGet('vipSubscriptions',{}),safeGet('vipPaymentSettings',{})
 ]);
 const apks=obj(apksRaw);
 const rows=Object.entries(apks).filter(([,x])=>x&&x.name).map(([id,x])=>({id,name:x.name,active:x.active!==false,vipEnabled:x.vipEnabled===true}));
 let subscriptions=Array.isArray(rawSubscriptions)?Object.fromEntries(rawSubscriptions.map((p,i)=>{const x=obj(p),sid=clean(x.id||x.key||('plan-'+i),120);return[sid,{...x}]}).filter(([id])=>ID_RE.test(id))):obj(rawSubscriptions);
 const firstVip=rows.find(x=>x.vipEnabled&&x.active);
 if(!Object.keys(subscriptions).length){
   const now=new Date().toISOString();
   subscriptions={
     site99:{name:'1 Site VIP',price:99,scope:'single',apkId:'',validityDays:30,lifetime:false,active:true,createdAt:now,updatedAt:now},
     all399:{name:'All VIP',price:399,scope:'all',apkId:'',validityDays:30,lifetime:false,active:true,createdAt:now,updatedAt:now}
   };
 }
 let payment=obj(paymentRaw);
 if(!Object.keys(payment).length){
   payment={paymentMethod:'bank',bankName:'',accountHolder:'',accountNumber:'',ifsc:'',qrCodeUrl:'',instructions:'Payment screenshot yahin User App se upload karein. Admin Panel me verify hone ke baad VIP Key generate hogi.'};
 }
 const [codesRaw,redRaw,accessRaw,paymentRequestsRaw,usersRaw,accountsRaw]=await Promise.all([
   safeGet('vipCodes',{}),safeGet('vipRedemptions',{}),safeGet('vipAccess',{}),safeGet('vipPaymentRequests',{}),
   safeGet('users',{}),safeGet('accounts',{})
 ]);
 const codes=obj(codesRaw),red=obj(redRaw),access=obj(accessRaw),paymentRequests=obj(paymentRequestsRaw),users=obj(usersRaw),accounts=obj(accountsRaw);
 const totalEarning=Object.entries(access).reduce((sum,[uid,node])=>sum+Object.values(obj(node)).reduce((inner,x)=>{if(!x||typeof x!=='object'||x.status==='revoked'||x.status==='expired')return inner;const exp=Number(x.expiresAt)||0;if(!x.lifetime&&exp>0&&exp<=Date.now())return inner;return inner+Math.max(0,Number(x.price)||0)},0),0);
 const list=Object.entries(codes).map(([h,x])=>({id:h,subscriptionId:x.subscriptionId||'',planName:x.planName||'',price:Number(x.price)||0,scope:x.scope,apkId:x.apkId||'',validUntil:x.validUntil||0,lifetime:x.lifetime===true,maxUsers:Number(x.maxUsers)||1,redemptionCount:Number(x.redemptionCount)||0,platform:x.platform||'all',maxDevices:x.maxDevices||1,createdAt:x.createdAt||'',revoked:x.revoked===true,usedAt:x.usedAt||0,usedBy:x.usedBy||'',usedDeviceHash:x.usedDeviceHash||''}));
 const redemptions=[];
 Object.entries(red).forEach(([keyId,node])=>{
   if(node&&node.keyId){redemptions.push({id:keyId,keyId:node.keyId||keyId,userId:node.userId||'',userEmail:node.userEmail||'',apkId:node.apkId||'',subscriptionId:node.subscriptionId||'',planName:node.planName||'',price:Number(node.price)||0,scope:node.scope||'',redeemedAt:node.redeemedAt||'',expiresAt:Number(node.expiresAt)||0,lifetime:node.lifetime===true,status:node.status||'active',deviceHash:node.deviceHash||'',platform:node.platform||'all'});}
   else Object.entries(obj(node)).forEach(([uid,x])=>{if(x&&typeof x==='object')redemptions.push({id:keyId+'-'+uid,keyId:x.keyId||keyId,userId:x.userId||uid,userEmail:x.userEmail||'',apkId:x.apkId||'',subscriptionId:x.subscriptionId||'',planName:x.planName||'',price:Number(x.price)||0,scope:x.scope||'',redeemedAt:x.redeemedAt||'',expiresAt:Number(x.expiresAt)||0,lifetime:x.lifetime===true,status:x.status||'active',deviceHash:x.deviceHash||'',platform:x.platform||'all'});});
 });
 const userAccess=[];
 Object.entries(access).forEach(([uid,node])=>Object.entries(obj(node)).forEach(([k,x])=>{
   if(!x||typeof x!=='object')return;
   const profile={...obj(accounts[uid]),...obj(users[uid])};
   userAccess.push({
     userId:uid,accessId:k,keyId:x.keyId||'',userName:clean(profile.name||profile.displayName||profile.loginId,160),
     userEmail:clean(profile.gmail||profile.email||profile.loginId,200),mobile:clean(profile.mobile||profile.phone||'',40),
     planName:x.planName||'VIP',price:Number(x.price)||0,scope:x.scope||'single',apkId:x.apkId||k,
     expiresAt:Number(x.expiresAt)||0,lifetime:x.lifetime===true,status:x.status||'active',
     activatedAt:x.activatedAt||'',redeemedAt:x.activatedAt||'',deviceHash:x.deviceHash||'',
     platform:x.platform||'all',grantMethod:x.grantedBy==='admin'?'admin-direct':'vip-access'
   });
 }));
 const requests=Object.entries(paymentRequests).map(([id,x])=>({id,userId:x.userId||'',userEmail:x.userEmail||'',mobileNumber:x.mobileNumber||'',transactionRef:x.transactionRef||'',planId:x.planId||'',planName:x.planName||'',price:Number(x.price)||0,scope:x.scope||'',apkId:x.apkId||'',siteName:x.siteName||'',screenshotUrl:x.screenshotUrl||'',createdAt:x.createdAt||'',status:x.status||'pending',reviewedAt:x.reviewedAt||'',keyId:x.keyId||''}));
 return{apks:rows,subscriptions,payment,codes:list,redemptions,userAccess,requests,totalEarning};
}
async function getNode(node,id){
 if(node==='users'){const [users,accounts]=await Promise.all([dbGet('users'),dbGet('accounts')]);return{users:users||{},accounts:accounts||{}}}
 if(node==='chats'){const all=id?await dbGet('chats/'+id):await dbGet('chats','orderBy=%22last_timestamp%22&limitToLast=100');if(id)return{chats:all||{}};const chats={};Object.entries(obj(all)).forEach(([k,v])=>{if(v&&typeof v==='object')chats[k]={user_name:v.user_name||'',last_message:v.last_message||'',last_sender:v.last_sender||'',last_timestamp:v.last_timestamp||'',admin_read_until:v.admin_read_until||''}});return{chats}}
 if(node==='zoneContent')return{data:(await dbGet('zoneContent'))||{}};
 if(node==='aiAssistant'){const [rules,prompt,state]=await Promise.all([dbGet('aiAssistant/rules'),dbGet('aiAssistant/prompt'),dbGet('aiAssistant/state')]);return{data:{rules:Array.isArray(rules)?rules:[],prompt:typeof prompt==='string'?prompt:'',state:obj(state)}}}
 if(node==='vip')return await getVipNode();
 if(node==='maintenanceSecurity'){const [devices,logs]=await Promise.all([dbGet('private/maintenanceDeviceSecurity'),dbGet('private/maintenanceAccessLogs')]);return{data:{devices:obj(devices),logs:Array.isArray(logs)?logs:Object.values(obj(logs)).sort((a,b)=>Number(b.at||0)-Number(a.at||0)).slice(0,80)}}}
 const paths={apks:'apks',banners:'banners',ratings:'ratings',settings:'settings'};
 if(!paths[node])throw Error('invalid_node');
 return{data:(await dbGet(paths[node]))||{}};
}
async function write(b){
 const a=clean(b.action,40),id=clean(b.id,120),uid=clean(b.uid,120);
 if(a==='aiAssistantToggle'){
  const kind=clean(b.kind,20),enabled=b.enabled===true;
  const keys={private:'privateEnabled',group:'groupEnabled',fast:'fastEnabled',search:'searchEnabled'};
  const key=keys[kind];if(!key)throw Error('invalid_ai_channel');
  const cur=obj(await dbGet('aiAssistant/state'));
  const privateEnabled=kind==='private'?enabled:(typeof cur.privateEnabled==='boolean'?cur.privateEnabled:cur.enabled!==false);
  const groupEnabled=kind==='group'?enabled:(typeof cur.groupEnabled==='boolean'?cur.groupEnabled:cur.enabled!==false);
  const channelPatch=(kind==='private'||kind==='group')?{privateEnabled,groupEnabled,enabled:privateEnabled||groupEnabled}:{};
  const next={...cur,[key]:enabled,...channelPatch,updatedAt:Date.now()};
  await dbSet('aiAssistant/state',next);const saved=obj(await dbGet('aiAssistant/state'));
  if(saved[key]!==enabled)throw Error('ai_toggle_verify_failed');
  return{verified:true,kind,enabled:saved[key]};
 }
 if(a==='aiAssistantConfigSave'){
  const prompt=clean(b.prompt,3000),defaultReply=clean(b.defaultReply,1200),cur=obj(await dbGet('aiAssistant/state'));
  await Promise.all([dbSet('aiAssistant/prompt',prompt),dbSet('aiAssistant/state',{...cur,defaultReply,updatedAt:Date.now()})]);
  const [sp,ss]=await Promise.all([dbGet('aiAssistant/prompt'),dbGet('aiAssistant/state')]);if(sp!==prompt||obj(ss).defaultReply!==defaultReply)throw Error('ai_config_verify_failed');return{verified:true};
 }
 if(a==='aiAssistantRulesSave'){
  const raw=Array.isArray(b.rules)?b.rules:[];if(raw.length>200)throw Error('ai_rules_limit');const seen=new Set(),rules=[];
  for(const item of raw){const x=obj(item),keyword=clean(x.keyword,120).replace(/\\s+/g,' '),reply=clean(x.reply,4000);if(!keyword||!reply)continue;const k=keyword.toLowerCase();if(seen.has(k))throw Error('ai_duplicate_keyword');seen.add(k);rules.push({keyword,reply});}
  await dbSet('aiAssistant/rules',rules);const saved=await dbGet('aiAssistant/rules');if(!Array.isArray(saved)||saved.length!==rules.length)throw Error('ai_rules_verify_failed');return{verified:true,count:saved.length};
 }
 if(a==='aiAssistantSave'){
  const raw=Array.isArray(b.rules)?b.rules:[];
  if(raw.length>200)throw Error('ai_rules_limit');
  const seen=new Set(),rules=[];
  for(const item of raw){
   const x=obj(item),keyword=clean(x.keyword,120).replace(/\\s+/g,' '),reply=clean(x.reply,4000);
   if(!keyword||!reply)continue;
   const key=keyword.toLowerCase();
   if(seen.has(key))throw Error('ai_duplicate_keyword');
   seen.add(key);rules.push({keyword,reply});
  }
  const prompt=clean(b.prompt,3000);
  // Treat the two switches as explicit independent booleans. Never infer ON
  // from a missing field or from the legacy master switch.
  const privateEnabled=b.privateEnabled===true;
  const groupEnabled=b.groupEnabled===true;
  const state={enabled:privateEnabled||groupEnabled,privateEnabled,groupEnabled,defaultReply:clean(b.defaultReply,1200),updatedAt:Date.now()};
  await Promise.all([dbSet('aiAssistant/rules',rules),dbSet('aiAssistant/prompt',prompt),dbSet('aiAssistant/state',state)]);
  const saved= obj(await dbGet('aiAssistant/state'));
  if(saved.privateEnabled!==privateEnabled||saved.groupEnabled!==groupEnabled||saved.enabled!==(privateEnabled||groupEnabled))throw Error('ai_settings_verify_failed');
  return{count:rules.length,enabled:saved.enabled,privateEnabled:saved.privateEnabled,groupEnabled:saved.groupEnabled,verified:true};
 }

 if(a==='maintenanceAdminPassword'){
  const password=String(b.password||'');
  if(password&&(password.length<10||password.length>128))throw Error('password_length');
  await dbDel('private/maintenanceSessions');
  if(!password){await dbDel('private/maintenanceAdmin');return{enabled:false};}
  await dbSet('private/maintenanceAdmin',await makePw(password));
  return{enabled:true};
 }
 if(a==='communityBypassPassword'){
  const password=String(b.password||'');
  if(password && (password.length<8||password.length>128))throw Error('password_length');
  await dbDel('communityBypassSessions');
  if(!password){await dbDel('settings/communityBypass');return{enabled:false};}
  const salt=crypto.randomBytes(16).toString('hex');
  const hash=crypto.scryptSync(password,salt,64).toString('hex');
  await dbSet('settings/communityBypass',{salt,hash,enabled:true,updatedAt:Date.now()});
  return{enabled:true};
 }
 if(a==='zoneSave'){
  const type=String(b.zoneType||''),x=obj(b.item),name=clean(x.name,80),url=clean(x.url,2048),image=clean(x.image,500000),about=clean(x.about,250);
  const zoneNames={chill:'Chill Zone',game:'Game Zone',books:'Book Zone',testSkills:'Test & Skills Zone'};
  const zoneName=zoneNames[type];
  if(!zoneName||!name||!https(url)||(image&&!imageSource(image)))throw Error('invalid_zone_item');
  let zoneId=id;
  if(zoneId&&!ID_RE.test(zoneId))throw Error('bad_id');
  const old=zoneId?await dbGet('zoneContent/'+type+'/'+zoneId):null;
  if(!zoneId){
   const item={name,url,image,about,active:true,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
   const pushed=await dbPush('zoneContent/'+type,item);
   zoneId=pushed&&pushed.name;
   await pushUserAlert([],'New Site Added — '+zoneName,name+' ko '+zoneName+' mein add kiya gaya hai. HIM APPS kholkar dekhein.','site-update','/index.html');
   return{id:zoneId,notified:true};
  }
  if(!old)throw Error('not_found');
  const changed=String(old.name||'')!==name||String(old.url||'')!==url||String(old.image||'')!==image||String(old.about||'')!==about;
  await dbSet('zoneContent/'+type+'/'+zoneId,{name,url,image,about,active:old.active!==false,createdAt:old.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()});
  if(changed)await pushUserAlert([],'Site Updated — '+zoneName,name+' ('+zoneName+') ki details/link update hui hain. Latest update HIM APPS mein dekhein.','site-update','/index.html');
  return{id:zoneId,updated:true,notified:changed};
 }
 if(a==='zoneToggle'){
  const type=String(b.zoneType||'');if(!['chill','game','books','testSkills'].includes(type)||!ID_RE.test(id))throw Error('bad_id');
  const old=await dbGet('zoneContent/'+type+'/'+id);if(!old)throw Error('not_found');
  await dbSet('zoneContent/'+type+'/'+id+'/active',b.active===true);return{};
 }
 if(a==='zoneDelete'){
  const type=String(b.zoneType||'');if(!['chill','game','books','testSkills'].includes(type)||!ID_RE.test(id))throw Error('bad_id');
  await dbDel('zoneContent/'+type+'/'+id);return{};
 }
 if(a==='setVip'){
  if(!id||!ID_RE.test(id))throw Error('bad_id');
  const apk=await dbGet('apks/'+id);if(!apk||typeof apk!=='object')throw Error('not_found');
  const enabled=b.enabled===true;await dbSet('apks/'+id+'/vipEnabled',enabled);return{vipEnabled:enabled};
 }
 if(a==='vipSavePayment'){
  const p=obj(b.payment),method=['bank','qr','both'].includes(String(p.paymentMethod))?String(p.paymentMethod):'bank';
  const bankName=clean(p.bankName,100),accountHolder=clean(p.accountHolder,100),accountNumber=clean(p.accountNumber,40),ifsc=clean(p.ifsc,30),qrCodeUrl=clean(p.qrCodeUrl,2000),instructions=clean(p.instructions,500);
  if((method==='bank'||method==='both')&&(!bankName||!accountHolder||!accountNumber||!ifsc))throw Error('invalid_payment');
  if((method==='qr'||method==='both')&&!imageSource(qrCodeUrl))throw Error('invalid_payment');
  await dbSet('vipPaymentSettings',{paymentMethod:method,bankName:method==='qr'?'':bankName,accountHolder:method==='qr'?'':accountHolder,accountNumber:method==='qr'?'':accountNumber,ifsc:method==='qr'?'':ifsc,qrCodeUrl:method==='bank'?'':qrCodeUrl,instructions,updatedAt:new Date().toISOString()});
  return{};
 }
 if(a==='vipSaveSubscription'){
  const x=obj(b.subscription),name=clean(x.name,80),scope=['all','single','special'].includes(String(x.scope))?String(x.scope):'single',apkId=scope==='special'?clean(x.apkId,120):'';
  const price=Math.max(0,Math.min(1000000,Number(x.price)||0)),lifetime=x.lifetime===true,validityDays=lifetime?0:Math.max(1,Math.min(3650,Math.floor(Number(x.validityDays)||1))),active=x.active!==false;
  if(!name||price<=0)throw Error('invalid_subscription');
  if(scope==='special'){if(!ID_RE.test(apkId))throw Error('select_special_site');const apk=await dbGet('apks/'+apkId);if(!apk||apk.active===false||apk.vipEnabled!==true)throw Error('special_site_not_vip');}
  // A single-site subscription is intentionally not tied to any specific VIP site.
  let sid=clean(b.id,120);if(!sid){const crypto=await import('node:crypto');sid='vip-'+crypto.randomBytes(10).toString('hex');}
  if(!ID_RE.test(sid))throw Error('bad_id');
  const old=await dbGet('vipSubscriptions/'+sid)||{};
  await dbSet('vipSubscriptions/'+sid,{name,price,scope,apkId,validityDays,lifetime,active,createdAt:old.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()});
  return{id:sid};
 }
 if(a==='vipSubscriptionToggle'){
  if(!ID_RE.test(id))throw Error('bad_id');const p=await dbGet('vipSubscriptions/'+id);if(!p)throw Error('not_found');
  await dbSet('vipSubscriptions/'+id+'/active',b.active===true);return{};
 }
 if(a==='vipSubscriptionDelete'){
  if(!ID_RE.test(id))throw Error('bad_id');const p=await dbGet('vipSubscriptions/'+id);if(!p)throw Error('not_found');
  await dbSet('vipSubscriptions/'+id,null);return{};
 }
 if(a==='generateVip'){
  if(!vipSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const crypto=await import('node:crypto');
  const scope=b.scope==='all'?'all':'single',apkId=scope==='single'?clean(b.apkId,120):'';
  const lifetime=b.lifetime===true;
  const validityDays=lifetime?0:Math.max(1,Math.min(3650,Math.floor(Number(b.validityDays)||0)));
  const maxUsers=Math.max(1,Math.min(10000,Math.floor(Number(b.maxUsers)||1)));
  const platform=['all','android','ios','web'].includes(String(b.platform))?String(b.platform):'all';
  if(!lifetime&&!validityDays)throw Error('invalid_validity');
  if(scope==='single'){
    if(!ID_RE.test(apkId))throw Error('select_batch');
    const apk=await dbGet('apks/'+apkId);
    if(!apk||apk.vipEnabled!==true)throw Error('batch_not_vip');
  }
  const plain='VIP-'+crypto.randomBytes(10).toString('hex').toUpperCase().match(/.{1,4}/g).join('-');
  const hash=crypto.createHash('sha256').update(plain).digest('hex'),now=Date.now();
  const validUntil=lifetime?0:now+validityDays*86400000;
  await dbSet('vipCodes/'+hash,{subscriptionId:'',planName:'Custom VIP Key',price:0,scope,apkId,validUntil,lifetime,validityDays,maxUsers,redemptionCount:0,platform,maxDevices:1,createdAt:new Date(now).toISOString(),revoked:false,usedAt:0,usedBy:'',usedDeviceHash:'',status:'unused'});
  return{key:plain,scope,apkId,validUntil,lifetime,maxUsers,redemptionCount:0,platform};
 }
 if(a==='vipGenerateForRequest'){
  if(!vipSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const requestId=clean(b.requestId,120),maxUsers=Math.max(1,Math.min(10000,Math.floor(Number(b.maxUsers)||1)));
  const platform=['all','android','ios','web'].includes(String(b.platform))?String(b.platform):'all';
  if(!ID_RE.test(requestId))throw Error('bad_request');
  const req=await dbGet('vipPaymentRequests/'+requestId);
  if(!req)throw Error('request_not_found');
  if(req.status==='approved'&&req.keyId)throw Error('already_approved');
  const plan=await dbGet('vipSubscriptions/'+clean(req.planId,120));
  if(!plan||plan.active===false)throw Error('plan_unavailable');
  const scope=plan.scope==='all'?'all':plan.scope==='special'?'special':'single',apkId=scope==='all'?'':(scope==='special'?clean(plan.apkId||req.apkId,120):clean(req.apkId,120));
  if(scope==='single'||scope==='special'){if(!ID_RE.test(apkId))throw Error('select_batch');const apk=await dbGet('apks/'+apkId);if(!apk||apk.vipEnabled!==true)throw Error('batch_not_vip');}
  const crypto=await import('node:crypto');
  const plain='VIP-'+crypto.randomBytes(10).toString('hex').toUpperCase().match(/.{1,4}/g).join('-');
  const hash=crypto.createHash('sha256').update(plain).digest('hex'),now=Date.now();
  const lifetime=plan.lifetime===true,validityDays=lifetime?0:Math.max(1,Math.min(3650,Number(plan.validityDays)||1)),validUntil=lifetime?0:now+validityDays*86400000;
  await dbSet('vipCodes/'+hash,{subscriptionId:req.planId,planName:clean(plan.name,80),price:Number(plan.price)||0,scope,apkId,validUntil,lifetime,validityDays,maxUsers,redemptionCount:0,platform,maxDevices:1,createdAt:new Date(now).toISOString(),revoked:false,usedAt:0,usedBy:'',usedDeviceHash:'',status:'unused',paymentRequestId:requestId});
  await dbPatch('vipPaymentRequests/'+requestId,{status:'approved',reviewedAt:new Date(now).toISOString(),keyId:hash});
  await pushUserAlert(String(req.userId||''),'VIP Payment Approved','Your VIP payment is approved. Open HIM APPS to view your VIP key.','vip','/vip-access.html');
  return{key:plain,validUntil,lifetime,maxUsers,platform,scope,apkId,planName:clean(plan.name,80)};
 }

 if(a==='vipRejectRequest'){
  const requestId=clean(b.requestId,120);if(!ID_RE.test(requestId))throw Error('bad_request');
  const req=await dbGet('vipPaymentRequests/'+requestId);if(!req)throw Error('request_not_found');
  await dbPatch('vipPaymentRequests/'+requestId,{status:'rejected',reviewedAt:new Date().toISOString(),reviewedBy:'admin'});
  await pushUserAlert(String(req.userId||''),'VIP Payment Rejected','Your VIP payment request was rejected. Please check the payment details and try again.','vip','/vip-access.html');
  return{};
 }
 if(a==='vipDeleteRequest'){
  const requestId=clean(b.requestId,120);if(!ID_RE.test(requestId))throw Error('bad_request');
  const req=await dbGet('vipPaymentRequests/'+requestId);if(!req)throw Error('request_not_found');
  await dbDel('vipPaymentRequests/'+requestId);
  return{};
 }

 if(a==='revokeVip'){
  if(!/^[a-f0-9]{64}$/.test(id))throw Error('bad_code');await dbSet('vipCodes/'+id+'/revoked',true);await dbSet('vipCodes/'+id+'/status','revoked');return{};
 }
 if(a==='vipDirectGrant'){
  if(!vipSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const targetUid=clean(b.uid,160),siteId=clean(b.siteId,120),value=Math.floor(Number(b.value)||0),unit=String(b.unit||'days');
  if(!targetUid||!siteId)throw Error('bad_request');
  if(unit!=='lifetime'&&!['minutes','hours','days'].includes(unit))throw Error('invalid_validity');
  const ttl=validityMs(value,unit),now=Date.now(),lifetime=unit==='lifetime',expiresAt=lifetime?0:now+ttl;
  const allowedPlatform=['all','android','ios','web'].includes(String(b.platform))?String(b.platform):'all';
  if(siteId==='all'){
    const access={keyId:'admin-direct',subscriptionId:'',planName:'Admin Direct All VIP',price:0,scope:'all',apkId:'all',
      activatedAt:new Date(now).toISOString(),expiresAt,lifetime,status:'active',deviceHash:'',lastSeenAt:new Date(now).toISOString(),
      platform:allowedPlatform,grantedBy:'admin'};
    await dbSet('vipAccess/'+targetUid+'/all',access);
    void recordVipAccessHistory(targetUid,'all',{siteName:'All VIP Sites',method:'direct',expiresAt,lifetime});
    await pushUserAlert(targetUid,'VIP Access Granted','Admin ne All VIP Sites ka VIP access grant kiya hai.','vip','/profile.html');
    return{ok:true,expiresAt,lifetime,siteId:'all'};
  }
  if(!ID_RE.test(siteId))throw Error('bad_request');
  const apk=await dbGet('apks/'+siteId);if(!apk||apk.active===false)throw Error('not_found');
  if(apk.vipEnabled!==true)throw Error('batch_not_vip');
  const access={keyId:'admin-direct',subscriptionId:'',planName:'Admin Direct VIP',price:0,scope:'single',apkId:siteId,
    activatedAt:new Date(now).toISOString(),expiresAt,lifetime,status:'active',deviceHash:'',lastSeenAt:new Date(now).toISOString(),
    platform:allowedPlatform,grantedBy:'admin'};
  await dbSet('vipAccess/'+targetUid+'/'+siteId,access);
  void recordVipAccessHistory(targetUid,siteId,{siteName:apk?.name,method:'direct',expiresAt,lifetime});
  await pushUserAlert(targetUid,'VIP Access Granted','Admin ne '+String(apk?.name||siteId).slice(0,80)+' ka VIP access grant kiya hai.','vip','/profile.html');
  return{ok:true,expiresAt,lifetime,siteId};
 }
 if(a==='vipRevokeAccess'){
  const accessId=clean(b.accessId,120);if(!ID_RE.test(uid)||!ID_RE.test(accessId))throw Error('bad_id');
  const p='vipAccess/'+uid+'/'+accessId,x=await dbGet(p);if(!x)throw Error('not_found');
  await dbSet(p+'/status','revoked');
  if(x.keyId){
    const child=await dbGet('vipRedemptions/'+x.keyId+'/'+uid);
    if(child)await dbSet('vipRedemptions/'+x.keyId+'/'+uid+'/status','revoked');
    else await dbSet('vipRedemptions/'+x.keyId+'/status','revoked');
  }
  await pushUserAlert(uid,'VIP Access Revoked','Your VIP access has been revoked by Admin.','vip','/profile.html');
  return{};
 }
 if(a==='apkShortLink'||a==='apkShortLinksBulk'){
  const apks=obj(await dbGet('apks'));
  const makeId=()=>crypto.randomBytes(9).toString('hex');
  const createFor=async(siteId,item)=>{
   if(!item||typeof item!=='object'||!item.name||!https(item.url))return null;
   let shortId=clean(item.shortId,40);
   if(!/^[a-f0-9]{18}$/.test(shortId)){
    do{shortId=makeId()}while(await dbGet('siteShortLinks/'+shortId));
    await dbSet('apks/'+siteId+'/shortId',shortId);
    await dbSet('siteShortLinks/'+shortId,{siteId,active:true,createdAt:new Date().toISOString()});
    item.shortId=shortId;
   }else{
    const existing=await dbGet('siteShortLinks/'+shortId);
    if(!existing)await dbSet('siteShortLinks/'+shortId,{siteId,active:true,createdAt:new Date().toISOString()});
   }
   return{siteId,name:item.name,shortId,url:'https://himapps000122.vercel.app/app/'+shortId};
  };
  if(a==='apkShortLink'){
   if(!ID_RE.test(id))throw Error('bad_id');
   const item=apks[id];if(!item)throw Error('not_found');
   const link=await createFor(id,item);if(!link)throw Error('invalid_apk');
   return{link};
  }
  const links=[];
  for(const [siteId,item] of Object.entries(apks)){
   if(!ID_RE.test(siteId))continue;
   const link=await createFor(siteId,item);if(link)links.push(link);
  }
  return{created:links.length,total:Object.keys(apks).filter(k=>apks[k]&&apks[k].name).length,links};
 }
 if(a==='apkBulkUrlMode'){
  const useOriginalUrl=b.useOriginalUrl===true;
  const rawApks=await dbGet('apks');
  const entries=Array.isArray(rawApks)?Object.entries(rawApks):Object.entries(obj(rawApks));
  // Use the exact same site criteria as the Admin UI. Do not apply ID_RE here:
  // valid Firebase child keys can include characters outside our admin-ID rule.
  // Reject only characters Firebase forbids in a database path segment.
  const sites=entries.filter(([key,item])=>
   key&&[...key].every(ch=>ch.charCodeAt(0)>31&&ch.charCodeAt(0)!==127&&!'.#$[]/'.includes(ch))&&
   item&&typeof item==='object'&&!Array.isArray(item)&&clean(item.name,160)&&https(item.url)
  );
  if(!sites.length)return{updated:0,total:0,failed:0,useOriginalUrl};
  let updated=0,failed=0;
  for(let offset=0;offset<sites.length;offset+=20){
   const batch=sites.slice(offset,offset+20);
   const results=await Promise.allSettled(batch.map(async([key])=>{
    // Always write the selected mode and count successful writes, including
    // records already set to this value, so the response reflects applied sites.
    await dbSet('apks/'+key+'/useOriginalUrl',useOriginalUrl);
    return key;
   }));
   for(const result of results){
    if(result.status==='rejected')failed++;
    else updated++;
   }
  }
  if(failed)throw Error('bulk_url_mode_write_failed');
  return{updated,total:sites.length,failed,useOriginalUrl};
 }
 if(a.startsWith('apk')){
  // Bulk VIP does not use a single APK id. Handle it before any id validation
  // so stale/empty form state can never turn the bulk action into bad_id.
  if(a==='apkServerSave'){
    if(!ID_RE.test(id))throw Error('bad_id');
    const parent=await dbGet('apks/'+id);if(!parent||typeof parent!=='object')throw Error('not_found');
    const x=obj(b.item),name=clean(x.name,80),url=clean(x.url,2048);
    if(!name||!https(url))throw Error('invalid_apk');
    const serverId=clean(b.serverId,120),old=serverId?((parent.servers||{})[serverId]):null;
    if(serverId&&(!ID_RE.test(serverId)||!old))throw Error('not_found');
    const requestedOrder=Number(x.serverOrder),serverOrder=Number.isFinite(requestedOrder)&&requestedOrder>0?Math.floor(requestedOrder):(old&&Number(old.serverOrder)>0?Number(old.serverOrder):1);
    const item={name,url,serverOrder,active:old?old.active!==false:true,createdAt:old?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};
    if(serverId){
      await dbSet('apks/'+id+'/servers/'+serverId,item);
      const linkChanged=String(old.url||'')!==url||String(old.name||'')!==name;
      if(linkChanged)await pushUserAlert([],'HIM APPS Link Updated',name+' ('+clean(parent.name,100)+') ka link update hua hai. Latest link app mein dekhein.','site-update','/apks.html');
      return{id:serverId,item,updated:true,notified:linkChanged};
    }
    const pushed=await dbPush('apks/'+id+'/servers',item);
    await pushUserAlert([],'New HIM APPS Link Added',name+' ('+clean(parent.name,100)+') ka naya link add hua hai. App mein dekhein.','site-update','/apks.html');
    return{id:pushed&&pushed.name,item,updated:false,notified:true};
  }
  if(a==='apkServerDelete'){
    if(!ID_RE.test(id))throw Error('bad_id');
    const serverId=clean(b.serverId,120);if(!ID_RE.test(serverId))throw Error('bad_id');
    const parent=await dbGet('apks/'+id);if(!parent||!parent.servers||!parent.servers[serverId])throw Error('not_found');
    await dbDel('apks/'+id+'/servers/'+serverId);return{};
  }
  if(a==='apkBulkVip'){const enabled=b.enabled===true,apks=obj(await dbGet('apks')),ids=Object.keys(apks).filter(k=>ID_RE.test(k)&&apks[k]&&typeof apks[k]==='object');if(!ids.length)return{updated:0,total:0,enabled};const targets=ids.filter(k=>apks[k].vipEnabled!==enabled);if(targets.length){const patch={};targets.forEach(k=>{patch[k+'/vipEnabled']=enabled});await dbPatch('apks',patch)}return{updated:targets.length,total:ids.length,enabled}}
  if(id&&!ID_RE.test(id))throw Error('bad_id');
  if(a==='apkSave'){const x=obj(b.item),url=clean(x.url,2048);if(!clean(x.name,80)||(url&&!https(url)))throw Error('invalid_apk');x.url=url;if(typeof x.vipEnabled==='boolean')x.vipEnabled=x.vipEnabled===true;if(id)await dbPatch('apks/'+id,x);else{const r=await dbPush('apks',{...x,active:true,createdAt:new Date().toISOString()});await pushUserAlert([],'New Parent Site Added',clean(x.name,120)+' is now available on HIM APPS.','batch','/apks.html');return{id:r&&r.name}}return{}}
  if(!id)throw Error('bad_id');
  if(a==='apkUrlMode'){const useOriginalUrl=b.useOriginalUrl===true;await dbSet('apks/'+id+'/useOriginalUrl',useOriginalUrl);return{useOriginalUrl}}
  if(a==='apkUpdate'){const p=obj(b.patch),x={};['pin','active','vipEnabled','useOriginalUrl'].forEach(k=>{if(typeof p[k]==='boolean')x[k]=p[k]});if(typeof p.pinColor==='string'&&/^#[0-9a-fA-F]{6}$/.test(p.pinColor))x.pinColor=p.pinColor.toUpperCase();if(!Object.keys(x).length)throw Error('invalid_patch');await dbPatch('apks/'+id,x);return{}}
  if(a==='apkDelete'){const item=await dbGet('apks/'+id);if(item&&item.shortId)await dbDel('siteShortLinks/'+clean(item.shortId,40));await dbDel('apks/'+id);return{}}
 }
 if(a==='userBlock'||a==='userDelete'){
  if(!uid||!ID_RE.test(uid))throw Error('bad_user_id');
  if(a==='userBlock'){const blocked=b.blocked===true;await Promise.all([dbPatch('users/'+uid,{blocked}),dbPatch('accounts/'+uid,{blocked}),blocked?dbSet('blocked_users/'+uid,true):dbDel('blocked_users/'+uid)]);return{blocked}}
  await Promise.all([dbDel('users/'+uid),dbDel('accounts/'+uid),dbDel('blocked_users/'+uid)]);return{}
 }
 if(a.startsWith('chat')){
  if(!uid||!ID_RE.test(uid))throw Error('bad_user_id');const base='chats/'+uid;
  if(a==='chatSend'){const text=clean(b.text,4000);if(!text)throw Error('empty_message');const timestamp=new Date().toISOString();const r=await dbPush(base+'/messages',{sender:'admin',text,timestamp,admin_read:false});await dbPatch(base,{last_message:text,last_sender:'admin',last_timestamp:timestamp,admin_typing:null});await pushUserAlert(uid,'New message from Admin',text.slice(0,180),'chat','/chat.html');return{timestamp,key:r&&r.name}}
  if(a==='chatRead'||a==='chatTyping'){await dbPatch(base,{[a==='chatRead'?'admin_read_until':'admin_typing']:clean(b.value,50)||new Date().toISOString()});return{}}
  if(a==='chatDelete'){await dbDel(base);return{}}
  if(a==='chatDeleteMessage'){const key=clean(b.key,120);if(!ID_RE.test(key))throw Error('bad_message_id');await dbDel(base+'/messages/'+key);const ms=obj(await dbGet(base+'/messages'));const rows=Object.entries(ms).sort((x,y)=>String(x[1]?.timestamp||'').localeCompare(String(y[1]?.timestamp||'')));const last=rows.length?rows[rows.length-1][1]:null;await dbPatch(base,{last_message:last?.text||'',last_sender:last?.sender||'',last_timestamp:last?.timestamp||''});return{}}
 }
 if(a==='bannerSave'){const x=obj(b.item),image=clean(x.image,500000),link=clean(x.link,2048);if(!imageSource(image))throw Error('invalid_image_url');if(link&&!https(link))throw Error('invalid_banner_link');const r=await dbPush('banners',{image,title:clean(x.title,100),subtitle:clean(x.subtitle,200),link,createdAt:new Date().toISOString()});await pushUserAlert([],'HIM APPS Update',clean(x.title||x.subtitle||'A new update is available.',160),'notice','/apks.html');return{id:r&&r.name}}
 if(a==='bannerDelete'){if(!id||!ID_RE.test(id))throw Error('bad_id');await dbDel('banners/'+id);return{}}
 if(a==='settingsSave'){const m=obj(b.maintenance),domain=clean(b.domain,2048),reason=clean(m.reason,500);if(domain&&!https(domain))throw Error('invalid_domain');await Promise.all([dbSet('settings/domain',domain),dbSet('settings/maintenance',{enabled:m.enabled===true,reason})]);if(m.enabled===true&&reason)await pushUserAlert([],'HIM APPS Notice',reason,'notice','/apks.html');return{}}
 if(a==='joinPopupSave'){const v=obj(b.value),url=clean(v.url,2048),title=clean(v.title,60),message=clean(v.text,160);if(!https(url))throw Error('invalid_join_url');await dbSet('settings/joinPopup/main',{enabled:v.enabled!==false,url,title,text:message});if(v.enabled!==false&&message)await pushUserAlert([],'HIM APPS Community Update',message,'community','/apks.html');return{}}
 if(a==='joinReminder'){
  const target=clean(b.uid,160),all=b.all===true,now=Date.now();
  let targets=[];
  if(all){
   const [users,accounts]=await Promise.all([dbGet('users'),dbGet('accounts')]);
   // Include every registered account, even if its profile node is incomplete.
   targets=[...new Set([...Object.keys(obj(users)),...Object.keys(obj(accounts))])];
  }else{
   if(!target||!USER_KEY_RE.test(target))throw Error('bad_user_id');
   targets=[target];
  }
  targets=targets.filter(uid=>USER_KEY_RE.test(uid));
  const excluded=new Set((Array.isArray(b.excludeUids)?b.excludeUids:[]).map(x=>clean(x,160)).filter(x=>USER_KEY_RE.test(x)));
  const includeExcluded=all&&b.includeExcluded===true;
  const excludedTargets=all&&!includeExcluded?targets.filter(uid=>excluded.has(uid)):[];
  if(all&&excluded.size&&!includeExcluded)targets=targets.filter(uid=>!excluded.has(uid));
  if(!targets.length)return{total:0,pushQueued:false,excluded:excludedTargets.length,excludedUids:excludedTargets};
  if(!all){
   // Reject stale/incorrect row IDs instead of reporting a successful send.
   const [user,account]=await Promise.all([dbGet('users/'+target),dbGet('accounts/'+target)]);
   if(!user&&!account)throw Error('bad_user_id');
  }
  // Every target gets a complete replacement round. Bounded parallel batches
  // prevent large broadcasts from timing out while avoiding partial old progress.
  const updated=[];
  const failed=[];
  for(let offset=0;offset<targets.length;offset+=20){
   const batch=targets.slice(offset,offset+20);
   const results=await Promise.allSettled(batch.map(async uid=>{
    const previous=obj(await dbGet('joinReminders/'+uid));
    // Use a wall-clock round number so every send is unmistakably newer,
    // even if an earlier send was retried or two admin requests overlap.
    const nextVersion=Math.max(now,Math.max(0,Number(previous.version)||0)+1);
    await dbSet('joinReminders/'+uid,{
     version:nextVersion,progress:{},progressVersion:nextVersion,
     dismissedVersion:null,updatedAt:now,updatedBy:'admin'
    });
    return uid;
   }));
   results.forEach((result,index)=>{
    if(result.status==='fulfilled')updated.push(result.value);
    else failed.push(batch[index]);
   });
  }
  if(failed.length){
   console.error('Community reminder write failures:',failed);
   throw Error('reminder_write_failed');
  }
  targets.splice(0,targets.length,...updated);
  // Push is best-effort only. The persistent reminder index above is the
  // delivery source for online polling and for users who open the app later.
  let pushQueued=false,pushError='';
  try{
   pushQueued=await pushUserAlert(targets,'HIM APPS Community Reminder',
    'Admin sent a community reminder. Open HIM APPS to view and complete it.',
    'community','/apks.html?joinReminder=1');
  }catch(e){pushError=String(e&&e.message||'push_failed').slice(0,180);console.error('Community reminder push failed:',pushError);}
  return{total:targets.length,targetUids:targets,pushQueued,excluded:excludedTargets.length,excludedUids:excludedTargets,pushError};
 }
 throw Error('unknown_action');
}
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 try{const admin=await requireAdmin(req,res);if(!admin)return;
  if(req.method==='GET'){const node=clean(req.query&&req.query.node,30),id=clean(req.query&&req.query.id,120);if(id&&!ID_RE.test(id))return send(res,400,{ok:false,error:'bad_id'});return send(res,200,{ok:true,...await getNode(node,id)})}
  if(req.method==='POST')return send(res,200,{ok:true,...await write(await readJson(req))});
  return send(res,405,{ok:false,error:'method_not_allowed'});
 }catch(e){console.error('Admin data API failed:',e&&e.message);const msg=String(e&&e.message||'');const safeDetail=/^(DB (GET|PUT|PATCH|POST|DELETE) [^ ]+ \d{3}|firebase database url missing or invalid|firebase service account missing|firebase service account invalid json|firebase service account incomplete|google auth failed(?: .*)?)$/.test(msg)?msg:undefined;const known=['reminder_write_failed','invalid_node','bad_id','bad_user_id','bad_message_id','invalid_apk','invalid_patch','empty_message','invalid_image_url','invalid_zone_item','invalid_domain','invalid_join_url','invalid_payment','invalid_subscription','invalid_validity','unknown_action','not_found','select_batch','batch_not_vip','bad_code','subscription_inactive','security_password','bad_request','plan_unavailable','already_approved','select_special_site','special_site_not_vip','password_length','ai_rules_limit','ai_duplicate_keyword'];return send(res,known.includes(msg)?400:500,{ok:false,error:known.includes(msg)?msg:'database_operation_failed',...(safeDetail?{detail:safeDetail}:{})})}
}
