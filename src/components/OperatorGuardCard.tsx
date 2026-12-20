import { useEffect, useState } from 'react';
import { ethers } from 'ethers';
import { ShieldCheck } from 'lucide-react';
import { authFetch } from '../utils/wallet.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { DEFAULT_AUTO_EXECUTION_RULES, type AutoExecutionRules } from '../lib/autoExecutionGuard.ts';
import { encodeSetOperator } from '../lib/executorAbi.ts';

interface GuardPayload {
  rules: AutoExecutionRules;
  operatorAddress: string | null;
  operatorKeyConfigured: boolean;
}

export function OperatorGuardCard() {
  const [rules, setRules] = useState<AutoExecutionRules>(DEFAULT_AUTO_EXECUTION_RULES);
  const [serverOp, setServerOp] = useState<string | null>(null);
  const [opInput, setOpInput] = useState('');
  const [execInput, setExecInput] = useState('0x99Cd221088E91E6144A7A66a62AC6Da168303931');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetch('/api/operator/guard')
      .then((r) => readApiJson<GuardPayload>(r, '/api/operator/guard'))
      .then((d) => {
        setRules(d.rules);
        setServerOp(d.operatorAddress);
        if (d.operatorAddress) setOpInput(d.operatorAddress);
      })
      .catch(() => {});
  }, []);

  const saveRules = async (patch: Partial<AutoExecutionRules>) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await authFetch('/api/operator/guard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const d = await readApiJson<GuardPayload>(res, '/api/operator/guard');
      setRules(d.rules);
      setNotice('24/7 guard rules updated (FLAG_AUTO_SWEEP 0x01 enforced).');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Failed to save rules');
    } finally {
      setBusy(false);
    }
  };

  const authorizeOnChain = async (allowed: boolean) => {
    setNotice(null);
    const eth = (window as unknown as { ethereum?: ethers.Eip1193Provider }).ethereum;
    if (!eth) { setNotice('Connect your owner() browser wallet first.'); return; }
    if (!ethers.isAddress(opInput.trim().toLowerCase()) || !ethers.isAddress(execInput.trim().toLowerCase())) {
      setNotice('Enter valid Executor and Operator 0x addresses.'); return;
    }
    setBusy(true);
    try {
      const provider = new ethers.BrowserProvider(eth);
      const signer = await provider.getSigner();
      const ownerAddr = await signer.getAddress();
      if (ownerAddr.toLowerCase() === opInput.trim().toLowerCase()) {
        setNotice('Security block: Operator address must be separate from your owner() wallet.');
        return;
      }
      const tx = await signer.sendTransaction({
        to: ethers.getAddress(execInput.trim().toLowerCase()),
        data: encodeSetOperator(opInput.trim(), allowed),
      });
      setNotice(`${allowed ? 'Authorizing' : 'Revoking'} operator tx sent: ${tx.hash.slice(0, 14)}…`);
      await tx.wait();
      setNotice(`On-chain setOperator(${allowed}) confirmed ✓`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'setOperator tx failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-emerald-500/25 bg-slate-900/80 p-3 space-y-2 text-[10px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold text-emerald-300">
          <ShieldCheck className="h-3.5 w-3.5" />
          24/7 Auto-Execution &amp; isOperator Guard (FLAG_AUTO_SWEEP 0x01)
        </span>
        <button type="button" disabled={busy} onClick={() => void saveRules({ enabled: !rules.enabled })} className={`rounded px-2.5 py-1 font-semibold cursor-pointer ${rules.enabled ? 'bg-emerald-500 text-slate-950' : 'border border-slate-700 text-slate-300'}`}>
          {rules.enabled ? '24/7 Armed' : 'Observe Only (Click to Arm)'}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="text-slate-400">Min Profit ($)
          <input type="number" step="0.25" value={rules.minNetProfitUsd} onChange={(e) => setRules({ ...rules, minNetProfitUsd: Number(e.target.value) || 0 })} onBlur={() => void saveRules({ minNetProfitUsd: rules.minNetProfitUsd })} className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100" />
        </label>
        <label className="text-slate-400">Max Gas (gwei)
          <input type="number" step="0.01" value={rules.maxGasGwei} onChange={(e) => setRules({ ...rules, maxGasGwei: Number(e.target.value) || 0.05 })} onBlur={() => void saveRules({ maxGasGwei: rules.maxGasGwei })} className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100" />
        </label>
        <label className="text-slate-400">Max Reverts
          <input type="number" min={1} value={rules.maxConsecutiveReverts} onChange={(e) => setRules({ ...rules, maxConsecutiveReverts: Number(e.target.value) || 1 })} onBlur={() => void saveRules({ maxConsecutiveReverts: rules.maxConsecutiveReverts })} className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100" />
        </label>
        <label className="text-slate-400">Daily Loss Cap ($)
          <input type="number" min={1} value={rules.dailyLossCapUsd} onChange={(e) => setRules({ ...rules, dailyLossCapUsd: Number(e.target.value) || 5 })} onBlur={() => void saveRules({ dailyLossCapUsd: rules.dailyLossCapUsd })} className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100" />
        </label>
      </div>
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 border-t border-slate-800 pt-2">
        <input placeholder="Executor Contract (Base 0x99Cd... or Arb 0xd812...)" value={execInput} onChange={(e) => setExecInput(e.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-slate-200" />
        <input placeholder="Dedicated Gas-Only Operator Address (0x...)" value={opInput} onChange={(e) => setOpInput(e.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-slate-200" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[9px] text-slate-400">Server OPERATOR_PRIVATE_KEY: {serverOp ? `${serverOp.slice(0, 8)}…${serverOp.slice(-6)} (Configured)` : 'Not set in Render env'}</span>
        <div className="flex gap-1.5">
          <button type="button" disabled={busy} onClick={() => void authorizeOnChain(true)} className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer">Authorize Operator (setOperator)</button>
          <button type="button" disabled={busy} onClick={() => void authorizeOnChain(false)} className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-red-300 hover:bg-red-500/20 cursor-pointer">Revoke</button>
        </div>
      </div>
      {notice && <div className="rounded border border-amber-400/30 bg-amber-400/10 px-2 py-1 text-[9px] text-amber-200">{notice}</div>}
    </div>
  );
}
