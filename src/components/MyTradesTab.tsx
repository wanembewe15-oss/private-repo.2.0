import { Fragment, useCallback, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Award,
  BarChart3,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  History,
  Trash2,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ChainKey,
  ChainTelemetry,
  ContractExecutionRecord,
  DryRunLedgerSummary,
  RealtimeWalletBalance,
} from '../types/arbitrage.ts';
import {
  getExecutionGasCostUsd,
  getExecutionNetPnlUsd,
  toLocalDateKey,
  type WalletBalanceSnapshot,
} from '../lib/executionAnalytics.ts';
import { formatZambiaTime } from '../lib/timezone.ts';
import type { WalletState } from '../utils/wallet.ts';
import { ContractExecutionHistory } from './ContractExecutionHistory.tsx';
import { PerformanceChart } from './PerformanceChart.tsx';
import { ChainIcon, PairIcons } from './TerminalBadges.tsx';
import { evaluateCircuitBreakers, type CircuitBreakerEvaluation } from '../utils/circuitBreaker.ts';
import {
  classifyExecutionBottleneck,
  type ExecutionBottleneck,
} from '../utils/bottleneckTagger.ts';
import type { TradeWorkflowStepId } from '../lib/workflowPrompts.ts';
import { TradeWorkflowPrompts } from './TradeWorkflowPrompts.tsx';

interface MyTradesTabProps {
  executions: ContractExecutionRecord[];
  dryRunLedger: DryRunLedgerSummary;
  loading: boolean;
  wallet: WalletState;
  liveBalance?: RealtimeWalletBalance | null;
  walletBalanceHistory?: WalletBalanceSnapshot[];
  executorAddress: string;
  getExecutorAddress?: (chainId: ChainKey) => string;
  liveExecutionEnabled?: boolean;
  serverLiveAllowed?: boolean;
  executionMode?: 'simulation' | 'live';
  onChangeExecutionMode?: (mode: 'simulation' | 'live') => void;
  onConnectWallet: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onCreateExecution: (
    payload: Omit<ContractExecutionRecord, 'id' | 'chainIdNum' | 'chainName' | 'createdAt' | 'executedAt'>
  ) => Promise<ContractExecutionRecord>;
  onUpdateExecution: (id: string, patch: Partial<ContractExecutionRecord>) => Promise<void>;
  onDeleteExecution: (id: string) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onUpdateDryRunLedger: (opts: { startingBalanceUsd?: number; resetBaseline?: boolean }) => Promise<void>;
  onWalletExecuted?: () => void;
  onGoToFeed: () => void;
  autoExecuteExecutionId?: string | null;
  onAutoExecuteHandled?: () => void;
  customPrivateRpcUrls?: Partial<Record<ChainKey, string>>;
  chains: ChainTelemetry[];
  emergencyPaused?: boolean;
  maxGasGwei?: number | null;
  dailyLossLimitUsd?: number | null;
  todayLiveLossUsd?: number;
  consecutiveReverts: number;
  cooldownStartedAt: number | null;
  onNavigateWorkflowStep?: (step: TradeWorkflowStepId) => void;
  onOpenFullGuide?: () => void;
}

type TradeStatusFilter = 'all' | 'success' | 'failed' | 'pending';
type BottleneckFilter = 'all' | Exclude<ExecutionBottleneck, 'None'>;

function bottleneckBadgeClass(tag: Exclude<ExecutionBottleneck, 'None'>): string {
  switch (tag) {
    case 'Frontrun':
      return 'border-rose-500/35 bg-rose-500/10 text-rose-400';
    case 'Slippage':
      return 'border-amber-500/35 bg-amber-500/10 text-amber-400';
    case 'Gas spike':
      return 'border-red-500/35 bg-red-500/10 text-red-400';
  }
}

interface TodayChartPoint {
  time: string;
  pnlUsd: number;
  pair: string;
  deltaUsd: number;
}

