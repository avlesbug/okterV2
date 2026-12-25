import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  Dumbbell,
  Flame,
  Footprints,
  Gauge,
  Loader2,
  Minus,
  Plus,
  Repeat,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  type ExerciseCatalogItem,
  type GarminBuilderBlock,
  type GarminBuilderStep,
  type GarminDurationType,
  type GarminStepKind,
  type GarminTargetType,
  type GarminWorkoutDraft,
  type WorkoutDetail,
} from '../api/client';
import { ExercisePickerModal } from './ExercisePickerModal';
import { NumericInput } from './NumericInput';

interface Props {
  open: boolean;
  initialDraft?: GarminWorkoutDraft | null;
  onClose: () => void;
  onSaved: (workout: WorkoutDetail, isEdit: boolean) => void;
}

const SPORTS = [
  { key: 'strength_training', label: 'Strength' },
  { key: 'running', label: 'Running' },
  { key: 'cardio_training', label: 'Cardio' },
  { key: 'cycling', label: 'Cycling' },
  { key: 'hiit', label: 'HIIT' },
  { key: 'swimming', label: 'Swim' },
  { key: 'yoga', label: 'Yoga' },
  { key: 'pilates', label: 'Pilates' },
  { key: 'mobility', label: 'Mobility' },
  { key: 'other', label: 'Other' },
] as const;

const EXERCISE_SPORTS = new Set([
  'strength_training',
  'cardio_training',
  'hiit',
  'yoga',
  'pilates',
  'mobility',
]);

