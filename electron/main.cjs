const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  clipboard,
  Menu,
  Tray,
  nativeImage,
  screen,
  session,
  shell,
} = require('electron');
const { ExternalScannerBridge, detectBundledScanners } = require('./scannerBridge.cjs');
const { PcscNfcBridge } = require('./nfcBridge.cjs');
const { PhoneCompanionBridge } = require('./phoneBridge.cjs');

const APP_ID = 'com.luzchange.jmas.checkin';
const SHORTCUT_NAME = 'Check-in';

// Windows Desktop & Tablet Compatibility Hardening:
// Prevents blank/black DirectComposition windows on older Intel HD Graphics drivers
// and supports --safe-mode software rendering on locked-down enterprise workstations.
const isTabletSafeMode =
  process.argv.includes('--safe-mode') || process.env.CHECKIN_SAFE_MODE === '1';

if (isTabletSafeMode) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('no-sandbox');
} else if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-features', 'DirectCompositionGpuOverlays');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

const DEFAULT_CONFIG = {
  exePath: '',
  args: '',
  watchFilePath: '',
  clearWatchFileAfterRead: true,
  watchClipboard: false,
  clearClipboardAfterRead: true,
  autoStartOnLaunch: false,
};

const DEFAULT_DESKTOP_PREFS = {
  alwaysOnTop: false,
  minimizeToTray: false,
  launchAtLogin: false,
  googleDriveFolder: '',
};

const DEFAULT_WINDOW_STATE = {
  layoutVersion: 2,
  width: 1366,
  height: 860,
  x: undefined,
  y: undefined,
  isMaximized: true,
};

let mainWindow = null;
let tray = null;
let isQuitting = false;
let scannerBridge = null;
let nfcBridge = null;
let phoneBridge = null;
let unsavedAttendeeCount = 0;
let pendingLaunchAction = null;

function getConfigFilePath() {
  return path.join(app.getPath('userData'), 'scanner-bridge-config.json');
}

function getDesktopPrefsFilePath() {
  return path.join(app.getPath('userData'), 'desktop-app-prefs.json');
}

function getWindowStateFilePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function resolveUnpackedAsset(filename) {
  const unpacked = path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), filename);
  if (fs.existsSync(unpacked)) return unpacked;
  const local = path.join(__dirname, filename);
  if (fs.existsSync(local)) return local;
  return undefined;
}

function getTargetLaunchExecutable() {
  // When running Check-in-Portable.exe, PORTABLE_EXECUTABLE_FILE points to the outer portable .exe
  // rather than the temporary extracted folder in %TEMP%, so shortcuts remain valid permanently!
  if (
    process.env.PORTABLE_EXECUTABLE_FILE &&
    fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE)
  ) {
    return process.env.PORTABLE_EXECUTABLE_FILE;
  }
  return app.getPath('exe');
}

function isPortableRun() {
  return Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR);
}

function getShortcutPaths() {
  const desktopDir = app.getPath('desktop');
  const startMenuProgramsDir =
    process.platform === 'win32' && process.env.APPDATA
      ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      : desktopDir;

  return {
    desktopShortcut: path.join(desktopDir, `${SHORTCUT_NAME}.lnk`),
    startMenuShortcut: path.join(startMenuProgramsDir, `${SHORTCUT_NAME}.lnk`),
  };
}

