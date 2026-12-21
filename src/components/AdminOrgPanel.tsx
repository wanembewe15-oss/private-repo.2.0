import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { signInWithGooglePopup, signOutFirebaseUser } from '../lib/firebase.ts';
import { authFetch } from '../utils/wallet.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import type { AiDepartmentRole } from '../lib/aiOrgRouter.ts';

interface AdminSession { ok: boolean; uid: string | null; email: string | null; allowlistConfigured: boolean; }
interface AiAuditEntry { id: string; at: number; role: AiDepartmentRole; model: string; tier: string; promptPreview: string; reply: string; costUsd: number; approvedBy?: string; }
interface AiStatus { anthropicConfigured: boolean; dailySpendUsd: number; dailyCapUsd: number; logs: AiAuditEntry[]; }

const DEPARTMENTS: Array<[AiDepartmentRole, string, string, string]> = [
  ['chief_coordinator', '1. Chief Coordinator', 'Claude Opus', 'Assigns work, merges reports, flags disagreements'],
  ['engineering', '2. Engineering', 'Routine', 'Bugs, code quality, safe performance improvements'],
  ['smart_contract', '3. Smart Contract', 'Claude Opus', 'Reviews Solidity changes & flash-loan invariants'],
  ['qa_audit', '4. QA & Audit', 'Claude Opus', 'Module audit, defects & test verification'],
  ['security', '5. Security', 'Claude Opus', 'Keys, admin auth, dependencies & attack surfaces'],
  ['trading_strategy', '6. Trading & Strategy', 'Routine', 'Reviews live spreads, routes & simulations'],
  ['risk', '7. Risk', 'Claude Opus', 'Trade limits, losses, gas spend & halt recommendations'],
  ['operations', '8. Operations', 'Routine', 'Uptime, server logs, RPC & Swap collector health'],
  ['technical_support', '9. Technical Support', 'Routine', 'Explains revert/RPC errors & tracks open tickets'],
  ['finance', '10. Finance', 'Routine', 'Net P&L, gas spend & daily AI API cost tracking'],
  ['compliance', '11. Compliance', 'Routine', 'Flags legal/regulatory questions for human review'],
];

export function AdminOrgPanel() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [role, setRole] = useState<AiDepartmentRole>('chief_coordinator');
  const [prompt, setPrompt] = useState('');
  const [escalated, setEscalated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshAll = useCallback(async () => {
    setBusy(true); setError(null);
    try {
      const me = await readApiJson<AdminSession>(await authFetch('/api/admin/me'), '/api/admin/me');
      setSession(me);
      const st = await readApiJson<AiStatus>(await authFetch('/api/admin/ai/status'), '/api/admin/ai/status');
      setAiStatus(st);
    } catch (e) { setSession(null); setError(e instanceof Error ? e.message : 'Admin login required.'); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => { void refreshAll(); }, [refreshAll]);

  const askAdvisor = async () => {
    if (!prompt.trim()) return;
    setBusy(true); setError(null);
    try {
      await readApiJson(await authFetch('/api/admin/ai/consult', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, prompt, escalated }),
      }), '/api/admin/ai/consult');
      setPrompt('');
      await refreshAll();
    } catch (e) { setError(e instanceof Error ? e.message : 'Advisor request failed.'); setBusy(false); }
  };

  const approveEntry = async (id: string) => {
    await authFetch('/api/admin/ai/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    await refreshAll();
  };

  if (!session?.ok) {
    return (
      <section className="mx-auto max-w-lg rounded-xl border border-slate-800 bg-[#0D131F] p-5 space-y-3">
        <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm"><ShieldCheck className="h-4 w-4" />Owner &amp; Admin Login Required</div>
        <p className="text-xs text-slate-400">All AI department advisors and platform audit routes are read-only and restricted to the verified Vektor Owner/Admin account.</p>
        {error && <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</div>}
        <button type="button" disabled={busy} onClick={() => void signInWithGooglePopup().then(refreshAll)} className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300 cursor-pointer">
          {busy ? 'Verifying…' : 'Sign in as Owner / Admin (Google)'}
        </button>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-[#0D131F] p-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300"><ShieldCheck className="h-4 w-4" />Admin Control Plane · Read-Only AI Organization</div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Admin: <span className="font-mono text-slate-200">{session.email || session.uid}</span> · Claude API: <span className={aiStatus?.anthropicConfigured ? 'text-emerald-300' : 'text-amber-300'}>{aiStatus?.anthropicConfigured ? 'Connected' : 'Set ANTHROPIC_API_KEY in Render'}</span> · Daily AI Spend: <span className="font-mono text-slate-200">${(aiStatus?.dailySpendUsd ?? 0).toFixed(4)} / ${(aiStatus?.dailyCapUsd ?? 5).toFixed(2)}</span>
          </p>
        </div>
        <button type="button" onClick={() => void signOutFirebaseUser().then(() => setSession(null))} className="rounded border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-red-400 cursor-pointer">Sign Out</button>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0D131F] p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <select value={role} onChange={(e) => setRole(e.target.value as AiDepartmentRole)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100">
            {DEPARTMENTS.map(([id, title, tier]) => <option key={id} value={id}>{title} ({tier})</option>)}
          </select>
          <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={escalated} onChange={(e) => setEscalated(e.target.checked)} />
            Escalate to Claude Opus (disagreement / hard revert / security)
          </label>
        </div>
        <textarea rows={3} placeholder="Ask a department advisor for a read-only review, risk assessment, or error diagnosis (secrets/keys are auto-redacted)..." value={prompt} onChange={(e) => setPrompt(e.target.value)} className="w-full rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs text-slate-100" />
        {error && <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">{error}</div>}
        <button type="button" disabled={busy || !prompt.trim()} onClick={() => void askAdvisor()} className="rounded-lg bg-amber-400 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer">
          {busy ? 'Consulting Claude…' : 'Consult Department Advisor'}
        </button>
      </div>

      <div className="space-y-2">
        {(aiStatus?.logs ?? []).map((item) => (
          <div key={item.id} className="rounded-lg border border-slate-800 bg-[#0D131F] p-3 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
              <span className="font-semibold text-amber-300">{item.role} · <span className="font-mono text-slate-400">{item.model}</span> · ${item.costUsd.toFixed(4)}</span>
              {item.approvedBy ? <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300">Approved by {item.approvedBy} ✓</span> : (
                <button type="button" onClick={() => void approveEntry(item.id)} className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:border-emerald-400 cursor-pointer">Log Owner Approval</button>
              )}
            </div>
            <p className="text-[11px] text-slate-400">Q: {item.promptPreview}</p>
            <pre className="whitespace-pre-wrap rounded bg-slate-950 p-2 text-[11px] text-slate-200 font-sans">{item.reply}</pre>
          </div>
        ))}
      </div>
    </section>
  );
}
