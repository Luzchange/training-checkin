/**
 * Type definitions for the Windows Desktop (Electron) Shell & Scanner Bridge.
 * Exposed safely via contextBridge on window.desktopBridge when running
 * inside the installed or portable Windows Check-in application.
 */

import { NfcCardEvent, NfcReaderInfo, NfcStatus } from '../services/nfcParser';
import { PhoneBridgeStatus, PhoneScanEvent } from '../services/phoneCompanionService';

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
  googleDriveFolder?: string;
}

export interface GoogleDriveInfo {
  detectedPath: string;
  savedFolder: string;
  activeFolder: string;
}

export interface GoogleDriveSaveResult {
  saved: boolean;
  mode?: 'drive_folder' | 'drive_web';
  filePath?: string;
  driveFolder?: string;
  cancelled?: boolean;
  error?: string;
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
  | 'scanner-phone'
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
  toggleMaximize?: () => Promise<DesktopAppInfo>;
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

  // Office Google Drive Roster Integration & Native PDF Export
  getGoogleDriveInfo?: () => Promise<GoogleDriveInfo>;
  selectGoogleDriveFolder?: () => Promise<GoogleDriveInfo>;
  saveRosterToGoogleDrive?: (options: {
    defaultFilename: string;
    content: string;
    openDriveWeb?: boolean;
    revealInExplorer?: boolean;
  }) => Promise<GoogleDriveSaveResult>;
  openGoogleWorkspaceUrl?: (target: 'drive' | 'sheets') => Promise<{ ok: boolean }>;
  autoSaveRosterSilent?: (
    defaultFilename: string,
    content: string
  ) => Promise<{ saved: boolean; filePath?: string; error?: string }>;
  postGoogleSheetsWebhook?: (
    webhookUrl: string,
    jsonBody: string
  ) => Promise<{ ok: boolean; status?: number; error?: string }>;
  savePdfFile?: (options: {
    defaultFilename: string;
    landscape?: boolean;
    saveToGoogleDrive?: boolean;
  }) => Promise<SaveCsvResult>;

  // Windows PC/SC Smart Card & NFC Reader Bridge
  listNfcReaders: () => Promise<NfcReaderInfo[]>;
  startNfcReader: (readerFilter?: string) => Promise<NfcStatus>;
  stopNfcReader: () => Promise<NfcStatus>;
  getNfcStatus: () => Promise<NfcStatus>;
  onNfcCard: (callback: (event: NfcCardEvent) => void) => () => void;
  onNfcStatusChange: (callback: (status: NfcStatus) => void) => () => void;

  // Phone-to-EXE Local LAN / Hotspot Scanner Bridge
  getPhoneBridgeStatus?: () => Promise<PhoneBridgeStatus>;
  startPhoneBridge?: () => Promise<PhoneBridgeStatus>;
  stopPhoneBridge?: () => Promise<PhoneBridgeStatus>;
  regeneratePhonePin?: () => Promise<PhoneBridgeStatus>;
  setPhonePrimaryIp?: (ip: string) => Promise<PhoneBridgeStatus>;
  checkPhoneFirewall?: () => Promise<{ allowed: boolean }>;
  allowPhoneFirewall?: () => Promise<{ ok: boolean; error?: string }>;
  onPhoneScan?: (callback: (event: PhoneScanEvent) => void) => () => void;
  onPhoneStatusChange?: (callback: (status: PhoneBridgeStatus) => void) => () => void;
}

export interface AndroidNfcBridgeApi {
  isNfcSupported: () => boolean;
  isNfcEnabled: () => boolean;
  setReaderActive: (active: boolean) => void;
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridgeApi;
    AndroidNfcBridge?: AndroidNfcBridgeApi;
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
