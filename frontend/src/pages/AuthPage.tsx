import { useState, type FormEvent } from 'react';
import { Dumbbell, KeyRound, Loader2 } from 'lucide-react';
import { api, type User } from '../api/client';

interface Props {
  needsBootstrap: boolean;
  initialInviteCode?: string;
  onAuthenticated: (user: User) => void;
}

export function AuthPage({ needsBootstrap, initialInviteCode = '', onAuthenticated }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>(
    needsBootstrap || initialInviteCode ? 'register' : 'login',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [inviteCode, setInviteCode] = useState(initialInviteCode);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const user =
        mode === 'register'
          ? await api.register({
              email,
              password,
              display_name: displayName || email.split('@')[0],
              invite_code: needsBootstrap ? undefined : inviteCode,
            })
          : await api.login({ email, password });
      onAuthenticated(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-dvh flex items-center justify-center px-5 py-10 bg-zinc-950">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center space-y-2">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Dumbbell className="w-7 h-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Økter</h1>
          <p className="text-sm text-zinc-400">
            {needsBootstrap
              ? 'Create the first admin account to get started'
              : mode === 'login'
                ? 'Sign in to your strength & Garmin tracker'
                : 'Join Økter with an invite code'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="bg-zinc-900 border border-zinc-800 rounded-3xl p-5 space-y-4">
          {!needsBootstrap && (
            <div className="grid grid-cols-2 p-1 rounded-xl bg-zinc-950 border border-zinc-800 text-sm">
              <button
                type="button"
                onClick={() => setMode('login')}
                className={`py-2 rounded-lg font-medium transition ${
                  mode === 'login' ? 'bg-zinc-800 text-white' : 'text-zinc-400'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => setMode('register')}
                className={`py-2 rounded-lg font-medium transition ${
                  mode === 'register' ? 'bg-zinc-800 text-white' : 'text-zinc-400'
                }`}
              >
                Use Invite
              </button>
            </div>
          )}

          {mode === 'register' && (
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">Name</label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Kristian"
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">Email</label>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">Password</label>
            <input
              type="password"
              required
              minLength={8}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min. 8 characters"
              className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

          {mode === 'register' && !needsBootstrap && (
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-emerald-400" /> Invite Code
              </label>
              <input
                type="text"
                required
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="Paste invite code"
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.99] text-zinc-950 font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-60"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            {needsBootstrap ? 'Create Admin Account' : mode === 'login' ? 'Sign In' : 'Create Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
