const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, dialog, screen, webFrameMain } = require('electron');
const path = require('path');
const fs = require('fs');
const chromeWindow = require('./chrome-window');
const bubble = require('./bubble');
const FRAME_INJECT = require('./frame-inject');

let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch (_) {}

let mainWindow;
const panels = new Map();
let activePanelId = null;

const DEFAULT_PANEL_WIDTH = 460;
const MIN_PANEL_WIDTH = 360;
// El panel puede crecer hasta dejar este espacio libre para las apps del Hub.
const HUB_MIN_SPACE = 320;
function maxPanelWidth() {
  const { width: cw } = contentSize();
  return Math.max(MIN_PANEL_WIDTH, Math.round(cw - Math.max(0, panelOffset) - HUB_MIN_SPACE));
}
const PANEL_HEADER_HEIGHT = 44;
const PANEL_MIN_HEIGHT = 120;
let panelOffset = 0;
let resizingExternalPanel = false;
let resizeEndedAt = 0;
let panelOpenedAt = 0;
// Registro corto de aperturas y cierres de paneles, para diagnosticar desde la carpeta del Hub.
function hubLog(...parts) {
  try {
    const f = path.join(app.getPath('userData'), 'hub-debug.log');
    try { if (fs.statSync(f).size > 200000) fs.writeFileSync(f, ''); } catch (_) {}
    fs.appendFileSync(f, new Date().toISOString() + ' ' + parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ') + '\n');
  } catch (_) {}
}
let panelResizer = null;
let updateReady = false;
let updateState = { status: 'idle', percent: 0, version: '' };
let isQuitting = false;
const startHidden = process.argv.includes('--hidden');
let extHeader = null;
let extHeaderOwner = 0;
let headerState = { tabs: [], activeId: null, pinned: false };

const EXTERNAL_PARTITION = 'persist:insighters-external';
const DEFAULT_CHROME_CAPTION = 32;

function chromeCaptionDip() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'hub-chrome.json'), 'utf8'));
    const v = Number(cfg.captionDip);
    if (Number.isFinite(v) && v >= 0 && v <= 80) return v;
  } catch (_) {}
  return DEFAULT_CHROME_CAPTION;
}

function ownerHandle() {
  const b = mainWindow.getNativeWindowHandle();
  return b.length >= 8 ? Number(b.readBigUInt64LE(0)) : b.readUInt32LE(0);
}

function errorLogPath() {
  return path.join(app.getPath('userData'), 'insighters-error.log');
}

function realChromeUserAgent() {
  return app.userAgentFallback.replace(/\s(?:Electron|insighters-hub-desktop|Insighters Hub)\/\S+/gi, '');
}

function contentSize() {
  if (!mainWindow || mainWindow.isDestroyed()) return { width: 0, height: 0 };
  const [width, height] = mainWindow.getContentSize();
  return { width, height };
}

