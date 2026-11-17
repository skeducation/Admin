import crypto from 'node:crypto';
import { send, readJson, dbGet, dbSet } from './_lib/core.js';
import { requireAdmin } from './_lib/admin.js';

const clean=(v,n)=>String(v==null?'':v).trim().slice(0,n);
const hash=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const key=()=> 'VIP-'+crypto.randomBytes(10).toString('hex').toUpperCase().match(/.{1,4}/g).join('-');

export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  try{
    const admin=await requireAdmin(req,res); if(!admin)return;
    if(req.method==='GET'){
      const apks=await dbGet('apks')||{};
      const rows=Object.entries(apks).filter(([,x])=>x&&x.name).map(([id,x])=>({id,name:x.name,active:x.active!==false,vipEnabled:x.vipEnabled===true}));
      const codes=await dbGet('vipCodes')||{};
      const list=Object.entries(codes).map(([h,x])=>({id:h,scope:x.scope,apkId:x.apkId||'',validUntil:x.validUntil||0,maxDevices:x.maxDevices||1,createdAt:x.createdAt||'',revoked:x.revoked===true,claimed:Object.keys(x.devices||{}).length}));
      return send(res,200,{ok:true,apks:rows,codes:list});
    }
    if(req.method!=='POST')return send(res,405,{ok:false,error:'method_not_allowed'});
    const b=await readJson(req), action=clean(b.action,30);
    if(action==='setVip'){
      const id=clean(b.id,120); if(!/^[-\w]{1,120}$/.test(id))return send(res,400,{ok:false,error:'bad_id'});
      const apks=await dbGet('apks/'+id); if(!apks||typeof apks!=='object')return send(res,404,{ok:false,error:'not_found'});
      await dbSet('apks/'+id+'/vipEnabled',b.enabled===true);
      return send(res,200,{ok:true,vipEnabled:b.enabled===true});
    }
    if(action==='generate'){
      const scope=b.scope==='all'?'all':'single';
      const apkId=scope==='single'?clean(b.apkId,120):'';
      if(scope==='single'&&!/^[-\w]{1,120}$/.test(apkId))return send(res,400,{ok:false,error:'select_batch'});
      if(scope==='single'){
        const a=await dbGet('apks/'+apkId);
        if(!a||a.vipEnabled!==true)return send(res,400,{ok:false,error:'batch_not_vip'});
      }
      const hours=Math.max(1,Math.min(87600,Number(b.hours)||24));
      const maxDevices=Math.max(1,Math.min(10000,Number(b.maxDevices)||1));
      const plain=key(), h=hash(plain), now=Date.now(), validUntil=now+hours*3600000;
      await dbSet('vipCodes/'+h,{scope,apkId,validUntil,maxDevices,createdAt:new Date(now).toISOString(),revoked:false,devices:{}});
      return send(res,200,{ok:true,key:plain,scope,apkId,validUntil,maxDevices});
    }
    if(action==='revoke'){
      const id=clean(b.id,128); if(!/^[a-f0-9]{64}$/.test(id))return send(res,400,{ok:false,error:'bad_code'});
      await dbSet('vipCodes/'+id+'/revoked',true); return send(res,200,{ok:true});
    }
    return send(res,400,{ok:false,error:'unknown_action'});
  }catch(e){console.error('VIP admin API:',e&&e.message);return send(res,500,{ok:false,error:'server_error'});}
}
