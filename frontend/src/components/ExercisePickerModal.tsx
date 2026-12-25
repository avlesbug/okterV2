import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X, Plus } from 'lucide-react';
import type { ExerciseCatalogItem } from '../api/client';
import {
  filterExerciseCatalog,
  getCachedExerciseCatalog,
  loadExerciseCatalog,
} from '../utils/exerciseCatalog';

interface Props {
  open: boolean;
  onClose: () => void;
  onSelect: (item: ExerciseCatalogItem) => void;
}

interface ViewportMetrics {
  height: number;
  offsetTop: number;
}

export function ExercisePickerModal({ open, onClose, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<ExerciseCatalogItem[] | null>(() => getCachedExerciseCatalog());
  const [loading, setLoading] = useState(false);
  const [viewport, setViewport] = useState<ViewportMetrics | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }

    const cached = getCachedExerciseCatalog();
    if (cached) {
      setCatalog(cached);
    }

    let cancelled = false;
    if (!cached) {
      setLoading(true);
    }
    loadExerciseCatalog()
      .then((res) => {
        if (!cancelled) setCatalog(res);
      })
      .catch(() => {
        if (!cancelled && !cached) setCatalog([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const items = useMemo(
    () => (catalog ? filterExerciseCatalog(catalog, query, 50) : []),
    [catalog, query],
  );

  // Track iOS visualViewport so the sheet stays pinned to the visible area above the keyboard.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const vv = window.visualViewport;
    if (!vv) {
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    }

    const syncViewport = () => {
      setViewport({
        height: vv.height,
        offsetTop: vv.offsetTop,
      });
    };

    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    return () => {
      document.body.style.overflow = prevOverflow;
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      style={
        viewport
          ? {
              top: `${viewport.offsetTop}px`,
              height: `${viewport.height}px`,
            }
          : undefined
      }
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-x-0 top-0 h-[100dvh] z-50 flex items-stretch sm:items-center justify-center bg-black/75 backdrop-blur-sm pt-[max(env(safe-area-inset-top),0.75rem)] sm:p-4"
    >
      <div className="w-full max-w-lg h-full sm:h-[min(80vh,640px)] rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-b-0 sm:border-b border-zinc-800 flex flex-col overflow-hidden">
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-zinc-800">
          <h3 className="font-semibold text-base text-white">Add Garmin Exercise</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="shrink-0 p-3.5 border-b border-zinc-800">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              autoFocus
              enterKeyHint="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search bench press, squat, pull up, lateral raise..."
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-10 pr-10 py-3 text-base sm:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                className="p-1.5 rounded-full text-zinc-400 hover:text-white absolute right-2 top-1/2 -translate-y-1/2"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="overflow-y-auto overscroll-contain flex-1 min-h-0 divide-y divide-zinc-800/70 pb-[env(safe-area-inset-bottom)]">
          {loading && <div className="p-6 text-center text-sm text-zinc-400">Loading Garmin exercise catalog...</div>}
          {!loading && items.length === 0 && (
            <div className="p-6 text-center space-y-3">
              <p className="text-sm text-zinc-400">No matching Garmin exercise found.</p>
              {query.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    onSelect({
                      category: 'UNKNOWN',
                      exercise_name: '',
                      display_name: query.trim(),
                    });
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 text-zinc-950 font-medium text-sm"
                >
                  <Plus className="w-4 h-4" />
                  Add "{query.trim()}" as custom
                </button>
              )}
            </div>
          )}
          {!loading &&
            items.map((item) => (
              <button
                key={`${item.category}:${item.exercise_name}`}
                type="button"
                onClick={() => {
                  onSelect(item);
                  onClose();
                }}
                className="w-full px-5 py-3.5 text-left hover:bg-zinc-800/70 active:bg-zinc-800 flex items-center justify-between gap-3"
              >
                <div>
                  <div className="text-sm font-medium text-zinc-100">{item.display_name}</div>
                  <div className="text-xs text-zinc-500 uppercase tracking-wide mt-0.5">
                    {item.category.replace(/_/g, ' ')}
                  </div>
                </div>
                <Plus className="w-4 h-4 text-emerald-400 shrink-0" />
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
