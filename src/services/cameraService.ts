/**
 * Camera Device Classification, Rear-Camera Acquisition & Multi-Pass ID Barcode Decoder
 *
 * Designed for:
 * - Windows tablets & rugged PCs (Panasonic Toughpad FZ-M1, Surface Pro, Dell Rugged) where
 *   Chromium often ignores `facingMode: { ideal: 'environment' }` and opens the front webcam
 *   or Windows Hello IR sensor unless the rear camera `deviceId` is explicitly selected.
 * - Android / iOS phones & tablets (Capacitor WebView and mobile browsers).
 * - External USB cameras / document cameras.
 *
 * PRIVACY GUARANTEE:
 * - All video frames and offscreen canvas buffers exist transiently in RAM during decode
 *   and are zeroed (`clearRect`) immediately after each decode attempt.
 * - Zero network calls, zero persistent storage of frames or raw barcode payloads.
 */

import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  MultiFormatReader,
} from '@zxing/library';
import { HTMLCanvasElementLuminanceSource } from '@zxing/browser';

export type CameraRole = 'back' | 'front' | 'external' | 'ir' | 'unknown';
export type CameraFacingPreference = 'environment' | 'user';

export interface ClassifiedCameraDevice {
  deviceId: string;
  rawLabel: string;
  displayLabel: string;
  role: CameraRole;
  inferred: boolean;
  scoreForBack: number;
  scoreForFront: number;
}

export interface ScannerTrackCapabilities {
  torchAvailable: boolean;
  canRefocus: boolean;
  zoom: {
    supported: boolean;
    min: number;
    max: number;
    step: number;
    current: number;
  };
  resolution?: {
    width: number;
    height: number;
  };
}

export interface AcquireCameraResult {
  stream: MediaStream;
  devices: ClassifiedCameraDevice[];
  activeDeviceId: string | null;
  activeCamera: ClassifiedCameraDevice | null;
}

const IR_CAMERA_PATTERN =
  /\b(ir|infrared|depth|tof|windows\s*hello|realsense\s+depth|nir)\b/i;

const BACK_CAMERA_PATTERN =
  /\b(back|rear|environment|world|outward|main\s+camera|facing\s+back|camera2?\s+0\s*,\s*facing\s+back|8mp|8m\s+camera|ov88\d+|imx\d+)\b/i;

const FRONT_CAMERA_PATTERN =
  /\b(front|user[\s-]*facing|selfie|facetime|facing\s+front|camera2?\s+1\s*,\s*facing\s+front|hd\s+user)\b/i;

const EXTERNAL_CAMERA_PATTERN =
  /\b(usb\s*video|logitech|brio|c920|c922|c930|elgato|document\s+cam|external|cam\s*link)\b/i;

const BUILTIN_WEBCAM_PATTERN =
  /\b(integrated\s+webcam|integrated\s+camera|built[\s-]*in\s+(?:webcam|camera)|hd\s+webcam)\b/i;

/**
 * Classifies an individual MediaDeviceInfo based on its label before cross-device inference.
 */
function classifySingleLabel(label: string): CameraRole {
  const normalized = label.trim();
  if (!normalized) return 'unknown';
  if (IR_CAMERA_PATTERN.test(normalized)) return 'ir';
  if (BACK_CAMERA_PATTERN.test(normalized)) return 'back';
  if (FRONT_CAMERA_PATTERN.test(normalized)) return 'front';
  if (EXTERNAL_CAMERA_PATTERN.test(normalized)) return 'external';
  if (BUILTIN_WEBCAM_PATTERN.test(normalized)) return 'front';
  return 'unknown';
}

function formatRolePrefix(role: CameraRole, index: number): string {
  switch (role) {
    case 'back':
      return 'Back Camera';
    case 'front':
      return 'Front Camera';
    case 'external':
      return 'External Camera';
    case 'ir':
      return 'IR Sensor (Avoid)';
    default:
      return `Camera ${index + 1}`;
  }
}

