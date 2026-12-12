import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bell,
  BellRing,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Filter,
  Flame,
  Info,
  Layers,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Trash2,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import type {
  ArbitrageOpportunity,
  ChainKey,
  ChainTelemetry,
  ContractExecutionRecord,
  MevProtectionMode,
  PriorityBoostTier,
  ProfitAlertConfig,
  ProfitAlertEvent,
  ScanAuditLog,
} from '../types/arbitrage.ts';
import {
  evaluateOpportunityBlockAge,
  MAX_OPPORTUNITY_BLOCK_AGE,
} from '../lib/blockAge.ts';
import {
  detectBatchOpportunityConflict,
  MAX_BATCH_OPPORTUNITIES,
  selectNonConflictingBatch,
} from '../lib/batchExecution.ts';
import { BatchExecuteDrawer } from './BatchExecuteDrawer.tsx';
import { PreTradeSimulator } from './PreTradeSimulator.tsx';
import { ChainIcon, DexIcon, PairIcons } from './TerminalBadges.tsx';
import { formatZambiaTime } from '../lib/timezone.ts';
import type { WalletState } from '../utils/wallet.ts';

interface OpportunityScannerProps {
  opportunities: ArbitrageOpportunity[];
  chains: ChainTelemetry[];
  loading: boolean;
  autoScan: boolean;
  onToggleAutoScan: () => void;
  onRefresh: () => void;
  executorAddress: string;
  getExecutorAddress?: (chainId: ChainKey) => string;
  wallet: WalletState;
  onConnectWallet: () => Promise<void>;
  onWalletExecuted?: () => void;
  onRecordExecution?: (
    payload: Omit<ContractExecutionRecord, 'id' | 'chainIdNum' | 'chainName' | 'createdAt' | 'executedAt'>
  ) => Promise<void>;
  onOpenExecutorSetup?: (chainId?: ChainKey) => void;
  selectedOpportunityId?: string | null;
  onSelectOpportunity?: (id: string | null) => void;
  profitAlertConfig: ProfitAlertConfig;
  onChangeProfitAlertConfig: (next: ProfitAlertConfig) => void;
  alertEvents: ProfitAlertEvent[];
  matchedOpportunityIds: Set<string>;
  onAcknowledgeAlert: (alertId: string) => void;
  onAcknowledgeAllAlerts: () => void;
  onClearAlertHistory: () => void;
  onTestProfitAlert: () => void;
  liveExecutionEnabled?: boolean;
  serverLiveAllowed?: boolean;
  executionMode?: 'simulation' | 'live';
  onChangeExecutionMode?: (mode: 'simulation' | 'live') => void;
  liveChainBlocks?: Partial<Record<ChainKey, number>>;
  wsStreamsActive?: number;
  blockAgeFeatureSeen?: boolean;
  onMarkBlockAgeFeatureSeen?: () => void;
  onAuditScanSummary?: (audit: Omit<ScanAuditLog, 'id'>) => void;
  customPrivateRpcUrls?: Partial<Record<ChainKey, string>>;
  onChangeCustomPrivateRpcUrl?: (chainId: ChainKey, url: string) => void;
  mevProtectionDefault?: MevProtectionMode;
  priorityBoostDefault?: PriorityBoostTier;
  onChangePriorityBoost?: (boost: PriorityBoostTier) => void;
  emergencyPaused?: boolean;
  maxGasGwei?: number | null;
  dailyLossLimitUsd?: number | null;
  todayLiveLossUsd?: number;
  isAuthenticated?: boolean;
  authReady?: boolean;
  onRequestAuth?: () => void;
}

const CHAIN_FILTERS: Array<{ key: 'all' | ChainKey; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'arbitrum', label: 'Arbitrum' },
  { key: 'base', label: 'Base' },
  { key: 'optimism', label: 'Optimism' },
  { key: 'ethereum', label: 'Ethereum' },
  { key: 'polygon', label: 'Polygon' },
  { key: 'bsc', label: 'BSC' },
  { key: 'avalanche', label: 'Avalanche' },
];

const MIN_PROFIT_CHIPS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Any' },
  { value: 0.5, label: '$0.50' },
  { value: 1, label: '$1' },
  { value: 5, label: '$5' },
  { value: 10, label: '$10' },
];

type SortByKey = 'highest_profit' | 'fastest' | 'lowest_gas';

function formatTimeAgo(detectedAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - detectedAt) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  return `${Math.floor(diffMin / 60)}h ago`;
}

