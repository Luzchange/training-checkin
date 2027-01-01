/**
 * Attendance Metrics Service:
 * - Check-In + Check-Out Duration Calculation & Formatting
 * - Late Arrival Cutoff Evaluation ('on_time' vs 'late')
 * - Gate / Entrance Label Sanitization
 */

import { AttendanceTimingStatus } from '../types';

/**
 * Evaluates whether a check-in timestamp is 'on_time' or 'late' compared to an optional
 * `HH:mm` cutoff time (evaluated in local time on the session date or check-in day).
 */
export function evaluateLateStatus(
  checkInIso: string,
  lateCutoffTime?: string
): AttendanceTimingStatus | undefined {
  if (!lateCutoffTime || !/^\d{2}:\d{2}$/.test(lateCutoffTime.trim())) {
    return undefined;
  }

  const d = new Date(checkInIso);
  if (Number.isNaN(d.getTime())) return undefined;

  const [cutH, cutM] = lateCutoffTime.trim().split(':').map(Number);
  const checkMinutes = d.getHours() * 60 + d.getMinutes();
  const cutoffMinutes = cutH * 60 + cutM;

  return checkMinutes > cutoffMinutes ? 'late' : 'on_time';
}

/**
 * Computes elapsed minutes between check-in and check-out timestamps.
 * Returns at least 1 minute when checkOut > checkIn so brief demos still show credit,
 * or 0 if timestamps are identical/inverted.
 */
export function computeDurationMinutes(checkInIso: string, checkOutIso: string): number {
  const start = new Date(checkInIso).getTime();
  const end = new Date(checkOutIso).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
    return 0;
  }
  return Math.max(1, Math.round((end - start) / 60000));
}

/**
 * Formats duration minutes into human-readable hours/minutes (e.g. "1h 25m", "45m", "2h 0m").
 */
export function formatDurationMinutes(minutes?: number): string {
  if (minutes === undefined || minutes === null || minutes < 0) return '';
  if (minutes === 0) return '< 1m';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs === 0) return `${mins}m`;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

/**
 * Formats duration minutes as decimal training credit hours (e.g. 90 -> "1.50 hrs").
 */
export function formatCreditHours(minutes?: number): string {
  if (minutes === undefined || minutes === null || minutes <= 0) return '';
  return `${(minutes / 60).toFixed(2)} hrs`;
}

/**
 * Sanitizes a multi-phone gate / door label (e.g., "Gate 1", "North Auditorium").
 */
export function sanitizeGateLabel(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const clean = raw
    .replace(/[\x00-\x1F\x7F-\x9F]/g, '')
    .replace(/[^A-Za-z0-9 _\-#/()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  return clean || undefined;
}

/**
 * Computes default late cutoff `HH:mm` by adding `graceMinutes` to `startTime` (`HH:mm`).
 */
export function addMinutesToTimeStr(timeStr: string, graceMinutes: number): string {
  if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr.trim())) return '';
  const [h, m] = timeStr.trim().split(':').map(Number);
  const total = (((h * 60 + m + graceMinutes) % 1440) + 1440) % 1440;
  const nh = String(Math.floor(total / 60)).padStart(2, '0');
  const nm = String(total % 60).padStart(2, '0');
  return `${nh}:${nm}`;
}
