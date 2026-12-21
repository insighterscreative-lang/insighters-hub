// Controla ventanas de Google Chrome en modo app pegadas al Hub (solo Windows).
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const SIGNATURES = {
  EnumWindows: ['user32', 'bool __stdcall EnumWindows(EnumProc *cb, intptr_t lp)'],
  GetClassNameW: ['user32', 'int __stdcall GetClassNameW(intptr_t hwnd, void *buf, int max)'],
  GetWindowTextW: ['user32', 'int __stdcall GetWindowTextW(intptr_t hwnd, void *buf, int max)'],
  GetWindowThreadProcessId: ['user32', 'uint32_t __stdcall GetWindowThreadProcessId(intptr_t hwnd, void *pid)'],
  IsWindow: ['user32', 'bool __stdcall IsWindow(intptr_t hwnd)'],
  IsWindowVisible: ['user32', 'bool __stdcall IsWindowVisible(intptr_t hwnd)'],
  ShowWindow: ['user32', 'bool __stdcall ShowWindow(intptr_t hwnd, int cmd)'],
  SetWindowPos: ['user32', 'bool __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'],
  GetWindowLongPtrW: ['user32', 'intptr_t __stdcall GetWindowLongPtrW(intptr_t hwnd, int index)'],
  SetWindowLongPtrW: ['user32', 'intptr_t __stdcall SetWindowLongPtrW(intptr_t hwnd, int index, intptr_t value)'],
  GetWindowRect: ['user32', 'bool __stdcall GetWindowRect(intptr_t hwnd, _Out_ RECT *rect)'],
  SetWindowRgn: ['user32', 'int __stdcall SetWindowRgn(intptr_t hwnd, intptr_t rgn, bool redraw)'],
  PostMessageW: ['user32', 'bool __stdcall PostMessageW(intptr_t hwnd, uint32_t msg, uintptr_t wp, intptr_t lp)'],
  SetForegroundWindow: ['user32', 'bool __stdcall SetForegroundWindow(intptr_t hwnd)'],
  CreateRectRgn: ['gdi32', 'intptr_t __stdcall CreateRectRgn(int left, int top, int right, int bottom)'],
  DeleteObject: ['gdi32', 'bool __stdcall DeleteObject(intptr_t obj)'],
  GetWindowRgn: ['user32', 'int __stdcall GetWindowRgn(intptr_t hwnd, intptr_t rgn)'],
  OpenProcess: ['kernel32', 'intptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'],
  QueryFullProcessImageNameW: ['kernel32', 'bool __stdcall QueryFullProcessImageNameW(intptr_t proc, uint32_t flags, void *buf, _Inout_ uint32_t *size)'],
  CloseHandle: ['kernel32', 'bool __stdcall CloseHandle(intptr_t handle)'],
  DwmGetWindowAttribute: ['dwmapi', 'int32_t __stdcall DwmGetWindowAttribute(intptr_t hwnd, uint32_t attr, _Out_ RECT *rect, uint32_t size)'],
  DwmSetWindowAttribute: ['dwmapi', 'int32_t __stdcall DwmSetWindowAttribute(intptr_t hwnd, uint32_t attr, _In_ int32_t *value, uint32_t size)']
};

const GWL_EXSTYLE = -20;
const GWLP_HWNDPARENT = -8;
const WS_EX_APPWINDOW = 0x40000;
const WS_EX_TOOLWINDOW = 0x80;
const SW_HIDE = 0;
const SW_SHOWNOACTIVATE = 4;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_SHOWWINDOW = 0x0040;
const SWP_NOOWNERZORDER = 0x0200;
const WM_CLOSE = 0x0010;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_TRANSITIONS_FORCEDISABLED = 3;
const PARK = -32000;

let api = null;

