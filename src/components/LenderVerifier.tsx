import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { ChainKey, LiveLenderItem, LiveLenderReport } from '../types/arbitrage.ts';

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

export function LenderVerifier() {
  const [chainId, setChainId] = useState<ChainKey>('arbitrum');
  const [customAsset, setCustomAsset] = useState<string>('');
  const [customSymbol, setCustomSymbol] = useState<string>('');
  const [report, setReport] = useState<LiveLenderReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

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
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Lender verification failed');
      setReport(json as LiveLenderReport);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lender verification failed');
    } finally {
      setLoading(false);
    }
  }, [chainId, customAsset, customSymbol]);

  useEffect(() => {
    runVerification();
  }, [runVerification]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Live Flash-Loan Lender Verification
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Pinned-block on-chain `eth_call` checks for Aave V3 reserve bitmap &amp; premium, Balancer V2 Vault liquidity &amp; fee collector, and Uniswap V3 pool flashable balances across 15 EVM networks.
          </p>
        </div>

        <button
          type="button"
          onClick={runVerification}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap self-start"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Querying Chain...' : 'Verify Live Lenders'}</span>
        </button>
      </div>

      {/* Chain & Asset Selector Bar */}
      <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
        <div className="md:col-span-4">
          <label
            htmlFor="lender-chain"
            className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
          >
            EVM Network (15 Chains)
          </label>
          <select
            id="lender-chain"
            value={chainId}
            onChange={(e) => {
              setChainId(e.target.value as ChainKey);
              setCustomAsset('');
              setCustomSymbol('');
            }}
            className="w-full px-3 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
          >
            {CHAIN_OPTIONS.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-5">
          <label
            htmlFor="lender-asset"
            className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
          >
            ERC-20 Asset Address (optional override)
          </label>
          <input
            id="lender-asset"
            type="text"
            value={customAsset}
            onChange={(e) => setCustomAsset(e.target.value)}
            placeholder="Leave empty for network default WETH / wrapped native"
            className="w-full px-3 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="md:col-span-3">
          <label
            htmlFor="lender-symbol"
            className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
          >
            Token Symbol (optional)
          </label>
          <input
            id="lender-symbol"
            type="text"
            value={customSymbol}
            onChange={(e) => setCustomSymbol(e.target.value)}
            placeholder="e.g. WETH, WBTC, USDC"
            className="w-full px-3 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Pinned Snapshot Metadata Strip */}
      {report && (
        <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {report.chainName} ({report.chainIdNum})
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Asset: <strong className="font-mono">{report.assetSymbol}</strong> ($
              {report.assetPriceUsd.toLocaleString()})
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">
              {report.assetAddress.slice(0, 8)}...{report.assetAddress.slice(-6)}
            </span>
          </div>
          <div className="flex items-center gap-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>Pinned Block #{report.blockNumber.toLocaleString()}</span>
            <span aria-hidden="true">·</span>
            <span>{report.rpcEndpoint}</span>
          </div>
        </div>
      )}

      {/* Three Lender Verification Panels */}
      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {report.lenders.map((lender) => (
            <div
              key={lender.provider}
              className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-col justify-between space-y-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {lender.providerLabel}
                    </h3>
                    <LenderStatusText status={lender.status} />
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Live Fee</div>
                    <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {lender.feePctLabel}
                    </div>
                  </div>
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
                        className="inline-flex items-center gap-1 font-mono text-sky-600 dark:text-sky-400 hover:underline"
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

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                {lender.notes.map((n, i) => (
                  <p key={i} className="leading-relaxed">
                    {n}
                  </p>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex items-start gap-3 text-xs text-slate-600 dark:text-slate-300">
        <ShieldCheck className="w-4 h-4 text-sky-500 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          All three lenders are queried directly against on-chain contracts at the pinned block number. Aave V3 reads <code>FLASHLOAN_PREMIUM_TOTAL()</code> and the <code>getReserveData()</code> bitmap; Balancer V2 queries <code>ProtocolFeesCollector.getFlashLoanFeePercentage()</code> and Vault balance; Uniswap V3 checks deployed 1/5/30/100 bps pools for active liquidity and flashable token reserves.
        </p>
      </div>
    </div>
  );
}
