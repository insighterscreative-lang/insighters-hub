// Se inyecta en cada app del Hub para captar sus notificaciones y el contador del título.
const base = "(()=>{if(window.__hubN)return;window.__hubN=1;\nconst post=d=>{try{window.top.postMessage(d,'*')}catch(e){}};\nconst send=(t,o)=>post({__hubNotify:true,title:String(t||''),body:String((o&&o.body)||'')});\nfunction N(t,o){send(t,o);this.title=t;this.body=o&&o.body;this.onclick=null;this.onclose=null;this.onshow=null;this.onerror=null;}\nN.prototype.close=function(){};N.prototype.addEventListener=function(){};N.prototype.removeEventListener=function(){};\nN.permission='granted';N.requestPermission=function(cb){if(typeof cb==='function')cb('granted');return Promise.resolve('granted')};\ntry{Object.defineProperty(window,'Notification',{value:N,configurable:true,writable:true})}catch(e){try{window.Notification=N}catch(_){}}\ntry{if(window.ServiceWorkerRegistration)ServiceWorkerRegistration.prototype.showNotification=function(t,o){send(t,o);return Promise.resolve()}}catch(e){}\nif(window===window.top)return;\nif(window.name==='__hubNotifier'){\ntry{HTMLMediaElement.prototype.play=function(){return Promise.resolve()};}catch(e){}\ntry{const A=window.AudioContext||window.webkitAudioContext;if(A){A.prototype.resume=function(){return Promise.resolve()};}}catch(e){}\ntry{Object.defineProperty(HTMLMediaElement.prototype,'muted',{get(){return true},set(){},configurable:true});}catch(e){}\nlet tries=0;const go=()=>{tries++;const els=[...document.querySelectorAll('a,button,li,[role=button],[onclick],div,span')];\nconst el=els.find(x=>x.childElementCount<=3&&(x.textContent||'').trim()==='Conversaciones');\nif(el){(el.closest('a,button,li,[role=button],[onclick]')||el).click();post({__hubNotifierReady:true});return;}\nif(tries<90)setTimeout(go,2000);};setTimeout(go,1500);\n}\nlet last=null;const rep=()=>{if(document.title!==last){last=document.title;post({__hubTitle:true,title:last})}};\nrep();try{new MutationObserver(rep).observe(document.head||document.documentElement,{childList:true,subtree:true,characterData:true})}catch(e){}\nsetInterval(rep,3000);})()";

