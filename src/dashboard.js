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

// ─── NOIR — head, chrome, motion ─────────────────────────────────────────────
const NOIR_HEAD = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Courier+Prime:wght@400;700&family=Manrope:wght@300;400;600&family=Pinyon+Script&family=Syne:wght@600;800&display=swap" rel="stylesheet">
<script>(function(){var d=document.documentElement,t=null;try{t=localStorage.getItem('noir-theme');}catch(e){}if(t!=='dark'&&t!=='light'){t=window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}d.setAttribute('data-theme',t);try{var rm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;if(sessionStorage.getItem('noir-intro')||rm)d.classList.add('intro-seen');if(sessionStorage.getItem('noir-route'))d.classList.add('shut');}catch(e){d.classList.add('intro-seen');}})();</script>`;
const NOIR_CHROME = `<svg class="svg-defs" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="silver" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" style="stop-color:var(--s1)"/>
      <stop offset=".25" style="stop-color:var(--s2)"/>
      <stop offset=".5" style="stop-color:var(--s3)"/>
      <stop offset=".75" style="stop-color:var(--s2)"/>
      <stop offset="1" style="stop-color:var(--s1)"/>
      <animateTransform attributeName="gradientTransform" type="translate" values="-.5 -.5; .5 .5; -.5 -.5" dur="6s" repeatCount="indefinite"/>
    </linearGradient>
    <pattern id="gems" width="14" height="14" patternUnits="userSpaceOnUse">
      <circle cx="4" cy="4" r="3.2" style="fill:var(--fg)" opacity=".35"/>
      <circle cx="10" cy="10" r="3.6" style="fill:var(--fg)" opacity=".25"/>
      <circle cx="11" cy="3" r="2" style="fill:var(--fg)" opacity=".2"/>
      <ellipse cx="9" cy="8.6" rx="1.4" ry=".8" style="fill:var(--bg)" opacity=".8"/>
    </pattern>
    <clipPath id="markClip"><path d="M60 4 C64 40 80 56 116 60 C80 64 64 80 60 116 C56 80 40 64 4 60 C40 56 56 40 60 4 Z"/></clipPath>
  </defs>
</svg>
<div class="bg-sheen" aria-hidden="true"></div>
<div class="bg-dots" aria-hidden="true"></div>
<canvas id="bg" aria-hidden="true"></canvas>
<div id="loader" aria-hidden="true"><div class="loader-in">
  <svg viewBox="0 0 120 120">
    <path pathLength="1" style="--i:0" d="M60 4 C64 40 80 56 116 60 C80 64 64 80 60 116 C56 80 40 64 4 60 C40 56 56 40 60 4 Z"/>
    <path pathLength="1" style="--i:1" d="M60 18 A42 42 0 1 1 59.9 18"/>
    <path pathLength="1" style="--i:2" d="M60 30 A30 30 0 1 0 60.1 30"/>
    <path pathLength="1" style="--i:3" d="M22 22 L98 98"/>
    <path pathLength="1" style="--i:4" d="M98 22 L22 98"/>
    <path pathLength="1" style="--i:5" d="M30 112 L90 112"/>
  </svg>
  <div class="loader-word">Dummyl</div>
  <div class="loader-tag">Cozy Messenger Bot</div>
</div></div>
<div id="shutter" aria-hidden="true"><i class="sh" style="--i:0"></i><i class="sh" style="--i:1"></i><i class="sh" style="--i:2"></i><i class="sh" style="--i:3"></i><i class="sh" style="--i:4"></i><i class="sh" style="--i:5"></i><div class="sh-name" id="shName"></div></div>
<div class="cursor" id="cursor" aria-hidden="true"><svg viewBox="0 0 24 24" class="cur-fb"><path d="M12 2.04C6.5 2.04 2 6.53 2 12.06C2 17.06 5.66 21.21 10.44 21.96V14.96H7.9V12.06H10.44V9.85C10.44 7.34 11.93 5.96 14.22 5.96C15.31 5.96 16.45 6.15 16.45 6.15V8.62H15.19C13.95 8.62 13.56 9.39 13.56 10.18V12.06H16.34L15.89 14.96H13.56V21.96A10 10 0 0 0 22 12.06C22 6.53 17.5 2.04 12 2.04Z" fill="currentColor"/></svg></div>`;
const NOIR_LOGO = `<svg class="logo-mark" viewBox="0 0 120 120" role="img" aria-label="Dummyl Bot">
  <circle cx="60" cy="60" r="44" fill="none" stroke="url(#silver)" stroke-width=".8"/>
  <g clip-path="url(#markClip)"><rect width="120" height="120" fill="url(#silver)"/><rect width="120" height="120" fill="url(#gems)" opacity=".12"/></g>
  <circle cx="60" cy="60" r="3" style="fill:var(--gold)"/>
