import React, { useState, useEffect, useCallback } from 'react';
import {
  TrainingSession,
  Attendee,
  BarcodeParseResult,
  ScanFeedbackOptions,
  SavedSessionState,
  StorageConfig,
} from './types';
import {
  getStorageConfig,
  loadSavedSessionOnStartup,
  saveSessionState,
  clearSavedSession,
} from './services/storageService';
import { triggerScanFeedback } from './services/feedbackService';
import { createSyntheticCac89String, parseBarcodePayload } from './services/barcodeParser';
import { NfcCardEvent, parseNfcCardEvent } from './services/nfcParser';
import {
  DEFAULT_HID_IDLE_FLUSH_MS,
  HidBurstTracker,
  isEditableElement,
} from './services/hidScanner';
import {
  computeDurationMinutes,
  evaluateLateStatus,
  formatDurationMinutes,
  sanitizeGateLabel,
} from './services/attendanceMetrics';
import { generateSafeExportFilename } from './services/csvExport';
import { buildAttendanceExcelXml } from './services/rosterService';
import {
  isValidGoogleSheetsWebhookUrl,
  pushSingleAttendeeToGoogleSheet,
} from './services/googleSheetsSyncService';
import { WelcomeScreen } from './components/WelcomeScreen';
import { SessionSetup } from './components/SessionSetup';
import { MobileScanner } from './components/MobileScanner';
import { HardwareScanner } from './components/HardwareScanner';
import { NfcScanner } from './components/NfcScanner';
import { PhoneCompanionPanel } from './components/PhoneCompanionPanel';
import {
  KioskFlashEvent,
  KioskLockOverlay,
  KioskPinSetupModal,
} from './components/KioskLockOverlay';
import { ScanConfirmationModal } from './components/ScanConfirmationModal';
import jmasLogo from './assets/jmas-spartan-logo.png';
import { ManualEntryModal } from './components/ManualEntryModal';
import { AttendanceList } from './components/AttendanceList';
import { ExportView } from './components/ExportView';
import { PrivacySettingsModal } from './components/PrivacySettingsModal';
import { DesktopAppModal } from './components/DesktopAppModal';
import { DesktopAppInfo, DesktopCommand } from './types/desktop';
import {
  Moon,
  Sun,
  Users,
  Camera,
  Usb,
  Nfc,
  FileDown,
  Settings,
  Sparkles,
  CheckCircle,
  Monitor,
  Smartphone,
  ShieldCheck,
  Maximize2,
  CloudUpload,
  Lock,
  LogOut,
  Clock,
} from 'lucide-react';

type ActiveView = 'welcome' | 'setup' | 'scanner' | 'export' | 'phone-remote';