// Gestor de ads: sus alertas solo viven en la campanita. Se leen de su lista (ALERTS),
// cada una avisa una sola vez, y cada 15 minutos se toca su botón Actualizar si nadie lo está usando.
function adsWatch() {
  if (location.hostname !== 'insightadds.netlify.app' || window.__hubAds) return;
  if (window === window.top || window.parent !== window.top) return;
  window.__hubAds = 1;
  const post = d => { try { window.top.postMessage(d, '*'); } catch (e) {} };
  const log = m => post({ __hubLog: true, msg: 'ads ' + m });
  const KEY = 'hub_ads_seen';
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) {}
  let lastInput = Date.now(), lastCount = null, lastRead = 0;
  ['pointerdown', 'keydown', 'wheel'].forEach(ev => addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true, capture: true }));
  const clean = t => String(t || '').replace(/\s+/g, ' ').trim();
  const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  // La lista de alertas solo existe dentro de la campanita: se abre invisible, se lee y se cierra.
  function readBell() {
    const b = document.getElementById('btnBell'), m = document.getElementById('tPop');
    if (!b || !m) return null;
    const parse = () => [...m.querySelectorAll('.al-it')].map(el => {
      const k = (el.querySelector('[data-k]') || {}).dataset ? el.querySelector('[data-k]').dataset.k : '';
      const span = el.querySelector('.al-go span');
      const name = clean(span && span.querySelector('b') ? span.querySelector('b').textContent : '');
      const sub = clean(span && span.querySelector('small') ? span.querySelector('small').textContent : '');
      let text = clean(span ? span.textContent : '');
      if (name && text.startsWith(name)) text = clean(text.slice(name.length));
      if (sub && text.endsWith(sub)) text = clean(text.slice(0, -sub.length));
      return { k, name, text, sub };
    }).filter(a => a.k);
    if (!m.hidden) return m.dataset.for === 'bell' ? parse() : null;
    const st = document.createElement('style');
    st.textContent = '#tPop{visibility:hidden !important}';
    document.head.appendChild(st);
    let out = null;
    try { b.click(); out = parse(); } catch (e) { log('error al leer: ' + e.message); }
    try { if (!m.hidden && m.dataset.for === 'bell') b.click(); } catch (e) {}
    setTimeout(() => st.remove(), 50);
    return out;
  }
  function scan() {
    const n = document.querySelector('#btnBell .bell-n');
    if (!n) return;
    const count = n.hidden ? 0 : n.textContent;
    if (!count) { lastCount = 0; return; }
    if (count === lastCount && Date.now() - lastRead < 300000) return;
    const L = readBell();
    if (!L) return;
    lastCount = count; lastRead = Date.now();
    const now = Date.now(), keep = {};
    let nuevas = 0;
    for (const a of L) {
      keep[a.k] = 1;
      if (seen[a.k]) continue;
      seen[a.k] = now; nuevas++;
      post({ __hubNotify: true, keep: true, title: a.name || 'Alerta de anuncios', body: cap(a.text) + (a.sub ? ' · ' + a.sub : '') });
    }
    for (const k in seen) if (!keep[k] && now - seen[k] > 3 * 864e5) delete seen[k];
    try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch (e) {}
    log('campanita alertas=' + L.length + ' nuevas=' + nuevas);
  }
  setTimeout(scan, 6000);
  setInterval(scan, 15000);
  setInterval(() => {
    if (document.hasFocus() || Date.now() - lastInput < 120000) return;
    const b = document.getElementById('btnRefresh');
    if (b && b.offsetParent !== null && !b.classList.contains('spin')) b.click();
  }, 15 * 60000);
}


// Utilidades comunes de los vigilantes: avisar al Hub y dejar una línea en su registro.
function hubTools(name) {
  const post = d => { try { window.top.postMessage(d, '*'); } catch (e) {} };
  const KEY = 'hub_watch_' + name;
  let st = {};
  try { st = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) {}
  return {
    st,
    save() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} },
    notify(title, body) { post({ __hubNotify: true, keep: true, title: String(title || ''), body: String(body || '') }); },
    log(msg) { post({ __hubLog: true, msg: name + ' ' + msg }); }
  };
}

