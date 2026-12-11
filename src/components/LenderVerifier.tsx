import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { ChainKey, LiveLenderItem, LiveLenderReport } from '../types/arbitrage.ts';
import { readApiJson } from '../lib/apiResponse.ts';

type SelectedLender = 'balancer' | 'aave' | 'uniswap';

const PROVIDER_BY_SELECTION: Record<SelectedLender, LiveLenderItem['provider']> = {
  balancer: 'balancer_v2',
  aave: 'aave_v3',
  uniswap: 'uniswap_v3',
};

const SELECTION_BY_PROVIDER: Record<LiveLenderItem['provider'], SelectedLender> = {
  balancer_v2: 'balancer',
  aave_v3: 'aave',
  uniswap_v3: 'uniswap',
};

interface SimulateWithLenderRequest {
  chainId: ChainKey;
  lender: SelectedLender;
  asset: {
    address: string;
    symbol: string;
    decimals: number;
    priceUsd: number;
  };
  loanAmount: number;
}

interface Props {
  onSimulateWithLender: (request: SimulateWithLenderRequest) => void;
}

const CHAIN_OPTIONS: Array<{ key: ChainKey; name: string; explorer: string }> = [
  { key: 'ethereum', name: 'Ethereum Mainnet', explorer: 'https://etherscan.io/address/' },
  { key: 'arbitrum', name: 'Arbitrum One', explorer: 'https://arbiscan.io/address/' },
  { key: 'base', name: 'Base', explorer: 'https://basescan.org/address/' },
  { key: 'optimism', name: 'Optimism', explorer: 'https://optimistic.etherscan.io/address/' },
  { key: 'polygon', name: 'Polygon PoS', explorer: 'https://polygonscan.com/address/' },
  { key: 'bsc', name: 'BNB Smart Chain', explorer: 'https://bscscan.com/address/' },
  { key: 'avalanche', name: 'Avalanche C-Chain', explorer: 'https://snowtrace.io/address/' },
  { key: 'celo', name: 'Celo', explorer: 'https://celoscan.io/address/' },
  { key: 'linea', name: 'Linea', explorer: 'https://lineascan.build/address/' },
  { key: 'zksync', name: 'zkSync Era', explorer: 'https://explorer.zksync.io/address/' },
  { key: 'sonic', name: 'Sonic', explorer: 'https://sonicscan.org/address/' },
  { key: 'unichain', name: 'Unichain', explorer: 'https://uniscan.xyz/address/' },
  { key: 'world', name: 'World Chain', explorer: 'https://worldscan.org/address/' },
  { key: 'xlayer', name: 'X Layer', explorer: 'https://www.oklink.com/xlayer/address/' },
  { key: 'ink', name: 'Ink', explorer: 'https://explorer.inkonchain.com/address/' },
];

function bestVerifiedLender(
  report: LiveLenderReport,
  loanSize: number
): SelectedLender | null {
  const requestedLoanUsd = loanSize * report.assetPriceUsd;
  const verifiedLenders = report.lenders
    .filter((lender) => lender.status === 'verified' && lender.feeBps !== null)
    .sort(
      (a, b) =>
        (a.feeBps ?? Number.POSITIVE_INFINITY) - (b.feeBps ?? Number.POSITIVE_INFINITY) ||
        (b.availableLiquidityUsd ?? 0) - (a.availableLiquidityUsd ?? 0)
    );
  const sufficientLender = verifiedLenders.find(
    (lender) =>
      lender.availableLiquidityUsd !== null &&
      lender.availableLiquidityUsd >= requestedLoanUsd
  );
  const bestLender = sufficientLender ?? verifiedLenders[0];
  return bestLender ? SELECTION_BY_PROVIDER[bestLender.provider] : null;
}

