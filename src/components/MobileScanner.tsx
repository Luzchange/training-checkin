import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Camera,
  RefreshCw,
  Zap,
  ZapOff,
  UserPlus,
  Volume2,
  VolumeX,
  Vibrate,
  AlertCircle,
  HelpCircle,
  StopCircle,
  CheckCircle2,
} from 'lucide-react';
import { parseBarcodePayload } from '../services/barcodeParser';
import {
  acquireCameraStream,
  CameraFacingPreference,
  ClassifiedCameraDevice,
  classifyCameraDevices,
  configureScannerVideoTrack,
  createFrameBarcodeDecoder,
  ScannerTrackCapabilities,
  selectPreferredCamera,
  triggerTrackRefocus,
} from '../services/cameraService';
import { BarcodeParseResult, ScanFeedbackOptions } from '../types';
import jmasLogo from '../assets/jmas-spartan-logo.png';

interface MobileScannerProps {
  onScanResult: (result: BarcodeParseResult, options?: { fastAutoConfirm?: boolean }) => void;
  onOpenManualEntry: () => void;
  feedbackOptions: ScanFeedbackOptions;
  onToggleFeedback: (type: 'sound' | 'vibration') => void;
  isPaused?: boolean;
  onInterceptRawDecode?: (rawText: string) => boolean;
  autoStartOnMount?: boolean;
}