/**
 * Classifies all video input devices with cross-device inference.
 * Example: On Windows tablets where Camera 1 is "Front Camera" and Camera 2 is
 * "Intel(R) AVStream Camera" (no explicit "Rear" keyword), Camera 2 is promoted
 * to inferred `back` so rear-camera selection locks onto it automatically.
 */
export function classifyCameraDevices(
  devices: MediaDeviceInfo[]
): ClassifiedCameraDevice[] {
  const videoInputs = devices.filter((d) => !d.kind || d.kind === 'videoinput');
  const initialRoles = videoInputs.map((d) => classifySingleLabel(d.label || ''));

  const hasExplicitBack = initialRoles.includes('back');
  const hasExplicitFront = initialRoles.includes('front');
  const nonIrUnknownCount = initialRoles.filter((r) => r === 'unknown').length;

  return videoInputs.map((device, index) => {
    const rawLabel = (device.label || '').trim();
    let role = initialRoles[index];
    let inferred = false;

    // Cross-device inference on multi-camera Windows tablets / rugged devices:
    // If another camera is explicitly Front and there is no explicit Back camera,
    // a remaining non-IR unknown camera is the rear/world-facing camera.
    if (role === 'unknown' && !hasExplicitBack && hasExplicitFront && nonIrUnknownCount >= 1) {
      role = 'back';
      inferred = true;
    }

    let scoreForBack = 0;
    let scoreForFront = 0;

    switch (role) {
      case 'back':
        scoreForBack = inferred ? 85 : 100;
        scoreForFront = 10;
        break;
      case 'external':
        scoreForBack = 75;
        scoreForFront = 50;
        break;
      case 'unknown':
        // On 2-camera tablets with generic labels ("Camera 1", "Camera 2"),
        // index 1 is frequently the rear camera on Windows while index 0 is front.
        scoreForBack = videoInputs.length >= 2 && index > 0 ? 55 : 45;
        scoreForFront = index === 0 ? 55 : 45;
        break;
      case 'front':
        scoreForBack = 15;
        scoreForFront = 100;
        break;
      case 'ir':
        scoreForBack = -100;
        scoreForFront = -100;
        break;
    }

    const prefix = formatRolePrefix(role, index);
    const displayLabel = rawLabel
      ? rawLabel.toLowerCase().includes('back') ||
        rawLabel.toLowerCase().includes('rear') ||
        rawLabel.toLowerCase().includes('front')
        ? `${prefix} — ${rawLabel}`
        : `${prefix}: ${rawLabel}`
      : prefix;

    return {
      deviceId: device.deviceId,
      rawLabel,
      displayLabel,
      role,
      inferred,
      scoreForBack,
      scoreForFront,
    };
  });
}

/**
 * Selects the best camera for the desired facing preference ('environment' = Back, 'user' = Front).
 */
export function selectPreferredCamera(
  devices: MediaDeviceInfo[] | ClassifiedCameraDevice[],
  preferredFacing: CameraFacingPreference = 'environment'
): ClassifiedCameraDevice | null {
  if (!devices || devices.length === 0) return null;

  const classified: ClassifiedCameraDevice[] =
    'scoreForBack' in devices[0]
      ? (devices as ClassifiedCameraDevice[])
      : classifyCameraDevices(devices as MediaDeviceInfo[]);

  if (classified.length === 0) return null;

  const sorted = [...classified].sort((a, b) =>
    preferredFacing === 'environment'
      ? b.scoreForBack - a.scoreForBack
      : b.scoreForFront - a.scoreForFront
  );

  return sorted[0];
}

/**
 * Builds high-definition video constraints suitable for dense PDF417 ID barcodes.
 * Unlike bare `{ deviceId: { exact } }` (which defaults WebRTC to blurry 640x480),
 * this preserves Full HD 1920x1080 ideal resolution so CAC & State ID barcodes stay sharp.
 */
