import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Smartphone,
  Wifi,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  QrCode,
  Play,
  Square,
  ShieldCheck,
  ArrowLeft,
  Send,
  Copy,
  Check,
} from 'lucide-react';
import {
  encodeQrMatrix,
  normalizeServerUrl,
  parsePhonePairingQr,
  PhoneBridgeStatus,
  pingDesktopCompanion,
  sendNameOnlyScanToDesktop,
} from '../services/phoneCompanionService';
import { BarcodeParseResult, ScanFeedbackOptions } from '../types';
import { triggerScanFeedback } from '../services/feedbackService';
import { MobileScanner } from './MobileScanner';

interface QrSvgProps {
  value: string;
  label: string;
}

const QrCodeSvg: React.FC<QrSvgProps> = ({ value, label }) => {
  const matrix = useMemo(() => encodeQrMatrix(value), [value]);
  if (!matrix) return null;
  const rows = matrix.modules.length;
  const cols = matrix.modules[0]?.length || rows;

  return (
    <div
      className="inline-flex flex-col items-center rounded-xl border border-border shadow-sm"
      style={{ backgroundColor: '#ffffff', padding: '14px' }}
    >
      <svg
        width={216}
        height={216}
        viewBox={`0 0 ${cols} ${rows}`}
        role="img"
        aria-label={label}
        style={{ width: '216px', height: '216px', display: 'block' }}
        shapeRendering="crispEdges"
      >
        <rect width={cols} height={rows} fill="#ffffff" />
        {matrix.modules.map((row, y) =>
          row.map((cell, x) =>
            cell ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#000000" /> : null
          )
        )}
      </svg>
    </div>
  );
};

interface PhoneCompanionPanelProps {
  feedbackOptions: ScanFeedbackOptions;
  onToggleFeedback: (type: 'sound' | 'vibration') => void;
  onOpenManualEntry?: () => void;
  onBack?: () => void;
  autoConfirmDesktopPhoneScans?: boolean;
  onToggleAutoConfirmDesktopPhoneScans?: (enabled: boolean) => void;
}

