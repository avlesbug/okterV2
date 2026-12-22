import { useEffect, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Download,
  Loader2,
  Search,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import {
  api,
  type ExerciseChartData,
  type ProgressedExercise,
} from '../api/client';
import { ExerciseChart } from '../components/ExerciseChart';

function formatDelta(val: number, unit: string): string {
  const sign = val > 0 ? '+' : '';
  return `${sign}${val} ${unit}`;
}

export function ProgressPage() {
  const [exercises, setExercises] = useState<ProgressedExercise[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [chart, setChart] = useState<ExerciseChartData | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [chartLoading, setChartLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadExercises(keepSelection = true) {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listProgressedExercises();
      setExercises(list);
      if (list.length > 0) {
        const firstKey = `${list[0].garmin_category}::${list[0].garmin_exercise_name}`;
        if (!keepSelection || !selectedKey) {
          setSelectedKey(firstKey);
        }
      } else {
        setSelectedKey(null);
        setChart(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load exercises');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadExercises(false);
  }, []);

  useEffect(() => {
    if (!selectedKey) return;
    const [cat, exName] = selectedKey.split('::');
    let cancelled = false;
    setChartLoading(true);
    api
      .exerciseChart(cat, exName ?? '')
      .then((res) => {
        if (!cancelled) setChart(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load chart');
      })
      .finally(() => {
        if (!cancelled) setChartLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKey]);

  async function handleImportGarmin() {
    setImporting(true);
    setNotice(null);
    setError(null);
    try {
      const res = await api.importGarminHistory(40);
      setNotice(
        res.imported_sessions > 0
          ? `Imported ${res.imported_sessions} strength workout(s) from Garmin Connect.`
          : 'All recent Garmin strength workouts are already synced.',
      );
      await loadExercises(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import Garmin history');
    } finally {
      setImporting(false);
    }
  }

  const filtered = exercises.filter((ex) =>
    search.trim() ? ex.display_name.toLowerCase().includes(search.toLowerCase()) : true,
  );

  return (
    <div className="space-y-4 pb-28">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Progress</h1>
          <p className="text-xs text-zinc-400 mt-0.5">Weight & rep progression per exercise</p>
        </div>
        <button
          type="button"
          disabled={importing}
          onClick={handleImportGarmin}
          className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-emerald-500/40 text-xs font-semibold text-emerald-300 inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
          {importing ? 'Syncing...' : 'Sync Garmin'}
        </button>
      </div>

      {notice && (
        <div className="rounded-2xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-300">
          {notice}
        </div>
      )}

      {error && (
        <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">{error}</div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-zinc-400 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading progression...
        </div>
      ) : exercises.length === 0 ? (
        <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-7 text-center space-y-4">
          <TrendingUp className="w-9 h-9 text-emerald-400 mx-auto" />
          <div className="space-y-1">
            <div className="text-base font-semibold text-white">No exercise history yet</div>
            <p className="text-xs text-zinc-400">
              Import your past Garmin Connect strength workouts or finish a workout in Økter to see progression charts.
            </p>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={handleImportGarmin}
            className="px-4 py-3 rounded-xl bg-emerald-500 text-zinc-950 font-bold text-xs inline-flex items-center gap-1.5"
          >
            {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Import Garmin Strength History
          </button>
        </div>
      ) : (
        <>
          {/* Selected Exercise Chart Card */}
          <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-4 space-y-4">
            {chartLoading && !chart ? (
              <div className="py-12 text-center text-xs text-zinc-400 flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading chart...
              </div>
            ) : chart ? (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-zinc-500 font-semibold">
                      {chart.garmin_category.replace(/_/g, ' ')}
                    </div>
                    <h2 className="text-lg font-bold text-white">{chart.display_name}</h2>
                  </div>
                  <span className="text-xs text-zinc-400 tabular-nums shrink-0">
                    {chart.summary.sessions_count} session{chart.summary.sessions_count === 1 ? '' : 's'}
                  </span>
                </div>

                {/* KPI Summary Row */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Latest</div>
                    <div className="text-base font-bold text-white tabular-nums mt-0.5">
                      {chart.is_bodyweight
                        ? `${chart.summary.latest_reps} reps`
                        : `${chart.summary.latest_weight_kg} kg`}
                    </div>
                    {!chart.is_bodyweight && (
                      <div className="text-[11px] text-zinc-400 tabular-nums">× {chart.summary.latest_reps} reps</div>
                    )}
                  </div>

                  <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Progress</div>
                    {(() => {
                      const delta = chart.is_bodyweight
                        ? chart.summary.reps_delta
                        : chart.summary.weight_delta_kg;
                      const unit = chart.is_bodyweight ? 'reps' : 'kg';
                      const positive = delta > 0;
                      const negative = delta < 0;
                      return (
                        <>
                          <div
                            className={`text-base font-bold tabular-nums mt-0.5 inline-flex items-center gap-0.5 ${
                              positive ? 'text-emerald-400' : negative ? 'text-red-400' : 'text-zinc-300'
                            }`}
                          >
                            {positive && <ArrowUpRight className="w-4 h-4" />}
                            {negative && <ArrowDownRight className="w-4 h-4" />}
                            {formatDelta(delta, unit)}
                          </div>
                          {!chart.is_bodyweight && chart.summary.e1rm_delta_kg !== 0 && (
                            <div className="text-[11px] text-zinc-400 tabular-nums">
                              1RM {formatDelta(chart.summary.e1rm_delta_kg, 'kg')}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1">
                      <Trophy className="w-3 h-3 text-amber-400" /> Best
                    </div>
                    <div className="text-base font-bold text-white tabular-nums mt-0.5">
                      {chart.is_bodyweight
                        ? `${chart.summary.best_reps} reps`
                        : `${chart.summary.best_weight_kg} kg`}
                    </div>
                    {!chart.is_bodyweight && chart.summary.best_e1rm_kg > 0 && (
                      <div className="text-[11px] text-zinc-400 tabular-nums">
                        1RM ~{chart.summary.best_e1rm_kg} kg
                      </div>
                    )}
                  </div>
                </div>

                {/* Interactive SVG Progression Chart */}
                <ExerciseChart data={chart} />
              </>
            ) : null}
          </div>

          {/* Exercise Picker List */}
          <div className="space-y-2.5">
            <div className="relative">
              <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Choose an exercise..."
                className="w-full rounded-xl bg-zinc-900 border border-zinc-800 pl-10 pr-4 py-2.5 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="space-y-2">
              {filtered.map((ex) => {
                const key = `${ex.garmin_category}::${ex.garmin_exercise_name}`;
                const active = key === selectedKey;
                const delta = ex.is_bodyweight ? ex.reps_delta : ex.weight_delta_kg;
                const unit = ex.is_bodyweight ? 'reps' : 'kg';
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSelectedKey(key)}
                    className={`w-full rounded-2xl p-3.5 border text-left flex items-center justify-between gap-3 transition ${
                      active
                        ? 'bg-emerald-500/10 border-emerald-500/40'
                        : 'bg-zinc-900 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-white truncate">{ex.display_name}</div>
                      <div className="text-xs text-zinc-400 tabular-nums mt-0.5">
                        {ex.is_bodyweight
                          ? `Latest ${ex.latest_reps} reps · PR ${ex.best_reps}`
                          : `Latest ${ex.latest_max_weight_kg} kg × ${ex.latest_reps} · PR ${ex.best_weight_kg} kg`}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-bold tabular-nums px-2.5 py-1 rounded-full shrink-0 ${
                        delta > 0
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : delta < 0
                            ? 'bg-red-500/15 text-red-300'
                            : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {formatDelta(delta, unit)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
