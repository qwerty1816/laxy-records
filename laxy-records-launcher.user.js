// ==UserScript==
// @name         🎧 LAXY RECORDS
// @namespace    local.crack.laxy-records.launcher
// @version      1.1.1
// @description  분위기별 빠른 음악 선택 · 연속 재생 · 유튜브 링크 복사 및 위치 저장
// @match        https://crack.wrtn.ai/*
// @match        https://crack.wrtn.com/*
// @updateURL    https://raw.githubusercontent.com/qwerty1816/laxy-records/main/laxy-records-launcher.user.js
// @downloadURL  https://raw.githubusercontent.com/qwerty1816/laxy-records/main/laxy-records-launcher.user.js
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @connect      laxy-records-api.laxy-music.workers.dev
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  if (window.top !== window.self) return;
  const INSTANCE = Symbol.for('local.crack.laxy.records.launcher');
  if (window[INSTANCE]) return;
  window[INSTANCE] = true;
  const SITE = 'https://laxy-records-api.laxy-music.workers.dev/';
  const ID = 'laxy-records-launcher-host';
  const KEY = 'crack.laxy.records.launch.position.v1';
  const CHOICE_KEY = 'crack.laxy.records.quick.choice.v1';
  const VERSION = '1.1.1';
  const UPDATE_KEY = 'crack.laxy.records.update.seen.'+VERSION;
  const MAX_QUEUE = 50;
  const API = SITE + 'api/tracks';
  const CATEGORY_ORDER = [0,1,2,3,4,5,6,7,9,8];
  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  const modes = ['one','random','ordered'];
  const SIZE = 28;
  const PAD = 4;
  const HOLD = 380;
  const SLOP = 5;
  // Restrict the launcher to the chat routes used by Scene Controller.
  const isChat = () => /^\/(?:stories\/[^/]+\/episodes|characters\/[^/]+\/chats|u\/[^/]+\/c)\/[a-f0-9]{24}\/?$/i.test(location.pathname);

  let host = null, link = null, gesture = null, blockClick = false;
  let timer = null, lastPath = '';
  let panel = null, ui = null, catalog = null, selection = null, pending = null, generation = 0;
  let launcherShadow=null,updateNotice=null,noticeShown=false;

  const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
  function limits() {
    const root = document.documentElement;
    const w = root.clientWidth || innerWidth;
    const h = root.clientHeight || innerHeight;
    return { w, h, x: Math.max(0, w - SIZE - PAD * 2), y: Math.max(0, h - SIZE - PAD * 2) };
  }
  function readPosition() {
    try {
      const p = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y))
        return { x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) };
    } catch {}
    return null;
  }
  let saved = readPosition();
  function place(x, y) {
    if (!host) return;
    const l = limits();
    host.style.left = Math.round(clamp(x, PAD, PAD + l.x)) + 'px';
    host.style.top = Math.round(clamp(y, PAD, PAD + l.y)) + 'px';
  }
  function restore() {
    if (!host || gesture) return;
    const l = limits();
    if (saved) place(PAD + saved.x * l.x, PAD + saved.y * l.y);
    else place(l.w - 44, l.h * .42 + 40); // one slot below Scene Controller's default position
  }
  function save() {
    const l = limits();
    saved = {
      x: l.x ? clamp((parseFloat(host.style.left) - PAD) / l.x, 0, 1) : 0,
      y: l.y ? clamp((parseFloat(host.style.top) - PAD) / l.y, 0, 1) : 0
    };
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch {}
  }
  function stopHold() { if (timer !== null) clearTimeout(timer); timer = null; }
  function finish(e, commit) {
    if (!gesture || gesture.id !== e.pointerId) return;
    const g = gesture;
    stopHold();
    gesture = null;
    blockClick = g.moved || g.held || !commit;
    if (g.dragged && commit) save();
    else if (g.dragged) restore();
    link?.classList.remove('moving');
    try { if (link?.hasPointerCapture(e.pointerId)) link.releasePointerCapture(e.pointerId); } catch {}
    e.stopPropagation();
  }
  // Use the public, read-only catalog; never send room IDs, chat text, or account data.
  // Persist only the launcher position, chosen category/mode, and update notice seen flag.
  function readChoice() {
    try {
      const p=JSON.parse(localStorage.getItem(CHOICE_KEY)||'{}');
      return {cat:CATEGORY_ORDER.includes(p.cat)?p.cat:0,mode:modes.includes(p.mode)?p.mode:'one'};
    } catch { return {cat:0,mode:'one'}; }
  }
  let choice=readChoice();
  function saveChoice() { try { localStorage.setItem(CHOICE_KEY,JSON.stringify(choice)); } catch {} }

  function normalizeCatalog(data) {
    if (!data || !Array.isArray(data.base) || !Array.isArray(data.tracks) ||
      !Array.isArray(data.overrides) || !Array.isArray(data.categories)) throw Error('bad catalog');
    const byIndex=new Map();
    for(const c of data.categories) {
      if(!c || !CATEGORY_ORDER.includes(c.index) || typeof c.korean!=='string' ||
        !c.korean.trim() || c.korean.length>60 || typeof c.english!=='string' ||
        c.english.length>60 || !/^#[0-9a-f]{6}$/i.test(c.color)) continue;
      byIndex.set(c.index,{index:c.index,korean:c.korean.trim(),english:c.english.trim(),color:c.color});
    }
    // Fail closed on an incompatible API, rather than guessing which mood a song belongs to.
    if(byIndex.size!==CATEGORY_ORDER.length) throw Error('bad categories');
    const map=new Map();
    const cats=c=>Array.isArray(c)?[...new Set(c.filter(i=>CATEGORY_ORDER.includes(i)))]:[];
    const clean=s=>typeof s==='string'?s.slice(0,200):'';
    for(const [records,seed] of [[data.base,true],[data.tracks,false]]){
      for(const t of records){
        if(!t || t.deleted || t.hidden)continue;
        const video=seed?t.video:(typeof t.id==='string'&&t.id.startsWith('yt-')?t.id.slice(3):'');
        if(typeof video!=='string'||!VIDEO_ID.test(video))continue;
        const prev=map.get(video),c=cats(t.c);
        if(prev)prev.c=[...new Set([...prev.c,...c])];
        else map.set(video,{video,t:clean(t.t),a:clean(t.a),c});
      }
    }
    for(const o of data.overrides){
      if(!o||typeof o.video!=='string'||!VIDEO_ID.test(o.video))continue;
      if(o.hidden||o.deleted){map.delete(o.video);continue;}
      const t=map.get(o.video);
      if(t&&typeof o.t==='string'){
        t.t=clean(o.t);t.a=clean(o.a);t.c=cats(o.c);
      }
    }
    return {categories:CATEGORY_ORDER.map(i=>byIndex.get(i)),tracks:[...map.values()]};
  }
  function requestCatalog() {
    let abort=()=>{}, deadline=null, done=false, finish;
    const promise=new Promise((resolve,reject)=>{
      finish=(err,data)=>{
        if(done)return;done=true;clearTimeout(deadline);
        if(err)reject(err);else resolve(data);
      };
      const fail=()=>finish(Error('catalog unavailable'));
      const loaded=r=>{
        try{
          if(!r || r.status!==200 || (r.finalUrl && r.finalUrl!==API))throw Error('bad response');
          const raw=typeof r.responseText==='string'?r.responseText:r.response;
          if(typeof raw==='string'&&raw.length>15000000)throw Error('too large');
          finish(null,normalizeCatalog(typeof raw==='string'?JSON.parse(raw):raw));
        }catch{fail();}
      };
      deadline=setTimeout(()=>{fail();try{abort();}catch{}},12000);
      const gm=typeof GM_xmlhttpRequest==='function'?GM_xmlhttpRequest:
        typeof GM!=='undefined'&&typeof GM.xmlHttpRequest==='function'?GM.xmlHttpRequest.bind(GM):null;
      if(gm){
        try {
          const handle=gm({method:'GET',url:API,anonymous:true,withCredentials:false,timeout:11000,
            headers:{Accept:'application/json'},onload:loaded,onerror:fail,ontimeout:fail,onabort:fail});
          abort=()=>{if(typeof handle?.abort==='function')handle.abort();};
          if(handle&&typeof handle.then==='function')handle.then(loaded,fail);
        } catch { fail(); }
      } else {
        // Ordinary CORS fetch is a fallback only; the current Worker does not enable CORS.
        const controller=new AbortController();
        abort=()=>controller.abort();
        fetch(API,{method:'GET',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',
          redirect:'error',signal:controller.signal}).then(async r=>
          loaded({status:r.status,finalUrl:r.url,responseText:await r.text()})).catch(fail);
      }
    });
    return {promise,cancel(){finish?.(Error('cancelled'));try{abort();}catch{}}};
  }
  function queueFor(tracks,cat,mode) {
    let q=tracks.filter(t=>t.c.includes(cat)).reverse();
    const total=q.length;
    if(mode!=='ordered'){
      for(let i=q.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[q[i],q[j]]=[q[j],q[i]];}
    }
    q=q.slice(0,mode==='one'?1:MAX_QUEUE);
    const ids=q.map(t=>t.video);
    return {q,total,url:ids.length===1?'https://www.youtube.com/watch?v='+ids[0]:
      ids.length?'https://www.youtube.com/watch_videos?video_ids='+ids.join(','):''};
  }
  const make=(tag,cls,text)=>{
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!==undefined)node.textContent=text;
    return node;
  };
  function btn(cls,text,handler){
    const b=make('button',cls,text);b.type='button';
    b.addEventListener('click',handler);return b;
  }
  function externalLink(cls,text,url){
    const a=make('a',cls,text);
    if(url)a.href=url;
    a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';
    return a;
  }
  // One notice per release, per origin/browser storage. No catalog request or chat data access.
  function closeUpdate(){
    if(!updateNotice)return;
    updateNotice.remove();updateNotice=null;
  }
  function maybeShowUpdate(){
    if(noticeShown||document.hidden||!host?.isConnected||!launcherShadow||!isChat()||!panel?.hidden)return;
    try{if(localStorage.getItem(UPDATE_KEY)==='1'){noticeShown=true;return;}}catch{}
    const card=make('section','update-notice');
    card.setAttribute('role','dialog');card.setAttribute('aria-label','LAXY RECORDS 업데이트 안내');
    const top=make('div','update-heading');
    top.append(make('strong','','🎧 LAXY RECORDS'),make('span','','v'+VERSION));
    const heading=make('h2','','업데이트 안내');
    const intro=make('p','','이제 헤드폰 아이콘을 누르면 원하는 분위기의 음악을 바로 골라 들을 수 있어!');
    const changes=make('ul','update-list');
    for(const message of [
      '랜덤 한 곡 · 랜덤 연속 · 순서대로 재생',
      '연속 재생은 최대 50곡 (랜덤은 해당 분위기 전체에서 선곡)',
      '유튜브에서 듣기 · 재생 링크 복사',
      '전체 사이트 바로가기 · 백그라운드 재생 안내'
    ])changes.append(make('li','',message));
    const end=make('p','update-end','오늘도 그남과 행복한 하루 보내😘❤️');
    const ok=btn('update-ok','확인',closeUpdate);
    card.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeUpdate();}});
    card.append(top,heading,intro,changes,end,ok);
    launcherShadow.append(card);
    updateNotice=card;noticeShown=true;
    // Mark on display, not on dismissal, so even reloading before pressing OK cannot repeat it.
    try{localStorage.setItem(UPDATE_KEY,'1');}catch{}
  }
  function attachPanel(shadow) {
    panel=make('section','quick-panel');panel.hidden=true;
    panel.setAttribute('role','dialog');panel.setAttribute('aria-label','LAXY RECORDS 빠른 음악 선택');
    const header=make('div','quick-top');
    const title=make('div','quick-title');title.append(make('strong','','MIDNIGHT VINYL'),make('span','','LAXY RECORDS · '+VERSION));
    const close=btn('quick-close','×',()=>closePanel(true));close.setAttribute('aria-label','닫기');
    header.append(title,close);
    const label=make('div','quick-label','지금 어떤 분위기야?');
    const moods=make('div','mood-grid');moods.setAttribute('aria-label','분위기 선택');
    const modeLabel=make('div','quick-label','재생 방식');
    const modebox=make('div','mode-grid');
    const modeButtons=modes.map((mode,i)=>{
      const b=btn('quick-mode',['랜덤 한 곡','랜덤 연속','순서대로'][i],()=>{
        if(choice.mode!==mode){choice.mode=mode;saveChoice();selectQueue();renderChoice();}
      });
      b.dataset.mode=mode;modebox.append(b);return b;
    });
    const status=make('div','quick-status','목록을 불러오는 중…');status.setAttribute('role','status');
    const result=make('div','quick-result');result.hidden=true;
    const song=make('div','queue-song');const meta=make('div','queue-meta');
    result.append(song,meta);
    const reroll=btn('quick-reroll','다시 선택',()=>{selectQueue();renderChoice();});reroll.hidden=true;
    result.append(reroll);
    const row=make('div','action-grid');
    const play=externalLink('quick-primary','▶ 유튜브에서 듣기');
    play.addEventListener('click',e=>{if(!selection?.url){e.preventDefault();}});
    const copy=btn('quick-copy','링크 복사',()=>copyLink());
    row.append(play,copy);
    const manual=make('input','manual-link');manual.type='text';manual.readOnly=true;manual.hidden=true;
    manual.setAttribute('aria-label','재생 링크 직접 복사');manual.addEventListener('focus',()=>manual.select());
    const live=make('div','quick-message');live.setAttribute('role','status');
    const bottom=make('div','quick-bottom');
    const site=externalLink('quick-site','전체 랙시레코드 열기 ↗',SITE);
    const refresh=btn('quick-refresh','↻ 목록 새로고침',()=>loadCatalog());
    bottom.append(site,refresh);
    const details=make('details','quick-guide');
    details.append(make('summary','','백그라운드 재생 안내'));
    const body=make('div','guide-body');
    body.append(make('p','','유튜브 프리미엄: 지원되는 환경에서 유튜브 재생 후 크랙으로 돌아와도 음악을 들을 수 있어요.'),
      make('p','','갤럭시에서 재생이 끊긴다면: 링크 복사 → 파이어폭스(Firefox) 앱 열기 → 주소창에 붙여넣기 → 유튜브에서 재생. 테스트에서 재생이 유지된 사례가 있었어요.'),
      make('p','','기기·브라우저·계정 요금제와 유튜브 정책에 따라 재생 가능 여부가 달라요. 이 확프는 공식 유튜브 페이지를 연결하며 백그라운드 재생을 보장하지 않아요. 유튜브 임시 재생목록의 제한을 고려해 연속 재생은 최대 50곡이에요.'));
    details.append(body);
    panel.append(header,label,moods,modeLabel,modebox,status,result,row,manual,live,bottom,details);
    shadow.append(panel);
    ui={moods,modeButtons,status,result,song,meta,reroll,play,copy,manual,live,refresh,close};
    link.setAttribute('aria-expanded','false');
    panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();e.preventDefault();closePanel(true);}});
    renderChoice();
  }
  function renderMoods(){
    if(!ui)return;
    ui.moods.replaceChildren();
    for(const c of catalog?.categories||[]){
      const count=catalog.tracks.filter(t=>t.c.includes(c.index)).length;
      const b=btn('mood-button',undefined,()=>{
        if(choice.cat!==c.index){choice.cat=c.index;saveChoice();selectQueue();renderChoice();}
      });
      b.dataset.category=c.index;
      b.style.setProperty('--mood',c.color);
      const icon=make('span','mood-disc');icon.setAttribute('aria-hidden','true');
      const info=make('span','mood-info');
      info.append(make('span','mood-name',c.korean),make('small','mood-count',count+'곡'));
      b.append(icon,info);b.disabled=count===0;ui.moods.append(b);
    }
  }
  function selectQueue(){
    selection=catalog?queueFor(catalog.tracks,choice.cat,choice.mode):null;
    if(ui){ui.live.textContent='';ui.manual.hidden=true;ui.manual.value='';}
  }
  function renderChoice(){
    if(!ui)return;
    for(const b of ui.moods.children)b.setAttribute('aria-pressed',String(Number(b.dataset.category)===choice.cat));
    for(const b of ui.modeButtons){
      b.setAttribute('aria-pressed',String(b.dataset.mode===choice.mode));
      b.disabled=!catalog;
    }
    const q=selection,ready=!!q?.url;
    ui.play.setAttribute('aria-disabled',String(!ready));ui.copy.disabled=!ready;
    if(ready)ui.play.href=q.url;else ui.play.removeAttribute('href');
    ui.result.hidden=!q;
    ui.reroll.hidden=!ready||choice.mode==='ordered'||q.total<2;
    ui.song.textContent=ready?q.q[0].t+(q.q[0].a?' · '+q.q[0].a:''):'선택한 분위기에 등록된 곡이 없어요.';
    ui.meta.textContent=ready?(choice.mode==='one'?'랜덤 한 곡 · 링크 복사와 듣기는 같은 곡':
      (q.q.length+'곡 연속 재생'+(q.total>MAX_QUEUE?' (최대 '+MAX_QUEUE+'곡)':'')+' · 첫 곡')):'';
  }
  function loadCatalog(){
    if(!panel||panel.hidden)return;
    const token=++generation;
    pending?.cancel();
    catalog=null;selection=null;renderMoods();selectQueue();renderChoice();
    ui.status.textContent='음악 목록을 불러오는 중…';ui.refresh.disabled=true;
    const request=requestCatalog();pending=request;
    request.promise.then(data=>{
      if(token!==generation||!panel||panel.hidden)return;
      catalog=data;pending=null;
      ui.status.textContent='공용 음악 '+catalog.tracks.length+'곡 · 최신 목록';
      renderMoods();selectQueue();renderChoice();
      ui.refresh.disabled=false;
    }).catch(()=>{
      if(token!==generation||!panel||panel.hidden)return;
      pending=null;ui.status.textContent='목록을 불러오지 못했어요. 새로고침하거나 전체 사이트를 열어 주세요.';
      ui.refresh.disabled=false;renderChoice();
    });
  }
  function openPanel(){
    if(!panel||!panel.hidden)return;
    closeUpdate();
    panel.hidden=false;link.setAttribute('aria-expanded','true');
    document.addEventListener('pointerdown',outside,true);
    loadCatalog();
  }
  function outside(e){
    if(host&&e.composedPath().includes(host))return;
    closePanel(false);
  }
  function closePanel(focus){
    if(!panel||panel.hidden)return;
    generation++;pending?.cancel();pending=null;catalog=null;selection=null;
    panel.hidden=true;link?.setAttribute('aria-expanded','false');
    document.removeEventListener('pointerdown',outside,true);
    if(focus)link?.focus({preventScroll:true});
  }
  async function copyLink(){
    const url=selection?.url, current=ui, token=generation;if(!url||!current)return;
    let success=false;
    try{
      if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(url);success=true;}
    }catch{}
    if(token!==generation||current!==ui||selection?.url!==url||panel?.hidden)return;
    if(!success){
      current.manual.value=url;current.manual.hidden=false;
      current.manual.focus({preventScroll:true});current.manual.select();
      try{success=document.execCommand('copy');}catch{}
      if(success){current.manual.hidden=true;current.copy.focus({preventScroll:true});}
    }
    current.live.textContent=success?'재생 링크 복사 완료!':'아래 주소를 길게 눌러 복사해 주세요.';
  }

  function mount() {
    if (!document.body || !isChat() || host?.isConnected || document.getElementById(ID)) return;
    host = document.createElement('div');
    host.id = ID;
    // Scope our UI styles and events; never alter the native page or other extensions.
    host.style.cssText = 'all:initial;position:fixed;left:4px;top:4px;width:28px;height:28px;z-index:1000;display:block;pointer-events:auto;';
    const shadow = host.attachShadow({ mode: 'open' });
    launcherShadow=shadow;
    const style = document.createElement('style');
    style.textContent = `
      :host{box-sizing:border-box}*{box-sizing:border-box}
      .headphone{position:relative;display:block;width:28px;height:28px;padding:0;border-radius:50%;background:#4a303b;border:1px solid #b47d8d;box-shadow:0 1px 4px #0004;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;outline:none}
      .headphone:focus-visible{outline:2px solid #e9a9bb;outline-offset:2px}
      .headphone.moving{cursor:grabbing;box-shadow:0 0 0 2px #f2bdcc88}
      .band{position:absolute;left:5px;top:4px;width:16px;height:15px;border:2.4px solid #f3b9c7;border-bottom:0;border-radius:10px 10px 2px 2px;box-shadow:inset 0 1px 0 #fadce044;pointer-events:none}
      .cup{position:absolute;top:12px;width:6px;height:10px;border-radius:3px;background:linear-gradient(90deg,#d18b9e,#f6cbd5);border:1px solid #f3c4d1;pointer-events:none}
      .left{left:4px}.right{right:4px;transform:scaleX(-1)}
      [hidden]{display:none!important}
      .quick-panel{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(354px,calc(100vw - 24px));max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);overflow:auto;overscroll-behavior:contain;background:#201a20;color:#f1e1e9;border:1px solid #a46f82;border-radius:14px;padding:13px;box-shadow:0 14px 45px #0009;font:13px/1.45 system-ui,-apple-system,sans-serif;text-align:left;color-scheme:dark;scrollbar-width:thin;pointer-events:auto}
      .quick-panel button,.quick-panel a,.quick-panel input{font:inherit;color:inherit}
      .quick-panel button,.quick-panel a{padding:8px 7px;border:1px solid #644452;background:#372831;border-radius:7px;min-height:36px;cursor:pointer;touch-action:manipulation}
      .quick-panel a{text-decoration:none;display:flex;align-items:center;justify-content:center;text-align:center}
      .quick-panel button:disabled,.quick-panel a[aria-disabled=true]{opacity:.48;cursor:default;pointer-events:none}
      .quick-panel button:focus-visible,.quick-panel a:focus-visible,.quick-panel summary:focus-visible{outline:2px solid #f3b9c7;outline-offset:2px}
      .quick-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
      .quick-title{display:flex;flex-direction:column;gap:0}
      .quick-title strong{font-size:15px;letter-spacing:1.5px;color:#efb8cd;font-weight:750}
      .quick-title span{font-size:10px;letter-spacing:.8px;color:#c0a4af}
      .quick-panel .quick-close{font-size:20px;width:34px;min-height:34px;padding:0;background:#2d222a}
      .quick-label{color:#dcb9c7;font-size:11px;font-weight:700;margin:10px 0 5px}
      .mood-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}
      .quick-panel .mood-button{display:flex;gap:6px;align-items:center;min-height:42px;text-align:left;padding:5px 6px;background:#2b232b;min-width:0}
      .mood-disc{width:10px;height:10px;flex:none;border-radius:50%;background:var(--mood);border:1px solid #ffffff45}
      .mood-info{display:flex;flex-direction:column;min-width:0;gap:0}
      .mood-name{font-size:11px;line-height:1.25;overflow-wrap:anywhere}
      .mood-count{font-size:10px;color:#c8abb9}
      .mode-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}
      .quick-panel .quick-mode{font-size:11px;min-height:34px;padding:5px 2px}
      .quick-panel button[aria-pressed=true]{background:#583747;border-color:#df9db5;box-shadow:inset 0 0 0 1px #df9db544;color:#fff3f7}
      .quick-status{color:#caacb9;font-size:11px;margin:8px 0 5px}
      .quick-result{position:relative;background:#2b222a;border:1px solid #503945;border-radius:7px;padding:8px;margin:5px 0 8px}
      .queue-song{font-size:12px;font-weight:650;overflow-wrap:anywhere}
      .queue-meta{font-size:10px;color:#cfabbc;margin-top:3px}
      .quick-panel .quick-reroll{font-size:10px;padding:3px 8px;margin-top:6px;min-height:25px}
      .action-grid{display:grid;grid-template-columns:1.45fr 1fr;gap:6px}
      .quick-panel .quick-primary{background:#85485f;border-color:#be8299;font-weight:700;color:#fff3f8}
      .quick-panel .quick-copy{background:#392932}
      .manual-link{display:block;width:100%;padding:7px;border:1px solid #8c6273;background:#30262e;border-radius:5px;margin-top:6px;font-size:16px!important}
      .quick-message:empty{display:none}
      .quick-message{font-size:11px;color:#f1b9d0;margin-top:5px}
      .quick-bottom{display:flex;align-items:stretch;gap:6px;margin-top:8px}
      .quick-bottom>*{flex:1;min-width:0;font-size:11px!important;color:#e0bdcb!important}
      .quick-panel .quick-site,.quick-panel .quick-refresh{background:#2b222a;padding:5px;min-height:30px}
      .quick-guide{border-top:1px solid #4b3541;margin-top:9px;padding-top:7px;font-size:11px;color:#d2b3c2}
      .quick-guide summary{cursor:pointer;min-height:24px;line-height:24px}
      .guide-body p{margin:7px 0 4px}
      .update-notice{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(340px,calc(100vw - 28px));max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);overflow:auto;overscroll-behavior:contain;pointer-events:auto;background:#201a20;color:#f1e1e9;border:1px solid #a46f82;border-radius:14px;box-shadow:0 14px 45px #0009;padding:17px;font:13px/1.5 system-ui,-apple-system,sans-serif;text-align:left;color-scheme:dark}
      .update-heading{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .update-heading strong{font-size:14px;color:#efb8cd;letter-spacing:.5px}
      .update-heading span{font-size:11px;color:#d4b5c4;white-space:nowrap}
      .update-notice h2{font:750 17px/1.4 system-ui;margin:12px 0 6px;color:#f1e1e9}
      .update-notice p{margin:6px 0;color:#dec4cf}
      .update-list{margin:11px 0;padding:10px 10px 10px 25px;background:#30252e;border:1px solid #573c4b;border-radius:8px;color:#f1dce5;font-size:12px}
      .update-list li+li{margin-top:5px}
      .update-notice .update-end{font-size:12px;margin:8px 0 12px;color:#f1b9d0}
      .update-ok{display:block;width:100%;min-height:40px;padding:8px;border:1px solid #be8299;background:#85485f;color:#fff3f8;border-radius:7px;font:700 13px system-ui;cursor:pointer;touch-action:manipulation}
      .update-ok:focus-visible{outline:2px solid #f3b9c7;outline-offset:2px}

    `;
    link = document.createElement('button');
    link.type = 'button'; link.className = 'headphone';
    link.draggable = false;
    link.setAttribute('aria-label', 'LAXY RECORDS 빠른 음악 선택 (길게 눌러 위치 이동)');
    link.title = 'LAXY RECORDS · 드래그로 위치 이동';
    for (const cls of ['band', 'cup left', 'cup right']) {
      const el = document.createElement('span');
      el.className = cls; el.setAttribute('aria-hidden', 'true'); link.append(el);
    }
    shadow.append(style, link);
    attachPanel(shadow);
    document.body.append(host);
    restore();

    link.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0 || gesture) return;
      blockClick = false;
      gesture = { id:e.pointerId, startX:e.clientX, startY:e.clientY,
        left:parseFloat(host.style.left), top:parseFloat(host.style.top),
        moved:false, dragged:false, held:false, armed:e.pointerType==='mouse' };
      if (!gesture.armed) {
        timer = setTimeout(() => {
          if (gesture?.id === e.pointerId && !gesture.moved) {
            gesture.held = gesture.armed = true;
            link?.classList.add('moving');
          }
        }, HOLD);
      }
      try { link.setPointerCapture(e.pointerId); } catch {}
      e.stopPropagation();
    });
    link.addEventListener('pointermove', e => {
      if (!gesture || gesture.id !== e.pointerId) return;
      const g = gesture, dx = e.clientX-g.startX, dy=e.clientY-g.startY;
      if (Math.hypot(dx,dy)>SLOP) g.moved=true;
      if (g.moved && g.armed) {
        g.dragged=true;
        link.classList.add('moving');
        place(g.left+dx,g.top+dy);
        e.preventDefault();
      } else if (g.moved) stopHold();
      e.stopPropagation();
    });
    link.addEventListener('pointerup', e => finish(e,true));
    link.addEventListener('pointercancel', e => finish(e,false));
    link.addEventListener('lostpointercapture', e => finish(e,false));
    link.addEventListener('click', e => {
      e.stopPropagation();
      if (blockClick) { e.preventDefault(); blockClick=false; return; }
      blockClick=false;
      if (panel?.hidden) openPanel(); else closePanel(true);
    });
    link.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') blockClick=false; });
    for (const event of ['contextmenu','dragstart']) link.addEventListener(event, e => {e.preventDefault();e.stopPropagation();});
  }
  function unmount() {
    stopHold(); gesture=null; blockClick=false;
    closePanel(false);closeUpdate();
    host?.remove(); host=null; link=null; panel=null; ui=null;launcherShadow=null;
  }
  function sync() {
    const path = location.pathname;
    if (!isChat()) { if (host) unmount(); lastPath=path; return; }
    if (path!==lastPath){ if(panel&&!panel.hidden)closePanel(false);closeUpdate(); }
    if (!host?.isConnected) { if (host) unmount(); mount(); }
    lastPath=path;
    maybeShowUpdate();
  }
  // Only read the pathname and own host once per second; no chat content or network access.
  function tick() {
    if (!document.hidden && (location.pathname!==lastPath || (isChat()&&!host?.isConnected))) sync();
  }
  window.addEventListener('resize', restore, {passive:true});
  window.addEventListener('orientationchange', restore, {passive:true});
  window.addEventListener('popstate', sync);
  window.addEventListener('pageshow', sync);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',sync,{once:true});
  else sync();
  setInterval(tick, 1000);
})();
