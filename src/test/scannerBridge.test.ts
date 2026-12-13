import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { createSyntheticCac89String } from '../services/barcodeParser';

const require = createRequire(import.meta.url);
const {
  ExternalScannerBridge,
  parseCliArgsString,
  looksLikeBarcodePayload,
  detectBundledScanners,
} = require('../../electron/scannerBridge.cjs');

describe('Electron ExternalScannerBridge', () => {
  const tempDirs: string[] = [];

  const makeTempDir = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkin-bridge-test-'));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  });

  it('parses CLI arguments without shell expansion', () => {
    expect(parseCliArgsString('--mode hid --file "C:\\Scan Logs\\out.txt"')).toEqual([
      '--mode',
      'hid',
      '--file',
      'C:\\Scan Logs\\out.txt',
    ]);
  });

  it('validates plausible barcode payloads for clipboard bridge filtering', () => {
    const valid89 = createSyntheticCac89String('MARTIN G', 'GAKURIA', ' ', 'A');
    expect(looksLikeBarcodePayload(valid89)).toBe(true);
    expect(looksLikeBarcodePayload(`]L1${valid89}\r\n`)).toBe(true);
    expect(looksLikeBarcodePayload('SYNTHETIC:CAC:DOE:JOHN:A:Army')).toBe(true);
    expect(looksLikeBarcodePayload('112345678901234567')).toBe(true);
    expect(looksLikeBarcodePayload('Hello world, ordinary clipboard text')).toBe(false);
    expect(looksLikeBarcodePayload('')).toBe(false);
  });

  it('auto-detects sidecar .exe files placed in a local scanner/ folder', () => {
    const dir = makeTempDir();
    const scannerDir = path.join(dir, 'scanner');
    fs.mkdirSync(scannerDir);
    const fakeExe = path.join(scannerDir, 'VendorScanner.exe');
    fs.writeFileSync(fakeExe, 'stub');
    fs.writeFileSync(path.join(scannerDir, 'readme.txt'), 'ignore me');

    const detected = detectBundledScanners([dir]);
    expect(detected).toEqual([fakeExe]);
  });

  it('watches a scan output file, emits payloads, and clears the file for privacy', async () => {
    const dir = makeTempDir();
    const watchFile = path.join(dir, 'scan.txt');
    fs.writeFileSync(watchFile, '', 'utf8');

    const received: Array<{ payload: string; source: string }> = [];
    const bridge = new ExternalScannerBridge({
      onScanPayload: (ev: { payload: string; source: string }) => received.push(ev),
      onStatusChange: () => {},
    });

    const status = await bridge.start({
      exePath: '',
      args: '',
      watchFilePath: watchFile,
      clearWatchFileAfterRead: true,
      watchClipboard: false,
      clearClipboardAfterRead: true,
      autoStartOnLaunch: false,
    });

    expect(status.state).toBe('running');
    expect(status.fileWatcherActive).toBe(true);

    const payload = createSyntheticCac89String('ALICE', 'MERCER', 'M', 'F');
    fs.writeFileSync(watchFile, `${payload}\r\n`, 'utf8');

    await new Promise((r) => setTimeout(r, 700));

    await bridge.stop();

    expect(received.length).toBeGreaterThanOrEqual(1);
    expect(received[0].source).toBe('watch_file');
    expect(received[0].payload).toBe(payload);
    // File was truncated for privacy
    expect(fs.readFileSync(watchFile, 'utf8')).toBe('');
  });

  it('rejects non-.exe paths cleanly without spawning a shell', async () => {
    const dir = makeTempDir();
    const badFile = path.join(dir, 'script.bat');
    fs.writeFileSync(badFile, 'echo hi');

    const bridge = new ExternalScannerBridge({
      onScanPayload: () => {},
      onStatusChange: () => {},
    });

    const status = await bridge.start({
      exePath: badFile,
      args: '',
      watchFilePath: '',
      clearWatchFileAfterRead: true,
      watchClipboard: false,
      clearClipboardAfterRead: true,
      autoStartOnLaunch: false,
    });

    expect(status.state).toBe('error');
    expect(status.message).toContain('.exe');
  });
});
