/* HIM APP ADMIN — configuration (him.js)  BY HIMANSHU
   NO secrets live in this file any more.
   Firebase config, Telegram, ImgBB, passwords ... everything comes from Vercel Environment
   Variables (see SETUP.txt). The Firebase web config is served by /api/config. */
const firebaseConfig = window.__HIM_CONFIG || {};
const HIM_READY = !!(firebaseConfig.databaseURL && firebaseConfig.apiKey);

// Reduce expensive compositing and motion on low-memory phones without changing features.
(function(){
  try{
    const low=(navigator.deviceMemory&&navigator.deviceMemory<=4)||
      (navigator.hardwareConcurrency&&navigator.hardwareConcurrency<=4)||
      !!(navigator.connection&&navigator.connection.saveData);
    if(low)document.documentElement.classList.add("him-low-perf");
  }catch(e){}
})();

// Watchdog: Firebase SDK (gstatic.com) load na ho / config set na ho to user ko saaf message dikhao.
(function () {
  function banner(msg, reload) {
    if (document.getElementById("himWarn") || !document.body) return;
    var b = document.createElement("div");
    b.id = "himWarn";
    b.setAttribute("style", "position:fixed;left:10px;right:10px;bottom:14px;max-width:480px;margin:0 auto;background:#1c2136;color:#fff;padding:14px 16px;border-radius:12px;font:600 13px/1.5 system-ui,sans-serif;z-index:9999;box-shadow:0 10px 30px rgba(0,0,0,.4)");
    b.innerHTML = msg + (reload ? '<br><button type="button" style="margin-top:8px;border:0;border-radius:8px;padding:8px 14px;font-weight:700;background:#7c5cff;color:#fff" onclick="location.reload()">🔄 Reload</button>' : "");
    document.body.appendChild(b);
  }
  window.addEventListener("load", function () {
    if (window.__HIM_BLOCKED) return banner("🚫 Access from your network has been blocked by the admin.", false);
    if (!HIM_READY) return banner("⚙️ Database not set yet. Add the FIREBASE_* environment variables in the admin Vercel project.", false);
    setTimeout(function () {
      if (typeof firebase === "undefined") banner("⚠️ The app could not connect. Check your internet connection, or turn off any VPN / ad-blocker and try again.", true);
    }, 6000);
  });
})();

// Firebase starts on DOMContentLoaded (before every page script, because this file is loaded first).
// testDb is kept as an alias of db so chat/admin code works with the single new database.
let db = null, testDb = null;
function initFirebase() {
  try {
    if (!HIM_READY || typeof firebase === "undefined") return;
    if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
    if (firebase.auth) firebase.auth().setPersistence(firebase.auth.Auth.Persistence.SESSION).catch(function(){});
    db = firebase.database();
    testDb = db;
  } catch (e) { console.warn("Firebase init failed:", e); }
}
document.addEventListener("DOMContentLoaded", initFirebase);

const APP_NAME = "HIM APP";
const APP_BY = "BY HIMANSHU";
const APP_LOGO = "icons/him-admin-icon-192.jpg";
const LOGO_SM = "icons/him-admin-icon-192.jpg";
const TELEGRAM_URL = "https://t.me/skgnots";
const TELEGRAM_GROUP = TELEGRAM_URL;

/* Links: open in Chrome / the phone browser (never inside the app) */
window.openExternal = function (url) { window.open(url, "_blank", "noopener"); };
window.haptic = function (k) { try { if (navigator.vibrate) navigator.vibrate(k === "error" ? [20, 40, 20] : 8); } catch (e) {} };

function withTimeout(promise, ms=8000){
  return Promise.race([
    promise,
    new Promise((_,reject)=>setTimeout(()=>reject(new Error("Database request timed out")),ms))
  ]);
}

