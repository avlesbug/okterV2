import { useEffect, useState } from 'react';
import { Search, X, Plus } from 'lucide-react';
import { api, type ExerciseCatalogItem } from '../api/client';

interface Props {
  open: boolean;
  onClose: () => void;
  onSelect: (item: ExerciseCatalogItem) => void;
}

export function ExercisePickerModal({ open, onClose, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<ExerciseCatalogItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.searchExercises(query);
        if (!cancelled) setItems(res);
      } catch {
        if (!cancelled) setItems([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-zinc-800 max-h-[85vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800">
          <h3 className="font-semibold text-base text-white">Add Garmin Exercise</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 border-b border-zinc-800">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search bench press, squat, pull up, lateral raise..."
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-10 pr-4 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="overflow-y-auto flex-1 divide-y divide-zinc-800/70">
          {loading && <div className="p-6 text-center text-sm text-zinc-400">Searching Garmin catalog...</div>}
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
