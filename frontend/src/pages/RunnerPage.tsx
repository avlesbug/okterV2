import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudOff,
  FastForward,
  Flame,
  Gauge,
  GripVertical,
  List,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import { api, type ExerciseCatalogItem, type ProgressionRule, type SessionSet, type WorkoutSession } from '../api/client';
import { EditIntervalsModal } from '../components/EditIntervalsModal';
import { ExercisePickerModal } from '../components/ExercisePickerModal';
import { NumericInput } from '../components/NumericInput';
import { offlineDb } from '../offline/db';
import { getWeightStepForExercise } from '../utils/progression';

interface Props {
  sessionId: number;
  onBack: () => void;
  onFinished: (session: WorkoutSession) => void;
  onDiscarded: () => void;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function formatDistance(meters?: number | null): string {
  if (!meters || meters <= 0) return '—';
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${Number.isInteger(km) ? km : km.toFixed(2)} km`;
  }
  return `${Math.round(meters)} m`;
}

function formatPaceFromKmh(kmh: number): string {
  if (!kmh || kmh <= 0) return '—';
  const secPerKm = Math.round(3600 / kmh);
  const m = Math.floor(secPerKm / 60);
  const s = secPerKm % 60;
  return `${m}:${String(s).padStart(2, '0')} /km`;
}

function computeKmh(distanceM?: number | null, durationSec?: number | null): number {
  if (!distanceM || distanceM <= 0 || !durationSec || durationSec <= 0) return 0;
  return Number(((distanceM / 1000) / (durationSec / 3600)).toFixed(1));
}

function parseSpeedKmhFromSummary(summary?: string | null): number {
  if (!summary) return 0;
  // Match speed targets like "Speed · 12–13 km/h" or "Speed · 12.5 km/h"
  if (/km\/h/i.test(summary)) {
    const nums = Array.from(summary.matchAll(/(\d+(?:\.\d+)?)/g))
      .map((m) => Number(m[1]))
      .filter((v) => v > 0);
    if (nums.length > 0) {
      const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
      return Number(avg.toFixed(1));
    }
  }
  // Match pace targets like "Tempo · 3:30–3:31 /km" or "Tempo · 5:00 /km"
  const paceMatches = Array.from(summary.matchAll(/(\d+):(\d{2})/g));
  if (paceMatches.length > 0) {
    const secs = paceMatches.map((m) => Number(m[1]) * 60 + Number(m[2])).filter((v) => v > 0);
    if (secs.length > 0) {
      const avgSecPerKm = secs.reduce((a, b) => a + b, 0) / secs.length;
      return Number((3600 / avgSecPerKm).toFixed(1));
    }
  }
  return 0;
}

function parseUtcMs(iso: string): number {
  const normalized = /[zZ]|[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}Z`;
  return new Date(normalized).getTime();
}

export function RunnerPage({ sessionId, onBack, onFinished, onDiscarded }: Props) {
  const [session, setSession] = useState<WorkoutSession | null>(null);
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [sets, setSets] = useState<SessionSet[]>([]);
  const [progressionRules, setProgressionRules] = useState<ProgressionRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'offline'>('saved');
  const [elapsedSec, setElapsedSec] = useState(0);

  // Exercise-by-exercise navigation & real-time animated drag-reorder state
  const [currentBlockPos, setCurrentBlockPos] = useState(0);
  const [selectedSetIndex, setSelectedSetIndex] = useState<number | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [dragScope, setDragScope] = useState<'inline' | 'overview' | null>(null);
  const [dragFromPos, setDragFromPos] = useState<number | null>(null);
  const [dragOverPos, setDragOverPos] = useState<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [dragShiftPx, setDragShiftPx] = useState(0);
  const [dragSettling, setDragSettling] = useState(false);
  const dragSettleTimerRef = useRef<number | null>(null);

  // Timestamp-based rest timer (survives iOS screen lock!)
  const [restEndsAt, setRestEndsAt] = useState<number | null>(null);
  const [restDurationSec, setRestDurationSec] = useState<number>(90);
  const [restRemaining, setRestRemaining] = useState(0);

  // Interval timer for timed cardio steps (running/rowing/rest blocks)
  const [intervalEndsAt, setIntervalEndsAt] = useState<number | null>(null);
  const [intervalRemaining, setIntervalRemaining] = useState<number | null>(null);

  // Count-up stopwatch for lap-button cardio steps (e.g. Warmup, Cooldown)
  const [lapTimerStartedAt, setLapTimerStartedAt] = useState<number | null>(null);
  const [lapBaseElapsedSec, setLapBaseElapsedSec] = useState<number>(0);
  const [lapElapsedSec, setLapElapsedSec] = useState<number>(0);

  // Exact treadmill speed overrides (km/h) per set index & manual distance override guard
  const [stepSpeedOverrides, setStepSpeedOverrides] = useState<Record<number, number>>({});
  const [manualDistSetIndex, setManualDistSetIndex] = useState<number | null>(null);

  // Auto-advance timers (hands-free flow: run -> recovery/pause -> next run -> next block)
  const [autoAdvance, setAutoAdvance] = useState<boolean>(
    () => localStorage.getItem('okter_auto_advance') === 'true',
  );
  const autoAdvanceRef = useRef(autoAdvance);
  autoAdvanceRef.current = autoAdvance;
  const restEndsAtRef = useRef<number | null>(restEndsAt);
  restEndsAtRef.current = restEndsAt;
  const pendingAutoStartRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const onIntervalCompleteRef = useRef<() => void>(() => {});
  const onRestCompleteRef = useRef<() => void>(() => {});

  function unlockAudio() {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
    } catch {
      // Ignore audio errors on restricted devices
    }
  }

