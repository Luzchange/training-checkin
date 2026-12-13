/**
 * Type definitions for the Windows Desktop (Electron) Shell & Scanner Bridge.
 * Exposed safely via contextBridge on window.desktopBridge when running
 * inside the installed or portable Windows Check-in application.
 */

import { NfcCardEvent, NfcReaderInfo, NfcStatus } from '../services/nfcParser';

export type ExternalScannerState = 'idle' | 'running' | 'stopped' | 'error';

export interface ExternalScannerConfig {
  exePath: string;
  args: string;
  watchFilePath: string;
  clearWatchFileAfterRead: boolean;
  watchClipboard: boolean;
  clearClipboardAfterRead: boolean;
  autoStartOnLaunch: boolean;
}

export interface ExternalScannerStatus {
  state: ExternalScannerState;
  pid?: number;
  exeName?: string;
  message?: string;
  fileWatcherActive: boolean;
  clipboardWatcherActive: boolean;
}

export type DesktopScanSource = 'external_stdout' | 'watch_file' | 'clipboard';

export interface DesktopScanEvent {
  payload: string;
  source: DesktopScanSource;
  receivedAt: string;
}

export interface SaveCsvResult {
  saved: boolean;
  filePath?: string;
  cancelled?: boolean;
  error?: string;
}

export interface DesktopAppPrefs {
  alwaysOnTop: boolean;
  minimizeToTray: boolean;
  launchAtLogin: boolean;
}

export interface DesktopAppInfo {
  appName: string;
  appVersion: string;
  platform: string;
  installMode: 'installed' | 'portable';
  exePath: string;
  desktopShortcutExists: boolean;
  startMenuShortcutExists: boolean;
  desktopShortcutPath: string;
  startMenuShortcutPath: string;
  isMaximized: boolean;
  isFullScreen: boolean;
  prefs: DesktopAppPrefs;
}

export interface ShortcutCreationResult {
  ok: boolean;
  shortcutPath?: string;
  location?: 'desktop' | 'startMenu';
  error?: string;
  appInfo: DesktopAppInfo;
}

export interface AllShortcutsResult {
  ok: boolean;
  desktop: { ok: boolean; shortcutPath?: string; error?: string };
  startMenu: { ok: boolean; shortcutPath?: string; error?: string };
  appInfo: DesktopAppInfo;
}

export type DesktopCommand =
  | 'new-session'
  | 'open-export'
  | 'scanner-camera'
  | 'scanner-hardware'
  | 'scanner-nfc'
  | 'manual-entry'
  | 'open-desktop-settings'
  | 'open-privacy-settings';

export interface DesktopBridgeApi {
  isDesktop: true;
  platform: string;
  appVersion: string;

  // Windows App Integration, Shortcuts & Preferences
  getDesktopAppInfo?: () => Promise<DesktopAppInfo>;
  createShortcut?: (location: 'desktop' | 'startMenu') => Promise<ShortcutCreationResult>;
  createAllShortcuts?: () => Promise<AllShortcutsResult>;
  updateDesktopPrefs?: (prefs: Partial<DesktopAppPrefs>) => Promise<DesktopAppInfo>;
  toggleFullScreen?: () => Promise<DesktopAppInfo>;
  setUnsavedAttendeeGuard?: (count: number) => Promise<boolean>;
  onDesktopCommand?: (callback: (command: DesktopCommand) => void) => () => void;
  onShortcutInfoUpdated?: (callback: (info: DesktopAppInfo) => void) => () => void;

  selectScannerExe: () => Promise<string | null>;
  selectWatchFile: () => Promise<string | null>;
  detectBundledScanners: () => Promise<string[]>;
  loadScannerConfig: () => Promise<ExternalScannerConfig>;
  saveScannerConfig: (config: ExternalScannerConfig) => Promise<ExternalScannerConfig>;
  startExternalScanner: (config: ExternalScannerConfig) => Promise<ExternalScannerStatus>;
  stopExternalScanner: () => Promise<ExternalScannerStatus>;
  getExternalScannerStatus: () => Promise<ExternalScannerStatus>;
  onScanPayload: (callback: (event: DesktopScanEvent) => void) => () => void;
  onStatusChange: (callback: (status: ExternalScannerStatus) => void) => () => void;
  saveCsvFile: (defaultFilename: string, csvContent: string) => Promise<SaveCsvResult>;

  // Panasonic FZ-M1 / Windows PC/SC NFC Reader Bridge
  listNfcReaders: () => Promise<NfcReaderInfo[]>;
  startNfcReader: (readerFilter?: string) => Promise<NfcStatus>;
  stopNfcReader: () => Promise<NfcStatus>;
  getNfcStatus: () => Promise<NfcStatus>;
  onNfcCard: (callback: (event: NfcCardEvent) => void) => () => void;
  onNfcStatusChange: (callback: (status: NfcStatus) => void) => () => void;
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridgeApi;
  }
}

export const DEFAULT_EXTERNAL_SCANNER_CONFIG: ExternalScannerConfig = {
  exePath: '',
  args: '',
  watchFilePath: '',
  clearWatchFileAfterRead: true,
  watchClipboard: false,
  clearClipboardAfterRead: true,
  autoStartOnLaunch: false,
};
