/**
 * Core type definitions for Training Check-In
 * Strictly enforces minimum attendee data retention.
 */

export type EntryMethod = 'scan' | 'nfc' | 'manual' | 'synthetic_demo';
export type AttendanceTimingStatus = 'on_time' | 'late';

export function formatEntryMethodExport(method: EntryMethod): string {
  return method === 'nfc' ? 'Scanned with NFC' : method;
}

export interface Attendee {
  id: string; // Application-generated unique ID (UUID v4)
  sessionId: string; // Application-generated session ID
  displayName: string; // Sanitized full name (e.g., "DOE, JOHN A")
  timestamp: string; // Check-in ISO 8601 string
  checkOutTimestamp?: string; // Optional Check-out ISO 8601 string (2nd scan)
  durationMinutes?: number; // Computed attendance duration in minutes
  attendanceStatus?: AttendanceTimingStatus; // Optional 'on_time' | 'late' relative to session cutoff
  gateLabel?: string; // Optional entrance / phone gate tag (e.g., "Gate 1", "Main Door")
  entryMethod: EntryMethod;
  unit?: string; // Optional unit/organization (only retained if manually entered when enabled)
}

export interface TrainingSession {
  id: string; // UUID v4 session ID
  title: string; // Required training title
  date: string; // Required ISO date string (YYYY-MM-DD)
  startTime?: string; // Optional (HH:mm)
  lateCutoffTime?: string; // Optional (HH:mm) — arrivals after this time are tagged 'late'
  enableCheckOutMode?: boolean; // When true, re-scanning an attendee records check-out & duration
  googleSheetsWebhookUrl?: string; // Optional Google Apps Script Web App URL for live row sync
  autoSaveGoogleDrive?: boolean; // Optional live auto-save to local Google Drive folder on Windows
  instructor?: string; // Optional
  location?: string; // Optional
  createdAt: string; // ISO 8601
  exportFields: {
    includeUnit: boolean;
  };
}

export type ParseStatus = 'success' | 'unsupported' | 'malformed' | 'oversized';

export interface BarcodeParseResult {
  status: ParseStatus;
  displayName?: string;
  unit?: string;
  rawSymbology?: string;
  sourceType?: 'nfc' | 'barcode';
  errorMessage?: string;
  uncertaintyWarning?: string;
  isSynthetic?: boolean;
}

export interface StorageConfig {
  persistenceEnabled: boolean;
  retentionHours: number; // e.g. 24, 72, 168 (7 days)
  lastSavedAt?: string;
}

export interface SavedSessionState {
  session: TrainingSession;
  attendees: Attendee[];
  savedAt: string;
  expiresAt: string;
}

export interface ScanFeedbackOptions {
  soundEnabled: boolean;
  vibrationEnabled: boolean;
}

