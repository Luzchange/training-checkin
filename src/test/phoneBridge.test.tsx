import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'module';
import {
  encodeQrMatrix,
  normalizeServerUrl,
  parsePhonePairingQr,
  sanitizeOutgoingDisplayName,
} from '../services/phoneCompanionService';
import { parseBarcodePayload } from '../services/barcodeParser';

const requireCjs = createRequire(import.meta.url);
const {
  PhoneCompanionBridge,
  sanitizeIncomingDisplayName,
} = requireCjs('../../electron/phoneBridge.cjs');

describe('Phone-to-EXE Local LAN / Hotspot Companion Bridge (Name-Only)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let activeBridge: any = null;

  afterEach(async () => {
    if (activeBridge) {
      await activeBridge.stop();
      activeBridge = null;
    }
  });

  it('parses APK pairing QR codes and HTTPS browser pairing QR URLs cleanly', () => {
    expect(parsePhonePairingQr('CHECKIN_PAIR|http://192.168.1.42:8787|654321')).toEqual({
      serverUrl: 'http://192.168.1.42:8787',
      pin: '654321',
    });

    expect(parsePhonePairingQr('https://10.0.0.15:8443/?remote=1&pin=112233')).toEqual({
      serverUrl: 'https://10.0.0.15:8443',
      pin: '112233',
    });

    expect(
      parsePhonePairingQr('https://192.168.1.152:8443/?remote=1&pin=644039&httpPort=8787')
    ).toEqual({
      serverUrl: 'http://192.168.1.152:8787',
      pin: '644039',
    });

    // Multi-adapter PC QR codes expose all candidate LAN IPv4 addresses for parallel probing
    expect(
      parsePhonePairingQr(
        'CHECKIN_PAIR|http://192.168.56.1:8787,http://192.168.1.152:8787|644039'
      )
    ).toEqual({
      serverUrl: 'http://192.168.56.1:8787',
      candidateUrls: ['http://192.168.56.1:8787', 'http://192.168.1.152:8787'],
      pin: '644039',
    });

    expect(parsePhonePairingQr('RANDOM_QR_CODE')).toBeNull();
    expect(normalizeServerUrl('192.168.1.42')).toBe('http://192.168.1.42:8787');
    expect(normalizeServerUrl('192.168.1.42:8788/')).toBe('http://192.168.1.42:8788');
  });

  it('encodes pairing QR matrix via built-in ZXing QRCodeWriter without extra dependencies', () => {
    const qr = encodeQrMatrix('CHECKIN_PAIR|http://192.168.1.25:8787|123456');
    expect(qr).not.toBeNull();
    expect(qr!.size).toBeGreaterThan(20);
    expect(qr!.modules.some((row) => row.some(Boolean))).toBe(true);
  });

  it('enforces strict Name-Only sanitization and blocks any EDIPI / ID numbers from entering .exe', () => {
    expect(sanitizeIncomingDisplayName('GAKURIA, MARTIN G')).toBe('GAKURIA, MARTIN G');
    expect(sanitizeIncomingDisplayName("o'connor, mary-jane")).toBe("O'CONNOR, MARY-JANE");
    expect(sanitizeOutgoingDisplayName('DOE, JOHN A')).toBe('DOE, JOHN A');

    // Rejects any payload containing EDIPI / SSN / multi-digit numbers or raw barcode strings
    expect(sanitizeIncomingDisplayName('GAKURIA.MARTIN.1234567890')).toBeNull();
    expect(sanitizeIncomingDisplayName('N123456D1234567JOHN')).toBeNull();
    expect(sanitizeIncomingDisplayName('ANSI 636014080002DL')).toBeNull();
  });

  it('parses Air-Gapped Phone Name-Only QR Relay strings in barcodeParser', () => {
    const res = parseBarcodePayload('CHECKIN:GAKURIA:MARTIN:G');
    expect(res.status).toBe('success');
    expect(res.displayName).toBe('GAKURIA, MARTIN G');
    expect(res.unit).toBeUndefined();
  });

  it('pairs over HTTP with 6-digit PIN, receives Name-Only CAC scans, and rejects wrong PIN or EDIPI data', async () => {
    const receivedScans: Array<{ displayName: string; receivedAt: string }> = [];
    activeBridge = new PhoneCompanionBridge({
      distDir: '',
      onPhoneScan: (ev: { displayName: string; receivedAt: string }) => receivedScans.push(ev),
      onStatusChange: () => {},
    });

    const status = await activeBridge.start();
    expect(status.state).toBe('running');
    expect(status.httpPort).toBeGreaterThan(0);
    expect(status.pin).toMatch(/^\d{6}$/);

    const baseUrl = `http://127.0.0.1:${status.httpPort}`;

    // 1. Reject invalid PIN
    const badPing = await fetch(`${baseUrl}/api/ping?pin=000000`);
    expect(badPing.status).toBe(401);

    // 2. Accept valid PIN handshake
    const goodPing = await fetch(`${baseUrl}/api/ping?pin=${status.pin}`);
    expect(goodPing.status).toBe(200);
    const pingJson = await goodPing.json();
    expect(pingJson.ok).toBe(true);
    expect(pingJson.mode).toBe('name_only');

    // 3. Reject scan containing numeric EDIPI
    const edipiAttempt = await fetch(`${baseUrl}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: status.pin, displayName: 'DOE, JOHN 1234567890' }),
    });
    expect(edipiAttempt.status).toBe(422);
    expect(receivedScans).toHaveLength(0);

    // 4. Accept valid Name-Only scan and deliver straight to .exe callback (including viaNfc flag)
    const validScan = await fetch(`${baseUrl}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: status.pin, displayName: 'GAKURIA, MARTIN G', viaNfc: true }),
    });
    expect(validScan.status).toBe(200);
    const scanJson = await validScan.json();
    expect(scanJson.ok).toBe(true);
    expect(scanJson.displayName).toBe('GAKURIA, MARTIN G');
    expect(scanJson.viaNfc).toBe(true);
    expect(receivedScans).toHaveLength(1);
    expect(receivedScans[0].displayName).toBe('GAKURIA, MARTIN G');
    expect((receivedScans[0] as unknown as { viaNfc?: boolean }).viaNfc).toBe(true);
  });
});
