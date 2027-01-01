import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  isContactlessReaderName,
  selectPreferredNfcReader,
  parsePivSubjectCn,
  parseNfcNdefText,
  parseNfcCardEvent,
  NfcCardEvent,
} from '../services/nfcParser';
import { createSyntheticCac89String } from '../services/barcodeParser';
import { NfcScanner } from '../components/NfcScanner';
import { BarcodeParseResult } from '../types';
import { DesktopBridgeApi } from '../types/desktop';

describe('Windows Smart Card & Contactless NFC PC/SC Parser', () => {
  it('identifies contactless NFC readers and prioritizes active/contactless readers cleanly', () => {
    expect(isContactlessReaderName('Windows Contactless Reader 0')).toBe(true);
    expect(isContactlessReaderName('NXP PN547 NFC Reader 0')).toBe(true);
    expect(isContactlessReaderName('Identiv uTrust 4701 F CL Reader 0')).toBe(true);
    expect(isContactlessReaderName('Generic USB Contact Reader 0')).toBe(false);

    const preferred = selectPreferredNfcReader([
      {
        name: 'Generic USB Contact Reader 0',
        isContactless: false,
        cardPresent: false,
      },
      {
        name: 'Windows Contactless NFC Reader 0',
        isContactless: true,
        cardPresent: false,
      },
    ]);
    expect(preferred).toBe('Windows Contactless NFC Reader 0');
  });

  it('parses DoD CAC / PIV X.509 Subject CN and strips numeric EDIPI immediately', () => {
    const res1 = parsePivSubjectCn('GAKURIA.MARTIN.G.1234567890');
    expect(res1.status).toBe('success');
    expect(res1.displayName).toBe('GAKURIA, MARTIN G');
    expect(JSON.stringify(res1)).not.toContain('1234567890');

    const res2 = parsePivSubjectCn("CN=O'CONNOR.MARY-JANE.0987654321, OU=USA, O=U.S. Government");
    expect(res2.status).toBe('success');
    expect(res2.displayName).toBe("O'CONNOR, MARY-JANE");
    expect(JSON.stringify(res2)).not.toContain('0987654321');

    const res3 = parsePivSubjectCn('SMITH.JANE.MARIE.1122334455');
    expect(res3.status).toBe('success');
    expect(res3.displayName).toBe('SMITH, JANE M');
  });

  it('handles generational suffixes in PIV CN', () => {
    const r = parsePivSubjectCn('SMITH.JOHN.A.JR.1234567890');
    expect(r.status).toBe('success');
    expect(r.displayName).toBe('SMITH JR, JOHN A');
    expect(JSON.stringify(r)).not.toContain('1234567890');
  });

  it('safely rejects malformed or non-name PIV subjects', () => {
    expect(parsePivSubjectCn('').status).toBe('malformed');
    expect(parsePivSubjectCn('DEVICE-CERT-99412').status).toBe('unsupported');
  });

  it('parses NDEF Text badge payloads cleanly', () => {
    const resStructured = parseNfcNdefText('CHECKIN:CONNOR:SARAH:T:1st Cyber Bde');
    expect(resStructured.status).toBe('success');
    expect(resStructured.displayName).toBe('CONNOR, SARAH T');
    expect(resStructured.unit).toBeUndefined();

    const resComma = parseNfcNdefText('VANCE, ELENA K');
    expect(resComma.status).toBe('success');
    expect(resComma.displayName).toBe('VANCE, ELENA K');

    const resCac = parseNfcNdefText(createSyntheticCac89String('ALEX', 'RIVERA', 'J', 'N'));
    expect(resCac.status).toBe('success');
    expect(resCac.displayName).toBe('RIVERA, ALEX J');

    expect(parseNfcNdefText('https://example.com/random').status).toBe('unsupported');
  });

  it('handles unsupported contactless card taps without fabricating names', () => {
    const res = parseNfcCardEvent({
      kind: 'unsupported_card',
      readerName: 'USB Smart Card Reader 0',
      receivedAt: new Date().toISOString(),
    });
    expect(res.status).toBe('unsupported');
    expect(res.displayName).toBeUndefined();
    expect(res.errorMessage).toContain('USB Smart Card Reader 0');
  });
});

