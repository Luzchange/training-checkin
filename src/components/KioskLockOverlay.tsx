import React, { useState } from 'react';
import { Lock, Unlock, CheckCircle2, UserPlus, ShieldCheck, X } from 'lucide-react';
import jmasLogo from '../assets/jmas-spartan-logo.png';

export interface KioskFlashEvent {
  displayName: string;
  action: 'checkin' | 'checkout';
  detail?: string;
  timestamp: number;
}

interface KioskPinSetupModalProps {
  onEnableKiosk: (pin: string) => void;
  onCancel: () => void;
}

export const KioskPinSetupModal: React.FC<KioskPinSetupModalProps> = ({
  onEnableKiosk,
  onCancel,
}) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4,6}$/.test(pin)) {
      setError('Enter a 4 to 6 digit numeric Instructor PIN to lock Kiosk Mode.');
      return;
    }
    onEnableKiosk(pin);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      <div
        className="bg-card border border-border w-full max-w-sm rounded-2xl p-5 shadow-2xl space-y-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kiosk-setup-title"
      >
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2 font-bold text-foreground">
            <Lock className="w-5 h-5 text-primary" />
            <h3 id="kiosk-setup-title" className="text-base">
              Enable Self-Service Kiosk Lock
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel kiosk setup"
            className="btn btn-ghost p-1.5"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          Locks the screen into an attendee-facing check-in station. Previous attendee names, settings,
          and export controls stay hidden behind your PIN while Smart Card, USB, and Phone scanners
          auto-check in attendees.
        </p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="kiosk-pin-input"
              className="block text-xs font-semibold uppercase text-muted-foreground mb-1"
            >
              Set 4–6 Digit Instructor PIN
            </label>
            <input
              id="kiosk-pin-input"
              type="password"
              inputMode="numeric"
              maxLength={6}
              autoFocus
              placeholder="e.g. 1234"
              value={pin}
              onChange={(e) => {
                setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                setError(null);
              }}
              className="input w-full text-center font-mono text-lg tracking-widest"
            />
          </div>

          {error && (
            <p className="text-xs text-destructive bg-destructive/10 p-2 rounded-lg">{error}</p>
          )}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onCancel} className="btn btn-ghost flex-1 text-xs">
              Cancel
            </button>
            <button type="submit" className="btn btn-primary flex-1 text-xs font-semibold">
              Lock Kiosk
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface KioskLockOverlayProps {
  sessionTitle: string;
  checkOutMode: boolean;
  flashEvent: KioskFlashEvent | null;
  expectedPin: string;
  onUnlock: () => void;
  onOpenSelfManualEntry: () => void;
}

export const KioskLockOverlay: React.FC<KioskLockOverlayProps> = ({
  sessionTitle,
  checkOutMode,
  flashEvent,
  expectedPin,
  onUnlock,
  onOpenSelfManualEntry,
}) => {
  const [showUnlockPrompt, setShowUnlockPrompt] = useState(false);
  const [enteredPin, setEnteredPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  const handleVerifyUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    if (enteredPin === expectedPin) {
      setEnteredPin('');
      setPinError(null);
      setShowUnlockPrompt(false);
      onUnlock();
    } else {
      setPinError('Incorrect Instructor PIN.');
      setEnteredPin('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 bg-background text-foreground flex flex-col justify-between p-6 select-none"
      data-testid="kiosk-locked-screen"
    >
      {/* Top Kiosk Bar */}
      <div className="flex items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-2.5">
          <img src={jmasLogo} alt="Check-in" className="w-10 h-10 rounded-full shadow-xs" />
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-primary block">
              {checkOutMode ? 'Self-Service Sign-Out Kiosk' : 'Self-Service Check-In Kiosk'}
            </span>
            <span className="font-bold text-base text-foreground block">{sessionTitle}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowUnlockPrompt(true);
            setPinError(null);
          }}
          className="btn btn-outline text-xs py-2 px-3 flex items-center gap-1.5"
        >
          <Unlock className="w-3.5 h-3.5" />
          <span>Instructor Unlock</span>
        </button>
      </div>

      {/* Center Attendee Scan Zone */}
      <div className="flex-1 flex flex-col items-center justify-center text-center max-w-xl mx-auto w-full space-y-6 py-6">
        {flashEvent ? (
          <div className="w-full p-6 rounded-2xl border-2 border-emerald-500/30 bg-emerald-500/10 space-y-3 animate-fade-in">
            <CheckCircle2 className="w-16 h-16 text-emerald-500 mx-auto" />
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
              {flashEvent.action === 'checkout' ? 'Signed Out Successfully' : 'Checked In Successfully'}
            </p>
            <p className="text-2xl font-mono font-bold text-foreground break-words">
              {flashEvent.displayName}
            </p>
            {flashEvent.detail && (
              <p className="text-sm text-muted-foreground font-medium">{flashEvent.detail}</p>
            )}
          </div>
        ) : (
          <div className="w-full p-6 rounded-2xl border-2 border-dashed border-primary/30 bg-primary/5 space-y-4">
            <img
              src={jmasLogo}
              alt="Scan CAC or ID"
              className="w-24 h-24 rounded-full mx-auto shadow-md"
            />
            <div className="space-y-1.5">
              <h1 className="text-2xl font-bold text-foreground">
                {checkOutMode ? 'Scan ID / CAC to Sign Out' : 'Scan ID / CAC to Check In'}
              </h1>
              <p className="text-sm text-muted-foreground">
                Insert or tap your CAC in the Smart Card reader, or scan the front 2D barcode.
              </p>
            </div>
            <div className="pt-2">
              <button
                type="button"
                onClick={onOpenSelfManualEntry}
                className="btn btn-secondary text-xs py-2.5 px-4 inline-flex items-center gap-1.5 font-semibold"
              >
                <UserPlus className="w-4 h-4" />
                <span>Manual Name Entry</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Privacy Footer */}
      <div className="border-t border-border pt-3 flex items-center justify-center gap-2 text-xs text-muted-foreground">
        <ShieldCheck className="w-4 h-4 text-primary flex-shrink-0" />
        <span>
          Privacy-Protected Kiosk: Name-only attendance logging. Roster hidden while locked.
        </span>
      </div>

      {/* Instructor PIN Unlock Dialog */}
      {showUnlockPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
          <div className="bg-card border border-border w-full max-w-xs rounded-2xl p-5 shadow-2xl space-y-3">
            <h3 className="font-bold text-sm text-foreground flex items-center gap-2">
              <Unlock className="w-4 h-4 text-primary" />
              <span>Enter Instructor PIN</span>
            </h3>
            <form onSubmit={handleVerifyUnlock} className="space-y-3">
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                autoFocus
                aria-label="Instructor unlock PIN"
                placeholder="PIN"
                value={enteredPin}
                onChange={(e) => {
                  setEnteredPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                  setPinError(null);
                }}
                className="input w-full text-center font-mono text-lg tracking-widest"
              />
              {pinError && <p className="text-xs text-destructive text-center">{pinError}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowUnlockPrompt(false)}
                  className="btn btn-ghost flex-1 text-xs"
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary flex-1 text-xs font-semibold">
                  Unlock
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