</svg>`;
const NOIR_TOGGLE = `<button class="theme-t" id="themeT" type="button" aria-label="Toggle light and dark theme"><svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.2M12 19.8V22M2 12h2.2M19.8 12H22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/></svg><svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z"/></svg></button>`;
const COSMOS_JS = `
(function(){
  var D=document,H=D.documentElement,B=D.body;
  var reduce=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  var GLASS='.glass,.box,.sc,.hero,.adm-banner,.mail-card,.ck-card,.itabs-outer,.nav';
  function ss(k,v){try{if(v===undefined)return sessionStorage.getItem(k);if(v===null)sessionStorage.removeItem(k);else sessionStorage.setItem(k,v);}catch(e){return null;}}

  /* theme */
  var tt=D.getElementById('themeT');
  if(tt)tt.addEventListener('click',function(){var n=H.getAttribute('data-theme')==='dark'?'light':'dark';H.setAttribute('data-theme',n);try{localStorage.setItem('noir-theme',n);}catch(e){}readColors();});

  /* loader */
  var loader=D.getElementById('loader');
  if(loader&&!H.classList.contains('intro-seen')){
    B.classList.add('locked');
    setTimeout(function(){loader.classList.add('out');setTimeout(function(){loader.style.display='none';H.classList.add('intro-seen');B.classList.remove('locked');ss('noir-intro','1');},1000);},4000);
  }

  /* shutter */
  var sh=D.getElementById('shutter'),shName=D.getElementById('shName');
  var pending=ss('noir-route');
  if(sh&&pending&&H.classList.contains('shut')){
    shName.textContent=pending;ss('noir-route',null);
    requestAnimationFrame(function(){sh.classList.add('opening');requestAnimationFrame(function(){setTimeout(function(){H.classList.remove('shut');setTimeout(function(){sh.classList.remove('opening');},1200);},260);});});
  }else{H.classList.remove('shut');}
  var going=false;
  function go(url,name){
    if(going)return;going=true;
    if(reduce||!sh){location.href=url;return;}
    shName.textContent=name||'';sh.classList.add('close');ss('noir-route',name||' ');
    setTimeout(function(){location.href=url;},750+5*55+320);
  }
  D.addEventListener('click',function(e){
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var a=e.target.closest('[data-route]');
    if(a&&a.getAttribute('href')){e.preventDefault();go(a.getAttribute('href'),a.getAttribute('data-route'));return;}
    var it=e.target.closest('.itab');
    if(it){var m=(it.getAttribute('onclick')||'').match(/location='([^']+)'/);if(m){e.preventDefault();e.stopPropagation();go(m[1],(it.textContent||'').trim());}}
  },true);

  /* nav pill */
  var track=D.getElementById('navTrack'),pill=D.getElementById('navPill');
  function pillTo(el){if(!pill||!el)return;pill.style.width=el.offsetWidth+'px';pill.style.transform='translateX('+el.offsetLeft+'px)';pill.style.opacity='1';}
  if(track&&pill){
    var act=track.querySelector('.nl.act');
    requestAnimationFrame(function(){pillTo(act);if(act&&act.scrollIntoView&&track.scrollWidth>track.clientWidth)track.scrollLeft=act.offsetLeft-40;});
    track.addEventListener('pointerover',function(e){var l=e.target.closest('.nl');if(l)pillTo(l);});
    track.addEventListener('pointerleave',function(){if(act)pillTo(act);else pill.style.opacity='0';});
    window.addEventListener('resize',function(){pillTo(act);});
    if(D.fonts&&D.fonts.ready)D.fonts.ready.then(function(){pillTo(act);});
  }

  /* glass light + tilt — one delegated listener */
  var pe=null,raf=0,tiltEl=null;
  function frame(){
    raf=0;var e=pe;if(!e)return;
    var g=e.target&&e.target.closest?e.target.closest(GLASS):null;
    if(g){var r=g.getBoundingClientRect();g.style.setProperty('--mx',(e.clientX-r.left)+'px');g.style.setProperty('--my',(e.clientY-r.top)+'px');}
    var t=e.target&&e.target.closest?e.target.closest('[data-tilt]'):null;
    if(tiltEl&&tiltEl!==t)resetTilt(tiltEl);
    tiltEl=t;
    if(t&&!reduce){
      var q=t.getBoundingClientRect(),x=(e.clientX-q.left)/q.width-.5,y=(e.clientY-q.top)/q.height-.5;
      t.style.transition='transform 120ms linear';
      t.style.transform='rotateY('+(x*26)+'deg) rotateX('+(-y*26)+'deg)';
      var ls=t.querySelectorAll('[data-depth]');
      for(var i=0;i<ls.length;i++){var d=+ls[i].getAttribute('data-depth');ls[i].style.transform='translateZ('+(d*-18)+'px)';}
    }
    moveCursor(e);
  }
  function resetTilt(t){t.style.transition='transform var(--dur-mid) var(--ease-out)';t.style.transform='rotateY(0deg) rotateX(0deg)';var ls=t.querySelectorAll('[data-depth]');for(var i=0;i<ls.length;i++){ls[i].style.transition='transform var(--dur-mid) var(--ease-out)';ls[i].style.transform='translateZ(0)';}}
  D.addEventListener('pointermove',function(e){pe=e;mx=e.clientX;my=e.clientY;if(!raf)raf=requestAnimationFrame(frame);},{passive:true});
  D.addEventListener('pointerleave',function(){if(tiltEl){resetTilt(tiltEl);tiltEl=null;}});

  /* auto tilt + reveal targets */
  var sc=D.querySelectorAll('.sc');
  for(var s=0;s<sc.length;s++){sc[s].setAttribute('data-tilt','');var kids=sc[s].children;for(var k=0;k<kids.length;k++)kids[k].setAttribute('data-depth',Math.min(k,3));}
  var rv=D.querySelectorAll('.mc > .box,.mc > details,.mc .sg > .sc,.mc > .hero,.mc .hero,.adm-banner,.mail-card,.mc > div > .box,.mc > div > details,.rv-auto,.phead,.entry-hero,.ck-card,.foot-grid > div');
  for(var r=0;r<rv.length;r++){var el=rv[r];if(el.classList.contains('rv'))continue;el.classList.add('rv');var sib=el.parentNode?Array.prototype.indexOf.call(el.parentNode.children,el):0;el.style.setProperty('--i',Math.min(sib,6));}
  var all=D.querySelectorAll('.rv');
  if('IntersectionObserver' in window&&!reduce){
    var io=new IntersectionObserver(function(es){es.forEach(function(en){if(en.isIntersecting){en.target.classList.add('in');io.unobserve(en.target);}});},{threshold:.15});
    for(var a=0;a<all.length;a++)io.observe(all[a]);
  }else{for(var b=0;b<all.length;b++)all[b].classList.add('in');}

  /* cursor */
  var cur=D.getElementById('cursor'),fine=window.matchMedia&&matchMedia('(pointer:fine)').matches,mx=-100,my=-100,lastSpark=0;
  var HOT='a,button,.glass,.box,.sc,input,textarea,select,label,[data-tilt],[onclick],summary';
  if(fine&&cur)B.classList.add('fine');
  function moveCursor(e){
    if(!fine||!cur)return;
    cur.style.transform='translate3d('+e.clientX+'px,'+e.clientY+'px,0)';
    var hot=e.target&&e.target.closest?e.target.closest(HOT):null;
    cur.classList.toggle('big',!!hot);
    var now=Date.now();
    if(!reduce&&now-lastSpark>55){lastSpark=now;var n=3+Math.floor(Math.random()*3);for(var i=0;i<n;i++)spark(e.clientX,e.clientY);}
  }
  function spark(x,y){
    var p=D.createElement('div');p.className='c-spark';
    p.innerHTML='<svg viewBox="0 0 24 24" width="8" height="8"><path d="M12 2.04C6.5 2.04 2 6.53 2 12.06C2 17.06 5.66 21.21 10.44 21.96V14.96H7.9V12.06H10.44V9.85C10.44 7.34 11.93 5.96 14.22 5.96C15.31 5.96 16.45 6.15 16.45 6.15V8.62H15.19C13.95 8.62 13.56 9.39 13.56 10.18V12.06H16.34L15.89 14.96H13.56V21.96A10 10 0 0 0 22 12.06C22 6.53 17.5 2.04 12 2.04Z" fill="currentColor"/></svg>';
    p.style.transform='translate3d('+x+'px,'+y+'px,0) scale(1)';p.style.opacity='.9';
    B.appendChild(p);
    requestAnimationFrame(function(){requestAnimationFrame(function(){p.style.transform='translate3d('+(x+(Math.random()-.5)*36)+'px,'+(y+8+Math.random()*24)+'px,0) scale(.2)';p.style.opacity='0';});});
    setTimeout(function(){if(p.parentNode)p.parentNode.removeChild(p);},620);
  }

  /* particle canvas */
  var cv=D.getElementById('bg');if(!cv||!cv.getContext)return;
  var cx=cv.getContext('2d'),W=0,Hh=0,dpr=1,parts=[],silver='223,226,234',goldc='212,175,55',shoot=null,nextShoot=Date.now()+8000+Math.random()*6000;
  function readColors(){var cs=getComputedStyle(H);silver=(cs.getPropertyValue('--spark')||'223,226,234').trim();goldc=(cs.getPropertyValue('--spark-gold')||'212,175,55').trim();}
  window.readColors=readColors;
  function size(){
    dpr=Math.min(2,window.devicePixelRatio||1);W=innerWidth;Hh=innerHeight;
    cv.width=Math.floor(W*dpr);cv.height=Math.floor(Hh*dpr);cv.style.width=W+'px';cv.style.height=Hh+'px';cx.setTransform(dpr,0,0,dpr,0,0);
    var n=Math.min(120,Math.max(40,Math.floor(W*Hh/18000)));
    while(parts.length<n)parts.push(mk(true));if(parts.length>n)parts.length=n;
  }
  function mk(any){return{x:Math.random()*W,y:any?Math.random()*Hh:Hh+10,r:.8+Math.random()*1.8,v:.06+Math.random()*.16,ph:Math.random()*6.283,sw:.2+Math.random()*.5,tw:3000+Math.random()*3000,to:Math.random()*6000,g:Math.random()<.18};}
  function star(x,y,r,col,al){
    cx.fillStyle='rgba('+col+','+al+')';cx.beginPath();
    cx.moveTo(x,y-r*2.4);cx.quadraticCurveTo(x+r*.35,y-r*.35,x+r*2.4,y);cx.quadraticCurveTo(x+r*.35,y+r*.35,x,y+r*2.4);
    cx.quadraticCurveTo(x-r*.35,y+r*.35,x-r*2.4,y);cx.quadraticCurveTo(x-r*.35,y-r*.35,x,y-r*2.4);cx.fill();
  }
  function tick(){
    var t=Date.now();cx.clearRect(0,0,W,Hh);
    for(var i=0;i<parts.length;i++){
      var p=parts[i];
      if(!reduce){p.y-=p.v;p.x+=Math.sin(t/1800+p.ph)*p.sw*.25;if(p.y<-10){parts[i]=mk(false);continue;}}
      var tw=.35+.65*(.5+.5*Math.sin((t+p.to)/p.tw*6.283));
      var dx=p.x-mx,dy=p.y-my,dd=Math.sqrt(dx*dx+dy*dy),boost=dd<180?1-dd/180:0;
      var al=Math.min(1,tw*(1+boost*.8)*.8),rr=p.r*(1+boost*.4);
      star(p.x,p.y,rr,p.g?goldc:silver,al);
    }
    if(!reduce){
      if(!shoot&&t>nextShoot){var sx=Math.random()*W*.7,sy=Math.random()*Hh*.4;shoot={x:sx,y:sy,t0:t,life:600+Math.random()*300,len:120+Math.random()*120};}
      if(shoot){
        var k=(t-shoot.t0)/shoot.life;
        if(k>=1){shoot=null;nextShoot=t+8000+Math.random()*6000;}
        else{var hx=shoot.x+k*shoot.len*2.2,hy=shoot.y+k*shoot.len*1.1,tx=hx-shoot.len*(1-k*.4),ty=hy-shoot.len*.5*(1-k*.4);
          var gr=cx.createLinearGradient(tx,ty,hx,hy);gr.addColorStop(0,'rgba('+silver+',0)');gr.addColorStop(1,'rgba('+silver+','+(1-k)+')');
          cx.strokeStyle=gr;cx.lineWidth=1.2;cx.beginPath();cx.moveTo(tx,ty);cx.lineTo(hx,hy);cx.stroke();star(hx,hy,1.1,goldc,1-k);}
      }
    }
    requestAnimationFrame(tick);
  }
  readColors();size();window.addEventListener('resize',size);requestAnimationFrame(tick);
})();
`;