// KOIN: movimientos nuevos registrados por otras personas o importados de Gmail.
function koinWatch() {
  if (location.hostname !== 'koin-finance.netlify.app' || window.__hubKoin) return;
  if (window === window.top || window.parent !== window.top) return;
  window.__hubKoin = 1;
  const T = hubTools('koin');
  const names = {};
  const money = (n, cur) => (String(cur || '').toUpperCase() === 'USD' ? '$ ' : 'S/ ') + (Number(n) || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  async function nameOf(c, id) {
    if (names[id] !== undefined) return names[id];
    try { const r = await c.from('profiles').select('name').eq('id', id).maybeSingle(); names[id] = (r.data && r.data.name) || ''; } catch (e) { names[id] = ''; }
    return names[id];
  }
  async function scan() {
    let c, me;
    try { c = supa; me = S && S.user && S.user.id; } catch (e) { return; }
    if (!c || !me) return;
    const r = await c.from('koin_transacciones').select('*').order('created_at', { ascending: false }).limit(40);
    if (r.error) { T.log('error ' + r.error.message); return; }
    const rows = r.data || [];
    const seen = new Set(T.st.ids || []);
    const first = !T.st.init;
    let n = 0;
    for (const x of rows.slice().reverse()) {
      if (!x || !x.id || seen.has(x.id)) continue;
      seen.add(x.id);
      if (first) continue;
      const fromGmail = !!x.gmail_msg_id;
      if (x.user_id === me && !fromGmail) continue;
      const who = fromGmail ? 'importado de Gmail' : 'registrado por ' + ((await nameOf(c, x.user_id)) || 'otra persona');
      T.notify((x.tipo === 'ingreso' ? 'Nuevo ingreso · ' : 'Nuevo gasto · ') + money(x.monto, x.moneda), [x.descripcion, who].filter(Boolean).join(' · '));
      n++;
    }
    T.st.ids = [...seen].slice(-400); T.st.init = 1; T.save();
    if (n || first || Date.now() - (T.lastLog || 0) > 1800000) { T.lastLog = Date.now(); T.log('scan filas=' + rows.length + ' avisos=' + n + (first ? ' (primera vez)' : '')); }
  }
  setTimeout(scan, 8000);
  setInterval(scan, 60000);
}

// Gestor de contenido: publicada, falló, el cliente aprobó o pidió cambios.
function socialWatch() {
  if (location.hostname !== 'socialmanagerinsighters.netlify.app' || window.__hubSocial) return;
  if (window === window.top || window.parent !== window.top) return;
  window.__hubSocial = 1;
  const T = hubTools('social');
  const nameOf = p => String(p.title || p.titulo || p.caption || p.copy || p.text || 'Publicación').replace(/\s+/g, ' ').slice(0, 70);
  async function scan() {
    let c;
    try { c = SBC; } catch (e) { return; }
    if (!c) return;
    const r = await c.from('sm_posts').select('*').order('scheduled_at', { ascending: false, nullsFirst: true }).limit(300);
    if (r.error) { T.log('error ' + r.error.message); return; }
    const prev = T.st.s || {}, next = {};
    const first = !T.st.init;
    let n = 0;
    for (const p of r.data || []) {
      if (!p || !p.id) continue;
      next[p.id] = p.status;
      const was = prev[p.id];
      if (first || was === undefined || was === p.status) continue;
      let t = '';
      if (p.status === 'publicada') t = 'Se publicó';
      else if (p.status === 'error') t = 'Falló la publicación';
      else if (p.status === 'cambios' && was === 'por_aprobar') t = 'El cliente pidió cambios';
      else if (was === 'por_aprobar' && p.status !== 'borrador') t = 'El cliente aprobó';
      if (!t) continue;
      T.notify(t, nameOf(p) + (p.status === 'error' && (p.error || p.error_msg) ? ' · ' + String(p.error || p.error_msg).slice(0, 80) : ''));
      n++;
    }
    T.st.s = next; T.st.init = 1; T.save();
    if (n || first || Date.now() - (T.lastLog || 0) > 1800000) { T.lastLog = Date.now(); T.log('scan posts=' + Object.keys(next).length + ' avisos=' + n + (first ? ' (primera vez)' : '')); }
  }
  setTimeout(scan, 8000);
  setInterval(scan, 60000);
}

// Insighters OS: el equipo de IA terminó una orden (lista para revisar) o falló.
function osWatch() {
  if (location.hostname !== 'insighters-so.netlify.app' || window.__hubOs) return;
  if (window === window.top || window.parent !== window.top) return;
  window.__hubOs = 1;
  const T = hubTools('os');
  const known = {};
  let warned = false, started = false;
  setInterval(() => {
    let L;
    try { L = RESULTADOS; } catch (e) { if (!warned) { warned = true; T.log('sin acceso a las ordenes: ' + e.message); } return; }
    if (!started) { started = true; T.log('vigilando ordenes=' + (Array.isArray(L) ? L.length : 'no')); }
    if (!Array.isArray(L)) return;
    for (const it of L) {
      if (!it || !it.id) continue;
      const was = known[it.id];
      known[it.id] = it.estado;
      if (was === undefined && it.estado === 'proc') T.log('orden nueva en proceso');
      if (was === undefined || was === it.estado || was !== 'proc') continue;
      T.log('orden paso a ' + it.estado);
      const what = String(it.tema || it.scopeNom || 'Orden').slice(0, 80);
      if (it.estado === 'ok') T.notify('El equipo terminó una orden', what + ' · lista para revisar');
      else if (it.estado === 'error') T.notify('Una orden del equipo falló', what);
    }
  }, 3000);
}

module.exports = base + ';\n' + hubTools.toString() + '\n' + [adsWatch, koinWatch, socialWatch, osWatch].map(f => '(' + f.toString() + ')();').join('\n');
