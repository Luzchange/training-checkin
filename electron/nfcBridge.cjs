const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const readline = require('readline');

/**
 * Resolves the bundled PowerShell PC/SC NFC helper script path.
 * When packaged inside Electron app.asar, scripts in electron/ are unpacked via asarUnpack
 * so powershell.exe can execute the file directly from disk without temp copies.
 */
function resolveHelperScriptPath() {
  const unpacked = path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), 'nfcPcscHelper.ps1');
  if (fs.existsSync(unpacked)) {
    return unpacked;
  }
  return path.join(__dirname, 'nfcPcscHelper.ps1');
}

class PcscNfcBridge {
  constructor({ onCardEvent, onStatusChange }) {
    this.onCardEvent = onCardEvent;
    this.onStatusChange = onStatusChange;
    this.child = null;
    this.rl = null;
    this.status = {
      state: 'idle',
      readers: [],
      selectedReader: '',
      message: 'Panasonic FZ-M1 NFC / Windows PC/SC listener is idle.',
    };
  }

  getStatus() {
    return {
      ...this.status,
      readers: [...this.status.readers],
    };
  }

  emitStatus(patch) {
    this.status = { ...this.status, ...patch };
    if (typeof this.onStatusChange === 'function') {
      this.onStatusChange(this.getStatus());
    }
  }

  async listReaders() {
    if (process.platform !== 'win32') {
      return [];
    }
    const scriptPath = resolveHelperScriptPath();
    if (!fs.existsSync(scriptPath)) {
      return [];
    }

    return new Promise((resolve) => {
      const proc = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Mode', 'probe'],
        {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );

      let stdout = '';
      proc.stdout.on('data', (chunk) => {
        stdout += String(chunk);
      });

      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        resolve(this.status.readers);
      }, 6000);

      proc.on('close', () => {
        clearTimeout(timer);
        const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        for (const line of lines) {
          try {
            const msg = JSON.parse(line);
            if (msg.type === 'readers' && Array.isArray(msg.readers)) {
              this.emitStatus({
                readers: msg.readers,
                message: msg.message || this.status.message,
              });
              resolve(msg.readers);
              return;
            }
            if (msg.type === 'status' && msg.state === 'unavailable') {
              this.emitStatus({
                state: 'unavailable',
                readers: [],
                message: msg.message,
              });
              resolve([]);
              return;
            }
          } catch {
            // ignore non-JSON output
          }
        }
        resolve(this.status.readers);
      });

      proc.on('error', () => {
        clearTimeout(timer);
        resolve([]);
      });
    });
  }

  async start(readerFilter = '') {
    await this.stop();

    if (process.platform !== 'win32') {
      this.emitStatus({
        state: 'unavailable',
        message: 'Windows PC/SC NFC reader support requires Windows.',
      });
      return this.getStatus();
    }

    const scriptPath = resolveHelperScriptPath();
    if (!fs.existsSync(scriptPath)) {
      this.emitStatus({
        state: 'error',
        message: 'PC/SC NFC helper script is missing from application bundle.',
      });
      return this.getStatus();
    }

    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      '-Mode',
      'watch',
    ];
    if (readerFilter && typeof readerFilter === 'string' && readerFilter.trim()) {
      args.push('-ReaderFilter', readerFilter.trim());
    }

    try {
      const child = spawn('powershell.exe', args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.child = child;

      this.emitStatus({
        state: 'listening',
        selectedReader: readerFilter || '',
        message: 'Starting Windows PC/SC NFC listener (Panasonic FZ-M1 compatible)...',
      });

      this.rl = readline.createInterface({
        input: child.stdout,
        crlfDelay: Infinity,
      });

      this.rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const msg = JSON.parse(trimmed);
          if (msg.type === 'readers' && Array.isArray(msg.readers)) {
            this.emitStatus({
              state: 'listening',
              readers: msg.readers,
              message: msg.message || 'Listening for NFC / Smart Card taps...',
            });
          } else if (msg.type === 'status') {
            this.emitStatus({
              state: msg.state || 'unavailable',
              readers: Array.isArray(msg.readers) ? msg.readers : [],
              message: msg.message,
            });
          } else if (msg.type === 'card') {
            if (typeof this.onCardEvent === 'function') {
              this.onCardEvent({
                kind: msg.kind,
                readerName: msg.readerName || 'PC/SC Reader',
                subjectCn: msg.subjectCn,
                ndefText: msg.ndefText,
                cardType: msg.cardType,
                errorMessage: msg.errorMessage,
                receivedAt: msg.receivedAt || new Date().toISOString(),
              });
            }
          }
        } catch {
          // Ignore non-JSON lines
        }
      });

      let stderrHint = '';
      child.stderr.on('data', (chunk) => {
        const text = String(chunk).replace(/[\r\n]+/g, ' ').trim();
        if (text && text.length < 220) {
          stderrHint = text;
        }
      });

      child.on('error', (err) => {
        if (this.child === child) {
          this.child = null;
        }
        this.emitStatus({
          state: 'error',
          message: `Failed to start Windows PC/SC NFC listener: ${err.message}`,
        });
      });

      child.on('exit', (code) => {
        if (this.child === child) {
          this.child = null;
          if (this.status.state === 'listening') {
            this.emitStatus({
              state: code === 0 || code === null ? 'idle' : 'error',
              message:
                code && code !== 0
                  ? `NFC listener stopped (code ${code})${stderrHint ? `: ${stderrHint}` : ''}`
                  : 'NFC listener stopped.',
            });
          }
        }
      });

      return this.getStatus();
    } catch (err) {
      this.emitStatus({
        state: 'error',
        message: `Unable to initialize NFC listener: ${err.message}`,
      });
      return this.getStatus();
    }
  }

  async stop() {
    if (this.rl) {
      try {
        this.rl.close();
      } catch {
        // ignore
      }
      this.rl = null;
    }

    if (this.child) {
      const proc = this.child;
      this.child = null;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }

    this.emitStatus({
      state: 'idle',
      message: 'NFC listener stopped.',
    });

    return this.getStatus();
  }
}

module.exports = {
  PcscNfcBridge,
  resolveHelperScriptPath,
};
