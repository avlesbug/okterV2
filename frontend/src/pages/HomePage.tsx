import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Calendar,
  ChevronRight,
  Clock,
  Dumbbell,
  GripVertical,
  Link2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Target,
  Timer,
  Trash2,
  Trophy,
} from 'lucide-react';
import { api, type DashboardData, type PersonalGoal } from '../api/client';
import { formatRaceTime, GoalModal } from '../components/GoalModal';
import { NumericInput } from '../components/NumericInput';
import { offlineDb } from '../offline/db';

interface Props {
  onStartSession: (opts: {
    garmin_workout_id?: number;
    template_id?: number;
    name?: string;
    scheduled_date?: string;
  }) => Promise<void>;
  onResumeSession: (sessionId: number) => void;
  onGoToWorkouts: () => void;
  onGoToSettings: () => void;
}

function formatDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return '—';
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${m}m`;
}

function formatDate(raw?: string | null): string {
  if (!raw) return '';
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function sportLabel(sport?: string | null): string {
  if (!sport) return 'Workout';
  return sport.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const DASHBOARD_STORAGE_KEY = 'okter_dashboard_v1';

function readStoredDashboard(): DashboardData | null {
  try {
    const raw = localStorage.getItem(DASHBOARD_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as DashboardData) : null;
  } catch {
    return null;
  }
}

function writeStoredDashboard(d: DashboardData | null) {
  try {
    if (d) localStorage.setItem(DASHBOARD_STORAGE_KEY, JSON.stringify(d));
    else localStorage.removeItem(DASHBOARD_STORAGE_KEY);
  } catch {
    // Ignore storage quota errors
  }
}

let cachedDashboard: DashboardData | null = readStoredDashboard();

export function clearHomeDashboardCache() {
  cachedDashboard = null;
  writeStoredDashboard(null);
}

export function HomePage({ onStartSession, onResumeSession, onGoToWorkouts, onGoToSettings }: Props) {
  const [data, setData] = useState<DashboardData | null>(cachedDashboard);
  const [loading, setLoading] = useState(!cachedDashboard);
  const [syncingGarmin, setSyncingGarmin] = useState(false);
  const [starting, setStarting] = useState(false);
  const [discardingActive, setDiscardingActive] = useState(false);
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState<number>(300);
  const [savingGoal, setSavingGoal] = useState(false);
  const [prGoalModalOpen, setPrGoalModalOpen] = useState(false);
  const [editingPrGoal, setEditingPrGoal] = useState<PersonalGoal | null>(null);

  // Real-time animated drag-and-drop state for reordering PR goals
  const goalRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [goalDrag, setGoalDrag] = useState<{
    fromIdx: number;
    toIdx: number;
    deltaY: number;
    settling: boolean;
    itemHeight: number;
    itemTops: number[];
    itemHeights: number[];
    pointerId: number;
    startY: number;
  } | null>(null);
  const goalDragRef = useRef(goalDrag);
  goalDragRef.current = goalDrag;

  function startGoalDrag(e: React.PointerEvent, fromIdx: number) {
    const goals = data?.goals ?? [];
    if (goals.length < 2) return;
    e.preventDefault();
    e.stopPropagation();

    const itemTops: number[] = [];
    const itemHeights: number[] = [];
    goals.forEach((g) => {
      const rect = goalRowRefs.current.get(g.id)?.getBoundingClientRect();
      itemTops.push(rect ? rect.top : 0);
      itemHeights.push(rect ? rect.height : 112);
    });
    const gap = itemTops.length >= 2 ? Math.max(0, itemTops[1] - (itemTops[0] + itemHeights[0])) : 10;
    const itemHeight = (itemHeights[fromIdx] ?? 112) + gap;

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(10);
    }

    setGoalDrag({
      fromIdx,
      toIdx: fromIdx,
      deltaY: 0,
      settling: false,
      itemHeight,
      itemTops,
      itemHeights,
      pointerId: e.pointerId,
      startY: e.clientY,
    });
  }

  function moveGoalDrag(e: React.PointerEvent) {
    const cur = goalDragRef.current;
    if (!cur || cur.settling || e.pointerId !== cur.pointerId) return;
    e.preventDefault();
    const deltaY = e.clientY - cur.startY;
    const draggedMid = cur.itemTops[cur.fromIdx] + cur.itemHeights[cur.fromIdx] / 2 + deltaY;

    let nextIdx = cur.fromIdx;
    if (deltaY > 0) {
      for (let i = cur.fromIdx + 1; i < cur.itemTops.length; i++) {
        const mid = cur.itemTops[i] + cur.itemHeights[i] / 2;
        if (draggedMid > mid) nextIdx = i;
      }
    } else if (deltaY < 0) {
      for (let i = cur.fromIdx - 1; i >= 0; i--) {
        const mid = cur.itemTops[i] + cur.itemHeights[i] / 2;
        if (draggedMid < mid) nextIdx = i;
      }
    }

    if (nextIdx !== cur.toIdx && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(8);
    }

    setGoalDrag({ ...cur, deltaY, toIdx: nextIdx });
  }

  function endGoalDrag(e: React.PointerEvent) {
    const cur = goalDragRef.current;
    if (!cur || cur.settling || e.pointerId !== cur.pointerId) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture was already released
    }

    const targetDeltaY =
      cur.toIdx === cur.fromIdx
        ? 0
        : cur.toIdx > cur.fromIdx
          ? cur.itemTops[cur.toIdx] + cur.itemHeights[cur.toIdx] - (cur.itemTops[cur.fromIdx] + cur.itemHeights[cur.fromIdx])
          : cur.itemTops[cur.toIdx] - cur.itemTops[cur.fromIdx];

    setGoalDrag({ ...cur, settling: true, deltaY: targetDeltaY });

    const { fromIdx, toIdx } = cur;
    window.setTimeout(() => {
      setGoalDrag(null);
      if (fromIdx === toIdx || !data) return;
      const nextGoals = [...data.goals];
      const [moved] = nextGoals.splice(fromIdx, 1);
      nextGoals.splice(toIdx, 0, moved);
      const updatedDashboard: DashboardData = { ...data, goals: nextGoals };
      saveDashboardState(updatedDashboard);
      api.reorderGoals(nextGoals.map((g) => g.id)).catch(() => {
        // Reload canonical order if network fails
        load(false);
      });
    }, 165);
  }
  const [error, setError] = useState<string | null>(null);

  function saveDashboardState(next: DashboardData) {
    cachedDashboard = next;
    writeStoredDashboard(next);
    setData(next);
  }

  async function load(forceRefresh = false) {
    setError(null);
    if (forceRefresh) {
      setSyncingGarmin(true);
      try {
        const fresh = await api.dashboard({ refresh: true });
        saveDashboardState(fresh);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to refresh dashboard');
      } finally {
        setLoading(false);
        setSyncingGarmin(false);
      }
      return;
    }

    // Stage 1: Fast local DB + persisted SQLite Garmin snapshot (~15ms, zero Garmin wait!)
    if (!cachedDashboard) setLoading(true);
    try {
      const fast = await api.dashboard({ cachedOnly: true });
      saveDashboardState(fast);
      setLoading(false);

      // Stage 2: If Garmin snapshot is stale, refresh live from Garmin in parallel in the background
      if (fast.garmin_connected && fast.garmin_stale) {
        setSyncingGarmin(true);
        api
          .dashboard({ refresh: false })
          .then((live) => saveDashboardState(live))
          .catch(() => {
            // Keep fast snapshot visible if Garmin is momentarily slow/unreachable
          })
          .finally(() => setSyncingGarmin(false));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
      setLoading(false);
    }
  }

  useEffect(() => {
    load(false);
  }, []);

  async function handleStart(opts: {
    garmin_workout_id?: number;
    template_id?: number;
    name?: string;
    scheduled_date?: string;
  }) {
    setStarting(true);
    try {
      await onStartSession(opts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start workout');
      setStarting(false);
    }
  }

  return (
    <div className="space-y-5 pb-28">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <img
            src="/favicon.png?v=2"
            alt=""
            className="w-9 h-9 rounded-xl border border-zinc-800 shadow-sm shrink-0"
          />
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white leading-tight">Økter</h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              {syncingGarmin
                ? 'Syncing Garmin...'
                : data?.garmin_connected
                  ? `Garmin linked${data.garmin_display_name ? ` · ${data.garmin_display_name}` : ''}`
                  : data
                    ? 'Garmin Connect not linked yet'
                    : 'Loading...'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => load(true)}
          disabled={loading || syncingGarmin}
          className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white active:scale-95 transition"
          aria-label="Refresh dashboard"
        >
          <RefreshCw className={`w-4 h-4 ${loading || syncingGarmin ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Active Workout Banner */}
      {data?.active_session && (
        <div className="w-full rounded-2xl bg-emerald-500 text-zinc-950 p-4 flex items-center justify-between gap-2 shadow-lg shadow-emerald-500/20">
          <button
            type="button"
            onClick={() => onResumeSession(data.active_session!.id)}
            className="flex-1 text-left flex items-center justify-between gap-2 active:opacity-80"
          >
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider opacity-80">Workout In Progress</div>
              <div className="text-lg font-bold mt-0.5">{data.active_session.name}</div>
            </div>
            <div className="flex items-center gap-1 font-semibold text-sm bg-zinc-950/15 px-3 py-1.5 rounded-xl shrink-0">
              Resume <ChevronRight className="w-4 h-4" />
            </div>
          </button>
          <button
            type="button"
            disabled={discardingActive}
            onClick={async () => {
              const id = data.active_session!.id;
              setDiscardingActive(true);
              try {
                await api.deleteSession(id);
                await offlineDb.drafts.delete(id).catch(() => {});
                setData((prev) => {
                  const next = prev ? { ...prev, active_session: null } : prev;
                  cachedDashboard = next;
                  writeStoredDashboard(next);
                  return next;
                });
                await load(false);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Could not discard workout');
              } finally {
                setDiscardingActive(false);
              }
            }}
            title="Discard workout"
            aria-label="Discard active workout"
            className="p-2 rounded-xl bg-zinc-950/15 hover:bg-zinc-950/25 text-zinc-950 shrink-0 disabled:opacity-50"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Garmin connect banner if disconnected */}
      {data && !data.garmin_connected && (
        <button
          type="button"
          onClick={onGoToSettings}
          className="w-full text-left rounded-2xl bg-amber-500/10 border border-amber-500/30 p-4 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
              <Link2 className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-amber-200">Connect Garmin Connect</div>
              <div className="text-xs text-amber-300/70">
                Pull your calendar, workouts, total count & sync finished sessions
              </div>
            </div>
          </div>
          <ChevronRight className="w-5 h-5 text-amber-400 shrink-0" />
        </button>
      )}

      {error && (
        <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3.5 text-xs text-red-300">{error}</div>
      )}

      {data?.garmin_error && (
        <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3.5 text-xs text-amber-200">
          Garmin refresh issue: {data.garmin_error}
        </div>
      )}

      {/* Current-Year Workout Counter */}
      {(() => {
        const year = data?.year ?? new Date().getFullYear();
        const total = data?.total_workouts ?? 0;
        const goal = data?.yearly_workout_goal ?? null;
        const pct = goal && goal > 0 ? Math.min(100, Math.round((total / goal) * 100)) : 0;
        const remaining = goal && goal > 0 ? Math.max(0, goal - total) : 0;

        async function saveGoal(nextGoal: number | null) {
          setSavingGoal(true);
          setError(null);
          try {
            const res = await api.setYearlyGoal(nextGoal);
            setData((prev) => {
              const updated = prev ? { ...prev, yearly_workout_goal: res.yearly_workout_goal } : prev;
              cachedDashboard = updated;
              writeStoredDashboard(updated);
              return updated;
            });
            setEditingGoal(false);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not save yearly goal');
          } finally {
            setSavingGoal(false);
          }
        }

        return (
          <div className="rounded-3xl bg-gradient-to-br from-zinc-900 to-zinc-900/60 border border-zinc-800 p-6 relative overflow-hidden space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                  {year} Workouts
                </div>

                <div className="flex items-baseline gap-2 mt-2 tabular-nums">
                  <span className="text-5xl font-extrabold tracking-tight text-white">
                    {loading && !data ? '—' : total}
                  </span>
                  {goal ? (
                    <span className="text-3xl font-bold tracking-tight text-zinc-500">/ {goal}</span>
                  ) : null}
                </div>

                <div className="text-xs text-zinc-400 mt-2">
                  {goal ? (
                    remaining > 0 ? (
                      `${pct}% of ${year} goal · ${remaining} remaining`
                    ) : (
                      `${year} goal reached!`
                    )
                  ) : data?.garmin_connected ? (
                    data.app_completed_workouts > 0
                      ? `${data.garmin_total_workouts} in Garmin (${year}) · ${data.app_completed_workouts} logged in Økter`
                      : `${data.garmin_total_workouts} in Garmin (${year})`
                  ) : (
                    'Connect Garmin to include your workouts this year'
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setGoalDraft(goal ?? 300);
                  setEditingGoal((prev) => !prev);
                }}
                title={goal ? 'Edit yearly goal' : 'Set yearly goal'}
                aria-label={goal ? 'Edit yearly workout goal' : 'Set yearly workout goal'}
                className="flex flex-col items-end gap-1.5 shrink-0 group"
              >
                <div className="w-12 h-12 rounded-2xl bg-brand-orange/15 border border-brand-orange/30 group-hover:bg-brand-orange/25 flex items-center justify-center text-brand-orange transition">
                  <Trophy className="w-6 h-6" />
                </div>
                <span className="text-[11px] font-medium text-zinc-400 group-hover:text-brand-apricot inline-flex items-center gap-1 transition">
                  <Pencil className="w-3 h-3" /> {goal ? 'Goal' : 'Set goal'}
                </span>
              </button>
            </div>

            {goal ? (
              <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-brand-orange to-brand-apricot transition-all duration-500"
                  style={{ width: `${pct}%` }}
                />
              </div>
            ) : null}

            {editingGoal && (
              <div className="pt-2 border-t border-zinc-800/80 flex items-center gap-2">
                <div className="flex-1 flex items-center gap-2 rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2">
                  <span className="text-xs text-zinc-400 shrink-0">{year} goal</span>
                  <NumericInput
                    min={1}
                    max={2000}
                    value={goalDraft}
                    onChange={(v) => setGoalDraft(Math.round(v))}
                    ariaLabel="Yearly workout goal"
                    className="w-full bg-transparent text-right text-sm font-bold text-white tabular-nums focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={savingGoal || goalDraft < 1}
                  onClick={() => saveGoal(Math.max(1, Math.round(goalDraft)))}
                  className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs shrink-0 disabled:opacity-50"
                >
                  {savingGoal ? 'Saving...' : 'Save'}
                </button>
                {goal ? (
                  <button
                    type="button"
                    disabled={savingGoal}
                    onClick={() => saveGoal(null)}
                    className="px-2.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium shrink-0"
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            )}
          </div>
        );
      })()}

      {/* Quick Start Actions */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          disabled={starting}
          onClick={() => handleStart({ name: 'Strength Workout' })}
          className="rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] text-zinc-950 p-4 text-left font-semibold transition flex flex-col justify-between min-h-[104px] disabled:opacity-60"
        >
          <div className="w-9 h-9 rounded-xl bg-zinc-950/15 flex items-center justify-center">
            <Plus className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold">New Workout</div>
            <div className="text-xs opacity-75">Start blank session</div>
          </div>
        </button>

        <button
          type="button"
          onClick={onGoToWorkouts}
          className="rounded-2xl bg-zinc-900 hover:bg-zinc-800/80 active:scale-[0.98] border border-zinc-800 text-white p-4 text-left transition flex flex-col justify-between min-h-[104px]"
        >
          <div className="w-9 h-9 rounded-xl bg-zinc-800 text-emerald-400 flex items-center justify-center">
            <Dumbbell className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold">Garmin Workouts</div>
            <div className="text-xs text-zinc-400">Pick routine or calendar</div>
          </div>
        </button>
      </div>

      {/* Next Scheduled Workout (from Garmin Calendar) */}
      <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400">
            <Calendar className="w-4 h-4" /> Next on Calendar
          </div>
          {data?.next_workout?.date && (
            <span className="text-xs text-zinc-400">{formatDate(data.next_workout.date)}</span>
          )}
        </div>

        {data?.next_workout ? (
          <div className="space-y-3">
            <div>
              <div className="text-lg font-bold text-white">{data.next_workout.title}</div>
              <div className="text-xs text-zinc-400 mt-0.5">
                {sportLabel(data.next_workout.sport_type)}
                {data.next_workout.recurrence_label
                  ? ` · ${data.next_workout.recurrence_label}`
                  : ` · ${data.next_workout.item_type}`}
              </div>
            </div>
            {data.next_workout.workout_id || data.next_workout.template_id ? (
              <button
                type="button"
                disabled={starting}
                onClick={() =>
                  handleStart({
                    garmin_workout_id: data.next_workout!.workout_id ?? undefined,
                    template_id: data.next_workout!.template_id ?? undefined,
                    name: data.next_workout!.title,
                    scheduled_date: data.next_workout!.date,
                  })
                }
                className="w-full py-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-semibold text-sm flex items-center justify-center gap-2 transition"
              >
                <Play className="w-4 h-4 fill-current" /> Start Scheduled Workout
              </button>
            ) : (
              <button
                type="button"
                disabled={starting}
                onClick={() =>
                  handleStart({
                    name: data.next_workout!.title,
                    scheduled_date: data.next_workout!.date,
                  })
                }
                className="w-full py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium text-xs flex items-center justify-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" /> Start as New Session
              </button>
            )}
          </div>
        ) : (
          <div className="text-sm text-zinc-400">
            No upcoming workouts scheduled on your Garmin calendar.
          </div>
        )}
      </div>

      {/* Last Completed Workout */}
      <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            <Activity className="w-4 h-4 text-brand-apricot" /> Last Workout
          </div>
          {data?.last_workout?.date && (
            <span className="text-xs text-zinc-400">{formatDate(data.last_workout.date)}</span>
          )}
        </div>

        {data?.last_workout ? (
          <div>
            <div className="text-lg font-bold text-white">{data.last_workout.name}</div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400 mt-1.5">
              <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-200">
                {sportLabel(data.last_workout.sport_type)}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" /> {formatDuration(data.last_workout.duration_sec)}
              </span>
              {data.last_workout.distance_m && data.last_workout.distance_m > 0 ? (
                <span>{(data.last_workout.distance_m / 1000).toFixed(2)} km</span>
              ) : null}
              {data.last_workout.total_reps ? <span>{data.last_workout.total_reps} reps</span> : null}
              {data.last_workout.average_hr ? <span>{Math.round(data.last_workout.average_hr)} bpm</span> : null}
            </div>
          </div>
        ) : (
          <div className="text-sm text-zinc-400">No completed workouts yet.</div>
        )}
      </div>

      {/* Personal PR Goals (Lifting PRs & Garmin Running PRs) */}
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            <Target className="w-4 h-4 text-brand-orange" /> PR Goals
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingPrGoal(null);
              setPrGoalModalOpen(true);
            }}
            className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Add Goal
          </button>
        </div>

        {(data?.goals ?? []).length === 0 ? (
          <button
            type="button"
            onClick={() => {
              setEditingPrGoal(null);
              setPrGoalModalOpen(true);
            }}
            className="w-full rounded-3xl bg-zinc-900/70 hover:bg-zinc-900 border border-dashed border-zinc-800 p-5 text-center space-y-1.5 transition"
          >
            <div className="text-sm font-semibold text-zinc-200">Set your first PR goal</div>
            <div className="text-xs text-zinc-500">
              Track lifting PRs (e.g. 150 kg Squat) or running targets (e.g. 20:00 5K)
            </div>
          </button>
        ) : (
          <div className="space-y-2.5">
            {(data?.goals ?? []).map((g, idx) => {
              const goalsLen = (data?.goals ?? []).length;
              const isLift = g.goal_type === 'lifting_pr';
              const targetKg = g.target_weight_kg ?? 0;
              const targetReps = Math.max(1, g.target_reps ?? 1);
              const isBodyweightLift = isLift && targetKg <= 0;
              const pctRounded = Math.round(g.progress_pct);

              const isDragged = goalDrag?.fromIdx === idx;
              let translateY = 0;
              if (goalDrag) {
                if (isDragged) {
                  translateY = goalDrag.deltaY;
                } else if (goalDrag.fromIdx < goalDrag.toIdx && idx > goalDrag.fromIdx && idx <= goalDrag.toIdx) {
                  translateY = -goalDrag.itemHeight;
                } else if (goalDrag.fromIdx > goalDrag.toIdx && idx >= goalDrag.toIdx && idx < goalDrag.fromIdx) {
                  translateY = goalDrag.itemHeight;
                }
              }

              let remainingText = '';
              if (g.achieved) {
                remainingText = 'Goal achieved!';
              } else if (isBodyweightLift) {
                if (g.current_best_reps !== null && g.current_best_reps !== undefined) {
                  const diffReps = Math.max(0, targetReps - g.current_best_reps);
                  remainingText = `${diffReps} ${diffReps === 1 ? 'rep' : 'reps'} to go`;
                } else {
                  remainingText = 'No PR logged yet';
                }
              } else if (isLift) {
                if (g.current_best_kg !== null && g.current_best_kg !== undefined && targetKg > 0) {
                  const diff = Number(Math.max(0, targetKg - g.current_best_kg).toFixed(1));
                  remainingText = targetReps > 1 ? `${diff} kg to go (${targetReps}+ reps)` : `${diff} kg to go`;
                } else {
                  remainingText = targetReps > 1 ? `No ${targetReps}+ rep PR logged yet` : 'No PR logged yet';
                }
              } else if (g.current_best_sec && g.target_time_sec) {
                const diffSec = Math.max(0, g.current_best_sec - g.target_time_sec);
                remainingText = `${formatRaceTime(diffSec)} to shave`;
              } else {
                remainingText = 'No Garmin PR yet';
              }

              return (
                <div
                  key={g.id}
                  ref={(el) => {
                    if (el) goalRowRefs.current.set(g.id, el);
                    else goalRowRefs.current.delete(g.id);
                  }}
                  style={
                    goalDrag
                      ? {
                          transform: `translate3d(0, ${translateY}px, 0) ${isDragged && !goalDrag.settling ? 'scale(1.02)' : ''}`,
                          transition:
                            isDragged && !goalDrag.settling
                              ? 'box-shadow 150ms ease'
                              : 'transform 185ms cubic-bezier(0.2, 0.9, 0.2, 1), box-shadow 150ms ease',
                          zIndex: isDragged ? 30 : 1,
                          position: 'relative',
                        }
                      : undefined
                  }
                  onClick={() => {
                    if (goalDrag) return;
                    setEditingPrGoal(g);
                    setPrGoalModalOpen(true);
                  }}
                  className={`w-full text-left rounded-3xl bg-zinc-900 hover:bg-zinc-900/80 border p-4 space-y-2.5 cursor-pointer select-none ${
                    isDragged
                      ? 'border-emerald-500/60 shadow-2xl shadow-black/70'
                      : 'border-zinc-800 active:scale-[0.99] transition'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {goalsLen > 1 && (
                        <div
                          role="button"
                          aria-label={`Reorder ${g.title}`}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => startGoalDrag(e, idx)}
                          onPointerMove={moveGoalDrag}
                          onPointerUp={endGoalDrag}
                          onPointerCancel={endGoalDrag}
                          className="touch-none cursor-grab active:cursor-grabbing -ml-1.5 py-1.5 px-1 text-zinc-500 hover:text-zinc-300 shrink-0"
                        >
                          <GripVertical className="w-4 h-4" />
                        </div>
                      )}
                      <div
                        className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                          isLift
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-brand-orange/15 text-brand-orange'
                        }`}
                      >
                        {isLift ? <Dumbbell className="w-4 h-4" /> : <Timer className="w-4 h-4" />}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-white truncate">{g.title}</div>
                        <div className="text-[11px] text-zinc-400">{remainingText}</div>
                      </div>
                    </div>

                    <span
                      className={`text-xs font-bold tabular-nums px-2.5 py-1 rounded-full shrink-0 ${
                        g.achieved
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : isLift
                            ? 'bg-zinc-800 text-emerald-300'
                            : 'bg-zinc-800 text-brand-apricot'
                      }`}
                    >
                      {pctRounded}%
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between gap-2 tabular-nums">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-2xl font-extrabold text-white">
                        {isBodyweightLift
                          ? g.current_best_reps !== null && g.current_best_reps !== undefined
                            ? `${g.current_best_reps} reps`
                            : '—'
                          : isLift
                            ? g.current_best_kg !== null && g.current_best_kg !== undefined
                              ? `${g.current_best_kg} kg`
                              : '—'
                            : formatRaceTime(g.current_best_sec)}
                      </span>
                      <span className="text-base font-bold text-zinc-500">
                        /{' '}
                        {isBodyweightLift
                          ? `${targetReps} reps`
                          : isLift
                            ? targetReps > 1
                              ? `${targetKg} kg × ${targetReps}`
                              : `${targetKg} kg`
                            : formatRaceTime(g.target_time_sec)}
                      </span>
                    </div>
                    {g.pr_date && (
                      <span className="text-[11px] text-zinc-500">Best {formatDate(g.pr_date)}</span>
                    )}
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        g.achieved
                          ? 'bg-emerald-400'
                          : isLift
                            ? 'bg-emerald-500'
                            : 'bg-gradient-to-r from-brand-orange to-brand-apricot'
                      }`}
                      style={{ width: `${Math.min(100, Math.max(0, g.progress_pct))}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <GoalModal
        open={prGoalModalOpen}
        editingGoal={editingPrGoal}
        garminRunningPrs={data?.garmin_running_prs ?? []}
        onClose={() => setPrGoalModalOpen(false)}
        onSaved={() => load(false)}
      />
    </div>
  );
}
