/**
 * USB / Bluetooth HID (Keyboard Wedge) Scanner Utilities
 *
 * PRIVACY RULES:
 * - Never log or store raw barcode payloads.
 * - Debounce identical rapid bursts using an ephemeral non-reversible hash so
 *   raw barcode strings are not retained in memory between scans.
 */

export const DEFAULT_HID_MAX_CHAR_INTERVAL_MS = 100;
export const DEFAULT_HID_IDLE_FLUSH_MS = 220;
export const DEFAULT_HID_MIN_ENTER_LENGTH = 14;
export const DEFAULT_HID_MIN_AUTOFLUSH_LENGTH = 88;
export const DEFAULT_SCAN_DEBOUNCE_MS = 2500;

/**
 * Fast, non-cryptographic 32-bit FNV-1a hash used solely for in-memory
 * duplicate-burst debouncing without retaining raw barcode text.
 */
export function hashPayloadForDebounce(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * Checks whether an element is an editable form control where global
 * keyboard-wedge interception must yield to normal user typing.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable === true;
}

/**
 * Splits a user-provided CLI argument string into an argv array safely
 * (supports double-quoted tokens containing spaces, never invokes a shell).
 */
export function parseCliArgsString(rawArgs: string): string[] {
  if (!rawArgs || !rawArgs.trim()) {
    return [];
  }

  const args: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const ch = rawArgs[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (current.length > 0) {
    args.push(current);
  }

  return args;
}

export interface HidBurstTrackerOptions {
  maxCharIntervalMs?: number;
  minEnterLength?: number;
  minAutoFlushLength?: number;
  onPayload: (rawPayload: string) => void;
}

/**
 * Stateful tracker for global keyboard-wedge (HID) barcode bursts.
 * Kept framework-agnostic for deterministic unit testing.
 */
export class HidBurstTracker {
  private buffer = '';
  private lastKeyTime = 0;
  private readonly maxCharIntervalMs: number;
  private readonly minEnterLength: number;
  private readonly minAutoFlushLength: number;
  private readonly onPayload: (rawPayload: string) => void;

  constructor(options: HidBurstTrackerOptions) {
    this.maxCharIntervalMs = options.maxCharIntervalMs ?? DEFAULT_HID_MAX_CHAR_INTERVAL_MS;
    this.minEnterLength = options.minEnterLength ?? DEFAULT_HID_MIN_ENTER_LENGTH;
    this.minAutoFlushLength = options.minAutoFlushLength ?? DEFAULT_HID_MIN_AUTOFLUSH_LENGTH;
    this.onPayload = options.onPayload;
  }

  public reset(): void {
    this.buffer = '';
    this.lastKeyTime = 0;
  }

  public getPendingLength(): number {
    return this.buffer.length;
  }

  /**
   * Process a keydown event. Returns true if the event was consumed as a
   * scanner terminator and should have preventDefault() called.
   */
  public handleKey(
    key: string,
    now: number,
    modifiers: { ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean } = {}
  ): boolean {
    if (modifiers.ctrlKey || modifiers.altKey || modifiers.metaKey) {
      return false;
    }

    if (key === 'Enter' || key === 'Tab') {
      const elapsed = this.lastKeyTime > 0 ? now - this.lastKeyTime : Infinity;
      if (this.buffer.length >= this.minEnterLength && elapsed <= this.maxCharIntervalMs * 4) {
        const payload = this.buffer;
        this.reset();
        this.onPayload(payload);
        return true;
      }
      this.reset();
      return false;
    }

    if (key.length === 1) {
      if (this.lastKeyTime > 0 && now - this.lastKeyTime > this.maxCharIntervalMs) {
        this.buffer = '';
      }
      this.buffer += key;
      this.lastKeyTime = now;
    }

    return false;
  }

  /**
   * Called after an idle pause to support HID scanners not configured
   * with a trailing Enter/CR suffix.
   */
  public flushIfComplete(): boolean {
    if (this.buffer.length >= this.minAutoFlushLength) {
      const payload = this.buffer;
      this.reset();
      this.onPayload(payload);
      return true;
    }
    return false;
  }
}
