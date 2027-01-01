import React, { useEffect, useMemo, useState } from 'react';
import { TrainingSession, Attendee, formatEntryMethodExport } from '../types';
import { GoogleDriveInfo } from '../types/desktop';
import {
  buildAttendanceExcelXml,
  buildAttendanceTsvForSheets,
  parseRosterText,
  reconcileRoster,
} from '../services/rosterService';
import { formatCreditHours, formatDurationMinutes } from '../services/attendanceMetrics';
import {
  GOOGLE_APPS_SCRIPT_TEMPLATE,
  isValidGoogleSheetsWebhookUrl,
  syncFullRosterToGoogleSheet,
} from '../services/googleSheetsSyncService';
import {
  buildAttendanceCsv,
  downloadAttendanceFile,
  generateSafeExportFilename,
  shareAttendanceFile,
} from '../services/csvExport';
import {
  FileText,
  Share2,
  Download,
  Printer,
  Trash2,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ShieldAlert,
  CloudUpload,
  FolderOpen,
  Copy,
  ExternalLink,
  Award,
  RefreshCw,
} from 'lucide-react';

interface ExportViewProps {
  session: TrainingSession;
  attendees: Attendee[];
  onUpdateSession?: (patch: Partial<TrainingSession>) => void;
  onReturnToSession: () => void;
  onEndAndClearSession: () => void;
}

