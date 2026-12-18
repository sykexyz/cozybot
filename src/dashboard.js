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

function readCustomReplies(uid)    { try{const d=JSON.parse(fs.readFileSync(uFile(uid,"custom_replies.json"),"utf8"));return Array.isArray(d)?d:[];}catch(_){return[];} }
function writeCustomReplies(uid,a) { auth.ensureUserDataDir(uid);fs.writeFileSync(uFile(uid,"custom_replies.json"),JSON.stringify(a,null,2),"utf8"); }
function readAutoReplies(uid)      { try{const d=JSON.parse(fs.readFileSync(uFile(uid,"auto_replies.json"),"utf8"));return Array.isArray(d)?d:[];}catch(_){return[];} }
function writeAutoReplies(uid,a)   { auth.ensureUserDataDir(uid);fs.writeFileSync(uFile(uid,"auto_replies.json"),JSON.stringify(a,null,2),"utf8"); }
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
// ─── AESTHETIC MONOCHROME — head, chrome, motion ─────────────────────────────
const FB_PATH = "M12 2.04C6.5 2.04 2 6.53 2 12.06C2 17.06 5.66 21.21 10.44 21.96V14.96H7.9V12.06H10.44V9.85C10.44 7.34 11.93 5.96 14.22 5.96C15.31 5.96 16.45 6.15 16.45 6.15V8.62H15.19C13.95 8.62 13.56 9.39 13.56 10.18V12.06H16.34L15.89 14.96H13.56V21.96A10 10 0 0 0 22 12.06C22 6.53 17.5 2.04 12 2.04Z";
function fbMark(cls="", size=22){ return `<svg class="fbm ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="${FB_PATH}" fill="url(#silver)"/></svg>`; }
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
<link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@500;700;900&family=Plus+Jakarta+Sans:wght@300;400;500;600;700&family=Space+Mono:wght@400;700&display=swap" rel="stylesheet">
<script>(function(){var d=document.documentElement,t=null;try{t=localStorage.getItem('v-theme');}catch(e){}if(t!=='dark'&&t!=='light')t='dark';d.setAttribute('data-theme',t);try{var rm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;if(sessionStorage.getItem('v-intro')||rm)d.classList.add('intro-seen');var r=sessionStorage.getItem('v-route');if(r){d.classList.add('shut');}}catch(e){d.classList.add('intro-seen');}})();</script>`;

const NOIR_CHROME = `<svg class="svg-defs" aria-hidden="true" focusable="false"><defs>
  <linearGradient id="silver" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="#707580"/>
    <stop offset="25%" stop-color="#f5f7fa"/>
    <stop offset="50%" stop-color="#a0a5b2"/>
    <stop offset="75%" stop-color="#ffffff"/>
    <stop offset="100%" stop-color="#555963"/>
    <animateTransform attributeName="gradientTransform" type="translate" values="-.5 -.5;.5 .5;-.5 -.5" dur="6s" repeatCount="indefinite"/>
  </linearGradient>
</defs></svg>
<div class="ambient-glow" aria-hidden="true"><i></i><i></i></div>
<canvas id="bg" aria-hidden="true"></canvas>
<div class="grain" aria-hidden="true"></div>
<div id="loader" aria-hidden="true">
  <div class="ld-curtain ld-curtain-l"></div><div class="ld-curtain ld-curtain-r"></div>
  <div class="ld-in">
    <div class="ld-mark">${fbMark("", 44)}</div>
    <div class="ld-brand">DUMMYL</div>
    <div class="ld-sub">Automation Reimagined</div>
    <div class="ld-line"><b id="ldBar"></b></div>
  </div>
