import crypto from 'node:crypto';
import { send, readJson, dbGet, dbSet, dbPatch, dbPush, dbDel, pushUserAlert } from './_lib/core.js';
import { requireAdmin } from './_lib/admin.js';
const ID_RE=/^[-\w]{1,120}$/;
const clean=(v,n)=>String(v==null?'':v).trim().slice(0,n);
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const https=v=>{try{return new URL(String(v||'')).protocol==='https:'}catch(e){return false}};
const securityPasswords=()=>[process.env.SECRET_VIEW_PASSWORD,process.env.SEC_VIEW_PASSWORD].map(v=>String(v==null?'':v)).filter(Boolean);
const vipSecretOk=v=>{const given=String(v==null?'':v),wants=securityPasswords();if(!given||!wants.length)return false;return wants.some(want=>{if(given.length!==want.length)return false;try{return crypto.timingSafeEqual(Buffer.from(given),Buffer.from(want))}catch(e){return false}})};
const girlsSecretOk=v=>vipSecretOk(v);
const girlsValidity=(value,unit)=>{const n=Math.max(1,Math.min(525600,Number(value)||0));if(unit==='lifetime')return 0;if(unit==='minutes')return n*60000;if(unit==='hours')return n*3600000;if(unit==='days')return n*86400000;throw Error('invalid_validity')};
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
     ...(firstVip?{site99:{name:'1 Site VIP',price:99,scope:'single',apkId:firstVip.id,validityDays:30,lifetime:false,active:true,createdAt:now,updatedAt:now}}:{}),
     all399:{name:'All VIP',price:399,scope:'all',apkId:'',validityDays:30,lifetime:false,active:true,createdAt:now,updatedAt:now}
   };
 }else if(firstVip&&subscriptions.site99&&subscriptions.site99.scope==='single'&&!subscriptions.site99.apkId){
   subscriptions.site99.apkId=firstVip.id;
 }
 let payment=obj(paymentRaw);
 if(!Object.keys(payment).length){
   payment={paymentMethod:'bank',bankName:'',accountHolder:'',accountNumber:'',ifsc:'',qrCodeUrl:'',instructions:'Payment screenshot yahin User App se upload karein. Admin Panel me verify hone ke baad VIP Key generate hogi.'};
 }
 const [codesRaw,redRaw,accessRaw,paymentRequestsRaw]=await Promise.all([
   safeGet('vipCodes',{}),safeGet('vipRedemptions',{}),safeGet('vipAccess',{}),safeGet('vipPaymentRequests',{})
 ]);
 const codes=obj(codesRaw),red=obj(redRaw),access=obj(accessRaw),paymentRequests=obj(paymentRequestsRaw);
 const totalEarning=Object.values(paymentRequests).reduce((sum,x)=>sum+(x&&x.status==='approved'?Math.max(0,Number(x.price)||0):0),0);
 const list=Object.entries(codes).map(([h,x])=>({id:h,subscriptionId:x.subscriptionId||'',planName:x.planName||'',price:Number(x.price)||0,scope:x.scope,apkId:x.apkId||'',validUntil:x.validUntil||0,lifetime:x.lifetime===true,maxUsers:Number(x.maxUsers)||1,redemptionCount:Number(x.redemptionCount)||0,platform:x.platform||'all',maxDevices:x.maxDevices||1,createdAt:x.createdAt||'',revoked:x.revoked===true,usedAt:x.usedAt||0,usedBy:x.usedBy||'',usedDeviceHash:x.usedDeviceHash||''}));
 const redemptions=[];
 Object.entries(red).forEach(([keyId,node])=>{
   if(node&&node.keyId){redemptions.push({id:keyId,keyId:node.keyId||keyId,userId:node.userId||'',userEmail:node.userEmail||'',apkId:node.apkId||'',subscriptionId:node.subscriptionId||'',planName:node.planName||'',price:Number(node.price)||0,scope:node.scope||'',redeemedAt:node.redeemedAt||'',expiresAt:Number(node.expiresAt)||0,lifetime:node.lifetime===true,status:node.status||'active',deviceHash:node.deviceHash||'',platform:node.platform||'all'});}
   else Object.entries(obj(node)).forEach(([uid,x])=>{if(x&&typeof x==='object')redemptions.push({id:keyId+'-'+uid,keyId:x.keyId||keyId,userId:x.userId||uid,userEmail:x.userEmail||'',apkId:x.apkId||'',subscriptionId:x.subscriptionId||'',planName:x.planName||'',price:Number(x.price)||0,scope:x.scope||'',redeemedAt:x.redeemedAt||'',expiresAt:Number(x.expiresAt)||0,lifetime:x.lifetime===true,status:x.status||'active',deviceHash:x.deviceHash||'',platform:x.platform||'all'});});
 });
 const userAccess=[];
 Object.entries(access).forEach(([uid,node])=>Object.entries(obj(node)).forEach(([k,x])=>{if(x&&typeof x==='object')userAccess.push({userId:uid,accessId:k,keyId:x.keyId||'',planName:x.planName||'',scope:x.scope||'',apkId:x.apkId||k,expiresAt:Number(x.expiresAt)||0,status:x.status||'active',activatedAt:x.activatedAt||''})}));
 const requests=Object.entries(paymentRequests).map(([id,x])=>({id,userId:x.userId||'',userEmail:x.userEmail||'',planId:x.planId||'',planName:x.planName||'',price:Number(x.price)||0,scope:x.scope||'',apkId:x.apkId||'',screenshotUrl:x.screenshotUrl||'',createdAt:x.createdAt||'',status:x.status||'pending',reviewedAt:x.reviewedAt||'',keyId:x.keyId||''}));
 return{apks:rows,subscriptions,payment,codes:list,redemptions,userAccess,requests,totalEarning};
}
async function getNode(node,id){
 if(node==='users'){const [users,accounts]=await Promise.all([dbGet('users'),dbGet('accounts')]);return{users:users||{},accounts:accounts||{}}}
 if(node==='chats'){const all=id?await dbGet('chats/'+id):await dbGet('chats','orderBy=%22last_timestamp%22&limitToLast=100');if(id)return{chats:all||{}};const chats={};Object.entries(obj(all)).forEach(([k,v])=>{if(v&&typeof v==='object')chats[k]={user_name:v.user_name||'',last_message:v.last_message||'',last_sender:v.last_sender||'',last_timestamp:v.last_timestamp||'',admin_read_until:v.admin_read_until||''}});return{chats}}
 if(node==='vip')return await getVipNode();
 if(node==='girls')return await getGirlsNode();
 const paths={apks:'apks',banners:'banners',ratings:'ratings',settings:'settings'};
 if(!paths[node])throw Error('invalid_node');
 return{data:(await dbGet(paths[node]))||{}};
}
async function recordGirlsAccessHistory(uid,siteId,kind,meta){
 const targetUid=clean(uid,160),targetSite=clean(siteId,120);
 if(!targetUid||!ID_RE.test(targetSite))return;
 try{
  const [u,a]=await Promise.all([dbGet('users/'+targetUid),dbGet('accounts/'+targetUid)]);
  const user={...obj(a),...obj(u)},now=Date.now();
  await dbPush('girlsAccessHistory',{
   userId:targetUid,userName:clean(meta?.name||user.name||user.displayName||user.loginId,160),
   userEmail:clean(meta?.email||user.gmail||user.email||user.loginId,200),
   mobile:clean(meta?.mobile||user.mobile||user.phone||'',40),
   siteId:targetSite,siteName:clean(meta?.siteName||'',160),
   accessType:kind==='vip'?'VIP Access':'Girls Free Access',
   grantMethod:clean(meta?.method||'admin',40),
   grantedAt:new Date(now).toISOString(),expiresAt:Number(meta?.expiresAt)||0,
   lifetime:meta?.lifetime===true,status:'active'
  });
 }catch(e){console.error('Girls access history save failed:',e&&e.message||e);}
}
async function getGirlsNode(){
 const safe=async(path,fallback)=>{try{return (await dbGet(path))??fallback}catch(e){console.error('Girls node read failed:',path,e&&e.message||e);return fallback;}};
 const [requests,access,blocks,users,accounts,apks,history,vipAccess,vipRedemptions]=await Promise.all([safe('girlsAccessRequests',{}),safe('girlsSiteAccess',{}),safe('girlsAccessBlocks',{}),safe('users',{}),safe('accounts',{}),safe('apks',{}),safe('girlsAccessHistory',{}),safe('vipAccess',{}),safe('vipRedemptions',{})]);
 const merged={...obj(accounts)};
 Object.entries(obj(users)).forEach(([uid,x])=>{merged[uid]={...(merged[uid]||{}),...(x&&typeof x==='object'?x:{})};});
 return {requests:obj(requests),access:obj(access),blocks:obj(blocks),users:merged,apks:obj(apks),history:obj(history),vipAccess:obj(vipAccess),vipRedemptions:obj(vipRedemptions)};
}
async function write(b){
 const a=clean(b.action,40),id=clean(b.id,120),uid=clean(b.uid,120);
 if(a==='girlsData'){
  if(!girlsSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  return await getGirlsNode();
 }
 if(a==='girlsGrant'){
  if(!girlsSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const targetUid=clean(b.uid,160),requestId=clean(b.requestId,100),siteId=clean(b.siteId,120),value=Math.floor(Number(b.value)||0),unit=String(b.unit||'days');
  if(!targetUid||!requestId||!ID_RE.test(siteId))throw Error('bad_request');
  const req=await dbGet('girlsAccessRequests/'+targetUid+'/'+requestId);if(!req)throw Error('not_found');
  const apk=await dbGet('apks/'+siteId);if(!apk||apk.active===false)throw Error('not_found');
  const ttl=girlsValidity(value,unit),now=Date.now(),lifetime=unit==='lifetime',expiresAt=lifetime?0:now+ttl;
  await dbSet('girlsSiteAccess/'+targetUid+'/'+siteId,{status:'active',apkId:siteId,grantedAt:new Date(now).toISOString(),expiresAt,lifetime,requestId,grantedBy:'admin'});
  void recordGirlsAccessHistory(targetUid,siteId,'girls',{name:req.name,email:req.userEmail,mobile:req.mobile,siteName:apk?.name,method:'request',expiresAt,lifetime});
  const decisions=obj(req.siteDecisions);decisions[siteId]={status:'granted',at:new Date(now).toISOString(),expiresAt,lifetime};
  const requested=Array.isArray(req.requestedSites)?req.requestedSites:[];const done=requested.length>0&&requested.every(s=>decisions[s]&&['granted','rejected'].includes(decisions[s].status));
  await dbPatch('girlsAccessRequests/'+targetUid+'/'+requestId,{siteDecisions:decisions,status:done?'reviewed':'pending',reviewedAt:done?new Date(now).toISOString():(req.reviewedAt||'')});
  void pushUserAlert(targetUid,'Girls Free Access Approved','Your Girls Free Access for '+String(apk?.name||siteId).slice(0,80)+' has been approved.','girls','/profile.html');
  return {ok:true};
 }
 if(a==='girlsDirectGrant'){
  if(!girlsSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const targetUid=clean(b.uid,160),siteId=clean(b.siteId,120),value=Math.floor(Number(b.value)||0),unit=String(b.unit||'days');
  if(!targetUid||!ID_RE.test(siteId))throw Error('bad_request');
  const apk=await dbGet('apks/'+siteId);if(!apk||apk.active===false)throw Error('not_found');
  const ttl=girlsValidity(value,unit),now=Date.now(),lifetime=unit==='lifetime',expiresAt=lifetime?0:now+ttl;
  await dbSet('girlsSiteAccess/'+targetUid+'/'+siteId,{status:'active',apkId:siteId,grantedAt:new Date(now).toISOString(),expiresAt,lifetime,requestId:'direct',grantedBy:'admin'});
  void recordGirlsAccessHistory(targetUid,siteId,'girls',{siteName:apk?.name,method:'direct',expiresAt,lifetime});
  void pushUserAlert(targetUid,'Girls VIP Access Granted','Girls access for '+String(apk?.name||siteId).slice(0,80)+' is now active.','girls','/profile.html');
  return{ok:true,expiresAt,lifetime,siteId};
 }
 if(a==='girlsRejectSite'){
  if(!girlsSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const targetUid=clean(b.uid,160),requestId=clean(b.requestId,100),siteId=clean(b.siteId,120);if(!targetUid||!requestId||!ID_RE.test(siteId))throw Error('bad_request');
  const req=await dbGet('girlsAccessRequests/'+targetUid+'/'+requestId);if(!req)throw Error('not_found');
  const decisions=obj(req.siteDecisions);decisions[siteId]={status:'rejected',at:new Date().toISOString()};
  const requested=Array.isArray(req.requestedSites)?req.requestedSites:[];const done=requested.length>0&&requested.every(s=>decisions[s]&&['granted','rejected'].includes(decisions[s].status));
  await dbPatch('girlsAccessRequests/'+targetUid+'/'+requestId,{siteDecisions:decisions,status:done?'reviewed':'pending',reviewedAt:done?new Date().toISOString():(req.reviewedAt||'')});
  void pushUserAlert(targetUid,'Girls Free Access Update','Your Girls Free Access request for '+siteId+' was rejected for this site.','girls','/profile.html');
  return {ok:true};
 }
 if(a==='girlsReject'){
  if(!girlsSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const targetUid=clean(b.uid,160),requestId=clean(b.requestId,100);if(!targetUid||!requestId)throw Error('bad_request');
  const req=await dbGet('girlsAccessRequests/'+targetUid+'/'+requestId);if(!req)throw Error('not_found');
  await dbPatch('girlsAccessRequests/'+targetUid+'/'+requestId,{status:'rejected',reviewedAt:new Date().toISOString(),rejectReason:clean(b.reason,300)});
  void pushUserAlert(targetUid,'Girls Free Access Rejected','Your Girls Free Access verification request was rejected.','girls','/profile.html');
  return {ok:true};
 }
 if(a==='girlsBlock'){
  if(!girlsSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const targetUid=clean(b.uid,160);if(!targetUid)throw Error('bad_request');
  const blocked=b.blocked!==false;
  await dbSet('girlsAccessBlocks/'+targetUid,{blocked,reason:clean(b.reason,300),at:new Date().toISOString()});
  if(blocked){await dbDel('girlsSiteAccess/'+targetUid);}
  if(blocked)void pushUserAlert(targetUid,'Girls Free Access Disabled','Girls Free Access has been disabled for your account.','girls','/profile.html');
  return {ok:true};
 }
 if(a==='girlsDeleteRequest'){
  if(!girlsSecretOk(b.secretPassword ?? b.secPass))throw Error('security_password');
  const targetUid=clean(b.uid,160),requestId=clean(b.requestId,100);if(!targetUid||!requestId)throw Error('bad_request');await dbDel('girlsAccessRequests/'+targetUid+'/'+requestId);return {ok:true};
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
  if((method==='qr'||method==='both')&&!https(qrCodeUrl))throw Error('invalid_payment');
  await dbSet('vipPaymentSettings',{paymentMethod:method,bankName:method==='qr'?'':bankName,accountHolder:method==='qr'?'':accountHolder,accountNumber:method==='qr'?'':accountNumber,ifsc:method==='qr'?'':ifsc,qrCodeUrl:method==='bank'?'':qrCodeUrl,instructions,updatedAt:new Date().toISOString()});
  return{};
 }
 if(a==='vipSaveSubscription'){
  const x=obj(b.subscription),name=clean(x.name,80),scope=x.scope==='all'?'all':'single',apkId=scope==='single'?clean(x.apkId,120):'';
  const price=Math.max(0,Math.min(1000000,Number(x.price)||0)),lifetime=x.lifetime===true,validityDays=lifetime?0:Math.max(1,Math.min(3650,Math.floor(Number(x.validityDays)||1))),active=x.active!==false;
  if(!name||price<=0)throw Error('invalid_subscription');
  if(scope==='single'){if(!ID_RE.test(apkId))throw Error('select_batch');const apk=await dbGet('apks/'+apkId);if(!apk||apk.vipEnabled!==true)throw Error('batch_not_vip');}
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
  const scope=plan.scope==='all'?'all':'single',apkId=scope==='single'?clean(plan.apkId,120):'';
  if(scope==='single'){const apk=await dbGet('apks/'+apkId);if(!apk||apk.vipEnabled!==true)throw Error('batch_not_vip');}
  const crypto=await import('node:crypto');
  const plain='VIP-'+crypto.randomBytes(10).toString('hex').toUpperCase().match(/.{1,4}/g).join('-');
  const hash=crypto.createHash('sha256').update(plain).digest('hex'),now=Date.now();
  const lifetime=plan.lifetime===true,validityDays=lifetime?0:Math.max(1,Math.min(3650,Number(plan.validityDays)||1)),validUntil=lifetime?0:now+validityDays*86400000;
  await dbSet('vipCodes/'+hash,{subscriptionId:req.planId,planName:clean(plan.name,80),price:Number(plan.price)||0,scope,apkId,validUntil,lifetime,validityDays,maxUsers,redemptionCount:0,platform,maxDevices:1,createdAt:new Date(now).toISOString(),revoked:false,usedAt:0,usedBy:'',usedDeviceHash:'',status:'unused',paymentRequestId:requestId});
  await dbPatch('vipPaymentRequests/'+requestId,{status:'approved',reviewedAt:new Date(now).toISOString(),keyId:hash});
  return{key:plain,validUntil,lifetime,maxUsers,platform,scope,apkId,planName:clean(plan.name,80)};
 }

 if(a==='vipRejectRequest'){
  const requestId=clean(b.requestId,120);if(!ID_RE.test(requestId))throw Error('bad_request');
  const req=await dbGet('vipPaymentRequests/'+requestId);if(!req)throw Error('request_not_found');
  await dbPatch('vipPaymentRequests/'+requestId,{status:'rejected',reviewedAt:new Date().toISOString(),reviewedBy:'admin'});
  void pushUserAlert(String(req.userId||''),'VIP Payment Rejected','Your VIP payment request was rejected. Please check the payment details and try again.','vip','/vip-access.html');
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
  if(!targetUid||!ID_RE.test(siteId))throw Error('bad_request');
  const apk=await dbGet('apks/'+siteId);if(!apk||apk.active===false)throw Error('not_found');
  if(apk.vipEnabled!==true)throw Error('batch_not_vip');
  const ttl=girlsValidity(value,unit),now=Date.now(),lifetime=unit==='lifetime',expiresAt=lifetime?0:now+ttl;
  const access={keyId:'admin-direct',subscriptionId:'',planName:'Admin Direct VIP',price:0,scope:'single',apkId:siteId,
    activatedAt:new Date(now).toISOString(),expiresAt,lifetime,status:'active',deviceHash:'',lastSeenAt:new Date(now).toISOString(),
    platform:['all','android','ios','web'].includes(String(b.platform))?String(b.platform):'all',grantedBy:'admin'};
  await dbSet('vipAccess/'+targetUid+'/'+siteId,access);
  void recordGirlsAccessHistory(targetUid,siteId,'vip',{siteName:apk?.name,method:'direct',expiresAt,lifetime});
  void pushUserAlert(targetUid,'VIP Access Granted','Admin ne '+String(apk?.name||siteId).slice(0,80)+' ka VIP access grant kiya hai.','vip','/profile.html');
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
  void pushUserAlert(uid,'VIP Access Revoked','Your VIP access has been revoked by Admin.','vip','/profile.html');
  return{};
 }
 if(a.startsWith('apk')){
  // Bulk VIP does not use a single APK id. Handle it before any id validation
  // so stale/empty form state can never turn the bulk action into bad_id.
  if(a==='apkBulkVip'){const enabled=b.enabled===true,apks=obj(await dbGet('apks')),ids=Object.keys(apks).filter(k=>ID_RE.test(k)&&apks[k]&&typeof apks[k]==='object');if(!ids.length)return{updated:0,total:0,enabled};const targets=ids.filter(k=>apks[k].vipEnabled!==enabled);if(targets.length){const patch={};targets.forEach(k=>{patch[k+'/vipEnabled']=enabled});await dbPatch('apks',patch)}return{updated:targets.length,total:ids.length,enabled}}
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
  if(a==='chatSend'){const text=clean(b.text,4000);if(!text)throw Error('empty_message');const timestamp=new Date().toISOString();const r=await dbPush(base+'/messages',{sender:'admin',text,timestamp,admin_read:false});await dbPatch(base,{last_message:text,last_sender:'admin',last_timestamp:timestamp,admin_typing:null});void pushUserAlert(uid,'New message from Admin',text.slice(0,180),'chat','/chat.html');return{timestamp,key:r&&r.name}}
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
 }catch(e){console.error('Admin data API failed:',e&&e.message);const msg=String(e&&e.message||'');const safeDetail=/^(DB (GET|PUT|PATCH|POST|DELETE) [^ ]+ \d{3}|firebase database url missing or invalid|firebase service account missing|firebase service account invalid json|firebase service account incomplete|google auth failed(?: .*)?)$/.test(msg)?msg:undefined;const known=['invalid_node','bad_id','bad_user_id','bad_message_id','invalid_apk','invalid_patch','empty_message','invalid_image_url','invalid_domain','invalid_join_url','invalid_payment','invalid_subscription','invalid_validity','unknown_action','not_found','select_batch','batch_not_vip','bad_code','subscription_inactive','security_password','bad_request','plan_unavailable','already_approved'];return send(res,known.includes(msg)?400:500,{ok:false,error:known.includes(msg)?msg:'database_operation_failed',...(safeDetail?{detail:safeDetail}:{})})}
}
