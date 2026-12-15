import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Wallet,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ChainKey,
  ContractExecutionRecord,
  DryRunLedgerSummary,
  FlashLoanProviderKey,
  RealtimeWalletBalance,
} from '../types/arbitrage.ts';
import {
  buildCalendarMonthGrid,
  buildDailyPnlMap,
  buildPnlTimeline,
  getExecutionNetPnlUsd,
  groupExecutionsByDate,
  toLocalDateKey,
  type HeatmapScope,
  type PnlChartPoint,
  type WalletBalanceSnapshot,
} from '../lib/executionAnalytics.ts';
import {
  APP_TIMEZONE_LABEL,
  formatZambiaDateTime,
  formatZambiaMonthYear,
  formatZambiaTime,
  getCurrentZambiaMonthYear,
} from '../lib/timezone.ts';
import { executeArbitrageTransaction, type WalletState } from '../utils/wallet.ts';
import type { CircuitBreakerEvaluation } from '../utils/circuitBreaker.ts';

interface ContractExecutionHistoryProps {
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
  onUpdateDryRunLedger: (opts: { startingBalanceUsd?: number; resetBaseline?: boolean }) => Promise<void>;
  onWalletExecuted?: () => void;
  autoExecuteExecutionId?: string | null;
  onAutoExecuteHandled?: () => void;
  customPrivateRpcUrls?: Partial<Record<ChainKey, string>>;
  evaluateCircuitBreakers?: (chainId: ChainKey) => CircuitBreakerEvaluation;
  emergencyPaused?: boolean;
  maxGasGwei?: number | null;
  dailyLossLimitUsd?: number | null;
  todayLiveLossUsd?: number;
}