export const MobileScanner: React.FC<MobileScannerProps> = ({
  onScanResult,
  onOpenManualEntry,
  feedbackOptions,
  onToggleFeedback,
  isPaused = false,
  onInterceptRawDecode,
  autoStartOnMount = false,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const decoderRef = useRef<ReturnType<typeof createFrameBarcodeDecoder> | null>(null);
  const decodeLoopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDecodingRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const isPausedRef = useRef<boolean>(isPaused);
  const fastAutoRef = useRef<boolean>(false);

  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [isStarting, setIsStarting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [snapNotice, setSnapNotice] = useState<string | null>(null);

  const [preferredFacing, setPreferredFacing] = useState<CameraFacingPreference>('environment');
  const [videoDevices, setVideoDevices] = useState<ClassifiedCameraDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [activeCamera, setActiveCamera] = useState<ClassifiedCameraDevice | null>(null);

  const [trackCaps, setTrackCaps] = useState<ScannerTrackCapabilities>({
    torchAvailable: false,
    canRefocus: false,
    zoom: { supported: false, min: 1, max: 1, step: 0.1, current: 1 },
  });
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [fastAutoCheckIn, setFastAutoCheckIn] = useState<boolean>(false);
  const [showExplanation, setShowExplanation] = useState<boolean>(true);

  const lastScanTimeRef = useRef<number>(0);
  const lastScanPayloadRef = useRef<string>('');

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    fastAutoRef.current = fastAutoCheckIn;
  }, [fastAutoCheckIn]);

  const stopDecodeLoop = useCallback(() => {
    if (decodeLoopTimerRef.current) {
      clearTimeout(decodeLoopTimerRef.current);
      decodeLoopTimerRef.current = null;
    }
    isDecodingRef.current = false;
  }, []);

  // Stop camera tracks cleanly
  const stopCamera = useCallback(() => {
    stopDecodeLoop();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsScanning(false);
    setIsStarting(false);
    setTorchOn(false);
    setSnapNotice(null);
    setTrackCaps({
      torchAvailable: false,
      canRefocus: false,
      zoom: { supported: false, min: 1, max: 1, step: 0.1, current: 1 },
    });
  }, [stopDecodeLoop]);

  // Refresh available cameras (on Electron or after permission, labels populate immediately)
  const refreshDevices = useCallback(
    async (facing: CameraFacingPreference = preferredFacing) => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
          return [];
        }
        const devices = await navigator.mediaDevices.enumerateDevices();
        const classified = classifyCameraDevices(
          devices.filter((d) => d.kind === 'videoinput')
        );
        if (!isMountedRef.current) return classified;
        setVideoDevices(classified);

        setSelectedDeviceId((prev) => {
          if (prev && classified.some((d) => d.deviceId === prev)) {
            return prev;
          }
          const best = selectPreferredCamera(classified, facing);
          return best?.deviceId || '';
        });

        return classified;
      } catch {
        return [];
      }
    },
    [preferredFacing]
  );

  // Initial device enumeration & devicechange listener (e.g. plugging in USB camera)
  useEffect(() => {
    isMountedRef.current = true;
    refreshDevices('environment');

    const mediaDevices = navigator.mediaDevices;
    const handleDeviceChange = () => {
      refreshDevices();
    };

    if (mediaDevices && typeof mediaDevices.addEventListener === 'function') {
      mediaDevices.addEventListener('devicechange', handleDeviceChange);
    }

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopCamera();
      }
    };
    window.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMountedRef.current = false;
      if (mediaDevices && typeof mediaDevices.removeEventListener === 'function') {
        mediaDevices.removeEventListener('devicechange', handleDeviceChange);
      }
      window.removeEventListener('visibilitychange', handleVisibilityChange);
      stopCamera();
    };
  }, [refreshDevices, stopCamera]);

  const handleDecodedText = useCallback(
    (rawText: string) => {
      const now = Date.now();
      if (rawText === lastScanPayloadRef.current && now - lastScanTimeRef.current < 3000) {
        return false;
      }

      lastScanPayloadRef.current = rawText;
      lastScanTimeRef.current = now;
      setSnapNotice(null);

      if (onInterceptRawDecode && onInterceptRawDecode(rawText)) {
        return true;
      }

      const parseResult = parseBarcodePayload(rawText);
      onScanResult(parseResult, { fastAutoConfirm: fastAutoRef.current });
      return true;
    },
    [onInterceptRawDecode, onScanResult]
  );

  const startDecodeLoop = useCallback(() => {
    stopDecodeLoop();
    if (!decoderRef.current) {
      decoderRef.current = createFrameBarcodeDecoder();
    }

    const tick = async () => {
      if (!isMountedRef.current || !streamRef.current) return;

      const video = videoRef.current;
      if (video && !isPausedRef.current && !isDecodingRef.current) {
        isDecodingRef.current = true;
        try {
          const decoded = await decoderRef.current!.decodeVideoFrame(video, {
            intensive: false,
          });
          if (decoded && isMountedRef.current && !isPausedRef.current) {
            handleDecodedText(decoded);
          }
        } catch {
          // Ignore transient frame decode errors
        } finally {
          isDecodingRef.current = false;
        }
      }

      if (isMountedRef.current && streamRef.current) {
        decodeLoopTimerRef.current = setTimeout(tick, 150);
      }
    };

    decodeLoopTimerRef.current = setTimeout(tick, 180);
  }, [handleDecodedText, stopDecodeLoop]);

  // Attach stream to video element whenever scanning starts or stream updates
  useEffect(() => {
    if (isScanning && streamRef.current && videoRef.current) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
      }
      videoRef.current.play().catch(() => {});
    }
  }, [isScanning]);

  // Start Camera (defaults to Rear / Back Camera for ID scanning)
  const startCamera = useCallback(
    async (options?: { deviceId?: string; facing?: CameraFacingPreference }) => {
      const targetFacing = options?.facing ?? preferredFacing;
      const explicitDeviceId = options?.deviceId;

      setErrorMessage(null);
      setSnapNotice(null);
      stopCamera();

      if (window.isSecureContext === false) {
        setErrorMessage(
          'Camera access requires a secure context (HTTPS). Please ensure you are running over HTTPS or localhost.'
        );
        setHasPermission(false);
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setErrorMessage('Camera API is not supported on this device/browser.');
        setHasPermission(false);
        return;
      }

      setIsStarting(true);

      try {
        const result = await acquireCameraStream({
          deviceId: explicitDeviceId || undefined,
          preferredFacing: targetFacing,
          mediaDevices: navigator.mediaDevices,
        });

        if (!isMountedRef.current) {
          result.stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = result.stream;
        setHasPermission(true);
        setShowExplanation(false);
        setIsScanning(true);
        setIsStarting(false);

        if (result.devices.length > 0) {
          setVideoDevices(result.devices);
        }
        if (result.activeDeviceId) {
          setSelectedDeviceId(result.activeDeviceId);
        }
        setActiveCamera(result.activeCamera);
        if (result.activeCamera?.role === 'front') {
          setPreferredFacing('user');
        } else if (result.activeCamera?.role === 'back') {
          setPreferredFacing('environment');
        } else {
          setPreferredFacing(targetFacing);
        }

        if (videoRef.current) {
          videoRef.current.srcObject = result.stream;
          await videoRef.current.play().catch(() => {});
        }

        const videoTrack = result.stream.getVideoTracks()[0];
        const caps = await configureScannerVideoTrack(videoTrack);
        if (isMountedRef.current) {
          setTrackCaps(caps);
          setZoomLevel(caps.zoom.current);
        }

        startDecodeLoop();
      } catch (err: unknown) {
        stopCamera();
        const error = err as Error;
        if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
          setErrorMessage(
            'Camera permission was denied. Please allow camera access in your browser or system settings.'
          );
          setHasPermission(false);
        } else if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
          setErrorMessage('No camera found on this device.');
        } else if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
          setErrorMessage('Camera is currently in use by another application or tab.');
        } else {
          setErrorMessage(`Camera error: ${error.message || 'Unable to start camera'}`);
        }
      }
    },
    [preferredFacing, startDecodeLoop, stopCamera]
  );

  // Optional auto-start when entering Phone -> PC pairing QR mode
  useEffect(() => {
    if (autoStartOnMount && !isScanning && !isStarting) {
      void startCamera({ facing: 'environment' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStartOnMount]);

  const selectFacingMode = (facing: CameraFacingPreference) => {
    setPreferredFacing(facing);
    const matchingCam = selectPreferredCamera(videoDevices, facing);
    const targetId = matchingCam?.deviceId || '';
    if (targetId) {
      setSelectedDeviceId(targetId);
    }
    if (isScanning) {
      startCamera({
        deviceId: matchingCam?.rawLabel ? targetId : undefined,
        facing,
      });
    }
  };

  const handleDeviceDropdownChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextId = e.target.value;
    setSelectedDeviceId(nextId);
    const chosen = videoDevices.find((d) => d.deviceId === nextId);
    if (chosen?.role === 'front') {
      setPreferredFacing('user');
    } else if (chosen?.role === 'back') {
      setPreferredFacing('environment');
    }
    if (isScanning && nextId) {
      startCamera({ deviceId: nextId });
    }
  };

  const switchCamera = () => {
    const usableDevices = videoDevices.filter((d) => d.role !== 'ir');
    const pool = usableDevices.length >= 2 ? usableDevices : videoDevices;
    if (pool.length < 2) {
      // Fallback on mobile browsers before labels populate: toggle facingMode
      const nextFacing: CameraFacingPreference =
        preferredFacing === 'environment' ? 'user' : 'environment';
      selectFacingMode(nextFacing);
      return;
    }
    const currentIndex = pool.findIndex((d) => d.deviceId === selectedDeviceId);
    const nextIndex = (currentIndex + 1) % pool.length;
    const nextDevice = pool[nextIndex];
    setSelectedDeviceId(nextDevice.deviceId);
    const nextFacing: CameraFacingPreference =
      nextDevice.role === 'front' ? 'user' : 'environment';
    setPreferredFacing(nextFacing);
    if (isScanning) {
      startCamera({ deviceId: nextDevice.deviceId, facing: nextFacing });
    }
  };

  const toggleTorch = async () => {
    if (!streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (track) {
      try {
        const nextState = !torchOn;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (track as any).applyConstraints({
          advanced: [{ torch: nextState }],
        });
        setTorchOn(nextState);
      } catch (err) {
        console.warn('Failed to toggle torch', err);
      }
    }
  };

  const applyQuickZoom = async (targetZoom: number) => {
    const clamped = Math.min(trackCaps.zoom.max, Math.max(trackCaps.zoom.min, targetZoom));
    setZoomLevel(clamped);
    if (!streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (track && typeof track.applyConstraints === 'function') {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (track as any).applyConstraints({
          advanced: [{ zoom: clamped }],
        });
      } catch {
        // Ignore transient zoom apply errors
      }
    }
  };

  const handleZoomChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    await applyQuickZoom(parseFloat(e.target.value));
  };

  const handleRefocus = async () => {
    if (!streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    const ok = await triggerTrackRefocus(track);
    if (ok) {
      setSnapNotice('Refocused camera lens for close-up ID scan.');
      setTimeout(() => {
        if (isMountedRef.current) {
          setSnapNotice((prev) =>
            prev === 'Refocused camera lens for close-up ID scan.' ? null : prev
          );
        }
      }, 2000);
    }
  };

  // High-effort single still-frame decode ("Snap & Scan ID")
  const handleSnapAndDecode = async () => {
    const video = videoRef.current;
    if (!video || !isScanning) return;
    if (!decoderRef.current) {
      decoderRef.current = createFrameBarcodeDecoder();
    }

    setSnapNotice('Analyzing high-resolution ID frame...');
    const decoded = await decoderRef.current.decodeVideoFrame(video, { intensive: true });
    if (decoded) {
      lastScanPayloadRef.current = ''; // Allow immediate re-scan on manual snap
      handleDecodedText(decoded);
    } else {
      setSnapNotice(
        'No ID barcode found in snapshot — hold ID 5–8 in. from back camera in bright light and tap Snap again.'
      );
    }
  };

  const hasBackCameraOption =
    videoDevices.length === 0 ||
    videoDevices.some((d) => d.role === 'back' || d.role === 'external' || d.role === 'unknown');
  const isBackActive =
    activeCamera?.role === 'back' ||
    (activeCamera === null && preferredFacing === 'environment');

  return (
    <div className="mobile-scanner space-y-4">
      {/* Camera Lens & Device Selector Card */}
      <div className="p-4 rounded-xl border border-border bg-card space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Camera className="w-4 h-4 text-primary flex-shrink-0" />
            <span className="text-xs font-bold text-foreground truncate">
              Back Camera ID Scanner
            </span>
            {isScanning && (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 flex-shrink-0">
                {activeCamera?.role === 'front' ? 'Front Active' : 'Back Active'}
                {trackCaps.resolution ? ` • ${trackCaps.resolution.height}p` : ''}
              </span>
            )}
          </div>

          {/* Quick Back / Front Toggle Pills */}
          <div
            className="inline-flex rounded-lg bg-muted p-0.5 border border-border flex-shrink-0"
            role="group"
            aria-label="Camera facing direction"
          >
            <button
              type="button"
              onClick={() => selectFacingMode('environment')}
              aria-pressed={preferredFacing === 'environment'}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                preferredFacing === 'environment'
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Back Camera
            </button>
            <button
              type="button"
              onClick={() => selectFacingMode('user')}
              aria-pressed={preferredFacing === 'user'}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                preferredFacing === 'user'
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Front
            </button>
          </div>
        </div>

        {/* Explicit Camera Device Picker (Essential on Toughpad FZ-M1 / Windows tablets & multi-lens phones) */}
        {videoDevices.length > 0 && videoDevices.some((d) => d.rawLabel.length > 0) && (
          <div className="flex items-center gap-1.5">
            <label htmlFor="camera-device-select" className="sr-only">
              Select camera device
            </label>
            <select
              id="camera-device-select"
              aria-label="Select camera device"
              value={selectedDeviceId}
              onChange={handleDeviceDropdownChange}
              className="input text-xs py-1.5 px-2.5 flex-1 min-w-0 bg-background"
            >
              {videoDevices.map((dev) => (
                <option key={dev.deviceId} value={dev.deviceId}>
                  {dev.displayLabel}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => refreshDevices()}
              title="Refresh available cameras"
              aria-label="Refresh available cameras"
              className="btn btn-outline p-1.5 text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Fast Auto Check-In Option */}
        <label className="flex items-center justify-between gap-2 pt-1 border-t border-border/60 cursor-pointer select-none">
          <span className="text-[11px] text-muted-foreground">
            Fast auto check-in on valid ID scan (pauses on duplicates)
          </span>
          <input
            type="checkbox"
            checked={fastAutoCheckIn}
            onChange={(e) => setFastAutoCheckIn(e.target.checked)}
            className="rounded border-border text-primary focus:ring-primary h-3.5 w-3.5"
          />
        </label>
      </div>

      {/* Pre-camera explanation screen */}
      {showExplanation && !isScanning && (
        <div className="p-4 rounded-xl border border-border bg-card space-y-3">
          <div className="flex items-center gap-2 font-bold text-foreground">
            <HelpCircle className="w-5 h-5 text-primary" />
            <span>Scan IDs with Back Camera</span>
          </div>
          <ul className="text-xs text-muted-foreground space-y-2 list-disc pl-4 leading-relaxed">
            <li>
              <strong>Supported IDs:</strong> Scan the <strong>front 2D PDF417 barcode</strong> on a{' '}
              <strong>DoD CAC</strong> (not the 1D Code 39 strip on the back of a CAC), or the{' '}
              <strong>back 2D PDF417 barcode</strong> on a <strong>Driver&apos;s License / State ID</strong>.
            </li>
            <li>
              <strong>Rear Camera Auto-Lock:</strong> Automatically targets your device&apos;s back/rear camera in HD so you can aim directly at IDs.
            </li>
            <li>
              <strong>Privacy:</strong> Video frames and raw barcode payloads are decoded transiently in device memory only and are never saved or transmitted.
            </li>
          </ul>

          <div className="pt-2 flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              disabled={isStarting}
              onClick={() =>
                startCamera({
                  deviceId:
                    preferredFacing === 'environment'
                      ? selectPreferredCamera(videoDevices, 'environment')?.rawLabel
                        ? selectPreferredCamera(videoDevices, 'environment')?.deviceId
                        : undefined
                      : selectedDeviceId || undefined,
                  facing: preferredFacing,
                })
              }
              className="btn btn-primary flex-1 py-3 text-sm font-semibold flex items-center justify-center gap-2"
            >
              <Camera className="w-4 h-4" />
              <span>
                {isStarting
                  ? 'Starting Camera...'
                  : preferredFacing === 'environment'
                    ? 'Start Back Camera'
                    : 'Start Front Camera'}
              </span>
            </button>
            <button
              type="button"
              onClick={onOpenManualEntry}
              className="btn btn-outline py-3 text-sm font-medium flex items-center justify-center gap-2"
            >
              <UserPlus className="w-4 h-4" />
              <span>Manual Entry</span>
            </button>
          </div>
        </div>
      )}

      {/* Error message card */}
      {errorMessage && (
        <div className="p-4 rounded-xl border border-destructive/30 bg-destructive/10 text-destructive text-sm flex items-start gap-3">
          <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
          <div className="space-y-2">
            <p className="font-semibold">Scanner Notice</p>
            <p className="text-xs leading-relaxed">{errorMessage}</p>
            <div className="flex gap-2 pt-1">
              {hasPermission === false ? (
                <button
                  type="button"
                  onClick={() => startCamera({ facing: preferredFacing })}
                  className="btn btn-secondary text-xs px-3 py-1.5"
                >
                  Retry Permission
                </button>
              ) : null}
              <button
                type="button"
                onClick={onOpenManualEntry}
                className="btn btn-primary text-xs px-3 py-1.5"
              >
                Use Manual Check-In
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Viewfinder and Camera Feed — Tall portrait-friendly CAC & ID target box */}
      <div className="relative rounded-2xl overflow-hidden bg-card border-2 border-border shadow-inner aspect-[4/3] sm:aspect-[16/10] min-h-[320px] max-h-[460px] w-full flex items-center justify-center">
        {isScanning ? (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              onClick={trackCaps.canRefocus ? handleRefocus : undefined}
              className="w-full h-full object-cover bg-black"
            />
            {/* Reticle / Target Overlay — Supports both upright (portrait) & sideways (landscape) CAC front PDF417 */}
            <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-between p-3.5">
              <div className="bg-black/75 backdrop-blur-sm text-white px-3 py-1 rounded-full text-xs font-medium flex items-center gap-1.5 shadow">
                <img src={jmasLogo} alt="" className="w-4 h-4 rounded-full" />
                <span>
                  {activeCamera?.role === 'front' ? 'Front Camera' : 'Back Camera'} &bull; Front of CAC (Upright or Sideways)
                </span>
              </div>

              {/* Dual-Orientation CAC Front PDF417 Target Box */}
              <div className="relative w-72 max-w-[82%] h-48 border-2 border-primary/90 rounded-xl shadow-[0_0_0_9999px_rgba(0,0,0,0.52)]">
                <div className="absolute -top-1 -left-1 w-4 h-4 border-t-2 border-l-2 border-primary" />
                <div className="absolute -top-1 -right-1 w-4 h-4 border-t-2 border-r-2 border-primary" />
                <div className="absolute -bottom-1 -left-1 w-4 h-4 border-b-2 border-l-2 border-primary" />
                <div className="absolute -bottom-1 -right-1 w-4 h-4 border-b-2 border-r-2 border-primary" />
                <div className="absolute inset-x-0 top-1/2 h-0.5 bg-primary/80 animate-pulse" />
              </div>

              <div className="text-[11px] text-white/95 bg-black/75 px-3 py-1 rounded-full text-center">
                Hold Front of CAC 6–8 in. away in bright light (avoid glare)
              </div>
            </div>
          </>
        ) : (
          <div className="text-center p-6 text-muted-foreground flex flex-col items-center justify-center w-full">
            <img
              src={jmasLogo}
              alt="JMAS Check-in"
              className="w-16 h-16 rounded-full mb-3 shadow-sm select-none"
            />
            <p className="text-sm font-semibold text-foreground">
              {isStarting ? 'Activating Back Camera...' : 'Back Camera is Ready'}
            </p>
            <p className="text-xs text-muted-foreground mt-1 max-w-[260px] leading-relaxed">
              Tap below to open the {preferredFacing === 'environment' ? 'back' : 'front'} camera and scan CAC or State ID PDF417 barcodes
            </p>
            <button
              type="button"
              disabled={isStarting}
              onClick={() =>
                startCamera({
                  deviceId: selectedDeviceId || undefined,
                  facing: preferredFacing,
                })
              }
              className="btn btn-primary text-xs px-4 py-2.5 mt-4 flex items-center gap-2 font-semibold"
            >
              <Camera className="w-4 h-4" />
              <span>
                {preferredFacing === 'environment' ? 'Start Back Camera' : 'Start Front Camera'}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Snapshot / Refocus status banner */}
      {snapNotice && (
        <div className="text-xs px-3 py-2 rounded-lg bg-primary/10 border border-primary/25 text-foreground flex items-center gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 text-primary flex-shrink-0" />
          <span>{snapNotice}</span>
        </div>
      )}

      {/* Hardware Zoom Slider + 1-Tap CAC Macro Presets */}
      {isScanning && trackCaps.zoom.supported && (
        <div className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 rounded-xl bg-card border border-border text-xs">
          <span className="font-semibold text-muted-foreground whitespace-nowrap">
            Zoom {zoomLevel.toFixed(1)}x
          </span>
          <input
            type="range"
            aria-label="Camera zoom"
            min={trackCaps.zoom.min}
            max={trackCaps.zoom.max}
            step={trackCaps.zoom.step}
            value={zoomLevel}
            onChange={handleZoomChange}
            className="flex-1 accent-primary cursor-pointer"
          />
          {trackCaps.zoom.max >= 1.5 && (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => void applyQuickZoom(1)}
                className="px-2 py-1 rounded-lg border border-border bg-muted text-[11px] font-semibold"
              >
                1x
              </button>
              <button
                type="button"
                onClick={() => void applyQuickZoom(Math.min(trackCaps.zoom.max, 1.5))}
                className="px-2 py-1 rounded-lg border border-primary/30 bg-primary/10 text-primary text-[11px] font-semibold"
              >
                1.5x CAC
              </button>
            </div>
          )}
        </div>
      )}

      {/* Quick recovery pill if Front Camera opened while a Back Camera option exists */}
      {isScanning && !isBackActive && hasBackCameraOption && videoDevices.length > 1 && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs">
          <span className="text-amber-900 dark:text-amber-200">
            Currently using front camera. Switch to rear camera for easier ID scanning:
          </span>
          <button
            type="button"
            onClick={() => selectFacingMode('environment')}
            className="btn btn-primary text-[11px] px-2.5 py-1 font-semibold flex-shrink-0"
          >
            Use Back Camera
          </button>
        </div>
      )}

      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-card border border-border">
        {/* Left: Camera Start/Stop / Snap / Switch / Focus / Torch */}
        <div className="flex flex-wrap items-center gap-1.5">
          {isScanning ? (
            <>
              <button
                type="button"
                onClick={stopCamera}
                className="btn btn-secondary text-xs px-3 py-2 flex items-center gap-1.5"
              >
                <StopCircle className="w-4 h-4 text-destructive" />
                <span>Stop</span>
              </button>

              <button
                type="button"
                onClick={handleSnapAndDecode}
                title="Capture high-contrast still frame to decode dense ID barcode"
                className="btn btn-primary text-xs px-3 py-2 flex items-center gap-1.5 font-semibold"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Snap ID</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={isStarting}
              onClick={() =>
                startCamera({
                  deviceId: selectedDeviceId || undefined,
                  facing: preferredFacing,
                })
              }
              className="btn btn-primary text-xs px-3 py-2 flex items-center gap-1.5"
            >
              <Camera className="w-4 h-4" />
              <span>{preferredFacing === 'environment' ? 'Start Back Cam' : 'Start'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={switchCamera}
            title="Flip Front / Back Camera"
            aria-label="Switch between front and back cameras"
            className="btn btn-ghost px-2.5 py-2 text-xs flex items-center gap-1"
          >
            <RefreshCw className="w-4 h-4" />
            <span className="hidden sm:inline">Flip</span>
          </button>

          {isScanning && trackCaps.canRefocus && (
            <button
              type="button"
              onClick={handleRefocus}
              title="Refocus camera lens"
              aria-label="Refocus camera lens"
              className="btn btn-outline text-xs px-2.5 py-2"
            >
              Focus
            </button>
          )}

          {isScanning && trackCaps.torchAvailable && (
            <button
              type="button"
              onClick={toggleTorch}
              title={torchOn ? 'Turn flashlight off' : 'Turn flashlight on'}
              aria-label={torchOn ? 'Turn torch off' : 'Turn torch on'}
              className={`btn btn-ghost p-2 ${torchOn ? 'text-amber-500' : ''}`}
            >
              {torchOn ? <Zap className="w-4 h-4" /> : <ZapOff className="w-4 h-4" />}
            </button>
          )}
        </div>

        {/* Right: Audio/Haptic toggles & Manual fallback */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onToggleFeedback('sound')}
            title={feedbackOptions.soundEnabled ? 'Mute scan sound' : 'Enable scan sound'}
            aria-label={feedbackOptions.soundEnabled ? 'Mute scan sound' : 'Enable scan sound'}
            className={`btn btn-ghost p-2 ${feedbackOptions.soundEnabled ? 'text-primary' : 'text-muted-foreground'}`}
          >
            {feedbackOptions.soundEnabled ? (
              <Volume2 className="w-4 h-4" />
            ) : (
              <VolumeX className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onToggleFeedback('vibration')}
            title={feedbackOptions.vibrationEnabled ? 'Disable vibration' : 'Enable vibration'}
            aria-label={
              feedbackOptions.vibrationEnabled ? 'Disable vibration' : 'Enable vibration'
            }
            className={`btn btn-ghost p-2 ${feedbackOptions.vibrationEnabled ? 'text-primary' : 'text-muted-foreground'}`}
          >
            <Vibrate className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onOpenManualEntry}
            className="btn btn-outline text-xs px-3 py-2 flex items-center gap-1"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Manual</span>
          </button>
        </div>
      </div>
    </div>
  );
};