// ─── CSS — Luxury Editorial Noir ──────────────────────────────────────────────
const CSS = `
:root{
  --bg:#fff; --fg:#000;
  --dim:rgba(0,0,0,.55); --edge:rgba(0,0,0,.18);
  --g1:rgba(0,0,0,.05); --g2:rgba(0,0,0,.12);
  --glass:linear-gradient(135deg,rgba(255,255,255,.75),rgba(255,255,255,.25) 45%,rgba(255,255,255,.55));
  --shadow:0 20px 50px rgba(0,0,0,.12);
  --pri:#000; --onpri:#fff; --pop:rgba(255,255,255,.85);
  --s1:#6b7080; --s2:#dfe2ea; --s3:#9aa0b0;
  --outline:rgba(0,0,0,.4); --gold:#d4af37;
  --hi1:rgba(255,255,255,.35); --hi2:rgba(255,255,255,.15); --shine:rgba(255,255,255,.55);
  --noir:#000; --on-noir:#fff; --gold-dk:#7a5a14; --gold-lt:#f6e27a; --mask:#000;
  --pill:rgba(0,0,0,.06); --gold-soft:rgba(212,175,55,.14); --gold-edge:rgba(212,175,55,.45);
  --sheen-a:rgba(154,160,176,.26); --sheen-b:rgba(107,112,128,.16);
  --spark:107,112,128; --spark-gold:212,175,55;
  --script-xl:clamp(3.2rem,8vw,5.6rem); --script-lg:clamp(2.6rem,5vw,3.8rem); --script-md:clamp(2rem,3.4vw,2.6rem);
  --label:.72rem; --label-xs:.62rem;
  --ease-out:cubic-bezier(.2,.8,.2,1); --ease-spring-soft:cubic-bezier(.2,.9,.3,1.12); --ease-editorial:cubic-bezier(.77,0,.18,1);
  --dur-fast:550ms; --dur-mid:750ms; --dur-slow:1100ms;
  --f-script:'Pinyon Script',cursive; --f-label:'Syne',system-ui,sans-serif; --f-body:'Manrope',system-ui,sans-serif; --f-doc:'Courier Prime','Courier New',monospace;
  /* legacy aliases used by inline markup — all resolve to tokens */
  --red:var(--pri); --red2:var(--fg); --red3:var(--fg); --red-dim:var(--pri);
  --gold2:var(--gold); --cosmic:var(--dim); --white:var(--fg); --off:var(--fg);
  --gray:var(--dim); --gray2:var(--dim); --ok:var(--fg); --warn:var(--gold); --info:var(--dim); --danger:var(--gold);
  --border:var(--edge); --border2:var(--outline); --glass2:var(--g2); --card:var(--g1); --card2:var(--g2);
  color-scheme:light;
}
[data-theme="dark"]{
  --bg:#000; --fg:#f4f4f4;
  --dim:rgba(255,255,255,.55); --edge:rgba(255,255,255,.22);
  --g1:rgba(255,255,255,.06); --g2:rgba(255,255,255,.14);
  --glass:linear-gradient(135deg,rgba(255,255,255,.14),rgba(255,255,255,.03) 45%,rgba(255,255,255,.08));
  --shadow:0 20px 60px rgba(0,0,0,.7);
  --pri:#fff; --onpri:#000; --pop:rgba(15,15,15,.8);
  --s1:#8d93a1; --s2:#ffffff; --s3:#b9bfcc;
  --outline:rgba(255,255,255,.25);
  --hi1:rgba(255,255,255,.12); --hi2:rgba(255,255,255,.05);
  --pill:rgba(255,255,255,.06);
  --sheen-a:rgba(185,191,204,.12); --sheen-b:rgba(141,147,161,.08);
  --spark:223,226,234;
  color-scheme:dark;
}

*{box-sizing:border-box;margin:0;padding:0;}
html,body{background:var(--bg);color:var(--fg);transition:background-color .6s ease,color .6s ease;}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth;}
body{font-family:var(--f-body);font-weight:300;font-size:14px;line-height:1.65;min-height:100vh;-webkit-font-smoothing:antialiased;overflow-x:hidden;}
body.locked,html:not(.intro-seen) body{overflow:hidden;}
b,strong{font-weight:600;}
p{text-wrap:pretty;}
h1,h2,h3,h4{text-wrap:balance;font-weight:400;}
::selection{background:var(--fg);color:var(--bg);}
::-webkit-scrollbar{width:6px;height:6px;}
::-webkit-scrollbar-track{background:transparent;}
::-webkit-scrollbar-thumb{background:var(--g2);border-radius:99px;}
a{text-decoration:none;color:var(--fg);transition:color var(--dur-fast) var(--ease-out),opacity var(--dur-fast) var(--ease-out);}
a:hover{color:var(--gold);}
summary::-webkit-details-marker{display:none;}
svg{flex-shrink:0;}

@keyframes pulse{0%,100%{opacity:1;}50%{opacity:.35;}}
@keyframes spin{to{transform:rotate(360deg);}}
@keyframes run{from{transform:translateX(0);}to{transform:translateX(-50%);}}
@keyframes float{0%,100%{transform:translateY(0) rotate(0);}50%{transform:translateY(-12px) rotate(-.6deg);}}
@keyframes sheen{0%{transform:translate(-3vw,-3vw) rotate(-2deg) scale(1.02);}100%{transform:translate(3vw,3vw) rotate(2deg) scale(1.08);}}
@keyframes sweep{0%{transform:translateX(-50%);}100%{transform:translateX(150%);}}
@keyframes draw{to{stroke-dashoffset:0;}}
@keyframes fadeIn{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:none;}}

/* ── TYPE PRIMITIVES ── */
.script{font-family:var(--f-script);font-weight:400;line-height:1;letter-spacing:-.01em;}
.kicker{font-family:var(--f-label);font-weight:600;font-size:var(--label);letter-spacing:.45em;text-transform:uppercase;color:var(--dim);}
.label{font-family:var(--f-label);font-weight:600;font-size:var(--label);letter-spacing:.12em;text-transform:uppercase;}
.doc{font-family:var(--f-doc);}

/* ── BACKGROUND ── */
.bg-sheen{position:fixed;inset:-20%;z-index:-3;pointer-events:none;background:radial-gradient(60vw circle at 12% 8%,var(--sheen-a),transparent 60%),radial-gradient(70vw circle at 88% 82%,var(--sheen-b),transparent 62%);animation:sheen 28s ease-in-out infinite alternate;}
.bg-dots{position:fixed;inset:0;z-index:-2;pointer-events:none;overflow:hidden;background:radial-gradient(circle,var(--g2) 1.2px,transparent 1.8px) 0 0/30px 30px;-webkit-mask-image:radial-gradient(ellipse at 50% 42%,var(--mask) 30%,transparent 78%);mask-image:radial-gradient(ellipse at 50% 42%,var(--mask) 30%,transparent 78%);}
.bg-dots::after{content:"";position:absolute;inset:0;background:linear-gradient(115deg,transparent 40%,var(--g1) 50%,transparent 60%);animation:sweep 12s ease-in-out infinite;}
#bg{position:fixed;inset:0;z-index:-1;pointer-events:none;width:100%;height:100%;}
.svg-defs{position:absolute;width:0;height:0;overflow:hidden;}

/* ── GLASS — one recipe ── */
.glass,.box,.sc,.hero,.adm-banner,.mail-card,.ck-card,.itabs-outer,.nav{
  background:var(--glass);border:1px solid var(--edge);
  backdrop-filter:blur(22px) saturate(160%);-webkit-backdrop-filter:blur(22px) saturate(160%);
  box-shadow:inset 0 1px 0 var(--hi1),0 1px 0 var(--hi2),var(--shadow);
  position:relative;overflow:hidden;border-radius:24px;isolation:isolate;
}
.glass::before,.box::before,.sc::before,.hero::before,.adm-banner::before,.mail-card::before,.ck-card::before,.itabs-outer::before,.nav::before{
  content:"";position:absolute;inset:0;z-index:-1;
  background:radial-gradient(300px circle at var(--mx,50%) var(--my,0%),var(--g2),transparent 60%);
  opacity:0;transition:opacity .4s;pointer-events:none;
}
.glass:hover::before,.box:hover::before,.sc:hover::before,.hero:hover::before,.adm-banner:hover::before,.mail-card:hover::before,.ck-card:hover::before,.itabs-outer:hover::before,.nav:hover::before{opacity:1;}

/* ── SHINE SWEEP ── */
.btn,.btn-a,.conn-btn,.card,.pillar,.sc,.rail-item,.join,.upload-btn-label,.tm-gen-btn{position:relative;overflow:hidden;}
.btn::after,.btn-a::after,.conn-btn::after,.card::after,.pillar::after,.sc::after,.rail-item::after,.join::after,.upload-btn-label::after,.tm-gen-btn::after{
  content:"";position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(115deg,transparent 38%,var(--shine) 50%,transparent 62%);
  transform:translateX(-130%);will-change:transform;
}
.btn:hover::after,.btn-a:hover::after,.conn-btn:hover::after,.card:hover::after,.pillar:hover::after,.sc:hover::after,.rail-item:hover::after,.join:hover::after,.upload-btn-label:hover::after,.tm-gen-btn:hover::after{transform:translateX(130%);transition:transform 900ms var(--ease-out);}

/* ── NAVBAR ── */
.nav{position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:300;width:min(1180px,calc(100% - 28px));height:56px;border-radius:99px;display:flex;align-items:center;justify-content:space-between;gap:1.2rem;padding:0 1.4rem 0 2rem;}
.nav-logo{font-family:var(--f-script);font-size:2rem;line-height:1;letter-spacing:-.01em;color:var(--fg);white-space:nowrap;padding-top:.15em;}
.nav-logo:hover{color:var(--fg);}
.nav-track{position:relative;display:flex;align-items:center;gap:.2rem;}
.nav-pill{position:absolute;top:50%;left:0;height:34px;margin-top:-17px;width:0;border-radius:99px;background:var(--pill);border:1px solid var(--g1);opacity:0;transition:transform var(--dur-fast) var(--ease-out),width var(--dur-fast) var(--ease-out),opacity var(--dur-fast) var(--ease-out);pointer-events:none;}
.nl{position:relative;z-index:1;font-family:var(--f-label);font-weight:600;font-size:var(--label);letter-spacing:.12em;text-transform:uppercase;color:var(--dim);padding:.55rem .9rem;border-radius:99px;white-space:nowrap;}
.nl:hover,.nl.act{color:var(--fg);}
.nav-r{display:flex;align-items:center;gap:.7rem;}
.nav-r form{display:contents;}
.join{display:inline-flex;align-items:center;gap:.55rem;height:34px;padding:0 1rem 0 .35rem;border-radius:99px;background:var(--pri);color:var(--onpri);border:1px solid var(--pri);font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.2em;text-transform:uppercase;cursor:pointer;transition:opacity var(--dur-fast) var(--ease-out);}
.join .u-av{width:26px;height:26px;border-radius:99px;display:grid;place-items:center;background:var(--onpri);color:var(--pri);font-size:.55rem;letter-spacing:.06em;}
.theme-t{width:36px;height:36px;border-radius:99px;display:grid;place-items:center;background:transparent;border:1px solid var(--edge);color:var(--fg);cursor:pointer;transition:border-color var(--dur-fast) var(--ease-out),transform var(--dur-mid) var(--ease-editorial);}
.theme-t:hover{border-color:var(--gold);transform:rotate(-20deg);}
.theme-t svg{width:20px;height:20px;}
.theme-t .moon{display:none;}
[data-theme="dark"] .theme-t .sun{display:none;}
[data-theme="dark"] .theme-t .moon{display:block;}

/* ── STATUS ── */
.st-badge{display:inline-flex;align-items:center;gap:.5rem;padding:.35rem .8rem;border-radius:99px;font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.22em;text-transform:uppercase;border:1px solid var(--edge);color:var(--dim);white-space:nowrap;}
.st-dot{width:6px;height:6px;border-radius:99px;background:var(--dim);flex-shrink:0;}
.st-on{color:var(--fg);border-color:var(--gold-edge);}
.st-on .st-dot{background:var(--gold);box-shadow:0 0 0 3px var(--gold-soft);animation:pulse 2.4s ease-in-out infinite;}
.st-warn{color:var(--gold);border-color:var(--gold-edge);}
.st-warn .st-dot{background:var(--gold);animation:pulse 1.2s ease-in-out infinite;}

/* ── MAIN ── */
.mc{position:relative;max-width:1180px;margin-inline:auto;padding:9rem 6vw 7rem;}
.phead{display:flex;flex-direction:column;gap:1rem;margin-bottom:clamp(2rem,4vw,3.5rem);}
.ptitle{font-family:var(--f-script);font-size:var(--script-lg);line-height:1;letter-spacing:-.01em;font-weight:400;}
.phead p{max-width:48ch;color:var(--dim);}

/* ── INNER TABS ── */
.itabs-outer{display:flex;gap:.2rem;flex-wrap:wrap;border-radius:99px;padding:.35rem;margin-bottom:clamp(2rem,4vw,3rem);}
#itabPill{position:absolute;border-radius:99px;background:var(--pill);border:1px solid var(--edge);opacity:0;transition:left var(--dur-fast) var(--ease-out),top var(--dur-fast) var(--ease-out),width var(--dur-fast) var(--ease-out),opacity var(--dur-fast) var(--ease-out);z-index:0;}
.itab{position:relative;z-index:1;display:flex;align-items:center;gap:.5rem;padding:.6rem 1.05rem;border-radius:99px;cursor:pointer;font-family:var(--f-label);font-weight:600;font-size:var(--label);letter-spacing:.12em;text-transform:uppercase;color:var(--dim);transition:color var(--dur-fast) var(--ease-out);white-space:nowrap;user-select:none;}
.itab svg{width:14px;height:14px;}
.itab:hover,.itab.act{color:var(--fg);}

/* ── HERO CARD ── */
.hero{padding:clamp(1.6rem,3vw,2.6rem);margin-bottom:1.4rem;}
.hero-in{display:flex;align-items:center;justify-content:space-between;gap:1.4rem;flex-wrap:wrap;}
.hero-l{display:flex;align-items:center;gap:1.4rem;}
.hero-ic{width:64px;height:64px;border-radius:99px;display:grid;place-items:center;border:1px solid var(--edge);background:var(--g1);color:var(--fg);}
.hero-ic svg{width:26px;height:26px;}
.hero-title{font-family:var(--f-script);font-size:var(--script-md);line-height:1;letter-spacing:-.01em;font-weight:400;color:var(--fg);}
.hero-ver{font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.22em;color:var(--gold);padding:.2rem .65rem;border:1px solid var(--gold-edge);border-radius:99px;vertical-align:middle;margin-left:.6rem;}
.hero-desc{color:var(--dim);margin-top:.5rem;max-width:48ch;}
.hero-pills{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:1rem;}
.pill{display:inline-flex;align-items:center;gap:.45rem;padding:.3rem .8rem;border-radius:99px;font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.18em;text-transform:uppercase;border:1px solid var(--edge);color:var(--dim);}
.pill i{width:5px;height:5px;border-radius:99px;background:var(--dim);}
.p-on{color:var(--fg);}.p-on i{background:var(--gold);}
.p-warn{color:var(--gold);border-color:var(--gold-edge);}.p-warn i{background:var(--gold);}

/* ── STAT CARDS (tilt) ── */
.sg{display:grid;grid-template-columns:repeat(4,1fr);gap:1rem;margin-bottom:1.4rem;perspective:900px;}
@media(max-width:900px){.sg{grid-template-columns:1fr 1fr;}}
.sc{padding:1.5rem 1.4rem;transform-style:preserve-3d;transition:transform var(--dur-mid) var(--ease-out),border-color var(--dur-fast) var(--ease-out);overflow:hidden;}
.sc:hover{border-color:var(--outline);}
.sc-glow{display:none;}
.sc-ico{width:38px;height:38px;border-radius:99px;display:grid;place-items:center;border:1px solid var(--edge);margin-bottom:1.1rem;}
.sc-ico svg{width:16px;height:16px;}
.ci-r,.ci-g,.ci-o{color:var(--fg);}
.ci-w{color:var(--gold);border-color:var(--gold-edge);}
.sc-val{font-family:var(--f-body);font-weight:300;font-size:2.1rem;line-height:1;color:var(--fg);font-variant-numeric:tabular-nums;letter-spacing:-.02em;}
.sc-lbl{font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.25em;text-transform:uppercase;color:var(--dim);margin-top:.7rem;}

/* ── BOXES ── */
.box{margin-bottom:1.2rem;transition:border-color var(--dur-fast) var(--ease-out);}
.box:hover{border-color:var(--outline);}
.bh{display:flex;align-items:center;gap:.7rem;padding:1.05rem 1.4rem;border-bottom:1px solid var(--edge);}
.bh svg{width:15px;height:15px;}
.bt{font-family:var(--f-label);font-weight:600;font-size:var(--label);letter-spacing:.16em;text-transform:uppercase;color:var(--fg);flex:1;}
.bm{font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.16em;text-transform:uppercase;color:var(--dim);margin-left:auto;}
.shd{font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.45em;text-transform:uppercase;color:var(--dim);margin:2.4rem 0 1rem;display:flex;align-items:center;gap:.6rem;}
.shd::after{content:"";flex:1;height:1px;background:var(--edge);}
.shd svg{width:12px;height:12px;}
details.box>summary{list-style:none;cursor:pointer;}
details.box[open]>summary{border-bottom:1px solid var(--edge);}

/* ── CHIPS / TAGS ── */
.chip,.tag{display:inline-block;padding:.22rem .65rem;border-radius:99px;font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.16em;text-transform:uppercase;border:1px solid var(--edge);background:var(--g1);color:var(--fg);white-space:nowrap;}
.chip-g,.tag-g{color:var(--fg);border-color:var(--outline);}
.chip-y,.tag-y,.tag-r{color:var(--gold);border-color:var(--gold-edge);background:var(--gold-soft);}
.chip-p,.chip-b,.tag-b,.tag-d{color:var(--dim);}

/* ── TABLES ── */
table{width:100%;border-collapse:collapse;}
th{text-align:left;padding:.8rem 1.4rem;font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.22em;text-transform:uppercase;color:var(--dim);border-bottom:1px solid var(--edge);}
td{padding:.85rem 1.4rem;font-size:13px;color:var(--fg);border-bottom:1px solid var(--g2);}
tr:last-child td{border-bottom:none;}
tr:hover td{background:var(--g1);}
.td-m{font-family:var(--f-doc);font-size:12.5px;}
.td-e{text-align:center;color:var(--dim);font-style:italic;padding:2rem 1.4rem;}

/* ── LOGS — archival ── */
.la{max-height:300px;overflow-y:auto;}
.lr{display:flex;align-items:flex-start;gap:.8rem;padding:.55rem 1.4rem;border-bottom:1px solid var(--g1);font-family:var(--f-doc);font-size:12px;}
.lr:last-child{border-bottom:none;}
.lt{color:var(--dim);flex-shrink:0;font-size:11px;}
.ll{font-weight:700;letter-spacing:.08em;flex-shrink:0;width:52px;font-size:10.5px;text-transform:uppercase;color:var(--dim);}
.lm{color:var(--fg);word-break:break-word;line-height:1.5;}
.lr-reply .ll{color:var(--fg);}
.lr-warn .ll,.lr-error .ll,.lr-error .lm{color:var(--gold);}

/* ── FORMS ── */
.fld{margin-bottom:1rem;}
.flbl{display:block;font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.25em;text-transform:uppercase;color:var(--dim);margin-bottom:.5rem;}
.fi,.fs,.ai,.ta,textarea.ck-ta,.ck-ta{width:100%;padding:.75rem 1rem;background:var(--g1);border:1px solid var(--edge);border-radius:14px;color:var(--fg);font-size:13.5px;font-family:var(--f-body);font-weight:400;outline:none;transition:border-color var(--dur-fast) var(--ease-out),box-shadow var(--dur-fast) var(--ease-out),background-color var(--dur-fast) var(--ease-out);}
.ta,.ck-ta{font-family:var(--f-doc);font-size:12.5px;resize:vertical;}
.fi::placeholder,.ta::placeholder,.ai::placeholder,.ck-ta::placeholder{color:var(--dim);}
.fi:focus,.fs:focus,.ai:focus,.ta:focus,.ck-ta:focus{border-color:var(--outline);box-shadow:0 0 0 4px var(--g1);background:var(--g2);}
.fs option{background:var(--bg);color:var(--fg);}
.fhint,.hint{font-size:12px;color:var(--dim);margin-top:.45rem;line-height:1.6;max-width:56ch;}
.tr-row{display:flex;align-items:center;gap:.8rem;padding:.55rem 0;font-size:13.5px;color:var(--fg);cursor:pointer;user-select:none;}
.tck{display:none;}
.ttr{width:38px;height:22px;border-radius:99px;background:var(--g1);border:1px solid var(--edge);position:relative;transition:background-color var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out);flex-shrink:0;}
.tth{position:absolute;top:3px;left:3px;width:14px;height:14px;border-radius:99px;background:var(--dim);transition:transform var(--dur-fast) var(--ease-out),background-color var(--dur-fast) var(--ease-out);}
.tck:checked+.ttr{background:var(--pri);border-color:var(--pri);}
.tck:checked+.ttr .tth{transform:translateX(16px);background:var(--gold);}


/* ── EDIT-STYLE MALUPIT TRANSITIONS & BUTTON EFFECTS ── */
@keyframes editGlitch {
  0% { transform: translate(0, 0); filter: drop-shadow(0 0 0 rgba(255,255,255,0)); }
  20% { transform: translate(-2px, 1px) skewX(-1deg); filter: drop-shadow(-2px 0 0 rgba(212,175,55,0.4)); }
  40% { transform: translate(2px, -1px) skewX(1deg); filter: drop-shadow(2px 0 0 rgba(255,255,255,0.4)); }
  60% { transform: translate(-1px, -1px); }
  80% { transform: translate(1px, 1px); }
  100% { transform: translate(0, 0); filter: drop-shadow(0 0 0 rgba(255,255,255,0)); }
}

@keyframes btnPulseBeam {
  0% { box-shadow: 0 0 0 0 rgba(212,175,55,0.4); }
  70% { box-shadow: 0 0 0 10px rgba(212,175,55,0); }
  100% { box-shadow: 0 0 0 0 rgba(212,175,55,0); }
}

.btn, .btn-a, .conn-btn, .btn-danger, .btn-o, .btn-rm {
  position: relative;
  overflow: hidden;
  transition: all 0.22s cubic-bezier(0.16, 1, 0.3, 1) !important;
}

.btn:hover, .btn-a:hover, .conn-btn:hover {
  transform: translateY(-2px) scale(1.02) !important;
  box-shadow: 0 8px 24px -4px rgba(0,0,0,0.4), 0 0 16px rgba(212,175,55,0.25) !important;
  letter-spacing: .24em !important;
}

.btn:active, .btn-a:active, .conn-btn:active {
  transform: scale(0.96) translateY(1px) !important;
  filter: contrast(1.2) brightness(1.1);
}

.btn-danger:hover {
  transform: translateY(-2px) scale(1.03) !important;
  border-color: var(--gold) !important;
  box-shadow: 0 0 20px rgba(212,175,55,0.3) !important;
}

/* User avatar pill in Admin and Account */
.user-avatar-badge {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}
.user-avatar-img {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  object-fit: cover;
  border: 1px solid var(--gold-edge);
  box-shadow: 0 0 12px rgba(212,175,55,0.2);
  background: var(--surface);
  flex-shrink: 0;
}
.user-avatar-fallback {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--surface);
  border: 1px solid var(--border);
  font-size: 14px;
  font-weight: 700;
  color: var(--gold);
  flex-shrink: 0;
}

/* Txt file upload zone */
.txt-upload-zone {
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--surface);
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  padding: 16px;
  margin-top: 12px;
}
.txt-upload-zone:hover {
  border-color: var(--gold);
}

/* ── BUTTONS ── */
.btn,.btn-a,.conn-btn{display:inline-flex;align-items:center;justify-content:center;gap:.55rem;padding:.8rem 1.5rem;background:var(--pri);border:1px solid var(--pri);border-radius:99px;color:var(--onpri);font-family:var(--f-label);font-weight:600;font-size:var(--label);letter-spacing:.2em;text-transform:uppercase;cursor:pointer;white-space:nowrap;transition:transform var(--dur-fast) var(--ease-out),box-shadow var(--dur-fast) var(--ease-out),opacity var(--dur-fast) var(--ease-out);}
.btn svg,.btn-a svg{width:14px;height:14px;}
.btn:hover,.btn-a:hover,.conn-btn:hover{transform:translateY(-1px);box-shadow:var(--shadow);}
.btn:disabled,.conn-btn:disabled{opacity:.5;cursor:not-allowed;transform:none;}
.btn-r{background:var(--pri);}
.btn-sm{padding:.55rem 1.1rem;font-size:var(--label-xs);}
.btn-xs{padding:.35rem .8rem;font-size:var(--label-xs);letter-spacing:.14em;}
.btn-o,.btn.ghost{background:transparent;border:1px solid var(--outline);color:var(--fg);}
.btn-o:hover,.btn.ghost:hover{border-color:var(--gold);color:var(--gold);}
.btn-danger{background:transparent;border:1px solid var(--gold-edge);color:var(--gold);}
.btn-danger:hover{background:var(--gold-soft);}
.btn-hero{font-weight:800;letter-spacing:.24em;padding:1rem 1.9rem;}
.conn-btn{width:100%;}
.btn-rm{width:26px;height:26px;border-radius:99px;background:transparent;border:1px solid var(--edge);color:var(--dim);font-size:14px;cursor:pointer;display:grid;place-items:center;transition:border-color var(--dur-fast) var(--ease-out),color var(--dur-fast) var(--ease-out);padding:0;line-height:1;}
.btn-rm:hover{border-color:var(--gold);color:var(--gold);}
.add-row{display:flex;align-items:center;gap:.7rem;padding:1rem 1.4rem;border-bottom:1px solid var(--edge);}
.loading-spin{display:inline-block;width:14px;height:14px;border:1px solid var(--edge);border-top-color:var(--gold);border-radius:99px;animation:spin .9s linear infinite;vertical-align:middle;}

/* ── UPLOAD / PHOTO ── */
.photo-grid{display:flex;flex-wrap:wrap;gap:.7rem;padding:1.1rem 1.4rem;}
.photo-item{position:relative;border-radius:16px;overflow:hidden;width:92px;height:92px;border:1px solid var(--edge);}
.photo-thumb{width:100%;height:100%;object-fit:cover;filter:grayscale(1);transition:filter var(--dur-mid) var(--ease-out);}
.photo-item:hover .photo-thumb{filter:none;}
.photo-overlay{position:absolute;inset:0;background:var(--pop);display:grid;place-items:center;opacity:0;transition:opacity var(--dur-fast) var(--ease-out);}
.photo-item:hover .photo-overlay{opacity:1;}
.photo-rm-btn{width:30px;height:30px;border-radius:99px;background:var(--pri);border:none;color:var(--onpri);font-size:16px;cursor:pointer;display:grid;place-items:center;line-height:1;}
.photo-empty{padding:2rem;text-align:center;color:var(--dim);font-size:13px;}
.upload-btn-label{display:inline-flex;align-items:center;gap:.5rem;padding:.6rem 1.1rem;background:transparent;border:1px solid var(--outline);border-radius:99px;color:var(--fg);font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.18em;text-transform:uppercase;cursor:pointer;transition:border-color var(--dur-fast) var(--ease-out);}
.upload-btn-label:hover{border-color:var(--gold);}
.msg-row{display:flex;align-items:center;gap:.8rem;padding:.75rem 1.4rem;border-bottom:1px solid var(--g1);}
.msg-row:last-child{border-bottom:none;}
.msg-txt{flex:1;font-size:13.5px;color:var(--fg);}
.prebuilt-row{padding:.4rem 1.4rem;font-size:12.5px;color:var(--dim);border-bottom:1px solid var(--g1);}
.banner-preview{max-width:100%;max-height:200px;border-radius:16px;border:1px solid var(--edge);margin-bottom:.8rem;display:block;}
.banner-empty-prev{border:1px dashed var(--outline);border-radius:16px;padding:2rem;text-align:center;font-size:13px;color:var(--dim);}

/* ── STEPS ── */
.steps-g{display:flex;flex-direction:column;gap:.8rem;counter-reset:st;}
.step{display:flex;gap:1rem;align-items:flex-start;}
.snum{width:28px;height:28px;border-radius:99px;border:1px solid var(--edge);color:var(--fg);font-family:var(--f-doc);font-size:12px;font-weight:700;display:grid;place-items:center;flex-shrink:0;}
.stxt{font-size:13.5px;color:var(--fg);line-height:1.65;max-width:56ch;}

/* ── COMMANDS ── */
.cmd-section{padding:1rem 1.4rem;}
.cmd-grid{display:flex;flex-direction:column;gap:.15rem;}
.cmd-item{padding:.4rem 0;border-bottom:1px solid var(--g1);}
.cmd-name{font-family:var(--f-doc);font-size:13px;color:var(--fg);font-weight:700;}
.cmd-desc{font-size:12.5px;color:var(--dim);margin-top:.1rem;}

/* ── ADMIN ── */
.adm-banner{padding:1.6rem 1.8rem;display:flex;align-items:center;gap:1.2rem;margin-bottom:1.6rem;}
.adm-ic{width:52px;height:52px;border-radius:99px;display:grid;place-items:center;border:1px solid var(--gold-edge);color:var(--gold);}
.adm-title{font-family:var(--f-script);font-size:var(--script-md);line-height:1;font-weight:400;color:var(--fg);}
.adm-sub{font-size:13px;color:var(--dim);margin-top:.4rem;}
.key-cell{font-family:var(--f-doc);font-size:12px;color:var(--fg);background:var(--g1);border:1px solid var(--edge);padding:.2rem .6rem;border-radius:8px;cursor:pointer;user-select:all;letter-spacing:.06em;display:inline-block;}
.key-cell:hover{border-color:var(--gold);}

/* ── MAIL ── */
.mail-card{padding:1.3rem 1.5rem;margin-bottom:1rem;}
.mail-addr{font-family:var(--f-doc);font-size:16px;font-weight:700;color:var(--fg);letter-spacing:.04em;word-break:break-all;}
.inbox-item{padding:.9rem 1.4rem;border-bottom:1px solid var(--edge);display:flex;flex-direction:column;gap:.2rem;cursor:pointer;transition:background-color var(--dur-fast) var(--ease-out);}
.inbox-item:hover{background:var(--g1);}
.inbox-from{font-size:12.5px;font-weight:600;color:var(--fg);}
.inbox-subj{font-size:13px;color:var(--fg);}
.inbox-date{font-size:11px;color:var(--dim);}
.inbox-body{font-family:var(--f-doc);font-size:12.5px;color:var(--dim);white-space:pre-wrap;padding:1rem 1.4rem;background:var(--g1);border-top:1px solid var(--edge);}

/* ── ENTRY PAGE ── */
.entry{min-height:100vh;max-width:1180px;margin-inline:auto;padding:9rem 6vw 5rem;display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(2rem,5vw,5rem);align-items:center;}
.entry-hero{display:flex;flex-direction:column;align-items:center;text-align:center;gap:1.4rem;}
.float{animation:float 7s ease-in-out infinite;}
.logo-mark{width:220px;height:auto;display:block;}
.tagline{font-family:var(--f-label);font-weight:600;font-size:.85rem;letter-spacing:.4em;text-transform:uppercase;color:var(--fg);}
.entry-sub{font-family:var(--f-script);font-size:var(--script-xl);line-height:1;letter-spacing:-.01em;}
.entry-lede{max-width:48ch;color:var(--dim);}
.cta-row{display:flex;gap:12px;flex-wrap:wrap;justify-content:center;}
.ck-card{padding:clamp(1.8rem,3.4vw,2.8rem);}
.ck-card h1{font-family:var(--f-script);font-size:var(--script-md);line-height:1;letter-spacing:-.01em;font-weight:400;margin:.9rem 0 .7rem;}
.ck-card .sub{color:var(--dim);margin-bottom:1.8rem;max-width:48ch;}
.ck-card form .ta,.ck-card form .fi{margin-bottom:1.2rem;}
.ck-card .ta{min-height:130px;}
.ck-card .btn{width:100%;}
.ck-card .hint{margin:-.6rem 0 1.2rem;}
.progress-steps{display:flex;gap:.5rem;}
.ps{flex:1;height:1px;background:var(--edge);position:relative;overflow:hidden;}
.ps.done{background:var(--fg);}
.ps.act{background:var(--edge);}
.ps.act::after{content:"";position:absolute;inset:0;background:var(--gold);transform-origin:left;animation:psRun 2.4s var(--ease-editorial) infinite;}
@keyframes psRun{0%{transform:scaleX(0);}60%{transform:scaleX(1);}100%{transform:scaleX(1);opacity:0;}}
.err,.ck-err{border:1px solid var(--gold-edge);background:var(--gold-soft);border-radius:14px;padding:.8rem 1rem;font-size:13px;color:var(--fg);margin-bottom:1.2rem;}
.succ,.ck-ok{border:1px solid var(--outline);border-radius:14px;padding:.8rem 1rem;font-size:13px;color:var(--fg);margin-bottom:1.2rem;text-align:center;}
.entry-steps{margin-top:1.8rem;display:flex;flex-direction:column;gap:.6rem;}
.entry-step{display:flex;gap:.9rem;align-items:flex-start;padding:.8rem 1rem;border:1px solid var(--edge);border-radius:16px;background:var(--g1);font-size:13px;}
.entry-step .snum{width:24px;height:24px;font-size:11px;}
.fb-link{display:inline-flex;align-items:center;gap:.55rem;font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.2em;text-transform:uppercase;color:var(--dim);}
.fb-link svg{width:14px;height:14px;}
.fb-link:hover{color:var(--gold);}
.scroll-hint{display:flex;flex-direction:column;align-items:center;gap:.6rem;margin-top:1.2rem;font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.45em;text-transform:uppercase;color:var(--dim);}
.scroll-hint i{width:1px;height:42px;background:linear-gradient(var(--fg),transparent);animation:pulse 2.4s ease-in-out infinite;}
@media(max-width:900px){.entry{grid-template-columns:1fr;padding-top:8rem;}.logo-mark{width:160px;}}

/* ── TICKER ── */
.ticker{position:relative;overflow:hidden;padding:2.2rem 0;border-block:1px solid var(--edge);-webkit-mask-image:linear-gradient(90deg,transparent,var(--mask) 8%,var(--mask) 92%,transparent);mask-image:linear-gradient(90deg,transparent,var(--mask) 8%,var(--mask) 92%,transparent);}
.ticker-in,.rail-in{display:flex;width:max-content;animation:run 30s linear infinite;}
.ticker:hover .ticker-in,.rail:hover .rail-in{animation-play-state:paused;}
.ticker-in span{font-family:var(--f-script);font-size:var(--script-lg);line-height:1;letter-spacing:-.01em;padding:0 2rem;white-space:nowrap;display:flex;align-items:center;gap:4rem;}
.ticker-in span em{font-style:normal;font-family:var(--f-label);font-size:1rem;color:var(--gold);}

/* ── GOLD CARPET RAIL ── */
.rail{position:relative;overflow:hidden;background:var(--noir);border-block:1px solid;border-image:linear-gradient(90deg,var(--gold-dk),var(--gold-lt),var(--gold),var(--gold-lt),var(--gold-dk)) 1;padding:1.1rem 0;-webkit-mask-image:linear-gradient(90deg,transparent,var(--mask) 8%,var(--mask) 92%,transparent);mask-image:linear-gradient(90deg,transparent,var(--mask) 8%,var(--mask) 92%,transparent);}
.rail-in{animation-duration:40s;}
.rail-item{font-family:var(--f-label);font-weight:600;font-size:var(--label);letter-spacing:.45em;text-transform:uppercase;color:var(--on-noir);padding:.4rem 2.6rem;white-space:nowrap;}

/* ── FOOTER ── */
.foot{padding:5rem 6vw 3rem;}
.foot-grid{max-width:1180px;margin-inline:auto;display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:3rem;}
.foot-mark{font-family:var(--f-script);font-size:var(--script-lg);line-height:1;letter-spacing:-.01em;}
.foot p{color:var(--dim);max-width:36ch;margin-top:1rem;}
.foot h4{font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.45em;text-transform:uppercase;color:var(--dim);margin-bottom:1.2rem;}
.foot ul{list-style:none;display:flex;flex-direction:column;gap:.6rem;}
.foot li,.foot li a{font-family:var(--f-label);font-weight:600;font-size:var(--label);letter-spacing:.14em;text-transform:uppercase;color:var(--fg);}
.foot li span{color:var(--dim);}
.foot-bot{max-width:1180px;margin:4rem auto 0;padding-top:1.6rem;border-top:1px solid var(--edge);display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap;font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.3em;text-transform:uppercase;color:var(--dim);}
@media(max-width:800px){.foot-grid{grid-template-columns:1fr;gap:2.4rem;}}

/* ── SCROLL REVEAL ── */
.rv{opacity:0;transform:translateY(34px);filter:blur(6px);transition:opacity var(--dur-slow) var(--ease-out),transform var(--dur-slow) var(--ease-out),filter var(--dur-slow) var(--ease-out);transition-delay:calc(var(--i,0) * 90ms);}
.rv.in{opacity:1;transform:translateY(0);filter:none;}

/* ── LOADER ── */
#loader{position:fixed;inset:0;z-index:10000;background:var(--bg);display:grid;place-items:center;transition:opacity 1000ms var(--ease-out),filter 1000ms var(--ease-out);}
#loader.out{opacity:0;filter:blur(30px);pointer-events:none;}
.intro-seen #loader{display:none;}
.loader-in{display:flex;flex-direction:column;align-items:center;gap:1.4rem;}
.loader-in svg{width:150px;height:150px;}
.loader-in path{fill:none;stroke:url(#silver);stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:1;stroke-dashoffset:1;animation:draw 1200ms var(--ease-editorial) forwards;animation-delay:calc(var(--i) * 180ms);}
.loader-word{font-family:var(--f-script);font-size:var(--script-lg);line-height:1;opacity:0;animation:fadeIn var(--dur-slow) var(--ease-out) 1.4s forwards;}
.loader-tag{font-family:var(--f-label);font-weight:600;font-size:var(--label-xs);letter-spacing:.45em;text-transform:uppercase;color:var(--dim);opacity:0;animation:fadeIn var(--dur-slow) var(--ease-out) 1.8s forwards;}

/* ── SHUTTER ── */
#shutter{position:fixed;inset:0;z-index:9000;pointer-events:none;}
#shutter .sh{position:fixed;top:0;bottom:0;width:16.67%;left:calc(var(--i) * 16.666%);background:var(--pri);transform:scaleY(0);transform-origin:top;transition:transform var(--dur-mid) var(--ease-editorial);transition-delay:calc(var(--i) * 55ms);}
#shutter.close .sh{transform:scaleY(1);}
.shut #shutter .sh{transform:scaleY(1);transition:none;}
#shutter.opening .sh{transform-origin:bottom;transition:transform var(--dur-mid) var(--ease-editorial);transition-delay:calc((5 - var(--i)) * 55ms);}
#shutter .sh-name{position:fixed;inset:0;display:grid;place-items:center;font-family:var(--f-script);font-size:var(--script-xl);line-height:1;color:var(--onpri);opacity:0;transition:opacity var(--dur-fast) var(--ease-out);}
#shutter.close .sh-name,.shut #shutter .sh-name{opacity:1;transition-delay:300ms;}
.shut #shutter .sh-name{transition:none;}
#shutter.opening .sh-name{opacity:0;transition-delay:0s;}

/* ── CURSOR ── */
.cursor{display:none;}
@media (pointer:fine){
  body.fine,body.fine *{cursor:none !important;}
  body.fine .cursor{display:block;position:fixed;left:0;top:0;z-index:9999;pointer-events:none;width:22px;height:22px;margin:-11px 0 0 -11px;color:var(--fg);transition:width var(--dur-fast) var(--ease-out),height var(--dur-fast) var(--ease-out),margin var(--dur-fast) var(--ease-out),color var(--dur-fast) var(--ease-out);will-change:transform;}
  body.fine .cursor svg{width:100%;height:100%;animation:spin 6s linear infinite;}
  body.fine .cursor.big{width:54px;height:54px;margin:-27px 0 0 -27px;color:var(--gold);}
  .c-spark{position:fixed;left:0;top:0;z-index:9998;pointer-events:none;width:8px;height:8px;margin:-4px 0 0 -4px;color:var(--gold);transition:opacity 600ms var(--ease-out),transform 600ms var(--ease-out);}
}

/* ── MOBILE ── */
@media(max-width:980px){
  .nav{height:auto;flex-wrap:wrap;border-radius:28px;padding:.7rem 1rem .5rem 1.4rem;row-gap:.3rem;}
  .nav-track{order:3;width:100%;overflow-x:auto;scrollbar-width:none;padding-bottom:.2rem;}
  .nav-track::-webkit-scrollbar{display:none;}
  .nav-r .st-badge,.join .j-lbl{display:none;}
  .join{padding:0 .35rem;}
  .mc{padding:10.5rem 5vw 5rem;}
}
@media(max-width:700px){.sg{grid-template-columns:1fr 1fr;}.hero-in{flex-direction:column;align-items:flex-start;}.bh{padding:.9rem 1.1rem;}td,th{padding:.7rem 1rem;}}

/* tempmail + mobile refinements */
.tm-gen-btn,.tm-refresh-btn,.tm-copy-btn{font-family:var(--f-label) !important;font-weight:600 !important;letter-spacing:.2em !important;text-transform:uppercase;font-size:var(--label-xs) !important;border-radius:99px !important;}
.tm-gen-btn{background:var(--pri) !important;color:var(--onpri) !important;box-shadow:none !important;}
@media(max-width:700px){.itabs-outer{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;}.itabs-outer::-webkit-scrollbar{display:none;}}

@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation-duration:.001ms !important;animation-iteration-count:1 !important;transition-duration:.001ms !important;}
  .float{animation:none !important;}
  .rv{opacity:1;transform:none;filter:none;}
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
<title>DUMMYL BOT — ${isCookieStep?"Connect Account":"License Key"}</title>
${NOIR_HEAD}
<style>${CSS}</style>
</head><body>
${NOIR_CHROME}
<header class="nav">
  <a class="nav-logo" href="/">Dummyl</a>
  <div class="nav-r">
    <span class="kicker" style="font-size:var(--label-xs);letter-spacing:.3em">${isCookieStep?"Step I — Connect":"Step II — Licence"}</span>
    ${NOIR_TOGGLE}
  </div>
</header>
<main class="entry">
  <section class="entry-hero">
    <div class="float">${NOIR_LOGO}</div>
    <div class="tagline">Messenger Automation</div>
    <h2 class="entry-sub">Messenger Bot Controller</h2>
    <p class="entry-lede">Facebook Messenger bot dashboard. Control your loops, auto-replies, voice messages and threads in real-time.</p>
    <div class="cta-row float">
      <a class="btn btn-hero" href="#entryCard">${isCookieStep?"Begin":"Enter Key"}</a>
      ${isCookieStep?`<a class="btn ghost" href="#entrySteps">How it works</a>`:`<a class="btn ghost" href="https://www.facebook.com/profile.php?id=61580437366762" target="_blank" rel="noopener">Contact Support</a>`}
    </div>
    <div class="scroll-hint"><i></i>Scroll</div>
  </section>
  <section class="ck-card" id="entryCard">
    <div class="progress-steps">
      <div class="ps ${isCookieStep?"act":"done"}"></div>
      <div class="ps ${!isCookieStep?"act":""}"></div>
    </div>
  ${isCookieStep ? `
    <div class="kicker" style="margin-top:1.6rem">Chapter I</div>
    <h1>Connect your account</h1>
    <p class="sub">Paste your Facebook session cookie to identify your bot account.</p>
    ${error?`<div class="err">${esc(error)}</div>`:""}
    <form method="POST" action="/api/entry/cookie" id="ckForm">
      <label class="flbl">fbstate.json Cookie</label>
      <textarea class="ta" name="cookie" placeholder='[{"key":"c_user","value":"100xxx","domain":".facebook.com",...},...]' required></textarea>
      <button class="btn btn-hero" type="submit" id="ckBtn">Verify &amp; Continue</button>
    </form>
    <div class="entry-steps" id="entrySteps">
      <div class="entry-step"><span class="snum">1</span><div>Install <b>c3c-ufc-utility</b> extension on Chrome</div></div>
      <div class="entry-step"><span class="snum">2</span><div>Log in to <b>facebook.com</b>, click extension → <b>Export as JSON</b></div></div>
      <div class="entry-step"><span class="snum">3</span><div>Paste the JSON above and click <b>Verify &amp; Continue</b></div></div>
    </div>
  ` : `
    <div class="kicker" style="margin-top:1.6rem">Chapter II</div>
    <h1>Enter your licence key</h1>
    <p class="sub">You're connected as <b style="color:var(--gold)">${esc(successName)}</b>. Enter your license key to access the dashboard.</p>
    ${error?`<div class="err">${esc(error)}</div>`:""}
    <form method="POST" action="/api/entry/key">
      <input type="hidden" name="botName" value="${esc(successName)}">
      <label class="flbl">License Key</label>
      <input class="fi" type="text" name="licenseKey" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" required autocomplete="off" style="letter-spacing:.12em;font-family:var(--f-doc);font-size:15px;">
      <p class="hint">If you don't have a key, contact the developer to purchase one.</p>
      <button class="btn btn-hero" type="submit">Access Dashboard</button>
    </form>
    <div style="text-align:center;margin-top:1.6rem;">
      <a href="https://www.facebook.com/profile.php?id=61580437366762" target="_blank" rel="noopener" class="fb-link">${I.fb} <span>Contact developer on Facebook</span></a>
    </div>
  `}
  </section>
</main>
${noirTicker()}
${noirRail()}
<footer class="foot"><div class="foot-bot" style="margin-top:0"><span>© ${new Date().getFullYear()} Dummyl Bot</span><span>Crafted by Kyle Gaspari</span></div></footer>
<script>${COSMOS_JS}</script>
<script>
var form=document.getElementById('ckForm');
if(form){form.addEventListener('submit',function(e){
  var btn=document.getElementById('ckBtn');
  if(btn){btn.disabled=true;btn.innerHTML='<span class="loading-spin"></span> Verifying';}
});}
</script>
</body></html>`;
}

