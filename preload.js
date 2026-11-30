const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  openExternalPanel: (payload) => ipcRenderer.invoke('open-external-panel', payload),
  closeExternalPanel: (id) => ipcRenderer.invoke('close-external-panel', id),
  hideExternalPanel: (id) => ipcRenderer.invoke('hide-external-panel', id),
  focusExternalPanel: (id) => ipcRenderer.invoke('focus-external-panel', id),
  reloadExternalPanel: (id) => ipcRenderer.invoke('reload-external-panel', id),
  openExternalUrl: (id) => ipcRenderer.invoke('open-external-url', id),
  openInBrowser: (url) => ipcRenderer.invoke('open-in-browser', url),
  setExternalPanelOffset: (offset) => ipcRenderer.invoke('set-external-panel-offset', offset),
  setExternalPanelWidth: (width) => ipcRenderer.invoke('set-external-panel-width', width),
  startExternalPanelResize: () => ipcRenderer.invoke('start-external-panel-resize'),
  resizeExternalPanelBy: (delta) => ipcRenderer.invoke('resize-external-panel-by', delta),
  endExternalPanelResize: () => ipcRenderer.invoke('end-external-panel-resize'),
  reloadHub: () => ipcRenderer.invoke('reload-hub'),
  onExternalPanelState: (callback) => ipcRenderer.on('external-panel-state', (_event, state) => callback(state)),
  onExternalPanelWidth: (callback) => ipcRenderer.on('external-panel-width', (_event, width) => callback(width)),
  onHubFocused: (callback) => ipcRenderer.on('hub-focused', () => callback()),
  onExternalPanelFailed: (callback) => ipcRenderer.on('external-panel-failed', (_event, payload) => callback(payload)),
  getVersion: () => ipcRenderer.invoke('app-version'),
  onUpdateReady: (callback) => ipcRenderer.on('update-ready', () => callback()),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  setHeaderState: (state) => ipcRenderer.send('ext-header-state', state),
  onHeaderAction: (callback) => ipcRenderer.on('header-action', (_event, action) => callback(action)),
  headerAction: (action) => ipcRenderer.send('ext-header-action', action),
  onHeaderState: (callback) => ipcRenderer.on('header-state', (_event, state) => callback(state))
});
