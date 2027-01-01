/**
 * Expected-roster import and Excel (SpreadsheetML) export.
 *
 * PRIVACY: imported rosters live in memory only (never persisted) and should contain
 * names only. Any column that looks like a DoD ID / SSN (6+ consecutive digits) is ignored.
 */

import { Attendee, formatEntryMethodExport, TrainingSession } from '../types';
import { formatDisplayName } from './barcodeParser';
import { formatCreditHours, formatDurationMinutes } from './attendanceMetrics';

export const MAX_ROSTER_ENTRIES = 5000;

/** Normalizes a name to a comparison key: uppercase letters only, ignoring middle initial. */
export function nameKey(displayName: string): string {
  const upper = displayName.toUpperCase().trim();
  const [last = '', rest = ''] = upper.split(',', 2);
  const first = rest.trim().split(/\s+/)[0] || '';
  return `${last.replace(/[^A-Z]/g, '')}|${first.replace(/[^A-Z]/g, '')}`;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        q = !q;
      }
    } else if (ch === ',' && !q) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/**
 * Parses a pasted/uploaded roster. Accepted per line:
 *   "LAST, FIRST M"            (one quoted or unquoted name)
 *   "FIRST LAST"               (no comma)
 *   CSV with Last,First[,MI]   (two or three simple columns)
 * Header rows (containing "name", "last", "first") are skipped.
 */
export function parseRosterText(text: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const firstCell = splitCsvLine(line)[0].toLowerCase().replace(/[^a-z ]/g, '').trim();
    if (['last', 'last name', 'first', 'first name', 'name', 'attendee', 'attendee name', 'lastname', 'firstname'].includes(firstCell)) {
      continue;
    }

    const cols = splitCsvLine(line).filter((c) => !/\d{6,}/.test(c));
    let display = '';

    if (cols.length === 1) {
      const single = cols[0];
      if (single.includes(',')) {
        const [last, rest] = single.split(',', 2);
        const parts = rest.trim().split(/\s+/);
        display = formatDisplayName(parts[0] || '', last, parts[1] || '');
      } else {
        const parts = single.split(/\s+/).filter(Boolean);
        if (parts.length >= 2) {
          display = formatDisplayName(parts[0], parts[parts.length - 1], parts.length > 2 ? parts[1] : '');
        }
      }
    } else if (cols.length >= 2) {
      display = formatDisplayName(cols[1], cols[0], cols[2] || '');
    }

    if (!display) continue;
    const key = nameKey(display);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(display);
    if (names.length >= MAX_ROSTER_ENTRIES) break;
  }

  return names;
}

export interface RosterReconciliation {
  present: string[];
  absent: string[];
  walkIns: string[];
}

export function reconcileRoster(expected: string[], attendees: Attendee[]): RosterReconciliation {
  const attendeeKeys = new Map(attendees.map((a) => [nameKey(a.displayName), a.displayName]));
  const expectedKeys = new Set(expected.map(nameKey));
  return {
    present: expected.filter((n) => attendeeKeys.has(nameKey(n))),
    absent: expected.filter((n) => !attendeeKeys.has(nameKey(n))),
    walkIns: attendees.filter((a) => !expectedKeys.has(nameKey(a.displayName))).map((a) => a.displayName),
  };
}