// ─── NOIR SHARED BLOCKS ───────────────────────────────────────────────────────
function noirTicker() {
    const one = ["Loop & Auto-Reply Bot","Spam defense active","Realtime control","Session keeper","Always on"].map(p=>`<span>${p}<em><svg viewBox="0 0 24 24" width="10" height="10" style="vertical-align:middle;fill:currentColor;display:inline-block"><path d="M12 2.04C6.5 2.04 2 6.53 2 12.06C2 17.06 5.66 21.21 10.44 21.96V14.96H7.9V12.06H10.44V9.85C10.44 7.34 11.93 5.96 14.22 5.96C15.31 5.96 16.45 6.15 16.45 6.15V8.62H15.19C13.95 8.62 13.56 9.39 13.56 10.18V12.06H16.34L15.89 14.96H13.56V21.96A10 10 0 0 0 22 12.06C22 6.53 17.5 2.04 12 2.04Z"/></svg></em></span>`).join("");
    return `<section class="ticker" aria-hidden="true"><div class="ticker-in">${one}${one}</div></section>`;
}
function noirRail() {
    const one = ["Messenger","Node.js","YouTube","Google TTS","Railway","Render","Replit","FCA Unofficial"].map(p=>`<span class="rail-item">${p}</span>`).join("");
    return `<section class="rail" aria-hidden="true"><div class="rail-in">${one}${one}</div></section>`;
}

