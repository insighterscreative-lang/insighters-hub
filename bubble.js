// Burbuja flotante de notificaciones, siempre encima de todo.
const { BrowserWindow, screen, app } = require('electron');
const path = require('path');
const fs = require('fs');

const B = 60, M = 8, GAP = 10;
const BOX = B + M * 2;
const SIZES = {
  collapsed: () => ({ w: BOX, h: BOX }),
  toast: () => ({ w: BOX + GAP + 300, h: BOX }),
  list: () => ({ w: 340 + M * 2, h: 480 + M * 2 + B + GAP })
};
const MAX_ITEMS = 100;

let win = null;
let mode = 'collapsed';
let pos = null;
let dragStart = null;
let apps = {};
let items = [];
let settings = { bubble: true, autostart: true };
let hooks = { openHub: () => {}, quit: () => {} };
let topTimer = null;

// Windows a veces le quita el lugar de siempre encima; se recupera sin robar el foco.
function keepOnTop() {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  win.setAlwaysOnTop(true, 'screen-saver');
  win.moveTop();
}

const file = name => path.join(app.getPath('userData'), name);
function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch (_) { return fallback; }
}
function writeJson(name, data) {
  try { fs.writeFileSync(file(name), JSON.stringify(data)); } catch (_) {}
}
let saveTimer = null;
function saveItems() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeJson('notifications.json', items), 400);
}
function saveSettings() { writeJson('hub-settings.json', settings); }

function workArea() {
  const p = pos || { x: 0, y: 0 };
  return screen.getDisplayNearestPoint({ x: Math.round(p.x + BOX / 2), y: Math.round(p.y + BOX / 2) }).workArea;
}
function clampPos(p) {
  const wa = screen.getDisplayNearestPoint({ x: Math.round(p.x + BOX / 2), y: Math.round(p.y + BOX / 2) }).workArea;
  return {
    x: Math.max(wa.x, Math.min(wa.x + wa.width - BOX, Math.round(p.x))),
    y: Math.max(wa.y, Math.min(wa.y + wa.height - BOX, Math.round(p.y)))
  };
}
function anchor() {
  const wa = workArea();
  return { right: pos.x + BOX / 2 > wa.x + wa.width / 2, bottom: pos.y + BOX / 2 > wa.y + wa.height / 2 };
}
function applyBounds() {
  if (!win || win.isDestroyed()) return;
  const { w, h } = SIZES[mode]();
  const a = anchor();
  win.setBounds({
    x: Math.round(a.right ? pos.x + BOX - w : pos.x),
    y: Math.round(a.bottom ? pos.y + BOX - h : pos.y),
    width: w,
    height: h
  });
}
function sendState() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('bubble-state', { items, apps, anchor: anchor() });
}
function unread() { return items.filter(i => !i.read).length; }

function create(opts) {
  hooks = Object.assign(hooks, opts || {});
  settings = Object.assign(settings, readJson('hub-settings.json', {}));
  items = readJson('notifications.json', []).slice(0, MAX_ITEMS * 10);
  if (settings.bubblePos) pos = clampPos(settings.bubblePos);
  if (!pos) {
    const wa = screen.getPrimaryDisplay().workArea;
    pos = { x: wa.x + wa.width - BOX - 16, y: wa.y + wa.height - BOX - 16 };
  }
  win = new BrowserWindow({
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: 'Notificaciones',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.setMenuBarVisibility(false);
  applyBounds();
  win.loadFile(path.join(__dirname, 'bubble.html'));
  win.on('blur', () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('bubble-blur');
    keepOnTop();
  });
  win.on('show', keepOnTop);
  clearInterval(topTimer);
  topTimer = setInterval(keepOnTop, 2000);
  win.webContents.on('did-finish-load', () => {
    sendState();
    if (settings.bubble !== false) win.showInactive();
  });
  screen.on('display-metrics-changed', () => { pos = clampPos(pos); applyBounds(); sendState(); });
  return win;
}

function setApps(meta) {
  apps = meta || {};
  sendState();
}

function add(n) {
  if (!n || !n.app || !n.title) return;
  const last = items[0];
  if (last && last.app === n.app && last.title === n.title && last.body === n.body && Date.now() - last.ts < 4000) return;
  const item = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), app: String(n.app), title: String(n.title).slice(0, 160), body: String(n.body || '').slice(0, 300), ts: Date.now(), read: false };
  items.unshift(item);
  // Tope por app: si llegan muchas de una, no borran las de otra.
  const perApp = {};
  items = items.filter(i => (perApp[i.app] = (perApp[i.app] || 0) + 1) <= MAX_ITEMS);
  saveItems();
  sendState();
  if (win && !win.isDestroyed() && settings.bubble !== false) {
    if (!win.isVisible()) win.showInactive();
    win.webContents.send('bubble-toast', item);
  }
}

function markRead(app) {
  let changed = false;
  for (const i of items) if (!i.read && (!app || i.app === app)) { i.read = true; changed = true; }
  if (changed) { saveItems(); sendState(); }
}

function setMode(next) {
  if (!SIZES[next]) return;
  mode = next;
  applyBounds();
  keepOnTop();
  if (next === 'list' && win && !win.isDestroyed()) win.focus();
}

function drag(stage, dx, dy) {
  if (stage === 'start') { dragStart = { ...pos }; mode = 'collapsed'; applyBounds(); return; }
  if (!dragStart) return;
  if (stage === 'move') {
    pos = clampPos({ x: dragStart.x + (Number(dx) || 0), y: dragStart.y + (Number(dy) || 0) });
    if (win && !win.isDestroyed()) win.setPosition(pos.x, pos.y);
    return;
  }
  if (stage === 'end') {
    dragStart = null;
    settings.bubblePos = pos;
    saveSettings();
    applyBounds();
    sendState();
  }
}

function action(type) {
  const [kind, app] = String(type || '').split(':');
  if (kind === 'read') markRead(app || undefined);
  else if (kind === 'clear') { items = app ? items.filter(i => i.app !== app) : []; saveItems(); sendState(); }
  else if (type === 'hide') setVisible(false);
  else if (type === 'quit') hooks.quit();
}

function open(appId, itemId) {
  if (itemId) {
    const it = items.find(i => i.id === itemId);
    if (it && !it.read) { it.read = true; saveItems(); sendState(); }
  }
  hooks.openHub(appId);
}

function setVisible(v) {
  settings.bubble = !!v;
  saveSettings();
  if (!win || win.isDestroyed()) return;
  if (v) { mode = 'collapsed'; applyBounds(); win.showInactive(); }
  else win.hide();
}

function getSettings() {
  return { bubble: settings.bubble !== false, autostart: settings.autostart !== false, unread: unread() };
}

function setAutostart(v) {
  settings.autostart = !!v;
  saveSettings();
}

function destroy() {
  clearInterval(topTimer);
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

module.exports = { create, setApps, add, markRead, setMode, drag, action, open, setVisible, getSettings, setAutostart, destroy };
