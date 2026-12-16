"use strict";

const http = require("http");
const fs   = require("fs");
const path = require("path");
const auth = require("./auth");
const { replies } = require("./replies");

const MAX_LOGS = 200;
const userStates   = new Map();
const accountInfos = new Map();
const pendingCookies = new Map(); // server-side store: token -> {cookie, botName, createdAt}
setInterval(()=>{const cutoff=Date.now()-10*60*1000;for(const[k,v]of pendingCookies)if(v.createdAt<cutoff)pendingCookies.delete(k);},60000);

function getUserState(userId) {
    if (!userStates.has(userId)) {
        const s = {
            bots:[], developerID:"", loopEnabled:{}, autoRespondEnabled:{},
            mutedThreads:{}, totalRepliesSent:0, startedAt:new Date(),
            botName:"", loginInProgress:false, logs:[], alerts:[], msgTimestamps:[],
            get loggedIn()    { return this.bots.some(b=>b.loggedIn); },
            get reconnecting(){ return !this.loggedIn&&this.bots.some(b=>b.reconnecting); },
        };
        userStates.set(userId, s);
    }
    return userStates.get(userId);
}
const state = getUserState(auth.ADMIN_ID||"admin_001");

function addLog(userId,type,message){ const s=getUserState(userId);s.logs.unshift({time:new Date().toLocaleTimeString(),type,message});if(s.logs.length>MAX_LOGS)s.logs.pop(); }
function sysLog(type,message){ addLog(auth.ADMIN_ID||"admin_001",type,message); }
function addAlert(userId,type,message){ const s=getUserState(userId);s.alerts.unshift({time:new Date().toLocaleTimeString(),type,message});if(s.alerts.length>50)s.alerts.pop(); }
function trackMessage(userId){ const s=getUserState(userId);s.msgTimestamps.push(Date.now());const cutoff=Date.now()-24*3600*1000;while(s.msgTimestamps.length&&s.msgTimestamps[0]<cutoff)s.msgTimestamps.shift(); }
function setAccountInfoForUser(userId,data){ if(!accountInfos.has(userId))accountInfos.set(userId,{});Object.assign(accountInfos.get(userId),data); }
function getAccountInfo(userId){ return accountInfos.get(userId)||{}; }

let _cookieUpdateCb=null;    function setCookieUpdateHandler(cb){_cookieUpdateCb=cb;}
let _loopControlCb=null;     function setLoopControlHandler(cb){_loopControlCb=cb;}
let _botProfileGuardCb=null; function setBotProfileGuardHandler(cb){_botProfileGuardCb=cb;}
let _stopAllCb=null;      function setStopAllHandler(cb){_stopAllCb=cb;}

function uDir(userId){ return auth.getUserDataDir(userId); }
function uFile(userId,name){ return path.join(uDir(userId),name); }

function readCustomReplies(uid)    { try{return JSON.parse(fs.readFileSync(uFile(uid,"custom_replies.json"),"utf8"));}catch(_){return[];} }
function writeCustomReplies(uid,a) { auth.ensureUserDataDir(uid);fs.writeFileSync(uFile(uid,"custom_replies.json"),JSON.stringify(a,null,2),"utf8"); }
function readBotConfig(uid) {
    try{return JSON.parse(fs.readFileSync(uFile(uid,"bot_config.json"),"utf8"));}
    catch(_){return{loopReact:"😆",loopDelay:1,imageProbability:20,loopMode:"sequential",loopStartMsg:"",loopStopMsg:"",maxLoopCount:0,autoStopMinutes:0,ttsLang:"tl",reactOnlyMode:false,greetNewMembers:false,greetMsg:"Welcome!",antiSpamEnabled:false,antiSpamMaxMsg:5,antiSpamWindowSec:10,autoSeenEnabled:false,typingSimulate:false,silentMode:false,loopSilentMode:false,autoReactEnabled:false,autoReactEmoji:"😆",useBuiltinReplies:true};}
}
function writeBotConfig(uid,c)     { auth.ensureUserDataDir(uid);fs.writeFileSync(uFile(uid,"bot_config.json"),JSON.stringify(c,null,2),"utf8"); }
function readCustomCommands(uid)   { try{return JSON.parse(fs.readFileSync(uFile(uid,"custom_commands.json"),"utf8"));}catch(_){return[];} }
function writeCustomCommands(uid,a){ auth.ensureUserDataDir(uid);fs.writeFileSync(uFile(uid,"custom_commands.json"),JSON.stringify(a,null,2),"utf8"); }
function readWhitelist(uid)        { try{return JSON.parse(fs.readFileSync(uFile(uid,"whitelist.json"),"utf8"));}catch(_){return{enabled:false,uids:[]};} }
function writeWhitelist(uid,w)     { auth.ensureUserDataDir(uid);fs.writeFileSync(uFile(uid,"whitelist.json"),JSON.stringify(w,null,2),"utf8"); }
function readThreadConfig(uid)     { try{return JSON.parse(fs.readFileSync(uFile(uid,"thread_config.json"),"utf8"));}catch(_){return{};} }
function writeThreadConfig(uid,c)  { auth.ensureUserDataDir(uid);fs.writeFileSync(uFile(uid,"thread_config.json"),JSON.stringify(c,null,2),"utf8"); }
function getUploads(uid) {
    const dir=path.join(uDir(uid),"uploads");
    try{return fs.readdirSync(dir).filter(f=>/\.(jpg|jpeg|png|gif|webp)$/i.test(f)).sort();}catch(_){return[];}
}
function hasBannerUpload(uid){ return fs.existsSync(path.join(uDir(uid),"banner_upload.jpg")); }
function getFbstateFiles(uid){ try{return fs.readdirSync(uDir(uid)).filter(f=>/^fbstate.*\.json$/i.test(f)).sort();}catch(_){return["fbstate.json"];} }
function hasCookieForUser(uid){ const dir=uDir(uid);try{const files=fs.readdirSync(dir).filter(f=>/^fbstate.*\.json$/i.test(f));return files.some(f=>{try{const arr=JSON.parse(fs.readFileSync(path.join(dir,f),"utf8"));return Array.isArray(arr)&&arr.length>0;}catch(_){return false;}});}catch(_){return false;} }

