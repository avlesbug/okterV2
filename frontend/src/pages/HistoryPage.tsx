import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  History as HistoryIcon,
  Loader2,
  Play,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import { api, type WorkoutSession } from '../api/client';

interface Props {
  onOpenSession: (sessionId: number) => void;
}

export function HistoryPage({ onOpenSession }: Props) {
  const [sessions, setSessions] = useState<WorkoutSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [retryingId, setRetryingId] = useState<number | null>(null);

  async function load() {
    setLoading(true);
    try {
      const list = await api.listSessions();
      setSessions(list);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function retrySync(id: number) {
    setRetryingId(id);
    try {
      const updated = await api.retrySyncSession(id);
      setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <div className="space-y-4 pb-28">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight text-white">History</h1>
        <button
          type="button"
          onClick={load}
          className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300"
          aria-label="Refresh history"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-zinc-400 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading sessions...
        </div>
      ) : sessions.length === 0 ? (
        <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-8 text-center space-y-2">
          <HistoryIcon className="w-8 h-8 text-zinc-600 mx-auto" />
          <p className="text-sm text-zinc-400">Workouts you log in Økter will appear here.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {sessions.map((s) => (
            <div key={s.id} className="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-base text-white">{s.name}</div>
                  <div className="text-xs text-zinc-400 mt-0.5 flex items-center gap-2">
                    <span>{new Date(s.started_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" /> {Math.max(1, Math.round(s.duration_sec / 60))} min
                    </span>
                  </div>
                </div>

                {s.status === 'in_progress' ? (
                  <button
                    type="button"
                    onClick={() => onOpenSession(s.id)}
                    className="px-3 py-1.5 rounded-xl bg-emerald-500 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1"
                  >
                    <Play className="w-3 h-3 fill-current" /> Resume
                  </button>
                ) : s.garmin_sync_status === 'synced' && s.garmin_activity_id ? (
                  <a
                    href={`https://connect.garmin.com/modern/activity/${s.garmin_activity_id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium inline-flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3 h-3" /> Garmin <ExternalLink className="w-3 h-3" />
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={retryingId === s.id}
                    onClick={() => retrySync(s.id)}
                    className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-medium inline-flex items-center gap-1"
                  >
                    {retryingId === s.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <AlertCircle className="w-3 h-3" />
                    )}
                    Sync to Garmin
                  </button>
                )}
              </div>

              <div className="flex items-center gap-4 text-xs text-zinc-300 tabular-nums">
                <span>
                  <strong className="text-white">{s.completed_set_count}</strong> sets
                </span>
                <span>
                  <strong className="text-white">{s.total_reps}</strong> reps
                </span>
                <span>
                  <strong className="text-white">{s.total_volume_kg}</strong> kg vol
                </span>
              </div>

              {s.garmin_sync_error && s.garmin_sync_status === 'failed' && (
                <div className="text-[11px] text-red-300 bg-red-500/10 rounded-lg px-2.5 py-1.5">
                  {s.garmin_sync_error}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
