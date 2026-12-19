import { useEffect, useState } from 'react';

interface DexLeg {
  dex: string; priceUsd: number; liquidityUsd: number; executable: boolean; suspect: boolean;
  onChainPriceUsd: number | null; driftBps: number | null;
}
interface CexLeg { venue: string; mid: number }
interface Row {
  chainId: string; token: string; dex: DexLeg[]; cex: CexLeg[];
  dexSpreadUsd: number; dexSpreadBps: number; dexVsCexBps: number | null;
}
const usd = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 4 : 2 });
const fmtLiq = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}k`);
const execLegs = (r: Row) => r.dex.filter((d) => d.executable && !d.suspect);
export interface LoadRoutePreset { chain: 'base' | 'arbitrum'; token: string; buyDex: string; sellDex: string }

export function PriceBoard({ onLoadRoute }: { onLoadRoute?: (p: LoadRoutePreset) => void }) {
  const [chain, setChain] = useState<'base' | 'arbitrum'>('base');
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState<number | null>(null);

  useEffect(() => {
    let dead = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/price-board?chain=${chain}`);
        const json = (await res.json()) as { rows?: Row[]; error?: string };
        if (dead) return;
        if (!res.ok || !json.rows) throw new Error(json.error ?? 'Price board failed');
        setRows(json.rows.filter((r) => r.dex.length > 1 || r.cex.length > 0));
        setError(null);
        setUpdated(Date.now());
      } catch (e) {
        if (!dead) setError(e instanceof Error ? e.message : 'Price board failed');
      }
    };
    setRows([]);
    void load();
    const t = window.setInterval(load, 15000);
    return () => { dead = true; window.clearInterval(t); };
  }, [chain]);

  return (
    <section className="rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-sans text-xs font-semibold text-slate-200">Live DEX / CEX Price Board</span>
        <div className="flex items-center gap-2 text-[9px] text-slate-500">
          {updated ? new Date(updated).toLocaleTimeString() : 'loading...'}
          {(['base', 'arbitrum'] as const).map((c) => (
            <button key={c} onClick={() => setChain(c)}
              className={`rounded border px-2 py-0.5 ${chain === c ? 'border-emerald-500 text-emerald-400' : 'border-slate-700'}`}>
              {c === 'base' ? 'Base' : 'Arbitrum One'}
            </button>
          ))}
        </div>
      </div>
      {error && <div className="mb-1 text-[10px] text-red-400">{error}</div>}
      <div className="max-h-[220px] space-y-1.5 overflow-y-auto">
        {rows.map((r) => (
          <div key={r.token} className="rounded border border-slate-800 px-2 py-1">
            <div className="flex justify-between text-[10px]">
              <span className="font-semibold text-slate-200">{r.token}{onLoadRoute && execLegs(r).length > 1 && (
                <button type="button" className="ml-2 rounded border border-amber-400/40 px-1.5 text-[9px] text-amber-300"
                  onClick={() => onLoadRoute({ chain, token: r.token, buyDex: execLegs(r)[0].dex, sellDex: execLegs(r)[execLegs(r).length - 1].dex })}>
                  Load Route
                </button>
              )}</span>
              <span className="text-slate-400">
                DEX spread ${usd(r.dexSpreadUsd)} ({r.dexSpreadBps.toFixed(1)} bps)
                {r.dexVsCexBps !== null && ` | vs CEX ${r.dexVsCexBps.toFixed(1)} bps`}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap gap-1 text-[9px]">
              {r.dex.map((d) => (
                <span key={d.dex}
                  className={`rounded px-1.5 py-0.5 ${d.executable ? 'bg-emerald-900/40 text-emerald-300' : 'bg-slate-800 text-slate-400'} ${d.suspect ? 'line-through opacity-40' : ''}`}>
                  {d.dex} ${usd(d.onChainPriceUsd ?? d.priceUsd)} · {fmtLiq(d.liquidityUsd)}
                  {d.driftBps !== null && (
                    <span
                      className={Math.abs(d.driftBps) <= 25 ? 'ml-1 text-emerald-400' : 'ml-1 text-amber-400'}
                      title={`On-chain $${usd(d.onChainPriceUsd ?? 0)} (${d.driftBps.toFixed(1)} bps vs DexScreener)`}
                    >
                      {Math.abs(d.driftBps) <= 25 ? '✓' : '⚠'}
                    </span>
                  )}
                </span>
              ))}
              {r.cex.map((c) => (
                <span key={c.venue} className="rounded bg-amber-900/40 px-1.5 py-0.5 text-amber-300">
                  CEX {c.venue} ${usd(c.mid)}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1 text-[8px] text-slate-600">Green = executable. Grey = display only. Amber = CEX. Struck = suspect. ✓ = on-chain price verified.</div>
    </section>
  );
}
