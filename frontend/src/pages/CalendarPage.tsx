import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar as CalendarIcon,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  List,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  type CalendarItem,
  type GarminWorkoutSummary,
  type LocalTemplate,
  type WorkoutDetail,
  type WorkoutSchedule,
} from '../api/client';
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

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WINDOW_HALF = 12; // 25 continuous months (-12 .. +12) for fast multi-month flicking
const WINDOW_OFFSETS = Array.from({ length: WINDOW_HALF * 2 + 1 }, (_, i) => i - WINDOW_HALF);

function toIsoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getTodayIso(): string {
  const d = new Date();
  return toIsoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

function formatReadableDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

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

function itemCategory(item: CalendarItem): 'activity' | 'workout' | 'event' {
  if (item.item_type === 'activity') return 'activity';
  if (item.item_type === 'event') return 'event';
  return 'workout';
}

function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + delta;
  return {
    year: Math.floor(total / 12),
    month: (((total % 12) + 12) % 12) + 1,
  };
}

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function buildMonthCells(year: number, month: number): Array<{ iso: string | null; day: number | null }> {
  const firstDay = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();
  const startOffset = (firstDay.getDay() + 6) % 7; // Mon=0 .. Sun=6
  const cells: Array<{ iso: string | null; day: number | null }> = [];
  for (let i = 0; i < startOffset; i++) cells.push({ iso: null, day: null });
  for (let d = 1; d <= daysInMonth; d++) cells.push({ iso: toIsoDate(year, month, d), day: d });
  while (cells.length % 7 !== 0) cells.push({ iso: null, day: null });
  return cells;
}

function groupByDate(items: CalendarItem[]): Map<string, CalendarItem[]> {
  const map = new Map<string, CalendarItem[]>();
  for (const item of items) {
    if (!item.date) continue;
    const list = map.get(item.date);
    if (list) list.push(item);
    else map.set(item.date, [item]);
  }
  return map;
}

