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
  ShieldAlert,
  ArrowLeft,
  Send,
  Copy,
  Check,
  Nfc,
} from 'lucide-react';
import {
  encodeQrMatrix,
  normalizeServerUrl,
  parsePhonePairingQr,
  PhoneBridgeStatus,
  pingDesktopCompanion,
  sendNameOnlyScanToDesktop,
} from '../services/phoneCompanionService';
import { NfcCardEvent, parseNfcCardEvent } from '../services/nfcParser';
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
  const androidNfc = typeof window !== 'undefined' ? window.AndroidNfcBridge : undefined;
  const isDesktop = Boolean(desktopBridge?.isDesktop);
  const hasAndroidNfc = Boolean(androidNfc?.isNfcSupported?.());
  const androidNfcEnabled = Boolean(androidNfc?.isNfcEnabled?.());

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
  const [qrMode, setQrMode] = useState<'apk' | 'browser'>('apk');
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [firewallAllowed, setFirewallAllowed] = useState<boolean | null>(null);
  const [firewallBusy, setFirewallBusy] = useState(false);
  const [firewallError, setFirewallError] = useState<string | null>(null);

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

  // Desktop: Start & subscribe to PhoneCompanionBridge + check Windows Firewall rule
  useEffect(() => {
    if (!desktopBridge?.startPhoneBridge) return;
    let mounted = true;

    desktopBridge
      .checkPhoneFirewall?.()
      .then((res) => {
        if (mounted && res) setFirewallAllowed(Boolean(res.allowed));
      })
      .catch(() => {});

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

  const handleAllowWindowsFirewall = async () => {
    if (!desktopBridge?.allowPhoneFirewall) return;
    setFirewallBusy(true);
    setFirewallError(null);
    try {
      const res = await desktopBridge.allowPhoneFirewall();
      if (res?.ok) {
        setFirewallAllowed(true);
      } else {
        setFirewallError(
          res?.error || 'Administrator prompt was cancelled. Approve the Windows UAC prompt to open ports 8787 & 8443.'
        );
      }
    } finally {
      setFirewallBusy(false);
    }
  };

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

  // Phone: Connect to PC (.exe) with Gate Label & multi-IP probing
  const connectToDesktop = useCallback(
    async (hostRaw: string, pinRaw: string, gateRaw?: string, candidateUrls?: string[]) => {
      setPairingError(null);
      setPairingBusy(true);
      try {
        const normalizedUrl = normalizeServerUrl(hostRaw);
        const activeGate = (gateRaw ?? gateLabel).trim() || 'Gate 1';
        const res = await pingDesktopCompanion(normalizedUrl, pinRaw, activeGate, candidateUrls);
        if (res.ok) {
          const confirmedUrl = res.matchedUrl || normalizedUrl;
          setPairedServerUrl(confirmedUrl);
          setPairedPcName(res.pcName || confirmedUrl);
          setServerInput(confirmedUrl);
          setPinInput(pinRaw.trim());
          setScanningPairQr(false);
          setSendStatusNotice(
            `Connected to ${res.pcName || 'Windows .exe'} as ${activeGate} — scan CAC front barcode or tap via NFC!`
          );
        } else {
          setPairedServerUrl('');
          setPairingError(res.error || 'Could not pair with PC (.exe).');
        }
      } finally {
        setPairingBusy(false);
      }
    },
    [gateLabel]
  );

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
        void connectToDesktop(pair.serverUrl, pair.pin, undefined, pair.candidateUrls);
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
          result.errorMessage || 'Card not recognized. Hold the front 2D PDF417 barcode 6–8 in. from camera or tap contactless CAC via NFC.'
        );
        return;
      }

      setPairingError(null);
      const nameOnly = result.displayName;
      const isNfc = result.sourceType === 'nfc';

      // Always prepare optional air-gap Name-Only QR relay badge ("CHECKIN:LAST:FIRST:MI")
      const [lastPart = '', givenPart = ''] = nameOnly.split(',', 2);
      const givenTokens = givenPart.trim().split(/\s+/).filter(Boolean);
      const relayString = `CHECKIN:${lastPart.trim()}:${givenTokens[0] || ''}:${givenTokens[1] || ''}`;
      setAirGapRelayQr(relayString);

      if (!pairedServerUrl) {
        triggerScanFeedback('success', feedbackOptions);
        setLastSentName(nameOnly);
        setSendStatusNotice(
          `${isNfc ? 'Scanned with NFC' : 'Scanned Name Only'}: ${nameOnly}. Pair with PC (.exe) above to beam automatically, or show the QR relay below.`
        );
        return;
      }

      const res = await sendNameOnlyScanToDesktop(
        pairedServerUrl,
        pinInput,
        nameOnly,
        gateLabel,
        isNfc
      );
      if (res.ok) {
        triggerScanFeedback('success', feedbackOptions);
        setSentCount((c) => c + 1);
        setLastSentName(res.displayName || nameOnly);
        setSendStatusNotice(
          `Sent ${isNfc ? 'Scanned with NFC' : 'Name Only'} (${gateLabel}) to ${pairedPcName}: ${res.displayName || nameOnly}`
        );
      } else {
        triggerScanFeedback('warning', feedbackOptions);
        setPairingError(res.error || 'Failed to send name to PC (.exe).');
      }
    },
    [pairedServerUrl, pinInput, pairedPcName, gateLabel, feedbackOptions]
  );

  // Phone (.apk): Enable Native Android NFC tap-to-beam directly to Windows .exe!
  useEffect(() => {
    if (isDesktop || !hasAndroidNfc || !androidNfc) return;
    if (androidNfc.isNfcEnabled()) {
      androidNfc.setReaderActive(true);
    }

    const onAndroidNfc = (ev: Event) => {
      const custom = ev as CustomEvent<NfcCardEvent>;
      if (!custom.detail) return;
      const parsed = parseNfcCardEvent({
        ...custom.detail,
        readerName: custom.detail.readerName || 'Android NFC',
        receivedAt: new Date().toISOString(),
      });
      void handlePhoneIdParsed(
        parsed.status === 'success' ? { ...parsed, sourceType: 'nfc' } : parsed
      );
    };

    window.addEventListener('androidNfcCard', onAndroidNfc);
    return () => {
      window.removeEventListener('androidNfcCard', onAndroidNfc);
    };
  }, [isDesktop, hasAndroidNfc, androidNfc, handlePhoneIdParsed]);

  // ============================================================================
  // RENDER: WINDOWS .EXE RECEIVER PANEL
  // ============================================================================
  if (isDesktop) {
    const isRunning = bridgeStatus.state === 'running';
    const activeQrValue =
      qrMode === 'apk' ? bridgeStatus.apkPairPayload : bridgeStatus.webScannerUrl;

    return (
      <div className="phone-companion-desktop space-y-4">
        <div className="p-4 sm:p-5 rounded-xl border border-border bg-card space-y-4">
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
                  Pair Check-in Android APK (Camera + NFC) or iPhone/Android browser over Wi-Fi / Hotspot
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

          {/* 1-Click Windows Firewall Unblocker (Fixes "Could not reach Check-in (.exe)" on Public Wi-Fi!) */}
          {firewallAllowed === false && (
            <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                <div className="text-xs space-y-1">
                  <p className="font-bold text-foreground">
                    Allow Windows Firewall for Same-Wi-Fi Phone Connection
                  </p>
                  <p className="text-muted-foreground leading-relaxed">
                    Windows blocks incoming phone connections on Wi-Fi networks marked &ldquo;Public&rdquo; by default. Click once below to open local ports <code>8787</code> &amp; <code>8443</code> so your phone APK connects immediately.
                  </p>
                </div>
              </div>
              {firewallError && (
                <p className="text-xs text-destructive font-medium">{firewallError}</p>
              )}
              <button
                type="button"
                disabled={firewallBusy}
                onClick={handleAllowWindowsFirewall}
                className="btn btn-primary w-full py-2.5 text-xs font-semibold flex items-center justify-center gap-2"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>
                  {firewallBusy
                    ? 'Waiting for Windows Administrator Prompt...'
                    : 'Allow Windows Firewall for Phone Scanner (1-Click Fix)'}
                </span>
              </button>
            </div>
          )}

          {firewallAllowed === true && (
            <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 flex-shrink-0" />
              <span>Windows Firewall Ready — Phone APK &amp; Browser connections allowed on local Wi-Fi.</span>
            </div>
          )}

          {isRunning && (
            <div className="p-4 rounded-2xl border border-border bg-muted/30 flex flex-col items-center text-center space-y-3">
              {/* QR Mode Switcher — Android APK QR selected by default for instant Capacitor pairing */}
              <div className="inline-flex rounded-lg bg-muted p-0.5 border border-border text-xs">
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
                <button
                  type="button"
                  onClick={() => setQrMode('browser')}
                  className={`px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer ${
                    qrMode === 'browser'
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  iPhone / Web URL QR
                </button>
              </div>

              {activeQrValue ? (
                <div className="flex flex-col items-center gap-2">
                  <QrCodeSvg
                    value={activeQrValue}
                    label={
                      qrMode === 'apk'
                        ? 'Android APK Phone-to-EXE Pairing QR Code'
                        : 'Scan QR Code to Open IP Address & Scanner on Phone'
                    }
                  />
                  <span className="text-[11px] font-semibold text-primary">
                    {qrMode === 'apk'
                      ? 'Scan inside Check-in APK to Pair All Local Wi-Fi IPs Automatically'
                      : 'Scan with Phone Camera App to Open Browser Scanner'}
                  </span>
                </div>
              ) : null}

              <div className="space-y-2 max-w-md w-full">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {qrMode === 'apk' ? (
                    <>
                      Open the <strong>Check-in (JMAS) APK</strong> on your Android phone, tap{' '}
                      <strong>To PC (.exe)</strong>, and scan this QR code (or enter the IP &amp; PIN below).
                    </>
                  ) : (
                    <>
                      Scan with your <strong>iPhone or Android Camera app</strong> to open{' '}
                      <code className="text-[11px] font-mono break-all">{bridgeStatus.webScannerUrl}</code>{' '}
                      (accept the local certificate prompt once to enable camera).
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
                    PC Address (APK Port {bridgeStatus.httpPort})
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
                  {bridgeStatus.lastScanName || 'Waiting for CAC scans or NFC taps from paired phones...'}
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
                  Automatically add verified Name-Only &amp; NFC scans sent from your phone (duplicates still prompt).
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
              <strong className="text-foreground">Tip if School / Guest Wi-Fi Isolates Devices:</strong>{' '}
              Some guest Wi-Fi routers block phone-to-PC traffic (AP Isolation). If blocked even after allowing Windows Firewall, turn on <strong>Mobile Hotspot</strong> on your phone or Windows PC for a direct connection.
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
  // RENDER: PHONE (.APK / MOBILE BROWSER) SENDER PANEL — SPACIOUS MOBILE LAYOUT
  // ============================================================================
  const isPaired = Boolean(pairedServerUrl);

  return (
    <div className="phone-companion-sender space-y-5">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="btn btn-ghost text-sm px-3 py-2 flex items-center gap-2"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Home</span>
        </button>
      )}

      {/* Spacious Pairing Connection Card */}
      <div className="p-5 rounded-2xl border border-border bg-card space-y-4 shadow-xs">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-foreground">
                Phone &rarr; PC (.exe)
              </h2>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Scans CAC Camera / NFC locally &amp; beams Name Only
              </p>
            </div>
          </div>

          <span
            className={`text-xs font-semibold px-3 py-1 rounded-full border flex-shrink-0 ${
              isPaired
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
            }`}
          >
            {isPaired ? `${gateLabel} (${sentCount})` : 'Not Paired'}
          </span>
        </div>

        {/* Native Android NFC Tap Indicator (when phone supports NFC) */}
        {hasAndroidNfc && (
          <div className="p-3 rounded-xl bg-primary/5 border border-primary/25 text-xs flex items-center gap-2.5">
            <Nfc className="w-4 h-4 text-primary flex-shrink-0" />
            <span className="text-foreground leading-relaxed">
              {androidNfcEnabled ? (
                <>
                  <strong>Scanned with NFC Ready:</strong> Tap a contactless CAC or NFC badge to the back of your phone at any time, or scan the front 2D barcode below.
                </>
              ) : (
                <>
                  <strong>NFC Available:</strong> Turn on NFC in Android Settings to tap contactless CACs (&ldquo;Scanned with NFC&rdquo;).
                </>
              )}
            </span>
          </div>
        )}

        {/* Multi-Phone Gate / Door Tag Selector (Stacked spaciously on narrow screens) */}
        <div className="space-y-1.5">
          <label htmlFor="phone-gate-select" className="text-xs font-semibold text-muted-foreground block">
            Entrance / Gate Tag
          </label>
          <select
            id="phone-gate-select"
            value={gateLabel}
            onChange={(e) => setGateLabel(e.target.value)}
            className="input w-full text-sm py-2.5 px-3"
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
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs flex items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <span className="font-bold text-sm text-emerald-800 dark:text-emerald-300 block truncate">
                Connected to {pairedPcName}
              </span>
              <span className="font-mono text-xs text-muted-foreground block truncate">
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
              className="btn btn-outline text-xs px-3 py-2 flex-shrink-0"
            >
              Change PC
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setScanningPairQr((v) => !v)}
              className="btn btn-primary w-full py-3.5 text-sm font-semibold flex items-center justify-center gap-2 shadow-xs"
            >
              <QrCode className="w-4 h-4" />
              <span>
                {scanningPairQr
                  ? 'Point Camera Below at PC Pairing QR...'
                  : 'Scan PC Pairing QR Code'}
              </span>
            </button>

            <div className="space-y-2.5">
              <div>
                <label htmlFor="pc-ip-input" className="text-xs font-semibold text-muted-foreground block mb-1">
                  Or Enter PC IP Address &amp; Port
                </label>
                <input
                  id="pc-ip-input"
                  type="text"
                  aria-label="PC IP and port"
                  placeholder="192.168.1.152:8787"
                  value={serverInput}
                  onChange={(e) => setServerInput(e.target.value)}
                  className="input w-full text-sm font-mono"
                />
              </div>

              <div>
                <label htmlFor="pc-pin-input" className="text-xs font-semibold text-muted-foreground block mb-1">
                  6-Digit Pairing PIN
                </label>
                <input
                  id="pc-pin-input"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  aria-label="6-digit pairing PIN"
                  placeholder="644039"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="input w-full text-base font-mono text-center tracking-widest"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={pairingBusy || !serverInput.trim() || pinInput.length !== 6}
              onClick={() => connectToDesktop(serverInput, pinInput)}
              className="btn btn-secondary w-full py-3 text-sm font-semibold flex items-center justify-center gap-2"
            >
              <Send className="w-4 h-4" />
              <span>{pairingBusy ? 'Connecting to PC (.exe)...' : 'Connect to PC (.exe)'}</span>
            </button>
          </div>
        )}

        {pairingError && (
          <div className="p-3.5 rounded-xl bg-destructive/10 border border-destructive/30 text-destructive text-xs flex items-start gap-2.5 leading-relaxed">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{pairingError}</span>
          </div>
        )}

        {sendStatusNotice && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 text-xs flex items-start gap-2.5 leading-relaxed">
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

      {/* Air-Gapped QR Relay Fallback (if PC has Wi-Fi turned off) */}
      {lastSentName && airGapRelayQr && (
        <details className="p-4 rounded-2xl border border-border bg-card text-xs">
          <summary className="font-semibold text-foreground cursor-pointer flex items-center justify-between">
            <span>Air-Gapped Relay QR for {lastSentName} (No Wi-Fi Fallback)</span>
            <ShieldCheck className="w-4 h-4 text-primary" />
          </summary>
          <div className="pt-4 flex flex-col items-center text-center space-y-2.5">
            <QrCodeSvg value={airGapRelayQr} label={`Name-only QR for ${lastSentName}`} />
            <p className="text-xs text-muted-foreground leading-relaxed">
              If Wi-Fi is disabled, hold this screen to the PC&apos;s camera or 2D scanner. Contains{' '}
              <strong>Name Only</strong> (<code>{lastSentName}</code>).
            </p>
          </div>
        </details>
      )}
    </div>
  );
};