</div>
<div id="shutter" aria-hidden="true"><div class="sh-curtain sh-curtain-t"></div><div class="sh-curtain sh-curtain-b"></div><div class="sh-name" id="shName"></div></div>
<div class="cursor" id="cursor" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="${FB_PATH}" fill="url(#silver)"/></svg></div>
<div class="cring" id="cring" aria-hidden="true"></div>`;

const NOIR_TOGGLE = `<button class="theme-t" id="themeT" type="button" aria-label="Toggle monochrome palette"><svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg><svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg></button>`;

const COSMOS_JS = `
(function(){
  var D=document,H=D.documentElement,B=D.body;
  var reduce=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  function ss(k,v){try{if(v===undefined)return sessionStorage.getItem(k);if(v===null)sessionStorage.removeItem(k);else sessionStorage.setItem(k,v);}catch(e){return null;}}

  /* theme toggle */
  var tt=D.getElementById('themeT');
  if(tt)tt.addEventListener('click',function(){
    var n=H.getAttribute('data-theme')==='dark'?'light':'dark';
    H.classList.add('theme-fade');
    setTimeout(function(){H.setAttribute('data-theme',n);try{localStorage.setItem('v-theme',n);}catch(e){}readColors();},160);
    setTimeout(function(){H.classList.remove('theme-fade');},500);
  });

  /* loader — plays once per browser session */
  var ld=D.getElementById('loader');
  if(ld){
    if(ss('v-intro')||reduce){
      ld.remove();
    } else {
      var bar=D.getElementById('ldBar');
      var p=0,st=Date.now(),dur=1300;
      function tick(){
        var el=Date.now()-st;
        p=Math.min(100,Math.floor((el/dur)*100));
        if(bar)bar.style.width=p+'%';
        if(el<dur){requestAnimationFrame(tick);}
        else{
          ss('v-intro','1');
          H.classList.add('intro-done');
          setTimeout(function(){if(ld)ld.remove();},500);
        }
      }
      requestAnimationFrame(tick);
    }
  }

  /* smooth shutter transition */
  var rTarget=ss('v-route');
  if(rTarget){
    ss('v-route',null);
    var sh=D.getElementById('shutter'),shN=D.getElementById('shName');
    if(sh&&shN){
      shN.textContent=rTarget;
      sh.classList.add('sh-reveal');
      setTimeout(function(){sh.classList.remove('sh-reveal');H.classList.remove('shut');},550);
    } else {H.classList.remove('shut');}
  }

  function doTransition(targetName,url){
    if(reduce){location.href=url;return;}
    var sh=D.getElementById('shutter'),shN=D.getElementById('shName');
    if(!sh){location.href=url;return;}
    if(shN)shN.textContent=targetName||'';
    sh.classList.add('sh-enter');
    ss('v-route',targetName||'');
    setTimeout(function(){location.href=url;},380);
  }

  /* intercept links */
  D.addEventListener('click',function(e){
    var a=e.target.closest('a[data-route]');
    if(!a)return;
    var href=a.getAttribute('href');
    if(!href||href.startsWith('#')||a.target==='_blank'||e.metaKey||e.ctrlKey)return;
    e.preventDefault();
    doTransition(a.getAttribute('data-route')||a.textContent.trim(),href);
  });

  /* soft ripple effect on buttons */
  D.addEventListener('pointerdown',function(e){
    var b=e.target.closest('.btn, .sc, .nl, .itab');
    if(!b)return;
    var rect=b.getBoundingClientRect();
    var rip=D.createElement('span');
    rip.className='btn-ripple';
    rip.style.left=(e.clientX-rect.left)+'px';
    rip.style.top=(e.clientY-rect.top)+'px';
    b.appendChild(rip);
    setTimeout(function(){rip.remove();},700);
  });

  /* silver cursor + trailing ring */
  var cur=D.getElementById('cursor'),cr=D.getElementById('cring');
  var mx=-100,my=-100,rx=-100,ry=-100;
  if(cur&&cr&&!reduce&&matchMedia('(pointer:fine)').matches){
    window.addEventListener('pointermove',function(e){
      mx=e.clientX;my=e.clientY;
      cur.style.transform='translate3d('+(mx-11)+'px,'+(my-11)+'px,0)';
    },{passive:true});
    function loopR(){
      rx+=(mx-rx)*0.22;ry+=(my-ry)*0.22;
      cr.style.transform='translate3d('+(rx-22)+'px,'+(ry-22)+'px,0)';
      requestAnimationFrame(loopR);
    }
    requestAnimationFrame(loopR);
    D.addEventListener('pointerover',function(e){
      if(e.target.closest('a, button, input, textarea, .sc, .nl, .itab, select')){
        B.classList.add('cur-hover');
      }
    });
    D.addEventListener('pointerout',function(e){
      if(e.target.closest('a, button, input, textarea, .sc, .nl, .itab, select')){
        B.classList.remove('cur-hover');
      }
    });
  }

  /* floating stardust canvas */
  var cv=D.getElementById('bg');
  var ctx=cv?cv.getContext('2d'):null;
  var pts=[],C_FG='rgba(255,255,255,',C_LN='rgba(255,255,255,';
  function readColors(){
    var isD=H.getAttribute('data-theme')==='dark';
    C_FG=isD?'rgba(240,243,248,':'rgba(15,20,30,';
    C_LN=isD?'rgba(255,255,255,':'rgba(0,0,0,';
  }
  readColors();
  if(cv&&ctx&&!reduce){
    var W=0,Hh=0;
    function resize(){
      W=cv.width=window.innerWidth;Hh=cv.height=window.innerHeight;
      pts=[];
      var count=Math.min(36,Math.floor(W*Hh/35000));
      for(var i=0;i<count;i++){
        pts.push({
          x:Math.random()*W,y:Math.random()*Hh,
          vx:(Math.random()-.5)*0.2,vy:(Math.random()-.5)*0.2,
          r:Math.random()*1.2+0.6,
          o:Math.random()*0.35+0.12
        });
      }
    }
    resize();
    window.addEventListener('resize',resize);
    function draw(){
      ctx.clearRect(0,0,W,Hh);
      for(var i=0;i<pts.length;i++){
        var p=pts[i];
        p.x+=p.vx;p.y+=p.vy;
        if(p.x<0)p.x=W;if(p.x>W)p.x=0;
        if(p.y<0)p.y=Hh;if(p.y>Hh)p.y=0;
        ctx.beginPath();
        ctx.arc(p.x,p.y,p.r,0,Math.PI*2);
        ctx.fillStyle=C_FG+p.o+')';
        ctx.fill();
        for(var j=i+1;j<pts.length;j++){
          var p2=pts[j];
          var dx=p.x-p2.x,dy=p.y-p2.y,dist=Math.sqrt(dx*dx+dy*dy);
          if(dist<90){
            ctx.beginPath();
            ctx.moveTo(p.x,p.y);ctx.lineTo(p2.x,p2.y);
            ctx.strokeStyle=C_LN+((1-dist/90)*0.06)+')';
            ctx.lineWidth=0.7;
            ctx.stroke();
          }
        }
      }
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  }

  /* live clock */
  var clk=D.getElementById('vClock');
  if(clk){
    function updateClock(){
      var now=new Date();
      clk.textContent=now.toTimeString().split(' ')[0];
    }
    updateClock();setInterval(updateClock,1000);
  }
})();
`;

// ─── CSS — AESTHETIC MONOCHROME NOIR (BLACK / WHITE / SILVER) ─────────────────
const CSS = `
:root{
  --bg:#07080a; --bg2:#0f1115; --fg:#f4f5f8; --dim:#8c92a0; --mute:#4a505c;
  --panel:rgba(15,17,21,.75); --panel-hi:rgba(255,255,255,.05);
  --edge:rgba(255,255,255,.09); --edge-hi:rgba(255,255,255,.2);
  --silver:#e5e8f0; --silver-mid:#a4abb8; --silver-dk:#434854;
  --acc:var(--silver); --acc-glow:rgba(255,255,255,.2); --acc-soft:rgba(255,255,255,.08);
  --cyan:var(--silver); --cyan-soft:rgba(255,255,255,.06);
  --ok:#ffffff; --ok-soft:rgba(255,255,255,.08);
  --warn:#d4d8e2; --warn-soft:rgba(255,255,255,.06);
  --err:#ffffff; --err-soft:rgba(255,255,255,.08);
  --f-head:'Cinzel',serif;
  --f-body:'Plus Jakarta Sans',system-ui,-apple-system,sans-serif;
  --f-mono:'Space Mono',monospace;
  --shadow:0 30px 80px -20px rgba(0,0,0,.9),0 0 0 1px var(--edge);
  --shadow-sm:0 12px 30px -10px rgba(0,0,0,.6),0 0 0 1px var(--edge);
  --ease:cubic-bezier(.16,1,.3,1);
  --radius-sm:8px; --radius-md:14px; --radius-lg:22px; --radius-pill:999px;
  color-scheme:dark;
  /* compat aliases */
  --red:var(--silver); --red2:var(--silver); --red3:var(--fg); --red-dim:var(--dim);
  --gold:var(--silver); --gold2:var(--silver); --gold-soft:var(--warn-soft); --gold-edge:var(--edge-hi);
  --white:var(--fg); --off:var(--fg); --gray:var(--dim); --gray2:var(--mute);
  --border:var(--edge); --border2:var(--edge-hi); --card:var(--panel); --card2:var(--panel-hi);
  --g1:rgba(255,255,255,.03); --g2:rgba(255,255,255,.07); --outline:var(--edge-hi);
  --pri:#ffffff; --onpri:#07080a;
}
[data-theme="light"]{
  --bg:#f8f9fb; --bg2:#ffffff; --fg:#0a0c10; --dim:#626875; --mute:#9aa0ad;
  --panel:rgba(255,255,255,.86); --panel-hi:rgba(255,255,255,.98);
  --edge:rgba(10,12,16,.08); --edge-hi:rgba(10,12,16,.18);
  --silver:#1f232b; --silver-mid:#555b68; --silver-dk:#8e94a0;
  --acc:var(--silver); --acc-glow:rgba(0,0,0,.15); --acc-soft:rgba(0,0,0,.04);
  --cyan:var(--silver); --cyan-soft:rgba(0,0,0,.04);
  --ok:#0a0c10; --ok-soft:rgba(0,0,0,.05);
  --warn:#323640; --warn-soft:rgba(0,0,0,.04);
  --err:#0a0c10; --err-soft:rgba(0,0,0,.06);
  --shadow:0 24px 60px -18px rgba(10,12,16,.1),0 0 0 1px var(--edge);
  --shadow-sm:0 10px 24px -10px rgba(10,12,16,.06),0 0 0 1px var(--edge);
  --pri:#0a0c10; --onpri:#ffffff;
  color-scheme:light;
}

*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html{background:var(--bg);color:var(--fg);font-family:var(--f-body);-webkit-font-smoothing:antialiased;scroll-behavior:smooth}
body{min-height:100vh;background:transparent;overflow-x:hidden;position:relative;line-height:1.55}

/* Subtle ambient backdrop */
.svg-defs{position:absolute;width:0;height:0;overflow:hidden;pointer-events:none}
.ambient-glow{position:fixed;inset:0;pointer-events:none;z-index:0;overflow:hidden}
.ambient-glow i{position:absolute;border-radius:50%;filter:blur(120px);opacity:.35}
.ambient-glow i:nth-child(1){width:550px;height:550px;top:-150px;left:-100px;background:radial-gradient(circle,rgba(255,255,255,.08),transparent 70%)}
.ambient-glow i:nth-child(2){width:600px;height:600px;bottom:-200px;right:-150px;background:radial-gradient(circle,rgba(255,255,255,.05),transparent 70%)}
[data-theme="light"] .ambient-glow i{opacity:.25;background:radial-gradient(circle,rgba(0,0,0,.04),transparent 70%)}
#bg{position:fixed;inset:0;width:100%;height:100%;z-index:1;pointer-events:none}
.grain{position:fixed;inset:0;z-index:2;pointer-events:none;opacity:.025;background-image:radial-gradient(rgba(255,255,255,.8) 1px, transparent 1px);background-size:3px 3px}
[data-theme="light"] .grain{opacity:.02;background-image:radial-gradient(rgba(0,0,0,.8) 1px, transparent 1px)}

/* Loader: Split curtain */
#loader{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center}
.ld-curtain{position:absolute;top:0;bottom:0;width:50%;background:var(--bg);transition:transform .65s var(--ease);z-index:1}
.ld-curtain-l{left:0;transform-origin:left center}
.ld-curtain-r{right:0;transform-origin:right center}
.ld-in{position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center}
.ld-mark{filter:drop-shadow(0 4px 18px rgba(255,255,255,.2))}
.ld-brand{font-family:var(--f-head);font-size:24px;font-weight:700;letter-spacing:.25em;color:var(--fg);margin-top:6px}
.ld-sub{font-size:11px;letter-spacing:.3em;text-transform:uppercase;color:var(--dim)}
.ld-line{width:160px;height:1px;background:var(--edge);margin-top:14px;position:relative;overflow:hidden}
.ld-line b{position:absolute;top:0;left:0;height:100%;width:0;background:linear-gradient(90deg,transparent,var(--fg),transparent);transition:width .1s linear}
html.intro-done #loader .ld-curtain-l{transform:translateX(-101%)}
html.intro-done #loader .ld-curtain-r{transform:translateX(101%)}
html.intro-done #loader .ld-in{opacity:0;transform:scale(.94);transition:opacity .45s ease,transform .45s var(--ease)}
html.intro-seen #loader{display:none!important}

/* Shutter page transition */
#shutter{position:fixed;inset:0;z-index:9998;pointer-events:none;opacity:0;transition:opacity .25s ease}
.sh-curtain{position:absolute;left:0;right:0;height:50%;background:var(--bg);transition:transform .4s var(--ease)}
.sh-curtain-t{top:0;transform:translateY(-101%)}
.sh-curtain-b{bottom:0;transform:translateY(101%)}
.sh-name{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-family:var(--f-head);font-size:18px;letter-spacing:.25em;color:var(--fg);text-transform:uppercase;z-index:2;opacity:0;transition:opacity .25s ease}
#shutter.sh-enter{pointer-events:auto;opacity:1}
#shutter.sh-enter .sh-curtain-t,#shutter.sh-enter .sh-curtain-b{transform:translateY(0)}
#shutter.sh-enter .sh-name{opacity:1;transition-delay:.15s}
#shutter.sh-reveal{pointer-events:auto;opacity:1}
#shutter.sh-reveal .sh-curtain-t{transform:translateY(-101%)}
#shutter.sh-reveal .sh-curtain-b{transform:translateY(101%)}
#shutter.sh-reveal .sh-name{opacity:0}

/* Cursor & Ring */
.cursor{position:fixed;top:0;left:0;width:22px;height:22px;pointer-events:none;z-index:9990;transform:translate3d(-100px,-100px,0);filter:drop-shadow(0 2px 8px rgba(255,255,255,.25))}
.cursor svg{width:100%;height:100%;display:block}
.cring{position:fixed;top:0;left:0;width:44px;height:44px;border-radius:50%;border:1px solid var(--edge-hi);pointer-events:none;z-index:9989;transform:translate3d(-100px,-100px,0);opacity:.5;transition:border-color .2s,opacity .2s,transform .06s linear}
body.cur-hover .cring{border-color:var(--fg);opacity:.9;transform:scale(1.25)}
@media(hover:none),(pointer:coarse){.cursor,.cring{display:none!important}}

/* Topbar */
.topbar{position:sticky;top:0;z-index:100;display:flex;align-items:center;justify-content:space-between;padding:14px 28px;background:var(--panel);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border-bottom:1px solid var(--edge)}
.tb-brand{display:flex;align-items:center;gap:14px}
.tb-brand a{text-decoration:none;color:inherit;display:flex;align-items:center;gap:12px}
.tb-title{font-family:var(--f-head);font-size:15px;font-weight:700;letter-spacing:.22em;color:var(--fg)}
.tb-title b{font-weight:400;color:var(--dim)}
.tb-live{display:inline-flex;align-items:center;gap:6px;font-size:10px;font-family:var(--f-mono);letter-spacing:.12em;padding:3px 9px;border-radius:var(--radius-pill);background:rgba(255,255,255,.05);border:1px solid var(--edge);color:var(--dim);text-transform:uppercase}
.tb-live::before{content:"";width:5px;height:5px;border-radius:50%;background:var(--fg);box-shadow:0 0 8px rgba(255,255,255,.8)}
.tb-right{display:flex;align-items:center;gap:14px}
.clock{font-family:var(--f-mono);font-size:11px;color:var(--dim);letter-spacing:.08em}
.user-avatar-badge{display:flex;align-items:center;gap:9px;padding:4px 10px 4px 4px;border-radius:var(--radius-pill);background:rgba(255,255,255,.03);border:1px solid var(--edge)}

/* Theme Toggle */
.theme-t{width:36px;height:36px;border-radius:50%;border:1px solid var(--edge);background:transparent;color:var(--dim);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:all .2s ease}
.theme-t:hover{border-color:var(--edge-hi);color:var(--fg);background:rgba(255,255,255,.05)}
.theme-t svg{width:16px;height:16px;stroke:currentColor}
[data-theme="dark"] .sun{display:block}[data-theme="dark"] .moon{display:none}
[data-theme="light"] .sun{display:none}[data-theme="light"] .moon{display:block}
.theme-fade *{transition:background-color .3s ease,border-color .3s ease,color .3s ease!important}

/* Bottom Floating Dock */
.dock{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:90;display:flex;align-items:center;gap:4px;padding:6px;background:var(--panel);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border:1px solid var(--edge);border-radius:var(--radius-pill);box-shadow:var(--shadow)}
.nl{display:inline-flex;align-items:center;gap:8px;padding:9px 18px;border-radius:var(--radius-pill);text-decoration:none;color:var(--dim);font-size:12px;font-weight:500;letter-spacing:.04em;transition:all .25s var(--ease);position:relative;overflow:hidden}
.nl svg{width:15px;height:15px;stroke:currentColor}
.nl:hover{color:var(--fg);background:rgba(255,255,255,.05)}
.nl.act{color:var(--onpri);background:var(--pri);font-weight:600;box-shadow:0 6px 18px -4px rgba(255,255,255,.3)}
[data-theme="light"] .nl.act{box-shadow:0 6px 18px -4px rgba(0,0,0,.25)}
.dock-badge{font-size:9px;font-family:var(--f-mono);padding:2px 5px;border-radius:4px;background:rgba(255,255,255,.2);color:inherit}

/* Main Container */
.mc{position:relative;z-index:10;max-width:1160px;margin:0 auto;padding:36px 24px 120px}

/* Page Header */
.phead{margin-bottom:28px}
.kicker{font-size:11px;font-family:var(--f-mono);letter-spacing:.18em;text-transform:uppercase;color:var(--dim);margin-bottom:6px}
.ptitle{font-family:var(--f-head);font-size:30px;font-weight:700;letter-spacing:.1em;color:var(--fg)}

/* Hero Banner */
.hero{background:var(--panel);border:1px solid var(--edge);border-radius:var(--radius-lg);padding:26px 30px;box-shadow:var(--shadow-sm);margin-bottom:24px;backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px)}
.hero-in{display:flex;align-items:center;justify-content:space-between;gap:24px;flex-wrap:wrap}
.hero-l{display:flex;align-items:center;gap:20px}
.hero-title{display:flex;align-items:baseline;gap:12px}
.hero-title span{font-family:var(--f-head);font-size:22px;font-weight:700;letter-spacing:.08em;color:var(--fg)}
.hero-ver{font-size:10px;font-family:var(--f-mono);letter-spacing:.1em;padding:2px 7px;border-radius:var(--radius-pill);border:1px solid var(--edge);color:var(--dim)}
.hero-desc{font-size:12.5px;color:var(--dim);margin-top:4px}
.hero-pills{display:flex;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap}