export function OpportunityScanner({
  opportunities,
  chains,
  loading,
  autoScan,
  onToggleAutoScan,
  onRefresh,
  executorAddress,
  getExecutorAddress,
  wallet,
  onConnectWallet,
  onWalletExecuted,
  onRecordExecution,
  onOpenExecutorSetup,
  selectedOpportunityId,
  onSelectOpportunity,
  profitAlertConfig,
  onChangeProfitAlertConfig,
  alertEvents,
  matchedOpportunityIds,
  onAcknowledgeAlert,
  onAcknowledgeAllAlerts,
  onClearAlertHistory,
  onTestProfitAlert,
  liveExecutionEnabled = false,
  serverLiveAllowed = false,
  executionMode = 'simulation',
  onChangeExecutionMode,
  liveChainBlocks = {},
  wsStreamsActive = 0,
  blockAgeFeatureSeen = false,
  onMarkBlockAgeFeatureSeen,
  onAuditScanSummary,
  customPrivateRpcUrls = {},
  onChangeCustomPrivateRpcUrl,
  mevProtectionDefault = 'flashbots_fast',
  priorityBoostDefault = 1,
  onChangePriorityBoost,
  emergencyPaused = false,
  maxGasGwei = null,
  dailyLossLimitUsd = null,
  todayLiveLossUsd = 0,
  isAuthenticated = false,
  authReady = true,
  onRequestAuth,
}: OpportunityScannerProps) {
  const [chainFilter, setChainFilter] = useState<'all' | ChainKey>('all');
  const [minProfitUsd, setMinProfitUsd] = useState<number>(0);
  const [profitableOnly, setProfitableOnly] = useState<boolean>(true);
  const [sortBy, setSortBy] = useState<SortByKey>('highest_profit');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const [alertsPanelOpen, setAlertsPanelOpen] = useState<boolean>(false);
  const [blockAgeDrawerOpen, setBlockAgeDrawerOpen] = useState<boolean>(false);
  const [filteredDrawerOpen, setFilteredDrawerOpen] = useState<boolean>(false);
  const [batchMode, setBatchMode] = useState<boolean>(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [batchDrawerOpen, setBatchDrawerOpen] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const lastAuditKeyRef = useRef<string>('');

  // 1s live timer for "2s ago" timestamps and "<5s New" pulsing indicators
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const selectedId =
    selectedOpportunityId !== undefined ? selectedOpportunityId : localSelectedId;
  const setSelectedId = (id: string | null) => {
    if (onSelectOpportunity) onSelectOpportunity(id);
    else setLocalSelectedId(id);
  };

  const unreadAlertCount = useMemo(
    () => alertEvents.filter((evt) => !evt.acknowledged).length,
    [alertEvents]
  );

  const liveMatchedOpportunities = useMemo(
    () => opportunities.filter((o) => matchedOpportunityIds.has(o.id)),
    [opportunities, matchedOpportunityIds]
  );

  const mergedChainBlocks = useMemo(() => {
    const merged: Partial<Record<ChainKey, number>> = {};
    for (const c of chains) {
      if (c.blockNumber > 0) merged[c.chainId] = c.blockNumber;
    }
    for (const [k, blk] of Object.entries(liveChainBlocks)) {
      const ck = k as ChainKey;
      if (typeof blk === 'number' && blk > (merged[ck] ?? 0)) {
        merged[ck] = blk;
      }
    }
    return merged;
  }, [chains, liveChainBlocks]);

  const chainLatencyMap = useMemo(() => {
    const m = new Map<ChainKey, number>();
    for (const c of chains) {
      m.set(c.chainId, c.rpcLatencyMs > 0 ? c.rpcLatencyMs : 9999);
    }
    return m;
  }, [chains]);

  const liveTelemetrySummary = useMemo(() => {
    const targetChain =
      chainFilter !== 'all'
        ? chains.find((c) => c.chainId === chainFilter) ?? chains[0]
        : chains.find((c) => c.chainId === 'arbitrum') ?? chains[0];
    const healthyChains = chains.filter((c) => c.rpcLatencyMs > 0);
    const avgLatencyMs =
      healthyChains.length > 0
        ? Math.round(healthyChains.reduce((acc, c) => acc + c.rpcLatencyMs, 0) / healthyChains.length)
        : 0;
    const anyWs = wsStreamsActive > 0 || chains.some((c) => c.wsConnected);
    const activeHeadBlock = targetChain
      ? Math.max(targetChain.blockNumber, mergedChainBlocks[targetChain.chainId] ?? 0)
      : 0;
    return {
      chainLabel: targetChain?.shortName ?? 'NET',
      blockNumber: activeHeadBlock,
      avgLatencyMs: targetChain?.rpcLatencyMs || avgLatencyMs,
      wsActive: anyWs,
      wsStreamsCount: Math.max(wsStreamsActive, chains.filter((c) => c.wsConnected).length),
    };
  }, [chains, chainFilter, mergedChainBlocks, wsStreamsActive]);

  const handleToggleBrowserNotify = async (checked: boolean) => {
    if (checked && typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'default') {
        try {
          const perm = await Notification.requestPermission();
          if (perm !== 'granted') {
            onChangeProfitAlertConfig({ ...profitAlertConfig, browserNotifications: false });
            return;
          }
        } catch {
          // ignore
        }
      } else if (Notification.permission === 'denied') {
        onChangeProfitAlertConfig({ ...profitAlertConfig, browserNotifications: false });
        return;
      }
    }
    onChangeProfitAlertConfig({ ...profitAlertConfig, browserNotifications: checked });
  };

  const toggleAlertChain = (chainId: ChainKey) => {
    const exists = profitAlertConfig.chains.includes(chainId);
    const nextChains = exists
      ? profitAlertConfig.chains.filter((c) => c !== chainId)
      : [...profitAlertConfig.chains, chainId];
    onChangeProfitAlertConfig({ ...profitAlertConfig, chains: nextChains });
  };

  const quickBeepOver5Active =
    profitAlertConfig.enabled &&
    profitAlertConfig.soundEnabled &&
    profitAlertConfig.minNetProfitUsd <= 5;

  const handleQuickBeepToggle = () => {
    if (quickBeepOver5Active) {
      onChangeProfitAlertConfig({
        ...profitAlertConfig,
        soundEnabled: false,
      });
    } else {
      onChangeProfitAlertConfig({
        ...profitAlertConfig,
        enabled: true,
        soundEnabled: true,
        minNetProfitUsd: 5,
      });
    }
  };

  const filterEvaluation = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const eligible: Array<ArbitrageOpportunity & { evaluatedBlockAge: number; currentHeadBlock: number }> = [];
    const staleReasons: Array<{
      id: string;
      pair: string;
      chainName: string;
      blockAge: number;
      currentBlock: number;
      liquidityBlockHeight: number;
    }> = [];
    const lowProfitReasons: Array<{
      id: string;
      pair: string;
      chainName: string;
      netProfitUsd: number;
      thresholdUsd: number;
    }> = [];
    let otherFilterSkippedCount = 0;

    for (const opp of opportunities) {
      if (chainFilter !== 'all' && opp.chainId !== chainFilter) {
        otherFilterSkippedCount += 1;
        continue;
      }
      if (q) {
        const hay = `${opp.pair} ${opp.baseSymbol} ${opp.quoteSymbol} ${opp.chainName} ${opp.buyDex} ${opp.sellDex}`.toLowerCase();
        if (!hay.includes(q)) {
          otherFilterSkippedCount += 1;
          continue;
        }
      }

      const ageEval = evaluateOpportunityBlockAge(opp, mergedChainBlocks);
      if (ageEval.isStale) {
        staleReasons.push({
          id: opp.id,
          pair: opp.pair,
          chainName: opp.chainName,
          blockAge: ageEval.blockAge,
          currentBlock: ageEval.currentBlock,
          liquidityBlockHeight: ageEval.liquidityBlockHeight,
        });
        continue;
      }

      const effectiveMinProfit = profitableOnly ? Math.max(0.0001, minProfitUsd) : minProfitUsd;
      if ((profitableOnly && opp.netProfitUsd <= 0) || (minProfitUsd > 0 && opp.netProfitUsd < minProfitUsd)) {
        lowProfitReasons.push({
          id: opp.id,
          pair: opp.pair,
          chainName: opp.chainName,
          netProfitUsd: opp.netProfitUsd,
          thresholdUsd: profitableOnly && minProfitUsd === 0 ? 0 : effectiveMinProfit,
        });
        continue;
      }

      eligible.push({
        ...opp,
        evaluatedBlockAge: ageEval.blockAge,
        currentHeadBlock: ageEval.currentBlock,
      });
    }

    eligible.sort((a, b) => {
      if (sortBy === 'lowest_gas') {
        return a.estGasUsd - b.estGasUsd || b.netProfitUsd - a.netProfitUsd;
      }
      if (sortBy === 'fastest') {
        const latA = chainLatencyMap.get(a.chainId) ?? 9999;
        const latB = chainLatencyMap.get(b.chainId) ?? 9999;
        return latA - latB || b.detectedAt - a.detectedAt || b.netProfitUsd - a.netProfitUsd;
      }
      return b.netProfitUsd - a.netProfitUsd;
    });

    return {
      filtered: eligible,
      staleReasons,
      lowProfitReasons,
      otherFilterSkippedCount,
      totalFilteredOut: staleReasons.length + lowProfitReasons.length + otherFilterSkippedCount,
    };
  }, [
    opportunities,
    mergedChainBlocks,
    chainFilter,
    profitableOnly,
    minProfitUsd,
    searchQuery,
    sortBy,
    chainLatencyMap,
  ]);

  const filtered = filterEvaluation.filtered;

  useEffect(() => {
    if (!onAuditScanSummary || opportunities.length === 0) return;
    const top = filtered[0];
    const key = `${opportunities.length}:${filtered.length}:${filterEvaluation.staleReasons.length}:${filterEvaluation.lowProfitReasons.length}:${top?.id ?? 'none'}`;
    if (key === lastAuditKeyRef.current) return;
    lastAuditKeyRef.current = key;

    onAuditScanSummary({
      scannedAt: Date.now(),
      totalScanned: opportunities.length,
      eligibleCount: filtered.length,
      filteredBlockAgeCount: filterEvaluation.staleReasons.length,
      filteredLowProfitCount: filterEvaluation.lowProfitReasons.length,
      topPair: top?.pair,
      topChainId: top?.chainId,
      topNetProfitUsd: top?.netProfitUsd,
      avgRpcLatencyMs: liveTelemetrySummary.avgLatencyMs,
    });
  }, [
    opportunities.length,
    filtered,
    filterEvaluation.staleReasons.length,
    filterEvaluation.lowProfitReasons.length,
    liveTelemetrySummary.avgLatencyMs,
    onAuditScanSummary,
  ]);

  const selectedOpportunity = useMemo(() => {
    if (!selectedId) return null;
    return (
      filtered.find((o) => o.id === selectedId) ??
      opportunities.find((o) => o.id === selectedId) ??
      null
    );
  }, [filtered, opportunities, selectedId]);

  const selectedBatchOpps = useMemo(() => {
    const byId = new Map(filtered.map((o) => [o.id, o]));
    return selectedBatchIds
      .map((id) => byId.get(id))
      .filter((o): o is (typeof filtered)[number] => Boolean(o));
  }, [filtered, selectedBatchIds]);

  const selectedBatchProfitUsd = useMemo(
    () => selectedBatchOpps.reduce((sum, opp) => sum + opp.netProfitUsd, 0),
    [selectedBatchOpps]
  );

  // Prune any batch selections that expired (stale block age > 2) or dropped off the live feed
  useEffect(() => {
    if (selectedBatchIds.length === 0) return;
    const validIds = new Set(filtered.map((o) => o.id));
    const pruned = selectedBatchIds.filter((id) => validIds.has(id));
    if (pruned.length !== selectedBatchIds.length) {
      setSelectedBatchIds(pruned);
      if (pruned.length < 2) {
        setBatchDrawerOpen(false);
      }
    }
  }, [filtered, selectedBatchIds]);

  const handleToggleBatchItem = (opp: ArbitrageOpportunity) => {
    const idx = selectedBatchIds.indexOf(opp.id);
    if (idx >= 0) {
      const next = selectedBatchIds.filter((id) => id !== opp.id);
      setSelectedBatchIds(next);
      if (next.length < 2) setBatchDrawerOpen(false);
      return;
    }
    const conflict = detectBatchOpportunityConflict(opp, selectedBatchOpps, mergedChainBlocks);
    if (conflict.conflict) return;
    setSelectedBatchIds((prev) => [...prev, opp.id]);
  };

  const handleAutoSelectBatch = () => {
    const picked = selectNonConflictingBatch(filtered, {
      preferredChainId: chainFilter,
      liveBlocksByChain: mergedChainBlocks,
      maxItems: 4,
    });
    setBatchMode(true);
    setSelectedBatchIds(picked.map((o) => o.id));
  };

  const handleOpenBlockAgeDetails = () => {
    setBlockAgeDrawerOpen((prev) => !prev);
    if (!blockAgeFeatureSeen) {
      onMarkBlockAgeFeatureSeen?.();
    }
  };

  return (
    <div className="space-y-4">
      {/* FILTERS BAR */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#111724]/95 backdrop-blur p-3.5 space-y-3">
        {/* Row 1: Chain Filter Chips + Search + Sort */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          {/* Chain Chips (horizontal scroll on mobile) */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {CHAIN_FILTERS.map((item) => {
              const active = chainFilter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setChainFilter(item.key)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'vektor-tricolor-pill text-amber-900 dark:text-amber-200 shadow-sm'
                      : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-amber-400/50 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {item.key !== 'all' && <ChainIcon chainId={item.key} size="xs" />}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Search Box + Sort Dropdown + Refresh */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <div className="relative shrink-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search token (WETH, USDC)..."
                aria-label="Search opportunities by token"
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-400 w-44 sm:w-52"
              />
            </div>

            <select
              aria-label="Sort opportunities"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortByKey)}
              className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-400 shrink-0 cursor-pointer"
            >
              <option value="highest_profit">Highest Profit</option>
              <option value="fastest">Fastest</option>
              <option value="lowest_gas">Lowest Gas</option>
            </select>

            <button
              type="button"
              onClick={onToggleAutoScan}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                autoScan
                  ? 'vektor-tricolor-pill text-amber-800 dark:text-amber-300'
                  : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              {autoScan ? 'Live 10s' : 'Paused'}
            </button>

            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Scan now"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Scan</span>
            </button>
          </div>
        </div>

        {/* Row 2: Min Profit Chips + Profitable Only + Block Age Protection + Live Telemetry */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
              Min Profit:
            </span>
            <div className="flex items-center gap-1">
              {MIN_PROFIT_CHIPS.map((chip) => {
                const active = minProfitUsd === chip.value;
                return (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => setMinProfitUsd(chip.value)}
                    className={`px-2.5 py-1 text-xs font-mono font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'vektor-tricolor-btn border-amber-400'
                        : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-amber-400/50'
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>

            {/* Profitable Only Toggle Switch */}
            <button
              type="button"
              role="switch"
              aria-checked={profitableOnly}
              onClick={() => setProfitableOnly((prev) => !prev)}
              className="ml-1 inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
            >
              <span
                className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${
                  profitableOnly
                    ? 'bg-gradient-to-r from-red-500 via-amber-400 to-emerald-500 border-amber-400'
                    : 'bg-slate-300 dark:bg-slate-700 border-slate-300 dark:border-slate-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-[1px] ${
                    profitableOnly ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </span>
              <span>Profitable Only</span>
            </button>

            {/* Block Age Protection Guard + White "New Feature" Indicator until opened */}
            <button
              type="button"
              onClick={handleOpenBlockAgeDetails}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg border transition-all whitespace-nowrap cursor-pointer ${
                !blockAgeFeatureSeen
                  ? 'bg-white/10 border-white text-white shadow-[0_0_16px_rgba(255,255,255,0.35)] hover:bg-white/20'
                  : blockAgeDrawerOpen
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                    : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-emerald-500/40'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Block Age ≤ {MAX_OPPORTUNITY_BLOCK_AGE}</span>
              {!blockAgeFeatureSeen && (
                <span className="px-1.5 py-0.5 rounded bg-white text-slate-950 text-[10px] font-bold tracking-wide">
                  New Feature
                </span>
              )}
            </button>

            {/* Quick Bell Beep > $5 Toggle + Full Alert Rules */}
            <button
              type="button"
              onClick={handleQuickBeepToggle}
              title="Notify with chime when profit > $5 is found"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                quickBeepOver5Active
                  ? 'vektor-tricolor-pill text-amber-800 dark:text-amber-200'
                  : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              {quickBeepOver5Active ? (
                <BellRing className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Bell className="w-3.5 h-3.5" />
              )}
              <span>Notify &gt; $5</span>
            </button>

            <button
              type="button"
              onClick={() => setAlertsPanelOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                alertsPanelOpen || unreadAlertCount > 0
                  ? 'vektor-tricolor-pill text-amber-800 dark:text-amber-200'
                  : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>
                Rules{unreadAlertCount > 0 ? ` (${unreadAlertCount})` : ''}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBatchMode((prev) => {
                  const next = !prev;
                  if (!next) {
                    setSelectedBatchIds([]);
                    setBatchDrawerOpen(false);
                  }
                  return next;
                });
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                batchMode || selectedBatchOpps.length > 0
                  ? 'vektor-tricolor-btn border-amber-400'
                  : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-amber-400/50'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>
                {batchMode ? `Batch Mode (${selectedBatchOpps.length})` : 'Batch Execute'}
              </span>
            </button>
          </div>

          {/* Live Telemetry (WS / Block Height / RPC Latency) + Filtered Reasons Counter + Showing count */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-[11px] font-mono tabular-nums"
              title="Real-time WebSocket block listener (with HTTP RPC fallback) and measured RPC latency"
            >
              <Radio
                className={`w-3 h-3 ${
                  liveTelemetrySummary.wsActive ? 'text-emerald-400 animate-pulse' : 'text-amber-400'
                }`}
              />
              <span className={liveTelemetrySummary.wsActive ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                {liveTelemetrySummary.wsActive ? `WSS (${liveTelemetrySummary.wsStreamsCount})` : 'HTTP'}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-700 dark:text-slate-200">
                {liveTelemetrySummary.chainLabel} #{liveTelemetrySummary.blockNumber > 0 ? liveTelemetrySummary.blockNumber.toLocaleString() : '—'}
              </span>
              <span className="text-slate-500">·</span>
              <span className="inline-flex items-center gap-1 text-amber-400">
                <Activity className="w-3 h-3" />
                {liveTelemetrySummary.avgLatencyMs > 0 ? `${liveTelemetrySummary.avgLatencyMs}ms` : '—'}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setFilteredDrawerOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono rounded-lg border transition-colors cursor-pointer ${
                filterEvaluation.staleReasons.length > 0 || filteredDrawerOpen
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-300'
                  : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:border-slate-600'
              }`}
            >
              <Filter className="w-3 h-3" />
              <span>
                Filtered: {filterEvaluation.totalFilteredOut} (Age&gt;2: {filterEvaluation.staleReasons.length} · Low$: {filterEvaluation.lowProfitReasons.length})
              </span>
              {filteredDrawerOpen ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>

            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
              Showing {filtered.length} {filtered.length === 1 ? 'opportunity' : 'opportunities'}
            </span>
          </div>
        </div>
      </div>

      {/* BATCH MULTI-CALL SELECTION TOOLBAR */}
      {(batchMode || selectedBatchOpps.length > 0) && (
        <section className="rounded-xl border border-amber-400/45 bg-amber-500/5 dark:bg-[#111724] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <Layers className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Batch Multi-Call Builder
            </span>
            <span className="text-slate-400">·</span>
            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {selectedBatchOpps.length}/{MAX_BATCH_OPPORTUNITIES} selected
              {selectedBatchOpps[0] ? ` (${selectedBatchOpps[0].chainName})` : ' (pick ≥2 on 1 chain)'}
            </span>
            {selectedBatchOpps.length > 0 && (
              <>
                <span className="text-slate-400">·</span>
                <span className="font-mono tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
                  Est. +${selectedBatchProfitUsd.toFixed(2)}
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleAutoSelectBatch}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:border-amber-400/50 whitespace-nowrap cursor-pointer"
            >
              Auto-Select Non-Conflicting
            </button>
            {selectedBatchOpps.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedBatchIds([]);
                  setBatchDrawerOpen(false);
                }}
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg text-slate-500 hover:text-red-500 whitespace-nowrap cursor-pointer"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              disabled={selectedBatchOpps.length < 2}
              onClick={() => setBatchDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs rounded-lg vektor-tricolor-btn disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>
                {selectedBatchOpps.length >= 2
                  ? `Batch Execute (${selectedBatchOpps.length})`
                  : 'Select ≥2 Routes'}
              </span>
            </button>
          </div>
        </section>
      )}

      {/* BLOCK AGE PROTECTION FEATURE DETAILS DRAWER */}
      {blockAgeDrawerOpen && (
        <section className="rounded-xl border border-white/40 bg-white/5 backdrop-blur p-4 space-y-2.5 shadow-lg">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-white">
                    Block Age Stale-Quote Protection (Max {MAX_OPPORTUNITY_BLOCK_AGE} Blocks)
                  </h3>
                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-mono text-emerald-300">
                    Active
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Every scanned opportunity records its <code className="text-amber-300">liquidityBlockHeight</code> when DEX pool prices are fetched and compares it in real time against the live WebSocket (<code className="text-emerald-300">wss://</code>) block head (with HTTP RPC fallback). Any route where <code className="text-amber-300">currentBlock - liquidityBlockHeight &gt; 2</code> is automatically filtered out so you never sign or broadcast on stale liquidity.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setBlockAgeDrawerOpen(false)}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              aria-label="Close block age details"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </section>
      )}

      {/* FILTERED REASONS DRAWER */}
      {filteredDrawerOpen && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800 pb-2.5">
            <div className="flex items-center gap-2">
              <Info className="w-4 h-4 text-amber-400" />
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Filtered Opportunities Breakdown ({filterEvaluation.totalFilteredOut} skipped)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setFilteredDrawerOpen(false)}
              className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Hide
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
              <div className="text-slate-400 text-[11px]">Skipped: Block age &gt; {MAX_OPPORTUNITY_BLOCK_AGE}</div>
              <div className="text-lg font-bold font-mono tabular-nums text-amber-400">
                {filterEvaluation.staleReasons.length}
              </div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
              <div className="text-slate-400 text-[11px]">Skipped: Net profit too low</div>
              <div className="text-lg font-bold font-mono tabular-nums text-slate-200">
                {filterEvaluation.lowProfitReasons.length}
              </div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
              <div className="text-slate-400 text-[11px]">Skipped: Chain / Search filter</div>
              <div className="text-lg font-bold font-mono tabular-nums text-slate-300">
                {filterEvaluation.otherFilterSkippedCount}
              </div>
            </div>
          </div>

          {(filterEvaluation.staleReasons.length > 0 || filterEvaluation.lowProfitReasons.length > 0) && (
            <div className="max-h-44 overflow-y-auto divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#0B0F17] text-xs font-mono">
              {filterEvaluation.staleReasons.map((item) => (
                <div key={`stale-${item.id}`} className="px-3 py-2 flex items-center justify-between gap-2 text-amber-300">
                  <span className="truncate">
                    {item.pair} · {item.chainName}
                  </span>
                  <span className="shrink-0">
                    Block age {item.blockAge} &gt; 2 (#{item.currentBlock} vs #{item.liquidityBlockHeight})
                  </span>
                </div>
              ))}
              {filterEvaluation.lowProfitReasons.slice(0, 15).map((item) => (
                <div key={`low-${item.id}`} className="px-3 py-2 flex items-center justify-between gap-2 text-slate-400">
                  <span className="truncate">
                    {item.pair} · {item.chainName}
                  </span>
                  <span className="shrink-0">
                    Net ${item.netProfitUsd.toFixed(2)} (min ${item.thresholdUsd.toFixed(2)})
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Profitable Opportunity Alert Rules & Triggered History Drawer */}
      {alertsPanelOpen && (
        <section className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <BellRing className="w-4 h-4 text-emerald-500" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Profitable Opportunity Alert System
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Automatically chimes and logs scanned DEX routes that exceed your profit, spread, and pool depth thresholds.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={profitAlertConfig.enabled}
                  onChange={(e) =>
                    onChangeProfitAlertConfig({ ...profitAlertConfig, enabled: e.target.checked })
                  }
                  className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Alerts Enabled</span>
              </label>

              <button
                type="button"
                onClick={onTestProfitAlert}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>Test Alert</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-6 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="alert-min-profit"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
                  >
                    Min Net Profit ($ USD)
                  </label>
                  <input
                    id="alert-min-profit"
                    type="number"
                    min="0"
                    step="1"
                    value={profitAlertConfig.minNetProfitUsd}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onChangeProfitAlertConfig({
                        ...profitAlertConfig,
                        minNetProfitUsd: Number.isFinite(val) && val >= 0 ? val : 0,
                      });
                    }}
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label
                    htmlFor="alert-min-spread"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
                  >
                    Min Spread (bps)
                  </label>
                  <input
                    id="alert-min-spread"
                    type="number"
                    min="0"
                    step="1"
                    value={profitAlertConfig.minSpreadBps}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onChangeProfitAlertConfig({
                        ...profitAlertConfig,
                        minSpreadBps: Number.isFinite(val) && val >= 0 ? val : 0,
                      });
                    }}
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label
                    htmlFor="alert-min-liq"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
                  >
                    Min Pool Liquidity ($)
                  </label>
                  <input
                    id="alert-min-liq"
                    type="number"
                    min="0"
                    step="5000"
                    value={profitAlertConfig.minLiquidityUsd}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onChangeProfitAlertConfig({
                        ...profitAlertConfig,
                        minLiquidityUsd: Number.isFinite(val) && val >= 0 ? val : 0,
                      });
                    }}
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-300 pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={profitAlertConfig.liveDexOnly}
                    onChange={(e) =>
                      onChangeProfitAlertConfig({
                        ...profitAlertConfig,
                        liveDexOnly: e.target.checked,
                      })
                    }
                    className="rounded border-slate-300 text-amber-500 accent-amber-400"
                  />
                  <span>Live DEX Routes Only</span>
                </label>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={profitAlertConfig.soundEnabled}
                    onChange={(e) =>
                      onChangeProfitAlertConfig({
                        ...profitAlertConfig,
                        soundEnabled: e.target.checked,
                      })
                    }
                    className="rounded border-slate-300 text-amber-500 accent-amber-400"
                  />
                  <span>Audio Chime</span>
                </label>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={profitAlertConfig.browserNotifications}
                    onChange={(e) => void handleToggleBrowserNotify(e.target.checked)}
                    className="rounded border-slate-300 text-amber-500 accent-amber-400"
                  />
                  <span>Desktop Notifications</span>
                </label>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span>Networks Monitored (none selected = all chains)</span>
                  {profitAlertConfig.chains.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onChangeProfitAlertConfig({ ...profitAlertConfig, chains: [] })
                      }
                      className="text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      Monitor All
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CHAIN_FILTERS.filter((c) => c.key !== 'all').map((c) => {
                    const key = c.key as ChainKey;
                    const active = profitAlertConfig.chains.includes(key);
                    return (
                      <button
                        key={c.key}
                        type="button"
                        onClick={() => toggleAlertChain(key)}
                        className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                          active
                            ? 'vektor-tricolor-pill text-amber-800 dark:text-amber-200'
                            : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Triggered Alerts ({alertEvents.length}) · {liveMatchedOpportunities.length} live match
                  {liveMatchedOpportunities.length === 1 ? '' : 'es'}
                </span>
                <div className="flex items-center gap-2">
                  {unreadAlertCount > 0 && (
                    <button
                      type="button"
                      onClick={onAcknowledgeAllAlerts}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                    >
                      <Check className="w-3 h-3" />
                      <span>Acknowledge All</span>
                    </button>
                  )}
                  {alertEvents.length > 0 && (
                    <button
                      type="button"
                      onClick={onClearAlertHistory}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-red-500 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Clear</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17]">
                {alertEvents.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500 dark:text-slate-400 text-center">
                    No profitable opportunities have crossed your alert thresholds yet.
                  </div>
                ) : (
                  alertEvents.slice(0, 12).map((evt) => {
                    const stillLive = opportunities.some((o) => o.id === evt.opportunityId);
                    return (
                      <div
                        key={evt.id}
                        className={`px-3 py-2 flex items-center justify-between gap-3 text-xs ${
                          evt.acknowledged ? 'opacity-75' : 'bg-emerald-500/5'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
                            {!evt.acknowledged && (
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                            )}
                            <span className="truncate">
                              {evt.pair} · {evt.chainName}
                            </span>
                            <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">
                              +${evt.netProfitUsd.toFixed(2)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                            {evt.buyDex} → {evt.sellDex} · {evt.grossSpreadBps.toFixed(1)} bps ·{' '}
                            {formatZambiaTime(evt.triggeredAt)}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {stillLive && (
                            <button
                              type="button"
                              onClick={() => {
                                onAcknowledgeAlert(evt.id);
                                setSelectedId(evt.opportunityId);
                              }}
                              className="px-2 py-1 text-[11px] font-medium rounded border vektor-tricolor-pill text-amber-800 dark:text-amber-200 hover:brightness-110 cursor-pointer"
                            >
                              Inspect
                            </button>
                          )}
                          {!evt.acknowledged && (
                            <button
                              type="button"
                              onClick={() => onAcknowledgeAlert(evt.id)}
                              title="Acknowledge alert"
                              className="p-1 text-slate-400 hover:text-emerald-500 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* OPPORTUNITY CARDS GRID */}
      {loading && filtered.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-36 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] p-4 animate-pulse space-y-3"
            >
              <div className="flex justify-between">
                <div className="h-5 w-32 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-6 w-20 bg-slate-200 dark:bg-slate-800 rounded" />
              </div>
              <div className="h-4 w-48 bg-slate-100 dark:bg-slate-800/70 rounded" />
              <div className="h-7 w-full bg-slate-100 dark:bg-slate-800/70 rounded" />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] px-6 py-12 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            No arbitrage opportunities match your current filters.
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {filterEvaluation.staleReasons.length > 0
              ? `${filterEvaluation.staleReasons.length} opportunities were blocked by the Block Age > 2 safety filter. Click Scan to refresh fresh DEX block quotes.`
              : profitableOnly
                ? 'Try lowering Min Profit or disabling Profitable Only to inspect all scanned DEX spreads.'
                : 'Try clearing your chain filter or search term.'}
          </p>
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                setChainFilter('all');
                setMinProfitUsd(0);
                setProfitableOnly(false);
                setSearchQuery('');
              }}
              className="px-4 py-2 text-xs rounded-lg vektor-tricolor-btn transition-all cursor-pointer"
            >
              Reset All Filters
            </button>
            <button
              type="button"
              onClick={onRefresh}
              className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Refresh Live Quotes
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {filtered.map((opp) => {
            const isSelected = opp.id === selectedOpportunity?.id;
            const batchIndex = selectedBatchIds.indexOf(opp.id);
            const isBatchSelected = batchIndex >= 0;
            const batchConflict =
              batchMode && !isBatchSelected
                ? detectBatchOpportunityConflict(opp, selectedBatchOpps, mergedChainBlocks)
                : { conflict: false };
            const isNew = nowMs - opp.detectedAt < 5000;
            const profitPct = opp.netRoiBps / 100;
            const positive = opp.netProfitUsd >= 0;

            let borderClasses =
              'border-slate-200 dark:border-slate-800 hover:border-amber-400/70';
            if (isBatchSelected) {
              borderClasses =
                'border-amber-400 ring-2 ring-amber-400/50 shadow-[0_0_24px_-6px_rgba(250,204,21,0.35)]';
            } else if (batchMode && batchConflict.conflict) {
              borderClasses =
                'border-slate-200/70 dark:border-slate-800/60 opacity-60 cursor-not-allowed';
            } else if (isSelected) {
              borderClasses =
                'border-amber-400 ring-1 ring-amber-400/45 shadow-[0_0_24px_-6px_rgba(250,204,21,0.3)]';
            } else if (opp.netProfitUsd < 0) {
              borderClasses =
                'border-red-500/45 hover:border-amber-400/70';
            } else if (opp.netProfitUsd > 1) {
              borderClasses =
                'border-emerald-500/50 shadow-[0_0_20px_-6px_rgba(16,185,129,0.28)] hover:border-amber-400/80';
            } else if (opp.netProfitUsd < 0.1) {
              borderClasses =
                'border-slate-300 dark:border-slate-700 hover:border-amber-400/70';
            }

            return (
              <article
                key={opp.id}
                onClick={() => {
                  if (batchMode) {
                    handleToggleBatchItem(opp);
                  } else {
                    setSelectedId(opp.id);
                  }
                }}
                className={`group rounded-xl border bg-white dark:bg-[#111724] p-4 flex flex-col justify-between gap-3.5 transition-all duration-150 ${
                  batchMode && batchConflict.conflict ? 'cursor-not-allowed' : 'cursor-pointer hover:-translate-y-0.5 active:translate-y-0'
                } ${borderClasses}`}
              >
                {/* TOP ROW: Token icons + Pair + Chain badge (Left) | Big Profit $ + Profit % (Right) */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {batchMode && (
                      <button
                        type="button"
                        disabled={Boolean(batchConflict.conflict)}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleBatchItem(opp);
                        }}
                        aria-label={
                          isBatchSelected
                            ? `Remove ${opp.pair} from batch`
                            : `Add ${opp.pair} to batch`
                        }
                        className="p-0.5 text-amber-400 disabled:text-slate-500 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                      >
                        {isBatchSelected ? (
                          <CheckSquare className="w-5 h-5 text-amber-400" />
                        ) : (
                          <Square className="w-5 h-5 text-slate-400" />
                        )}
                      </button>
                    )}
                    <PairIcons
                      baseSymbol={opp.baseSymbol}
                      quoteSymbol={opp.quoteSymbol}
                      size="md"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                          {opp.pair}
                        </h3>
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300 shrink-0">
                          <ChainIcon chainId={opp.chainId} size="xs" />
                          <span>{opp.chainName.split(' ')[0]}</span>
                        </span>
                        {isNew && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/40 text-[10px] font-semibold text-amber-600 dark:text-amber-300 animate-pulse shrink-0">
                            New
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                        {batchMode && isBatchSelected
                          ? `Batch leg #${batchIndex + 1} · Borrow $${opp.optimalBorrowUsd.toLocaleString()}`
                          : batchMode && batchConflict.conflict
                            ? batchConflict.detail
                            : `Borrow $${opp.optimalBorrowUsd.toLocaleString()} · ${opp.grossSpreadBps.toFixed(1)} bps spread`}
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div
                      className={`text-lg font-bold font-mono tabular-nums leading-tight ${
                        positive
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {positive ? '+' : '-'}${Math.abs(opp.netProfitUsd).toFixed(2)}
                    </div>
                    <div
                      className={`text-[11px] font-mono tabular-nums font-semibold ${
                        profitPct >= 0
                          ? 'text-emerald-600/90 dark:text-emerald-400/90'
                          : 'text-red-500 dark:text-red-400'
                      }`}
                    >
                      {profitPct >= 0 ? '+' : ''}
                      {profitPct.toFixed(2)}%
                    </div>
                  </div>
                </div>

                {/* MIDDLE ROW: Buy on [DEX A Logo + Name] -> Arrow -> Sell on [DEX B Logo + Name] */}
                <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800/80 px-3 py-2 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <DexIcon dexName={opp.buyDex} size="sm" />
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-400">Buy on</div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {opp.buyDex}
                      </div>
                    </div>
                  </div>

                  <ArrowRight className="w-4 h-4 text-amber-400 shrink-0" />

                  <div className="flex items-center gap-1.5 min-w-0 justify-end text-right">
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-400">Sell on</div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {opp.sellDex}
                      </div>
                    </div>
                    <DexIcon dexName={opp.sellDex} size="sm" />
                  </div>
                </div>

                {/* BOTTOM ROW: Route path | Est Gas | Block Age | Time ago | [EXECUTE] button */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 min-w-0 flex-wrap">
                    <span className="font-mono truncate text-slate-600 dark:text-slate-300">
                      {opp.baseSymbol} → {opp.quoteSymbol} → {opp.baseSymbol}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 font-mono tabular-nums whitespace-nowrap">
                      <Flame className="w-3 h-3 text-amber-500" />
                      ${opp.estGasUsd.toFixed(2)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className="inline-flex items-center gap-1 font-mono tabular-nums text-emerald-500 dark:text-emerald-400 whitespace-nowrap"
                      title={`Liquidity block #${opp.liquidityBlockHeight} vs head #${opp.currentHeadBlock}`}
                    >
                      Δ{opp.evaluatedBlockAge} blk
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums whitespace-nowrap">
                      {formatTimeAgo(opp.detectedAt, nowMs)}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedId(opp.id);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] tracking-wide rounded-lg vektor-tricolor-btn shrink-0 cursor-pointer"
                  >
                    <Zap className="w-3 h-3" />
                    <span>EXECUTE</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Slide-In Execution Panel Drawer / Bottom Sheet */}
      {selectedOpportunity && (
        <PreTradeSimulator
          opportunity={selectedOpportunity}
          executorAddress={
            getExecutorAddress
              ? getExecutorAddress(selectedOpportunity.chainId)
              : executorAddress
          }
          wallet={wallet}
          liveExecutionEnabled={liveExecutionEnabled}
          serverLiveAllowed={serverLiveAllowed}
          executionMode={executionMode}
          onChangeExecutionMode={onChangeExecutionMode}
          onConnectWallet={onConnectWallet}
          onExecuted={onWalletExecuted}
          onRecordExecution={onRecordExecution}
          onOpenExecutorSetup={() => onOpenExecutorSetup?.(selectedOpportunity.chainId)}
          onClose={() => setSelectedId(null)}
          customPrivateRpcUrl={customPrivateRpcUrls[selectedOpportunity.chainId] ?? ''}
          onChangeCustomPrivateRpcUrl={(url) =>
            onChangeCustomPrivateRpcUrl?.(selectedOpportunity.chainId, url)
          }
          mevProtectionDefault={mevProtectionDefault}
          priorityBoostDefault={priorityBoostDefault}
          onChangePriorityBoost={onChangePriorityBoost}
          emergencyPaused={emergencyPaused}
          maxGasGwei={maxGasGwei}
          dailyLossLimitUsd={dailyLossLimitUsd}
          todayLiveLossUsd={todayLiveLossUsd}
          liveBlockHeight={mergedChainBlocks[selectedOpportunity.chainId] ?? selectedOpportunity.blockNumber}
          isAuthenticated={isAuthenticated}
          authReady={authReady}
          onRequestAuth={onRequestAuth}
        />
      )}

      {/* Slide-In Batch Multi-Call Execution Drawer */}
      {batchDrawerOpen && selectedBatchOpps.length >= 2 && (
        <BatchExecuteDrawer
          opportunities={selectedBatchOpps}
          executorAddress={
            getExecutorAddress
              ? getExecutorAddress(selectedBatchOpps[0].chainId)
              : executorAddress
          }
          wallet={wallet}
          liveExecutionEnabled={liveExecutionEnabled}
          serverLiveAllowed={serverLiveAllowed}
          executionMode={executionMode}
          onChangeExecutionMode={onChangeExecutionMode}
          onConnectWallet={onConnectWallet}
          onExecuted={onWalletExecuted}
          onRecordExecution={onRecordExecution}
          onOpenExecutorSetup={() => onOpenExecutorSetup?.(selectedBatchOpps[0].chainId)}
          onRemoveOpportunity={(removeId) => {
            setSelectedBatchIds((prev) => {
              const next = prev.filter((id) => id !== removeId);
              if (next.length < 2) setBatchDrawerOpen(false);
              return next;
            });
          }}
          onClose={() => setBatchDrawerOpen(false)}
          customPrivateRpcUrl={customPrivateRpcUrls[selectedBatchOpps[0].chainId] ?? ''}
          onChangeCustomPrivateRpcUrl={(url) =>
            onChangeCustomPrivateRpcUrl?.(selectedBatchOpps[0].chainId, url)
          }
          mevProtectionDefault={mevProtectionDefault}
          priorityBoostDefault={priorityBoostDefault}
          emergencyPaused={emergencyPaused}
          maxGasGwei={maxGasGwei}
          dailyLossLimitUsd={dailyLossLimitUsd}
          todayLiveLossUsd={todayLiveLossUsd}
          liveBlockHeight={
            mergedChainBlocks[selectedBatchOpps[0].chainId] ?? selectedBatchOpps[0].blockNumber
          }
          isAuthenticated={isAuthenticated}
          authReady={authReady}
          onRequestAuth={onRequestAuth}
        />
      )}
    </div>
  );
}
