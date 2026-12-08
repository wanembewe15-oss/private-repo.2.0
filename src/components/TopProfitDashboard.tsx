import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Award,
  Flame,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import type {
  ArbitrageOpportunity,
  ChainTelemetry,
  ContractExecutionRecord,
  DryRunLedgerSummary,
  RealtimeWalletBalance,
} from '../types/arbitrage.ts';
import { toLocalDateKey } from '../lib/executionAnalytics.ts';
import type { WalletState } from '../utils/wallet.ts';

interface TopProfitDashboardProps {
  opportunities: ArbitrageOpportunity[];
  chains: ChainTelemetry[];
  executions: ContractExecutionRecord[];
  dryRunLedger: DryRunLedgerSummary;
  wallet: WalletState;
  liveBalance: RealtimeWalletBalance | null;
  lastUpdated: number | null;
  autoScan: boolean;
  onConnectWallet: () => void;
  onSelectOpportunity: (id: string) => void;
}

export function TopProfitDashboard({
  opportunities,
  chains,
  executions,
  dryRunLedger,
  wallet,
  liveBalance,
  lastUpdated,
  autoScan,
  onConnectWallet,
  onSelectOpportunity,
}: TopProfitDashboardProps) {
  const [countdownSec, setCountdownSec] = useState<number>(10);
  const [gasTrend, setGasTrend] = useState<'up' | 'down' | 'flat'>('flat');
  const prevGasRef = useRef<number | null>(null);

  // Sync 10s -> 0s countdown timer with lastUpdated & autoScan
  useEffect(() => {
    if (!autoScan) return;
    const syncTimer = () => {
      if (!lastUpdated) {
        setCountdownSec(10);
        return;
      }
      const elapsedSec = Math.floor((Date.now() - lastUpdated) / 1000);
      const remaining = 10 - (elapsedSec % 10);
      setCountdownSec(remaining === 0 ? 10 : remaining);
    };
    syncTimer();
    const id = window.setInterval(syncTimer, 1000);
    return () => window.clearInterval(id);
  }, [lastUpdated, autoScan]);

  // Compute today's net profit & win rate
  const todayStats = useMemo(() => {
    const todayKey = toLocalDateKey(Date.now());
    const todayTrades = executions.filter((item) => {
      if (item.status === 'waiting') return false;
      const ts = item.executedAt ?? item.createdAt;
      return toLocalDateKey(ts) === todayKey;
    });

    const netProfitTodayUsd = todayTrades.reduce((acc, item) => {
      if (item.status === 'confirmed' || item.status === 'dry_run') {
        return acc + item.expectedNetProfitUsd;
      }
      if (item.status === 'failed' && typeof item.feesAndGasUsd === 'number') {
        return acc - Math.min(item.feesAndGasUsd, 5);
      }
      return acc;
    }, 0);

    const wins = todayTrades.filter(
      (item) =>
        (item.status === 'confirmed' || item.status === 'dry_run') && item.expectedNetProfitUsd > 0
    ).length;

    const totalCount = todayTrades.length;
    const winRatePct =
      totalCount > 0 ? Math.round((wins / totalCount) * 100) : Math.round(dryRunLedger.winRatePct);

    return {
      netProfitTodayUsd: Number(
        (totalCount > 0 ? netProfitTodayUsd : dryRunLedger.netPnlUsd).toFixed(2)
      ),
      winRatePct,
      todayCount: totalCount,
    };
  }, [executions, dryRunLedger.netPnlUsd, dryRunLedger.winRatePct]);

  // Live Gas telemetry (prefer Ethereum / active wallet chain / cheapest L2)
  const gasSnapshot = useMemo(() => {
    const walletChain = wallet.chainIdNum
      ? chains.find((c) => c.chainIdNum === wallet.chainIdNum)
      : undefined;
    const refChain =
      walletChain ??
      chains.find((c) => c.chainId === 'arbitrum') ??
      chains.find((c) => c.chainId === 'ethereum') ??
      chains[0];

    const gasUsd = refChain?.estFlashSwapGasUsd ?? 0;
    const gasGwei = refChain?.totalGasGwei ?? 0;
    return {
      chainShort: refChain?.shortName ?? 'ETH',
      gasUsd,
      gasGwei,
    };
  }, [chains, wallet.chainIdNum]);

  useEffect(() => {
    if (gasSnapshot.gasGwei <= 0) return;
    if (prevGasRef.current !== null && Math.abs(gasSnapshot.gasGwei - prevGasRef.current) > 0.0005) {
      setGasTrend(gasSnapshot.gasGwei > prevGasRef.current ? 'up' : 'down');
    }
    prevGasRef.current = gasSnapshot.gasGwei;
  }, [gasSnapshot.gasGwei]);

  // RPC latency & status
  const rpcMetrics = useMemo(() => {
    const healthy = chains.filter((c) => c.rpcStatus !== 'offline' && c.rpcLatencyMs > 0);
    if (healthy.length === 0) {
      return { live: false, latencyMs: 0 };
    }
    const avgLatency = Math.round(
      healthy.reduce((acc, c) => acc + c.rpcLatencyMs, 0) / healthy.length
    );
    return { live: true, latencyMs: avgLatency };
  }, [chains]);

  // Wallet balance snapshot
  const walletSummary = useMemo(() => {
    const shortened = wallet.address
      ? `${wallet.address.slice(0, 5)}...${wallet.address.slice(-4)}`
      : null;
    const usd = liveBalance?.totalPortfolioUsd ?? 0;
    const nativeAmt = liveBalance?.activeChain?.nativeBalance ?? Number(wallet.balanceNative ?? 0);
    const nativeSym = liveBalance?.activeChain?.nativeSymbol ?? 'ETH';
    return { shortened, usd, nativeAmt, nativeSym };
  }, [wallet.address, wallet.balanceNative, liveBalance]);

  // Scrolling ticker entries
  const tickerItems = useMemo(() => {
    const source = opportunities.slice(0, 12);
    if (source.length === 0) return [];
    return [...source, ...source];
  }, [opportunities]);

  const profitPositive = todayStats.netProfitTodayUsd >= 0;

  return (
    <section
      aria-label="Top Profit Dashboard"
      className="md:sticky md:top-16 z-20 -mx-2 px-2 py-2 bg-slate-50/95 dark:bg-[#0B0F17]/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 space-y-2"
    >
      {/* 5 Metric Cards: 2 cols on mobile, 5 cols on desktop */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
        {/* 1. Net Profit Today */}
        <div
          className={`col-span-2 sm:col-span-1 rounded-xl border px-3.5 py-2.5 bg-white dark:bg-[#111724] transition-colors ${
            profitPositive
              ? 'border-emerald-500/40 shadow-[0_0_24px_-6px_rgba(16,185,129,0.28)]'
              : 'border-red-500/40 shadow-[0_0_24px_-6px_rgba(239,68,68,0.22)]'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>Net Profit Today</span>
            <TrendingUp
              className={`w-3.5 h-3.5 ${
                profitPositive ? 'text-emerald-500' : 'text-red-500'
              }`}
            />
          </div>
          <div
            className={`mt-1 text-xl font-bold font-mono tabular-nums tracking-tight ${
              profitPositive
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {profitPositive ? '+' : '-'}$
            {Math.abs(todayStats.netProfitTodayUsd).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
            after gas{todayStats.todayCount > 0 ? ` · ${todayStats.todayCount} trades` : ''}
          </div>
        </div>

        {/* 2. Win Rate */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] px-3.5 py-2.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>Win Rate</span>
            <Award className="w-3.5 h-3.5 text-sky-500" />
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {todayStats.winRatePct}%
          </div>
          <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-sky-500 to-violet-500 transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(0, todayStats.winRatePct))}%` }}
            />
          </div>
        </div>

        {/* 3. Live Gas Cost */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] px-3.5 py-2.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>Live Gas Cost ({gasSnapshot.chainShort})</span>
            <Flame className="w-3.5 h-3.5 text-amber-500" />
          </div>
          <div className="mt-1 flex items-center gap-1.5">
            <span className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              ${gasSnapshot.gasUsd.toFixed(2)}
            </span>
            {gasTrend === 'up' && (
              <span
                title="Gas rising"
                className="inline-flex items-center text-red-500"
              >
                <ArrowUpRight className="w-4 h-4" />
              </span>
            )}
            {gasTrend === 'down' && (
              <span
                title="Gas falling"
                className="inline-flex items-center text-emerald-500"
              >
                <ArrowDownRight className="w-4 h-4" />
              </span>
            )}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
            {gasSnapshot.gasGwei.toFixed(2)} Gwei
          </div>
        </div>

        {/* 4. Wallet Balance */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] px-3.5 py-2.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>Wallet Balance</span>
            <Wallet className="w-3.5 h-3.5 text-violet-500" />
          </div>
          {wallet.connected ? (
            <>
              <div className="mt-1 flex items-baseline gap-1.5 truncate">
                <span className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  ${walletSummary.usd.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                  {walletSummary.nativeAmt.toFixed(3)} {walletSummary.nativeSym}
                </span>
              </div>
              <div className="text-[11px] font-mono text-sky-600 dark:text-sky-400 mt-0.5">
                {walletSummary.shortened}
              </div>
            </>
          ) : (
            <div className="mt-1">
              <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                ${dryRunLedger.currentBalanceUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}{' '}
                <span className="text-[10px] font-sans font-normal text-slate-400">Sim</span>
              </div>
              <button
                type="button"
                onClick={onConnectWallet}
                className="mt-0.5 text-[11px] font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
              >
                Connect wallet
              </button>
            </div>
          )}
        </div>

        {/* 5. RPC Status */}
        <div className="col-span-2 lg:col-span-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] px-3.5 py-2.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>RPC Status</span>
            <Activity className="w-3.5 h-3.5 text-emerald-500" />
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="relative flex h-2 w-2 shrink-0">
              {rpcMetrics.live && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              )}
              <span
                className={`relative inline-flex rounded-full h-2 w-2 ${
                  rpcMetrics.live ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
            </span>
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {rpcMetrics.live ? 'Live' : 'Syncing'}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {rpcMetrics.latencyMs > 0 ? `${rpcMetrics.latencyMs}ms` : '—'}
            </span>
          </div>
          <div className="text-[11px] font-mono tabular-nums text-sky-600 dark:text-sky-400 mt-0.5">
            {autoScan ? `Next scan in ${countdownSec}s` : 'Auto-scan paused'}
          </div>
        </div>
      </div>

      {/* Thin Scrolling Live Ticker Bar */}
      {tickerItems.length > 0 && (
        <div className="relative overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#0D121D] py-1.5">
          <div className="animate-ticker-marquee items-center gap-4 px-3 text-[11px] font-mono tabular-nums">
            {tickerItems.map((opp, idx) => {
              const pos = opp.netProfitUsd >= 0;
              return (
                <button
                  key={`${opp.id}-${idx}`}
                  type="button"
                  onClick={() => onSelectOpportunity(opp.id)}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap hover:text-sky-500 transition-colors cursor-pointer"
                >
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {opp.pair}
                  </span>
                  <span className="text-slate-400">({opp.chainName.split(' ')[0]})</span>
                  <span
                    className={
                      pos
                        ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                        : 'text-red-500 dark:text-red-400'
                    }
                  >
                    {pos ? '+' : '-'}${Math.abs(opp.netProfitUsd).toFixed(2)}
                  </span>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700 ml-2">
                    |
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
