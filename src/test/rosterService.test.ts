import { describe, it, expect } from 'vitest';
import {
  buildAttendanceExcelXml,
  buildAttendanceTsvForSheets,
  nameKey,
  parseRosterText,
  reconcileRoster,
} from '../services/rosterService';
import { Attendee, TrainingSession } from '../types';

const session: TrainingSession = {
  id: 'abcdef12-0000',
  title: '=cmd|evil & <b>',
  date: '2026-12-13',
  createdAt: new Date().toISOString(),
  exportFields: { includeUnit: false },
};

const att = (displayName: string): Attendee => ({
  id: displayName,
  sessionId: session.id,
  displayName,
  timestamp: new Date().toISOString(),
  entryMethod: 'scan',
});

describe('rosterService', () => {
  it('parses mixed roster formats, skips headers and ID-number columns, dedupes', () => {
    const names = parseRosterText(
      ['Last,First,MI,DoD ID', 'DOE,JOHN,A,1234567890', '"SMITH, JANE M"', 'Bob Jones', 'doe, john'].join('\n')
    );
    expect(names).toEqual(['DOE, JOHN A', 'SMITH, JANE M', 'JONES, BOB']);
    expect(JSON.stringify(names)).not.toContain('1234567890');
  });

  it('matches names ignoring middle initial and case', () => {
    expect(nameKey('DOE, JOHN A')).toBe(nameKey('doe, john'));
  });

  it('reconciles absent and walk-ins', () => {
    const r = reconcileRoster(['DOE, JOHN', 'ROE, JANE'], [att('DOE, JOHN Q'), att('NEW, GUY')]);
    expect(r.present).toEqual(['DOE, JOHN']);
    expect(r.absent).toEqual(['ROE, JANE']);
    expect(r.walkIns).toEqual(['NEW, GUY']);
  });

  it('builds escaped, formula-safe Excel XML', () => {
    const xml = buildAttendanceExcelXml(session, [att('DOE, JOHN')], reconcileRoster(['ROE, JANE'], []));
    expect(xml).toContain('<?mso-application progid="Excel.Sheet"?>');
    expect(xml).toContain('ss:Type="String">=cmd|evil &amp; &lt;b&gt;');
    expect(xml).not.toContain('ss:Type="Formula"');
    expect(xml).toContain('Roster Reconciliation');
    expect(xml).toContain('Absent');

    const tsv = buildAttendanceTsvForSheets(session, [att('=HACK, JOHN')]);
    expect(tsv).toContain("'=cmd|evil & <b>");
    expect(tsv).toContain("'=HACK, JOHN");
  });
});