/* Pills */
.pill{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-family:var(--f-mono);letter-spacing:.04em;padding:4px 10px;border-radius:var(--radius-pill);background:rgba(255,255,255,.03);border:1px solid var(--edge);color:var(--dim)}
.pill i{width:5px;height:5px;border-radius:50%;background:currentColor}
.p-on{color:var(--fg);border-color:var(--edge-hi);background:rgba(255,255,255,.06)}
.p-warn{color:var(--silver-mid)}
.p-off{color:var(--mute)}

/* Stat Grid */
.sg{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin-bottom:24px}
.sc{background:var(--panel);border:1px solid var(--edge);border-radius:var(--radius-md);padding:20px 22px;backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:var(--shadow-sm);transition:all .25s var(--ease);position:relative;overflow:hidden}
.sc:hover{border-color:var(--edge-hi);transform:translateY(-2px);box-shadow:var(--shadow)}
.sc-glow{display:none}
.sc-ico{width:32px;height:32px;border-radius:var(--radius-sm);display:inline-flex;align-items:center;justify-content:center;background:rgba(255,255,255,.04);border:1px solid var(--edge);color:var(--fg);margin-bottom:14px}
.sc-ico svg{width:16px;height:16px;stroke:currentColor}
.sc-val{font-family:var(--f-head);font-size:28px;font-weight:700;letter-spacing:.04em;color:var(--fg);line-height:1}
.sc-lbl{font-size:11.5px;color:var(--dim);margin-top:6px;letter-spacing:.04em;text-transform:uppercase}

/* Boxes / Cards */
.box{background:var(--panel);border:1px solid var(--edge);border-radius:var(--radius-md);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:var(--shadow-sm);margin-bottom:22px;overflow:hidden}
.bh{display:flex;align-items:center;gap:12px;padding:16px 22px;border-bottom:1px solid var(--edge);background:rgba(255,255,255,.015)}
.bt{font-family:var(--f-head);font-size:14px;font-weight:700;letter-spacing:.08em;color:var(--fg)}
.bm{font-size:11px;font-family:var(--f-mono);color:var(--dim);margin-left:auto}

/* Chips & Tags */
.chip{font-size:9.5px;font-family:var(--f-mono);letter-spacing:.1em;padding:2px 7px;border-radius:var(--radius-pill);background:rgba(255,255,255,.05);border:1px solid var(--edge);color:var(--fg)}
.chip-g,.chip-y,.chip-b{background:rgba(255,255,255,.05);border-color:var(--edge-hi);color:var(--fg)}
.tag{display:inline-block;font-size:10px;font-family:var(--f-mono);letter-spacing:.06em;padding:3px 8px;border-radius:var(--radius-pill);background:rgba(255,255,255,.04);border:1px solid var(--edge);color:var(--dim)}
.tag-g{color:var(--fg);border-color:var(--edge-hi);background:rgba(255,255,255,.08)}
.tag-r{color:var(--dim);border-color:var(--edge);text-decoration:line-through}
.tag-b{color:var(--silver-mid)}
.tag-d{color:var(--mute)}

/* Buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:10px 20px;border-radius:var(--radius-pill);font-family:var(--f-body);font-size:12.5px;font-weight:600;letter-spacing:.04em;text-decoration:none;border:none;cursor:pointer;transition:all .2s var(--ease);position:relative;overflow:hidden;white-space:nowrap}
.btn svg{width:15px;height:15px;stroke:currentColor}
.btn-r,.btn-hero{background:var(--pri);color:var(--onpri);box-shadow:0 8px 22px -6px rgba(255,255,255,.3)}
[data-theme="light"] .btn-r,[data-theme="light"] .btn-hero{box-shadow:0 8px 22px -6px rgba(0,0,0,.25)}
.btn-r:hover,.btn-hero:hover{opacity:.92;transform:translateY(-1px)}
.btn-o{background:transparent;border:1px solid var(--edge-hi);color:var(--fg)}
.btn-o:hover{background:rgba(255,255,255,.05);border-color:var(--fg)}
.btn-danger{background:transparent;border:1px solid var(--edge);color:var(--dim)}
.btn-danger:hover{border-color:var(--fg);color:var(--fg);background:rgba(255,255,255,.05)}
.btn-sm{padding:7px 14px;font-size:11.5px}
.btn-xs{padding:4px 10px;font-size:10.5px}
.btn-ripple{position:absolute;width:12px;height:12px;background:rgba(255,255,255,.3);border-radius:50%;transform:translate(-50%,-50%) scale(1);animation:ripple .6s ease-out forwards;pointer-events:none}
[data-theme="light"] .btn-ripple{background:rgba(0,0,0,.15)}
@keyframes ripple{to{transform:translate(-50%,-50%) scale(18);opacity:0}}

/* Avatars */
.av{display:inline-flex;align-items:center;justify-content:center;border-radius:50%;background:rgba(255,255,255,.05);border:1px solid var(--edge);overflow:hidden;position:relative;flex-shrink:0}
.av img{width:100%;height:100%;object-fit:cover;display:block}
.av b{font-size:11px;font-family:var(--f-mono);color:var(--dim)}
.av-sm{width:28px;height:28px}
.av-md{width:44px;height:44px}
.av-lg{width:68px;height:68px;border-width:2px;border-color:var(--edge-hi)}

/* Form Inputs & Luxury Controls */
.fi,.ta,.ai{width:100%;padding:12px 18px;background:rgba(255,255,255,.025);border:1px solid var(--edge);border-radius:var(--radius-sm);color:var(--fg);font-family:var(--f-body);font-size:13px;transition:all .22s var(--ease)}
.fi:focus,.ta:focus,.ai:focus{outline:none;border-color:var(--edge-hi);background:rgba(255,255,255,.04);box-shadow:0 0 0 3px rgba(255,255,255,.06),0 0 20px rgba(255,255,255,.04)}
.ta{min-height:110px;font-family:var(--f-mono);font-size:12px;line-height:1.65;resize:vertical}
.flbl{display:flex;align-items:center;justify-content:space-between;font-size:11px;font-family:var(--f-mono);letter-spacing:.08em;color:var(--dim);margin-bottom:8px;text-transform:uppercase}
.hint{font-size:11.5px;color:var(--dim);margin-top:6px;line-height:1.5}