export function buildVideoConstraints(options: {
  deviceId?: string;
  facingMode?: CameraFacingPreference;
  exactFacing?: boolean;
  highResolution?: boolean;
}): MediaStreamConstraints {
  const { deviceId, facingMode = 'environment', exactFacing = false, highResolution = true } = options;

  const resolutionHints: MediaTrackConstraints = highResolution
    ? {
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      }
    : {};

  if (deviceId) {
    return {
      video: {
        deviceId: { exact: deviceId },
        ...resolutionHints,
      },
      audio: false,
    };
  }

  return {
    video: {
      facingMode: exactFacing ? { exact: facingMode } : { ideal: facingMode },
      ...resolutionHints,
    },
    audio: false,
  };
}

function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  stream.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // Ignore cleanup errors
    }
  });
}

/**
 * Acquires a camera stream with reliable Rear/Back Camera locking across Windows tablets,
 * Electron, Android, and iOS.
 */
export async function acquireCameraStream(options: {
  deviceId?: string;
  preferredFacing?: CameraFacingPreference;
  mediaDevices?: Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices'>;
}): Promise<AcquireCameraResult> {
  const {
    deviceId,
    preferredFacing = 'environment',
    mediaDevices = navigator.mediaDevices,
  } = options;

  const enumerateClassified = async (): Promise<ClassifiedCameraDevice[]> => {
    if (!mediaDevices.enumerateDevices) return [];
    try {
      const list = await mediaDevices.enumerateDevices();
      return classifyCameraDevices(list.filter((d) => d.kind === 'videoinput'));
    } catch {
      return [];
    }
  };

  // Case 1: User explicitly chose a specific camera deviceId
  if (deviceId) {
    let stream: MediaStream;
    try {
      stream = await mediaDevices.getUserMedia(
        buildVideoConstraints({ deviceId, highResolution: true })
      );
    } catch (err) {
      const name = (err as Error)?.name || '';
      if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
        stream = await mediaDevices.getUserMedia(
          buildVideoConstraints({ deviceId, highResolution: false })
        );
      } else {
        throw err;
      }
    }

    const devices = await enumerateClassified();
    const trackDeviceId = stream.getVideoTracks()[0]?.getSettings?.()?.deviceId || deviceId;
    const activeCamera =
      devices.find((d) => d.deviceId === trackDeviceId) ||
      devices.find((d) => d.deviceId === deviceId) ||
      null;

    return {
      stream,
      devices,
      activeDeviceId: activeCamera?.deviceId || trackDeviceId || deviceId,
      activeCamera,
    };
  }

  // Case 2: Automatic selection by preferredFacing ('environment' = Back Camera by default)
  // Step 2a: Check if device labels are already accessible (Electron or previously granted permission)
  const preDevices = await enumerateClassified();
  const hasPopulatedLabels = preDevices.some((d) => d.rawLabel.length > 0);

  if (hasPopulatedLabels && preDevices.length > 0) {
    const preferred = selectPreferredCamera(preDevices, preferredFacing);
    if (preferred && preferred.deviceId) {
      try {
        const stream = await mediaDevices.getUserMedia(
          buildVideoConstraints({ deviceId: preferred.deviceId, highResolution: true })
        );
        const refreshed = await enumerateClassified();
        const finalDevices = refreshed.length > 0 ? refreshed : preDevices;
        const activeCamera =
          finalDevices.find((d) => d.deviceId === preferred.deviceId) || preferred;
        return {
          stream,
          devices: finalDevices,
          activeDeviceId: preferred.deviceId,
          activeCamera,
        };
      } catch {
        // Fall through to facingMode negotiation ladder
      }
    }
  }

  // Step 2b: Pre-permission or fallback facingMode ladder
  let initialStream: MediaStream | null = null;
  const attempts: MediaStreamConstraints[] = [
    buildVideoConstraints({ facingMode: preferredFacing, exactFacing: true, highResolution: true }),
    buildVideoConstraints({ facingMode: preferredFacing, exactFacing: false, highResolution: true }),
    { video: true, audio: false },
  ];

  let lastError: unknown = null;
  for (const constraints of attempts) {
    try {
      initialStream = await mediaDevices.getUserMedia(constraints);
      break;
    } catch (err) {
      lastError = err;
      const errName = (err as Error)?.name || '';
      // If permission was explicitly denied or camera is busy, fail immediately without retrying
      if (
        errName === 'NotAllowedError' ||
        errName === 'PermissionDeniedError' ||
        errName === 'NotReadableError' ||
        errName === 'TrackStartError'
      ) {
        throw err;
      }
    }
  }

  if (!initialStream) {
    throw lastError || new Error('Unable to acquire camera stream');
  }

  // Step 2c: Post-permission verification & Windows tablet auto-correction!
  // On Windows tablets (e.g., Toughpad FZ-M1), `facingMode: { ideal: 'environment' }` often opens
  // the front webcam. Now that permission is granted and labels are visible, check if a better
  // back/front camera exists and switch immediately.
  const postDevices = await enumerateClassified();
  const openedTrack = initialStream.getVideoTracks()[0];
  const openedSettings = openedTrack?.getSettings ? openedTrack.getSettings() : {};
  const openedLabel = openedTrack?.label || '';
  const openedId = openedSettings.deviceId || null;

  let activeCamera =
    (openedId ? postDevices.find((d) => d.deviceId === openedId) : null) ||
    (openedLabel ? postDevices.find((d) => d.rawLabel === openedLabel) : null) ||
    null;

  const bestMatch = selectPreferredCamera(postDevices, preferredFacing);

  const shouldSwitchToPreferred =
    bestMatch &&
    bestMatch.deviceId &&
    bestMatch.deviceId !== activeCamera?.deviceId &&
    ((preferredFacing === 'environment' &&
      bestMatch.role === 'back' &&
      activeCamera?.role !== 'back') ||
      (preferredFacing === 'user' &&
        bestMatch.role === 'front' &&
        activeCamera?.role !== 'front') ||
      activeCamera?.role === 'ir');

  if (shouldSwitchToPreferred && bestMatch) {
    stopMediaStream(initialStream);
    try {
      const correctedStream = await mediaDevices.getUserMedia(
        buildVideoConstraints({ deviceId: bestMatch.deviceId, highResolution: true })
      );
      return {
        stream: correctedStream,
        devices: postDevices,
        activeDeviceId: bestMatch.deviceId,
        activeCamera: bestMatch,
      };
    } catch {
      // If switching failed, re-open default stream safely
      const fallbackStream = await mediaDevices.getUserMedia(
        buildVideoConstraints({ facingMode: preferredFacing, exactFacing: false, highResolution: true })
      );
      return {
        stream: fallbackStream,
        devices: postDevices,
        activeDeviceId: activeCamera?.deviceId || postDevices[0]?.deviceId || null,
        activeCamera: activeCamera || postDevices[0] || null,
      };
    }
  }

  if (!activeCamera && postDevices.length > 0) {
    activeCamera = bestMatch || postDevices[0];
  }

  return {
    stream: initialStream,
    devices: postDevices,
    activeDeviceId: activeCamera?.deviceId || openedId,
    activeCamera,
  };
}

