const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopBridge', {
  isDesktop: true,
  platform: process.platform,
  appVersion: '1.1.0',

  // Windows App Integration, Shortcuts & Window Preferences
  getDesktopAppInfo: () => ipcRenderer.invoke('desktop:get-app-info'),
  createShortcut: (location) => ipcRenderer.invoke('desktop:create-shortcut', location),
  createAllShortcuts: () => ipcRenderer.invoke('desktop:create-all-shortcuts'),
  updateDesktopPrefs: (prefs) => ipcRenderer.invoke('desktop:update-prefs', prefs),
  toggleFullScreen: () => ipcRenderer.invoke('desktop:toggle-fullscreen'),
  setUnsavedAttendeeGuard: (count) => ipcRenderer.invoke('desktop:set-unsaved-guard', count),

  onDesktopCommand: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, command) => callback(command);
    ipcRenderer.on('desktop:command', listener);
    return () => ipcRenderer.removeListener('desktop:command', listener);
  },

  onShortcutInfoUpdated: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, info) => callback(info);
    ipcRenderer.on('desktop:shortcut-updated', listener);
    return () => ipcRenderer.removeListener('desktop:shortcut-updated', listener);
  },

  selectScannerExe: () => ipcRenderer.invoke('scanner:select-exe'),
  selectWatchFile: () => ipcRenderer.invoke('scanner:select-watch-file'),
  detectBundledScanners: () => ipcRenderer.invoke('scanner:detect-bundled'),
  loadScannerConfig: () => ipcRenderer.invoke('scanner:load-config'),
  saveScannerConfig: (config) => ipcRenderer.invoke('scanner:save-config', config),
  startExternalScanner: (config) => ipcRenderer.invoke('scanner:start', config),
  stopExternalScanner: () => ipcRenderer.invoke('scanner:stop'),
  getExternalScannerStatus: () => ipcRenderer.invoke('scanner:status'),

  onScanPayload: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('scanner:payload', listener);
    return () => ipcRenderer.removeListener('scanner:payload', listener);
  },

  onStatusChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('scanner:status-changed', listener);
    return () => ipcRenderer.removeListener('scanner:status-changed', listener);
  },

  saveCsvFile: (defaultFilename, csvContent) =>
    ipcRenderer.invoke('export:save-csv', { defaultFilename, csvContent }),

  // Panasonic Toughpad FZ-M1 / Windows PC/SC NFC Reader Bridge
  listNfcReaders: () => ipcRenderer.invoke('nfc:list-readers'),
  startNfcReader: (readerFilter) => ipcRenderer.invoke('nfc:start', readerFilter || ''),
  stopNfcReader: () => ipcRenderer.invoke('nfc:stop'),
  getNfcStatus: () => ipcRenderer.invoke('nfc:status'),

  onNfcCard: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, cardEvent) => callback(cardEvent);
    ipcRenderer.on('nfc:card', listener);
    return () => ipcRenderer.removeListener('nfc:card', listener);
  },

  onNfcStatusChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('nfc:status-changed', listener);
    return () => ipcRenderer.removeListener('nfc:status-changed', listener);
  },
});
