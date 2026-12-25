import { useEffect, useState } from 'react';
import {
  Calendar as CalendarIcon,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  type CalendarItem,
  type GarminWorkoutDraft,
  type GarminWorkoutSummary,
  type LocalTemplate,
  type TemplateBlock,
  type WorkoutDetail,
  type WorkoutSchedule,
} from '../api/client';
import { ExercisePickerModal } from '../components/ExercisePickerModal';
import { GarminWorkoutBuilderModal } from '../components/GarminWorkoutBuilderModal';
import { ScheduleWorkoutModal, type SchedulableTarget } from '../components/ScheduleWorkoutModal';
import { clearHomeDashboardCache } from './HomePage';

interface Props {
  onStartSession: (opts: {
    garmin_workout_id?: number;
    template_id?: number;
    name?: string;
    scheduled_date?: string;
  }) => Promise<void>;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function formatDurationShort(sec?: number | null): string {
  if (!sec || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDistanceShort(meters?: number | null): string {
  if (!meters || meters <= 0) return '—';
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${Number.isInteger(km) ? km : km.toFixed(2)} km`;
  }
  return `${Math.round(meters)} m`;
}

export function WorkoutsPage({ onStartSession }: Props) {
  const [tab, setTab] = useState<'garmin' | 'calendar' | 'templates'>('garmin');
  const [sportFilter, setSportFilter] = useState<'all' | 'strength' | 'cardio'>('all');
  const [search, setSearch] = useState('');
  const [allGarminWorkouts, setAllGarminWorkouts] = useState<GarminWorkoutSummary[]>([]);
  const [localTemplates, setLocalTemplates] = useState<LocalTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Calendar & Schedules state
  const now = new Date();
  const [calYear, setCalYear] = useState(now.getFullYear());
  const [calMonth, setCalMonth] = useState(now.getMonth() + 1);
  const [calItems, setCalItems] = useState<CalendarItem[]>([]);
  const [schedules, setSchedules] = useState<WorkoutSchedule[]>([]);
  const [calLoading, setCalLoading] = useState(false);
  const [syncingGarminSchedules, setSyncingGarminSchedules] = useState(false);
  const [deletingScheduleId, setDeletingScheduleId] = useState<number | null>(null);
  const [deletingCalendarKey, setDeletingCalendarKey] = useState<string | null>(null);
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleTarget, setScheduleTarget] = useState<SchedulableTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Detail preview modal
  const [detail, setDetail] = useState<WorkoutDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [starting, setStarting] = useState(false);

  // New local template modal
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplBlocks, setTplBlocks] = useState<TemplateBlock[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);

  // Garmin Connect workout builder modal (create & edit)
  const [garminBuilderOpen, setGarminBuilderOpen] = useState(false);
  const [garminBuilderDraft, setGarminBuilderDraft] = useState<GarminWorkoutDraft | null>(null);
  const [deletingGarmin, setDeletingGarmin] = useState(false);

  async function loadWorkouts() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listWorkouts('all');
      setAllGarminWorkouts(res.garmin_workouts);
      setLocalTemplates(res.local_templates);
      if (res.garmin_error) setError(res.garmin_error);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workouts');
    } finally {
      setLoading(false);
    }
  }

  async function loadCalendar(y: number, m: number) {
    setCalLoading(true);
    try {
      const [res, schedList] = await Promise.all([api.calendar(y, m), api.listSchedules().catch(() => [])]);
      setCalItems(res.items);
      setSchedules(schedList);
    } catch {
      setCalItems([]);
    } finally {
      setCalLoading(false);
    }
  }

  function openScheduleModal(target: SchedulableTarget | null) {
    setScheduleTarget(target);
    setScheduleModalOpen(true);
  }

  useEffect(() => {
    loadWorkouts();
  }, []);

  useEffect(() => {
    if (tab === 'calendar') {
      loadCalendar(calYear, calMonth);
    }
  }, [tab, calYear, calMonth]);

  async function openGarminDetail(id: number) {
    setDetailLoading(true);
    setDetail(null);
    try {
      const d = await api.garminWorkoutDetail(id);
      setDetail(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load workout detail');
    } finally {
      setDetailLoading(false);
    }
  }

  async function openLocalDetail(id: number) {
    setDetailLoading(true);
    setDetail(null);
    try {
      const d = await api.localTemplateDetail(id);
      setDetail(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load template');
    } finally {
      setDetailLoading(false);
    }
  }

  async function startWorkout(opts: {
    garmin_workout_id?: number;
    template_id?: number;
    name?: string;
    scheduled_date?: string;
  }) {
    setStarting(true);
    try {
      await onStartSession(opts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start workout');
      setStarting(false);
    }
  }

  async function saveNewTemplate() {
    if (!tplName.trim() || tplBlocks.length === 0) return;
    try {
      await api.createTemplate({ name: tplName.trim(), sport_type: 'strength_training', blocks: tplBlocks });
      setCreatingTemplate(false);
      setTplName('');
      setTplBlocks([]);
      await loadWorkouts();
      setTab('templates');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save template');
    }
  }

  const garminWorkouts = allGarminWorkouts.filter((w) => {
    if (sportFilter === 'strength') return w.sport_type === 'strength_training';
    if (sportFilter === 'cardio') return w.sport_type !== 'strength_training';
    return true;
  });

  const filteredGarmin = garminWorkouts.filter((w) =>
    search.trim() ? w.name.toLowerCase().includes(search.toLowerCase()) : true,
  );
  const strengthList = filteredGarmin.filter((w) => w.sport_type === 'strength_training');
  const cardioList = filteredGarmin.filter((w) => w.sport_type !== 'strength_training');

  async function handleDeleteScheduleRule(scheduleId: number, title: string) {
    if (
      !window.confirm(
        `Delete schedule "${title}"? This will also remove its upcoming workouts from your calendar and Garmin Connect.`,
      )
    ) {
      return;
    }
    setDeletingScheduleId(scheduleId);
    setError(null);
    setNotice(null);
    try {
      const res = await api.deleteSchedule(scheduleId);
      clearHomeDashboardCache();
      if (res.warning) {
        setError(res.warning);
      } else if (res.garmin_unscheduled && res.garmin_unscheduled > 0) {
        setNotice(
          `Deleted "${title}" and removed ${res.garmin_unscheduled} upcoming workout${res.garmin_unscheduled === 1 ? '' : 's'} from Garmin Connect.`,
        );
      } else {
        setNotice(`Deleted schedule "${title}".`);
      }
      await loadCalendar(calYear, calMonth);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete schedule');
    } finally {
      setDeletingScheduleId(null);
    }
  }

  async function handleRemoveCalendarItem(item: CalendarItem) {
    if (item.source === 'okter' && item.schedule_id) {
      await handleDeleteScheduleRule(item.schedule_id, item.title);
      return;
    }
    if (item.source === 'garmin' && typeof item.id === 'number') {
      if (!window.confirm(`Remove "${item.title}" on ${item.date} from your Garmin calendar?`)) {
        return;
      }
      const key = `${item.id}-${item.date}`;
      setDeletingCalendarKey(key);
      setError(null);
      setNotice(null);
      try {
        await api.unscheduleGarminCalendarItem(item.id);
        clearHomeDashboardCache();
        setNotice(`Removed "${item.title}" (${item.date}) from Garmin calendar.`);
        await loadCalendar(calYear, calMonth);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not remove workout from Garmin calendar');
      } finally {
        setDeletingCalendarKey(null);
      }
    }
  }

  function shiftMonth(delta: number) {
    let m = calMonth + delta;
    let y = calYear;
    if (m < 1) {
      m = 12;
      y -= 1;
    } else if (m > 12) {
      m = 1;
      y += 1;
    }
    setCalYear(y);
    setCalMonth(m);
  }

  return (
    <div className="space-y-4 pb-28">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight text-white">Workouts</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openScheduleModal(null)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-emerald-500/40 text-emerald-300 text-xs font-semibold"
          >
            <CalendarPlus className="w-4 h-4" /> Schedule
          </button>
          <button
            type="button"
            onClick={() => {
              if (tab === 'templates') {
                setCreatingTemplate(true);
              } else {
                setGarminBuilderDraft(null);
                setGarminBuilderOpen(true);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500 text-zinc-950 text-xs font-semibold"
          >
            <Plus className="w-4 h-4" /> {tab === 'templates' ? 'New Routine' : 'New Workout'}
          </button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="grid grid-cols-3 p-1 rounded-2xl bg-zinc-900 border border-zinc-800 text-xs font-semibold">
        {(
          [
            ['garmin', `Garmin (${allGarminWorkouts.length})`],
            ['calendar', 'Calendar'],
            ['templates', `My Routines (${localTemplates.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`py-2.5 rounded-xl transition ${
              tab === key ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {notice && (
        <div className="rounded-2xl bg-emerald-500/10 border border-emerald-500/30 p-3.5 text-xs text-emerald-300">
          {notice}
        </div>
      )}

      {error && (
        <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3.5 text-xs text-red-300">{error}</div>
      )}

      {/* Garmin Workouts Tab */}
      {tab === 'garmin' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            {(
              [
                ['all', 'All'],
                ['strength', 'Strength'],
                ['cardio', 'Cardio'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setSportFilter(k)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition ${
                  sportFilter === k
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter Garmin workouts..."
              className="w-full rounded-xl bg-zinc-900 border border-zinc-800 pl-10 pr-4 py-2.5 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

          {loading ? (
            <div className="py-12 text-center text-sm text-zinc-400 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading Garmin workouts...
            </div>
          ) : filteredGarmin.length === 0 ? (
            <div className="rounded-2xl bg-zinc-900 border border-zinc-800 p-6 text-center text-sm text-zinc-400">
              No Garmin workouts found. Connect Garmin in Settings or change your filter.
            </div>
          ) : (
            <div className="space-y-4">
              {(
                [
                  ['Strength', strengthList],
                  ['Cardio', cardioList],
                ] as const
              )
                .filter(([, list]) => list.length > 0)
                .map(([sectionTitle, list]) => (
                  <div key={sectionTitle} className="space-y-2">
                    <div className="px-1 text-xs font-bold uppercase tracking-wider text-zinc-400">
                      {sectionTitle} ({list.length})
                    </div>
                    {list.map((w) => (
                      <div
                        key={w.garmin_workout_id}
                        className="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 flex items-center justify-between gap-3"
                      >
                        <button
                          type="button"
                          onClick={() => openGarminDetail(w.garmin_workout_id)}
                          className="flex-1 text-left min-w-0"
                        >
                          <div className="font-semibold text-sm text-white truncate">{w.name}</div>
                          <div className="text-xs text-zinc-400 mt-0.5 flex items-center gap-2">
                            <span className="capitalize">{w.sport_type.replace(/_/g, ' ')}</span>
                            {w.updated_date && <span>· {w.updated_date.slice(0, 10)}</span>}
                          </div>
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              openScheduleModal({
                                title: w.name,
                                sport_type: w.sport_type,
                                garmin_workout_id: w.garmin_workout_id,
                              })
                            }
                            className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-300 hover:text-emerald-300 hover:border-emerald-500/40"
                            aria-label={`Schedule ${w.name}`}
                            title="Schedule workout"
                          >
                            <CalendarPlus className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={starting}
                            onClick={() => startWorkout({ garmin_workout_id: w.garmin_workout_id, name: w.name })}
                            className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25"
                            aria-label={`Start ${w.name}`}
                          >
                            <Play className="w-4 h-4 fill-current" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {/* Calendar Tab */}
      {tab === 'calendar' && (
        <div className="space-y-3">
          {/* Active Schedules Management List (pinned at top for instant visibility) */}
          {schedules.length > 0 && (
            <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                  <Repeat className="w-3.5 h-3.5 text-emerald-400" /> Scheduled Rules ({schedules.length})
                </div>
                {schedules.some((s) => s.sync_to_garmin) && (
                  <button
                    type="button"
                    disabled={syncingGarminSchedules}
                    onClick={async () => {
                      setSyncingGarminSchedules(true);
                      try {
                        const res = await api.syncSchedulesToGarmin();
                        clearHomeDashboardCache();
                        setNotice(
                          res.warning ??
                            (res.pushed_count > 0
                              ? `Added ${res.pushed_count} upcoming workout${res.pushed_count === 1 ? '' : 's'} to Garmin Connect.`
                              : 'Garmin calendar is already synced 4 weeks ahead.'),
                        );
                        await loadCalendar(calYear, calMonth);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Garmin schedule sync failed');
                      } finally {
                        setSyncingGarminSchedules(false);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-[11px] font-semibold text-emerald-300 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${syncingGarminSchedules ? 'animate-spin' : ''}`} />
                    Sync Garmin
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {schedules.map((s) => (
                  <div
                    key={s.id}
                    className="rounded-2xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-white truncate">{s.title}</span>
                        {s.sync_to_garmin && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 shrink-0">
                            Garmin{s.garmin_synced_count ? ` · ${s.garmin_synced_count}` : ''}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-zinc-400 mt-0.5">
                        {s.recurrence_label}
                        {s.next_occurrence ? ` · Next: ${s.next_occurrence}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={deletingScheduleId === s.id}
                      onClick={() => handleDeleteScheduleRule(s.id, s.title)}
                      className="p-2 rounded-xl text-zinc-400 hover:text-red-400 hover:bg-zinc-900 shrink-0 disabled:opacity-40"
                      aria-label={`Delete schedule ${s.title}`}
                      title="Delete schedule and remove upcoming calendar workouts"
                    >
                      {deletingScheduleId === s.id ? (
                        <Loader2 className="w-4 h-4 animate-spin text-red-400" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between rounded-2xl bg-zinc-900 border border-zinc-800 px-4 py-3">
            <button type="button" onClick={() => shiftMonth(-1)} className="p-1.5 rounded-lg hover:bg-zinc-800">
              <ChevronLeft className="w-5 h-5" />
            </button>
            <div className="font-semibold text-sm text-white flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-emerald-400" />
              {MONTH_NAMES[calMonth - 1]} {calYear}
            </div>
            <button type="button" onClick={() => shiftMonth(1)} className="p-1.5 rounded-lg hover:bg-zinc-800">
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>

          {calLoading ? (
            <div className="py-10 text-center text-sm text-zinc-400 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading calendar...
            </div>
          ) : calItems.length === 0 ? (
            <div className="rounded-2xl bg-zinc-900 border border-zinc-800 p-6 text-center space-y-3">
              <p className="text-sm text-zinc-400">No workouts scheduled for {MONTH_NAMES[calMonth - 1]}.</p>
              <button
                type="button"
                onClick={() => openScheduleModal(null)}
                className="px-4 py-2 rounded-xl bg-emerald-500 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5"
              >
                <CalendarPlus className="w-4 h-4" /> Schedule a Workout
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {calItems.map((item) => (
                <div
                  key={`${item.id}-${item.date}`}
                  className="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 flex items-center justify-between gap-3"
                >
                  <div
                    className="flex-1 cursor-pointer min-w-0"
                    onClick={() => {
                      if (item.workout_id) openGarminDetail(item.workout_id);
                      else if (item.template_id) openLocalDetail(item.template_id);
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono text-emerald-400">{item.date}</span>
                      {item.recurrence_label && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-medium inline-flex items-center gap-1">
                          <Repeat className="w-2.5 h-2.5" /> {item.recurrence_label}
                        </span>
                      )}
                    </div>
                    <div className="font-semibold text-sm text-white mt-0.5 truncate">{item.title}</div>
                    <div className="text-xs text-zinc-400 capitalize mt-0.5">
                      {item.source === 'okter' ? 'Økter schedule' : item.item_type} ·{' '}
                      {item.sport_type.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {((item.source === 'okter' && item.schedule_id) ||
                      (item.source === 'garmin' && typeof item.id === 'number' && item.item_type === 'workout')) && (
                      <button
                        type="button"
                        disabled={
                          deletingCalendarKey === `${item.id}-${item.date}` ||
                          (item.schedule_id != null && deletingScheduleId === item.schedule_id)
                        }
                        onClick={() => handleRemoveCalendarItem(item)}
                        className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-red-400 hover:border-red-500/30 disabled:opacity-40"
                        aria-label={`Remove ${item.title} from calendar`}
                        title={
                          item.source === 'okter'
                            ? 'Delete schedule rule & remove from calendar'
                            : 'Remove from Garmin calendar'
                        }
                      >
                        {deletingCalendarKey === `${item.id}-${item.date}` ||
                        (item.schedule_id != null && deletingScheduleId === item.schedule_id) ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-red-400" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                    {(item.workout_id || item.template_id || item.source === 'okter') && (
                      <button
                        type="button"
                        disabled={starting}
                        onClick={() =>
                          startWorkout({
                            garmin_workout_id: item.workout_id ?? undefined,
                            template_id: item.template_id ?? undefined,
                            name: item.title,
                            scheduled_date: item.date,
                          })
                        }
                        className="px-3 py-2 rounded-xl bg-emerald-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" /> Start
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Local Templates Tab */}
      {tab === 'templates' && (
        <div className="space-y-2.5">
          {localTemplates.length === 0 ? (
            <div className="rounded-2xl bg-zinc-900 border border-zinc-800 p-6 text-center space-y-3">
              <Dumbbell className="w-8 h-8 text-zinc-600 mx-auto" />
              <p className="text-sm text-zinc-400">
                No custom routines yet. Your Garmin workouts already use automatic progression — create extra custom
                routines here anytime.
              </p>
              <button
                type="button"
                onClick={() => setCreatingTemplate(true)}
                className="px-4 py-2 rounded-xl bg-emerald-500 text-zinc-950 font-semibold text-xs"
              >
                Create Routine
              </button>
            </div>
          ) : (
            localTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 flex items-center justify-between gap-3"
              >
                <button type="button" onClick={() => openLocalDetail(tpl.id)} className="flex-1 text-left">
                  <div className="font-semibold text-sm text-white">{tpl.name}</div>
                  <div className="text-xs text-zinc-400 mt-0.5">{tpl.blocks.length} exercise block(s)</div>
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      openScheduleModal({
                        title: tpl.name,
                        sport_type: tpl.sport_type,
                        template_id: tpl.id,
                      })
                    }
                    className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-300 hover:text-emerald-300"
                    aria-label={`Schedule ${tpl.name}`}
                    title="Schedule routine"
                  >
                    <CalendarPlus className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteTemplate(tpl.id);
                      await loadWorkouts();
                    }}
                    className="p-2 rounded-xl text-zinc-500 hover:text-red-400 hover:bg-zinc-800"
                    aria-label="Delete routine"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={starting}
                    onClick={() => startWorkout({ template_id: tpl.id, name: tpl.name })}
                    className="p-2.5 rounded-xl bg-emerald-500 text-zinc-950"
                    aria-label={`Start ${tpl.name}`}
                  >
                    <Play className="w-4 h-4 fill-current" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Workout Preview Modal (with Supersets & Progressive Overload preview) */}
      {(detailLoading || detail) && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 max-h-[85vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-5 py-4 border-b border-zinc-800">
              <h3 className="font-bold text-base text-white truncate">{detail?.name ?? 'Loading workout...'}</h3>
              <div className="flex items-center gap-1 shrink-0">
                {detail?.garmin_workout_id && detail.builder_draft && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setGarminBuilderDraft(detail.builder_draft ?? null);
                        setDetail(null);
                        setGarminBuilderOpen(true);
                      }}
                      className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
                      title="Edit in Garmin Connect"
                      aria-label="Edit Garmin workout"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={deletingGarmin}
                      onClick={async () => {
                        if (!detail.garmin_workout_id) return;
                        if (!window.confirm(`Delete "${detail.name}" from Garmin Connect?`)) return;
                        setDeletingGarmin(true);
                        try {
                          await api.deleteGarminWorkout(detail.garmin_workout_id);
                          const deletedName = detail.name;
                          setDetail(null);
                          setNotice(`Deleted "${deletedName}" from Garmin Connect.`);
                          await loadWorkouts();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Could not delete Garmin workout');
                        } finally {
                          setDeletingGarmin(false);
                        }
                      }}
                      className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-red-400 disabled:opacity-40"
                      title="Delete from Garmin Connect"
                      aria-label="Delete Garmin workout"
                    >
                      {deletingGarmin ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDetail(null);
                    setDetailLoading(false);
                  }}
                  className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto p-5 space-y-3 flex-1">
              {detailLoading && (
                <div className="py-10 text-center text-sm text-zinc-400 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Fetching steps & progression targets...
                </div>
              )}

              {detail &&
                detail.blocks.map((block, bIdx) => (
                  <div key={bIdx} className="rounded-2xl bg-zinc-950 border border-zinc-800 p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-emerald-400 uppercase tracking-wider">
                        {block.label || (block.exercises.length > 1 ? 'Superset' : 'Exercise')}
                      </span>
                      <span className="text-zinc-400">
                        {block.rounds} {block.rounds === 1 ? 'round' : 'rounds'}
                      </span>
                    </div>
                    {block.exercises.map((ex, eIdx) => {
                      const isStrength = detail.sport_type === 'strength_training' && (ex.target_type ?? 'reps') === 'reps';
                      const preview = detail.preview_sets.find(
                        (s) =>
                          s.block_index === bIdx &&
                          s.garmin_exercise_name === ex.garmin_exercise_name &&
                          s.garmin_category === ex.garmin_category &&
                          s.display_name === ex.display_name,
                      );
                      const cardioGoal =
                        ex.target_type === 'time'
                          ? formatDurationShort(ex.target_duration_sec)
                          : ex.target_type === 'distance'
                            ? formatDistanceShort(ex.target_distance_m)
                            : 'Lap button';

                      return (
                        <div key={eIdx} className="pt-2 border-t border-zinc-800/70 first:border-t-0 first:pt-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-white">
                              {ex.display_name}
                              {ex.set_type === 'warmup' && (
                                <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 uppercase">
                                  Warmup
                                </span>
                              )}
                              {ex.set_type === 'cooldown' && (
                                <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 uppercase">
                                  Cooldown
                                </span>
                              )}
                            </span>
                            {isStrength ? (
                              <span className="text-xs text-zinc-300 tabular-nums shrink-0">
                                {preview?.target_reps ?? ex.target_reps ?? '—'} reps ·{' '}
                                {(preview?.target_weight_kg ?? ex.target_weight_kg ?? 0) > 0
                                  ? `${preview?.target_weight_kg ?? ex.target_weight_kg} kg`
                                  : 'BW'}
                              </span>
                            ) : (
                              <span className="text-xs font-semibold text-zinc-200 tabular-nums shrink-0">
                                {cardioGoal}
                              </span>
                            )}
                          </div>
                          {isStrength && preview?.progression_note && preview.set_type === 'working' && (
                            <div className="text-[11px] text-emerald-400/90 mt-0.5">{preview.progression_note}</div>
                          )}
                          {!isStrength && (ex.target_summary || ex.rest_sec > 0) && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px] mt-1">
                              {ex.target_summary && (
                                <span className="text-sky-300 font-medium">{ex.target_summary}</span>
                              )}
                              {ex.rest_sec > 0 && (
                                <span className="text-zinc-400 tabular-nums">
                                  Recovery {formatDurationShort(ex.rest_sec)}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
            </div>

            {detail && (
              <div className="p-4 border-t border-zinc-800 flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target: SchedulableTarget = {
                      title: detail.name,
                      sport_type: detail.sport_type,
                      garmin_workout_id: detail.garmin_workout_id ?? null,
                      template_id: detail.id ?? null,
                    };
                    setDetail(null);
                    openScheduleModal(target);
                  }}
                  className="px-4 py-3.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-semibold text-sm inline-flex items-center justify-center gap-1.5"
                >
                  <CalendarPlus className="w-4 h-4 text-emerald-400" /> Schedule
                </button>
                <button
                  type="button"
                  disabled={starting}
                  onClick={() =>
                    startWorkout({
                      garmin_workout_id: detail.garmin_workout_id ?? undefined,
                      template_id: detail.id,
                      name: detail.name,
                    })
                  }
                  className="flex-1 py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2"
                >
                  <Play className="w-4 h-4 fill-current" /> Start This Workout
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create Local Routine Modal */}
      {creatingTemplate && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 max-h-[85vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800">
              <h3 className="font-bold text-base text-white">New Strength Routine</h3>
              <button
                type="button"
                onClick={() => setCreatingTemplate(false)}
                className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto p-5 space-y-4 flex-1">
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">Routine Name</label>
                <input
                  type="text"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder="e.g. Lower Body A"
                  className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="space-y-2.5">
                {tplBlocks.map((b, idx) => (
                  <div key={idx} className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold text-white">{b.exercises[0].display_name}</span>
                      <button
                        type="button"
                        onClick={() => setTplBlocks((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-zinc-500 hover:text-red-400"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <label className="space-y-1">
                        <span className="text-zinc-400">Sets</span>
                        <input
                          type="number"
                          min={1}
                          max={12}
                          value={b.rounds}
                          onChange={(e) =>
                            setTplBlocks((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, rounds: Math.max(1, Number(e.target.value) || 1) } : item,
                              ),
                            )
                          }
                          className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-2 text-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">Reps</span>
                        <input
                          type="number"
                          min={1}
                          value={b.exercises[0].target_reps ?? 8}
                          onChange={(e) =>
                            setTplBlocks((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      exercises: [
                                        { ...item.exercises[0], target_reps: Number(e.target.value) || 1 },
                                      ],
                                    }
                                  : item,
                              ),
                            )
                          }
                          className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-2 text-white"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">Weight (kg)</span>
                        <input
                          type="number"
                          step="0.5"
                          min={0}
                          value={b.exercises[0].target_weight_kg ?? 0}
                          onChange={(e) =>
                            setTplBlocks((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      exercises: [
                                        { ...item.exercises[0], target_weight_kg: Number(e.target.value) || 0 },
                                      ],
                                    }
                                  : item,
                              ),
                            )
                          }
                          className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-2 text-white"
                        />
                      </label>
                    </div>
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="w-full py-3 rounded-xl border border-dashed border-zinc-700 text-zinc-300 hover:border-emerald-500 hover:text-emerald-300 text-sm font-medium flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-4 h-4" /> Add Garmin Exercise
                </button>
              </div>
            </div>

            <div className="p-4 border-t border-zinc-800">
              <button
                type="button"
                disabled={!tplName.trim() || tplBlocks.length === 0}
                onClick={saveNewTemplate}
                className="w-full py-3.5 rounded-xl bg-emerald-500 text-zinc-950 font-bold text-sm disabled:opacity-40"
              >
                Save Routine
              </button>
            </div>
          </div>
        </div>
      )}

      <GarminWorkoutBuilderModal
        open={garminBuilderOpen}
        initialDraft={garminBuilderDraft}
        onClose={() => setGarminBuilderOpen(false)}
        onSaved={async (saved, isEdit) => {
          setNotice(
            isEdit
              ? `Updated "${saved.name}" in Garmin Connect.`
              : `Created "${saved.name}" in Garmin Connect.`,
          );
          setTab('garmin');
          await loadWorkouts();
        }}
      />

      <ScheduleWorkoutModal
        open={scheduleModalOpen}
        initialTarget={scheduleTarget}
        garminWorkouts={allGarminWorkouts}
        localTemplates={localTemplates}
        onClose={() => setScheduleModalOpen(false)}
        onScheduled={async (sched) => {
          clearHomeDashboardCache();
          const pushedNote =
            sched.garmin_pushed_now && sched.garmin_pushed_now > 0
              ? ` · ${sched.garmin_pushed_now} date${sched.garmin_pushed_now === 1 ? '' : 's'} pushed to Garmin Connect`
              : '';
          setNotice(
            sched.garmin_warning ?? `Scheduled "${sched.title}" (${sched.recurrence_label})${pushedNote}.`,
          );
          setTab('calendar');
          await loadCalendar(calYear, calMonth);
        }}
      />

      <ExercisePickerModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(ex) => {
          setTplBlocks((prev) => [
            ...prev,
            {
              type: 'repeat',
              rounds: 3,
              label: ex.display_name,
              exercises: [
                {
                  set_type: 'working',
                  garmin_category: ex.category,
                  garmin_exercise_name: ex.exercise_name,
                  display_name: ex.display_name,
                  target_reps: 8,
                  target_weight_kg: 0,
                  rest_sec: 90,
                },
              ],
            },
          ]);
        }}
      />
    </div>
  );
}
