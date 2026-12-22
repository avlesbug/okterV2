import { useEffect, useState } from 'react';
import type { ExerciseChartData, ExerciseChartPoint } from '../api/client';

type MetricKey = 'max_weight_kg' | 'reps_at_max_weight' | 'estimated_1rm_kg';

interface Props {
  data: ExerciseChartData;
}

const WEIGHTED_METRICS: { key: MetricKey; label: string; unit: string; color: string }[] = [
  { key: 'max_weight_kg', label: 'Weight', unit: 'kg', color: '#10b981' },
  { key: 'estimated_1rm_kg', label: 'Est. 1RM', unit: 'kg', color: '#ff603f' },
];

const BODYWEIGHT_METRIC = {
  key: 'reps_at_max_weight' as MetricKey,
  label: 'Reps',
  unit: 'reps',
  color: '#f8a664',
};

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 10);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function getValue(point: ExerciseChartPoint, key: MetricKey, isBodyweight: boolean): number {
  if (key === 'reps_at_max_weight' && isBodyweight) {
    return point.max_reps;
  }
  return point[key];
}

export function ExerciseChart({ data }: Props) {
  const defaultMetric: MetricKey = data.is_bodyweight ? 'reps_at_max_weight' : 'max_weight_kg';
  const [metric, setMetric] = useState<MetricKey>(defaultMetric);
  const [selectedIdx, setSelectedIdx] = useState<number>(Math.max(0, data.points.length - 1));

  useEffect(() => {
    setMetric(data.is_bodyweight ? 'reps_at_max_weight' : 'max_weight_kg');
    setSelectedIdx(Math.max(0, data.points.length - 1));
  }, [data.garmin_category, data.garmin_exercise_name, data.is_bodyweight, data.points.length]);

  const availableMetrics = data.is_bodyweight ? [BODYWEIGHT_METRIC] : WEIGHTED_METRICS;

  const activeMeta = availableMetrics.find((m) => m.key === metric) ?? availableMetrics[0];
  const points = data.points;

  if (points.length === 0) {
    return (
      <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-6 text-center text-xs text-zinc-400">
        No completed sets logged for this exercise yet.
      </div>
    );
  }

  const values = points.map((p) => getValue(p, metric, data.is_bodyweight));
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const spread = rawMax - rawMin;
  const pad = spread > 0 ? spread * 0.18 : Math.max(2, rawMax * 0.15 || 5);
  const minY = Math.max(0, rawMin - pad);
  const maxY = rawMax + pad;
  const yRange = Math.max(1, maxY - minY);

  const W = 360;
  const H = 190;
  const padL = 38;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const coords = points.map((p, i) => {
    const x =
      points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
    const v = getValue(p, metric, data.is_bodyweight);
    const y = padT + plotH - ((v - minY) / yRange) * plotH;
    return { x, y, v, point: p };
  });

  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

  const gridTicks = [0, 0.5, 1].map((t) => {
    const val = minY + yRange * (1 - t);
    const y = padT + plotH * t;
    return { val: Math.round(val * 10) / 10, y };
  });

  const safeIdx = Math.min(selectedIdx, points.length - 1);
  const selected = coords[safeIdx];

  return (
    <div className="space-y-3">
      {/* Metric Switcher (only shown when multiple metrics apply) */}
      {availableMetrics.length > 1 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {availableMetrics.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => setMetric(m.key)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                metric === m.key
                  ? 'bg-zinc-800 border-zinc-600 text-white'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}

      {/* Responsive SVG Chart */}
      <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-48 overflow-visible select-none">
          <defs>
            <linearGradient id={`grad-${metric}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={activeMeta.color} stopOpacity="0.32" />
              <stop offset="100%" stopColor={activeMeta.color} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Horizontal Gridlines */}
          {gridTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={padL}
                x2={W - padR}
                y1={tick.y}
                y2={tick.y}
                stroke="#2f2f33"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={padL - 6}
                y={tick.y + 3.5}
                textAnchor="end"
                fill="#7c7c85"
                fontSize="10"
                className="tabular-nums"
              >
                {tick.val}
              </text>
            </g>
          ))}

          {/* Area Fill */}
          {areaPath && <path d={areaPath} fill={`url(#grad-${metric})`} />}

          {/* Line */}
          {coords.length > 1 && (
            <path
              d={linePath}
              fill="none"
              stroke={activeMeta.color}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Vertical Highlight for Selected Point */}
          {selected && (
            <line
              x1={selected.x}
              x2={selected.x}
              y1={padT}
              y2={padT + plotH}
              stroke={activeMeta.color}
              strokeOpacity="0.3"
              strokeDasharray="2 2"
              strokeWidth="1"
            />
          )}

          {/* Interactive Data Points */}
          {coords.map((c, idx) => {
            const isSelected = idx === safeIdx;
            return (
              <g
                key={c.point.session_id}
                className="cursor-pointer"
                onClick={() => setSelectedIdx(idx)}
              >
                {/* Invisible larger touch target */}
                <circle cx={c.x} cy={c.y} r="14" fill="transparent" />
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isSelected ? 5.5 : 3.5}
                  fill={isSelected ? activeMeta.color : '#212124'}
                  stroke={activeMeta.color}
                  strokeWidth="2"
                />
              </g>
            );
          })}

          {/* X-axis first, middle, last dates */}
          {coords.length > 0 && (
            <>
              <text x={coords[0].x} y={H - 6} textAnchor="start" fill="#7c7c85" fontSize="10">
                {shortDate(coords[0].point.date)}
              </text>
              {coords.length > 2 && (
                <text
                  x={coords[Math.floor(coords.length / 2)].x}
                  y={H - 6}
                  textAnchor="middle"
                  fill="#7c7c85"
                  fontSize="10"
                >
                  {shortDate(coords[Math.floor(coords.length / 2)].point.date)}
                </text>
              )}
              {coords.length > 1 && (
                <text x={coords[coords.length - 1].x} y={H - 6} textAnchor="end" fill="#7c7c85" fontSize="10">
                  {shortDate(coords[coords.length - 1].point.date)}
                </text>
              )}
            </>
          )}
        </svg>

        {/* Selected Session Detail Strip */}
        {selected && (
          <div className="mt-2 pt-3 border-t border-zinc-800/80 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">
                {shortDate(selected.point.date)} · {selected.point.session_name}
              </span>
              <span className="font-bold tabular-nums" style={{ color: activeMeta.color }}>
                {selected.v} {activeMeta.unit}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {selected.point.sets.map((s, i) => (
                <span
                  key={i}
                  className="text-[11px] tabular-nums px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300"
                >
                  {s.weight_kg > 0 ? `${s.weight_kg} kg × ${s.reps}` : `${s.reps} reps`}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
