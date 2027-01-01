const http = require('http');
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');

// ============================================================================
// Pure Node.js ASN.1 DER Self-Signed X.509 v3 Certificate Generator
// Enables zero-dependency local HTTPS so mobile browsers (iOS Safari / Chrome)
// have a Secure Context for rear-camera CAC scanning over local Wi-Fi/Hotspot.
// ============================================================================

function derLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}

function derSeq(items) {
  return derWrap(0x30, Array.isArray(items) ? Buffer.concat(items) : items);
}

function derSet(items) {
  return derWrap(0x31, Array.isArray(items) ? Buffer.concat(items) : items);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    if (val === 0) {
      out.push(0);
      continue;
    }
    const stack = [];
    while (val > 0) {
      stack.unshift(val & 0x7f);
      val = Math.floor(val / 128);
    }
    for (let j = 0; j < stack.length - 1; j++) stack[j] |= 0x80;
    out.push(...stack);
  }
  return derWrap(0x06, Buffer.from(out));
}

function derInt(bufOrNum) {
  let buf;
  if (typeof bufOrNum === 'number') {
    buf = Buffer.from([bufOrNum]);
  } else {
    buf = Buffer.from(bufOrNum);
  }
  while (buf.length > 1 && buf[0] === 0 && (buf[1] & 0x80) === 0) {
    buf = buf.subarray(1);
  }
  if (buf[0] & 0x80) {
    buf = Buffer.concat([Buffer.from([0x00]), buf]);
  }
  return derWrap(0x02, buf);
}

function derUtcTime(date) {
  const yy = String(date.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return derWrap(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function derUtf8String(str) {
  return derWrap(0x0c, Buffer.from(str, 'utf8'));
}

function derBitString(buf) {
  return derWrap(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf) {
  return derWrap(0x04, buf);
}

function toPem(label, derBuf) {
  const b64 = derBuf.toString('base64');
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

function generateSelfSignedTlsIdentity(ipAddresses = []) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });

  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const pkcs8Pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  // sha256WithRSAEncryption (1.2.840.113549.1.1.11)
  const algId = derSeq([derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00])]);
  const cnAttr = derSet([derSeq([derOid('2.5.4.3'), derUtf8String('Check-in Local Companion')])]);
  const subject = derSeq([cnAttr]);

  const now = new Date(Date.now() - 60 * 60 * 1000);
  const expires = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const validity = derSeq([derUtcTime(now), derUtcTime(expires)]);

  // Subject Alternative Names (DNS:localhost + all local IPv4 addresses)
  const sanEntries = [
    derWrap(0x82, Buffer.from('localhost', 'ascii')),
    derWrap(0x87, Buffer.from([127, 0, 0, 1])),
  ];
  for (const ip of ipAddresses) {
    const octets = ip.split('.').map(Number);
    if (octets.length === 4 && octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      sanEntries.push(derWrap(0x87, Buffer.from(octets)));
    }
  }
  const sanExt = derSeq([
    derOid('2.5.29.17'),
    derOctetString(derSeq(sanEntries)),
  ]);
  const basicConstraintsExt = derSeq([
    derOid('2.5.29.19'),
    derOctetString(derSeq([])),
  ]);
  const extensions = derWrap(0xa3, derSeq([basicConstraintsExt, sanExt]));

  const serial = crypto.randomBytes(12);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const tbs = derSeq([
    derWrap(0xa0, derInt(2)), // v3
    derInt(serial),
    algId,
    subject,
    validity,
    subject,
    spkiDer,
    extensions,
  ]);

  const signature = crypto.sign('sha256', tbs, privateKey);
  const certDer = derSeq([tbs, algId, derBitString(signature)]);
  return {
    key: pkcs8Pem,
    cert: toPem('CERTIFICATE', certDer),
  };
}

// ============================================================================
// Network Interface & Name-Only Sanitization Utilities
// ============================================================================