  function playTransitionCue(kind: 'rest' | 'go' | 'done') {
    try {
      if (navigator.vibrate) {
        navigator.vibrate(kind === 'done' ? [120, 60, 120, 60, 200] : kind === 'go' ? [100, 60, 140] : [120]);
      }
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      const tones =
        kind === 'done'
          ? [
              { freq: 660, start: 0, dur: 0.12 },
              { freq: 880, start: 0.14, dur: 0.12 },
              { freq: 1320, start: 0.28, dur: 0.22 },
            ]
          : kind === 'go'
            ? [
                { freq: 880, start: 0, dur: 0.11 },
                { freq: 1175, start: 0.13, dur: 0.18 },
              ]
            : [{ freq: 660, start: 0, dur: 0.18 }];

      for (const t of tones) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(t.freq, now + t.start);
        gain.gain.setValueAtTime(0.001, now + t.start);
        gain.gain.exponentialRampToValueAtTime(0.18, now + t.start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + t.start + t.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + t.start);
        osc.stop(now + t.start + t.dur + 0.02);
      }
    } catch {
      // Ignore Web Audio failures
    }
  }

  function toggleAutoAdvance() {
    unlockAudio();
    setAutoAdvance((prev) => {
      const next = !prev;
      localStorage.setItem('okter_auto_advance', String(next));
      autoAdvanceRef.current = next;
      return next;
    });
  }

  // Screen Wake Lock
  const [wakeLocked, setWakeLocked] = useState(false);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  // Modals
  const [pickerOpen, setPickerOpen] = useState(false);
  const [finishModal, setFinishModal] = useState(false);
  const [editIntervalsOpen, setEditIntervalsOpen] = useState(false);
  const [discardModal, setDiscardModal] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [syncToGarmin, setSyncToGarmin] = useState(true);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Treadmill / Cardio calibration fields inside Finish modal
  const [isTreadmill, setIsTreadmill] = useState(true);
  const [finishDistKm, setFinishDistKm] = useState(0);
  const [finishDurMin, setFinishDurMin] = useState(0);
  const [finishDurSec, setFinishDurSec] = useState(0);

  const syncTimerRef = useRef<number | null>(null);
  const initializedStepRef = useRef(false);

  // Group sets by block_index so each step is one exercise (or one superset / warmup block)
  const groupedBlocks = useMemo(() => {
    const map = new Map<
      number,
      { blockIndex: number; label: string; items: { set: SessionSet; index: number }[] }
    >();
    sets.forEach((s, index) => {
      const existing = map.get(s.block_index);
      if (existing) {
        existing.items.push({ set: s, index });
      } else {
        map.set(s.block_index, {
          blockIndex: s.block_index,
          label: s.block_label || s.display_name,
          items: [{ set: s, index }],
        });
      }
    });
    return Array.from(map.values());
  }, [sets]);

  // Load progression rules for smart -/+ weight stepper increments
  useEffect(() => {
    api.getProgressionRules().then(setProgressionRules).catch(() => {});
  }, []);

  // Load session from backend & reconcile with any newer offline IndexedDB draft
  useEffect(() => {
    let cancelled = false;
    initializedStepRef.current = false;
    async function load() {
      setLoading(true);
      try {
        const [remote, draft] = await Promise.all([
          api.getSession(sessionId).catch(() => null),
          offlineDb.drafts.get(sessionId).catch(() => undefined),
        ]);
        if (cancelled) return;

        if (draft && draft.dirty) {
          setSession(remote);
          setName(draft.name);
          setNotes(draft.notes);
          setSets(draft.sets);
          setRestEndsAt(draft.restEndsAt);
          if (draft.restDurationSec) setRestDurationSec(draft.restDurationSec);
          setSaveState('offline');
        } else if (remote) {
          setSession(remote);
          setName(remote.name);
          setNotes(remote.notes ?? '');
          setSets(remote.sets ?? []);
          if (draft?.restEndsAt && draft.restEndsAt > Date.now()) {
            setRestEndsAt(draft.restEndsAt);
            if (draft.restDurationSec) setRestDurationSec(draft.restDurationSec);
          }
        } else {
          setError('Could not load workout session.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  // Jump automatically to the first block with an incomplete set on initial load
  useEffect(() => {
    if (loading || initializedStepRef.current || groupedBlocks.length === 0) return;
    const firstIncompleteBlock = groupedBlocks.findIndex((b) => b.items.some((i) => !i.set.completed));
    setCurrentBlockPos(firstIncompleteBlock >= 0 ? firstIncompleteBlock : groupedBlocks.length - 1);
    setSelectedSetIndex(null);
    initializedStepRef.current = true;
  }, [loading, groupedBlocks]);

  // Keep currentBlockPos within bounds if blocks are removed
  useEffect(() => {
    if (groupedBlocks.length === 0) {
      setCurrentBlockPos(0);
    } else if (currentBlockPos >= groupedBlocks.length) {
      setCurrentBlockPos(groupedBlocks.length - 1);
    }
  }, [groupedBlocks.length, currentBlockPos]);

  // Elapsed session timer (starts cleanly at 0:00 using UTC-normalized timestamp)
  useEffect(() => {
    if (!session?.started_at) return;
    const startMs = parseUtcMs(session.started_at);
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [session?.started_at]);

  // Timestamp-based rest countdown (always accurate after screen unlock)
  useEffect(() => {
    if (!restEndsAt) {
      setRestRemaining(0);
      return;
    }
    let fired = false;
    const tick = () => {
      const rem = Math.ceil((restEndsAt - Date.now()) / 1000);
      if (rem <= 0) {
        setRestRemaining(0);
        setRestEndsAt(null);
        restEndsAtRef.current = null;
        if (!fired) {
          fired = true;
          onRestCompleteRef.current();
        }
      } else {
        setRestRemaining(rem);
      }
    };
    tick();
    const id = window.setInterval(tick, 400);
    const onVis = () => tick();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [restEndsAt]);

  // Timestamp-based countdown for active timed cardio interval
  useEffect(() => {
    if (!intervalEndsAt) return;
    let fired = false;
    const tick = () => {
      const rem = Math.ceil((intervalEndsAt - Date.now()) / 1000);
      if (rem <= 0) {
        setIntervalRemaining(0);
        setIntervalEndsAt(null);
        if (!fired) {
          fired = true;
          onIntervalCompleteRef.current();
        }
      } else {
        setIntervalRemaining(rem);
      }
    };
    tick();
    const id = window.setInterval(tick, 300);
    const onVis = () => tick();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [intervalEndsAt]);

  // Timestamp-based count-up stopwatch for lap-button / distance cardio steps
  useEffect(() => {
    if (!lapTimerStartedAt) return;
    const tick = () => {
      const runningSec = Math.max(0, Math.floor((Date.now() - lapTimerStartedAt) / 1000));
      setLapElapsedSec(lapBaseElapsedSec + runningSec);
    };
    tick();
    const id = window.setInterval(tick, 300);
    const onVis = () => tick();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [lapTimerStartedAt, lapBaseElapsedSec]);

  // Release Wake Lock & drag timers on unmount
  useEffect(() => {
    return () => {
      wakeLockRef.current?.release().catch(() => {});
      if (dragSettleTimerRef.current) window.clearTimeout(dragSettleTimerRef.current);
    };
  }, []);

  async function toggleWakeLock() {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!nav.wakeLock) return;
    if (wakeLocked && wakeLockRef.current) {
      await wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
      setWakeLocked(false);
      return;
    }
    try {
      wakeLockRef.current = await nav.wakeLock.request('screen');
      setWakeLocked(true);
    } catch {
      setWakeLocked(false);
    }
  }

  function persistChange(
    nextName: string,
    nextNotes: string,
    nextSets: SessionSet[],
    nextRestEnds: number | null = restEndsAt,
    nextRestDuration: number = restDurationSec,
  ) {
    setName(nextName);
    setNotes(nextNotes);
    setSets(nextSets);

    offlineDb.drafts
      .put({
        sessionId,
        name: nextName,
        notes: nextNotes,
        sets: nextSets,
        restEndsAt: nextRestEnds,
        restDurationSec: nextRestDuration,
        dirty: true,
        updatedAt: Date.now(),
      })
      .catch(() => {});

    setSaveState('saving');
    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(async () => {
      try {
        await api.syncSessionSets(sessionId, {
          name: nextName,
          notes: nextNotes,
          sets: nextSets.map((s, idx) => ({ ...s, order_index: idx })),
        });
        await offlineDb.drafts.update(sessionId, { dirty: false });
        setSaveState('saved');
      } catch {
        setSaveState('offline');
      }
    }, 650);
  }

  function updateSet(index: number, patch: Partial<SessionSet>) {
    const next = sets.map((s, i) => (i === index ? { ...s, ...patch } : s));
    let nextRest = restEndsAt;
    let nextRestDur = restDurationSec;

    if (patch.completed === true) {
      const hasRecovery = next[index].rest_sec > 0;
      const workoutAllDone = next.every((s) => s.completed);

      if (hasRecovery && !workoutAllDone) {
        nextRestDur = next[index].rest_sec;
        nextRest = Date.now() + nextRestDur * 1000;
        restEndsAtRef.current = nextRest;
        setRestDurationSec(nextRestDur);
        setRestEndsAt(nextRest);
        pendingAutoStartRef.current = false;
        if (autoAdvanceRef.current) {
          playTransitionCue('rest');
        }
      } else if (!workoutAllDone && autoAdvanceRef.current) {
        // No recovery timer after this step — auto-start the next timed step as soon as it becomes active
        pendingAutoStartRef.current = true;
      }

      // Check if every set in the current block is now completed -> auto-advance to next exercise!
      const currentBlock = groupedBlocks[currentBlockPos];
      if (currentBlock) {
        const blockDone = currentBlock.items.every((item) => next[item.index]?.completed);
        if (blockDone) {
          if (currentBlockPos < groupedBlocks.length - 1) {
            setCurrentBlockPos(currentBlockPos + 1);
            setSelectedSetIndex(null);
          } else if (workoutAllDone) {
            pendingAutoStartRef.current = false;
            if (autoAdvanceRef.current) {
              playTransitionCue('done');
            }
            openFinishModal();
          }
        } else {
          // Move focus to the next uncompleted set in this block
          const nextInBlock = currentBlock.items.find((item) => !next[item.index]?.completed);
          setSelectedSetIndex(nextInBlock ? nextInBlock.index : null);
        }
      }
    }

    persistChange(name, notes, next, nextRest, nextRestDur);
  }

  function addSetToBlock(blockIndex: number) {
    const blockSets = sets.filter((s) => s.block_index === blockIndex);
    const last = blockSets[blockSets.length - 1];
    if (!last) return;
    const newSet: SessionSet = {
      ...last,
      id: undefined,
      round_index: last.round_index + 1,
      total_rounds: Math.max(last.total_rounds, last.round_index + 2),
      completed: false,
      completed_at: null,
    };
    const insertAt = sets.lastIndexOf(last) + 1;
    const next = [...sets.slice(0, insertAt), newSet, ...sets.slice(insertAt)].map((s, idx) => ({
      ...s,
      order_index: idx,
    }));
    persistChange(name, notes, next);
    setSelectedSetIndex(insertAt);
  }

  function removeSet(index: number) {
    const next = sets.filter((_, i) => i !== index).map((s, idx) => ({ ...s, order_index: idx }));
    setSelectedSetIndex(null);
    persistChange(name, notes, next);
  }

  function reorderBlock(fromPos: number, toPos: number) {
    if (
      fromPos === toPos ||
      fromPos < 0 ||
      toPos < 0 ||
      fromPos >= groupedBlocks.length ||
      toPos >= groupedBlocks.length
    ) {
      return;
    }

    const activeBlockOriginalIndex = groupedBlocks[currentBlockPos]?.blockIndex;
    const nextBlocks = [...groupedBlocks];
    const [moved] = nextBlocks.splice(fromPos, 1);
    nextBlocks.splice(toPos, 0, moved);

    // Flatten with contiguous block_index and order_index so backend & .FIT upload preserve the new order
    const flattened: SessionSet[] = [];
    let orderIdx = 0;
    let nextCurrentPos = currentBlockPos;

    nextBlocks.forEach((blk, newBlockIdx) => {
      if (blk.blockIndex === activeBlockOriginalIndex) {
        nextCurrentPos = newBlockIdx;
      }
      blk.items.forEach(({ set: itemSet }) => {
        flattened.push({
          ...itemSet,
          block_index: newBlockIdx,
          order_index: orderIdx++,
        });
      });
    });

    setCurrentBlockPos(nextCurrentPos);
    setSelectedSetIndex(null);
    setStepSpeedOverrides({});
    setManualDistSetIndex(null);
    persistChange(name, notes, flattened);
  }

  function handleGripPointerDown(e: React.PointerEvent, idx: number, scope: 'inline' | 'overview') {
    if (dragSettling) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture?.(e.pointerId);

    const rowEls = Array.from(document.querySelectorAll<HTMLElement>(`[data-drag-scope="${scope}"]`)).sort(
      (a, b) => Number(a.getAttribute('data-drag-pos')) - Number(b.getAttribute('data-drag-pos')),
    );
    const rowMetrics = rowEls.map((el) => {
      const rect = el.getBoundingClientRect();
      return { top: rect.top, height: rect.height, center: rect.top + rect.height / 2 };
    });
    const draggedMetric = rowMetrics[idx];
    if (!draggedMetric) return;

    const gap =
      rowMetrics.length > 1 ? Math.max(0, rowMetrics[1].top - (rowMetrics[0].top + rowMetrics[0].height)) : 0;
    const shiftPx = draggedMetric.height + gap;
    const minDy = rowMetrics[0].top - draggedMetric.top - 10;
    const lastMetric = rowMetrics[rowMetrics.length - 1];
    const maxDy = lastMetric.top + lastMetric.height - (draggedMetric.top + draggedMetric.height) + 10;

    const startClientY = e.clientY;
    let currentOver = idx;

    if (navigator.vibrate) {
      try {
        navigator.vibrate(12);
      } catch {
        // Ignore vibration restrictions
      }
    }

    setDragScope(scope);
    setDragFromPos(idx);
    setDragOverPos(idx);
    setDragShiftPx(shiftPx);
    setDragOffsetY(0);
    setDragSettling(false);

    const onMove = (ev: PointerEvent) => {
      const dy = Math.min(maxDy, Math.max(minDy, ev.clientY - startClientY));
      setDragOffsetY(dy);

      const dragCenterY = draggedMetric.center + dy;
      let nextOver = idx;
      if (dy > 0) {
        for (let k = idx + 1; k < rowMetrics.length; k++) {
          if (dragCenterY > rowMetrics[k].center) nextOver = k;
        }
      } else if (dy < 0) {
        for (let k = idx - 1; k >= 0; k--) {
          if (dragCenterY < rowMetrics[k].center) nextOver = k;
        }
      }

      if (nextOver !== currentOver) {
        currentOver = nextOver;
        setDragOverPos(nextOver);
        if (navigator.vibrate) {
          try {
            navigator.vibrate(8);
          } catch {
            // Ignore
          }
        }
      }
    };

    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);

      const targetMetric = rowMetrics[currentOver];
      const settleOffset =
        currentOver === idx || !targetMetric
          ? 0
          : currentOver > idx
            ? targetMetric.top + targetMetric.height - (draggedMetric.top + draggedMetric.height)
            : targetMetric.top - draggedMetric.top;

      setDragSettling(true);
      setDragOffsetY(settleOffset);

      if (dragSettleTimerRef.current) window.clearTimeout(dragSettleTimerRef.current);
      dragSettleTimerRef.current = window.setTimeout(() => {
        if (currentOver !== idx) {
          reorderBlock(idx, currentOver);
        }
        setDragScope(null);
        setDragFromPos(null);
        setDragOverPos(null);
        setDragOffsetY(0);
        setDragShiftPx(0);
        setDragSettling(false);
        dragSettleTimerRef.current = null;
      }, 165);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  }

  function getRowDragPresentation(idx: number, scope: 'inline' | 'overview') {
    const active = dragScope === scope && dragFromPos !== null && dragOverPos !== null;
    if (!active) {
      return {
        isDragging: false,
        displayOrder: idx + 1,
        style: undefined as React.CSSProperties | undefined,
      };
    }

    if (dragFromPos === idx) {
      return {
        isDragging: true,
        displayOrder: dragOverPos + 1,
        style: {
          transform: `translate3d(0, ${dragOffsetY}px, 0) scale(${dragSettling ? 1 : 1.02})`,
          transition: dragSettling
            ? 'transform 160ms cubic-bezier(0.2, 0.9, 0.3, 1), box-shadow 160ms ease'
            : 'box-shadow 140ms ease',
          willChange: 'transform',
        } as React.CSSProperties,
      };
    }

    let shiftY = 0;
    let displayOrder = idx + 1;
    if (dragOverPos > dragFromPos && idx > dragFromPos && idx <= dragOverPos) {
      shiftY = -dragShiftPx;
      displayOrder = idx;
    } else if (dragOverPos < dragFromPos && idx >= dragOverPos && idx < dragFromPos) {
      shiftY = dragShiftPx;
      displayOrder = idx + 2;
    }

    return {
      isDragging: false,
      displayOrder,
      style: {
        transform: `translate3d(0, ${shiftY}px, 0)`,
        transition: 'transform 200ms cubic-bezier(0.2, 0.9, 0.3, 1)',
        willChange: 'transform',
      } as React.CSSProperties,
    };
  }

  function addExerciseBlock(ex: ExerciseCatalogItem) {
    const nextBlockIndex = sets.length > 0 ? Math.max(...sets.map((s) => s.block_index)) + 1 : 0;
    const newSets: SessionSet[] = [0, 1, 2].map((r) => ({
      block_index: nextBlockIndex,
      block_label: ex.display_name,
      round_index: r,
      total_rounds: 3,
      order_index: sets.length + r,
      set_type: 'working',
      garmin_category: ex.category,
      garmin_exercise_name: ex.exercise_name,
      display_name: ex.display_name,
      target_reps: 8,
      actual_reps: 8,
      target_weight_kg: 0,
      actual_weight_kg: 0,
      progression_note: null,
      duration_sec: 40,
      rest_sec: 90,
      completed: false,
    }));
    const newBlockPos = groupedBlocks.length;
    persistChange(name, notes, [...sets, ...newSets]);
    setCurrentBlockPos(newBlockPos);
    setSelectedSetIndex(null);
  }

  function syncFinishTotalsFromSets(targetSets: SessionSet[]) {
    const doneSteps = targetSets.filter((s) => s.completed);
    const sumDistM = doneSteps.reduce((acc, s) => acc + (s.target_distance_m ?? 0), 0);
    const sumDurSec = doneSteps.reduce(
      (acc, s) => acc + (s.target_duration_sec ?? s.duration_sec ?? 0) + (s.rest_sec ?? 0),
      0,
    );
    const initialSec = sumDurSec > 0 ? sumDurSec : Math.max(60, elapsedSec);
    setFinishDistKm(Number((sumDistM / 1000).toFixed(2)));
    setFinishDurMin(Math.floor(initialSec / 60));
    setFinishDurSec(initialSec % 60);
  }

  function openFinishModal() {
    if (isCardioSession) {
      syncFinishTotalsFromSets(sets);
      setIsTreadmill(
        session?.sport_type === 'treadmill_running' || session?.sport_type === 'running',
      );
    }
    setFinishModal(true);
  }

  function handleEditIntervalFromModal(index: number, patch: Partial<SessionSet>, speedOverride?: number) {
    if (speedOverride !== undefined) {
      setStepSpeedOverrides((prev) => ({ ...prev, [index]: speedOverride }));
    }
    const next = sets.map((s, i) => (i === index ? { ...s, ...patch } : s));
    persistChange(name, notes, next);
    syncFinishTotalsFromSets(next);
  }

  async function handleFinish() {
    setFinishing(true);
    setError(null);
    const totalCalibratedSec = finishDurMin * 60 + finishDurSec;
    const finalSportType = isCardioSession
      ? session?.sport_type === 'running' || session?.sport_type === 'treadmill_running'
        ? isTreadmill
          ? 'treadmill_running'
          : 'running'
        : session?.sport_type
      : undefined;

    try {
      const finished = await api.finishSession(sessionId, {
        name,
        notes,
        sport_type: finalSportType,
        sets: sets.map((s, idx) => ({ ...s, order_index: idx })),
        total_distance_km: isCardioSession && finishDistKm > 0 ? finishDistKm : undefined,
        total_duration_sec: isCardioSession && totalCalibratedSec > 0 ? totalCalibratedSec : undefined,
        sync_to_garmin: syncToGarmin,
      });
      await offlineDb.drafts.delete(sessionId).catch(() => {});
      onFinished(finished);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to finish workout (saved locally)');
      setFinishing(false);
    }
  }

  async function handleDiscard() {
    setDiscarding(true);
    setError(null);
    if (syncTimerRef.current) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    try {
      await api.deleteSession(sessionId);
      await offlineDb.drafts.delete(sessionId).catch(() => {});
      setDiscardModal(false);
      onDiscarded();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to discard workout');
      setDiscarding(false);
      setDiscardModal(false);
    }
  }

  const currentBlock = groupedBlocks[currentBlockPos] ?? null;
  const nextBlock = groupedBlocks[currentBlockPos + 1] ?? null;

  // Active set inside current block: explicitly selected set (if in this block), else first uncompleted, else last
  const activeItem = useMemo(() => {
    if (!currentBlock || currentBlock.items.length === 0) return null;
    if (selectedSetIndex !== null) {
      const match = currentBlock.items.find((i) => i.index === selectedSetIndex);
      if (match) return match;
    }
    return currentBlock.items.find((i) => !i.set.completed) ?? currentBlock.items[currentBlock.items.length - 1];
  }, [currentBlock, selectedSetIndex]);

  const isCardioSession = Boolean(session?.sport_type && session.sport_type !== 'strength_training');

  function resolveStepSpeedKmh(s: SessionSet, index: number, durSec: number): number {
    if (stepSpeedOverrides[index] !== undefined) return stepSpeedOverrides[index];
    const fromSummary = parseSpeedKmhFromSummary(s.target_summary);
    if (fromSummary > 0) return fromSummary;
    return computeKmh(s.target_distance_m, durSec);
  }

  function buildCardioCompletionPatch(
    s: SessionSet,
    index: number,
    opts?: { completedByTimer?: boolean },
  ): Partial<SessionSet> {
    const nowIso = new Date().toISOString();
    const stepTargetSec = s.target_duration_sec ?? s.duration_sec ?? 0;

    if (s.target_type === 'time') {
      let actualSec = stepTargetSec;
      if (!opts?.completedByTimer && intervalRemaining !== null) {
        const elapsedOnStep = Math.max(0, stepTargetSec - intervalRemaining);
        if (elapsedOnStep > 0) actualSec = elapsedOnStep;
      }
      const spd = resolveStepSpeedKmh(s, index, actualSec);
      const derivedDistM =
        manualDistSetIndex === index && s.target_distance_m !== undefined
          ? s.target_distance_m
          : spd > 0 && actualSec > 0
            ? Number(((spd / 3.6) * actualSec).toFixed(1))
            : s.target_distance_m ?? 0;
      return {
        duration_sec: Math.max(1, actualSec),
        target_duration_sec: actualSec,
        target_distance_m: derivedDistM,
        completed: true,
        completed_at: nowIso,
      };
    }

    if (s.target_type === 'distance') {
      const actualSec = lapElapsedSec > 0 ? lapElapsedSec : stepTargetSec;
      return {
        duration_sec: actualSec > 0 ? actualSec : s.duration_sec,
        target_duration_sec: actualSec > 0 ? actualSec : s.target_duration_sec,
        completed: true,
        completed_at: nowIso,
      };
    }

    // Lap-button step (e.g. Warmup, Cooldown)
    const actualSec = lapElapsedSec > 0 ? lapElapsedSec : stepTargetSec;
    const spd = resolveStepSpeedKmh(s, index, actualSec);
    const derivedDistM =
      manualDistSetIndex === index && s.target_distance_m !== undefined
        ? s.target_distance_m
        : spd > 0 && actualSec > 0
          ? Number(((spd / 3.6) * actualSec).toFixed(1))
          : s.target_distance_m ?? 0;
    return {
      duration_sec: actualSec > 0 ? actualSec : Math.max(1, s.duration_sec),
      target_duration_sec: actualSec > 0 ? actualSec : s.target_duration_sec,
      target_distance_m: derivedDistM,
      completed: true,
      completed_at: nowIso,
    };
  }

  // Keep latest auto-advance transition handlers fresh on every render
  onIntervalCompleteRef.current = () => {
    if (!autoAdvanceRef.current || !activeItem) return;
    const { set: activeSet, index: activeIdx } = activeItem;
    if (activeSet.completed || activeSet.target_type !== 'time') return;
    updateSet(activeIdx, buildCardioCompletionPatch(activeSet, activeIdx, { completedByTimer: true }));
  };

  onRestCompleteRef.current = () => {
    if (!autoAdvanceRef.current || !activeItem) return;
    const { set: activeSet } = activeItem;
    if (activeSet.completed) return;
    playTransitionCue('go');
    if (activeSet.target_type === 'time') {
      const sec = activeSet.target_duration_sec ?? activeSet.duration_sec ?? 0;
      if (sec > 0) {
        setIntervalRemaining(sec);
        setIntervalEndsAt(Date.now() + sec * 1000);
      }
    }
  };

  // Reset interval countdown & lap stopwatch whenever active step changes, or auto-start if queued by Auto-Advance
  useEffect(() => {
    setLapTimerStartedAt(null);
    setLapBaseElapsedSec(0);
    setLapElapsedSec(0);
    setManualDistSetIndex(null);

    if (pendingAutoStartRef.current) {
      pendingAutoStartRef.current = false;
      if (
        autoAdvanceRef.current &&
        !restEndsAtRef.current &&
        activeItem &&
        !activeItem.set.completed &&
        activeItem.set.target_type === 'time'
      ) {
        const sec = activeItem.set.target_duration_sec ?? activeItem.set.duration_sec ?? 0;
        if (sec > 0) {
          playTransitionCue('go');
          setIntervalRemaining(sec);
          setIntervalEndsAt(Date.now() + sec * 1000);
          return;
        }
      }
    }
    setIntervalEndsAt(null);
    setIntervalRemaining(null);
  }, [activeItem?.index, currentBlockPos]);

  const completedCount = sets.filter((s) => s.completed).length;
  const totalVolume = Math.round(
    sets
      .filter((s) => s.completed)
      .reduce((acc, s) => acc + (s.actual_reps ?? 0) * (s.actual_weight_kg ?? 0), 0),
  );

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-zinc-400 gap-2 text-sm">
        <Loader2 className="w-5 h-5 animate-spin text-emerald-400" /> Loading workout...
      </div>
    );
  }

  return (
    <div className="min-h-dvh pb-36">
      {/* Sticky Top Bar */}
      <div className="sticky top-0 z-30 bg-zinc-950/90 backdrop-blur-md border-b border-zinc-800/80 px-4 py-3">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300"
            aria-label="Back to Home"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="flex-1 min-w-0 px-1">
            <input
              type="text"
              value={name}
              onChange={(e) => persistChange(e.target.value, notes, sets)}
              className="w-full bg-transparent font-bold text-sm text-white truncate focus:outline-none"
            />
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 tabular-nums whitespace-nowrap overflow-hidden">
              <span className="shrink-0">{formatClock(elapsedSec)}</span>
              <span className="shrink-0">·</span>
              <span className="shrink-0">
                {completedCount}/{sets.length} sets
              </span>
              <span className="shrink-0">·</span>
              {saveState === 'offline' ? (
                <span className="inline-flex items-center gap-1 text-amber-400 shrink-0">
                  <CloudOff className="w-3 h-3 shrink-0" /> Local
                </span>
              ) : saveState === 'saving' ? (
                <span className="inline-flex items-center gap-1 text-emerald-400/80 min-w-0 truncate">
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" /> Saving
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-emerald-400 min-w-0 truncate">
                  <Cloud className="w-3 h-3 shrink-0" /> Saved
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setOverviewOpen(true)}
            title="All exercises"
            className="p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300"
          >
            <List className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={toggleWakeLock}
            title="Keep screen awake"
            className={`p-2 rounded-xl border ${
              wakeLocked
                ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                : 'bg-zinc-900 border-zinc-800 text-zinc-400'
            }`}
          >
            <Sun className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={openFinishModal}
            className="px-3.5 py-2 rounded-xl bg-emerald-500 text-zinc-950 font-bold text-xs shrink-0"
          >
            Finish
          </button>
        </div>
      </div>

      {/* Main Exercise-by-Exercise Flow */}
      <div className="max-w-lg mx-auto px-4 pt-4 space-y-4">
        {error && (
          <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">{error}</div>
        )}

        {/* Stepper / Progress Strip */}
        {groupedBlocks.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={currentBlockPos === 0}
                onClick={() => {
                  pendingAutoStartRef.current = false;
                  setCurrentBlockPos((p) => Math.max(0, p - 1));
                  setSelectedSetIndex(null);
                }}
                className="px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-medium text-zinc-300 inline-flex items-center gap-1 disabled:opacity-35"
              >
                <ChevronLeft className="w-4 h-4" /> Prev
              </button>

              <div className="text-xs font-semibold text-zinc-300 tabular-nums">
                Exercise {currentBlockPos + 1} of {groupedBlocks.length}
              </div>

              <button
                type="button"
                disabled={currentBlockPos >= groupedBlocks.length - 1}
                onClick={() => {
                  pendingAutoStartRef.current = false;
                  setCurrentBlockPos((p) => Math.min(groupedBlocks.length - 1, p + 1));
                  setSelectedSetIndex(null);
                }}
                className="px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-medium text-zinc-300 inline-flex items-center gap-1 disabled:opacity-35"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Segmented Progress Bar */}
            <div className="flex gap-1.5">
              {groupedBlocks.map((b, idx) => {
                const allDone = b.items.every((i) => i.set.completed);
                const isCurrent = idx === currentBlockPos;
                return (
                  <button
                    key={b.blockIndex}
                    type="button"
                    onClick={() => {
                      setCurrentBlockPos(idx);
                      setSelectedSetIndex(null);
                    }}
                    aria-label={`Jump to ${b.label}`}
                    className={`h-2 flex-1 rounded-full transition ${
                      allDone
                        ? 'bg-emerald-500'
                        : isCurrent
                          ? 'bg-emerald-400/60 ring-2 ring-emerald-400/30'
                          : 'bg-zinc-800'
                    }`}
                  />
                );
              })}
            </div>
          </div>
        )}

        {/* Empty State (Blank Workout) */}
        {!currentBlock && (
          <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-8 text-center space-y-4">
            <Flame className="w-9 h-9 text-emerald-400 mx-auto" />
            <div className="space-y-1">
              <p className="text-base text-white font-semibold">Blank workout ready</p>
              <p className="text-xs text-zinc-400">Add your first exercise to begin.</p>
            </div>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="px-5 py-3 rounded-xl bg-emerald-500 text-zinc-950 font-bold text-sm inline-flex items-center gap-2"
            >
              <Plus className="w-4 h-4" /> Add First Exercise
            </button>
          </div>
        )}

        {/* Focused Current Set / Interval Card */}
        {currentBlock && activeItem && (() => {
          const { set: s, index } = activeItem;
          const isCardioStep = isCardioSession || (s.target_type !== undefined && s.target_type !== 'reps');
          const weightVal = s.actual_weight_kg ?? 0;
          const repsVal = s.actual_reps ?? 0;
          const setPosInBlock = currentBlock.items.findIndex((i) => i.index === index) + 1;
          const weightStep = getWeightStepForExercise(
            weightVal,
            s.garmin_category,
            s.garmin_exercise_name,
            progressionRules,
          );
          const stepTargetSec = s.target_duration_sec ?? s.duration_sec ?? 60;
          const displayIntervalSec = intervalRemaining !== null ? intervalRemaining : stepTargetSec;

          const headerTag =
            s.set_type === 'warmup'
              ? 'Warmup'
              : s.set_type === 'cooldown'
                ? 'Cooldown'
                : s.set_type === 'rest'
                  ? 'Rest'
                  : s.total_rounds > 1
                    ? `${currentBlock.label} · Round ${s.round_index + 1}/${s.total_rounds}`
                    : currentBlock.label;

          return (
            <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                    {headerTag}
                  </span>
                  <span className="text-xs text-zinc-400 tabular-nums">
                    {isCardioStep ? 'Step' : 'Set'} {setPosInBlock}/{currentBlock.items.length}
                    {s.rest_sec > 0 ? ` · ${isCardioStep ? 'Recovery' : 'Rest'} ${formatClock(s.rest_sec)}` : ''}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-2xl font-extrabold tracking-tight text-white truncate">
                    {s.display_name}
                  </h2>

                  {isCardioStep && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoAdvance}
                      aria-label="Toggle auto-advance timers"
                      onClick={toggleAutoAdvance}
                      className="inline-flex items-center gap-2 shrink-0 py-1 pl-2.5 pr-1.5 rounded-full bg-zinc-950 border border-zinc-800 active:scale-95 transition"
                    >
                      <span className="text-[11px] font-semibold text-zinc-300 inline-flex items-center gap-1">
                        <FastForward className={`w-3.5 h-3.5 ${autoAdvance ? 'text-emerald-400' : 'text-zinc-500'}`} />
                        Auto
                      </span>
                      <span
                        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                          autoAdvance ? 'bg-emerald-500' : 'bg-zinc-700'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                            autoAdvance ? 'translate-x-[19px]' : 'translate-x-[3px]'
                          }`}
                        />
                      </span>
                    </button>
                  )}
                </div>

                {!isCardioStep && s.progression_note && (
                  <div className="inline-block text-xs font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-2.5 py-1">
                    {s.progression_note}
                  </div>
                )}

                {isCardioStep && s.target_summary && (
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300 bg-sky-500/10 border border-sky-500/30 rounded-lg px-2.5 py-1">
                    <Gauge className="w-3.5 h-3.5" /> {s.target_summary}
                  </div>
                )}
              </div>

              {/* Inline Rest / Recovery Timer inside the Exercise Card */}
              {restRemaining > 0 && (
                <div className="rounded-2xl bg-emerald-500/10 border border-emerald-500/35 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                        <Timer className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-emerald-400 font-bold">
                          {isCardioStep ? 'Recovery Timer' : 'Rest Timer'}
                        </div>
                        <div className="text-2xl font-extrabold text-white tabular-nums leading-tight">
                          {formatClock(restRemaining)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const nextEnd = restEndsAt ? restEndsAt - 15000 : null;
                          setRestEndsAt(nextEnd);
                          persistChange(name, notes, sets, nextEnd, restDurationSec);
                        }}
                        className="px-2.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-semibold text-zinc-200 active:scale-95"
                      >
                        -15s
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const nextEnd = restEndsAt ? restEndsAt + 30000 : Date.now() + 30000;
                          const nextDur = Math.max(restDurationSec, Math.ceil((nextEnd - Date.now()) / 1000));
                          setRestDurationSec(nextDur);
                          setRestEndsAt(nextEnd);
                          persistChange(name, notes, sets, nextEnd, nextDur);
                        }}
                        className="px-2.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-semibold text-zinc-200 active:scale-95"
                      >
                        +30s
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          unlockAudio();
                          restEndsAtRef.current = null;
                          setRestEndsAt(null);
                          setRestRemaining(0);
                          persistChange(name, notes, sets, null, restDurationSec);
                          if (autoAdvanceRef.current) {
                            onRestCompleteRef.current();
                          }
                        }}
                        className="px-3 py-2 rounded-xl bg-emerald-500/25 border border-emerald-500/40 text-xs font-bold text-emerald-200 active:scale-95"
                      >
                        Skip
                      </button>
                    </div>
                  </div>

                  {/* Countdown progress bar */}
                  <div className="h-1.5 w-full rounded-full bg-zinc-950/70 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-400 transition-all duration-500"
                      style={{
                        width: `${Math.min(100, Math.max(0, (restRemaining / Math.max(1, restDurationSec)) * 100))}%`,
                      }}
                    />
                  </div>

                  {isCardioStep && autoAdvance && s.target_type === 'time' && !s.completed && (
                    <div className="text-[11px] text-emerald-300/90 flex items-center gap-1.5">
                      <FastForward className="w-3 h-3 shrink-0" />
                      <span>
                        Auto-starting <strong>{s.display_name}</strong> ({formatClock(stepTargetSec)}) when timer ends
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Cardio / Running / Rowing Controls (Editable Time, km, and Treadmill Speed/Tempo) */}
              {isCardioStep ? (() => {
                const durSec = s.target_duration_sec ?? s.duration_sec ?? 0;
                const speedKmh = resolveStepSpeedKmh(s, index, durSec);
                const livePace = speedKmh > 0 ? formatPaceFromKmh(speedKmh) : null;

                // Time passed on the active step (drives live km calculation!)
                const timePassedSec =
                  s.target_type === 'time'
                    ? s.completed
                      ? durSec
                      : intervalRemaining !== null
                        ? Math.max(0, stepTargetSec - intervalRemaining)
                        : 0
                    : lapElapsedSec > 0 || lapTimerStartedAt !== null
                      ? lapElapsedSec
                      : s.target_duration_sec ?? 0;

                const timeInputSec = s.target_type === 'time' ? durSec : timePassedSec;
                const durMinPart = Math.floor(timeInputSec / 60);
                const durSecPart = timeInputSec % 60;

                // Distance (km) derives from time passed × speed unless explicitly overridden or a distance-target step
                const distKm =
                  s.target_type === 'distance' || manualDistSetIndex === index
                    ? Number(((s.target_distance_m ?? 0) / 1000).toFixed(2))
                    : s.completed && s.target_distance_m !== null && s.target_distance_m !== undefined
                      ? Number((s.target_distance_m / 1000).toFixed(2))
                      : Number((((speedKmh / 3.6) * timePassedSec) / 1000).toFixed(2));

                const updateCardioTime = (nextTotalSec: number) => {
                  const safeSec = Math.max(0, nextTotalSec);
                  setManualDistSetIndex(null);
                  if (s.target_type === 'time') {
                    setIntervalEndsAt(null);
                    setIntervalRemaining(null);
                  } else {
                    setLapTimerStartedAt(null);
                    setLapBaseElapsedSec(safeSec);
                    setLapElapsedSec(safeSec);
                  }
                  const nextDistM =
                    speedKmh > 0 && safeSec > 0
                      ? Number(((speedKmh / 3.6) * safeSec).toFixed(1))
                      : 0;
                  updateSet(index, {
                    duration_sec: Math.max(1, safeSec),
                    target_duration_sec: safeSec,
                    target_distance_m: nextDistM,
                  });
                };

                const updateCardioDistKm = (nextKm: number) => {
                  const nextMeters = Number((Math.max(0, nextKm) * 1000).toFixed(1));
                  setManualDistSetIndex(index);
                  const basisSec = timePassedSec > 0 ? timePassedSec : durSec;
                  const nextSpeed = computeKmh(nextMeters, basisSec);
                  if (nextSpeed > 0) {
                    setStepSpeedOverrides((prev) => ({ ...prev, [index]: nextSpeed }));
                  }
                  updateSet(index, {
                    target_distance_m: nextMeters,
                    target_summary: nextSpeed > 0 ? `Tempo · ${formatPaceFromKmh(nextSpeed)}` : s.target_summary,
                  });
                };

                const updateCardioSpeedKmh = (nextKmh: number) => {
                  const safeKmh = Math.max(0, nextKmh);
                  setStepSpeedOverrides((prev) => ({ ...prev, [index]: safeKmh }));
                  setManualDistSetIndex(null);
                  if (safeKmh <= 0) return;
                  const paceSummary = `Tempo · ${formatPaceFromKmh(safeKmh)}`;
                  if (s.target_type === 'distance' && s.target_distance_m && s.target_distance_m > 0) {
                    const nextSec = Math.max(5, Math.round((s.target_distance_m / 1000 / safeKmh) * 3600));
                    setLapTimerStartedAt(null);
                    setLapBaseElapsedSec(nextSec);
                    setLapElapsedSec(nextSec);
                    updateSet(index, {
                      duration_sec: nextSec,
                      target_duration_sec: nextSec,
                      target_summary: paceSummary,
                    });
                  } else {
                    const basisSec = s.completed ? durSec : timePassedSec;
                    const nextDistM =
                      basisSec > 0 ? Number(((safeKmh / 3.6) * basisSec).toFixed(1)) : s.target_distance_m;
                    updateSet(index, {
                      target_distance_m: nextDistM,
                      target_summary: paceSummary,
                    });
                  }
                };

                return (
                  <div className="space-y-3">
                    {/* Timer / Distance / Lap Header Box */}
                    <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-4 space-y-3">
                      {s.target_type === 'time' ? (
                        <>
                          <div className="text-center">
                            <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">
                              Target Time
                            </div>
                            <div className="text-4xl font-extrabold text-white tabular-nums mt-1">
                              {formatClock(displayIntervalSec)}
                            </div>
                            {timePassedSec > 0 && !s.completed && (
                              <div className="text-[11px] text-zinc-400 tabular-nums mt-1">
                                {formatClock(timePassedSec)} passed
                                {speedKmh > 0 ? ` · ${distKm.toFixed(2)} km` : ''}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                unlockAudio();
                                if (intervalEndsAt) {
                                  const rem = Math.max(0, Math.ceil((intervalEndsAt - Date.now()) / 1000));
                                  setIntervalEndsAt(null);
                                  setIntervalRemaining(rem);
                                } else {
                                  const secs = displayIntervalSec > 0 ? displayIntervalSec : stepTargetSec;
                                  setIntervalEndsAt(Date.now() + secs * 1000);
                                }
                              }}
                              className="px-4 py-2.5 rounded-xl bg-sky-500/20 border border-sky-500/40 text-sky-200 text-xs font-bold inline-flex items-center gap-1.5 active:scale-95"
                            >
                              {intervalEndsAt ? (
                                <>
                                  <Pause className="w-3.5 h-3.5" /> Pause
                                </>
                              ) : (
                                <>
                                  <Play className="w-3.5 h-3.5 fill-current" /> Start Timer
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setIntervalEndsAt(null);
                                setIntervalRemaining(null);
                                setManualDistSetIndex(null);
                              }}
                              className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 active:scale-95"
                              title="Reset interval timer"
                            >
                              <RotateCcw className="w-4 h-4" />
                            </button>
                          </div>
                        </>
                      ) : s.target_type === 'distance' ? (
                        <div className="text-center py-1">
                          <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">
                            Target Distance
                          </div>
                          <div className="text-4xl font-extrabold text-white tabular-nums mt-1">
                            {formatDistance(s.target_distance_m)}
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="text-center">
                            <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">
                              Lap Button · Elapsed Time
                            </div>
                            <div className="text-4xl font-extrabold text-white tabular-nums mt-1">
                              {formatClock(timePassedSec)}
                            </div>
                            {speedKmh > 0 && timePassedSec > 0 && (
                              <div className="text-[11px] text-zinc-400 tabular-nums mt-1">
                                {distKm.toFixed(2)} km at {speedKmh} km/h
                              </div>
                            )}
                          </div>
                          <div className="flex items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                unlockAudio();
                                if (lapTimerStartedAt) {
                                  const total =
                                    lapBaseElapsedSec + Math.max(0, Math.floor((Date.now() - lapTimerStartedAt) / 1000));
                                  setLapTimerStartedAt(null);
                                  setLapBaseElapsedSec(total);
                                  setLapElapsedSec(total);
                                } else {
                                  const base = lapElapsedSec > 0 ? lapElapsedSec : timePassedSec;
                                  setLapBaseElapsedSec(base);
                                  setLapElapsedSec(base);
                                  setLapTimerStartedAt(Date.now());
                                }
                              }}
                              className="px-4 py-2.5 rounded-xl bg-sky-500/20 border border-sky-500/40 text-sky-200 text-xs font-bold inline-flex items-center gap-1.5 active:scale-95"
                            >
                              {lapTimerStartedAt ? (
                                <>
                                  <Pause className="w-3.5 h-3.5" /> Pause
                                </>
                              ) : (
                                <>
                                  <Play className="w-3.5 h-3.5 fill-current" /> Start Timer
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setLapTimerStartedAt(null);
                                setLapBaseElapsedSec(0);
                                setLapElapsedSec(0);
                                setManualDistSetIndex(null);
                              }}
                              className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 active:scale-95"
                              title="Reset stopwatch"
                            >
                              <RotateCcw className="w-4 h-4" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Editable Treadmill / Interval Inputs: Distance (km), Time (m:s), Speed (km/h -> min/km) */}
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-2.5 text-center space-y-1">
                        <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                          Dist (km)
                        </div>
                        <NumericInput
                          allowDecimal
                          min={0}
                          max={200}
                          value={distKm}
                          onChange={updateCardioDistKm}
                          ariaLabel="Interval distance in km"
                          className="w-full bg-transparent text-center text-lg font-extrabold text-white tabular-nums focus:outline-none"
                        />
                      </div>

                      <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-2.5 text-center space-y-1">
                        <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                          Time (m:s)
                        </div>
                        <div className="flex items-center justify-center gap-0.5">
                          <NumericInput
                            min={0}
                            max={600}
                            value={durMinPart}
                            onChange={(m) => updateCardioTime(Math.round(m) * 60 + durSecPart)}
                            ariaLabel="Interval minutes"
                            className="w-9 bg-transparent text-right text-lg font-extrabold text-white tabular-nums focus:outline-none"
                          />
                          <span className="text-zinc-500 font-bold">:</span>
                          <NumericInput
                            min={0}
                            max={59}
                            value={durSecPart}
                            onChange={(sec) => updateCardioTime(durMinPart * 60 + Math.min(59, Math.round(sec)))}
                            ariaLabel="Interval seconds"
                            className="w-9 bg-transparent text-left text-lg font-extrabold text-white tabular-nums focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-2.5 text-center space-y-1">
                        <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                          Speed (km/h)
                        </div>
                        <NumericInput
                          allowDecimal
                          min={0}
                          max={40}
                          value={speedKmh}
                          onChange={updateCardioSpeedKmh}
                          ariaLabel="Treadmill speed in km/h"
                          className="w-full bg-transparent text-center text-lg font-extrabold text-sky-300 tabular-nums focus:outline-none"
                        />
                        {livePace && <div className="text-[10px] text-zinc-400 tabular-nums -mt-0.5">{livePace}</div>}
                      </div>
                    </div>
                  </div>
                );
              })() : (
                /* Strength Weight & Reps Controls */
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3 space-y-2">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400 text-center tabular-nums">
                      Weight (kg) · ±{weightStep}
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          updateSet(index, {
                            actual_weight_kg: Math.max(0, Number((weightVal - weightStep).toFixed(2))),
                          })
                        }
                        className="w-10 h-10 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-200 active:scale-95"
                        aria-label={`Decrease weight by ${weightStep} kg`}
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <NumericInput
                        allowDecimal
                        min={0}
                        value={weightVal}
                        onChange={(val) => updateSet(index, { actual_weight_kg: val })}
                        ariaLabel="Weight in kilograms"
                        className="w-16 bg-transparent text-center text-2xl font-extrabold text-white tabular-nums focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          updateSet(index, {
                            actual_weight_kg: Number((weightVal + weightStep).toFixed(2)),
                          })
                        }
                        className="w-10 h-10 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-200 active:scale-95"
                        aria-label={`Increase weight by ${weightStep} kg`}
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3 space-y-2">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400 text-center">
                      Reps
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => updateSet(index, { actual_reps: Math.max(0, repsVal - 1) })}
                        className="w-10 h-10 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-200 active:scale-95"
                        aria-label="Decrease reps"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <NumericInput
                        min={0}
                        value={repsVal}
                        onChange={(val) => updateSet(index, { actual_reps: Math.round(val) })}
                        ariaLabel="Repetitions"
                        className="w-14 bg-transparent text-center text-2xl font-extrabold text-white tabular-nums focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => updateSet(index, { actual_reps: repsVal + 1 })}
                        className="w-10 h-10 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-200 active:scale-95"
                        aria-label="Increase reps"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Primary Complete Set / Step Button */}
              <button
                type="button"
                onClick={() => {
                  unlockAudio();
                  if (!s.completed && isCardioStep) {
                    const patch = buildCardioCompletionPatch(s, index);
                    setIntervalEndsAt(null);
                    setIntervalRemaining(null);
                    setLapTimerStartedAt(null);
                    updateSet(index, patch);
                  } else {
                    setIntervalEndsAt(null);
                    setIntervalRemaining(null);
                    setLapTimerStartedAt(null);
                    updateSet(index, {
                      completed: !s.completed,
                      completed_at: !s.completed ? new Date().toISOString() : null,
                    });
                  }
                }}
                className={`w-full py-4 rounded-2xl font-bold text-base flex items-center justify-center gap-2 transition active:scale-[0.99] ${
                  s.completed
                    ? 'bg-zinc-800 text-emerald-300 border border-emerald-500/40'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950 shadow-lg shadow-emerald-500/20'
                }`}
              >
                <Check className="w-5 h-5 stroke-[2.5]" />
                {s.completed
                  ? isCardioStep
                    ? 'Completed (Tap to Undo)'
                    : 'Set Completed (Tap to Undo)'
                  : isCardioStep
                    ? 'Complete Step'
                    : 'Complete Set'}
              </button>
            </div>
          );
        })()}

        {/* Sets List for Current Exercise / Superset */}
        {currentBlock && (
          <div className="rounded-3xl bg-zinc-900 border border-zinc-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-400">
                {isCardioSession ? `Steps in ${currentBlock.label}` : `Sets in ${currentBlock.label}`}
              </span>
              <button
                type="button"
                onClick={() => addSetToBlock(currentBlock.blockIndex)}
                className="text-xs text-emerald-400 hover:text-emerald-300 font-medium inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> {isCardioSession ? 'Add Round' : 'Add Set'}
              </button>
            </div>

            <div className="divide-y divide-zinc-800/70">
              {currentBlock.items.map(({ set: itemSet, index }) => {
                const isSelected = activeItem?.index === index;
                const itemIsCardio =
                  isCardioSession || (itemSet.target_type !== undefined && itemSet.target_type !== 'reps');
                const cardioSubtitle = [
                  itemSet.target_type === 'time'
                    ? formatClock(itemSet.target_duration_sec ?? itemSet.duration_sec)
                    : itemSet.target_type === 'distance'
                      ? formatDistance(itemSet.target_distance_m)
                      : itemSet.completed && (itemSet.target_duration_sec ?? 0) > 0
                        ? formatClock(itemSet.target_duration_sec ?? 0)
                        : 'Lap button',
                  itemSet.completed &&
                  itemSet.target_type !== 'distance' &&
                  itemSet.target_distance_m &&
                  itemSet.target_distance_m > 0
                    ? formatDistance(itemSet.target_distance_m)
                    : null,
                  itemSet.target_summary,
                  itemSet.rest_sec > 0 ? `Recovery ${formatClock(itemSet.rest_sec)}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <div
                    key={index}
                    onClick={() => setSelectedSetIndex(index)}
                    className={`px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition ${
                      isSelected ? 'bg-zinc-800/70' : itemSet.completed ? 'bg-emerald-500/[0.04]' : ''
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-6 h-6 rounded-lg flex items-center justify-center text-[11px] font-bold shrink-0 ${
                          itemSet.completed
                            ? 'bg-emerald-500 text-zinc-950'
                            : isSelected
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {itemSet.completed ? <Check className="w-3.5 h-3.5 stroke-[2.5]" /> : itemSet.round_index + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-white truncate">{itemSet.display_name}</div>
                        <div className="text-xs text-zinc-400 tabular-nums truncate">
                          {itemIsCardio
                            ? cardioSubtitle
                            : `${(itemSet.actual_weight_kg ?? 0) > 0 ? `${itemSet.actual_weight_kg} kg` : 'Bodyweight'} × ${itemSet.actual_reps ?? 0} reps`}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeSet(index);
                      }}
                      className="p-1.5 text-zinc-600 hover:text-red-400"
                      aria-label="Remove set"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Full Scrollable & Reorderable Exercise List (Upcoming + All Exercises) */}
        {currentBlock && (
          <div className="space-y-3 pt-1">
            {!nextBlock && (
              <button
                type="button"
                onClick={openFinishModal}
                className="w-full rounded-2xl bg-emerald-500/15 border border-emerald-500/35 px-4 py-3.5 flex items-center justify-between text-left text-emerald-300 font-semibold text-sm"
              >
                <span>Final exercise — Finish & Sync to Garmin</span>
                <CheckCircle2 className="w-5 h-5" />
              </button>
            )}

            <div
              className={`rounded-3xl bg-zinc-900 border border-zinc-800 ${
                dragScope === 'inline' ? 'overflow-visible' : 'overflow-hidden'
              }`}
            >
              <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                    Workout Exercises ({groupedBlocks.length})
                  </div>
                  <div className="text-[11px] text-zinc-500">Tap to switch · Drag handle to reorder</div>
                </div>
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="text-xs text-emerald-400 hover:text-emerald-300 font-semibold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add
                </button>
              </div>

              <div className="divide-y divide-zinc-800/70 relative">
                {groupedBlocks.map((blk, idx) => {
                  const done = blk.items.filter((i) => i.set.completed).length;
                  const total = blk.items.length;
                  const allDone = done === total && total > 0;
                  const isCurrent = idx === currentBlockPos;
                  const isUpcoming = idx > currentBlockPos;
                  const uniqueNames = Array.from(new Set(blk.items.map((i) => i.set.display_name)));
                  const isWarmup = blk.items.every((i) => i.set.set_type === 'warmup');
                  const { isDragging, displayOrder, style: dragStyle } = getRowDragPresentation(idx, 'inline');

                  return (
                    <div
                      key={blk.blockIndex}
                      data-drag-scope="inline"
                      data-drag-pos={idx}
                      style={dragStyle}
                      className={`px-3 py-3 flex items-center gap-2 select-none ${
                        isDragging
                          ? 'relative z-20 rounded-2xl bg-zinc-800 ring-1 ring-emerald-400/70 shadow-2xl shadow-black/70'
                          : isCurrent
                            ? 'bg-emerald-500/[0.08]'
                            : 'bg-zinc-900'
                      }`}
                    >
                      <div
                        onPointerDown={(e) => handleGripPointerDown(e, idx, 'inline')}
                        className={`p-2 -ml-1 cursor-grab active:cursor-grabbing shrink-0 touch-none ${
                          isDragging ? 'text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'
                        }`}
                        title="Drag to reorder"
                      >
                        <GripVertical className="w-4 h-4" />
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (dragFromPos !== null) return;
                          setCurrentBlockPos(idx);
                          setSelectedSetIndex(null);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="flex-1 min-w-0 text-left"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-mono text-zinc-500 tabular-nums">{displayOrder}.</span>
                          <span
                            className={`text-sm font-semibold truncate ${
                              isCurrent ? 'text-emerald-300' : allDone ? 'text-zinc-400 line-through' : 'text-white'
                            }`}
                          >
                            {uniqueNames.join(' + ')}
                          </span>
                          {isCurrent && (
                            <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                              Now
                            </span>
                          )}
                          {isWarmup && (
                            <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                              Warmup
                            </span>
                          )}
                          {isUpcoming && !isCurrent && !allDone && idx === currentBlockPos + 1 && (
                            <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                              Up Next
                            </span>
                          )}
                        </div>
                      </button>

                      <span
                        className={`text-xs font-semibold tabular-nums px-2 py-0.5 rounded-full shrink-0 ${
                          allDone ? 'bg-emerald-500/20 text-emerald-300' : 'bg-zinc-800/80 text-zinc-400'
                        }`}
                      >
                        {done}/{total}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Always show Discard Workout (including on blank workouts with 0 exercises) */}
        <button
          type="button"
          onClick={() => setDiscardModal(true)}
          className="w-full py-2.5 rounded-xl text-xs text-zinc-500 hover:text-red-400"
        >
          Discard Workout
        </button>
      </div>

      {/* Workout Overview Drawer (Jump to any exercise) */}
      {overviewOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 max-h-[80vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800">
              <h3 className="font-bold text-base text-white">Workout Overview</h3>
              <button
                type="button"
                onClick={() => setOverviewOpen(false)}
                className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-y-auto p-4 space-y-2 flex-1 relative">
              {groupedBlocks.map((b, idx) => {
                const done = b.items.filter((i) => i.set.completed).length;
                const allDone = done === b.items.length;
                const { isDragging, displayOrder, style: dragStyle } = getRowDragPresentation(idx, 'overview');
                return (
                  <div
                    key={b.blockIndex}
                    data-drag-scope="overview"
                    data-drag-pos={idx}
                    style={dragStyle}
                    className={`w-full rounded-2xl p-3 border flex items-center justify-between gap-2 select-none ${
                      isDragging
                        ? 'relative z-20 bg-zinc-800 border-emerald-400/80 shadow-2xl shadow-black/70'
                        : idx === currentBlockPos
                          ? 'bg-emerald-500/10 border-emerald-500/40'
                          : 'bg-zinc-950 border-zinc-800'
                    }`}
                  >
                    <div
                      onPointerDown={(e) => handleGripPointerDown(e, idx, 'overview')}
                      className={`p-1.5 -ml-1 cursor-grab active:cursor-grabbing shrink-0 touch-none ${
                        isDragging ? 'text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'
                      }`}
                      title="Drag to reorder"
                    >
                      <GripVertical className="w-4 h-4" />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (dragFromPos !== null) return;
                        setCurrentBlockPos(idx);
                        setSelectedSetIndex(null);
                        setOverviewOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="text-sm font-semibold text-white truncate">
                        {displayOrder}. {Array.from(new Set(b.items.map((i) => i.set.display_name))).join(' + ')}
                      </div>
                    </button>
                    <span
                      className={`text-xs font-semibold tabular-nums px-2 py-0.5 rounded-full shrink-0 ${
                        allDone ? 'bg-emerald-500/20 text-emerald-300' : 'bg-zinc-800 text-zinc-300'
                      }`}
                    >
                      {done}/{b.items.length}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Finish & Garmin Sync Modal */}
      {finishModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg text-white flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-400" /> Finish Workout
              </h3>
              <button
                type="button"
                onClick={() => setFinishModal(false)}
                className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {isCardioSession ? (
              <div className="space-y-3">
                {/* Treadmill Calibration Inputs (mirrors Garmin's Calibrate & Save) */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3 space-y-1">
                    <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">
                      Total Distance (km)
                    </div>
                    <NumericInput
                      allowDecimal
                      min={0}
                      max={500}
                      value={finishDistKm}
                      onChange={setFinishDistKm}
                      ariaLabel="Total distance in kilometers"
                      className="w-full bg-transparent text-2xl font-extrabold text-white tabular-nums focus:outline-none"
                    />
                  </div>

                  <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3 space-y-1">
                    <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">
                      Total Time (m:s)
                    </div>
                    <div className="flex items-center gap-0.5">
                      <NumericInput
                        min={0}
                        max={1440}
                        value={finishDurMin}
                        onChange={(m) => setFinishDurMin(Math.round(m))}
                        ariaLabel="Total minutes"
                        className="w-12 bg-transparent text-2xl font-extrabold text-white tabular-nums focus:outline-none text-right"
                      />
                      <span className="text-zinc-500 font-bold text-xl">:</span>
                      <NumericInput
                        min={0}
                        max={59}
                        value={finishDurSec}
                        onChange={(sec) => setFinishDurSec(Math.min(59, Math.round(sec)))}
                        ariaLabel="Total seconds"
                        className="w-12 bg-transparent text-2xl font-extrabold text-white tabular-nums focus:outline-none text-left"
                      />
                    </div>
                  </div>
                </div>

                {/* Live Calculated Avg Pace & Speed */}
                {(() => {
                  const totalSec = finishDurMin * 60 + finishDurSec;
                  const avgKmh = computeKmh(finishDistKm * 1000, totalSec);
                  return (
                    <div className="rounded-xl bg-sky-500/10 border border-sky-500/25 px-3.5 py-2.5 flex items-center justify-between text-xs">
                      <span className="text-sky-200 font-medium">Garmin Summary Preview</span>
                      <span className="text-sky-300 font-bold tabular-nums">
                        {avgKmh > 0 ? `${formatPaceFromKmh(avgKmh)} · ${avgKmh} km/h` : `${completedCount} steps`}
                      </span>
                    </div>
                  );
                })()}

                {/* Open dedicated Edit Intervals modal */}
                <button
                  type="button"
                  onClick={() => setEditIntervalsOpen(true)}
                  className="w-full flex items-center justify-between rounded-2xl bg-zinc-950 hover:bg-zinc-900/90 border border-zinc-800 px-4 py-3 text-left transition active:scale-[0.99]"
                >
                  <div className="flex items-center gap-2.5">
                    <SlidersHorizontal className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div>
                      <div className="text-sm font-medium text-white">Edit Intervals</div>
                      <div className="text-xs text-zinc-400">
                        Adjust time, speed &amp; distance per interval ({completedCount}/{sets.length} done)
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
                </button>

                {(session?.sport_type === 'running' || session?.sport_type === 'treadmill_running') && (
                  <label className="flex items-center justify-between rounded-2xl bg-zinc-950 border border-zinc-800 px-4 py-3 cursor-pointer">
                    <div>
                      <div className="text-sm font-medium text-white">Treadmill Run</div>
                      <div className="text-xs text-zinc-400">Saves as Løping på tredemølle in Garmin</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={isTreadmill}
                      onChange={(e) => setIsTreadmill(e.target.checked)}
                      className="w-5 h-5 accent-emerald-500"
                    />
                  </label>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3">
                  <div className="text-lg font-bold text-white tabular-nums">{completedCount}</div>
                  <div className="text-[11px] text-zinc-400">Sets Done</div>
                </div>
                <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3">
                  <div className="text-lg font-bold text-white tabular-nums">{totalVolume} kg</div>
                  <div className="text-[11px] text-zinc-400">Volume</div>
                </div>
                <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3">
                  <div className="text-lg font-bold text-white tabular-nums">{formatClock(elapsedSec)}</div>
                  <div className="text-[11px] text-zinc-400">Duration</div>
                </div>
              </div>
            )}

            <label className="flex items-center justify-between rounded-2xl bg-zinc-950 border border-zinc-800 px-4 py-3 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-white">Sync to Garmin Connect</div>
                <div className="text-xs text-zinc-400">
                  {isCardioSession
                    ? 'Uploads laps, distance, time & pace graph (.FIT)'
                    : 'Generates & uploads strength .FIT file'}
                </div>
              </div>
              <input
                type="checkbox"
                checked={syncToGarmin}
                onChange={(e) => setSyncToGarmin(e.target.checked)}
                className="w-5 h-5 accent-emerald-500"
              />
            </label>

            {completedCount === 0 && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200">
                Mark at least one set complete before uploading to Garmin Connect.
              </div>
            )}

            <button
              type="button"
              disabled={finishing}
              onClick={handleFinish}
              className="w-full py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {finishing && <Loader2 className="w-4 h-4 animate-spin" />}
              {finishing ? 'Saving & Syncing...' : 'Complete Workout'}
            </button>
          </div>
        </div>
      )}

      {/* Discard Confirmation Modal */}
      {discardModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg text-white">Discard Workout?</h3>
              <button
                type="button"
                onClick={() => setDiscardModal(false)}
                className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-zinc-400">
              This will permanently remove <strong className="text-zinc-200">{name}</strong> and any sets logged in this
              session.
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={discarding}
                onClick={() => setDiscardModal(false)}
                className="py-3 rounded-xl bg-zinc-800 text-zinc-200 font-semibold text-sm"
              >
                Keep Workout
              </button>
              <button
                type="button"
                disabled={discarding}
                onClick={handleDiscard}
                className="py-3 rounded-xl bg-red-500 hover:bg-red-400 text-white font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {discarding && <Loader2 className="w-4 h-4 animate-spin" />}
                Discard
              </button>
            </div>
          </div>
        </div>
      )}

      <ExercisePickerModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={addExerciseBlock}
      />

      <EditIntervalsModal
        open={editIntervalsOpen}
        sets={sets}
        stepSpeedOverrides={stepSpeedOverrides}
        onUpdateInterval={handleEditIntervalFromModal}
        onClose={() => setEditIntervalsOpen(false)}
      />
    </div>
  );
}
