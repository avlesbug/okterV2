import { Check, SlidersHorizontal, X } from 'lucide-react';
import type { SessionSet } from '../api/client';
import { NumericInput } from './NumericInput';

interface Props {
  open: boolean;
  sets: SessionSet[];
  stepSpeedOverrides: Record<number, number>;
  onUpdateInterval: (index: number, patch: Partial<SessionSet>, speedOverride?: number) => void;
  onClose: () => void;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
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
  if (/km\/h/i.test(summary)) {
    const nums = Array.from(summary.matchAll(/(\d+(?:\.\d+)?)/g))
      .map((m) => Number(m[1]))
      .filter((v) => v > 0);
    if (nums.length > 0) {
      return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(1));
    }
  }
  const paceMatches = Array.from(summary.matchAll(/(\d+):(\d{2})/g));
  if (paceMatches.length > 0) {
    const secs = paceMatches.map((m) => Number(m[1]) * 60 + Number(m[2])).filter((v) => v > 0);
    if (secs.length > 0) {
      return Number((3600 / (secs.reduce((a, b) => a + b, 0) / secs.length)).toFixed(1));
    }
  }
  return 0;
}

export function EditIntervalsModal({ open, sets, stepSpeedOverrides, onUpdateInterval, onClose }: Props) {
  if (!open) return null;

  const doneSets = sets.filter((s) => s.completed);
  const totalDistM = doneSets.reduce((acc, s) => acc + (s.target_distance_m ?? 0), 0);
  const totalDurSec = doneSets.reduce(
    (acc, s) => acc + (s.target_duration_sec ?? s.duration_sec ?? 0) + (s.rest_sec ?? 0),
    0,
  );
  const avgKmh = computeKmh(totalDistM, totalDurSec);

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 max-h-[88vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800 shrink-0">
          <div className="min-w-0">
            <h3 className="font-bold text-base text-white flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-emerald-400" /> Edit Intervals
            </h3>
            <p className="text-xs text-zinc-400 tabular-nums mt-0.5">
              {doneSets.length}/{sets.length} completed · {(totalDistM / 1000).toFixed(2)} km · {formatClock(totalDurSec)}
              {avgKmh > 0 ? ` · ${formatPaceFromKmh(avgKmh)}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800 shrink-0"
            aria-label="Close edit intervals"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Interval List */}
        <div className="overflow-y-auto p-4 space-y-2.5 flex-1">
          {sets.map((s, idx) => {
            const durSec = s.target_duration_sec ?? s.duration_sec ?? 0;
            const durMin = Math.floor(durSec / 60);
            const durRemSec = durSec % 60;
            const speedKmh =
              stepSpeedOverrides[idx] !== undefined
                ? stepSpeedOverrides[idx]
                : parseSpeedKmhFromSummary(s.target_summary) || computeKmh(s.target_distance_m, durSec);
            const distKm = Number(((s.target_distance_m ?? 0) / 1000).toFixed(2));
            const paceStr = speedKmh > 0 ? formatPaceFromKmh(speedKmh) : null;

            const badge =
              s.set_type === 'warmup'
                ? 'Warmup'
                : s.set_type === 'cooldown'
                  ? 'Cooldown'
                  : s.set_type === 'rest'
                    ? 'Rest'
                    : s.total_rounds > 1
                      ? `${s.round_index + 1}/${s.total_rounds}`
                      : null;

            const handleToggleDone = () => {
              const nextCompleted = !s.completed;
              let nextDistM = s.target_distance_m;
              if (nextCompleted && (!nextDistM || nextDistM <= 0) && speedKmh > 0 && durSec > 0) {
                nextDistM = Number(((speedKmh / 3.6) * durSec).toFixed(1));
              }
              onUpdateInterval(idx, {
                completed: nextCompleted,
                completed_at: nextCompleted ? new Date().toISOString() : null,
                target_distance_m: nextDistM,
              });
            };

            const handleTimeChange = (nextTotalSec: number) => {
              const safeSec = Math.max(0, nextTotalSec);
              const nextDistM =
                speedKmh > 0 && safeSec > 0 ? Number(((speedKmh / 3.6) * safeSec).toFixed(1)) : s.target_distance_m ?? 0;
              onUpdateInterval(idx, {
                duration_sec: Math.max(1, safeSec),
                target_duration_sec: safeSec,
                target_distance_m: nextDistM,
              });
            };

            const handleSpeedChange = (nextKmh: number) => {
              const safeKmh = Math.max(0, nextKmh);
              const nextDistM =
                safeKmh > 0 && durSec > 0 ? Number(((safeKmh / 3.6) * durSec).toFixed(1)) : s.target_distance_m ?? 0;
              onUpdateInterval(
                idx,
                {
                  target_distance_m: nextDistM,
                  target_summary: safeKmh > 0 ? `Tempo · ${formatPaceFromKmh(safeKmh)}` : s.target_summary,
                },
                safeKmh,
              );
            };

            const handleDistChange = (nextKm: number) => {
              const nextMeters = Number((Math.max(0, nextKm) * 1000).toFixed(1));
              const nextSpeed = computeKmh(nextMeters, durSec);
              onUpdateInterval(
                idx,
                {
                  target_distance_m: nextMeters,
                  target_summary: nextSpeed > 0 ? `Tempo · ${formatPaceFromKmh(nextSpeed)}` : s.target_summary,
                },
                nextSpeed > 0 ? nextSpeed : undefined,
              );
            };

            return (
              <div
                key={idx}
                className={`rounded-2xl border p-3 space-y-2.5 transition ${
                  s.completed ? 'bg-zinc-950 border-zinc-800' : 'bg-zinc-950/50 border-zinc-800/60 opacity-65'
                }`}
              >
                {/* Row Header */}
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={handleToggleDone}
                    className="flex items-center gap-2 min-w-0 text-left"
                  >
                    <span
                      className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition ${
                        s.completed
                          ? 'bg-emerald-500 text-zinc-950'
                          : 'bg-zinc-900 border border-zinc-700 text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </span>
                    <span className="text-xs font-mono text-zinc-500 shrink-0">{idx + 1}.</span>
                    <span className="text-sm font-semibold text-white truncate">{s.display_name}</span>
                    {badge && (
                      <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 shrink-0">
                        {badge}
                      </span>
                    )}
                  </button>

                  {s.rest_sec > 0 && (
                    <span className="text-[11px] text-zinc-400 tabular-nums shrink-0">
                      +{formatClock(s.rest_sec)} rec
                    </span>
                  )}
                </div>

                {/* Editable Time, Speed, Distance Grid */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-zinc-900/90 border border-zinc-800/90 px-2 py-1.5 text-center">
                    <div className="text-[9px] uppercase tracking-wider text-zinc-400 font-medium">Time (m:s)</div>
                    <div className="flex items-center justify-center gap-0.5 mt-0.5">
                      <NumericInput
                        min={0}
                        max={600}
                        value={durMin}
                        onChange={(m) => handleTimeChange(Math.round(m) * 60 + durRemSec)}
                        ariaLabel={`Interval ${idx + 1} minutes`}
                        className="w-8 bg-transparent text-right text-sm font-bold text-white tabular-nums focus:outline-none"
                      />
                      <span className="text-zinc-500 font-bold text-xs">:</span>
                      <NumericInput
                        min={0}
                        max={59}
                        value={durRemSec}
                        onChange={(sec) => handleTimeChange(durMin * 60 + Math.min(59, Math.round(sec)))}
                        ariaLabel={`Interval ${idx + 1} seconds`}
                        className="w-8 bg-transparent text-left text-sm font-bold text-white tabular-nums focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="rounded-xl bg-zinc-900/90 border border-zinc-800/90 px-2 py-1.5 text-center">
                    <div className="text-[9px] uppercase tracking-wider text-zinc-400 font-medium">Speed (km/h)</div>
                    <NumericInput
                      allowDecimal
                      min={0}
                      max={40}
                      value={speedKmh}
                      onChange={handleSpeedChange}
                      ariaLabel={`Interval ${idx + 1} speed in km/h`}
                      className="w-full bg-transparent text-center text-sm font-bold text-sky-300 tabular-nums focus:outline-none mt-0.5"
                    />
                    {paceStr && <div className="text-[9px] text-zinc-400 tabular-nums">{paceStr}</div>}
                  </div>

                  <div className="rounded-xl bg-zinc-900/90 border border-zinc-800/90 px-2 py-1.5 text-center">
                    <div className="text-[9px] uppercase tracking-wider text-zinc-400 font-medium">Dist (km)</div>
                    <NumericInput
                      allowDecimal
                      min={0}
                      max={200}
                      value={distKm}
                      onChange={handleDistChange}
                      ariaLabel={`Interval ${idx + 1} distance in km`}
                      className="w-full bg-transparent text-center text-sm font-bold text-white tabular-nums focus:outline-none mt-0.5"
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-zinc-800 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm"
          >
            Apply &amp; Back to Finish
          </button>
        </div>
      </div>
    </div>
  );
}