function getUptime(userId){ const ms=Date.now()-getUserState(userId).startedAt.getTime();const s=Math.floor(ms/1000),m=Math.floor(s/60),h=Math.floor(m/60),d=Math.floor(h/24);if(d>0)return`${d}d ${h%24}h`;if(h>0)return`${h}h ${m%60}m`;if(m>0)return`${m}m ${s%60}s`;return`${s}s`; }
function getHourlyStats(userId){ const now=Date.now();const buckets=new Array(24).fill(0);for(const ts of (getUserState(userId).msgTimestamps||[])){const h=Math.floor((now-ts)/3600000);if(h<24)buckets[23-h]++;}return buckets; }
function esc(str){ return String(str).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

function getClientIP(req) {
    return (req.headers["x-forwarded-for"]||"").split(",")[0].trim() ||
           req.headers["x-real-ip"] ||
           req.socket?.remoteAddress ||
           "unknown";
}

function parseBody(req) {
    return new Promise(resolve=>{
        let raw="";
        req.on("data",c=>{raw+=c.toString();});
        req.on("end",()=>{
            const p={};
            raw.split("&").forEach(pair=>{
                const eqIdx=pair.indexOf("=");if(eqIdx===-1)return;
                try{const k=decodeURIComponent(pair.slice(0,eqIdx).replace(/\+/g," "));const v=decodeURIComponent(pair.slice(eqIdx+1).replace(/\+/g," "));p[k]=v;}catch(_){}
            });
            resolve(p);
        });
    });
}
function parseJsonBody(req) {
    return new Promise(resolve=>{
        let raw="";
        req.on("data",c=>{raw+=c.toString();});
        req.on("end",()=>{ try{resolve(JSON.parse(raw));}catch(_){resolve({});} });
    });
}
function getSessionFromReq(req){ const raw=req.headers.cookie||"";const match=raw.match(/(?:^|;\s*)dbl_sess=([^;]+)/);return match?auth.getSession(match[1]):null; }
function getTokenFromReq(req)  { const raw=req.headers.cookie||"";const match=raw.match(/(?:^|;\s*)dbl_sess=([^;]+)/);return match?match[1]:null; }

// ─── VOLT — head, chrome, motion ─────────────────────────────────────────────
const FB_PATH = "M12 2.04C6.5 2.04 2 6.53 2 12.06C2 17.06 5.66 21.21 10.44 21.96V14.96H7.9V12.06H10.44V9.85C10.44 7.34 11.93 5.96 14.22 5.96C15.31 5.96 16.45 6.15 16.45 6.15V8.62H15.19C13.95 8.62 13.56 9.39 13.56 10.18V12.06H16.34L15.89 14.96H13.56V21.96A10 10 0 0 0 22 12.06C22 6.53 17.5 2.04 12 2.04Z";
const FB_RING = "M12 2.04C6.5 2.04 2 6.53 2 12.06C2 17.06 5.66 21.21 10.44 21.96";
function fbMark(cls="", size=24){ return `<svg class="fbm ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="${FB_PATH}" fill="url(#silver)"/></svg>`; }
function avatarFor(uid){
    const acct = getAccountInfo(uid) || {};
    let u = {}; try { u = auth.getUser(uid) || {}; } catch(_) {}
    const fbUid = acct.uid || u.accountId || "";
    const pic = acct.profilePic || u.profilePic || (fbUid ? `https://graph.facebook.com/${encodeURIComponent(fbUid)}/picture?type=large` : "");
    const name = acct.name || u.botName || getUserState(uid).botName || "";
    return { pic, name, fbUid };
}
function avatarHtml(pic, name, cls="av"){
    const ini = esc(((name||"?").trim()[0]||"?").toUpperCase());
    return pic
      ? `<span class="${cls}"><img src="${esc(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"><b>${ini}</b></span>`
      : `<span class="${cls}"><b>${ini}</b></span>`;
}

const NOIR_HEAD = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Unbounded:wght@400;600;800;900&family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap" rel="stylesheet">
<script>(function(){var d=document.documentElement,t=null;try{t=localStorage.getItem('v-theme');}catch(e){}if(t!=='dark'&&t!=='light')t='dark';d.setAttribute('data-theme',t);try{var rm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;if(sessionStorage.getItem('v-intro')||rm)d.classList.add('intro-seen');var r=sessionStorage.getItem('v-route');if(r){d.classList.add('shut');d.setAttribute('data-fx',sessionStorage.getItem('v-fx')||'0');}}catch(e){d.classList.add('intro-seen');}})();</script>`;

const NOIR_CHROME = `<svg class="svg-defs" aria-hidden="true" focusable="false"><defs>
  <linearGradient id="silver" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#5d6270"/><stop offset=".3" stop-color="#f4f6fb"/><stop offset=".5" stop-color="#9ba1b0"/><stop offset=".72" stop-color="#ffffff"/><stop offset="1" stop-color="#4b4f5c"/>
    <animateTransform attributeName="gradientTransform" type="translate" values="-.6 -.6; .6 .6; -.6 -.6" dur="5s" repeatCount="indefinite"/>
  </linearGradient>
</defs></svg>
<div class="aurora" aria-hidden="true"><i></i><i></i><i></i></div>
<div class="floor" aria-hidden="true"></div>
<canvas id="bg" aria-hidden="true"></canvas>
<div class="grain" aria-hidden="true"></div>
<div id="loader" aria-hidden="true">
  <div class="ld-half ld-top"></div><div class="ld-half ld-bot"></div>
  <div class="ld-in">
    <svg class="ld-logo" viewBox="0 0 24 24"><path class="ld-s" pathLength="1" d="${FB_PATH}"/><path class="ld-f" d="${FB_PATH}" fill="url(#silver)"/></svg>
    <div class="ld-word" data-t="DUMMYL">DUMMYL</div>
    <div class="ld-count"><span id="ldNum">00</span><i><b id="ldBar"></b></i></div>
  </div>
</div>
<div id="shutter" aria-hidden="true">${Array.from({length:8},(_,i)=>`<i class="sl" style="--i:${i}"></i>`).join("")}<div class="flash"></div><div class="sh-name" id="shName" data-t=""></div></div>
<div class="cursor" id="cursor" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="${FB_PATH}" fill="url(#silver)"/></svg></div>
<div class="cring" id="cring" aria-hidden="true"></div>`;

const NOIR_TOGGLE = `<button class="theme-t" id="themeT" type="button" aria-label="Switch theme"><svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.2M12 19.8V22M2 12h2.2M19.8 12H22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/></svg><svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z"/></svg></button>`;

const COSMOS_JS = `
(function(){
  var D=document,H=D.documentElement,B=D.body;
  var reduce=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  function ss(k,v){try{if(v===undefined)return sessionStorage.getItem(k);if(v===null)sessionStorage.removeItem(k);else sessionStorage.setItem(k,v);}catch(e){return null;}}
  var FB='${FB_PATH}';

  /* theme */
  var tt=D.getElementById('themeT');
  if(tt)tt.addEventListener('click',function(){var n=H.getAttribute('data-theme')==='dark'?'light':'dark';H.classList.add('theme-flip');setTimeout(function(){H.setAttribute('data-theme',n);try{localStorage.setItem('v-theme',n);}catch(e){}readColors();},180);setTimeout(function(){H.classList.remove('theme-flip');},620);});

  /* loader — once per session */
  var loader=D.getElementById('loader');
  function enter(){B.classList.add('ready');}
  if(loader&&!H.classList.contains('intro-seen')){
    B.classList.add('locked');
    var num=D.getElementById('ldNum'),bar=D.getElementById('ldBar'),t0=Date.now(),dur=2200;
    (function cnt(){var k=Math.min(1,(Date.now()-t0)/dur),e=1-Math.pow(1-k,3),v=Math.round(e*100);if(num)num.textContent=(v<10?'0':'')+v;if(bar)bar.style.transform='scaleX('+e+')';if(k<1)requestAnimationFrame(cnt);})();
    setTimeout(function(){loader.classList.add('out');setTimeout(enter,200);setTimeout(function(){loader.style.display='none';H.classList.add('intro-seen');B.classList.remove('locked');ss('v-intro','1');},1100);},dur+250);
  }else{enter();}

  /* page transitions — random cut every time */
  var sh=D.getElementById('shutter'),shName=D.getElementById('shName');
  var pending=ss('v-route');
  if(sh&&pending&&H.classList.contains('shut')){
    shName.textContent=pending;shName.setAttribute('data-t',pending);ss('v-route',null);
    requestAnimationFrame(function(){setTimeout(function(){sh.classList.add('opening');H.classList.remove('shut');setTimeout(function(){sh.classList.remove('opening');},1100);},180);});
  }else{H.classList.remove('shut');}
  var going=false;
  function go(url,name,form,submitter){
    if(going)return;going=true;
    var fx=String(Math.floor(Math.random()*4));
    if(reduce||!sh){if(form){form._fx=1;form.requestSubmit?form.requestSubmit(submitter||undefined):form.submit();}else location.href=url;return;}
    H.setAttribute('data-fx',fx);ss('v-fx',fx);
    name=(name||'').replace(/\\s+/g,' ').trim().slice(0,22);
    shName.textContent=name;shName.setAttribute('data-t',name);sh.classList.add('close');ss('v-route',name||' ');
    setTimeout(function(){if(form){form._fx=1;if(form.requestSubmit)form.requestSubmit(submitter||undefined);else form.submit();}else location.href=url;},620);
  }
  window.vGo=go;
  D.addEventListener('click',function(e){
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var a=e.target.closest('[data-route]');
    if(a&&a.getAttribute('href')){e.preventDefault();go(a.getAttribute('href'),a.getAttribute('data-route'));return;}
    var it=e.target.closest('.itab');
    if(it){var m=(it.getAttribute('onclick')||'').match(/location='([^']+)'/);if(m){e.preventDefault();e.stopPropagation();go(m[1],(it.textContent||'').trim());}}
  },true);
  D.addEventListener('submit',function(e){
    var f=e.target;if(e.defaultPrevented||f._fx||f.hasAttribute('data-nofx'))return;
    if((f.getAttribute('method')||'').toUpperCase()!=='POST')return;
    e.preventDefault();var s=e.submitter;go(null,(s&&s.textContent)||'Saving',f,s);
  });
  window.addEventListener('pageshow',function(ev){if(ev.persisted){going=false;sh&&sh.classList.remove('close');}});

  /* reveal — each block enters a different way */
  var FX=['up','left','right','zoom','flip','clip','tilt'];
  var rv=D.querySelectorAll('.mc > .box,.mc > details,.mc .sg > .sc,.mc .hero,.adm-banner,.mail-card,.mc > div > .box,.mc > div > details,.rv-auto,.ck-card,.entry-hero > *,.tm-grid > *,.dock .nl');
  for(var r=0;r<rv.length;r++){var el=rv[r];if(el.classList.contains('rv'))continue;el.classList.add('rv');el.setAttribute('data-in',FX[Math.floor(Math.random()*FX.length)]);var sib=el.parentNode?Array.prototype.indexOf.call(el.parentNode.children,el):0;el.style.setProperty('--i',Math.min(sib,8));}
  var all=D.querySelectorAll('.rv');
  function arm(){
    if('IntersectionObserver' in window&&!reduce){
      var io=new IntersectionObserver(function(es){es.forEach(function(en){if(en.isIntersecting){en.target.classList.add('in');io.unobserve(en.target);}});},{threshold:.08});
      for(var a=0;a<all.length;a++)io.observe(all[a]);
    }else{for(var b=0;b<all.length;b++)all[b].classList.add('in');}
  }
  if(B.classList.contains('ready'))arm();else{var w=setInterval(function(){if(B.classList.contains('ready')){clearInterval(w);arm();}},60);}

  /* title split for the kinetic headline */
  var tl=D.querySelectorAll('[data-split]');
  for(var q=0;q<tl.length;q++){var s=tl[q].textContent;tl[q].innerHTML='';for(var c=0;c<s.length;c++){var sp=D.createElement('span');sp.className='ch';sp.style.setProperty('--c',c);sp.textContent=s[c]===' '?'\\u00a0':s[c];tl[q].appendChild(sp);}}

  /* spotlight + magnetic + tilt */
  var MAG='.btn,.btn-a,.conn-btn,.theme-t,.join,.upload-btn-label,.tm-gen-btn';
  var GLASS='.box,.sc,.hero,.adm-banner,.mail-card,.ck-card,.itabs-outer,.dock,.topbar';
  var mx=-200,my=-200,pe=null,raf=0,magEl=null,tiltEl=null;
  function frame(){
    raf=0;var e=pe;if(!e)return;var tg=e.target&&e.target.closest?e.target:null;if(!tg)return;
    var g=tg.closest(GLASS);if(g){var r=g.getBoundingClientRect();g.style.setProperty('--mx',(e.clientX-r.left)+'px');g.style.setProperty('--my',(e.clientY-r.top)+'px');}
    if(reduce)return;
    var m=tg.closest(MAG);if(magEl&&magEl!==m){magEl.style.transform='';magEl=null;}
    if(m){var q=m.getBoundingClientRect(),dx=e.clientX-(q.left+q.width/2),dy=e.clientY-(q.top+q.height/2);m.style.transform='translate('+(dx*.22)+'px,'+(dy*.32)+'px)';magEl=m;}
    var t=tg.closest('.sc');if(tiltEl&&tiltEl!==t){tiltEl.style.transform='';tiltEl=null;}
    if(t){var k=t.getBoundingClientRect(),x=(e.clientX-k.left)/k.width-.5,y=(e.clientY-k.top)/k.height-.5;t.style.transform='perspective(700px) rotateY('+(x*14)+'deg) rotateX('+(-y*14)+'deg) translateZ(6px)';tiltEl=t;}
  }
  D.addEventListener('pointermove',function(e){pe=e;mx=e.clientX;my=e.clientY;if(!raf)raf=requestAnimationFrame(frame);moveCursor(e);},{passive:true});
  D.addEventListener('pointerleave',function(){if(magEl){magEl.style.transform='';magEl=null;}if(tiltEl){tiltEl.style.transform='';tiltEl=null;}});

  /* click impact — ring, shards, punch */
  D.addEventListener('pointerdown',function(e){
    var b=e.target.closest&&e.target.closest('button,.btn,.btn-a,.itab,.nl,.upload-btn-label,.tr-row,.key-cell');
    if(!b||reduce)return;
    b.classList.remove('punch');void b.offsetWidth;b.classList.add('punch');
    var r=D.createElement('i');r.className='boom';r.style.left=e.clientX+'px';r.style.top=e.clientY+'px';B.appendChild(r);setTimeout(function(){r.remove();},700);
    for(var i=0;i<7;i++){var p=D.createElement('i');p.className='shard';var ang=Math.random()*6.283,dist=26+Math.random()*40;p.style.left=e.clientX+'px';p.style.top=e.clientY+'px';p.style.setProperty('--dx',Math.cos(ang)*dist+'px');p.style.setProperty('--dy',Math.sin(ang)*dist+'px');p.style.setProperty('--r',(Math.random()*360)+'deg');B.appendChild(p);(function(n){setTimeout(function(){n.remove();},650);})(p);}
  });

  /* cursor — silver FB mark with lagging ring */
  var cur=D.getElementById('cursor'),ring=D.getElementById('cring'),fine=window.matchMedia&&matchMedia('(pointer:fine)').matches,rx=-200,ry=-200,lastSpark=0;
  var HOT='a,button,input,textarea,select,label,[onclick],summary,.itab,.key-cell';
  if(fine&&cur)B.classList.add('fine');
  function moveCursor(e){
    if(!fine||!cur)return;
    cur.style.transform='translate3d('+e.clientX+'px,'+e.clientY+'px,0)';
    var hot=e.target&&e.target.closest?e.target.closest(HOT):null;B.classList.toggle('c-hot',!!hot);
    var now=Date.now();if(!reduce&&now-lastSpark>90){lastSpark=now;spark(e.clientX,e.clientY);}
  }
  (function follow(){rx+=(mx-rx)*.16;ry+=(my-ry)*.16;if(ring)ring.style.transform='translate3d('+rx+'px,'+ry+'px,0)';requestAnimationFrame(follow);})();
  function spark(x,y){
    var p=D.createElement('div');p.className='c-spark';
    p.innerHTML='<svg viewBox="0 0 24 24" width="9" height="9"><path d="'+FB+'" fill="url(#silver)"/></svg>';
    p.style.transform='translate3d('+x+'px,'+y+'px,0) scale(1)';B.appendChild(p);
    requestAnimationFrame(function(){requestAnimationFrame(function(){p.style.transform='translate3d('+(x+(Math.random()-.5)*40)+'px,'+(y+10+Math.random()*30)+'px,0) scale(.1) rotate('+(Math.random()*180)+'deg)';p.style.opacity='0';});});
    setTimeout(function(){p.remove();},700);
  }

  /* clock */
  var clk=D.getElementById('vClock');if(clk){(function tk(){var d=new Date();clk.textContent=d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});setTimeout(tk,1000);})();}

  /* constellation canvas */
  var cv=D.getElementById('bg');if(!cv||!cv.getContext)return;
  var cx=cv.getContext('2d'),W=0,Hh=0,dpr=1,parts=[],c1='190,200,220',c2='79,124,255';
  function readColors(){var cs=getComputedStyle(H);c1=(cs.getPropertyValue('--spark')||c1).trim();c2=(cs.getPropertyValue('--spark-acc')||c2).trim();}
  window.readColors=readColors;
  function size(){dpr=Math.min(2,window.devicePixelRatio||1);W=innerWidth;Hh=innerHeight;cv.width=Math.floor(W*dpr);cv.height=Math.floor(Hh*dpr);cv.style.width=W+'px';cv.style.height=Hh+'px';cx.setTransform(dpr,0,0,dpr,0,0);var n=Math.min(80,Math.max(28,Math.floor(W*Hh/22000)));while(parts.length<n)parts.push(mk());if(parts.length>n)parts.length=n;}
  function mk(){return{x:Math.random()*W,y:Math.random()*Hh,vx:(Math.random()-.5)*.25,vy:(Math.random()-.5)*.25,r:.6+Math.random()*1.6,a:Math.random()<.2};}
  function tick(){
    cx.clearRect(0,0,W,Hh);
    for(var i=0;i<parts.length;i++){var p=parts[i];if(!reduce){p.x+=p.vx;p.y+=p.vy;if(p.x<0||p.x>W)p.vx*=-1;if(p.y<0||p.y>Hh)p.vy*=-1;}
      var dx=p.x-mx,dy=p.y-my,dd=dx*dx+dy*dy;if(dd<22000&&!reduce){p.x+=dx*.004;p.y+=dy*.004;}
      cx.fillStyle='rgba('+(p.a?c2:c1)+','+(p.a?.9:.55)+')';cx.beginPath();cx.arc(p.x,p.y,p.r,0,6.283);cx.fill();
      for(var j=i+1;j<parts.length;j++){var o=parts[j],ex=p.x-o.x,ey=p.y-o.y,e2=ex*ex+ey*ey;if(e2<13000){cx.strokeStyle='rgba('+c1+','+(.16*(1-e2/13000))+')';cx.lineWidth=.6;cx.beginPath();cx.moveTo(p.x,p.y);cx.lineTo(o.x,o.y);cx.stroke();}}
      if(dd<26000){cx.strokeStyle='rgba('+c2+','+(.35*(1-dd/26000))+')';cx.lineWidth=.8;cx.beginPath();cx.moveTo(p.x,p.y);cx.lineTo(mx,my);cx.stroke();}
    }
    requestAnimationFrame(tick);
  }
  readColors();size();window.addEventListener('resize',size);requestAnimationFrame(tick);
})();
`;

// ─── CSS — VOLT OBSIDIAN DARKROOM ─────────────────────────────────────────────
const CSS = `
:root{
  --bg:#07090e; --bg2:#0d111a; --fg:#f0f3f9; --dim:#7e8799; --mute:#4b5363;
  --panel:rgba(13,17,26,.72); --panel-hi:rgba(255,255,255,.05);
  --edge:rgba(255,255,255,.08); --edge-hi:rgba(255,255,255,.18);
  --acc:#4f7cff; --acc-glow:rgba(79,124,255,.35); --acc-soft:rgba(79,124,255,.12);
  --cyan:#00e5ff; --cyan-soft:rgba(0,229,255,.12);
  --silver:#e4e8f2; --silver-dk:#474c58;
  --ok:#10e598; --ok-soft:rgba(16,229,152,.12);
  --warn:#f5a623; --warn-soft:rgba(245,166,35,.12);
  --err:#ff4d6d; --err-soft:rgba(255,77,109,.14);
  --f-head:'Unbounded',system-ui,sans-serif;
  --f-body:'Space Grotesk',system-ui,sans-serif;
  --f-mono:'JetBrains Mono','Courier New',monospace;
  --spark:190,200,220; --spark-acc:79,124,255;
  --shadow:0 30px 80px -20px rgba(0,0,0,.85),0 0 0 1px var(--edge);
  --glow:0 0 40px -10px var(--acc-glow);
  --ease:cubic-bezier(.16,1,.3,1); --ease-bounce:cubic-bezier(.34,1.56,.64,1);
  color-scheme:dark;
  /* compat aliases */
  --red:var(--acc); --red2:var(--cyan); --red3:var(--fg); --red-dim:var(--acc);
  --gold:var(--warn); --gold2:var(--warn); --gold-soft:var(--warn-soft); --gold-edge:rgba(245,166,35,.4);
  --white:var(--fg); --off:var(--fg); --gray:var(--dim); --gray2:var(--mute);
  --border:var(--edge); --border2:var(--edge-hi); --card:var(--panel); --card2:var(--panel-hi);
  --g1:rgba(255,255,255,.03); --g2:rgba(255,255,255,.07); --outline:var(--edge-hi);
  --pri:#fff; --onpri:#07090e;
}
[data-theme="light"]{
  --bg:#f4f6fb; --bg2:#ffffff; --fg:#0d111a; --dim:#5d6577; --mute:#8e96a8;
  --panel:rgba(255,255,255,.82); --panel-hi:rgba(255,255,255,.95);
  --edge:rgba(13,17,26,.08); --edge-hi:rgba(13,17,26,.18);
  --acc:#2a5eff; --acc-glow:rgba(42,94,255,.3); --acc-soft:rgba(42,94,255,.1);
  --cyan:#009bb3; --cyan-soft:rgba(0,155,179,.1);
  --silver:#313642; --silver-dk:#8e96a8;
  --shadow:0 24px 60px -18px rgba(13,17,26,.12),0 0 0 1px var(--edge);
  --spark:60,70,90; --spark-acc:42,94,255;
  --pri:#0d111a; --onpri:#ffffff;
  color-scheme:light;
}

*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;}
html,body{background:var(--bg);color:var(--fg);font-family:var(--f-body);font-size:14px;line-height:1.6;min-height:100vh;-webkit-font-smoothing:antialiased;overflow-x:hidden;}
html{scroll-behavior:smooth;}
body.locked{overflow:hidden;}
b,strong{font-weight:700;}
a{color:inherit;text-decoration:none;}
button,input,textarea,select{font-family:inherit;color:inherit;}
::selection{background:var(--acc);color:#fff;}
::-webkit-scrollbar{width:6px;height:6px;}
::-webkit-scrollbar-thumb{background:var(--mute);border-radius:99px;}

/* ── AMBIENT ── */
.aurora{position:fixed;inset:0;pointer-events:none;z-index:-2;overflow:hidden;}
.aurora i{position:absolute;border-radius:50%;filter:blur(90px);opacity:.32;animation:floatA 18s ease-in-out infinite alternate;}
.aurora i:nth-child(1){width:55vw;height:45vw;background:radial-gradient(circle,var(--acc),transparent 70%);top:-10vw;left:-10vw;}
.aurora i:nth-child(2){width:45vw;height:45vw;background:radial-gradient(circle,var(--cyan),transparent 70%);bottom:-10vw;right:-10vw;animation-duration:24s;animation-delay:-6s;}
.aurora i:nth-child(3){width:35vw;height:35vw;background:radial-gradient(circle,#9b51e0,transparent 70%);top:40%;left:35%;animation-duration:20s;animation-delay:-12s;opacity:.18;}
@keyframes floatA{0%{transform:translate(0,0) scale(1);}100%{transform:translate(6vw,4vw) scale(1.18);}}
.floor{position:fixed;inset:0;pointer-events:none;z-index:-2;background:linear-gradient(180deg,transparent 65%,var(--bg) 100%),radial-gradient(circle at 50% -20%,var(--acc-soft),transparent 60%),linear-gradient(var(--edge) 1px,transparent 1px) 0 0/48px 48px,linear-gradient(90deg,var(--edge) 1px,transparent 1px) 0 0/48px 48px;opacity:.55;-webkit-mask-image:radial-gradient(ellipse at 50% 30%,#000 20%,transparent 80%);mask-image:radial-gradient(ellipse at 50% 30%,#000 20%,transparent 80%);}
#bg{position:fixed;inset:0;pointer-events:none;z-index:-1;width:100%;height:100%;}
.grain{position:fixed;inset:0;pointer-events:none;z-index:998;background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.025'/%3E%3C/svg%3E");opacity:.7;}
.svg-defs{position:absolute;width:0;height:0;}

/* ── REVEALS — MULTI-VECTOR ── */
.rv{opacity:0;will-change:transform,opacity,filter;}
.rv[data-in="up"]{transform:translateY(36px) scale(.98);filter:blur(6px);}
.rv[data-in="left"]{transform:translateX(-42px) skewX(-2deg);filter:blur(6px);}
.rv[data-in="right"]{transform:translateX(42px) skewX(2deg);filter:blur(6px);}
.rv[data-in="zoom"]{transform:scale(.92);filter:blur(8px);}
.rv[data-in="flip"]{transform:perspective(800px) rotateX(24deg) translateY(28px);filter:blur(6px);}
.rv[data-in="clip"]{clip-path:inset(0 100% 0 0);transform:none;}
.rv[data-in="tilt"]{transform:perspective(800px) rotateY(-18deg) translateX(30px);filter:blur(6px);}
.rv.in{opacity:1;transform:none;filter:none;clip-path:inset(0 0 0 0);transition:transform .85s var(--ease),opacity .75s var(--ease),filter .75s var(--ease),clip-path .85s var(--ease);transition-delay:calc(var(--i,0) * 55ms);}

/* ── TOP BAR & DOCK ── */
.topbar{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:300;width:min(1240px,calc(100% - 32px));height:58px;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:0 14px 0 20px;border-radius:18px;background:var(--panel);border:1px solid var(--edge);backdrop-filter:blur(22px);box-shadow:var(--shadow);}
.tb-brand{display:flex;align-items:center;gap:12px;}
.tb-brand .fbm{width:26px;height:26px;}
.tb-title{font-family:var(--f-head);font-weight:900;font-size:15px;letter-spacing:-.02em;}
.tb-title b{color:var(--cyan);}
.tb-live{display:inline-flex;align-items:center;gap:6px;font-family:var(--f-mono);font-size:11px;padding:3px 9px;border-radius:99px;background:var(--ok-soft);color:var(--ok);border:1px solid rgba(16,229,152,.28);font-weight:600;}
.tb-live::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor;animation:pulseB 1.6s ease infinite;}
@keyframes pulseB{0%,100%{opacity:1;transform:scale(1);}50%{opacity:.4;transform:scale(.75);}}
.tb-right{display:flex;align-items:center;gap:8px;}
.clock{font-family:var(--f-mono);font-size:12px;color:var(--dim);padding:0 8px;}
@media(max-width:720px){.clock{display:none;}}

/* FLOATING DOCK */
.dock{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:310;display:flex;align-items:center;gap:4px;padding:6px;border-radius:22px;background:var(--panel);border:1px solid var(--edge-hi);backdrop-filter:blur(24px);box-shadow:0 24px 60px -10px rgba(0,0,0,.7),var(--glow);}
.nl{position:relative;display:inline-flex;align-items:center;gap:8px;padding:9px 15px;border-radius:16px;font-family:var(--f-head);font-weight:600;font-size:11px;letter-spacing:.02em;color:var(--dim);transition:all .22s var(--ease);white-space:nowrap;}
.nl svg{width:15px;height:15px;transition:transform .22s var(--ease);}
.nl:hover{color:var(--fg);background:rgba(255,255,255,.05);transform:translateY(-2px);}
.nl:hover svg{transform:scale(1.18);}
.nl.act{color:#fff;background:linear-gradient(135deg,var(--acc),#2a5eff);box-shadow:0 8px 24px -4px var(--acc-glow);}
.nl.act svg{color:#fff;}
.dock-badge{font-family:var(--f-mono);font-size:9px;padding:2px 5px;border-radius:99px;background:rgba(255,255,255,.2);color:#fff;margin-left:2px;}
@media(max-width:820px){
  .dock{bottom:12px;width:calc(100% - 24px);justify-content:space-around;padding:6px 4px;border-radius:18px;}
  .nl span:not(.dock-badge){display:none;}
  .nl{padding:10px 14px;}
  .nl svg{width:18px;height:18px;}
}

/* ── AVATARS ── */
.av{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:12px;background:linear-gradient(135deg,var(--edge-hi),var(--edge));border:1px solid var(--edge-hi);position:relative;overflow:hidden;flex-shrink:0;}
.av img{width:100%;height:100%;object-fit:cover;position:absolute;inset:0;}
.av b{font-family:var(--f-head);font-weight:800;font-size:13px;color:var(--fg);}
.av-lg{width:64px;height:64px;border-radius:18px;}
.av-lg b{font-size:20px;}
.av-sm{width:28px;height:28px;border-radius:8px;}
.av-sm b{font-size:11px;}
.user-avatar-badge{display:flex;align-items:center;gap:12px;}
.user-avatar-img{width:38px;height:38px;border-radius:10px;object-fit:cover;border:1px solid var(--edge-hi);}
.user-avatar-fallback{width:38px;height:38px;border-radius:10px;display:flex;align-items:center;justify-content:center;background:var(--edge);font-family:var(--f-head);font-weight:800;font-size:13px;}

/* ── MAIN LAYOUT ── */
.mc{max-width:1240px;margin:0 auto;padding:104px 20px 110px;position:relative;}
.phead{margin-bottom:28px;display:flex;align-items:flex-end;justify-content:space-between;gap:20px;flex-wrap:wrap;}
.kicker{font-family:var(--f-mono);font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--cyan);display:flex;align-items:center;gap:8px;margin-bottom:6px;}
.kicker::before{content:'//';color:var(--mute);}
.ptitle{font-family:var(--f-head);font-size:clamp(28px,4.4vw,44px);font-weight:900;letter-spacing:-.03em;line-height:1.08;color:var(--fg);}
.ptitle b{background:linear-gradient(135deg,#fff 20%,var(--cyan) 80%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;}

/* ── CARDS & GLASS ── */
.box,.sc,.hero,.adm-banner,.mail-card,.ck-card{
  background:var(--panel);border:1px solid var(--edge);border-radius:20px;
  position:relative;overflow:hidden;box-shadow:var(--shadow);backdrop-filter:blur(20px);
  transition:border-color .28s var(--ease),transform .28s var(--ease),box-shadow .28s var(--ease);
}
.box:hover,.sc:hover{border-color:var(--edge-hi);}
.box::before,.sc::before,.hero::before,.adm-banner::before,.ck-card::before{
  content:'';position:absolute;inset:0;pointer-events:none;
  background:radial-gradient(400px circle at var(--mx,50%) var(--my,-100%),rgba(255,255,255,.07),transparent 70%);
  opacity:0;transition:opacity .4s ease;
}
.box:hover::before,.sc:hover::before,.hero:hover::before,.ck-card:hover::before{opacity:1;}
.bh{padding:16px 22px;display:flex;align-items:center;gap:12px;border-bottom:1px solid var(--edge);}
.bh svg{width:16px;height:16px;color:var(--cyan);}
.bt{font-family:var(--f-head);font-weight:700;font-size:13px;letter-spacing:.02em;flex:1;}
.bm{font-family:var(--f-mono);font-size:11px;color:var(--dim);}
.shd{font-family:var(--f-mono);font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim);margin:24px 0 10px;display:flex;align-items:center;gap:8px;}
.shd::after{content:'';flex:1;height:1px;background:var(--edge);}

/* HERO */
.hero{padding:26px 28px;margin-bottom:20px;border:1px solid var(--edge-hi);background:linear-gradient(135deg,rgba(79,124,255,.08),transparent 60%),var(--panel);}
.hero-in{display:flex;align-items:center;justify-content:space-between;gap:20px;flex-wrap:wrap;}
.hero-l{display:flex;align-items:center;gap:18px;}
.hero-ic{width:64px;height:64px;border-radius:18px;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,var(--acc-soft),transparent);border:1px solid var(--edge-hi);color:var(--cyan);flex-shrink:0;}
.hero-ic svg{width:28px;height:28px;}
.hero-title{font-family:var(--f-head);font-size:22px;font-weight:900;letter-spacing:-.02em;display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
.hero-ver{font-family:var(--f-mono);font-size:10px;padding:3px 8px;border-radius:99px;background:var(--cyan-soft);color:var(--cyan);border:1px solid rgba(0,229,255,.3);}
.hero-desc{color:var(--dim);font-size:13px;margin-top:4px;}
.hero-pills{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;}
.pill{display:inline-flex;align-items:center;gap:6px;font-family:var(--f-mono);font-size:11px;padding:4px 10px;border-radius:99px;background:rgba(255,255,255,.03);border:1px solid var(--edge);color:var(--dim);}
.pill i{width:6px;height:6px;border-radius:50%;background:var(--mute);}
.p-on{color:var(--ok);border-color:rgba(16,229,152,.3);background:var(--ok-soft);}
.p-on i{background:var(--ok);box-shadow:0 0 6px var(--ok);}
.p-warn{color:var(--warn);border-color:rgba(245,166,35,.3);background:var(--warn-soft);}
.p-warn i{background:var(--warn);}
.p-off{color:var(--dim);}

/* STAT GRID */
.sg{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-bottom:20px;}
@media(max-width:880px){.sg{grid-template-columns:1fr 1fr;}}
.sc{padding:20px;cursor:default;}
.sc-glow{position:absolute;top:0;right:0;width:120px;height:120px;border-radius:50%;filter:blur(45px);opacity:.2;pointer-events:none;}
.gc-r{background:var(--acc);} .gc-w{background:var(--cyan);} .gc-g{background:var(--ok);} .gc-o{background:var(--warn);}
.sc-ico{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.04);border:1px solid var(--edge);color:var(--cyan);margin-bottom:14px;}
.sc-val{font-family:var(--f-head);font-weight:900;font-size:32px;letter-spacing:-.03em;line-height:1;color:var(--fg);}
.sc-lbl{font-family:var(--f-mono);font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--dim);margin-top:8px;}

/* ── BUTTONS & EDITS ── */
.btn,.btn-a,.conn-btn{
  position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;
  padding:11px 20px;border-radius:14px;font-family:var(--f-head);font-weight:700;font-size:12px;letter-spacing:.02em;
  background:linear-gradient(135deg,#ffffff 0%,#d8deea 100%);color:#07090e;border:1px solid rgba(255,255,255,.2);
  cursor:pointer;user-select:none;white-space:nowrap;overflow:hidden;
  transition:all .2s var(--ease);box-shadow:0 4px 18px rgba(0,0,0,.25);
}
.btn svg,.btn-a svg{width:15px;height:15px;}
.btn::before,.btn-a::before,.conn-btn::before{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,.4),transparent);transform:translateX(-120%);transition:transform .5s ease;}
.btn:hover::before,.btn-a:hover::before{transform:translateX(120%);}
.btn:hover,.btn-a:hover,.conn-btn:hover{transform:translateY(-2px) scale(1.02);box-shadow:0 12px 28px -6px rgba(0,0,0,.45),0 0 24px -4px var(--acc-glow);}
.btn:active,.btn-a:active,.punch{animation:punch .28s var(--ease-bounce);}
@keyframes punch{0%{transform:scale(1);}40%{transform:scale(.92);}100%{transform:scale(1);}}
.btn-r{background:linear-gradient(135deg,var(--acc),#2a5eff);color:#fff;border-color:rgba(255,255,255,.25);box-shadow:0 8px 24px -4px var(--acc-glow);}
.btn-o,.btn.ghost{background:rgba(255,255,255,.03);border:1px solid var(--edge-hi);color:var(--fg);box-shadow:none;}
.btn-o:hover,.btn.ghost:hover{border-color:var(--cyan);color:var(--cyan);background:var(--cyan-soft);}
.btn-danger{background:var(--err-soft);border:1px solid rgba(255,77,109,.35);color:var(--err);box-shadow:none;}
.btn-danger:hover{background:var(--err);color:#fff;box-shadow:0 8px 24px -4px rgba(255,77,109,.5);}
.btn-sm{padding:8px 14px;font-size:11px;border-radius:10px;}
.btn-xs{padding:5px 10px;font-size:10.5px;border-radius:8px;}
.btn-hero{padding:14px 28px;font-size:13px;}
.btn:disabled,.conn-btn:disabled{opacity:.4;cursor:not-allowed;transform:none;}
.btn-rm{width:28px;height:28px;border-radius:8px;background:rgba(255,255,255,.04);border:1px solid var(--edge);color:var(--dim);display:grid;place-items:center;cursor:pointer;transition:all .2s;}
.btn-rm:hover{color:var(--err);border-color:var(--err);background:var(--err-soft);}

/* CLICK IMPACT */
.boom{position:fixed;width:24px;height:24px;border-radius:50%;pointer-events:none;z-index:9997;transform:translate(-50%,-50%);border:2px solid var(--cyan);box-shadow:0 0 16px var(--cyan);animation:boomR .6s var(--ease) forwards;}
@keyframes boomR{0%{transform:translate(-50%,-50%) scale(.3);opacity:1;}100%{transform:translate(-50%,-50%) scale(2.8);opacity:0;}}
.shard{position:fixed;width:3px;height:3px;background:var(--cyan);border-radius:1px;pointer-events:none;z-index:9997;animation:shd .6s var(--ease) forwards;}
@keyframes shd{0%{transform:translate(0,0) rotate(0deg);opacity:1;}100%{transform:translate(var(--dx),var(--dy)) rotate(var(--r));opacity:0;}}

/* INNER TABS */
.itabs-outer{display:inline-flex;gap:4px;padding:5px;background:var(--panel);border:1px solid var(--edge);border-radius:14px;margin-bottom:22px;flex-wrap:wrap;}
.itab{display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:10px;font-family:var(--f-head);font-weight:600;font-size:11px;color:var(--dim);cursor:pointer;transition:all .2s var(--ease);}
.itab svg{width:14px;height:14px;}
.itab:hover{color:var(--fg);background:rgba(255,255,255,.04);}
.itab.act{color:#fff;background:linear-gradient(135deg,var(--acc),#2a5eff);box-shadow:0 4px 16px -2px var(--acc-glow);}
#itabPill{display:none;}

/* ── FORMS & INPUTS ── */
.fld{margin-bottom:14px;}
.flbl{display:block;font-family:var(--f-mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--dim);margin-bottom:6px;}
.fi,.fs,.ai,.ta,textarea.ck-ta,.ck-ta{
  width:100%;padding:10px 14px;background:rgba(255,255,255,.03);border:1px solid var(--edge);border-radius:12px;
  color:var(--fg);font-size:13px;font-family:var(--f-body);outline:none;
  transition:all .22s var(--ease);
}
.ta,.ck-ta{font-family:var(--f-mono);font-size:12px;min-height:100px;resize:vertical;}
.fi:focus,.fs:focus,.ai:focus,.ta:focus,.ck-ta:focus{border-color:var(--acc);box-shadow:0 0 0 3px var(--acc-soft);background:rgba(255,255,255,.05);}
.fs option{background:var(--bg2);color:var(--fg);}
.fhint,.hint{font-size:11.5px;color:var(--dim);margin-top:5px;line-height:1.5;}
.add-row{padding:14px 20px;border-bottom:1px solid var(--edge);display:flex;align-items:center;gap:10px;}
.tr-row{display:flex;align-items:center;gap:12px;padding:8px 0;cursor:pointer;user-select:none;}
.tck{display:none;}
.ttr{width:42px;height:24px;border-radius:99px;background:rgba(255,255,255,.06);border:1px solid var(--edge);position:relative;transition:all .25s var(--ease);flex-shrink:0;}
.tth{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:var(--mute);transition:all .25s var(--ease-bounce);}
.tck:checked+.ttr{background:var(--acc);border-color:var(--acc);box-shadow:0 0 14px var(--acc-glow);}
.tck:checked+.ttr .tth{transform:translateX(18px);background:#fff;}

/* TXT UPLOAD ZONE */
.txt-upload-zone{background:rgba(79,124,255,.04);border:1px dashed rgba(79,124,255,.3);border-radius:14px;padding:16px;margin-top:12px;transition:all .22s;}
.txt-upload-zone:hover{border-color:var(--cyan);background:var(--cyan-soft);}

/* ── TABLES ── */
table{width:100%;border-collapse:collapse;}
th{text-align:left;padding:12px 20px;font-family:var(--f-mono);font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim);border-bottom:1px solid var(--edge);}
td{padding:13px 20px;font-size:13px;border-bottom:1px solid var(--edge);vertical-align:middle;}
tr:last-child td{border-bottom:none;}
tr:hover td{background:rgba(255,255,255,.02);}
.td-m{font-family:var(--f-mono);font-size:11.5px;}
.td-e{text-align:center;color:var(--dim);padding:28px;}

/* CHIPS & TAGS */
.chip,.tag{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:8px;font-family:var(--f-mono);font-size:10.5px;font-weight:600;letter-spacing:.04em;background:rgba(255,255,255,.04);border:1px solid var(--edge);color:var(--fg);white-space:nowrap;}
.chip-g,.tag-g{background:var(--ok-soft);color:var(--ok);border-color:rgba(16,229,152,.3);}
.chip-y,.tag-y,.tag-r{background:var(--warn-soft);color:var(--warn);border-color:rgba(245,166,35,.3);}
.tag-r{background:var(--err-soft);color:var(--err);border-color:rgba(255,77,109,.3);}
.chip-p,.chip-b,.tag-b,.tag-d{color:var(--dim);}
.key-cell{font-family:var(--f-mono);font-size:11px;padding:4px 9px;border-radius:8px;background:rgba(255,255,255,.03);border:1px solid var(--edge);cursor:pointer;transition:all .2s;}
.key-cell:hover{border-color:var(--cyan);color:var(--cyan);box-shadow:0 0 12px var(--cyan-soft);}

/* LOGS */
.la{max-height:300px;overflow-y:auto;font-family:var(--f-mono);font-size:11.5px;}
.lr{display:flex;gap:12px;padding:8px 20px;border-bottom:1px solid rgba(255,255,255,.03);}
.lt{color:var(--mute);flex-shrink:0;}
.ll{font-weight:700;width:52px;flex-shrink:0;color:var(--cyan);}
.lm{color:var(--fg);word-break:break-word;}
.lr-warn .ll,.lr-error .ll{color:var(--err);}

/* PHOTO GRID */
.photo-grid{display:flex;flex-wrap:wrap;gap:10px;padding:16px 20px;}
.photo-item{position:relative;width:86px;height:86px;border-radius:14px;overflow:hidden;border:1px solid var(--edge);}
.photo-thumb{width:100%;height:100%;object-fit:cover;transition:transform .3s var(--ease);}
.photo-item:hover .photo-thumb{transform:scale(1.08);}
.photo-overlay{position:absolute;inset:0;background:rgba(7,9,14,.7);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .2s;}
.photo-item:hover .photo-overlay{opacity:1;}
.photo-rm-btn{width:28px;height:28px;border-radius:8px;background:var(--err);color:#fff;border:none;cursor:pointer;display:grid;place-items:center;}
.photo-empty{padding:28px;text-align:center;color:var(--dim);font-size:12.5px;}
.upload-btn-label{display:inline-flex;align-items:center;gap:6px;padding:8px 14px;border-radius:10px;font-family:var(--f-head);font-weight:700;font-size:11px;background:rgba(255,255,255,.04);border:1px solid var(--edge);cursor:pointer;transition:all .2s;}
.upload-btn-label:hover{border-color:var(--cyan);color:var(--cyan);}
.msg-row{display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--edge);}
.msg-txt{flex:1;font-size:13px;}
.prebuilt-row{padding:8px 20px;font-size:12px;color:var(--dim);border-bottom:1px solid var(--edge);}
.banner-preview{max-width:100%;max-height:180px;border-radius:12px;margin-bottom:10px;display:block;}
.banner-empty-prev{border:1px dashed var(--edge);border-radius:12px;padding:22px;text-align:center;color:var(--dim);font-size:12px;}

/* STEPS & COMMANDS */
.steps-g{display:flex;flex-direction:column;gap:10px;}
.step{display:flex;gap:12px;align-items:flex-start;}
.snum{width:26px;height:26px;border-radius:8px;background:rgba(255,255,255,.04);border:1px solid var(--edge);display:grid;place-items:center;font-family:var(--f-mono);font-size:11px;font-weight:700;color:var(--cyan);flex-shrink:0;}
.stxt{font-size:12.5px;color:var(--dim);line-height:1.6;}
.cmd-section{padding:14px 20px;}
.cmd-grid{display:flex;flex-direction:column;gap:4px;}
.cmd-item{padding:6px 0;border-bottom:1px solid rgba(255,255,255,.03);}
.cmd-name{font-family:var(--f-mono);font-size:12.5px;font-weight:700;color:var(--cyan);}
.cmd-desc{font-size:12px;color:var(--dim);margin-top:2px;}

/* ADMIN & MAIL */
.adm-banner{padding:22px 26px;display:flex;align-items:center;gap:16px;margin-bottom:20px;background:linear-gradient(135deg,rgba(0,229,255,.08),transparent 60%),var(--panel);}
.adm-ic{width:52px;height:52px;border-radius:14px;display:grid;place-items:center;background:var(--cyan-soft);border:1px solid rgba(0,229,255,.3);color:var(--cyan);}
.adm-title{font-family:var(--f-head);font-size:20px;font-weight:900;}
.adm-sub{font-size:12px;color:var(--dim);margin-top:3px;}
.mail-card{padding:18px 22px;margin-bottom:16px;}
.tm-grid{display:grid;grid-template-columns:380px 1fr;gap:18px;align-items:start;}
@media(max-width:900px){.tm-grid{grid-template-columns:1fr;}}
.tm-addr-wrap{position:relative;background:rgba(255,255,255,.03);border:1px solid var(--edge);border-radius:12px;padding:14px 18px;margin:12px 0;}
.tm-addr{font-family:var(--f-mono);font-size:14px;font-weight:700;color:var(--cyan);word-break:break-all;}
.tm-copy-btn{position:absolute;top:10px;right:10px;background:rgba(255,255,255,.06);border:1px solid var(--edge);border-radius:8px;padding:4px 9px;font-size:10.5px;font-weight:700;cursor:pointer;}
.tm-copy-btn:hover{border-color:var(--cyan);color:var(--cyan);}
.tm-gen-btn{width:100%;padding:11px;background:linear-gradient(135deg,var(--acc),#2a5eff);color:#fff;border:none;border-radius:12px;font-family:var(--f-head);font-weight:700;font-size:12px;cursor:pointer;}
.tm-inbox{max-height:420px;overflow-y:auto;}
.tm-inbox-item{padding:12px 18px;border-bottom:1px solid var(--edge);cursor:pointer;transition:background .18s;}
.tm-inbox-item:hover{background:rgba(255,255,255,.03);}
.tm-inbox-from{font-size:11.5px;font-weight:700;color:var(--fg);}
.tm-inbox-subj{font-size:12.5px;color:var(--dim);margin-top:2px;}
.tm-inbox-date{font-family:var(--f-mono);font-size:10px;color:var(--mute);margin-top:2px;}
.tm-msg-view{border-top:1px solid var(--edge);padding:18px;}
.tm-msg-subj{font-family:var(--f-head);font-weight:700;font-size:14px;margin-bottom:8px;}
.tm-msg-body{font-family:var(--f-mono);font-size:12px;white-space:pre-wrap;background:rgba(255,255,255,.02);border:1px solid var(--edge);border-radius:10px;padding:14px;}

/* ── ENTRY PAGE ── */
.entry{min-height:100vh;max-width:1200px;margin:0 auto;padding:110px 24px 60px;display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(30px,5vw,70px);align-items:center;}
.entry-hero{display:flex;flex-direction:column;gap:18px;}
.badge-tech{display:inline-flex;align-items:center;gap:8px;font-family:var(--f-mono);font-size:11px;padding:4px 12px;border-radius:99px;background:var(--acc-soft);border:1px solid rgba(79,124,255,.3);color:var(--acc);width:max-content;}
.badge-tech::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor;}
.entry-title{font-family:var(--f-head);font-size:clamp(36px,5.5vw,62px);font-weight:900;letter-spacing:-.04em;line-height:1.02;}
.entry-title span{background:linear-gradient(135deg,#fff 30%,var(--cyan) 90%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;}
.entry-lede{font-size:15px;color:var(--dim);max-width:48ch;line-height:1.65;}
.entry-points{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:6px;}
.ep{display:flex;align-items:center;gap:10px;font-size:12.5px;color:var(--fg);padding:8px 12px;border-radius:10px;background:rgba(255,255,255,.02);border:1px solid var(--edge);}
.ep svg{width:14px;height:14px;color:var(--cyan);flex-shrink:0;}
.ck-card{padding:clamp(24px,4vw,38px);}
.ck-card h1{font-family:var(--f-head);font-size:22px;font-weight:900;margin:12px 0 6px;}
.ck-card .sub{font-size:13px;color:var(--dim);margin-bottom:20px;}
.err,.ck-err{background:var(--err-soft);border:1px solid rgba(255,77,109,.35);color:var(--err);border-radius:12px;padding:10px 14px;font-size:12.5px;margin-bottom:14px;}
.progress-steps{display:flex;gap:6px;margin-bottom:12px;}
.ps{flex:1;height:3px;background:var(--edge);border-radius:99px;overflow:hidden;position:relative;}
.ps.done{background:var(--acc);}
.ps.act{background:linear-gradient(90deg,var(--acc),var(--cyan));box-shadow:0 0 10px var(--acc-glow);}
.entry-steps{margin-top:20px;display:flex;flex-direction:column;gap:8px;}
.entry-step{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;background:rgba(255,255,255,.02);border:1px solid var(--edge);border-radius:12px;font-size:12px;}
.entry-step .snum{width:22px;height:22px;font-size:10.5px;}
@media(max-width:880px){.entry{grid-template-columns:1fr;padding-top:90px;}.entry-points{grid-template-columns:1fr;}}

/* ── MARQUEE & TICKER ── */
.ticker{overflow:hidden;padding:14px 0;border-block:1px solid var(--edge);background:rgba(0,0,0,.3);position:relative;}
.ticker-in{display:flex;width:max-content;animation:marquee 26s linear infinite;}
.ticker:hover .ticker-in{animation-play-state:paused;}
.ticker-in span{display:inline-flex;align-items:center;gap:24px;padding:0 24px;font-family:var(--f-mono);font-size:11.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim);white-space:nowrap;}
.ticker-in span b{color:var(--cyan);}
.ticker-in span i{width:4px;height:4px;border-radius:50%;background:var(--acc);}
@keyframes marquee{from{transform:translateX(0);}to{transform:translateX(-50%);}}

/* ── FOOTER ── */
.foot{padding:40px 20px 40px;border-top:1px solid var(--edge);margin-top:60px;}
.foot-in{max-width:1240px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;font-family:var(--f-mono);font-size:11.5px;color:var(--dim);}
.foot-in b{color:var(--fg);font-family:var(--f-head);}

/* ── LOADER (SPLIT SHUTTER) ── */
#loader{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;pointer-events:all;}
.intro-seen #loader{display:none !important;}
.ld-half{position:absolute;left:0;right:0;height:50%;background:#07090e;transition:transform .9s var(--ease);}
.ld-top{top:0;border-bottom:1px solid var(--edge);}
.ld-bot{bottom:0;border-top:1px solid var(--edge);}
#loader.out .ld-top{transform:translateY(-100%);}
#loader.out .ld-bot{transform:translateY(100%);}
#loader.out .ld-in{opacity:0;transform:scale(1.15);transition:opacity .4s ease,transform .5s ease;}
.ld-in{position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;gap:16px;}
.ld-logo{width:88px;height:88px;}
.ld-s{fill:none;stroke:url(#silver);stroke-width:1.2;stroke-dasharray:1;stroke-dashoffset:1;animation:ldDraw 1.6s var(--ease) forwards;}
.ld-f{opacity:0;animation:ldFill .8s var(--ease) 1.2s forwards;}
@keyframes ldDraw{to{stroke-dashoffset:0;}}
@keyframes ldFill{to{opacity:1;}}
.ld-word{font-family:var(--f-head);font-size:32px;font-weight:900;letter-spacing:-.03em;color:#fff;}
.ld-count{display:flex;align-items:center;gap:10px;font-family:var(--f-mono);font-size:12px;color:var(--cyan);width:180px;}
.ld-count i{flex:1;height:2px;background:rgba(255,255,255,.1);border-radius:99px;overflow:hidden;}
.ld-count b{display:block;height:100%;background:linear-gradient(90deg,var(--acc),var(--cyan));transform-origin:left;transform:scaleX(0);}

/* ── PAGE SHUTTER TRANSITION ── */
#shutter{position:fixed;inset:0;z-index:9000;pointer-events:none;}
.sl{position:fixed;top:0;bottom:0;width:12.5%;left:calc(var(--i) * 12.5%);background:#07090e;transform:scaleY(0);transform-origin:top;transition:transform .45s var(--ease);transition-delay:calc(var(--i) * 35ms);}
#shutter.close .sl{transform:scaleY(1);}
.shut #shutter .sl{transform:scaleY(1);transition:none;}
#shutter.opening .sl{transform-origin:bottom;transition:transform .55s var(--ease);transition-delay:calc((7 - var(--i)) * 30ms);}
.flash{position:fixed;inset:0;background:#fff;opacity:0;pointer-events:none;}
#shutter.close .flash{animation:fl 180ms ease 300ms;}
@keyframes fl{0%,100%{opacity:0;}50%{opacity:.15;}}
.sh-name{position:fixed;inset:0;display:grid;place-items:center;font-family:var(--f-head);font-size:clamp(32px,5vw,64px);font-weight:900;letter-spacing:-.03em;color:#fff;opacity:0;text-transform:uppercase;}
#shutter.close .sh-name,.shut #shutter .sh-name{opacity:1;transition:opacity .2s ease 240ms;}
.shut #shutter .sh-name{transition:none;}
#shutter.opening .sh-name{opacity:0;}

/* TRANSITION VARIANT 1: diagonal slices */
[data-fx="1"] .sl{transform:scaleX(0);transform-origin:left;width:100%;left:0;height:12.5%;top:calc(var(--i) * 12.5%);bottom:auto;}
[data-fx="1"] #shutter.close .sl{transform:scaleX(1);}
[data-fx="1"] #shutter.opening .sl{transform-origin:right;}
/* TRANSITION VARIANT 2: diamond iris */
[data-fx="2"] .sl{width:100%;height:100%;left:0;top:0;clip-path:circle(0% at 50% 50%);transition:clip-path .55s var(--ease);}
[data-fx="2"] #shutter.close .sl{clip-path:circle(80% at 50% 50%);}
[data-fx="2"] #shutter.opening .sl{clip-path:circle(0% at 50% 50%);}

/* ── CURSOR ── */
.cursor{display:none;}
@media (pointer:fine){
  body.fine,body.fine *{cursor:none !important;}
  body.fine .cursor{display:block;position:fixed;left:0;top:0;z-index:9999;pointer-events:none;width:24px;height:24px;margin:-12px 0 0 -12px;will-change:transform;transition:width .2s,height .2s,margin .2s;}
  body.fine .cursor svg{width:100%;height:100%;filter:drop-shadow(0 0 8px var(--acc));}
  body.fine .cring{display:block;position:fixed;left:0;top:0;z-index:9998;pointer-events:none;width:38px;height:38px;margin:-19px 0 0 -19px;border:1px solid rgba(255,255,255,.28);border-radius:50%;will-change:transform;transition:width .2s,height .2s,margin .2s,border-color .2s;}
  body.fine.c-hot .cursor{width:32px;height:32px;margin:-16px 0 0 -16px;}
  body.fine.c-hot .cring{width:56px;height:56px;margin:-28px 0 0 -28px;border-color:var(--cyan);box-shadow:0 0 16px var(--cyan-soft);}
  .c-spark{position:fixed;left:0;top:0;z-index:9996;pointer-events:none;width:10px;height:10px;margin:-5px 0 0 -5px;transition:opacity .6s,transform .6s;}
}

/* ── THEME TOGGLE ── */
.theme-t{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:rgba(255,255,255,.04);border:1px solid var(--edge);color:var(--fg);cursor:pointer;transition:all .2s;}
.theme-t:hover{border-color:var(--cyan);color:var(--cyan);}
.theme-t svg{width:18px;height:18px;}
.theme-t .moon{display:none;}
[data-theme="dark"] .theme-t .sun{display:none;}
[data-theme="dark"] .theme-t .moon{display:block;}

@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation-duration:.001ms !important;animation-iteration-count:1 !important;transition-duration:.001ms !important;}
  .rv{opacity:1 !important;transform:none !important;filter:none !important;clip-path:none !important;}
}
`;

const I = {
    grid:    `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>`,
    msg:     `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
    threads: `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`,
    config:  `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
    cookie:  `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    terminal:`<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
    book:    `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
    guardPic:`<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><circle cx="12" cy="10" r="3" fill="none"/></svg>`,
    user:    `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
    info:    `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
    shield:  `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
    logout:  `<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`,
    bot:     `<svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="9" cy="16" r="1" fill="currentColor"/><circle cx="15" cy="16" r="1" fill="currentColor"/><path d="M12 11V7"/><circle cx="12" cy="6" r="1"/><path d="M7 11V9a5 5 0 0 1 10 0v2"/></svg>`,
    clock:   `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
    image:   `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
    upload:  `<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="16 16 12 12 8 16"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3"/></svg>`,
    mail:    `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>`,
    key:     `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>`,
    fb:      `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>`,
    refresh: `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
};

// ─── COOKIE ENTRY PAGE ────────────────────────────────────────────────────────
function buildCookieEntryPage(error="", successName="", step="cookie") {
    const isCookieStep = step !== "key";
    return `<!DOCTYPE html>
<html lang="en" data-theme="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DUMMYL — ${isCookieStep?"Connect Bot":"Activation"}</title>
${NOIR_HEAD}
<style>${CSS}</style>
</head><body>
${NOIR_CHROME}
<header class="topbar">
  <div class="tb-brand">
    ${fbMark("tb-fbm", 24)}
    <span class="tb-title">DUMMYL<b>.BOT</b></span>
    <span class="tb-live">V2.4 CORE</span>
  </div>
  <div class="tb-right">
    <span class="clock" id="vClock">--:--:--</span>
    ${NOIR_TOGGLE}
  </div>
</header>
<main class="entry">
  <section class="entry-hero">
    <div class="badge-tech">${fbMark("", 14)} FACEBOOK MESSENGER ENGINE</div>
    <h1 class="entry-title" data-split>MESSENGER <span>AUTOMATION</span> REDEFINED</h1>
    <p class="entry-lede">Control loops, auto-replies, anti-spam shields, and voice triggers with real-time thread surveillance. Fast, resilient, and direct.</p>
    <div class="entry-points">
      <div class="ep">${I.shield} Anti-spam flood breaker</div>
      <div class="ep">${I.msg} Multi-line .txt queue</div>
      <div class="ep">${I.bot} Live Graph API sync</div>
      <div class="ep">${I.guardPic} Profile picture shield</div>
    </div>
  </section>
  <section class="ck-card" id="entryCard">
    <div class="progress-steps">
      <div class="ps ${isCookieStep?"act":"done"}"></div>
      <div class="ps ${!isCookieStep?"act":""}"></div>
    </div>
  ${isCookieStep ? `
    <div class="kicker">PHASE 01 // SESSION LINK</div>
    <h1>Connect Session</h1>
    <p class="sub">Paste your exported <code>fbstate.json</code> array to link your account.</p>
    ${error?`<div class="err">${esc(error)}</div>`:""}
    <form method="POST" action="/api/entry/cookie" id="ckForm">
      <label class="flbl">fbstate.json</label>
      <textarea class="ta" name="cookie" placeholder='[{"key":"c_user","value":"100xxx",...}]' required></textarea>
      <button class="btn btn-r btn-hero" type="submit" id="ckBtn" style="width:100%;margin-top:10px">${I.fb} Verify &amp; Continue</button>
    </form>
    <div class="entry-steps">
      <div class="entry-step"><span class="snum">1</span><div>Install <b>c3c-ufc-utility</b> or any cookie exporter on Chrome</div></div>
      <div class="entry-step"><span class="snum">2</span><div>Log in to Facebook, open extension &rarr; <b>Export as JSON</b></div></div>
      <div class="entry-step"><span class="snum">3</span><div>Paste the array above and continue to activation</div></div>
    </div>
  ` : `
    <div class="kicker">PHASE 02 // ACTIVATION</div>
    <h1>License Key</h1>
    <p class="sub">Connected as <b style="color:var(--cyan)">${esc(successName)}</b>. Enter your key to enter.</p>
    ${error?`<div class="err">${esc(error)}</div>`:""}
    <form method="POST" action="/api/entry/key">
      <input type="hidden" name="botName" value="${esc(successName)}">
      <label class="flbl">License Key</label>
      <input class="fi" type="text" name="licenseKey" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" required autocomplete="off" style="font-family:var(--f-mono);font-size:14px;letter-spacing:.1em">
      <p class="hint">No key yet? Contact the developer to grab your license.</p>
      <button class="btn btn-r btn-hero" type="submit" style="width:100%;margin-top:14px">Access Dashboard</button>
    </form>
    <div style="text-align:center;margin-top:18px;">
      <a href="https://www.facebook.com/profile.php?id=61580437366762" target="_blank" rel="noopener" class="btn btn-o btn-sm" style="display:inline-flex">${I.fb} Contact Kyle on Facebook</a>
    </div>
  `}
  </section>
</main>
<section class="ticker" aria-hidden="true"><div class="ticker-in">
  <span><b>LOOP TRIGGER</b> ano bayaw kaya mo pa <i></i></span>
  <span><b>AUTO REPLY</b> luh <i></i></span>
  <span><b>ANTI-SPAM</b> Flood breaker active <i></i></span>
  <span><b>GRAPH API</b> Live avatar sync <i></i></span>
  <span><b>LOOP TRIGGER</b> ano bayaw kaya mo pa <i></i></span>
  <span><b>AUTO REPLY</b> luh <i></i></span>
  <span><b>ANTI-SPAM</b> Flood breaker active <i></i></span>
  <span><b>GRAPH API</b> Live avatar sync <i></i></span>
</div></section>
<footer class="foot"><div class="foot-in"><span>&copy; ${new Date().getFullYear()} <b>DUMMYL BOT</b> &mdash; Developed by Kyle Gaspari</span><span>Node.js &bull; FCA Unofficial &bull; Graph API</span></div></footer>
<script>${COSMOS_JS}</script>
<script>
var form=document.getElementById('ckForm');
if(form){form.addEventListener('submit',function(e){
  var btn=document.getElementById('ckBtn');
  if(btn){btn.disabled=true;btn.textContent='Verifying session...';}
});}
</script>
</body></html>`;
}

// ─── LAYOUT ────────────────────────────────────────────────────────────────────
function buildLayout(session, mainTab, content) {
    const uid = session.userId;
    const us  = getUserState(uid);
    const av  = avatarFor(uid);
    const statusClass = us.loggedIn ? "p-on" : us.reconnecting ? "p-warn" : "p-off";
    const statusLabel = us.loggedIn ? "ONLINE" : us.reconnecting ? "SYNCING" : "OFFLINE";
    const displayName = session.username || av.name || "Operator";

    const navItems = [
        {id:"dashboard",   label:"Dashboard",  icon:I.grid},
        {id:"account",     label:"Account",    icon:I.user},
        {id:"tempmail",    label:"Temp Mail",  icon:I.mail},
        {id:"profileguard",label:"Guard",      icon:I.guardPic},
        {id:"about",       label:"About",      icon:I.info},
        ...(session.isAdmin ? [{id:"admin",label:"Admin",icon:I.shield,badge:"DEV"}] : []),
    ];
    const cur = navItems.find(n=>n.id===mainTab) || navItems[0];
    const dock = navItems.map(n=>`
<a class="nl${mainTab===n.id?" act":""}" href="/?tab=${n.id}" data-route="${n.label}">
  ${n.icon}<span>${n.label}</span>${n.badge?`<b class="dock-badge">${n.badge}</b>`:""}
</a>`).join("");

    return `<!DOCTYPE html>
<html lang="en" data-theme="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DUMMYL &bull; ${cur.label}</title>
${NOIR_HEAD}
<style>${CSS}</style>
</head><body>
${NOIR_CHROME}
<header class="topbar">
  <div class="tb-brand">
    <a href="/?tab=dashboard" data-route="Dashboard" style="display:flex;align-items:center;gap:10px">
      ${fbMark("", 24)}
      <span class="tb-title">DUMMYL<b>.BOT</b></span>
    </a>
    <span class="tb-live">${statusLabel}</span>
  </div>
  <div class="tb-right">
    <span class="clock" id="vClock">--:--:--</span>
    <div class="user-avatar-badge" title="Signed in as ${esc(displayName)}">
      ${avatarHtml(av.pic, av.name || displayName, "av av-sm")}
      <span style="font-family:var(--f-mono);font-size:11px;color:var(--dim);max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(displayName)}</span>
    </div>
    <form method="POST" action="/api/auth/logout" style="display:contents">
      <button class="btn btn-o btn-xs" type="submit" title="Sign out" style="gap:4px">${I.logout}<span>Exit</span></button>
    </form>
    ${NOIR_TOGGLE}
  </div>
</header>

<main class="mc">
  <div class="phead">
    <div>
      <div class="kicker">${esc(av.name || us.botName || "BOT INACTIVE")} &bull; ${session.isAdmin?"ROOT ADMIN":"OPERATOR"}</div>
      <h1 class="ptitle" data-split>${cur.label.toUpperCase()}</h1>
    </div>
  </div>
  ${content}
</main>

<nav class="dock" aria-label="Main Navigation">${dock}</nav>

<footer class="foot"><div class="foot-in">
  <span>&copy; ${new Date().getFullYear()} <b>DUMMYL BOT</b> &mdash; Kyle Gaspari (cozy)</span>
  <span>PREFIX: <b style="color:var(--cyan)">!</b> &bull; STATUS: <b style="color:var(--ok)">${statusLabel}</b></span>
</div></footer>
<script>
${COSMOS_JS}
if(!sessionStorage.getItem('_vw')){sessionStorage.setItem('_vw','1');if('speechSynthesis' in window){var _vu=new SpeechSynthesisUtterance('Welcome to Facebook Dummy Bot');_vu.pitch=1.05;_vu.rate=0.92;_vu.volume=0.8;setTimeout(function(){window.speechSynthesis.speak(_vu);},1000);}}
</script>
</body></html>`;
}

// ─── OVERVIEW ─────────────────────────────────────────────────────────────────
function buildOverviewContent(uid) {
    const us  = getUserState(uid);
    const acct= getAccountInfo(uid);
    const av  = avatarFor(uid);
    const statusClass = us.loggedIn?"p-on":us.reconnecting?"p-warn":"p-off";
    const statusLabel = us.loggedIn?"ONLINE":us.reconnecting?"SYNCING":"OFFLINE";
    const loopCount   = Object.values(us.loopEnabled||{}).filter(Boolean).length;
    const autoCount   = Object.values(us.autoRespondEnabled||{}).filter(Boolean).length;
    const cfg = readBotConfig(uid);
    const customReplies = readCustomReplies(uid);
    const uploads = getUploads(uid);
    const totalMsgs = cfg.useBuiltinReplies!==false ? replies.length + customReplies.length : customReplies.length;
    const logs = us.logs||[];

    const logsHtml = logs.length ? logs.map(l=>`
<div class="lr lr-${l.type||"info"}">
  <span class="lt">${esc(l.time||"")}</span>
  <span class="ll">${(l.type||"INFO").toUpperCase()}</span>
  <span class="lm">${esc((l.message||"").slice(0,120))}</span>
</div>`).join("") : `<div style="padding:22px;text-align:center;color:var(--dim);font-size:12px">No logs recorded yet</div>`;

    return `
<div class="hero">
  <div class="hero-in">
    <div class="hero-l">
      ${avatarHtml(av.pic, av.name || us.botName, "av av-lg")}
      <div>
        <div class="hero-title">
          <span>${esc(av.name || us.botName || "Awaiting Login")}</span>
          <span class="hero-ver">v2.4 CORE</span>
        </div>
        <div class="hero-desc">${av.fbUid ? `Facebook UID: <code style="color:var(--cyan);font-family:var(--f-mono)">${esc(av.fbUid)}</code>` : "Paste fbstate.json to start the worker"} &bull; Prefix: <code style="color:var(--fg);font-weight:700">!</code></div>
        <div class="hero-pills">
          <span class="pill ${statusClass}"><i></i>${statusLabel}</span>
          ${loopCount?`<span class="pill p-on"><i></i>${loopCount} Loop${loopCount>1?"s":""} Active</span>`:""}
          ${autoCount?`<span class="pill p-warn"><i></i>${autoCount} Auto-Respond Active</span>`:""}
          <span class="pill p-off">Uptime: ${getUptime(uid)}</span>
        </div>
      </div>
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <a class="btn btn-r btn-sm" href="/?tab=dashboard&itab=messages">${I.msg} Loop Queue</a>
      <a class="btn btn-o btn-sm" href="/?tab=dashboard&itab=config">${I.config} Settings</a>
    </div>
  </div>
</div>

<div class="sg">
  <div class="sc"><div class="sc-glow gc-r"></div><div class="sc-ico ci-r">${I.msg}</div><div class="sc-val">${us.totalRepliesSent}</div><div class="sc-lbl">Messages Sent</div></div>
  <div class="sc"><div class="sc-glow gc-w"></div><div class="sc-ico ci-w"><svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></div><div class="sc-val">${loopCount}</div><div class="sc-lbl">Active Loops</div></div>
  <div class="sc"><div class="sc-glow gc-g"></div><div class="sc-ico ci-g">${I.image}</div><div class="sc-val">${uploads.length}</div><div class="sc-lbl">Photos Uploaded</div></div>
  <div class="sc"><div class="sc-glow gc-o"></div><div class="sc-ico ci-o">${I.msg}</div><div class="sc-val">${totalMsgs}</div><div class="sc-lbl">Message Pool</div></div>
</div>

<div class="box">
  <div class="bh"><span class="chip chip-g">REALTIME</span><span class="bt">24h Traffic Volume</span><span class="bm">Hourly histogram</span></div>
  <div style="padding:18px 22px">
    <canvas id="hchart" style="width:100%;height:90px;display:block;"></canvas>
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip chip-y">CONSOLE</span><span class="bt">Event Log</span><span class="bm">${logs.length} entries</span></div>
  <div class="la">${logsHtml}</div>
</div>

<script>
(function(){
  var cv=document.getElementById('hchart');
  if(!cv)return;
  fetch('/api/hourly-stats').then(function(r){return r.json();}).then(function(data){
    cv.width=cv.offsetWidth*window.devicePixelRatio||cv.offsetWidth;
    cv.height=90*window.devicePixelRatio||90;
    cv.style.width='100%';cv.style.height='90px';
    var cx=cv.getContext('2d');
    var max=Math.max.apply(null,data.concat([1]));
    var w=cv.width/24;
    data.forEach(function(v,i){
      var h=(v/max)*(cv.height-12)+2;
      var grd=cx.createLinearGradient(0,cv.height-h,0,cv.height);
      grd.addColorStop(0,'#00e5ff');
      grd.addColorStop(1,'rgba(79,124,255,0.15)');
      cx.fillStyle=grd;
      cx.beginPath();cx.roundRect(i*w+2,cv.height-h,w-4,h,3);cx.fill();
    });
  }).catch(function(){});
})();
</script>`;
}

// ─── MESSAGES / LOOP QUEUE ────────────────────────────────────────────────────
function buildMessagesContent(uid) {
    const cfg = readBotConfig(uid);
    const customReplies = readCustomReplies(uid);
    const uploads = getUploads(uid);
    const useBuiltin = cfg.useBuiltinReplies !== false;

    const photoGrid = uploads.length
        ? uploads.map((f,i) => `
<div class="photo-item">
  <img class="photo-thumb" src="/uploads?file=${encodeURIComponent(f)}" loading="lazy" onerror="this.parentElement.style.display='none'">
  <div class="photo-overlay">
    <form method="POST" action="/api/images/file-remove" style="margin:0">
      <input type="hidden" name="filename" value="${esc(f)}">
      <button class="photo-rm-btn" type="submit" title="Remove">×</button>
    </form>
  </div>
</div>`).join("")
        : `<div class="photo-empty">No photos uploaded yet.</div>`;

    const customList = customReplies.length
        ? customReplies.map((r,i) => `
<div class="msg-row">
  <span class="msg-txt">${esc(r)}</span>
  <form method="POST" action="/api/replies/remove" style="margin:0">
    <input type="hidden" name="index" value="${i}">
    <input type="hidden" name="redirect" value="messages">
    <button class="btn-rm" type="submit" title="Remove">×</button>
  </form>
</div>`).join("")
        : `<div style="padding:18px;text-align:center;color:var(--gray2);font-size:12px">No custom messages yet.</div>`;

    const builtinPreview = replies.slice(0,30).map(r=>`<div class="prebuilt-row">${esc(r)}</div>`).join("") +
        (replies.length>30 ? `<div class="prebuilt-row" style="color:var(--gray);font-style:italic">... and ${replies.length-30} more</div>` : "");

    return `
<div class="shd">${I.image} Photo Pool</div>
<div class="box">
  <div class="bh"><span class="chip chip-p">PHOTOS</span><span class="bt">Loop &amp; Auto-Respond Photos</span><span class="bm">${uploads.length} photo${uploads.length!==1?"s":""}</span></div>
  <div class="add-row">
    <label class="upload-btn-label" for="photo-file-input">${I.upload} Upload Photo<input type="file" id="photo-file-input" accept="image/*" style="display:none" onchange="handlePhotoUpload(this)"></label>
    <span style="font-size:11px;color:var(--gray2)">Max 5MB · JPG, PNG, GIF, WebP</span>
    <span id="upload-status" style="font-size:11px;color:var(--ok);margin-left:auto;display:none">Uploading...</span>
  </div>
  <div class="photo-grid">${photoGrid}</div>
</div>
<div class="shd">${I.msg} Messages</div>
<div class="box">
  <div class="bh"><span class="chip">POOL</span><span class="bt">Loop &amp; Auto-Respond Messages</span><span class="bm">${(useBuiltin?replies.length:0)+customReplies.length} total</span></div>
  <div style="padding:12px 16px;border-bottom:1px solid var(--border);">
    <form method="POST" action="/api/config/toggle-prebuilt" style="margin:0">
      <label class="tr-row" style="padding:4px 0">
        <input type="checkbox" class="tck" ${useBuiltin?"checked":""} onchange="this.form.submit()">
        <span class="ttr"><span class="tth"></span></span>
        <span>Include pre-made messages <span style="color:var(--gray2)">(${replies.length} messages)</span></span>
      </label>
    </form>
  </div>
  <div class="add-row" style="flex-direction:column;align-items:stretch;gap:12px">
    <form method="POST" action="/api/replies/add" style="display:flex;gap:10px;width:100%;margin:0">
      <input type="hidden" name="redirect" value="messages">
      <input class="ai" name="word" placeholder="Add single message or command...">
      <button class="btn-a" type="submit">Add One</button>
    </form>
    
    <div class="txt-upload-zone">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div>
          <span style="font-size:12px;font-weight:600;color:var(--white);letter-spacing:.05em">📄 Upload .txt File (Loop &amp; Auto-Reply Words)</span>
          <div style="font-size:11px;color:var(--gray2)">Format: 1 message per line (msg1 / msg2 / msg3 pababa)</div>
        </div>
        <label class="btn btn-sm btn-o" style="margin:0;cursor:pointer">
          Select .txt File
          <input type="file" accept=".txt,text/plain" style="display:none" onchange="handleTxtUpload(this)">
        </label>
      </div>
      <form method="POST" action="/api/replies/add" id="txt-words-form" style="display:none;margin:0">
        <input type="hidden" name="redirect" value="messages">
        <textarea name="words" id="txt-words-input" style="display:none"></textarea>
      </form>
      <div id="txt-file-status" style="font-size:11px;color:var(--gold);display:none"></div>
    </div>
  </div>
  ${customList}
</div>
<details class="box">
  <summary class="bh" style="cursor:pointer;user-select:none">
    <span class="chip chip-b">BUILT-IN</span><span class="bt">Pre-made Messages</span><span class="bm">${replies.length} messages</span>
    <svg width="14" height="14" fill="none" stroke="var(--gray)" stroke-width="2" viewBox="0 0 24 24" style="margin-left:8px"><polyline points="6 9 12 15 18 9"/></svg>
  </summary>
  <div style="max-height:220px;overflow-y:auto;">${builtinPreview}</div>
</details>
<script>

function handleTxtUpload(input) {
  var file = input.files && input.files[0];
  if (!file) return;
  var status = document.getElementById('txt-file-status');
  if (status) { status.style.display = 'block'; status.textContent = 'Reading ' + file.name + '...'; }
  var reader = new FileReader();
  reader.onload = function(e) {
    var content = e.target.result;
    var lines = content.split(/\r?\n/).map(function(s){return s.trim();}).filter(Boolean);
    if (!lines.length) {
      if (status) status.textContent = 'File is empty!';
      return;
    }
    var form = document.getElementById('txt-words-form');
    var txtInput = document.getElementById('txt-words-input');
    if (form && txtInput) {
      txtInput.value = content;
      if (status) status.textContent = 'Adding ' + lines.length + ' messages...';
      form.submit();
    }
  };
  reader.readAsText(file);
}

function handlePhotoUpload(input){
  var file=input.files[0];if(!file)return;
  if(file.size>5*1024*1024){alert('Max file size is 5MB');input.value='';return;}
  var st=document.getElementById('upload-status');if(st)st.style.display='';
  var reader=new FileReader();
  reader.onload=function(e){
    fetch('/api/images/upload',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({imageData:e.target.result,imageName:file.name})})
    .then(function(){window.location.href='/?tab=dashboard&itab=messages';}).catch(function(){if(st)st.textContent='Upload failed';});
  };
  reader.readAsDataURL(file);
}
</script>`;
}

// ─── THREADS ──────────────────────────────────────────────────────────────────
function buildThreadsContent(uid) {
    const us  = getUserState(uid);
    const wl  = readWhitelist(uid);
    const tc  = readThreadConfig(uid);
    const activeLoops = Object.entries(us.loopEnabled||{}).filter(([,v])=>v).map(([k])=>k);
    const autoThreads = Object.entries(us.autoRespondEnabled||{}).filter(([,v])=>v).map(([k])=>k);
    const threadRows = [...new Set([...activeLoops,...autoThreads,...Object.keys(tc)])].map(tid=>`
<tr>
  <td class="td-m">${esc(tid)}</td>
  <td>${us.loopEnabled?.[tid]?`<span class="tag tag-g">ON</span>`:`<span class="tag tag-d">OFF</span>`}</td>
  <td>${us.autoRespondEnabled?.[tid]?`<span class="tag tag-g">ON</span>`:`<span class="tag tag-d">OFF</span>`}</td>
  <td><div style="display:flex;gap:5px;flex-wrap:wrap">
    ${!us.loopEnabled?.[tid]?`<form method="POST" action="/api/thread/startloop" style="margin:0"><input type="hidden" name="threadID" value="${esc(tid)}"><button class="btn btn-sm btn-r" style="font-size:11px;padding:4px 10px">Start Loop</button></form>`:`<form method="POST" action="/api/thread/stoploop" style="margin:0"><input type="hidden" name="threadID" value="${esc(tid)}"><button class="btn btn-sm btn-danger" style="font-size:11px;padding:4px 10px">Stop Loop</button></form>`}
  </div></td>
</tr>`).join("");
    const wlRows = wl.uids.map(u=>`<tr><td class="td-m">${esc(u)}</td><td><form method="POST" action="/api/whitelist/remove" style="margin:0"><input type="hidden" name="uid" value="${esc(u)}"><button class="btn btn-danger btn-xs">Remove</button></form></td></tr>`).join("");
    return `
<div class="box">
  <div class="bh"><span class="chip chip-g">LIVE</span><span class="bt">Thread Registry</span><span class="bm">${activeLoops.length} loops active</span></div>
  <table><thead><tr><th>Thread ID</th><th>Loop</th><th>Auto-Respond</th><th>Controls</th></tr></thead>
  <tbody>${threadRows||`<tr><td colspan="4" class="td-e">No active threads</td></tr>`}</tbody></table>
</div>
<div style="display:flex;gap:12px;margin-bottom:16px">
  <form method="POST" action="/api/thread/stopall" style="margin:0"><button class="btn btn-danger">Stop All Loops</button></form>
</div>
<div class="box">
  <div class="bh"><span class="chip ${wl.enabled?"chip-g":"chip-y"}">${wl.enabled?"ENABLED":"DISABLED"}</span><span class="bt">Whitelist</span>
    <form method="POST" action="/api/whitelist/toggle" style="margin:0;margin-left:auto"><button class="btn btn-sm btn-o">${wl.enabled?"Disable":"Enable"} Whitelist</button></form>
  </div>
  <div class="add-row">
    <form method="POST" action="/api/whitelist/add" style="display:flex;gap:10px;width:100%;margin:0">
      <input class="ai" name="uid" placeholder="Add Facebook UID..."><button class="btn-a" type="submit">Add</button>
    </form>
  </div>
  <table><thead><tr><th>User ID</th><th>Action</th></tr></thead>
  <tbody>${wlRows||`<tr><td colspan="2" class="td-e">Whitelist is empty</td></tr>`}</tbody></table>
</div>`;
}

// ─── CONFIG ───────────────────────────────────────────────────────────────────
function buildConfigContent(uid) {
    const cfg = readBotConfig(uid);
    const hasBanner = hasBannerUpload(uid);
    const b=(k)=>cfg[k]?'checked':'';
    return `
<div class="shd">${I.image} Banner Photo</div>
<div class="box">
  <div class="bh"><span class="chip chip-p">BANNER</span><span class="bt">!banner Command Photo</span><span class="bm">1 slot</span></div>
  <div style="padding:18px 20px">
    ${hasBanner?`<img class="banner-preview" src="/banner?t=${Date.now()}" alt="Current banner">`:`<div class="banner-empty-prev">No banner uploaded — !banner will use default URL</div>`}
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:4px">
      <label class="upload-btn-label" for="banner-file-input">${I.upload} ${hasBanner?"Change Banner":"Upload Banner"}<input type="file" id="banner-file-input" accept="image/*" style="display:none" onchange="handleBannerUpload(this)"></label>
      ${hasBanner?`<form method="POST" action="/api/banner/remove" style="margin:0"><button class="btn btn-danger btn-sm">Remove Banner</button></form>`:""}
    </div>
    <div class="fhint" style="margin-top:8px">Upload a photo and type <code style="color:var(--red3);font-size:11px">!banner</code> (no URL) to use this image as the group banner.</div>
  </div>
</div>
<div class="shd">${I.config} Bot Configuration</div>
<form method="POST" action="/api/config/save">
<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
<div>
  <div class="box" style="padding:18px 20px">
    <div class="bt" style="margin-bottom:14px">Loop Settings</div>
    <div class="fld"><label class="flbl">Loop Reaction Emoji</label><input class="fi" name="loopReact" value="${esc(cfg.loopReact||'😆')}"></div>
    <div class="fld"><label class="flbl">Loop Delay (seconds)</label><input class="fi" type="number" step="0.1" min="0.5" name="loopDelay" value="${cfg.loopDelay||1}"></div>
    <div class="fld"><label class="flbl">Image Probability (%)</label><input class="fi" type="number" min="0" max="100" name="imageProbability" value="${cfg.imageProbability||20}"></div>
    <div class="fld"><label class="flbl">Loop Mode</label><select class="fs" name="loopMode"><option value="sequential" ${cfg.loopMode==="sequential"?"selected":""}>Sequential</option><option value="shuffle" ${cfg.loopMode==="shuffle"?"selected":""}>Shuffle</option></select></div>
    <div class="fld"><label class="flbl">Max Loop Count (0=unlimited)</label><input class="fi" type="number" min="0" name="maxLoopCount" value="${cfg.maxLoopCount||0}"></div>
    <div class="fld"><label class="flbl">Auto Stop (minutes, 0=off)</label><input class="fi" type="number" min="0" name="autoStopMinutes" value="${cfg.autoStopMinutes||0}"></div>
    <div class="fld"><label class="flbl">Loop Start Message</label><input class="fi" name="loopStartMsg" value="${esc(cfg.loopStartMsg||'')}"></div>
    <div class="fld"><label class="flbl">Loop Stop Message</label><input class="fi" name="loopStopMsg" value="${esc(cfg.loopStopMsg||'')}"></div>
  </div>
</div>
<div>
  <div class="box" style="padding:18px 20px">
    <div class="bt" style="margin-bottom:14px">Features</div>
    <label class="tr-row"><input type="checkbox" class="tck" name="reactOnlyMode" ${b('reactOnlyMode')}><span class="ttr"><span class="tth"></span></span>React Only Mode (no text)</label>
    <label class="tr-row"><input type="checkbox" class="tck" name="loopSilentMode" ${b('loopSilentMode')}><span class="ttr"><span class="tth"></span></span>Loop Silent Mode</label>
    <label class="tr-row"><input type="checkbox" class="tck" name="silentMode" ${b('silentMode')}><span class="ttr"><span class="tth"></span></span>Auto-Respond Silent</label>
    <label class="tr-row"><input type="checkbox" class="tck" name="autoSeenEnabled" ${b('autoSeenEnabled')}><span class="ttr"><span class="tth"></span></span>Auto Mark Seen</label>
    <label class="tr-row"><input type="checkbox" class="tck" name="typingSimulate" ${b('typingSimulate')}><span class="ttr"><span class="tth"></span></span>Simulate Typing</label>
    <label class="tr-row"><input type="checkbox" class="tck" name="greetNewMembers" ${b('greetNewMembers')}><span class="ttr"><span class="tth"></span></span>Greet New Members</label>
    <div class="fld" style="margin-top:10px"><label class="flbl">Greet Message</label><input class="fi" name="greetMsg" value="${esc(cfg.greetMsg||'')}"></div>
    <div class="fld"><label class="flbl">TTS Language</label><select class="fs" name="ttsLang"><option value="tl" ${cfg.ttsLang==="tl"?"selected":""}>Filipino (tl)</option><option value="en" ${cfg.ttsLang==="en"?"selected":""}>English (en)</option><option value="ja" ${cfg.ttsLang==="ja"?"selected":""}>Japanese (ja)</option><option value="ko" ${cfg.ttsLang==="ko"?"selected":""}>Korean (ko)</option><option value="zh" ${cfg.ttsLang==="zh"?"selected":""}>Chinese (zh)</option></select></div>
    <label class="tr-row"><input type="checkbox" class="tck" name="autoReactEnabled" ${b('autoReactEnabled')}><span class="ttr"><span class="tth"></span></span>Auto React to Messages</label>
    <div class="fld" style="margin-top:10px"><label class="flbl">Auto React Emoji</label><input class="fi" name="autoReactEmoji" value="${esc(cfg.autoReactEmoji||'😆')}"></div>
  </div>
  <div class="box" style="padding:18px 20px">
    <div class="bt" style="margin-bottom:14px">Anti-Spam</div>
    <label class="tr-row"><input type="checkbox" class="tck" name="antiSpamEnabled" ${b('antiSpamEnabled')}><span class="ttr"><span class="tth"></span></span>Enable Anti-Spam</label>
    <div class="fld" style="margin-top:10px"><label class="flbl">Max Messages</label><input class="fi" type="number" min="1" name="antiSpamMaxMsg" value="${cfg.antiSpamMaxMsg||5}"></div>
    <div class="fld"><label class="flbl">Window (seconds)</label><input class="fi" type="number" min="1" name="antiSpamWindowSec" value="${cfg.antiSpamWindowSec||10}"></div>
  </div>
</div>
</div>
<button class="btn btn-r" type="submit">Save Configuration</button>
</form>
<script>
function handleBannerUpload(input){
  var file=input.files[0];if(!file)return;
  if(file.size>5*1024*1024){alert('Max file size is 5MB');input.value='';return;}
  var reader=new FileReader();
  reader.onload=function(e){
    fetch('/api/banner/upload',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bannerData:e.target.result})})
    .then(function(){window.location.href='/?tab=dashboard&itab=config';});
  };
  reader.readAsDataURL(file);
}
</script>`;
}

// ─── COOKIE ───────────────────────────────────────────────────────────────────
function buildCookieContent(uid) {
    const slots = getFbstateFiles(uid);
    const slotOpts = ["fbstate.json","fbstate2.json","fbstate3.json"].map(s=>`<option value="${s}" ${slots.includes(s)?'style="color:var(--fg)"':""} >${s}${slots.includes(s)?" ✓":""}</option>`).join("");
    return `
