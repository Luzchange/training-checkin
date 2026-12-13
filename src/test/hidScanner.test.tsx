import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  HidBurstTracker,
  hashPayloadForDebounce,
  parseCliArgsString,
} from '../services/hidScanner';
import { createSyntheticCac89String } from '../services/barcodeParser';
import { HardwareScanner } from '../components/HardwareScanner';
import { BarcodeParseResult } from '../types';
import { DesktopBridgeApi, DesktopScanEvent } from '../types/desktop';

describe('HID Keyboard-Wedge Scanner Utilities', () => {
  it('captures rapid HID barcode burst ending with Enter', () => {
    const received: string[] = [];
    const tracker = new HidBurstTracker({
      onPayload: (p) => received.push(p),
    });

    const payload = createSyntheticCac89String('MARTIN G', 'GAKURIA', ' ', 'A');
    let t = 1000;
    for (const ch of payload) {
      tracker.handleKey(ch, t);
      t += 12; // 12ms typical USB HID scanner cadence
    }

    const consumed = tracker.handleKey('Enter', t + 10);
    expect(consumed).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]).toBe(payload);
    expect(tracker.getPendingLength()).toBe(0);
  });

  it('ignores slow human typing and resets buffer cleanly', () => {
    const received: string[] = [];
    const tracker = new HidBurstTracker({
      onPayload: (p) => received.push(p),
    });

    const text = 'THIS_IS_SLOW_HUMAN_TYPING_12345';
    let t = 1000;
    for (const ch of text) {
      tracker.handleKey(ch, t);
      t += 220; // human typing cadence > 100ms
    }

    const consumed = tracker.handleKey('Enter', t + 220);
    expect(consumed).toBe(false);
    expect(received).toHaveLength(0);
  });

  it('auto-flushes 88/89-character HID burst when scanner omits Enter suffix', () => {
    const received: string[] = [];
    const tracker = new HidBurstTracker({
      onPayload: (p) => received.push(p),
    });

    const payload = createSyntheticCac89String('SARAH', 'CONNOR', 'T', 'F');
    let t = 5000;
    for (const ch of payload) {
      tracker.handleKey(ch, t);
      t += 10;
    }

    expect(tracker.flushIfComplete()).toBe(true);
    expect(received).toEqual([payload]);
    expect(tracker.getPendingLength()).toBe(0);
  });

  it('hashes payloads consistently without exposing raw text', () => {
    const payload = createSyntheticCac89String('JANE', 'SMITH', 'A', 'N');
    const h1 = hashPayloadForDebounce(payload);
    const h2 = hashPayloadForDebounce(payload);
    expect(h1).toBe(h2);
    expect(h1).not.toContain('SMITH');
    expect(h1).not.toContain('JANE');
  });

  it('parses CLI arguments safely including quoted paths with spaces', () => {
    expect(parseCliArgsString('')).toEqual([]);
    expect(parseCliArgsString('--stdout --port COM3')).toEqual(['--stdout', '--port', 'COM3']);
    expect(parseCliArgsString('--out "C:\\Program Files\\Scan Data\\out.txt" -v')).toEqual([
      '--out',
      'C:\\Program Files\\Scan Data\\out.txt',
      '-v',
    ]);
  });
});