function sendToHub(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function sendPanelState() {
  const selected = activePanelId ? panels.get(activePanelId) : null;
  const tabs = [...panels.values()].map(p => ({
    id: p.id, title: p.title, width: p.width, active: p.id === activePanelId
  }));
  sendToHub('external-panel-state', {
    open: !!selected && !!selected.visible,
    activeId: selected && selected.visible ? activePanelId : null,
    selectedId: activePanelId,
    width: selected ? selected.width : DEFAULT_PANEL_WIDTH,
    tabs
  });
}

function panelDipRect(panel) {
  const { width: cw, height: ch } = contentSize();
  const x = Math.max(0, Math.min(panelOffset, Math.max(0, cw - MIN_PANEL_WIDTH)));
  const available = Math.max(MIN_PANEL_WIDTH, cw - x);
  const width = Math.max(MIN_PANEL_WIDTH, Math.min(panel.width || DEFAULT_PANEL_WIDTH, maxPanelWidth(), available));
  const height = Math.max(PANEL_MIN_HEIGHT, ch - PANEL_HEADER_HEIGHT);
  return { x: Math.round(x), y: PANEL_HEADER_HEIGHT, width: Math.round(width), height: Math.round(height) };
}

function chromeTarget(panel) {
  const r = panelDipRect(panel);
  const cb = mainWindow.getContentBounds();
  const dip = { x: cb.x + r.x, y: cb.y + r.y, width: r.width, height: r.height };
  const rect = process.platform === 'win32' ? screen.dipToScreenRect(mainWindow, dip) : dip;
  const scale = (screen.getDisplayMatching(dip) || {}).scaleFactor || 1;
  return { rect, caption: Math.round(chromeCaptionDip() * scale) };
}

function showChrome(panel, focus) {
  if (!panel.state || !panel.state.hwnd) return;
  const t = chromeTarget(panel);
  chromeWindow.show(panel.state, t.rect, t.caption, focus);
  syncExtHeader();
}

function windowHandle(win) {
  const b = win.getNativeWindowHandle();
  return b.length >= 8 ? Number(b.readBigUInt64LE(0)) : b.readUInt32LE(0);
}

// La franja se vuelve invisible al instante en vez de ocultarse con animación.
function hideExtHeader() {
  if (!extHeader || extHeader.isDestroyed() || !extHeader.isVisible()) return;
  extHeader.setOpacity(0);
  extHeader.setIgnoreMouseEvents(true);
  extHeader.setBounds({ x: -32000, y: -32000, width: 200, height: PANEL_HEADER_HEIGHT });
}

// Franja con las pestañas y botones del panel, encima de la barra de título de Chrome.
function syncExtHeader() {
  if (!extHeader || extHeader.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return;
  const panel = activePanelId ? panels.get(activePanelId) : null;
  if (!panel || panel.kind !== 'chrome' || !panel.visible || !panel.state || !panel.state.hwnd || mainWindow.isMinimized()) {
    hideExtHeader();
    return;
  }
  const r = panelDipRect(panel);
  const cb = mainWindow.getContentBounds();
  extHeader.setBounds({ x: cb.x + r.x, y: cb.y, width: r.width, height: PANEL_HEADER_HEIGHT });
  if (extHeaderOwner !== panel.state.hwnd) {
    chromeWindow.setOwner(windowHandle(extHeader), panel.state.hwnd);
    extHeaderOwner = panel.state.hwnd;
  }
  if (!extHeader.isVisible()) extHeader.showInactive();
  if (extHeader.getOpacity() < 1) extHeader.setOpacity(1);
  extHeader.setIgnoreMouseEvents(false);
  keepHeaderOnTop(panel);
}

function keepHeaderOnTop(panel) {
  if (!extHeader || extHeader.isDestroyed() || !extHeader.isVisible() || !panel || !panel.state || !panel.state.hwnd) return;
  const header = windowHandle(extHeader);
  chromeWindow.placeBelow(panel.state.hwnd, header);
  extHeader.moveTop();
  clearTimeout(panel.raiseTimer);
  panel.raiseTimer = setTimeout(() => {
    if (!extHeader || extHeader.isDestroyed() || !extHeader.isVisible()) return;
    chromeWindow.placeBelow(panel.state.hwnd, header);
    extHeader.moveTop();
  }, 120);
}

function createExtHeader() {
  extHeader = new BrowserWindow({
    show: false,
    frame: false,
    thickFrame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    roundedCorners: false,
    backgroundColor: '#14171f',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  extHeader.setMenuBarVisibility(false);
  chromeWindow.disableTransitions(windowHandle(extHeader));
  extHeader.loadFile(path.join(__dirname, 'header.html'));
  extHeader.webContents.on('did-finish-load', () => extHeader.webContents.send('header-state', headerState));
}

function hidePanelSurface(panel) {
  if (panel.kind === 'chrome') { hideExtHeader(); if (panel.state) chromeWindow.hide(panel.state); return; }
  try { mainWindow.contentView.removeChildView(panel.view); } catch (_) {}
}

function setPanelBounds(panel) {
  if (!mainWindow || mainWindow.isDestroyed() || !panel) return;
  const { width: cw, height: ch } = contentSize();
  if (cw < 1 || ch < 1 || panel.visible === false) return;
  if (panel.kind === 'chrome') {
    if (panel.state && panel.state.hwnd) {
      const t = chromeTarget(panel);
      chromeWindow.place(panel.state, t.rect, t.caption, false);
      syncExtHeader();
    }
  } else {
    if (!panel.view || panel.view.webContents.isDestroyed()) return;
    const r = panelDipRect(panel);
    panel.view.setBounds(r);
    autoZoom(panel.view, r.width);
  }
  if (panel === panels.get(activePanelId)) syncPanelResizer();
}

function hideResizer() {
  try { if (panelResizer) panelResizer.setBounds({ x: 0, y: 0, width: 1, height: 1 }); } catch (_) {}
}

function syncPanelResizer() {
  if (!mainWindow || mainWindow.isDestroyed() || !panelResizer || panelResizer.webContents.isDestroyed()) return;
  const panel = activePanelId ? panels.get(activePanelId) : null;
  if (!panel || !panel.visible) { hideResizer(); return; }
  const { width: cw, height: ch } = contentSize();
  const hitWidth = 10;
  const x = Math.max(0, Math.min(cw - hitWidth, panelOffset + panel.width - Math.round(hitWidth / 2)));
  try { panelResizer.setBounds({ x: Math.round(x), y: 0, width: hitWidth, height: Math.max(1, ch) }); } catch (_) {}
}

function applyPanelWidth(value) {
  const width = Math.max(MIN_PANEL_WIDTH, Math.min(maxPanelWidth(), Math.round(Number(value) || DEFAULT_PANEL_WIDTH)));
  for (const panel of panels.values()) panel.width = width;
  for (const panel of panels.values()) if (panel.visible) setPanelBounds(panel);
  if (!resizingExternalPanel) syncPanelResizer();
  return width;
}

function activatePanel(id) {
  if (!panels.has(id) || !mainWindow || mainWindow.isDestroyed()) return false;
  activePanelId = id;
  const panel = panels.get(id);
  for (const p of panels.values()) {
    if (p !== panel || p.kind !== 'chrome') hidePanelSurface(p);
    p.visible = false;
  }
  panel.visible = true;
  try {
    if (panel.kind !== 'chrome') mainWindow.contentView.addChildView(panel.view);
    if (panelResizer && !panelResizer.webContents.isDestroyed()) mainWindow.contentView.addChildView(panelResizer);
  } catch (_) {}
  if (panel.kind === 'chrome') showChrome(panel, true);
  setPanelBounds(panel);
  sendPanelState();
  if (panel.kind !== 'chrome' && !panel.view.webContents.isDestroyed()) panel.view.webContents.focus();
  return true;
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function createChromePanel({ id, url, title }) {
  const existing = panels.get(id);
  if (existing && existing.kind === 'chrome') { activatePanel(id); return existing; }
  const panel = { id, url, title: title || id, kind: 'chrome', state: { hwnd: 0 }, pending: true, openedAt: Date.now(), width: DEFAULT_PANEL_WIDTH, visible: false };
  const current = activePanelId ? panels.get(activePanelId) : null;
  if (current) panel.width = current.width;
  panels.set(id, panel);
  panelOpenedAt = Date.now();
  hubLog('chrome-open', id, url);
  activatePanel(id);
  const t = chromeTarget(panel);
  chromeWindow.open(url, new RegExp(escapeRegExp(title || id), 'i'), t.rect).then(hwnd => {
    if (panels.get(id) !== panel) { if (hwnd) chromeWindow.close({ hwnd }); return; }
    panel.pending = false;
    panelOpenedAt = Date.now();
    hubLog('chrome-found', id, hwnd ? 'ok' : 'not-found', Date.now() - panel.openedAt + 'ms');
    if (!hwnd) {
      closePanel(id);
      sendToHub('external-panel-failed', { id, url });
      return;
    }
    panel.state.hwnd = hwnd;
    chromeWindow.adopt(hwnd, ownerHandle());
    if (panel.visible) showChrome(panel, true);
    else chromeWindow.hide(panel.state);
  }).catch((err) => {
    hubLog('chrome-error', id, String(err && err.message || err));
    if (panels.get(id) !== panel) return;
    closePanel(id);
    sendToHub('external-panel-failed', { id, url });
  });
  return panel;
}

function watchChromePanels() {
  for (const panel of [...panels.values()]) {
    if (panel.kind !== 'chrome' || panel.pending) continue;
    if (!chromeWindow.isAlive(panel.state.hwnd)) { hubLog('chrome-gone', panel.id); closePanel(panel.id); continue; }
    if (panel.visible) chromeWindow.ensureRegion(panel.state);
    if (panel.visible && panel.id === activePanelId && extHeader && !extHeader.isDestroyed() && extHeader.isVisible()) {
      chromeWindow.placeBelow(panel.state.hwnd, windowHandle(extHeader));
    }
  }
}

function siteOf(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const parts = host.split('.');
    return parts.length <= 2 ? host : parts.slice(-2).join('.');
  } catch (_) { return ''; }
}

function sameSite(a, b) {
  const sa = siteOf(a);
  return !!sa && sa === siteOf(b);
}

const AUTH_HOSTS = /(^|\.)(accounts\.google\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com|facebook\.com|auth0\.com|okta\.com)$/i;
function isAuthUrl(url) {
  try {
    const u = new URL(url);
    return AUTH_HOSTS.test(u.hostname) || /(^|\.)auth\./i.test(u.hostname) || /\/(oauth|login|signin|sign-in|authorize)/i.test(u.pathname);
  } catch (_) { return false; }
}

function panelUrlOf(view) {
  for (const p of panels.values()) if (p.view === view) return p.url;
  return '';
}

// Zoom automático: con el panel angosto la página se ve un poco más pequeña para que entre completa.
function zoomForWidth(w) { return w < 550 ? 0.8 : w < 700 ? 0.9 : 1; }
function autoZoom(view, width) {
  try {
    if (!view || view.webContents.isDestroyed()) return;
    if (width) view.__hubW = width;
    const z = zoomForWidth(view.__hubW || 9999);
    if (Math.abs(view.webContents.getZoomFactor() - z) > 0.001) view.webContents.setZoomFactor(z);
  } catch (_) {}
}

function createPanel({ id, url, title }) {
  const existing = panels.get(id);
  if (existing && existing.view && !existing.view.webContents.isDestroyed()) {
    if (existing.url !== url) {
      existing.url = url;
      existing.title = title || id;
      existing.view.webContents.loadURL(url).catch(() => {});
    }
    activatePanel(id);
    return existing;
  }

  const view = new WebContentsView({
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, partition: EXTERNAL_PARTITION }
  });
  view.webContents.setUserAgent(realChromeUserAgent());
  ['did-finish-load', 'did-navigate', 'did-navigate-in-page'].forEach(ev => view.webContents.on(ev, () => autoZoom(view)));
  // Enlaces del mismo sitio se abren dentro del panel; los inicios de sesión en ventana aparte; el resto en el navegador.
  view.webContents.setWindowOpenHandler(({ url, disposition }) => {
    const popup = {
      action: 'allow',
      overrideBrowserWindowOptions: {
        autoHideMenuBar: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, partition: EXTERNAL_PARTITION }
      }
    };
    if (!/^https?:\/\//i.test(url || '')) return popup;
    if (isAuthUrl(url) || disposition === 'new-window') return popup;
    if (sameSite(url, view.webContents.getURL() || panelUrlOf(view))) {
      view.webContents.loadURL(url).catch(() => {});
      return { action: 'deny' };
    }
    shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  // Si el sitio abre una ventana en blanco y luego la lleva a una página propia, esa página pasa al panel.
  view.webContents.on('did-create-window', (child) => {
    child.webContents.on('did-start-navigation', (e, legacyUrl, _inPlace, legacyMain) => {
      const target = (e && e.url) || legacyUrl || '';
      const isMain = e && typeof e.isMainFrame === 'boolean' ? e.isMainFrame : legacyMain !== false;
      if (!isMain || !/^https?:\/\//i.test(target) || isAuthUrl(target)) return;
      if (!sameSite(target, view.webContents.getURL() || panelUrlOf(view))) return;
      view.webContents.loadURL(target).catch(() => {});
      setImmediate(() => { if (!child.isDestroyed()) child.close(); });
    });
  });

  const panel = { id, url, title: title || id, view, width: DEFAULT_PANEL_WIDTH, visible: false };
  const current = activePanelId ? panels.get(activePanelId) : null;
  if (current) panel.width = current.width;
  panels.set(id, panel);

  view.webContents.on('did-finish-load', () => {
    setImmediate(() => {
      if (panels.get(id) !== panel || panel.view.webContents.isDestroyed()) return;
      if (activePanelId === id) setPanelBounds(panel);
      sendPanelState();
    });
  });
  view.webContents.on('destroyed', () => {
    if (panels.get(id) !== panel) return;
    panels.delete(id);
    if (activePanelId === id) {
      activePanelId = panels.size ? [...panels.keys()][0] : null;
      if (activePanelId) activatePanel(activePanelId);
    }
    sendPanelState();
  });

  view.webContents.loadURL(url).catch(() => {});
  activatePanel(id);
  return panel;
}

function hidePanel(id) {
  hubLog('hide', id);
  const panel = panels.get(id);
  if (!panel || !mainWindow || mainWindow.isDestroyed()) return false;
  panel.visible = false;
  hidePanelSurface(panel);
  hideResizer();
  return true;
}

function closePanel(id) {
  hubLog('close', id);
  const panel = panels.get(id);
  if (!panel) return;
  panel.visible = false;
  panels.delete(id);
  if (panel.kind === 'chrome') {
    hideExtHeader();
    if (panel.state) chromeWindow.close(panel.state);
  } else {
    try { mainWindow.contentView.removeChildView(panel.view); } catch (_) {}
  }
  if (panel.view && !panel.view.webContents.isDestroyed()) {
    try { panel.view.webContents.close(); } catch (_) {}
  }
  if (activePanelId === id) {
    activePanelId = panels.size ? [...panels.keys()][0] : null;
    if (activePanelId) activatePanel(activePanelId);
    else hideResizer();
  }
  sendPanelState();
}

function loadHub() {
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

const RESIZER_HTML = 'data:text/html,' + encodeURIComponent(`<html><head><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;cursor:col-resize}body:after{content:"";position:absolute;left:4px;top:0;bottom:0;width:1px;background:transparent;transition:background .12s}body:hover:after{background:rgba(155,125,220,.55)}</style></head><body><script>
const api=window.electronAPI;let down=false,lastX=0,pending=0,raf=0;
const flush=()=>{raf=0;if(pending){const d=pending;pending=0;api.resizeExternalPanelBy(d)}};
document.body.addEventListener('pointerdown',e=>{down=true;lastX=e.screenX;pending=0;document.body.setPointerCapture&&document.body.setPointerCapture(e.pointerId);api.startExternalPanelResize();e.preventDefault()});
document.body.addEventListener('pointermove',e=>{if(!down)return;const dx=e.screenX-lastX;lastX=e.screenX;if(!dx)return;pending+=dx;if(!raf)raf=requestAnimationFrame(flush)});
const end=e=>{if(!down)return;down=false;if(raf){cancelAnimationFrame(raf);flush()}try{document.body.releasePointerCapture(e.pointerId)}catch(_){}api.endExternalPanelResize()};
document.body.addEventListener('pointerup',end);document.body.addEventListener('pointercancel',end);
</script></body></html>`);

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0a0c0f',
    title: 'Insighters Hub',
    icon: path.join(__dirname, 'assets', 'insighters.ico'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => { if (!startHidden) mainWindow.show(); });

  // Cerrar la ventana la esconde; la burbuja sigue. Para salir del todo se usa la burbuja.
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    e.preventDefault();
    mainWindow.hide();
  });
  mainWindow.on('hide', () => {
    const panel = activePanelId ? panels.get(activePanelId) : null;
    if (panel && panel.kind === 'chrome') hidePanelSurface(panel);
  });
  mainWindow.on('show', () => {
    const panel = activePanelId ? panels.get(activePanelId) : null;
    if (panel && panel.kind === 'chrome' && panel.visible) showChrome(panel, false);
  });

  mainWindow.webContents.on('did-frame-finish-load', (_e, isMainFrame, processId, routingId) => {
    if (isMainFrame) return;
    try {
      const frame = webFrameMain.fromId(processId, routingId);
      if (frame) frame.executeJavaScript(FRAME_INJECT).catch(() => {});
    } catch (_) {}
  });

  panelResizer = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  panelResizer.setBackgroundColor('#00000000');
  panelResizer.webContents.loadURL(RESIZER_HTML);
  mainWindow.contentView.addChildView(panelResizer);
  hideResizer();
  createExtHeader();
  loadHub();

  mainWindow.webContents.on('focus', () => {
    const panel = activePanelId ? panels.get(activePanelId) : null;
    // Agarrar el borde del panel no cuenta como clic afuera.
    if (resizingExternalPanel || Date.now() - resizeEndedAt < 800) return;
    // Al abrir o pegar una ventana de Chrome, Windows mueve el foco solo: eso no es un clic afuera.
    if (Date.now() - panelOpenedAt < 2500 || [...panels.values()].some(p => p.pending)) return;
    if (panel && panel.visible) sendToHub('hub-focused', true);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (updateReady) sendToHub('update-ready', true);
    sendToHub('update-state', updateState);
  });

  const syncPanels = () => { for (const panel of panels.values()) setPanelBounds(panel); };
  mainWindow.on('resize', syncPanels);
  mainWindow.on('move', syncPanels);
  mainWindow.on('maximize', syncPanels);
  mainWindow.on('unmaximize', syncPanels);
  mainWindow.on('restore', syncPanels);
  mainWindow.on('minimize', hideExtHeader);
  const chromeWatch = setInterval(watchChromePanels, 250);

  mainWindow.on('closed', () => {
    if (panelResizer && !panelResizer.webContents.isDestroyed()) { try { panelResizer.webContents.close(); } catch (_) {} }
    panelResizer = null;
    clearInterval(chromeWatch);
    if (extHeader && !extHeader.isDestroyed()) extHeader.destroy();
    extHeader = null;
    extHeaderOwner = 0;
    for (const panel of panels.values()) {
      if (panel.kind === 'chrome') { if (panel.state) chromeWindow.close(panel.state); continue; }
      try { panel.view.webContents.close(); } catch (_) {}
    }
    panels.clear();
    activePanelId = null;
    mainWindow = null;
  });
}

ipcMain.handle('set-external-panel-offset', (_event, offset) => {
  panelOffset = Number.isFinite(offset) ? Math.max(0, Math.round(offset)) : 0;
  for (const panel of panels.values()) setPanelBounds(panel);
  syncPanelResizer();
  return { ok: true, offset: panelOffset };
});

ipcMain.handle('set-external-panel-width', (_event, width) => ({ ok: true, width: applyPanelWidth(width) }));

ipcMain.handle('start-external-panel-resize', () => {
  if (!activePanelId || !panels.has(activePanelId)) return { ok: false };
  resizingExternalPanel = true;
  sendToHub('external-panel-resizing', true);
  return { ok: true, width: panels.get(activePanelId).width };
});

ipcMain.handle('resize-external-panel-by', (_event, delta) => {
  if (!resizingExternalPanel || !activePanelId || !panels.has(activePanelId)) return { ok: false };
  const current = panels.get(activePanelId).width;
  const width = applyPanelWidth(current + Number(delta || 0));
  if (width !== current) sendToHub('external-panel-width', width);
  return { ok: true, width };
});

ipcMain.handle('end-external-panel-resize', () => {
  resizingExternalPanel = false;
  resizeEndedAt = Date.now();
  sendToHub('external-panel-resizing', false);
  syncPanelResizer();
  sendPanelState();
  return { ok: true };
});

ipcMain.handle('open-external-panel', (_event, payload) => {
  if (!mainWindow || !payload || !/^https:\/\//i.test(String(payload.url || ''))) return { ok: false };
  if (payload.mode === 'chrome') {
    if (!chromeWindow.isSupported()) return { ok: false, fallback: true };
    const panel = createChromePanel(payload);
    return { ok: true, id: payload.id, width: panel.width };
  }
  const panel = createPanel(payload);
  return { ok: true, id: payload.id, width: panel.width };
});

ipcMain.handle('close-external-panel', (_event, id) => { closePanel(id); return { ok: true }; });
ipcMain.handle('hide-external-panel', (_event, id) => ({ ok: hidePanel(id) }));
ipcMain.handle('focus-external-panel', (_event, id) => ({ ok: activatePanel(id) }));

ipcMain.on('ext-header-state', (_event, state) => {
  headerState = state || headerState;
  if (extHeader && !extHeader.isDestroyed()) extHeader.webContents.send('header-state', headerState);
});

ipcMain.on('ext-header-action', (_event, action) => sendToHub('header-action', action));

ipcMain.handle('reload-external-panel', (_event, id) => {
  const panel = panels.get(id);
  if (panel && panel.kind === 'chrome') {
    const payload = { id: panel.id, url: panel.url, title: panel.title };
    closePanel(id);
    createChromePanel(payload);
    return { ok: true };
  }
  if (!panel || panel.view.webContents.isDestroyed()) return { ok: false };
  panel.view.webContents.reload();
  return { ok: true };
});

ipcMain.handle('open-external-url', (_event, id) => {
  const panel = panels.get(id);
  if (!panel) return { ok: false };
  if (panel.kind === 'chrome') { shell.openExternal(panel.url).catch(() => {}); return { ok: true }; }
  if (panel.view.webContents.isDestroyed()) return { ok: false };
  const url = panel.view.webContents.getURL() || panel.url;
  if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
  return { ok: true };
});

ipcMain.handle('open-in-browser', (_event, url) => {
  const target = String(url || '');
  if (!/^https?:\/\//i.test(target)) return { ok: false };
  shell.openExternal(target).catch(() => {});
  return { ok: true };
});

ipcMain.handle('reload-hub', () => {
  if (!mainWindow) return { ok: false };
  loadHub();
  return { ok: true };
});

ipcMain.handle('app-version', () => app.getVersion());

// Posición real del mouse dentro de la ventana del Hub (sirve aunque esté encima de una app).
ipcMain.handle('cursor-point', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const p = screen.getCursorScreenPoint();
  const cb = mainWindow.getContentBounds();
  return { x: p.x - cb.x, y: p.y - cb.y };
});

function showHub(appId) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (appId) { sendToHub('open-app', appId); bubble.markRead(appId); }
}

function quitHub() {
  isQuitting = true;
  app.quit();
}

function applyAutostart() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: bubble.getSettings().autostart, path: process.execPath, args: ['--hidden'] });
}

ipcMain.on('hub-log', (_e, msg) => hubLog('app', String(msg || '').slice(0, 300)));
ipcMain.on('hub-apps', (_e, meta) => { lastApps = meta || {}; bubble.setApps(lastApps); });
ipcMain.on('hub-notify', (_e, n) => bubble.add(n));
let lastApps = {};
ipcMain.on('bubble-ready', () => bubble.setApps(lastApps));
ipcMain.on('bubble-mode', (_e, mode) => bubble.setMode(mode));
ipcMain.on('bubble-drag', (_e, stage, dx, dy) => bubble.drag(stage, dx, dy));
ipcMain.on('bubble-action', (_e, type) => bubble.action(type));
ipcMain.on('bubble-open', (_e, appId, itemId) => bubble.open(appId, itemId));
ipcMain.handle('hub-settings', () => bubble.getSettings());
ipcMain.handle('set-hub-setting', (_e, key, value) => {
  if (key === 'bubble') bubble.setVisible(!!value);
  if (key === 'autostart') { bubble.setAutostart(!!value); applyAutostart(); }
  return bubble.getSettings();
});

ipcMain.handle('install-update', () => {
  if (!autoUpdater || !updateReady) return { ok: false };
  isQuitting = true;
  setImmediate(() => autoUpdater.quitAndInstall());
  return { ok: true };
});

function setUpdateState(patch) {
  updateState = Object.assign({}, updateState, patch);
  sendToHub('update-state', updateState);
}

function checkUpdates() {
  if (!autoUpdater || !app.isPackaged) { setUpdateState({ status: 'latest' }); return; }
  if (updateReady || updateState.status === 'checking' || updateState.status === 'downloading') return;
  autoUpdater.checkForUpdates().catch(() => setUpdateState({ status: 'error' }));
}

function setupAutoUpdates() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => setUpdateState({ status: 'checking' }));
  autoUpdater.on('update-available', (info) => setUpdateState({ status: 'downloading', percent: 0, version: (info && info.version) || '' }));
  autoUpdater.on('update-not-available', () => setUpdateState({ status: 'latest' }));
  autoUpdater.on('download-progress', (p) => setUpdateState({ status: 'downloading', percent: Math.round((p && p.percent) || 0) }));
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = true;
    setUpdateState({ status: 'ready', percent: 100, version: (info && info.version) || updateState.version });
    sendToHub('update-ready', true);
  });
  autoUpdater.on('error', (error) => {
    setUpdateState({ status: 'error' });
    try { fs.appendFileSync(errorLogPath(), new Date().toISOString() + '\nUpdate: ' + String(error && error.message || error) + '\n\n'); } catch (_) {}
  });
  checkUpdates();
  setInterval(checkUpdates, 30 * 60 * 1000);
}

ipcMain.handle('check-update', () => { checkUpdates(); return updateState; });
ipcMain.handle('update-state', () => updateState);

process.on('uncaughtException', (error) => {
  try { fs.appendFileSync(errorLogPath(), new Date().toISOString() + '\n' + (error && error.stack || error) + '\n\n'); } catch (_) {}
  try { dialog.showErrorBox('Insighters Hub', 'Se produjo un error.\n\n' + (error && error.message || error)); } catch (_) {}
});

process.on('unhandledRejection', (reason) => {
  try { fs.appendFileSync(errorLogPath(), new Date().toISOString() + '\nUnhandled rejection: ' + String(reason) + '\n\n'); } catch (_) {}
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showHub());
  app.on('before-quit', () => { isQuitting = true; });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.insighters.hub');
    app.userAgentFallback = realChromeUserAgent();
    session.fromPartition(EXTERNAL_PARTITION).setUserAgent(app.userAgentFallback);
    createMainWindow();
    bubble.create({ openHub: showHub, quit: quitHub });
    applyAutostart();
    setupAutoUpdates();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (isQuitting && process.platform !== 'darwin') app.quit();
  });
  app.on('will-quit', () => bubble.destroy());
}