export const App: React.FC = () => {
  // Theme state
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  // Current session & attendees
  const [session, setSession] = useState<TrainingSession | null>(null);
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  const [savedSessionState, setSavedSessionState] = useState<SavedSessionState | null>(null);
  const [storageConfig, setStorageConfigState] = useState<StorageConfig>(getStorageConfig);

  // Active view navigation
  const isDesktopApp = Boolean(typeof window !== 'undefined' && window.desktopBridge?.isDesktop);
  const [activeView, setActiveView] = useState<ActiveView>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('remote') === '1') {
        return 'phone-remote';
      }
    }
    return 'welcome';
  });
  const [subTab, setSubTab] = useState<'scanner' | 'roster'>('scanner');
  const [scannerMode, setScannerMode] = useState<'nfc' | 'phone' | 'hardware' | 'camera'>(() =>
    typeof window !== 'undefined' && window.desktopBridge?.isDesktop ? 'nfc' : 'camera'
  );
  const [autoConfirmPhoneScans, setAutoConfirmPhoneScans] = useState<boolean>(true);
  const [lastScannedNameBox, setLastScannedNameBox] = useState<string>('');

  // Modals & Popups
  const [pendingScanResult, setPendingScanResult] = useState<BarcodeParseResult | null>(null);
  const [pendingGateLabel, setPendingGateLabel] = useState<string | undefined>(undefined);
  const [showManualModal, setShowManualModal] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [showDesktopModal, setShowDesktopModal] = useState(false);
  const [showKioskPinSetup, setShowKioskPinSetup] = useState(false);
  const [kioskPin, setKioskPin] = useState<string | null>(null);
  const [kioskFlash, setKioskFlash] = useState<KioskFlashEvent | null>(null);

  // Windows Desktop & PWA Install State
  const [desktopInfo, setDesktopInfo] = useState<DesktopAppInfo | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [pwaInstallPrompt, setPwaInstallPrompt] = useState<any | null>(null);

  // Feedback options
  const [feedbackOptions, setFeedbackOptions] = useState<ScanFeedbackOptions>({
    soundEnabled: true,
    vibrationEnabled: true,
  });

  // Undo stack
  const [lastAddedAttendeeId, setLastAddedAttendeeId] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  // Synchronize dark mode class to <html>
  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [darkMode]);

  // On startup: check expired sessions and load saved session if opted in
  useEffect(() => {
    const saved = loadSavedSessionOnStartup();
    if (saved) {
      setSavedSessionState(saved);
    }
  }, []);

  // Save session state to localStorage if opted in
  useEffect(() => {
    if (session && storageConfig.persistenceEnabled) {
      saveSessionState(session, attendees);
    }
  }, [session, attendees, storageConfig.persistenceEnabled]);

  // Live background auto-save to local Office Google Drive folder (when enabled on Windows)
  useEffect(() => {
    if (!session?.autoSaveGoogleDrive || attendees.length === 0) return;
    const bridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
    if (!bridge?.autoSaveRosterSilent) return;
    const xlsName = generateSafeExportFilename(session, 'xls');
    const xml = buildAttendanceExcelXml(session, attendees);
    bridge.autoSaveRosterSilent(xlsName, xml).catch(() => {});
  }, [session, attendees]);

  // Sync memory-only unsaved attendee guard with Windows Electron close handler
  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
    if (!bridge?.setUnsavedAttendeeGuard) return;
    const unsavedCount =
      session && !storageConfig.persistenceEnabled ? attendees.length : 0;
    bridge.setUnsavedAttendeeGuard(unsavedCount).catch(() => {});
  }, [session, attendees.length, storageConfig.persistenceEnabled]);

  // Load Windows Desktop app info, subscribe to Menu/Tray/JumpList commands & PWA install prompt
  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setPwaInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    let unsubCommand = () => {};
    let unsubShortcut = () => {};

    if (bridge) {
      bridge.getDesktopAppInfo?.().then(setDesktopInfo).catch(() => {});

      if (bridge.onShortcutInfoUpdated) {
        unsubShortcut = bridge.onShortcutInfoUpdated((info) => {
          setDesktopInfo(info);
        });
      }

      if (bridge.onDesktopCommand) {
        unsubCommand = bridge.onDesktopCommand((cmd: DesktopCommand) => {
          switch (cmd) {
            case 'new-session':
              setActiveView('setup');
              break;
            case 'open-export':
              setActiveView((prev) => (session ? 'export' : prev));
              break;
            case 'scanner-camera':
              setScannerMode('camera');
              setSubTab('scanner');
              if (!session) setActiveView('setup');
              else setActiveView('scanner');
              break;
            case 'scanner-hardware':
              setScannerMode('hardware');
              setSubTab('scanner');
              if (!session) setActiveView('setup');
              else setActiveView('scanner');
              break;
            case 'scanner-nfc':
              setScannerMode('nfc');
              setSubTab('scanner');
              if (!session) setActiveView('setup');
              else setActiveView('scanner');
              break;
            case 'scanner-phone':
              setScannerMode('phone');
              setSubTab('scanner');
              if (!session) setActiveView('setup');
              else setActiveView('scanner');
              break;
            case 'manual-entry':
              if (session) setShowManualModal(true);
              else setActiveView('setup');
              break;
            case 'open-desktop-settings':
              setShowDesktopModal(true);
              break;
            case 'open-privacy-settings':
              setShowPrivacyModal(true);
              break;
          }
        });
      }
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      unsubCommand();
      unsubShortcut();
    };
  }, [session]);

  const handleQuickCreateShortcuts = async () => {
    const bridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
    if (!bridge?.createAllShortcuts) return;
    const res = await bridge.createAllShortcuts();
    if (res.appInfo) setDesktopInfo(res.appInfo);
    if (res.ok) {
      showTemporaryBanner('Added Check-in shortcuts to Windows Desktop & Start Menu.');
    }
  };

  const handleTriggerPwaInstall = async () => {
    if (!pwaInstallPrompt) return;
    await pwaInstallPrompt.prompt();
    const choice = await pwaInstallPrompt.userChoice;
    if (choice?.outcome === 'accepted') {
      setPwaInstallPrompt(null);
      showTemporaryBanner('Check-in app installed.');
    }
  };

  const showTemporaryBanner = (msg: string) => {
    setBannerNotice(msg);
    setTimeout(() => {
      setBannerNotice((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  // Handle Session Creation
  const handleSessionCreated = (newSession: TrainingSession) => {
    setSession(newSession);
    setAttendees([]);
    setLastAddedAttendeeId(null);
    setActiveView('scanner');
    setSubTab('scanner');
  };

  // Instant 1-Click Quick Start (no setup typing needed)
  const handleQuickStartSession = () => {
    const today = new Date().toISOString().split('T')[0];
    const quickSession: TrainingSession = {
      id: crypto.randomUUID(),
      title: `Attendance Check-In (${today})`,
      date: today,
      createdAt: new Date().toISOString(),
      exportFields: {
        includeUnit: false,
      },
    };
    handleSessionCreated(quickSession);
  };

  // Resume Session from local storage
  const handleResumeSession = (saved: SavedSessionState) => {
    setSession(saved.session);
    setAttendees(saved.attendees);
    setLastAddedAttendeeId(null);
    setActiveView('scanner');
    setSubTab('roster');
    showTemporaryBanner(`Resumed session: ${saved.session.title}`);
  };

  // Launch Synthetic Demo
  const handleTrySyntheticDemo = () => {
    const demoSession: TrainingSession = {
      id: crypto.randomUUID(),
      title: 'Synthetic Demo Event (Cyber Security 101)',
      date: new Date().toISOString().split('T')[0],
      startTime: '09:00',
      instructor: 'Dr. Synthetic Instructor',
      location: 'Virtual Classroom A',
      createdAt: new Date().toISOString(),
      exportFields: {
        includeUnit: true,
      },
    };

    const demoAttendees: Attendee[] = [
      {
        id: crypto.randomUUID(),
        sessionId: demoSession.id,
        displayName: 'WASHINGTON, GEORGE A',
        timestamp: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
        entryMethod: 'synthetic_demo',
      },
      {
        id: crypto.randomUUID(),
        sessionId: demoSession.id,
        displayName: 'ADAMS, JOHN Q',
        timestamp: new Date(Date.now() - 8 * 60 * 1000).toISOString(),
        entryMethod: 'synthetic_demo',
      },
    ];

    setSession(demoSession);
    setAttendees(demoAttendees);
    setLastAddedAttendeeId(demoAttendees[1].id);
    setActiveView('scanner');
    setSubTab('roster');
    showTemporaryBanner('Loaded Synthetic Demo session with 2 sample attendees.');
  };

  const triggerKioskFlash = useCallback(
    (displayName: string, action: 'checkin' | 'checkout', detail?: string) => {
      const ts = Date.now();
      setKioskFlash({ displayName, action, detail, timestamp: ts });
      setTimeout(() => {
        setKioskFlash((prev) => (prev?.timestamp === ts ? null : prev));
      }, 3500);
    },
    []
  );

  const handleUpdateSession = useCallback((patch: Partial<TrainingSession>) => {
    setSession((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, ...patch };
      if ('lateCutoffTime' in patch) {
        setAttendees((list) =>
          list.map((a) => ({
            ...a,
            attendanceStatus: evaluateLateStatus(a.timestamp, updated.lateCutoffTime),
          }))
        );
      }
      return updated;
    });
  }, []);

  // Record Check-Out & Duration for an existing attendee
  const handleCheckOutAttendee = useCallback(
    (attendeeId: string) => {
      if (!session) return;
      const target = attendees.find((a) => a.id === attendeeId);
      if (!target) return;

      const checkOutIso = new Date().toISOString();
      const durationMinutes = computeDurationMinutes(target.timestamp, checkOutIso);
      const updatedAttendee: Attendee = {
        ...target,
        checkOutTimestamp: checkOutIso,
        durationMinutes,
      };

      setAttendees((prev) =>
        prev.map((a) => (a.id === attendeeId ? updatedAttendee : a))
      );
      const durText = formatDurationMinutes(durationMinutes);
      setLastScannedNameBox(`${target.displayName} (Signed Out • ${durText})`);
      triggerScanFeedback('success', feedbackOptions);
      showTemporaryBanner(`Signed out: ${target.displayName} (${durText})`);
      triggerKioskFlash(target.displayName, 'checkout', `Duration: ${durText}`);

      if (isValidGoogleSheetsWebhookUrl(session.googleSheetsWebhookUrl)) {
        void pushSingleAttendeeToGoogleSheet(
          session.googleSheetsWebhookUrl!,
          session,
          updatedAttendee
        );
      }
    },
    [session, attendees, feedbackOptions, triggerKioskFlash]
  );

  // Add Attendee Record
  const handleAddAttendee = useCallback(
    (
      displayName: string,
      unit?: string,
      method: Attendee['entryMethod'] = 'scan',
      gateLabel?: string
    ) => {
      if (!session) return;

      const nowIso = new Date().toISOString();
      const timingStatus = evaluateLateStatus(nowIso, session.lateCutoffTime);
      const cleanGate = sanitizeGateLabel(gateLabel);

      const newAttendee: Attendee = {
        id: crypto.randomUUID(),
        sessionId: session.id,
        displayName,
        timestamp: nowIso,
        attendanceStatus: timingStatus,
        gateLabel: cleanGate,
        entryMethod: method,
        unit: session.exportFields.includeUnit ? unit : undefined,
      };

      const listLabel = [
        cleanGate,
        method === 'nfc' ? 'Scanned with NFC' : null,
      ]
        .filter(Boolean)
        .join(' • ');

      setAttendees((prev) => [newAttendee, ...prev]);
      setLastAddedAttendeeId(newAttendee.id);
      setLastScannedNameBox(listLabel ? `${displayName} (${listLabel})` : displayName);
      triggerScanFeedback('success', feedbackOptions);
      showTemporaryBanner(
        `Checked in: ${displayName}${method === 'nfc' ? ' • Scanned with NFC' : ''}${timingStatus === 'late' ? ' [LATE]' : ''}`
      );
      triggerKioskFlash(
        displayName,
        'checkin',
        [
          new Date(nowIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          timingStatus === 'late' ? 'Tagged Late' : timingStatus === 'on_time' ? 'On Time' : null,
          method === 'nfc' ? 'Scanned with NFC' : null,
          cleanGate,
        ]
          .filter(Boolean)
          .join(' • ')
      );

      if (isValidGoogleSheetsWebhookUrl(session.googleSheetsWebhookUrl)) {
        void pushSingleAttendeeToGoogleSheet(
          session.googleSheetsWebhookUrl!,
          session,
          newAttendee
        );
      }
    },
    [session, feedbackOptions, triggerKioskFlash]
  );

  // Barcode scanned event from camera, CAC reader, phone->.exe, USB/BT HID scanner, or external .exe bridge
  const handleBarcodeScanned = useCallback(
    (
      result: BarcodeParseResult,
      options?: { fastAutoConfirm?: boolean; gateLabel?: string; viaNfc?: boolean }
    ) => {
      const normalizedResult: BarcodeParseResult =
        options?.viaNfc && result.status === 'success'
          ? { ...result, sourceType: 'nfc' }
          : result;

      if (normalizedResult.status === 'success') {
        if (normalizedResult.displayName) {
          setLastScannedNameBox(
            normalizedResult.sourceType === 'nfc'
              ? `${normalizedResult.displayName} (Scanned with NFC)`
              : normalizedResult.displayName
          );
        }
        // Check for same-name existing check-in
        const duplicate = attendees.find(
          (a) =>
            a.displayName.toLowerCase() === (normalizedResult.displayName || '').toLowerCase()
        );

        if (duplicate) {
          // Feature #1: Automatic Check-Out & Duration when Sign-Out Mode is enabled!
          if (session?.enableCheckOutMode && !duplicate.checkOutTimestamp) {
            handleCheckOutAttendee(duplicate.id);
            return;
          }

          if (kioskPin) {
            triggerScanFeedback('warning', feedbackOptions);
            triggerKioskFlash(
              duplicate.displayName,
              duplicate.checkOutTimestamp ? 'checkout' : 'checkin',
              duplicate.checkOutTimestamp ? 'Already signed out' : 'Already checked in'
            );
            return;
          }

          triggerScanFeedback('warning', feedbackOptions);
          setPendingGateLabel(options?.gateLabel);
          setPendingScanResult(normalizedResult);
          return;
        }

        if ((options?.fastAutoConfirm || Boolean(kioskPin)) && normalizedResult.displayName) {
          // Strict Name-Only check-in from CAC/Phone/NFC/Scanner/Kiosk
          const method: Attendee['entryMethod'] = normalizedResult.isSynthetic
            ? 'synthetic_demo'
            : normalizedResult.sourceType === 'nfc'
              ? 'nfc'
              : 'scan';
          handleAddAttendee(
            normalizedResult.displayName,
            undefined,
            method,
            options?.gateLabel
          );
          return;
        }

        setPendingGateLabel(options?.gateLabel);
        setPendingScanResult(normalizedResult);
      } else {
        if (kioskPin) {
          triggerScanFeedback('warning', feedbackOptions);
          return;
        }
        // Format not supported or malformed
        triggerScanFeedback('warning', feedbackOptions);
        setPendingScanResult(normalizedResult);
      }
    },
    [
      attendees,
      session?.enableCheckOutMode,
      kioskPin,
      feedbackOptions,
      handleAddAttendee,
      handleCheckOutAttendee,
      triggerKioskFlash,
    ]
  );

  // Global Phone -> .exe Name-Only Scan Receiver + Background CAC Smart Card & HID Listener
  useEffect(() => {
    if (!session) return;
    const bridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
    const isModalPaused = Boolean(
      pendingScanResult ||
        showManualModal ||
        showPrivacyModal ||
        showDesktopModal ||
        showKioskPinSetup
    );

    const unsubPhone = bridge?.onPhoneScan
      ? bridge.onPhoneScan((ev) => {
          if (!ev?.displayName) return;
          handleBarcodeScanned(
            {
              status: 'success',
              displayName: ev.displayName,
              sourceType: ev.viaNfc ? 'nfc' : 'barcode',
              rawSymbology: ev.viaNfc
                ? 'Phone NFC -> .exe (Scanned with NFC)'
                : 'Phone -> .exe (Name Only)',
            },
            {
              fastAutoConfirm: (autoConfirmPhoneScans || Boolean(kioskPin)) && !isModalPaused,
              gateLabel: ev.gateLabel,
              viaNfc: ev.viaNfc,
            }
          );
        })
      : () => {};

    // Handle CAC Smart Card / NFC taps globally when NfcScanner tab is not mounted OR when Kiosk Lock is active
    const nfcTabActive =
      !kioskPin && activeView === 'scanner' && subTab === 'scanner' && scannerMode === 'nfc';
    const phoneTabActive =
      !kioskPin &&
      (activeView === 'phone-remote' ||
        (activeView === 'scanner' && subTab === 'scanner' && scannerMode === 'phone'));
    const unsubGlobalNfc =
      bridge?.onNfcCard && !nfcTabActive
        ? bridge.onNfcCard((cardEv) => {
            if (isModalPaused) return;
            const parsed = parseNfcCardEvent(cardEv);
            handleBarcodeScanned(parsed, { fastAutoConfirm: Boolean(kioskPin) });
          })
        : () => {};

    // Handle Native Android Hardware NFC taps globally when on Camera or Roster views in the APK
    let cleanupAndroidGlobalNfc = () => {};
    if (!isDesktopApp && !nfcTabActive && !phoneTabActive) {
      const onAndroidCard = (ev: Event) => {
        if (isModalPaused) return;
        const custom = ev as CustomEvent<NfcCardEvent>;
        if (!custom.detail) return;
        const parsed = parseNfcCardEvent({
          ...custom.detail,
          readerName: custom.detail.readerName || 'Android NFC',
          receivedAt: new Date().toISOString(),
        });
        handleBarcodeScanned(
          parsed.status === 'success' ? { ...parsed, sourceType: 'nfc' } : parsed,
          { fastAutoConfirm: Boolean(kioskPin) }
        );
      };
      window.addEventListener('androidNfcCard', onAndroidCard);
      cleanupAndroidGlobalNfc = () => window.removeEventListener('androidNfcCard', onAndroidCard);
    }

    // Handle USB/Bluetooth HID keyboard-wedge scans globally when HardwareScanner tab is not mounted OR when Kiosk Lock is active
    const hardwareTabActive =
      !kioskPin && activeView === 'scanner' && subTab === 'scanner' && scannerMode === 'hardware';
    let cleanupHid = () => {};
    if (!hardwareTabActive && !isModalPaused) {
      let idleTimer: number | null = null;
      const tracker = new HidBurstTracker({
        onPayload: (payload) => {
          const parsed = parseBarcodePayload(payload);
          handleBarcodeScanned(parsed, { fastAutoConfirm: Boolean(kioskPin) });
        },
      });
      const onKeyDown = (e: KeyboardEvent) => {
        if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
          tracker.reset();
          return;
        }
        const consumed = tracker.handleKey(e.key, Date.now(), {
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
        });
        if (consumed) {
          e.preventDefault();
          if (idleTimer !== null) window.clearTimeout(idleTimer);
          return;
        }
        if (idleTimer !== null) window.clearTimeout(idleTimer);
        if (tracker.getPendingLength() > 0) {
          idleTimer = window.setTimeout(() => {
            tracker.flushIfComplete();
          }, DEFAULT_HID_IDLE_FLUSH_MS);
        }
      };
      window.addEventListener('keydown', onKeyDown);
      cleanupHid = () => {
        window.removeEventListener('keydown', onKeyDown);
        if (idleTimer !== null) window.clearTimeout(idleTimer);
        tracker.reset();
      };
    }

    return () => {
      unsubPhone();
      unsubGlobalNfc();
      cleanupAndroidGlobalNfc();
      cleanupHid();
    };
  }, [
    session,
    activeView,
    subTab,
    scannerMode,
    autoConfirmPhoneScans,
    kioskPin,
    pendingScanResult,
    showManualModal,
    showPrivacyModal,
    showDesktopModal,
    showKioskPinSetup,
    handleBarcodeScanned,
  ]);

  // Confirm pending scan
  const handleConfirmScanResult = (displayName: string, unit?: string) => {
    const resolvedMethod: Attendee['entryMethod'] = pendingScanResult?.isSynthetic
      ? 'synthetic_demo'
      : pendingScanResult?.sourceType === 'nfc'
        ? 'nfc'
        : 'scan';
    handleAddAttendee(displayName, unit, resolvedMethod, pendingGateLabel);
    setPendingGateLabel(undefined);
    setPendingScanResult(null);
  };

  // Manual Check-In
  const handleManualAdd = (displayName: string, unit?: string) => {
    handleAddAttendee(displayName, unit, 'manual');
  };

  // Update existing attendee
  const handleUpdateAttendee = (id: string, newDisplayName: string, newUnit?: string) => {
    setAttendees((prev) =>
      prev.map((a) => (a.id === id ? { ...a, displayName: newDisplayName, unit: newUnit } : a))
    );
    showTemporaryBanner('Attendee record updated.');
  };

  // Delete attendee
  const handleDeleteAttendee = (id: string) => {
    setAttendees((prev) => prev.filter((a) => a.id !== id));
    showTemporaryBanner('Attendee removed from roster.');
  };

  // Undo last check in
  const handleUndoLastCheckIn = () => {
    if (!lastAddedAttendeeId) return;
    const removed = attendees.find((a) => a.id === lastAddedAttendeeId);
    setAttendees((prev) => prev.filter((a) => a.id !== lastAddedAttendeeId));
    setLastAddedAttendeeId(null);
    if (removed) {
      showTemporaryBanner(`Undid check-in for ${removed.displayName}`);
    }
  };

  // End Session & Clear
  const handleEndAndClearSession = () => {
    clearSavedSession();
    setSession(null);
    setAttendees([]);
    setSavedSessionState(null);
    setActiveView('welcome');
    showTemporaryBanner('Session ended and local data erased.');
  };

  // Helper: Simulate scanning a sample synthetic card (Quick Demo button)
  const handleSimulateQuickScan = () => {
    const demoCards = [
      { first: 'SARAH', last: 'CONNOR', mi: 'T', branch: 'F' },
      { first: 'ALEX', last: 'MERCER', mi: 'J', branch: 'A' },
      { first: 'RILEY', last: 'MILLER', mi: 'D', branch: 'N' },
    ];
    const pick = demoCards[Math.floor(Math.random() * demoCards.length)];
    const synthetic89 = createSyntheticCac89String(pick.first, pick.last, pick.mi, pick.branch);
    const parsed = parseBarcodePayload(synthetic89);
    handleBarcodeScanned({
      ...parsed,
      isSynthetic: true,
      rawSymbology: 'SYNTHETIC_FIXED_89',
      uncertaintyWarning: 'Simulated Synthetic CAC Front Barcode (Demo Only)',
    });
  };

  // Calculate duplicate match for pending scan
  const duplicateMatch = pendingScanResult?.displayName
    ? attendees.find(
        (a) => a.displayName.toLowerCase() === pendingScanResult.displayName!.toLowerCase()
      )
    : undefined;

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col font-sans transition-colors">
      {/* Top Header — Expands smoothly across full Windows laptop screens, with clean title only */}
      <header className="sticky top-0 z-30 bg-card/90 backdrop-blur-md border-b border-border px-4 sm:px-6 lg:px-8 safe-header shadow-xs">
        <div className="max-w-md md:max-w-2xl lg:max-w-full mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={jmasLogo}
              alt="JMAS Spartan Check-in"
              className="w-10 h-10 rounded-full select-none flex-shrink-0 shadow-xs"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-bold text-base tracking-tight truncate">Check-in</span>
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 flex-shrink-0">
                  JMAS
                </span>
                {isDesktopApp && (
                  <button
                    type="button"
                    onClick={() => setShowDesktopModal(true)}
                    title="Windows App & Shortcut Settings"
                    className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 flex-shrink-0 hover:bg-primary/20 transition-colors cursor-pointer"
                  >
                    Windows App
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {session && activeView === 'scanner' && (
              <button
                type="button"
                onClick={() => setShowKioskPinSetup(true)}
                title="Lock into Self-Service Attendee Kiosk Mode (PIN Protected)"
                aria-label="Enable Kiosk Lock Mode"
                className="btn btn-outline text-xs py-1.5 px-2.5 flex items-center gap-1 mr-1"
              >
                <Lock className="w-3.5 h-3.5 text-primary" />
                <span>Kiosk Lock</span>
              </button>
            )}
            {isDesktopApp && (
              <button
                type="button"
                onClick={() => {
                  window.desktopBridge?.toggleMaximize?.().then(setDesktopInfo).catch(() => {});
                }}
                title="Maximize / Fill Laptop Screen"
                aria-label="Toggle maximize window"
                className="btn btn-ghost p-2 text-muted-foreground hover:text-foreground"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            )}
            {(isDesktopApp || pwaInstallPrompt) && (
              <button
                type="button"
                onClick={() => setShowDesktopModal(true)}
                title="Windows App & Shortcuts"
                aria-label="Open Windows app and shortcut settings"
                className="btn btn-ghost p-2 text-muted-foreground hover:text-foreground"
              >
                <Monitor className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowPrivacyModal(true)}
              title="Privacy & Local Storage Settings"
              aria-label="Open privacy settings"
              className="btn btn-ghost p-2 text-muted-foreground hover:text-foreground"
            >
              <Settings className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setDarkMode(!darkMode)}
              title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-label="Toggle dark mode"
              className="btn btn-ghost p-2 text-muted-foreground hover:text-foreground"
            >
              {darkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Temporary Floating Notice Toast */}
      {bannerNotice && (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-40 max-w-sm w-[90%] bg-foreground text-background text-xs py-2 px-3.5 rounded-full shadow-lg flex items-center gap-2 animate-fade-in pointer-events-none">
          <CheckCircle className="w-3.5 h-3.5 flex-shrink-0 text-emerald-400" />
          <span className="truncate">{bannerNotice}</span>
        </div>
      )}

      {/* Main Content Area — Full-width 2-column command center on Windows laptops, compact single column on phones */}
      <main
        className={`flex-1 w-full mx-auto px-4 sm:px-6 py-5 lg:px-8 pb-28 lg:pb-8 ${
          activeView === 'scanner' || activeView === 'export'
            ? 'max-w-md md:max-w-2xl lg:max-w-full'
            : 'max-w-md md:max-w-2xl lg:max-w-4xl'
        }`}
      >
        {activeView === 'welcome' && (
          <WelcomeScreen
            onCreateSession={() => setActiveView('setup')}
            onQuickStartSession={handleQuickStartSession}
            onResumeSession={handleResumeSession}
            onTrySyntheticDemo={handleTrySyntheticDemo}
            savedSession={savedSessionState}
            onOpenPrivacySettings={() => setShowPrivacyModal(true)}
            desktopInfo={desktopInfo}
            onQuickCreateShortcuts={handleQuickCreateShortcuts}
            onOpenDesktopSettings={() => setShowDesktopModal(true)}
            canInstallPwa={Boolean(pwaInstallPrompt)}
            onInstallPwa={handleTriggerPwaInstall}
            onOpenPhoneToExeMode={() => setActiveView('phone-remote')}
          />
        )}

        {activeView === 'phone-remote' && (
          <PhoneCompanionPanel
            feedbackOptions={feedbackOptions}
            onToggleFeedback={(type) =>
              setFeedbackOptions((prev) => ({
                ...prev,
                [type === 'sound' ? 'soundEnabled' : 'vibrationEnabled']:
                  !prev[type === 'sound' ? 'soundEnabled' : 'vibrationEnabled'],
              }))
            }
            onBack={() => setActiveView('welcome')}
          />
        )}

        {activeView === 'setup' && (
          <SessionSetup
            onSessionCreated={handleSessionCreated}
            onCancel={() => setActiveView('welcome')}
          />
        )}

        {activeView === 'scanner' && session && (
          <div className="space-y-5">
            {/* Live Session Controls Toolbar: Sign-Out Duration Mode + Late Arrival Cutoff + Kiosk Lock */}
            <div className="p-3.5 rounded-xl border border-border bg-card flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() =>
                    handleUpdateSession({ enableCheckOutMode: !session.enableCheckOutMode })
                  }
                  aria-pressed={Boolean(session.enableCheckOutMode)}
                  className={`py-2 px-3 rounded-lg font-semibold flex items-center gap-1.5 border transition-colors cursor-pointer ${
                    session.enableCheckOutMode
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                      : 'bg-muted border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>
                    {session.enableCheckOutMode
                      ? 'Sign-Out ON (2nd Scan)'
                      : 'Sign-Out Mode: OFF'}
                  </span>
                </button>

                <div className="flex items-center gap-2 bg-muted/50 border border-border rounded-lg px-3 py-1.5">
                  <Clock className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                  <label htmlFor="live-late-cutoff" className="text-[11px] font-medium text-muted-foreground">
                    Late Cutoff:
                  </label>
                  <input
                    id="live-late-cutoff"
                    type="time"
                    value={session.lateCutoffTime || ''}
                    onChange={(e) =>
                      handleUpdateSession({
                        lateCutoffTime: e.target.value ? e.target.value : undefined,
                      })
                    }
                    className="bg-transparent text-foreground font-mono text-xs border-0 p-0"
                    style={{ minHeight: '24px', outline: 'none' }}
                  />
                  {session.lateCutoffTime && (
                    <button
                      type="button"
                      onClick={() => handleUpdateSession({ lateCutoffTime: undefined })}
                      title="Clear late cutoff"
                      className="text-muted-foreground hover:text-foreground text-[11px] px-1"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {session.googleSheetsWebhookUrl && (
                <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                  <CloudUpload className="w-3.5 h-3.5" />
                  <span>Live Google Sheet Sync Active</span>
                </span>
              )}
            </div>

            {/* Mobile-only Sub-tabs (hidden on widescreen Windows laptops where Scanner & Roster display side-by-side) */}
            <div className="grid grid-cols-2 p-1.5 gap-1.5 rounded-xl bg-muted border border-border lg:hidden">
              <button
                type="button"
                onClick={() => setSubTab('scanner')}
                className={`py-2.5 text-xs font-semibold rounded-lg flex items-center justify-center gap-2 transition-all ${
                  subTab === 'scanner'
                    ? 'bg-card text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Camera className="w-4 h-4" />
                <span>Scanner</span>
              </button>
              <button
                type="button"
                onClick={() => setSubTab('roster')}
                className={`py-2.5 text-xs font-semibold rounded-lg flex items-center justify-center gap-2 transition-all ${
                  subTab === 'roster'
                    ? 'bg-card text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Users className="w-4 h-4" />
                <span>Roster ({attendees.length})</span>
              </button>
            </div>

            {/* Widescreen Laptop 2-Column Split Grid (Left: Live Scan Box + Scanners | Right: Live Roster + Google Drive Export) */}
            <div className="lg:grid lg:grid-cols-12 lg:gap-6 items-start">
              {/* LEFT COLUMN: Live Scan Box + Scanner Input Modes */}
              <div
                className={`lg:col-span-7 space-y-5 ${
                  subTab === 'scanner' ? 'block' : 'hidden lg:block'
                }`}
              >
                {/* Live CAC Name-Only Scan Box */}
                <div className="p-4 rounded-xl border border-primary/30 bg-primary/5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                      <span className="text-[10px] font-bold uppercase tracking-wider text-primary">
                        CAC Name-Only Scan Box
                      </span>
                    </div>
                    <div
                      className="font-mono font-bold text-sm text-foreground truncate mt-1"
                      data-testid="name-only-scan-box"
                    >
                      {lastScannedNameBox || 'Ready — Scan CAC via Camera, NFC, Phone, or USB'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleSimulateQuickScan}
                    title="Test Name-Only CAC check-in with synthetic card"
                    className="btn btn-outline text-xs py-1.5 px-3 font-medium flex-shrink-0 flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-primary" />
                    <span>Test Scan</span>
                  </button>
                </div>

                {/* Spacious Scanner Input Source Selector: 3 roomy tabs on mobile/APK, 4 tabs on Windows Desktop */}
                <div
                  className={`grid ${isDesktopApp ? 'grid-cols-4' : 'grid-cols-3'} p-1.5 rounded-xl bg-muted/60 border border-border gap-1.5`}
                  role="tablist"
                  aria-label="Scanner input mode"
                >
                  {!isDesktopApp && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={scannerMode === 'camera'}
                      onClick={() => setScannerMode('camera')}
                      title="Scan CAC & State IDs with Camera"
                      className={`py-2.5 px-2 text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        scannerMode === 'camera'
                          ? 'bg-card text-foreground shadow-xs font-semibold'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <Camera className="w-4 h-4 flex-shrink-0" />
                      <span className="truncate">Camera</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scannerMode === 'nfc'}
                    onClick={() => setScannerMode('nfc')}
                    className={`py-2.5 px-2 text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      scannerMode === 'nfc'
                        ? 'bg-card text-foreground shadow-xs font-semibold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Nfc className="w-4 h-4 flex-shrink-0" />
                    <span className="truncate">{isDesktopApp ? 'Smart Card' : 'NFC Tap'}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scannerMode === 'phone'}
                    onClick={() => setScannerMode('phone')}
                    className={`py-2.5 px-2 text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      scannerMode === 'phone'
                        ? 'bg-card text-foreground shadow-xs font-semibold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Smartphone className="w-4 h-4 flex-shrink-0" />
                    <span className="truncate">{isDesktopApp ? 'Phone→.exe' : 'To PC (.exe)'}</span>
                  </button>
                  {isDesktopApp && (
                    <>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={scannerMode === 'hardware'}
                        onClick={() => setScannerMode('hardware')}
                        className={`py-2.5 px-2 text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          scannerMode === 'hardware'
                            ? 'bg-card text-foreground shadow-xs font-semibold'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        <Usb className="w-4 h-4 flex-shrink-0" />
                        <span className="truncate">USB / Box</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={scannerMode === 'camera'}
                        onClick={() => setScannerMode('camera')}
                        title="Scan CAC & State IDs with Camera"
                        className={`py-2.5 px-2 text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          scannerMode === 'camera'
                            ? 'bg-card text-foreground shadow-xs font-semibold'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        <Camera className="w-4 h-4 flex-shrink-0" />
                        <span className="truncate">Camera</span>
                      </button>
                    </>
                  )}
                </div>

                {scannerMode === 'nfc' ? (
                  <NfcScanner
                    onScanResult={handleBarcodeScanned}
                    onOpenManualEntry={() => setShowManualModal(true)}
                    feedbackOptions={feedbackOptions}
                    onToggleFeedback={(type) =>
                      setFeedbackOptions((prev) => ({
                        ...prev,
                        [type === 'sound' ? 'soundEnabled' : 'vibrationEnabled']:
                          !prev[type === 'sound' ? 'soundEnabled' : 'vibrationEnabled'],
                      }))
                    }
                    isPaused={Boolean(
                      kioskPin ||
                        pendingScanResult ||
                        showManualModal ||
                        showPrivacyModal ||
                        showDesktopModal ||
                        showKioskPinSetup
                    )}
                  />
                ) : scannerMode === 'phone' ? (
                  <PhoneCompanionPanel
                    feedbackOptions={feedbackOptions}
                    onToggleFeedback={(type) =>
                      setFeedbackOptions((prev) => ({
                        ...prev,
                        [type === 'sound' ? 'soundEnabled' : 'vibrationEnabled']:
                          !prev[type === 'sound' ? 'soundEnabled' : 'vibrationEnabled'],
                      }))
                    }
                    onOpenManualEntry={() => setShowManualModal(true)}
                    autoConfirmDesktopPhoneScans={autoConfirmPhoneScans}
                    onToggleAutoConfirmDesktopPhoneScans={setAutoConfirmPhoneScans}
                  />
                ) : scannerMode === 'hardware' ? (
                  <HardwareScanner
                    onScanResult={handleBarcodeScanned}
                    onOpenManualEntry={() => setShowManualModal(true)}
                    feedbackOptions={feedbackOptions}
                    onToggleFeedback={(type) =>
                      setFeedbackOptions((prev) => ({
                        ...prev,
                        [type === 'sound' ? 'soundEnabled' : 'vibrationEnabled']:
                          !prev[type === 'sound' ? 'soundEnabled' : 'vibrationEnabled'],
                      }))
                    }
                    isPaused={Boolean(
                      kioskPin ||
                        pendingScanResult ||
                        showManualModal ||
                        showPrivacyModal ||
                        showDesktopModal ||
                        showKioskPinSetup
                    )}
                  />
                ) : (
                  <MobileScanner
                    onScanResult={handleBarcodeScanned}
                    onOpenManualEntry={() => setShowManualModal(true)}
                    feedbackOptions={feedbackOptions}
                    onToggleFeedback={(type) =>
                      setFeedbackOptions((prev) => ({
                        ...prev,
                        [type === 'sound' ? 'soundEnabled' : 'vibrationEnabled']:
                          !prev[type === 'sound' ? 'soundEnabled' : 'vibrationEnabled'],
                      }))
                    }
                    isPaused={Boolean(
                      kioskPin ||
                        pendingScanResult ||
                        showManualModal ||
                        showPrivacyModal ||
                        showDesktopModal ||
                        showKioskPinSetup
                    )}
                  />
                )}
              </div>

              {/* RIGHT COLUMN: Live Side-by-Side Attendance Roster & Office Google Drive Export */}
              <div
                className={`lg:col-span-5 lg:sticky lg:top-20 space-y-3 ${
                  subTab === 'roster' ? 'block' : 'hidden lg:block'
                }`}
              >
                <div className="hidden lg:flex items-center justify-between gap-2 p-3 rounded-xl border border-border bg-card">
                  <div className="text-xs">
                    <span className="font-bold text-foreground text-sm block">
                      {attendees.length} Checked In
                    </span>
                    <span className="text-muted-foreground text-[11px]">
                      {storageConfig.persistenceEnabled ? 'Saved to device' : 'Memory-only mode'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveView('export')}
                    className="btn btn-primary py-2 px-3.5 text-xs font-semibold flex items-center gap-1.5 shadow-sm"
                  >
                    <CloudUpload className="w-4 h-4" />
                    <span>Google Drive &amp; Export</span>
                  </button>
                </div>

                <AttendanceList
                  attendees={attendees}
                  includeUnitField={session.exportFields.includeUnit}
                  onUpdateAttendee={handleUpdateAttendee}
                  onCheckOutAttendee={handleCheckOutAttendee}
                  onDeleteAttendee={handleDeleteAttendee}
                  onUndoLastCheckIn={handleUndoLastCheckIn}
                  canUndo={Boolean(lastAddedAttendeeId)}
                />
              </div>
            </div>
          </div>
        )}

        {activeView === 'export' && session && (
          <ExportView
            session={session}
            attendees={attendees}
            onUpdateSession={handleUpdateSession}
            onReturnToSession={() => setActiveView('scanner')}
            onEndAndClearSession={handleEndAndClearSession}
          />
        )}
      </main>

      {/* Bottom Sticky Action Bar (Mobile / narrow viewports; widescreen laptops show action bar in right roster panel) */}
      {session && activeView === 'scanner' && (
        <nav
          aria-label="Session Navigation"
          className="fixed bottom-0 inset-x-0 bg-card/95 backdrop-blur-md border-t border-border px-4 safe-bottom-nav z-20 lg:hidden"
        >
          <div className="max-w-md md:max-w-2xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <div className="text-xs">
                <span className="font-bold text-foreground text-sm block">
                  {attendees.length} Checked In
                </span>
                <span className="text-muted-foreground text-[11px]">
                  {storageConfig.persistenceEnabled ? 'Saved to device' : 'Memory only'}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setActiveView('export')}
              className="btn btn-primary py-2.5 px-4 text-xs font-semibold flex items-center gap-1.5 shadow-sm"
            >
              <FileDown className="w-4 h-4" />
              <span>Review &amp; Export</span>
            </button>
          </div>
        </nav>
      )}

      {/* Confirmation Modal */}
      {pendingScanResult && session && !kioskPin && (
        <ScanConfirmationModal
          result={pendingScanResult}
          isPossibleDuplicate={Boolean(duplicateMatch)}
          existingAttendeeTime={duplicateMatch?.timestamp}
          existingCheckedOut={Boolean(duplicateMatch?.checkOutTimestamp)}
          includeUnitField={session.exportFields.includeUnit}
          onConfirm={handleConfirmScanResult}
          onCheckOutExisting={
            duplicateMatch && !duplicateMatch.checkOutTimestamp
              ? () => {
                  handleCheckOutAttendee(duplicateMatch.id);
                  setPendingGateLabel(undefined);
                  setPendingScanResult(null);
                }
              : undefined
          }
          onCancel={() => {
            setPendingGateLabel(undefined);
            setPendingScanResult(null);
          }}
        />
      )}

      {/* Kiosk PIN Setup Modal */}
      {showKioskPinSetup && session && (
        <KioskPinSetupModal
          onEnableKiosk={(pin) => {
            setKioskPin(pin);
            setShowKioskPinSetup(false);
          }}
          onCancel={() => setShowKioskPinSetup(false)}
        />
      )}

      {/* PIN-Protected Self-Service Kiosk Lock Overlay */}
      {kioskPin && session && (
        <KioskLockOverlay
          sessionTitle={session.title}
          checkOutMode={Boolean(session.enableCheckOutMode)}
          flashEvent={kioskFlash}
          expectedPin={kioskPin}
          onUnlock={() => {
            setKioskPin(null);
            setKioskFlash(null);
          }}
          onOpenSelfManualEntry={() => setShowManualModal(true)}
        />
      )}

      {/* Manual Entry Modal */}
      {showManualModal && session && (
        <ManualEntryModal
          includeUnitField={session.exportFields.includeUnit}
          onAddAttendee={handleManualAdd}
          onClose={() => setShowManualModal(false)}
        />
      )}

      {/* Privacy Settings Modal */}
      {showPrivacyModal && (
        <PrivacySettingsModal
          currentConfig={storageConfig}
          onConfigUpdated={(cfg) => setStorageConfigState(cfg)}
          onClose={() => setShowPrivacyModal(false)}
        />
      )}

      {/* Windows App & Shortcuts Modal */}
      {showDesktopModal && (
        <DesktopAppModal
          desktopInfo={desktopInfo}
          onDesktopInfoChange={setDesktopInfo}
          pwaInstallPrompt={pwaInstallPrompt}
          onTriggerPwaInstall={handleTriggerPwaInstall}
          onClose={() => setShowDesktopModal(false)}
        />
      )}
    </div>
  );
};