describe('HardwareScanner Component', () => {
  afterEach(() => {
    delete window.desktopBridge;
  });

  it('parses masked direct scanner input on Enter and immediately clears the input field', () => {
    const results: BarcodeParseResult[] = [];
    render(
      <HardwareScanner
        onScanResult={(res) => results.push(res)}
        onOpenManualEntry={() => {}}
        feedbackOptions={{ soundEnabled: true, vibrationEnabled: false }}
        onToggleFeedback={() => {}}
        isPaused={false}
      />
    );

    const input = screen.getByLabelText(/Direct barcode scanner input/i) as HTMLInputElement;
    expect(input.type).toBe('password');

    const payload = createSyntheticCac89String('MARTIN G', 'GAKURIA', ' ', 'A');
    fireEvent.change(input, { target: { value: payload } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(input.value).toBe('');
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('success');
    expect(results[0].displayName).toBe('GAKURIA, MARTIN G');
  });

  it('connects to window.desktopBridge and ingests external scanner .exe payloads', async () => {
    let scanListener: ((ev: DesktopScanEvent) => void) | null = null;
    const startMock = vi.fn().mockResolvedValue({
      state: 'running',
      pid: 4321,
      exeName: 'MyScanner.exe',
      fileWatcherActive: false,
      clipboardWatcherActive: false,
      message: 'Running MyScanner.exe (PID 4321)',
    });

    const mockBridge: DesktopBridgeApi = {
      isDesktop: true,
      platform: 'win32',
      appVersion: '1.0.0',
      selectScannerExe: vi.fn().mockResolvedValue('C:\\Tools\\MyScanner.exe'),
      selectWatchFile: vi.fn().mockResolvedValue(null),
      detectBundledScanners: vi.fn().mockResolvedValue(['C:\\App\\scanner\\MyScanner.exe']),
      loadScannerConfig: vi.fn().mockResolvedValue({
        exePath: 'C:\\Tools\\MyScanner.exe',
        args: '--stdout',
        watchFilePath: '',
        clearWatchFileAfterRead: true,
        watchClipboard: false,
        clearClipboardAfterRead: true,
        autoStartOnLaunch: false,
      }),
      saveScannerConfig: vi.fn().mockImplementation(async (cfg) => cfg),
      startExternalScanner: startMock,
      stopExternalScanner: vi.fn().mockResolvedValue({
        state: 'stopped',
        fileWatcherActive: false,
        clipboardWatcherActive: false,
      }),
      getExternalScannerStatus: vi.fn().mockResolvedValue({
        state: 'idle',
        fileWatcherActive: false,
        clipboardWatcherActive: false,
      }),
      onScanPayload: vi.fn().mockImplementation((cb) => {
        scanListener = cb;
        return () => {
          scanListener = null;
        };
      }),
      onStatusChange: vi.fn().mockReturnValue(() => {}),
      saveCsvFile: vi.fn().mockResolvedValue({ saved: true }),
      listNfcReaders: vi.fn().mockResolvedValue([]),
      startNfcReader: vi.fn().mockResolvedValue({ state: 'listening', readers: [], selectedReader: '' }),
      stopNfcReader: vi.fn().mockResolvedValue({ state: 'idle', readers: [], selectedReader: '' }),
      getNfcStatus: vi.fn().mockResolvedValue({ state: 'idle', readers: [], selectedReader: '' }),
      onNfcCard: vi.fn().mockReturnValue(() => {}),
      onNfcStatusChange: vi.fn().mockReturnValue(() => {}),
    };

    window.desktopBridge = mockBridge;

    const results: BarcodeParseResult[] = [];
    render(
      <HardwareScanner
        onScanResult={(res) => results.push(res)}
        onOpenManualEntry={() => {}}
        feedbackOptions={{ soundEnabled: true, vibrationEnabled: false }}
        onToggleFeedback={() => {}}
        isPaused={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue('C:\\Tools\\MyScanner.exe')).toBeInTheDocument();
    });

    // Launch button triggers startExternalScanner
    fireEvent.click(screen.getByRole('button', { name: /Launch \/ Connect Scanner Bridge/i }));
    await waitFor(() => {
      expect(startMock).toHaveBeenCalledTimes(1);
    });

    // Simulate stdout barcode line emitted by the external .exe
    const aimPayload = `]L0${createSyntheticCac89String('ELENA', 'VANCE', 'K', 'F')}`;
    expect(scanListener).not.toBeNull();
    act(() => {
      scanListener!({
        payload: aimPayload,
        source: 'external_stdout',
        receivedAt: new Date().toISOString(),
      });
    });

    await waitFor(() => {
      expect(results).toHaveLength(1);
    });
    expect(results[0].status).toBe('success');
    expect(results[0].displayName).toBe('VANCE, ELENA K');
  });
});
