// Se inyecta en cada app del Hub para captar sus notificaciones y el contador del título.
const base = "(()=>{if(window.__hubN)return;window.__hubN=1;\nconst post=d=>{try{window.top.postMessage(d,'*')}catch(e){}};\nconst send=(t,o)=>post({__hubNotify:true,title:String(t||''),body:String((o&&o.body)||'')});\nfunction N(t,o){send(t,o);this.title=t;this.body=o&&o.body;this.onclick=null;this.onclose=null;this.onshow=null;this.onerror=null;}\nN.prototype.close=function(){};N.prototype.addEventListener=function(){};N.prototype.removeEventListener=function(){};\nN.permission='granted';N.requestPermission=function(cb){if(typeof cb==='function')cb('granted');return Promise.resolve('granted')};\ntry{Object.defineProperty(window,'Notification',{value:N,configurable:true,writable:true})}catch(e){try{window.Notification=N}catch(_){}}\ntry{if(window.ServiceWorkerRegistration)ServiceWorkerRegistration.prototype.showNotification=function(t,o){send(t,o);return Promise.resolve()}}catch(e){}\nif(window===window.top)return;\nif(window.name==='__hubNotifier'){\ntry{HTMLMediaElement.prototype.play=function(){return Promise.resolve()};}catch(e){}\ntry{const A=window.AudioContext||window.webkitAudioContext;if(A){A.prototype.resume=function(){return Promise.resolve()};}}catch(e){}\ntry{Object.defineProperty(HTMLMediaElement.prototype,'muted',{get(){return true},set(){},configurable:true});}catch(e){}\nlet tries=0;const go=()=>{tries++;const els=[...document.querySelectorAll('a,button,li,[role=button],[onclick],div,span')];\nconst el=els.find(x=>x.childElementCount<=3&&(x.textContent||'').trim()==='Conversaciones');\nif(el){(el.closest('a,button,li,[role=button],[onclick]')||el).click();post({__hubNotifierReady:true});return;}\nif(tries<90)setTimeout(go,2000);};setTimeout(go,1500);\n}\nlet last=null;const rep=()=>{if(document.title!==last){last=document.title;post({__hubTitle:true,title:last})}};\nrep();try{new MutationObserver(rep).observe(document.head||document.documentElement,{childList:true,subtree:true,characterData:true})}catch(e){}\nsetInterval(rep,3000);})()";

// Gestor de ads: sus alertas solo viven en la campanita. Se leen de su lista (ALERTS),
// cada una avisa una sola vez, y cada 15 minutos se toca su botón Actualizar si nadie lo está usando.
function adsWatch() {
  if (location.hostname !== 'insightadds.netlify.app' || window.__hubAds) return;
  if (window === window.top || window.parent !== window.top) return;
  window.__hubAds = 1;
  const post = d => { try { window.top.postMessage(d, '*'); } catch (e) {} };
  const KEY = 'hub_ads_seen';
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) {}
  let lastInput = Date.now();
  ['pointerdown', 'keydown', 'wheel'].forEach(ev => addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true, capture: true }));
  const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  function scan() {
    let L;
    try { L = ALERTS; } catch (e) { return; }
    if (!Array.isArray(L)) return;
    const now = Date.now(), keep = {};
    let changed = false;
    for (const a of L) {
      if (!a || !a.k) continue;
      keep[a.k] = 1;
      if (seen[a.k]) continue;
      seen[a.k] = now; changed = true;
      const acc = a.acc && a.acc.name ? String(a.acc.name) : '';
      post({ __hubNotify: true, title: String(a.name || acc || 'Alerta de anuncios'), body: cap(String(a.text || '')) + (a.name && acc ? ' · ' + acc : '') });
    }
    for (const k in seen) if (!keep[k] && now - seen[k] > 3 * 864e5) { delete seen[k]; changed = true; }
    if (changed) try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch (e) {}
  }
  setTimeout(scan, 5000);
  setInterval(scan, 15000);
  setInterval(() => {
    if (document.hasFocus() || Date.now() - lastInput < 120000) return;
    const b = document.getElementById('btnRefresh');
    if (b && b.offsetParent !== null && !b.classList.contains('spin')) b.click();
  }, 15 * 60000);
}

module.exports = base + ';\n(' + adsWatch.toString() + ')();';