function getUserId(){
  let id=localStorage.getItem("him_user_id");
  if(!id){
    id=(crypto.randomUUID?crypto.randomUUID():"uid_"+Date.now()+"_"+Math.random().toString(36).slice(2));
    localStorage.setItem("him_user_id",id);
  }
  return id;
}
function getUserName(){ return localStorage.getItem("him_user_name")||""; }
function getUserLoginId(){ return localStorage.getItem("him_user_gmail") || ""; }
function getSid(){ return ""; }
function setSession(){}
function logoutSession(){}
function isLoggedIn(){ return false; }   // the admin site has no "user" login; the admin session is an HttpOnly cookie
/* ---------- password security ---------- */
// New accounts: salted PBKDF2-SHA256 (per-user random salt). Old SHA-256 accounts still log in and are upgraded automatically.
const PW_ITER=120000;
const b64e=buf=>btoa(String.fromCharCode(...new Uint8Array(buf)));
async function pbkdf2(pw,saltB64,iter){
  const salt=Uint8Array.from(atob(saltB64),c=>c.charCodeAt(0));
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(pw),"PBKDF2",false,["deriveBits"]);
  return b64e(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt,iterations:iter},key,256));
}
async function makePasswordRecord(pw){
  const salt=b64e(crypto.getRandomValues(new Uint8Array(16)));
  return {passwordHash:await pbkdf2(pw,salt,PW_ITER),salt,iter:PW_ITER,algo:"pbkdf2-sha256"};
}
function safeEq(a,b){a=String(a||"");b=String(b||"");let d=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)d|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return d===0}
async function checkPassword(pw,acc){
  if(acc&&acc.algo==="pbkdf2-sha256"&&acc.salt)return{ok:safeEq(await pbkdf2(pw,acc.salt,acc.iter||PW_ITER),acc.passwordHash),legacy:false};
  return{ok:safeEq(await hashPassword(pw),acc&&acc.passwordHash),legacy:true};
}
const COMMON_PW=["123456","1234567","12345678","123456789","password","qwerty","111111","000000","abc123","iloveyou","123123","password1","skeducation"];

/* Gmail Validation replace kiya gaya hai User ID validation ki jagah */
function idIssue(id){
  id=String(id==null?"":id).trim().toLowerCase();
  if(!id)return"Enter a Gmail address.";
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if(!emailRegex.test(id))return"Please enter a valid Gmail address.";
  return"";
}
function passwordIssue(pw,id,name){
  if(pw.length<6)return"Password must be at least 6 characters.";
  return"";
}
function passwordStrength(pw){let n=0;if(pw.length>=6)n++;if(pw.length>=10)n++;if(/[A-Z]/.test(pw)&&/[a-z]/.test(pw))n++;if(/\d/.test(pw))n++;if(/[^A-Za-z0-9]/.test(pw))n++;return Math.min(4,Math.max(pw?1:0,n-1))}

/* Login lockout (this device): 5 wrong tries on one ID, or 12 on the device -> wait, doubling each time */
function lockGet(n){try{return JSON.parse(localStorage.getItem("him_lk_"+n)||"{}")}catch(e){return{}}}
function lockLeft(names){return 0}            // lockouts switched off
function lockFail(n,limit){}
function lockClear(n){}
function fmtWait(sec){return sec>=60?Math.ceil(sec/60)+" minute":sec+" second"}

/* only http(s) links are ever opened / embedded (blocks javascript:, data:, etc.) */
function safeUrl(u){
  try{u=String(u||"").trim();if(u&&!/^[a-z][a-z0-9+.-]*:/i.test(u))u="https://"+u;const x=new URL(u);return(x.protocol==="https:"||x.protocol==="http:")?x.href:""}catch(e){return""}
}
function hostOf(u){try{return new URL(u).hostname.replace(/^www\./,"")}catch(e){return""}}

async function hashPassword(pw){
  const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(pw));
  return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