function xmlEscape(v: string | undefined | null): string {
  return String(v ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Every cell is written as an explicit String type, so Excel never evaluates it as a formula.
const cell = (v: string | undefined | null) => `<Cell><Data ss:Type="String">${xmlEscape(v)}</Data></Cell>`;
const row = (cells: Array<string | undefined | null>) => `<Row>${cells.map(cell).join('')}</Row>`;

function sheetName(name: string): string {
  return xmlEscape(name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
}

/**
 * Builds an Excel-compatible SpreadsheetML 2003 workbook (.xls) with no external dependency.
 * Sheet 1: Attendance. Sheet 2 (when a roster was imported): Absent / Walk-ins.
 */
export function buildAttendanceExcelXml(
  session: TrainingSession,
  attendees: Attendee[],
  reconciliation?: RosterReconciliation
): string {
  const includeUnit = session.exportFields.includeUnit;
  const header = [
    'Session Title',
    'Training Date',
    'Start Time',
    'Instructor',
    'Location',
    'Attendee Name',
    'Check-in Timestamp (ISO)',
    'Entry Method',
    ...(includeUnit ? ['Unit / Organization'] : []),
    'Check-out Timestamp (ISO)',
    'Duration',
    'Credit Hours',
    'Attendance Status',
    'Gate / Entrance',
  ];

  const attendanceRows = attendees.map((a) =>
    row([
      session.title,
      session.date,
      session.startTime,
      session.instructor,
      session.location,
      a.displayName,
      a.timestamp,
      formatEntryMethodExport(a.entryMethod),
      ...(includeUnit ? [a.unit] : []),
      a.checkOutTimestamp || '',
      a.durationMinutes !== undefined ? formatDurationMinutes(a.durationMinutes) : '',
      a.durationMinutes !== undefined ? formatCreditHours(a.durationMinutes) : '',
      a.attendanceStatus === 'late'
        ? 'Late'
        : a.attendanceStatus === 'on_time'
          ? 'On-Time'
          : '',
      a.gateLabel || '',
    ])
  );

  let rosterSheet = '';
  if (reconciliation) {
    const rows = [
      row(['Status', 'Name']),
      ...reconciliation.absent.map((n) => row(['Absent', n])),
      ...reconciliation.walkIns.map((n) => row(['Walk-in (not on roster)', n])),
    ];
    rosterSheet = `<Worksheet ss:Name="${sheetName('Roster Reconciliation')}"><Table>${rows.join('')}</Table></Worksheet>`;
  }

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<?mso-application progid="Excel.Sheet"?>\n` +
    `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" ` +
    `xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">` +
    `<Worksheet ss:Name="${sheetName('Attendance')}"><Table>${row(header)}${attendanceRows.join('')}</Table></Worksheet>` +
    rosterSheet +
    `</Workbook>`
  );
}

function sanitizeTsvCell(v: string | undefined | null): string {
  const clean = String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  if (/^\s*[=+\-@]/.test(clean)) {
    return `'${clean}`;
  }
  return clean;
}

/**
 * Builds formula-safe Tab-Separated Values (TSV) for 1-click paste into Office Google Sheets or Excel.
 */
export function buildAttendanceTsvForSheets(
  session: TrainingSession,
  attendees: Attendee[]
): string {
  const includeUnit = session.exportFields.includeUnit;
  const headers = [
    'Session Title',
    'Training Date',
    'Start Time',
    'Instructor',
    'Location',
    'Attendee Name',
    'Check-in Timestamp (ISO)',
    'Entry Method',
    ...(includeUnit ? ['Unit / Organization'] : []),
    'Check-out Timestamp (ISO)',
    'Duration',
    'Credit Hours',
    'Attendance Status',
    'Gate / Entrance',
  ];

  const lines = [headers.map(sanitizeTsvCell).join('\t')];
  for (const a of attendees) {
    lines.push(
      [
        session.title,
        session.date,
        session.startTime || '',
        session.instructor || '',
        session.location || '',
        a.displayName,
        a.timestamp,
        formatEntryMethodExport(a.entryMethod),
        ...(includeUnit ? [a.unit || ''] : []),
        a.checkOutTimestamp || '',
        a.durationMinutes !== undefined ? formatDurationMinutes(a.durationMinutes) : '',
        a.durationMinutes !== undefined ? formatCreditHours(a.durationMinutes) : '',
        a.attendanceStatus === 'late'
          ? 'Late'
          : a.attendanceStatus === 'on_time'
            ? 'On-Time'
            : '',
        a.gateLabel || '',
      ]
        .map(sanitizeTsvCell)
        .join('\t')
    );
  }
  return lines.join('\n');
}
