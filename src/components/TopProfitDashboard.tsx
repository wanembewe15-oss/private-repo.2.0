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
import { getExecutionNetPnlUsd, toLocalDateKey } from '../lib/executionAnalytics.ts';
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
  onInspectTrades?: () => void;
  onInspectChains?: () => void;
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
  onInspectTrades,
  onInspectChains,
}: TopProfitDashboardProps) {
  const [countdownSec, setCountdownSec] = useState<number>(10);
  const [overdueSec, setOverdueSec] = useState<number>(0);
  const [gasTrend, setGasTrend] = useState<'up' | 'down' | 'flat'>('flat');
  const prevGasRef = useRef<number | null>(null);

  // Sync 10s -> 0s countdown timer with lastUpdated & autoScan without stale modulo wrap-around
  useEffect(() => {
    if (!autoScan) {
      setCountdownSec(10);
      setOverdueSec(0);
      return;
    }
    const syncTimer = () => {
      if (!lastUpdated) {
        setCountdownSec(10);
        setOverdueSec(0);
        return;
      }
      const elapsedSec = Math.max(0, Math.floor((Date.now() - lastUpdated) / 1000));
      if (elapsedSec >= 10) {
        setCountdownSec(0);
        setOverdueSec(elapsedSec - 10);
      } else {
        setCountdownSec(10 - elapsedSec);
        setOverdueSec(0);
      }
    };
    syncTimer();
    const id = window.setInterval(syncTimer, 1000);
    return () => window.clearInterval(id);
  }, [lastUpdated, autoScan]);

  // Compute today's net profit & win rate using actual netPnlUsd / gas costs
  const todayStats = useMemo(() => {
    const todayKey = toLocalDateKey(Date.now());
    const todayTrades = executions.filter((item) => {
      if (item.status === 'waiting' || item.dataSource === 'demo') return false;
      const ts = item.executedAt ?? item.createdAt;
      return toLocalDateKey(ts) === todayKey;
    });

    const netProfitTodayUsd = todayTrades.reduce(
      (acc, item) => acc + getExecutionNetPnlUsd(item),
      0
    );

    const wins = todayTrades.filter(
      (item) => item.status !== 'failed' && getExecutionNetPnlUsd(item) > 0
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

  // RPC latency & accurate multi-chain health ratio
  const rpcMetrics = useMemo(() => {
    const totalCount = chains.length;
    const active = chains.filter((c) => c.rpcStatus !== 'offline' && c.rpcLatencyMs > 0);
    const healthyCount = chains.filter((c) => c.rpcStatus === 'healthy').length;
    const degradedCount = chains.filter((c) => c.rpcStatus === 'degraded').length;
    const offlineCount = chains.filter((c) => c.rpcStatus === 'offline').length;
    if (active.length === 0) {
      return {
        live: false,
        allHealthy: false,
        latencyMs: 0,
        healthyCount: 0,
        totalCount,
        degradedCount,
        offlineCount,
      };
    }
    const avgLatency = Math.round(
      active.reduce((acc, c) => acc + c.rpcLatencyMs, 0) / active.length
    );
    return {
      live: true,
      allHealthy: offlineCount === 0 && degradedCount === 0,
      latencyMs: avgLatency,
      healthyCount,
      totalCount,
      degradedCount,
      offlineCount,
    };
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
        <button
          type="button"
          onClick={() => onInspectTrades?.()}
          className={`col-span-2 sm:col-span-1 text-left rounded-xl border px-3.5 py-2.5 bg-white/90 dark:bg-[#111724]/90 backdrop-blur-sm vektor-card-interactive cursor-pointer ${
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
          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center justify-between">
            <span>after gas{todayStats.todayCount > 0 ? ` · ${todayStats.todayCount} trades` : ''}</span>
            {onInspectTrades && <span className="text-amber-500 dark:text-amber-300 font-medium">Trades →</span>}
          </div>
        </button>

        {/* 2. Win Rate */}
        <button
          type="button"
          onClick={() => onInspectTrades?.()}
          className="text-left rounded-xl border border-slate-200/90 dark:border-slate-800/90 bg-white/90 dark:bg-[#111724]/90 backdrop-blur-sm px-3.5 py-2.5 vektor-card-interactive cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>Win Rate</span>
            <Award className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {todayStats.winRatePct}%
          </div>
          <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-red-500 via-amber-400 to-emerald-500 transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(0, todayStats.winRatePct))}%` }}
            />
          </div>
        </button>

        {/* 3. Live Gas Cost */}
        <button
          type="button"
          onClick={() => onInspectChains?.()}
          className="text-left rounded-xl border border-slate-200/90 dark:border-slate-800/90 bg-white/90 dark:bg-[#111724]/90 backdrop-blur-sm px-3.5 py-2.5 vektor-card-interactive cursor-pointer"
        >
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
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 flex items-center justify-between">
            <span>{gasSnapshot.gasGwei.toFixed(2)} Gwei</span>
            {onInspectChains && <span className="text-amber-500 dark:text-amber-300 font-sans font-medium">Chains →</span>}
          </div>
        </button>

        {/* 4. Wallet Balance */}
        <div className="rounded-xl border border-slate-200/90 dark:border-slate-800/90 bg-white/90 dark:bg-[#111724]/90 backdrop-blur-sm px-3.5 py-2.5 vektor-card-interactive">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>Wallet Balance</span>
            <Wallet className="w-3.5 h-3.5 text-emerald-500" />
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
              <div className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 mt-0.5">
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
                className="mt-0.5 text-[11px] font-medium text-amber-500 dark:text-amber-300 hover:underline cursor-pointer"
              >
                Connect wallet
              </button>
            </div>
          )}
        </div>

        {/* 5. RPC Status */}
        <button
          type="button"
          onClick={() => onInspectChains?.()}
          className="col-span-2 lg:col-span-1 text-left rounded-xl border border-slate-200/90 dark:border-slate-800/90 bg-white/90 dark:bg-[#111724]/90 backdrop-blur-sm px-3.5 py-2.5 vektor-card-interactive cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>RPC Status</span>
            <Activity
              className={`w-3.5 h-3.5 ${
                rpcMetrics.allHealthy
                  ? 'text-emerald-500'
                  : rpcMetrics.live
                    ? 'text-amber-500'
                    : 'text-red-500'
              }`}
            />
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="relative flex h-2 w-2 shrink-0">
              {rpcMetrics.live && (
                <span
                  className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                    rpcMetrics.allHealthy ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
              )}
              <span
                className={`relative inline-flex rounded-full h-2 w-2 ${
                  rpcMetrics.allHealthy
                    ? 'bg-emerald-500'
                    : rpcMetrics.live
                      ? 'bg-amber-500'
                      : 'bg-red-500'
                }`}
              />
            </span>
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {!rpcMetrics.live
                ? 'Offline'
                : rpcMetrics.allHealthy
                  ? `${rpcMetrics.healthyCount}/${rpcMetrics.totalCount} Live`
                  : `Degraded (${rpcMetrics.healthyCount}/${rpcMetrics.totalCount})`}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {rpcMetrics.latencyMs > 0 ? `${rpcMetrics.latencyMs}ms` : '—'}
            </span>
          </div>
          <div className="text-[11px] font-mono tabular-nums text-amber-500 dark:text-amber-300 mt-0.5">
            {!autoScan
              ? 'Auto-scan paused'
              : overdueSec > 5
                ? `Refreshing (+${overdueSec}s)`
                : countdownSec === 0
                  ? 'Syncing feed...'
                  : `Next scan in ${countdownSec}s`}
          </div>
        </button>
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
                  className="inline-flex items-center gap-1.5 whitespace-nowrap hover:text-amber-400 transition-colors cursor-pointer"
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
