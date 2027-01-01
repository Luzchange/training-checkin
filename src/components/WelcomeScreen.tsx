import React from 'react';
import { AlertTriangle, ArrowRight, Play, Database, Info, Monitor, Check, Download, Smartphone } from 'lucide-react';
import { SavedSessionState } from '../types';
import { DesktopAppInfo } from '../types/desktop';
import jmasLogo from '../assets/jmas-spartan-logo.png';

interface WelcomeScreenProps {
  onCreateSession: () => void;
  onResumeSession: (state: SavedSessionState) => void;
  onTrySyntheticDemo: () => void;
  savedSession: SavedSessionState | null;
  onOpenPrivacySettings: () => void;
  desktopInfo?: DesktopAppInfo | null;
  onQuickCreateShortcuts?: () => void;
  onOpenDesktopSettings?: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
  onOpenPhoneToExeMode?: () => void;
  onQuickStartSession?: () => void;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  onCreateSession,
  onResumeSession,
  onTrySyntheticDemo,
  savedSession,
  onOpenPrivacySettings,
  desktopInfo,
  onQuickCreateShortcuts,
  onOpenDesktopSettings,
  canInstallPwa,
  onInstallPwa,
  onOpenPhoneToExeMode,
  onQuickStartSession,
}) => {
  return (
    <div className="welcome-screen space-y-6">
      {/* Privacy Notice Banner */}
      <div className="banner banner-warning flex items-start gap-3 p-4 sm:p-5 rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 text-sm">
        <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
        <div>
          <p className="font-semibold mb-1">Organizational Approval Required</p>
          <p className="leading-relaxed">
            Use only where authorized by your organization. This tool records attendance; it does <strong>not</strong> authenticate a CAC or verify identity.
          </p>
        </div>
      </div>

      <div className="text-center py-4 space-y-2">
        <div className="inline-flex items-center justify-center mb-2">
          <img
            src={jmasLogo}
            alt="JMAS Spartan Check-in Logo"
            className="w-24 h-24 rounded-full shadow-md select-none"
          />
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Check-in (JMAS)</h1>
        <p className="text-sm text-muted-foreground max-w-md mx-auto leading-relaxed px-2">
          Universal Windows &amp; Android Name-Only ID check-in via Smart Card / NFC, Phone-to-.exe QR scanner, front-of-CAC PDF417 camera, and Office Google Drive export.
        </p>
      </div>

      {/* Main Actions — Generous touch spacing on mobile APK */}
      <div className="space-y-3.5">
        {onQuickStartSession && (
          <button
            type="button"
            onClick={onQuickStartSession}
            className="btn btn-primary w-full py-4 px-5 text-base font-semibold flex items-center justify-between gap-3 shadow-md"
          >
            <span>Quick Start Check-In (Instant Scanner)</span>
            <ArrowRight className="w-5 h-5 flex-shrink-0" />
          </button>
        )}

        <button
          type="button"
          onClick={onCreateSession}
          className={`btn ${onQuickStartSession ? 'btn-secondary' : 'btn-primary'} w-full py-4 px-5 text-sm font-semibold flex items-center justify-between gap-3`}
        >
          <span>Create Custom Training Session</span>
          <ArrowRight className="w-5 h-5 flex-shrink-0" />
        </button>

        {!desktopInfo && onOpenPhoneToExeMode && (
          <button
            type="button"
            onClick={onOpenPhoneToExeMode}
            className="btn btn-secondary w-full py-4 px-5 text-sm font-semibold flex items-center justify-between gap-3 border-2 border-primary/30"
          >
            <span className="flex items-center gap-3 text-left min-w-0">
              <Smartphone className="w-5 h-5 text-primary flex-shrink-0" />
              <span className="min-w-0">
                <span className="block font-bold text-foreground">
                  Use Phone to Scan into PC (.exe)
                </span>
                <span className="block text-xs font-normal text-muted-foreground mt-0.5 leading-relaxed">
                  Pair with Check-in (.exe) via QR &amp; beam CAC Camera / NFC Name Only
                </span>
              </span>
            </span>
            <ArrowRight className="w-5 h-5 text-primary flex-shrink-0" />
          </button>
        )}

        {savedSession && (
          <button
            type="button"
            onClick={() => onResumeSession(savedSession)}
            className="btn btn-secondary w-full py-3.5 text-base font-medium flex items-center justify-between border-2 border-primary/20"
          >
            <div className="flex items-center gap-2.5 text-left">
              <Database className="w-5 h-5 text-primary" />
              <div>
                <span className="block font-semibold">{savedSession.session.title}</span>
                <span className="text-xs text-muted-foreground">
                  Saved locally &bull; {savedSession.attendees.length} attendees
                </span>
              </div>
            </div>
            <ArrowRight className="w-5 h-5 text-muted-foreground" />
          </button>
        )}

        <button
          type="button"
          onClick={onTrySyntheticDemo}
          className="btn btn-outline w-full py-3 text-sm font-medium flex items-center justify-center gap-2"
        >
          <Play className="w-4 h-4 text-emerald-600" />
          <span>Try Synthetic Demo (No Real Cards)</span>
        </button>
      </div>

      {/* Windows Native App / Shortcut Quick Card */}
      {desktopInfo && (
        <div className="p-4 rounded-xl border border-primary/25 bg-primary/5 text-xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-foreground">
              <Monitor className="w-4 h-4 text-primary flex-shrink-0" />
              <span>
                {desktopInfo.installMode === 'installed'
                  ? 'Windows Installed Application'
                  : 'Windows Portable Application'}
              </span>
            </div>
            {desktopInfo.desktopShortcutExists && desktopInfo.startMenuShortcutExists && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <Check className="w-3 h-3" />
                Shortcuts Active
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {(!desktopInfo.desktopShortcutExists || !desktopInfo.startMenuShortcutExists) &&
            onQuickCreateShortcuts ? (
              <button
                type="button"
                onClick={onQuickCreateShortcuts}
                className="btn btn-primary text-xs px-3 py-1.5 font-semibold"
              >
                Create Desktop &amp; Start Menu Shortcuts
              </button>
            ) : (
              <span className="text-muted-foreground">
                Pinned to Windows Desktop &amp; Start Menu
              </span>
            )}

            {onOpenDesktopSettings && (
              <button
                type="button"
                onClick={onOpenDesktopSettings}
                className="text-primary hover:underline font-medium"
              >
                Windows App &amp; Kiosk Options
              </button>
            )}
          </div>
        </div>
      )}

      {!desktopInfo && canInstallPwa && onInstallPwa && (
        <div className="p-3.5 rounded-xl border border-primary/25 bg-primary/5 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-primary flex-shrink-0" />
            <span className="text-foreground font-medium">
              Install Check-in as a standalone Windows app shortcut
            </span>
          </div>
          <button
            type="button"
            onClick={onInstallPwa}
            className="btn btn-primary text-xs px-3 py-1.5 font-semibold flex-shrink-0"
          >
            Install App
          </button>
        </div>
      )}

      {/* Privacy Guarantee Card */}
      <div className="p-4 rounded-xl border border-border bg-card text-card-foreground text-xs space-y-2">
        <div className="flex items-center gap-2 font-semibold text-foreground">
          <Info className="w-4 h-4 text-primary" />
          <span>Device-Only Processing Guarantee</span>
        </div>
        <p className="text-muted-foreground leading-relaxed">
          Camera images and attendance records are processed locally by this app. Exporting or sharing a file sends information outside the app through the destination you choose.
        </p>
        <div className="pt-2 border-t border-border flex justify-between items-center">
          <span className="text-muted-foreground">Default: memory-only storage</span>
          <button
            type="button"
            onClick={onOpenPrivacySettings}
            className="text-primary hover:underline font-medium"
          >
            Privacy &amp; Data Settings
          </button>
        </div>
      </div>

      {/* Developer Attribution & Operational Disclaimer */}
      <footer className="p-4 rounded-xl border border-border bg-muted/40 text-center space-y-1.5">
        <p className="text-xs font-bold text-foreground tracking-tight">
          Developed by Guru
        </p>
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          <strong>Disclaimer:</strong> This application does not record any data locally (runs in memory only by default unless you explicitly export a file or enable optional local session storage). Members must follow their local procedures before using this application.
        </p>
      </footer>
    </div>
  );
};