function LenderStatusText({ status }: { status: LiveLenderItem['status'] }) {
  switch (status) {
    case 'verified':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>VERIFIED ON-CHAIN</span>
        </span>
      );
    case 'insufficient_liquidity':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>LOW LIQUIDITY</span>
        </span>
      );
    case 'inactive_or_paused':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 dark:text-red-400">
          <XCircle className="w-3.5 h-3.5" />
          <span>INACTIVE / PAUSED</span>
        </span>
      );
    case 'unconfigured':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
          <span>NOT DEPLOYED</span>
        </span>
      );
    case 'rpc_error':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>RPC UNVERIFIED</span>
        </span>
      );
  }
}

export function LenderVerifier({ onSimulateWithLender }: Props) {
  const [chainId, setChainId] = useState<ChainKey>('arbitrum');
  const [customAsset, setCustomAsset] = useState<string>('');
  const [customSymbol, setCustomSymbol] = useState<string>('');
  const [report, setReport] = useState<LiveLenderReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [loanSize, setLoanSize] = useState<number>(50);
  const [selectedLender, setSelectedLender] = useState<SelectedLender>('balancer');
  const [verificationOpen, setVerificationOpen] = useState<boolean>(false);

  const explorerBase =
    CHAIN_OPTIONS.find((c) => c.key === chainId)?.explorer ?? 'https://etherscan.io/address/';

  const runVerification = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ chainId });
      if (customAsset.trim()) qs.set('assetAddress', customAsset.trim());
      if (customSymbol.trim()) qs.set('assetSymbol', customSymbol.trim());
      const res = await fetch(`/api/lenders/verify?${qs.toString()}`);
      const json = await readApiJson<LiveLenderReport>(res, '/api/lenders/verify');
      setReport(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lender verification failed');
    } finally {
      setLoading(false);
    }
  }, [chainId, customAsset, customSymbol]);

  useEffect(() => {
    runVerification();
  }, [runVerification]);

  useEffect(() => {
    if (!report || report.chainId !== chainId) return;
    const bestLender = bestVerifiedLender(report, loanSize);
    if (bestLender) setSelectedLender(bestLender);
  }, [chainId, loanSize, report]);

  const currentReport = report?.chainId === chainId ? report : null;
  const selectedProvider = PROVIDER_BY_SELECTION[selectedLender];
  const selectedLenderReport =
    currentReport?.lenders.find((lender) => lender.provider === selectedProvider) ?? null;
  const simulateWithLender = (lender: SelectedLender) => {
    if (!currentReport) return;
    setSelectedLender(lender);
    onSimulateWithLender({
      chainId,
      lender,
      asset: {
        address: currentReport.assetAddress,
        symbol: currentReport.assetSymbol,
        decimals: currentReport.assetDecimals,
        priceUsd: currentReport.assetPriceUsd,
      },
      loanAmount: loanSize,
    });
  };

  return (
    <div className="space-y-3 font-mono">
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-sans font-semibold text-slate-900 dark:text-slate-100">
            Live Lenders
          </h2>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
            Which flash-loan source is cheapest for the size you need, verified on-chain at a pinned block.
          </p>
        </div>

        <button
          type="button"
          onClick={runVerification}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-sans font-semibold rounded-md bg-cyan-400 text-slate-950 hover:bg-cyan-300 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap self-start"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Verifying...' : 'Re-verify'}</span>
        </button>
      </div>

      {/* Network and loan controls */}
      <div className="rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[9px] text-slate-500">Network</span>
          {report && <span className="text-[9px] text-slate-500">Verified <strong className="text-slate-300">{Math.max(1, Math.floor((Date.now() - report.checkedAt) / 1000))}s ago</strong> · block <strong className="text-slate-300">{report.blockNumber.toLocaleString()}</strong></span>}
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
            {CHAIN_OPTIONS.slice(0, 5).map((chain) => (
              <button key={chain.key} type="button" onClick={() => { setChainId(chain.key); setCustomAsset(''); setCustomSymbol(''); setReport(null); setSelectedLender('balancer'); }} className={`rounded px-2 py-1 text-[10px] whitespace-nowrap ${chainId === chain.key ? 'border border-slate-600 bg-slate-700/80 text-slate-100' : 'text-slate-500'}`}>{chain.name.replace(' Mainnet', '').replace(' C-Chain', '').replace(' PoS', '')}</button>
            ))}
            <button type="button" className="rounded px-2 py-1 text-[10px] text-slate-500">+10 more</button>
          </div>
          <div className="hidden sm:flex items-center gap-1">
            {[10, 50, 100, 500, 15000].map((size) => (
              <button key={size} type="button" onClick={() => setLoanSize(size)} className={`rounded px-2 py-1 text-[10px] ${loanSize === size ? 'bg-slate-600 text-slate-100' : 'text-slate-500'}`}>{size.toLocaleString()}</button>
            ))}
          </div>
          {report && <div className="shrink-0 text-right"><span className="block text-[9px] text-slate-500">Asset</span><span className="text-slate-300">{report.assetSymbol} · ${report.assetPriceUsd.toLocaleString()}</span><span className="block max-w-[180px] truncate text-[9px] text-slate-600">{report.assetAddress}</span></div>}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Pinned Snapshot Metadata Strip */}
      {currentReport && (
        <div className="flex items-center justify-between rounded-md border border-emerald-500/20 bg-emerald-500/[0.08] px-3 py-2 text-[10px] text-emerald-300">
          <span>
            ✓&nbsp; {selectedLenderReport?.providerLabel ?? 'No verified lender selected'}
            &nbsp;·&nbsp; Fee {selectedLenderReport?.feeBps !== null && selectedLenderReport?.feeBps !== undefined ? `${selectedLenderReport.feeBps} bps` : '—'}
            &nbsp;·&nbsp; Available {selectedLenderReport?.availableLiquidityUsd != null ? `$${selectedLenderReport.availableLiquidityUsd.toLocaleString()}` : '—'}
            &nbsp;·&nbsp; Request {loanSize.toLocaleString()} {currentReport.assetSymbol}
          </span>
          <button
            type="button"
            disabled={!selectedLenderReport}
            onClick={() => simulateWithLender(selectedLender)}
            className="shrink-0 text-cyan-400 hover:underline disabled:opacity-50"
          >
            Simulate with this lender →
          </button>
        </div>
      )}

      {/* Three Lender Verification Panels */}
      {currentReport && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {currentReport.lenders.map((lender) => {
            const lenderSelection = SELECTION_BY_PROVIDER[lender.provider];
            const isSelected = selectedLender === lenderSelection;
            return (
            <div
              key={lender.provider}
              className={`relative bg-[#0F1622] border rounded-md p-3 flex flex-col justify-between space-y-3 cursor-pointer ${isSelected ? 'border-cyan-400/70 shadow-[0_0_0_1px_rgba(34,211,238,0.2)]' : 'border-slate-800'}`}
            >
              <button
                type="button"
                aria-label={`Select ${lender.providerLabel}`}
                aria-pressed={isSelected}
                onClick={() => setSelectedLender(lenderSelection)}
                className="absolute inset-0 z-0 rounded-md cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
              />
              <div className="relative z-10 space-y-3 pointer-events-none">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-sans font-semibold text-slate-100">
                        {lender.providerLabel}
                      </h3>
                      {isSelected && <span className="rounded border border-cyan-400/30 bg-cyan-400/10 px-1.5 py-0.5 text-[8px] text-cyan-300">Selected</span>}
                    </div>
                    <LenderStatusText status={lender.status} />
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Live Fee</div>
                    <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {lender.feePctLabel}
                    </div>
                  </div>
                </div>

                <div className="pt-2">
                  <div className="mb-1 flex justify-between text-[9px] text-slate-500"><span>Available liquidity</span><span className="text-slate-300">${lender.availableLiquidityUsd != null ? lender.availableLiquidityUsd.toLocaleString(undefined, { maximumFractionDigits: 0 }) : '—'}</span></div>
                  <div className="h-1.5 overflow-hidden rounded bg-slate-800"><div className="h-full rounded bg-cyan-400" style={{ width: `${lender.availableLiquidityUsd ? Math.max(12, Math.min(100, lender.availableLiquidityUsd / 250000)) : 5}%` }} /></div>
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Available Liquidity</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                      {lender.availableLiquidityUsd != null
                        ? `$${lender.availableLiquidityUsd.toLocaleString()}`
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Token Balance</span>
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {lender.availableLiquidityTokens != null
                        ? `${lender.availableLiquidityTokens.toLocaleString()} ${report.assetSymbol}`
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Contract</span>
                    {lender.contractAddress !== '0x0000000000000000000000000000000000000000' ? (
                      <a
                        href={`${explorerBase}${lender.contractAddress}`}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(event) => event.stopPropagation()}
                        className="pointer-events-auto inline-flex items-center gap-1 font-mono text-sky-600 dark:text-sky-400 hover:underline"
                      >
                        <span>
                          {lender.contractAddress.slice(0, 6)}...{lender.contractAddress.slice(-4)}
                        </span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span className="font-mono text-slate-400">Unconfigured</span>
                    )}
                  </div>
                  {lender.detailAddress && (
                    <div className="flex justify-between">
                      <span className="text-slate-500 dark:text-slate-400">
                        {lender.detailAddressLabel}
                      </span>
                      <span className="font-mono text-slate-600 dark:text-slate-300">
                        {lender.detailAddress.slice(0, 6)}...{lender.detailAddress.slice(-4)}
                      </span>
                    </div>
                  )}
                </div>

                {/* Aave Reserve Bitmap Flags */}
                {lender.provider === 'aave_v3' && lender.reserveActive !== null && (
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Reserve Active</span>
                      <span className={lender.reserveActive ? 'text-emerald-500 font-semibold' : 'text-red-500 font-semibold'}>
                        {lender.reserveActive ? 'YES' : 'NO'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Flash Enabled</span>
                      <span className={lender.flashLoanEnabled ? 'text-emerald-500 font-semibold' : 'text-red-500 font-semibold'}>
                        {lender.flashLoanEnabled ? 'YES' : 'NO'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Frozen</span>
                      <span className={!lender.reserveFrozen ? 'text-emerald-500 font-semibold' : 'text-amber-500 font-semibold'}>
                        {lender.reserveFrozen ? 'YES' : 'NO'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Paused</span>
                      <span className={!lender.reservePaused ? 'text-emerald-500 font-semibold' : 'text-red-500 font-semibold'}>
                        {lender.reservePaused ? 'YES' : 'NO'}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <div className="relative z-10 border-t border-slate-800 pt-2 pointer-events-none">
                <div className="flex items-center justify-between gap-2">
                  <button type="button" onClick={() => setVerificationOpen((open) => !open)} className="pointer-events-auto flex items-center gap-1 text-[10px] text-slate-400">
                    <ChevronDown className={`h-3 w-3 transition-transform ${verificationOpen ? 'rotate-180' : ''}`} />
                    <span>How this was verified</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => simulateWithLender(lenderSelection)}
                    className="pointer-events-auto shrink-0 rounded bg-cyan-400 px-2 py-1 text-[9px] font-bold text-slate-950 hover:bg-cyan-300"
                  >
                    Simulate
                  </button>
                </div>
                {verificationOpen && (
                  <div className="mt-2 space-y-1 text-[9px] leading-relaxed text-slate-500">
                    {lender.notes.map((note, index) => <p key={index}>{note}</p>)}
                  </div>
                )}
              </div>
            </div>
            );
          })}
        </div>
      )}

    </div>
  );
}
