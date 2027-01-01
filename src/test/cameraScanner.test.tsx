import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  acquireCameraStream,
  buildVideoConstraints,
  classifyCameraDevices,
  selectPreferredCamera,
} from '../services/cameraService';
import { MobileScanner } from '../components/MobileScanner';
import { createSyntheticCac89String } from '../services/barcodeParser';

function makeDevice(deviceId: string, label: string): MediaDeviceInfo {
  return {
    deviceId,
    groupId: `grp-${deviceId}`,
    kind: 'videoinput',
    label,
    toJSON: () => ({ deviceId, label, kind: 'videoinput' }),
  } as MediaDeviceInfo;
}

function makeMockStream(options: {
  deviceId: string;
  label: string;
  torch?: boolean;
  zoom?: { min: number; max: number; step: number };
  focusMode?: string[];
  width?: number;
  height?: number;
}) {
  const stop = vi.fn();
  const applyConstraints = vi.fn().mockResolvedValue(undefined);
  const track = {
    kind: 'video',
    label: options.label,
    stop,
    applyConstraints,
    getCapabilities: () => ({
      ...(options.torch ? { torch: true } : {}),
      ...(options.zoom ? { zoom: options.zoom } : {}),
      ...(options.focusMode ? { focusMode: options.focusMode } : {}),
    }),
    getSettings: () => ({
      deviceId: options.deviceId,
      width: options.width ?? 1920,
      height: options.height ?? 1080,
      zoom: options.zoom?.min ?? 1,
    }),
  } as unknown as MediaStreamTrack;

  const stream = {
    id: `stream-${options.deviceId}`,
    active: true,
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;

  return { stream, track, stop, applyConstraints };
}

describe('Back Camera Detection & MobileScanner ID Integration', () => {
  const originalMediaDevices = navigator.mediaDevices;
  const originalIsSecureContext = window.isSecureContext;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const win = window as any;
  const originalBarcodeDetector = win.BarcodeDetector;

  beforeEach(() => {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        drawImage: vi.fn(),
        clearRect: vi.fn(),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(Math.max(4, w * h * 4)),
          width: w,
          height: h,
        }),
        putImageData: vi.fn(),
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext
    );
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: originalIsSecureContext,
    });
    if (originalBarcodeDetector === undefined) {
      delete win.BarcodeDetector;
    } else {
      win.BarcodeDetector = originalBarcodeDetector;
    }
    vi.restoreAllMocks();
  });

  it('prefers explicit rear camera and deprioritizes front and Windows Hello IR cameras', () => {
    const devices = [
      makeDevice('ir-cam', 'Windows Hello IR Camera'),
      makeDevice('front-cam', 'Microsoft Camera Front'),
      makeDevice('rear-cam', 'Microsoft Camera Rear'),
    ];

    const classified = classifyCameraDevices(devices);
    expect(classified.find((d) => d.deviceId === 'ir-cam')?.role).toBe('ir');
    expect(classified.find((d) => d.deviceId === 'front-cam')?.role).toBe('front');
    expect(classified.find((d) => d.deviceId === 'rear-cam')?.role).toBe('back');

    const backPick = selectPreferredCamera(devices, 'environment');
    expect(backPick?.deviceId).toBe('rear-cam');

    const frontPick = selectPreferredCamera(devices, 'user');
    expect(frontPick?.deviceId).toBe('front-cam');
  });

  it('infers unlabeled hardware camera as back camera on 2-camera Windows tablets when the other is front', () => {
    // Common on Panasonic Toughpad / Intel AVStream tablets where camera 0 says "Front" and camera 1 is generic
    const devices = [
      makeDevice('cam-0', 'Front Camera'),
      makeDevice('cam-1', 'Intel(R) AVStream Camera 2500'),
    ];

    const classified = classifyCameraDevices(devices);
    expect(classified[0].role).toBe('front');
    expect(classified[1].role).toBe('back');
    expect(classified[1].inferred).toBe(true);
    expect(selectPreferredCamera(devices, 'environment')?.deviceId).toBe('cam-1');
  });

  it('preserves Full HD 1920x1080 ideal resolution when selecting a specific deviceId', () => {
    const constraints = buildVideoConstraints({ deviceId: 'rear-123', highResolution: true });
    expect(constraints).toEqual({
      video: {
        deviceId: { exact: 'rear-123' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    });
  });

  it('auto-corrects from front camera to rear camera after initial permission grant on Windows tablets', async () => {
    let permissionGranted = false;
    const frontMock = makeMockStream({ deviceId: 'front-id', label: 'Camera Front' });
    const rearMock = makeMockStream({ deviceId: 'rear-id', label: 'Camera Rear' });

    const mockMediaDevices = {
      enumerateDevices: vi.fn(async () => {
        if (!permissionGranted) {
          // Pre-permission: browser hides device labels
          return [makeDevice('', ''), makeDevice('', '')];
        }
        return [
          makeDevice('front-id', 'Camera Front'),
          makeDevice('rear-id', 'Camera Rear'),
        ];
      }),
      getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
        const video = constraints.video as MediaTrackConstraints;
        // Simulate Windows driver rejecting exact: 'environment'
        if (
          typeof video === 'object' &&
          typeof video.facingMode === 'object' &&
          'exact' in video.facingMode
        ) {
          const err = new Error('Overconstrained');
          err.name = 'OverconstrainedError';
          throw err;
        }
        permissionGranted = true;
        // Simulate Windows ignoring ideal: 'environment' and opening front camera unless deviceId is exact
        if (
          typeof video === 'object' &&
          typeof video.deviceId === 'object' &&
          'exact' in video.deviceId &&
          video.deviceId.exact === 'rear-id'
        ) {
          return rearMock.stream;
        }
        return frontMock.stream;
      }),
    };

    const acquired = await acquireCameraStream({
      preferredFacing: 'environment',
      mediaDevices: mockMediaDevices,
    });

    // Must have stopped the mistaken front stream and locked onto rear-id!
    expect(frontMock.stop).toHaveBeenCalledTimes(1);
    expect(acquired.activeDeviceId).toBe('rear-id');
    expect(acquired.activeCamera?.role).toBe('back');
    expect(acquired.stream).toBe(rearMock.stream);
  });

  it('renders MobileScanner defaulting to Back Camera, supports device picker, zoom, and Snap ID scan', async () => {
    const frontMock = makeMockStream({ deviceId: 'front-1', label: 'Integrated Front Camera' });
    const rearMock = makeMockStream({
      deviceId: 'rear-1',
      label: '8MP Rear Camera',
      torch: true,
      zoom: { min: 1, max: 3, step: 0.5 },
      focusMode: ['continuous', 'single-shot'],
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn(async () => [
          makeDevice('front-1', 'Integrated Front Camera'),
          makeDevice('rear-1', '8MP Rear Camera'),
        ]),
        getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
          const video = constraints.video as MediaTrackConstraints;
          if (
            typeof video === 'object' &&
            typeof video.deviceId === 'object' &&
            'exact' in video.deviceId &&
            video.deviceId.exact === 'front-1'
          ) {
            return frontMock.stream;
          }
          return rearMock.stream;
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const syntheticCac = createSyntheticCac89String('SARAH', 'CONNOR', 'J', 'F');
    win.BarcodeDetector = class MockBarcodeDetector {
      static async getSupportedFormats() {
        return ['pdf417', 'code_39', 'qr_code'];
      }
      async detect() {
        return [{ rawValue: syntheticCac }];
      }
    };

    const onScanResult = vi.fn();
    render(
      <MobileScanner
        onScanResult={onScanResult}
        onOpenManualEntry={() => {}}
        feedbackOptions={{ soundEnabled: true, vibrationEnabled: true }}
        onToggleFeedback={() => {}}
      />
    );

    // Wait for initial camera enumeration to select rear-1 in the explicit dropdown
    const select = (await screen.findByLabelText(/Select camera device/i)) as HTMLSelectElement;
    await waitFor(() => {
      expect(select.value).toBe('rear-1');
    });

    // Click Start Back Camera
    const startBtn = screen.getAllByRole('button', { name: /Start Back Camera/i })[0];
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(screen.getByText(/Back Active/i)).toBeInTheDocument();
    });

    // Continuous autofocus should have been applied automatically to rear track
    expect(rearMock.applyConstraints).toHaveBeenCalledWith({
      advanced: [{ focusMode: 'continuous' }],
    });

    // Hardware zoom slider & torch button should be visible for capable rear camera
    const zoomSlider = screen.getByLabelText(/Camera zoom/i);
    fireEvent.change(zoomSlider, { target: { value: '2' } });
    expect(rearMock.applyConstraints).toHaveBeenCalledWith({
      advanced: [{ zoom: 2 }],
    });

    // Provide mock video dimensions so Snap ID decodes the frame in memory
    const videoEl = document.querySelector('video')!;
    Object.defineProperty(videoEl, 'videoWidth', { configurable: true, value: 1920 });
    Object.defineProperty(videoEl, 'videoHeight', { configurable: true, value: 1080 });
    Object.defineProperty(videoEl, 'readyState', { configurable: true, value: 4 });

    const snapBtn = screen.getByRole('button', { name: /Snap ID/i });
    fireEvent.click(snapBtn);

    await waitFor(() => {
      expect(onScanResult).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'success',
          displayName: 'CONNOR, SARAH J',
        }),
        expect.objectContaining({ fastAutoConfirm: false })
      );
    });
    expect(onScanResult.mock.calls[0][0].unit).toBeUndefined();
  });
});
