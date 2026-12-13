import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Usb,
  Terminal,
  FolderOpen,
  Play,
  Square,
  FileText,
  Clipboard,
  UserPlus,
  Volume2,
  VolumeX,
  CheckCircle2,
  AlertCircle,
  Zap,
  ChevronDown,
  ChevronUp,
  Lock,
} from 'lucide-react';
import { parseBarcodePayload } from '../services/barcodeParser';
import {
  DEFAULT_HID_IDLE_FLUSH_MS,
  DEFAULT_SCAN_DEBOUNCE_MS,
  HidBurstTracker,
  hashPayloadForDebounce,
  isEditableElement,
} from '../services/hidScanner';
import { BarcodeParseResult, ScanFeedbackOptions } from '../types';
import {
  DEFAULT_EXTERNAL_SCANNER_CONFIG,
  DesktopScanEvent,
  ExternalScannerConfig,
  ExternalScannerStatus,
} from '../types/desktop';

interface HardwareScannerProps {
  onScanResult: (result: BarcodeParseResult, options?: { fastAutoConfirm?: boolean }) => void;
  onOpenManualEntry: () => void;
  feedbackOptions: ScanFeedbackOptions;
  onToggleFeedback: (type: 'sound' | 'vibration') => void;
  isPaused: boolean;
}