export function CalendarPage({ onStartSession }: Props) {
  const now = new Date();
  const todayIso = getTodayIso();

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [anchorYM, setAnchorYM] = useState<{ year: number; month: number }>(() => ({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
  }));
  const [activeOffset, setActiveOffset] = useState(0);
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);

  const currentYM = useMemo(
    () => addMonths(anchorYM.year, anchorYM.month, activeOffset),
    [anchorYM.year, anchorYM.month, activeOffset],
  );
  const calYear = currentYM.year;
  const calMonth = currentYM.month;
  const currentMonthKey = monthKey(calYear, calMonth);

  const [monthCache, setMonthCache] = useState<Record<string, CalendarItem[]>>({});
  const monthCacheRef = useRef<Record<string, CalendarItem[]>>({});
  const inflightMonthsRef = useRef<Set<string>>(new Set());
  const [loadingMonths, setLoadingMonths] = useState<Record<string, boolean>>({});
  const [schedules, setSchedules] = useState<WorkoutSchedule[]>([]);
  const schedulesLoadedRef = useRef(false);
  const [allGarminWorkouts, setAllGarminWorkouts] = useState<GarminWorkoutSummary[]>([]);
  const [localTemplates, setLocalTemplates] = useState<LocalTemplate[]>([]);

  const [syncingGarminSchedules, setSyncingGarminSchedules] = useState(false);
  const [deletingScheduleId, setDeletingScheduleId] = useState<number | null>(null);
  const [deletingCalendarKey, setDeletingCalendarKey] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Horizontal 25-month scroll-snap carousel state
  const carouselRef = useRef<HTMLDivElement>(null);
  const recenteringRef = useRef(false);
  const reanchorTimerRef = useRef<number | null>(null);
  const arrowScrollTimerRef = useRef<number | null>(null);
  const programmaticTargetRef = useRef<number | null>(null);
  const programmaticUnlockTimerRef = useRef<number | null>(null);
  const activeOffsetRef = useRef(0);
  activeOffsetRef.current = activeOffset;

  // Touch swipe tracking for Month List view
  const listTouchRef = useRef<{ x: number; y: number } | null>(null);

  // Modals
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleTarget, setScheduleTarget] = useState<SchedulableTarget | null>(null);
  const [scheduleDefaultDate, setScheduleDefaultDate] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkoutDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const calItems = monthCache[currentMonthKey] ?? [];
  const calLoading = Boolean(loadingMonths[currentMonthKey]) && !(currentMonthKey in monthCache);

  function cacheMonth(y: number, m: number, items: CalendarItem[]) {
    const key = monthKey(y, m);
    monthCacheRef.current = { ...monthCacheRef.current, [key]: items };
    setMonthCache(monthCacheRef.current);
  }

  function clearMonthCache() {
    monthCacheRef.current = {};
    setMonthCache({});
  }

  async function fetchMonthOnly(y: number, m: number, force = false) {
    const key = monthKey(y, m);
    if (!force && (monthCacheRef.current[key] || inflightMonthsRef.current.has(key))) {
      return;
    }
    inflightMonthsRef.current.add(key);
    setLoadingMonths((prev) => ({ ...prev, [key]: true }));
    try {
      const res = await api.calendar(y, m);
      cacheMonth(y, m, res.items);
      if (res.garmin_error && key === monthKey(calYear, calMonth)) {
        setError(res.garmin_error);
      }
    } catch (err) {
      if (key === monthKey(calYear, calMonth) && !monthCacheRef.current[key]) {
        setError(err instanceof Error ? err.message : 'Failed to load calendar');
      }
    } finally {
      inflightMonthsRef.current.delete(key);
      setLoadingMonths((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  async function loadSchedules() {
    try {
      const schedList = await api.listSchedules();
      schedulesLoadedRef.current = true;
      setSchedules(schedList);
    } catch {
      // Non-blocking
    }
  }

  async function loadCalendar(y: number, m: number, opts?: { force?: boolean }) {
    setError(null);
    await Promise.all([
      fetchMonthOnly(y, m, Boolean(opts?.force)),
      opts?.force || !schedulesLoadedRef.current ? loadSchedules() : Promise.resolve(),
    ]);
    // Quietly pre-load adjacent months in the background
    const prev = addMonths(y, m, -1);
    const next = addMonths(y, m, 1);
    fetchMonthOnly(prev.year, prev.month, false);
    fetchMonthOnly(next.year, next.month, false);
  }

  async function loadSchedulableWorkouts() {
    try {
      const res = await api.listWorkouts('all');
      setAllGarminWorkouts(res.garmin_workouts);
      setLocalTemplates(res.local_templates);
    } catch {
      // Non-blocking: schedule modal still lets user enter custom title
    }
  }

  // Debounce fetching when rapidly flicking across months so intermediate months don't block or queue network requests
  useEffect(() => {
    const key = monthKey(calYear, calMonth);
    const alreadyCached = Boolean(monthCacheRef.current[key]);
    const delay = alreadyCached ? 0 : 140;
    const timer = window.setTimeout(() => {
      loadCalendar(calYear, calMonth);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [calYear, calMonth]);

  useEffect(() => {
    loadSchedulableWorkouts();
  }, []);

  // Build 25 lightweight month panels around anchorYM for uninterrupted native horizontal scrolling
  const slides = useMemo(
    () =>
      WINDOW_OFFSETS.map((offset) => {
        const ym = addMonths(anchorYM.year, anchorYM.month, offset);
        const key = monthKey(ym.year, ym.month);
        return {
          offset,
          year: ym.year,
          month: ym.month,
          key,
          cells: buildMonthCells(ym.year, ym.month),
          byDate: groupByDate(monthCache[key] ?? []),
        };
      }),
    [anchorYM.year, anchorYM.month, monthCache],
  );

  const itemsByDate = slides[WINDOW_HALF + activeOffset]?.byDate ?? groupByDate(calItems);

  // Keep selectedDate inside the currently viewed month
  useEffect(() => {
    const prefix = `${calYear}-${String(calMonth).padStart(2, '0')}-`;
    if (selectedDate.startsWith(prefix)) return;
    if (todayIso.startsWith(prefix)) {
      setSelectedDate(todayIso);
    } else {
      setSelectedDate(toIsoDate(calYear, calMonth, 1));
    }
  }, [calYear, calMonth, selectedDate, todayIso]);

  // Align carousel to current slide on initial mount, view switch, or invisible edge re-anchor
  useLayoutEffect(() => {
    if (viewMode !== 'grid') return;
    const el = carouselRef.current;
    if (!el || el.clientWidth <= 0) return;
    recenteringRef.current = true;
    el.scrollLeft = (WINDOW_HALF + activeOffsetRef.current) * el.clientWidth;
    const raf = requestAnimationFrame(() => {
      recenteringRef.current = false;
    });
    return () => cancelAnimationFrame(raf);
  }, [anchorYM.year, anchorYM.month, viewMode]);

  // Keep current slide aligned across orientation changes / window resizes
  useEffect(() => {
    if (viewMode !== 'grid') return;
    const el = carouselRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0) {
        recenteringRef.current = true;
        el.scrollLeft = (WINDOW_HALF + activeOffsetRef.current) * el.clientWidth;
        requestAnimationFrame(() => {
          recenteringRef.current = false;
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode]);

  useEffect(() => {
    return () => {
      if (reanchorTimerRef.current !== null) window.clearTimeout(reanchorTimerRef.current);
      if (arrowScrollTimerRef.current !== null) window.clearTimeout(arrowScrollTimerRef.current);
      if (programmaticUnlockTimerRef.current !== null) window.clearTimeout(programmaticUnlockTimerRef.current);
    };
  }, []);

  const selectedDayItems = itemsByDate.get(selectedDate) ?? [];

  function cancelProgrammaticScroll() {
    programmaticTargetRef.current = null;
    if (arrowScrollTimerRef.current !== null) {
      window.clearTimeout(arrowScrollTimerRef.current);
      arrowScrollTimerRef.current = null;
    }
    if (programmaticUnlockTimerRef.current !== null) {
      window.clearTimeout(programmaticUnlockTimerRef.current);
      programmaticUnlockTimerRef.current = null;
    }
  }

  function scrollToOffset(nextOffset: number, smooth = true) {
    const clamped = Math.max(-WINDOW_HALF, Math.min(WINDOW_HALF, nextOffset));
    activeOffsetRef.current = clamped;
    setActiveOffset(clamped);

    if (viewMode !== 'grid') return;

    // Lock out handleCarouselScroll from overwriting activeOffset during rapid arrow taps,
    // and let the calendar glide smoothly to catch up once clicking pauses.
    programmaticTargetRef.current = clamped;
    if (arrowScrollTimerRef.current !== null) {
      window.clearTimeout(arrowScrollTimerRef.current);
    }
    if (programmaticUnlockTimerRef.current !== null) {
      window.clearTimeout(programmaticUnlockTimerRef.current);
    }

    arrowScrollTimerRef.current = window.setTimeout(() => {
      arrowScrollTimerRef.current = null;
      const el = carouselRef.current;
      if (!el || el.clientWidth <= 0) {
        programmaticTargetRef.current = null;
        return;
      }
      const targetLeft = (WINDOW_HALF + clamped) * el.clientWidth;
      const jumpMonths = Math.abs(el.scrollLeft - targetLeft) / el.clientWidth;
      el.scrollTo({
        left: targetLeft,
        // Use smooth glide for 1-3 month jumps, instant snap for big multi-month jumps
        behavior: smooth && jumpMonths <= 3.5 ? 'smooth' : 'auto',
      });
      programmaticUnlockTimerRef.current = window.setTimeout(() => {
        programmaticTargetRef.current = null;
      }, 450);
    }, smooth ? 80 : 0);
  }

  function commitMonthDelta(delta: -1 | 1) {
    const nextOffset = activeOffsetRef.current + delta;
    if (Math.abs(nextOffset) >= WINDOW_HALF - 1) {
      cancelProgrammaticScroll();
      const target = addMonths(anchorYM.year, anchorYM.month, nextOffset);
      activeOffsetRef.current = 0;
      setActiveOffset(0);
      setAnchorYM(target);
      return;
    }
    activeOffsetRef.current = nextOffset;
    setActiveOffset(nextOffset);
  }

  function shiftMonth(delta: -1 | 1) {
    const nextOffset = activeOffsetRef.current + delta;
    if (Math.abs(nextOffset) >= WINDOW_HALF - 1) {
      cancelProgrammaticScroll();
      const target = addMonths(anchorYM.year, anchorYM.month, nextOffset);
      activeOffsetRef.current = 0;
      setActiveOffset(0);
      setAnchorYM(target);
      return;
    }
    scrollToOffset(nextOffset, true);
  }

  function handleCarouselScroll() {
    if (recenteringRef.current) return;
    const el = carouselRef.current;
    if (!el || el.clientWidth <= 0) return;

    // Ignore intermediate frames while a programmatic arrow-click scroll is catching up
    if (programmaticTargetRef.current !== null) {
      const targetLeft = (WINDOW_HALF + programmaticTargetRef.current) * el.clientWidth;
      if (Math.abs(el.scrollLeft - targetLeft) <= 2) {
        programmaticTargetRef.current = null;
        if (programmaticUnlockTimerRef.current !== null) {
          window.clearTimeout(programmaticUnlockTimerRef.current);
          programmaticUnlockTimerRef.current = null;
        }
      }
      return;
    }

    const idx = Math.round(el.scrollLeft / el.clientWidth);
    const nextOffset = Math.max(-WINDOW_HALF, Math.min(WINDOW_HALF, idx - WINDOW_HALF));
    if (nextOffset !== activeOffsetRef.current) {
      activeOffsetRef.current = nextOffset;
      setActiveOffset(nextOffset);
    }

    // Only silently re-anchor if user gets near either edge of the 25-month strip
    if (reanchorTimerRef.current !== null) {
      window.clearTimeout(reanchorTimerRef.current);
    }
    if (Math.abs(nextOffset) >= WINDOW_HALF - 2) {
      reanchorTimerRef.current = window.setTimeout(() => {
        if (recenteringRef.current || programmaticTargetRef.current !== null) return;
        const cur = carouselRef.current;
        if (!cur || cur.clientWidth <= 0) return;
        const settledOffset = Math.round(cur.scrollLeft / cur.clientWidth) - WINDOW_HALF;
        if (Math.abs(settledOffset) >= WINDOW_HALF - 2) {
          const target = addMonths(anchorYM.year, anchorYM.month, settledOffset);
          activeOffsetRef.current = 0;
          setActiveOffset(0);
          setAnchorYM(target);
        }
      }, 260);
    }
  }

  function jumpToToday() {
    const d = new Date();
    const target = { year: d.getFullYear(), month: d.getMonth() + 1 };
    const diff = (target.year - anchorYM.year) * 12 + (target.month - anchorYM.month);
    setSelectedDate(getTodayIso());
    if (Math.abs(diff) <= WINDOW_HALF - 2) {
      scrollToOffset(diff, true);
    } else {
      setActiveOffset(0);
      setAnchorYM(target);
    }
  }

  function openScheduleModal(target: SchedulableTarget | null, defaultDate?: string | null) {
    setScheduleTarget(target);
    setScheduleDefaultDate(defaultDate ?? null);
    setScheduleModalOpen(true);
  }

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
      clearMonthCache();
      await loadCalendar(calYear, calMonth, { force: true });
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
        clearMonthCache();
      await loadCalendar(calYear, calMonth, { force: true });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not remove workout from Garmin calendar');
      } finally {
        setDeletingCalendarKey(null);
      }
    }
  }

  function renderCalendarItemCard(item: CalendarItem, showDate = true) {
    const cat = itemCategory(item);
    const isActivity = cat === 'activity';
    const isDeletable =
      (item.source === 'okter' && Boolean(item.schedule_id)) ||
      (item.source === 'garmin' && typeof item.id === 'number' && item.item_type === 'workout');
    const isDeleting =
      deletingCalendarKey === `${item.id}-${item.date}` ||
      (item.schedule_id != null && deletingScheduleId === item.schedule_id);

    return (
      <div
        key={`${item.id}-${item.date}-${item.title}`}
        className="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 flex items-center justify-between gap-3"
      >
        <div
          className={`flex-1 min-w-0 ${item.workout_id || item.template_id ? 'cursor-pointer' : ''}`}
          onClick={() => {
            if (item.workout_id) openGarminDetail(item.workout_id);
            else if (item.template_id) openLocalDetail(item.template_id);
          }}
        >
          <div className="flex items-center gap-2 flex-wrap">
            {showDate && <span className="text-xs font-mono text-emerald-400">{item.date}</span>}
            {isActivity && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold inline-flex items-center gap-1">
                <CheckCircle2 className="w-2.5 h-2.5" /> Completed
              </span>
            )}
            {!isActivity && item.recurrence_label && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-orange/15 text-brand-apricot font-medium inline-flex items-center gap-1">
                <Repeat className="w-2.5 h-2.5" /> {item.recurrence_label}
              </span>
            )}
          </div>
          <div className="font-semibold text-sm text-white mt-0.5 truncate">{item.title}</div>
          <div className="text-xs text-zinc-400 capitalize mt-0.5">
            {isActivity
              ? 'Garmin Activity'
              : item.source === 'okter'
                ? 'Økter schedule'
                : item.item_type}{' '}
            · {(item.sport_type || 'workout').replace(/_/g, ' ')}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isActivity && typeof item.id === 'number' && (
            <a
              href={`https://connect.garmin.com/modern/activity/${item.id}`}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold inline-flex items-center gap-1"
            >
              Garmin <ExternalLink className="w-3 h-3" />
            </a>
          )}

          {isDeletable && (
            <button
              type="button"
              disabled={isDeleting}
              onClick={() => handleRemoveCalendarItem(item)}
              className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-red-400 hover:border-red-500/30 disabled:opacity-40"
              aria-label={`Remove ${item.title} from calendar`}
              title={
                item.source === 'okter'
                  ? 'Delete schedule rule & remove from calendar'
                  : 'Remove from Garmin calendar'
              }
            >
              {isDeleting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-red-400" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {!isActivity && (item.workout_id || item.template_id || item.source === 'okter') && (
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
    );
  }

  const isSelectedDatePast = selectedDate < todayIso;

  return (
    <div className="space-y-4 pb-28">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight text-white">Calendar</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              clearMonthCache();
              loadCalendar(calYear, calMonth, { force: true });
            }}
            className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white"
            aria-label="Refresh calendar"
          >
            <RefreshCw className={`w-4 h-4 ${calLoading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() =>
              openScheduleModal(null, viewMode === 'grid' && !isSelectedDatePast ? selectedDate : null)
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500 text-zinc-950 text-xs font-semibold"
          >
            <CalendarPlus className="w-4 h-4" /> Schedule
          </button>
        </div>
      </div>

      {/* View Mode Switcher: Full Calendar Grid vs Month List */}
      <div className="grid grid-cols-2 p-1 rounded-2xl bg-zinc-900 border border-zinc-800 text-xs font-semibold">
        <button
          type="button"
          onClick={() => setViewMode('grid')}
          className={`py-2.5 rounded-xl transition inline-flex items-center justify-center gap-1.5 ${
            viewMode === 'grid' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <CalendarDays className="w-3.5 h-3.5" /> Full Calendar
        </button>
        <button
          type="button"
          onClick={() => setViewMode('list')}
          className={`py-2.5 rounded-xl transition inline-flex items-center justify-center gap-1.5 ${
            viewMode === 'list' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <List className="w-3.5 h-3.5" /> Month List
        </button>
      </div>

      {notice && (
        <div className="rounded-2xl bg-emerald-500/10 border border-emerald-500/30 p-3.5 text-xs text-emerald-300">
          {notice}
        </div>
      )}

      {error && (
        <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3.5 text-xs text-red-300">{error}</div>
      )}

      {/* Collapsible Scheduled Rules Section (closed by default) */}
      {schedules.length > 0 && (
        <div className="rounded-2xl bg-zinc-900 border border-zinc-800 overflow-hidden">
          <button
            type="button"
            onClick={() => setRulesExpanded((v) => !v)}
            aria-expanded={rulesExpanded}
            className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-zinc-800/40 transition"
          >
            <span className="text-xs font-bold uppercase tracking-wider text-zinc-300 flex items-center gap-2">
              <Repeat className="w-3.5 h-3.5 text-emerald-400" />
              Saved Schedules ({schedules.length})
            </span>
            <ChevronDown
              className={`w-4 h-4 text-zinc-400 transition-transform duration-200 ${
                rulesExpanded ? 'rotate-180' : ''
              }`}
            />
          </button>

          {rulesExpanded && (
            <div className="px-4 pb-4 pt-1 space-y-2.5 border-t border-zinc-800/80">
              {schedules.some((s) => s.sync_to_garmin) && (
                <div className="flex justify-end pt-1">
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
                        clearMonthCache();
      await loadCalendar(calYear, calMonth, { force: true });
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
                </div>
              )}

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
        </div>
      )}

      {/* Month Switcher Bar (updates live mid-swipe!) */}
      {(() => {
        const displayIsCurrent = calYear === now.getFullYear() && calMonth === now.getMonth() + 1;
        return (
          <div className="flex items-center justify-between rounded-2xl bg-zinc-900 border border-zinc-800 px-3.5 py-2.5">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-300"
              aria-label="Previous month"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2">
              <CalendarIcon className="w-4 h-4 text-emerald-400" />
              <span className="font-semibold text-sm text-white">
                {MONTH_NAMES[calMonth - 1]} {calYear}
              </span>
              {!displayIsCurrent && (
                <button
                  type="button"
                  onClick={jumpToToday}
                  className="px-2 py-0.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[10px] font-semibold text-emerald-300"
                >
                  Today
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => shiftMonth(1)}
              className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-300"
              aria-label="Next month"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        );
      })()}

      {/* Full Calendar Grid View (25-month continuous horizontal scroll-snap strip) */}
      {viewMode === 'grid' && (
        <div className="space-y-3">
          <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-3.5 space-y-2 overflow-hidden">
            {/* Weekday headers stay pinned while month grids glide horizontally */}
            <div className="grid grid-cols-7 text-center">
              {WEEKDAY_HEADERS.map((wd) => (
                <div key={wd} className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 py-1">
                  {wd}
                </div>
              ))}
            </div>

            {/* 25-panel continuous horizontal scroll-snap track (zero recenter lockout) */}
            <div
              ref={carouselRef}
              onScroll={handleCarouselScroll}
              onTouchStart={cancelProgrammaticScroll}
              onWheel={cancelProgrammaticScroll}
              className="flex overflow-x-auto snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              style={{ WebkitOverflowScrolling: 'touch' }}
            >
              {slides.map((slide) => (
                <div
                  key={slide.key}
                  className="w-full shrink-0 snap-center grid grid-cols-7 gap-1 content-start"
                >
                  {slide.cells.map((cell, idx) => {
                    if (!cell.iso || cell.day === null) {
                      return <div key={`empty-${slide.key}-${idx}`} className="aspect-square" />;
                    }
                    const dayItems = slide.byDate.get(cell.iso) ?? [];
                    const isToday = cell.iso === todayIso;
                    const isSelected = cell.iso === selectedDate;

                    const hasActivity = dayItems.some((i) => itemCategory(i) === 'activity');
                    const hasScheduled = dayItems.some((i) => itemCategory(i) === 'workout');
                    const hasEvent = dayItems.some((i) => itemCategory(i) === 'event');

                    return (
                      <button
                        key={cell.iso}
                        type="button"
                        onClick={() => setSelectedDate(cell.iso!)}
                        className={`aspect-square rounded-2xl flex flex-col items-center justify-center gap-1 transition relative border ${
                          isSelected
                            ? 'bg-zinc-800 border-emerald-500/60 text-white shadow-sm'
                            : isToday
                              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                              : dayItems.length > 0
                                ? 'bg-zinc-950/75 border-zinc-800/90 text-zinc-100 hover:border-zinc-700'
                                : 'bg-transparent border-transparent text-zinc-400 hover:bg-zinc-950/50'
                        }`}
                      >
                        <span
                          className={`text-xs font-semibold tabular-nums leading-none ${
                            isToday && !isSelected
                              ? 'text-emerald-300 font-bold'
                              : isSelected
                                ? 'text-white font-bold'
                                : ''
                          }`}
                        >
                          {cell.day}
                        </span>

                        {/* Compact color-coded dots */}
                        <div className="flex items-center justify-center gap-0.5 h-2">
                          {hasActivity && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                          {hasScheduled && <span className="w-1.5 h-1.5 rounded-full bg-brand-orange" />}
                          {hasEvent && <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>

            {/* Compact Legend */}
            <div className="flex items-center justify-center gap-4 pt-2 border-t border-zinc-800/80 text-[10px] text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400" /> Completed
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-brand-orange" /> Scheduled
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-sky-400" /> Event
              </span>
            </div>
          </div>

          {/* Selected Day Agenda */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <div className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                {selectedDate === todayIso ? `Today · ${formatReadableDate(selectedDate)}` : formatReadableDate(selectedDate)}
              </div>
              {!isSelectedDatePast && (
                <button
                  type="button"
                  onClick={() => openScheduleModal(null, selectedDate)}
                  className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add
                </button>
              )}
            </div>

            {calLoading ? (
              <div className="py-8 text-center text-sm text-zinc-400 flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading calendar...
              </div>
            ) : selectedDayItems.length === 0 ? (
              <div className="rounded-2xl bg-zinc-900/70 border border-dashed border-zinc-800 p-5 text-center space-y-2">
                <p className="text-xs text-zinc-400">
                  {isSelectedDatePast
                    ? `No workouts logged on ${formatReadableDate(selectedDate)}.`
                    : `Nothing scheduled or logged on ${formatReadableDate(selectedDate)}.`}
                </p>
                {!isSelectedDatePast && (
                  <button
                    type="button"
                    onClick={() => openScheduleModal(null, selectedDate)}
                    className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-emerald-300 font-semibold text-xs inline-flex items-center gap-1.5"
                  >
                    <CalendarPlus className="w-3.5 h-3.5" /> Schedule for this day
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">{selectedDayItems.map((item) => renderCalendarItemCard(item, false))}</div>
            )}
          </div>
        </div>
      )}

      {/* By-Month List View (supports horizontal swipe between months) */}
      {viewMode === 'list' && (
        <div
          onTouchStart={(e) => {
            const t = e.touches[0];
            if (t) listTouchRef.current = { x: t.clientX, y: t.clientY };
          }}
          onTouchEnd={(e) => {
            const start = listTouchRef.current;
            listTouchRef.current = null;
            const t = e.changedTouches[0];
            if (!start || !t) return;
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
              commitMonthDelta(dx < 0 ? 1 : -1);
            }
          }}
        >
          {calLoading ? (
            <div className="py-10 text-center text-sm text-zinc-400 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading calendar...
            </div>
          ) : calItems.length === 0 ? (
            <div className="rounded-2xl bg-zinc-900 border border-zinc-800 p-6 text-center space-y-3">
              <p className="text-sm text-zinc-400">No workouts scheduled or logged for {MONTH_NAMES[calMonth - 1]}.</p>
              <button
                type="button"
                onClick={() => openScheduleModal(null)}
                className="px-4 py-2 rounded-xl bg-emerald-500 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5"
              >
                <CalendarPlus className="w-4 h-4" /> Schedule a Workout
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">{calItems.map((item) => renderCalendarItemCard(item, true))}</div>
          )}
        </div>
      )}

      {/* Workout Preview Modal */}
      {(detailLoading || detail) && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 max-h-[85vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-5 py-4 border-b border-zinc-800">
              <h3 className="font-bold text-base text-white truncate">{detail?.name ?? 'Loading workout...'}</h3>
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
                      const isStrength =
                        detail.sport_type === 'strength_training' && (ex.target_type ?? 'reps') === 'reps';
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
                    openScheduleModal(target, viewMode === 'grid' ? selectedDate : null);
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

      <ScheduleWorkoutModal
        open={scheduleModalOpen}
        initialTarget={scheduleTarget}
        defaultDate={scheduleDefaultDate}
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
          clearMonthCache();
      await loadCalendar(calYear, calMonth, { force: true });
        }}
      />
    </div>
  );
}