<div class="box">
  <div class="bh"><span class="chip chip-g">ACTIVE</span><span class="bt">Cookie Slots</span><span class="bm">${slots.length} connected</span></div>
  <table><thead><tr><th>Slot</th><th>Status</th></tr></thead><tbody>
    ${["fbstate.json","fbstate2.json","fbstate3.json"].map(s=>`<tr><td class="td-m">${s}</td><td>${slots.includes(s)?`<span class="tag tag-g">Connected</span>`:`<span class="tag tag-d">Empty</span>`}</td></tr>`).join("")}
  </tbody></table>
</div>
<div class="box">
  <div class="bh"><span class="chip">SETUP</span><span class="bt">Paste Cookie</span></div>
  <div style="padding:20px">
    <form method="POST" action="/api/cookie/slot">
      <div class="fld"><label class="flbl">Cookie Slot</label><select class="fs" name="slot">${slotOpts}</select></div>
      <div class="fld"><label class="flbl">fbstate.json Content</label><textarea class="ck-ta" name="cookie" rows="6" placeholder='[{"key":"c_user","value":"100xxx","domain":".facebook.com",...},...]' required></textarea></div>
      <button class="btn btn-r" type="submit">Connect Bot</button>
    </form>
  </div>
</div>
<div class="box" style="padding:18px 20px">
  <div class="bt" style="margin-bottom:14px">How to get your cookie</div>
  <div class="steps-g">
    <div class="step"><div class="snum">1</div><div class="stxt">Install <b>c3c-ufc-utility</b> extension on Chrome</div></div>
    <div class="step"><div class="snum">2</div><div class="stxt">Log in to <b>facebook.com</b> in your browser</div></div>
    <div class="step"><div class="snum">3</div><div class="stxt">Click extension → <b>Export as JSON</b></div></div>
    <div class="step"><div class="snum">4</div><div class="stxt">Paste the JSON above and click Connect Bot</div></div>
  </div>
