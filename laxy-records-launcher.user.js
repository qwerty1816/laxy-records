// ==UserScript==
// @name         🎧 LAXY RECORDS
// @namespace    local.crack.laxy-records.launcher
// @version      1.0.0
// @description  랙시들을 위한 음악 사이트 바로가기 · 위치 이동 및 기기별 저장
// @match        https://crack.wrtn.ai/*
// @match        https://crack.wrtn.com/*
// @updateURL    https://raw.githubusercontent.com/qwerty1816/laxy-records/main/laxy-records-launcher.user.js
// @downloadURL  https://raw.githubusercontent.com/qwerty1816/laxy-records/main/laxy-records-launcher.user.js
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// @inject-into  page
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
  const SIZE = 28;
  const PAD = 4;
  const HOLD = 380;
  const SLOP = 5;
  // Restrict the launcher to the chat routes used by Scene Controller.
  const isChat = () => /^\/(?:stories\/[^/]+\/episodes|characters\/[^/]+\/chats|u\/[^/]+\/c)\/[a-f0-9]{24}\/?$/i.test(location.pathname);

  let host = null, link = null, gesture = null, blockClick = false;
  let timer = null, lastPath = '';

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
  function mount() {
    if (!document.body || !isChat() || host?.isConnected || document.getElementById(ID)) return;
    host = document.createElement('div');
    host.id = ID;
    // Scope our UI styles and events; never alter the native page or other extensions.
    host.style.cssText = 'all:initial;position:fixed;left:4px;top:4px;width:28px;height:28px;z-index:1000;display:block;pointer-events:auto;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host{box-sizing:border-box}*{box-sizing:border-box}
      a{position:relative;display:block;width:28px;height:28px;border-radius:50%;background:#4a303b;border:1px solid #b47d8d;box-shadow:0 1px 4px #0004;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;outline:none}
      a:focus-visible{outline:2px solid #e9a9bb;outline-offset:2px}
      a.moving{cursor:grabbing;box-shadow:0 0 0 2px #f2bdcc88}
      .band{position:absolute;left:5px;top:4px;width:16px;height:15px;border:2.4px solid #f3b9c7;border-bottom:0;border-radius:10px 10px 2px 2px;box-shadow:inset 0 1px 0 #fadce044;pointer-events:none}
      .cup{position:absolute;top:12px;width:6px;height:10px;border-radius:3px;background:linear-gradient(90deg,#d18b9e,#f6cbd5);border:1px solid #f3c4d1;pointer-events:none}
      .left{left:4px}.right{right:4px;transform:scaleX(-1)}
    `;
    link = document.createElement('a');
    link.href = SITE;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.draggable = false;
    link.setAttribute('aria-label', 'LAXY RECORDS 음악 사이트 열기 (길게 눌러 위치 이동)');
    link.title = 'LAXY RECORDS · 드래그로 위치 이동';
    for (const cls of ['band', 'cup left', 'cup right']) {
      const el = document.createElement('span');
      el.className = cls; el.setAttribute('aria-hidden', 'true'); link.append(el);
    }
    shadow.append(style, link);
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
      if (blockClick) { e.preventDefault(); blockClick=false; }
      // A genuine tap or keyboard click follows the native, no-referrer new-tab link.
    });
    link.addEventListener('keydown', e => { if (e.key === 'Enter') blockClick=false; });
    for (const event of ['contextmenu','dragstart']) link.addEventListener(event, e => {e.preventDefault();e.stopPropagation();});
  }
  function unmount() {
    stopHold(); gesture=null; blockClick=false;
    host?.remove(); host=null; link=null;
  }
  function sync() {
    const path = location.pathname;
    if (!isChat()) { if (host) unmount(); lastPath=path; return; }
    if (!host?.isConnected) { if (host) unmount(); mount(); }
    lastPath=path;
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
