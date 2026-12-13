/**
 * Type definitions for the Windows Desktop (Electron) Scanner Bridge.
 * Exposed safely via contextBridge on window.desktopBridge only when running
 * inside the portable Windows .exe shell.
 */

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

export interface DesktopBridgeApi {
  isDesktop: true;
  platform: string;
  appVersion: string;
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