describe('NfcScanner Component (Universal Windows Smart Card / NFC Integration)', () => {
  afterEach(() => {
    delete window.desktopBridge;
    delete window.AndroidNfcBridge;
  });

  it('supports Native Android Hardware NFC (AndroidNfcBridge) and marks scans as Scanned with NFC', async () => {
    const setReaderActive = vi.fn();
    window.AndroidNfcBridge = {
      isNfcSupported: () => true,
      isNfcEnabled: () => true,
      setReaderActive,
    };

    const results: BarcodeParseResult[] = [];
    render(
      <NfcScanner
        onScanResult={(res) => results.push(res)}
        onOpenManualEntry={() => {}}
        feedbackOptions={{ soundEnabled: true, vibrationEnabled: false }}
        onToggleFeedback={() => {}}
        isPaused={false}
      />
    );

    expect(screen.getByText(/Android NFC CAC \/ Badge Reader/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Scanned with NFC/i).length).toBeGreaterThan(0);
    expect(setReaderActive).toHaveBeenCalledWith(true);

    act(() => {
      window.dispatchEvent(
        new CustomEvent('androidNfcCard', {
          detail: {
            kind: 'piv_cn',
            readerName: 'Android NFC',
            subjectCn: 'GAKURIA.MARTIN.G',
            cardType: 'PIV / CAC (Contactless NFC)',
          },
        })
      );
    });

    await waitFor(() => {
      expect(results).toHaveLength(1);
    });
    expect(results[0].status).toBe('success');
    expect(results[0].displayName).toBe('GAKURIA, MARTIN G');
    expect(results[0].sourceType).toBe('nfc');
  });

  it('detects Windows Smart Card / NFC reader, starts listener, and processes PIV/CAC card cleanly', async () => {
    let cardListener: ((ev: NfcCardEvent) => void) | null = null;
    const scReader = {
      name: 'Windows Smart Card / NFC Reader 0',
      isContactless: true,
      cardPresent: false,
    };

    const startNfcMock = vi.fn().mockResolvedValue({
      state: 'listening',
      readers: [scReader],
      selectedReader: scReader.name,
      message: 'Listening on 1 Windows Smart Card / NFC reader(s).',
    });

    const mockBridge: DesktopBridgeApi = {
      isDesktop: true,
      platform: 'win32',
      appVersion: '1.0.0',
      selectScannerExe: vi.fn().mockResolvedValue(null),
      selectWatchFile: vi.fn().mockResolvedValue(null),
      detectBundledScanners: vi.fn().mockResolvedValue([]),
      loadScannerConfig: vi.fn().mockResolvedValue({
        exePath: '',
        args: '',
        watchFilePath: '',
        clearWatchFileAfterRead: true,
        watchClipboard: false,
        clearClipboardAfterRead: true,
        autoStartOnLaunch: false,
      }),
      saveScannerConfig: vi.fn().mockImplementation(async (cfg) => cfg),
      startExternalScanner: vi.fn().mockResolvedValue({
        state: 'idle',
        fileWatcherActive: false,
        clipboardWatcherActive: false,
      }),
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
      onScanPayload: vi.fn().mockReturnValue(() => {}),
      onStatusChange: vi.fn().mockReturnValue(() => {}),
      saveCsvFile: vi.fn().mockResolvedValue({ saved: true }),
      listNfcReaders: vi.fn().mockResolvedValue([scReader]),
      startNfcReader: startNfcMock,
      stopNfcReader: vi.fn().mockResolvedValue({
        state: 'idle',
        readers: [scReader],
        selectedReader: scReader.name,
      }),
      getNfcStatus: vi.fn().mockResolvedValue({
        state: 'idle',
        readers: [scReader],
        selectedReader: scReader.name,
      }),
      onNfcCard: vi.fn().mockImplementation((cb) => {
        cardListener = cb;
        return () => {
          cardListener = null;
        };
      }),
      onNfcStatusChange: vi.fn().mockReturnValue(() => {}),
    };

    window.desktopBridge = mockBridge;

    const results: BarcodeParseResult[] = [];
    render(
      <NfcScanner
        onScanResult={(res) => results.push(res)}
        onOpenManualEntry={() => {}}
        feedbackOptions={{ soundEnabled: true, vibrationEnabled: false }}
        onToggleFeedback={() => {}}
        isPaused={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Reader Ready/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Start Smart Card \/ NFC Listener/i }));
    await waitFor(() => {
      expect(startNfcMock).toHaveBeenCalledWith('Windows Smart Card / NFC Reader 0');
    });

    expect(cardListener).not.toBeNull();
    act(() => {
      cardListener!({
        kind: 'piv_cn',
        readerName: 'Windows Smart Card / NFC Reader 0',
        subjectCn: 'GAKURIA.MARTIN.G',
        cardType: 'PIV / CAC (Smart Card)',
        receivedAt: new Date().toISOString(),
      });
    });

    await waitFor(() => {
      expect(results).toHaveLength(1);
    });
    expect(results[0].status).toBe('success');
    expect(results[0].displayName).toBe('GAKURIA, MARTIN G');
  });
});
