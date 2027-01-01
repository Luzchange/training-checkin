/**
 * Phone-to-EXE Local LAN / Hotspot Companion Service
 *
 * PRIVACY GUARANTEE:
 * - Raw CAC barcodes and ID images are decoded strictly on the phone and discarded on the phone.
 * - ONLY the sanitized cardholder displayName ("LAST, FIRST" or "LAST, FIRST M") + 6-digit PIN
 *   are transmitted over the local LAN / Mobile Hotspot to the paired Windows .exe.
 * - Zero cloud servers, zero internet traffic, zero EDIPI / SSN / DOB transmission.
 */

import { BarcodeFormat, EncodeHintType, QRCodeWriter } from '@zxing/library';

export interface PhoneGateSummary {
  gateLabel: string;
  scansCount: number;
  lastSeenAt: number;
}

export interface PhoneBridgeStatus {
  state: 'idle' | 'running' | 'error';
  pin: string;
  ips: string[];
  primaryIp: string;
  httpPort: number;
  httpsPort: number;
  apkPairPayload: string;
  webScannerUrl: string;
  connectedPhones: number;
  activeGates?: PhoneGateSummary[];
  scansReceived: number;
  lastScanName: string;
  lastScanAt: string;
  message?: string;
}

export interface PhoneScanEvent {
  displayName: string;
  gateLabel?: string;
  receivedAt: string;
}

export interface QrMatrixData {
  size: number;
  modules: boolean[][];
}

/**
 * Generates a 2D boolean QR matrix using @zxing/library's built-in QRCodeWriter (zero extra deps).
 */
export function encodeQrMatrix(content: string): QrMatrixData | null {
  if (!content || !content.trim()) return null;
  try {
    const writer = new QRCodeWriter();
    const hints = new Map<EncodeHintType, unknown>();
    hints.set(EncodeHintType.MARGIN, 2);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const matrix = writer.encode(content, BarcodeFormat.QR_CODE, 0, 0, hints as Map<EncodeHintType, any>);
    const width = matrix.getWidth();
    const height = matrix.getHeight();
    const size = Math.max(width, height);
    const modules: boolean[][] = [];
    for (let y = 0; y < height; y++) {
      const row: boolean[] = [];
      for (let x = 0; x < width; x++) {
        row.push(Boolean(matrix.get(x, y)));
      }
      modules.push(row);
    }
    return { size, modules };
  } catch {
    return null;
  }
}

/**
 * Parses a pairing QR code displayed by the Windows .exe:
 * - Format 1 (Android APK direct HTTP): "CHECKIN_PAIR|http://192.168.1.42:8787|123456"
 * - Format 2 (Web Browser HTTPS URL):   "https://192.168.1.42:8443/?remote=1&pin=123456"
 */
export function parsePhonePairingQr(rawText: string): { serverUrl: string; pin: string } | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();

  if (trimmed.startsWith('CHECKIN_PAIR|')) {
    const parts = trimmed.split('|');
    const url = (parts[1] || '').trim().replace(/\/+$/, '');
    const pin = (parts[2] || '').trim();
    if (/^https?:\/\/[^\s/]+$/i.test(url) && /^\d{6}$/.test(pin)) {
      return { serverUrl: url, pin };
    }
    return null;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const pin = (parsed.searchParams.get('pin') || '').trim();
      const httpPort = (parsed.searchParams.get('httpPort') || '').trim();
      if (/^\d{6}$/.test(pin)) {
        // When scanned inside the native Android APK, prefer direct HTTP port if advertised so no self-signed cert prompt is needed
        if (/^\d{2,5}$/.test(httpPort)) {
          return {
            serverUrl: `http://${parsed.hostname}:${httpPort}`,
            pin,
          };
        }
        return {
          serverUrl: `${parsed.protocol}//${parsed.host}`,
          pin,
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Normalizes a user-typed PC host/IP string (e.g. "192.168.1.42:8787" or "192.168.1.42")
 * into a clean base origin URL ("http://192.168.1.42:8787").
 */
export function normalizeServerUrl(hostInput: string): string {
  const cleaned = (hostInput || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const u = new URL(cleaned);
      return `${u.protocol}//${u.host}`;
    } catch {
      return cleaned;
    }
  }
  const withPort = /:\d+$/.test(cleaned) ? cleaned : `${cleaned}:8787`;
  return `http://${withPort}`;
}

/**
 * Verifies strictly Name-Only formatting on the phone before sending over LAN.
 */
export function sanitizeOutgoingDisplayName(displayName: string): string | null {
  if (!displayName || typeof displayName !== 'string') return null;
  const cleaned = displayName
    .toUpperCase()
    .replace(/[\x00-\x1F\x7F-\x9F]/g, '')
    .replace(/[^A-Z ,.'\-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 80 || !/[A-Z]{2,}/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export async function pingDesktopCompanion(
  serverUrl: string,
  pin: string,
  gateLabel?: string
): Promise<{ ok: boolean; pcName?: string; error?: string }> {
  const base = normalizeServerUrl(serverUrl);
  const cleanPin = (pin || '').trim();
  if (!base || !/^\d{6}$/.test(cleanPin)) {
    return { ok: false, error: 'Enter the PC IP:Port and 6-digit PIN shown in Check-in (.exe).' };
  }

  const gateQuery = gateLabel ? `&gate=${encodeURIComponent(gateLabel.trim().slice(0, 32))}` : '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${base}/api/ping?pin=${encodeURIComponent(cleanPin)}${gateQuery}`, {
      method: 'GET',
      headers: { 'X-Checkin-Pin': cleanPin },
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.error || `PC responded with HTTP ${res.status}.`,
      };
    }
    return {
      ok: true,
      pcName: data.pcName || base,
    };
  } catch {
    return {
      ok: false,
      error:
        'Could not reach Check-in (.exe) on that IP. Confirm your phone and PC are on the same Wi-Fi or Mobile Hotspot and Windows Firewall allows Check-in.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendNameOnlyScanToDesktop(
  serverUrl: string,
  pin: string,
  displayName: string,
  gateLabel?: string
): Promise<{ ok: boolean; displayName?: string; gateLabel?: string; scansReceived?: number; error?: string }> {
  const base = normalizeServerUrl(serverUrl);
  const cleanPin = (pin || '').trim();
  const safeName = sanitizeOutgoingDisplayName(displayName);

  if (!safeName) {
    return { ok: false, error: 'Invalid cardholder name.' };
  }
  if (!base || !/^\d{6}$/.test(cleanPin)) {
    return { ok: false, error: 'Not paired with a Windows .exe session.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Checkin-Pin': cleanPin,
      },
      body: JSON.stringify({
        pin: cleanPin,
        displayName: safeName,
        gateLabel: gateLabel ? gateLabel.trim().slice(0, 32) : undefined,
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.error || `Failed to send scan (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      displayName: data.displayName || safeName,
      gateLabel: data.gateLabel,
      scansReceived: data.scansReceived,
    };
  } catch {
    return {
      ok: false,
      error: 'Connection lost to PC (.exe). Verify Wi-Fi / Hotspot connection and retry.',
    };
  } finally {
    clearTimeout(timer);
  }
}
