import { api, type ExerciseCatalogItem } from '../api/client';

const CATALOG_CACHE_KEY = 'okter_exercise_catalog_v1';
const CATALOG_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

interface CachedPayload {
  savedAt: number;
  items: ExerciseCatalogItem[];
}

interface IndexedExercise {
  item: ExerciseCatalogItem;
  displayLower: string;
  haystack: string;
}

let memoryCatalog: ExerciseCatalogItem[] | null = null;
let memoryIndexed: IndexedExercise[] | null = null;
let inflight: Promise<ExerciseCatalogItem[]> | null = null;

function buildIndex(items: ExerciseCatalogItem[]): IndexedExercise[] {
  return items.map((item) => {
    const displayLower = item.display_name.toLowerCase();
    const catClean = item.category.replace(/_/g, ' ').toLowerCase();
    return {
      item,
      displayLower,
      haystack: `${displayLower} ${catClean} ${item.exercise_name.toLowerCase()}`,
    };
  });
}

function readStoredCatalog(): CachedPayload | null {
  try {
    const raw = localStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedPayload;
    if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredCatalog(items: ExerciseCatalogItem[]) {
  try {
    const payload: CachedPayload = { savedAt: Date.now(), items };
    localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedExerciseCatalog(): ExerciseCatalogItem[] | null {
  if (memoryCatalog) return memoryCatalog;
  const stored = readStoredCatalog();
  if (stored) {
    memoryCatalog = stored.items;
    memoryIndexed = buildIndex(stored.items);
    return memoryCatalog;
  }
  return null;
}

export async function loadExerciseCatalog(forceRefresh = false): Promise<ExerciseCatalogItem[]> {
  if (!forceRefresh) {
    const stored = readStoredCatalog();
    if (memoryCatalog && stored && Date.now() - stored.savedAt < CATALOG_TTL_MS) {
      return memoryCatalog;
    }
    if (!memoryCatalog && stored) {
      memoryCatalog = stored.items;
      memoryIndexed = buildIndex(stored.items);
      if (Date.now() - stored.savedAt < CATALOG_TTL_MS) {
        return memoryCatalog;
      }
    }
  }

  if (!inflight) {
    inflight = api
      .exerciseCatalog()
      .then((items) => {
        memoryCatalog = items;
        memoryIndexed = buildIndex(items);
        writeStoredCatalog(items);
        return items;
      })
      .finally(() => {
        inflight = null;
      });
  }

  return inflight;
}

export function prefetchExerciseCatalog(): void {
  const stored = readStoredCatalog();
  if (stored && Date.now() - stored.savedAt < CATALOG_TTL_MS) {
    if (!memoryCatalog) {
      memoryCatalog = stored.items;
      memoryIndexed = buildIndex(stored.items);
    }
    return;
  }
  loadExerciseCatalog().catch(() => {
    // Silent background prefetch
  });
}

export function filterExerciseCatalog(
  catalog: ExerciseCatalogItem[],
  query: string,
  limit = 50,
): ExerciseCatalogItem[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return catalog.slice(0, limit);

  const indexed =
    memoryCatalog === catalog && memoryIndexed ? memoryIndexed : buildIndex(catalog);
  const tokens = trimmed.split(/\s+/).filter(Boolean);

  const prefixMatches: ExerciseCatalogItem[] = [];
  const phraseMatches: ExerciseCatalogItem[] = [];
  const tokenMatches: ExerciseCatalogItem[] = [];

  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i];
    if (entry.displayLower.startsWith(trimmed)) {
      prefixMatches.push(entry.item);
    } else if (entry.haystack.includes(trimmed)) {
      phraseMatches.push(entry.item);
    } else if (tokens.length > 1 && tokens.every((t) => entry.haystack.includes(t))) {
      tokenMatches.push(entry.item);
    }
  }

  return [...prefixMatches, ...phraseMatches, ...tokenMatches].slice(0, limit);
}