/* Luxury Cookie Editor Textarea */
.ck-ta{
  width:100%;
  min-height:180px;
  padding:16px 18px;
  background:rgba(8,10,14,.78);
  border:1px solid var(--edge);
  border-radius:var(--radius-md);
  color:var(--silver);
  font-family:var(--f-mono);
  font-size:12px;
  line-height:1.7;
  letter-spacing:.02em;
  resize:vertical;
  outline:none;
  box-shadow:inset 0 2px 16px rgba(0,0,0,.65),0 1px 0 rgba(255,255,255,.04);
  transition:all .25s var(--ease);
}
.ck-ta:focus{
  border-color:var(--edge-hi);
  background:rgba(11,14,20,.92);
  box-shadow:inset 0 2px 16px rgba(0,0,0,.65),0 0 0 3px rgba(255,255,255,.08),0 0 32px rgba(255,255,255,.08);
  color:var(--fg);
}
[data-theme="light"] .ck-ta{
  background:rgba(255,255,255,.92);
  border-color:rgba(10,12,16,.14);
  color:#0a0c10;
  box-shadow:inset 0 2px 10px rgba(10,12,16,.04);
}
[data-theme="light"] .ck-ta:focus{
  background:#ffffff;
  border-color:#0a0c10;
  box-shadow:0 0 0 3px rgba(10,12,16,.06);
}

/* Luxury Form Select */
.fs{
  width:100%;
  padding:11px 42px 11px 16px;
  background:rgba(255,255,255,.025) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%23a4abb8' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E") no-repeat right 14px center;
  border:1px solid var(--edge);
  border-radius:var(--radius-sm);
  color:var(--fg);
  font-family:var(--f-body);
  font-size:13px;
  appearance:none;
  -webkit-appearance:none;
  cursor:pointer;
  transition:all .2s var(--ease);
}
.fs:focus{
  outline:none;
  border-color:var(--edge-hi);
  background-color:rgba(255,255,255,.04);
  box-shadow:0 0 0 3px rgba(255,255,255,.05);
}
.fs option{
  background:var(--bg2);
  color:var(--fg);
  padding:10px;
}

/* Luxury Toggle Switches & Checkmarks */
.tr-row{
  display:flex;
  align-items:center;
  gap:14px;
  padding:10px 14px;
  border-radius:var(--radius-sm);
  cursor:pointer;
  user-select:none;
  font-size:13px;
  color:var(--fg);
  transition:background .2s var(--ease);
  position:relative;
}
.tr-row:hover{
  background:rgba(255,255,255,.03);
}
[data-theme="light"] .tr-row:hover{
  background:rgba(10,12,16,.025);
}
.tck{
  position:absolute;
  opacity:0;
  pointer-events:none;
}
.ttr{
  position:relative;
  display:inline-block;
  width:44px;
  height:24px;
  background:rgba(255,255,255,.08);
  border:1px solid var(--edge);
  border-radius:var(--radius-pill);
  flex-shrink:0;
  transition:all .22s var(--ease);
}
.tth{
  position:absolute;
  top:2px;
  left:2px;
  width:18px;
  height:18px;
  border-radius:50%;
  background:var(--dim);
  box-shadow:0 2px 6px rgba(0,0,0,.5);
  transition:transform .22s var(--ease),background .22s var(--ease);
}
.tck:checked + .ttr{
  background:var(--pri);
  border-color:var(--pri);
  box-shadow:0 0 16px rgba(255,255,255,.2);
}
.tck:checked + .ttr .tth{
  transform:translateX(20px);
  background:var(--onpri);
  box-shadow:0 2px 8px rgba(0,0,0,.4);
}
.tck:focus-visible + .ttr{
  box-shadow:0 0 0 3px rgba(255,255,255,.18);
}
[data-theme="light"] .ttr{
  background:rgba(10,12,16,.08);
}

/* Standalone Luxury Checkbox */
input[type="checkbox"]:not(.tck){
  appearance:none;
  -webkit-appearance:none;
  width:18px;
  height:18px;
  border-radius:5px;
  border:1.2px solid var(--edge-hi);
  background:rgba(255,255,255,.03);
  cursor:pointer;
  display:inline-grid;
  place-content:center;
  transition:all .2s var(--ease);
  flex-shrink:0;
  margin:0;
  vertical-align:middle;
}
input[type="checkbox"]:not(.tck)::before{
  content:"";
  width:9px;
  height:9px;
  clip-path:polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%);
  transform:scale(0);
  transition:transform .15s var(--ease);
  background-color:var(--onpri);
}
input[type="checkbox"]:not(.tck):checked{
  background:var(--pri);
  border-color:var(--pri);
  box-shadow:0 2px 10px rgba(255,255,255,.2);
}
input[type="checkbox"]:not(.tck):checked::before{
  transform:scale(1);
}
input[type="checkbox"]:not(.tck):focus-visible{
  box-shadow:0 0 0 3px rgba(255,255,255,.15);
}

/* Message Queue Rows & Upload Zones */
.msg-row{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:12px;
  padding:10px 16px;
  border-bottom:1px solid var(--edge);
  font-size:12.5px;
  transition:background .15s;
}
.msg-row:last-child{border-bottom:none}
.msg-row:hover{background:rgba(255,255,255,.02)}
.msg-txt{color:var(--fg);word-break:break-word;flex:1}
.btn-rm{
  background:transparent;
  border:1px solid var(--edge);
  color:var(--dim);
  width:24px;
  height:24px;
  border-radius:50%;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  font-size:14px;
  cursor:pointer;
  transition:all .2s var(--ease);
  flex-shrink:0;
}
.btn-rm:hover{border-color:var(--fg);color:var(--fg);background:rgba(255,255,255,.05);transform:scale(1.1)}
.txt-upload-zone{
  display:flex;
  flex-direction:column;
  gap:10px;
  background:rgba(255,255,255,.015);
  border:1px dashed var(--edge-hi);
  border-radius:var(--radius-sm);
  padding:16px;
  transition:border-color .2s;
}
.txt-upload-zone:hover{border-color:var(--fg)}
.prebuilt-row{padding:8px 16px;border-bottom:1px solid var(--edge);font-size:12px;color:var(--dim)}
.prebuilt-row:last-child{border-bottom:none}
.photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(90px,1fr));gap:12px;padding:16px}
.photo-item{position:relative;aspect-ratio:1;border-radius:var(--radius-sm);overflow:hidden;border:1px solid var(--edge);background:rgba(255,255,255,.03)}
.photo-thumb{width:100%;height:100%;object-fit:cover;display:block}
.photo-overlay{position:absolute;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .2s}
.photo-item:hover .photo-overlay{opacity:1}
.photo-rm-btn{background:rgba(255,255,255,.2);border:none;color:#fff;width:28px;height:28px;border-radius:50%;cursor:pointer;font-size:16px}
.photo-empty{padding:24px;text-align:center;color:var(--dim);font-size:12px;grid-column:1/-1}
.shd{display:flex;align-items:center;gap:10px;font-family:var(--f-head);font-size:15px;font-weight:700;letter-spacing:.1em;color:var(--fg);margin:24px 0 12px}
.add-row{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid var(--edge);background:rgba(255,255,255,.015)}
.btn-a{padding:10px 18px;background:var(--pri);border:1px solid var(--pri);border-radius:var(--radius-pill);color:var(--onpri);font-weight:600;font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;white-space:nowrap;transition:all .2s var(--ease)}
.btn-a:hover{transform:translateY(-1px);opacity:.92}

/* Tables */
table{width:100%;border-collapse:collapse;font-size:12.5px}
th{text-align:left;padding:12px 18px;font-family:var(--f-mono);font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim);border-bottom:1px solid var(--edge);font-weight:400}
td{padding:14px 18px;border-bottom:1px solid var(--edge);color:var(--fg);vertical-align:middle}
tr:last-child td{border-bottom:none}
tr:hover td{background:rgba(255,255,255,.015)}
.td-m{font-family:var(--f-mono);font-size:11.5px}
.td-e{text-align:center;padding:32px;color:var(--dim);font-size:12px}
.key-cell{font-family:var(--f-mono);font-size:11px;padding:3px 8px;border-radius:4px;background:rgba(255,255,255,.03);border:1px solid var(--edge);cursor:pointer;display:inline-block;transition:all .2s ease}
.key-cell:hover{border-color:var(--edge-hi);color:var(--fg)}

/* Inner Tabs (Dashboard / Settings / Queue) */
.itabs-outer{display:flex;align-items:center;gap:6px;border-bottom:1px solid var(--edge);padding:0 18px;margin-bottom:20px;background:rgba(255,255,255,.01)}
.itab{display:inline-flex;align-items:center;gap:8px;padding:12px 16px;text-decoration:none;color:var(--dim);font-size:12px;font-weight:500;border-bottom:2px solid transparent;transition:all .2s ease}
.itab:hover{color:var(--fg)}
.itab.act{color:var(--fg);border-bottom-color:var(--fg);font-weight:600}
.itab svg{width:14px;height:14px;stroke:currentColor}

/* Logs */
.la{max-height:360px;overflow-y:auto;padding:8px 14px}
.lr{display:flex;align-items:baseline;gap:12px;padding:8px 10px;border-radius:6px;font-size:12px;transition:background .15s}
.lr:hover{background:rgba(255,255,255,.025)}
.lt{font-family:var(--f-mono);font-size:10.5px;color:var(--mute);flex-shrink:0}
.ll{font-family:var(--f-mono);font-size:9.5px;letter-spacing:.06em;padding:2px 6px;border-radius:3px;background:rgba(255,255,255,.04);color:var(--dim);flex-shrink:0}
.lm{color:var(--fg);word-break:break-word}