export const ExportView: React.FC<ExportViewProps> = ({
  session,
  attendees,
  onUpdateSession,
  onReturnToSession,
  onEndAndClearSession,
}) => {
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [exportSuccessNotice, setExportSuccessNotice] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  // Expected roster is held in memory only and never persisted
  const [expectedRoster, setExpectedRoster] = useState<string[]>([]);
  const [driveInfo, setDriveInfo] = useState<GoogleDriveInfo | null>(null);
  const [driveBusy, setDriveBusy] = useState(false);
  const [printMode, setPrintMode] = useState<'roster' | 'certificates'>('roster');
  const [webhookInput, setWebhookInput] = useState<string>(session.googleSheetsWebhookUrl || '');
  const [webhookBusy, setWebhookBusy] = useState(false);

  const onTimeCount = useMemo(
    () => attendees.filter((a) => a.attendanceStatus === 'on_time').length,
    [attendees]
  );
  const lateCount = useMemo(
    () => attendees.filter((a) => a.attendanceStatus === 'late').length,
    [attendees]
  );
  const signedOutCount = useMemo(
    () => attendees.filter((a) => Boolean(a.checkOutTimestamp)).length,
    [attendees]
  );

  const desktopBridge = typeof window !== 'undefined' ? window.desktopBridge : undefined;
  const isDesktop = Boolean(desktopBridge?.isDesktop);

  useEffect(() => {
    if (!desktopBridge?.getGoogleDriveInfo) return;
    desktopBridge
      .getGoogleDriveInfo()
      .then(setDriveInfo)
      .catch(() => {});
  }, [desktopBridge]);

  const reconciliation = useMemo(
    () => (expectedRoster.length > 0 ? reconcileRoster(expectedRoster, attendees) : undefined),
    [expectedRoster, attendees]
  );

  const handleRosterFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const names = parseRosterText(await file.text());
    setExpectedRoster(names);
    setExportSuccessNotice(
      names.length > 0 ? `Loaded ${names.length} expected names (memory only).` : null
    );
    if (names.length === 0) setShareError('No names found in that file. Use "LAST, FIRST" per line or Last,First columns.');
    e.target.value = '';
  };

  const handleExcelDownload = async () => {
    setShareError(null);
    const xlsName = generateSafeExportFilename(session, 'xls');
    const xml = buildAttendanceExcelXml(session, attendees, reconciliation);
    if (typeof window !== 'undefined' && window.desktopBridge?.saveCsvFile) {
      const res = await window.desktopBridge.saveCsvFile(xlsName, xml);
      if (res.saved) setExportSuccessNotice(`Saved Excel file to ${res.filePath || xlsName}.`);
      else if (res.error) setShareError(`Unable to save Excel file: ${res.error}`);
      return;
    }
    const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = xlsName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportSuccessNotice(`Downloaded ${xlsName} successfully.`);
  };

  const filename = generateSafeExportFilename(session, 'csv');
  const csvContent = buildAttendanceCsv(session, attendees);

  const handleShare = async () => {
    setShareError(null);
    const result = await shareAttendanceFile(filename, csvContent, session.title);
    if (result.shared) {
      setExportSuccessNotice('Export shared successfully via system sheet.');
    } else {
      if (result.error) {
        setShareError(`System sharing unavailable (${result.error}). Saving file instead.`);
      }
      await handleDownload();
    }
  };

  const handleDownload = async () => {
    setShareError(null);
    if (typeof window !== 'undefined' && window.desktopBridge?.saveCsvFile) {
      const saveResult = await window.desktopBridge.saveCsvFile(filename, csvContent);
      if (saveResult.saved) {
        setExportSuccessNotice(`Saved CSV to ${saveResult.filePath || filename}.`);
      } else if (saveResult.error) {
        setShareError(`Unable to save CSV: ${saveResult.error}`);
      }
      return;
    }
    downloadAttendanceFile(filename, csvContent);
    setExportSuccessNotice(`Downloaded ${filename} successfully.`);
  };

  const handleSaveToGoogleDrive = async (openDriveWeb: boolean = false) => {
    setShareError(null);
    setDriveBusy(true);
    const xlsName = generateSafeExportFilename(session, 'xls');
    const xml = buildAttendanceExcelXml(session, attendees, reconciliation);

    try {
      if (desktopBridge?.saveRosterToGoogleDrive) {
        const res = await desktopBridge.saveRosterToGoogleDrive({
          defaultFilename: xlsName,
          content: xml,
          openDriveWeb,
          revealInExplorer: true,
        });
        if (res.saved) {
          if (res.mode === 'drive_folder') {
            setExportSuccessNotice(
              `Saved roster directly to Office Google Drive: ${res.filePath || xlsName}`
            );
          } else {
            setExportSuccessNotice(
              `Saved ${xlsName} and opened Office Google Drive in your browser — drop the highlighted file into Drive.`
            );
          }
        } else if (res.error) {
          setShareError(`Google Drive save error: ${res.error}`);
        }
        return;
      }

      // Browser / Mobile fallback: download Excel workbook & open Google Drive in a new tab
      const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = xlsName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      window.open('https://drive.google.com/drive/my-drive', '_blank', 'noopener,noreferrer');
      setExportSuccessNotice(
        `Downloaded ${xlsName} and opened Office Google Drive — upload or drag the file into your Drive folder.`
      );
    } finally {
      setDriveBusy(false);
    }
  };

  const handleSelectDriveFolder = async () => {
    if (!desktopBridge?.selectGoogleDriveFolder) return;
    const updated = await desktopBridge.selectGoogleDriveFolder();
    setDriveInfo(updated);
    if (updated.activeFolder) {
      setExportSuccessNotice(`Pinned Office Google Drive folder: ${updated.activeFolder}`);
    }
  };

  const handleCopyForGoogleSheets = async () => {
    setShareError(null);
    const tsv = buildAttendanceTsvForSheets(session, attendees);
    try {
      await navigator.clipboard.writeText(tsv);
      if (desktopBridge?.openGoogleWorkspaceUrl) {
        await desktopBridge.openGoogleWorkspaceUrl('sheets');
      } else {
        window.open('https://sheets.google.com/create', '_blank', 'noopener,noreferrer');
      }
      setExportSuccessNotice(
        'Copied roster columns to clipboard and opened Google Sheets — press Ctrl+V in cell A1!'
      );
    } catch {
      setShareError('Could not copy automatically. Use Save to Office Google Drive above.');
    }
  };

  const handlePrint = (mode: 'roster' | 'certificates' = printMode) => {
    setPrintMode(mode);
    setTimeout(() => {
      window.print();
    }, 60);
  };

  const handleSavePdf = async (mode: 'roster' | 'certificates', toGoogleDrive = false) => {
    setShareError(null);
    setPrintMode(mode);

    // Give React one tick so #printable-roster switches between Sign-In Sheet vs Certificates
    await new Promise((r) => setTimeout(r, 80));

    if (desktopBridge?.savePdfFile) {
      const pdfName =
        mode === 'certificates'
          ? generateSafeExportFilename(session, 'pdf').replace(
              'training-attendance-',
              'training-certificates-'
            )
          : generateSafeExportFilename(session, 'pdf');

      const res = await desktopBridge.savePdfFile({
        defaultFilename: pdfName,
        landscape: mode === 'certificates',
        saveToGoogleDrive: toGoogleDrive,
      });

      if (res.saved) {
        setExportSuccessNotice(
          `Saved ${mode === 'certificates' ? 'Completion Certificates' : 'Official Sign-In Roster'} PDF to ${res.filePath || pdfName}.`
        );
      } else if (res.error) {
        setShareError(`PDF generation error: ${res.error}`);
      }
      return;
    }

    window.print();
  };

  const handleSyncWebhookNow = async () => {
    setShareError(null);
    const trimmed = webhookInput.trim();
    if (!isValidGoogleSheetsWebhookUrl(trimmed)) {
      setShareError(
        'Paste a valid Google Apps Script Web App URL (https://script.google.com/macros/s/.../exec).'
      );
      return;
    }
    onUpdateSession?.({ googleSheetsWebhookUrl: trimmed });
    setWebhookBusy(true);
    try {
      const res = await syncFullRosterToGoogleSheet(trimmed, session, attendees);
      if (res.ok) {
        setExportSuccessNotice(
          `Live-synced ${attendees.length} attendee row(s) to your Office Google Sheet! Future scans will auto-sync live.`
        );
      } else {
        setShareError(res.error || 'Could not sync to Google Sheets Web App.');
      }
    } finally {
      setWebhookBusy(false);
    }
  };

  return (
    <div className="export-view space-y-6">
      <div className="no-print flex items-center justify-between">
        <button
          type="button"
          onClick={onReturnToSession}
          className="btn btn-ghost text-xs px-2.5 py-1.5 flex items-center gap-1"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Session</span>
        </button>

        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Export &amp; Complete
        </span>
      </div>

      {exportSuccessNotice && (
        <div className="no-print p-3 bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 rounded-xl text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
          <span>{exportSuccessNotice}</span>
        </div>
      )}

      {shareError && (
        <div className="no-print p-3 bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 rounded-xl text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          <span>{shareError}</span>
        </div>
      )}

      {/* Export Summary Card */}
      <div className="no-print p-4 rounded-xl border border-border bg-card space-y-3">
        <div className="flex items-center gap-2 font-bold text-foreground">
          <FileText className="w-5 h-5 text-primary" />
          <span>Roster Export Summary</span>
        </div>

        {/* Semantic Definition List with resilient responsive layout */}
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <div className="p-3 rounded-lg bg-muted/50 border border-border/50 min-w-0">
            <dt className="text-[11px] font-medium text-muted-foreground mb-1">Session Title</dt>
            <dd className="font-semibold text-foreground break-words m-0">{session.title}</dd>
          </div>

          <div className="p-3 rounded-lg bg-muted/50 border border-border/50 min-w-0">
            <dt className="text-[11px] font-medium text-muted-foreground mb-1">Date</dt>
            <dd className="font-semibold text-foreground m-0">{session.date}</dd>
          </div>

          <div className="p-3 rounded-lg bg-muted/50 border border-border/50 min-w-0">
            <dt className="text-[11px] font-medium text-muted-foreground mb-1">Total Attendees</dt>
            <dd className="font-bold text-foreground text-sm m-0">{attendees.length}</dd>
          </div>

          <div className="p-3 rounded-lg bg-muted/50 border border-border/50 min-w-0">
            <dt className="text-[11px] font-medium text-muted-foreground mb-1">File Name</dt>
            <dd className="font-mono text-[11px] text-foreground break-all overflow-anywhere m-0" title={filename}>
              {filename}
            </dd>
          </div>
        </dl>

        <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 text-amber-900 dark:text-amber-200 text-xs">
          <strong>Privacy reminder:</strong> This exported file contains attendance records. Handle and distribute it strictly in compliance with your organizational policies.
        </div>
      </div>

      {/* Office Google Drive Export Card */}
      <div className="no-print p-4 rounded-xl border-2 border-primary/30 bg-primary/5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-foreground">
            <CloudUpload className="w-5 h-5 text-primary flex-shrink-0" />
            <span>Save Roster to Office Google Drive</span>
          </div>
          {isDesktop && (
            <button
              type="button"
              onClick={handleSelectDriveFolder}
              className="btn btn-outline text-xs py-1.5 px-2.5 flex items-center gap-1.5"
              title="Choose your synced Google Drive or Shared Drive folder"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>{driveInfo?.activeFolder ? 'Change Drive Folder' : 'Select Drive Folder'}</span>
            </button>
          )}
        </div>

        {isDesktop && (
          <p className="text-xs text-muted-foreground break-all">
            {driveInfo?.activeFolder ? (
              <>
                Target Drive Folder:{' '}
                <code className="font-mono text-foreground">{driveInfo.activeFolder}</code>
              </>
            ) : (
              'Tip: Select a synced Google Drive for Desktop folder (e.g. G:\\My Drive or Shared drives), or save & open Google Drive in your browser.'
            )}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            disabled={driveBusy}
            onClick={() => void handleSaveToGoogleDrive(false)}
            className="btn btn-primary py-3 text-xs font-semibold flex items-center justify-center gap-2 shadow-sm"
          >
            <CloudUpload className="w-4 h-4" />
            <span>
              {driveInfo?.activeFolder
                ? 'Save Directly to Google Drive'
                : 'Save & Open Office Google Drive'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopyForGoogleSheets()}
            className="btn btn-secondary py-3 text-xs font-semibold flex items-center justify-center gap-2"
          >
            <Copy className="w-4 h-4" />
            <span>Copy &amp; Open in Google Sheets</span>
          </button>
        </div>

        {isDesktop && driveInfo?.activeFolder && (
          <div className="space-y-2 pt-1 border-t border-primary/20">
            <label className="flex items-center justify-between gap-2 text-xs cursor-pointer">
              <span className="text-foreground font-medium">
                Auto-save roster to this Google Drive folder after every check-in / sign-out
              </span>
              <input
                type="checkbox"
                checked={Boolean(session.autoSaveGoogleDrive)}
                onChange={(e) => onUpdateSession?.({ autoSaveGoogleDrive: e.target.checked })}
                className="checkbox"
              />
            </label>
            <button
              type="button"
              disabled={driveBusy}
              onClick={() => void handleSaveToGoogleDrive(true)}
              className="btn btn-ghost w-full py-1.5 text-xs text-primary flex items-center justify-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Or upload to Office Google Drive in web browser</span>
            </button>
          </div>
        )}

        {/* Live Background Google Sheets Webhook Sync */}
        <div className="pt-2 border-t border-primary/20 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              Real-Time Office Google Sheet Auto-Sync (Webhook)
            </span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(GOOGLE_APPS_SCRIPT_TEMPLATE).catch(() => {});
                setExportSuccessNotice(
                  'Copied 18-line Google Apps Script! Paste into Google Sheet -> Extensions -> Apps Script -> Deploy as Web App.'
                );
              }}
              className="text-[11px] text-primary hover:underline font-medium"
            >
              Copy Google Sheet Script
            </button>
          </div>
          <div className="flex gap-2">
            <input
              type="url"
              aria-label="Google Sheets Apps Script Web App URL"
              placeholder="https://script.google.com/macros/s/.../exec"
              value={webhookInput}
              onChange={(e) => {
                setWebhookInput(e.target.value);
                if (!e.target.value.trim()) {
                  onUpdateSession?.({ googleSheetsWebhookUrl: undefined });
                }
              }}
              className="input flex-1 text-xs font-mono"
            />
            <button
              type="button"
              disabled={webhookBusy || !webhookInput.trim()}
              onClick={() => void handleSyncWebhookNow()}
              className="btn btn-primary text-xs px-3 flex items-center gap-1.5 flex-shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{webhookBusy ? 'Syncing...' : 'Enable & Sync'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Official PDF Sign-In Sheet & Individual Completion Certificates Card */}
      <div className="no-print p-4 rounded-xl border border-border bg-card space-y-3">
        <div className="flex items-center gap-2 font-bold text-foreground">
          <Award className="w-5 h-5 text-primary" />
          <span>Official PDF Sign-In Roster &amp; Completion Certificates</span>
        </div>
        <p className="text-xs text-muted-foreground">
          Generate an official printable PDF sign-in sheet (with instructor signature block, late/on-time tags, and check-out duration) or individual 1-per-page Training Completion Certificates.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleSavePdf('roster')}
            className="btn btn-secondary py-2.5 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            <Printer className="w-4 h-4" />
            <span>{isDesktop ? 'Save Official Roster PDF' : 'Print Official Roster PDF'}</span>
          </button>
          <button
            type="button"
            disabled={attendees.length === 0}
            onClick={() => void handleSavePdf('certificates')}
            className="btn btn-outline py-2.5 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            <Award className="w-4 h-4 text-primary" />
            <span>
              {isDesktop
                ? `Save Certificates PDF (${attendees.length})`
                : `Print Certificates (${attendees.length})`}
            </span>
          </button>
        </div>
      </div>

      {/* Optional expected roster reconciliation (memory only) */}
      <div className="no-print p-4 rounded-xl border border-border bg-card space-y-2">
        <label htmlFor="roster-import" className="text-xs font-semibold text-foreground block">
          Expected roster (optional) — find who is absent
        </label>
        <input
          id="roster-import"
          type="file"
          accept=".csv,.txt"
          onChange={handleRosterFile}
          className="text-xs w-full"
        />
        <p className="text-[11px] text-muted-foreground">
          Names only ("LAST, FIRST" per line or Last,First columns). Kept in memory, never saved; ID-number columns are ignored.
        </p>
        {reconciliation && (
          <div className="text-xs space-y-1" data-testid="roster-summary">
            <p>
              <strong>{reconciliation.present.length}</strong> of {expectedRoster.length} present ·{' '}
              <strong>{reconciliation.absent.length}</strong> absent ·{' '}
              <strong>{reconciliation.walkIns.length}</strong> walk-ins
            </p>
            {reconciliation.absent.length > 0 && (
              <p className="text-muted-foreground break-words">Absent: {reconciliation.absent.join('; ')}</p>
            )}
          </div>
        )}
      </div>
      <div className="no-print space-y-2">
        <button
          type="button"
          onClick={handleShare}
          className="btn btn-primary w-full py-3.5 text-sm font-semibold flex items-center justify-center gap-2 shadow-sm"
        >
          <Share2 className="w-4 h-4" />
          <span>Share File (System Share Sheet)</span>
        </button>

        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={handleDownload}
            className="btn btn-secondary py-3 text-xs font-medium flex items-center justify-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            <span>CSV</span>
          </button>

          <button
            type="button"
            onClick={handleExcelDownload}
            className="btn btn-secondary py-3 text-xs font-medium flex items-center justify-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            <span>Excel</span>
          </button>

          <button
            type="button"
            onClick={() => handlePrint('roster')}
            className="btn btn-outline py-3 text-xs font-medium flex items-center justify-center gap-1.5"
          >
            <Printer className="w-4 h-4" />
            <span>Print / PDF</span>
          </button>
        </div>

        <p className="text-[11px] text-center text-muted-foreground pt-1">
          For email: use system share sheet or download and attach in your approved mail client.
        </p>
      </div>

      {/* End Session Section */}
      <div className="no-print pt-4 border-t border-border">
        {showDeleteConfirm ? (
          <div className="p-4 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive space-y-3">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-sm">Permanently Clear Session Data?</p>
                <p className="text-xs mt-1 text-destructive/90">
                  Ensure you have downloaded or shared the attendance file before proceeding. All in-memory records and local storage will be erased.
                </p>
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="btn btn-ghost text-xs flex-1 py-2"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onEndAndClearSession}
                className="btn btn-destructive text-xs flex-1 py-2 font-bold"
              >
                Yes, Delete &amp; Reset
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowDeleteConfirm(true)}
            className="btn btn-outline border-destructive/30 text-destructive hover:bg-destructive/10 w-full py-3 text-xs font-medium flex items-center justify-center gap-2"
          >
            <Trash2 className="w-4 h-4" />
            <span>End Session &amp; Erase Records</span>
          </button>
        )}
      </div>

      {/* Clean Printable Roster OR Individual Completion Certificates (Print / PDF Engine) */}
      <div id="printable-roster" className="print-only p-6 bg-white text-black font-sans">
        {printMode === 'certificates' ? (
          <div>
            {attendees.map((a) => (
              <div
                key={a.id}
                className="certificate-page p-6 border-2 border-black flex flex-col justify-between text-center"
                style={{ marginBottom: '16px', padding: '40px 32px' }}
              >
                <div className="space-y-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-gray-600">
                    Official Training Record
                  </p>
                  <h1 className="text-3xl font-bold uppercase tracking-tight">
                    Certificate of Completion
                  </h1>
                  <p className="text-sm text-gray-600 pt-2">This certifies that</p>
                </div>

                <div className="py-6 space-y-3">
                  <p
                    className="text-2xl font-mono font-bold uppercase border-b-2 border-black inline-block px-4 pb-1"
                    style={{ minWidth: '320px' }}
                  >
                    {a.displayName}
                  </p>
                  <p className="text-sm text-gray-600 pt-2">has attended and completed</p>
                  <h2 className="text-xl font-bold">{session.title}</h2>
                  <p className="text-xs text-gray-600">
                    Date: <strong>{session.date}</strong>
                    {session.location ? ` • Location: ${session.location}` : ''}
                    {a.durationMinutes !== undefined
                      ? ` • Credit Duration: ${formatDurationMinutes(a.durationMinutes)} (${formatCreditHours(a.durationMinutes)})`
                      : ''}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-6 pt-4 text-xs text-left">
                  <div className="border-t border-black pt-2">
                    <strong>Instructor / Certifying Official:</strong>{' '}
                    {session.instructor || '________________________'}
                  </div>
                  <div className="border-t border-black pt-2">
                    <strong>Authorized Signature &amp; Date:</strong> ________________________
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="border-b-2 border-black pb-4 mb-4">
              <h1 className="text-2xl font-bold uppercase">{session.title}</h1>
              <div className="grid grid-cols-2 gap-2 text-sm mt-2">
                <div>
                  <strong>Date:</strong> {session.date}{' '}
                  {session.startTime ? `at ${session.startTime}` : ''}
                  {session.lateCutoffTime ? ` (Late Cutoff: ${session.lateCutoffTime})` : ''}
                </div>
                <div>
                  <strong>Instructor:</strong> {session.instructor || 'N/A'}
                </div>
                <div>
                  <strong>Location:</strong> {session.location || 'N/A'}
                </div>
                <div>
                  <strong>Total Attendees:</strong> {attendees.length}
                  {session.lateCutoffTime ? ` (${onTimeCount} On-Time, ${lateCount} Late)` : ''}
                  {signedOutCount > 0 ? ` • ${signedOutCount} Signed Out` : ''}
                </div>
              </div>
            </div>

            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-black font-bold">
                  <th className="py-2 px-1 w-10">#</th>
                  <th className="py-2 px-2">Attendee Name</th>
                  <th className="py-2 px-2">Check-In</th>
                  <th className="py-2 px-2">Check-Out / Duration</th>
                  <th className="py-2 px-2">Status / Gate</th>
                  {session.exportFields.includeUnit && <th className="py-2 px-2">Unit</th>}
                  <th className="py-2 px-2 w-32">Signature / Initial</th>
                </tr>
              </thead>
              <tbody>
                {attendees.map((a, i) => (
                  <tr key={a.id} className="border-b border-gray-300">
                    <td className="py-2 px-1 font-mono">{i + 1}</td>
                    <td className="py-2 px-2 font-semibold">{a.displayName}</td>
                    <td className="py-2 px-2 font-mono text-gray-600">
                      {new Date(a.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="py-2 px-2 font-mono text-gray-600">
                      {a.checkOutTimestamp
                        ? `${new Date(a.checkOutTimestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })} (${formatDurationMinutes(a.durationMinutes)})`
                        : '-'}
                    </td>
                    <td className="py-2 px-2">
                      {[
                        a.attendanceStatus === 'late'
                          ? 'LATE'
                          : a.attendanceStatus === 'on_time'
                            ? 'ON TIME'
                            : null,
                        a.gateLabel || null,
                        a.entryMethod === 'nfc'
                          ? 'Scanned with NFC'
                          : !a.gateLabel
                            ? formatEntryMethodExport(a.entryMethod)
                            : null,
                      ]
                        .filter(Boolean)
                        .join(' • ')}
                    </td>
                    {session.exportFields.includeUnit && (
                      <td className="py-2 px-2">{a.unit || '-'}</td>
                    )}
                    <td className="py-2 px-2 border-l border-gray-200"></td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Official Instructor Certification & Signature Block */}
            <div className="grid grid-cols-2 gap-6 mt-8 pt-4 border-t border-black text-xs">
              <div>
                <p className="font-bold">Instructor / Facilitator Printed Name:</p>
                <p className="mt-3 border-b border-gray-500 pb-1">
                  {session.instructor || '\u00A0'}
                </p>
              </div>
              <div>
                <p className="font-bold">Certifying Signature &amp; Date:</p>
                <p className="mt-3 border-b border-gray-500 pb-1">&nbsp;</p>
              </div>
            </div>

            <div className="mt-8 text-[10px] text-gray-500 text-center border-t border-gray-300 pt-2">
              Generated locally with Check-in &bull; Developed by Guru &bull; Session ID:{' '}
              {session.id}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
