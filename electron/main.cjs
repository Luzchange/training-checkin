const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, clipboard, Menu, session } = require('electron');
const { ExternalScannerBridge, detectBundledScanners } = require('./scannerBridge.cjs');
const { PcscNfcBridge } = require('./nfcBridge.cjs');

const DEFAULT_CONFIG = {
  exePath: '',
  args: '',
  watchFilePath: '',
  clearWatchFileAfterRead: true,
  watchClipboard: false,
  clearClipboardAfterRead: true,
  autoStartOnLaunch: false,
};

let mainWindow = null;
let scannerBridge = null;
let nfcBridge = null;

function getConfigFilePath() {
  return path.join(app.getPath('userData'), 'scanner-bridge-config.json');
}

function loadConfigFromDisk() {
  try {
    const filePath = getConfigFilePath();
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_CONFIG };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_CONFIG,
      exePath: typeof parsed.exePath === 'string' ? parsed.exePath : '',
      args: typeof parsed.args === 'string' ? parsed.args : '',
      watchFilePath: typeof parsed.watchFilePath === 'string' ? parsed.watchFilePath : '',
      clearWatchFileAfterRead:
        typeof parsed.clearWatchFileAfterRead === 'boolean'
          ? parsed.clearWatchFileAfterRead
          : true,
      watchClipboard: Boolean(parsed.watchClipboard),
      clearClipboardAfterRead:
        typeof parsed.clearClipboardAfterRead === 'boolean'
          ? parsed.clearClipboardAfterRead
          : true,
      autoStartOnLaunch: Boolean(parsed.autoStartOnLaunch),
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfigToDisk(config) {
  const sanitized = {
    exePath: typeof config?.exePath === 'string' ? config.exePath : '',
    args: typeof config?.args === 'string' ? config.args : '',
    watchFilePath: typeof config?.watchFilePath === 'string' ? config.watchFilePath : '',
    clearWatchFileAfterRead: Boolean(config?.clearWatchFileAfterRead),
    watchClipboard: Boolean(config?.watchClipboard),
    clearClipboardAfterRead: Boolean(config?.clearClipboardAfterRead),
    autoStartOnLaunch: Boolean(config?.autoStartOnLaunch),
  };
  try {
    fs.mkdirSync(path.dirname(getConfigFilePath()), { recursive: true });
    fs.writeFileSync(getConfigFilePath(), JSON.stringify(sanitized, null, 2), 'utf8');
  } catch {
    // Ignore disk write failure on read-only portable media
  }
  return sanitized;
}

function getPortableSearchDirs() {
  return [
    process.env.PORTABLE_EXECUTABLE_DIR,
    path.dirname(app.getPath('exe')),
    process.cwd(),
  ].filter(Boolean);
}

function createWindow() {
  const unpackedIcon = path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), 'icon.png');
  const iconPath = fs.existsSync(unpackedIcon) ? unpackedIcon : path.join(__dirname, 'icon.png');
  mainWindow = new BrowserWindow({
    width: 920,
    height: 820,
    minWidth: 380,
    minHeight: 600,
    title: 'Check-in',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  // Allow local camera enumeration & capture permissions when user opens Camera scanner
  const allowedMediaPermissions = new Set(['media', 'camera', 'videoCapture']);
  if (typeof session.defaultSession.setPermissionCheckHandler === 'function') {
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return allowedMediaPermissions.has(permission);
    });
  }
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (allowedMediaPermissions.has(permission)) {
      callback(true);
      return;
    }
    callback(false);
  });

  // Prevent any unexpected external navigation or popups (strict offline local app)
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.ELECTRON_DEV_URL;
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
  });

  const devUrl = process.env.ELECTRON_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function setupMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Print Roster',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.print({ silent: false, printBackground: true });
            }
          },
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setupIpc() {
  scannerBridge = new ExternalScannerBridge({
    onScanPayload: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('scanner:payload', event);
      }
    },
    onStatusChange: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('scanner:status-changed', status);
      }
    },
    clipboardProvider: clipboard,
  });

  nfcBridge = new PcscNfcBridge({
    onCardEvent: (cardEvent) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('nfc:card', cardEvent);
      }
    },
    onStatusChange: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('nfc:status-changed', status);
      }
    },
  });

  ipcMain.handle('nfc:list-readers', async () => {
    return nfcBridge.listReaders();
  });

  ipcMain.handle('nfc:start', async (_event, readerFilter) => {
    return nfcBridge.start(typeof readerFilter === 'string' ? readerFilter : '');
  });

  ipcMain.handle('nfc:stop', async () => {
    return nfcBridge.stop();
  });

  ipcMain.handle('nfc:status', () => {
    return nfcBridge.getStatus();
  });

  ipcMain.handle('scanner:select-exe', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Existing Windows Scanner Executable (.exe)',
      properties: ['openFile'],
      filters: [{ name: 'Windows Executables', extensions: ['exe'] }],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('scanner:select-watch-file', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Scanner Output File to Watch',
      properties: ['openFile'],
      filters: [
        { name: 'Text / Scan Files', extensions: ['txt', 'dat', 'log', 'csv'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('scanner:detect-bundled', () => {
    return detectBundledScanners(getPortableSearchDirs());
  });

  ipcMain.handle('scanner:load-config', () => {
    return loadConfigFromDisk();
  });

  ipcMain.handle('scanner:save-config', (_event, config) => {
    return saveConfigToDisk(config);
  });

  ipcMain.handle('scanner:start', async (_event, config) => {
    const saved = saveConfigToDisk(config);
    return scannerBridge.start(saved);
  });

  ipcMain.handle('scanner:stop', async () => {
    return scannerBridge.stop();
  });

  ipcMain.handle('scanner:status', () => {
    return scannerBridge.getStatus();
  });

  ipcMain.handle('export:save-csv', async (_event, { defaultFilename, csvContent }) => {
    if (!mainWindow) {
      return { saved: false, error: 'Window unavailable' };
    }
    try {
      const safeName =
        typeof defaultFilename === 'string' && defaultFilename.trim()
          ? path.basename(defaultFilename.trim())
          : 'training-attendance.csv';

      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Save Training Attendance CSV',
        defaultPath: path.join(app.getPath('documents'), safeName),
        filters: [{ name: 'CSV Spreadsheet', extensions: ['csv'] }],
      });

      if (res.canceled || !res.filePath) {
        return { saved: false, cancelled: true };
      }

      await fs.promises.writeFile(res.filePath, String(csvContent ?? ''), 'utf8');
      return { saved: true, filePath: res.filePath };
    } catch (err) {
      return { saved: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

// Single-instance lock so double-clicking the portable .exe focuses the existing session
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    setupMenu();
    setupIpc();
    createWindow();
  });

  app.on('before-quit', async () => {
    if (scannerBridge) {
      await scannerBridge.stop();
    }
    if (nfcBridge) {
      await nfcBridge.stop();
    }
  });

  app.on('window-all-closed', async () => {
    if (scannerBridge) {
      await scannerBridge.stop();
    }
    if (nfcBridge) {
      await nfcBridge.stop();
    }
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
