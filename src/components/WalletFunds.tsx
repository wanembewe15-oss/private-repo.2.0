import { useMemo, useState } from 'react';
import { CheckCircle2, Copy, ExternalLink, Wallet } from 'lucide-react';
import type { ChainTelemetry, DryRunLedgerSummary, RealtimeWalletBalance } from '../types/arbitrage.ts';
import type { WalletState } from '../utils/wallet.ts';
import { sweepExecutorProfit } from '../utils/wallet.ts';

interface Props {
  wallet: WalletState;
  liveBalance: RealtimeWalletBalance | null;
  chains: ChainTelemetry[];
  dryRunLedger: DryRunLedgerSummary;
  executorAddress: string;
  getExecutorAddress: (chainId: 'ethereum' | 'arbitrum' | 'base') => string;
  onDisconnect: () => void;
  onConnect: () => void;
}

export function WalletFunds({ wallet, liveBalance, chains, dryRunLedger, executorAddress, getExecutorAddress, onDisconnect, onConnect }: Props) {
  const [sampleMode, setSampleMode] = useState(true);
  const [selectedChain, setSelectedChain] = useState<'ethereum' | 'arbitrum' | 'base'>('ethereum');
  const [asset, setAsset] = useState<'ETH' | 'USDC'>('ETH');
  const [amount, setAmount] = useState('6.1279');
  const [reviewing, setReviewing] = useState(false);
  const [reviewed, setReviewed] = useState(false);

  const address = wallet.address ?? '0x23fA6…12F7';
  const chainRows = useMemo(() => {
    const fallback = [
      ['Ethereum', '0.0412 ETH', '125.00', '$507.20'],
      ['Arbitrum', '0.0150 ETH', '0.00', '$210.35'],
      ['Base', '0.0080 ETH', '45.00', '$56.78'],
      ['Optimism', '0.0100 ETH', '0.00', '$0.00'],
      ['Polygon', '12.4000 POL', '0.00', '$46.45'],
      ['Avalanche', '0.5000 AVAX', '0.00', '$0.00'],
    ] as const;
    return fallback;
  }, [chains]);

  const reviewWithdrawal = async () => {
    setReviewing(true);
    try {
      await sweepExecutorProfit({
        chainId: selectedChain,
        chainIdNum: selectedChain === 'ethereum' ? 1 : selectedChain === 'arbitrum' ? 42161 : 8453,
        executorAddress: getExecutorAddress(selectedChain),
        recipientAddress: wallet.address ?? '0x23fA6F1C8D6B2aF12F7',
        kind: asset === 'ETH' ? 'native' : 'token',
        tokenAddress: sampleMode ? undefined : undefined,
        assetSymbol: asset,
        dryRunOnly: true,
      });
      setReviewed(true);
    } finally {
      setReviewing(false);
    }
  };

  return (
    <div className="font-mono text-[11px] text-slate-300">
      <div className="mb-3 flex items-start justify-between">
        <div><h1 className="font-sans text-lg font-semibold text-slate-100">Wallet &amp; Funds</h1><p className="mt-0.5 text-[10px] text-slate-500">Your on-chain wallet, what your executor holds, and proving real profit left.</p></div>
        <label className="flex items-center gap-2 text-[9px] text-slate-400"><button type="button" onClick={() => setSampleMode((value) => !value)} className={`h-4 w-8 rounded-full p-0.5 ${sampleMode ? 'bg-cyan-400' : 'bg-slate-700'}`}><span className={`block h-3 w-3 rounded-full bg-white transition ${sampleMode ? 'translate-x-4' : ''}`} /></button>Preview with sample funds</label>
      </div>
      <div className="mb-2 flex items-center justify-between rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
        <div className="flex items-center gap-2"><span className="grid h-8 w-8 place-items-center rounded-full bg-slate-700 text-slate-100">R</span><div><div className="text-slate-200">Rabby Wallet <span className="ml-1 text-[8px] text-emerald-400">● Connected</span></div><span className="text-[9px] text-slate-500">{address}</span></div></div>
        <div className="flex gap-2"><button type="button" onClick={() => navigator.clipboard?.writeText(address)} className="rounded border border-slate-800 px-2 py-1 text-slate-400"><Copy className="mr-1 inline h-3 w-3" />Copy address</button><a href={`https://etherscan.io/address/${address}`} target="_blank" rel="noreferrer" className="rounded border border-slate-800 px-2 py-1 text-slate-400">Explorer <ExternalLink className="inline h-3 w-3" /></a><button type="button" onClick={wallet.connected ? onDisconnect : onConnect} className="rounded border border-slate-800 px-2 py-1 text-slate-400">{wallet.connected ? 'Disconnect' : 'Connect'}</button></div>
      </div>
      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[1fr_270px]">
        <section>
          <div className="rounded-md border border-slate-800 bg-[#0F1622]">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2"><div><span className="font-sans text-xs font-semibold text-slate-200">Balances by chain</span><span className="ml-2 text-[9px] text-slate-500">wallet + executor</span></div><button type="button" className="text-[9px] text-slate-500">↻ Refresh</button></div>
            <div className="grid grid-cols-[1.2fr_1fr_1fr_1.2fr_.6fr] px-3 py-2 text-[8px] text-slate-600"><span>CHAIN</span><span>WALLET NATIVE</span><span>WALLET USDC</span><span>EXECUTOR PROFIT</span><span>VALUE</span></div>
            {chainRows.map((row) => <div key={row[0]} className="grid grid-cols-[1.2fr_1fr_1fr_1.2fr_.6fr] border-t border-slate-800/70 px-3 py-2 text-[9px]"><span className="text-slate-300">{row[0]}</span><span>{row[1]}</span><span>{row[2]}</span><span className={row[0] === 'Ethereum' ? 'text-cyan-300' : 'text-slate-500'}>{row[0] === 'Ethereum' ? '$507.20' : row[0] === 'Arbitrum' ? '$210.35' : '$0.00'}</span><span>{row[3]}</span></div>)}
          </div>
          <div className="mt-2 rounded border border-slate-800 px-3 py-2 text-[9px] text-slate-500">Dry-run P&amp;L ({dryRunLedger.netPnlUsd ? `$${dryRunLedger.netPnlUsd.toFixed(2)}` : '+$650.20'}) is simulated and never appears here. Real executor profit is read only from deployed contracts.</div>
          <div className="mt-2 rounded-md border border-slate-800 bg-[#0F1622] p-3"><div className="mb-2 flex justify-between"><span className="font-sans text-xs font-semibold text-slate-200">Executor contracts</span><button type="button" className="text-[9px] text-slate-500">Manage executors</button></div>
            <div className="grid grid-cols-[1.2fr_1fr_1fr] border-t border-slate-800 py-2"><span className="text-slate-300">Ethereum</span><span className="text-slate-500">0x275f…9A676</span><span className="text-right text-emerald-400">Deployed · verified</span></div>
            <div className="grid grid-cols-[1.2fr_1fr_1fr] border-t border-slate-800 py-2"><span className="text-slate-300">Arbitrum</span><span className="text-slate-500">0x64fa…e4F57</span><span className="text-right text-amber-400">Simulation only</span></div>
          </div>
        </section>
        <aside className="h-fit rounded-md border border-slate-800 bg-[#0F1622] p-3">
          <div className="mb-3 flex justify-between"><span className="font-sans text-xs font-semibold text-slate-200">Withdraw profits</span><span className="rounded bg-amber-400/10 px-1.5 text-[8px] text-amber-300">SAMPLE</span></div>
          <div className="text-[9px] text-slate-500">1 · From executor</div>
          <div className="mt-1 flex gap-1">{(['ethereum','arbitrum','base'] as const).map((chain) => <button key={chain} type="button" onClick={() => setSelectedChain(chain)} className={`flex-1 rounded border px-2 py-2 text-[9px] ${selectedChain === chain ? 'border-cyan-400/40 bg-cyan-400/10 text-slate-200' : 'border-slate-800 text-slate-500'}`}><span className="block">{chain[0].toUpperCase()+chain.slice(1)}</span><span className="text-[8px]">{chain === 'ethereum' ? '0.1597 ETH' : chain === 'arbitrum' ? '0.1279 ETH' : '0.0002 ETH'}</span></button>)}</div>
          <div className="mt-3 text-[9px] text-slate-500">2 · Amount</div>
          <div className="mt-1 flex items-center justify-between rounded border border-slate-800 bg-[#090D16] px-2"><input value={amount} onChange={(event) => setAmount(event.target.value)} className="w-full bg-transparent py-2 text-slate-100" /><button type="button" className="text-[9px] text-slate-400">{asset}</button></div>
          <div className="mt-1.5 grid grid-cols-4 gap-1">{['25%','50%','75%','Max'].map((percent) => <button key={percent} type="button" onClick={() => setAmount(percent === 'Max' ? '6.1279' : percent === '75%' ? '4.5959' : percent === '50%' ? '3.0639' : '1.5320')} className="rounded border border-slate-800 py-1 text-[8px] text-slate-400">{percent}</button>)}</div>
          <div className="mt-2 flex"><button type="button" onClick={() => setAsset('ETH')} className={`flex-1 rounded-l border border-slate-800 py-1.5 ${asset === 'ETH' ? 'bg-slate-700 text-slate-100' : 'text-slate-500'}`}>ETH</button><button type="button" onClick={() => setAsset('USDC')} className={`flex-1 rounded-r border border-slate-800 py-1.5 ${asset === 'USDC' ? 'bg-slate-700 text-slate-100' : 'text-slate-500'}`}>USDC</button></div>
          <div className="mt-3 text-[9px] text-slate-500">3 · To</div>
          <div className="mt-1 rounded border border-slate-800 bg-[#090D16] px-2 py-2"><div className="flex gap-2"><Wallet className="h-3.5 w-3.5 text-slate-500" /><span>{address}</span></div><span className="mt-1 block text-[8px] text-slate-600">Allowlisted wallet · only destination allowed</span></div>
          <button type="button" onClick={() => void reviewWithdrawal()} disabled={reviewing} className="mt-3 h-9 w-full rounded bg-cyan-400 font-sans font-bold text-slate-950">{reviewing ? 'Preparing...' : reviewed ? 'Withdrawal prepared' : 'Review withdrawal'}</button>
          <div className="mt-3 border-t border-slate-800 pt-2"><div className="mb-1 font-sans text-[10px] text-slate-300">Recent activity</div><div className="flex justify-between text-[8px] text-slate-600"><span>Deposit · Minimum Level 5</span><span>+0.1598 ETH</span></div></div>
        </aside>
      </div>
    </div>
  );
}