/* Admin Banner */
.adm-banner{display:flex;align-items:center;gap:16px;padding:20px 24px;border-radius:var(--radius-md);background:var(--panel);border:1px solid var(--edge);box-shadow:var(--shadow-sm);margin-bottom:22px;backdrop-filter:blur(18px)}
.adm-ic{width:40px;height:40px;border-radius:var(--radius-sm);display:inline-flex;align-items:center;justify-content:center;background:rgba(255,255,255,.05);border:1px solid var(--edge);color:var(--fg)}
.adm-ic svg{width:20px;height:20px;stroke:currentColor}
.adm-title{font-family:var(--f-head);font-size:16px;font-weight:700;letter-spacing:.08em;color:var(--fg)}
.adm-sub{font-size:12px;color:var(--dim);margin-top:2px}

/* Entry Page */
.entry{position:relative;z-index:10;max-width:1080px;margin:0 auto;padding:48px 24px 80px;display:grid;grid-template-columns:1fr 1fr;gap:48px;align-items:center;min-height:calc(100vh - 160px)}
.entry-hero{padding-right:20px}
.badge-tech{display:inline-flex;align-items:center;gap:8px;font-size:11px;font-family:var(--f-mono);letter-spacing:.14em;text-transform:uppercase;color:var(--dim);margin-bottom:14px}
.entry-title{font-family:var(--f-head);font-size:36px;font-weight:700;line-height:1.2;letter-spacing:.08em;color:var(--fg);margin-bottom:16px}
.entry-title span{display:block;font-weight:400;color:var(--dim)}
.entry-lede{font-size:14px;color:var(--dim);line-height:1.7;margin-bottom:24px}
.entry-points{display:flex;flex-direction:column;gap:10px}
.ep{display:flex;align-items:center;gap:10px;font-size:12.5px;color:var(--fg)}
.ep svg{width:15px;height:15px;stroke:var(--dim);flex-shrink:0}
.ck-card{background:var(--panel);border:1px solid var(--edge);border-radius:var(--radius-lg);padding:32px 36px;backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);box-shadow:var(--shadow)}
.ck-card h1{font-family:var(--f-head);font-size:22px;font-weight:700;letter-spacing:.06em;color:var(--fg);margin-bottom:6px}
.ck-card .sub{font-size:12.5px;color:var(--dim);margin-bottom:20px}
.err{padding:10px 14px;border-radius:var(--radius-sm);background:rgba(255,255,255,.05);border:1px solid var(--edge-hi);color:var(--fg);font-size:12px;margin-bottom:14px}
.progress-steps{display:flex;gap:6px;margin-bottom:20px}
.ps{flex:1;height:2px;background:var(--edge);border-radius:2px;transition:background .3s}
.ps.act{background:var(--fg)}
.ps.done{background:var(--dim)}
.entry-steps{margin-top:22px;border-top:1px solid var(--edge);padding-top:18px;display:flex;flex-direction:column;gap:10px}
.entry-step{display:flex;gap:12px;font-size:11.5px;color:var(--dim)}
.snum{width:18px;height:18px;border-radius:50%;background:rgba(255,255,255,.05);border:1px solid var(--edge);display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-family:var(--f-mono);color:var(--fg);flex-shrink:0}

/* Ticker */
.ticker{border-top:1px solid var(--edge);border-bottom:1px solid var(--edge);background:rgba(255,255,255,.01);padding:10px 0;overflow:hidden;position:relative;z-index:10}
.ticker-in{display:flex;gap:36px;white-space:nowrap;animation:ticker 35s linear infinite}
.ticker-in span{display:inline-flex;align-items:center;gap:10px;font-size:11px;font-family:var(--f-mono);letter-spacing:.1em;color:var(--dim);text-transform:uppercase}
.ticker-in span b{color:var(--fg);font-weight:600}
.ticker-in span i{width:4px;height:4px;border-radius:50%;background:var(--dim)}
@keyframes ticker{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}

/* Footer */
.foot{position:relative;z-index:10;border-top:1px solid var(--edge);padding:20px 28px;background:transparent}
.foot-in{max-width:1160px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;font-size:11px;color:var(--dim)}
.foot-in b{color:var(--fg)}

/* TempMail Integration overrides */
.tm-grid{display:grid;grid-template-columns:300px 1fr;gap:20px}
.tm-card{background:var(--panel);border:1px solid var(--edge);border-radius:var(--radius-md);padding:18px;backdrop-filter:blur(18px)}
.tm-inbox{display:flex;flex-direction:column;gap:8px;max-height:480px;overflow-y:auto}
.tm-item{padding:12px;border-radius:var(--radius-sm);background:rgba(255,255,255,.02);border:1px solid var(--edge);cursor:pointer;transition:all .15s}
.tm-item:hover,.tm-item.act{background:rgba(255,255,255,.05);border-color:var(--edge-hi)}