</div>`;
}

// ─── CUSTOM COMMANDS ──────────────────────────────────────────────────────────
function buildCustomCmdsContent(uid) {
    const cmds = readCustomCommands(uid);
    const rows = cmds.map((c,i)=>`<tr><td class="td-m">${esc(c.cmd||"")}</td><td style="color:var(--off)">${esc(c.reply||"")}</td><td><form method="POST" action="/api/cmds/remove" style="margin:0"><input type="hidden" name="index" value="${i}"><button class="btn btn-danger btn-xs">Remove</button></form></td></tr>`).join("");
    return `
<div class="box">
  <div class="bh"><span class="chip">CUSTOM</span><span class="bt">Custom Commands</span><span class="bm">${cmds.length} commands</span></div>
  <div class="add-row" style="flex-direction:column;align-items:stretch;gap:10px">
    <form method="POST" action="/api/cmds/add" style="display:grid;grid-template-columns:1fr 2fr auto;gap:10px;margin:0">
      <input class="ai" name="cmd" placeholder="!command">
      <input class="ai" name="reply" placeholder="Bot reply...">
      <button class="btn-a" type="submit">Add</button>
    </form>
  </div>
  <table><thead><tr><th>Command</th><th>Reply</th><th>Action</th></tr></thead>
  <tbody>${rows||`<tr><td colspan="3" class="td-e">No custom commands yet</td></tr>`}</tbody></table>
