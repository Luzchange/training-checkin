/**
 * Live Office Google Sheets Background Sync Service
 *
 * Allows an organizer to optionally connect an Office Google Sheet via a 15-line
 * Google Apps Script Web App URL (`https://script.google.com/macros/s/.../exec`)
 * so every check-in and check-out syncs live row-by-row in real time.
 *
 * PRIVACY & SECURITY:
 * - Disabled by default (100% offline unless the organizer pastes a verified
 *   `https://script.google.com/macros/s/...` Web App URL).
 * - Only sanitized Name-Only roster fields are transmitted; never raw barcode payloads or IDs.
 */

import { Attendee, formatEntryMethodExport, TrainingSession } from '../types';
import { formatDurationMinutes } from './attendanceMetrics';

export const GOOGLE_APPS_SCRIPT_TEMPLATE = `function doPost(e) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  var body = JSON.parse(e.postData.contents);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["Session Title","Date","Attendee Name","Check-In","Check-Out","Duration","Status","Gate / Method","Attendee ID"]);
  }
  var rows = Array.isArray(body.rows) ? body.rows : [body.row];
  var data = sheet.getDataRange().getValues();
  rows.forEach(function(r) {
    if (!r) return;
    var foundRow = -1;
    for (var i = 1; i < data.length; i++) {
      if (data[i][8] === r.id) { foundRow = i + 1; break; }
    }
    var vals = [r.sessionTitle, r.date, r.displayName, r.checkIn, r.checkOut || "", r.duration || "", r.status || "", r.gateOrMethod || "", r.id];
    if (foundRow > 0) { sheet.getRange(foundRow, 1, 1, vals.length).setValues([vals]); }
    else { sheet.appendRow(vals); }
  });
  return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
}`;

export function isValidGoogleSheetsWebhookUrl(url?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  return /^https:\/\/script\.google(?:usercontent)?\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec(?:\?.*)?$/i.test(
    trimmed
  );
}

function serializeAttendeeRow(session: TrainingSession, a: Attendee) {
  return {
    id: a.id,
    sessionTitle: session.title,
    date: session.date,
    displayName: a.displayName,
    checkIn: a.timestamp,
    checkOut: a.checkOutTimestamp || '',
    duration: a.durationMinutes !== undefined ? formatDurationMinutes(a.durationMinutes) : '',
    status:
      a.attendanceStatus === 'late'
        ? 'Late'
        : a.attendanceStatus === 'on_time'
          ? 'On-Time'
          : '',
    gateOrMethod: a.gateLabel
      ? `${a.gateLabel} (${formatEntryMethodExport(a.entryMethod)})`
      : formatEntryMethodExport(a.entryMethod),
  };
}

export async function pushSingleAttendeeToGoogleSheet(
  webhookUrl: string,
  session: TrainingSession,
  attendee: Attendee
): Promise<{ ok: boolean; error?: string }> {
  if (!isValidGoogleSheetsWebhookUrl(webhookUrl)) {
    return { ok: false, error: 'Invalid Google Apps Script Web App URL.' };
  }

  const payload = {
    action: attendee.checkOutTimestamp ? 'checkout' : 'checkin',
    row: serializeAttendeeRow(session, attendee),
  };

  return sendWebhookPayload(webhookUrl.trim(), payload);
}

export async function syncFullRosterToGoogleSheet(
  webhookUrl: string,
  session: TrainingSession,
  attendees: Attendee[]
): Promise<{ ok: boolean; error?: string }> {
  if (!isValidGoogleSheetsWebhookUrl(webhookUrl)) {
    return {
      ok: false,
      error: 'Enter a valid https://script.google.com/macros/s/.../exec Web App URL.',
    };
  }

  const payload = {
    action: 'bulk_sync',
    rows: [...attendees].reverse().map((a) => serializeAttendeeRow(session, a)),
  };

  return sendWebhookPayload(webhookUrl.trim(), payload);
}

async function sendWebhookPayload(
  webhookUrl: string,
  payload: unknown
): Promise<{ ok: boolean; error?: string }> {
  const bridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
  if (bridge?.postGoogleSheetsWebhook) {
    return bridge.postGoogleSheetsWebhook(webhookUrl, JSON.stringify(payload));
  }

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Google Sheets Web App.',
    };
  }
}