function accountKey(userId){
  return String(userId||"").trim().toLowerCase().replace(/[.#$/\[\]\s]/g,"_");
}
function accountsRef(userId){ return testDb.ref("accounts/"+accountKey(userId)); }

function esc(s){
  return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function toast(msg,type="ok",ms){
  let el=document.getElementById("toast");
  if(!el){el=document.createElement("div");el.id="toast";document.body.appendChild(el)}
  el.className="toast "+type;el.textContent=msg;el.classList.add("show");
  clearTimeout(el._t);el._t=setTimeout(()=>el.classList.remove("show"),ms||(type==="error"?8000:2800));
}
async function apiPost(url,body){
  try{
    const r=await fetch(url,{method:"POST",keepalive:true,headers:{"Content-Type":"application/json","X-Requested-With":"him-admin"},credentials:"same-origin",body:JSON.stringify(body)});
    const j=await r.json().catch(()=>({}));
    return Object.assign({status:r.status},j);
  }catch(e){return {ok:false,status:0}}
}

// Global fallback for the Admin login button. This is available before DOMContentLoaded,
// so login remains clickable even if another page initializer fails.
window.himAdminLogin = async function(){
  const button=document.getElementById("adminLoginButton"), input=document.getElementById("apw");
  if(window.__himAdminLoginBusy)return;
  window.__himAdminLoginBusy=true;
  if(button){button.disabled=true;button.textContent="Checking…";}
  try{
    const result=await apiPost("/api/login",{password:String(input&&input.value||"").trim()});
    if(result.ok){
      for(let i=0;typeof window.enterPanel!=="function"&&i<40;i++)await new Promise(resolve=>setTimeout(resolve,100));
      if(typeof window.enterPanel!=="function")throw new Error("Admin panel startup did not initialize. Refresh and retry.");
      await window.enterPanel(result.exp);
      return;
    }
    const message=result.error==="bad"?"Wrong admin password":result.error==="locked"?"Too many attempts. Wait before retrying":result.error==="vpn_blocked"?"VPN/proxy access is blocked":result.error==="ip_blocked"||result.error==="ip_not_allowed"?"This network is not allowed":result.error==="bad_origin"?"Open the official Admin domain":result.error||("Login failed (HTTP "+(result.status||"network")+")");
    if(typeof toast==="function")toast(message,"error",10000);else alert(message);
  }catch(error){
    console.error("Admin login fallback:",error);
    const message=error&&error.message||"Admin login failed";
    if(typeof toast==="function")toast(message,"error",10000);else alert(message);
  }finally{
    window.__himAdminLoginBusy=false;
    if(button){button.disabled=false;button.textContent="Login";}
  }
};
function authFailMsg(err){
  const m=String(err&&err.message||err||"")+" "+String(err&&err.code||"");
  if(/timed out/i.test(m))return "⏳ The network or server is slow. Please try again in a little while.";
  if(/permission[_ ]denied/i.test(m))return "🔒 The server did not allow this. Ask the admin to create a Gmail and password for you.";
  if(!navigator.onLine)return "📵 No internet. Check your connection.";
  return "";
}
async function notifyTelegram(type,p){
  try{return await apiPost("/api/telegram",Object.assign({type},p||{}))}catch(e){return {ok:false}}
}
async function uploadImageFile(file){
  const allowed=["image/jpeg","image/png","image/webp","image/gif"];
  if(!allowed.includes(String(file.type||"").toLowerCase()))throw new Error("Only JPG, PNG, WebP or GIF banners are allowed");
  if(file.size>4*1024*1024)throw new Error("Banner must be smaller than 4 MB");
  const r=await fetch("/api/upload-image",{method:"POST",credentials:"same-origin",headers:{"Content-Type":file.type,"X-Requested-With":"him-admin"},body:file});
  const j=await r.json().catch(()=>({}));
  if(r.ok&&j.ok&&j.url)return j.url;
  throw new Error(j.error||"Banner upload failed. Paste an image/GIF LINK instead.");
}
async function dbPing(base){
  try{
    const c=window.AbortController?new AbortController():null,t=setTimeout(()=>c&&c.abort(),5000);
    const r=await fetch(String(base).replace(/\/$/,"")+"/.json?shallow=true",c?{signal:c.signal}:{});clearTimeout(t);
    return r.status;
  }catch(e){return 0}
}
async function dbDiagnose(){
  const pid=firebaseConfig.projectId,cur=String(firebaseConfig.databaseURL).replace(/\/$/,"");
  const st=await dbPing(cur);
  if(st===401||st===403)return "🔒 Database rules are blocking this. Publish the rules from firebase-rules.json (Firebase console > Realtime Database > Rules).";
  if(st===200)return "⏳ Database is reachable but slow. Please try again.";
  const alt=["https://"+pid+"-default-rtdb.asia-southeast1.firebasedatabase.app","https://"+pid+"-default-rtdb.europe-west1.firebasedatabase.app","https://"+pid+"-default-rtdb.firebaseio.com","https://"+pid+".firebaseio.com"].filter(u=>u!==cur);
  const res=await Promise.all(alt.map(async u=>[u,await dbPing(u)]));
  const hit=res.find(x=>x[1]===200||x[1]===401||x[1]===403);
  if(hit)return "🛠 Wrong FIREBASE_DATABASE_URL. Your database is at: "+hit[0]+" — set this as FIREBASE_DATABASE_URL in Vercel and redeploy."+((hit[1]===401||hit[1]===403)?" (Also set Rules to read/write true.)":"");
  if(st===404)return "❌ Realtime Database not created. Firebase console > Build > Realtime Database > Create Database (not Firestore!), then put its URL in FIREBASE_DATABASE_URL (Vercel env).";
  if(st===0)return "❌ Cannot reach the database. Create a Realtime Database in Firebase (not Firestore), put its URL in FIREBASE_DATABASE_URL (Vercel env), and check your internet.";
  return "❌ Database error ("+st+"). Check FIREBASE_DATABASE_URL in Vercel.";
}
async function authFailMsgAsync(err){
  const m=String(err&&err.message||err||"");
  if(/timed out/i.test(m))return await dbDiagnose();
  return authFailMsg(err);
}
function isImageUrl(url){return /\.(png|jpe?g|gif|webp|bmp)(\?.*)?$|ibb\.co|imgbb\.com/i.test(url||"");}
function isVideoUrl(url){return /\.(mp4|webm|ogg|m4v)(\?.*)?$/i.test(String(url||""));}

function himYmd(d){const z=n=>String(n).padStart(2,"0");d=d||new Date();return d.getFullYear()+"-"+z(d.getMonth()+1)+"-"+z(d.getDate())}
async function registerUser(force){
  const today=himYmd(),last=+localStorage.getItem("him_reg_t")||0,dayDone=localStorage.getItem("him_day")===today;
  if(!force&&dayDone&&Date.now()-last<600000)return;
  if(!testDb)return;
  localStorage.setItem("him_reg_t",String(Date.now()));
  try{
    const uid=getUserId(),name=getUserName(),loginId=getUserLoginId(),now=new Date().toISOString();
    const ref=testDb.ref("users/"+uid),upd={name,loginId,lastSeen:now};
    upd["days/"+today]=1;
    if(localStorage.getItem("him_first_done")!=="1"){
      const old=(await withTimeout(ref.once("value"))).val()||{};
      upd.userId=uid;upd.firstSeen=old.firstSeen||now;
      await withTimeout(ref.update(upd));
      localStorage.setItem("him_first_done","1");
    }else await withTimeout(ref.update(upd));
    localStorage.setItem("him_day",today);
  }catch(e){localStorage.removeItem("him_reg_t");throw e}
}
async function isBlocked(){
  const uid=getUserId();
  const [a,b]=await Promise.all([
    withTimeout(testDb.ref("users/"+uid+"/blocked").once("value")),
    withTimeout(testDb.ref("blocked_users/"+uid).once("value"))
  ]);
  return a.val()===true||b.val()===true;
}
function watchBlocked(){
  const uid=getUserId();
  ["users/"+uid+"/blocked","blocked_users/"+uid].forEach(path=>{
    testDb.ref(path).on("value",s=>{
      if(s.val()===true){
        logoutSession();
        alert("🚫 The admin has blocked your account.");
        location.href="signup.html";
      }
    });
  });
}
function shareUrl(){return withTimeout(testDb.ref("settings/domain").once("value")).then(s=>s.val()||location.origin).catch(()=>location.origin);}

function themeInit(){
  const t=localStorage.getItem("him_theme")||"light";
  document.documentElement.dataset.theme=t;
}
function toggleTheme(){
  const t=document.documentElement.dataset.theme==="dark"?"light":"dark";
  document.documentElement.dataset.theme=t;
  localStorage.setItem("him_theme",t);
  updateThemeButtons();
  if(window.tgSyncColors)window.tgSyncColors();
}
function updateThemeButtons(){
  document.querySelectorAll(".sk-theme-toggle").forEach(b=>{
    const light=document.documentElement.dataset.theme==="light";
    if(typeof icon==="function")b.innerHTML=icon(light?"moon":"sun",19);else b.textContent=light?"🌙":"☀️";
    b.title=light?"Dark mode":"Light mode";
    b.setAttribute("aria-label",b.title);
  });
}
themeInit();
document.addEventListener("DOMContentLoaded",themeInit);

function isoMax(a,b){return (a||"")>(b||"")?a:b}
async function refreshChatMeta(chatRef){
  const snap=await chatRef.child("messages").orderByChild("timestamp").limitToLast(1).once("value");
  let last=null;snap.forEach(child=>{last=child.val()});
  if(!last)return chatRef.update({last_message:null,last_sender:null,last_timestamp:null});
  return chatRef.update({last_message:last.text||"Photo",last_sender:last.sender,last_timestamp:last.timestamp});
}
function timeAgoShort(iso){
  if(!iso)return "";
  const d=new Date(iso),now=new Date(),sec=(now-d)/1000;
  if(d.toDateString()===now.toDateString())return d.toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
  if(sec<172800)return "Yesterday";
  return d.toLocaleDateString([],{day:"numeric",month:"short"});
}

function idle(fn,timeout){ if(window.requestIdleCallback)requestIdleCallback(fn,{timeout:timeout||2500}); else setTimeout(fn,600); }
function stateHtml(title,text,btn){ return `<div class="state"><b>${esc(title)}</b>${esc(text||"")}${btn||""}</div>`; }
function retryBtn(){
  const why=(window.HIMData&&HIMData.lastError)?'<br><small style="opacity:.6;font-size:10.5px;word-break:break-all">'+esc(String(HIMData.lastError).slice(0,160))+'</small>':"";
  return why+'<br><button type="button" class="primary" onclick="try{HIMData.clear()}catch(e){}location.reload()">Try again</button>';
}
const SKELS={
  list:n=>'<div class="skel-list">'+'<div class="skel"></div>'.repeat(n||4)+'</div>',
  grid:n=>'<div class="skel-grid">'+'<div class="skel"></div>'.repeat(n||6)+'</div>',
  row:()=>'<div class="skel-row"><div class="skel"></div><div class="skel"></div></div>'
};

function favKey(){ return "him_fav_"+getUserId(); }
function getFavs(){ try{ return JSON.parse(localStorage.getItem(favKey())||"[]"); }catch(e){ return []; } }
function setFavs(a){ try{ localStorage.setItem(favKey(),JSON.stringify(a)); }catch(e){} }
function isFav(id){ return getFavs().indexOf(String(id))>-1; }
function toggleFav(id){
  id=String(id);const f=getFavs(),i=f.indexOf(id);
  if(i>-1)f.splice(i,1);else f.push(id);
  setFavs(f);
  try{ if(testDb)testDb.ref("favorites/"+getUserId()+"/"+id).set(i>-1?null:true).catch(()=>{}); }catch(e){}
  return i===-1;
}
function syncFavs(cb){
  try{
    if(!testDb)return;
    withTimeout(testDb.ref("favorites/"+getUserId()).once("value"),9000).then(s=>{
      const remote=Object.keys(s.val()||{}),local=getFavs(),all=Array.from(new Set(local.concat(remote)));
      if(all.length!==local.length){setFavs(all);if(cb)cb()}
      local.filter(x=>remote.indexOf(x)<0).forEach(x=>testDb.ref("favorites/"+getUserId()+"/"+x).set(true).catch(()=>{}));
    }).catch(()=>{});
  }catch(e){}
}
function loadApks(onUpdate){ return HIMData.apks(onUpdate).catch(function(err){console.warn("APKs unavailable:",err);return []}); }

function apkCard(x){
  const url=safeUrl(x.url),ic=safeUrl(x.icon)||APP_LOGO,fav=isFav(x.id);
  return `<article class="acard${x.pin?" pinned":""}" data-id="${esc(x.id)}"><div class="a-top"><div class="a-ic"><img src="${esc(ic)}" loading="lazy" decoding="async" alt="" onerror="this.onerror=null;this.src='${APP_LOGO}';this.classList.add('fb')"></div><div class="a-info"><h3>${esc(x.name)}</h3><div class="a-meta"><span class="a-chip">MOD</span>${x.size?`<span class="a-chip g">${esc(x.size)}</span>`:""}${x.pin?'<span class="a-chip y">★ Featured</span>':""}</div></div><button type="button" class="a-fav${fav?" on":""}" data-fav="${esc(x.id)}" aria-label="Favourite" aria-pressed="${fav}">${icon("heart",20)}</button></div>${x.about?`<p class="a-about">${esc(x.about)}</p>${String(x.about).length>110?'<button type="button" class="a-more">Read more</button>':""}`:""}${url?`<a class="a-dl" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon("download",18)} Download</a>`:'<span class="a-dl dis">Link not available</span>'}</article>`;
}
function bindApkList(list){
  list.addEventListener("click",e=>{
    const f=e.target.closest(".a-fav");
    if(f){
      const on=toggleFav(f.dataset.fav);f.classList.toggle("on",on);f.setAttribute("aria-pressed",on);haptic("ok");
      toast(on?"Added to Favourite APK ❤️":"Removed from favourites");
      list.dispatchEvent(new CustomEvent("favchange",{detail:{id:f.dataset.fav,on}}));return;
    }
    const m=e.target.closest(".a-more");
    if(m){const p=m.previousElementSibling;p.classList.toggle("open");m.textContent=p.classList.contains("open")?"Show less":"Read more"}
  });
}
document.addEventListener("click",e=>{
  const a=e.target.closest&&e.target.closest("a[target=_blank]");
  if(a&&a.href&&/^https?:/i.test(a.href)){e.preventDefault();openExternal(a.href)}
});


/* Fuller water-plop with layered ripples and splash waves — shared HIM APP tap sound. */
(function(){
 const key="him_sound_preferences_v1",defaults={enabled:true};
 let audio=null,last=0,master=null;
 function prefs(){try{return Object.assign({},defaults,JSON.parse(localStorage.getItem(key)||"{}"))}catch(e){return Object.assign({},defaults)}}
 function setup(AC){if(!audio){audio=new AC();master=audio.createDynamicsCompressor();master.threshold.value=-16;master.knee.value=18;master.ratio.value=4;master.attack.value=.004;master.release.value=.16;master.connect(audio.destination)}}
 function play(kind){
  if(Date.now()-last<65)return;last=Date.now();
  if(prefs().enabled===false||document.hidden)return;
  try{
   const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;
   setup(AC);if(audio.state==="suspended")audio.resume().catch(()=>{});
   const now=audio.currentTime,label=String(kind||"tap");let h=0;for(let i=0;i<label.length;i++)h=((h<<5)-h+label.charCodeAt(i))|0;
   const v=Math.abs(h)%6,base=390+v*22,duration=.34;
   const body=audio.createOscillator(),bodyGain=audio.createGain(),bodyFilter=audio.createBiquadFilter();
   body.type="sine";body.frequency.setValueAtTime(base*1.65,now);body.frequency.exponentialRampToValueAtTime(base*.42,now+.12);body.frequency.exponentialRampToValueAtTime(base*.2,now+duration);
   bodyFilter.type="lowpass";bodyFilter.frequency.setValueAtTime(1900,now);bodyFilter.frequency.exponentialRampToValueAtTime(430,now+duration);
   bodyGain.gain.setValueAtTime(.0001,now);bodyGain.gain.exponentialRampToValueAtTime(.48,now+.008);bodyGain.gain.exponentialRampToValueAtTime(.0001,now+duration);
   body.connect(bodyFilter);bodyFilter.connect(bodyGain);bodyGain.connect(master);
   [.075,.145,.225].forEach((delay,i)=>{const osc=audio.createOscillator(),g=audio.createGain(),f=audio.createBiquadFilter(),t=now+delay;osc.type="sine";osc.frequency.setValueAtTime(720-i*135+v*12,t);osc.frequency.exponentialRampToValueAtTime(260-i*28,t+.13);f.type="lowpass";f.frequency.value=1150-i*170;g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(.17-i*.025,t+.009);g.gain.exponentialRampToValueAtTime(.0001,t+.14);osc.connect(f);f.connect(g);g.connect(master);osc.start(t);osc.stop(t+.15)});
   const length=Math.floor(audio.sampleRate*.23),buffer=audio.createBuffer(1,length,audio.sampleRate),data=buffer.getChannelData(0);
   for(let i=0;i<length;i++){const x=i/length;data[i]=(Math.random()*2-1)*Math.pow(1-x,1.25)*(0.65+0.35*Math.sin(x*Math.PI*5))}
   const noise=audio.createBufferSource(),nf=audio.createBiquadFilter(),ng=audio.createGain();noise.buffer=buffer;nf.type="bandpass";nf.frequency.setValueAtTime(1450+v*95,now);nf.frequency.exponentialRampToValueAtTime(650,now+.22);nf.Q.value=.65;ng.gain.setValueAtTime(.0001,now);ng.gain.exponentialRampToValueAtTime(.2,now+.008);ng.gain.exponentialRampToValueAtTime(.0001,now+.23);noise.connect(nf);nf.connect(ng);ng.connect(master);
   body.start(now);body.stop(now+duration+.01);noise.start(now);noise.stop(now+.24);
  }catch(e){}
 }
 window.HIMSounds=window.HIMSounds||{play,prefs};
 document.addEventListener("click",function(e){const el=e.target&&e.target.closest?e.target.closest("button,a,[role=button],input[type=button],input[type=submit]"):null;if(!el||el.disabled||el.closest("[data-no-tap-sound]"))return;const kind=el.getAttribute("data-sound")||el.id||el.getAttribute("aria-label")||el.textContent.trim().slice(0,40)||"tap";play(kind)},{capture:true,passive:true});
 function bindAdminUiSoundToggle(){
  const toggle=document.getElementById("adminUiSoundEnabled"),status=document.getElementById("adminUiSoundStatus");
  if(!toggle)return;
  let saved=true;
  try{const value=JSON.parse(localStorage.getItem(key)||"{}");saved=value.enabled!==false}catch(e){}
  toggle.checked=saved;
  if(status)status.textContent=saved?"Admin UI sounds are ON.":"Admin UI sounds are OFF.";
  toggle.addEventListener("change",function(){
   const enabled=!!toggle.checked;
   try{const current=JSON.parse(localStorage.getItem(key)||"{}");localStorage.setItem(key,JSON.stringify(Object.assign({},current,{enabled})));
    if(status)status.textContent=enabled?"Admin UI sounds are ON.":"Admin UI sounds are OFF.";
   }catch(e){toggle.checked=!enabled;if(status)status.textContent="Could not save this setting in this browser."}
  });
 }
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",bindAdminUiSoundToggle,{once:true});else bindAdminUiSoundToggle();
})();