function listLocalLanIps() {
  const nets = os.networkInterfaces();
  const candidates = [];

  for (const [ifName, addrs] of Object.entries(nets)) {
    if (!Array.isArray(addrs)) continue;
    for (const addr of addrs) {
      const family = typeof addr.family === 'string' ? addr.family : addr.family === 4 ? 'IPv4' : '';
      if (family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue; // Skip APIPA link-local

      const lower = ifName.toLowerCase();
      const isVirtual =
        lower.includes('vethernet') ||
        lower.includes('wsl') ||
        lower.includes('docker') ||
        lower.includes('hyper-v') ||
        lower.includes('vmware') ||
        lower.includes('virtualbox');

      const isPreferredWifiOrHotspot =
        lower.includes('wi-fi') ||
        lower.includes('wifi') ||
        lower.includes('wlan') ||
        lower.includes('local area connection*'); // Windows Mobile Hotspot adapter

      const priority = isVirtual ? 3 : isPreferredWifiOrHotspot ? 1 : 2;
      candidates.push({ address: addr.address, interfaceName: ifName, priority });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  const unique = [];
  const seen = new Set();
  for (const c of candidates) {
    if (!seen.has(c.address)) {
      seen.add(c.address);
      unique.push(c.address);
    }
  }
  return unique;
}

/**
 * STRICT NAME-ONLY GATE:
 * Validates and sanitizes an incoming cardholder display name from a paired phone.
 * - Rejects any payload containing 3+ consecutive digits (blocks EDIPI, SSN, DOB, or raw barcode strings).
 * - Allows ONLY uppercase letters, spaces, comma, hyphen, apostrophe, and period.
 * - Maximum 80 characters.
 */
function sanitizeIncomingDisplayName(rawName) {
  if (!rawName || typeof rawName !== 'string') return null;
  const trimmed = rawName.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return null;

  // Reject anything containing numeric ID patterns (EDIPI, DoD ID, DOB, raw barcode headers)
  if (/\d{2,}/.test(trimmed)) return null;
  if (/^(ANSI|IDUS|SYNTHETIC)/i.test(trimmed)) return null;

  const upper = trimmed
    .toUpperCase()
    .replace(/[\x00-\x1F\x7F-\x9F]/g, '')
    .replace(/[^A-Z ,.'\-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!/[A-Z]{2,}/.test(upper)) return null;
  return upper;
}

function sanitizeGateLabel(rawGate) {
  if (!rawGate || typeof rawGate !== 'string') return '';
  return rawGate
    .replace(/[\x00-\x1F\x7F-\x9F]/g, '')
    .replace(/[^A-Za-z0-9 _\-#/()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
}

function generateSixDigitPin() {
  return String(crypto.randomInt(100000, 1000000));
}

function pinsMatch(expected, provided) {
  if (!expected || typeof provided !== 'string') return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(provided.trim()));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

// ============================================================================
// PhoneCompanionBridge Class
// ============================================================================

class PhoneCompanionBridge {
  constructor({ distDir, onPhoneScan, onStatusChange }) {
    this.distDir = distDir;
    this.onPhoneScan = onPhoneScan;
    this.onStatusChange = onStatusChange;

    this.httpServer = null;
    this.httpsServer = null;
    this.pin = generateSixDigitPin();
    this.failedPinCount = 0;
    this.lockUntil = 0;
    this.connectedClients = new Map();

    this.status = {
      state: 'idle',
      pin: this.pin,
      ips: [],
      primaryIp: '',
      httpPort: 0,
      httpsPort: 0,
      apkPairPayload: '',
      webScannerUrl: '',
      connectedPhones: 0,
      activeGates: [],
      scansReceived: 0,
      lastScanName: '',
      lastScanAt: '',
      message: 'Phone-to-EXE scanner bridge is idle.',
    };
  }

  getStatus() {
    const ips = listLocalLanIps();
    const primaryIp = this.status.primaryIp && ips.includes(this.status.primaryIp)
      ? this.status.primaryIp
      : ips[0] || '127.0.0.1';

    const orderedIps = [primaryIp, ...ips.filter((ip) => ip !== primaryIp)].filter(Boolean);
    const allHttpUrls =
      this.status.state === 'running' && this.status.httpPort
        ? orderedIps.map((ip) => `http://${ip}:${this.status.httpPort}`).join(',')
        : '';

    const apkPairPayload =
      this.status.state === 'running' && this.status.httpPort
        ? `CHECKIN_PAIR|${allHttpUrls}|${this.pin}`
        : '';
    const ipsParam = orderedIps.length > 0 ? `&ips=${encodeURIComponent(orderedIps.join(','))}` : '';
    const webScannerUrl =
      this.status.state === 'running' && this.status.httpsPort
        ? `https://${primaryIp}:${this.status.httpsPort}/?remote=1&pin=${this.pin}${this.status.httpPort ? `&httpPort=${this.status.httpPort}` : ''}${ipsParam}`
        : this.status.state === 'running' && this.status.httpPort
          ? `http://${primaryIp}:${this.status.httpPort}/?remote=1&pin=${this.pin}${ipsParam}`
          : '';

    return {
      ...this.status,
      pin: this.pin,
      ips,
      primaryIp,
      apkPairPayload,
      webScannerUrl,
      activeGates: this.buildActiveGatesSummary(),
    };
  }

  buildActiveGatesSummary() {
    const cutoff = Date.now() - 15 * 60 * 1000;
    const summary = [];
    for (const [key, info] of this.connectedClients.entries()) {
      if (info.lastSeenAt < cutoff) {
        this.connectedClients.delete(key);
        continue;
      }
      summary.push({
        gateLabel: info.gateLabel || 'Phone Scanner',
        scansCount: info.scansCount || 0,
        lastSeenAt: info.lastSeenAt,
      });
    }
    return summary;
  }

  emitStatus(patch = {}) {
    this.status = { ...this.status, ...patch };
    if (typeof this.onStatusChange === 'function') {
      this.onStatusChange(this.getStatus());
    }
  }

  setPrimaryIp(ip) {
    if (typeof ip === 'string' && ip.trim()) {
      this.emitStatus({ primaryIp: ip.trim() });
    }
    return this.getStatus();
  }

  regeneratePin() {
    this.pin = generateSixDigitPin();
    this.failedPinCount = 0;
    this.lockUntil = 0;
    this.connectedClients.clear();
    this.emitStatus({
      pin: this.pin,
      connectedPhones: 0,
      message: 'Generated new 6-digit Phone pairing PIN.',
    });
    return this.getStatus();
  }

  recordClientSeen(remoteAddress, gateLabel, didScan = false) {
    const cleanGate = sanitizeGateLabel(gateLabel) || 'Gate 1';
    const key = `${remoteAddress || 'phone'}|${cleanGate}`;
    const prev = this.connectedClients.get(key) || {
      gateLabel: cleanGate,
      scansCount: 0,
      lastSeenAt: 0,
    };
    this.connectedClients.set(key, {
      gateLabel: cleanGate,
      scansCount: prev.scansCount + (didScan ? 1 : 0),
      lastSeenAt: Date.now(),
    });
    const summary = this.buildActiveGatesSummary();
    return summary.length;
  }

  setCorsHeaders(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Checkin-Pin');
    res.setHeader('Cache-Control', 'no-store');
  }

  sendJson(res, statusCode, obj) {
    this.setCorsHeaders(res);
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }

  verifyPinOrReject(res, candidatePin) {
    const now = Date.now();
    if (now < this.lockUntil) {
      this.sendJson(res, 429, {
        ok: false,
        error: 'Too many invalid PIN attempts. Wait 15 seconds or regenerate PIN on the PC.',
      });
      return false;
    }

    if (!pinsMatch(this.pin, candidatePin)) {
      this.failedPinCount += 1;
      if (this.failedPinCount >= 8) {
        this.lockUntil = now + 15000;
        this.failedPinCount = 0;
      }
      this.sendJson(res, 401, {
        ok: false,
        error: 'Invalid 6-digit pairing PIN. Check the PIN shown in Check-in (.exe).',
      });
      return false;
    }

    this.failedPinCount = 0;
    return true;
  }

  handleRequest(req, res) {
    this.setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      this.sendJson(res, 400, { ok: false, error: 'Malformed URL' });
      return;
    }

    const pathname = parsedUrl.pathname;

    // 1. Pairing Handshake Ping (supports multi-phone gate labels)
    if (pathname === '/api/ping' && req.method === 'GET') {
      const candidatePin =
        req.headers['x-checkin-pin'] || parsedUrl.searchParams.get('pin') || '';
      if (!this.verifyPinOrReject(res, String(candidatePin))) return;

      const gateLabel = sanitizeGateLabel(parsedUrl.searchParams.get('gate') || '') || 'Gate 1';
      const count = this.recordClientSeen(req.socket?.remoteAddress, gateLabel, false);
      this.emitStatus({
        connectedPhones: count,
        activeGates: this.buildActiveGatesSummary(),
        message: `Phone connected (${count} active gate${count === 1 ? '' : 's'}). Ready to receive CAC scans.`,
      });

      this.sendJson(res, 200, {
        ok: true,
        pcName: os.hostname(),
        appName: 'Check-in (.exe)',
        mode: 'name_only',
        gateLabel,
      });
      return;
    }

    // 2. Receive Name-Only Scan from Phone
    if (pathname === '/api/scan' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += String(chunk);
        if (body.length > 4096) {
          req.destroy();
        }
      });
      req.on('end', () => {
        let payload;
        try {
          payload = JSON.parse(body || '{}');
        } catch {
          this.sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
          return;
        }

        const candidatePin =
          req.headers['x-checkin-pin'] || payload.pin || '';
        if (!this.verifyPinOrReject(res, String(candidatePin))) return;

        const cleanName = sanitizeIncomingDisplayName(payload.displayName);
        if (!cleanName) {
          this.sendJson(res, 422, {
            ok: false,
            error: 'Rejected: Phone bridge accepts sanitized cardholder Name Only (no ID numbers).',
          });
          return;
        }

        const cleanGate = sanitizeGateLabel(payload.gateLabel) || undefined;
        const viaNfc = Boolean(payload.viaNfc);
        const count = this.recordClientSeen(req.socket?.remoteAddress, cleanGate || 'Gate 1', true);
        const nowIso = new Date().toISOString();
        const nextTotal = (this.status.scansReceived || 0) + 1;
        const tagSuffix = [viaNfc ? 'NFC' : null, cleanGate].filter(Boolean).join(' • ');

        this.emitStatus({
          connectedPhones: count,
          activeGates: this.buildActiveGatesSummary(),
          scansReceived: nextTotal,
          lastScanName: tagSuffix ? `${cleanName} (${tagSuffix})` : cleanName,
          lastScanAt: nowIso,
          message: `Received Name-Only${viaNfc ? ' NFC' : ''} scan${cleanGate ? ` from ${cleanGate}` : ''}: ${cleanName}`,
        });

        if (typeof this.onPhoneScan === 'function') {
          this.onPhoneScan({
            displayName: cleanName,
            gateLabel: cleanGate,
            viaNfc,
            receivedAt: nowIso,
          });
        }

        this.sendJson(res, 200, {
          ok: true,
          displayName: cleanName,
          gateLabel: cleanGate,
          viaNfc,
          scansReceived: nextTotal,
        });
      });
      return;
    }

    // 3. Static Mobile Web Scanner App (for iPhone / Android browsers without APK installed)
    if (req.method === 'GET' && this.distDir && fs.existsSync(this.distDir)) {
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(this.distDir, relPath);
      const rootResolved = path.resolve(this.distDir);

      if (!resolved.startsWith(rootResolved)) {
        this.sendJson(res, 403, { ok: false, error: 'Forbidden' });
        return;
      }

      const targetFile =
        fs.existsSync(resolved) && fs.statSync(resolved).isFile()
          ? resolved
          : path.join(rootResolved, 'index.html');

      if (fs.existsSync(targetFile)) {
        const ext = path.extname(targetFile).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        try {
          const content = fs.readFileSync(targetFile);
          res.writeHead(200, {
            'Content-Type': contentType,
            'Cache-Control': 'no-cache',
          });
          res.end(content);
          return;
        } catch {
          // Fall through
        }
      }
    }

    this.sendJson(res, 404, { ok: false, error: 'Not found' });
  }

  listenOnFirstAvailablePort(server, preferredPorts) {
    return new Promise((resolve, reject) => {
      let idx = 0;
      const tryNext = () => {
        const port = idx < preferredPorts.length ? preferredPorts[idx++] : 0;
        const onError = (err) => {
          server.removeListener('listening', onListening);
          if ((err.code === 'EADDRINUSE' || err.code === 'EACCES') && idx <= preferredPorts.length) {
            tryNext();
          } else {
            reject(err);
          }
        };
        const onListening = () => {
          server.removeListener('error', onError);
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '0.0.0.0');
      };
      tryNext();
    });
  }

  async start() {
    if (this.status.state === 'running' && this.httpServer) {
      return this.getStatus();
    }

    await this.stop();
    const ips = listLocalLanIps();

    try {
      this.httpServer = http.createServer((req, res) => this.handleRequest(req, res));
      const httpPort = await this.listenOnFirstAvailablePort(this.httpServer, [8787, 8788, 8789]);

      let httpsPort = 0;
      try {
        const tlsIdentity = generateSelfSignedTlsIdentity(ips);
        this.httpsServer = https.createServer(tlsIdentity, (req, res) =>
          this.handleRequest(req, res)
        );
        httpsPort = await this.listenOnFirstAvailablePort(this.httpsServer, [8443, 8444, 8445]);
      } catch {
        // HTTPS optional if restricted; Android APK uses HTTP directly without TLS prompt
        this.httpsServer = null;
        httpsPort = 0;
      }

      this.emitStatus({
        state: 'running',
        ips,
        primaryIp: ips[0] || '127.0.0.1',
        httpPort,
        httpsPort,
        message:
          ips.length > 0
            ? `Phone bridge ready on ${ips[0]}:${httpPort} (PIN ${this.pin}). Connect phone to same Wi-Fi or Hotspot.`
            : `Phone bridge listening on port ${httpPort}. Connect PC and phone to the same Wi-Fi or Mobile Hotspot.`,
      });

      return this.getStatus();
    } catch (err) {
      await this.stop();
      this.emitStatus({
        state: 'error',
        message: `Could not start local Phone bridge: ${err instanceof Error ? err.message : String(err)}`,
      });
      return this.getStatus();
    }
  }

  async stop() {
    const closeServer = (srv) =>
      new Promise((resolve) => {
        if (!srv) {
          resolve();
          return;
        }
        try {
          srv.close(() => resolve());
        } catch {
          resolve();
        }
      });

    await Promise.all([closeServer(this.httpServer), closeServer(this.httpsServer)]);
    this.httpServer = null;
    this.httpsServer = null;
    this.connectedClients.clear();

    this.emitStatus({
      state: 'idle',
      httpPort: 0,
      httpsPort: 0,
      connectedPhones: 0,
      message: 'Phone-to-EXE scanner bridge stopped.',
    });
    return this.getStatus();
  }
}

module.exports = {
  PhoneCompanionBridge,
  sanitizeIncomingDisplayName,
  sanitizeGateLabel,
  generateSelfSignedTlsIdentity,
  listLocalLanIps,
};
