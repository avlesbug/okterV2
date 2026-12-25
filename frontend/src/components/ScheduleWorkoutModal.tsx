import { useEffect, useState, type FormEvent } from 'react';
import { CalendarPlus, Loader2, Repeat, X } from 'lucide-react';
import {
  api,
  type GarminWorkoutSummary,
  type LocalTemplate,
  type RecurrenceType,
  type WorkoutSchedule,
} from '../api/client';
import { NumericInput } from './NumericInput';

export interface SchedulableTarget {
  title: string;
  sport_type: string;
  garmin_workout_id?: number | null;
  template_id?: number | null;
}

interface Props {
  open: boolean;
  initialTarget: SchedulableTarget | null;
  defaultDate?: string | null;
  garminWorkouts: GarminWorkoutSummary[];
  localTemplates: LocalTemplate[];
  onClose: () => void;
  onScheduled: (sched: WorkoutSchedule) => void;
}

const WEEKDAYS = [
  { idx: 0, label: 'Mon' },
  { idx: 1, label: 'Tue' },
  { idx: 2, label: 'Wed' },
  { idx: 3, label: 'Thu' },
  { idx: 4, label: 'Fri' },
  { idx: 5, label: 'Sat' },
  { idx: 6, label: 'Sun' },
];

function todayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function ScheduleWorkoutModal({
  open,
  initialTarget,
  defaultDate,
  garminWorkouts,
  localTemplates,
  onClose,
  onScheduled,
}: Props) {
  const [selectedChoice, setSelectedChoice] = useState<string>('');
  const [customTitle, setCustomTitle] = useState('');
  const [recurrence, setRecurrence] = useState<RecurrenceType>('weekly');
  const [startDate, setStartDate] = useState(todayIso());
  const [endDate, setEndDate] = useState('');
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [intervalDays, setIntervalDays] = useState(3);
  const [dayOfMonth, setDayOfMonth] = useState(new Date().getDate());
  const [syncToGarmin, setSyncToGarmin] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const today = todayIso();
    const initialDate =
      defaultDate && /^\d{4}-\d{2}-\d{2}$/.test(defaultDate) && defaultDate >= today ? defaultDate : today;
    setStartDate(initialDate);
    setEndDate('');
    setRecurrence('weekly');
    setWeekdays([]);
    setIntervalDays(3);
    setDayOfMonth(Number(initialDate.slice(8, 10)) || new Date().getDate());
    setSyncToGarmin(true);

    if (initialTarget?.garmin_workout_id) {
      setSelectedChoice(`garmin:${initialTarget.garmin_workout_id}`);
      setCustomTitle(initialTarget.title);
    } else if (initialTarget?.template_id) {
      setSelectedChoice(`local:${initialTarget.template_id}`);
      setCustomTitle(initialTarget.title);
    } else if (garminWorkouts.length > 0) {
      const firstStrength =
        garminWorkouts.find((w) => w.sport_type === 'strength_training') ?? garminWorkouts[0];
      setSelectedChoice(`garmin:${firstStrength.garmin_workout_id}`);
      setCustomTitle(firstStrength.name);
    } else if (localTemplates.length > 0) {
      setSelectedChoice(`local:${localTemplates[0].id}`);
      setCustomTitle(localTemplates[0].name);
    } else {
      setSelectedChoice('custom');
      setCustomTitle('Strength Workout');
    }
  }, [open, initialTarget, garminWorkouts, localTemplates]);

  if (!open) return null;

  function resolveTarget(): SchedulableTarget {
    if (selectedChoice.startsWith('garmin:')) {
      const id = Number(selectedChoice.slice(7));
      const found = garminWorkouts.find((w) => w.garmin_workout_id === id);
      return {
        title: found?.name ?? initialTarget?.title ?? 'Garmin Workout',
        sport_type: found?.sport_type ?? initialTarget?.sport_type ?? 'strength_training',
        garmin_workout_id: id,
        template_id: null,
      };
    }
    if (selectedChoice.startsWith('local:')) {
      const id = Number(selectedChoice.slice(6));
      const found = localTemplates.find((t) => t.id === id);
      return {
        title: found?.name ?? initialTarget?.title ?? 'Strength Routine',
        sport_type: found?.sport_type ?? initialTarget?.sport_type ?? 'strength_training',
        garmin_workout_id: null,
        template_id: id,
      };
    }
    return {
      title: customTitle.trim() || 'Strength Workout',
      sport_type: 'strength_training',
      garmin_workout_id: null,
      template_id: null,
    };
  }

  function toggleWeekday(dayIdx: number) {
    setWeekdays((prev) =>
      prev.includes(dayIdx) ? prev.filter((d) => d !== dayIdx) : [...prev, dayIdx].sort((a, b) => a - b),
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const today = todayIso();
    if (!startDate || startDate < today) {
      setError('Cannot schedule workouts for dates in the past.');
      return;
    }
    if (recurrence !== 'once' && endDate && endDate < startDate) {
      setError('End date cannot be before start date.');
      return;
    }
    if (recurrence === 'weekly' && weekdays.length === 0) {
      setError('Select at least one day of the week.');
      return;
    }
    setSaving(true);
    setError(null);
    const target = resolveTarget();

    try {
      const created = await api.createSchedule({
        title: target.title,
        sport_type: target.sport_type,
        garmin_workout_id: target.garmin_workout_id ?? null,
        template_id: target.template_id ?? null,
        recurrence_type: recurrence,
        start_date: startDate,
        end_date: recurrence !== 'once' && endDate ? endDate : null,
        weekdays: recurrence === 'weekly' ? weekdays : null,
        interval_days: recurrence === 'every_x_days' ? intervalDays : null,
        day_of_month: recurrence === 'monthly' ? dayOfMonth : null,
        sync_to_garmin: Boolean(target.garmin_workout_id) && syncToGarmin,
      });
      onScheduled(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not schedule workout');
    } finally {
      setSaving(false);
    }
  }

  const currentTarget = resolveTarget();

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800">
          <h3 className="font-bold text-base text-white flex items-center gap-2">
            <CalendarPlus className="w-5 h-5 text-emerald-400" /> Schedule Workout
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4 flex-1">
          {/* Workout Selector (split into Strength & Cardio) */}
          {(() => {
            const strengthLocal = localTemplates.filter((t) => t.sport_type === 'strength_training');
            const strengthGarmin = garminWorkouts.filter((w) => w.sport_type === 'strength_training');
            const cardioLocal = localTemplates.filter((t) => t.sport_type !== 'strength_training');
            const cardioGarmin = garminWorkouts.filter((w) => w.sport_type !== 'strength_training');
            return (
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">Workout</label>
                <select
                  value={selectedChoice}
                  onChange={(e) => setSelectedChoice(e.target.value)}
                  className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500"
                >
                  {(strengthLocal.length > 0 || strengthGarmin.length > 0) && (
                    <optgroup label="Strength">
                      {strengthLocal.map((t) => (
                        <option key={`local:${t.id}`} value={`local:${t.id}`}>
                          {t.name} (Routine)
                        </option>
                      ))}
                      {strengthGarmin.map((w) => (
                        <option key={`garmin:${w.garmin_workout_id}`} value={`garmin:${w.garmin_workout_id}`}>
                          {w.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {(cardioLocal.length > 0 || cardioGarmin.length > 0) && (
                    <optgroup label="Cardio">
                      {cardioLocal.map((t) => (
                        <option key={`local:${t.id}`} value={`local:${t.id}`}>
                          {t.name}
                        </option>
                      ))}
                      {cardioGarmin.map((w) => (
                        <option key={`garmin:${w.garmin_workout_id}`} value={`garmin:${w.garmin_workout_id}`}>
                          {w.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="custom">Custom / Blank Workout</option>
                </select>
              </div>
            );
          })()}

          {selectedChoice === 'custom' && (
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">Workout Title</label>
              <input
                type="text"
                required
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder="e.g. Legs & Core"
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          {/* Recurrence Type Selector */}
          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5 flex items-center gap-1.5">
              <Repeat className="w-3.5 h-3.5 text-emerald-400" /> Repeat
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {(
                [
                  ['weekly', 'Weekly'],
                  ['once', 'Single Date'],
                  ['every_x_days', 'Every X Days'],
                  ['monthly', 'Monthly'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRecurrence(key)}
                  className={`py-2.5 px-2 rounded-xl text-xs font-semibold border transition ${
                    recurrence === key
                      ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Start Date / Single Date */}
          <div className={recurrence !== 'once' ? 'grid grid-cols-2 gap-3' : ''}>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                {recurrence === 'once' ? 'Date' : 'Start Date'}
              </label>
              <input
                type="date"
                required
                min={todayIso()}
                value={startDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setStartDate(val);
                  if (val) {
                    if (endDate && endDate < val) setEndDate(val);
                    const dom = Number(val.slice(8, 10));
                    if (dom >= 1 && dom <= 31) setDayOfMonth(dom);
                  }
                }}
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>

            {recurrence !== 'once' && (
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">End Date (optional)</label>
                <input
                  type="date"
                  min={startDate >= todayIso() ? startDate : todayIso()}
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            )}
          </div>

          {/* Weekly Day Picker */}
          {recurrence === 'weekly' && (
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-2">Repeat on days</label>
              <div className="grid grid-cols-7 gap-1.5">
                {WEEKDAYS.map((d) => {
                  const active = weekdays.includes(d.idx);
                  return (
                    <button
                      key={d.idx}
                      type="button"
                      onClick={() => toggleWeekday(d.idx)}
                      className={`py-2.5 rounded-xl text-xs font-semibold border transition ${
                        active
                          ? 'bg-emerald-500 text-zinc-950 border-emerald-400'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Every X Days */}
          {recurrence === 'every_x_days' && (
            <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-white">Repeat interval</div>
                <div className="text-[11px] text-zinc-500">e.g. every 2, 3, or 4 days</div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-zinc-400">Every</span>
                <NumericInput
                  min={1}
                  max={365}
                  value={intervalDays}
                  onChange={(v) => setIntervalDays(Math.max(1, Math.round(v)))}
                  className="w-16 rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-2 text-center text-sm font-bold text-white tabular-nums focus:outline-none focus:border-emerald-500"
                />
                <span className="text-xs text-zinc-400">days</span>
              </div>
            </div>
          )}

          {/* Monthly Day-of-Month */}
          {recurrence === 'monthly' && (
            <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-white">Day of month</div>
                  <div className="text-[11px] text-zinc-500">Shorter months clamp to the last day</div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-400">Day</span>
                  <NumericInput
                    min={1}
                    max={31}
                    value={dayOfMonth}
                    onChange={(v) => setDayOfMonth(Math.min(31, Math.max(1, Math.round(v))))}
                    className="w-16 rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-2 text-center text-sm font-bold text-white tabular-nums focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Garmin Calendar Sync (single-date or rolling 4-week recurring) */}
          {currentTarget.garmin_workout_id && (
            <label className="flex items-center justify-between gap-3 rounded-2xl bg-zinc-950 border border-zinc-800 px-4 py-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-white">Sync to Garmin Connect calendar</div>
                <div className="text-[11px] text-zinc-500">
                  {recurrence === 'once'
                    ? 'Adds this date to your Garmin Connect calendar & watch'
                    : 'Pushes the next 4 weeks to Garmin & auto-tops up as you open Økter'}
                </div>
              </div>
              <input
                type="checkbox"
                checked={syncToGarmin}
                onChange={(e) => setSyncToGarmin(e.target.checked)}
                className="w-4 h-4 accent-emerald-500 shrink-0"
              />
            </label>
          )}

          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">{error}</div>
          )}

          <button
            type="submit"
            disabled={saving || (recurrence === 'weekly' && weekdays.length === 0)}
            className="w-full py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Save Schedule
          </button>
        </form>
      </div>
    </div>
  );
}
