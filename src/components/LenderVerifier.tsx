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

export interface LenderSimulatePayload {
  chainId: ChainKey;
  lender: "aave_v3" | "balancer_v2" | "uniswap_v3";
  assetSymbol: string;
  assetAddress: string;
  assetPriceUsd: number;
  loanSizeTokens: number;
}

export function LenderVerifier({ onSimulateWithLender }: { onSimulateWithLender?: (payload: LenderSimulatePayload) => void }) {
  const [chainId, setChainId] = useState<ChainKey>('arbitrum');
  const [customAsset, setCustomAsset] = useState<string>('');
  const [customSymbol, setCustomSymbol] = useState<string>('');
  const [report, setReport] = useState<LiveLenderReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [loanSize, setLoanSize] = useState<number>(50);
  const [selectedLender, setSelectedLender] = useState<"aave_v3" | "balancer_v2" | "uniswap_v3">("balancer_v2");
  const [verificationOpen, setVerificationOpen] = useState<boolean>(false);
  const [showAllChains, setShowAllChains] = useState<boolean>(false);
  const [showCustomAsset, setShowCustomAsset] = useState<boolean>(false);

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

  const displayedChains = showAllChains ? CHAIN_OPTIONS : CHAIN_OPTIONS.slice(0, 5);
  const recommendedLender =
    report?.lenders.find((l) => l.provider === 'balancer_v2' && l.status === 'verified') ??
    report?.lenders.find((l) => l.status === 'verified') ??
    report?.lenders[0];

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

        <div className="flex items-center gap-2 self-start">
          <button
            type="button"
            onClick={() => setShowCustomAsset((prev) => !prev)}
            className={`px-2.5 py-1.5 text-[10px] rounded-md border cursor-pointer ${showCustomAsset ? 'vektor-tricolor-pill text-amber-200 font-semibold' : 'border-slate-800 bg-[#0F1622] text-slate-300 hover:border-slate-700'}`}
          >
            {showCustomAsset ? 'Hide custom asset' : 'Custom token'}
          </button>
          <button
            type="button"
            onClick={runVerification}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-sans rounded-md vektor-tricolor-btn disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Verifying...' : 'Re-verify'}</span>
          </button>
        </div>
      </div>

      {/* Network and loan controls */}
      <div className="rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[9px] text-slate-500">Network</span>
          {report && <span className="text-[9px] text-slate-500">Verified <strong className="text-slate-300">{Math.max(1, Math.floor((Date.now() - report.checkedAt) / 1000))}s ago</strong> · block <strong className="text-slate-300">{report.blockNumber.toLocaleString()}</strong></span>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1">
            {displayedChains.map((chain) => (
              <button key={chain.key} type="button" onClick={() => { setChainId(chain.key); setCustomAsset(''); setCustomSymbol(''); }} className={`rounded px-2 py-1 text-[10px] whitespace-nowrap cursor-pointer border ${chainId === chain.key ? 'vektor-tricolor-pill text-amber-200 font-semibold' : 'border-transparent text-slate-400 hover:text-slate-200'}`}>{chain.name.replace(' Mainnet', '').replace(' C-Chain', '').replace(' PoS', '')}</button>
            ))}
            <button type="button" onClick={() => setShowAllChains((prev) => !prev)} className="rounded border border-amber-400/35 px-2 py-1 text-[10px] text-amber-300 hover:border-emerald-400/50 cursor-pointer">
              {showAllChains ? 'Show fewer' : `+${CHAIN_OPTIONS.length - 5} more`}
            </button>
          </div>
          <div className="flex items-center gap-1">
            {[10, 50, 100, 500, 15000].map((size) => (
              <button key={size} type="button" onClick={() => setLoanSize(size)} className={`rounded px-2 py-1 text-[10px] cursor-pointer border ${loanSize === size ? 'vektor-tricolor-pill text-amber-200 font-semibold' : 'border-transparent text-slate-400 hover:text-slate-200'}`}>{size.toLocaleString()}</button>
            ))}
          </div>
          {report && <div className="shrink-0 text-right"><span className="block text-[9px] text-slate-500">Asset</span><span className="text-slate-300">{report.assetSymbol} · ${report.assetPriceUsd.toLocaleString()}</span><span className="block max-w-[180px] truncate text-[9px] text-slate-600">{report.assetAddress}</span></div>}
        </div>
        {showCustomAsset && (
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px_auto] gap-2 border-t border-slate-800 pt-2">
            <input
              type="text"
              value={customAsset}
              onChange={(e) => setCustomAsset(e.target.value)}
              placeholder="Custom ERC-20 address (0x...)"
              className="rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-[10px] text-slate-200"
            />
            <input
              type="text"
              value={customSymbol}
              onChange={(e) => setCustomSymbol(e.target.value.toUpperCase())}
              placeholder="Symbol (e.g. WBTC)"
              className="rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-[10px] text-slate-200"
            />
            <button
              type="button"
              onClick={() => void runVerification()}
              disabled={loading}
              className="rounded vektor-tricolor-btn px-3 py-1.5 font-sans text-[10px] cursor-pointer disabled:opacity-50"
            >
              Verify token
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Pinned Snapshot Metadata Strip */}
      {report && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/20 bg-emerald-500/[0.08] px-3 py-2 text-[10px] text-emerald-300">
          <span>
            ✓&nbsp; Recommended: {recommendedLender?.providerLabel ?? 'Balancer V2 Vault'} ({recommendedLender?.feePctLabel ?? '0.00%'}) for {loanSize.toLocaleString()} {report.assetSymbol}
          </span>
          <button
            type="button"
            onClick={() => {
              const target = (recommendedLender?.provider ?? selectedLender) as "aave_v3" | "balancer_v2" | "uniswap_v3";
              setSelectedLender(target);
              onSimulateWithLender?.({
                chainId,
                lender: target,
                assetSymbol: report.assetSymbol,
                assetAddress: report.assetAddress,
                assetPriceUsd: report.assetPriceUsd,
                loanSizeTokens: loanSize,
              });
            }}
            className="shrink-0 font-semibold text-amber-300 hover:underline cursor-pointer"
          >
            Simulate with this lender →
          </button>
        </div>
      )}

      {/* Three Lender Verification Panels */}
      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {report.lenders.map((lender) => (
            <div
              key={lender.provider}
              onClick={() => setSelectedLender(lender.provider as "aave_v3" | "balancer_v2" | "uniswap_v3")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setSelectedLender(lender.provider as "aave_v3" | "balancer_v2" | "uniswap_v3"); }}
              className={`bg-[#0F1622] border rounded-md p-3 flex flex-col justify-between space-y-3 cursor-pointer transition-colors ${selectedLender === lender.provider ? 'border-amber-400 ring-1 ring-amber-400/35' : 'border-slate-800 hover:border-slate-700'}`}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-sans font-semibold text-slate-100">
                        {lender.providerLabel}
                      </h3>
                      {selectedLender === lender.provider && <span className="rounded border border-amber-400/40 bg-amber-400/15 px-1.5 py-0.5 text-[8px] font-semibold text-amber-300">SELECTED</span>}
                      {lender.provider === 'balancer_v2' && <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[8px] text-slate-300">0 BPS FEE</span>}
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
                  <div className="h-1.5 overflow-hidden rounded bg-slate-800"><div className="h-full rounded bg-gradient-to-r from-red-400 via-amber-400 to-emerald-400" style={{ width: `${lender.availableLiquidityUsd ? Math.max(12, Math.min(100, lender.availableLiquidityUsd / 250000)) : 5}%` }} /></div>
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
                        className="inline-flex items-center gap-1 font-mono text-amber-500 dark:text-amber-300 hover:underline"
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

              <div className="pt-2 border-t border-slate-800 space-y-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const p = lender.provider as "aave_v3" | "balancer_v2" | "uniswap_v3";
                    setSelectedLender(p);
                    onSimulateWithLender?.({
                      chainId,
                      lender: p,
                      assetSymbol: report.assetSymbol,
                      assetAddress: report.assetAddress,
                      assetPriceUsd: report.assetPriceUsd,
                      loanSizeTokens: loanSize,
                    });
                  }}
                  className={`w-full rounded px-2.5 py-1.5 text-[11px] font-sans transition-colors cursor-pointer ${selectedLender === lender.provider ? "vektor-tricolor-btn" : "border border-slate-700 bg-slate-800/70 text-slate-200 hover:border-amber-400/50"}`}
                >
                  Simulate with {lender.providerLabel} →
                </button>
                <button type="button" onClick={(e) => { e.stopPropagation(); setVerificationOpen((open) => !open); }} className="flex w-full items-center gap-1 text-[10px] text-slate-400">
                  <ChevronDown className={`h-3 w-3 transition-transform ${verificationOpen ? 'rotate-180' : ''}`} />
                  <span>How this was verified</span>
                </button>
                {verificationOpen && (
                  <div className="mt-2 space-y-1 text-[9px] leading-relaxed text-slate-500">
                    {lender.notes.map((note, index) => <p key={index}>{note}</p>)}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

    </div>
  );
}
