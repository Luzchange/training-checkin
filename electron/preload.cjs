const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopBridge', {
  isDesktop: true,
  platform: process.platform,
  appVersion: '1.0.0',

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
});
