import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Copy,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  Plus,
  SlidersHorizontal,
  Trash2,
  Unlink,
} from 'lucide-react';
import {
  api,
  type ExerciseCatalogItem,
  type GarminStatus,
  type Invite,
  type ProgressionRule,
  type User,
  type WeightTier,
} from '../api/client';
import { ExercisePickerModal } from '../components/ExercisePickerModal';
import { NumericInput } from '../components/NumericInput';
import { DEFAULT_WEIGHT_TIERS } from '../utils/progression';

interface Props {
  user: User;
  onLoggedOut: () => void;
}

export function SettingsPage({ user, onLoggedOut }: Props) {
  const [garmin, setGarmin] = useState<GarminStatus>({ status: 'disconnected' });
  const [gEmail, setGEmail] = useState('');
  const [gPassword, setGPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [gBusy, setGBusy] = useState(false);
  const [gMsg, setGMsg] = useState<string | null>(null);

  // Progression weight brackets + per-exercise overrides
  const [finiteTiers, setFiniteTiers] = useState<{ max_weight_kg: number; increment_kg: number }[]>(
    DEFAULT_WEIGHT_TIERS.filter((t): t is { max_weight_kg: number; increment_kg: number } => t.max_weight_kg !== null),
  );
  const [catchAllStep, setCatchAllStep] = useState(5);
  const [bwRepInc, setBwRepInc] = useState(1);
  const [overrides, setOverrides] = useState<ProgressionRule[]>([]);
  const [overridePickerOpen, setOverridePickerOpen] = useState(false);
  const [progSaved, setProgSaved] = useState(false);

  // Invites (admin only)
  const [invites, setInvites] = useState<Invite[]>([]);
  const [inviteNote, setInviteNote] = useState('');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  function hydrateRules(rules: ProgressionRule[]) {
    const def = rules.find((r) => r.garmin_category === '' && r.garmin_exercise_name === '');
    if (def) {
      setBwRepInc(def.rep_increment_bodyweight);
      const tiers = def.weight_tiers && def.weight_tiers.length > 0 ? def.weight_tiers : DEFAULT_WEIGHT_TIERS;
      const fin = tiers
        .filter((t): t is { max_weight_kg: number; increment_kg: number } => t.max_weight_kg !== null)
        .sort((a, b) => a.max_weight_kg - b.max_weight_kg);
      const tail = tiers.find((t) => t.max_weight_kg === null);
      setFiniteTiers(fin);
      setCatchAllStep(tail?.increment_kg ?? def.increment_kg ?? 2.5);
    }
    setOverrides(rules.filter((r) => r.garmin_category !== '' || r.garmin_exercise_name !== ''));
  }

  useEffect(() => {
    api.garminStatus().then(setGarmin).catch(() => {});
    api.getProgressionRules().then(hydrateRules).catch(() => {});
    if (user.is_admin) {
      api.listInvites().then(setInvites).catch(() => {});
    }
  }, [user.is_admin]);

  async function handleGarminConnect(e: FormEvent) {
    e.preventDefault();
    setGBusy(true);
    setGMsg(null);
    try {
      const res = await api.garminConnect(gEmail, gPassword);
      setGarmin(res);
      setGPassword('');
      if (res.status === 'connected') {
        setGMsg('Garmin Connect linked successfully.');
      }
    } catch (err) {
      setGMsg(err instanceof Error ? err.message : 'Garmin login failed');
    } finally {
      setGBusy(false);
    }
  }

  async function handleGarminMfa(e: FormEvent) {
    e.preventDefault();
    setGBusy(true);
    setGMsg(null);
    try {
      const res = await api.garminMfa(mfaCode);
      setGarmin(res);
      setMfaCode('');
      setGMsg('Garmin Connect verified and linked.');
    } catch (err) {
      setGMsg(err instanceof Error ? err.message : 'MFA verification failed');
    } finally {
      setGBusy(false);
    }
  }

  async function handleDisconnect() {
    await api.garminDisconnect();
    setGarmin({ status: 'disconnected' });
  }

  async function saveProgression(e: FormEvent) {
    e.preventDefault();
    const sorted = [...finiteTiers]
      .filter((t) => t.max_weight_kg > 0)
      .sort((a, b) => a.max_weight_kg - b.max_weight_kg);
    const weightTiers: WeightTier[] = [
      ...sorted,
      { max_weight_kg: null, increment_kg: Math.max(0.25, catchAllStep) },
    ];
    const saved = await api.saveProgressionRule({
      garmin_category: '',
      garmin_exercise_name: '',
      increment_kg: catchAllStep,
      weight_tiers: weightTiers,
      rep_increment_bodyweight: bwRepInc,
    });
    if (saved.weight_tiers) {
      const fin = saved.weight_tiers.filter(
        (t): t is { max_weight_kg: number; increment_kg: number } => t.max_weight_kg !== null,
      );
      const tail = saved.weight_tiers.find((t) => t.max_weight_kg === null);
      setFiniteTiers(fin);
      if (tail) setCatchAllStep(tail.increment_kg);
    }
    setProgSaved(true);
    setTimeout(() => setProgSaved(false), 2000);
  }

  function addBracket() {
    const highest = finiteTiers.length > 0 ? finiteTiers[finiteTiers.length - 1].max_weight_kg : 10;
    const nextMax = highest < 20 ? highest + 10 : highest + 20;
    setFiniteTiers((prev) => [...prev, { max_weight_kg: nextMax, increment_kg: 2.5 }]);
  }

  async function handleAddOverride(ex: ExerciseCatalogItem) {
    const saved = await api.saveProgressionRule({
      garmin_category: ex.category,
      garmin_exercise_name: ex.exercise_name,
      increment_kg: 2.5,
      rep_increment_bodyweight: bwRepInc,
    });
    setOverrides((prev) => {
      const exists = prev.some((r) => r.id === saved.id);
      return exists ? prev.map((r) => (r.id === saved.id ? saved : r)) : [...prev, saved];
    });
  }

  async function handleUpdateOverride(rule: ProgressionRule, nextIncrementKg: number) {
    setOverrides((prev) =>
      prev.map((r) => (r.id === rule.id ? { ...r, increment_kg: nextIncrementKg } : r)),
    );
    if (nextIncrementKg >= 0.25) {
      await api.saveProgressionRule({
        garmin_category: rule.garmin_category,
        garmin_exercise_name: rule.garmin_exercise_name,
        increment_kg: nextIncrementKg,
        rep_increment_bodyweight: rule.rep_increment_bodyweight,
      });
    }
  }

  async function handleDeleteOverride(ruleId: number) {
    await api.deleteProgressionRule(ruleId);
    setOverrides((prev) => prev.filter((r) => r.id !== ruleId));
  }

  async function createInvite() {
    const inv = await api.createInvite(inviteNote || undefined);
    setInvites((prev) => [inv, ...prev]);
    setInviteNote('');
  }

  function copyInviteLink(code: string) {
    const link = `${window.location.origin}/?invite=${encodeURIComponent(code)}`;
    navigator.clipboard?.writeText(link);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2000);
  }

  const highestThreshold = finiteTiers.length > 0 ? Math.max(...finiteTiers.map((t) => t.max_weight_kg)) : 0;

  return (
    <div className="space-y-5 pb-28">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-white">Settings</h1>
        <p className="text-xs text-zinc-400 mt-0.5">
          {user.display_name} · {user.email} {user.is_admin ? '(Admin)' : ''}
        </p>
      </div>

      {/* Garmin Connect Card */}
      <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm text-white">
            <Link2 className="w-4 h-4 text-emerald-400" /> Garmin Connect
          </div>
          <span
            className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
              garmin.status === 'connected'
                ? 'bg-emerald-500/15 text-emerald-300'
                : garmin.status === 'pending_mfa'
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'bg-zinc-800 text-zinc-400'
            }`}
          >
            {garmin.status === 'connected'
              ? 'Connected'
              : garmin.status === 'pending_mfa'
                ? 'MFA Required'
                : 'Not Connected'}
          </span>
        </div>

        {garmin.status === 'connected' ? (
          <div className="space-y-3">
            <div className="rounded-2xl bg-zinc-950 border border-zinc-800 p-3.5 text-sm text-zinc-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{garmin.garmin_display_name || 'Garmin account linked'}</span>
              </div>
              <button
                type="button"
                onClick={handleDisconnect}
                className="text-xs text-zinc-400 hover:text-red-400 inline-flex items-center gap-1"
              >
                <Unlink className="w-3.5 h-3.5" /> Unlink
              </button>
            </div>
            <p className="text-xs text-zinc-500">
              Your Garmin password is never stored — only encrypted session tokens are saved.
            </p>
          </div>
        ) : garmin.status === 'pending_mfa' ? (
          <form onSubmit={handleGarminMfa} className="space-y-3">
            <p className="text-xs text-amber-200">
              Enter the verification code Garmin sent via <strong>{garmin.mfa_method || 'email/app'}</strong>.
            </p>
            <input
              type="text"
              inputMode="numeric"
              required
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              placeholder="6-digit MFA code"
              className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={gBusy}
                className="flex-1 py-3 rounded-xl bg-emerald-500 text-zinc-950 font-semibold text-sm flex items-center justify-center gap-2"
              >
                {gBusy && <Loader2 className="w-4 h-4 animate-spin" />} Verify Code
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                className="px-4 py-3 rounded-xl bg-zinc-800 text-zinc-300 text-xs font-medium"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleGarminConnect} className="space-y-3">
            <p className="text-xs text-zinc-400">
              Sign in once to read your Garmin calendar & workouts and upload completed strength sessions. Your password
              is never stored.
            </p>
            <input
              type="email"
              required
              value={gEmail}
              onChange={(e) => setGEmail(e.target.value)}
              placeholder="Garmin Connect email"
              className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
            />
            <input
              type="password"
              required
              value={gPassword}
              onChange={(e) => setGPassword(e.target.value)}
              placeholder="Garmin Connect password"
              className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
            />
            <button
              type="submit"
              disabled={gBusy}
              className="w-full py-3 rounded-xl bg-emerald-500 text-zinc-950 font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {gBusy && <Loader2 className="w-4 h-4 animate-spin" />} Connect Garmin
            </button>
          </form>
        )}

        {gMsg && <div className="text-xs text-zinc-300 bg-zinc-950 border border-zinc-800 rounded-xl p-3">{gMsg}</div>}
      </div>

      {/* Progressive Overload — Weight Brackets & Per-Exercise Overrides */}
      <form onSubmit={saveProgression} className="rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-sm text-white">
            <SlidersHorizontal className="w-4 h-4 text-emerald-400" /> Progression Weight Brackets
          </div>
          <button
            type="button"
            onClick={addBracket}
            className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Add Tier
          </button>
        </div>

        <p className="text-xs text-zinc-400">
          When you hit target reps on every working set, Økter picks the weight jump from the matching bracket — and
          uses the same step for the workout runner&apos;s <strong className="text-zinc-200">− / +</strong> buttons.
        </p>

        {/* Bracket Rows */}
        <div className="space-y-2">
          <div className="grid grid-cols-[1fr_1fr_auto] gap-2 px-1 text-[11px] font-medium text-zinc-500">
            <span>Current weight</span>
            <span>Increase by</span>
            <span className="w-8" />
          </div>

          {finiteTiers.map((tier, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
              <div className="flex items-center rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs">
                <span className="text-zinc-500 mr-1.5 shrink-0">≤</span>
                <NumericInput
                  allowDecimal
                  min={1}
                  max={1000}
                  value={tier.max_weight_kg}
                  onChange={(val) =>
                    setFiniteTiers((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, max_weight_kg: val } : item)),
                    )
                  }
                  className="w-full bg-transparent text-sm font-semibold text-white tabular-nums focus:outline-none"
                />
                <span className="text-zinc-500 ml-1">kg</span>
              </div>

              <div className="flex items-center rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs">
                <span className="text-emerald-400 font-bold mr-1">+</span>
                <NumericInput
                  allowDecimal
                  min={0.25}
                  max={25}
                  value={tier.increment_kg}
                  onChange={(val) =>
                    setFiniteTiers((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, increment_kg: val } : item)),
                    )
                  }
                  className="w-full bg-transparent text-sm font-semibold text-white tabular-nums focus:outline-none"
                />
                <span className="text-zinc-500 ml-1">kg</span>
              </div>

              <button
                type="button"
                onClick={() => setFiniteTiers((prev) => prev.filter((_, i) => i !== idx))}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-500 hover:text-red-400 hover:bg-zinc-800"
                aria-label="Remove bracket"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}

          {/* Catch-all row (above highest bracket) */}
          <div className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
            <div className="rounded-xl bg-zinc-950/60 border border-zinc-800/70 px-3 py-2.5 text-xs text-zinc-400 tabular-nums">
              {highestThreshold > 0 ? `Above ${highestThreshold} kg` : 'All weights'}
            </div>

            <div className="flex items-center rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs">
              <span className="text-emerald-400 font-bold mr-1">+</span>
              <NumericInput
                allowDecimal
                min={0.25}
                max={25}
                value={catchAllStep}
                onChange={setCatchAllStep}
                className="w-full bg-transparent text-sm font-semibold text-white tabular-nums focus:outline-none"
              />
              <span className="text-zinc-500 ml-1">kg</span>
            </div>

            <span className="w-8" />
          </div>
        </div>

        {/* Bodyweight Step */}
        <div className="pt-2 border-t border-zinc-800/80 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-zinc-200">Bodyweight Step (0 kg)</div>
            <div className="text-[11px] text-zinc-500">Added reps for Pull-Ups, Dips, etc.</div>
          </div>
          <div className="w-28 flex items-center rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs">
            <span className="text-emerald-400 font-bold mr-1">+</span>
            <NumericInput
              min={1}
              max={10}
              value={bwRepInc}
              onChange={(val) => setBwRepInc(Math.round(val))}
              className="w-full bg-transparent text-sm font-semibold text-white tabular-nums focus:outline-none"
            />
            <span className="text-zinc-500 ml-1">reps</span>
          </div>
        </div>

        <button
          type="submit"
          className="w-full py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-bold transition"
        >
          {progSaved ? 'Saved Weight Brackets!' : 'Save Weight Brackets'}
        </button>

        {/* Per-Exercise Overrides */}
        <div className="pt-3 border-t border-zinc-800/80 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-white">Per-Exercise Overrides</div>
              <div className="text-[11px] text-zinc-500">Custom fixed step for specific machines or lifts</div>
            </div>
            <button
              type="button"
              onClick={() => setOverridePickerOpen(true)}
              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1 shrink-0"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-400" /> Add
            </button>
          </div>

          {overrides.length === 0 ? (
            <div className="text-xs text-zinc-500 bg-zinc-950/60 border border-zinc-800/60 rounded-xl p-3">
              No overrides yet — all exercises follow your weight brackets above.
            </div>
          ) : (
            <div className="space-y-2">
              {overrides.map((rule) => (
                <div
                  key={rule.id}
                  className="rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate">
                      {rule.display_name || rule.garmin_exercise_name || rule.garmin_category}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="w-24 flex items-center rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-xs">
                      <span className="text-emerald-400 font-bold mr-1">+</span>
                      <NumericInput
                        allowDecimal
                        min={0.25}
                        max={25}
                        value={rule.increment_kg}
                        onChange={(val) => handleUpdateOverride(rule, val)}
                        className="w-full bg-transparent text-xs font-semibold text-white tabular-nums focus:outline-none"
                      />
                      <span className="text-zinc-500 ml-1">kg</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteOverride(rule.id)}
                      className="p-1.5 text-zinc-500 hover:text-red-400"
                      aria-label="Delete override"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </form>

      {/* Friend Invites (Admin Only) */}
      {user.is_admin && (
        <div className="rounded-3xl bg-zinc-900 border border-zinc-800 p-5 space-y-4">
          <div className="flex items-center gap-2 font-semibold text-sm text-white">
            <KeyRound className="w-4 h-4 text-emerald-400" /> Invite Friends
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={inviteNote}
              onChange={(e) => setInviteNote(e.target.value)}
              placeholder="Friend's name (optional)"
              className="flex-1 rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2.5 text-xs text-white placeholder-zinc-500"
            />
            <button
              type="button"
              onClick={createInvite}
              className="px-3.5 py-2.5 rounded-xl bg-emerald-500 text-zinc-950 font-semibold text-xs inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Create
            </button>
          </div>

          <div className="space-y-2">
            {invites.map((inv) => (
              <div
                key={inv.id}
                className="rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono text-zinc-200 truncate">{inv.code}</div>
                  <div className="text-[11px] text-zinc-500">
                    {inv.note ? `${inv.note} · ` : ''}
                    {inv.used_at ? 'Used' : 'Active'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {!inv.used_at && (
                    <button
                      type="button"
                      onClick={() => copyInviteLink(inv.code)}
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-800 text-zinc-200 inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" /> {copiedCode === inv.code ? 'Copied' : 'Link'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteInvite(inv.id);
                      setInvites((prev) => prev.filter((i) => i.id !== inv.id));
                    }}
                    className="p-1.5 text-zinc-500 hover:text-red-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Sign Out */}
      <button
        type="button"
        onClick={async () => {
          await api.logout();
          onLoggedOut();
        }}
        className="w-full py-3 rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-red-300 text-sm font-medium flex items-center justify-center gap-2"
      >
        <LogOut className="w-4 h-4" /> Sign Out
      </button>

      <ExercisePickerModal
        open={overridePickerOpen}
        onClose={() => setOverridePickerOpen(false)}
        onSelect={handleAddOverride}
      />
    </div>
  );
}