function getBasename(filePath: string): string {
  if (!filePath) return '';
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export const HardwareScanner: React.FC<HardwareScannerProps> = ({
  onScanResult,
  onOpenManualEntry,
  feedbackOptions,
  onToggleFeedback,
  isPaused,
}) => {
  const desktopBridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
  const isDesktop = Boolean(desktopBridge?.isDesktop);

  const captureInputRef = useRef<HTMLInputElement | null>(null);
  const idleFlushTimerRef = useRef<number | null>(null);
  const inputFlushTimerRef = useRef<number | null>(null);
  const lastScanHashRef = useRef<string>('');
  const lastScanTimeRef = useRef<number>(0);

  const [directInput, setDirectInput] = useState<string>('');
  const [fastAutoCheckIn, setFastAutoCheckIn] = useState<boolean>(false);
  const [lastEventSummary, setLastEventSummary] = useState<string | null>(null);

  // External Windows Scanner .exe Bridge state
  const [config, setConfig] = useState<ExternalScannerConfig>(DEFAULT_EXTERNAL_SCANNER_CONFIG);
  const [status, setStatus] = useState<ExternalScannerStatus>({
    state: 'idle',
    fileWatcherActive: false,
    clipboardWatcherActive: false,
  });
  const [bundledScanners, setBundledScanners] = useState<string[]>([]);
  const [bridgeExpanded, setBridgeExpanded] = useState<boolean>(true);
  const [bridgeBusy, setBridgeBusy] = useState<boolean>(false);
  const [bridgeNotice, setBridgeNotice] = useState<string | null>(null);

  const fastAutoRef = useRef(fastAutoCheckIn);
  useEffect(() => {
    fastAutoRef.current = fastAutoCheckIn;
  }, [fastAutoCheckIn]);

  // Process a raw payload safely: debounce by hash, parse immediately, never retain raw string
  const processRawPayload = useCallback(
    (rawPayload: string, sourceLabel: string) => {
      if (!rawPayload || !rawPayload.trim()) return;

      const now = Date.now();
      const payloadHash = hashPayloadForDebounce(rawPayload);
      if (
        payloadHash === lastScanHashRef.current &&
        now - lastScanTimeRef.current < DEFAULT_SCAN_DEBOUNCE_MS
      ) {
        return;
      }

      lastScanHashRef.current = payloadHash;
      lastScanTimeRef.current = now;

      const parsed = parseBarcodePayload(rawPayload);
      const timeStr = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      setLastEventSummary(
        parsed.status === 'success'
          ? `Last scan via ${sourceLabel} at ${timeStr} (parsed)`
          : `Last scan via ${sourceLabel} at ${timeStr} (${parsed.status})`
      );

      onScanResult(parsed, { fastAutoConfirm: fastAutoRef.current });
    },
    [onScanResult]
  );

  // Global USB / Bluetooth HID keyboard-wedge capture
  useEffect(() => {
    if (isPaused) {
      return;
    }

    const tracker = new HidBurstTracker({
      onPayload: (payload) => processRawPayload(payload, 'USB/HID Scanner'),
    });

    const clearIdleTimer = () => {
      if (idleFlushTimerRef.current !== null) {
        window.clearTimeout(idleFlushTimerRef.current);
        idleFlushTimerRef.current = null;
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // Do not hijack typing inside any editable control (the direct scanner input handles itself)
      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
        tracker.reset();
        clearIdleTimer();
        return;
      }

      const consumed = tracker.handleKey(e.key, Date.now(), {
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
      });

      if (consumed) {
        e.preventDefault();
        clearIdleTimer();
        return;
      }

      clearIdleTimer();
      if (tracker.getPendingLength() > 0) {
        idleFlushTimerRef.current = window.setTimeout(() => {
          tracker.flushIfComplete();
        }, DEFAULT_HID_IDLE_FLUSH_MS);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      clearIdleTimer();
      tracker.reset();
    };
  }, [isPaused, processRawPayload]);

  // Keep direct scanner input clean on unmount
  useEffect(() => {
    return () => {
      if (inputFlushTimerRef.current !== null) {
        window.clearTimeout(inputFlushTimerRef.current);
      }
    };
  }, []);

  // Load saved external .exe bridge configuration & subscribe to Desktop IPC events
  useEffect(() => {
    if (!desktopBridge) return;

    let mounted = true;
    Promise.all([
      desktopBridge.loadScannerConfig(),
      desktopBridge.getExternalScannerStatus(),
      desktopBridge.detectBundledScanners(),
    ])
      .then(([savedConfig, currentStatus, detected]) => {
        if (!mounted) return;
        setConfig(savedConfig);
        setStatus(currentStatus);
        setBundledScanners(detected);
      })
      .catch(() => {
        // Ignore initialization errors if bridge unavailable
      });

    const unsubScan = desktopBridge.onScanPayload((event: DesktopScanEvent) => {
      if (isPaused) return;
      const label =
        event.source === 'external_stdout'
          ? 'External .exe (stdout)'
          : event.source === 'watch_file'
            ? 'External .exe (watch file)'
            : 'Clipboard Bridge';
      processRawPayload(event.payload, label);
    });

    const unsubStatus = desktopBridge.onStatusChange((nextStatus: ExternalScannerStatus) => {
      if (!mounted) return;
      setStatus(nextStatus);
    });

    return () => {
      mounted = false;
      unsubScan();
      unsubStatus();
    };
  }, [desktopBridge, isPaused, processRawPayload]);

  // Direct masked scanner input submission (handles USB/Bluetooth wedge + paste)
  const submitDirectInput = (value: string) => {
    if (inputFlushTimerRef.current !== null) {
      window.clearTimeout(inputFlushTimerRef.current);
      inputFlushTimerRef.current = null;
    }
    const raw = value;
    setDirectInput('');
    if (raw.trim().length > 0) {
      processRawPayload(raw, 'Scanner Input');
    }
  };

  const handleDirectInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setDirectInput(val);

    if (inputFlushTimerRef.current !== null) {
      window.clearTimeout(inputFlushTimerRef.current);
    }

    // Auto-submit if a scanner without Enter suffix emits a full 88+ char PDF417 burst
    if (val.length >= 88) {
      inputFlushTimerRef.current = window.setTimeout(() => {
        submitDirectInput(val);
      }, 260);
    }
  };

  const handleDirectInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      submitDirectInput(directInput);
    }
  };

  const updateConfig = async (patch: Partial<ExternalScannerConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    setBridgeNotice(null);
    if (desktopBridge) {
      try {
        await desktopBridge.saveScannerConfig(next);
      } catch {
        // Ignore save failures during typing
      }
    }
  };

  const handleBrowseExe = async () => {
    if (!desktopBridge) return;
    const selected = await desktopBridge.selectScannerExe();
    if (selected) {
      await updateConfig({ exePath: selected });
    }
  };

  const handleBrowseWatchFile = async () => {
    if (!desktopBridge) return;
    const selected = await desktopBridge.selectWatchFile();
    if (selected) {
      await updateConfig({ watchFilePath: selected });
    }
  };

  const handleStartBridge = async () => {
    if (!desktopBridge) return;
    if (!config.exePath && !config.watchFilePath && !config.watchClipboard) {
      setBridgeNotice(
        'Select a scanner .exe, choose a watch file, or enable clipboard bridge first. (Keyboard-wedge USB scanners already work above without launching anything.)'
      );
      return;
    }
    setBridgeBusy(true);
    setBridgeNotice(null);
    try {
      await desktopBridge.saveScannerConfig(config);
      const nextStatus = await desktopBridge.startExternalScanner(config);
      setStatus(nextStatus);
    } catch (err: unknown) {
      setBridgeNotice(err instanceof Error ? err.message : 'Unable to start scanner bridge.');
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleStopBridge = async () => {
    if (!desktopBridge) return;
    setBridgeBusy(true);
    setBridgeNotice(null);
    try {
      const nextStatus = await desktopBridge.stopExternalScanner();
      setStatus(nextStatus);
    } finally {
      setBridgeBusy(false);
    }
  };

  const isBridgeActive =
    status.state === 'running' || status.fileWatcherActive || status.clipboardWatcherActive;

  return (
    <div className="hardware-scanner space-y-4">
      {/* Primary USB / Bluetooth HID Scanner Card */}
      <div className="p-4 rounded-xl border border-border bg-card space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
              <Usb className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-foreground">
                USB / Bluetooth 2D Scanner
              </h2>
              <p className="text-xs text-muted-foreground">
                Ready for HID keyboard-wedge CAC PDF417 scans
              </p>
            </div>
          </div>

          <span
            className={`text-[11px] font-semibold px-2.5 py-1 rounded-full flex items-center gap-1.5 flex-shrink-0 border ${
              isPaused
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isPaused ? 'bg-amber-500' : 'bg-emerald-500 animate-pulse'
              }`}
            />
            <span>{isPaused ? 'Paused' : 'Listening'}</span>
          </span>
        </div>

        {/* Masked Direct Capture Input (works for all USB/BT scanners & keyboard-wedge .exes) */}
        <div className="space-y-1.5">
          <label
            htmlFor="hid-scanner-input"
            className="text-xs font-semibold text-foreground flex items-center justify-between gap-2"
          >
            <span>Direct Scanner Capture Box</span>
            <span className="text-[11px] font-normal text-muted-foreground flex items-center gap-1">
              <Lock className="w-3 h-3" />
              <span>Masked for privacy</span>
            </span>
          </label>
          <div className="flex gap-2">
            <input
              ref={captureInputRef}
              id="hid-scanner-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={directInput}
              onChange={handleDirectInputChange}
              onKeyDown={handleDirectInputKeyDown}
              disabled={isPaused}
              placeholder="Scan front CAC PDF417 barcode now..."
              aria-label="Direct barcode scanner input (masked for privacy)"
              className="input flex-1 text-sm"
            />
            <button
              type="button"
              onClick={() => captureInputRef.current?.focus()}
              className="btn btn-secondary text-xs px-3 flex-shrink-0"
              title="Focus the scanner input field"
            >
              Focus
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            Scan the <strong>front 2D PDF417 barcode</strong> on the CAC. Global HID capture also listens automatically anywhere on this screen. Raw scan data is parsed in memory and immediately cleared.
          </p>
        </div>

        {/* Fast-line opt-in toggle */}
        <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-muted/50 border border-border/50 cursor-pointer">
          <div className="flex items-start gap-2 min-w-0">
            <Zap className="w-4 h-4 text-primary flex-shrink-0 mt-0.5" />
            <div className="text-xs min-w-0">
              <span className="font-semibold text-foreground block">
                Fast-Line Auto Check-In
              </span>
              <span className="text-muted-foreground block text-[11px] leading-tight mt-0.5">
                Automatically add verified non-duplicate scans without clicking Confirm each time (duplicates and unrecognized scans still prompt).
              </span>
            </div>
          </div>
          <input
            type="checkbox"
            checked={fastAutoCheckIn}
            onChange={(e) => setFastAutoCheckIn(e.target.checked)}
            className="checkbox flex-shrink-0"
          />
        </label>

        {lastEventSummary && (
          <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 bg-muted/40 px-3 py-2 rounded-lg border border-border/50">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
            <span className="truncate">{lastEventSummary}</span>
          </div>
        )}

        {/* Controls Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleFeedback('sound')}
              title={feedbackOptions.soundEnabled ? 'Mute scan sound' : 'Enable scan sound'}
              aria-label={feedbackOptions.soundEnabled ? 'Mute scan sound' : 'Enable scan sound'}
              className={`btn btn-ghost p-2 ${
                feedbackOptions.soundEnabled ? 'text-primary' : 'text-muted-foreground'
              }`}
            >
              {feedbackOptions.soundEnabled ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenManualEntry}
            className="btn btn-outline text-xs px-3 py-2 flex items-center gap-1.5"
          >
            <UserPlus className="w-4 h-4" />
            <span>Manual Entry</span>
          </button>
        </div>
      </div>

      {/* External Windows Scanner .exe Bridge Card */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <button
          type="button"
          onClick={() => setBridgeExpanded(!bridgeExpanded)}
          className="w-full p-4 flex items-center justify-between gap-2 text-left bg-card cursor-pointer"
          aria-expanded={bridgeExpanded}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-muted flex items-center justify-center flex-shrink-0 text-foreground">
              <Terminal className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <span className="text-sm font-bold text-foreground block">
                External Windows Scanner (.exe) Bridge
              </span>
              <span className="text-xs text-muted-foreground block">
                {isDesktop
                  ? isBridgeActive
                    ? `Active${status.exeName ? ` • ${status.exeName}` : ''}${
                        status.pid ? ` (PID ${status.pid})` : ''
                      }`
                    : 'Connect or wrap an existing local Windows scanner .exe'
                  : 'Available when running the Portable Windows .exe'}
              </span>
            </div>
          </div>

          {bridgeExpanded ? (
            <ChevronUp className="w-4 h-4 text-muted-foreground flex-shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0" />
          )}
        </button>

        {bridgeExpanded && (
          <div className="p-4 pt-0 space-y-3 border-t border-border/50">
            {!isDesktop ? (
              <div className="mt-3 p-3 rounded-lg bg-muted/50 border border-border/50 text-xs text-muted-foreground space-y-1.5 leading-relaxed">
                <p className="font-semibold text-foreground">Running in Web Browser Mode</p>
                <p>
                  USB / Bluetooth keyboard-wedge scanners work directly in this browser using the scanner box above. To launch a local Windows scanner <code>.exe</code>, capture its stdout, or watch a local scan output file, launch the portable <strong>Check-in-Portable.exe</strong> desktop app.
                </p>
              </div>
            ) : (
              <div className="mt-3 space-y-3">
                {/* Auto-detected sidecar .exe files in ./scanner/ */}
                {bundledScanners.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-primary/5 border border-primary/20 space-y-1.5">
                    <span className="text-[11px] font-semibold text-primary block">
                      Detected in local scanner/ folder:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {bundledScanners.map((exe) => (
                        <button
                          key={exe}
                          type="button"
                          onClick={() => updateConfig({ exePath: exe })}
                          className="btn btn-outline text-[11px] py-1 px-2.5"
                          title={exe}
                        >
                          {getBasename(exe)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Scanner .exe file selector */}
                <div className="space-y-1">
                  <label
                    htmlFor="external-exe-path"
                    className="text-xs font-semibold text-foreground block"
                  >
                    Scanner Executable (.exe) — Optional
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="external-exe-path"
                      type="text"
                      value={config.exePath}
                      onChange={(e) => updateConfig({ exePath: e.target.value })}
                      placeholder="C:\Path\To\YourScanner.exe"
                      className="input flex-1 text-xs font-mono min-w-0"
                    />
                    <button
                      type="button"
                      onClick={handleBrowseExe}
                      className="btn btn-secondary text-xs px-3 flex items-center gap-1.5 flex-shrink-0"
                    >
                      <FolderOpen className="w-4 h-4" />
                      <span>Browse</span>
                    </button>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Each stdout line emitted by the <code>.exe</code> is automatically parsed as a scan (or leave running as a keyboard-wedge app).
                  </p>
                </div>

                {/* Optional CLI args */}
                <div className="space-y-1">
                  <label
                    htmlFor="external-exe-args"
                    className="text-xs font-medium text-foreground block"
                  >
                    Launch Arguments (Optional)
                  </label>
                  <input
                    id="external-exe-args"
                    type="text"
                    value={config.args}
                    onChange={(e) => updateConfig({ args: e.target.value })}
                    placeholder="e.g. --stdout --port COM3"
                    className="input w-full text-xs font-mono"
                  />
                </div>

                {/* Watch output file */}
                <div className="space-y-1.5 pt-2 border-t border-border/50">
                  <label
                    htmlFor="watch-file-path"
                    className="text-xs font-semibold text-foreground flex items-center gap-1.5"
                  >
                    <FileText className="w-3.5 h-3.5 text-primary" />
                    <span>Watch Scan Output File (Optional)</span>
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="watch-file-path"
                      type="text"
                      value={config.watchFilePath}
                      onChange={(e) => updateConfig({ watchFilePath: e.target.value })}
                      placeholder="e.g. C:\Scans\latest_scan.txt"
                      className="input flex-1 text-xs font-mono min-w-0"
                    />
                    <button
                      type="button"
                      onClick={handleBrowseWatchFile}
                      className="btn btn-outline text-xs px-3 flex-shrink-0"
                    >
                      Browse
                    </button>
                  </div>
                  {config.watchFilePath && (
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={config.clearWatchFileAfterRead}
                        onChange={(e) =>
                          updateConfig({ clearWatchFileAfterRead: e.target.checked })
                        }
                        className="checkbox"
                      />
                      <span>Clear file contents immediately after reading (recommended for privacy)</span>
                    </label>
                  )}
                </div>

                {/* Opt-in Clipboard watcher */}
                <div className="space-y-1.5 pt-2 border-t border-border/50">
                  <label className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                    <span className="font-semibold text-foreground flex items-center gap-1.5">
                      <Clipboard className="w-3.5 h-3.5 text-primary" />
                      <span>Monitor Clipboard from Scanner Utility</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={config.watchClipboard}
                      onChange={(e) => updateConfig({ watchClipboard: e.target.checked })}
                      className="checkbox"
                    />
                  </label>
                  {config.watchClipboard && (
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.clearClipboardAfterRead}
                        onChange={(e) =>
                          updateConfig({ clearClipboardAfterRead: e.target.checked })
                        }
                        className="checkbox"
                      />
                      <span>Clear Windows clipboard immediately after capturing valid scan</span>
                    </label>
                  )}
                </div>

                {/* Status / Notice Banner */}
                {(bridgeNotice || status.message) && (
                  <div
                    className={`p-2.5 rounded-lg text-xs flex items-start gap-2 border ${
                      status.state === 'error' || bridgeNotice
                        ? 'bg-destructive/10 border-destructive/30 text-destructive'
                        : 'bg-muted/50 border-border text-muted-foreground'
                    }`}
                  >
                    <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                    <span className="break-words min-w-0">
                      {bridgeNotice || status.message}
                    </span>
                  </div>
                )}

                {/* Launch / Stop Controls */}
                <div className="flex gap-2 pt-1">
                  {isBridgeActive ? (
                    <button
                      type="button"
                      disabled={bridgeBusy}
                      onClick={handleStopBridge}
                      className="btn btn-destructive flex-1 text-xs font-semibold flex items-center justify-center gap-1.5"
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>Stop External Bridge</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={bridgeBusy}
                      onClick={handleStartBridge}
                      className="btn btn-primary flex-1 text-xs font-semibold flex items-center justify-center gap-1.5"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Launch / Connect Scanner Bridge</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
