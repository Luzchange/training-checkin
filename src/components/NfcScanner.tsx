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
} from 'lucide-react';
import {
  isContactlessReaderName,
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
  const androidNfc = typeof window !== 'undefined' ? window.AndroidNfcBridge : undefined;
  const isDesktop = Boolean(desktopBridge?.isDesktop);
  const hasAndroidNfc = Boolean(androidNfc?.isNfcSupported?.());
  const hasWebNfc = typeof window !== 'undefined' && 'NDEFReader' in window;

  const [androidNfcListening, setAndroidNfcListening] = useState<boolean>(() =>
    Boolean(androidNfc?.isNfcSupported?.() && androidNfc?.isNfcEnabled?.())
  );

  const [nfcStatus, setNfcStatus] = useState<NfcStatus>(() => {
    if (isDesktop) {
      return {
        state: 'idle',
        readers: [],
        selectedReader: '',
        message: 'Ready to connect to Windows Smart Card / NFC reader (PC/SC).',
      };
    }
    if (hasAndroidNfc) {
      const enabled = Boolean(androidNfc?.isNfcEnabled?.());
      return {
        state: enabled ? 'listening' : 'unavailable',
        readers: [
          {
            name: 'Android Hardware NFC Reader',
            isContactless: true,
            cardPresent: false,
          },
        ],
        selectedReader: 'Android Hardware NFC Reader',
        message: enabled
          ? 'Android NFC Active — Tap a contactless DoD CAC / PIV card or NFC badge to the back of your phone (records as "Scanned with NFC").'
          : 'NFC is currently turned OFF in Android Settings. Turn on NFC in Phone Settings and tap Refresh NFC.',
      };
    }
    if (hasWebNfc) {
      return {
        state: 'idle',
        readers: [],
        selectedReader: '',
        message: 'Web NFC supported on this browser — tap Start to scan NFC tags.',
      };
    }
    return {
      state: 'unavailable',
      readers: [],
      selectedReader: '',
      message:
        'NFC hardware is not available on this device/browser. Use the Camera tab to scan the front 2D barcode on CACs.',
    };
  });

  const [selectedReader, setSelectedReader] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [fastAutoCheckIn, setFastAutoCheckIn] = useState<boolean>(false);
  const [tagAsNfcOverride, setTagAsNfcOverride] = useState<boolean>(true);
  const [lastTapNotice, setLastTapNotice] = useState<string | null>(null);
  const [webNfcActive, setWebNfcActive] = useState<boolean>(false);

  const fastAutoRef = useRef(fastAutoCheckIn);
  const tagAsNfcRef = useRef(tagAsNfcOverride);
  const isPausedRef = useRef(isPaused);
  const webNfcAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    fastAutoRef.current = fastAutoCheckIn;
  }, [fastAutoCheckIn]);

  useEffect(() => {
    tagAsNfcRef.current = tagAsNfcOverride;
  }, [tagAsNfcOverride]);

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  const handleNfcCardEvent = useCallback(
    (cardEvent: NfcCardEvent) => {
      if (isPausedRef.current) return;
      const rawParsed = parseNfcCardEvent(cardEvent);
      const isContactless =
        rawParsed.sourceType === 'nfc' ||
        isContactlessReaderName(cardEvent.readerName) ||
        tagAsNfcRef.current;
      const parsed: BarcodeParseResult =
        rawParsed.status === 'success'
          ? {
              ...rawParsed,
              sourceType: isContactless ? 'nfc' : 'barcode',
            }
          : rawParsed;

      const timeStr = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      setLastTapNotice(
        parsed.status === 'success'
          ? `${parsed.sourceType === 'nfc' ? 'Scanned with NFC' : 'Smart Card read'} on ${cardEvent.readerName} at ${timeStr}`
          : `Card tapped on ${cardEvent.readerName} at ${timeStr} (${parsed.status})`
      );
      onScanResult(parsed, { fastAutoConfirm: fastAutoRef.current });
    },
    [onScanResult]
  );

  // Subscribe to Native Android Hardware NFC Bridge (when running inside Check-in APK)
  useEffect(() => {
    if (!hasAndroidNfc || !androidNfc) return;
    const enabled = Boolean(androidNfc.isNfcEnabled());
    if (enabled) {
      androidNfc.setReaderActive(true);
      setAndroidNfcListening(true);
    }

    const onAndroidTag = (ev: Event) => {
      const custom = ev as CustomEvent<NfcCardEvent>;
      if (!custom.detail) return;
      handleNfcCardEvent({
        ...custom.detail,
        readerName: custom.detail.readerName || 'Android NFC',
        receivedAt: new Date().toISOString(),
      });
    };

    window.addEventListener('androidNfcCard', onAndroidTag);
    return () => {
      window.removeEventListener('androidNfcCard', onAndroidTag);
    };
  }, [hasAndroidNfc, androidNfc, handleNfcCardEvent]);

  // Subscribe to Windows PC/SC NFC bridge
  useEffect(() => {
    if (!desktopBridge) return;

    let mounted = true;
    Promise.all([desktopBridge.getNfcStatus(), desktopBridge.listNfcReaders()])
      .then(([status, readers]) => {
        if (!mounted) return;
        const mergedReaders = readers.length > 0 ? readers : status.readers;
        setNfcStatus({ ...status, readers: mergedReaders });
        const preferred = selectPreferredNfcReader(mergedReaders, '');
        setSelectedReader((prev) => prev || preferred);
        const activeObj = mergedReaders.find((r) => r.name === preferred);
        if (activeObj) {
          setTagAsNfcOverride(activeObj.isContactless);
        }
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
    if (hasAndroidNfc && androidNfc) {
      const enabled = Boolean(androidNfc.isNfcEnabled());
      setAndroidNfcListening(enabled);
      if (enabled) androidNfc.setReaderActive(true);
      setNfcStatus((prev) => ({
        ...prev,
        state: enabled ? 'listening' : 'unavailable',
        message: enabled
          ? 'Android NFC Active — Tap a contactless DoD CAC / PIV card or NFC badge to the back of your phone.'
          : 'NFC is still turned OFF in Android Settings. Enable NFC in Phone Settings and tap Refresh NFC.',
      }));
      return;
    }

    if (!desktopBridge) return;
    setBusy(true);
    try {
      const readers = await desktopBridge.listNfcReaders();
      const nextPref = selectPreferredNfcReader(readers, selectedReader);
      setSelectedReader(nextPref);
      const matched = readers.find((r) => r.name === nextPref);
      if (matched) setTagAsNfcOverride(matched.isContactless);
      setNfcStatus((prev) => ({
        ...prev,
        readers,
        message:
          readers.length > 0
            ? `Detected ${readers.length} Windows Smart Card / NFC reader(s).`
            : 'No Smart Card or NFC readers detected. Plug in a USB CAC/NFC reader or verify Windows Smart Card service is enabled.',
      }));
    } finally {
      setBusy(false);
    }
  };

  const handleStartListening = async () => {
    if (hasAndroidNfc && androidNfc) {
      const enabled = Boolean(androidNfc.isNfcEnabled());
      if (!enabled) {
        setAndroidNfcListening(false);
        setNfcStatus((prev) => ({
          ...prev,
          state: 'unavailable',
          message: 'Please enable NFC in your Android Phone Settings first, then tap Start.',
        }));
        return;
      }
      androidNfc.setReaderActive(true);
      setAndroidNfcListening(true);
      setNfcStatus((prev) => ({
        ...prev,
        state: 'listening',
        message: 'Android NFC Active — Tap CAC or NFC badge to the back of your phone.',
      }));
      return;
    }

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
          message: 'Web NFC active — tap an NDEF tag to the device (Scanned with NFC).',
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
              onScanResult(
                parsed.status === 'success' ? { ...parsed, sourceType: 'nfc' } : parsed,
                { fastAutoConfirm: fastAutoRef.current }
              );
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
    if (hasAndroidNfc && androidNfc) {
      androidNfc.setReaderActive(false);
      setAndroidNfcListening(false);
      setNfcStatus((prev) => ({
        ...prev,
        state: 'idle',
        message: 'Android NFC listener paused.',
      }));
      return;
    }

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

  const isListening =
    (hasAndroidNfc ? androidNfcListening : nfcStatus.state === 'listening') || webNfcActive;
  const readerDetected = hasAndroidNfc || nfcStatus.readers.length > 0;
  const activeContactless =
    hasAndroidNfc ||
    hasWebNfc ||
    tagAsNfcOverride ||
    nfcStatus.readers.some((r) => r.isContactless);

  return (
    <div className="nfc-scanner space-y-4">
      <div className="p-4 sm:p-5 rounded-xl border border-border bg-card space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
              <Nfc className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h2 className="text-sm font-bold text-foreground">
                  {hasAndroidNfc ? 'Android NFC CAC / Badge Reader' : 'Smart Card / NFC Reader'}
                </h2>
                {readerDetected && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                    Reader Ready
                  </span>
                )}
                {activeContactless && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/25">
                    Scanned with NFC
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {hasAndroidNfc
                  ? 'Contactless ISO 14443-4 CAC / PIV & NFC Badges (Name Only)'
                  : 'Universal Windows USB CAC Smart Card & Contactless NFC (Name Only)'}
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
                ? hasAndroidNfc
                  ? 'Ready — Hold CAC or NFC Badge Against Back of Phone'
                  : 'Ready — Insert CAC or Tap Contactless Smart Card'
                : 'Start Reader to Listen for CAC / NFC Cards'}
            </p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {hasAndroidNfc
                ? 'Reads PIN-free contactless PIV / CAC public name or NFC badge text and tags roster entries as "Scanned with NFC". EDIPI & ID numbers are stripped immediately.'
                : 'Reads PIN-free CAC / PIV public cardholder name via Windows Smart Card (winscard.dll). All ID numbers, branch, and rank are discarded immediately.'}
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
                <span>Stop Reader Listener</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || (!isDesktop && !hasAndroidNfc && !hasWebNfc)}
                onClick={handleStartListening}
                className="btn btn-primary text-xs px-4 py-2.5 font-semibold flex items-center gap-1.5"
              >
                <Play className="w-4 h-4" />
                <span>Start Smart Card / NFC Listener</span>
              </button>
            )}

            {(isDesktop || hasAndroidNfc) && (
              <button
                type="button"
                disabled={busy}
                onClick={handleRefreshReaders}
                className="btn btn-outline text-xs px-3 py-2.5 flex items-center gap-1.5"
                title="Rescan NFC / Smart Card reader status"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{hasAndroidNfc ? 'Refresh NFC' : 'Detect Readers'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Windows PC/SC Reader Selector */}
        {isDesktop && (
          <div className="space-y-2">
            <label htmlFor="nfc-reader-select" className="text-xs font-semibold text-foreground block">
              Windows Smart Card / NFC Reader
            </label>
            <select
              id="nfc-reader-select"
              value={selectedReader}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedReader(val);
                const found = nfcStatus.readers.find((r) => r.name === val);
                if (found) setTagAsNfcOverride(found.isContactless);
              }}
              disabled={isListening}
              className="input w-full text-xs"
            >
              <option value="">All Detected Windows Readers (Auto)</option>
              {nfcStatus.readers.map((reader) => (
                <option key={reader.name} value={reader.name}>
                  {reader.name}
                  {reader.isContactless ? ' [Contactless / NFC]' : ' [USB / Built-in Smart Card]'}
                </option>
              ))}
            </select>

            <label className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-muted/40 border border-border/50 cursor-pointer text-xs">
              <span className="text-muted-foreground">
                Tag check-ins from this reader as <strong className="text-foreground">Scanned with NFC</strong>
              </span>
              <input
                type="checkbox"
                checked={tagAsNfcOverride}
                onChange={(e) => setTagAsNfcOverride(e.target.checked)}
                className="checkbox flex-shrink-0"
              />
            </label>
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
