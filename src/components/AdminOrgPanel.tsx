import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { signInWithGooglePopup, signOutFirebaseUser } from '../lib/firebase.ts';
import { authFetch } from '../utils/wallet.ts';
import { readApiJson } from '../lib/apiResponse.ts';

interface AdminSession {
  ok: boolean;
  uid: string | null;
  email: string | null;
  allowlistConfigured: boolean;
}

const DEPARTMENTS = [
  ['1. Chief Coordinator', 'Claude Opus', 'Assigns work, merges reports, flags disagreements'],
  ['2. Engineering', 'ChatGPT / DeepSeek', 'Bugs, code quality, performance improvements'],
  ['3. Smart Contract', 'Claude Opus', 'Reviews Solidity changes & flash-loan invariants'],
  ['4. QA & Audit', 'Claude Opus + Automated', 'Runs typecheck, tests, npm audit, Slither & module audit'],
  ['5. Security', 'Claude Opus', 'Keys, admin auth, dependencies & attack surfaces'],
  ['6. Trading & Strategy', 'ChatGPT', 'Reviews live spreads, routes & simulations'],
  ['7. Risk', 'Claude Opus', 'Trade limits, losses, gas spend & halt recommendations'],
  ['8. Operations', 'DeepSeek', 'Uptime, server logs, RPC & Swap collector health'],
  ['9. Technical Support', 'DeepSeek', 'Explains revert/RPC errors & tracks open tickets'],
  ['10. Finance', 'DeepSeek', 'Net P&L, gas spend & daily AI API cost tracking'],
  ['11. Compliance', 'ChatGPT', 'Flags regulatory/legal questions for human review'],
] as const;

export function AdminOrgPanel() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const checkAdmin = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch('/api/admin/me');
      const data = await readApiJson<AdminSession>(res, '/api/admin/me');
      setSession(data);
    } catch (e) {
      setSession(null);
      setError(e instanceof Error ? e.message : 'Admin authentication required.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void checkAdmin(); }, [checkAdmin]);

  const handleLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      await signInWithGooglePopup();
      await checkAdmin();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Google sign-in failed.');
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    await signOutFirebaseUser();
    setSession(null);
  };

  if (!session?.ok) {
    return (
      <section className="mx-auto max-w-lg rounded-xl border border-slate-800 bg-[#0D131F] p-5 space-y-3">
        <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm">
          <ShieldCheck className="h-4 w-4" />
          Owner &amp; Admin Login Required
        </div>
        <p className="text-xs text-slate-400">
          All AI department advisors and platform audit routes are read-only and restricted to the verified Vektor Owner/Admin account.
        </p>
        {error && <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</div>}
        <button type="button" disabled={busy} onClick={() => void handleLogin()} className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300 cursor-pointer">
          {busy ? 'Verifying…' : 'Sign in as Owner / Admin (Google)'}
        </button>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-[#0D131F] p-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
            <ShieldCheck className="h-4 w-4" />
            Admin Control Plane Authenticated
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Signed in as <span className="font-mono text-slate-200">{session.email || session.uid}</span> · Read-only AI advisory mode (no signing keys or deployment authority)
          </p>
          {!session.allowlistConfigured && (
            <p className="text-[10px] text-amber-300 mt-1">
              Tip: Set ADMIN_EMAILS={session.email || 'your@email.com'} in Render Environment to lock this admin allowlist permanently.
            </p>
          )}
        </div>
        <button type="button" onClick={() => void handleLogout()} className="rounded border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-red-400 cursor-pointer">
          Sign Out
        </button>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {DEPARTMENTS.map(([role, model, scope]) => (
          <div key={role} className="rounded-lg border border-slate-800 bg-[#0D131F] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-100">{role}</span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-mono text-amber-300">{model}</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">{scope}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
