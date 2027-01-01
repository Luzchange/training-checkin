const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

/**
 * Safely splits a CLI argument string into an argv array without invoking a shell.
 */
function parseCliArgsString(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'string' || !rawArgs.trim()) {
    return [];
  }

  const args = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const ch = rawArgs[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (current.length > 0) {
    args.push(current);
  }

  return args;
}

/**
 * Fast non-reversible 32-bit FNV-1a hash so clipboard/file deduplication
 * never retains raw barcode strings in memory.
 */
function hashForDedupe(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * Heuristic gate for clipboard mode so normal copied text doesn't trigger
 * spurious scan alerts. Only plausible barcode payloads are forwarded.
 */
function looksLikeBarcodePayload(text) {
  if (!text || typeof text !== 'string') return false;
  if (text.length > 2048) return false;
  const cleaned = text
    .replace(/^\uFEFF/, '')
    .replace(/^[\x00\x02\x1c\x1d\x1e\r\n\t ]+/, '')
    .replace(/[\x00\x03\x04\x1c\x1d\x1e\r\n\t]+$/, '')
    .replace(/^\](?:[Ll][0-9]|[Aa][0-7]|[Cc][0-4]|[Qq][0-6]|[Dd][0-6])/, '');

  const upper = cleaned.toUpperCase();
  if (upper.startsWith('SYNTHETIC:') || upper.startsWith('SYNTHETIC_FIXED_89:')) {
    return true;
  }
  const rightTrimmed = cleaned.replace(/ +$/, '');
  if (
    rightTrimmed.length >= 65 &&
    rightTrimmed.length <= 89 &&
    (upper[0] === '1' || upper[0] === 'N') &&
    /^[A-Z0-9]{14}$/.test(upper.slice(1, 15))
  ) {
    return true;
  }
  if (upper.startsWith('IDUS') && rightTrimmed.length >= 37) {
    return true;
  }
  if (rightTrimmed.length === 18 && (upper[0] === '1' || upper[0] === 'N')) {
    return true;
  }
  if (upper.includes('ANSI ') || (upper.includes('DCS') && upper.includes('DAC'))) {
    return true;
  }
  return false;
}

/**
 * Scans an optional sidecar "scanner/" directory next to the portable executable
 * for any .exe files so users can drop their existing scanner .exe beside the app.
 */
function detectBundledScanners(searchDirs) {
  const found = [];
  const seen = new Set();

  for (const baseDir of searchDirs) {
    if (!baseDir) continue;
    const scannerDir = path.join(baseDir, 'scanner');
    try {
      if (fs.existsSync(scannerDir) && fs.statSync(scannerDir).isDirectory()) {
        const entries = fs.readdirSync(scannerDir);
        for (const entry of entries) {
          if (entry.toLowerCase().endsWith('.exe')) {
            const fullPath = path.join(scannerDir, entry);
            const key = fullPath.toLowerCase();
            if (!seen.has(key) && fs.statSync(fullPath).isFile()) {
              seen.add(key);
              found.push(fullPath);
            }
          }
        }
      }
    } catch {
      // Ignore unreadable directories
    }
  }

  return found;
}

class ExternalScannerBridge {
  constructor({ onScanPayload, onStatusChange, clipboardProvider }) {
    this.onScanPayload = onScanPayload;
    this.onStatusChange = onStatusChange;
    this.clipboardProvider = clipboardProvider || null;

    this.childProcess = null;
    this.stdoutReader = null;
    this.fileWatcher = null;
    this.filePollTimer = null;
    this.clipboardTimer = null;
    this.lastFileHash = '';
    this.lastClipboardHash = '';
    this.isReadingFile = false;

    this.status = {
      state: 'idle',
      fileWatcherActive: false,
      clipboardWatcherActive: false,
    };
  }

  getStatus() {
    return { ...this.status };
  }

  emitStatus(patch) {
    this.status = { ...this.status, ...patch };
    if (typeof this.onStatusChange === 'function') {
      this.onStatusChange(this.getStatus());
    }
  }