const CHAIN_OPTIONS: Array<{ id: ChainKey; label: string; chainIdNum: number }> = [
  { id: 'ethereum', label: 'Ethereum Mainnet', chainIdNum: 1 },
  { id: 'arbitrum', label: 'Arbitrum One', chainIdNum: 42161 },
  { id: 'base', label: 'Base', chainIdNum: 8453 },
  { id: 'optimism', label: 'OP Mainnet', chainIdNum: 10 },
  { id: 'polygon', label: 'Polygon PoS', chainIdNum: 137 },
  { id: 'bsc', label: 'BNB Smart Chain', chainIdNum: 56 },
  { id: 'avalanche', label: 'Avalanche C-Chain', chainIdNum: 43114 },
];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatSignedUsd(value: number): string {
  const sign = value >= 0 ? '+' : '-';
  return `${sign}$${Math.abs(value).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function getHeatmapCellStyle(
  intensity: -3 | -2 | -1 | 0 | 1 | 2 | 3 | 4,
  inCurrentMonth: boolean
): string {
  if (!inCurrentMonth) {
    return 'bg-slate-50/40 dark:bg-[#0B0F17]/40 border-slate-100 dark:border-slate-800/40 text-slate-400 dark:text-slate-600';
  }
  switch (intensity) {
    case 4:
      return 'bg-emerald-600 border-emerald-500 text-white';
    case 3:
      return 'bg-emerald-500/85 border-emerald-400 text-white';
    case 2:
      return 'bg-emerald-500/45 border-emerald-500/40 text-emerald-950 dark:text-emerald-50';
    case 1:
      return 'bg-emerald-500/20 border-emerald-500/30 text-emerald-900 dark:text-emerald-200';
    case -1:
      return 'bg-red-500/20 border-red-500/30 text-red-900 dark:text-red-200';
    case -2:
      return 'bg-red-500/45 border-red-500/40 text-red-950 dark:text-red-50';
    case -3:
      return 'bg-red-600/85 border-red-500 text-white';
    default:
      return 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300';
  }
}

function CustomPnlTooltip({
  active,
  payload,
  chartMetric,
}: {
  active?: boolean;
  payload?: Array<{ payload?: PnlChartPoint }>;
  chartMetric: 'pnl' | 'balance';
}) {
  if (!active || !payload || payload.length === 0 || !payload[0]?.payload) return null;
  const pt = payload[0].payload;
  return (
    <div className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D121D] px-3 py-2.5 shadow-lg text-xs space-y-1.5 min-w-[210px]">
      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
        {pt.timeFull}
      </div>
      {pt.eventPair && (
        <div className="font-semibold text-slate-900 dark:text-slate-100">
          {pt.eventPair}{' '}
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            ({formatSignedUsd(pt.tradeDeltaUsd)})
          </span>
        </div>
      )}
      <div className="space-y-1 pt-1 border-t border-slate-200/80 dark:border-slate-800 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-amber-600 dark:text-amber-400 font-sans">
            {chartMetric === 'pnl' ? 'Dry-Run P&L:' : 'Dry-Run Balance:'}
          </span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {chartMetric === 'pnl'
              ? formatSignedUsd(pt.dryRunPnlUsd)
              : `$${pt.dryRunBalanceUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-emerald-600 dark:text-emerald-400 font-sans">
            {chartMetric === 'pnl' ? 'Real-Time P&L:' : 'Live Wallet Balance:'}
          </span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {chartMetric === 'pnl'
              ? formatSignedUsd(pt.realTimePnlUsd)
              : pt.realTimeBalanceUsd !== null
                ? `$${pt.realTimeBalanceUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : 'Wallet disconnected'}
          </span>
        </div>
      </div>
    </div>
  );
}

export function ContractExecutionHistory({
  executions,
  dryRunLedger,
  loading,
  wallet,
  liveBalance = null,
  walletBalanceHistory = [],
  executorAddress,
  getExecutorAddress,
  liveExecutionEnabled = false,
  serverLiveAllowed = false,
  executionMode = 'simulation',
  onChangeExecutionMode,
  onConnectWallet,
  onRefresh,
  onCreateExecution,
  onUpdateExecution,
  onDeleteExecution,
  onUpdateDryRunLedger,
  onWalletExecuted,
  autoExecuteExecutionId,
  onAutoExecuteHandled,
  customPrivateRpcUrls = {},
  evaluateCircuitBreakers: evaluateCircuitBreakerForChain,
  emergencyPaused = false,
  maxGasGwei = null,
  dailyLossLimitUsd = null,
  todayLiveLossUsd = 0,
}: ContractExecutionHistoryProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'waiting' | 'executed' | 'dry_run' | 'real_time'>('all');
  const [selectedDateKey, setSelectedDateKey] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const autoExecutionHandledRef = useRef<string | null>(null);
  const [editingCapital, setEditingCapital] = useState<boolean>(false);
  const [capitalInput, setCapitalInput] = useState<string>(
    String(dryRunLedger.startingBalanceUsd)
  );
  const [ledgerBusy, setLedgerBusy] = useState<boolean>(false);

  // Chart & Calendar Heatmap controls
  const [chartMetric, setChartMetric] = useState<'pnl' | 'balance'>('pnl');
  const [chartSeriesFilter, setChartSeriesFilter] = useState<'both' | 'dry_run' | 'real_time'>('both');
  const [heatmapScope, setHeatmapScope] = useState<HeatmapScope>('combined');
  const [heatmapMonth, setHeatmapMonth] = useState<{ year: number; month: number }>(() =>
    getCurrentZambiaMonthYear()
  );

  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [customChainId, setCustomChainId] = useState<ChainKey>('arbitrum');
  const [customPair, setCustomPair] = useState<string>('WETH/USDC');
  const [customRoute, setCustomRoute] = useState<string>('Uniswap V3 -> Camelot V3');
  const [customProvider, setCustomProvider] = useState<FlashLoanProviderKey>('balancer_v2');
  const resolvedCustomDefault = getExecutorAddress
    ? getExecutorAddress(customChainId)
    : executorAddress;
  const [customTarget, setCustomTarget] = useState<string>(resolvedCustomDefault);
  const lastAutoTargetRef = useRef<string>(resolvedCustomDefault);
  useEffect(() => {
    if (customTarget === lastAutoTargetRef.current) {
      setCustomTarget(resolvedCustomDefault);
    }
    lastAutoTargetRef.current = resolvedCustomDefault;
  }, [resolvedCustomDefault, customTarget]);
  const [customBorrowUsd, setCustomBorrowUsd] = useState<number>(25000);
  const [customProfitUsd, setCustomProfitUsd] = useState<number>(42.5);
  const [customCalldata, setCustomCalldata] = useState<string>('0x12345678');

  const stats = useMemo(() => {
    const waiting = executions.filter((e) => e.status === 'waiting').length;
    const confirmed = executions.filter((e) => e.status === 'confirmed').length;
    const dryRuns = executions.filter((e) => e.status === 'dry_run').length;
    const failed = executions.filter((e) => e.status === 'failed').length;
    const realizedConfirmedUsd = executions
      .filter((e) => e.status === 'confirmed' || (e.status === 'failed' && !e.isDryRun))
      .reduce((acc, e) => acc + getExecutionNetPnlUsd(e), 0);
    const realizedVolumeUsd = executions
      .filter((e) => e.status === 'confirmed')
      .reduce((acc, e) => acc + e.borrowUsd, 0);

    const walletDeltaUsd =
      walletBalanceHistory.length >= 2
        ? walletBalanceHistory[walletBalanceHistory.length - 1].totalUsd -
          walletBalanceHistory[0].totalUsd
        : 0;
    const totalRealTimePnlUsd = Number((realizedConfirmedUsd + walletDeltaUsd).toFixed(2));

    return {
      waiting,
      confirmed,
      dryRuns,
      failed,
      realizedConfirmedUsd: Number(realizedConfirmedUsd.toFixed(2)),
      realizedVolumeUsd: Number(realizedVolumeUsd.toFixed(2)),
      walletDeltaUsd: Number(walletDeltaUsd.toFixed(2)),
      totalRealTimePnlUsd,
    };
  }, [executions, walletBalanceHistory]);

  const pnlTimeline = useMemo(
    () =>
      buildPnlTimeline({
        executions,
        dryRunLedger,
        walletBalanceHistory,
      }),
    [executions, dryRunLedger, walletBalanceHistory]
  );

  const dailyPnlMap = useMemo(
    () => buildDailyPnlMap(executions, heatmapScope),
    [executions, heatmapScope]
  );

  const calendarGrid = useMemo(
    () => buildCalendarMonthGrid(heatmapMonth.year, heatmapMonth.month, dailyPnlMap),
    [heatmapMonth.year, heatmapMonth.month, dailyPnlMap]
  );

  const bestProfitDay = useMemo(() => {
    let best: { dateKey: string; pnlUsd: number } | null = null;
    for (const bucket of dailyPnlMap.values()) {
      if (bucket.pnlUsd > 0 && (!best || bucket.pnlUsd > best.pnlUsd)) {
        best = { dateKey: bucket.dateKey, pnlUsd: bucket.pnlUsd };
      }
    }
    return best;
  }, [dailyPnlMap]);

  const selectedDayBucket = selectedDateKey ? dailyPnlMap.get(selectedDateKey) ?? null : null;

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return executions.filter((item) => {
      if (filterMode === 'waiting' && item.status !== 'waiting') return false;
      if (filterMode === 'executed' && item.status === 'waiting') return false;
      if (filterMode === 'dry_run' && item.status !== 'dry_run' && !item.isDryRun) return false;
      if (filterMode === 'real_time' && item.status !== 'confirmed') return false;
      if (selectedDateKey) {
        const ts = item.executedAt ?? item.createdAt;
        if (toLocalDateKey(ts) !== selectedDateKey) return false;
      }
      if (q) {
        const hay = `${item.pair} ${item.route} ${item.chainName} ${item.targetContract} ${item.txHash ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [executions, filterMode, selectedDateKey, searchQuery]);

  const groupedByDate = useMemo(() => groupExecutionsByDate(filtered), [filtered]);

  const monthLabel = useMemo(
    () => formatZambiaMonthYear(heatmapMonth.year, heatmapMonth.month),
    [heatmapMonth]
  );

  const stepMonth = (delta: number) => {
    setHeatmapMonth((prev) => {
      const totalMonths = prev.year * 12 + prev.month + delta;
      const year = Math.floor(totalMonths / 12);
      const month = ((totalMonths % 12) + 12) % 12;
      return { year, month };
    });
  };

  const handleCopyHex = async (id: string, hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      setActionError('Clipboard access blocked in preview frame.');
    }
  };

  const handleRunQueuedItem = async (item: ContractExecutionRecord, dryRunOnly: boolean) => {
    if (!dryRunOnly) {
      const breaker = evaluateCircuitBreakerForChain?.(item.chainId);
      if (breaker && !breaker.allowed) {
        setActionError(breaker.reason ?? 'Circuit breaker blocked this live execution.');
        return;
      }
    }
    if (!dryRunOnly && emergencyPaused) {
      setActionError('Emergency Kill Switch is ACTIVE — resume trading before broadcasting queued Live trades.');
      return;
    }
    if (!dryRunOnly && !liveExecutionEnabled) {
      setActionError(
        'Live transaction execution is disabled (LIVE_EXECUTION_ENABLED=false). Use Dry-Run for read-only simulation.'
      );
      return;
    }
    setBusyId(item.id);
    setActionError(null);
    try {
      const receipt = await executeArbitrageTransaction({
        chainId: item.chainId,
        chainIdNum: item.chainIdNum,
        targetContract: item.targetContract,
        calldataHex: item.calldataHex,
        maxFeePerGasGwei: item.maxFeePerGasGwei,
        maxPriorityFeeGwei: item.maxPriorityFeeGwei,
        estimatedGasUnits: item.estimatedGasUnits,
        dryRunOnly,
        mevProtection: item.mevProtection ?? (item.chainId === 'ethereum' ? 'flashbots_fast' : 'mev_blocker'),
        customPrivateRpcUrl: customPrivateRpcUrls[item.chainId],
        emergencyPaused,
        maxGasGwei,
        dailyLossLimitUsd,
        todayLiveLossUsd,
        liquidityBlockHeight: item.liquidityBlockHeight ?? undefined,
      });

      const nextStatus =
        receipt.status === 'failed'
          ? 'failed'
          : !dryRunOnly && receipt.status === 'confirmed'
            ? 'confirmed'
            : 'dry_run';
      const gasPaidUsd = receipt.gasPaidUsd ?? (dryRunOnly ? 0 : item.feesAndGasUsd ?? 0);
      const netPnlUsd =
        nextStatus === 'failed' ? -gasPaidUsd : item.expectedNetProfitUsd;

      await onUpdateExecution(item.id, {
        status: nextStatus,
        mode: dryRunOnly ? 'paper_dry_run' : 'onchain',
        isDryRun: dryRunOnly,
        txHash: receipt.txHash || undefined,
        blockNumber: receipt.blockNumber,
        blockAgeAtExecution: receipt.blockAgeAtExecution ?? item.blockAgeAtExecution ?? null,
        gasPaidUsd,
        netPnlUsd,
        explorerUrl: receipt.explorerUrl,
        detail: receipt.detail,
        walletAddress: wallet.address,
      });
      onWalletExecuted?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Transaction aborted or rejected.';
      setActionError(msg);
      await onUpdateExecution(item.id, {
        status: 'failed',
        mode: dryRunOnly ? 'paper_dry_run' : 'onchain',
        isDryRun: dryRunOnly,
        detail: msg,
        walletAddress: wallet.address,
      });
    } finally {
      setBusyId(null);
    }
  };

  useEffect(() => {
    if (!autoExecuteExecutionId || autoExecutionHandledRef.current === autoExecuteExecutionId) return;
    if (!wallet.connected || wallet.connectionMethod === 'watch') return;
    const item = executions.find((candidate) => candidate.id === autoExecuteExecutionId);
    if (!item || item.status !== 'waiting') return;
    autoExecutionHandledRef.current = autoExecuteExecutionId;
    onAutoExecuteHandled?.();
    void handleRunQueuedItem(item, false);
  }, [autoExecuteExecutionId, executions, onAutoExecuteHandled, wallet.connected, wallet.connectionMethod]);

  const handleRequeue = async (item: ContractExecutionRecord) => {
    setBusyId(item.id);
    setActionError(null);
    try {
      await onCreateExecution({
        chainId: item.chainId,
        pair: item.pair,
        route: item.route,
        flashLoanProvider: item.flashLoanProvider,
        targetContract: item.targetContract,
        calldataHex: item.calldataHex,
        borrowUsd: item.borrowUsd,
        expectedNetProfitUsd: item.expectedNetProfitUsd,
        estimatedGasUnits: item.estimatedGasUnits,
        maxFeePerGasGwei: item.maxFeePerGasGwei,
        maxPriorityFeeGwei: item.maxPriorityFeeGwei,
        status: 'waiting',
        mode: 'queued',
        detail: 'Re-queued from execution history.',
        walletAddress: wallet.address,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to re-queue contract.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAddCustom = async () => {
    setActionError(null);
    try {
      await onCreateExecution({
        chainId: customChainId,
        pair: customPair,
        route: customRoute,
        flashLoanProvider: customProvider,
        targetContract: customTarget,
        calldataHex: customCalldata.trim() || '0x',
        borrowUsd: customBorrowUsd,
        expectedNetProfitUsd: customProfitUsd,
        estimatedGasUnits: 340_000,
        maxFeePerGasGwei: 1.5,
        maxPriorityFeeGwei: 0.1,
        status: 'waiting',
        mode: 'queued',
        detail: 'Manually queued for execution.',
        walletAddress: wallet.address,
      });
      setShowAddForm(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not queue contract.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Execution Ledger, P&amp;L Analytics &amp; Balance Dashboard
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Track simulated dry-run equity alongside live wallet balances, daily P&amp;L intensity, and chronological execution history.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          {!wallet.connected && (
            <button
              type="button"
              onClick={() => void onConnectWallet()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111724] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>Connect Wallet</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs rounded-md vektor-tricolor-btn transition-all cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Queue Custom Contract</span>
          </button>
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111724] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Unified Balance & Transaction Summary Dashboard */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-amber-400" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Balance &amp; Transaction Summary Dashboard
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Dry-run baseline since{' '}
                {dryRunLedger.resetAt > 0
                  ? formatZambiaDateTime(dryRunLedger.resetAt)
                  : 'session start'}{' '}
                · Time zone: {APP_TIMEZONE_LABEL}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {editingCapital ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={0}
                  step="100"
                  value={capitalInput}
                  onChange={(e) => setCapitalInput(e.target.value)}
                  aria-label="Starting dry-run balance USD"
                  className="w-28 px-2.5 py-1 text-xs font-mono tabular-nums rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  disabled={ledgerBusy}
                  onClick={async () => {
                    const parsed = Number(capitalInput);
                    if (!Number.isFinite(parsed) || parsed < 0) return;
                    setLedgerBusy(true);
                    try {
                      await onUpdateDryRunLedger({ startingBalanceUsd: parsed });
                      setEditingCapital(false);
                    } finally {
                      setLedgerBusy(false);
                    }
                  }}
                  className="px-2.5 py-1 text-xs rounded vektor-tricolor-btn disabled:opacity-50 cursor-pointer"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCapitalInput(String(dryRunLedger.startingBalanceUsd));
                    setEditingCapital(false);
                  }}
                  className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setCapitalInput(String(dryRunLedger.startingBalanceUsd));
                  setEditingCapital(true);
                }}
                className="px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Set Starting Balance
              </button>
            )}
            <button
              type="button"
              disabled={ledgerBusy}
              onClick={async () => {
                setLedgerBusy(true);
                try {
                  await onUpdateDryRunLedger({ resetBaseline: true });
                } finally {
                  setLedgerBusy(false);
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset P&amp;L</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Card 1: Dry-Run Paper Balance */}
          <div className="rounded-md border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-3.5 py-3 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Dry-Run Paper Balance</span>
              <span className="font-mono text-amber-600 dark:text-amber-400">SIM</span>
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              ${dryRunLedger.currentBalanceUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
              <span className="text-slate-500 dark:text-slate-400">
                Start: ${dryRunLedger.startingBalanceUsd.toLocaleString()}
              </span>
              <span
                className={
                  dryRunLedger.netPnlUsd >= 0
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : 'text-red-600 dark:text-red-400 font-semibold'
                }
              >
                {formatSignedUsd(dryRunLedger.netPnlUsd)} ({dryRunLedger.roiPct >= 0 ? '+' : ''}
                {dryRunLedger.roiPct.toFixed(2)}%)
              </span>
            </div>
          </div>

          {/* Card 2: Real-Time Money Balance & P&L */}
          <div className="rounded-md border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-3.5 py-3 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Real-Time Money Balance</span>
              <span className="font-mono text-emerald-600 dark:text-emerald-400">
                {wallet.connected ? 'LIVE RPC' : 'OFFLINE'}
              </span>
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {wallet.connected && liveBalance
                ? `$${liveBalance.totalPortfolioUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : wallet.connected
                  ? 'Syncing...'
                  : '$0.00'}
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
              <span className="text-slate-500 dark:text-slate-400">
                {wallet.connected && liveBalance?.activeChain
                  ? `${liveBalance.activeChain.nativeBalance.toFixed(4)} ${liveBalance.activeChain.nativeSymbol}`
                  : 'Real-Time P&L:'}
              </span>
              <span
                className={
                  stats.totalRealTimePnlUsd >= 0
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : 'text-red-600 dark:text-red-400 font-semibold'
                }
              >
                {formatSignedUsd(stats.totalRealTimePnlUsd)}
              </span>
            </div>
          </div>

          {/* Card 3: Volume, Gains, Losses & Fees */}
          <div className="rounded-md border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-3.5 py-3 space-y-1">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Gains / Losses &amp; Volume
            </div>
            <div className="text-sm font-semibold font-mono tabular-nums flex items-center gap-2 pt-0.5">
              <span className="text-emerald-600 dark:text-emerald-400">
                +${dryRunLedger.totalProfitUsd.toFixed(2)}
              </span>
              <span className="text-slate-400">/</span>
              <span className="text-red-600 dark:text-red-400">
                -${dryRunLedger.totalLossUsd.toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 pt-1">
              <span>
                Vol: ${(dryRunLedger.totalVolumeUsd + stats.realizedVolumeUsd).toLocaleString()}
              </span>
              <span>Fees: ${dryRunLedger.totalFeesAndGasUsd.toFixed(2)}</span>
            </div>
          </div>

          {/* Card 4: Execution Breakdown & Best Day */}
          <div className="rounded-md border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-3.5 py-3 space-y-1">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Transactions &amp; Win Rate
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {executions.length} tx · {dryRunLedger.winningCount}W/{dryRunLedger.losingCount}L
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span>
                {stats.confirmed} real · {stats.dryRuns} sim · {stats.waiting} wait
              </span>
              <span className="text-emerald-600 dark:text-emerald-400">
                {bestProfitDay ? `Peak ${formatSignedUsd(bestProfitDay.pnlUsd)}` : `${dryRunLedger.winRatePct.toFixed(0)}% win`}
              </span>
            </div>
          </div>
        </div>

        {/* Live Wallet Multi-Chain Holdings Bar */}
        {wallet.connected && liveBalance && liveBalance.chains.length > 0 && (
          <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                Connected Wallet ({wallet.address?.slice(0, 6)}...{wallet.address?.slice(-4)}) Multi-Chain Real-Time Balances
              </span>
              <span className="font-mono tabular-nums">
                Session Delta: {formatSignedUsd(stats.walletDeltaUsd)} · On-Chain Confirmed:{' '}
                {formatSignedUsd(stats.realizedConfirmedUsd)}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              {liveBalance.chains.map((c) => (
                <div
                  key={c.chainId}
                  className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-2.5 py-1.5 text-[11px]"
                >
                  <div className="flex items-center justify-between font-medium text-slate-800 dark:text-slate-200">
                    <span>{c.shortName}</span>
                    <span className="font-mono tabular-nums">${c.totalUsd.toFixed(2)}</span>
                  </div>
                  <div className="font-mono tabular-nums text-[10px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {c.nativeBalance.toFixed(3)} {c.nativeSymbol} · {c.usdcBalance.toFixed(1)} USDC
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Analytics Grid: Recharts Cumulative P&L Line Chart + Daily P&L Calendar Heatmap */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Recharts Cumulative P&L Line Chart */}
        <section className="xl:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-amber-400" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Cumulative P&amp;L Growth (Dry-Run vs Real-Time Money)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Plots cumulative dry-run ledger P&amp;L alongside real-time wallet balance delta and confirmed on-chain P&amp;L.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded text-[11px]">
                <button
                  type="button"
                  onClick={() => setChartMetric('pnl')}
                  className={`px-2 py-1 rounded font-medium cursor-pointer border ${
                    chartMetric === 'pnl'
                      ? 'vektor-tricolor-pill text-slate-900 dark:text-amber-200 shadow-sm'
                      : 'border-transparent text-slate-500 dark:text-slate-400'
                  }`}
                >
                  Cum. P&amp;L ($)
                </button>
                <button
                  type="button"
                  onClick={() => setChartMetric('balance')}
                  className={`px-2 py-1 rounded font-medium cursor-pointer border ${
                    chartMetric === 'balance'
                      ? 'vektor-tricolor-pill text-slate-900 dark:text-amber-200 shadow-sm'
                      : 'border-transparent text-slate-500 dark:text-slate-400'
                  }`}
                >
                  Balance ($)
                </button>
              </div>

              <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded text-[11px]">
                {(
                  [
                    ['both', 'Both'],
                    ['dry_run', 'Dry-Run'],
                    ['real_time', 'Real-Time'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setChartSeriesFilter(key)}
                    className={`px-2 py-1 rounded font-medium cursor-pointer border ${
                      chartSeriesFilter === key
                        ? 'vektor-tricolor-pill text-slate-900 dark:text-amber-200 shadow-sm'
                        : 'border-transparent text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={pnlTimeline} margin={{ top: 10, right: 16, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.2)" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: '#94a3b8' }}
                  tickLine={false}
                  axisLine={{ stroke: 'rgba(148, 163, 184, 0.25)' }}
                  minTickGap={24}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: '#94a3b8' }}
                  tickLine={false}
                  axisLine={{ stroke: 'rgba(148, 163, 184, 0.25)' }}
                  tickFormatter={(v: number) => `$${v.toLocaleString()}`}
                  width={62}
                />
                {chartMetric === 'pnl' && (
                  <ReferenceLine y={0} stroke="rgba(148, 163, 184, 0.45)" strokeDasharray="4 4" />
                )}
                <Tooltip content={<CustomPnlTooltip chartMetric={chartMetric} />} />
                <Legend wrapperStyle={{ fontSize: '11px' }} />

                {(chartSeriesFilter === 'both' || chartSeriesFilter === 'dry_run') && (
                  <Line
                    type="monotone"
                    dataKey={chartMetric === 'pnl' ? 'dryRunPnlUsd' : 'dryRunBalanceUsd'}
                    name={chartMetric === 'pnl' ? 'Dry-Run Cumulative P&L' : 'Dry-Run Account Balance'}
                    stroke="#facc15"
                    strokeWidth={2.25}
                    dot={{ r: 3, strokeWidth: 1.5 }}
                    activeDot={{ r: 5 }}
                    isAnimationActive={false}
                  />
                )}

                {(chartSeriesFilter === 'both' || chartSeriesFilter === 'real_time') && (
                  <Line
                    type="monotone"
                    dataKey={chartMetric === 'pnl' ? 'realTimePnlUsd' : 'realTimeBalanceUsd'}
                    name={chartMetric === 'pnl' ? 'Real-Time Money P&L' : 'Live Wallet Balance'}
                    stroke="#10b981"
                    strokeWidth={2.25}
                    dot={{ r: 3, strokeWidth: 1.5 }}
                    activeDot={{ r: 5 }}
                    connectNulls
                    isAnimationActive={false}
                  />
                )}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Daily P&L Calendar Heatmap */}
        <section className="xl:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarDays className="w-4 h-4 text-emerald-500" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Daily P&amp;L Calendar Heatmap
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Daily buckets in {APP_TIMEZONE_LABEL} · Click a day to filter
                </p>
              </div>
            </div>

            <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded text-[11px]">
              {(
                [
                  ['combined', 'All'],
                  ['dry_run', 'Dry-Run'],
                  ['real_time', 'Real'],
                ] as const
              ).map(([scope, label]) => (
                <button
                  key={scope}
                  type="button"
                  onClick={() => setHeatmapScope(scope)}
                  className={`px-2 py-1 rounded font-medium cursor-pointer border ${
                    heatmapScope === scope
                      ? 'vektor-tricolor-pill text-slate-900 dark:text-amber-200 shadow-sm'
                      : 'border-transparent text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between text-xs pt-0.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => stepMonth(-1)}
                aria-label="Previous month"
                className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 font-semibold text-slate-900 dark:text-slate-100 min-w-[125px] text-center">
                {monthLabel}
              </span>
              <button
                type="button"
                onClick={() => stepMonth(1)}
                aria-label="Next month"
                className="p-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="text-[11px] font-mono tabular-nums">
              <span className="text-slate-500 dark:text-slate-400">Month: </span>
              <span
                className={
                  calendarGrid.monthNetPnlUsd >= 0
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : 'text-red-600 dark:text-red-400 font-semibold'
                }
              >
                {formatSignedUsd(calendarGrid.monthNetPnlUsd)}
              </span>
              <span className="text-slate-400"> · {calendarGrid.activeDays}d</span>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-slate-500 dark:text-slate-400">
            {WEEKDAYS.map((d) => (
              <div key={d} className="py-1">
                {d}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {calendarGrid.cells.map((cell) => {
              const isSelected = selectedDateKey === cell.dateKey;
              const style = getHeatmapCellStyle(cell.intensityLevel, cell.inCurrentMonth);
              const titleText = cell.bucket
                ? `${cell.dateKey}: ${formatSignedUsd(cell.bucket.pnlUsd)} (${cell.bucket.tradeCount} tx · ${cell.bucket.winCount}W/${cell.bucket.lossCount}L)`
                : `${cell.dateKey}: No executed transactions`;

              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  title={titleText}
                  onClick={() =>
                    setSelectedDateKey((prev) => (prev === cell.dateKey ? '' : cell.dateKey))
                  }
                  className={`h-11 rounded border px-1 py-0.5 flex flex-col items-center justify-between transition-all cursor-pointer ${style} ${
                    isSelected
                      ? 'ring-2 ring-amber-400 ring-offset-1 dark:ring-offset-[#111724]'
                      : cell.isToday
                        ? 'ring-1 ring-amber-400/70'
                        : ''
                  }`}
                >
                  <span className="text-[10px] font-mono leading-none self-start">
                    {cell.dayOfMonth}
                  </span>
                  {cell.bucket ? (
                    <span className="text-[9px] font-mono tabular-nums font-semibold leading-none truncate max-w-full">
                      {cell.bucket.pnlUsd >= 0 ? '+' : '-'}$
                      {Math.abs(cell.bucket.pnlUsd) >= 100
                        ? Math.round(Math.abs(cell.bucket.pnlUsd))
                        : Math.abs(cell.bucket.pnlUsd).toFixed(0)}
                    </span>
                  ) : (
                    <span className="text-[9px] opacity-30 leading-none">·</span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Intensity Scale & Selected Day Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10px] text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-1">
              <span>Loss</span>
              <span className="w-3 h-3 rounded-sm bg-red-600/80 border border-red-500" />
              <span className="w-3 h-3 rounded-sm bg-red-500/30 border border-red-500/30" />
              <span className="w-3 h-3 rounded-sm bg-slate-100 dark:bg-[#0B0F17] border border-slate-300 dark:border-slate-700" />
              <span className="w-3 h-3 rounded-sm bg-emerald-500/20 border border-emerald-500/30" />
              <span className="w-3 h-3 rounded-sm bg-emerald-500/50 border border-emerald-500/40" />
              <span className="w-3 h-3 rounded-sm bg-emerald-600 border border-emerald-500" />
              <span>Peak Profit</span>
            </div>
            {calendarGrid.maxProfitUsd > 0 && (
              <span className="font-mono tabular-nums">
                Max day: +${calendarGrid.maxProfitUsd.toFixed(2)}
              </span>
            )}
          </div>

          {selectedDateKey && (
            <div className="rounded-md border border-amber-400/40 bg-amber-500/10 px-3 py-2 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  Selected Date: {selectedDateKey}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {selectedDayBucket
                    ? `${formatSignedUsd(selectedDayBucket.pnlUsd)} (${selectedDayBucket.tradeCount} tx · ${selectedDayBucket.winCount}W/${selectedDayBucket.lossCount}L/${selectedDayBucket.revertCount}R)`
                    : 'No completed trades logged on this date.'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDateKey('')}
                className="text-[11px] font-medium text-amber-600 dark:text-amber-400 hover:underline shrink-0 cursor-pointer"
              >
                Clear Date
              </button>
            </div>
          )}
        </section>
      </div>

      {showAddForm && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Queue Contract Call for Execution
            </h3>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400">Network</span>
              <select
                value={customChainId}
                onChange={(e) => {
                  const nextChain = e.target.value as ChainKey;
                  setCustomChainId(nextChain);
                  if (getExecutorAddress) {
                    const nextAddr = getExecutorAddress(nextChain);
                    setCustomTarget(nextAddr);
                    lastAutoTargetRef.current = nextAddr;
                  }
                }}
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              >
                {CHAIN_OPTIONS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400">Pair</span>
              <input
                type="text"
                value={customPair}
                onChange={(e) => setCustomPair(e.target.value)}
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400">Route</span>
              <input
                type="text"
                value={customRoute}
                onChange={(e) => setCustomRoute(e.target.value)}
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400">Lender</span>
              <select
                value={customProvider}
                onChange={(e) => setCustomProvider(e.target.value as FlashLoanProviderKey)}
                className="w-full px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              >
                <option value="balancer_v2">Balancer V2</option>
                <option value="aave_v3">Aave V3</option>
                <option value="uniswap_v3">Uniswap V3</option>
              </select>
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-slate-500 dark:text-slate-400">Executor Contract (0x...)</span>
              <input
                type="text"
                value={customTarget}
                onChange={(e) => setCustomTarget(e.target.value)}
                className="w-full px-3 py-2 font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400">Borrow Size (USD)</span>
              <input
                type="number"
                value={customBorrowUsd}
                onChange={(e) => setCustomBorrowUsd(Number(e.target.value))}
                className="w-full px-3 py-2 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 dark:text-slate-400">Est. Net Profit (USD)</span>
              <input
                type="number"
                step="0.1"
                value={customProfitUsd}
                onChange={(e) => setCustomProfitUsd(Number(e.target.value))}
                className="w-full px-3 py-2 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1 sm:col-span-2 lg:col-span-4">
              <span className="text-slate-500 dark:text-slate-400">Encoded Calldata (0x...)</span>
              <input
                type="text"
                value={customCalldata}
                onChange={(e) => setCustomCalldata(e.target.value)}
                className="w-full px-3 py-2 font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
              />
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleAddCustom}
              className="px-4 py-2 text-xs rounded-md vektor-tricolor-btn cursor-pointer"
            >
              Add to Waiting Queue
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div className="px-4 py-3 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
          {actionError}
        </div>
      )}

      {/* Transaction History by Date & Time Controls */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Transaction History by Date &amp; Time
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Chronologically grouped by execution date ({APP_TIMEZONE_LABEL}) with exact timestamps, route details, and P&amp;L attribution.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-md">
            {(
              [
                ['all', `All (${executions.length})`],
                ['waiting', `Waiting (${stats.waiting})`],
                ['executed', `Executed (${executions.length - stats.waiting})`],
                ['dry_run', `Dry-Runs (${stats.dryRuns})`],
                ['real_time', `Real-Time (${stats.confirmed})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterMode(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer border ${
                  filterMode === key
                    ? 'vektor-tricolor-pill text-slate-900 dark:text-amber-200 shadow-sm'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                aria-label="Filter transactions by date"
                value={selectedDateKey}
                onChange={(e) => setSelectedDateKey(e.target.value)}
                className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-400"
              />
              {selectedDateKey && (
                <button
                  type="button"
                  onClick={() => setSelectedDateKey('')}
                  className="px-2 py-1.5 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  All Dates
                </button>
              )}
            </div>

            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search pair, contract, tx hash, chain..."
              className="w-full sm:w-64 px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-400"
            />
          </div>
        </div>
      </div>

      {/* Grouped Date & Time Transaction Feed */}
      <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {groupedByDate.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {selectedDateKey
                ? `No transactions found on ${selectedDateKey}.`
                : filterMode === 'waiting'
                  ? 'No contracts currently waiting to be executed.'
                  : filterMode === 'dry_run'
                    ? 'No dry-run trades recorded yet.'
                    : filterMode === 'real_time'
                      ? 'No real-time on-chain executions recorded yet.'
                      : filterMode === 'executed'
                        ? 'No executed contracts recorded yet.'
                        : 'No queued or executed contracts yet.'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
              Select any route in <strong>Arbitrage Feed</strong> and click <strong>Queue</strong> or <strong>Dry-Run</strong>, run a simulation in <strong>Fork Sim</strong>, or click <strong>Queue Custom Contract</strong> above.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {groupedByDate.map((group) => (
              <div key={group.dateKey}>
                {/* Date Section Banner */}
                <div className="px-4 py-2 bg-slate-50/90 dark:bg-[#0D121D] border-b border-slate-200/80 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
                    <CalendarDays className="w-3.5 h-3.5 text-amber-400" />
                    <span>{group.dateLabel}</span>
                    <span className="font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400">
                      ({group.items.length} {group.items.length === 1 ? 'tx' : 'txs'})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums">
                    {group.dayVolumeUsd > 0 && (
                      <span className="text-slate-500 dark:text-slate-400">
                        Vol: ${group.dayVolumeUsd.toLocaleString()}
                      </span>
                    )}
                    <span
                      className={
                        group.dayDryRunPnlUsd >= 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-red-600 dark:text-red-400'
                      }
                    >
                      Dry-Run: {formatSignedUsd(group.dayDryRunPnlUsd)}
                    </span>
                    <span
                      className={
                        group.dayRealTimePnlUsd >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }
                    >
                      Real: {formatSignedUsd(group.dayRealTimePnlUsd)}
                    </span>
                  </div>
                </div>

                {/* Transactions within Date */}
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {group.items.map((item) => {
                    const isBusy = busyId === item.id;
                    const liveCircuitBreaker = evaluateCircuitBreakerForChain?.(item.chainId);
                    const ts = item.executedAt ?? item.createdAt;
                    const timeStr = formatZambiaTime(ts, {
                      includeSeconds: true,
                      includeZone: true,
                    });

                    return (
                      <div
                        key={item.id}
                        className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                      >
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 font-mono tabular-nums text-[11px] font-medium text-slate-700 dark:text-slate-300">
                              {timeStr}
                            </span>

                            {item.status === 'waiting' && (
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                                <Clock className="w-3.5 h-3.5" />
                                <span>Waiting to Execute</span>
                              </span>
                            )}
                            {item.status === 'confirmed' && (
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Executed On-Chain (Real)</span>
                              </span>
                            )}
                            {item.status === 'dry_run' && (
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                                <ShieldCheck className="w-3.5 h-3.5" />
                                <span>Dry-Run Verified</span>
                              </span>
                            )}
                            {item.status === 'failed' && (
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 dark:text-red-400">
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Failed / Reverted</span>
                              </span>
                            )}

                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                                item.mode === 'onchain'
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500'
                                  : item.mode === 'queued'
                                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-500'
                                    : 'border-amber-400/40 bg-amber-500/10 text-amber-500'
                              }`}
                            >
                              {item.mode === 'onchain'
                                ? 'LIVE ON-CHAIN'
                                : item.mode === 'queued'
                                  ? 'QUEUED'
                                  : 'SIM DRY-RUN'}
                            </span>

                            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {item.pair}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              {item.route} · {item.chainName}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                            <span>
                              Contract: {item.targetContract.slice(0, 8)}...{item.targetContract.slice(-6)}
                            </span>
                            <span>Borrow: ${item.borrowUsd.toLocaleString()}</span>
                            <span
                              className={
                                (item.netPnlUsd ?? item.expectedNetProfitUsd) >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                  : 'text-red-600 dark:text-red-400 font-semibold'
                              }
                            >
                              Net P&amp;L: {formatSignedUsd(item.netPnlUsd ?? item.expectedNetProfitUsd)}
                            </span>
                            {typeof (item.gasPaidUsd ?? item.feesAndGasUsd) === 'number' && (
                              <span className="text-slate-500 dark:text-slate-400">
                                Gas/Fees: ${(item.gasPaidUsd ?? item.feesAndGasUsd ?? 0).toFixed(2)}
                              </span>
                            )}
                            <span>Lender: {item.flashLoanProvider.toUpperCase()}</span>
                          </div>

                          <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>{item.detail}</span>
                            {item.txHash &&
                              item.txHash !==
                                '0x0000000000000000000000000000000000000000000000000000000000000000' && (
                                <span className="font-mono text-[11px]">
                                  Tx: {item.txHash.slice(0, 10)}...{item.txHash.slice(-6)}
                                </span>
                              )}
                            {item.blockNumber ? (
                              <span className="font-mono tabular-nums text-[11px]">
                                Block #{item.blockNumber.toLocaleString()}
                              </span>
                            ) : null}
                            {typeof item.blockAgeAtExecution === 'number' && (
                              <span className="font-mono tabular-nums text-[11px]">
                                Block Age: {item.blockAgeAtExecution} blk
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {item.status === 'waiting' ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRunQueuedItem(item, true)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                              >
                                <Play className="w-3 h-3" />
                                <span>Dry-Run</span>
                              </button>
                              {liveExecutionEnabled ? (
                                <button
                                  type="button"
                                  disabled={isBusy || !wallet.connected || wallet.connectionMethod === 'watch' || emergencyPaused || liveCircuitBreaker?.allowed === false}
                                  title={
                                    liveCircuitBreaker?.allowed === false
                                      ? liveCircuitBreaker.reason ?? 'Circuit breaker blocked live execution.'
                                      : emergencyPaused
                                        ? 'Emergency kill switch is active.'
                                        : !wallet.connected || wallet.connectionMethod === 'watch'
                                          ? 'Connect MetaMask, Rabby, or WalletConnect to sign live transactions'
                                          : 'Run live eth_call pre-flight then prompt wallet signature'
                                  }
                                  onClick={() => void handleRunQueuedItem(item, false)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                >
                                  <Zap className="w-3 h-3" />
                                  <span>{isBusy ? 'Signing...' : 'Execute Live'}</span>
                                </button>
                              ) : serverLiveAllowed && onChangeExecutionMode ? (
                                <button
                                  type="button"
                                  onClick={() => onChangeExecutionMode('live')}
                                  title="Simulation Mode active. Switch to Live Wallet Mode to execute on-chain."
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
                                >
                                  <Zap className="w-3 h-3" />
                                  <span>Go Live</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled
                                  title={
                                    executionMode === 'simulation'
                                      ? 'Simulation Mode is active'
                                      : 'Live transaction broadcasting is disabled (LIVE_EXECUTION_ENABLED=false)'
                                  }
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed"
                                >
                                  <Zap className="w-3 h-3" />
                                  <span>Sim-Only Locked</span>
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              {item.explorerUrl && (
                                <a
                                  href={item.explorerUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-amber-600 dark:text-amber-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <span>Explorer</span>
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRequeue(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Re-Queue</span>
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => void handleCopyHex(item.id, item.calldataHex)}
                            title="Copy encoded calldata"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            {copiedId === item.id ? (
                              <Check className="w-3 h-3 text-emerald-500" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>{copiedId === item.id ? 'Copied' : 'Hex'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void onDeleteExecution(item.id)}
                            title="Delete record"
                            aria-label="Delete contract execution record"
                            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