/**
 * Applies continuous autofocus (when supported by hardware) and extracts track capabilities
 * (torch, optical/digital zoom range, refocus support, active resolution).
 */
export async function configureScannerVideoTrack(
  track: MediaStreamTrack | undefined
): Promise<ScannerTrackCapabilities> {
  const defaultCaps: ScannerTrackCapabilities = {
    torchAvailable: false,
    canRefocus: false,
    zoom: {
      supported: false,
      min: 1,
      max: 1,
      step: 0.1,
      current: 1,
    },
  };

  if (!track) return defaultCaps;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rawCaps = (track.getCapabilities ? track.getCapabilities() : {}) as Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rawSettings = (track.getSettings ? track.getSettings() : {}) as Record<string, any>;

  const focusModes: string[] = Array.isArray(rawCaps.focusMode) ? rawCaps.focusMode : [];
  const supportsContinuousFocus = focusModes.includes('continuous');
  const supportsSingleShotFocus = focusModes.includes('single-shot');

  if (supportsContinuousFocus && typeof track.applyConstraints === 'function') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (track as any).applyConstraints({
        advanced: [{ focusMode: 'continuous' }],
      });
    } catch {
      // Ignore unsupported focus constraint on specific drivers
    }
  }

  let zoomSupported = false;
  let zoomMin = 1;
  let zoomMax = 1;
  let zoomStep = 0.1;
  let zoomCurrent = 1;

  if (rawCaps.zoom && typeof rawCaps.zoom === 'object') {
    const min = typeof rawCaps.zoom.min === 'number' ? rawCaps.zoom.min : 1;
    const max = typeof rawCaps.zoom.max === 'number' ? rawCaps.zoom.max : 1;
    if (max > min) {
      zoomSupported = true;
      zoomMin = min;
      zoomMax = Math.min(max, 4); // Cap UI slider at 4x so barcode stays framing-friendly
      zoomStep =
        typeof rawCaps.zoom.step === 'number' && rawCaps.zoom.step > 0
          ? rawCaps.zoom.step
          : 0.1;
      zoomCurrent =
        typeof rawSettings.zoom === 'number'
          ? Math.min(Math.max(rawSettings.zoom, zoomMin), zoomMax)
          : zoomMin;
    }
  }

  const width = typeof rawSettings.width === 'number' ? rawSettings.width : undefined;
  const height = typeof rawSettings.height === 'number' ? rawSettings.height : undefined;

  return {
    torchAvailable: Boolean(rawCaps.torch),
    canRefocus: supportsContinuousFocus || supportsSingleShotFocus,
    zoom: {
      supported: zoomSupported,
      min: zoomMin,
      max: zoomMax,
      step: zoomStep,
      current: zoomCurrent,
    },
    resolution: width && height ? { width, height } : undefined,
  };
}