</div>`;
}

// ─── COMMANDS REFERENCE ───────────────────────────────────────────────────────
function buildCommandsContent(uid) {
    const sections = [
        {title:"Loop",color:"var(--red2)",cmds:[{n:".",d:"Toggle loop on/off in any chat"},{n:". <uid/name>",d:"Toggle PM loop with a user"},{n:"!stop",d:"Stop loop in current thread"},{n:"!looppm <uid>",d:"Start PM loop with UID"},{n:"!stoppm <uid>",d:"Stop PM loop with UID"},{n:"!schedule <sec> <msg>",d:"Send message after delay"}]},
        {title:"Auto-Respond",color:"var(--gold)",cmds:[{n:"!on",d:"Enable auto-respond in group"},{n:"!off",d:"Disable auto-respond"},{n:"!mute",d:"Mute auto-respond (keep enabled)"},{n:"!unmute",d:"Unmute auto-respond"},{n:"!broadcast <msg>",d:"Send to all auto-respond threads"}]},
        {title:"Group Tools",color:"var(--dim)",cmds:[{n:"!nn <name>",d:"Set nickname for all members"},{n:"!nn1 <uid> <name>",d:"Set nickname for one member"},{n:"!clearnn",d:"Clear all nicknames"},{n:"!cg <name>",d:"Lock group name"},{n:"!uncg",d:"Unlock group name"},{n:"!banner [url]",d:"Set &amp; lock group banner"},{n:"!unbanner",d:"Unlock banner"},{n:"!kick <uid>",d:"Remove member from group"},{n:"!add <uid>",d:"Add member to group"},{n:"!promote <uid>",d:"Promote to admin"},{n:"!demote <uid>",d:"Remove admin"},{n:"!emoji <emoji>",d:"Change thread emoji"},{n:"!color <name>",d:"Change thread color"},{n:"!freeze",d:"Freeze group"},{n:"!unfreeze",d:"Unfreeze group"},{n:"!gmute <uid>",d:"Mute a specific member"},{n:"!gunmute <uid>",d:"Unmute a member"},{n:"!perms <uid> <time>",d:"Give temp command access"},{n:"!revoke [uid]",d:"Revoke temp permissions"},{n:"!forward <tid> <msg>",d:"Forward message to thread"},{n:"!lock",d:"Show lock status"},{n:"!members",d:"List group members"},{n:"!antirestrict",d:"Toggle anti-restrict mode"}]},
        {title:"Voice & Music",color:"var(--dim)",cmds:[{n:"!vm <text>",d:"Send TTS as chipmunk voice"},{n:"!vmpm <uid> <text>",d:"Send TTS to a PM"},{n:"!p <song>",d:"Search YouTube and send audio"},{n:"!p <youtube url>",d:"Send YouTube audio directly"}]},
        {title:"Tools",color:"var(--ok)",cmds:[{n:"!say <text>",d:"Send a message"},{n:"!spam <n> <text>",d:"Send message n times"},{n:"!count",d:"Count from 1 to 20"},{n:"!react <emoji>",d:"React to replied message"},{n:"!seen",d:"Mark thread as read"},{n:"!id",d:"Get sender ID of replied message"},{n:"!myid",d:"Get your own ID"},{n:"!info",d:"Get thread info"},{n:"!status",d:"Bot status in thread"},{n:"!test",d:"Ping the bot"},{n:"!gp [url/off]",d:"Lock profile picture"}]},
        {title:"Fun",color:"var(--gold)",cmds:[{n:"!flip",d:"Flip a coin"},{n:"!roll [n]",d:"Roll dice (default d6)"},{n:"!8ball <question>",d:"Ask the magic 8-ball"},{n:"!pick a|b|c",d:"Pick a random option"},{n:"!reverse <text>",d:"Reverse text"},{n:"!shout <text>",d:"Shout text with spaces"},{n:"!mock <text>",d:"mOcK tExT"},{n:"!clap <text>",d:"Add claps between words"},{n:"!timer <sec>",d:"Set a countdown timer"},{n:"!repeat <n> <text>",d:"Repeat text n times"}]},
    ];
    return `