const STEP_KINDS: { key: GarminStepKind; label: string; strengthLabel?: string; accent: string; badge: string }[] = [
  {
    key: 'warmup',
    label: 'Warmup',
    accent: 'border-l-amber-400',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  {
    key: 'interval',
    label: 'Interval',
    strengthLabel: 'Exercise',
    accent: 'border-l-emerald-400',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  {
    key: 'recovery',
    label: 'Recovery',
    accent: 'border-l-sky-400',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  {
    key: 'rest',
    label: 'Rest',
    accent: 'border-l-zinc-500',
    badge: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  },
  {
    key: 'cooldown',
    label: 'Cooldown',
    accent: 'border-l-indigo-400',
    badge: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  },
  {
    key: 'other',
    label: 'Other',
    accent: 'border-l-zinc-400',
    badge: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  },
];

const DURATION_OPTIONS: { key: GarminDurationType; label: string }[] = [
  { key: 'reps', label: 'Reps' },
  { key: 'time', label: 'Time' },
  { key: 'distance', label: 'Distance' },
  { key: 'lap_button', label: 'Lap Button' },
  { key: 'calories', label: 'Calories' },
  { key: 'heart_rate', label: 'Heart Rate' },
];

const TARGET_OPTIONS: { key: GarminTargetType; label: string }[] = [
  { key: 'no_target', label: 'No target' },
  { key: 'pace', label: 'Pace (/km)' },
  { key: 'speed', label: 'Speed (km/h)' },
  { key: 'hr_zone', label: 'HR Zone' },
  { key: 'hr_custom', label: 'Custom HR' },
  { key: 'cadence', label: 'Cadence' },
  { key: 'power_zone', label: 'Power Zone' },
  { key: 'power_custom', label: 'Custom Power' },
];

const REST_PRESETS = [
  { label: '45s', sec: 45 },
  { label: '1:00', sec: 60 },
  { label: '1:30', sec: 90 },
  { label: '2:00', sec: 120 },
  { label: '3:00', sec: 180 },
];

const WORK_TIME_PRESETS = [
  { label: '1:00', sec: 60 },
  { label: '2:00', sec: 120 },
  { label: '4:00', sec: 240 },
  { label: '5:00', sec: 300 },
  { label: '10:00', sec: 600 },
];

const DISTANCE_PRESETS = [
  { label: '400m', m: 400 },
  { label: '800m', m: 800 },
  { label: '1 km', m: 1000 },
  { label: '2 km', m: 2000 },
  { label: '5 km', m: 5000 },
];

function makeStep(overrides: Partial<GarminBuilderStep> = {}): GarminBuilderStep {
  return {
    kind: 'interval',
    duration_type: 'time',
    duration_value: 240,
    duration_compare: null,
    target_type: 'no_target',
    target_low: null,
    target_high: null,
    target_zone: null,
    category: null,
    exercise_name: null,
    display_name: null,
    weight_kg: null,
    notes: null,
    ...overrides,
  };
}

function defaultBlocksForSport(sport: string): GarminBuilderBlock[] {
  if (sport === 'running') {
    return [
      {
        kind: 'step',
        iterations: 1,
        skip_last_rest: false,
        steps: [makeStep({ kind: 'warmup', duration_type: 'time', duration_value: 600 })],
      },
      {
        kind: 'repeat',
        iterations: 4,
        skip_last_rest: true,
        steps: [
          makeStep({
            kind: 'interval',
            duration_type: 'time',
            duration_value: 240,
            target_type: 'pace',
            target_low: 255, // 4:15 /km
            target_high: 270, // 4:30 /km
          }),
          makeStep({ kind: 'recovery', duration_type: 'time', duration_value: 120 }),
        ],
      },
      {
        kind: 'step',
        iterations: 1,
        skip_last_rest: false,
        steps: [makeStep({ kind: 'cooldown', duration_type: 'time', duration_value: 300 })],
      },
    ];
  }
  if (sport === 'cycling') {
    return [
      {
        kind: 'step',
        iterations: 1,
        skip_last_rest: false,
        steps: [makeStep({ kind: 'warmup', duration_type: 'time', duration_value: 600, target_type: 'hr_zone', target_zone: 2 })],
      },
      {
        kind: 'repeat',
        iterations: 4,
        skip_last_rest: true,
        steps: [
          makeStep({ kind: 'interval', duration_type: 'time', duration_value: 300, target_type: 'power_zone', target_zone: 4 }),
          makeStep({ kind: 'recovery', duration_type: 'time', duration_value: 180, target_type: 'hr_zone', target_zone: 1 }),
        ],
      },
      {
        kind: 'step',
        iterations: 1,
        skip_last_rest: false,
        steps: [makeStep({ kind: 'cooldown', duration_type: 'time', duration_value: 300 })],
      },
    ];
  }
  if (sport === 'hiit') {
    return [
      {
        kind: 'step',
        iterations: 1,
        skip_last_rest: false,
        steps: [makeStep({ kind: 'warmup', duration_type: 'time', duration_value: 300 })],
      },
      {
        kind: 'repeat',
        iterations: 6,
        skip_last_rest: true,
        steps: [
          makeStep({ kind: 'interval', duration_type: 'time', duration_value: 40 }),
          makeStep({ kind: 'rest', duration_type: 'time', duration_value: 20 }),
        ],
      },
    ];
  }
  if (sport === 'strength_training') {
    return [];
  }
  return [
    {
      kind: 'step',
      iterations: 1,
      skip_last_rest: false,
      steps: [makeStep({ kind: 'interval', duration_type: 'time', duration_value: 600 })],
    },
  ];
}

function estimateBlockSec(block: GarminBuilderBlock): number {
  let roundSec = 0;
  let lastRest = 0;
  block.steps.forEach((st, idx) => {
    let sec = 60;
    if (st.duration_type === 'time' && st.duration_value) sec = st.duration_value;
    else if (st.duration_type === 'reps' && st.duration_value) sec = Math.max(10, st.duration_value * 3.5);
    else if (st.duration_type === 'distance' && st.duration_value) {
      let mps = 3.33;
      if (st.target_type === 'pace' && (st.target_low || st.target_high)) {
        const vals = [st.target_low, st.target_high].filter((v): v is number => Boolean(v && v > 0));
        if (vals.length) mps = 1000 / (vals.reduce((a, b) => a + b, 0) / vals.length);
      } else if (st.target_type === 'speed' && (st.target_low || st.target_high)) {
        const vals = [st.target_low, st.target_high].filter((v): v is number => Boolean(v && v > 0));
        if (vals.length) mps = vals.reduce((a, b) => a + b, 0) / vals.length / 3.6;
      }
      sec = st.duration_value / Math.max(0.2, mps);
    } else if (st.duration_type === 'calories' && st.duration_value) sec = st.duration_value * 6;
    else sec = st.kind === 'rest' || st.kind === 'recovery' ? 60 : 120;

    roundSec += sec;
    if (
      block.skip_last_rest &&
      idx === block.steps.length - 1 &&
      (st.kind === 'rest' || st.kind === 'recovery') &&
      block.iterations > 1
    ) {
      lastRest = sec;
    }
  });
  return Math.max(0, roundSec * block.iterations - lastRest);
}

function formatPaceCompact(secPerKm: number | null | undefined): string {
  if (!secPerKm || secPerKm <= 0) return '—';
  const total = Math.round(secPerKm);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function summarizeTarget(step: GarminBuilderStep): string | null {
  switch (step.target_type) {
    case 'no_target':
      return null;
    case 'pace':
      if (!step.target_low && !step.target_high) return 'Pace';
      if (step.target_low && step.target_high && Math.round(step.target_low) !== Math.round(step.target_high)) {
        return `${formatPaceCompact(step.target_low)}–${formatPaceCompact(step.target_high)} /km`;
      }
      return `${formatPaceCompact(step.target_low ?? step.target_high)} /km`;
    case 'speed':
      if (!step.target_low && !step.target_high) return 'Speed';
      if (step.target_low && step.target_high && step.target_low !== step.target_high) {
        return `${step.target_low}–${step.target_high} km/h`;
      }
      return `${step.target_low ?? step.target_high} km/h`;
    case 'hr_zone':
      return step.target_zone ? `HR Zone ${step.target_zone}` : 'HR Zone';
    case 'hr_custom':
      return `${Math.round(step.target_low ?? 130)}–${Math.round(step.target_high ?? 160)} bpm`;
    case 'cadence':
      return `${Math.round(step.target_low ?? 170)}–${Math.round(step.target_high ?? 185)} spm`;
    case 'power_zone':
      return step.target_zone ? `Power Z${step.target_zone}` : 'Power Zone';
    case 'power_custom':
      return `${Math.round(step.target_low ?? 200)}–${Math.round(step.target_high ?? 250)} W`;
  }
}

function TimeInput({
  seconds,
  onChange,
}: {
  seconds: number;
  onChange: (sec: number) => void;
}) {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;

  return (
    <div className="inline-flex items-center gap-1 bg-zinc-950 border border-zinc-800 rounded-xl px-2 py-1.5">
      <NumericInput
        value={mins}
        min={0}
        max={300}
        ariaLabel="Minutes"
        onChange={(m) => onChange(m * 60 + secs)}
        className="w-9 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
      />
      <span className="text-zinc-500 font-bold text-xs">:</span>
      <NumericInput
        value={secs}
        min={0}
        max={59}
        ariaLabel="Seconds"
        onChange={(s) => onChange(mins * 60 + Math.min(59, s))}
        className="w-8 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
      />
      <span className="text-[10px] text-zinc-500 pr-0.5">m:s</span>
    </div>
  );
}

function PaceInput({
  seconds,
  label,
  onChange,
}: {
  seconds: number;
  label: string;
  onChange: (sec: number) => void;
}) {
  const safe = Math.max(60, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return (
    <div className="flex items-center gap-1 bg-zinc-950 border border-zinc-800 rounded-xl px-2 py-1.5">
      <span className="text-[10px] text-zinc-500 uppercase mr-0.5">{label}</span>
      <NumericInput
        value={mins}
        min={1}
        max={20}
        ariaLabel={`${label} minutes`}
        onChange={(m) => onChange(Math.max(1, m) * 60 + secs)}
        className="w-7 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
      />
      <span className="text-zinc-500 font-bold text-xs">:</span>
      <NumericInput
        value={secs}
        min={0}
        max={59}
        ariaLabel={`${label} seconds`}
        onChange={(s) => onChange(mins * 60 + Math.min(59, s))}
        className="w-8 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
      />
    </div>
  );
}

export function GarminWorkoutBuilderModal({ open, initialDraft, onClose, onSaved }: Props) {
  const isEdit = Boolean(initialDraft?.garmin_workout_id);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [showDesc, setShowDesc] = useState(false);
  const [sportType, setSportType] = useState<string>('strength_training');
  const [blocks, setBlocks] = useState<GarminBuilderBlock[]>([]);
  const [dirtyBlocks, setDirtyBlocks] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Track which step's target/note editors are expanded: `${bIdx}:${sIdx}`
  const [expandedTargets, setExpandedTargets] = useState<Record<string, boolean>>({});
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({});
  // Distance display unit per step: 'km' | 'm'
  const [distUnits, setDistUnits] = useState<Record<string, 'km' | 'm'>>({});

  // Exercise picker target: either adding a new strength block, adding a superset exercise to a block, or replacing a step's exercise
  const [pickerContext, setPickerContext] = useState<
    | null
    | { mode: 'new_block' }
    | { mode: 'add_to_block'; blockIdx: number }
    | { mode: 'replace_step'; blockIdx: number; stepIdx: number }
  >(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);
    setExpandedTargets({});
    setExpandedNotes({});
    setDistUnits({});

    if (initialDraft) {
      setName(initialDraft.name || '');
      setDescription(initialDraft.description || '');
      setShowDesc(Boolean(initialDraft.description));
      setSportType(initialDraft.sport_type || 'strength_training');
      setBlocks(
        initialDraft.blocks.length > 0
          ? initialDraft.blocks.map((b) => ({
              ...b,
              steps: b.steps.map((s) => ({ ...s })),
            }))
          : [],
      );
      setDirtyBlocks(true);
    } else {
      setName('');
      setDescription('');
      setShowDesc(false);
      setSportType('strength_training');
      setBlocks([]);
      setDirtyBlocks(false);
    }
  }, [open, initialDraft]);

  // Lock background scroll while open
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  const isExerciseSport = EXERCISE_SPORTS.has(sportType);

  const summary = useMemo(() => {
    const totalSec = blocks.reduce((acc, b) => acc + estimateBlockSec(b), 0);
    const totalSteps = blocks.reduce((acc, b) => acc + b.steps.length * b.iterations, 0);
    const totalDistanceM = blocks.reduce(
      (acc, b) =>
        acc +
        b.steps.reduce((sAcc, s) => sAcc + (s.duration_type === 'distance' ? s.duration_value ?? 0 : 0), 0) *
          b.iterations,
      0,
    );
    return {
      minutes: Math.max(1, Math.round(totalSec / 60)),
      totalSteps,
      totalDistanceKm: totalDistanceM > 0 ? Math.round((totalDistanceM / 1000) * 10) / 10 : 0,
    };
  }, [blocks]);

  if (!open) return null;

  function handleSelectSport(nextSport: string) {
    setSportType(nextSport);
    if (!dirtyBlocks && !isEdit) {
      setBlocks(defaultBlocksForSport(nextSport));
    }
  }

  function mutateBlocks(updater: (prev: GarminBuilderBlock[]) => GarminBuilderBlock[]) {
    setDirtyBlocks(true);
    setBlocks(updater);
  }

  function updateBlock(bIdx: number, patch: Partial<GarminBuilderBlock>) {
    mutateBlocks((prev) => prev.map((b, i) => (i === bIdx ? { ...b, ...patch } : b)));
  }

  function updateStep(bIdx: number, sIdx: number, patch: Partial<GarminBuilderStep>) {
    mutateBlocks((prev) =>
      prev.map((b, i) =>
        i === bIdx
          ? {
              ...b,
              steps: b.steps.map((s, j) => (j === sIdx ? { ...s, ...patch } : s)),
            }
          : b,
      ),
    );
  }

  function moveBlock(bIdx: number, dir: -1 | 1) {
    const target = bIdx + dir;
    if (target < 0 || target >= blocks.length) return;
    mutateBlocks((prev) => {
      const next = [...prev];
      const [item] = next.splice(bIdx, 1);
      next.splice(target, 0, item);
      return next;
    });
  }

  function duplicateBlock(bIdx: number) {
    mutateBlocks((prev) => {
      const src = prev[bIdx];
      const copy: GarminBuilderBlock = {
        ...src,
        steps: src.steps.map((s) => ({ ...s })),
      };
      const next = [...prev];
      next.splice(bIdx + 1, 0, copy);
      return next;
    });
  }

  function removeBlock(bIdx: number) {
    mutateBlocks((prev) => prev.filter((_, i) => i !== bIdx));
  }

  function removeStepFromBlock(bIdx: number, sIdx: number) {
    mutateBlocks((prev) =>
      prev
        .map((b, i) => {
          if (i !== bIdx) return b;
          const remaining = b.steps.filter((_, j) => j !== sIdx);
          if (remaining.length === 0) return null;
          return {
            ...b,
            kind: remaining.length === 1 && b.iterations === 1 ? 'step' : b.kind,
            steps: remaining,
          };
        })
        .filter((b): b is GarminBuilderBlock => b !== null),
    );
  }

  function addStepToRepeatBlock(bIdx: number, kind: GarminStepKind) {
    const defaultStep =
      kind === 'rest' || kind === 'recovery'
        ? makeStep({ kind, duration_type: 'time', duration_value: sportType === 'strength_training' ? 90 : 120 })
        : makeStep({
            kind,
            duration_type: sportType === 'strength_training' ? 'reps' : 'time',
            duration_value: sportType === 'strength_training' ? 8 : 240,
          });
    mutateBlocks((prev) =>
      prev.map((b, i) =>
        i === bIdx
          ? {
              ...b,
              kind: 'repeat',
              iterations: Math.max(1, b.iterations),
              steps: [...b.steps, defaultStep],
            }
          : b,
      ),
    );
  }

  function handleExercisePicked(item: ExerciseCatalogItem) {
    if (!pickerContext) return;

    if (pickerContext.mode === 'new_block') {
      const exerciseStep = makeStep({
        kind: 'interval',
        duration_type: sportType === 'strength_training' ? 'reps' : 'time',
        duration_value: sportType === 'strength_training' ? 8 : 45,
        category: item.category,
        exercise_name: item.exercise_name,
        display_name: item.display_name,
        weight_kg: 0,
      });
      const restStep = makeStep({
        kind: 'rest',
        duration_type: 'time',
        duration_value: sportType === 'strength_training' ? 90 : 30,
      });
      mutateBlocks((prev) => [
        ...prev,
        {
          kind: 'repeat',
          iterations: 3,
          skip_last_rest: false,
          steps: [exerciseStep, restStep],
        },
      ]);
    } else if (pickerContext.mode === 'add_to_block') {
      const { blockIdx } = pickerContext;
      const exerciseStep = makeStep({
        kind: 'interval',
        duration_type: sportType === 'strength_training' ? 'reps' : 'time',
        duration_value: sportType === 'strength_training' ? 10 : 45,
        category: item.category,
        exercise_name: item.exercise_name,
        display_name: item.display_name,
        weight_kg: 0,
      });
      mutateBlocks((prev) =>
        prev.map((b, i) => {
          if (i !== blockIdx) return b;
          // Insert superset exercise right before trailing rest if there is one
          const last = b.steps[b.steps.length - 1];
          const nextSteps = [...b.steps];
          if (last && (last.kind === 'rest' || last.kind === 'recovery')) {
            nextSteps.splice(nextSteps.length - 1, 0, exerciseStep);
          } else {
            nextSteps.push(exerciseStep);
          }
          return { ...b, kind: 'repeat', steps: nextSteps };
        }),
      );
    } else if (pickerContext.mode === 'replace_step') {
      updateStep(pickerContext.blockIdx, pickerContext.stepIdx, {
        category: item.category,
        exercise_name: item.exercise_name,
        display_name: item.display_name,
      });
    }
    setPickerContext(null);
  }

  function addQuickBlock(preset: 'warmup' | 'interval' | 'repeat' | 'recovery' | 'rest' | 'cooldown') {
    if (preset === 'repeat') {
      mutateBlocks((prev) => [
        ...prev,
        {
          kind: 'repeat',
          iterations: 4,
          skip_last_rest: true,
          steps: [
            makeStep({
              kind: 'interval',
              duration_type: sportType === 'running' ? 'time' : sportType === 'strength_training' ? 'reps' : 'time',
              duration_value: sportType === 'strength_training' ? 8 : 240,
              target_type: sportType === 'running' ? 'pace' : 'no_target',
              target_low: sportType === 'running' ? 255 : null,
              target_high: sportType === 'running' ? 270 : null,
            }),
            makeStep({
              kind: sportType === 'strength_training' ? 'rest' : 'recovery',
              duration_type: 'time',
              duration_value: sportType === 'strength_training' ? 90 : 120,
            }),
          ],
        },
      ]);
      return;
    }

    const durByPreset: Record<string, { type: GarminDurationType; val: number | null }> = {
      warmup: { type: sportType === 'strength_training' ? 'lap_button' : 'time', val: sportType === 'strength_training' ? null : 600 },
      interval: { type: sportType === 'strength_training' ? 'reps' : 'time', val: sportType === 'strength_training' ? 8 : 240 },
      recovery: { type: 'time', val: 120 },
      rest: { type: 'time', val: 90 },
      cooldown: { type: 'time', val: 300 },
    };
    const d = durByPreset[preset];
    mutateBlocks((prev) => [
      ...prev,
      {
        kind: 'step',
        iterations: 1,
        skip_last_rest: false,
        steps: [
          makeStep({
            kind: preset,
            duration_type: d.type,
            duration_value: d.val,
          }),
        ],
      },
    ]);
  }

  function handleDurationTypeChange(bIdx: number, sIdx: number, nextType: GarminDurationType) {
    const defaultVal: Record<GarminDurationType, number | null> = {
      lap_button: null,
      time: 180,
      distance: 1000,
      reps: 10,
      calories: 50,
      heart_rate: 150,
    };
    updateStep(bIdx, sIdx, {
      duration_type: nextType,
      duration_value: defaultVal[nextType],
      duration_compare: nextType === 'heart_rate' ? 'gt' : null,
    });
  }

  function handleTargetTypeChange(bIdx: number, sIdx: number, nextTarget: GarminTargetType) {
    const patch: Partial<GarminBuilderStep> = {
      target_type: nextTarget,
      target_low: null,
      target_high: null,
      target_zone: null,
    };
    if (nextTarget === 'pace') {
      patch.target_low = 255; // 4:15 /km
      patch.target_high = 270; // 4:30 /km
    } else if (nextTarget === 'speed') {
      patch.target_low = 12;
      patch.target_high = 14;
    } else if (nextTarget === 'hr_zone') {
      patch.target_zone = 3;
    } else if (nextTarget === 'hr_custom') {
      patch.target_low = 140;
      patch.target_high = 165;
    } else if (nextTarget === 'cadence') {
      patch.target_low = 172;
      patch.target_high = 182;
    } else if (nextTarget === 'power_zone') {
      patch.target_zone = 3;
    } else if (nextTarget === 'power_custom') {
      patch.target_low = 200;
      patch.target_high = 240;
    }
    updateStep(bIdx, sIdx, patch);
  }

  async function handleSave() {
    if (!name.trim()) {
      setError('Give your workout a name first.');
      return;
    }
    if (blocks.length === 0) {
      setError('Add at least one step or exercise.');
      return;
    }

    setSaving(true);
    setError(null);
    const draft: GarminWorkoutDraft = {
      name: name.trim(),
      description: description.trim() || null,
      sport_type: sportType,
      blocks,
    };

    try {
      const saved =
        isEdit && initialDraft?.garmin_workout_id
          ? await api.updateGarminWorkout(initialDraft.garmin_workout_id, draft)
          : await api.createGarminWorkout(draft);
      onSaved(saved, isEdit);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save workout to Garmin Connect');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/80 backdrop-blur-sm pt-[max(env(safe-area-inset-top),0.5rem)] sm:p-4">
        <div className="w-full max-w-xl h-full sm:h-[min(92vh,820px)] rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-b-0 sm:border-b border-zinc-800 flex flex-col overflow-hidden">
          {/* Header */}
          <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-zinc-800">
            <div>
              <h3 className="font-bold text-base text-white">
                {isEdit ? 'Edit Garmin Workout' : 'New Garmin Workout'}
              </h3>
              <p className="text-[11px] text-zinc-400">
                Saves directly to Garmin Connect & your watch
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-white"
              aria-label="Close builder"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 space-y-4">
            {error && (
              <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">
                {error}
              </div>
            )}

            {/* Name + Optional Notes */}
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    sportType === 'running'
                      ? 'e.g. 4×4 min Threshold Intervals'
                      : sportType === 'strength_training'
                        ? 'e.g. Upper Body Push'
                        : 'Workout name...'
                  }
                  className="flex-1 rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-base sm:text-sm font-semibold text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => setShowDesc((v) => !v)}
                  className={`p-3 rounded-xl border transition ${
                    showDesc || description
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                  title="Workout notes"
                  aria-label="Toggle workout notes"
                >
                  <StickyNote className="w-4 h-4" />
                </button>
              </div>

              {showDesc && (
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional workout description / coaching cues..."
                  className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-2.5 text-sm text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-emerald-500 resize-none"
                />
              )}
            </div>

            {/* Sport Type Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">Sport</span>
                {blocks.length > 0 && (
                  <span className="text-[11px] text-zinc-400 tabular-nums">
                    {blocks.length} {blocks.length === 1 ? 'block' : 'blocks'} · {summary.totalSteps}{' '}
                    {summary.totalSteps === 1 ? 'step' : 'steps'}
                    {summary.totalDistanceKm > 0 ? ` · ${summary.totalDistanceKm} km` : ''} · ~{summary.minutes} min
                  </span>
                )}
              </div>
              <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 no-scrollbar">
                {SPORTS.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    disabled={isEdit && s.key !== sportType}
                    onClick={() => handleSelectSport(s.key)}
                    className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                      sportType === s.key
                        ? 'bg-emerald-500 text-zinc-950 border-emerald-400'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200 disabled:opacity-40'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Blocks List */}
            {blocks.length === 0 ? (
              <div className="rounded-2xl bg-zinc-950/70 border border-dashed border-zinc-800 p-6 text-center space-y-2">
                <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 mx-auto flex items-center justify-center">
                  {sportType === 'running' ? <Footprints className="w-5 h-5" /> : <Dumbbell className="w-5 h-5" />}
                </div>
                <p className="text-sm font-semibold text-zinc-200">Start building your workout</p>
                <p className="text-xs text-zinc-500">
                  {sportType === 'strength_training'
                    ? 'Tap "Add Exercise" below to pick from Garmin’s catalog with sets, reps, weight & rest inline.'
                    : 'Add warmup, intervals, repeat blocks, recovery, or cooldown steps below.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {blocks.map((block, bIdx) => {
                  const isRepeat = block.kind === 'repeat';
                  const lastStep = block.steps[block.steps.length - 1];
                  const canSkipLastRest =
                    isRepeat && block.iterations > 1 && lastStep && (lastStep.kind === 'rest' || lastStep.kind === 'recovery');

                  return (
                    <div
                      key={bIdx}
                      className={`rounded-2xl border overflow-hidden ${
                        isRepeat
                          ? 'bg-zinc-950 border-emerald-500/25'
                          : 'bg-zinc-950 border-zinc-800'
                      }`}
                    >
                      {/* Block Toolbar */}
                      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-zinc-900/70 border-b border-zinc-800/80">
                        <div className="flex items-center gap-2 min-w-0">
                          {isRepeat ? (
                            <div className="inline-flex items-center gap-1 rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5">
                              <Repeat className="w-3.5 h-3.5 text-emerald-400 ml-0.5" />
                              <button
                                type="button"
                                onClick={() =>
                                  updateBlock(bIdx, {
                                    iterations: Math.max(1, block.iterations - 1),
                                    kind: block.iterations <= 2 && block.steps.length === 1 ? 'step' : 'repeat',
                                  })
                                }
                                className="p-1 rounded-lg text-emerald-300 hover:bg-emerald-500/20"
                                aria-label="Decrease rounds"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="text-xs font-bold text-emerald-300 tabular-nums min-w-[26px] text-center">
                                {block.iterations}×
                              </span>
                              <button
                                type="button"
                                onClick={() => updateBlock(bIdx, { iterations: Math.min(50, block.iterations + 1) })}
                                className="p-1 rounded-lg text-emerald-300 hover:bg-emerald-500/20"
                                aria-label="Increase rounds"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => updateBlock(bIdx, { kind: 'repeat', iterations: 3 })}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-[11px] font-medium text-zinc-400 hover:text-emerald-300"
                              title="Turn into a repeat group / sets"
                            >
                              <Repeat className="w-3 h-3" /> Repeat
                            </button>
                          )}

                          {canSkipLastRest && (
                            <button
                              type="button"
                              onClick={() => updateBlock(bIdx, { skip_last_rest: !block.skip_last_rest })}
                              className={`px-2 py-1 rounded-lg text-[10px] font-semibold border transition ${
                                block.skip_last_rest
                                  ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                                  : 'bg-zinc-950 border-zinc-800 text-zinc-500 hover:text-zinc-300'
                              }`}
                            >
                              Skip last rest
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            disabled={bIdx === 0}
                            onClick={() => moveBlock(bIdx, -1)}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 disabled:opacity-25"
                            aria-label="Move block up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={bIdx === blocks.length - 1}
                            onClick={() => moveBlock(bIdx, 1)}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 disabled:opacity-25"
                            aria-label="Move block down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => duplicateBlock(bIdx)}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-emerald-300 hover:bg-zinc-800"
                            aria-label="Duplicate block"
                            title="Duplicate block"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeBlock(bIdx)}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-zinc-800"
                            aria-label="Delete block"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Steps Inside Block */}
                      <div className="divide-y divide-zinc-800/70">
                        {block.steps.map((step, sIdx) => {
                          const stepKey = `${bIdx}:${sIdx}`;
                          const kindMeta = STEP_KINDS.find((k) => k.key === step.kind) ?? STEP_KINDS[1];
                          const isRestLike = step.kind === 'rest' || step.kind === 'recovery';
                          const targetSummary = summarizeTarget(step);
                          const showTargetEditor = Boolean(expandedTargets[stepKey]);
                          const showNoteEditor = Boolean(expandedNotes[stepKey] || step.notes);
                          const distUnit = distUnits[stepKey] ?? ((step.duration_value ?? 1000) >= 1000 ? 'km' : 'm');

                          // Prioritize the most relevant duration pills for the current sport/step
                          const relevantDurations: GarminDurationType[] = isRestLike
                            ? ['time', 'lap_button', 'heart_rate']
                            : sportType === 'strength_training'
                              ? ['reps', 'time', 'lap_button', 'calories']
                              : sportType === 'running' || sportType === 'cycling' || sportType === 'swimming'
                                ? ['time', 'distance', 'lap_button', 'calories', 'heart_rate']
                                : ['time', 'reps', 'distance', 'lap_button', 'calories'];

                          return (
                            <div
                              key={sIdx}
                              className={`p-3 space-y-2.5 border-l-[3px] ${kindMeta.accent}`}
                            >
                              {/* Row 1: Step Kind Pill + Exercise Picker (when applicable) + Remove Step */}
                              <div className="flex items-center gap-2">
                                <select
                                  value={step.kind}
                                  onChange={(e) => updateStep(bIdx, sIdx, { kind: e.target.value as GarminStepKind })}
                                  className={`rounded-lg border px-2 py-1 text-[11px] font-bold uppercase tracking-wide focus:outline-none ${kindMeta.badge}`}
                                  aria-label="Step type"
                                >
                                  {STEP_KINDS.map((k) => (
                                    <option key={k.key} value={k.key} className="bg-zinc-900 text-white">
                                      {sportType === 'strength_training' && k.strengthLabel ? k.strengthLabel : k.label}
                                    </option>
                                  ))}
                                </select>

                                {isExerciseSport && !isRestLike && (
                                  <button
                                    type="button"
                                    onClick={() => setPickerContext({ mode: 'replace_step', blockIdx: bIdx, stepIdx: sIdx })}
                                    className="flex-1 min-w-0 text-left px-2.5 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-emerald-500/40 text-xs font-semibold text-white truncate"
                                  >
                                    {step.display_name || (
                                      <span className="text-zinc-400 font-normal">Pick Garmin exercise...</span>
                                    )}
                                  </button>
                                )}

                                {block.steps.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => removeStepFromBlock(bIdx, sIdx)}
                                    className="ml-auto p-1 rounded-lg text-zinc-500 hover:text-red-400"
                                    aria-label="Remove step"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>

                              {/* Row 2: Duration Type Selector + Inline Value + Optional Weight */}
                              <div className="flex flex-wrap items-center gap-2">
                                <select
                                  value={step.duration_type}
                                  onChange={(e) =>
                                    handleDurationTypeChange(bIdx, sIdx, e.target.value as GarminDurationType)
                                  }
                                  className="rounded-xl bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 focus:outline-none focus:border-emerald-500"
                                  aria-label="Duration type"
                                >
                                  {DURATION_OPTIONS.filter(
                                    (opt) => relevantDurations.includes(opt.key) || opt.key === step.duration_type,
                                  ).map((opt) => (
                                    <option key={opt.key} value={opt.key} className="bg-zinc-900">
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>

                                {step.duration_type === 'reps' && (
                                  <div className="inline-flex items-center gap-1.5 bg-zinc-950 border border-zinc-800 rounded-xl px-2.5 py-1.5">
                                    <NumericInput
                                      value={step.duration_value ?? 8}
                                      min={1}
                                      max={500}
                                      ariaLabel="Reps"
                                      onChange={(v) => updateStep(bIdx, sIdx, { duration_value: v })}
                                      className="w-11 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
                                    />
                                    <span className="text-xs text-zinc-400">reps</span>
                                  </div>
                                )}

                                {step.duration_type === 'time' && (
                                  <TimeInput
                                    seconds={step.duration_value ?? 60}
                                    onChange={(sec) => updateStep(bIdx, sIdx, { duration_value: sec })}
                                  />
                                )}

                                {step.duration_type === 'distance' && (
                                  <div className="inline-flex items-center gap-1 bg-zinc-950 border border-zinc-800 rounded-xl px-2 py-1">
                                    <NumericInput
                                      value={
                                        distUnit === 'km'
                                          ? Math.round(((step.duration_value ?? 1000) / 1000) * 100) / 100
                                          : Math.round(step.duration_value ?? 400)
                                      }
                                      allowDecimal={distUnit === 'km'}
                                      min={0.05}
                                      max={distUnit === 'km' ? 200 : 50000}
                                      ariaLabel="Distance"
                                      onChange={(v) =>
                                        updateStep(bIdx, sIdx, {
                                          duration_value: distUnit === 'km' ? Math.round(v * 1000) : Math.round(v),
                                        })
                                      }
                                      className="w-14 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setDistUnits((prev) => ({
                                          ...prev,
                                          [stepKey]: distUnit === 'km' ? 'm' : 'km',
                                        }))
                                      }
                                      className="px-1.5 py-0.5 rounded-md bg-zinc-800 text-[11px] font-semibold text-emerald-300"
                                    >
                                      {distUnit}
                                    </button>
                                  </div>
                                )}

                                {step.duration_type === 'calories' && (
                                  <div className="inline-flex items-center gap-1.5 bg-zinc-950 border border-zinc-800 rounded-xl px-2.5 py-1.5">
                                    <NumericInput
                                      value={step.duration_value ?? 50}
                                      min={1}
                                      max={5000}
                                      ariaLabel="Calories"
                                      onChange={(v) => updateStep(bIdx, sIdx, { duration_value: v })}
                                      className="w-14 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
                                    />
                                    <span className="text-xs text-zinc-400">kcal</span>
                                  </div>
                                )}

                                {step.duration_type === 'heart_rate' && (
                                  <div className="inline-flex items-center gap-1.5 bg-zinc-950 border border-zinc-800 rounded-xl px-2 py-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateStep(bIdx, sIdx, {
                                          duration_compare: step.duration_compare === 'lt' ? 'gt' : 'lt',
                                        })
                                      }
                                      className="px-1.5 py-0.5 rounded-md bg-zinc-800 text-xs font-bold text-emerald-300"
                                    >
                                      {step.duration_compare === 'lt' ? '<' : '>'}
                                    </button>
                                    <NumericInput
                                      value={step.duration_value ?? 150}
                                      min={50}
                                      max={230}
                                      ariaLabel="Heart rate threshold"
                                      onChange={(v) => updateStep(bIdx, sIdx, { duration_value: v })}
                                      className="w-12 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
                                    />
                                    <span className="text-xs text-zinc-400">bpm</span>
                                  </div>
                                )}

                                {step.duration_type === 'lap_button' && (
                                  <span className="text-xs text-zinc-400 italic">Until Lap Button</span>
                                )}

                                {/* Weight field inline for Strength / Cardio / HIIT active steps */}
                                {!isRestLike &&
                                  (sportType === 'strength_training' ||
                                    sportType === 'hiit' ||
                                    sportType === 'cardio_training') && (
                                    <div className="inline-flex items-center gap-1 bg-zinc-950 border border-zinc-800 rounded-xl px-2.5 py-1.5">
                                      <NumericInput
                                        value={step.weight_kg ?? 0}
                                        allowDecimal
                                        min={0}
                                        max={1000}
                                        ariaLabel="Weight in kg"
                                        onChange={(v) => updateStep(bIdx, sIdx, { weight_kg: v > 0 ? v : null })}
                                        className="w-12 bg-transparent text-center text-sm font-semibold text-white tabular-nums focus:outline-none"
                                      />
                                      <span className="text-xs text-zinc-400">
                                        {step.weight_kg && step.weight_kg > 0 ? 'kg' : 'kg / BW'}
                                      </span>
                                    </div>
                                  )}
                              </div>

                              {/* Quick-tap Duration Presets (huge mobile UX speedup!) */}
                              {step.duration_type === 'time' && (
                                <div className="flex items-center gap-1 flex-wrap">
                                  {(isRestLike ? REST_PRESETS : WORK_TIME_PRESETS).map((p) => (
                                    <button
                                      key={p.sec}
                                      type="button"
                                      onClick={() => updateStep(bIdx, sIdx, { duration_value: p.sec })}
                                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold tabular-nums transition ${
                                        Math.round(step.duration_value ?? 0) === p.sec
                                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                          : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                                      }`}
                                    >
                                      {p.label}
                                    </button>
                                  ))}
                                </div>
                              )}

                              {step.duration_type === 'distance' && (
                                <div className="flex items-center gap-1 flex-wrap">
                                  {DISTANCE_PRESETS.map((p) => (
                                    <button
                                      key={p.m}
                                      type="button"
                                      onClick={() => {
                                        updateStep(bIdx, sIdx, { duration_value: p.m });
                                        setDistUnits((prev) => ({ ...prev, [stepKey]: p.m >= 1000 ? 'km' : 'm' }));
                                      }}
                                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold tabular-nums transition ${
                                        Math.round(step.duration_value ?? 0) === p.m
                                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                          : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                                      }`}
                                    >
                                      {p.label}
                                    </button>
                                  ))}
                                </div>
                              )}

                              {/* Row 3: Target & Notes Chips */}
                              <div className="flex items-center gap-2 flex-wrap pt-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedTargets((prev) => ({ ...prev, [stepKey]: !prev[stepKey] }))
                                  }
                                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${
                                    targetSummary
                                      ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  <Gauge className="w-3 h-3" />
                                  {targetSummary ?? 'Add Target'}
                                  {showTargetEditor ? (
                                    <ChevronUp className="w-3 h-3" />
                                  ) : (
                                    <ChevronDown className="w-3 h-3" />
                                  )}
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedNotes((prev) => ({ ...prev, [stepKey]: !prev[stepKey] }))
                                  }
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition ${
                                    step.notes
                                      ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                                      : 'bg-zinc-900 border-zinc-800 text-zinc-500 hover:text-zinc-300'
                                  }`}
                                >
                                  <StickyNote className="w-3 h-3" />
                                  {step.notes ? 'Note' : '+ Note'}
                                </button>
                              </div>

                              {/* Expanded Intensity Target Editor */}
                              {showTargetEditor && (
                                <div className="rounded-xl bg-zinc-900/90 border border-zinc-800 p-2.5 space-y-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                                      Intensity Target
                                    </span>
                                    <select
                                      value={step.target_type}
                                      onChange={(e) =>
                                        handleTargetTypeChange(bIdx, sIdx, e.target.value as GarminTargetType)
                                      }
                                      className="rounded-lg bg-zinc-950 border border-zinc-700 px-2 py-1 text-xs font-semibold text-white focus:outline-none focus:border-emerald-500"
                                    >
                                      {TARGET_OPTIONS.map((t) => (
                                        <option key={t.key} value={t.key} className="bg-zinc-900">
                                          {t.label}
                                        </option>
                                      ))}
                                    </select>
                                  </div>

                                  {step.target_type === 'pace' && (
                                    <div className="flex flex-wrap items-center gap-2">
                                      <PaceInput
                                        label="Fast"
                                        seconds={step.target_low ?? 255}
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_low: v })}
                                      />
                                      <span className="text-zinc-500 text-xs">–</span>
                                      <PaceInput
                                        label="Slow"
                                        seconds={step.target_high ?? 270}
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_high: v })}
                                      />
                                      <span className="text-[11px] text-zinc-400">/km</span>
                                    </div>
                                  )}

                                  {step.target_type === 'speed' && (
                                    <div className="flex items-center gap-2">
                                      <NumericInput
                                        value={step.target_low ?? 12}
                                        allowDecimal
                                        min={1}
                                        max={80}
                                        ariaLabel="Min speed km/h"
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_low: v })}
                                        className="w-16 rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-center text-sm font-semibold text-white tabular-nums"
                                      />
                                      <span className="text-zinc-500 text-xs">–</span>
                                      <NumericInput
                                        value={step.target_high ?? 14}
                                        allowDecimal
                                        min={1}
                                        max={80}
                                        ariaLabel="Max speed km/h"
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_high: v })}
                                        className="w-16 rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-center text-sm font-semibold text-white tabular-nums"
                                      />
                                      <span className="text-xs text-zinc-400">km/h</span>
                                    </div>
                                  )}

                                  {step.target_type === 'hr_zone' && (
                                    <div className="grid grid-cols-5 gap-1.5">
                                      {[1, 2, 3, 4, 5].map((z) => (
                                        <button
                                          key={z}
                                          type="button"
                                          onClick={() => updateStep(bIdx, sIdx, { target_zone: z })}
                                          className={`py-1.5 rounded-lg text-xs font-bold border transition ${
                                            step.target_zone === z
                                              ? 'bg-emerald-500 text-zinc-950 border-emerald-400'
                                              : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                                          }`}
                                        >
                                          Z{z}
                                        </button>
                                      ))}
                                    </div>
                                  )}

                                  {step.target_type === 'hr_custom' && (
                                    <div className="flex items-center gap-2">
                                      <NumericInput
                                        value={step.target_low ?? 140}
                                        min={50}
                                        max={230}
                                        ariaLabel="Min HR bpm"
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_low: v })}
                                        className="w-16 rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-center text-sm font-semibold text-white tabular-nums"
                                      />
                                      <span className="text-zinc-500 text-xs">–</span>
                                      <NumericInput
                                        value={step.target_high ?? 165}
                                        min={50}
                                        max={230}
                                        ariaLabel="Max HR bpm"
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_high: v })}
                                        className="w-16 rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-center text-sm font-semibold text-white tabular-nums"
                                      />
                                      <span className="text-xs text-zinc-400">bpm</span>
                                    </div>
                                  )}

                                  {step.target_type === 'cadence' && (
                                    <div className="flex items-center gap-2">
                                      <NumericInput
                                        value={step.target_low ?? 172}
                                        min={30}
                                        max={260}
                                        ariaLabel="Min cadence"
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_low: v })}
                                        className="w-16 rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-center text-sm font-semibold text-white tabular-nums"
                                      />
                                      <span className="text-zinc-500 text-xs">–</span>
                                      <NumericInput
                                        value={step.target_high ?? 182}
                                        min={30}
                                        max={260}
                                        ariaLabel="Max cadence"
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_high: v })}
                                        className="w-16 rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-center text-sm font-semibold text-white tabular-nums"
                                      />
                                      <span className="text-xs text-zinc-400">
                                        {sportType === 'cycling' ? 'rpm' : 'spm'}
                                      </span>
                                    </div>
                                  )}

                                  {step.target_type === 'power_zone' && (
                                    <div className="grid grid-cols-7 gap-1">
                                      {[1, 2, 3, 4, 5, 6, 7].map((z) => (
                                        <button
                                          key={z}
                                          type="button"
                                          onClick={() => updateStep(bIdx, sIdx, { target_zone: z })}
                                          className={`py-1.5 rounded-lg text-xs font-bold border transition ${
                                            step.target_zone === z
                                              ? 'bg-emerald-500 text-zinc-950 border-emerald-400'
                                              : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                                          }`}
                                        >
                                          Z{z}
                                        </button>
                                      ))}
                                    </div>
                                  )}

                                  {step.target_type === 'power_custom' && (
                                    <div className="flex items-center gap-2">
                                      <NumericInput
                                        value={step.target_low ?? 200}
                                        min={10}
                                        max={2000}
                                        ariaLabel="Min watts"
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_low: v })}
                                        className="w-16 rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-center text-sm font-semibold text-white tabular-nums"
                                      />
                                      <span className="text-zinc-500 text-xs">–</span>
                                      <NumericInput
                                        value={step.target_high ?? 240}
                                        min={10}
                                        max={2000}
                                        ariaLabel="Max watts"
                                        onChange={(v) => updateStep(bIdx, sIdx, { target_high: v })}
                                        className="w-16 rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-center text-sm font-semibold text-white tabular-nums"
                                      />
                                      <span className="text-xs text-zinc-400">W</span>
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Optional Per-Step Note Input */}
                              {showNoteEditor && (
                                <input
                                  type="text"
                                  value={step.notes ?? ''}
                                  onChange={(e) => updateStep(bIdx, sIdx, { notes: e.target.value || null })}
                                  placeholder="Step note / form cue (shown on watch)..."
                                  className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Repeat Block Footer Actions (Add Superset Exercise / Add Rest / Add Interval) */}
                      {isRepeat && (
                        <div className="flex items-center gap-2 px-3 py-2 bg-zinc-900/40 border-t border-zinc-800/70">
                          {isExerciseSport ? (
                            <button
                              type="button"
                              onClick={() => setPickerContext({ mode: 'add_to_block', blockIdx: bIdx })}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-[11px] font-semibold text-emerald-300"
                            >
                              <Plus className="w-3 h-3" /> Add to Superset
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => addStepToRepeatBlock(bIdx, 'interval')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-[11px] font-semibold text-emerald-300"
                            >
                              <Plus className="w-3 h-3" /> Add Step
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              addStepToRepeatBlock(bIdx, sportType === 'strength_training' ? 'rest' : 'recovery')
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-[11px] font-medium text-zinc-300"
                          >
                            <Plus className="w-3 h-3" /> {sportType === 'strength_training' ? 'Add Rest' : 'Add Recovery'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Quick-Add Palette */}
            <div className="space-y-2 pt-1 pb-2">
              {isExerciseSport && (
                <button
                  type="button"
                  onClick={() => setPickerContext({ mode: 'new_block' })}
                  className="w-full py-3 rounded-2xl border border-dashed border-emerald-500/40 bg-emerald-500/5 hover:bg-emerald-500/10 text-emerald-300 text-sm font-semibold flex items-center justify-center gap-1.5 transition"
                >
                  <Plus className="w-4 h-4" /> Add Garmin Exercise (Sets + Rest)
                </button>
              )}

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => addQuickBlock('warmup')}
                  className="flex-1 min-w-[84px] py-2 px-2.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-amber-500/40 text-amber-300 text-xs font-semibold inline-flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Warmup
                </button>
                <button
                  type="button"
                  onClick={() => addQuickBlock('interval')}
                  className="flex-1 min-w-[84px] py-2 px-2.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-emerald-300 text-xs font-semibold inline-flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> {sportType === 'strength_training' ? 'Step' : 'Interval'}
                </button>
                <button
                  type="button"
                  onClick={() => addQuickBlock('repeat')}
                  className="flex-1 min-w-[92px] py-2 px-2.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-white text-xs font-semibold inline-flex items-center justify-center gap-1"
                >
                  <Repeat className="w-3.5 h-3.5 text-emerald-400" /> Repeat
                </button>
                <button
                  type="button"
                  onClick={() => addQuickBlock(sportType === 'strength_training' ? 'rest' : 'recovery')}
                  className="flex-1 min-w-[84px] py-2 px-2.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-sky-500/40 text-sky-300 text-xs font-semibold inline-flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> {sportType === 'strength_training' ? 'Rest' : 'Recovery'}
                </button>
                <button
                  type="button"
                  onClick={() => addQuickBlock('cooldown')}
                  className="flex-1 min-w-[88px] py-2 px-2.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-indigo-500/40 text-indigo-300 text-xs font-semibold inline-flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Cooldown
                </button>
              </div>
            </div>
          </div>

          {/* Sticky Footer */}
          <div className="shrink-0 p-4 border-t border-zinc-800 bg-zinc-900 pb-[max(env(safe-area-inset-bottom),1rem)]">
            <button
              type="button"
              disabled={saving || !name.trim() || blocks.length === 0}
              onClick={handleSave}
              className="w-full py-3.5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-40 transition"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {isEdit ? 'Updating in Garmin Connect...' : 'Saving to Garmin Connect...'}
                </>
              ) : (
                <>
                  <Flame className="w-4 h-4" />
                  {isEdit ? 'Update in Garmin Connect' : 'Save to Garmin Connect'}
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      <ExercisePickerModal
        open={pickerContext !== null}
        onClose={() => setPickerContext(null)}
        onSelect={handleExercisePicked}
      />
    </>
  );
}