// ─── LAYOUT ────────────────────────────────────────────────────────────────────
function buildLayout(session, mainTab, content) {
    const uid = session.userId;
    const us  = getUserState(uid);
    const statusClass = us.loggedIn ? "st-on" : us.reconnecting ? "st-warn" : "st-off";
    const statusLabel = us.loggedIn ? "Online" : us.reconnecting ? "Connecting" : "Offline";
    const displayName = session.username || us.botName || "User";
    const initials = displayName.slice(0,2).toUpperCase();

    const navItems = [
        {id:"dashboard",   label:"Dashboard",    short:"Dashboard", title:"The Dashboard"},
        {id:"account",     label:"Account Status",short:"Account",  title:"Account Status"},
        {id:"tempmail",    label:"Temp Mail",    short:"Temp Mail", title:"Temp Mail"},
        {id:"profileguard",label:"Profile Guard", short:"Guard",    title:"Profile Guard"},
        {id:"about",       label:"About",         short:"About",    title:"The Atelier"},
        ...(session.isAdmin ? [{id:"admin",label:"Admin Panel",short:"Admin",title:"Admin"}] : []),
    ];
    const cur = navItems.find(n=>n.id===mainTab) || navItems[0];
    const nav = navItems.map(n=>`<a class="nl${mainTab===n.id?" act":""}" href="/?tab=${n.id}" data-route="${n.title}" title="${n.label}">${n.short}</a>`).join("");
    const sitemap = navItems.map(n=>`<li><a href="/?tab=${n.id}" data-route="${n.title}">${n.label}</a></li>`).join("");

    return `<!DOCTYPE html>
<html lang="en" data-theme="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DUMMYL BOT — ${cur.label}</title>
${NOIR_HEAD}
<style>${CSS}</style>
</head><body>
${NOIR_CHROME}
<header class="nav" id="nav">
  <a class="nav-logo" href="/?tab=dashboard" data-route="The Dashboard">Dummyl</a>
  <nav class="nav-track" id="navTrack"><span class="nav-pill" id="navPill"></span>${nav}</nav>
  <div class="nav-r">
    <div class="st-badge ${statusClass}"><span class="st-dot"></span>${statusLabel}</div>
    <form method="POST" action="/api/auth/logout">
      <button class="join" type="submit" title="Sign out — ${esc(displayName)} (${session.isAdmin?"Administrator":"Member"})"><span class="u-av">${initials}</span><span class="j-lbl">Sign Out</span></button>
    </form>
    ${NOIR_TOGGLE}
  </div>
</header>
<main class="mc" id="mw">
  <div class="phead">
    <div class="kicker">${esc(us.botName||"No bot connected")} — ${session.isAdmin?"Administrator":"Member"}</div>
    <h1 class="ptitle">${cur.title}</h1>
  </div>
  ${content}
</main>
${noirTicker()}
${noirRail()}
<footer class="foot">
  <div class="foot-grid">
    <div><div class="foot-mark">Dummyl</div><p>Messenger automation bot with custom loops, auto-replies, and thread controls.</p></div>
    <div><h4>Sitemap</h4><ul>${sitemap}</ul></div>
    <div><h4>Status</h4><ul>
      <li><span>Bot</span> — ${esc(us.botName||"None")}</li>
      <li><span>State</span> — ${statusLabel}</li>
      <li><span>Signed in</span> — ${esc(displayName)}</li>
      <li><span>Prefix</span> — !</li>
    </ul></div>
  </div>
  <div class="foot-bot"><span>© ${new Date().getFullYear()} Dummyl Bot</span><span>Crafted by Kyle Gaspari</span></div>
</footer>
<script>
${COSMOS_JS}
if(!sessionStorage.getItem('_vw')){sessionStorage.setItem('_vw','1');if('speechSynthesis' in window){var _vu=new SpeechSynthesisUtterance('Welcome to Facebook Dummy Bot');_vu.pitch=1.05;_vu.rate=0.88;_vu.volume=0.82;_vu.lang='en-US';setTimeout(function(){window.speechSynthesis.speak(_vu);},1000);}}
</script>
</body></html>`;
}

