/**
 * Phone-to-EXE Local LAN / Hotspot Companion Service
 *
 * PRIVACY GUARANTEE:
 * - Raw CAC barcodes, NFC certificates, and ID images are decoded strictly on the phone
 *   and discarded on the phone.
 * - ONLY the sanitized cardholder displayName ("LAST, FIRST" or "LAST, FIRST M") + 6-digit PIN
 *   (and optional gateLabel / viaNfc flag) are sent over the local LAN / Hotspot to Check-in (.exe).
 * - Uses native Android Java HTTP (`CapacitorHttp`) inside the Android APK so Chromium WebView
 *   `https://localhost` Mixed-Content rules never block local LAN HTTP (`http://192.168.x.x:8787`).
 */

import { Capacitor, CapacitorHttp } from '@capacitor/core';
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
  viaNfc?: boolean;
  receivedAt: string;
}

export interface QrMatrixData {
  size: number;
  modules: boolean[][];
}

export interface ParsedPairingQr {
  serverUrl: string;
  candidateUrls?: string[];
  pin: string;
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
 * - Format 1 (Android APK multi-IP HTTP): "CHECKIN_PAIR|http://192.168.1.42:8787,http://10.0.0.5:8787|123456"
 * - Format 2 (Web Browser HTTPS URL):     "https://192.168.1.42:8443/?remote=1&pin=123456&httpPort=8787&ips=..."
 */
export function parsePhonePairingQr(rawText: string): ParsedPairingQr | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();

