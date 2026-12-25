import { useEffect, useState } from 'react';
import { Dumbbell, Loader2, Search, Target, Timer, Trash2, X } from 'lucide-react';
import { api, type ExerciseCatalogItem, type GarminRunningPr, type PersonalGoal } from '../api/client';
import { ExercisePickerModal } from './ExercisePickerModal';
import { NumericInput } from './NumericInput';

interface Props {
  open: boolean;
  editingGoal: PersonalGoal | null;
  garminRunningPrs: GarminRunningPr[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

const LIFT_PRESETS = [
  { label: 'Squat', category: 'SQUAT', exercise_name: 'BARBELL_BACK_SQUAT', defaultKg: 150 },
  { label: 'Bench Press', category: 'BENCH_PRESS', exercise_name: 'BARBELL_BENCH_PRESS', defaultKg: 100 },
  { label: 'Deadlift', category: 'DEADLIFT', exercise_name: 'BARBELL_DEADLIFT', defaultKg: 180 },
  { label: 'Overhead Press', category: 'SHOULDER_PRESS', exercise_name: 'OVERHEAD_BARBELL_PRESS', defaultKg: 70 },
];

const RUN_PRESETS = [
  { typeId: 1, label: '1K Run', short: '1K', defaultSec: 180, showHours: false },
  { typeId: 2, label: '1 Mile Run', short: '1 Mile', defaultSec: 330, showHours: false },
  { typeId: 3, label: '5K Run', short: '5K', defaultSec: 1200, showHours: false },
  { typeId: 4, label: '10K Run', short: '10K', defaultSec: 2400, showHours: false },
  { typeId: 5, label: 'Half Marathon', short: 'Half Marathon', defaultSec: 6000, showHours: true },
  { typeId: 6, label: 'Marathon', short: 'Marathon', defaultSec: 12600, showHours: true },
];

export function formatRaceTime(totalSec?: number | null): string {
  if (totalSec === null || totalSec === undefined || totalSec <= 0) return '—';
  const s = Math.round(totalSec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function GoalModal({ open, editingGoal, garminRunningPrs, onClose, onSaved }: Props) {
  const [goalType, setGoalType] = useState<'lifting_pr' | 'running_pr'>('lifting_pr');
  const [title, setTitle] = useState('Squat');
  const [category, setCategory] = useState('SQUAT');
  const [exerciseName, setExerciseName] = useState('BARBELL_BACK_SQUAT');
  const [targetWeightKg, setTargetWeightKg] = useState(150);
  const [targetReps, setTargetReps] = useState(1);

  const [prTypeId, setPrTypeId] = useState(3); // 5K default
  const [targetHours, setTargetHours] = useState(0);
  const [targetMins, setTargetMins] = useState(20);
  const [targetSecs, setTargetSecs] = useState(0);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingGoal) {
      setGoalType(editingGoal.goal_type);
      setTitle(editingGoal.title);
      if (editingGoal.goal_type === 'lifting_pr') {
        setCategory(editingGoal.garmin_category || 'SQUAT');
        setExerciseName(editingGoal.garmin_exercise_name || '');
        setTargetWeightKg(editingGoal.target_weight_kg ?? 0);
        setTargetReps(editingGoal.target_reps ?? 1);
      } else {
        setPrTypeId(editingGoal.garmin_pr_type_id || 3);
        const sec = editingGoal.target_time_sec || 1200;
        setTargetHours(Math.floor(sec / 3600));
        setTargetMins(Math.floor((sec % 3600) / 60));
        setTargetSecs(sec % 60);
      }
    } else {
      setGoalType('lifting_pr');
      setTitle('Squat');
      setCategory('SQUAT');
      setExerciseName('BARBELL_BACK_SQUAT');
      setTargetWeightKg(150);
      setTargetReps(1);
      setPrTypeId(3);
      setTargetHours(0);
      setTargetMins(20);
      setTargetSecs(0);
    }
  }, [open, editingGoal]);

  if (!open) return null;

  const selectedRunPreset = RUN_PRESETS.find((r) => r.typeId === prTypeId) ?? RUN_PRESETS[2];
  const selectedGarminRunPr = garminRunningPrs.find((p) => p.type_id === prTypeId);

  function selectRunPreset(typeId: number) {
    const preset = RUN_PRESETS.find((r) => r.typeId === typeId);
    if (!preset) return;
    setPrTypeId(typeId);
    setTitle(preset.label);
    const sec = preset.defaultSec;
    setTargetHours(Math.floor(sec / 3600));
    setTargetMins(Math.floor((sec % 3600) / 60));
    setTargetSecs(sec % 60);
  }

  function handleSelectExercise(ex: ExerciseCatalogItem) {
    setCategory(ex.category);
    setExerciseName(ex.exercise_name);
    setTitle(ex.display_name);
  }

  async function handleSubmit() {
    setSaving(true);
    setError(null);
    try {
      if (editingGoal) {
        if (editingGoal.goal_type === 'lifting_pr') {
          if (targetReps < 1) {
            setError('Target reps must be at least 1');
            setSaving(false);
            return;
          }
          await api.updateGoal(editingGoal.id, {
            title: title.trim() || undefined,
            target_weight_kg: targetWeightKg,
            target_reps: Math.round(targetReps),
          });
        } else {
          const totalSec = targetHours * 3600 + targetMins * 60 + targetSecs;
          if (totalSec < 30) {
            setError('Target time must be at least 0:30');
            setSaving(false);
            return;
          }
          await api.updateGoal(editingGoal.id, {
            title: title.trim() || undefined,
            target_time_sec: totalSec,
          });
        }
      } else if (goalType === 'lifting_pr') {
        if (targetReps < 1) {
          setError('Target reps must be at least 1');
          setSaving(false);
          return;
        }
        await api.createGoal({
          goal_type: 'lifting_pr',
          title: title.trim() || undefined,
          garmin_category: category,
          garmin_exercise_name: exerciseName,
          target_weight_kg: targetWeightKg,
          target_reps: Math.round(targetReps),
        });
      } else {
        const totalSec = targetHours * 3600 + targetMins * 60 + targetSecs;
        if (totalSec < 30) {
          setError('Target time must be at least 0:30');
          setSaving(false);
          return;
        }
        await api.createGoal({
          goal_type: 'running_pr',
          title: title.trim() || selectedRunPreset.label,
          garmin_pr_type_id: prTypeId,
          target_time_sec: totalSec,
        });
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save goal');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!editingGoal) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteGoal(editingGoal.id);
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete goal');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
        <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-4 max-h-[88vh] overflow-y-auto">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-lg text-white flex items-center gap-2">
              <Target className="w-5 h-5 text-emerald-400" />
              {editingGoal ? 'Edit PR Goal' : 'New PR Goal'}
            </h3>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800"
              aria-label="Close goal modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">{error}</div>
          )}

          {/* Type Switcher (only when creating) */}
          {!editingGoal && (
            <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-zinc-950 border border-zinc-800">
              <button
                type="button"
                onClick={() => {
                  setGoalType('lifting_pr');
                  setTitle('Squat');
                  setCategory('SQUAT');
                  setExerciseName('BARBELL_BACK_SQUAT');
                  setTargetWeightKg(150);
                }}
                className={`py-2.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition ${
                  goalType === 'lifting_pr' ? 'bg-emerald-500 text-zinc-950' : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Dumbbell className="w-3.5 h-3.5" /> Lifting PR
              </button>
              <button
                type="button"
                onClick={() => {
                  setGoalType('running_pr');
                  selectRunPreset(3);
                }}
                className={`py-2.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition ${
                  goalType === 'running_pr' ? 'bg-sky-500 text-zinc-950' : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Timer className="w-3.5 h-3.5" /> Running PR
              </button>
            </div>
          )}

          {goalType === 'lifting_pr' ? (
            <div className="space-y-3.5">
              {!editingGoal && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-zinc-400">Exercise</div>
                  <div className="grid grid-cols-2 gap-2">
                    {LIFT_PRESETS.map((p) => {
                      const active = category === p.category && exerciseName === p.exercise_name;
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => {
                            setCategory(p.category);
                            setExerciseName(p.exercise_name);
                            setTitle(p.label);
                            setTargetWeightKg(p.defaultKg);
                          }}
                          className={`px-3 py-2.5 rounded-xl border text-xs font-semibold text-left transition ${
                            active
                              ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                              : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="w-full py-2.5 px-3.5 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-300 font-medium inline-flex items-center justify-between"
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <Search className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="truncate">Selected: {title}</span>
                    </span>
                    <span className="text-emerald-400 font-semibold shrink-0 ml-2">Browse all</span>
                  </button>
                </div>
              )}

              <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3 space-y-1">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">Label</div>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Squat"
                  className="w-full bg-transparent text-base font-bold text-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3 space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">
                    Weight (kg)
                  </div>
                  <NumericInput
                    allowDecimal
                    min={0}
                    max={1000}
                    value={targetWeightKg}
                    onChange={setTargetWeightKg}
                    ariaLabel="Target weight in kg"
                    className="w-full bg-transparent text-2xl font-extrabold text-white tabular-nums focus:outline-none"
                  />
                  <div className="text-[10px] text-zinc-500">0 = bodyweight</div>
                </div>
                <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3 space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium">Reps</div>
                  <NumericInput
                    min={1}
                    max={500}
                    value={targetReps}
                    onChange={(v) => setTargetReps(Math.max(1, Math.round(v)))}
                    ariaLabel="Target reps"
                    className="w-full bg-transparent text-2xl font-extrabold text-white tabular-nums focus:outline-none"
                  />
                  <div className="text-[10px] text-zinc-500">
                    {targetReps === 1 ? '1RM / any rep' : `at ${targetReps}+ reps`}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {[
                  { label: '1RM', reps: 1 },
                  { label: '3 reps', reps: 3 },
                  { label: '5 reps', reps: 5 },
                  { label: '8 reps', reps: 8 },
                  { label: '10 reps', reps: 10 },
                  { label: '12 reps', reps: 12 },
                ].map((p) => (
                  <button
                    key={p.reps}
                    type="button"
                    onClick={() => setTargetReps(p.reps)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${
                      targetReps === p.reps
                        ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              {!editingGoal && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-zinc-400">Distance (synced with Garmin PRs)</div>
                  <div className="grid grid-cols-3 gap-2">
                    {RUN_PRESETS.map((r) => {
                      const active = prTypeId === r.typeId;
                      const pr = garminRunningPrs.find((p) => p.type_id === r.typeId);
                      return (
                        <button
                          key={r.typeId}
                          type="button"
                          onClick={() => selectRunPreset(r.typeId)}
                          className={`px-2.5 py-2.5 rounded-xl border text-center transition ${
                            active
                              ? 'bg-sky-500/15 border-sky-500/50 text-sky-200'
                              : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                          }`}
                        >
                          <div className="text-xs font-bold">{r.short}</div>
                          <div className="text-[10px] text-zinc-400 tabular-nums mt-0.5">
                            {pr?.best_time_sec ? `PR ${formatRaceTime(pr.best_time_sec)}` : 'No PR yet'}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {selectedGarminRunPr?.best_time_sec && (
                <div className="rounded-xl bg-sky-500/10 border border-sky-500/25 px-3.5 py-2.5 flex items-center justify-between text-xs">
                  <span className="text-sky-200">Current Garmin PR ({selectedRunPreset.short})</span>
                  <span className="font-bold text-sky-300 tabular-nums">
                    {formatRaceTime(selectedGarminRunPr.best_time_sec)}
                  </span>
                </div>
              )}

              <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-medium text-center">
                  Target Time ({selectedRunPreset.showHours || targetHours > 0 ? 'h : m : s' : 'm : s'})
                </div>
                <div className="flex items-center justify-center gap-1.5">
                  {(selectedRunPreset.showHours || targetHours > 0) && (
                    <>
                      <NumericInput
                        min={0}
                        max={23}
                        value={targetHours}
                        onChange={(v) => setTargetHours(Math.round(v))}
                        ariaLabel="Target hours"
                        className="w-12 bg-zinc-900 border border-zinc-800 rounded-xl py-2 text-center text-2xl font-extrabold text-white tabular-nums focus:outline-none focus:border-sky-500"
                      />
                      <span className="text-zinc-500 font-bold text-xl">:</span>
                    </>
                  )}
                  <NumericInput
                    min={0}
                    max={selectedRunPreset.showHours || targetHours > 0 ? 59 : 300}
                    value={targetMins}
                    onChange={(v) => setTargetMins(Math.round(v))}
                    ariaLabel="Target minutes"
                    className="w-16 bg-zinc-900 border border-zinc-800 rounded-xl py-2 text-center text-2xl font-extrabold text-white tabular-nums focus:outline-none focus:border-sky-500"
                  />
                  <span className="text-zinc-500 font-bold text-xl">:</span>
                  <NumericInput
                    min={0}
                    max={59}
                    value={targetSecs}
                    onChange={(v) => setTargetSecs(Math.min(59, Math.round(v)))}
                    ariaLabel="Target seconds"
                    className="w-16 bg-zinc-900 border border-zinc-800 rounded-xl py-2 text-center text-2xl font-extrabold text-white tabular-nums focus:outline-none focus:border-sky-500"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            {editingGoal && (
              <button
                type="button"
                disabled={deleting || saving}
                onClick={handleDelete}
                className="px-3.5 py-3 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 font-semibold text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                Delete
              </button>
            )}
            <button
              type="button"
              disabled={saving || deleting}
              onClick={handleSubmit}
              className="flex-1 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              {editingGoal ? 'Save Changes' : 'Add Goal'}
            </button>
          </div>
        </div>
      </div>

      <ExercisePickerModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={handleSelectExercise}
      />
    </>
  );
}