function loadApi() {
  if (api !== null) return api;
  api = false;
  if (process.platform !== 'win32') return api;
  try {
    const koffi = require('koffi');
    koffi.struct('RECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
    const EnumProc = koffi.proto('bool __stdcall EnumProc(intptr_t hwnd, intptr_t lp)');
    const libs = {
      user32: koffi.load('user32.dll'),
      gdi32: koffi.load('gdi32.dll'),
      kernel32: koffi.load('kernel32.dll'),
      dwmapi: koffi.load('dwmapi.dll')
    };
    const fns = { koffi, EnumProc };
    for (const [name, [lib, sig]] of Object.entries(SIGNATURES)) fns[name] = libs[lib].func(sig);
    api = fns;
  } catch (_) {
    api = false;
  }
  return api;
}

function isSupported() {
  return !!loadApi() && !!findChrome();
}

let chromePath;
function findChrome() {
  if (chromePath !== undefined) return chromePath;
  chromePath = null;
  if (process.platform !== 'win32') return chromePath;
  const bases = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  for (const base of bases) {
    const candidate = path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe');
    if (fs.existsSync(candidate)) { chromePath = candidate; return chromePath; }
  }
  for (const hive of ['HKLM', 'HKCU']) {
    try {
      const out = execFileSync('reg', ['query', hive + '\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe', '/ve'], { encoding: 'utf8', windowsHide: true });
      const match = out.match(/REG_SZ\s+(.+chrome\.exe)/i);
      if (match && fs.existsSync(match[1].trim())) { chromePath = match[1].trim(); return chromePath; }
    } catch (_) {}
  }
  return chromePath;
}

function toNumber(v) {
  return typeof v === 'bigint' ? Number(v) : Number(v || 0);
}

function readText(fn, hwnd) {
  const buf = Buffer.alloc(1024);
  const len = fn(hwnd, buf, 512);
  return len > 0 ? buf.toString('utf16le', 0, len * 2) : '';
}

const exeCache = new Map();
function exeOf(hwnd) {
  const pidBuf = Buffer.alloc(4);
  api.GetWindowThreadProcessId(hwnd, pidBuf);
  const pid = pidBuf.readUInt32LE(0);
  if (exeCache.has(pid)) return exeCache.get(pid);
  let exe = '';
  const proc = api.OpenProcess(0x1000, false, pid);
  if (toNumber(proc)) {
    try {
      const buf = Buffer.alloc(2080);
      const size = [1040];
      if (api.QueryFullProcessImageNameW(proc, 0, buf, size)) exe = buf.toString('utf16le', 0, size[0] * 2);
    } finally {
      api.CloseHandle(proc);
    }
  }
  exeCache.set(pid, exe);
  return exe;
}

function listChromeWindows() {
  const found = [];
  const cb = api.koffi.register((hwnd) => { found.push(toNumber(hwnd)); return true; }, api.koffi.pointer(api.EnumProc));
  try { api.EnumWindows(cb, 0); } finally { api.koffi.unregister(cb); }
  return found.filter(hwnd => {
    if (!api.IsWindowVisible(hwnd)) return false;
    if (readText(api.GetClassNameW, hwnd) !== 'Chrome_WidgetWin_1') return false;
    return /\\chrome\.exe$/i.test(exeOf(hwnd));
  });
}

function windowTitle(hwnd) {
  return readText(api.GetWindowTextW, hwnd);
}

function isAlive(hwnd) {
  return !!(api && hwnd && api.IsWindow(hwnd));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Abre la URL en una ventana de Chrome modo app y devuelve su identificador de ventana.
async function open(url, titleMatch, rect) {
  if (!loadApi() || !findChrome()) return null;
  const before = new Set(listChromeWindows());
  const args = ['--app=' + url, '--new-window'];
  if (rect) args.push(`--window-position=${Math.round(rect.x)},${Math.round(rect.y)}`, `--window-size=${Math.round(rect.width)},${Math.round(rect.height)}`);
  const child = spawn(findChrome(), args, { detached: true, stdio: 'ignore' });
  child.unref();
  const started = Date.now();
  while (Date.now() - started < 20000) {
    await sleep(200);
    const fresh = listChromeWindows().filter(h => !before.has(h));
    if (!fresh.length) continue;
    const titled = fresh.find(h => titleMatch.test(windowTitle(h)));
    if (titled) return titled;
    if (Date.now() - started > 5000) {
      const appLike = fresh.find(h => !/google chrome$/i.test(windowTitle(h)));
      if (appLike) return appLike;
    }
  }
  return null;
}

// Pega la ventana al Hub: queda encima del Hub, se minimiza con él y no aparece en la barra de tareas.
function disableTransitions(hwnd) {
  if (!loadApi() || !hwnd) return;
  try { api.DwmSetWindowAttribute(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, [1], 4); } catch (_) {}
}

// Ventana de herramienta: no aparece en Alt+Tab ni en la barra de tareas.
function hideFromSwitcher(hwnd) {
  if (!loadApi() || !hwnd) return;
  try {
    const ex = toNumber(api.GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
    const want = (ex & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW;
    if (want === ex) return;
    api.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, want);
    // Windows aplica el cambio de tipo de ventana recién al recalcular el marco.
    api.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0001 | 0x0002 | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER | 0x0020);
  } catch (_) {}
}

function adopt(hwnd, ownerHwnd) {
  disableTransitions(hwnd);
  api.ShowWindow(hwnd, SW_HIDE);
  hideFromSwitcher(hwnd);
  api.SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, ownerHwnd);
}

function measureInsets(hwnd) {
  const win = {};
  const frame = {};
  if (!api.GetWindowRect(hwnd, win)) return { l: 0, t: 0, r: 0, b: 0 };
  if (api.DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, frame, 16) !== 0) return { l: 0, t: 0, r: 0, b: 0 };
  return {
    l: Math.max(0, frame.left - win.left),
    t: Math.max(0, frame.top - win.top),
    r: Math.max(0, win.right - frame.right),
    b: Math.max(0, win.bottom - frame.bottom)
  };
}

