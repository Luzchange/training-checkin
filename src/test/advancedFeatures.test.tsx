import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { createRequire } from 'module';
import {
  addMinutesToTimeStr,
  computeDurationMinutes,
  evaluateLateStatus,
  formatCreditHours,
  formatDurationMinutes,
  sanitizeGateLabel,
} from '../services/attendanceMetrics';
import {
  GOOGLE_APPS_SCRIPT_TEMPLATE,
  isValidGoogleSheetsWebhookUrl,
} from '../services/googleSheetsSyncService';
import { buildAttendanceCsv } from '../services/csvExport';
import { buildAttendanceExcelXml } from '../services/rosterService';
import { KioskLockOverlay, KioskPinSetupModal } from '../components/KioskLockOverlay';
import { AttendanceList } from '../components/AttendanceList';
import { ExportView } from '../components/ExportView';
import { Attendee, TrainingSession } from '../types';

const requireCjs = createRequire(import.meta.url);
const { PhoneCompanionBridge } = requireCjs('../../electron/phoneBridge.cjs');

describe('All 6 Advanced Attendance & Deployment Features', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let activeBridge: any = null;

  afterEach(async () => {
    if (activeBridge) {
      await activeBridge.stop();
      activeBridge = null;
    }
    vi.restoreAllMocks();
  });

  it('1. calculates Check-In + Check-Out duration and credit hours accurately', () => {
    const mins = computeDurationMinutes('2026-12-31T09:00:00Z', '2026-12-31T10:30:00Z');
    expect(mins).toBe(90);
    expect(formatDurationMinutes(mins)).toBe('1h 30m');
    expect(formatCreditHours(mins)).toBe('1.50 hrs');
  });

  it('2. validates Google Sheets Apps Script webhook URLs strictly and rejects arbitrary domains', () => {
    expect(
      isValidGoogleSheetsWebhookUrl(
        'https://script.google.com/macros/s/AKfycbx1234567890_abcdef-GHIJ/exec'
      )
    ).toBe(true);
    expect(isValidGoogleSheetsWebhookUrl('https://evil.example.com/macros/s/123/exec')).toBe(
      false
    );
    expect(isValidGoogleSheetsWebhookUrl('http://script.google.com/macros/s/123/exec')).toBe(
      false
    );
    expect(GOOGLE_APPS_SCRIPT_TEMPLATE).toContain('function doPost(e)');
  });

  it('3. locks Self-Service Kiosk behind Instructor PIN, rejects wrong PIN, and unlocks with valid PIN', () => {
    let chosenPin = '';
    const { unmount } = render(
      <KioskPinSetupModal onEnableKiosk={(p) => (chosenPin = p)} onCancel={() => {}} />
    );

    const setupInput = screen.getByLabelText(/Set 4–6 Digit Instructor PIN/i);
    fireEvent.change(setupInput, { target: { value: '2468' } });
    fireEvent.click(screen.getByRole('button', { name: /Lock Kiosk/i }));
    expect(chosenPin).toBe('2468');
    unmount();

    let unlocked = false;
    render(
      <KioskLockOverlay
        sessionTitle="Cyber Security Briefing"
        checkOutMode={false}
        flashEvent={{
          displayName: 'DOE, JOHN A',
          action: 'checkin',
          detail: '09:01 AM • On Time',
          timestamp: Date.now(),
        }}
        expectedPin="2468"
        onUnlock={() => {
          unlocked = true;
        }}
        onOpenSelfManualEntry={() => {}}
      />
    );

    expect(screen.getByTestId('kiosk-locked-screen')).toBeInTheDocument();
    expect(screen.getByText('DOE, JOHN A')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Instructor Unlock/i }));
    const unlockInput = screen.getByLabelText(/Instructor unlock PIN/i);

    // Wrong PIN rejected
    fireEvent.change(unlockInput, { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: /^Unlock$/i }));
    expect(unlocked).toBe(false);
    expect(screen.getByText(/Incorrect Instructor PIN/i)).toBeInTheDocument();

    // Valid PIN unlocks
    fireEvent.change(unlockInput, { target: { value: '2468' } });
    fireEvent.click(screen.getByRole('button', { name: /^Unlock$/i }));
    expect(unlocked).toBe(true);
  });

  it('4. evaluates On-Time vs Late arrival cutoffs and renders badges & Sign-Out in AttendanceList', () => {
    expect(addMinutesToTimeStr('09:00', 5)).toBe('09:05');

    const localNineZeroTwo = new Date(2026, 11, 31, 9, 2, 0).toISOString();
    const localNineTwelve = new Date(2026, 11, 31, 9, 12, 0).toISOString();
    expect(evaluateLateStatus(localNineZeroTwo, '09:05')).toBe('on_time');
    expect(evaluateLateStatus(localNineTwelve, '09:05')).toBe('late');

    let signedOutId = '';
    const attendees: Attendee[] = [
      {
        id: 'a1',
        sessionId: 's1',
        displayName: 'DOE, JOHN A',
        timestamp: localNineZeroTwo,
        attendanceStatus: 'on_time',
        gateLabel: 'Gate 1',
        entryMethod: 'scan',
      },
      {
        id: 'a2',
        sessionId: 's1',
        displayName: 'SMITH, JANE M',
        timestamp: localNineTwelve,
        checkOutTimestamp: new Date(2026, 11, 31, 10, 42, 0).toISOString(),
        durationMinutes: 90,
        attendanceStatus: 'late',
        gateLabel: 'Gate 2',
        entryMethod: 'nfc',
      },
    ];

    render(
      <AttendanceList
        attendees={attendees}
        includeUnitField={false}
        onUpdateAttendee={() => {}}
        onCheckOutAttendee={(id) => {
          signedOutId = id;
        }}
        onDeleteAttendee={() => {}}
        onUndoLastCheckIn={() => {}}
        canUndo={false}
      />
    );

    expect(screen.getByText('ON TIME')).toBeInTheDocument();
    expect(screen.getByText('LATE')).toBeInTheDocument();
    expect(screen.getByText('Gate 1')).toBeInTheDocument();
    expect(screen.getByText('Gate 2')).toBeInTheDocument();
    expect(screen.getAllByText('Scanned with NFC').length).toBeGreaterThan(0);
    expect(screen.getByText(/1h 30m/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Sign out DOE, JOHN A/i }));
    expect(signedOutId).toBe('a1');
  });

  it('5. supports Multi-Phone Gate scanning simultaneously (Gate 1 + Gate 2) in PhoneCompanionBridge', async () => {
    expect(sanitizeGateLabel('Gate 2 (North)!@#')).toBe('Gate 2 (North)#');

    const received: Array<{ displayName: string; gateLabel?: string }> = [];
    activeBridge = new PhoneCompanionBridge({
      distDir: '',
      onPhoneScan: (ev: { displayName: string; gateLabel?: string }) => received.push(ev),
      onStatusChange: () => {},
    });

    const st = await activeBridge.start();
    const baseUrl = `http://127.0.0.1:${st.httpPort}`;

    await fetch(`${baseUrl}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: st.pin, displayName: 'ADAMS, JOHN Q', gateLabel: 'Gate 1' }),
    });
    await fetch(`${baseUrl}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: st.pin, displayName: 'CONNOR, SARAH J', gateLabel: 'Gate 2' }),
    });

    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ displayName: 'ADAMS, JOHN Q', gateLabel: 'Gate 1' });
    expect(received[1]).toMatchObject({ displayName: 'CONNOR, SARAH J', gateLabel: 'Gate 2' });

    const finalStatus = activeBridge.getStatus();
    expect(finalStatus.activeGates).toHaveLength(2);
  });

  it('6. exports duration/late/gate columns to CSV/Excel and generates Completion Certificates view', () => {
    const session: TrainingSession = {
      id: 'cert-sess-1234',
      title: 'Annual Safety & Readiness',
      date: '2026-12-31',
      startTime: '09:00',
      lateCutoffTime: '09:05',
      instructor: 'Capt. Miller',
      location: 'Auditorium B',
      createdAt: '2026-12-31T08:00:00Z',
      exportFields: { includeUnit: false },
    };

    const attendees: Attendee[] = [
      {
        id: 'att-cert-1',
        sessionId: session.id,
        displayName: 'GAKURIA, MARTIN G',
        timestamp: '2026-12-31T09:01:00Z',
        checkOutTimestamp: '2026-12-31T11:01:00Z',
        durationMinutes: 120,
        attendanceStatus: 'on_time',
        gateLabel: 'Gate 1',
        entryMethod: 'nfc',
      },
    ];

    const csv = buildAttendanceCsv(session, attendees);
    expect(csv).toContain('Check-out Timestamp (ISO),Duration,Credit Hours,Attendance Status,Gate / Entrance');
    expect(csv).toContain('Scanned with NFC');
    expect(csv).toContain('2h,2.00 hrs,On-Time,Gate 1');

    const xls = buildAttendanceExcelXml(session, attendees);
    expect(xls).toContain('Scanned with NFC');
    expect(xls).toContain('2.00 hrs');
    expect(xls).toContain('Gate 1');

    window.print = vi.fn();
    render(
      <ExportView
        session={session}
        attendees={attendees}
        onReturnToSession={() => {}}
        onEndAndClearSession={() => {}}
      />
    );

    const certBtn = screen.getByRole('button', { name: /Print Certificates \(1\)/i });
    fireEvent.click(certBtn);
    expect(screen.getByText(/Certificate of Completion/i)).toBeInTheDocument();
    expect(screen.getByText('GAKURIA, MARTIN G')).toBeInTheDocument();
  });
});