function getNormalizedStatus(item: ContractExecutionRecord): 'success' | 'failed' | 'pending' {
  if (item.status === 'failed') return 'failed';
  if (item.status === 'waiting') return 'pending';
  return 'success';
}

function parsePairSymbols(pair: string): [string, string] {
  const parts = pair.split('/').map((s) => s.trim());
  return [parts[0] || 'WETH', parts[1] || 'USDC'];
}

export function MyTradesTab({
  executions,
  dryRunLedger,
  loading,
  wallet,
  liveBalance,
  walletBalanceHistory,
  executorAddress,
  getExecutorAddress,
  liveExecutionEnabled,
  serverLiveAllowed,
  executionMode,
  onChangeExecutionMode,
  onConnectWallet,
  onRefresh,
  onCreateExecution,
  onUpdateExecution,
  onDeleteExecution,
  onClearHistory,
  onUpdateDryRunLedger,
  onWalletExecuted,
  onGoToFeed,
  autoExecuteExecutionId,
  onAutoExecuteHandled,
  customPrivateRpcUrls = {},
  chains,
  emergencyPaused = false,
  maxGasGwei = null,
  dailyLossLimitUsd = null,
  todayLiveLossUsd = 0,
  consecutiveReverts,
  cooldownStartedAt,
  onNavigateWorkflowStep,
  onOpenFullGuide,
}: MyTradesTabProps) {
  const [viewMode, setViewMode] = useState<'today' | 'full_ledger'>('today');
  const [statusFilter, setStatusFilter] = useState<TradeStatusFilter>('all');
  const [bottleneckFilter, setBottleneckFilter] = useState<BottleneckFilter>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState<boolean>(false);
  const [clearing, setClearing] = useState<boolean>(false);
  const [tradeMode, setTradeMode] = useState<'all' | 'simulated' | 'live'>('all');
  const [period, setPeriod] = useState<'first' | '24h' | '7d' | 'all'>('all');

  const evaluateLiveCircuitBreakers = useCallback((chainId: ChainKey): CircuitBreakerEvaluation => {
    const chain = chains.find((candidate) => candidate.chainId === chainId);
    return evaluateCircuitBreakers({
      todayLiveLossUsd,
      dailyLossLimitUsd,
      consecutiveReverts,
      cooldownStartedAt,
      chainId,
      latestBlockTimestamp: chain?.latestBlockTimestamp ?? null,
      currentGasGwei: chain?.totalGasGwei ?? null,
      maxGasGwei,
      now: Date.now(),
    });
  }, [
    chains,
    todayLiveLossUsd,
    dailyLossLimitUsd,
    consecutiveReverts,
    cooldownStartedAt,
    maxGasGwei,
  ]);

  const scopedExecutions = useMemo(() => {
    const now = Date.now();
    const minTs =
      period === '24h'
        ? now - 24 * 60 * 60 * 1000
        : period === '7d'
          ? now - 7 * 24 * 60 * 60 * 1000
          : 0;
    return executions.filter((item) => {
      const modeMatch =
        tradeMode === 'all'
          ? true
          : tradeMode === 'live'
            ? item.mode === 'onchain'
            : item.mode !== 'onchain';
      const ts = item.executedAt ?? item.createdAt;
      const periodMatch = minTs === 0 || ts >= minTs;
      return modeMatch && periodMatch;
    });
  }, [executions, tradeMode, period]);

  const todayKey = toLocalDateKey(Date.now());

  const todayStats = useMemo(() => {
    const todayItems = scopedExecutions
      .filter((item) => {
        const ts = item.executedAt ?? item.createdAt;
        return toLocalDateKey(ts) === todayKey;
      })
      .sort((a, b) => (a.executedAt ?? a.createdAt) - (b.executedAt ?? b.createdAt));

    const settledToday = todayItems.filter((i) => i.status !== 'waiting');
    const successToday = settledToday.filter(
      (i) => i.status === 'confirmed' || i.status === 'dry_run'
    );

    const totalPnlTodayUsd = settledToday.reduce(
      (acc, item) => acc + getExecutionNetPnlUsd(item),
      0
    );

    const successRatePct =
      settledToday.length > 0
        ? Math.round((successToday.length / settledToday.length) * 100)
        : 0;

    return {
      todayItems,
      totalTradesToday: todayItems.length,
      totalPnlTodayUsd: Number(totalPnlTodayUsd.toFixed(2)),
      successRatePct,
    };
  }, [scopedExecutions, todayKey]);

  const allTimeStats = useMemo(() => {
    const settled = scopedExecutions.filter((item) => item.status !== 'waiting');
    const pnl = settled.reduce((sum, item) => sum + getExecutionNetPnlUsd(item), 0);
    const wins = settled.filter((item) => getExecutionNetPnlUsd(item) > 0).length;
    const gas = settled.reduce((sum, item) => sum + getExecutionGasCostUsd(item), 0);
    return {
      pnl,
      winRate: settled.length ? Math.round((wins / settled.length) * 100) : 0,
      avg: settled.length ? pnl / settled.length : 0,
      gas,
      count: settled.length,
    };
  }, [scopedExecutions]);

  const chartData = useMemo<TodayChartPoint[]>(() => {
    const settled = todayStats.todayItems.filter((i) => i.status !== 'waiting');
    const points: TodayChartPoint[] = [
      {
        time: 'Start',
        pnlUsd: 0,
        pair: 'Opening Balance',
        deltaUsd: 0,
      },
    ];
    let cumulative = 0;
    for (const item of settled) {
      const delta = getExecutionNetPnlUsd(item);
      cumulative = Number((cumulative + delta).toFixed(2));
      const ts = item.executedAt ?? item.createdAt;
      points.push({
        time: formatZambiaTime(ts, { includeSeconds: false }),
        pnlUsd: cumulative,
        pair: item.pair,
        deltaUsd: Number(delta.toFixed(2)),
      });
    }
    if (points.length === 1) {
      points.push({
        time: formatZambiaTime(Date.now(), { includeSeconds: false }),
        pnlUsd: 0,
        pair: 'Now',
        deltaUsd: 0,
      });
    }
    return points;
  }, [todayStats.todayItems]);

  const filteredTrades = useMemo(() => {
    return scopedExecutions
      .filter((item) => {
        const statusMatches =
          statusFilter === 'all' || getNormalizedStatus(item) === statusFilter;
        const bottleneckMatches =
          bottleneckFilter === 'all' ||
          classifyExecutionBottleneck(item) === bottleneckFilter;
        return statusMatches && bottleneckMatches;
      })
      .sort((a, b) => (b.executedAt ?? b.createdAt) - (a.executedAt ?? a.createdAt));
  }, [scopedExecutions, statusFilter, bottleneckFilter]);

  const handleCopy = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleConfirmClear = async () => {
    setClearing(true);
    try {
      await onClearHistory();
      setConfirmClear(false);
    } finally {
      setClearing(false);
    }
  };

  const pnlUp = todayStats.totalPnlTodayUsd >= 0;
  const strokeColor = pnlUp ? '#10B981' : '#EF4444';

  if (viewMode === 'full_ledger') {
    return (
      <div className="space-y-4">
        <TradeWorkflowPrompts
          currentStep="execute"
          onNavigateStep={onNavigateWorkflowStep}
          onOpenFullGuide={onOpenFullGuide}
        />
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-[#111724] border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setViewMode('today')}
              className="px-3 py-1.5 text-xs font-medium rounded-md text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              My Trades Summary
            </button>
            <button
              type="button"
              onClick={() => setViewMode('full_ledger')}
              className="px-3 py-1.5 text-xs font-semibold rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm cursor-pointer"
            >
              Full Ledger &amp; Heatmap
            </button>
          </div>
        </div>

        <ContractExecutionHistory
          executions={executions}
          dryRunLedger={dryRunLedger}
          loading={loading}
          wallet={wallet}
          liveBalance={liveBalance}
          walletBalanceHistory={walletBalanceHistory}
          executorAddress={executorAddress}
          getExecutorAddress={getExecutorAddress}
          liveExecutionEnabled={liveExecutionEnabled}
          serverLiveAllowed={serverLiveAllowed}
          executionMode={executionMode}
          onChangeExecutionMode={onChangeExecutionMode}
          onConnectWallet={onConnectWallet}
          onRefresh={onRefresh}
          onCreateExecution={onCreateExecution}
          onUpdateExecution={onUpdateExecution}
          onDeleteExecution={onDeleteExecution}
          onUpdateDryRunLedger={onUpdateDryRunLedger}
          onWalletExecuted={onWalletExecuted}
          autoExecuteExecutionId={autoExecuteExecutionId}
          onAutoExecuteHandled={onAutoExecuteHandled}
          customPrivateRpcUrls={customPrivateRpcUrls}
          evaluateCircuitBreakers={evaluateLiveCircuitBreakers}
          emergencyPaused={emergencyPaused}
          maxGasGwei={maxGasGwei}
          dailyLossLimitUsd={dailyLossLimitUsd}
          todayLiveLossUsd={todayLiveLossUsd}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <TradeWorkflowPrompts
        currentStep="execute"
        onNavigateStep={onNavigateWorkflowStep}
        onOpenFullGuide={onOpenFullGuide}
      />
      {/* Header + View Switcher + Clear History */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-semibold text-slate-100">My Trades</h1>
          <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-[#111724] border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setViewMode('today')}
              className="px-2.5 py-1 text-[11px] font-semibold rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm cursor-pointer"
            >
              Summary
            </button>
            <button
              type="button"
              onClick={() => setViewMode('full_ledger')}
              className="px-2.5 py-1 text-[11px] font-medium rounded-md text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Full Ledger &amp; Heatmap
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-800 bg-[#0F1622] p-0.5 font-mono">
            <button type="button" onClick={() => setTradeMode('all')} className={`px-2 py-1 text-[10px] rounded cursor-pointer ${tradeMode === 'all' ? 'vektor-tricolor-pill border text-amber-200 font-semibold' : 'text-slate-400'}`}>All</button>
            <button type="button" onClick={() => setTradeMode('simulated')} className={`px-2.5 py-1 text-[10px] rounded cursor-pointer ${tradeMode === 'simulated' ? 'bg-amber-400 text-slate-950 font-bold' : 'text-slate-400'}`}>Simulated</button>
            <button type="button" onClick={() => setTradeMode('live')} className={`px-2.5 py-1 text-[10px] rounded cursor-pointer ${tradeMode === 'live' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-400'}`}>Live</button>
          </div>
          <div className="inline-flex rounded-md border border-slate-800 bg-[#0F1622] p-0.5 font-mono">
            {([['24h', '24h'], ['7d', '7d'], ['all', 'All']] as const).map(([key, label]) => (
              <button key={key} type="button" onClick={() => setPeriod(key)} className={`px-2 py-1 text-[10px] rounded cursor-pointer ${period === key ? 'vektor-tricolor-pill border text-amber-200 font-semibold' : 'text-slate-500'}`}>{label}</button>
            ))}
          </div>
          {executions.length > 0 && (
            confirmClear ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void handleConfirmClear()}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-500 disabled:opacity-50 cursor-pointer"
                >
                  {clearing ? 'Clearing...' : 'Confirm Clear'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-slate-600 dark:text-slate-300 hover:text-red-500 hover:border-red-500/40 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear History</span>
              </button>
            )
          )}
        </div>
      </div>

      {/* 1. TOP KPI ROW */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5 font-mono">
        {[
          ['Net P&L · today', todayStats.totalPnlTodayUsd, `${todayStats.totalTradesToday} trades today`, 'pnl'],
          ['Net P&L · all time', allTimeStats.pnl, `${allTimeStats.count} settled trades`, 'pnl'],
          ['Win rate · all time', allTimeStats.winRate, 'rolling 10 trades', 'pct'],
          ['Avg net per trade', allTimeStats.avg, allTimeStats.count ? `from ${allTimeStats.count} trades` : 'No trades yet', 'pnl'],
          ['Gas spent', allTimeStats.gas, 'paid across settled trades', 'pnl'],
        ].map((card) => {
          const value = Number(card[1]);
          const pnlCard = card[3] !== 'pct';
          const positive = value >= 0;
          return (
            <article key={String(card[0])} className="h-[82px] rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
              <div className="flex justify-between text-[10px] text-slate-400"><span>{card[0]}</span><span className="text-[9px] text-slate-600">{tradeMode === 'live' ? 'LIVE' : 'SIM'}</span></div>
              <div className={`mt-2 text-lg font-bold tabular-nums ${pnlCard ? (positive ? 'text-emerald-300' : 'text-red-400') : 'text-slate-100'}`}>
                {pnlCard ? `${positive ? '+' : '-'}$${Math.abs(value).toFixed(2)}` : `${value}%`}
              </div>
              <div className="mt-1 text-[9px] text-slate-500">{card[2]}</div>
            </article>
          );
        })}
      </div>

      {/* 2. P&L CHART: Today's Cumulative Profit Over Time */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Cumulative P&amp;L
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Cumulative net P&amp;L across executed arbitrages today
            </p>
          </div>
          <span
            className={`text-xs font-mono font-semibold tabular-nums ${
              pnlUp
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {pnlUp ? '+' : '-'}${Math.abs(todayStats.totalPnlTodayUsd).toFixed(2)}
          </span>
        </div>

        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="todayPnlGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={strokeColor} stopOpacity={0.28} />
                  <stop offset="95%" stopColor={strokeColor} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid
                strokeDasharray="3 3"
                stroke="#334155"
                strokeOpacity={0.25}
                vertical={false}
              />
              <XAxis
                dataKey="time"
                tick={{ fontSize: 11, fill: '#94A3B8' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tickFormatter={(val: number) => `$${val}`}
                tick={{ fontSize: 11, fill: '#94A3B8' }}
                axisLine={false}
                tickLine={false}
                width={52}
              />
              <ReferenceLine y={0} stroke="#64748B" strokeDasharray="3 3" strokeOpacity={0.45} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0D121D',
                  borderColor: '#1E293B',
                  borderRadius: '0.75rem',
                  fontSize: '12px',
                  color: '#F1F5F9',
                }}
                formatter={(val: unknown) => {
                  const num = typeof val === 'number' ? val : Number(val ?? 0);
                  return [`${num >= 0 ? '+' : '-'}$${Math.abs(num).toFixed(2)}`, 'Cumulative P&L'];
                }}
              />
              <Area
                type="monotone"
                dataKey="pnlUsd"
                stroke={strokeColor}
                strokeWidth={2.5}
                fill="url(#todayPnlGradient)"
                activeDot={{ r: 5 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* 2B. PERFORMANCE BREAKDOWN */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
        <div className="h-[148px] rounded-md border border-slate-800 bg-[#0F1622] p-3">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-200">
            <span>Gas spend</span>
            <span className="text-[9px] font-mono text-slate-500">own scale</span>
          </div>
          <div className="mt-5 flex h-[92px] items-end gap-2 border-b border-slate-800">
            {executions.slice(0, 14).map((item, index) => {
              const gas = getExecutionGasCostUsd(item);
              const height = Math.max(8, Math.min(78, gas * 12));
              return <span key={item.id} title={`$${gas.toFixed(2)} gas`} className="flex-1 rounded-t bg-gradient-to-t from-red-400 via-amber-400 to-emerald-400 opacity-85" style={{ height }} />;
            })}
          </div>
        </div>
        <div className="h-[148px] rounded-md border border-slate-800 bg-[#0F1622] p-3">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-200">
            <span>Win rate · rolling 10 trades</span>
            <span className="font-mono text-emerald-300">{allTimeStats.winRate}%</span>
          </div>
          <div className="mt-8 h-3 overflow-hidden rounded-full bg-slate-800">
            <div className="h-full rounded-full bg-gradient-to-r from-red-500 via-amber-400 to-emerald-400" style={{ width: `${allTimeStats.winRate}%` }} />
          </div>
          <div className="mt-3 grid grid-cols-10 gap-1">
            {executions.slice(-10).map((item) => (
              <span key={item.id} className={`h-7 rounded-sm ${getExecutionNetPnlUsd(item) >= 0 ? 'bg-emerald-400/75' : 'bg-red-400/75'}`} />
            ))}
          </div>
        </div>
      </section>

      {/* 3. TRADES TABLE + FILTERS / EMPTY STATE */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Trade History ({filteredTrades.length})
            </h2>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800">
              {(
                [
                  ['all', 'All status'],
                  ['success', 'Success'],
                  ['failed', 'Failed'],
                  ['pending', 'Pending'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`px-2.5 py-1 text-[10px] font-medium rounded-md transition-colors cursor-pointer ${
                    statusFilter === key
                      ? 'vektor-tricolor-btn shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800">
              {(
                [
                  ['all', 'All'],
                  ['Frontrun', 'Frontrun'],
                  ['Slippage', 'Slippage'],
                  ['Gas spike', 'Gas spike'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setBottleneckFilter(key)}
                  className={`px-2.5 py-1 text-[10px] font-medium rounded-md transition-colors cursor-pointer ${
                    bottleneckFilter === key
                      ? key === 'all'
                        ? 'bg-slate-700 text-white shadow-sm'
                        : bottleneckBadgeClass(key)
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 4. EMPTY STATE */}
        {executions.length === 0 ? (
          <div className="px-6 py-16 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center mx-auto text-amber-400">
              <BarChart3 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              No trades yet
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
              Execute your first arbitrage to see it here
            </p>
            <button
              type="button"
              onClick={onGoToFeed}
              className="mt-2 inline-flex items-center gap-1.5 px-4 py-2.5 text-xs rounded-xl vektor-tricolor-btn shadow-md cursor-pointer"
            >
              <span>Go to Arbitrage Feed</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : filteredTrades.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No {statusFilter} trades found.
            </p>
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className="text-xs font-medium text-amber-500 dark:text-amber-300 hover:underline cursor-pointer"
            >
              Show all trades
            </button>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-4">Time</th>
                    <th className="py-2.5 px-3">Pair</th>
                    <th className="py-2.5 px-3">Route</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 px-3 text-right">Profit / Loss</th>
                    <th className="py-2.5 px-3 text-right">Gas Cost</th>
                    <th className="py-2.5 px-4 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                  {filteredTrades.map((item) => {
                    const normStatus = getNormalizedStatus(item);
                    const bottleneck = classifyExecutionBottleneck(item);
                    const isExpanded = expandedId === item.id;
                    const [baseSym, quoteSym] = parsePairSymbols(item.pair);
                    const ts = item.executedAt ?? item.createdAt;
                    const displayNetUsd = getExecutionNetPnlUsd(item);
                    const pnlPos = displayNetUsd >= 0;
                    const gasUsd = getExecutionGasCostUsd(item);
                    const hasTxHash =
                      Boolean(item.txHash) &&
                      item.txHash !==
                        '0x0000000000000000000000000000000000000000000000000000000000000000';

                    return (
                      <Fragment key={item.id}>
                        <tr
                          onClick={() => setExpandedId(isExpanded ? null : item.id)}
                          className={`cursor-pointer transition-colors ${
                            isExpanded
                              ? 'bg-amber-50/70 dark:bg-amber-950/20'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formatZambiaTime(ts, { includeSeconds: true })}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="inline-flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                              <PairIcons baseSymbol={baseSym} quoteSymbol={quoteSym} size="xs" />
                              <span>{item.pair}</span>
                              <ChainIcon chainId={item.chainId} size="xs" />
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                                  item.mode === 'onchain'
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500'
                                    : item.mode === 'queued'
                                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-500'
                                      : 'border-red-500/35 bg-amber-400/10 text-amber-400'
                                }`}
                              >
                                {item.mode === 'onchain'
                                  ? 'LIVE'
                                  : item.mode === 'queued'
                                    ? 'QUEUED'
                                    : 'SIM'}
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {item.route}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                            ${item.borrowUsd.toLocaleString()}
                          </td>
                          <td
                            className={`py-3 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                              pnlPos
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {pnlPos ? '+' : '-'}${Math.abs(displayNetUsd).toFixed(2)}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            ${gasUsd.toFixed(2)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {normStatus === 'success' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold text-[11px]">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>{item.mode === 'onchain' ? 'Live Confirmed' : 'Sim Passed'}</span>
                              </span>
                            )}
                            {normStatus === 'failed' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-400 font-semibold text-[11px]">
                                <XCircle className="w-3 h-3" />
                                <span>Failed</span>
                              </span>
                            )}
                            {normStatus === 'pending' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-amber-600 dark:text-amber-400 font-semibold text-[11px]">
                                <Clock className="w-3 h-3" />
                                <span>Pending</span>
                              </span>
                            )}
                            {(normStatus === 'failed' || bottleneck !== 'None') &&
                              bottleneck !== 'None' && (
                                <span className={`mt-1 inline-flex px-2 py-0.5 rounded-md border text-[10px] font-semibold ${bottleneckBadgeClass(bottleneck)}`}>
                                  {bottleneck}
                                </span>
                              )}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/80 dark:bg-[#0B0F17]">
                            <td colSpan={7} className="px-4 py-3 text-xs space-y-2">
                              <div className="rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
                                <div className="mb-2 flex items-center justify-between text-[10px] text-slate-500">
                                  <span>Execution trace</span>
                                  <button type="button" onClick={() => onGoToFeed()} className="text-amber-300 hover:underline cursor-pointer">Replay in Fork Sim →</button>
                                </div>
                                <div className="grid grid-cols-6 gap-2 font-mono">
                                  {['Flash loan', 'Swap leg 1', 'Swap leg 2', 'Repay', 'Profit check', 'Transfer'].map((step, index) => (
                                    <div key={step} className="flex items-center gap-1.5">
                                      <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-[9px] ${normStatus === 'failed' && index === 5 ? 'bg-red-400/20 text-red-300' : 'bg-emerald-400/15 text-emerald-300'}`}>{index + 1}</span>
                                      <span className="text-slate-300">{step}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="space-y-1">
                                  <div className="text-slate-600 dark:text-slate-300">
                                    {item.detail}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                    <span>Mode: {item.mode}</span>
                                    {item.blockNumber ? (
                                      <span>Block #{item.blockNumber.toLocaleString()}</span>
                                    ) : null}
                                    {typeof item.blockAgeAtExecution === 'number' && (
                                      <span>Block Age: {item.blockAgeAtExecution} blk</span>
                                    )}
                                    {typeof item.gasPaidUsd === 'number' && (
                                      <span>Gas Paid: ${item.gasPaidUsd.toFixed(4)}</span>
                                    )}
                                  </div>
                                </div>
                                <div className="flex items-center gap-3 shrink-0">
                                  {item.explorerUrl && (
                                    <a
                                      href={item.explorerUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex items-center gap-1 font-medium text-amber-500 dark:text-amber-300 hover:underline"
                                    >
                                      <span>Explorer</span>
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void onDeleteExecution(item.id)}
                                    className="inline-flex items-center gap-1 text-red-500 hover:underline cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    <span>Delete</span>
                                  </button>
                                </div>
                              </div>
                              {hasTxHash && item.txHash && (
                                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] px-3 py-1.5 font-mono text-[11px]">
                                  <span className="text-slate-700 dark:text-slate-200 truncate">
                                    Tx Hash: {item.txHash}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void handleCopy(item.id, item.txHash!)}
                                    className="inline-flex items-center gap-1 text-amber-500 dark:text-amber-300 hover:underline shrink-0 cursor-pointer"
                                  >
                                    {copiedId === item.id ? (
                                      <Check className="w-3 h-3" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                    <span>{copiedId === item.id ? 'Copied' : 'Copy'}</span>
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
              {filteredTrades.map((item) => {
                const normStatus = getNormalizedStatus(item);
                const bottleneck = classifyExecutionBottleneck(item);
                const isExpanded = expandedId === item.id;
                const [baseSym, quoteSym] = parsePairSymbols(item.pair);
                const ts = item.executedAt ?? item.createdAt;
                const displayNetUsd = getExecutionNetPnlUsd(item);
                const pnlPos = displayNetUsd >= 0;
                const gasUsd = getExecutionGasCostUsd(item);
                const hasTxHash =
                  Boolean(item.txHash) &&
                  item.txHash !==
                    '0x0000000000000000000000000000000000000000000000000000000000000000';

                return (
                  <div
                    key={item.id}
                    onClick={() => setExpandedId(isExpanded ? null : item.id)}
                    className="p-4 space-y-2.5 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <PairIcons baseSymbol={baseSym} quoteSymbol={quoteSym} size="sm" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-semibold text-sm text-slate-900 dark:text-slate-100">
                            <span>{item.pair}</span>
                            <ChainIcon chainId={item.chainId} size="xs" />
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {formatZambiaTime(ts, { includeSeconds: true })}
                          </div>
                        </div>
                      </div>

                      <div className="text-right">
                        <div
                          className={`text-sm font-bold font-mono tabular-nums ${
                            pnlPos
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {pnlPos ? '+' : '-'}${Math.abs(displayNetUsd).toFixed(2)}
                        </div>
                        {normStatus === 'success' && (
                          <span className="text-[10px] font-semibold text-emerald-500">Success</span>
                        )}
                        {normStatus === 'failed' && (
                          <span className="text-[10px] font-semibold text-red-500">Failed</span>
                        )}
                        {normStatus === 'pending' && (
                          <span className="text-[10px] font-semibold text-amber-500">Pending</span>
                        )}
                        {(normStatus === 'failed' || bottleneck !== 'None') &&
                          bottleneck !== 'None' && (
                            <span className={`mt-1 inline-flex px-2 py-0.5 rounded-md border text-[10px] font-semibold ${bottleneckBadgeClass(bottleneck)}`}>
                              {bottleneck}
                            </span>
                          )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                      <span className="truncate">{item.route}</span>
                      <span className="font-mono tabular-nums shrink-0">
                        ${item.borrowUsd.toLocaleString()} · Gas ${gasUsd.toFixed(2)}
                      </span>
                    </div>

                    {isExpanded && (
                      <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                        <p className="text-slate-600 dark:text-slate-300">{item.detail}</p>
                        <div className="rounded-md border border-slate-800 bg-[#0F1622] p-2">
                          <button type="button" onClick={(event) => { event.stopPropagation(); onGoToFeed(); }} className="mb-2 text-amber-300 cursor-pointer">Replay in Fork Sim →</button>
                          <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                            {['Flash loan', 'Swap leg 1', 'Swap leg 2', 'Repay', 'Profit check', 'Transfer'].map((step, index) => (
                              <span key={step} className="text-slate-300">{index + 1}. {step}</span>
                            ))}
                          </div>
                        </div>
                        {hasTxHash && item.txHash && (
                          <div className="flex items-center justify-between gap-2 rounded bg-slate-100 dark:bg-[#0B0F17] px-2.5 py-1.5 font-mono text-[11px]">
                            <span className="truncate">{item.txHash}</span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleCopy(item.id, item.txHash!);
                              }}
                              className="text-amber-400 font-sans font-medium shrink-0 cursor-pointer"
                            >
                              {copiedId === item.id ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        )}
                        {item.explorerUrl && (
                          <a
                            href={item.explorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 text-amber-400 font-medium"
                          >
                            <span>View on Explorer</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