/**
 * Triggers an autofocus refresh pulse on cameras that support single-shot / continuous focus.
 */
export async function triggerTrackRefocus(track: MediaStreamTrack | undefined): Promise<boolean> {
  if (
    !track ||
    typeof track.getCapabilities !== 'function' ||
    typeof track.applyConstraints !== 'function'
  ) {
    return false;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const caps = track.getCapabilities() as Record<string, any>;
  const focusModes: string[] = Array.isArray(caps.focusMode) ? caps.focusMode : [];
  if (focusModes.length === 0) return false;

  try {
    if (focusModes.includes('single-shot')) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (track as any).applyConstraints({ advanced: [{ focusMode: 'single-shot' }] });
    }
    if (focusModes.includes('continuous')) {
      // Brief delay lets the lens sweep focus before re-locking continuous AF
      await new Promise((resolve) => setTimeout(resolve, 180));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (track as any).applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
    }
    return true;
  } catch {
    return false;
  }
}

interface NativeBarcodeDetection {
  rawValue?: string;
}

interface NativeBarcodeDetectorInstance {
  detect: (source: CanvasImageSource) => Promise<NativeBarcodeDetection[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): NativeBarcodeDetectorInstance;
  getSupportedFormats?: () => Promise<string[]>;
}

/**
 * Creates a reusable in-memory multi-pass barcode decoder for ID cards (PDF417, Code 39, Code 128, QR).
 * Combines native hardware-accelerated BarcodeDetector (when available) with ZXing center-ROI
 * and full-frame luminance decoding. Zero frame data persists after each call.
 */