<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px">
${sections.map(s=>`
<div class="box" style="margin-bottom:0">
  <div class="bh"><span class="chip" style="color:${s.color};border-color:${s.color}40;background:${s.color}18">${s.title.toUpperCase()}</span><span class="bt">${s.title}</span></div>
  <div class="cmd-section" style="padding:12px 16px">
    <div class="cmd-grid">${s.cmds.map(c=>`<div class="cmd-item"><div class="cmd-name">${c.n}</div><div class="cmd-desc">${c.d}</div></div>`).join("")}</div>
  </div>
</div>`).join("")}
</div>`;
}

// ─── TEMP MAIL ────────────────────────────────────────────────────────────────
function buildTempMailContent(uid) {
    return `
<style>
.tm-grid{display:grid;grid-template-columns:380px 1fr;gap:18px;align-items:start;}
@media(max-width:900px){.tm-grid{grid-template-columns:1fr;}}
.tm-addr-wrap{position:relative;background:var(--g1);border:1px solid var(--edge);border-radius:12px;padding:16px 18px;margin:14px 0;}
.tm-addr{font-family:'Courier New',monospace;font-size:16px;font-weight:700;color:var(--red3);letter-spacing:.04em;word-break:break-all;line-height:1.4;}
.tm-addr-ph{font-size:13px;color:var(--gray2);font-style:italic;}
.tm-copy-btn{position:absolute;top:12px;right:12px;background:var(--g2);border:1px solid var(--edge);color:var(--red2);border-radius:8px;padding:5px 10px;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit;transition:all .2s;display:flex;align-items:center;gap:5px;}
.tm-copy-btn:hover{background:var(--edge);box-shadow:0 0 12px var(--edge);}
.tm-copy-btn.ok{color:var(--fg);border-color:var(--edge);background:var(--g1);}
.tm-gen-btn{width:100%;padding:12px;background:linear-gradient(135deg,var(--red),var(--red-dim));border:none;color:var(--onpri);border-radius:11px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;transition:all .22s;box-shadow:0 4px 22px var(--edge);display:flex;align-items:center;justify-content:center;gap:8px;}
.tm-gen-btn:hover{box-shadow:0 4px 36px var(--outline);transform:translateY(-1px);}
.tm-gen-btn:disabled{opacity:.55;cursor:not-allowed;transform:none;}
.tm-stat-row{display:flex;align-items:center;gap:10px;margin-top:10px;flex-wrap:wrap;}
.tm-stat{font-size:11px;padding:3px 10px;border-radius:20px;font-weight:600;}
.tm-stat-ok{background:var(--g2);color:var(--fg);border:1px solid var(--edge);}
.tm-stat-warn{background:var(--gold-soft);color:var(--gold);border:1px solid var(--gold-edge);}
.tm-stat-err{background:var(--g2);color:var(--gold);border:1px solid var(--edge);}
.tm-stat-gray{background:var(--g1);color:var(--gray);border:1px solid var(--border);}
.tm-panel-head{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--border);}
.tm-panel-title{font-size:13px;font-weight:700;color:var(--white);}
.tm-refresh-btn{background:none;border:1px solid var(--border2);color:var(--gray);border-radius:8px;padding:5px 11px;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit;transition:all .2s;display:flex;align-items:center;gap:6px;}
.tm-refresh-btn:hover{border-color:var(--red2);color:var(--red3);box-shadow:0 0 10px var(--g2);}
.tm-refresh-btn:disabled{opacity:.45;cursor:not-allowed;}
.tm-inbox{max-height:420px;overflow-y:auto;}
.tm-inbox-item{padding:13px 18px;border-bottom:1px solid var(--g1);cursor:pointer;transition:background .15s;position:relative;}
.tm-inbox-item:hover{background:var(--g1);}
.tm-inbox-item.unread::before{content:'';position:absolute;left:6px;top:50%;transform:translateY(-50%);width:5px;height:5px;border-radius:50%;background:var(--red2);box-shadow:0 0 6px var(--red);}
.tm-inbox-from{font-size:12px;font-weight:700;color:var(--off);margin-bottom:2px;}
.tm-inbox-subj{font-size:13px;color:var(--white);font-weight:500;margin-bottom:3px;}
.tm-inbox-date{font-size:10.5px;color:var(--gray2);}
.tm-inbox-empty{padding:40px 20px;text-align:center;color:var(--gray2);}
.tm-inbox-empty-ico{font-size:32px;margin-bottom:10px;opacity:.4;}
.tm-inbox-empty-txt{font-size:12.5px;}
.tm-inbox-empty-sub{font-size:11px;color:var(--gray2);margin-top:4px;opacity:.7;}
.tm-msg-view{background:var(--card);border:1px solid var(--border);border-radius:14px;margin-top:18px;overflow:hidden;animation:fadeUp .25s ease;}
@keyframes fadeUp{from{opacity:0;transform:translateY(10px);}to{opacity:1;transform:translateY(0);}}
.tm-msg-head{padding:14px 20px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px;background:var(--g1);}
.tm-msg-subj{font-size:13.5px;font-weight:700;color:var(--white);flex:1;}
.tm-msg-close{background:none;border:1px solid var(--border2);color:var(--gray);border-radius:8px;padding:5px 11px;font-size:11px;cursor:pointer;font-family:inherit;transition:all .2s;}
.tm-msg-close:hover{border-color:var(--red2);color:var(--red3);}
.tm-msg-from{font-size:11px;color:var(--gray);padding:10px 20px;border-bottom:1px solid var(--border);background:var(--g2);}
.tm-msg-body{padding:18px 20px;font-size:12.5px;color:var(--off);white-space:pre-wrap;line-height:1.7;max-height:340px;overflow-y:auto;font-family:'Courier New',monospace;}
.tm-auto-row{display:flex;align-items:center;gap:8px;padding:10px 18px;border-top:1px solid var(--border);background:var(--g1);}
.tm-countdown{font-size:11px;color:var(--gray2);margin-left:auto;}
.tm-spin{display:inline-block;width:13px;height:13px;border:2px solid var(--g2);border-top:2px solid var(--red);border-radius:50%;animation:spin .7s linear infinite;vertical-align:middle;margin-right:4px;}
</style>

<div class="hero">
  <div class="hero-in">
    <div class="hero-l">
      <div class="hero-ic">${I.mail}</div>
      <div>
        <div class="hero-title">Temp Mail <span class="hero-ver">BUILT-IN</span></div>
        <div class="hero-desc">Disposable email addresses powered by our own API endpoint. No sign-up, no tracking.</div>
      </div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <div class="pill p-on"><i></i> API Active</div>
      <div class="pill p-warn"><i></i> Ephemeral</div>
    </div>
  </div>
</div>

<div class="tm-grid">
  <!-- Left: Generate -->
  <div>
    <div class="box">
      <div class="bh"><span class="chip chip-g">GENERATE</span><span class="bt">New Temp Email</span></div>
      <div style="padding:18px 20px">
        <div style="font-size:11.5px;color:var(--gray);margin-bottom:12px;line-height:1.6;">Click generate to create a fresh disposable address. Emails arrive in seconds.</div>
        <div class="tm-addr-wrap">
          <div id="tmAddr" class="tm-addr-ph">No address yet</div>
          <button class="tm-copy-btn" id="tmCopyBtn" onclick="copyTmEmail()" style="display:none">
            <svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            Copy
          </button>
        </div>
        <button class="tm-gen-btn" id="tmGenBtn" onclick="generateTmEmail()">
          <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
          Generate Email
        </button>
        <div class="tm-stat-row" id="tmStatRow" style="display:none!important"></div>
      </div>
    </div>

    <div class="box" style="margin-top:0">
      <div class="bh"><span class="chip">INFO</span><span class="bt">How It Works</span></div>
      <div style="padding:14px 20px;display:flex;flex-direction:column;gap:10px">
        ${[
          ["1","Generate","Click Generate to get a fresh disposable address from 1secmail.com."],
          ["2","Use It","Paste your temp email anywhere you need to register."],
          ["3","Receive","Emails appear in your inbox within seconds."],
          ["4","Read","Click any email to read its full content."],
        ].map(([n,t,d])=>`
        <div style="display:flex;gap:12px;align-items:flex-start">
          <div style="width:22px;height:22px;border-radius:6px;background:var(--g2);border:1px solid var(--edge);color:var(--red2);font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;flex-shrink:0">${n}</div>
          <div><div style="font-size:12px;font-weight:700;color:var(--off)">${t}</div><div style="font-size:11px;color:var(--gray);margin-top:2px">${d}</div></div>
        </div>`).join("")}
      </div>
    </div>
  </div>

  <!-- Right: Inbox -->
  <div class="box" style="overflow:hidden">
    <div class="tm-panel-head">
      <span class="tm-panel-title">${I.mail} Inbox</span>
      <div style="display:flex;align-items:center;gap:8px">
        <span id="tmInboxCount" class="tm-stat tm-stat-gray">0 messages</span>
        <button class="tm-refresh-btn" id="tmRefreshBtn" onclick="refreshTmInbox()">
          ${I.refresh} Refresh
        </button>
      </div>
    </div>
    <div class="tm-inbox" id="tmInboxList">
      <div class="tm-inbox-empty">
        <div class="tm-inbox-empty-ico">📭</div>
        <div class="tm-inbox-empty-txt">No inbox yet</div>
        <div class="tm-inbox-empty-sub">Generate an email address first</div>
      </div>
    </div>
    <div class="tm-auto-row">
      <label class="tr-row" style="padding:0;gap:7px;margin:0">
        <input type="checkbox" class="tck" id="tmAutoRef" onchange="toggleTmAutoRef()">
        <span class="ttr"><span class="tth"></span></span>
        <span style="font-size:11.5px;color:var(--gray)">Auto-refresh</span>
      </label>
      <span style="font-size:11px;color:var(--gray2)">every 10s</span>
      <span class="tm-countdown" id="tmCountdown" style="display:none"></span>
    </div>
  </div>
</div>

<div id="tmMsgView" style="display:none" class="tm-msg-view">
  <div class="tm-msg-head">
    <span class="chip chip-b">MESSAGE</span>
    <span class="tm-msg-subj" id="tmMsgSubject">—</span>
    <button class="tm-msg-close" onclick="closeTmMsg()">✕ Close</button>
  </div>
  <div class="tm-msg-from" id="tmMsgFrom"></div>
  <div class="tm-msg-body" id="tmMsgBody">Loading...</div>
</div>

<script>
var _tmLogin=null,_tmDomain=null,_tmAddr=null,_tmAutoTimer=null,_tmCountTimer=null,_tmCountVal=10;

function escH(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}

function setTmStatus(text,cls){
  var r=document.getElementById('tmStatRow');
  if(!text){r.style.setProperty('display','none','important');return;}
  r.style.removeProperty('display');
  r.innerHTML='<span class="tm-stat '+cls+'">'+escH(text)+'</span>';
}

function generateTmEmail(){
  var btn=document.getElementById('tmGenBtn');
  btn.disabled=true;
  btn.innerHTML='<span class="tm-spin"></span> Generating...';
  document.getElementById('tmAddr').className='tm-addr-ph';
  document.getElementById('tmAddr').textContent='Generating address...';
  document.getElementById('tmCopyBtn').style.display='none';
  setTmStatus('Connecting to mail server...','tm-stat-warn');
  closeTmMsg();

  fetch('/api/tempmail/generate',{method:'POST'}).then(r=>r.json()).then(d=>{
    btn.disabled=false;
    btn.innerHTML='<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg> Regenerate';
    if(d.error){
      document.getElementById('tmAddr').textContent='Failed: '+d.error;
      setTmStatus('Error: '+d.error,'tm-stat-err');
      return;
    }
    _tmAddr=d.address;_tmLogin=d.login;_tmDomain=d.domain;
    var el=document.getElementById('tmAddr');
    el.className='tm-addr';
    el.textContent=d.address;
    document.getElementById('tmCopyBtn').style.display='flex';
    setTmStatus('Active — ready to receive mail','tm-stat-ok');
    refreshTmInbox();
  }).catch(e=>{
    btn.disabled=false;
    btn.innerHTML='<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg> Generate Email';
    setTmStatus('Network error','tm-stat-err');
  });
}

function copyTmEmail(){
  if(!_tmAddr)return;
  navigator.clipboard&&navigator.clipboard.writeText(_tmAddr).then(()=>{
    var btn=document.getElementById('tmCopyBtn');
    btn.classList.add('ok');
    btn.innerHTML='<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg> Copied!';
    setTimeout(()=>{btn.classList.remove('ok');btn.innerHTML='<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy';},2000);
  });
}

function refreshTmInbox(){
  if(!_tmLogin){setTmStatus('Generate an email first','tm-stat-warn');return;}
  var btn=document.getElementById('tmRefreshBtn');
  if(btn){btn.disabled=true;btn.innerHTML='<span class="tm-spin"></span> Refreshing...';}
  fetch('/api/tempmail/inbox?login='+encodeURIComponent(_tmLogin)+'&domain='+encodeURIComponent(_tmDomain)).then(r=>r.json()).then(d=>{
    if(btn){btn.disabled=false;btn.innerHTML='${I.refresh.replace(/'/g,"\\'")} Refresh';}
    var el=document.getElementById('tmInboxList');
    var cnt=document.getElementById('tmInboxCount');
    if(d.error){
      cnt.className='tm-stat tm-stat-err';cnt.textContent='Error';
      el.innerHTML='<div class="tm-inbox-empty"><div class="tm-inbox-empty-txt" style="color:var(--gold)">'+escH(d.error)+'</div></div>';
      return;
    }
    var msgs=d.messages||[];
    cnt.className='tm-stat '+(msgs.length?'tm-stat-ok':'tm-stat-gray');
    cnt.textContent=msgs.length+' message'+(msgs.length!==1?'s':'');
    if(!msgs.length){
      el.innerHTML='<div class="tm-inbox-empty"><div class="tm-inbox-empty-ico">📭</div><div class="tm-inbox-empty-txt">Inbox empty</div><div class="tm-inbox-empty-sub">Waiting for incoming mail...</div></div>';
      return;
    }
    el.innerHTML=msgs.map(function(m,i){
      var id=JSON.stringify(m.id);
      var subj=JSON.stringify(m.subject||'(no subject)');
      var from=JSON.stringify(m.from||'Unknown');
      return '<div class="tm-inbox-item unread" onclick="viewTmMsg('+id+','+subj+','+from+')">'
        +'<div class="tm-inbox-from">'+escH(m.from||'Unknown')+'</div>'
        +'<div class="tm-inbox-subj">'+escH(m.subject||'(no subject)')+'</div>'
        +'<div class="tm-inbox-date">'+escH(m.date||'')+'</div>'
        +'</div>';
    }).join('');
  }).catch(()=>{
    if(btn){btn.disabled=false;btn.innerHTML='${I.refresh.replace(/'/g,"\\'")} Refresh';}
    document.getElementById('tmInboxCount').className='tm-stat tm-stat-err';
    document.getElementById('tmInboxCount').textContent='Failed';
  });
}

function viewTmMsg(id,subject,from){
  document.getElementById('tmMsgView').style.display='';
  document.getElementById('tmMsgSubject').textContent=subject;
  document.getElementById('tmMsgFrom').textContent='From: '+from;
  document.getElementById('tmMsgBody').textContent='Loading message...';
  document.getElementById('tmMsgView').scrollIntoView({behavior:'smooth',block:'start'});
  fetch('/api/tempmail/message?login='+encodeURIComponent(_tmLogin)+'&domain='+encodeURIComponent(_tmDomain)+'&id='+encodeURIComponent(id)).then(r=>r.json()).then(d=>{
    document.getElementById('tmMsgBody').textContent=d.body||d.text||'(empty message)';
  }).catch(()=>{document.getElementById('tmMsgBody').textContent='Failed to load message.';});
}

function closeTmMsg(){
  document.getElementById('tmMsgView').style.display='none';
}

