import React, { useState } from 'react';
import { TrainingSession } from '../types';
import { addMinutesToTimeStr } from '../services/attendanceMetrics';
import { Calendar, Clock, MapPin, User, ArrowLeft, ArrowRight, ShieldAlert } from 'lucide-react';

interface SessionSetupProps {
  onSessionCreated: (session: TrainingSession) => void;
  onCancel: () => void;
}

export const SessionSetup: React.FC<SessionSetupProps> = ({ onSessionCreated, onCancel }) => {
  const today = new Date().toISOString().split('T')[0];

  const [title, setTitle] = useState(`Training Check-In (${today})`);
  const [date, setDate] = useState(today);
  const [startTime, setStartTime] = useState('');
  const [lateCutoffTime, setLateCutoffTime] = useState('');
  const [enableCheckOutMode, setEnableCheckOutMode] = useState(false);
  const [instructor, setInstructor] = useState('');
  const [location, setLocation] = useState('');
  const [includeUnit, setIncludeUnit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!title.trim()) {
      setError('Training title is required.');
      return;
    }

    if (!date.trim()) {
      setError('Training date is required.');
      return;
    }

    // Application-generated UUID v4
    const sessionId = crypto.randomUUID();

    const newSession: TrainingSession = {
      id: sessionId,
      title: title.trim(),
      date: date.trim(),
      startTime: startTime.trim() || undefined,
      lateCutoffTime: lateCutoffTime.trim() || undefined,
      enableCheckOutMode,
      instructor: instructor.trim() || undefined,
      location: location.trim() || undefined,
      createdAt: new Date().toISOString(),
      exportFields: {
        includeUnit,
      },
    };

    onSessionCreated(newSession);
  };

  return (
    <div className="session-setup space-y-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onCancel}
          aria-label="Back to welcome"
          className="btn btn-ghost p-2 rounded-lg"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h2 className="text-xl font-bold text-foreground">Create Training Session</h2>
          <p className="text-xs text-muted-foreground">Setup session metadata for attendance export</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-3 text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-lg flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Title */}
        <div>
          <label htmlFor="session-title" className="block text-sm font-semibold text-foreground mb-1">
            Training Title <span className="text-destructive">*</span>
          </label>
          <input
            id="session-title"
            type="text"
            required
            placeholder="e.g., Annual Cyber Awareness Challenge"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setError(null);
            }}
            className="input w-full"
          />
        </div>

        {/* Date & Start Time */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="session-date" className="block text-sm font-semibold text-foreground mb-1">
              Date <span className="text-destructive">*</span>
            </label>
            <div className="relative">
              <input
                id="session-date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="input w-full pl-9"
              />
              <Calendar className="w-4 h-4 absolute left-3 top-3 text-muted-foreground pointer-events-none" />
            </div>
          </div>

          <div>
            <label htmlFor="session-time" className="block text-sm font-medium text-foreground mb-1">
              Start Time (Optional)
            </label>
            <div className="relative">
              <input
                id="session-time"
                type="time"
                value={startTime}
                onChange={(e) => {
                  const val = e.target.value;
                  setStartTime(val);
                  if (val && !lateCutoffTime) {
                    setLateCutoffTime(addMinutesToTimeStr(val, 5));
                  }
                }}
                className="input w-full pl-9"
              />
              <Clock className="w-4 h-4 absolute left-3 top-3 text-muted-foreground pointer-events-none" />
            </div>
          </div>
        </div>

        {/* Late Arrival Cutoff Time */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor="session-late-cutoff" className="block text-sm font-medium text-foreground">
              Late Arrival Cutoff Time (Optional)
            </label>
            {startTime && (
              <div className="flex items-center gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => setLateCutoffTime(addMinutesToTimeStr(startTime, 5))}
                  className="text-primary hover:underline px-1"
                >
                  +5m grace
                </button>
                <button
                  type="button"
                  onClick={() => setLateCutoffTime(addMinutesToTimeStr(startTime, 15))}
                  className="text-primary hover:underline px-1"
                >
                  +15m grace
                </button>
              </div>
            )}
          </div>
          <div className="relative">
            <input
              id="session-late-cutoff"
              type="time"
              value={lateCutoffTime}
              onChange={(e) => setLateCutoffTime(e.target.value)}
              className="input w-full pl-9"
            />
            <Clock className="w-4 h-4 absolute left-3 top-3 text-muted-foreground pointer-events-none" />
          </div>
          <p className="text-[11px] text-muted-foreground mt-1">
            Check-ins after this time are automatically tagged <strong>LATE</strong> (earlier/equal tagged <strong>ON TIME</strong>).
          </p>
        </div>

        {/* Instructor */}
        <div>
          <label htmlFor="session-instructor" className="block text-sm font-medium text-foreground mb-1">
            Instructor / Facilitator (Optional)
          </label>
          <div className="relative">
            <input
              id="session-instructor"
              type="text"
              placeholder="e.g., Capt. Miller"
              value={instructor}
              onChange={(e) => setInstructor(e.target.value)}
              className="input w-full pl-9"
            />
            <User className="w-4 h-4 absolute left-3 top-3 text-muted-foreground pointer-events-none" />
          </div>
        </div>

        {/* Location */}
        <div>
          <label htmlFor="session-location" className="block text-sm font-medium text-foreground mb-1">
            Location / Classroom (Optional)
          </label>
          <div className="relative">
            <input
              id="session-location"
              type="text"
              placeholder="e.g., Bldg 400 Auditorium"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="input w-full pl-9"
            />
            <MapPin className="w-4 h-4 absolute left-3 top-3 text-muted-foreground pointer-events-none" />
          </div>
        </div>

        {/* Review Export Fields & Check-Out Mode */}
        <div className="pt-2 border-t border-border space-y-2.5">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1">
            Attendance &amp; Retention Options
          </p>
          <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-border bg-card cursor-pointer">
            <div className="text-xs pr-2">
              <span className="font-semibold block text-foreground mb-0.5">
                Enable Check-Out &amp; Duration Tracking (2nd Scan = Sign-Out)
              </span>
              <span className="text-muted-foreground block leading-relaxed">
                Scanning an attendee a second time records their Sign-Out time and calculates total training duration / credit hours. (You can also toggle this live at the end of class.)
              </span>
            </div>
            <input
              type="checkbox"
              checked={enableCheckOutMode}
              onChange={(e) => setEnableCheckOutMode(e.target.checked)}
              className="checkbox w-5 h-5 flex-shrink-0 mt-0.5"
            />
          </label>
          <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-border bg-card cursor-pointer">
            <div className="text-xs pr-2">
              <span className="font-semibold block text-foreground mb-0.5">Include Unit / Organization field</span>
              <span className="text-muted-foreground block leading-relaxed">
                By default, only Display Name, Check-in Time, and Entry Method are retained. Check this if your roster requires unit/branch.
              </span>
            </div>
            <input
              type="checkbox"
              checked={includeUnit}
              onChange={(e) => setIncludeUnit(e.target.checked)}
              className="checkbox w-5 h-5 flex-shrink-0 mt-0.5"
            />
          </label>
        </div>

        <button
          type="submit"
          className="btn btn-primary w-full py-3.5 text-base font-semibold flex items-center justify-center gap-2 mt-4"
        >
          <span>Continue to Scanner</span>
          <ArrowRight className="w-5 h-5" />
        </button>
      </form>
    </div>
  );
};

