import { lazy, Suspense, useEffect, useState } from 'react';
import { CalendarDays, Dumbbell, Home, Loader2, Settings, TrendingUp } from 'lucide-react';
import { api, type User } from './api/client';
import { HomePage, clearHomeDashboardCache } from './pages/HomePage';
import { prefetchExerciseCatalog } from './utils/exerciseCatalog';

// Code-split secondary tabs & runner so initial PWA launch parses minimal JS
const AuthPage = lazy(() => import('./pages/AuthPage').then((m) => ({ default: m.AuthPage })));
const CalendarPage = lazy(() => import('./pages/CalendarPage').then((m) => ({ default: m.CalendarPage })));
const ProgressPage = lazy(() => import('./pages/ProgressPage').then((m) => ({ default: m.ProgressPage })));
const RunnerPage = lazy(() => import('./pages/RunnerPage').then((m) => ({ default: m.RunnerPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const WorkoutsPage = lazy(() => import('./pages/WorkoutsPage').then((m) => ({ default: m.WorkoutsPage })));

type Tab = 'home' | 'workouts' | 'progress' | 'calendar' | 'settings';

const USER_CACHE_KEY = 'okter_user_v1';

function readCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

function writeCachedUser(u: User | null) {
  try {
    if (u) localStorage.setItem(USER_CACHE_KEY, JSON.stringify(u));
    else localStorage.removeItem(USER_CACHE_KEY);
  } catch {
    // Ignore storage quota errors
  }
}

function TabFallback() {
  return (
    <div className="min-h-[60dvh] flex items-center justify-center text-zinc-400 gap-2 text-sm">
      <Loader2 className="w-5 h-5 animate-spin text-emerald-400" /> Loading...
    </div>
  );
}

export function App() {
  const initialCachedUser = readCachedUser();
  const [booting, setBooting] = useState(!initialCachedUser);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [user, setUser] = useState<User | null>(initialCachedUser);
  const [tab, setTab] = useState<Tab>('home');
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);

  const initialInviteCode = new URLSearchParams(window.location.search).get('invite') ?? '';

  useEffect(() => {
    api
      .authStatus()
      .then((st) => {
        setNeedsBootstrap(st.needs_bootstrap);
        setUser(st.user);
        writeCachedUser(st.user);
        if (!st.user) {
          clearHomeDashboardCache();
        }
      })
      .catch(() => {
        // Offline launch: keep cached user shell visible so offline drafts/cache still work
      })
      .finally(() => setBooting(false));
  }, []);

  // Pre-warm the Garmin exercise catalog in the background so search is 0ms on first open
  useEffect(() => {
    if (!user) return;
    const timer = setTimeout(() => {
      prefetchExerciseCatalog();
    }, 1500);
    return () => clearTimeout(timer);
  }, [user]);

  async function handleStartSession(opts: {
    garmin_workout_id?: number;
    template_id?: number;
    name?: string;
    scheduled_date?: string;
  }) {
    const sess = await api.startSession(opts);
    setActiveSessionId(sess.id);
  }

  if (booting) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-zinc-950 text-zinc-400 gap-2 text-sm">
        <Loader2 className="w-5 h-5 animate-spin text-emerald-400" /> Loading Økter...
      </div>
    );
  }

  if (!user) {
    return (
      <Suspense fallback={<TabFallback />}>
        <AuthPage
          needsBootstrap={needsBootstrap}
          initialInviteCode={initialInviteCode}
          onAuthenticated={(u) => {
            setUser(u);
            writeCachedUser(u);
            setNeedsBootstrap(false);
            if (initialInviteCode) {
              window.history.replaceState({}, '', '/');
            }
          }}
        />
      </Suspense>
    );
  }

  if (activeSessionId !== null) {
    return (
      <Suspense fallback={<TabFallback />}>
        <RunnerPage
          sessionId={activeSessionId}
          onBack={() => setActiveSessionId(null)}
          onFinished={() => {
            setActiveSessionId(null);
            setTab('calendar');
          }}
          onDiscarded={() => {
            setActiveSessionId(null);
            setTab('home');
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="min-h-dvh bg-zinc-950 text-zinc-100">
      <main className="max-w-lg mx-auto px-4 pt-5">
        {tab === 'home' && (
          <HomePage
            onStartSession={handleStartSession}
            onResumeSession={(id) => setActiveSessionId(id)}
            onGoToWorkouts={() => setTab('workouts')}
            onGoToSettings={() => setTab('settings')}
          />
        )}
        {tab !== 'home' && (
          <Suspense fallback={<TabFallback />}>
            {tab === 'workouts' && (
              <WorkoutsPage
                onStartSession={handleStartSession}
                onGoToCalendar={() => setTab('calendar')}
              />
            )}
            {tab === 'progress' && <ProgressPage />}
            {tab === 'calendar' && <CalendarPage onStartSession={handleStartSession} />}
            {tab === 'settings' && (
              <SettingsPage
                user={user}
                onLoggedOut={() => {
                  clearHomeDashboardCache();
                  writeCachedUser(null);
                  setUser(null);
                  setTab('home');
                }}
              />
            )}
          </Suspense>
        )}
      </main>

      {/* Floating iOS-style Liquid Glass Bottom Tab Bar */}
      {(() => {
        const tabs = [
          ['home', 'Home', Home],
          ['workouts', 'Workouts', Dumbbell],
          ['progress', 'Progress', TrendingUp],
          ['calendar', 'Calendar', CalendarDays],
          ['settings', 'Settings', Settings],
        ] as const;
        const activeIdx = Math.max(
          0,
          tabs.findIndex(([k]) => k === tab),
        );

        return (
          <div
            className="pointer-events-none fixed inset-x-0 z-30 flex justify-center px-3.5"
            style={{ bottom: 'max(10px, calc(env(safe-area-inset-bottom) - 14px))' }}
          >
            <nav
              aria-label="Primary navigation"
              className="pointer-events-auto relative w-full max-w-md rounded-full bg-zinc-800/65 backdrop-blur-2xl backdrop-saturate-150 border border-white/15 p-1 shadow-[0_10px_32px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.18)]"
            >
              {/* Sliding active pill indicator */}
              <div
                aria-hidden="true"
                className="absolute top-1 bottom-1 left-1 rounded-full bg-zinc-950/65 border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]"
                style={{
                  width: 'calc((100% - 8px) / 5)',
                  transform: `translate3d(${activeIdx * 100}%, 0, 0)`,
                }}
              />

              <div className="relative grid grid-cols-5">
                {tabs.map(([key, label, Icon]) => {
                  const active = tab === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTab(key)}
                      className={`relative z-10 flex flex-col items-center justify-center gap-0.5 py-2 rounded-full transition-colors duration-200 active:scale-95 ${
                        active ? 'text-emerald-400' : 'text-zinc-100/90 hover:text-white'
                      }`}
                    >
                      <Icon className="w-[20px] h-[20px]" strokeWidth={active ? 2.25 : 1.9} />
                      <span className="text-[10px] font-semibold leading-tight tracking-tight">{label}</span>
                    </button>
                  );
                })}
              </div>
            </nav>
          </div>
        );
      })()}
    </div>
  );
}
export default App;