  if (trimmed.startsWith('CHECKIN_PAIR|')) {
    const parts = trimmed.split('|');
    const urlsRaw = (parts[1] || '').trim();
    const pin = (parts[2] || '').trim();
    if (!/^\d{6}$/.test(pin)) return null;

    const urls = urlsRaw
      .split(',')
      .map((u) => u.trim().replace(/\/+$/, ''))
      .filter((u) => /^https?:\/\/[^\s/]+$/i.test(u));

    if (urls.length === 0) return null;
    return urls.length > 1
      ? { serverUrl: urls[0], candidateUrls: urls, pin }
      : { serverUrl: urls[0], pin };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const pin = (parsed.searchParams.get('pin') || '').trim();
      const httpPort = (parsed.searchParams.get('httpPort') || '').trim();
      const ipsRaw = (parsed.searchParams.get('ips') || '').trim();
      if (/^\d{6}$/.test(pin)) {
        if (/^\d{2,5}$/.test(httpPort)) {
          const primaryUrl = `http://${parsed.hostname}:${httpPort}`;
          const extraIps = ipsRaw
            ? ipsRaw
                .split(',')
                .map((ip) => ip.trim())
                .filter(Boolean)
                .map((ip) => `http://${ip}:${httpPort}`)
            : [];
          const all = Array.from(new Set([primaryUrl, ...extraIps]));
          return all.length > 1
            ? { serverUrl: primaryUrl, candidateUrls: all, pin }
            : { serverUrl: primaryUrl, pin };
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
      // Inside native Android APK, if user pasted https://IP:8443, automatically prefer http://IP:8787 to avoid self-signed TLS reject
      if (
        typeof Capacitor?.isNativePlatform === 'function' &&
        Capacitor.isNativePlatform() &&
        u.protocol === 'https:' &&
        (u.port === '8443' || u.port === '8444' || u.port === '8445')
      ) {
        const mappedPort = String(8787 + (Number(u.port) - 8443));
        return `http://${u.hostname}:${mappedPort}`;
      }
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

/**
 * Executes an HTTP JSON request using Capacitor's Native Android HTTP stack when running
 * inside the Android APK (bypassing WebView https://localhost -> http://LAN mixed-content blocks),
 * or standard browser `fetch` on web/desktop.
 */
async function companionHttpJson(options: {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  bodyObj?: Record<string, unknown>;
  timeoutMs?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
}): Promise<{ status: number; ok: boolean; data: Record<string, any> }> {
  const { url, method, headers, bodyObj, timeoutMs = 4500 } = options;

  const isNative =
    typeof Capacitor?.isNativePlatform === 'function' && Capacitor.isNativePlatform();

  if (isNative && typeof CapacitorHttp?.request === 'function') {
    const resp = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: method === 'POST' ? bodyObj : undefined,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    const parsedData =
      typeof resp.data === 'string'
        ? (() => {
            try {
              return JSON.parse(resp.data);
            } catch {
              return {};
            }
          })()
        : resp.data || {};
    return {
      status: resp.status,
      ok: resp.status >= 200 && resp.status < 300,
      data: parsedData,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: method === 'POST' && bodyObj ? JSON.stringify(bodyObj) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    return {
      status: res.status,
      ok: res.ok,
      data,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function pingDesktopCompanion(
  serverUrl: string,
  pin: string,
  gateLabel?: string,
  candidateUrls?: string[]
): Promise<{ ok: boolean; pcName?: string; matchedUrl?: string; error?: string }> {
  const primary = normalizeServerUrl(serverUrl);
  const cleanPin = (pin || '').trim();
  if (!primary || !/^\d{6}$/.test(cleanPin)) {
    return { ok: false, error: 'Enter the PC IP:Port and 6-digit PIN shown in Check-in (.exe).' };
  }

  // Build deduplicated list of candidate URLs (also trying port 8787 if user typed :8443)
  const urlsToTry: string[] = [];
  const addCandidate = (u: string) => {
    const norm = normalizeServerUrl(u);
    if (norm && !urlsToTry.includes(norm)) urlsToTry.push(norm);
  };
  addCandidate(primary);
  if (Array.isArray(candidateUrls)) {
    candidateUrls.forEach(addCandidate);
  }
  try {
    const u = new URL(primary);
    if (u.port !== '8787') {
      addCandidate(`http://${u.hostname}:8787`);
    }
  } catch {
    // ignore
  }

  const gateQuery = gateLabel ? `&gate=${encodeURIComponent(gateLabel.trim().slice(0, 32))}` : '';
  let lastAuthOrHttpError: string | null = null;

  // Probe candidate LAN IPs concurrently so multi-adapter PCs connect immediately
  const attempts = urlsToTry.map(async (base) => {
    const resp = await companionHttpJson({
      url: `${base}/api/ping?pin=${encodeURIComponent(cleanPin)}${gateQuery}`,
      method: 'GET',
      headers: { 'X-Checkin-Pin': cleanPin },
      timeoutMs: 4500,
    });
    if (!resp.ok || !resp.data?.ok) {
      lastAuthOrHttpError = resp.data?.error || `PC responded with HTTP ${resp.status}.`;
      throw new Error(lastAuthOrHttpError!);
    }
    return {
      ok: true as const,
      pcName: resp.data.pcName || base,
      matchedUrl: base,
    };
  });

  try {
    return await new Promise<{ ok: true; pcName?: string; matchedUrl?: string }>(
      (resolve, reject) => {
        let pending = attempts.length;
        if (pending === 0) {
          reject(new Error('No candidate URLs'));
          return;
        }
        attempts.forEach((p) => {
          p.then(resolve).catch((err) => {
            pending -= 1;
            if (pending === 0) reject(err);
          });
        });
      }
    );
  } catch {
    if (lastAuthOrHttpError) {
      return { ok: false, error: lastAuthOrHttpError };
    }
    return {
      ok: false,
      error:
        'Could not reach Check-in (.exe) on that IP. On your Windows PC, click "Allow Windows Firewall" inside the Phone->.exe tab (Windows blocks Public Wi-Fi profiles by default) or connect via Mobile Hotspot.',
    };
  }
}

export async function sendNameOnlyScanToDesktop(
  serverUrl: string,
  pin: string,
  displayName: string,
  gateLabel?: string,
  viaNfc?: boolean
): Promise<{
  ok: boolean;
  displayName?: string;
  gateLabel?: string;
  viaNfc?: boolean;
  scansReceived?: number;
  error?: string;
}> {
  const base = normalizeServerUrl(serverUrl);
  const cleanPin = (pin || '').trim();
  const safeName = sanitizeOutgoingDisplayName(displayName);

  if (!safeName) {
    return { ok: false, error: 'Invalid cardholder name.' };
  }
  if (!base || !/^\d{6}$/.test(cleanPin)) {
    return { ok: false, error: 'Not paired with a Windows .exe session.' };
  }

  try {
    const resp = await companionHttpJson({
      url: `${base}/api/scan`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Checkin-Pin': cleanPin,
      },
      bodyObj: {
        pin: cleanPin,
        displayName: safeName,
        gateLabel: gateLabel ? gateLabel.trim().slice(0, 32) : undefined,
        viaNfc: Boolean(viaNfc),
      },
      timeoutMs: 5000,
    });
    if (!resp.ok || !resp.data?.ok) {
      return {
        ok: false,
        error: resp.data?.error || `Failed to send scan (HTTP ${resp.status}).`,
      };
    }
    return {
      ok: true,
      displayName: resp.data.displayName || safeName,
      gateLabel: resp.data.gateLabel,
      viaNfc: Boolean(resp.data.viaNfc),
      scansReceived: resp.data.scansReceived,
    };
  } catch {
    return {
      ok: false,
      error: 'Connection lost to PC (.exe). Verify Wi-Fi / Hotspot & Windows Firewall and retry.',
    };
  }
}