function toggleTmAutoRef(){
  var chk=document.getElementById('tmAutoRef');
  var cd=document.getElementById('tmCountdown');
  if(chk.checked){
    _tmCountVal=10;
    cd.style.display='';
    cd.textContent='Next in '+_tmCountVal+'s';
    _tmAutoTimer=setInterval(function(){
      _tmCountVal--;
      if(_tmCountVal<=0){_tmCountVal=10;refreshTmInbox();}
      cd.textContent='Next in '+_tmCountVal+'s';
    },1000);
  } else {
    clearInterval(_tmAutoTimer);_tmAutoTimer=null;
    cd.style.display='none';
  }
}
</script>`;
}

// ─── DASHBOARD CONTENT ────────────────────────────────────────────────────────
function buildDashboardContent(uid, innerTab) {
    const it = innerTab==="loop"?"messages":innerTab;
    const tabs = [
        {id:"overview",  label:"Overview",      icon:I.grid},
        {id:"messages",  label:"Loop Queue",     icon:I.msg},
        {id:"threads",   label:"Threads",        icon:I.threads},
        {id:"config",    label:"Config",         icon:I.config},
        {id:"cookie",    label:"Cookie",         icon:I.cookie},
        {id:"cmds",      label:"Custom Cmds",    icon:I.terminal},
        {id:"commands",  label:"Commands",       icon:I.book},
    ];
    const tabBar = `<div class="itabs-outer" id="itabsOuter"><div id="itabPill"></div>${tabs.map(t=>`<div class="itab${it===t.id?" act":""}" onclick="location='/?tab=dashboard&itab=${t.id}'">${t.icon} ${t.label}</div>`).join("")}</div><script>(function(){var act=document.querySelector('.itab.act');var outer=document.getElementById('itabsOuter');var pill=document.getElementById('itabPill');if(!act||!outer||!pill)return;function pl(){var or=outer.getBoundingClientRect();var ar=act.getBoundingClientRect();pill.style.cssText='left:'+(ar.left-or.left)+'px;top:'+(ar.top-or.top)+'px;width:'+ar.width+'px;height:'+ar.height+'px;opacity:1;';}requestAnimationFrame(function(){pl();});window.addEventListener('resize',pl);})();<\/script>`;
    let content="";
    if (it==="overview")  content=buildOverviewContent(uid);
    else if (it==="messages") content=buildMessagesContent(uid);
    else if (it==="threads")  content=buildThreadsContent(uid);
    else if (it==="config")   content=buildConfigContent(uid);
    else if (it==="cookie")   content=buildCookieContent(uid);
    else if (it==="cmds")     content=buildCustomCmdsContent(uid);
    else if (it==="commands") content=buildCommandsContent(uid);
    else content=buildOverviewContent(uid);
    return tabBar+content;
}

// ─── ACCOUNT ──────────────────────────────────────────────────────────────────
function buildAccountContent(uid) {
    const us  = getUserState(uid);
    const acct= getAccountInfo(uid);
    const av  = avatarFor(uid);
    const alerts=(us.alerts||[]).slice(0,20);
    const alertHtml=alerts.length?alerts.map(a=>`<div class="lr lr-${a.type}"><span class="lt">${esc(a.time||"")}</span><span class="ll">${(a.type||"").toUpperCase()}</span><span class="lm">${esc((a.message||"").slice(0,120))}</span></div>`).join(""):
        `<div style="padding:22px;text-align:center;color:var(--dim);font-size:12px">No alerts logged</div>`;
    const userObj = auth.getUser(uid) || {};
    return `
<div class="hero">
  <div class="hero-in">
    <div class="hero-l">
      ${avatarHtml(av.pic, av.name || us.botName, "av av-lg")}
      <div>
        <div class="hero-title">${esc(av.name || us.botName || "Connected Account")}</div>
        <div class="hero-desc">${av.fbUid ? `Graph API ID: <code style="color:var(--cyan);font-family:var(--f-mono)">${esc(av.fbUid)}</code>` : "No Facebook ID detected"} &bull; Internal ID: <code style="font-family:var(--f-mono)">${esc(uid)}</code></div>
      </div>
    </div>
  </div>
</div>

<div class="sg" style="grid-template-columns:repeat(3,1fr)">
  <div class="sc"><div class="sc-glow gc-r"></div><div class="sc-ico ci-r">${I.user}</div><div class="sc-val">${esc(av.name || us.botName || "—")}</div><div class="sc-lbl">Account Identity</div></div>
  <div class="sc"><div class="sc-glow gc-w"></div><div class="sc-ico ci-w"><svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg></div><div class="sc-val" style="font-size:20px;font-family:var(--f-mono)">${esc(av.fbUid || "—")}</div><div class="sc-lbl">Facebook UID</div></div>
  <div class="sc"><div class="sc-glow gc-o"></div><div class="sc-ico ci-o">${I.clock}</div><div class="sc-val">${getUptime(uid)}</div><div class="sc-lbl">Uptime</div></div>
</div>

<div class="box" style="padding:20px 24px">
  <div class="bt" style="margin-bottom:14px">Network &amp; Device Identity</div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
    <div style="font-size:12px;color:var(--dim)">Network IP</div><div style="font-size:12px;font-family:var(--f-mono)">${esc(userObj.ip||"—")}</div>
    <div style="font-size:12px;color:var(--dim)">User Agent</div><div style="font-size:12px;color:var(--dim);word-break:break-all">${esc((userObj.userAgent||"—").slice(0,90))}</div>
    <div style="font-size:12px;color:var(--dim)">Last Heartbeat</div><div style="font-size:12px">${userObj.lastSeen?new Date(userObj.lastSeen).toLocaleString():"—"}</div>
    <div style="font-size:12px;color:var(--dim)">Operator ID</div><div style="font-size:12px;font-family:var(--f-mono)">${esc(uid)}</div>
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip chip-y">ALERTS</span><span class="bt">System Health Feed</span><span class="bm">${alerts.length} alerts</span></div>
  <div class="la">${alertHtml}</div>
</div>`;
}

// ─── PROFILE GUARD ────────────────────────────────────────────────────────────
function buildProfileGuardContent(uid) {
    function readGuardEnabled(uid) {
        try {
            const s = JSON.parse(fs.readFileSync(uFile(uid, "bot_state.json"), "utf8"));
            return s.profileGuardEnabled || false;
        } catch(_) { return false; }
    }
    const isActive = readGuardEnabled(uid);
    return `
<div class="hero"><div class="hero-in">
  <div class="hero-l">
    <div class="hero-ic">${I.guardPic}</div>
    <div>
      <div class="hero-title">Profile Guard</div>
      <div class="hero-desc">Facebook's official profile shield — prevents others from screenshotting or downloading your profile picture</div>
    </div>
  </div>
  <div class="st-badge ${isActive?"st-on":"st-off"}"><span class="st-dot"></span>${isActive?"Active":"Inactive"}</div>
</div></div>

<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px">
  <div class="box" style="padding:22px 24px">
    <div class="bt" style="margin-bottom:18px">Toggle Profile Guard</div>
    <div style="display:flex;flex-direction:column;gap:12px">
      <p style="font-size:12.5px;color:var(--gray);line-height:1.7;">
        When enabled, Facebook places an official shield on your profile picture. Others cannot screenshot, download, or share it. This uses Facebook's own <b>IsShieldedSetMutation</b> API.
      </p>
      ${!isActive
        ? `<form method="POST" action="/api/profileguard/enable"><button class="btn btn-r" type="submit">${I.guardPic} Enable Profile Guard</button></form>`
        : `<form method="POST" action="/api/profileguard/disable"><button class="btn btn-danger" type="submit">Disable Profile Guard</button></form>`
      }
    </div>
  </div>
  <div class="box" style="padding:22px 24px">
    <div class="bt" style="margin-bottom:14px">How It Works</div>
    <div class="steps-g">
      <div class="step"><div class="snum">1</div><div class="stxt">Click <b>Enable Profile Guard</b> to activate Facebook's official profile picture shield.</div></div>
      <div class="step"><div class="snum">2</div><div class="stxt">The shield is restored automatically whenever your bot reconnects to Facebook.</div></div>
      <div class="step"><div class="snum">3</div><div class="stxt">You can also use <code style="font-family:monospace;color:var(--off)">!gp on</code> or <code style="font-family:monospace;color:var(--off)">!gp off</code> directly in any chat (admin only).</div></div>
      <div class="step"><div class="snum">4</div><div class="stxt">This is Facebook's real built-in feature — not a workaround.</div></div>
    </div>
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip">STATUS</span><span class="bt">Current Guard Status</span></div>
  <div style="padding:20px 22px;display:flex;flex-direction:column;gap:10px">
    <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid var(--border)">
      <span style="color:var(--gray);font-size:12px">Guard Active</span>
      <span class="tag ${isActive?"tag-g":"tag-d"}">${isActive ? "YES" : "NO"}</span>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid var(--border)">
      <span style="color:var(--gray);font-size:12px">API Used</span>
      <span style="font-size:12px;color:var(--off);font-family:monospace">IsShieldedSetMutation (FB GraphQL)</span>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0">
      <span style="color:var(--gray);font-size:12px">Command</span>
      <span style="font-size:12px;color:var(--off);font-family:monospace">!gp on  /  !gp off</span>
    </div>
  </div>
</div>`;
}

// ─── ABOUT ────────────────────────────────────────────────────────────────────
function buildAboutContent() {
    return `
<div class="hero"><div class="hero-in">
  <div class="hero-l">
    <div class="hero-ic">${I.bot}</div>
    <div>
      <div class="hero-title">Dummyl Bot <span class="hero-ver">v2.4</span></div>
      <div class="hero-desc">Facebook Messenger Automation Platform</div>
    </div>
  </div>
</div></div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
  <div class="box" style="padding:22px 24px">
    <div class="bt" style="margin-bottom:14px">Developer</div>
    <div style="display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;justify-content:space-between"><span style="color:var(--gray);font-size:12px">Name</span><span style="font-size:12.5px;color:var(--off)">Kyle Gaspari (cozy)</span></div>
      <div style="display:flex;justify-content:space-between"><span style="color:var(--gray);font-size:12px">FB Dev ID</span><span style="font-size:12px;color:var(--off);font-family:monospace">61585831139336</span></div>
      <div style="display:flex;justify-content:space-between"><span style="color:var(--gray);font-size:12px">Bot Prefix</span><span style="font-size:13px;color:var(--red2);font-family:monospace;font-weight:700">!</span></div>
      <div style="margin-top:6px"><a href="https://www.facebook.com/profile.php?id=61580437366762" target="_blank" style="display:inline-flex;align-items:center;gap:7px;color:var(--dim);font-size:12px;transition:color .2s" onmouseover="this.style.color='var(--dim)'" onmouseout="this.style.color='var(--dim)'">${I.fb} Facebook Profile</a></div>
    </div>
  </div>
  <div class="box" style="padding:22px 24px">
    <div class="bt" style="margin-bottom:14px">Tech Stack</div>
    <div style="display:flex;flex-direction:column;gap:8px">
      ${["Node.js","fca-unofficial (Facebook MQTT)","bcryptjs (Auth)","@distube/ytdl-core (YouTube Audio)","ffmpeg (Audio Processing)","1secmail.com (Temp Mail API)"].map(t=>`<div style="font-size:12px;color:var(--off);display:flex;align-items:center;gap:6px"><span style="width:5px;height:5px;border-radius:50%;background:var(--red2);display:inline-block;box-shadow:0 0 6px var(--red)"></span>${t}</div>`).join("")}
    </div>
  </div>
</div>`;
}

// ─── ADMIN ────────────────────────────────────────────────────────────────────
function buildAdminContent() {
    const users      = auth.getAllUsers();
    const allKeys    = auth.readKeys();
    const activeSess = auth.getActiveSessions();
    const activeMap  = {};
    for (const s of activeSess) activeMap[s.userId]=s;

    const rows = users.map(u=>{
        const isActive = !!activeMap[u.id];
        const keyObj   = allKeys.find(k=>k.userId===u.id&&!k.revoked);
        const fbUid    = u.accountId || "";
        const pic      = u.profilePic || (fbUid ? `https://graph.facebook.com/${encodeURIComponent(fbUid)}/picture?type=large` : "");
        const name     = u.botName || u.username || "(unnamed)";
        return `<tr>
<td>
  <div class="user-avatar-badge">
    ${avatarHtml(pic, name, "av av-sm")}
    <div>
      <b style="font-size:13px;color:var(--fg)">${esc(name)}</b>
      <div style="font-size:11px;font-family:var(--f-mono);color:var(--dim)">${esc(u.id)}</div>
      ${fbUid?`<div style="font-size:10.5px;color:var(--cyan);font-family:var(--f-mono)">FB: ${esc(fbUid)}</div>`:""}
    </div>
  </div>
</td>
<td>${isActive?`<span class="tag tag-g">ONLINE</span>`:`<span class="tag tag-d">OFFLINE</span>`}</td>
<td>
  ${u.ip?`<div style="font-family:var(--f-mono);font-size:11px">${esc(u.ip)}</div>`:`<span style="color:var(--mute)">&mdash;</span>`}
  ${u.userAgent?`<div style="font-size:10px;color:var(--dim);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(u.userAgent)}">${esc(u.userAgent.slice(0,40))}</div>`:""}
</td>
<td>${keyObj?`<span class="key-cell" title="Click to copy" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(keyObj.key)}').then(()=>this.style.borderColor='var(--cyan)')">${esc(keyObj.key)}</span>`:`<span style="color:var(--mute);font-size:11px">${u.isAdmin?"ROOT KEY":"None"}</span>`}</td>
<td style="font-size:11px;color:var(--dim);font-family:var(--f-mono)">${u.lastSeen?new Date(u.lastSeen).toLocaleString():"Never"}</td>
<td>${u.isBanned?`<span class="tag tag-r">BANNED</span>`:(u.isAdmin?`<span class="tag tag-b">ADMIN</span>`:`<span class="tag tag-g">ACTIVE</span>`)}</td>
<td><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
  ${!u.isAdmin&&!u.isBanned?`<form method="POST" action="/admin/ban" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-danger btn-xs">⚡ Ban</button></form>`:""}
  ${!u.isAdmin&&u.isBanned?`<form method="POST" action="/admin/unban" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-o btn-xs">✓ Unban</button></form>`:""}
  ${!u.isAdmin?`<form method="POST" action="/admin/delete" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-xs" style="background:transparent;border:1px solid var(--edge);color:var(--mute)" onclick="return confirm('Delete this user?')">✕ Delete</button></form>`:""}
</div></td>
</tr>`;
    }).join("");

    const keyRows = allKeys.map(k=>`<tr>
<td class="td-m"><span class="key-cell" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(k.key)}').then(()=>this.style.borderColor='var(--cyan)')">${esc(k.key)}</span></td>
<td style="font-size:12px">${esc(k.label||"—")}</td>
<td style="font-size:11px;font-family:var(--f-mono);color:var(--dim)">${esc(k.userId)}</td>
<td>${k.revoked?`<span class="tag tag-r">REVOKED</span>`:`<span class="tag tag-g">ACTIVE</span>`}</td>
<td style="font-size:11px;font-family:var(--f-mono);color:var(--dim)">${k.createdAt?new Date(k.createdAt).toLocaleString():"—"}</td>
<td>
  ${!k.revoked?`<form method="POST" action="/admin/revoke-key" style="margin:0"><input type="hidden" name="key" value="${esc(k.key)}"/><button class="btn btn-danger btn-xs">Revoke</button></form>`:`<span style="color:var(--mute);font-size:11px">Revoked</span>`}
</td>
</tr>`).join("");

    return `
<div class="adm-banner">
  <div class="adm-ic">${I.shield}</div>
  <div><div class="adm-title">Root Administration</div><div class="adm-sub">${users.length} operators registered &bull; ${activeSess.length} active sessions &bull; ${allKeys.filter(k=>!k.revoked).length} valid keys</div></div>
</div>
<div class="sg" style="grid-template-columns:repeat(4,1fr)">
  <div class="sc"><div class="sc-glow gc-r"></div><div class="sc-ico ci-r">${I.user}</div><div class="sc-val">${users.length}</div><div class="sc-lbl">Total Users</div></div>
  <div class="sc"><div class="sc-glow gc-w"></div><div class="sc-ico ci-w">${I.shield}</div><div class="sc-val">${activeSess.length}</div><div class="sc-lbl">Online Now</div></div>
  <div class="sc"><div class="sc-glow gc-g"></div><div class="sc-ico ci-g">${I.key}</div><div class="sc-val">${allKeys.filter(k=>!k.revoked).length}</div><div class="sc-lbl">Active Keys</div></div>
  <div class="sc"><div class="sc-glow gc-o"></div><div class="sc-ico ci-o">${I.shield}</div><div class="sc-val">${users.filter(u=>u.isBanned).length}</div><div class="sc-lbl">Banned</div></div>
</div>

<div class="box">
  <div class="bh"><span class="chip chip-g">GENERATE</span><span class="bt">Mint License Key</span></div>
  <div style="padding:18px 22px">
    <form method="POST" action="/admin/generate-key" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <input class="ai" name="label" placeholder="Operator name / memo (e.g. John's key)" style="max-width:320px">
      <button class="btn btn-r btn-sm" type="submit">${I.key} Mint Key</button>
    </form>
    ${(()=>{
        const lastKey = allKeys.slice(-1)[0];
        return lastKey && !lastKey.revoked ? `<div style="margin-top:14px;padding:12px 16px;background:rgba(0,229,255,.05);border:1px solid rgba(0,229,255,.2);border-radius:12px;display:flex;align-items:center;gap:12px"><span style="font-size:11px;font-family:var(--f-mono);color:var(--dim)">LATEST:</span><span class="key-cell" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(lastKey.key)}').then(()=>this.style.borderColor='var(--cyan)')">${esc(lastKey.key)}</span><span style="font-size:11px;color:var(--dim)">${esc(lastKey.label||"")}</span></div>` : "";
    })()}
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip chip-b">KEYS</span><span class="bt">License Roster</span><span class="bm">${allKeys.length} total</span></div>
  <div style="overflow-x:auto">
    <table><thead><tr><th>Key</th><th>Label</th><th>Assigned User</th><th>Status</th><th>Issued</th><th>Action</th></tr></thead>
    <tbody>${keyRows||`<tr><td colspan="6" class="td-e">No keys minted yet</td></tr>`}</tbody></table>
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip chip-g">OPERATORS</span><span class="bt">Registered Accounts</span><span class="bm">${users.length} total</span></div>
  <div style="overflow-x:auto">
    <table><thead><tr><th>Bot Account</th><th>Status</th><th>Network</th><th>Key</th><th>Last Seen</th><th>Role</th><th>Actions</th></tr></thead>
    <tbody>${rows||`<tr><td colspan="7" class="td-e">No users</td></tr>`}</tbody></table>
  </div>
</div>`;
}

// ─── PAGE BUILDER ─────────────────────────────────────────────────────────────
function buildPage(session, mainTab, innerTab) {
    let content="";
    const uid=session.userId;
    if (mainTab==="dashboard") content=buildDashboardContent(uid,innerTab);
    else if (mainTab==="account") content=buildAccountContent(uid);
    else if (mainTab==="tempmail") content=buildTempMailContent(uid);
    else if (mainTab==="profileguard") content=buildProfileGuardContent(uid);
    else if (mainTab==="about")   content=buildAboutContent();
    else if (mainTab==="admin"&&session.isAdmin) content=buildAdminContent();
    else content=buildDashboardContent(uid,innerTab);
    return buildLayout(session,mainTab||"dashboard",content);
}

// ─── TEMP MAIL API (1secmail.com) ─────────────────────────────────────────────
async function generate1SecMail() {
    try {
        const res = await fetch("https://www.1secmail.com/api/v1/?action=genRandomMailbox&count=1");
        if (!res.ok) return { error: "Failed to generate address" };
        const arr = await res.json();
        if (!arr || !arr.length) return { error: "No address returned" };
        const email = arr[0];
        const atIdx = email.indexOf("@");
        const login  = email.slice(0, atIdx);
        const domain = email.slice(atIdx + 1);
        return { address: email, login, domain };
    } catch(e) { return { error: e.message }; }
}

async function get1SecMailInbox(login, domain) {
    try {
        const res = await fetch(`https://www.1secmail.com/api/v1/?action=getMessages&login=${encodeURIComponent(login)}&domain=${encodeURIComponent(domain)}`);
        if (!res.ok) return { error: "Failed to fetch inbox" };
        const arr = await res.json();
        const msgs = (arr || []).map(m => ({
            id:      m.id,
            from:    m.from    || "Unknown",
            subject: m.subject || "(no subject)",
            date:    m.date    || "",
        }));
        return { messages: msgs };
    } catch(e) { return { error: e.message }; }
}