  async start(config) {
    await this.stop();

    const exePath = (config.exePath || '').trim();
    const watchFilePath = (config.watchFilePath || '').trim();
    const watchClipboard = Boolean(config.watchClipboard);

    if (!exePath && !watchFilePath && !watchClipboard) {
      this.emitStatus({
        state: 'error',
        message: 'No scanner .exe, watch file, or clipboard channel configured.',
        fileWatcherActive: false,
        clipboardWatcherActive: false,
      });
      return this.getStatus();
    }

    let fileWatcherActive = false;
    let clipboardWatcherActive = false;
    let launchedExe = false;
    let exeName = undefined;
    let pid = undefined;

    // 1. Optional external .exe launch + stdout line reader
    if (exePath) {
      if (!fs.existsSync(exePath)) {
        this.emitStatus({
          state: 'error',
          message: `Scanner executable not found: ${path.basename(exePath)}`,
          fileWatcherActive: false,
          clipboardWatcherActive: false,
        });
        return this.getStatus();
      }

      if (!exePath.toLowerCase().endsWith('.exe')) {
        this.emitStatus({
          state: 'error',
          message: 'Only Windows .exe scanner executables can be launched by this bridge.',
          fileWatcherActive: false,
          clipboardWatcherActive: false,
        });
        return this.getStatus();
      }

      const argv = parseCliArgsString(config.args || '');
      exeName = path.basename(exePath);

      try {
        const child = spawn(exePath, argv, {
          cwd: path.dirname(exePath),
          shell: false,
          windowsHide: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        this.childProcess = child;
        pid = child.pid;
        launchedExe = true;

        if (child.stdout) {
          this.stdoutReader = readline.createInterface({
            input: child.stdout,
            crlfDelay: Infinity,
          });
          this.stdoutReader.on('line', (line) => {
            if (!line || !line.trim()) return;
            // Forward immediately without logging raw scan payload
            this.onScanPayload({
              payload: line,
              source: 'external_stdout',
              receivedAt: new Date().toISOString(),
            });
          });
        }

        let lastStderrHint = '';
        if (child.stderr) {
          child.stderr.on('data', (chunk) => {
            // Keep only a short sanitized hint for startup failure diagnostics
            const text = String(chunk).replace(/[\r\n]+/g, ' ').trim();
            if (text && text.length < 180) {
              lastStderrHint = text;
            }
          });
        }

        child.on('error', (err) => {
          this.childProcess = null;
          this.emitStatus({
            state: 'error',
            pid: undefined,
            message: `Failed to launch ${exeName}: ${err.message}`,
          });
        });

        child.on('exit', (code) => {
          if (this.childProcess === child) {
            this.childProcess = null;
          }
          const stillWatching = this.status.fileWatcherActive || this.status.clipboardWatcherActive;
          this.emitStatus({
            state: stillWatching ? 'running' : code === 0 || code === null ? 'stopped' : 'error',
            pid: undefined,
            message:
              code && code !== 0
                ? `${exeName} exited with code ${code}${lastStderrHint ? `: ${lastStderrHint}` : ''}`
                : `${exeName} exited.`,
          });
        });
      } catch (err) {
        this.emitStatus({
          state: 'error',
          message: `Unable to start ${exeName}: ${err.message}`,
          fileWatcherActive: false,
          clipboardWatcherActive: false,
        });
        return this.getStatus();
      }
    }

    // 2. Optional watch file ingestion
    if (watchFilePath) {
      const readWatchFile = async () => {
        if (this.isReadingFile) return;
        this.isReadingFile = true;
        try {
          if (!fs.existsSync(watchFilePath)) return;
          const content = await fs.promises.readFile(watchFilePath, 'utf8');
          if (!content || !content.trim()) return;

          const contentHash = hashForDedupe(content);
          if (!config.clearWatchFileAfterRead && contentHash === this.lastFileHash) {
            return;
          }
          this.lastFileHash = contentHash;

          const lines = content
            .split(/\r?\n/)
            .map((l) => l.replace(/\r$/, ''))
            .filter((l) => l.trim().length > 0);

          if (config.clearWatchFileAfterRead) {
            try {
              await fs.promises.writeFile(watchFilePath, '', 'utf8');
              this.lastFileHash = '';
            } catch {
              // Ignore truncate error if file is momentarily locked
            }
          }

          for (const line of lines) {
            this.onScanPayload({
              payload: line,
              source: 'watch_file',
              receivedAt: new Date().toISOString(),
            });
          }
        } catch {
          // Ignore transient lock while scanner writes file
        } finally {
          this.isReadingFile = false;
        }
      };

      try {
        const parentDir = path.dirname(watchFilePath);
        const targetBase = path.basename(watchFilePath).toLowerCase();
        if (fs.existsSync(parentDir)) {
          this.fileWatcher = fs.watch(parentDir, (_eventType, filename) => {
            if (!filename || filename.toLowerCase() === targetBase) {
              void readWatchFile();
            }
          });
        }
        // Lightweight polling fallback for Windows atomic-replace file writes
        this.filePollTimer = setInterval(() => {
          void readWatchFile();
        }, 500);
        fileWatcherActive = true;
      } catch (err) {
        this.emitStatus({
          state: launchedExe ? 'running' : 'error',
          message: `Could not watch file: ${err.message}`,
          fileWatcherActive: false,
        });
      }
    }

    // 3. Optional clipboard polling
    if (watchClipboard && this.clipboardProvider) {
      try {
        const initialText = this.clipboardProvider.readText() || '';
        this.lastClipboardHash = initialText ? hashForDedupe(initialText) : '';
      } catch {
        this.lastClipboardHash = '';
      }

      this.clipboardTimer = setInterval(() => {
        try {
          const text = this.clipboardProvider.readText();
          if (!text || !text.trim()) return;
          const currentHash = hashForDedupe(text);
          if (currentHash === this.lastClipboardHash) return;
          this.lastClipboardHash = currentHash;

          if (!looksLikeBarcodePayload(text)) {
            return;
          }

          if (config.clearClipboardAfterRead && typeof this.clipboardProvider.clear === 'function') {
            this.clipboardProvider.clear();
            this.lastClipboardHash = '';
          }

          this.onScanPayload({
            payload: text,
            source: 'clipboard',
            receivedAt: new Date().toISOString(),
          });
        } catch {
          // Ignore clipboard access contention
        }
      }, 350);
      clipboardWatcherActive = true;
    }

    this.emitStatus({
      state: launchedExe || fileWatcherActive || clipboardWatcherActive ? 'running' : 'idle',
      pid,
      exeName,
      fileWatcherActive,
      clipboardWatcherActive,
      message: launchedExe
        ? `Running ${exeName}${pid ? ` (PID ${pid})` : ''}`
        : 'Bridge active and listening for scans.',
    });

    return this.getStatus();
  }

  async stop() {
    if (this.stdoutReader) {
      try {
        this.stdoutReader.close();
      } catch {
        // ignore
      }
      this.stdoutReader = null;
    }

    if (this.childProcess) {
      const proc = this.childProcess;
      this.childProcess = null;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }

    if (this.fileWatcher) {
      try {
        this.fileWatcher.close();
      } catch {
        // ignore
      }
      this.fileWatcher = null;
    }

    if (this.filePollTimer) {
      clearInterval(this.filePollTimer);
      this.filePollTimer = null;
    }

    if (this.clipboardTimer) {
      clearInterval(this.clipboardTimer);
      this.clipboardTimer = null;
    }

    this.lastFileHash = '';
    this.lastClipboardHash = '';

    this.emitStatus({
      state: 'stopped',
      pid: undefined,
      fileWatcherActive: false,
      clipboardWatcherActive: false,
      message: 'External scanner bridge stopped.',
    });

    return this.getStatus();
  }
}

module.exports = {
  ExternalScannerBridge,
  parseCliArgsString,
  looksLikeBarcodePayload,
  detectBundledScanners,
};
