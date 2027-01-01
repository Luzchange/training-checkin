const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopBridge', {
  isDesktop: true,
  platform: process.platform,
  appVersion: '1.4.0',

  // Windows App Integration, Shortcuts & Window Preferences
  getDesktopAppInfo: () => ipcRenderer.invoke('desktop:get-app-info'),
  createShortcut: (location) => ipcRenderer.invoke('desktop:create-shortcut', location),
  createAllShortcuts: () => ipcRenderer.invoke('desktop:create-all-shortcuts'),
  updateDesktopPrefs: (prefs) => ipcRenderer.invoke('desktop:update-prefs', prefs),
  toggleFullScreen: () => ipcRenderer.invoke('desktop:toggle-fullscreen'),
  toggleMaximize: () => ipcRenderer.invoke('desktop:toggle-maximize'),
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

  // Office Google Drive Roster Integration & Native PDF Export
  getGoogleDriveInfo: () => ipcRenderer.invoke('gdrive:get-info'),
  selectGoogleDriveFolder: () => ipcRenderer.invoke('gdrive:select-folder'),
  saveRosterToGoogleDrive: (options) => ipcRenderer.invoke('gdrive:save-roster', options),
  openGoogleWorkspaceUrl: (target) => ipcRenderer.invoke('gdrive:open-url', target),
  autoSaveRosterSilent: (defaultFilename, content) =>
    ipcRenderer.invoke('gdrive:auto-save-silent', { defaultFilename, content }),
  postGoogleSheetsWebhook: (webhookUrl, jsonBody) =>
    ipcRenderer.invoke('gdrive:post-webhook', { webhookUrl, jsonBody }),
  savePdfFile: (options) => ipcRenderer.invoke('export:save-pdf', options),

  // Windows PC/SC Smart Card & NFC Reader Bridge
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

  // Phone-to-EXE Local LAN / Hotspot Scanner Bridge
  getPhoneBridgeStatus: () => ipcRenderer.invoke('phone:status'),
  startPhoneBridge: () => ipcRenderer.invoke('phone:start'),
  stopPhoneBridge: () => ipcRenderer.invoke('phone:stop'),
  regeneratePhonePin: () => ipcRenderer.invoke('phone:regenerate-pin'),
  setPhonePrimaryIp: (ip) => ipcRenderer.invoke('phone:set-primary-ip', ip),
  checkPhoneFirewall: () => ipcRenderer.invoke('phone:check-firewall'),
  allowPhoneFirewall: () => ipcRenderer.invoke('phone:allow-firewall'),

  onPhoneScan: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, scanEvent) => callback(scanEvent);
    ipcRenderer.on('phone:scan', listener);
    return () => ipcRenderer.removeListener('phone:scan', listener);
  },

  onPhoneStatusChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('phone:status-changed', listener);
    return () => ipcRenderer.removeListener('phone:status-changed', listener);
  },
});