async function read1SecMailMessage(login, domain, id) {
    try {
        const res = await fetch(`https://www.1secmail.com/api/v1/?action=readMessage&login=${encodeURIComponent(login)}&domain=${encodeURIComponent(domain)}&id=${encodeURIComponent(id)}`);
        if (!res.ok) return { error: "Failed to fetch message" };
        const m = await res.json();
        return { body: m.textBody || m.htmlBody || "(empty)", subject: m.subject || "" };
    } catch(e) { return { error: e.message }; }
}

// ─── HTTP SERVER ──────────────────────────────────────────────────────────────
function startDashboard(port) {
    const server = http.createServer(async (req, res) => {
        const url_  = new URL(req.url, `http://localhost`);
        const path_ = url_.pathname;
        const sess  = getSessionFromReq(req);
        const clientIP = getClientIP(req);
        const userAgent = req.headers["user-agent"] || "";

        function redirect(to,code=302){ res.writeHead(code,{Location:to});res.end(); }
        function html(body,code=200)  { res.writeHead(code,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});res.end(body); }
        function json(obj,code=200)   { res.writeHead(code,{"Content-Type":"application/json"});res.end(JSON.stringify(obj)); }

        // ─── STATIC ASSETS (background effect) ───────────────────────────
        if (req.method === "GET" && path_ === "/assets/faulty-terminal.js") {
            try {
                const file = fs.readFileSync(path.join(__dirname, "public", "faulty-terminal.js"));
                res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=3600" });
                return res.end(file);
            } catch (_) { res.writeHead(404); return res.end(); }
        }

        // ─── ENTRY FLOW: Cookie then Key ─────────────────────────────────
        if ((path_==="/"||path_==="/login")&&!sess) {
            return html(buildCookieEntryPage("","","cookie"));
        }
        if (path_==="/register"&&!sess) return redirect("/");

        // Step 1: verify cookie, extract bot name, store pending server-side (no size limit)
        if (path_==="/api/entry/cookie"&&req.method==="POST") {
            const body = await parseBody(req);
            const raw = body.cookie||"";
            if (!raw.trim()) return html(buildCookieEntryPage("Please paste your fbstate.json cookie.","","cookie"));
            let parsed;
            try { parsed = JSON.parse(raw); } catch(_) { return html(buildCookieEntryPage("Invalid JSON — please paste the raw fbstate.json array.","","cookie")); }
            if (!Array.isArray(parsed)||!parsed.length) return html(buildCookieEntryPage("Cookie must be a non-empty JSON array.","","cookie"));
            const cUser = parsed.find(c=>c.key==="c_user");
            const fbUid = cUser ? cUser.value : "";
            const botName = fbUid ? `FB_${fbUid}` : "FB_User";
            // Store server-side — no size limit
            const pendingToken = require("crypto").randomBytes(24).toString("hex");
            pendingCookies.set(pendingToken, { cookie: raw, botName, createdAt: Date.now() });
            res.writeHead(302,{
                "Set-Cookie":`dbl_pending=${pendingToken}; Path=/; HttpOnly; SameSite=Lax`,
                "Location":"/entry/key",
            });
            return res.end();
        }

        // Redirect to key step
        if (path_==="/entry/key") {
            const pendingToken = (req.headers.cookie||"").match(/(?:^|;\s*)dbl_pending=([^;]+)/)?.[1];
            const pending = pendingToken ? pendingCookies.get(pendingToken) : null;
            if (!pending) return redirect("/");
            return html(buildCookieEntryPage("", pending.botName, "key"));
        }

        // Step 2: validate license key, create session
        if (path_==="/api/entry/key"&&req.method==="POST") {
            const body = await parseBody(req);
            const key = (body.licenseKey||"").trim();
            const botNameFromForm = (body.botName||"").trim();
            const pendingToken = (req.headers.cookie||"").match(/(?:^|;\s*)dbl_pending=([^;]+)/)?.[1];
            const cookieData = pendingToken ? pendingCookies.get(pendingToken) : null;
            const validation = auth.validateKey(key);
            if (validation.error) {
                return html(buildCookieEntryPage(validation.error, botNameFromForm, "key"));
            }
            const botName = botNameFromForm || "User";
            const cUser = cookieData?.cookie ? (() => { try { const arr=JSON.parse(cookieData.cookie); return arr.find(c=>c.key==="c_user"); } catch(_){return null;} })() : null;
            const accountId = cUser ? cUser.value : null;
            const userResult = auth.getOrCreateUserByKey(key, botName, accountId);
            if (userResult.error) return html(buildCookieEntryPage(userResult.error, botName, "key"));
            const userId = userResult.user.id;
            // save cookie for this user
            if (cookieData?.cookie) {
                auth.ensureUserDataDir(userId);
                const dest = path.join(uDir(userId), "fbstate.json");
                try { fs.writeFileSync(dest, cookieData.cookie, "utf8"); } catch(_) {}
                if (_cookieUpdateCb) _cookieUpdateCb(userId);
            }
            if (pendingToken) pendingCookies.delete(pendingToken);
            auth.updateUserInfo(userId, { ip: clientIP, userAgent });
            const token = auth.createSession(userId, clientIP, userAgent);
            if (!token) return html(buildCookieEntryPage("Session error — please try again.","","cookie"));
            res.writeHead(302, {
                "Set-Cookie": [
                    `dbl_sess=${token}; Path=/; HttpOnly; SameSite=Lax`,
                    `dbl_pending=; Path=/; HttpOnly; Max-Age=0`,
                ],
                "Location": userResult.isAdmin ? "/?tab=admin" : "/?tab=dashboard"
            });
            return res.end();
        }

        if (path_==="/api/auth/logout"&&req.method==="POST") {
            const tok=getTokenFromReq(req);
            if(tok) auth.destroySession(tok);
            res.writeHead(302,{"Set-Cookie":`dbl_sess=; Path=/; HttpOnly; Max-Age=0`,"Location":"/"});res.end();return;
        }

        if (!sess) return redirect("/");
        auth.updateLastSeen(sess.userId);
        const uid=sess.userId;

        // ─── MAIN DASHBOARD ───────────────────────────────────────────────
        if (path_==="/"&&req.method==="GET") {
            const mainTab=url_.searchParams.get("tab")||"dashboard";
            const innerTab=url_.searchParams.get("itab")||"overview";
            if (mainTab==="admin"&&!sess.isAdmin) return redirect("/?tab=dashboard");
            return html(buildPage(sess,mainTab,innerTab));
        }

        // ─── ADMIN ROUTES ─────────────────────────────────────────────────
        if (path_==="/admin/ban"&&req.method==="POST"&&sess.isAdmin)    { const body=await parseBody(req);auth.banUser(body.userId,body.reason||"");return redirect("/?tab=admin"); }
        if (path_==="/admin/unban"&&req.method==="POST"&&sess.isAdmin)  { const body=await parseBody(req);auth.unbanUser(body.userId);return redirect("/?tab=admin"); }
        if (path_==="/admin/delete"&&req.method==="POST"&&sess.isAdmin) { const body=await parseBody(req);auth.deleteUser(body.userId);return redirect("/?tab=admin"); }
        if (path_==="/admin/generate-key"&&req.method==="POST"&&sess.isAdmin) {
            const body=await parseBody(req);
            auth.createLicenseKey(body.label||"");
            return redirect("/?tab=admin");
        }
        if (path_==="/admin/revoke-key"&&req.method==="POST"&&sess.isAdmin) {
            const body=await parseBody(req);
            auth.revokeKey(body.key||"");
            return redirect("/?tab=admin");
        }

        // ─── API ──────────────────────────────────────────────────────────
        if (path_==="/api/status")       { const us=getUserState(uid);return json({loggedIn:us.loggedIn,botName:us.botName,uptime:getUptime(uid),totalRepliesSent:us.totalRepliesSent}); }
        if (path_==="/api/hourly-stats") return json(getHourlyStats(uid));
        if (path_==="/api/alerts")       return json(getUserState(uid).alerts);

        // Temp mail API
        if (path_==="/api/tempmail/generate"&&req.method==="POST") {
            const result = await generate1SecMail();
            return json(result);
        }
        if (path_==="/api/tempmail/inbox"&&req.method==="GET") {
            const login  = url_.searchParams.get("login")||"";
            const domain = url_.searchParams.get("domain")||"";
            if (!login||!domain) return json({error:"Missing login/domain"});
            const result = await get1SecMailInbox(login, domain);
            return json(result);
        }
        if (path_==="/api/tempmail/message"&&req.method==="GET") {
            const login  = url_.searchParams.get("login")||"";
            const domain = url_.searchParams.get("domain")||"";
            const id     = url_.searchParams.get("id")||"";
            if (!login||!domain||!id) return json({error:"Missing params"});
            const result = await read1SecMailMessage(login, domain, id);
            return json(result);
        }

        // Profile Guard endpoints
        if (path_==="/api/profileguard/enable"&&req.method==="POST") {
            if (_botProfileGuardCb) _botProfileGuardCb(uid, true);
            const stateFile = uFile(uid, "bot_state.json");
            let st = {};
            try { st = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch(_) {}
            st.profileGuardEnabled = true;
            auth.ensureUserDataDir(uid);
            fs.writeFileSync(stateFile, JSON.stringify(st, null, 2));
            return redirect("/?tab=profileguard");
        }
        if (path_==="/api/profileguard/disable"&&req.method==="POST") {
            if (_botProfileGuardCb) _botProfileGuardCb(uid, false);
            const stateFile = uFile(uid, "bot_state.json");
            let st = {};
            try { st = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch(_) {}
            st.profileGuardEnabled = false;
            auth.ensureUserDataDir(uid);
            fs.writeFileSync(stateFile, JSON.stringify(st, null, 2));
            return redirect("/?tab=profileguard");
        }

        // Image upload
        if (path_==="/api/images/upload"&&req.method==="POST") {
            const body=await parseJsonBody(req);
            const imgData=body.imageData||"";const imgName=body.imageName||"photo";
            if (!imgData.startsWith("data:image/")) return res.writeHead(400).end("Bad data");
            const m=imgData.match(/^data:image\/(\w+);base64,(.+)$/s);if(!m)return res.writeHead(400).end("Bad format");
            const ext=m[1].toLowerCase().replace("jpeg","jpg");const buf=Buffer.from(m[2],"base64");
            const uploadsDir=path.join(uDir(uid),"uploads");try{fs.mkdirSync(uploadsDir,{recursive:true});}catch(_){}
            const safe=imgName.replace(/[^a-zA-Z0-9._-]/g,"_").slice(0,50);const fname=`${Date.now()}_${safe}`;
            fs.writeFileSync(path.join(uploadsDir,fname),buf);
            res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({ok:true}));return;
        }
        if (path_==="/api/images/file-remove"&&req.method==="POST") {
            const body=await parseBody(req);const filename=body.filename||"";
            if(filename&&!filename.includes("..")&&!filename.includes("/")){try{fs.unlinkSync(path.join(uDir(uid),"uploads",filename));}catch(_){}}
            return redirect("/?tab=dashboard&itab=messages");
        }
        if (path_==="/uploads"&&req.method==="GET") {
            const fn=url_.searchParams.get("file")||"";
            if(!fn||fn.includes("..")||fn.includes("/"))return res.writeHead(404).end("Not found");
            const fp=path.join(uDir(uid),"uploads",fn);if(!fs.existsSync(fp))return res.writeHead(404).end("Not found");
            const ext=path.extname(fn).toLowerCase();const mime={".jpg":"image/jpeg",".jpeg":"image/jpeg",".png":"image/png",".gif":"image/gif",".webp":"image/webp"}[ext]||"image/jpeg";
            res.writeHead(200,{"Content-Type":mime,"Cache-Control":"max-age=86400"});fs.createReadStream(fp).pipe(res);return;
        }
        if (path_==="/api/banner/upload"&&req.method==="POST") {
            const body=await parseJsonBody(req);const bData=body.bannerData||"";
            if(!bData.startsWith("data:image/"))return res.writeHead(400).end("Bad data");
            const m=bData.match(/^data:image\/(\w+);base64,(.+)$/s);if(!m)return res.writeHead(400).end("Bad format");
            const buf=Buffer.from(m[2],"base64");auth.ensureUserDataDir(uid);
            fs.writeFileSync(path.join(uDir(uid),"banner_upload.jpg"),buf);
            res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({ok:true}));return;
        }
        if (path_==="/api/banner/remove"&&req.method==="POST") { try{fs.unlinkSync(path.join(uDir(uid),"banner_upload.jpg"));}catch(_){} return redirect("/?tab=dashboard&itab=config"); }
        if (path_==="/banner"&&req.method==="GET") {
            const fp=path.join(uDir(uid),"banner_upload.jpg");if(!fs.existsSync(fp))return res.writeHead(404).end("No banner");
            res.writeHead(200,{"Content-Type":"image/jpeg","Cache-Control":"no-cache"});fs.createReadStream(fp).pipe(res);return;
        }

        if (path_==="/api/config/toggle-prebuilt"&&req.method==="POST") {
            const cfg=readBotConfig(uid);cfg.useBuiltinReplies=cfg.useBuiltinReplies===false?true:false;writeBotConfig(uid,cfg);
            return redirect("/?tab=dashboard&itab=messages");
        }

        if (path_==="/api/replies/add"&&req.method==="POST") {
            const body=await parseBody(req);
            const a=readCustomReplies(uid);
            if (body.words) {
                // Multi-line txt upload or textarea paste
                const lines = String(body.words).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
                lines.forEach(line => a.push(line));
                writeCustomReplies(uid, a);
            } else if (body.word) {
                const single = body.word.trim();
                if (single) { a.push(single); writeCustomReplies(uid, a); }
            }
            return redirect(`/?tab=dashboard&itab=${body.redirect||"messages"}`);
        }
        if (path_==="/api/replies/remove"&&req.method==="POST") {
            const body=await parseBody(req);const a=readCustomReplies(uid);a.splice(parseInt(body.index),1);writeCustomReplies(uid,a);
            return redirect(`/?tab=dashboard&itab=${body.redirect||"messages"}`);
        }

        if (path_==="/api/config/save"&&req.method==="POST") {
            const body=await parseBody(req);const cfg=readBotConfig(uid);
            const num=(k,def)=>{const v=parseFloat(body[k]);return isNaN(v)?def:v;};
            const bool=k=>body[k]==="1"||body[k]==="true"||body[k]==="on";
            cfg.loopReact=body.loopReact||cfg.loopReact; cfg.loopDelay=Math.max(0.5,num("loopDelay",1));
            cfg.imageProbability=num("imageProbability",20); cfg.loopMode=body.loopMode||"sequential";
            cfg.maxLoopCount=num("maxLoopCount",0); cfg.autoStopMinutes=num("autoStopMinutes",0);
            cfg.loopStartMsg=body.loopStartMsg??cfg.loopStartMsg; cfg.loopStopMsg=body.loopStopMsg??cfg.loopStopMsg;
            cfg.ttsLang=body.ttsLang||cfg.ttsLang; cfg.reactOnlyMode=bool("reactOnlyMode");
            cfg.greetNewMembers=bool("greetNewMembers"); cfg.greetMsg=body.greetMsg??cfg.greetMsg;
            cfg.antiSpamEnabled=bool("antiSpamEnabled"); cfg.antiSpamMaxMsg=num("antiSpamMaxMsg",5);
            cfg.antiSpamWindowSec=num("antiSpamWindowSec",10); cfg.autoSeenEnabled=bool("autoSeenEnabled");
            cfg.typingSimulate=bool("typingSimulate"); cfg.silentMode=bool("silentMode");
            cfg.loopSilentMode=bool("loopSilentMode"); cfg.autoReactEnabled=bool("autoReactEnabled");
            cfg.autoReactEmoji=body.autoReactEmoji||cfg.autoReactEmoji;
            writeBotConfig(uid,cfg);
            return redirect("/?tab=dashboard&itab=config");
        }

        if (path_==="/api/cookie/slot"&&req.method==="POST") {
            const body=await parseBody(req);const raw=body.cookie||"";
            if(!raw.trim())return redirect("/?tab=dashboard&itab=cookie");
            let parsed;try{parsed=JSON.parse(raw);}catch(_){return redirect("/?tab=dashboard&itab=cookie");}
            if(!Array.isArray(parsed)||!parsed.length)return redirect("/?tab=dashboard&itab=cookie");
            const slot=body.slot||"fbstate.json";
            const dest=path.join(uDir(uid),path.basename(slot).replace(/[^a-zA-Z0-9._-]/g,""));
            auth.ensureUserDataDir(uid);fs.writeFileSync(dest,JSON.stringify(parsed,null,2),"utf8");
            const us=getUserState(uid);
            us.logs.splice(0,us.logs.length);us.totalRepliesSent=0;us.startedAt=new Date();
            us.loopEnabled={};us.autoRespondEnabled={};us.mutedThreads={};
            us.bots=[];us.botName="";us.loginInProgress=true;
            if(_cookieUpdateCb)_cookieUpdateCb(uid);
            return redirect("/?tab=dashboard&itab=cookie");
        }

        if (path_==="/api/cmds/add"&&req.method==="POST") {
            const body=await parseBody(req);
            if(body.cmd&&body.reply){const a=readCustomCommands(uid);const cmd=body.cmd.startsWith("!")?body.cmd:"!"+body.cmd;a.push({cmd,reply:body.reply});writeCustomCommands(uid,a);}
            return redirect("/?tab=dashboard&itab=cmds");
        }
        if (path_==="/api/cmds/remove"&&req.method==="POST") {
            const body=await parseBody(req);const a=readCustomCommands(uid);a.splice(parseInt(body.index),1);writeCustomCommands(uid,a);
            return redirect("/?tab=dashboard&itab=cmds");
        }

        if (path_==="/api/whitelist/toggle"&&req.method==="POST") { const w=readWhitelist(uid);w.enabled=!w.enabled;writeWhitelist(uid,w);return redirect("/?tab=dashboard&itab=threads"); }
        if (path_==="/api/whitelist/add"&&req.method==="POST")    { const body=await parseBody(req);if(body.uid){const w=readWhitelist(uid);if(!w.uids.includes(body.uid)){w.uids.push(body.uid);writeWhitelist(uid,w);}}return redirect("/?tab=dashboard&itab=threads"); }
        if (path_==="/api/whitelist/remove"&&req.method==="POST") { const body=await parseBody(req);if(body.uid){const w=readWhitelist(uid);w.uids=w.uids.filter(u=>u!==body.uid);writeWhitelist(uid,w);}return redirect("/?tab=dashboard&itab=threads"); }

        if (path_==="/api/thread/config"&&req.method==="POST") {
            const body=await parseBody(req);
            if(body.threadID){const c=readThreadConfig(uid);c[body.threadID]={loopDelay:parseFloat(body.loopDelay)||null,loopReact:body.loopReact||null};writeThreadConfig(uid,c);}
            return redirect("/?tab=dashboard&itab=threads");
        }
        if (path_==="/api/thread/startloop"&&req.method==="POST") { const body=await parseBody(req);if(body.threadID&&_loopControlCb)_loopControlCb(uid,"start",body.threadID);return redirect("/?tab=dashboard&itab=threads"); }
        if (path_==="/api/thread/stoploop"&&req.method==="POST")  { const body=await parseBody(req);if(body.threadID&&_loopControlCb)_loopControlCb(uid,"stop",body.threadID);return redirect("/?tab=dashboard&itab=threads"); }
        if (path_==="/api/thread/stopall"&&req.method==="POST") {
            if(_stopAllCb)_stopAllCb(uid);
            const us=getUserState(uid);
            Object.keys(us.loopEnabled||{}).filter(t=>us.loopEnabled[t]).forEach(t=>{if(_loopControlCb)_loopControlCb(uid,"stop",t);});
            return redirect("/?tab=dashboard&itab=threads");
        }

        res.writeHead(404,{"Content-Type":"text/plain"});res.end("Not found");
    });

    server.listen(parseInt(port)||5000,"0.0.0.0",()=>{
        console.log(`[cozy-bot] Dashboard running on port ${port}`);
    });
}

module.exports = {
    startDashboard, getUserState, addLog, sysLog, addAlert, state,
    setCookieUpdateHandler, setLoopControlHandler, setStopAllHandler, setBotProfileGuardHandler,
    trackMessage, setAccountInfoForUser,
};
