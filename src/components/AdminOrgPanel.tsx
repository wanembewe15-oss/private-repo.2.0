import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { signInWithGooglePopup, signOutFirebaseUser } from '../lib/firebase.ts';
import { authFetch } from '../utils/wallet.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import type { AiDepartmentRole } from '../lib/aiOrgRouter.ts';
import type { PlatformAuditReport } from '../lib/platformAudit.ts';

interface AdminSession { ok: boolean; uid: string | null; email: string | null; allowlistConfigured: boolean; }
interface AiAuditEntry { id: string; at: number; role: AiDepartmentRole; model: string; tier: string; promptPreview: string; reply: string; costUsd: number; approvedBy?: string; }
interface AiStatus { anthropicConfigured: boolean; openaiConfigured: boolean; deepseekConfigured: boolean; freeTierConfigured?: boolean; dailySpendUsd: number; dailyCapUsd: number; logs: AiAuditEntry[]; }
interface AuditLatest { report: PlatformAuditReport | null; githubDispatchConfigured: boolean; weeklySchedule: string; }

function toggleSpeak(text: string) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const synth = window.speechSynthesis;
  if (synth.speaking) { synth.cancel(); return; }
  const clean = text.replace(/=== TRANSCRIPT ===[\s\S]*$/, '').replace(/[*#`|]/g, ' ').replace(/^\s*-\s+/gm, '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  const u = new SpeechSynthesisUtterance(clean.slice(0, 4000));
  u.rate = 1;
  synth.speak(u);
}

const DEPARTMENTS: Array<[AiDepartmentRole, string, string]> = [
  ['chief_coordinator', '1. Chief Coordinator', 'Claude Opus'],
  ['engineering', '2. Engineering', 'ChatGPT'],
  ['smart_contract', '3. Smart Contract', 'Claude Opus'],
  ['qa_audit', '4. QA & Audit', 'Claude Opus'],
  ['security', '5. Security', 'Claude Opus'],
  ['trading_strategy', '6. Trading & Strategy', 'ChatGPT'],
  ['risk', '7. Risk', 'Claude Opus'],
  ['operations', '8. Operations', 'DeepSeek'],
  ['technical_support', '9. Technical Support', 'DeepSeek'],
  ['finance', '10. Finance', 'DeepSeek'],
  ['compliance', '11. Compliance', 'ChatGPT'],
  ['system_ui', '12. System UI & UX', 'ChatGPT'],
];

export function AdminOrgPanel() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [auditState, setAuditState] = useState<AuditLatest | null>(null);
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
      const [st, au] = await Promise.all([
        readApiJson<AiStatus>(await authFetch('/api/admin/ai/status'), '/api/admin/ai/status'),
        readApiJson<AuditLatest>(await authFetch('/api/admin/audit/latest'), '/api/admin/audit/latest'),
      ]);
      setAiStatus(st); setAuditState(au);
    } catch (e) { setSession(null); setError(e instanceof Error ? e.message : 'Admin login required.'); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => { void refreshAll(); }, [refreshAll]);

  const [meetTopic, setMeetTopic] = useState('');
  const [meetRoles, setMeetRoles] = useState<string[]>(['trading_strategy', 'risk']);
  const [meetRounds, setMeetRounds] = useState<1 | 2>(1);
  const hostMeeting = async () => {
    setBusy(true); setError(null);
    try {
      await readApiJson(await authFetch('/api/admin/ai/meeting', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: meetTopic, roles: meetRoles, rounds: meetRounds }) }), '/api/admin/ai/meeting');
      setMeetTopic('');
      await refreshAll();
    } catch (e) { setError(e instanceof Error ? e.message : 'Meeting failed.'); }
    finally { setBusy(false); }
  };
  const [image, setImage] = useState<{ mime: string; data: string; preview: string } | null>(null);
  const attachImage = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { setError('Use a PNG, JPEG or WebP picture.'); return; }
    try {
      const bmp = await createImageBitmap(file);
      let scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
      for (let q = 0.8; q >= 0.4; q -= 0.1) {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
        c.getContext('2d')?.drawImage(bmp, 0, 0, c.width, c.height);
        const url = c.toDataURL('image/jpeg', q);
        const data = url.split(',')[1] || '';
        if (data.length <= 450000) { setImage({ mime: 'image/jpeg', data, preview: url }); return; }
        scale *= 0.8;
      }
      setError('Picture is too large even after shrinking. Crop it and try again.');
    } catch { setError('Could not read that picture.'); }
  };
  type Proposal = { id: string; at: number; role: string; model: string; file: string; reason: string; edits: Array<{ find: string; replace: string }>; status: 'proposed' | 'approved' | 'rejected'; decidedBy?: string };
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [propRole, setPropRole] = useState('engineering');
  const [propFile, setPropFile] = useState('');
  const [propRequest, setPropRequest] = useState('');
  const loadProposals = async () => {
    try {
      const d = await readApiJson<{ proposals: Proposal[] }>(await authFetch('/api/admin/ai/proposals'), '/api/admin/ai/proposals');
      setProposals(d.proposals ?? []);
    } catch { /* not signed in yet */ }
  };
  useEffect(() => { if (aiStatus) void loadProposals(); }, [aiStatus]);
  const requestProposal = async () => {
    setBusy(true); setError(null);
    try {
      await readApiJson(await authFetch('/api/admin/ai/proposals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: propRole, file: propFile.trim(), request: propRequest }) }), '/api/admin/ai/proposals');
      setPropRequest('');
      await loadProposals(); await refreshAll();
    } catch (e) { setError(e instanceof Error ? e.message : 'Proposal request failed.'); }
    finally { setBusy(false); }
  };
  const decideProposal = async (id: string, decision: 'approve' | 'reject') => {
    setError(null);
    try {
      await readApiJson(await authFetch('/api/admin/ai/proposals/decide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, decision }) }), '/api/admin/ai/proposals/decide');
      await loadProposals();
    } catch (e) { setError(e instanceof Error ? e.message : 'Decision failed.'); }
  };
  const askAdvisor = async () => {
    if (!prompt.trim()) return;
    setBusy(true); setError(null);
    try {
      await readApiJson(await authFetch('/api/admin/ai/consult', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role, prompt, escalated, ...(image ? { image: { mime: image.mime, data: image.data } } : {}) }) }), '/api/admin/ai/consult');
      setPrompt(''); setImage(null); await refreshAll();
    } catch (e) { setError(e instanceof Error ? e.message : 'Advisor request failed.'); setBusy(false); }
  };

  const runExecutiveBriefing = async () => {
    setBusy(true); setError(null);
    try {
      await readApiJson(await authFetch('/api/admin/ai/briefing', { method: 'POST' }), '/api/admin/ai/briefing');
      await refreshAll();
    } catch (e) { setError(e instanceof Error ? e.message : 'Executive briefing failed.'); setBusy(false); }
  };
  const runPlatformAudit = async () => {
    setBusy(true); setError(null);
    try {
      await readApiJson(await authFetch('/api/admin/audit/run', { method: 'POST' }), '/api/admin/audit/run');
      await refreshAll();
    } catch (e) { setError(e instanceof Error ? e.message : 'Audit run failed.'); setBusy(false); }
  };

  const approveEntry = async (id: string) => {
    await authFetch('/api/admin/ai/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    await refreshAll();
  };

  if (!session?.ok) {
    return (
      <section className="mx-auto max-w-lg rounded-xl border border-slate-800 bg-[#0D131F] p-5 space-y-3">
        <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm"><ShieldCheck className="h-4 w-4" />Owner &amp; Admin Login Required</div>
        <p className="text-xs text-slate-400">All AI advisors and platform audit routes are read-only and restricted to the verified Vektor Owner/Admin account.</p>
        {error && <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</div>}
        <button type="button" disabled={busy} onClick={() => void signInWithGooglePopup().then(refreshAll)} className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300 cursor-pointer">{busy ? 'Verifying…' : 'Sign in as Owner / Admin (Google)'}</button>
      </section>
    );
  }

  const report = auditState?.report;
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-[#0D131F] p-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300"><ShieldCheck className="h-4 w-4" />Admin Control Plane · Read-Only AI Organization</div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Admin: <span className="font-mono text-slate-200">{session.email || session.uid}</span> · Providers: Claude {aiStatus?.anthropicConfigured ? '✓' : '—'} | ChatGPT {aiStatus?.openaiConfigured ? '✓' : '—'} | DeepSeek {aiStatus?.deepseekConfigured ? '✓' : '—'} | Free Tier {aiStatus?.freeTierConfigured ? '✓ ($0)' : '—'} · Spend: <span className="font-mono text-slate-200">${(aiStatus?.dailySpendUsd ?? 0).toFixed(4)}/${(aiStatus?.dailyCapUsd ?? 5).toFixed(2)}</span>
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={() => void runExecutiveBriefing()} className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 cursor-pointer">{busy ? 'Briefing…' : 'Chief Coordinator Briefing'}</button>
          <button type="button" disabled={busy} onClick={() => void runPlatformAudit()} className="rounded-lg bg-sky-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-300 cursor-pointer">{busy ? 'Auditing…' : 'Run Audit'}</button>
          <button type="button" onClick={() => void signOutFirebaseUser().then(() => setSession(null))} className="rounded border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-red-400 cursor-pointer">Sign Out</button>
        </div>
      </div>

      {report && (
        <div className="rounded-xl border border-sky-500/30 bg-[#0D131F] p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-sky-300">QA &amp; Security Audit Report · {report.summary}</span>
            <span className="text-[10px] text-slate-400">Weekly CI: {auditState?.weeklySchedule}</span>
          </div>
          {report.findings.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px] border-collapse">
                <thead><tr className="border-b border-slate-800 text-slate-400"><th className="py-1 pr-2">Severity</th><th className="py-1 pr-2">File:Line</th><th className="py-1 pr-2">Evidence</th><th className="py-1 pr-2">Fix</th><th className="py-1">Status</th></tr></thead>
                <tbody>
                  {report.findings.map((f, i) => (
                    <tr key={i} className="border-b border-slate-800/60 align-top">
                      <td className="py-1.5 pr-2 font-mono font-semibold text-amber-300">{f.severity}</td>
                      <td className="py-1.5 pr-2 font-mono text-slate-200">{f.file}:{f.line}</td>
                      <td className="py-1.5 pr-2 text-slate-300">{f.evidence}</td>
                      <td className="py-1.5 pr-2 text-slate-300">{f.fix}</td>
                      <td className="py-1.5 font-mono text-sky-300">{f.confidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="rounded bg-slate-950 p-2 text-[10px] text-slate-400">
            <span className="font-semibold text-slate-300">Not Checked: </span>{report.notChecked.join(' · ')}
          </div>
        </div>
      )}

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
        <textarea rows={3} placeholder="Ask any of the 12 departments for a read-only review, risk assessment, or error diagnosis..." value={prompt} onChange={(e) => setPrompt(e.target.value)} className="w-full rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs text-slate-100" />
        <div className="flex flex-wrap items-center gap-3">
          <label className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-400 cursor-pointer">
            📎 Attach screenshot
            <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { void attachImage(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {image && (
            <span className="flex items-center gap-2">
              <img src={image.preview} alt="Attached evidence" className="h-10 rounded border border-slate-700" />
              <button type="button" onClick={() => setImage(null)} className="text-[11px] text-red-300 hover:underline cursor-pointer">Remove</button>
            </span>
          )}
          <span className="text-[11px] text-amber-300/80">Hide wallet addresses, keys and personal details before attaching. Not every advisor model can read pictures.</span>
        </div>
        {error && <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">{error}</div>}
        <button type="button" disabled={busy || !prompt.trim()} onClick={() => void askAdvisor()} className="rounded-lg bg-amber-400 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer">{busy ? 'Consulting…' : 'Consult Department Advisor'}</button>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0D131F] p-4 space-y-3">
        <div className="text-xs font-semibold text-slate-200">Host Meeting (pick 2-5 departments; the Chief Coordinator chairs)</div>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {DEPARTMENTS.filter(([id]) => id !== 'chief_coordinator').map(([id, title]) => (
            <label key={id} className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
              <input type="checkbox" checked={meetRoles.includes(id)} onChange={(e) => setMeetRoles((cur) => e.target.checked ? [...cur, id].slice(0, 5) : cur.filter((x) => x !== id))} />
              {title}
            </label>
          ))}
        </div>
        <textarea rows={2} placeholder="Meeting topic, e.g. Is it safe to enable 24/7 auto-execution on Base?" value={meetTopic} onChange={(e) => setMeetTopic(e.target.value)} className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100" />
        <div className="flex flex-wrap items-center gap-3">
          <select value={meetRounds} onChange={(e) => setMeetRounds(Number(e.target.value) === 2 ? 2 : 1)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100">
            <option value={1}>1 round (views)</option>
            <option value={2}>2 rounds (views + responses)</option>
          </select>
          <button type="button" disabled={busy || !meetTopic.trim() || meetRoles.length < 2} onClick={() => void hostMeeting()} className="rounded-lg bg-sky-400 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-300 cursor-pointer disabled:opacity-50">{busy ? 'Meeting in progress…' : 'Host Meeting'}</button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0D131F] p-4 space-y-3">
        <div className="text-xs font-semibold text-slate-200">Propose a change (advisors draft, you approve; nothing changes your code yet)</div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={propRole} onChange={(e) => setPropRole(e.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100">
            <option value="engineering">Engineering</option>
            <option value="system_ui">System UI</option>
            <option value="technical_support">Technical Support</option>
          </select>
          <input value={propFile} onChange={(e) => setPropFile(e.target.value)} placeholder="File, e.g. src/components/PriceBoard.tsx" className="min-w-[260px] flex-1 rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100" />
        </div>
        <textarea rows={2} placeholder="Describe the change you want (small and specific)" value={propRequest} onChange={(e) => setPropRequest(e.target.value)} className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100" />
        <button type="button" disabled={busy || !propFile.trim() || !propRequest.trim()} onClick={() => void requestProposal()} className="rounded-lg bg-sky-400 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-300 cursor-pointer disabled:opacity-50">{busy ? 'Working…' : 'Request proposal'}</button>
        {proposals.map((pr) => (
          <div key={pr.id} className="rounded border border-slate-800 bg-slate-950 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {pr.status === 'proposed' && <span className="rounded bg-amber-400/20 px-2 py-0.5 font-semibold text-amber-300">Approval required</span>}
              {pr.status === 'approved' && <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300">Approved by {pr.decidedBy} (no code changed yet)</span>}
              {pr.status === 'rejected' && <span className="rounded bg-red-500/15 px-2 py-0.5 text-red-300">Rejected</span>}
              <span className="text-slate-400">{pr.role} · {pr.model} · {pr.file}</span>
            </div>
            <div className="text-xs text-slate-200">{pr.reason}</div>
            {pr.edits.map((ed, k) => (
              <div key={k} className="grid gap-2 md:grid-cols-2">
                <pre className="whitespace-pre-wrap rounded bg-red-950/30 p-2 text-[11px] text-red-200 font-mono">{ed.find}</pre>
                <pre className="whitespace-pre-wrap rounded bg-emerald-950/30 p-2 text-[11px] text-emerald-200 font-mono">{ed.replace}</pre>
              </div>
            ))}
            {pr.status === 'proposed' && (
              <div className="flex gap-2">
                <button type="button" onClick={() => void decideProposal(pr.id, 'approve')} className="rounded bg-emerald-400 px-3 py-1 text-[11px] font-semibold text-slate-950 cursor-pointer">Approve</button>
                <button type="button" onClick={() => void decideProposal(pr.id, 'reject')} className="rounded border border-slate-700 px-3 py-1 text-[11px] text-slate-300 cursor-pointer">Reject</button>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="space-y-2">
        {(aiStatus?.logs ?? []).map((item) => (
          <div key={item.id} className="rounded-lg border border-slate-800 bg-[#0D131F] p-3 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
              <span className="font-semibold text-amber-300">{item.role} · <span className="font-mono text-slate-400">{item.model}</span> · ${item.costUsd.toFixed(4)}</span>
              {item.approvedBy ? <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300">Approved by {item.approvedBy} ✓</span> : <button type="button" onClick={() => void approveEntry(item.id)} className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:border-emerald-400 cursor-pointer">Log Owner Approval</button>}
            </div>
            <p className="text-[11px] text-slate-400">Q: {item.promptPreview}</p>
            <button type="button" onClick={() => toggleSpeak(item.reply)} className="mb-1 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:border-sky-400 cursor-pointer">🔊 Read aloud / stop</button>
            <pre className="whitespace-pre-wrap rounded bg-slate-950 p-2 text-[11px] text-slate-200 font-sans">{item.reply}</pre>
          </div>
        ))}
      </div>
    </section>
  );
}