// ─── OVERVIEW ─────────────────────────────────────────────────────────────────
function buildOverviewContent(uid) {
    const us  = getUserState(uid);
    const acct= getAccountInfo(uid);
    const statusClass = us.loggedIn?"p-on":us.reconnecting?"p-warn":"p-off";
    const statusLabel = us.loggedIn?"Online":us.reconnecting?"Connecting":"Offline";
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
</div>`).join("") : `<div style="padding:22px;text-align:center;color:var(--gray2);font-size:12px">No logs yet</div>`;

    return `
<div class="hero">
  <div class="hero-in">
    <div class="hero-l">
      ${(()=>{
        const fbUid = acct.uid || session.accountId;
        const pic = acct.profilePic || (fbUid ? `https://graph.facebook.com/${fbUid}/picture?type=large&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662` : "");
        return pic ? `<img src="${pic}" class="user-avatar-img" style="width:54px;height:54px;border-width:2px;" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"><div class="hero-ic" style="display:none">${I.bot}</div>` : `<div class="hero-ic">${I.bot}</div>`;
      })()}
      <div>
        <div class="hero-title">Dummyl Bot <span class="hero-ver">v2.4</span></div>
        <div class="hero-desc">${esc(acct.name||us.botName||"Awaiting login")} ${acct.uid?`· ID: ${esc(acct.uid)}`:""}
        </div>
        <div class="hero-pills">
          <span class="pill ${statusClass}"><i></i>${statusLabel}</span>
          ${loopCount?`<span class="pill p-on"><i></i>${loopCount} Loop${loopCount>1?"s":""} Active</span>`:""}
          ${autoCount?`<span class="pill p-warn"><i></i>${autoCount} Auto-Respond</span>`:""}
          <span class="pill p-off">Uptime: ${getUptime(uid)}</span>
        </div>
      </div>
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
  <div class="bh"><span class="chip chip-b">HOURLY</span><span class="bt">Messages Sent (24h)</span></div>
  <div style="padding:16px 20px">
    <canvas id="hchart" style="width:100%;height:90px;display:block;"></canvas>
  </div>
</div>
<div class="box">
  <div class="bh"><span class="chip">LOG</span><span class="bt">Live Console</span><span class="bm">${logs.length} entries</span></div>
  <div class="la">${logsHtml}</div>
</div>
<script>
(function(){
  var cv=document.getElementById('hchart');
  if(!cv)return;
  fetch('/api/hourly-stats').then(r=>r.json()).then(data=>{
    cv.width=cv.offsetWidth*window.devicePixelRatio||cv.offsetWidth;
    cv.height=90*window.devicePixelRatio||90;
    cv.style.width='100%';cv.style.height='90px';
    var cx=cv.getContext('2d');
    var max=Math.max.apply(null,data.concat([1]));
    var w=cv.width/24;
    data.forEach(function(v,i){
      var h=(v/max)*(cv.height-10)+2;
      var grd=cx.createLinearGradient(0,cv.height-h,0,cv.height);
      grd.addColorStop(0,'var(--outline)');
      grd.addColorStop(1,'var(--g2)');
      cx.fillStyle=grd;
      cx.beginPath();cx.roundRect(i*w+2,cv.height-h,w-4,h,2);cx.fill();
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
    const alerts=(us.alerts||[]).slice(0,20);
    const alertHtml=alerts.length?alerts.map(a=>`<div class="lr lr-${a.type}"><span class="lt">${esc(a.time||"")}</span><span class="ll">${(a.type||"").toUpperCase()}</span><span class="lm">${esc((a.message||"").slice(0,120))}</span></div>`).join(""):
        `<div style="padding:22px;text-align:center;color:var(--gray2);font-size:12px">No alerts</div>`;
    const userObj = auth.getUser(uid) || {};
    return `
<div class="sg" style="grid-template-columns:repeat(3,1fr)">
  <div class="sc"><div class="sc-glow gc-r"></div><div class="sc-ico ci-r">${I.user}</div><div class="sc-val">${esc(acct.name||us.botName||"—")}</div><div class="sc-lbl">Bot Account Name</div></div>
  <div class="sc"><div class="sc-glow gc-w"></div><div class="sc-ico ci-w"><svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg></div><div class="sc-val">${esc(acct.uid||"—")}</div><div class="sc-lbl">Bot Facebook ID</div></div>
  <div class="sc"><div class="sc-glow gc-o"></div><div class="sc-ico ci-o">${I.clock}</div><div class="sc-val">${getUptime(uid)}</div><div class="sc-lbl">Uptime</div></div>
</div>
<div class="box" style="padding:18px 20px">
  <div class="bt" style="margin-bottom:14px">Session Info</div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
    <div style="font-size:12px;color:var(--gray)">IP Address</div><div style="font-size:12px;color:var(--off);font-family:monospace">${esc(userObj.ip||"—")}</div>
    <div style="font-size:12px;color:var(--gray)">Device / Browser</div><div style="font-size:12px;color:var(--off);word-break:break-all">${esc((userObj.userAgent||"—").slice(0,80))}</div>
    <div style="font-size:12px;color:var(--gray)">Last Seen</div><div style="font-size:12px;color:var(--off)">${userObj.lastSeen?new Date(userObj.lastSeen).toLocaleString():"—"}</div>
    <div style="font-size:12px;color:var(--gray)">Account ID</div><div style="font-size:12px;color:var(--off);font-family:monospace">${esc(uid)}</div>
  </div>
</div>
<div class="box">
  <div class="bh"><span class="chip chip-y">ALERTS</span><span class="bt">Recent Alerts</span><span class="bm">${alerts.length} alerts</span></div>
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
        const isActive=!!activeMap[u.id];
        const keyObj = allKeys.find(k=>k.userId===u.id&&!k.revoked);
        const avatarSrc = u.profilePic || (u.accountId ? `https://graph.facebook.com/${esc(u.accountId)}/picture?type=large&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662` : "");
        const initials = ((u.botName||u.username||"U")[0]||"U").toUpperCase();
        return `<tr>
<td>
  <div class="user-avatar-badge">
    ${avatarSrc ? `<img class="user-avatar-img" src="${avatarSrc}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" loading="lazy"><div class="user-avatar-fallback" style="display:none">${initials}</div>` : `<div class="user-avatar-fallback">${initials}</div>`}
    <div>
      <b style="color:var(--white);font-size:13px">${esc(u.botName||u.username||"(unnamed)")}</b>
      <div style="font-size:10.5px;color:var(--gray)">${esc(u.id)}</div>
      ${u.accountId?`<div style="font-size:10px;color:var(--gold);font-family:monospace">FB UID: ${esc(u.accountId)}</div>`:""}
    </div>
  </div>
</td>
<td>${isActive?`<span class="tag tag-g">Online</span>`:`<span class="tag tag-d">Offline</span>`}</td>
<td>
  ${u.ip?`<div style="font-family:monospace;font-size:11px;color:var(--off)">${esc(u.ip)}</div>`:`<span style="color:var(--gray2)">—</span>`}
  ${u.userAgent?`<div style="font-size:10px;color:var(--gray2);max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(u.userAgent)}">${esc(u.userAgent.slice(0,50))}</div>`:""}
</td>
<td>${keyObj?`<span class="key-cell" title="Click to copy" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(keyObj.key)}').then(()=>this.style.borderColor='var(--fg)')">${esc(keyObj.key)}</span>`:`<span style="color:var(--gray2);font-size:11px">${u.isAdmin?"ADMIN KEY":"No key"}</span>`}</td>
<td style="font-size:11px;color:var(--gray)">${u.lastSeen?new Date(u.lastSeen).toLocaleString():"Never"}</td>
<td>${u.isBanned?`<span class="tag tag-r">BANNED</span>`:(u.isAdmin?`<span class="tag tag-b">ADMIN</span>`:`<span class="tag tag-g">ACTIVE</span>`)}</td>
<td><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
  ${!u.isAdmin&&!u.isBanned?`<form method="POST" action="/admin/ban" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-danger btn-xs" style="background:rgba(212,175,55,0.08);border-color:var(--gold)">⚡ Ban</button></form>`:""}
  ${!u.isAdmin&&u.isBanned?`<form method="POST" action="/admin/unban" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-o btn-xs" style="border-color:var(--white);color:var(--white)">✓ Unban</button></form>`:""}
  ${!u.isAdmin?`<form method="POST" action="/admin/delete" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-xs" style="background:transparent;border:1px solid var(--border);color:var(--gray);opacity:0.8" onclick="return confirm('Delete this user?')">✕ Delete</button></form>`:""}
</div></td>
</tr>`;
    }).join("");

    const keyRows = allKeys.map(k=>`<tr>
<td class="td-m"><span class="key-cell" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(k.key)}').then(()=>this.style.borderColor='var(--fg)')">${esc(k.key)}</span></td>
<td style="font-size:12px;color:var(--off)">${esc(k.label||"—")}</td>
<td style="font-size:11px;color:var(--gray)">${esc(k.userId)}</td>
<td>${k.revoked?`<span class="tag tag-r">REVOKED</span>`:`<span class="tag tag-g">ACTIVE</span>`}</td>
<td style="font-size:11px;color:var(--gray)">${k.createdAt?new Date(k.createdAt).toLocaleString():"—"}</td>
<td>
  ${!k.revoked?`<form method="POST" action="/admin/revoke-key" style="margin:0"><input type="hidden" name="key" value="${esc(k.key)}"/><button class="btn btn-danger btn-xs">Revoke</button></form>`:`<span style="color:var(--gray2);font-size:11px">Revoked</span>`}
</td>
</tr>`).join("");

    return `
<div class="adm-banner">
  <div class="adm-ic">${I.shield}</div>
  <div><div class="adm-title">Admin Control Panel</div><div class="adm-sub">${users.length} users — ${activeSess.length} online now — ${allKeys.filter(k=>!k.revoked).length} active keys</div></div>
</div>
<div class="sg" style="grid-template-columns:repeat(4,1fr)">
  <div class="sc"><div class="sc-glow gc-r"></div><div class="sc-ico ci-r">${I.user}</div><div class="sc-val">${users.length}</div><div class="sc-lbl">Total Users</div></div>
  <div class="sc"><div class="sc-glow gc-w"></div><div class="sc-ico ci-w">${I.shield}</div><div class="sc-val">${activeSess.length}</div><div class="sc-lbl">Online Now</div></div>
  <div class="sc"><div class="sc-glow gc-g"></div><div class="sc-ico ci-g">${I.key}</div><div class="sc-val">${allKeys.filter(k=>!k.revoked).length}</div><div class="sc-lbl">Active Keys</div></div>
  <div class="sc"><div class="sc-glow gc-o"></div><div class="sc-ico ci-o">${I.shield}</div><div class="sc-val">${users.filter(u=>u.isBanned).length}</div><div class="sc-lbl">Banned</div></div>
</div>

<div class="box">
  <div class="bh"><span class="chip chip-g">GENERATE</span><span class="bt">Generate License Key</span></div>
  <div style="padding:16px 20px">
    <form method="POST" action="/admin/generate-key" style="display:flex;gap:10px;align-items:center">
      <input class="ai" name="label" placeholder="Label (e.g. John's key)" style="max-width:300px">
      <button class="btn btn-r btn-sm" type="submit">${I.key} Generate Key</button>
    </form>
    ${(()=>{
        const lastKey = allKeys.slice(-1)[0];
        return lastKey && !lastKey.revoked ? `<div style="margin-top:12px;padding:12px 16px;background:var(--g1);border:1px solid var(--g2);border-radius:10px;display:flex;align-items:center;gap:10px"><span style="font-size:11px;color:var(--gray)">Latest key:</span><span class="key-cell" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(lastKey.key)}').then(()=>this.style.borderColor='var(--gold)')">${esc(lastKey.key)}</span><span style="font-size:11px;color:var(--gray2)">${esc(lastKey.label||"")}</span></div>` : "";
    })()}
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip">${I.key} KEYS</span><span class="bt">All License Keys</span><span class="bm">${allKeys.length} total</span></div>
  <table><thead><tr><th>Key</th><th>Label</th><th>User ID</th><th>Status</th><th>Created</th><th>Action</th></tr></thead>
  <tbody>${keyRows||`<tr><td colspan="6" class="td-e">No keys generated yet</td></tr>`}</tbody></table>
</div>

<div class="box">
  <div class="bh"><span class="chip">USERS</span><span class="bt">Registered Accounts</span><span class="bm">${users.length} total</span></div>
  <table><thead><tr><th>Bot Name / ID</th><th>Status</th><th>IP / Device</th><th>License Key</th><th>Last Seen</th><th>Role</th><th>Actions</th></tr></thead>
  <tbody>${rows||`<tr><td colspan="7" class="td-e">No users</td></tr>`}</tbody>
</table>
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