export function createFrameBarcodeDecoder() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hints = new Map<DecodeHintType, any>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.PDF_417,
    BarcodeFormat.CODE_39,
    BarcodeFormat.CODE_128,
    BarcodeFormat.QR_CODE,
    BarcodeFormat.DATA_MATRIX,
    BarcodeFormat.AZTEC,
  ]);
  hints.set(DecodeHintType.TRY_HARDER, true);

  const zxingReader = new MultiFormatReader();
  zxingReader.setHints(hints);

  // PDF417-only reader: ID cards (CAC front, State ID back) are always PDF417, and restricting
  // ZXing to one symbology is markedly faster and more reliable on dense barcodes.
  const pdf417Hints = new Map<DecodeHintType, unknown>();
  pdf417Hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.PDF_417]);
  pdf417Hints.set(DecodeHintType.TRY_HARDER, true);
  const pdf417Reader = new MultiFormatReader();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdf417Reader.setHints(pdf417Hints as Map<DecodeHintType, any>);

  let fullCanvas: HTMLCanvasElement | null = null;
  let roiCanvas: HTMLCanvasElement | null = null;
  let zoomCanvas: HTMLCanvasElement | null = null;
  let liveTickCount = 0;
  let nativeDetector: NativeBarcodeDetectorInstance | null | undefined = undefined;

  const getNativeDetector = async (): Promise<NativeBarcodeDetectorInstance | null> => {
    if (nativeDetector !== undefined) return nativeDetector;
    try {
      const DetectorCtor = (
        typeof window !== 'undefined'
          ? (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorConstructor })
              .BarcodeDetector
          : undefined
      );
      if (!DetectorCtor) {
        nativeDetector = null;
        return null;
      }
      const desired = ['pdf417', 'code_39', 'code_128', 'qr_code', 'data_matrix', 'aztec'];
      if (typeof DetectorCtor.getSupportedFormats === 'function') {
        const supported = await DetectorCtor.getSupportedFormats();
        const filtered = desired.filter((f) => supported.includes(f));
        if (!filtered.includes('pdf417')) {
          // Only rely on native detector if PDF417 is supported; ZXing handles everything regardless
          nativeDetector = filtered.length > 0 ? new DetectorCtor({ formats: filtered }) : null;
          return nativeDetector;
        }
        nativeDetector = new DetectorCtor({ formats: filtered });
        return nativeDetector;
      }
      nativeDetector = new DetectorCtor({ formats: desired });
      return nativeDetector;
    } catch {
      nativeDetector = null;
      return null;
    }
  };

  const tryDecodeCanvasWithZxing = (
    canvas: HTMLCanvasElement,
    intensive: boolean
  ): string | null => {
    if (canvas.width < 16 || canvas.height < 16) return null;
    const source = new HTMLCanvasElementLuminanceSource(canvas);

    // 0. PDF417-only fast pass (0° horizontal — both binarizers)
    for (const Binarizer of [HybridBinarizer, GlobalHistogramBinarizer]) {
      try {
        const res = pdf417Reader.decodeWithState(new BinaryBitmap(new Binarizer(source)));
        if (res?.getText()) return res.getText();
      } catch {
        // Continue
      }
    }

    // 0b. ALWAYS check 90° & 270° rotated PDF417 even in LIVE scanning!
    // Physical DoD CAC cards are portrait-oriented: their front PDF417 strip runs VERTICALLY
    // when held upright, which ZXing's horizontal-only PDF417Reader misses without 90° rotation.
    if (source.isRotateSupported()) {
      const ccw90 = source.rotateCounterClockwise();
      for (const Binarizer of [HybridBinarizer, GlobalHistogramBinarizer]) {
        try {
          const res = pdf417Reader.decodeWithState(new BinaryBitmap(new Binarizer(ccw90)));
          if (res?.getText()) return res.getText();
        } catch {
          // Continue
        }
      }

      const cw90 = ccw90.rotateCounterClockwise().rotateCounterClockwise();
      try {
        const res = pdf417Reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(cw90)));
        if (res?.getText()) return res.getText();
      } catch {
        // Continue
      }
    }

    // 1. Standard HybridBinarizer (multi-format QR / Code 39 / PDF417)
    try {
      const res = zxingReader.decodeWithState(new BinaryBitmap(new HybridBinarizer(source)));
      if (res?.getText()) return res.getText();
    } catch {
      // Continue to next binarizer
    }

    // 2. GlobalHistogramBinarizer
    try {
      const res = zxingReader.decodeWithState(
        new BinaryBitmap(new GlobalHistogramBinarizer(source))
      );
      if (res?.getText()) return res.getText();
    } catch {
      // Continue
    }

    if (!intensive) return null;

    // 3. Intensive mode: inverted & 180-degree rotated luminance
    try {
      const inverted = source.invert();
      const res = zxingReader.decodeWithState(new BinaryBitmap(new HybridBinarizer(inverted)));
      if (res?.getText()) return res.getText();
    } catch {
      // Continue
    }

    if (source.isRotateSupported()) {
      try {
        const rotated180 = source.rotateCounterClockwise().rotateCounterClockwise();
        const res = zxingReader.decodeWithState(
          new BinaryBitmap(new HybridBinarizer(rotated180))
        );
        if (res?.getText()) return res.getText();
      } catch {
        // Continue
      }
    }

    return null;
  };

  const applyHighContrastGrayscale = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const img = ctx.getImageData(0, 0, w, h);
    const data = img.data;
    // Stretch contrast around midpoint to sharpen faded/low-contrast PDF417 print on worn IDs
    const contrast = 1.45;
    const intercept = 128 * (1 - contrast);
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const stretched = Math.max(0, Math.min(255, lum * contrast + intercept));
      data[i] = stretched;
      data[i + 1] = stretched;
      data[i + 2] = stretched;
    }
    ctx.putImageData(img, 0, 0);
  };

  const wipeCanvas = (canvas: HTMLCanvasElement | null) => {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  /**
   * Captures a single transient frame from `video` and attempts barcode extraction.
   * All canvas pixel buffers are cleared in `finally` before returning.
   */
  const decodeVideoFrame = async (
    video: HTMLVideoElement,
    options?: { intensive?: boolean }
  ): Promise<string | null> => {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || video.readyState < 2) return null;

    const intensive = Boolean(options?.intensive);
    liveTickCount = (liveTickCount + 1) % 1000;
    const runEnhancedPass = intensive || liveTickCount % 2 === 0;

    if (typeof document === 'undefined') return null;
    if (!fullCanvas) fullCanvas = document.createElement('canvas');
    if (!roiCanvas) roiCanvas = document.createElement('canvas');
    if (!zoomCanvas) zoomCanvas = document.createElement('canvas');

    try {
      fullCanvas.width = vw;
      fullCanvas.height = vh;
      const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
      if (!fullCtx) return null;
      fullCtx.drawImage(video, 0, 0, vw, vh);

      // Prepare Center ID Reticle ROI (86% width x 76% height — tall enough for BOTH landscape & portrait CACs!)
      const roiW = Math.floor(vw * 0.86);
      const roiH = Math.floor(vh * 0.76);
      const roiX = Math.floor((vw - roiW) / 2);
      const roiY = Math.floor((vh - roiH) / 2);

      roiCanvas.width = roiW;
      roiCanvas.height = roiH;
      const roiCtx = roiCanvas.getContext('2d', { willReadFrequently: true });
      if (roiCtx) {
        roiCtx.drawImage(fullCanvas, roiX, roiY, roiW, roiH, 0, 0, roiW, roiH);
      }

      // Pass 1: Hardware-accelerated native BarcodeDetector (full frame + 2x upscaled center ROI!)
      // Small dense front CAC PDF417 strips (~9mm x 38mm) often require a 2x zoomed crop for ML Kit to lock on.
      const detector = await getNativeDetector();
      if (detector) {
        try {
          const hits = await detector.detect(fullCanvas);
          // Prefer longer PDF417 / QR pairing strings over accidental 1D edge noise if multiple hits appear
          const sorted = [...(hits || [])]
            .filter((h) => typeof h.rawValue === 'string' && h.rawValue.length > 0)
            .sort((a, b) => (b.rawValue?.length || 0) - (a.rawValue?.length || 0));
          if (sorted[0]?.rawValue) {
            return sorted[0].rawValue;
          }
        } catch {
          // Fall through
        }
      }

      // Prepare 1.85x upscaled center crop for dense front CAC PDF417 modules (capped at 1800px)
      const zoomCenterW = Math.floor(vw * 0.68);
      const zoomCenterH = Math.floor(vh * 0.68);
      const zoomX = Math.floor((vw - zoomCenterW) / 2);
      const zoomY = Math.floor((vh - zoomCenterH) / 2);
      const scale = Math.min(2.0, 1800 / Math.max(1, Math.max(zoomCenterW, zoomCenterH)));
      const upW = Math.max(32, Math.floor(zoomCenterW * scale));
      const upH = Math.max(32, Math.floor(zoomCenterH * scale));

      if (runEnhancedPass && upW >= 64 && upH >= 64) {
        zoomCanvas.width = upW;
        zoomCanvas.height = upH;
        const zoomCtx = zoomCanvas.getContext('2d', { willReadFrequently: true });
        if (zoomCtx) {
          zoomCtx.imageSmoothingEnabled = true;
          zoomCtx.drawImage(fullCanvas, zoomX, zoomY, zoomCenterW, zoomCenterH, 0, 0, upW, upH);

          if (detector) {
            try {
              const zoomHits = await detector.detect(zoomCanvas);
              const match = zoomHits?.find(
                (h) => typeof h.rawValue === 'string' && h.rawValue.length > 0
              );
              if (match?.rawValue) return match.rawValue;
            } catch {
              // Continue to ZXing
            }
          }

          applyHighContrastGrayscale(zoomCtx, upW, upH);
          if (detector) {
            try {
              const contrastZoomHits = await detector.detect(zoomCanvas);
              const match = contrastZoomHits?.find(
                (h) => typeof h.rawValue === 'string' && h.rawValue.length > 0
              );
              if (match?.rawValue) return match.rawValue;
            } catch {
              // Continue
            }
          }
        }
      }

      // Pass 2: Center ID Reticle ROI ZXing pass (0°, 90°, 270°)
      if (roiCtx) {
        const roiHit = tryDecodeCanvasWithZxing(roiCanvas, intensive);
        if (roiHit) return roiHit;

        if (runEnhancedPass) {
          applyHighContrastGrayscale(roiCtx, roiW, roiH);
          const contrastHit = tryDecodeCanvasWithZxing(roiCanvas, intensive);
          if (contrastHit) return contrastHit;
        }
      }

      // Pass 2b: Upscaled high-contrast ZXing pass for tiny front CAC PDF417 modules
      if (runEnhancedPass && zoomCanvas.width >= 64) {
        const zoomHit = tryDecodeCanvasWithZxing(zoomCanvas, intensive);
        if (zoomHit) return zoomHit;
      }

      // Pass 3: Full frame ZXing pass (handles cards held outside the center box)
      const fullHit = tryDecodeCanvasWithZxing(fullCanvas, intensive);
      if (fullHit) return fullHit;

      if (intensive) {
        applyHighContrastGrayscale(fullCtx, vw, vh);
        const fullContrastHit = tryDecodeCanvasWithZxing(fullCanvas, true);
        if (fullContrastHit) return fullContrastHit;
      }

      return null;
    } finally {
      // Strictly purge transient camera frame pixels from memory
      wipeCanvas(zoomCanvas);
      wipeCanvas(roiCanvas);
      wipeCanvas(fullCanvas);
    }
  };

  return {
    decodeVideoFrame,
  };
}