function createWindowsShortcut(targetLocation) {
  if (process.platform !== 'win32' || typeof shell.writeShortcutLink !== 'function') {
    return {
      ok: false,
      error: 'Windows .lnk shortcuts are only supported on Windows.',
    };
  }

  try {
    const paths = getShortcutPaths();
    const shortcutPath =
      targetLocation === 'startMenu' ? paths.startMenuShortcut : paths.desktopShortcut;

    fs.mkdirSync(path.dirname(shortcutPath), { recursive: true });

    const targetExe = getTargetLaunchExecutable();
    const iconPath = resolveUnpackedAsset('icon.ico') || targetExe;
    const operation = fs.existsSync(shortcutPath) ? 'update' : 'create';

    const success = shell.writeShortcutLink(shortcutPath, operation, {
      target: targetExe,
      cwd: path.dirname(targetExe),
      description: 'Check-in (JMAS) — Privacy-first CAC, ID Camera, NFC & USB Attendance Check-in',
      icon: iconPath,
      iconIndex: 0,
      appUserModelId: APP_ID,
    });

    if (!success) {
      return {
        ok: false,
        error: 'Windows rejected creating the shortcut link.',
      };
    }

    return {
      ok: true,
      shortcutPath,
      location: targetLocation,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function loadDesktopPrefs() {
  try {
    const filePath = getDesktopPrefsFilePath();
    let parsed = {};
    if (fs.existsSync(filePath)) {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
    let launchAtLogin = Boolean(parsed.launchAtLogin);
    if (process.platform === 'win32') {
      try {
        const loginSettings = app.getLoginItemSettings({
          path: getTargetLaunchExecutable(),
        });
        launchAtLogin = Boolean(loginSettings.openAtLogin);
      } catch {
        // Ignore on restricted environments
      }
    }
    return {
      alwaysOnTop: Boolean(parsed.alwaysOnTop),
      minimizeToTray: Boolean(parsed.minimizeToTray),
      launchAtLogin,
      googleDriveFolder:
        typeof parsed.googleDriveFolder === 'string' ? parsed.googleDriveFolder : '',
    };
  } catch {
    return { ...DEFAULT_DESKTOP_PREFS };
  }
}

function saveDesktopPrefs(nextPrefs) {
  const current = loadDesktopPrefs();
  const merged = {
    alwaysOnTop:
      typeof nextPrefs?.alwaysOnTop === 'boolean' ? nextPrefs.alwaysOnTop : current.alwaysOnTop,
    minimizeToTray:
      typeof nextPrefs?.minimizeToTray === 'boolean'
        ? nextPrefs.minimizeToTray
        : current.minimizeToTray,
    launchAtLogin:
      typeof nextPrefs?.launchAtLogin === 'boolean'
        ? nextPrefs.launchAtLogin
        : current.launchAtLogin,
    googleDriveFolder:
      typeof nextPrefs?.googleDriveFolder === 'string'
        ? nextPrefs.googleDriveFolder
        : current.googleDriveFolder || '',
  };

  try {
    fs.mkdirSync(path.dirname(getDesktopPrefsFilePath()), { recursive: true });
    fs.writeFileSync(getDesktopPrefsFilePath(), JSON.stringify(merged, null, 2), 'utf8');
  } catch {
    // Ignore disk write failure on read-only portable media
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(merged.alwaysOnTop);
  }

  if (process.platform === 'win32' && typeof nextPrefs?.launchAtLogin === 'boolean') {
    try {
      app.setLoginItemSettings({
        openAtLogin: merged.launchAtLogin,
        path: getTargetLaunchExecutable(),
      });
    } catch {
      // Ignore login item errors on restricted GPO workstations
    }
  }

  setupMenu();
  updateTrayMenu();
  return merged;
}

function getDesktopAppInfo() {
  const paths = getShortcutPaths();
  const prefs = loadDesktopPrefs();
  return {
    appName: app.getName() || 'Check-in',
    appVersion: app.getVersion() || '1.2.0',
    platform: process.platform,
    installMode: isPortableRun() ? 'portable' : 'installed',
    exePath: getTargetLaunchExecutable(),
    desktopShortcutExists: fs.existsSync(paths.desktopShortcut),
    startMenuShortcutExists: fs.existsSync(paths.startMenuShortcut),
    desktopShortcutPath: paths.desktopShortcut,
    startMenuShortcutPath: paths.startMenuShortcut,
    isMaximized: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
    isFullScreen: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()),
    prefs,
  };
}

function loadWindowState() {
  try {
    const filePath = getWindowStateFilePath();
    if (!fs.existsSync(filePath)) return { ...DEFAULT_WINDOW_STATE };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    // Upgrade older narrow window-state files to full-screen maximized laptop default
    if (parsed.layoutVersion !== 2) {
      return { ...DEFAULT_WINDOW_STATE };
    }
    const width =
      typeof parsed.width === 'number' && parsed.width >= 380 ? parsed.width : DEFAULT_WINDOW_STATE.width;
    const height =
      typeof parsed.height === 'number' && parsed.height >= 600
        ? parsed.height
        : DEFAULT_WINDOW_STATE.height;
    let x = typeof parsed.x === 'number' ? parsed.x : undefined;
    let y = typeof parsed.y === 'number' ? parsed.y : undefined;

    // Ensure saved coordinates are still visible on at least one active display
    if (typeof x === 'number' && typeof y === 'number') {
      const displays = screen.getAllDisplays();
      const visible = displays.some((d) => {
        const b = d.bounds;
        return x >= b.x - 100 && x < b.x + b.width && y >= b.y - 50 && y < b.y + b.height;
      });
      if (!visible) {
        x = undefined;
        y = undefined;
      }
    }

    return {
      width,
      height,
      x,
      y,
      isMaximized: Boolean(parsed.isMaximized),
    };
  } catch {
    return { ...DEFAULT_WINDOW_STATE };
  }
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const isMaximized = mainWindow.isMaximized();
    const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    const payload = {
      layoutVersion: 2,
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized,
    };
    fs.mkdirSync(path.dirname(getWindowStateFilePath()), { recursive: true });
    fs.writeFileSync(getWindowStateFilePath(), JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Ignore on read-only media
  }
}

function parseJumpListArgs(argv) {
  if (!Array.isArray(argv)) return null;
  if (argv.includes('--jump-new-session')) return 'new-session';
  if (argv.includes('--jump-back-camera')) return 'scanner-camera';
  if (argv.includes('--jump-nfc')) return 'scanner-nfc';
  if (argv.includes('--jump-phone')) return 'scanner-phone';
  if (argv.includes('--jump-hardware')) return 'scanner-hardware';
  return null;
}

function dispatchAppCommand(command) {
  if (!command) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('desktop:command', command);
  } else {
    pendingLaunchAction = command;
  }
}

function setupWindowsJumpList() {
  if (process.platform !== 'win32' || typeof app.setJumpList !== 'function') return;
  try {
    const targetExe = getTargetLaunchExecutable();
    const iconPath = resolveUnpackedAsset('icon.ico') || targetExe;
    app.setJumpList([
      {
        type: 'tasks',
        items: [
          {
            type: 'task',
            title: 'New Training Session',
            description: 'Start a new attendance check-in session',
            program: targetExe,
            args: '--jump-new-session',
            iconPath,
            iconIndex: 0,
          },
          {
            type: 'task',
            title: 'Back Camera ID Scanner',
            description: 'Open Check-in to scan CAC or State IDs with the rear camera',
            program: targetExe,
            args: '--jump-back-camera',
            iconPath,
            iconIndex: 0,
          },
          {
            type: 'task',
            title: 'Smart Card / NFC Reader',
            description: 'Open Check-in in Name-Only Windows Smart Card & NFC mode',
            program: targetExe,
            args: '--jump-nfc',
            iconPath,
            iconIndex: 0,
          },
          {
            type: 'task',
            title: 'Phone -> .exe CAC Scanner',
            description: 'Pair your phone via QR to scan CACs directly into Check-in (.exe)',
            program: targetExe,
            args: '--jump-phone',
            iconPath,
            iconIndex: 0,
          },
          {
            type: 'task',
            title: 'Check-in (Safe Mode)',
            description: 'Launch Check-in with software rendering for older graphics drivers',
            program: targetExe,
            args: '--safe-mode',
            iconPath,
            iconIndex: 0,
          },
        ],
      },
    ]);
  } catch {
    // Ignore JumpList errors on restricted systems
  }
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

function showAboutDialog() {
  const info = getDesktopAppInfo();
  dialog.showMessageBox(mainWindow || undefined, {
    type: 'info',
    title: 'About Check-in (JMAS)',
    message: `Check-in (JMAS) v${info.appVersion}`,
    detail: [
      `Install Mode: ${info.installMode === 'installed' ? 'Windows Installed Application' : 'Windows Portable Executable'}`,
      'Developed by Guru',
      '',
      'Supports Name-Only CAC & ID Scanning via Windows Smart Card / NFC (PC/SC), Phone-to-.exe QR Bridge, Back-Camera PDF417, USB/Bluetooth HID Scanners, and Office Google Drive Export.',
      '',
      'Privacy Guarantee: All camera frames, NFC taps, and attendance records are processed strictly locally on your device.',
    ].join('\n'),
    buttons: ['OK'],
  });
}

function updateTrayMenu() {
  if (!tray) return;
  const prefs = loadDesktopPrefs();
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Check-in',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'New Training Session',
      click: () => dispatchAppCommand('new-session'),
    },
    {
      label: 'Back Camera ID Scanner',
      click: () => dispatchAppCommand('scanner-camera'),
    },
    {
      label: 'Smart Card / NFC Scanner',
      click: () => dispatchAppCommand('scanner-nfc'),
    },
    { type: 'separator' },
    {
      label: 'Create Desktop Shortcut',
      click: () => {
        const res = createWindowsShortcut('desktop');
        if (res.ok && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:shortcut-updated', getDesktopAppInfo());
        }
      },
    },
    {
      label: 'Add Start Menu Shortcut',
      click: () => {
        const res = createWindowsShortcut('startMenu');
        if (res.ok && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:shortcut-updated', getDesktopAppInfo());
        }
      },
    },
    {
      label: 'Minimize to Tray on Close',
      type: 'checkbox',
      checked: prefs.minimizeToTray,
      click: (item) => {
        saveDesktopPrefs({ minimizeToTray: item.checked });
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Check-in',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
}

function setupTray() {
  if (tray) return;
  try {
    const iconFile = resolveUnpackedAsset('icon.ico') || resolveUnpackedAsset('icon.png');
    if (!iconFile) return;
    const img = nativeImage.createFromPath(iconFile);
    if (img.isEmpty()) return;
    tray = new Tray(img);
    tray.setToolTip('Check-in (JMAS) — Attendance Roster');
    tray.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
        mainWindow.focus();
      } else {
        mainWindow.show();
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
    updateTrayMenu();
  } catch {
    // Ignore tray errors in headless environments
  }
}

function createWindow() {
  const iconPath = resolveUnpackedAsset('icon.ico') || resolveUnpackedAsset('icon.png');
  const winState = loadWindowState();
  const prefs = loadDesktopPrefs();

  mainWindow = new BrowserWindow({
    width: winState.width,
    height: winState.height,
    x: winState.x,
    y: winState.y,
    minWidth: 380,
    minHeight: 600,
    title: 'Check-in',
    icon: iconPath,
    alwaysOnTop: prefs.alwaysOnTop,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  if (winState.isMaximized) {
    mainWindow.maximize();
  }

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

  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingLaunchAction && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:command', pendingLaunchAction);
      pendingLaunchAction = null;
    }
  });

  mainWindow.on('resize', saveWindowState);
  mainWindow.on('move', saveWindowState);
  mainWindow.on('maximize', saveWindowState);
  mainWindow.on('unmaximize', saveWindowState);

  mainWindow.on('close', (event) => {
    saveWindowState();
    const currentPrefs = loadDesktopPrefs();

    if (!isQuitting && currentPrefs.minimizeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }

    if (!isQuitting && unsavedAttendeeCount > 0) {
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: 'warning',
        title: 'Active Memory-Only Session',
        message: `You have ${unsavedAttendeeCount} checked-in attendee${unsavedAttendeeCount === 1 ? '' : 's'} in memory-only mode.`,
        detail:
          'Closing Check-in now will permanently erase unexported attendance records. Would you like to review & export first?',
        buttons: ['Review & Export First', 'Exit & Erase Session', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
      });

      if (choice === 0) {
        event.preventDefault();
        dispatchAppCommand('open-export');
        return;
      }
      if (choice === 2) {
        event.preventDefault();
      }
    }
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
  const prefs = loadDesktopPrefs();
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New Training Session',
          accelerator: 'CmdOrCtrl+N',
          click: () => dispatchAppCommand('new-session'),
        },
        {
          label: 'Review & Export CSV...',
          accelerator: 'CmdOrCtrl+E',
          click: () => dispatchAppCommand('open-export'),
        },
        {
          label: 'Print Roster...',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.print({ silent: false, printBackground: true });
            }
          },
        },
        { type: 'separator' },
        {
          label: 'Exit Check-in',
          accelerator: 'Alt+F4',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: 'Scanner',
      submenu: [
        {
          label: 'Back Camera ID Scanner',
          accelerator: 'CmdOrCtrl+1',
          click: () => dispatchAppCommand('scanner-camera'),
        },
        {
          label: 'USB / External .exe Scanner',
          accelerator: 'CmdOrCtrl+2',
          click: () => dispatchAppCommand('scanner-hardware'),
        },
        {
          label: 'Smart Card / NFC Reader',
          accelerator: 'CmdOrCtrl+3',
          click: () => dispatchAppCommand('scanner-nfc'),
        },
        {
          label: 'Use Phone to Scan into .exe',
          accelerator: 'CmdOrCtrl+4',
          click: () => dispatchAppCommand('scanner-phone'),
        },
        { type: 'separator' },
        {
          label: 'Manual Attendee Entry',
          accelerator: 'CmdOrCtrl+M',
          click: () => dispatchAppCommand('manual-entry'),
        },
      ],
    },
    {
      label: 'Desktop',
      submenu: [
        {
          label: 'Windows App & Shortcuts...',
          accelerator: 'CmdOrCtrl+,',
          click: () => dispatchAppCommand('open-desktop-settings'),
        },
        { type: 'separator' },
        {
          label: 'Create Desktop Shortcut',
          click: async () => {
            const res = createWindowsShortcut('desktop');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('desktop:shortcut-updated', getDesktopAppInfo());
              await dialog.showMessageBox(mainWindow, {
                type: res.ok ? 'info' : 'error',
                title: 'Desktop Shortcut',
                message: res.ok
                  ? 'Created Check-in shortcut on your Windows Desktop.'
                  : `Could not create shortcut: ${res.error}`,
              });
            }
          },
        },
        {
          label: 'Create Start Menu Shortcut',
          click: async () => {
            const res = createWindowsShortcut('startMenu');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('desktop:shortcut-updated', getDesktopAppInfo());
              await dialog.showMessageBox(mainWindow, {
                type: res.ok ? 'info' : 'error',
                title: 'Start Menu Shortcut',
                message: res.ok
                  ? 'Added Check-in shortcut to your Windows Start Menu.'
                  : `Could not create Start Menu shortcut: ${res.error}`,
              });
            }
          },
        },
        { type: 'separator' },
        {
          label: 'Always on Top (Kiosk Pin)',
          type: 'checkbox',
          checked: prefs.alwaysOnTop,
          click: (item) => {
            saveDesktopPrefs({ alwaysOnTop: item.checked });
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('desktop:shortcut-updated', getDesktopAppInfo());
            }
          },
        },
        {
          label: 'Minimize to System Tray on Close',
          type: 'checkbox',
          checked: prefs.minimizeToTray,
          click: (item) => {
            saveDesktopPrefs({ minimizeToTray: item.checked });
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('desktop:shortcut-updated', getDesktopAppInfo());
            }
          },
        },
        {
          label: 'Launch Check-in at Windows Sign-In',
          type: 'checkbox',
          checked: prefs.launchAtLogin,
          click: (item) => {
            saveDesktopPrefs({ launchAtLogin: item.checked });
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('desktop:shortcut-updated', getDesktopAppInfo());
            }
          },
        },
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
    {
      label: 'Help',
      submenu: [
        {
          label: 'Privacy & Storage Settings...',
          click: () => dispatchAppCommand('open-privacy-settings'),
        },
        { type: 'separator' },
        {
          label: 'About Check-in (JMAS)',
          click: () => showAboutDialog(),
        },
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

  phoneBridge = new PhoneCompanionBridge({
    distDir: path.join(__dirname, '..', 'dist'),
    onPhoneScan: (scanEvent) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('phone:scan', scanEvent);
      }
    },
    onStatusChange: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('phone:status-changed', status);
      }
    },
  });

  // Desktop Windows App & Shortcut Management IPC
  ipcMain.handle('desktop:get-app-info', () => {
    return getDesktopAppInfo();
  });

  ipcMain.handle('desktop:create-shortcut', (_event, location) => {
    const target = location === 'startMenu' ? 'startMenu' : 'desktop';
    const result = createWindowsShortcut(target);
    return {
      ...result,
      appInfo: getDesktopAppInfo(),
    };
  });

  ipcMain.handle('desktop:create-all-shortcuts', () => {
    const desktopRes = createWindowsShortcut('desktop');
    const startMenuRes = createWindowsShortcut('startMenu');
    return {
      ok: Boolean(desktopRes.ok && startMenuRes.ok),
      desktop: desktopRes,
      startMenu: startMenuRes,
      appInfo: getDesktopAppInfo(),
    };
  });

  ipcMain.handle('desktop:update-prefs', (_event, prefs) => {
    saveDesktopPrefs(prefs);
    return getDesktopAppInfo();
  });

  ipcMain.handle('desktop:toggle-fullscreen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    }
    return getDesktopAppInfo();
  });

  ipcMain.handle('desktop:toggle-maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
    }
    return getDesktopAppInfo();
  });

  ipcMain.handle('desktop:set-unsaved-guard', (_event, count) => {
    unsavedAttendeeCount = typeof count === 'number' && count > 0 ? Math.floor(count) : 0;
    return true;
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

  ipcMain.handle('phone:status', () => {
    return phoneBridge.getStatus();
  });

  ipcMain.handle('phone:start', async () => {
    return phoneBridge.start();
  });

  ipcMain.handle('phone:stop', async () => {
    return phoneBridge.stop();
  });

  ipcMain.handle('phone:regenerate-pin', () => {
    return phoneBridge.regeneratePin();
  });

  ipcMain.handle('phone:set-primary-ip', (_event, ip) => {
    return phoneBridge.setPrimaryIp(typeof ip === 'string' ? ip : '');
  });

  ipcMain.handle('phone:check-firewall', () => {
    if (process.platform !== 'win32') return Promise.resolve({ allowed: true });
    return new Promise((resolve) => {
      execFile(
        'netsh.exe',
        ['advfirewall', 'firewall', 'show', 'rule', 'name=Check-in JMAS Phone Bridge'],
        { windowsHide: true },
        (err, stdout) => {
          const ok = !err && typeof stdout === 'string' && stdout.includes('Check-in JMAS Phone Bridge');
          resolve({ allowed: ok });
        }
      );
    });
  });

  ipcMain.handle('phone:allow-firewall', () => {
    if (process.platform !== 'win32') return Promise.resolve({ ok: true });
    return new Promise((resolve) => {
      const psCmd =
        'Start-Process -FilePath netsh.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList \'advfirewall firewall add rule name="Check-in JMAS Phone Bridge" dir=in action=allow protocol=TCP localport=8787-8789,8443-8445 profile=any\'';
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psCmd],
        { windowsHide: true },
        (err) => {
          if (err) {
            resolve({
              ok: false,
              error: 'Administrator prompt was cancelled or blocked. Allow Check-in through Windows Defender Firewall for Private & Public networks.',
            });
            return;
          }
          resolve({ ok: true });
        }
      );
    });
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

      const isXls = /\.xls$/i.test(safeName);
      const res = await dialog.showSaveDialog(mainWindow, {
        title: isXls ? 'Save Training Attendance Excel File' : 'Save Training Attendance CSV',
        defaultPath: path.join(app.getPath('documents'), safeName),
        filters: isXls
          ? [{ name: 'Excel Workbook (SpreadsheetML)', extensions: ['xls'] }]
          : [{ name: 'CSV Spreadsheet', extensions: ['csv'] }],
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

  // ==========================================================================
  // Office Google Drive Roster Export Integration
  // Supports auto-detected Google Drive for Desktop (My Drive / Shared drives),
  // custom pinned Office Drive folders, and one-click Google Drive / Sheets web launch.
  // ==========================================================================
  function detectLocalGoogleDriveFolder() {
    const prefs = loadDesktopPrefs();
    if (prefs.googleDriveFolder && fs.existsSync(prefs.googleDriveFolder)) {
      return {
        detectedPath: prefs.googleDriveFolder,
        savedFolder: prefs.googleDriveFolder,
        activeFolder: prefs.googleDriveFolder,
      };
    }

    const candidates = [];
    const userHome = app.getPath('home');
    if (userHome) {
      candidates.push(
        path.join(userHome, 'Google Drive', 'My Drive'),
        path.join(userHome, 'Google Drive'),
        path.join(userHome, 'My Drive')
      );
    }

    // Check mounted Google Drive for Desktop virtual drives (typically G:\My Drive or Shared drives)
    const driveLetters = 'GHIJKLMNOPQRSTUVWXDEF'.split('');
    for (const letter of driveLetters) {
      candidates.push(`${letter}:\\My Drive`, `${letter}:\\Shared drives`);
    }

    const detected = candidates.find((p) => {
      try {
        return fs.existsSync(p) && fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    }) || '';

    return {
      detectedPath: detected,
      savedFolder: prefs.googleDriveFolder || '',
      activeFolder: detected,
    };
  }

  ipcMain.handle('gdrive:get-info', () => {
    return detectLocalGoogleDriveFolder();
  });

  ipcMain.handle('gdrive:select-folder', async () => {
    if (!mainWindow) return detectLocalGoogleDriveFolder();
    const current = detectLocalGoogleDriveFolder();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Office Google Drive Sync Folder (My Drive or Shared Drive)',
      defaultPath: current.activeFolder || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (!res.canceled && res.filePaths.length > 0) {
      saveDesktopPrefs({ googleDriveFolder: res.filePaths[0] });
    }
    return detectLocalGoogleDriveFolder();
  });

  ipcMain.handle(
    'gdrive:save-roster',
    async (_event, { defaultFilename, content, openDriveWeb, revealInExplorer }) => {
      try {
        const safeName =
          typeof defaultFilename === 'string' && defaultFilename.trim()
            ? path.basename(defaultFilename.trim())
            : 'training-attendance.xls';

        const driveInfo = detectLocalGoogleDriveFolder();
        let targetFilePath = '';

        if (driveInfo.activeFolder && !openDriveWeb) {
          targetFilePath = path.join(driveInfo.activeFolder, safeName);
          await fs.promises.writeFile(targetFilePath, String(content ?? ''), 'utf8');
          if (revealInExplorer) {
            shell.showItemInFolder(targetFilePath);
          }
          return {
            saved: true,
            mode: 'drive_folder',
            filePath: targetFilePath,
            driveFolder: driveInfo.activeFolder,
          };
        }

        // Fallback or explicit Web Upload flow: save file and open Office Google Drive in browser
        if (!mainWindow) {
          return { saved: false, error: 'Window unavailable' };
        }

        const isXls = /\.xls$/i.test(safeName);
        const saveRes = await dialog.showSaveDialog(mainWindow, {
          title: driveInfo.activeFolder
            ? 'Save Roster to Office Google Drive'
            : 'Save Roster File for Office Google Drive Upload',
          defaultPath: path.join(
            driveInfo.activeFolder || app.getPath('documents'),
            safeName
          ),
          filters: isXls
            ? [{ name: 'Excel / Google Sheets Workbook (.xls)', extensions: ['xls'] }]
            : [{ name: 'CSV Spreadsheet (.csv)', extensions: ['csv'] }],
        });

        if (saveRes.canceled || !saveRes.filePath) {
          return { saved: false, cancelled: true };
        }

        targetFilePath = saveRes.filePath;
        await fs.promises.writeFile(targetFilePath, String(content ?? ''), 'utf8');

        if (openDriveWeb || !driveInfo.activeFolder) {
          shell.showItemInFolder(targetFilePath);
          await shell.openExternal('https://drive.google.com/drive/my-drive');
          return {
            saved: true,
            mode: 'drive_web',
            filePath: targetFilePath,
          };
        }

        return {
          saved: true,
          mode: 'drive_folder',
          filePath: targetFilePath,
          driveFolder: path.dirname(targetFilePath),
        };
      } catch (err) {
        return {
          saved: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  );

  ipcMain.handle('gdrive:open-url', async (_event, target) => {
    const allowedUrls = {
      drive: 'https://drive.google.com/drive/my-drive',
      sheets: 'https://sheets.google.com/create',
    };
    const url = allowedUrls[target] || allowedUrls.drive;
    await shell.openExternal(url);
    return { ok: true };
  });

  ipcMain.handle('gdrive:auto-save-silent', async (_event, { defaultFilename, content }) => {
    try {
      const driveInfo = detectLocalGoogleDriveFolder();
      if (!driveInfo.activeFolder) {
        return { saved: false, error: 'No local Google Drive folder configured' };
      }
      const safeName =
        typeof defaultFilename === 'string' && defaultFilename.trim()
          ? path.basename(defaultFilename.trim())
          : 'training-attendance.xls';
      const filePath = path.join(driveInfo.activeFolder, safeName);
      await fs.promises.writeFile(filePath, String(content ?? ''), 'utf8');
      return { saved: true, filePath };
    } catch (err) {
      return { saved: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('gdrive:post-webhook', async (_event, { webhookUrl, jsonBody }) => {
    try {
      const trimmed = typeof webhookUrl === 'string' ? webhookUrl.trim() : '';
      if (
        !/^https:\/\/script\.google(?:usercontent)?\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec(?:\?.*)?$/i.test(
          trimmed
        )
      ) {
        return { ok: false, error: 'Only verified https://script.google.com/macros/s/.../exec URLs are allowed.' };
      }
      const res = await fetch(trimmed, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: String(jsonBody ?? '{}'),
        redirect: 'follow',
      });
      return { ok: res.ok || res.status === 302, status: res.status };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(
    'export:save-pdf',
    async (_event, { defaultFilename, landscape, saveToGoogleDrive }) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { saved: false, error: 'Window unavailable' };
      }
      try {
        const safeName =
          typeof defaultFilename === 'string' && defaultFilename.trim()
            ? path.basename(defaultFilename.trim())
            : 'training-roster.pdf';

        let targetPath = '';
        if (saveToGoogleDrive) {
          const driveInfo = detectLocalGoogleDriveFolder();
          if (driveInfo.activeFolder) {
            targetPath = path.join(driveInfo.activeFolder, safeName);
          }
        }

        if (!targetPath) {
          const driveInfo = detectLocalGoogleDriveFolder();
          const saveRes = await dialog.showSaveDialog(mainWindow, {
            title: 'Save Official PDF Document',
            defaultPath: path.join(
              driveInfo.activeFolder || app.getPath('documents'),
              safeName
            ),
            filters: [{ name: 'PDF Document (.pdf)', extensions: ['pdf'] }],
          });
          if (saveRes.canceled || !saveRes.filePath) {
            return { saved: false, cancelled: true };
          }
          targetPath = saveRes.filePath;
        }

        const pdfBuffer = await mainWindow.webContents.printToPDF({
          printBackground: true,
          landscape: Boolean(landscape),
          pageSize: 'Letter',
        });
        await fs.promises.writeFile(targetPath, pdfBuffer);
        shell.showItemInFolder(targetPath);
        return { saved: true, filePath: targetPath };
      } catch (err) {
        return { saved: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );
}

pendingLaunchAction = parseJumpListArgs(process.argv);

// Single-instance lock so double-clicking Desktop/Start Menu shortcut focuses the existing session
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const jumpCmd = parseJumpListArgs(argv);
    if (mainWindow) {
      mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      if (jumpCmd) {
        dispatchAppCommand(jumpCmd);
      }
    }
  });

  app.whenReady().then(() => {
    setupWindowsJumpList();
    setupMenu();
    setupIpc();
    setupTray();
    createWindow();

    // Auto-start Windows PC/SC Smart Card (Contact USB CAC + Contactless NFC) listener
    // and local Phone-to-EXE companion listener on launch!
    if (process.platform === 'win32' && nfcBridge) {
      nfcBridge.start('').catch(() => {});
    }
    if (phoneBridge) {
      phoneBridge.start().catch(() => {});
    }
  });

  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU' && mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.reload();
      } catch {
        // ignore
      }
    }
  });

  app.on('before-quit', async () => {
    isQuitting = true;
    if (scannerBridge) {
      await scannerBridge.stop();
    }
    if (nfcBridge) {
      await nfcBridge.stop();
    }
    if (phoneBridge) {
      await phoneBridge.stop();
    }
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });

  app.on('window-all-closed', async () => {
    if (scannerBridge) {
      await scannerBridge.stop();
    }
    if (nfcBridge) {
      await nfcBridge.stop();
    }
    if (phoneBridge) {
      await phoneBridge.stop();
    }
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
