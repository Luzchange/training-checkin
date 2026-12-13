import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Nfc,
  RefreshCw,
  Play,
  Square,
  UserPlus,
  Volume2,
  VolumeX,
  CheckCircle2,
  AlertCircle,
  Zap,
  ShieldCheck,
} from 'lucide-react';
import {
  NfcCardEvent,
  NfcStatus,
  parseNfcCardEvent,
  parseNfcNdefText,
  selectPreferredNfcReader,
} from '../services/nfcParser';
import { BarcodeParseResult, ScanFeedbackOptions } from '../types';
import jmasLogo from '../assets/jmas-spartan-logo.png';

interface NfcScannerProps {
  onScanResult: (result: BarcodeParseResult, options?: { fastAutoConfirm?: boolean }) => void;
  onOpenManualEntry: () => void;
  feedbackOptions: ScanFeedbackOptions;
  onToggleFeedback: (type: 'sound' | 'vibration') => void;
  isPaused: boolean;
}

export const NfcScanner: React.FC<NfcScannerProps> = ({
  onScanResult,
  onOpenManualEntry,
  feedbackOptions,
  onToggleFeedback,
  isPaused,
}) => {
  const desktopBridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
  const isDesktop = Boolean(desktopBridge?.isDesktop);
  const hasWebNfc = typeof window !== 'undefined' && 'NDEFReader' in window;

  const [nfcStatus, setNfcStatus] = useState<NfcStatus>({
    state: 'idle',
    readers: [],
    selectedReader: '',
    message: isDesktop
      ? 'Ready to connect to Panasonic Toughpad FZ-M1 NFC / Windows PC/SC reader.'
      : hasWebNfc
        ? 'Web NFC supported on this browser.'
        : 'Windows PC/SC NFC requires running the portable Check-in Windows app.',
  });
  const [selectedReader, setSelectedReader] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [fastAutoCheckIn, setFastAutoCheckIn] = useState<boolean>(false);
  const [lastTapNotice, setLastTapNotice] = useState<string | null>(null);
  const [webNfcActive, setWebNfcActive] = useState<boolean>(false);

  const fastAutoRef = useRef(fastAutoCheckIn);
  const isPausedRef = useRef(isPaused);
  const webNfcAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    fastAutoRef.current = fastAutoCheckIn;
  }, [fastAutoCheckIn]);

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  const handleNfcCardEvent = useCallback(
    (cardEvent: NfcCardEvent) => {
      if (isPausedRef.current) return;
      const parsed = parseNfcCardEvent(cardEvent);
      const timeStr = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      setLastTapNotice(
        parsed.status === 'success'
          ? `Card tapped on ${cardEvent.readerName} at ${timeStr} (parsed)`
          : `Card tapped on ${cardEvent.readerName} at ${timeStr} (${parsed.status})`
      );
      onScanResult(parsed, { fastAutoConfirm: fastAutoRef.current });
    },
    [onScanResult]
  );

  // Subscribe to Windows PC/SC NFC bridge
  useEffect(() => {
    if (!desktopBridge) return;

    let mounted = true;
    Promise.all([desktopBridge.getNfcStatus(), desktopBridge.listNfcReaders()])
      .then(([status, readers]) => {
        if (!mounted) return;
        const mergedReaders = readers.length > 0 ? readers : status.readers;
        setNfcStatus({ ...status, readers: mergedReaders });
        setSelectedReader((prev) => selectPreferredNfcReader(mergedReaders, prev));
      })
      .catch(() => {
        // Ignore bridge init errors
      });

    const unsubCard = desktopBridge.onNfcCard(handleNfcCardEvent);
    const unsubStatus = desktopBridge.onNfcStatusChange((nextStatus: NfcStatus) => {
      if (!mounted) return;
      setNfcStatus(nextStatus);
      if (nextStatus.readers.length > 0) {
        setSelectedReader((prev) => selectPreferredNfcReader(nextStatus.readers, prev));
      }
    });

    return () => {
      mounted = false;
      unsubCard();
      unsubStatus();
    };
  }, [desktopBridge, handleNfcCardEvent]);

  // Cleanup Web NFC abort controller on unmount
  useEffect(() => {
    return () => {
      if (webNfcAbortRef.current) {
        webNfcAbortRef.current.abort();
        webNfcAbortRef.current = null;
      }
    };
  }, []);

  const handleRefreshReaders = async () => {
    if (!desktopBridge) return;
    setBusy(true);
    try {
      const readers = await desktopBridge.listNfcReaders();
      setSelectedReader((prev) => selectPreferredNfcReader(readers, prev));
      setNfcStatus((prev) => ({
        ...prev,
        readers,
        message:
          readers.length > 0
            ? `Detected ${readers.length} Windows PC/SC reader(s).`
            : 'No PC/SC NFC or Smart Card readers detected. Verify Panasonic FZ-M1 NFC is enabled in BIOS/Device Manager.',
      }));
    } finally {
      setBusy(false);
    }
  };

  const handleStartListening = async () => {
    if (desktopBridge) {
      setBusy(true);
      try {
        const next = await desktopBridge.startNfcReader(selectedReader);
        setNfcStatus(next);
      } finally {
        setBusy(false);
      }
      return;
    }

    // Optional Web NFC fallback (Android Chrome)
    if (hasWebNfc) {
      try {
        const controller = new AbortController();
        webNfcAbortRef.current = controller;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ndef = new (window as any).NDEFReader();
        await ndef.scan({ signal: controller.signal });
        setWebNfcActive(true);
        setNfcStatus((prev) => ({
          ...prev,
          state: 'listening',
          message: 'Web NFC active — tap an NDEF tag to the device.',
        }));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ndef.onreading = (event: any) => {
          if (isPausedRef.current) return;
          const records = event?.message?.records || [];
          const decoder = new TextDecoder();
          for (const rec of records) {
            if (rec.recordType === 'text') {
              const text = decoder.decode(rec.data);
              const parsed = parseNfcNdefText(text);
              onScanResult(parsed, { fastAutoConfirm: fastAutoRef.current });
              return;
            }
          }
          onScanResult({
            status: 'unsupported',
            rawSymbology: 'Web NFC',
            errorMessage: 'NFC tag contained no readable text record. Use Barcode or Manual Entry.',
          });
        };
      } catch (err: unknown) {
        setWebNfcActive(false);
        setNfcStatus((prev) => ({
          ...prev,
          state: 'error',
          message: err instanceof Error ? err.message : 'Unable to start Web NFC.',
        }));
      }
    }
  };

  const handleStopListening = async () => {
    if (desktopBridge) {
      setBusy(true);
      try {
        const next = await desktopBridge.stopNfcReader();
        setNfcStatus(next);
      } finally {
        setBusy(false);
      }
      return;
    }

    if (webNfcAbortRef.current) {
      webNfcAbortRef.current.abort();
      webNfcAbortRef.current = null;
    }
    setWebNfcActive(false);
    setNfcStatus((prev) => ({
      ...prev,
      state: 'idle',
      message: 'NFC listener stopped.',
    }));
  };

  const isListening = nfcStatus.state === 'listening' || webNfcActive;
  const fzM1Detected = nfcStatus.readers.some((r) => r.isPanasonicFzM1Match);

  return (
    <div className="nfc-scanner space-y-4">
      <div className="p-4 rounded-xl border border-border bg-card space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
              <Nfc className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h2 className="text-sm font-bold text-foreground">
                  Panasonic FZ-M1 NFC / PC/SC
                </h2>
                {fzM1Detected && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                    FZ-M1 / Contactless Ready
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                ISO 14443 contactless smart card (PIV/CAC) &amp; NFC NDEF badges
              </p>
            </div>
          </div>

          <span
            className={`text-[11px] font-semibold px-2.5 py-1 rounded-full flex items-center gap-1.5 flex-shrink-0 border ${
              isListening
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-muted border-border text-muted-foreground'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isListening ? 'bg-emerald-500 animate-pulse' : 'bg-muted-foreground'
              }`}
            />
            <span>{isListening ? (isPaused ? 'Paused' : 'Tap Ready') : 'Idle'}</span>
          </span>
        </div>

        {/* Contactless Tap Zone Card */}
        <div className="p-5 rounded-2xl border-2 border-dashed border-border bg-muted/40 text-center flex flex-col items-center justify-center space-y-3">
          <div
            className={`p-2 rounded-full ${
              isListening ? 'bg-primary/10 animate-pulse' : 'bg-muted'
            }`}
          >
            <img
              src={jmasLogo}
              alt="JMAS Check-in NFC Tap Sensor"
              className="w-16 h-16 rounded-full shadow-sm select-none"
            />
          </div>
          <div className="space-y-1 max-w-sm">
            <p className="text-sm font-bold text-foreground">
              {isListening
                ? 'Ready — Tap Card on FZ-M1 NFC Sensor'
                : 'Tap Start NFC to Listen for Cards'}
            </p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Reads PIN-free PIV/CAC contactless certificates (<code>5FC101</code>/<code>5FC105</code>) and ISO 14443 Type 4 NDEF tags via Windows <code>winscard.dll</code>. EDIPI numbers are stripped immediately.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 pt-1 w-full">
            {isListening ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleStopListening}
                className="btn btn-destructive text-xs px-4 py-2.5 font-semibold flex items-center gap-1.5"
              >
                <Square className="w-4 h-4" />
                <span>Stop NFC Listener</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || (!isDesktop && !hasWebNfc)}
                onClick={handleStartListening}
                className="btn btn-primary text-xs px-4 py-2.5 font-semibold flex items-center gap-1.5"
              >
                <Play className="w-4 h-4" />
                <span>Start FZ-M1 NFC Listener</span>
              </button>
            )}

            {isDesktop && (
              <button
                type="button"
                disabled={busy}
                onClick={handleRefreshReaders}
                className="btn btn-outline text-xs px-3 py-2.5 flex items-center gap-1.5"
                title="Rescan Windows PC/SC Smart Card / NFC readers"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Detect Readers</span>
              </button>
            )}
          </div>
        </div>

        {/* Windows PC/SC Reader Selector */}
        {isDesktop && (
          <div className="space-y-1.5">
            <label htmlFor="nfc-reader-select" className="text-xs font-semibold text-foreground block">
              Windows PC/SC NFC / Smart Card Reader
            </label>
            <select
              id="nfc-reader-select"
              value={selectedReader}
              onChange={(e) => setSelectedReader(e.target.value)}
              disabled={isListening}
              className="input w-full text-xs"
            >
              <option value="">All Detected Readers (Auto — Panasonic FZ-M1 Priority)</option>
              {nfcStatus.readers.map((reader) => (
                <option key={reader.name} value={reader.name}>
                  {reader.name}
                  {reader.isPanasonicFzM1Match
                    ? ' [FZ-M1 / Contactless NFC]'
                    : reader.isContactless
                      ? ' [Contactless]'
                      : ' [Contact Smart Card]'}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Status / Diagnostics Banner */}
        {nfcStatus.message && (
          <div
            className={`p-3 rounded-lg text-xs flex items-start gap-2 border ${
              nfcStatus.state === 'error' || nfcStatus.state === 'unavailable'
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                : 'bg-muted/50 border-border text-muted-foreground'
            }`}
          >
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span className="break-words min-w-0 leading-relaxed">{nfcStatus.message}</span>
          </div>
        )}

        {/* Fast-line opt-in toggle */}
        <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-muted/50 border border-border/50 cursor-pointer">
          <div className="flex items-start gap-2 min-w-0">
            <Zap className="w-4 h-4 text-primary flex-shrink-0 mt-0.5" />
            <div className="text-xs min-w-0">
              <span className="font-semibold text-foreground block">
                Fast-Line Auto Check-In
              </span>
              <span className="text-muted-foreground block text-[11px] leading-tight mt-0.5">
                Automatically add verified non-duplicate NFC taps without clicking Confirm each time.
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

        {lastTapNotice && (
          <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 bg-muted/40 px-3 py-2 rounded-lg border border-border/50">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
            <span className="truncate">{lastTapNotice}</span>
          </div>
        )}

        {/* FZ-M1 Field Compatibility Note */}
        <div className="p-3 rounded-lg bg-primary/5 border border-primary/20 text-[11px] text-muted-foreground flex items-start gap-2 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-primary flex-shrink-0 mt-0.5" />
          <div>
            <strong className="text-foreground">Panasonic FZ-M1 Notes:</strong> Ensure the Panasonic Smart Card / NFC driver is installed and Windows <em>Smart Card</em> service is enabled. Older contact-only CACs that do not expose a contactless PIV applet can be checked in via the <strong>USB / .exe</strong> barcode tab or <strong>Camera</strong> tab.
          </div>
        </div>

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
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
    </div>
  );
};