export const PhoneCompanionPanel: React.FC<PhoneCompanionPanelProps> = ({
  feedbackOptions,
  onToggleFeedback,
  onOpenManualEntry,
  onBack,
  autoConfirmDesktopPhoneScans = true,
  onToggleAutoConfirmDesktopPhoneScans,
}) => {
  const desktopBridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
  const isDesktop = Boolean(desktopBridge?.isDesktop);

  // ==================== DESKTOP (.EXE) RECEIVER STATE ====================
  const [bridgeStatus, setBridgeStatus] = useState<PhoneBridgeStatus>({
    state: 'idle',
    pin: '',
    ips: [],
    primaryIp: '',
    httpPort: 0,
    httpsPort: 0,
    apkPairPayload: '',
    webScannerUrl: '',
    connectedPhones: 0,
    scansReceived: 0,
    lastScanName: '',
    lastScanAt: '',
    message: 'Starting Phone-to-EXE local bridge...',
  });
  const [qrMode, setQrMode] = useState<'browser' | 'apk'>('browser');
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // ==================== PHONE (.APK / MOBILE WEB) SENDER STATE ====================
  const [serverInput, setServerInput] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    if (params.get('remote') === '1') {
      return window.location.origin;
    }
    return '';
  });
  const [pinInput, setPinInput] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    return (params.get('pin') || '').trim();
  });
  const [pairedServerUrl, setPairedServerUrl] = useState<string>('');
  const [pairedPcName, setPairedPcName] = useState<string>('');
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [scanningPairQr, setScanningPairQr] = useState(false);
  const [sentCount, setSentCount] = useState(0);
  const [lastSentName, setLastSentName] = useState<string>('');
  const [sendStatusNotice, setSendStatusNotice] = useState<string | null>(null);
  const [airGapRelayQr, setAirGapRelayQr] = useState<string | null>(null);
  const [gateLabel, setGateLabel] = useState<string>('Gate 1');

  // Desktop: Start & subscribe to PhoneCompanionBridge automatically
  useEffect(() => {
    if (!desktopBridge?.startPhoneBridge) return;
    let mounted = true;

    desktopBridge
      .getPhoneBridgeStatus?.()
      .then((st) => {
        if (!mounted || !st) return;
        if (st.state === 'running') {
          setBridgeStatus(st);
        } else {
          return desktopBridge.startPhoneBridge?.().then((started) => {
            if (mounted && started) setBridgeStatus(started);
          });
        }
      })
      .catch(() => {});

    const unsub = desktopBridge.onPhoneStatusChange?.((next) => {
      if (mounted) setBridgeStatus(next);
    });

    return () => {
      mounted = false;
      if (unsub) unsub();
    };
  }, [desktopBridge]);

  const handleToggleDesktopBridge = async () => {
    if (!desktopBridge) return;
    setDesktopBusy(true);
    try {
      const next =
        bridgeStatus.state === 'running'
          ? await desktopBridge.stopPhoneBridge?.()
          : await desktopBridge.startPhoneBridge?.();
      if (next) setBridgeStatus(next);
    } finally {
      setDesktopBusy(false);
    }
  };

  const handleRegeneratePin = async () => {
    if (!desktopBridge?.regeneratePhonePin) return;
    setDesktopBusy(true);
    try {
      const next = await desktopBridge.regeneratePhonePin();
      if (next) setBridgeStatus(next);
    } finally {
      setDesktopBusy(false);
    }
  };

  const handleSelectIp = async (ip: string) => {
    if (!desktopBridge?.setPhonePrimaryIp) return;
    const next = await desktopBridge.setPhonePrimaryIp(ip);
    if (next) setBridgeStatus(next);
  };

  // Phone: Connect to PC (.exe) with Gate Label
  const connectToDesktop = useCallback(async (hostRaw: string, pinRaw: string, gateRaw?: string) => {
    setPairingError(null);
    setPairingBusy(true);
    try {
      const normalizedUrl = normalizeServerUrl(hostRaw);
      const activeGate = (gateRaw ?? gateLabel).trim() || 'Gate 1';
      const res = await pingDesktopCompanion(normalizedUrl, pinRaw, activeGate);
      if (res.ok) {
        setPairedServerUrl(normalizedUrl);
        setPairedPcName(res.pcName || normalizedUrl);
        setServerInput(normalizedUrl);
        setPinInput(pinRaw.trim());
        setScanningPairQr(false);
        setSendStatusNotice(
          `Connected to ${res.pcName || 'Windows .exe'} as ${activeGate} — scan CAC front barcodes below!`
        );
      } else {
        setPairedServerUrl('');
        setPairingError(res.error || 'Could not pair with PC (.exe).');
      }
    } finally {
      setPairingBusy(false);
    }
  }, [gateLabel]);

  // Auto-connect on phone if launched from ?remote=1&pin=XXXXXX QR URL
  useEffect(() => {
    if (isDesktop || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const pin = (params.get('pin') || '').trim();
    if (params.get('remote') === '1' && /^\d{6}$/.test(pin)) {
      void connectToDesktop(window.location.origin, pin);
    }
  }, [isDesktop, connectToDesktop]);

  // Phone: Handle camera scan (either Pairing QR or CAC/State ID barcode!)
  const handlePhoneRawDecoded = useCallback(
    (rawText: string): boolean => {
      const pair = parsePhonePairingQr(rawText);
      if (pair) {
        triggerScanFeedback('success', feedbackOptions);
        void connectToDesktop(pair.serverUrl, pair.pin);
        return true;
      }
      return false;
    },
    [connectToDesktop, feedbackOptions]
  );

  const handlePhoneIdParsed = useCallback(
    async (result: BarcodeParseResult) => {
      if (result.status !== 'success' || !result.displayName) {
        triggerScanFeedback('warning', feedbackOptions);
        setPairingError(
          result.errorMessage || 'Barcode not recognized. Aim at the front 2D PDF417 barcode on the CAC.'
        );
        return;
      }

      setPairingError(null);
      const nameOnly = result.displayName;

      // Always prepare optional air-gap Name-Only QR relay badge ("CHECKIN:LAST:FIRST:MI")
      const [lastPart = '', givenPart = ''] = nameOnly.split(',', 2);
      const givenTokens = givenPart.trim().split(/\s+/).filter(Boolean);
      const relayString = `CHECKIN:${lastPart.trim()}:${givenTokens[0] || ''}:${givenTokens[1] || ''}`;
      setAirGapRelayQr(relayString);

      if (!pairedServerUrl) {
        triggerScanFeedback('success', feedbackOptions);
        setLastSentName(nameOnly);
        setSendStatusNotice(
          `Scanned Name Only: ${nameOnly}. Pair with PC (.exe) above to beam automatically, or show the QR relay below to the PC camera.`
        );
        return;
      }

      const res = await sendNameOnlyScanToDesktop(pairedServerUrl, pinInput, nameOnly, gateLabel);
      if (res.ok) {
        triggerScanFeedback('success', feedbackOptions);
        setSentCount((c) => c + 1);
        setLastSentName(res.displayName || nameOnly);
        setSendStatusNotice(
          `Sent Name Only (${gateLabel}) to ${pairedPcName}: ${res.displayName || nameOnly}`
        );
      } else {
        triggerScanFeedback('warning', feedbackOptions);
        setPairingError(res.error || 'Failed to send name to PC (.exe).');
      }
    },
    [pairedServerUrl, pinInput, pairedPcName, gateLabel, feedbackOptions]
  );

  // ============================================================================
  // RENDER: WINDOWS .EXE RECEIVER PANEL
  // ============================================================================
  if (isDesktop) {
    const isRunning = bridgeStatus.state === 'running';
    const activeQrValue =
      qrMode === 'apk' ? bridgeStatus.apkPairPayload : bridgeStatus.webScannerUrl;

    return (
      <div className="phone-companion-desktop space-y-4">
        <div className="p-4 rounded-xl border border-border bg-card space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
                <Smartphone className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-foreground">
                  Use Phone to Scan CAC into .exe (Name Only)
                </h2>
                <p className="text-xs text-muted-foreground">
                  Pair Check-in Android APK or iPhone/Android browser over Wi-Fi or Mobile Hotspot
                </p>
              </div>
            </div>

            <span
              className={`text-[11px] font-semibold px-2.5 py-1 rounded-full flex items-center gap-1.5 flex-shrink-0 border ${
                isRunning
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                  : 'bg-muted border-border text-muted-foreground'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isRunning ? 'bg-emerald-500 animate-pulse' : 'bg-muted-foreground'
                }`}
              />
              <span>
                {isRunning
                  ? bridgeStatus.connectedPhones > 0
                    ? `${bridgeStatus.connectedPhones} Phone Paired`
                    : 'Waiting for Phone'
                  : 'Stopped'}
              </span>
            </span>
          </div>

          {isRunning && (
            <div className="p-4 rounded-2xl border border-border bg-muted/30 flex flex-col items-center text-center space-y-3">
              {/* QR Mode Switcher — Universal Camera URL QR selected by default */}
              <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border text-xs">
                <button
                  type="button"
                  onClick={() => setQrMode('browser')}
                  className={`px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer ${
                    qrMode === 'browser'
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Camera / Web URL QR
                </button>
                <button
                  type="button"
                  onClick={() => setQrMode('apk')}
                  className={`px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer ${
                    qrMode === 'apk'
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Android APK QR
                </button>
              </div>

              {activeQrValue ? (
                <div className="flex flex-col items-center gap-2">
                  <QrCodeSvg
                    value={activeQrValue}
                    label={
                      qrMode === 'browser'
                        ? 'Scan QR Code to Open IP Address & Scanner on Phone'
                        : 'Android APK Phone-to-EXE Pairing QR Code'
                    }
                  />
                  <span className="text-[11px] font-semibold text-primary">
                    Scan QR Code Above to Load IP &amp; PIN Automatically
                  </span>
                </div>
              ) : null}

              <div className="space-y-2 max-w-md w-full">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {qrMode === 'browser' ? (
                    <>
                      Scan the QR code with your <strong>iPhone or Android Camera app</strong> (or inside the Check-in APK) to load{' '}
                      <code className="text-[11px] font-mono break-all">{bridgeStatus.webScannerUrl}</code>{' '}
                      automatically (accept the local certificate prompt once to enable camera).
                    </>
                  ) : (
                    <>
                      Open the <strong>Check-in APK</strong> on your Android phone, tap{' '}
                      <strong>Use Phone to Scan into PC (.exe)</strong>, and scan this QR code.
                    </>
                  )}
                </p>

                {bridgeStatus.webScannerUrl && (
                  <div className="flex items-center justify-center">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(bridgeStatus.webScannerUrl).catch(() => {});
                        setCopiedUrl(true);
                        setTimeout(() => setCopiedUrl(false), 2500);
                      }}
                      className="btn btn-outline text-xs py-1.5 px-3 flex items-center gap-1.5"
                    >
                      {copiedUrl ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                          <span>Copied Scanner URL!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy IP Scanner Link</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>

              {/* Manual IP + 6-Digit PIN Box */}
              <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2 text-left pt-1">
                <div className="p-2.5 rounded-xl bg-card border border-border">
                  <span className="text-[10px] font-semibold uppercase text-muted-foreground block">
                    PC Address (APK Port)
                  </span>
                  {bridgeStatus.ips.length > 1 ? (
                    <select
                      aria-label="Select PC network adapter IP"
                      value={bridgeStatus.primaryIp}
                      onChange={(e) => handleSelectIp(e.target.value)}
                      className="input text-xs font-mono py-1 px-1.5 mt-1 w-full"
                    >
                      {bridgeStatus.ips.map((ip) => (
                        <option key={ip} value={ip}>
                          {ip}:{bridgeStatus.httpPort}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="font-mono font-bold text-sm text-foreground block mt-0.5">
                      {bridgeStatus.primaryIp}:{bridgeStatus.httpPort}
                    </span>
                  )}
                </div>

                <div className="p-2.5 rounded-xl bg-card border border-border flex items-center justify-between gap-2">
                  <div>
                    <span className="text-[10px] font-semibold uppercase text-muted-foreground block">
                      6-Digit Pairing PIN
                    </span>
                    <span className="font-mono font-bold text-base tracking-widest text-primary block mt-0.5">
                      {bridgeStatus.pin}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={desktopBusy}
                    onClick={handleRegeneratePin}
                    title="Generate a new 6-digit pairing PIN"
                    className="btn btn-outline p-1.5 text-xs"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Live Name-Only Reception Box + Multi-Phone Gate Counter */}
          <div className="p-3 rounded-xl border border-primary/25 bg-primary/5 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-primary block">
                  Multi-Phone &rarr; .exe Name-Only Box ({bridgeStatus.scansReceived} received)
                </span>
                <span className="font-mono font-bold text-sm text-foreground block truncate mt-0.5">
                  {bridgeStatus.lastScanName || 'Waiting for CAC scans from 1 or more paired phones...'}
                </span>
              </div>
              <CheckCircle2
                className={`w-5 h-5 flex-shrink-0 ${
                  bridgeStatus.lastScanName ? 'text-emerald-500' : 'text-muted-foreground/40'
                }`}
              />
            </div>

            {bridgeStatus.activeGates && bridgeStatus.activeGates.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1 border-t border-primary/20">
                {bridgeStatus.activeGates.map((g, idx) => (
                  <span
                    key={`${g.gateLabel}-${idx}`}
                    className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-card border border-primary/30 text-foreground"
                  >
                    {g.gateLabel}: {g.scansCount}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Auto-add toggle */}
          {onToggleAutoConfirmDesktopPhoneScans && (
            <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-muted/50 border border-border/50 cursor-pointer">
              <div className="text-xs">
                <span className="font-semibold text-foreground block">
                  Instant Check-In from Paired Phone
                </span>
                <span className="text-[11px] text-muted-foreground block">
                  Automatically add verified Name-Only scans sent from your phone (duplicates still prompt).
                </span>
              </div>
              <input
                type="checkbox"
                checked={autoConfirmDesktopPhoneScans}
                onChange={(e) => onToggleAutoConfirmDesktopPhoneScans(e.target.checked)}
                className="checkbox flex-shrink-0"
              />
            </label>
          )}

          <div className="p-3 rounded-lg bg-muted/40 border border-border text-[11px] text-muted-foreground flex items-start gap-2 leading-relaxed">
            <Wifi className="w-4 h-4 text-primary flex-shrink-0 mt-0.5" />
            <div>
              <strong className="text-foreground">Works Offline via Hotspot:</strong> In classrooms
              or field sites without shared Wi-Fi, turn on <strong>Mobile Hotspot</strong> on your
              phone or Windows laptop and connect the two directly. Raw CAC data never leaves the
              phone — only the cardholder&apos;s name is sent.
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
            <button
              type="button"
              disabled={desktopBusy}
              onClick={handleToggleDesktopBridge}
              className={`btn text-xs px-3.5 py-2 font-semibold flex items-center gap-1.5 ${
                isRunning ? 'btn-outline' : 'btn-primary'
              }`}
            >
              {isRunning ? (
                <>
                  <Square className="w-3.5 h-3.5 text-destructive" />
                  <span>Stop Phone Bridge</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Start Phone Bridge</span>
                </>
              )}
            </button>

            {onOpenManualEntry && (
              <button
                type="button"
                onClick={onOpenManualEntry}
                className="btn btn-outline text-xs px-3 py-2"
              >
                Manual Entry
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ============================================================================
  // RENDER: PHONE (.APK / MOBILE BROWSER) SENDER PANEL
  // ============================================================================
  const isPaired = Boolean(pairedServerUrl);

  return (
    <div className="phone-companion-sender space-y-4">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="btn btn-ghost text-xs px-2.5 py-1.5 flex items-center gap-1.5"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back</span>
        </button>
      )}

      {/* Pairing Connection Card */}
      <div className="p-4 rounded-xl border border-border bg-card space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Smartphone className="w-5 h-5 text-primary flex-shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-foreground truncate">
                Phone &rarr; PC (.exe) CAC Scanner
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Scans CAC PDF417 locally &amp; beams Name Only to Check-in (.exe)
              </p>
            </div>
          </div>

          <span
            className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border flex-shrink-0 ${
              isPaired
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
            }`}
          >
            {isPaired ? `${gateLabel} (${sentCount} sent)` : 'Not Paired'}
          </span>
        </div>

        {/* Multi-Phone Gate / Door Tag Selector */}
        <div className="grid grid-cols-5 gap-2 items-center">
          <label htmlFor="phone-gate-select" className="text-xs font-semibold text-muted-foreground col-span-2">
            Entrance / Gate Tag:
          </label>
          <select
            id="phone-gate-select"
            value={gateLabel}
            onChange={(e) => setGateLabel(e.target.value)}
            className="input col-span-3 text-xs py-1.5 px-2.5"
          >
            <option value="Gate 1">Gate 1 (Main)</option>
            <option value="Gate 2">Gate 2</option>
            <option value="Gate 3">Gate 3</option>
            <option value="Gate 4">Gate 4</option>
            <option value="Auditorium North">Auditorium North</option>
            <option value="Auditorium South">Auditorium South</option>
          </select>
        </div>

        {isPaired ? (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="font-bold text-emerald-800 dark:text-emerald-300 block truncate">
                Connected to {pairedPcName}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground block truncate">
                {pairedServerUrl} &bull; Name-Only Mode
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setPairedServerUrl('');
                setPairedPcName('');
                setSendStatusNotice(null);
              }}
              className="btn btn-outline text-[11px] px-2.5 py-1 flex-shrink-0"
            >
              Change PC
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setScanningPairQr((v) => !v)}
              className="btn btn-primary w-full py-2.5 text-xs font-semibold flex items-center justify-center gap-2"
            >
              <QrCode className="w-4 h-4" />
              <span>
                {scanningPairQr
                  ? 'Point Camera Below at PC Pairing QR...'
                  : 'Scan PC Pairing QR Code with Camera'}
              </span>
            </button>

            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                aria-label="PC IP and port"
                placeholder="192.168.1.25:8787"
                value={serverInput}
                onChange={(e) => setServerInput(e.target.value)}
                className="input col-span-2 text-xs font-mono"
              />
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                aria-label="6-digit pairing PIN"
                placeholder="6-digit PIN"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="input col-span-1 text-xs font-mono text-center tracking-widest"
              />
            </div>

            <button
              type="button"
              disabled={pairingBusy || !serverInput.trim() || pinInput.length !== 6}
              onClick={() => connectToDesktop(serverInput, pinInput)}
              className="btn btn-secondary w-full py-2 text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{pairingBusy ? 'Connecting to PC...' : 'Connect to PC (.exe)'}</span>
            </button>
          </div>
        )}

        {pairingError && (
          <div className="p-2.5 rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{pairingError}</span>
          </div>
        )}

        {sendStatusNotice && (
          <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 text-xs flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span className="font-medium">{sendStatusNotice}</span>
          </div>
        )}
      </div>

      {/* Built-in Rear Camera CAC & Pairing QR Scanner */}
      <MobileScanner
        onScanResult={(res) => void handlePhoneIdParsed(res)}
        onInterceptRawDecode={handlePhoneRawDecoded}
        autoStartOnMount={scanningPairQr || isPaired}
        onOpenManualEntry={onOpenManualEntry || (() => {})}
        feedbackOptions={feedbackOptions}
        onToggleFeedback={onToggleFeedback}
      />

      {/* Air-Gapped QR Relay Fallback (if PC/FZ-M1 tablet has Wi-Fi turned off) */}
      {lastSentName && airGapRelayQr && (
        <details className="p-3 rounded-xl border border-border bg-card text-xs">
          <summary className="font-semibold text-foreground cursor-pointer flex items-center justify-between">
            <span>Air-Gapped Relay QR for {lastSentName} (No Wi-Fi Fallback)</span>
            <ShieldCheck className="w-4 h-4 text-primary" />
          </summary>
          <div className="pt-3 flex flex-col items-center text-center space-y-2">
            <QrCodeSvg value={airGapRelayQr} label={`Name-only QR for ${lastSentName}`} />
            <p className="text-[11px] text-muted-foreground">
              If the tablet has Wi-Fi disabled, hold this screen to the tablet&apos;s camera or 2D
              scanner. Contains <strong>Name Only</strong> (<code>{lastSentName}</code>).
            </p>
          </div>
        </details>
      )}
    </div>
  );
};
