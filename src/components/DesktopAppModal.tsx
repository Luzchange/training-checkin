import React, { useEffect, useState } from 'react';
import {
  Monitor,
  ArrowLeft,
  Check,
  Sparkles,
  Maximize2,
  Pin,
  Power,
  Layers,
  Download,
  Keyboard,
} from 'lucide-react';
import { DesktopAppInfo, DesktopAppPrefs } from '../types/desktop';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface DesktopAppModalProps {
  desktopInfo: DesktopAppInfo | null;
  onDesktopInfoChange: (info: DesktopAppInfo) => void;
  pwaInstallPrompt: BeforeInstallPromptEvent | null;
  onTriggerPwaInstall: () => Promise<void>;
  onClose: () => void;
}

export const DesktopAppModal: React.FC<DesktopAppModalProps> = ({
  desktopInfo,
  onDesktopInfoChange,
  pwaInstallPrompt,
  onTriggerPwaInstall,
  onClose,
}) => {
  const bridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
  const isDesktop = Boolean(bridge?.isDesktop);

  const [busy, setBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!bridge?.getDesktopAppInfo) return;
    bridge
      .getDesktopAppInfo()
      .then((info) => onDesktopInfoChange(info))
      .catch(() => {});
  }, [bridge, onDesktopInfoChange]);

  const showNotice = (type: 'success' | 'error', text: string) => {
    setStatusNotice({ type, text });
    setTimeout(() => {
      setStatusNotice((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  };

  const handleCreateShortcut = async (location: 'desktop' | 'startMenu') => {
    if (!bridge?.createShortcut) return;
    setBusy(true);
    try {
      const res = await bridge.createShortcut(location);
      if (res.appInfo) onDesktopInfoChange(res.appInfo);
      if (res.ok) {
        showNotice(
          'success',
          location === 'desktop'
            ? 'Created Check-in shortcut on your Windows Desktop.'
            : 'Added Check-in shortcut to your Windows Start Menu.'
        );
      } else {
        showNotice('error', res.error || 'Unable to create shortcut.');
      }
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to create shortcut.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAllShortcuts = async () => {
    if (!bridge?.createAllShortcuts) return;
    setBusy(true);
    try {
      const res = await bridge.createAllShortcuts();
      if (res.appInfo) onDesktopInfoChange(res.appInfo);
      if (res.ok) {
        showNotice('success', 'Created both Desktop and Start Menu shortcuts for Check-in.');
      } else {
        showNotice(
          'error',
          res.desktop.error || res.startMenu.error || 'One or more shortcuts could not be created.'
        );
      }
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Shortcut creation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePref = async (key: keyof DesktopAppPrefs, value: boolean) => {
    if (!bridge?.updateDesktopPrefs) return;
    try {
      const updated = await bridge.updateDesktopPrefs({ [key]: value });
      onDesktopInfoChange(updated);
      showNotice('success', 'Windows app preference updated.');
    } catch {
      showNotice('error', 'Could not update preference.');
    }
  };

  const handleToggleFullScreen = async () => {
    if (!bridge?.toggleFullScreen) return;
    const updated = await bridge.toggleFullScreen();
    onDesktopInfoChange(updated);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      <div
        className="bg-card border border-border w-full max-w-lg rounded-2xl p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="desktop-app-modal-title"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Monitor className="w-5 h-5 text-primary" />
            <div>
              <h3 id="desktop-app-modal-title" className="font-bold text-base text-foreground">
                Windows App &amp; Shortcuts
              </h3>
              <span className="text-[11px] text-muted-foreground block">
                {isDesktop
                  ? desktopInfo?.installMode === 'installed'
                    ? `Installed Windows App • v${desktopInfo.appVersion}`
                    : `Portable Windows App • v${desktopInfo?.appVersion || '1.1.0'}`
                  : 'Browser / Web App Mode'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Windows app settings"
            className="btn btn-ghost p-1.5 rounded-lg text-muted-foreground"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        </div>

        {statusNotice && (
          <div
            className={`p-3 rounded-xl text-xs flex items-center gap-2 border ${
              statusNotice.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-destructive/10 border-destructive/30 text-destructive'
            }`}
          >
            <Check className="w-4 h-4 flex-shrink-0" />
            <span>{statusNotice.text}</span>
          </div>
        )}

        {isDesktop ? (
          <>
            {/* Windows Shortcuts Card */}
            <div className="p-4 rounded-xl border border-border bg-muted/30 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-sm text-foreground">
                    Windows Shortcuts &amp; Pinning
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Add Check-in to your Windows Desktop and Start Menu with the JMAS icon.
                  </p>
                </div>
                {(!desktopInfo?.desktopShortcutExists ||
                  !desktopInfo?.startMenuShortcutExists) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleCreateAllShortcuts}
                    className="btn btn-primary text-xs px-3 py-1.5 font-semibold flex items-center gap-1.5 flex-shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Add Both</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                {/* Desktop Shortcut */}
                <div className="p-3 rounded-xl border border-border bg-card flex flex-col justify-between gap-2">
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-xs text-foreground">
                        Desktop Shortcut
                      </span>
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${
                          desktopInfo?.desktopShortcutExists
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {desktopInfo?.desktopShortcutExists ? 'Active' : 'Not Added'}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Places <strong>Check-in</strong> directly on your Windows Desktop.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleCreateShortcut('desktop')}
                    className="btn btn-outline text-xs py-1.5 w-full font-medium"
                  >
                    {desktopInfo?.desktopShortcutExists
                      ? 'Refresh Desktop Shortcut'
                      : 'Create Desktop Shortcut'}
                  </button>
                </div>

                {/* Start Menu Shortcut */}
                <div className="p-3 rounded-xl border border-border bg-card flex flex-col justify-between gap-2">
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-xs text-foreground">
                        Start Menu App
                      </span>
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${
                          desktopInfo?.startMenuShortcutExists
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {desktopInfo?.startMenuShortcutExists ? 'Active' : 'Not Added'}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Lists <strong>Check-in</strong> in Windows Start &amp; Search.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleCreateShortcut('startMenu')}
                    className="btn btn-outline text-xs py-1.5 w-full font-medium"
                  >
                    {desktopInfo?.startMenuShortcutExists
                      ? 'Refresh Start Menu Link'
                      : 'Add to Start Menu'}
                  </button>
                </div>
              </div>
            </div>

            {/* Windows App Behavior & Kiosk Preferences */}
            <div className="p-4 rounded-xl border border-border bg-card space-y-3">
              <p className="font-semibold text-sm text-foreground">
                Windows Desktop &amp; Check-In Kiosk Options
              </p>

              <label className="flex items-center justify-between gap-3 cursor-pointer py-1">
                <div className="flex items-center gap-2.5">
                  <Pin className="w-4 h-4 text-primary flex-shrink-0" />
                  <div>
                    <span className="font-medium text-xs text-foreground block">
                      Keep Window Always on Top
                    </span>
                    <span className="text-[11px] text-muted-foreground block">
                      Ideal for dedicated Windows laptop and kiosk sign-in stations
                    </span>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(desktopInfo?.prefs.alwaysOnTop)}
                  onChange={(e) => handleTogglePref('alwaysOnTop', e.target.checked)}
                  className="checkbox w-4 h-4 flex-shrink-0"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer py-1 border-t border-border/60 pt-2.5">
                <div className="flex items-center gap-2.5">
                  <Layers className="w-4 h-4 text-primary flex-shrink-0" />
                  <div>
                    <span className="font-medium text-xs text-foreground block">
                      Minimize to Windows System Tray on Close
                    </span>
                    <span className="text-[11px] text-muted-foreground block">
                      Keeps session alive in the notification area until Quit is selected
                    </span>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(desktopInfo?.prefs.minimizeToTray)}
                  onChange={(e) => handleTogglePref('minimizeToTray', e.target.checked)}
                  className="checkbox w-4 h-4 flex-shrink-0"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer py-1 border-t border-border/60 pt-2.5">
                <div className="flex items-center gap-2.5">
                  <Power className="w-4 h-4 text-primary flex-shrink-0" />
                  <div>
                    <span className="font-medium text-xs text-foreground block">
                      Launch Check-in at Windows Sign-In
                    </span>
                    <span className="text-[11px] text-muted-foreground block">
                      Automatically start Check-in when logging into this PC
                    </span>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(desktopInfo?.prefs.launchAtLogin)}
                  onChange={(e) => handleTogglePref('launchAtLogin', e.target.checked)}
                  className="checkbox w-4 h-4 flex-shrink-0"
                />
              </label>

              <div className="pt-2 border-t border-border/60 flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  Kiosk Fullscreen View (F11)
                </span>
                <button
                  type="button"
                  onClick={handleToggleFullScreen}
                  className="btn btn-outline text-xs px-3 py-1.5 flex items-center gap-1.5"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                  <span>
                    {desktopInfo?.isFullScreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
                  </span>
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="p-4 rounded-xl border border-border bg-muted/40 space-y-3 text-xs">
            <p className="font-semibold text-sm text-foreground">
              Install Check-in on Windows
            </p>
            <p className="text-muted-foreground leading-relaxed">
              For full Windows integration (Desktop &amp; Start Menu shortcuts, Smart Card / NFC reader, Office Google Drive export, System Tray, and Phone-to-EXE bridge), install <strong>Check-in-Setup.exe</strong>.
            </p>
            {pwaInstallPrompt && (
              <button
                type="button"
                onClick={onTriggerPwaInstall}
                className="btn btn-primary w-full py-2.5 text-xs font-semibold flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                <span>Install Web App Shortcut (PWA)</span>
              </button>
            )}
          </div>
        )}

        {/* Windows Keyboard Shortcuts Reference */}
        <div className="p-3.5 rounded-xl border border-border bg-muted/40 space-y-2 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <Keyboard className="w-4 h-4 text-primary" />
            <span>Windows Keyboard Shortcuts</span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span><strong className="text-foreground">Ctrl + N</strong> — New Session</span>
            <span><strong className="text-foreground">Ctrl + 1</strong> — Back Camera ID</span>
            <span><strong className="text-foreground">Ctrl + 2</strong> — USB / .exe Scanner</span>
            <span><strong className="text-foreground">Ctrl + 3</strong> — Smart Card / NFC</span>
            <span><strong className="text-foreground">Ctrl + 4</strong> — Phone &rarr; .exe QR</span>
            <span><strong className="text-foreground">Ctrl + M</strong> — Manual Entry</span>
            <span><strong className="text-foreground">Ctrl + E / P</strong> — Export / Print</span>
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            className="btn btn-primary px-5 py-2 text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