// Ubica la ventana para que su contenido ocupe exactamente rect (pixeles reales) y recorta la barra de título.
function place(state, rect, captionPx, show) {
  if (!state.nudging) { state.lastRect = rect; state.lastCaption = captionPx; }
  const { hwnd } = state;
  if (!isAlive(hwnd)) return false;
  const ins = state.insets || { l: 0, t: 0, r: 0, b: 0 };
  const x = Math.round(rect.x - ins.l);
  const y = Math.round(rect.y - captionPx - ins.t);
  const w = Math.round(rect.width + ins.l + ins.r);
  const h = Math.round(rect.height + captionPx + ins.t + ins.b);
  const flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER | (show ? SWP_SHOWWINDOW : 0);
  api.SetWindowPos(hwnd, 0, x, y, w, h, flags);
  if (!state.insets) {
    state.insets = measureInsets(hwnd);
    return place(state, rect, captionPx, show);
  }
  state.clip = [ins.l, ins.t + captionPx, ins.l + Math.round(rect.width), ins.t + captionPx + Math.round(rect.height)];
  applyRegion(state);
  clearTimeout(state.recheck1); clearTimeout(state.recheck2); clearTimeout(state.recheck3);
  state.recheck1 = setTimeout(() => ensureRegion(state), 40);
  state.recheck2 = setTimeout(() => ensureRegion(state), 200);
  state.recheck3 = setTimeout(() => ensureRegion(state), 700);
  return true;
}

function applyRegion(state) {
  if (!state.clip || !isAlive(state.hwnd)) return;
  const [l, t, r, b] = state.clip;
  const rgn = api.CreateRectRgn(l, t, r, b);
  if (!api.SetWindowRgn(state.hwnd, rgn, true)) api.DeleteObject(rgn);
}

// Chrome quita el recorte cuando reacomoda su ventana; si pasa, se vuelve a aplicar.
function ensureRegion(state) {
  if (!api || state.parked || !state.clip || !isAlive(state.hwnd) || !api.IsWindowVisible(state.hwnd)) return;
  const probe = api.CreateRectRgn(0, 0, 0, 0);
  const kind = api.GetWindowRgn(state.hwnd, probe);
  api.DeleteObject(probe);
  if (kind === 0) applyRegion(state);
}

function show(state, rect, captionPx, focus) {
  state.parked = false;
  if (!place(state, rect, captionPx, true)) return false;
  if (!api.IsWindowVisible(state.hwnd)) api.ShowWindow(state.hwnd, SW_SHOWNOACTIVATE);
  if (focus) api.SetForegroundWindow(state.hwnd);
  // La primera vez, un empujón de 1 px obliga a Chrome a redibujarse para que no quede en negro.
  if (!state.nudged) {
    state.nudged = true;
    setTimeout(() => {
      if (!isAlive(state.hwnd) || state.parked) return;
      const r = state.lastRect || rect, c = state.lastCaption != null ? state.lastCaption : captionPx;
      state.nudging = true;
      place(state, { ...r, width: r.width - 1 }, c, false);
      state.nudging = false;
      place(state, r, c, false);
    }, 500);
  }
  return true;
}

// Se corre fuera de la vista en vez de ocultarse: es instantáneo y Windows no lo anima.
function hide(state) {
  if (!isAlive(state.hwnd)) return;
  state.parked = true;
  api.SetWindowPos(state.hwnd, 0, PARK, PARK, 0, 0, 0x0001 | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
}

function close(state) {
  if (isAlive(state.hwnd)) api.PostMessageW(state.hwnd, WM_CLOSE, 0, 0);
}

// Deja la ventana de Chrome justo debajo de la franja del Hub.
function placeBelow(hwnd, topHwnd) {
  if (!loadApi() || !isAlive(hwnd) || !topHwnd) return;
  api.SetWindowPos(hwnd, topHwnd, 0, 0, 0, 0, 0x0001 | 0x0002 | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
}

function setOwner(hwnd, ownerHwnd) {
  if (!loadApi() || !hwnd) return false;
  api.SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, ownerHwnd || 0);
  return true;
}

module.exports = { isSupported, findChrome, open, adopt, show, hide, close, place, isAlive, ensureRegion, setOwner, placeBelow, disableTransitions };
