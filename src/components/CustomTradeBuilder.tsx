import { useEffect, useMemo, useState } from 'react';
import type { ArbitrageOpportunity } from '../types/arbitrage.ts';
import type { LoadRoutePreset } from './PriceBoard.tsx';

interface Leg { dex: string; priceUsd: number; pairAddress: string; executable: boolean; suspect: boolean }
interface Row { token: string; dex: Leg[] }
interface Props {
  opportunities: ArbitrageOpportunity[];
  onSimulate: (opportunity: ArbitrageOpportunity, optimalLoanUsd: number) => void;
  preset?: (LoadRoutePreset & { nonce: number }) | null;
}

export function CustomTradeBuilder({ opportunities, onSimulate, preset }: Props) {
  const [open, setOpen] = useState(false);
  const [chain, setChain] = useState<'base' | 'arbitrum'>('base');
  const [rows, setRows] = useState<Row[]>([]);
  const [token, setToken] = useState('');
  const [buyDex, setBuyDex] = useState('');
  const [sellDex, setSellDex] = useState('');
  const [borrow, setBorrow] = useState('1000');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!preset) return;
    setOpen(true);
    setChain(preset.chain);
    setToken(preset.token);
    setBuyDex(preset.buyDex);
    setSellDex(preset.sellDex);
  }, [preset]);

  useEffect(() => {
    if (!open) return;
    let dead = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/price-board?chain=${chain}`);
        const json = (await res.json()) as { rows?: Row[]; error?: string };
        if (dead) return;
        if (!res.ok || !json.rows) throw new Error(json.error ?? 'Price fetch failed');
        setRows(json.rows);
        setError(null);
      } catch (e) {
        if (!dead) setError(e instanceof Error ? e.message : 'Price fetch failed');
      }
    };
    void load();
    const t = window.setInterval(load, 15000);
    return () => { dead = true; window.clearInterval(t); };
  }, [open, chain]);

  const templates = useMemo(
    () => opportunities.filter((o) => o.chainId === chain && o.dataSource !== 'demo'),
    [opportunities, chain]
  );
  const usable = rows.filter(
    (r) =>
      templates.some((t) => t.baseSymbol.toUpperCase() === r.token) &&
      r.dex.filter((d) => d.executable && !d.suspect).length >= 2
  );
  const row = usable.find((r) => r.token === token) ?? usable[0];
  const legs = row ? row.dex.filter((d) => d.executable && !d.suspect) : [];
  const buy = legs.find((d) => d.dex === buyDex) ?? legs[0];
  const sell = legs.find((d) => d.dex === sellDex) ?? legs[legs.length - 1];
  const tpl = row ? templates.find((t) => t.baseSymbol.toUpperCase() === row.token) : undefined;
  const loan = Number(borrow);
  const bps = buy && sell && buy.priceUsd > 0 ? ((sell.priceUsd - buy.priceUsd) / buy.priceUsd) * 10000 : 0;
  const gross = Number.isFinite(loan) ? (loan * bps) / 10000 : 0;
  const fees = tpl
    ? (loan * tpl.flashLoanFeeBps) / 10000 +
      (tpl.optimalBorrowUsd > 0 ? (tpl.dexFeesUsd * loan) / tpl.optimalBorrowUsd : 0) +
      tpl.estGasUsd
    : 0;
  const net = gross - fees;
  const canRun = Boolean(tpl && buy && sell && buy.dex !== sell.dex && loan >= 10);

  const run = () => {
    if (!tpl || !buy || !sell) return;
    onSimulate(
      {
        ...tpl,
        id: `custom-${chain}-${tpl.baseSymbol}-${Date.now()}`,
        buyDex: buy.dex,
        sellDex: sell.dex,
        buyPriceUsd: buy.priceUsd,
        sellPriceUsd: sell.priceUsd,
        buyPairAddress: buy.pairAddress,
        sellPairAddress: sell.pairAddress,
        grossSpreadBps: bps,
        optimalBorrowUsd: loan,
        safetyNotes: [...tpl.safetyNotes, 'Custom Trade Builder route'],
      },
      loan
    );
  };

  const sel = 'mt-0.5 h-7 w-full rounded border border-slate-700 bg-[#090D16] px-1 text-[10px] text-slate-100 outline-none focus:border-amber-400';
  return (
    <section className="rounded-md border border-slate-800 bg-[#0F1622]">
      <button type="button" onClick={() => setOpen((v) => !v)}
        className="flex h-9 w-full items-center justify-between px-3 font-sans font-semibold text-slate-200">
        <span>Custom Trade Builder</span><span className="text-slate-500">{open ? '-' : '+'}</span>
      </button>
      {open && (
        <div className="space-y-2 border-t border-slate-800 px-3 py-2.5">
          {error && <div className="text-[10px] text-red-400">{error}</div>}
          <div className="grid grid-cols-2 gap-1.5 lg:grid-cols-5">
            <div><label className="block text-[8px] text-slate-500">Chain</label>
              <select value={chain} onChange={(e) => setChain(e.target.value as 'base' | 'arbitrum')} className={sel}>
                <option value="base">Base</option><option value="arbitrum">Arbitrum One</option>
              </select></div>
            <div><label className="block text-[8px] text-slate-500">Token (vs USD/WETH quote)</label>
              <select value={row?.token ?? ''} onChange={(e) => setToken(e.target.value)} className={sel}>
                {usable.map((r) => <option key={r.token} value={r.token}>{r.token}</option>)}
              </select></div>
            <div><label className="block text-[8px] text-slate-500">Borrow ($)</label>
              <input type="number" min={10} step={50} value={borrow} onChange={(e) => setBorrow(e.target.value)} className={sel} /></div>
            <div><label className="block text-[8px] text-slate-500">Buy DEX</label>
              <select value={buy?.dex ?? ''} onChange={(e) => setBuyDex(e.target.value)} className={sel}>
                {legs.map((d) => <option key={d.dex} value={d.dex}>{d.dex} · ${d.priceUsd.toFixed(4)}</option>)}
              </select></div>
            <div><label className="block text-[8px] text-slate-500">Sell DEX</label>
              <select value={sell?.dex ?? ''} onChange={(e) => setSellDex(e.target.value)} className={sel}>
                {legs.map((d) => <option key={d.dex} value={d.dex}>{d.dex} · ${d.priceUsd.toFixed(4)}</option>)}
              </select></div>
          </div>
          {usable.length === 0 && <div className="text-[10px] text-slate-500">No pair on this chain has a live scanner route plus 2+ executable DEX prices right now.</div>}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2 text-[10px]">
            <span className="text-slate-400">Spread {bps.toFixed(1)} bps · Gross ${gross.toFixed(2)} · Fees+gas ${fees.toFixed(2)} · Net before slippage <span className={net > 0 ? 'text-emerald-400' : 'text-red-400'}>${net.toFixed(2)}</span></span>
            <button type="button" disabled={!canRun} onClick={run}
              className="h-8 rounded vektor-tricolor-btn px-3 font-sans disabled:opacity-40">Simulate this custom route</button>
          </div>
        </div>
      )}
    </section>
  );
}