/* Mobile Responsive */
@media(max-width:880px){
  .entry{grid-template-columns:1fr;gap:32px;min-height:auto;padding-top:24px}
  .entry-hero{padding-right:0}
  .sg{grid-template-columns:1fr 1fr}
  .tm-grid{grid-template-columns:1fr}
}
@media(max-width:640px){
  .topbar{padding:12px 16px}
  .mc{padding:20px 16px 110px}
  .dock{bottom:14px;padding:4px}
  .nl{padding:8px 12px;gap:0}
  .nl span,.dock-badge{display:none}
  .sg{grid-template-columns:1fr}
  .hero{padding:18px}
  .hero-in{flex-direction:column;align-items:flex-start}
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
    <span class="tb-live">V2.4</span>
  </div>
  <div class="tb-right">
    <span class="clock" id="vClock">--:--:--</span>
    ${NOIR_TOGGLE}
  </div>
</header>
<main class="entry">
  <section class="entry-hero">
    <div class="badge-tech">${fbMark("", 14)} FACEBOOK MESSENGER AUTOMATION</div>
    <h1 class="entry-title">MESSENGER <span>SIMPLIFIED</span></h1>
    <p class="entry-lede">Control message loops, auto-replies, and spam protection through a minimal, aesthetic interface.</p>
    <div class="entry-points">
      <div class="ep">${I.shield} Anti-spam flood protection</div>
      <div class="ep">${I.msg} Multi-line .txt queue support</div>
      <div class="ep">${I.bot} Live Facebook profile sync</div>
      <div class="ep">${I.guardPic} Profile picture shield</div>
    </div>
  </section>
  <section class="ck-card" id="entryCard">
    <div class="progress-steps">
      <div class="ps ${isCookieStep?"act":"done"}"></div>
      <div class="ps ${!isCookieStep?"act":""}"></div>
    </div>
  ${isCookieStep ? `
    <div class="kicker">STEP 01 // SESSION</div>
    <h1>Connect Session</h1>
    <p class="sub">Paste your exported <code>fbstate.json</code> cookie array below.</p>
    ${error?`<div class="err">${esc(error)}</div>`:""}
    <form method="POST" action="/api/entry/cookie" id="ckForm">
      <label class="flbl">fbstate.json</label>
      <textarea class="ta" name="cookie" placeholder='[{"key":"c_user","value":"100xxx",...}]' required></textarea>
      <button class="btn btn-r btn-hero" type="submit" id="ckBtn" style="width:100%;margin-top:10px">${I.fb} Verify &amp; Continue</button>
    </form>
    <div class="entry-steps">
      <div class="entry-step"><span class="snum">1</span><div>Install <b>c3c-ufc-utility</b> or any cookie exporter on Chrome</div></div>
      <div class="entry-step"><span class="snum">2</span><div>Log in to Facebook, open extension &rarr; <b>Export as JSON</b></div></div>
      <div class="entry-step"><span class="snum">3</span><div>Paste the JSON array above and continue to activation</div></div>
    </div>
  ` : `
    <div class="kicker">STEP 02 // ACTIVATION</div>
    <h1>License Key</h1>
    <p class="sub">Connected as <b>${esc(successName)}</b>. Enter your license key.</p>
    ${error?`<div class="err">${esc(error)}</div>`:""}
    <form method="POST" action="/api/entry/key">
      <input type="hidden" name="botName" value="${esc(successName)}">
      <label class="flbl">License Key</label>
      <input class="fi" type="text" name="licenseKey" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" required autocomplete="off" style="font-family:var(--f-mono);font-size:13px;letter-spacing:.08em">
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
  <span><b>ANTI-SPAM</b> Flood protection active <i></i></span>
  <span><b>PROFILE</b> Live avatar sync <i></i></span>
  <span><b>LOOP TRIGGER</b> ano bayaw kaya mo pa <i></i></span>
  <span><b>AUTO REPLY</b> luh <i></i></span>
  <span><b>ANTI-SPAM</b> Flood protection active <i></i></span>
  <span><b>PROFILE</b> Live avatar sync <i></i></span>
</div></section>
<footer class="foot"><div class="foot-in"><span>&copy; ${new Date().getFullYear()} <b>DUMMYL BOT</b> &mdash; Developed by Kyle Gaspari</span><span>Aesthetic Monochrome Edition</span></div></footer>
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
    const displayName = session.username || av.name || "User";

    const navItems = [
        {id:"dashboard",   label:"Dashboard",  icon:I.grid},
        {id:"account",     label:"Account",    icon:I.user},
        {id:"tempmail",    label:"Temp Mail",  icon:I.mail},
        {id:"profileguard",label:"Guard",      icon:I.guardPic},
        {id:"about",       label:"About",      icon:I.info},
        ...(session.isAdmin ? [{id:"admin",label:"Admin",icon:I.shield}] : []),
    ];
    const cur = navItems.find(n=>n.id===mainTab) || navItems[0];
    const dock = navItems.map(n=>`
<a class="nl${mainTab===n.id?" act":""}" href="/?tab=${n.id}" data-route="${n.label}">
  ${n.icon}<span>${n.label}</span>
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
      ${fbMark("", 22)}
      <span class="tb-title">DUMMYL<b>.BOT</b></span>
    </a>
    <span class="tb-live">${statusLabel}</span>
  </div>
  <div class="tb-right">
    <span class="clock" id="vClock">--:--:--</span>
    <div class="user-avatar-badge" title="Signed in as ${esc(displayName)}">
      ${avatarHtml(av.pic, av.name || displayName, "av av-sm")}
      <span style="font-size:12px;color:var(--dim);max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(displayName)}</span>
    </div>
    <form method="POST" action="/api/auth/logout" style="display:contents">
      <button class="btn btn-o btn-xs" type="submit" title="Sign out" style="gap:4px">${I.logout}<span>Exit</span></button>
    </form>
    ${NOIR_TOGGLE}
  </div>
</header>

<main class="mc">
  <div class="phead">
    <div class="kicker">${esc(av.name || us.botName || "BOT")} &bull; ${session.isAdmin?"ADMIN":"USER"}</div>
    <h1 class="ptitle">${cur.label.toUpperCase()}</h1>
  </div>
  ${content}
</main>

<nav class="dock" aria-label="Main Navigation">${dock}</nav>

<footer class="foot"><div class="foot-in">
  <span>&copy; ${new Date().getFullYear()} <b>DUMMYL BOT</b> &mdash; Kyle Gaspari (cozy)</span>
  <span>PREFIX: <b>!</b> &bull; STATUS: <b>${statusLabel}</b></span>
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
</div>`).join("") : `<div style="padding:22px;text-align:center;color:var(--dim);font-size:12px">No events logged yet</div>`;

    return `
<div class="hero">
  <div class="hero-in">
    <div class="hero-l">
      ${avatarHtml(av.pic, av.name || us.botName, "av av-lg")}
      <div>
        <div class="hero-title">
          <span>${esc(av.name || us.botName || "Awaiting Login")}</span>
          <span class="hero-ver">V2.4</span>
        </div>
        <div class="hero-desc">${av.fbUid ? `Facebook UID: <code style="font-family:var(--f-mono);color:var(--fg)">${esc(av.fbUid)}</code>` : "Paste fbstate.json to connect"} &bull; Prefix: <code style="color:var(--fg);font-weight:600">!</code></div>
        <div class="hero-pills">
          <span class="pill ${statusClass}"><i></i>${statusLabel}</span>
          ${loopCount?`<span class="pill p-on"><i></i>${loopCount} Loop${loopCount>1?"s":""} Active</span>`:""}
          ${autoCount?`<span class="pill p-warn"><i></i>${autoCount} Auto-Respond Active</span>`:""}
          <span class="pill p-off">Uptime: ${getUptime(uid)}</span>
        </div>
      </div>
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <a class="btn btn-r btn-sm" href="/?tab=dashboard&itab=messages">${I.msg} Message Queue</a>
      <a class="btn btn-o btn-sm" href="/?tab=dashboard&itab=config">${I.config} Settings</a>
    </div>
  </div>
</div>

<div class="sg">
  <div class="sc"><div class="sc-ico">${I.msg}</div><div class="sc-val">${us.totalRepliesSent}</div><div class="sc-lbl">Messages Sent</div></div>
  <div class="sc"><div class="sc-ico"><svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></div><div class="sc-val">${loopCount}</div><div class="sc-lbl">Active Loops</div></div>
  <div class="sc"><div class="sc-ico">${I.image}</div><div class="sc-val">${uploads.length}</div><div class="sc-lbl">Photos Uploaded</div></div>
  <div class="sc"><div class="sc-ico">${I.msg}</div><div class="sc-val">${totalMsgs}</div><div class="sc-lbl">Message Pool</div></div>
</div>

<div class="box">
  <div class="bh"><span class="chip">ACTIVITY</span><span class="bt">24h Message Volume</span><span class="bm">Hourly distribution</span></div>
  <div style="padding:18px 22px">
    <canvas id="hchart" style="width:100%;height:84px;display:block;"></canvas>
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip">FEED</span><span class="bt">Recent Activity</span><span class="bm">${logs.length} entries</span></div>
  <div class="la">${logsHtml}</div>
</div>

<script>
(function(){
  var cv=document.getElementById('hchart');
  if(!cv)return;
  fetch('/api/hourly-stats').then(function(r){return r.json();}).then(function(data){
    cv.width=cv.offsetWidth*window.devicePixelRatio||cv.offsetWidth;
    cv.height=84*window.devicePixelRatio||84;
    cv.style.width='100%';cv.style.height='84px';
    var cx=cv.getContext('2d');
    var max=Math.max.apply(null,data.concat([1]));
    var w=cv.width/24;
    var isD=document.documentElement.getAttribute('data-theme')==='dark';
    data.forEach(function(v,i){
      var h=(v/max)*(cv.height-12)+2;
      var grd=cx.createLinearGradient(0,cv.height-h,0,cv.height);
      if(isD){
        grd.addColorStop(0,'#ffffff');
        grd.addColorStop(1,'rgba(255,255,255,0.08)');
      } else {
        grd.addColorStop(0,'#0a0c10');
        grd.addColorStop(1,'rgba(10,12,16,0.1)');
      }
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
    const autoReplies = readAutoReplies(uid);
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
    <input type="hidden" name="target" value="loop">
    <input type="hidden" name="redirect" value="messages">
    <button class="btn-rm" type="submit" title="Remove">×</button>
  </form>
</div>`).join("")
        : `<div style="padding:18px;text-align:center;color:var(--dim);font-size:12px">No custom loop messages yet. Add words below or upload a .txt file.</div>`;

    const autoList = autoReplies.length
        ? autoReplies.map((r,i) => `
<div class="msg-row">
  <span class="msg-txt">${esc(r)}</span>
  <form method="POST" action="/api/replies/remove" style="margin:0">
    <input type="hidden" name="index" value="${i}">
    <input type="hidden" name="target" value="autoreply">
    <input type="hidden" name="redirect" value="messages">
    <button class="btn-rm" type="submit" title="Remove">×</button>
  </form>
</div>`).join("")
        : `<div style="padding:18px;text-align:center;color:var(--dim);font-size:12px">No dedicated auto-reply messages. (Auto-reply will fall back to your main message pool).</div>`;

    const builtinPreview = replies.slice(0,30).map(r=>`<div class="prebuilt-row">${esc(r)}</div>`).join("") +
        (replies.length>30 ? `<div class="prebuilt-row" style="color:var(--dim);font-style:italic">... and ${replies.length-30} more</div>` : "");

    return `
<div class="shd">${I.image} Photo Pool</div>
<div class="box">
  <div class="bh"><span class="chip chip-p">PHOTOS</span><span class="bt">Loop &amp; Auto-Respond Photos</span><span class="bm">${uploads.length} photo${uploads.length!==1?"s":""}</span></div>
  <div class="add-row">
    <label class="upload-btn-label" for="photo-file-input">${I.upload} Upload Photo<input type="file" id="photo-file-input" accept="image/*" style="display:none" onchange="handlePhotoUpload(this)"></label>
    <span style="font-size:11px;color:var(--dim)">Max 5MB · JPG, PNG, GIF, WebP</span>
    <span id="upload-status" style="font-size:11px;color:var(--ok);margin-left:auto;display:none">Uploading...</span>
  </div>
  <div class="photo-grid">${photoGrid}</div>
</div>

<!-- ─── LOOP MESSAGES POOL ─── -->
<div class="shd">${I.msg} Loop Message Pool <span class="tag tag-p" style="margin-left:8px;font-size:10px">Trigger: "ano bayaw kaya mo pa"</span></div>
<div class="box">
  <div class="bh">
    <span class="chip chip-p">LOOP POOL</span>
    <span class="bt">Messages for Loop Sender</span>
    <span class="bm">${(useBuiltin?replies.length:0)+customReplies.length} total</span>
  </div>
  
  <div style="padding:12px 18px;border-bottom:1px solid var(--edge);">
    <form method="POST" action="/api/config/toggle-prebuilt" style="margin:0">
      <label class="tr-row" style="padding:4px 0">
        <input type="checkbox" class="tck" ${useBuiltin?"checked":""} onchange="this.form.submit()">
        <span class="ttr"><span class="tth"></span></span>
        <span>Include pre-made messages <span style="color:var(--dim)">(${replies.length} messages)</span></span>
      </label>
    </form>
  </div>

  <div class="add-row" style="flex-direction:column;align-items:stretch;gap:14px">
    <form method="POST" action="/api/replies/add" style="display:flex;gap:10px;width:100%;margin:0">
      <input type="hidden" name="target" value="loop">
      <input type="hidden" name="redirect" value="messages">
      <input class="ai" name="word" placeholder="Add single message for loop sender...">
      <button class="btn-a" type="submit">Add to Loop</button>
    </form>
    
    <div class="txt-upload-zone">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
        <div>
          <span style="font-size:12.5px;font-weight:600;color:var(--fg);letter-spacing:.04em">📄 Upload .txt File (Loop Words)</span>
          <div style="font-size:11.5px;color:var(--dim);margin-top:2px">Format: <b>1 message per line</b> (pababa: msg1, msg2, msg3...)</div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <select id="loop-upload-mode" class="fs" style="width:auto;padding:7px 32px 7px 12px;font-size:11.5px">
            <option value="append">Append to existing</option>
            <option value="replace">Replace all custom</option>
          </select>
          <label class="btn btn-sm btn-o" style="margin:0;cursor:pointer">
            Select .txt File
            <input type="file" accept=".txt,text/plain" style="display:none" onchange="handleTxtUpload(this, 'loop')">
          </label>
        </div>
      </div>
      <div id="txt-status-loop" style="font-size:11.5px;color:var(--fg);display:none;padding-top:4px"></div>
    </div>
  </div>

  <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 18px;border-bottom:1px solid var(--edge);background:rgba(255,255,255,.01)">
    <span style="font-size:11px;font-family:var(--f-mono);letter-spacing:.08em;color:var(--dim);text-transform:uppercase">Custom Loop Words (${customReplies.length})</span>
    ${customReplies.length ? `
    <form method="POST" action="/api/replies/clear" onsubmit="return confirm('Clear all custom loop messages?');" style="margin:0">
      <input type="hidden" name="target" value="loop">
      <input type="hidden" name="redirect" value="messages">
      <button type="submit" class="btn btn-danger btn-xs" style="font-size:10.5px">Clear All Loop Words</button>
    </form>` : ""}
  </div>
  ${customList}
</div>

<!-- ─── AUTO-REPLY MESSAGES POOL ─── -->
<div class="shd">${I.bot} Auto-Reply Message Pool <span class="tag tag-p" style="margin-left:8px;font-size:10px">Trigger: "luh"</span></div>
<div class="box">
  <div class="bh">
    <span class="chip chip-p">AUTO-REPLY</span>
    <span class="bt">Dedicated Auto-Reply Pool</span>
    <span class="bm">${autoReplies.length} custom messages</span>
  </div>

  <div style="padding:12px 18px;border-bottom:1px solid var(--edge);display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.015);font-size:12px;color:var(--dim)">
    <span style="color:var(--ok);font-size:15px">⚡</span>
    <span><b>Anti-Spam Flood Guard Active:</b> When opponent messages flood or spam, the bot automatically pauses replies to shield your account from Facebook bans.</span>
  </div>

  <div class="add-row" style="flex-direction:column;align-items:stretch;gap:14px">
    <form method="POST" action="/api/replies/add" style="display:flex;gap:10px;width:100%;margin:0">
      <input type="hidden" name="target" value="autoreply">
      <input type="hidden" name="redirect" value="messages">
      <input class="ai" name="word" placeholder="Add single auto-reply phrase...">
      <button class="btn-a" type="submit">Add to Auto-Reply</button>
    </form>
    
    <div class="txt-upload-zone">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
        <div>
          <span style="font-size:12.5px;font-weight:600;color:var(--fg);letter-spacing:.04em">📄 Upload .txt File for Auto-Reply</span>
          <div style="font-size:11.5px;color:var(--dim);margin-top:2px">Format: <b>1 message per line</b> (msg1, msg2, msg3 pababa)</div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <select id="autoreply-upload-mode" class="fs" style="width:auto;padding:7px 32px 7px 12px;font-size:11.5px">
            <option value="append">Append to existing</option>
            <option value="replace">Replace all auto-replies</option>
          </select>
          <label class="btn btn-sm btn-o" style="margin:0;cursor:pointer">
            Select .txt File
            <input type="file" accept=".txt,text/plain" style="display:none" onchange="handleTxtUpload(this, 'autoreply')">
          </label>
        </div>
      </div>
      <div id="txt-status-autoreply" style="font-size:11.5px;color:var(--fg);display:none;padding-top:4px"></div>
    </div>
  </div>

  <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 18px;border-bottom:1px solid var(--edge);background:rgba(255,255,255,.01)">
    <span style="font-size:11px;font-family:var(--f-mono);letter-spacing:.08em;color:var(--dim);text-transform:uppercase">Custom Auto-Reply Phrases (${autoReplies.length})</span>
    ${autoReplies.length ? `
    <form method="POST" action="/api/replies/clear" onsubmit="return confirm('Clear all custom auto-reply messages?');" style="margin:0">
      <input type="hidden" name="target" value="autoreply">
      <input type="hidden" name="redirect" value="messages">
      <button type="submit" class="btn btn-danger btn-xs" style="font-size:10.5px">Clear Auto-Replies</button>
    </form>` : ""}
  </div>
  ${autoList}
</div>

<!-- Hidden upload form -->
<form method="POST" action="/api/replies/add" id="txt-general-form" style="display:none;margin:0">
  <input type="hidden" name="redirect" value="messages">
  <input type="hidden" name="target" id="txt-target-input" value="loop">
  <input type="hidden" name="mode" id="txt-mode-input" value="append">
  <textarea name="words" id="txt-general-words" style="display:none"></textarea>
</form>

<details class="box">
  <summary class="bh" style="cursor:pointer;user-select:none">
    <span class="chip chip-b">BUILT-IN</span><span class="bt">Pre-made Messages</span><span class="bm">${replies.length} messages</span>
    <svg width="14" height="14" fill="none" stroke="var(--dim)" stroke-width="2" viewBox="0 0 24 24" style="margin-left:8px"><polyline points="6 9 12 15 18 9"/></svg>
  </summary>
  <div style="max-height:220px;overflow-y:auto;">${builtinPreview}</div>
</details>

<script>
function handleTxtUpload(input, target) {
  var file = input.files && input.files[0];
  if (!file) return;
  var statusId = target === 'autoreply' ? 'txt-status-autoreply' : 'txt-status-loop';
  var modeSelectId = target === 'autoreply' ? 'autoreply-upload-mode' : 'loop-upload-mode';
  var status = document.getElementById(statusId);
  var modeSelect = document.getElementById(modeSelectId);
  var mode = (modeSelect && modeSelect.value) || 'append';

  if (status) { status.style.display = 'block'; status.textContent = 'Reading ' + file.name + '...'; }
  var reader = new FileReader();
  reader.onload = function(e) {
    var content = e.target.result;
    var lines = content.split(/
?
/).map(function(s){return s.trim();}).filter(Boolean);
    if (!lines.length) {
      if (status) status.textContent = 'File is empty!';
      return;
    }
    var form = document.getElementById('txt-general-form');
    var wordsInput = document.getElementById('txt-general-words');
    var targetInput = document.getElementById('txt-target-input');
    var modeInput = document.getElementById('txt-mode-input');

    if (form && wordsInput && targetInput && modeInput) {
      wordsInput.value = content;
      targetInput.value = target;
      modeInput.value = mode;
      if (status) status.textContent = 'Processing ' + lines.length + ' messages (' + mode + ')...';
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

function buildCookieContent(uid) {
    const slots = getFbstateFiles(uid);
    const us = getUserState(uid);
    const botName = us.botName || "Inactive";
    const slotOpts = ["fbstate.json","fbstate2.json","fbstate3.json"].map(s=>`<option value="${s}" ${slots.includes(s)?'style="color:var(--fg)"':""} >${s}${slots.includes(s)?" ✓ (Active)":""}</option>`).join("");

    return `
<div class="box">
  <div class="bh">
    <span class="chip chip-p">SESSIONS</span>
    <span class="bt">Facebook Cookie Slots</span>
    <span class="bm">${slots.length} connected</span>
  </div>
  <table>
    <thead>
      <tr>
        <th>Slot File</th>
        <th>Status</th>
        <th>Linked Account</th>
      </tr>
    </thead>
    <tbody>
      ${["fbstate.json","fbstate2.json","fbstate3.json"].map((s, idx)=>`
      <tr>
        <td class="td-m" style="font-weight:600">${s}</td>
        <td>${slots.includes(s) ? `<span class="tag tag-p">Connected</span>` : `<span class="tag tag-d">Empty</span>`}</td>
        <td style="color:var(--dim);font-size:12px">${slots.includes(s) && idx===0 ? esc(botName) : "—"}</td>
      </tr>`).join("")}
    </tbody>
  </table>
</div>

<div class="box">
  <div class="bh">
    <span class="chip chip-p">INPUTTER</span>
    <span class="bt">Connect / Replace Session Cookie</span>
  </div>
  <div style="padding:24px">
    <form method="POST" action="/api/cookie/slot" id="cookieSlotForm">
      <div class="fld" style="margin-bottom:18px">
        <label class="flbl">
          <span>Target Cookie Slot</span>
          <span style="font-size:10px;color:var(--dim)">SELECT DESTINATION</span>
        </label>
        <select class="fs" name="slot">${slotOpts}</select>
      </div>

      <div class="fld" style="margin-bottom:20px">
        <label class="flbl">
          <span>fbstate.json Raw Array Content</span>
          <span style="font-size:10px;color:var(--dim)">JSON ARRAY</span>
        </label>
        <div style="position:relative">
          <textarea class="ck-ta" name="cookie" id="cookieTextarea" rows="8" placeholder='[
  {"key": "c_user", "value": "1000123456789", "domain": ".facebook.com", "path": "/", ...},
  {"key": "xs", "value": "42%3Aabc123", ...}
]' required spellcheck="false"></textarea>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;font-size:11px;color:var(--dim)">
          <span>Auto-trims markdown code blocks and whitespace upon submission.</span>
          <button type="button" class="btn btn-sm btn-o" style="margin:0;padding:4px 10px;font-size:10.5px" onclick="document.getElementById('cookieTextarea').value='';">Clear Textarea</button>
        </div>
      </div>

      <button class="btn btn-r btn-hero" type="submit" style="width:100%;padding:14px;font-size:13px;letter-spacing:.08em">
        ${I.fb} Verify &amp; Connect Bot Session
      </button>
    </form>
  </div>
</div>

<div class="box" style="padding:22px 24px">
  <div class="bt" style="margin-bottom:16px;font-size:14px">How to retrieve your Facebook Session</div>
  <div class="steps-g">
    <div class="step"><div class="snum">1</div><div class="stxt">Install <b>c3c-ufc-utility</b> or any standard cookie exporter on Chrome.</div></div>
    <div class="step"><div class="snum">2</div><div class="stxt">Log in to <b>facebook.com</b> in your desktop browser.</div></div>
    <div class="step"><div class="snum">3</div><div class="stxt">Open the extension and click <b>Export as JSON</b>.</div></div>
    <div class="step"><div class="snum">4</div><div class="stxt">Paste the JSON array into the editor above and hit Connect.</div></div>
  </div>
</div>`;
}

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
        {title:"Loop (Secret Trigger)",color:"var(--pri)",cmds:[{n:"ano bayaw kaya mo pa",d:"Secret trigger: Toggle message loop on/off in current chat (or target <uid/name>)"},{n:".",d:"Quick shorthand: Toggle loop on/off"},{n:". <uid/name>",d:"Toggle PM loop with a user"},{n:"!stop",d:"Stop loop in current thread"},{n:"!looppm <uid>",d:"Start PM loop with UID"},{n:"!stoppm <uid>",d:"Stop PM loop with UID"},{n:"!schedule <sec> <msg>",d:"Send message after delay"}]},
        {title:"Auto-Respond (Secret Trigger)",color:"var(--pri)",cmds:[{n:"luh",d:"Secret trigger: Toggle auto-respond on/off (protected by anti-spam flood pause)"},{n:"!on",d:"Enable auto-respond in group"},{n:"!off",d:"Disable auto-respond"},{n:"!mute",d:"Mute auto-respond (keep enabled)"},{n:"!unmute",d:"Unmute auto-respond"},{n:"!broadcast <msg>",d:"Send to all auto-respond threads"}]},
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
        <div class="hero-title"><span>${esc(av.name || us.botName || "Connected Account")}</span></div>
        <div class="hero-desc">${av.fbUid ? `Facebook UID: <code style="font-family:var(--f-mono);color:var(--fg)">${esc(av.fbUid)}</code>` : "No Facebook ID"} &bull; User ID: <code style="font-family:var(--f-mono)">${esc(uid)}</code></div>
      </div>
    </div>
  </div>
</div>

<div class="sg" style="grid-template-columns:repeat(3,1fr)">
  <div class="sc"><div class="sc-ico">${I.user}</div><div class="sc-val" style="font-size:20px">${esc(av.name || us.botName || "—")}</div><div class="sc-lbl">Account Name</div></div>
  <div class="sc"><div class="sc-ico"><svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg></div><div class="sc-val" style="font-size:18px;font-family:var(--f-mono)">${esc(av.fbUid || "—")}</div><div class="sc-lbl">Facebook UID</div></div>
  <div class="sc"><div class="sc-ico">${I.clock}</div><div class="sc-val">${getUptime(uid)}</div><div class="sc-lbl">Active Uptime</div></div>
</div>

<div class="box" style="padding:20px 24px">
  <div class="bt" style="margin-bottom:14px">Device &amp; Connection Details</div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
    <div style="font-size:12px;color:var(--dim)">Network IP</div><div style="font-size:12px;font-family:var(--f-mono)">${esc(userObj.ip||"—")}</div>
    <div style="font-size:12px;color:var(--dim)">User Agent</div><div style="font-size:12px;color:var(--dim);word-break:break-all">${esc((userObj.userAgent||"—").slice(0,90))}</div>
    <div style="font-size:12px;color:var(--dim)">Last Heartbeat</div><div style="font-size:12px">${userObj.lastSeen?new Date(userObj.lastSeen).toLocaleString():"—"}</div>
    <div style="font-size:12px;color:var(--dim)">Internal User ID</div><div style="font-size:12px;font-family:var(--f-mono)">${esc(uid)}</div>
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip">FEED</span><span class="bt">System Health Feed</span><span class="bm">${alerts.length} alerts</span></div>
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
      ${fbUid?`<div style="font-size:10.5px;color:var(--silver-mid);font-family:var(--f-mono)">FB: ${esc(fbUid)}</div>`:""}
    </div>
  </div>
</td>
<td>${isActive?`<span class="tag tag-g">ONLINE</span>`:`<span class="tag tag-d">OFFLINE</span>`}</td>
<td>
  ${u.ip?`<div style="font-family:var(--f-mono);font-size:11px">${esc(u.ip)}</div>`:`<span style="color:var(--mute)">&mdash;</span>`}
  ${u.userAgent?`<div style="font-size:10px;color:var(--dim);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(u.userAgent)}">${esc(u.userAgent.slice(0,40))}</div>`:""}
</td>
<td>${keyObj?`<span class="key-cell" title="Click to copy" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(keyObj.key)}').then(()=>this.style.borderColor='var(--fg)')">${esc(keyObj.key)}</span>`:`<span style="color:var(--mute);font-size:11px">${u.isAdmin?"ADMIN KEY":"None"}</span>`}</td>
<td style="font-size:11px;color:var(--dim);font-family:var(--f-mono)">${u.lastSeen?new Date(u.lastSeen).toLocaleString():"Never"}</td>
<td>${u.isBanned?`<span class="tag tag-r">BANNED</span>`:(u.isAdmin?`<span class="tag tag-b">ADMIN</span>`:`<span class="tag tag-g">ACTIVE</span>`)}</td>
<td><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
  ${!u.isAdmin&&!u.isBanned?`<form method="POST" action="/admin/ban" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-danger btn-xs">Ban</button></form>`:""}
  ${!u.isAdmin&&u.isBanned?`<form method="POST" action="/admin/unban" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-o btn-xs">Unban</button></form>`:""}
  ${!u.isAdmin?`<form method="POST" action="/admin/delete" style="margin:0"><input type="hidden" name="userId" value="${esc(u.id)}"/><button class="btn btn-xs" style="background:transparent;border:1px solid var(--edge);color:var(--mute)" onclick="return confirm('Delete this user?')">✕ Delete</button></form>`:""}
</div></td>
</tr>`;
    }).join("");

    const keyRows = allKeys.map(k=>`<tr>
<td class="td-m"><span class="key-cell" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(k.key)}').then(()=>this.style.borderColor='var(--fg)')">${esc(k.key)}</span></td>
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
  <div><div class="adm-title">Administration</div><div class="adm-sub">${users.length} accounts &bull; ${activeSess.length} online &bull; ${allKeys.filter(k=>!k.revoked).length} active keys</div></div>
</div>
<div class="sg" style="grid-template-columns:repeat(4,1fr)">
  <div class="sc"><div class="sc-ico">${I.user}</div><div class="sc-val">${users.length}</div><div class="sc-lbl">Total Users</div></div>
  <div class="sc"><div class="sc-ico">${I.shield}</div><div class="sc-val">${activeSess.length}</div><div class="sc-lbl">Online Now</div></div>
  <div class="sc"><div class="sc-ico">${I.key}</div><div class="sc-val">${allKeys.filter(k=>!k.revoked).length}</div><div class="sc-lbl">Active Keys</div></div>
  <div class="sc"><div class="sc-ico">${I.shield}</div><div class="sc-val">${users.filter(u=>u.isBanned).length}</div><div class="sc-lbl">Banned</div></div>
</div>

<div class="box">
  <div class="bh"><span class="chip">GENERATE</span><span class="bt">Issue License Key</span></div>
  <div style="padding:18px 22px">
    <form method="POST" action="/admin/generate-key" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <input class="ai" name="label" placeholder="User label / memo (e.g. John's key)" style="max-width:320px">
      <button class="btn btn-r btn-sm" type="submit">${I.key} Issue Key</button>
    </form>
    ${(()=>{
        const lastKey = allKeys.slice(-1)[0];
        return lastKey && !lastKey.revoked ? `<div style="margin-top:14px;padding:12px 16px;background:rgba(255,255,255,.03);border:1px solid var(--edge-hi);border-radius:12px;display:flex;align-items:center;gap:12px"><span style="font-size:11px;font-family:var(--f-mono);color:var(--dim)">LATEST:</span><span class="key-cell" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(lastKey.key)}').then(()=>this.style.borderColor='var(--fg)')">${esc(lastKey.key)}</span><span style="font-size:11px;color:var(--dim)">${esc(lastKey.label||"")}</span></div>` : "";
    })()}
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip">KEYS</span><span class="bt">License Keys</span><span class="bm">${allKeys.length} total</span></div>
  <div style="overflow-x:auto">
    <table><thead><tr><th>Key</th><th>Label</th><th>Assigned User</th><th>Status</th><th>Issued</th><th>Action</th></tr></thead>
    <tbody>${keyRows||`<tr><td colspan="6" class="td-e">No keys generated yet</td></tr>`}</tbody></table>
  </div>
</div>

<div class="box">
  <div class="bh"><span class="chip">USERS</span><span class="bt">User Accounts</span><span class="bm">${users.length} total</span></div>
  <div style="overflow-x:auto">
    <table><thead><tr><th>Account</th><th>Status</th><th>Network</th><th>Key</th><th>Last Seen</th><th>Role</th><th>Actions</th></tr></thead>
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
            let raw = (body.cookie||"").trim();
            raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
            if (!raw) return html(buildCookieEntryPage("Please paste your fbstate.json cookie.","","cookie"));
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
            const isAuto = body.target === "autoreply";
            const isReplace = body.mode === "replace";
            let a = isAuto ? readAutoReplies(uid) : readCustomReplies(uid);
            if (isReplace) a = [];

            if (body.words) {
                const lines = String(body.words).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
                lines.forEach(line => a.push(line));
            } else if (body.word) {
                const single = body.word.trim();
                if (single) a.push(single);
            }

            if (isAuto) writeAutoReplies(uid, a);
            else writeCustomReplies(uid, a);

            return redirect(`/?tab=dashboard&itab=${body.redirect||"messages"}`);
        }

        if (path_==="/api/replies/clear"&&req.method==="POST") {
            const body=await parseBody(req);
            const isAuto = body.target === "autoreply";
            if (isAuto) writeAutoReplies(uid, []);
            else writeCustomReplies(uid, []);
            return redirect(`/?tab=dashboard&itab=${body.redirect||"messages"}`);
        }

        if (path_==="/api/replies/remove"&&req.method==="POST") {
            const body=await parseBody(req);
            const isAuto = body.target === "autoreply";
            const a = isAuto ? readAutoReplies(uid) : readCustomReplies(uid);
            const idx = parseInt(body.index);
            if (!isNaN(idx) && idx >= 0 && idx < a.length) {
                a.splice(idx, 1);
                if (isAuto) writeAutoReplies(uid, a);
                else writeCustomReplies(uid, a);
            }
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
            const body=await parseBody(req);
            let raw=(body.cookie||"").trim();
            raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
            if(!raw)return redirect("/?tab=dashboard&itab=cookie");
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
