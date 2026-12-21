import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  BellRing,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  History,
  LogIn,
  LogOut,
  Moon,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { getMevProtectionModeForChain, resolveMevRoute } from './utils/mevRouter.ts';
import { evaluateCircuitBreakers } from './utils/circuitBreaker.ts';
import type {
  ArbitrageOpportunity,
  BacktestRequest,
  ChainGasThresholds,
  ChainKey,
  ChainTelemetry,
  ContractExecutionRecord,
  DryRunLedgerSummary,
  EnvExecutorAddressWarning,
  EnvRpcWarning,
  ForkSimulationResult,
  MevProtectionMode,
  PriorityBoostTier,
  ProfitAlertConfig,
  ProfitAlertEvent,
  RealtimeWalletBalance,
} from './types/arbitrage.ts';
import {
  PRIORITY_BOOST_OPTIONS,
  normalizePriorityBoost,
} from './lib/priorityBoost.ts';
import type { TradeWorkflowStepId } from './lib/workflowPrompts.ts';
import { ethers } from 'ethers';
import { isZeroOrBurnAddress } from './lib/addressValidation.ts';
import { readApiJson } from './lib/apiResponse.ts';
import {
  loadExecutorAddressBook,
  resolveChainExecutorAddress,
  sanitizeAddressBook,
  sanitizeExecutorAddress,
  saveExecutorAddressBook,
  type ExecutorAddressBook,
} from './lib/executorAddresses.ts';
import { OpportunityScanner } from './components/OpportunityScanner.tsx';
import { ArbitrageFeed } from './components/ArbitrageFeed.tsx';
import { TopProfitDashboard } from './components/TopProfitDashboard.tsx';
import { GasLatencyMonitor } from './components/GasLatencyMonitor.tsx';
import { MyTradesTab } from './components/MyTradesTab.tsx';
import { LenderVerifier } from './components/LenderVerifier.tsx';
import { ForkSimulator } from './components/ForkSimulator.tsx';
import { StrategyBacktester } from './components/StrategyBacktester.tsx';
import { ContractsAndImport } from './components/ContractsAndImport.tsx';
import { ContractTestsAndManual } from './components/ContractTestsAndManual.tsx';
import { WalletConnectModal } from './components/WalletConnectModal.tsx';
import { WalletFunds } from './components/WalletFunds.tsx';
import { AdminOrgPanel } from './components/AdminOrgPanel.tsx';
import { OperationalStreamsPanel } from './components/OperationalStreamsPanel.tsx';
import {
  DEFAULT_PROFIT_ALERT_CONFIG,
  evaluateChainGasAlerts,
  findMatchingProfitableOpportunities,
  playAlertChime,
  reconcileProfitAlertHistory,
  sanitizeProfitAlertConfig,
} from './lib/alerts.ts';
import { toLocalDateKey, type WalletBalanceSnapshot } from './lib/executionAnalytics.ts';
import { resolveEffectiveExecutionMode, type ExecutionMode } from './lib/executionPolicy.ts';
import { formatZambiaTime } from './lib/timezone.ts';
import {
  auth,
  signInWithGooglePopup,
  signOutFirebaseUser,
  testFirestoreConnection,
} from './lib/firebase.ts';
import {
  deleteUserExecutionRecord,
  ensureUserDocuments,
  isFirestoreWritesPaused,
  loadUserExecutions,
  loadUserPreferences,
  onFirestoreQuotaExceeded,
  retryFirestoreSync,
  saveUserExecutionRecord,
  saveUserPreferences,
} from './lib/firestoreStore.ts';
import {
  authFetch,
  connectInjectedWallet,
  disconnectActiveWallet,
  fetchExecutionPolicy,
  getActiveEthereumProvider,
  getInjectedEthereum,
  refreshConnectedWalletState,
  restoreInjectedWalletSession,
  restoreWalletConnectSession,
  switchWalletChain,
  type WalletState,
} from './utils/wallet.ts';

type NavTab = 'admin_org' | 'admin_org' | 'opportunities' | 'lenders' | 'fork_sim' | 'backtester' | 'tests_manual' | 'wallet';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('opportunities');
  const [oppSubTab, setOppSubTab] = useState<'feed' | 'telemetry' | 'executions'>('feed');
  const [btSubTab, setBtSubTab] = useState<'backtest' | 'import'>('backtest');
  const [autoExecuteExecutionId, setAutoExecuteExecutionId] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState<boolean>(true);

  const [opportunities, setOpportunities] = useState<ArbitrageOpportunity[]>([]);
  const [chains, setChains] = useState<ChainTelemetry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [autoScan, setAutoScan] = useState<boolean>(true);
  const [liveExecutionEnabled, setLiveExecutionEnabled] = useState<boolean>(false);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:execution_mode_v1');
      if (saved === 'live' || saved === 'simulation') return saved;
    } catch {
      // ignore storage error
    }
    return 'simulation';
  });
  const [privateRpcCount, setPrivateRpcCount] = useState<number>(0);
  const [wsStreamsActive, setWsStreamsActive] = useState<number>(0);
  const [liveChainBlocks, setLiveChainBlocks] = useState<Partial<Record<ChainKey, number>>>({});

  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authBusy, setAuthBusy] = useState<boolean>(false);
  const [authPromptOpen, setAuthPromptOpen] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [firestoreQuotaBanner, setFirestoreQuotaBanner] = useState<boolean>(() =>
    isFirestoreWritesPaused()
  );
  const prefsHydratedRef = useRef<boolean>(false);
  const lastSavedPrefsJsonRef = useRef<string | null>(null);
  const inFlightMarketFetchRef = useRef<boolean>(false);

  const [customPrivateRpcUrls, setCustomPrivateRpcUrls] = useState<Partial<Record<ChainKey, string>>>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:custom_private_rpc_v1');
      if (saved) return JSON.parse(saved) as Partial<Record<ChainKey, string>>;
    } catch {
      // ignore
    }
    return {};
  });
  const [mevProtectionDefault, setMevProtectionDefault] = useState<MevProtectionMode>('flashbots_fast');
  const [emergencyPaused, setEmergencyPaused] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('vektor:emergency_paused_v1') === 'true';
    } catch {
      return false;
    }
  });
  const [circuitBreakerResetAt, setCircuitBreakerResetAt] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('vektor:circuit_breaker_reset_at_v1'));
      return Number.isFinite(saved) && saved > 0 ? saved : 0;
    } catch {
      return 0;
    }
  });
  const [circuitBreakerTripReason, setCircuitBreakerTripReason] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem('vektor:circuit_breaker_trip_reason_v1');
    } catch {
      return null;
    }
  });
  const [circuitBreakerBannerDismissed, setCircuitBreakerBannerDismissed] = useState(false);
  const [maxGasGwei, setMaxGasGwei] = useState<number | null>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:max_gas_gwei_v1');
      if (saved) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    } catch {
      // ignore
    }
    return null;
  });
  const [priorityBoost, setPriorityBoost] = useState<PriorityBoostTier>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:priority_boost_v1');
      if (saved) return normalizePriorityBoost(saved);
    } catch {
      // ignore
    }
    return 1;
  });
  const [dailyLossLimitUsd, setDailyLossLimitUsd] = useState<number | null>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:daily_loss_limit_v1');
      if (saved) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    } catch {
      // ignore
    }
    return null;
  });
  const [blockAgeFeatureSeen, setBlockAgeFeatureSeen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('vektor:block_age_seen_v1') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('vektor:custom_private_rpc_v1', JSON.stringify(customPrivateRpcUrls));
    } catch {
      // ignore
    }
  }, [customPrivateRpcUrls]);

  useEffect(() => {
    try {
      window.localStorage.setItem('vektor:emergency_paused_v1', String(emergencyPaused));
    } catch {
      // ignore
    }
  }, [emergencyPaused]);

  useEffect(() => {
    try {
      window.localStorage.setItem('vektor:circuit_breaker_reset_at_v1', String(circuitBreakerResetAt));
      if (circuitBreakerTripReason) {
        window.localStorage.setItem('vektor:circuit_breaker_trip_reason_v1', circuitBreakerTripReason);
      } else {
        window.localStorage.removeItem('vektor:circuit_breaker_trip_reason_v1');
      }
    } catch {
      // ignore storage errors
    }
  }, [circuitBreakerResetAt, circuitBreakerTripReason]);

  useEffect(() => {
    try {
      if (maxGasGwei !== null) {
        window.localStorage.setItem('vektor:max_gas_gwei_v1', String(maxGasGwei));
      } else {
        window.localStorage.removeItem('vektor:max_gas_gwei_v1');
      }
    } catch {
      // ignore
    }
  }, [maxGasGwei]);

  useEffect(() => {
    try {
      window.localStorage.setItem('vektor:priority_boost_v1', String(priorityBoost));
    } catch {
      // ignore
    }
  }, [priorityBoost]);

  useEffect(() => {
    try {
      if (dailyLossLimitUsd !== null) {
        window.localStorage.setItem('vektor:daily_loss_limit_v1', String(dailyLossLimitUsd));
      } else {
        window.localStorage.removeItem('vektor:daily_loss_limit_v1');
      }
    } catch {
      // ignore
    }
  }, [dailyLossLimitUsd]);

  useEffect(() => {
    try {
      window.localStorage.setItem('vektor:block_age_seen_v1', String(blockAgeFeatureSeen));
    } catch {
      // ignore
    }
  }, [blockAgeFeatureSeen]);

  const [executions, setExecutions] = useState<ContractExecutionRecord[]>([]);
  const [executionsLoading, setExecutionsLoading] = useState<boolean>(false);
  const [dryRunLedger, setDryRunLedger] = useState<DryRunLedgerSummary>({
    startingBalanceUsd: 100_000,
    currentBalanceUsd: 100_000,
    netPnlUsd: 0,
    roiPct: 0,
    totalProfitUsd: 0,
    totalLossUsd: 0,
    totalFeesAndGasUsd: 0,
    totalVolumeUsd: 0,
    dryRunCount: 0,
    winningCount: 0,
    losingCount: 0,
    revertedCount: 0,
    winRatePct: 0,
    resetAt: 0,
  });

  const [simExecutorAddresses, setSimExecutorAddresses] = useState<ExecutorAddressBook>(() =>
    loadExecutorAddressBook('simulation')
  );
  const [liveExecutorAddresses, setLiveExecutorAddresses] = useState<ExecutorAddressBook>(() =>
    loadExecutorAddressBook('live')
  );
  const [envExecutorAddresses, setEnvExecutorAddresses] = useState<ExecutorAddressBook>({});
  const [envExecutorWarnings, setEnvExecutorWarnings] = useState<EnvExecutorAddressWarning[]>([]);
  const [envRpcWarnings, setEnvRpcWarnings] = useState<EnvRpcWarning[]>([]);
  const [executorSetupChainId, setExecutorSetupChainId] = useState<ChainKey>('arbitrum');

  useEffect(() => {
    saveExecutorAddressBook('simulation', simExecutorAddresses);
  }, [simExecutorAddresses]);

  useEffect(() => {
    saveExecutorAddressBook('live', liveExecutorAddresses);
  }, [liveExecutorAddresses]);

  const openExecutorSetup = useCallback((chainId?: ChainKey) => {
    if (chainId) setExecutorSetupChainId(chainId);
    setActiveTab('backtester');
    setBtSubTab('import');
  }, []);

  const openExecutorWithdraw = useCallback((chainId?: ChainKey) => {
    if (chainId) setExecutorSetupChainId(chainId);
    setActiveTab('backtester');
    setBtSubTab('import');
    window.setTimeout(() => {
      document.getElementById('executor-profit-vault')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    }, 80);
  }, []);

  const [selectedOpportunityId, setSelectedOpportunityId] = useState<string | null>(null);
  const [forkSimPrefill, setForkSimPrefill] = useState<{
    chainId: ChainKey;
    chainIdNum: number;
    baseAsset: string;
    baseAssetAddress: string;
    baseAssetDecimals?: number;
    quoteAsset: string;
    quoteAssetAddress?: string;
    quoteAssetDecimals?: number;
    buyPairAddress?: string;
    sellPairAddress?: string;
    optimalLoanUsd: number;
    assetPriceUsd: number | null;
    buyPriceUsd?: number;
    sellPriceUsd?: number;
    expectedNetUsd?: number;
    buyDex: string;
    sellDex: string;
    dataSource: 'live_dex' | 'reference_feed' | 'demo';
  } | null>(null);
  const [gasUnits, setGasUnits] = useState<number>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:gas_units_v1');
      const parsed = saved ? Number(saved) : NaN;
      if (parsed === 220000 || parsed === 340000 || parsed === 520000) return parsed;
    } catch {
      // ignore
    }
    return 340000;
  });

  const [gasThresholds, setGasThresholds] = useState<ChainGasThresholds>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:gas_thresholds_v1');
      if (saved) return JSON.parse(saved) as ChainGasThresholds;
    } catch {
      // ignore
    }
    return {};
  });

  const [profitAlertConfig, setProfitAlertConfig] = useState<ProfitAlertConfig>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:profit_alert_config_v1');
      if (saved) return sanitizeProfitAlertConfig(JSON.parse(saved));
    } catch {
      // ignore
    }
    return DEFAULT_PROFIT_ALERT_CONFIG;
  });

  const [alertEvents, setAlertEvents] = useState<ProfitAlertEvent[]>(() => {
    try {
      const saved = window.localStorage.getItem('vektor:profit_alert_history_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed as ProfitAlertEvent[];
      }
    } catch {
      // ignore
    }
    return [];
  });
  const alertEventsRef = useRef<ProfitAlertEvent[]>(alertEvents);
  useEffect(() => {
    alertEventsRef.current = alertEvents;
    try {
      window.localStorage.setItem('vektor:profit_alert_history_v1', JSON.stringify(alertEvents));
    } catch {
      // ignore
    }
  }, [alertEvents]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem('vektor:gas_units_v1', String(gasUnits));
    } catch {
      // ignore
    }
  }, [gasUnits]);

  useEffect(() => {
    try {
      window.localStorage.setItem('vektor:gas_thresholds_v1', JSON.stringify(gasThresholds));
    } catch {
      // ignore
    }
  }, [gasThresholds]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'vektor:profit_alert_config_v1',
        JSON.stringify(profitAlertConfig)
      );
    } catch {
      // ignore
    }
  }, [profitAlertConfig]);

  const gasBreaches = useMemo(
    () => evaluateChainGasAlerts(chains, gasThresholds, gasUnits),
    [chains, gasThresholds, gasUnits]
  );

  const matchedOpportunities = useMemo(
    () => findMatchingProfitableOpportunities(opportunities, profitAlertConfig),
    [opportunities, profitAlertConfig]
  );

  const matchedOpportunityIds = useMemo(
    () => new Set(matchedOpportunities.map((o) => o.id)),
    [matchedOpportunities]
  );

  useEffect(() => {
    if (!profitAlertConfig.enabled || matchedOpportunities.length === 0) return;
    const { nextHistory, newlyTriggered } = reconcileProfitAlertHistory({
      matches: matchedOpportunities,
      existingHistory: alertEventsRef.current,
    });
    if (newlyTriggered.length === 0) return;

    alertEventsRef.current = nextHistory;
    setAlertEvents(nextHistory);

    if (profitAlertConfig.soundEnabled) {
      playAlertChime('profit');
    }
    if (
      profitAlertConfig.browserNotifications &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      const top = newlyTriggered[0];
      try {
        new Notification(`Vektor Profit Alert: ${top.pair} (${top.chainName})`, {
          body: `+$${top.netProfitUsd.toFixed(2)} est. net (${top.grossSpreadBps.toFixed(1)} bps) · ${top.buyDex} -> ${top.sellDex}`,
        });
      } catch {
        // ignore desktop notification restriction
      }
    }
  }, [matchedOpportunities, profitAlertConfig]);

  const handleAcknowledgeAlert = useCallback((alertId: string) => {
    setAlertEvents((prev) =>
      prev.map((e) => (e.id === alertId ? { ...e, acknowledged: true } : e))
    );
  }, []);

  const handleAcknowledgeAllAlerts = useCallback(() => {
    setAlertEvents((prev) => prev.map((e) => ({ ...e, acknowledged: true })));
  }, []);

  const handleClearAlertHistory = useCallback(() => {
    setAlertEvents([]);
  }, []);

  const handleTestProfitAlert = useCallback(() => {
    const sample = matchedOpportunities[0] ?? opportunities[0];
    const now = Date.now();
    const testEvt: ProfitAlertEvent = sample
      ? {
          id: `test:${sample.id}:${now}`,
          opportunityId: sample.id,
          chainId: sample.chainId,
          chainName: sample.chainName,
          pair: sample.pair,
          buyDex: sample.buyDex,
          sellDex: sample.sellDex,
          netProfitUsd: Math.max(sample.netProfitUsd, profitAlertConfig.minNetProfitUsd),
          grossSpreadBps: Math.max(sample.grossSpreadBps, profitAlertConfig.minSpreadBps),
          optimalBorrowUsd: sample.optimalBorrowUsd,
          dataSource: 'demo',
          triggeredAt: now,
          acknowledged: false,
        }
      : {
          id: `test:sample:${now}`,
          opportunityId: 'test-sample',
          chainId: 'arbitrum',
          chainName: 'Arbitrum One',
          pair: 'WETH/USDC',
          buyDex: 'Camelot V3',
          sellDex: 'Uniswap V3',
          netProfitUsd: Math.max(12.5, profitAlertConfig.minNetProfitUsd),
          grossSpreadBps: Math.max(28.4, profitAlertConfig.minSpreadBps),
          optimalBorrowUsd: 25000,
          dataSource: 'demo',
          triggeredAt: now,
          acknowledged: false,
        };

    setAlertEvents((prev) => [testEvt, ...prev].slice(0, 40));
    playAlertChime('profit');
    if (
      profitAlertConfig.browserNotifications &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      try {
        new Notification(`Vektor Profit Alert Test: ${testEvt.pair}`, {
          body: `+$${testEvt.netProfitUsd.toFixed(2)} est. net (${testEvt.grossSpreadBps.toFixed(1)} bps) on ${testEvt.chainName}`,
        });
      } catch {
        // ignore
      }
    }
  }, [matchedOpportunities, opportunities, profitAlertConfig]);

  const [importedBacktestConfig, setImportedBacktestConfig] =
    useState<Partial<BacktestRequest> | null>(null);

  const [wallet, setWallet] = useState<WalletState>(() => ({
    connected: false,
    address: null,
    chainIdNum: null,
    walletName: null,
    balanceNative: null,
    hasInjectedProvider: Boolean(getInjectedEthereum()),
    connectionMethod: null,
  }));
  const [walletNotice, setWalletNotice] = useState<string | null>(null);
  const [walletModalOpen, setWalletModalOpen] = useState<boolean>(false);
  const [liveBalance, setLiveBalance] = useState<RealtimeWalletBalance | null>(null);
  const [walletBalanceHistory, setWalletBalanceHistory] = useState<WalletBalanceSnapshot[]>([]);
  const [balanceLoading, setBalanceLoading] = useState<boolean>(false);
  const [showMultiChainBalances, setShowMultiChainBalances] = useState<boolean>(false);
  const walletMethodRef = useRef<WalletState['connectionMethod']>(wallet.connectionMethod);

  useEffect(() => {
    walletMethodRef.current = wallet.connectionMethod;
  }, [wallet.connectionMethod]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  const fetchMarketData = useCallback(async (force = false) => {
    if (!force && inFlightMarketFetchRef.current) return;
    inFlightMarketFetchRef.current = true;
    setLoading(true);
    try {
      const res = await fetch(`/api/opportunities${force ? '?force=1' : ''}`);
      const json = await readApiJson<{
        chains?: ChainTelemetry[];
        opportunities?: ArbitrageOpportunity[];
        timestamp?: number;
      }>(res, '/api/opportunities');
      const nextChains = (json.chains ?? []) as ChainTelemetry[];
      setOpportunities(json.opportunities ?? []);
      setChains(nextChains);
      if (nextChains.length > 0) {
        setLiveChainBlocks((prev) => {
          const updated = { ...prev };
          for (const ch of nextChains) {
            if (typeof ch.blockNumber === 'number' && ch.blockNumber > 0) {
              updated[ch.chainId] = Math.max(updated[ch.chainId] ?? 0, ch.blockNumber);
            }
          }
          return updated;
        });
      }
      setLastUpdated(json.timestamp ?? Date.now());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error loading market feed');
    } finally {
      inFlightMarketFetchRef.current = false;
      setLoading(false);
    }
  }, []);

  const fetchExecutions = useCallback(async (): Promise<DryRunLedgerSummary | null> => {
    if (!auth.currentUser) {
      setExecutions([]);
      return null;
    }
    setExecutionsLoading(true);
    try {
      const res = await authFetch('/api/executions');
      if (!res.ok) return null;
      const json = await readApiJson<{
        executions?: ContractExecutionRecord[];
        dryRunLedger?: DryRunLedgerSummary;
      }>(res, '/api/executions');
      const serverList = Array.isArray(json.executions)
        ? (json.executions as ContractExecutionRecord[])
        : [];
      setExecutions((prev) => {
        if (serverList.length === 0 && prev.length > 0) return prev;
        const byId = new Map<string, ContractExecutionRecord>();
        for (const r of prev) byId.set(r.id, r);
        for (const r of serverList) byId.set(r.id, r);
        return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
      });
      if (json.dryRunLedger) {
        const ledger = json.dryRunLedger as DryRunLedgerSummary;
        setDryRunLedger(ledger);
        return ledger;
      }
      return null;
    } catch {
      // ignore transient error
      return null;
    } finally {
      setExecutionsLoading(false);
    }
  }, []);

  const handleUpdateDryRunLedger = useCallback(
    async (opts: { startingBalanceUsd?: number; resetBaseline?: boolean }) => {
      if (!auth.currentUser) {
        setAuthPromptOpen(true);
        throw new Error('Sign in with Google to persist ledger settings.');
      }
      const res = await authFetch('/api/executions/dry-run-ledger', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
      });
      const json = await readApiJson<{ dryRunLedger?: DryRunLedgerSummary }>(
        res,
        '/api/executions/dry-run-ledger'
      );
      if (json.dryRunLedger) {
        setDryRunLedger(json.dryRunLedger as DryRunLedgerSummary);
      }
    },
    []
  );

  const handleCreateExecution = useCallback(
    async (
      payload: Omit<ContractExecutionRecord, 'id' | 'chainIdNum' | 'chainName' | 'createdAt' | 'executedAt'>
    ) => {
      if (!auth.currentUser) {
        setAuthPromptOpen(true);
        throw new Error('Sign in with Google to save trade & simulation audit history.');
      }
      const res = await authFetch('/api/executions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readApiJson<ContractExecutionRecord>(res, '/api/executions');
      const created = json as ContractExecutionRecord;
      setExecutions((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
      await saveUserExecutionRecord(auth.currentUser.uid, created).catch(() => undefined);
      void fetchExecutions();
      return created;
    },
    [fetchExecutions]
  );

  const handleUpdateExecution = useCallback(
    async (id: string, patch: Partial<ContractExecutionRecord>) => {
      if (!auth.currentUser) {
        setAuthPromptOpen(true);
        throw new Error('Sign in with Google to update execution records.');
      }
      const res = await authFetch(`/api/executions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await readApiJson<ContractExecutionRecord>(res, '/api/executions/:id');
      const updated = json as ContractExecutionRecord;
      setExecutions((prev) => prev.map((r) => (r.id === id ? updated : r)));
      await saveUserExecutionRecord(auth.currentUser.uid, updated).catch(() => undefined);
      void fetchExecutions();
    },
    [fetchExecutions]
  );

  const handleDeleteExecution = useCallback(
    async (id: string) => {
      if (!auth.currentUser) return;
      const res = await authFetch(`/api/executions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) return;
      setExecutions((prev) => prev.filter((r) => r.id !== id));
      await deleteUserExecutionRecord(auth.currentUser.uid, id).catch(() => undefined);
      void fetchExecutions();
    },
    [fetchExecutions]
  );

  const handleClearExecutions = useCallback(async () => {
    if (!auth.currentUser) return;
    const uid = auth.currentUser.uid;
    const currentIds = executions.map((e) => e.id);
    const res = await authFetch('/api/executions', {
      method: 'DELETE',
    });
    if (!res.ok) return;
    setExecutions([]);
    await Promise.all(
      currentIds.map((id) => deleteUserExecutionRecord(uid, id).catch(() => undefined))
    );
    void fetchExecutions();
  }, [executions, fetchExecutions]);

  const handleGoogleSignIn = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithGooglePopup();
      setAuthPromptOpen(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthBusy(true);
    try {
      prefsHydratedRef.current = false;
      await signOutFirebaseUser();
      setExecutions([]);
    } finally {
      setAuthBusy(false);
    }
  }, []);

  useEffect(() => {
    return onFirestoreQuotaExceeded((paused) => {
      setFirestoreQuotaBanner(paused);
    });
  }, []);

  // Firebase Auth listener + initial Firestore connection probe & per-user hydration
  useEffect(() => {
    void testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, async (user) => {
      setAuthUser(user);
      setAuthReady(true);
      if (!user) {
        prefsHydratedRef.current = false;
        lastSavedPrefsJsonRef.current = null;
        setExecutions([]);
        return;
      }
      try {
        const [prefs, storedExecs, serverLedger] = await Promise.all([
          loadUserPreferences(user.uid).catch(() => null),
          loadUserExecutions(user.uid).catch(() => []),
          fetchExecutions().catch(() => null),
        ]);

        const resolvedStartingBalance =
          serverLedger?.startingBalanceUsd ?? dryRunLedger.startingBalanceUsd;
        const resolvedResetAt = serverLedger?.resetAt ?? dryRunLedger.resetAt;

        if (prefs) {
          const nextSim =
            Object.keys(prefs.simExecutorAddresses).length > 0
              ? prefs.simExecutorAddresses
              : simExecutorAddresses;
          const nextLive =
            Object.keys(prefs.liveExecutorAddresses).length > 0
              ? prefs.liveExecutorAddresses
              : liveExecutorAddresses;
          const nextCustomRpc = prefs.customPrivateRpcUrls ?? {};
          const nextMev = prefs.mevProtectionDefault ?? 'flashbots_fast';
          const nextPaused = Boolean(prefs.emergencyPaused);
          const nextMaxGas = prefs.maxGasGwei ?? null;
          const nextLossLimit = prefs.dailyLossLimitUsd ?? null;
          const nextGasUnits = prefs.gasUnits ?? 340000;
          const nextGasThresholds = prefs.gasThresholds ?? {};
          const nextProfitAlerts = sanitizeProfitAlertConfig(prefs.profitAlertConfig);
          const nextBlockAgeSeen = Boolean(prefs.blockAgeFeatureSeen);

          setExecutionMode(prefs.executionMode);
          if (Object.keys(prefs.simExecutorAddresses).length > 0) {
            setSimExecutorAddresses(prefs.simExecutorAddresses);
          }
          if (Object.keys(prefs.liveExecutorAddresses).length > 0) {
            setLiveExecutorAddresses(prefs.liveExecutorAddresses);
          }
          setCustomPrivateRpcUrls(nextCustomRpc);
          setMevProtectionDefault(nextMev);
          setEmergencyPaused(nextPaused);
          setMaxGasGwei(nextMaxGas);
          setDailyLossLimitUsd(nextLossLimit);
          setGasUnits(nextGasUnits);
          setGasThresholds(nextGasThresholds);
          setProfitAlertConfig(nextProfitAlerts);
          setBlockAgeFeatureSeen(nextBlockAgeSeen);

          lastSavedPrefsJsonRef.current = JSON.stringify({
            executionMode: prefs.executionMode,
            simExecutorAddresses: nextSim,
            liveExecutorAddresses: nextLive,
            customPrivateRpcUrls: nextCustomRpc,
            mevProtectionDefault: nextMev,
            emergencyPaused: nextPaused,
            maxGasGwei: nextMaxGas,
            dailyLossLimitUsd: nextLossLimit,
            gasUnits: nextGasUnits,
            gasThresholds: nextGasThresholds,
            profitAlertConfig: nextProfitAlerts,
            blockAgeFeatureSeen: nextBlockAgeSeen,
            dryRunStartingBalanceUsd: resolvedStartingBalance,
            dryRunResetAt: resolvedResetAt,
          });
        } else {
          // Seed with initial client defaults so login does not fire unprompted default writes
          lastSavedPrefsJsonRef.current = JSON.stringify({
            executionMode,
            simExecutorAddresses,
            liveExecutorAddresses,
            customPrivateRpcUrls,
            mevProtectionDefault,
            emergencyPaused,
            maxGasGwei,
            dailyLossLimitUsd,
            gasUnits,
            gasThresholds,
            profitAlertConfig,
            blockAgeFeatureSeen,
            dryRunStartingBalanceUsd: resolvedStartingBalance,
            dryRunResetAt: resolvedResetAt,
          });
        }
        prefsHydratedRef.current = true;
        if (storedExecs.length > 0) {
          setExecutions(storedExecs);
        }
        if (!isFirestoreWritesPaused()) {
          void ensureUserDocuments(user).catch(() => undefined);
        }
      } catch (err) {
        console.error('Auth hydration error:', err);
        prefsHydratedRef.current = true;
      }
    });
    return () => unsub();
  }, [fetchExecutions]);

  // Debounced sync of user preferences & safety settings to Firestore (skipping no-op writes)
  useEffect(() => {
    if (!authUser || !prefsHydratedRef.current || isFirestoreWritesPaused()) return;
    const payload = {
      executionMode,
      simExecutorAddresses,
      liveExecutorAddresses,
      customPrivateRpcUrls,
      mevProtectionDefault,
      emergencyPaused,
      maxGasGwei,
      dailyLossLimitUsd,
      gasUnits,
      gasThresholds,
      profitAlertConfig,
      blockAgeFeatureSeen,
      dryRunStartingBalanceUsd: dryRunLedger.startingBalanceUsd,
      dryRunResetAt: dryRunLedger.resetAt,
    };
    const serialized = JSON.stringify(payload);
    if (serialized === lastSavedPrefsJsonRef.current) return;

    const timer = window.setTimeout(() => {
      if (isFirestoreWritesPaused()) return;
      void saveUserPreferences(authUser.uid, payload)
        .then(() => {
          lastSavedPrefsJsonRef.current = serialized;
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [
    authUser,
    executionMode,
    simExecutorAddresses,
    liveExecutorAddresses,
    customPrivateRpcUrls,
    mevProtectionDefault,
    emergencyPaused,
    maxGasGwei,
    dailyLossLimitUsd,
    gasUnits,
    gasThresholds,
    profitAlertConfig,
    blockAgeFeatureSeen,
    dryRunLedger.startingBalanceUsd,
    dryRunLedger.resetAt,
  ]);

  const refreshExecutionPolicy = useCallback(async () => {
    const policy = await fetchExecutionPolicy();
    setLiveExecutionEnabled(policy.liveExecutionEnabled);
    try {
      const res = await fetch('/api/execution-policy');
      if (res.ok) {
        const meta = await readApiJson<{
          privateRpcChains?: unknown[];
          wsBlockStreamsActive?: number;
          executorAddresses?: ExecutorAddressBook;
          executorAddressWarnings?: EnvExecutorAddressWarning[];
          rpcWarnings?: EnvRpcWarning[];
        }>(res, '/api/execution-policy');
        if (Array.isArray(meta.privateRpcChains)) {
          setPrivateRpcCount(meta.privateRpcChains.length);
        }
        if (typeof meta.wsBlockStreamsActive === 'number') {
          setWsStreamsActive(meta.wsBlockStreamsActive);
        }
        if (meta.executorAddresses && typeof meta.executorAddresses === 'object') {
          setEnvExecutorAddresses(meta.executorAddresses);
        }
        if (Array.isArray(meta.executorAddressWarnings)) {
          setEnvExecutorWarnings(meta.executorAddressWarnings);
        }
        if (Array.isArray(meta.rpcWarnings)) {
          setEnvRpcWarnings(meta.rpcWarnings);
        }
      }
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    fetchMarketData(false);
    void refreshExecutionPolicy();
  }, [fetchMarketData, refreshExecutionPolicy]);

  useEffect(() => {
    if (!autoScan) return;
    const id = setInterval(() => {
      fetchMarketData(false);
    }, 10_000);

    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      es = new EventSource('/api/scanner/stream');
      es.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data) as {
            type?: string;
            wsBlockStreamsActive?: number;
            privateRpcCount?: number;
            chainId?: ChainKey;
            blockNumber?: number;
            latestWsBlocks?: Partial<Record<ChainKey, number>>;
            opportunity?: ArbitrageOpportunity;
          };
          if (typeof data.wsBlockStreamsActive === 'number') {
            setWsStreamsActive(data.wsBlockStreamsActive);
          }
          if (typeof data.privateRpcCount === 'number') {
            setPrivateRpcCount(data.privateRpcCount);
          }
          if (data.latestWsBlocks && typeof data.latestWsBlocks === 'object') {
            setLiveChainBlocks((prev) => ({ ...prev, ...data.latestWsBlocks }));
          }
          if (data.type === 'block' && data.chainId && typeof data.blockNumber === 'number') {
            const chainKey = data.chainId;
            const blk = data.blockNumber;
            setLiveChainBlocks((prev) => ({ ...prev, [chainKey]: blk }));
          }
          if (data.type === 'scan') {
            void fetchMarketData(false);
          }
          if (data.type === 'opportunity_update' && data.opportunity && typeof data.opportunity.id === 'string') {
            const updated = data.opportunity;
            // Replace only a row the feed already shows; the next poll reconciles everything else.
            setOpportunities((prev) => prev.map((o) => (o.id === updated.id ? { ...o, ...updated } : o)));
          }
        } catch {
          // ignore malformed SSE chunk
        }
      };
      es.onerror = () => {
        // EventSource automatically retries; avoid noisy uncaught console state
      };
    }

    return () => {
      clearInterval(id);
      es?.close();
    };
  }, [autoScan, fetchMarketData]);

  useEffect(() => {
    const eth = getActiveEthereumProvider() ?? getInjectedEthereum();
    if (!eth?.on || !eth?.removeListener) return;

    const handleAccountsChanged = (accounts: unknown) => {
      if (walletMethodRef.current !== 'injected') return;
      const list = Array.isArray(accounts) ? accounts : [];
      if (list.length === 0) {
        setWallet((prev) => ({
          ...prev,
          connected: false,
          address: null,
          balanceNative: null,
          connectionMethod: null,
        }));
      } else {
        connectInjectedWallet(getActiveEthereumProvider())
          .then(setWallet)
          .catch(() => {});
      }
    };

    const handleChainChanged = () => {
      if (walletMethodRef.current !== 'injected') return;
      refreshConnectedWalletState()
        .then((next) => {
          if (next) setWallet(next);
        })
        .catch(() => {});
    };

    try {
      eth.on('accountsChanged', handleAccountsChanged);
      eth.on('chainChanged', handleChainChanged);
    } catch {
      return;
    }
    return () => {
      try {
        eth.removeListener?.('accountsChanged', handleAccountsChanged);
        eth.removeListener?.('chainChanged', handleChainChanged);
      } catch {
        // ignore listener cleanup errors
      }
    };
  }, [wallet.connected, wallet.connectionMethod]);

  const handleWalletDisconnected = useCallback(() => {
    setLiveBalance(null);
    setWalletBalanceHistory([]);
    setShowMultiChainBalances(false);
    setWallet({
      connected: false,
      address: null,
      chainIdNum: null,
      walletName: null,
      balanceNative: null,
      hasInjectedProvider: Boolean(getInjectedEthereum()),
      connectionMethod: null,
    });
  }, []);

  const handleRefreshWalletState = useCallback(() => {
    refreshConnectedWalletState()
      .then((next) => {
        if (next) setWallet(next);
      })
      .catch(() => {});
  }, []);

  const [switchingChainId, setSwitchingChainId] = useState<number | null>(null);
  const handleWebAppSwitchChain = useCallback(async (targetChainIdNum: number, label?: string) => {
    if (!wallet.connected) return;
    setSwitchingChainId(targetChainIdNum);
    setWalletNotice(null);
    try {
      await switchWalletChain(targetChainIdNum);
      const next = await refreshConnectedWalletState().catch(() => null);
      if (next) setWallet(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to switch network to ${label ?? targetChainIdNum}.`;
      setWalletNotice(msg);
    } finally {
      setSwitchingChainId(null);
    }
  }, [wallet.connected]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const wcRestored = await restoreWalletConnectSession({
        onDisconnected: handleWalletDisconnected,
        onUpdated: handleRefreshWalletState,
      }).catch(() => null);
      if (cancelled) return;
      if (wcRestored) {
        setWallet(wcRestored);
        return;
      }
      const injectedRestored = await restoreInjectedWalletSession().catch(() => null);
      if (!cancelled && injectedRestored) {
        setWallet(injectedRestored);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [handleWalletDisconnected, handleRefreshWalletState]);

  const fetchLiveBalance = useCallback(async () => {
    if (!wallet.connected || !wallet.address) {
      setLiveBalance(null);
      return;
    }
    setBalanceLoading(true);
    try {
      const qs = new URLSearchParams({
        address: wallet.address,
        chainIdNum: String(wallet.chainIdNum ?? 1),
      });
      const res = await fetch(`/api/wallet/balance?${qs.toString()}`);
      if (!res.ok) return;
      const data = await readApiJson<RealtimeWalletBalance>(res, '/api/wallet/balance');
      setLiveBalance(data);
      setWalletBalanceHistory((prev) => {
        const ts = data.updatedAt || Date.now();
        const totalUsd = Number(data.totalPortfolioUsd.toFixed(2));
        const last = prev[prev.length - 1];
        if (last && Math.abs(last.totalUsd - totalUsd) < 0.01 && ts - last.timestamp < 60_000) {
          return prev;
        }
        return [...prev, { timestamp: ts, totalUsd }].slice(-120);
      });
      if (data.activeChain) {
        setWallet((prev) =>
          prev.connected && prev.address === data.address
            ? { ...prev, balanceNative: data.activeChain!.nativeBalance.toFixed(4) }
            : prev
        );
      }
    } catch {
      // keep previous balance snapshot on transient RPC error
    } finally {
      setBalanceLoading(false);
    }
  }, [wallet.connected, wallet.address, wallet.chainIdNum]);

  useEffect(() => {
    if (!wallet.connected || !wallet.address) {
      setLiveBalance(null);
      setWalletBalanceHistory([]);
      return;
    }
    void fetchLiveBalance();
    const id = setInterval(() => {
      void fetchLiveBalance();
    }, 8_000);
    return () => clearInterval(id);
  }, [wallet.connected, wallet.address, wallet.chainIdNum, fetchLiveBalance]);

  const modeResolution = useMemo(
    () => resolveEffectiveExecutionMode(liveExecutionEnabled, executionMode),
    [liveExecutionEnabled, executionMode]
  );
  const effectiveLiveMode = modeResolution.effectiveLive;

  useEffect(() => {
    console.info('[App] Execution context state updated', {
      requestedExecutionMode: executionMode,
      resolvedExecutionMode: modeResolution.mode,
      effectiveLiveMode,
      serverLiveAllowed: liveExecutionEnabled,
      lockedByServer: modeResolution.lockedByServer,
      walletConnected: wallet.connected,
      walletConnectionMethod: wallet.connectionMethod,
      walletChainId: wallet.chainIdNum,
      authReady,
      isAuthenticated: Boolean(authUser),
      selectedOpportunityId,
    });
  }, [
    executionMode,
    modeResolution.mode,
    modeResolution.lockedByServer,
    effectiveLiveMode,
    liveExecutionEnabled,
    wallet.connected,
    wallet.connectionMethod,
    wallet.chainIdNum,
    authReady,
    authUser,
    selectedOpportunityId,
  ]);

  useEffect(() => {
    try {
      window.localStorage.setItem('vektor:execution_mode_v1', executionMode);
    } catch {
      // ignore storage error
    }
  }, [executionMode]);

  const handleChangeExecutionMode = useCallback(
    (nextMode: ExecutionMode) => {
      console.info('[App] Execution mode switch requested', {
        nextMode,
        previousMode: executionMode,
        serverLiveAllowed: liveExecutionEnabled,
        walletConnected: wallet.connected,
        walletConnectionMethod: wallet.connectionMethod,
      });
      if (nextMode === 'live' && !liveExecutionEnabled) {
        setExecutionMode('simulation');
        setWalletNotice(
          'Server policy is currently Simulation-Only (LIVE_EXECUTION_ENABLED=false). Unlock LIVE_EXECUTION_ENABLED="true" on the server to switch to Live Wallet Mode.'
        );
        return;
      }
      setExecutionMode(nextMode);
      if (nextMode === 'simulation') {
        setWalletNotice(null);
      } else if (!wallet.connected || wallet.connectionMethod === 'watch') {
        setWalletNotice(
          'Live Wallet Mode active — connect MetaMask, Rabby, or WalletConnect (non-watch) to deploy contracts or sign real transactions.'
        );
      } else {
        setWalletNotice(null);
      }
    },
    [executionMode, liveExecutionEnabled, wallet.connected, wallet.connectionMethod]
  );

  const handleWalletClick = async () => {
    setWalletNotice(null);
    if (wallet.connected) {
      await disconnectActiveWallet();
      setLiveBalance(null);
      setShowMultiChainBalances(false);
      handleWalletDisconnected();
      return;
    }
    setWalletModalOpen(true);
  };

  const getExecutorAddress = useCallback(
    (chainId: ChainKey) =>
      resolveChainExecutorAddress({
        chainId,
        executionMode: effectiveLiveMode ? 'live' : 'simulation',
        simAddresses: simExecutorAddresses,
        liveAddresses: liveExecutorAddresses,
        envAddresses: envExecutorAddresses,
      }),
    [effectiveLiveMode, simExecutorAddresses, liveExecutorAddresses, envExecutorAddresses]
  );

  const handleFastExec = useCallback(
    async (
      opportunity: ArbitrageOpportunity,
      optimalLoanUsd: number,
      effectiveNetUsd: number
    ) => {
      if (!effectiveLiveMode) {
        throw new Error('Live execution mode is disabled.');
      }
      const executorAddress = getExecutorAddress(opportunity.chainId);
      if (isZeroOrBurnAddress(executorAddress)) {
        throw new Error(`A verified executor contract is not configured for ${opportunity.chainName}.`);
      }
      const lender =
        opportunity.flashLoanProvider === 'balancer_v2'
          ? 'balancer'
          : opportunity.flashLoanProvider === 'aave_v3'
            ? 'aave'
            : opportunity.flashLoanProvider === 'uniswap_v3'
              ? 'uniswap'
              : null;
      if (!lender) {
        throw new Error(`Fast Exec does not support ${opportunity.flashLoanProvider} on ${opportunity.chainName}.`);
      }
      const minProfitUsd = Math.max(0.5, Number((effectiveNetUsd * 0.4).toFixed(2)));
      const res = await authFetch('/api/fork-simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId: opportunity.chainId,
          chainIdNum: opportunity.chainIdNum,
          dataSource: opportunity.dataSource,
          lender,
          assetAddress: opportunity.baseAddress,
          assetSymbol: opportunity.baseSymbol,
          assetDecimals: opportunity.baseDecimals ?? 18,
          quoteAddress: '',
          quoteDecimals: 6,
          borrowUsd: optimalLoanUsd,
          buyDex: opportunity.buyDex,
          sellDex: opportunity.sellDex,
          buyPriceUsd: opportunity.buyPriceUsd,
          sellPriceUsd: opportunity.sellPriceUsd,
          buyLiquidityUsd: opportunity.buyLiquidityUsd,
          sellLiquidityUsd: opportunity.sellLiquidityUsd,
          slippageBps: 25,
          minProfitUsd,
          executorAddress,
          executionMode: 'live',
          faultInjection: 'none',
        }),
      });
      if (res.status === 401) {
        setAuthPromptOpen(true);
        throw new Error('Sign in with Google to run Fast Exec fork simulations.');
      }
      const result = await readApiJson<ForkSimulationResult>(res, '/api/fork-simulate');
      if (result.ethCallResult !== 'passed') {
        const reason = result.revertInfo?.reason ?? 'Fork simulation reverted before live execution.';
        throw new Error(reason);
      }
      const created = await handleCreateExecution({
        chainId: opportunity.chainId,
        pair: `${opportunity.baseSymbol}/${opportunity.quoteSymbol}`,
        route: `${opportunity.buyDex} -> ${opportunity.sellDex}`,
        flashLoanProvider: opportunity.flashLoanProvider,
        targetContract: executorAddress,
        calldataHex: result.calldataHex,
        borrowUsd: optimalLoanUsd,
        expectedNetProfitUsd: result.netProfitUsd,
        estimatedGasUnits: result.estimatedGasUsed,
        maxFeePerGasGwei: 1.5,
        maxPriorityFeeGwei: 0.1,
        status: 'waiting',
        mode: 'queued',
        detail: `Queued by Fast Exec after passed fork simulation (Block #${result.pinnedBlock.toLocaleString()}).`,
        dataSource: opportunity.dataSource,
        walletAddress: wallet.address,
        liquidityBlockHeight: result.pinnedBlock,
      });
      setAutoExecuteExecutionId(created.id);
      setActiveTab('opportunities');
      setOppSubTab('executions');
      if (!wallet.connected || wallet.connectionMethod === 'watch') {
        setWalletNotice(
          'Fast Exec queued — connect MetaMask, Rabby, or WalletConnect to sign the live transaction.'
        );
        setWalletModalOpen(true);
      }
    },
    [effectiveLiveMode, getExecutorAddress, handleCreateExecution, wallet.address, wallet.connected, wallet.connectionMethod]
  );

  const setChainExecutorAddress = useCallback(
    (chainId: ChainKey, nextAddr: string, targetMode?: 'simulation' | 'live') => {
      const modeToUpdate = targetMode ?? (effectiveLiveMode ? 'live' : 'simulation');
      const cleaned = nextAddr.trim();
      const valid = sanitizeExecutorAddress(cleaned);
      const updater = (prev: ExecutorAddressBook): ExecutorAddressBook => {
        const copy = { ...prev };
        if (!cleaned) {
          delete copy[chainId];
        } else if (valid) {
          copy[chainId] = valid;
        } else {
          copy[chainId] = cleaned;
        }
        return copy;
      };
      if (modeToUpdate === 'live') {
        setLiveExecutorAddresses(updater);
      } else {
        setSimExecutorAddresses(updater);
      }
    },
    [effectiveLiveMode]
  );

  const bulkSetChainExecutorAddresses = useCallback(
    (updates: ExecutorAddressBook, targetMode?: 'simulation' | 'live') => {
      const modeToUpdate = targetMode ?? (effectiveLiveMode ? 'live' : 'simulation');
      const cleaned = sanitizeAddressBook(updates);
      const updater = (prev: ExecutorAddressBook): ExecutorAddressBook => ({
        ...prev,
        ...cleaned,
      });
      if (modeToUpdate === 'live') {
        setLiveExecutorAddresses(updater);
      } else {
        setSimExecutorAddresses(updater);
      }
    },
    [effectiveLiveMode]
  );

  const defaultExecutorAddress = getExecutorAddress(executorSetupChainId);

  const executorStatus = useMemo(() => {
    const chainShortNames: Partial<Record<ChainKey, string>> = {
      ethereum: 'ETH',
      arbitrum: 'ARB',
      base: 'BASE',
      optimism: 'OP',
      polygon: 'MATIC',
      bsc: 'BSC',
      avalanche: 'AVAX',
    };
    const isConfiguredNonBurn = (addr?: string | null): addr is string => {
      if (!addr) return false;
      const trimmed = addr.trim();
      if (!trimmed) return false;
      if (ethers.isAddress(trimmed)) {
        return !isZeroOrBurnAddress(trimmed);
      }
      return !/^0x0+$/i.test(trimmed);
    };

    const activeBook = effectiveLiveMode ? liveExecutorAddresses : simExecutorAddresses;
    const selectedOpp = selectedOpportunityId
      ? opportunities.find((o) => o.id === selectedOpportunityId) ?? null
      : null;

    const findConfiguredForChain = (chainId: ChainKey): string | null => {
      const localAddr = activeBook[chainId];
      if (isConfiguredNonBurn(localAddr)) return localAddr.trim();
      const envAddr = envExecutorAddresses[chainId];
      if (isConfiguredNonBurn(envAddr)) return envAddr.trim();
      return null;
    };

    const preferredChains: ChainKey[] = [];
    if (selectedOpp) preferredChains.push(selectedOpp.chainId);
    if (activeTab === 'backtester' && btSubTab === 'import') {
      preferredChains.push(executorSetupChainId);
    }
    preferredChains.push(
      'ethereum',
      'arbitrum',
      'base',
      'optimism',
      'polygon',
      'bsc',
      'avalanche'
    );

    const seen = new Set<ChainKey>();
    for (const ch of preferredChains) {
      if (seen.has(ch)) continue;
      seen.add(ch);
      const addr = findConfiguredForChain(ch);
      if (addr) {
        return {
          connected: true as const,
          chainId: ch,
          chainShortName: chainShortNames[ch] ?? ch.toUpperCase(),
          address: addr,
          isValidEvmAddress: ethers.isAddress(addr),
        };
      }
    }

    const fallbackChain = selectedOpp?.chainId ?? executorSetupChainId;
    return {
      connected: false as const,
      chainId: fallbackChain,
      chainShortName: chainShortNames[fallbackChain] ?? fallbackChain.toUpperCase(),
      address: null,
      isValidEvmAddress: false,
    };
  }, [
    effectiveLiveMode,
    liveExecutorAddresses,
    simExecutorAddresses,
    envExecutorAddresses,
    selectedOpportunityId,
    opportunities,
    activeTab,
    btSubTab,
    executorSetupChainId,
  ]);

  const handleApplyImportedConfig = (
    config: Partial<BacktestRequest>,
    newExecutor?: string
  ) => {
    setImportedBacktestConfig(config);
    if (newExecutor) {
      const targetChains = config.chains && config.chains.length > 0 ? config.chains : [executorSetupChainId];
      for (const ch of targetChains) {
        setChainExecutorAddress(ch, newExecutor);
      }
    }
    setActiveTab('backtester');
    setBtSubTab('backtest');
  };

  const todayLiveLossUsd = useMemo(() => {
    const todayKey = toLocalDateKey(Date.now());
    let loss = 0;
    for (const item of executions) {
      if (item.mode !== 'onchain') continue;
      if (item.dataSource === 'demo') continue;
      const ts = item.executedAt ?? item.createdAt;
      if (toLocalDateKey(ts) !== todayKey) continue;
      const pnl =
        typeof item.netPnlUsd === 'number'
          ? item.netPnlUsd
          : item.status === 'failed'
            ? -(item.gasPaidUsd ?? item.feesAndGasUsd ?? 0)
            : item.expectedNetProfitUsd;
      if (pnl < 0) loss += Math.abs(pnl);
    }
    return Number(loss.toFixed(2));
  }, [executions]);

  const consecutiveLiveReverts = useMemo(() => {
    const liveExecutions = executions
      .filter(
        (item) =>
          item.mode === 'onchain' &&
          item.dataSource !== 'demo' &&
          (item.executedAt ?? item.createdAt) > circuitBreakerResetAt
      )
      .sort((a, b) => (b.executedAt ?? b.createdAt) - (a.executedAt ?? a.createdAt));
    let count = 0;
    let cooldownStartedAt: number | null = null;
    for (const item of liveExecutions) {
      const txHash = item.txHash?.toLowerCase();
      const isOnchainRevert =
        item.status === 'failed' &&
        Boolean(txHash && !/^0x0+$/.test(txHash)) &&
        /revert/i.test(item.detail);
      if (!isOnchainRevert) break;
      count += 1;
      if (count === 1) cooldownStartedAt = item.executedAt ?? item.createdAt;
    }
    return { count, cooldownStartedAt };
  }, [executions, circuitBreakerResetAt]);

  const automaticCircuitEvaluation = evaluateCircuitBreakers({
    todayLiveLossUsd,
    dailyLossLimitUsd,
    consecutiveReverts: consecutiveLiveReverts.count,
    cooldownStartedAt: consecutiveLiveReverts.cooldownStartedAt,
    chainId: 'ethereum',
    latestBlockTimestamp: Date.now(),
    currentGasGwei: null,
    maxGasGwei: null,
  });
  const automaticCircuitReason =
    todayLiveLossUsd >= (dailyLossLimitUsd ?? Number.POSITIVE_INFINITY) &&
    dailyLossLimitUsd !== null &&
    dailyLossLimitUsd > 0
      ? automaticCircuitEvaluation.reason
      : consecutiveLiveReverts.count >= 3
        ? 'Three consecutive live transactions reverted. The circuit breaker paused live execution; reset it after reviewing the failures.'
        : null;

  useEffect(() => {
    if (!automaticCircuitEvaluation.autoTripKillSwitch || !automaticCircuitReason) return;
    setEmergencyPaused(true);
    setCircuitBreakerBannerDismissed(false);
    setCircuitBreakerTripReason(automaticCircuitReason);
  }, [
    automaticCircuitEvaluation.autoTripKillSwitch,
    automaticCircuitReason,
    circuitBreakerResetAt,
  ]);

  const resetCircuitBreaker = useCallback(() => {
    setCircuitBreakerResetAt(Date.now());
    setCircuitBreakerTripReason(null);
    setCircuitBreakerBannerDismissed(false);
    setEmergencyPaused(false);
  }, []);

  const handleChangeCustomPrivateRpcUrl = useCallback((chainId: ChainKey, url: string) => {
    setCustomPrivateRpcUrls((prev) => {
      const next = { ...prev };
      if (!url.trim()) {
        delete next[chainId];
      } else {
        next[chainId] = url.trim();
      }
      return next;
    });
  }, []);

  const truncatedAddress = wallet.address
    ? `${wallet.address.slice(0, 6)}...${wallet.address.slice(-4)}`
    : null;

  const activeMevChainId = liveBalance?.activeChainIdNum ?? wallet.chainIdNum ?? 1;
  const mevModesByChainRef = useRef(new Map<number, MevProtectionMode>());
  const lastMevChainIdRef = useRef(activeMevChainId);
  useEffect(() => {
    const previousChainId = lastMevChainIdRef.current;
    if (previousChainId === activeMevChainId) return;

    mevModesByChainRef.current.set(previousChainId, mevProtectionDefault);
    lastMevChainIdRef.current = activeMevChainId;
    setMevProtectionDefault(
      getMevProtectionModeForChain(
        activeMevChainId,
        mevModesByChainRef.current.get(activeMevChainId) ?? mevProtectionDefault
      )
    );
  }, [activeMevChainId, mevProtectionDefault]);

  const activeMevRoute = resolveMevRoute(
    activeMevChainId,
    customPrivateRpcUrls,
    mevProtectionDefault
  );

  const handleNavigateWorkflowStep = useCallback((step: TradeWorkflowStepId) => {
    if (step === 'spot') {
      setActiveTab('opportunities');
      setOppSubTab('feed');
    } else if (step === 'fork_sim') {
      setActiveTab('fork_sim');
    } else if (step === 'execute') {
      setActiveTab('opportunities');
      setOppSubTab('executions');
    } else if (step === 'withdraw') {
      setActiveTab('wallet');
    }
  }, []);

  const handleOpenTradePlaybook = useCallback(() => {
    setActiveTab('tests_manual');
  }, []);

  return (
    <div className="relative min-h-screen flex flex-col text-slate-900 dark:text-slate-100">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        <div className="vektor-aurora-bg" />
        <div className="vektor-tech-grid" />
      </div>
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/80 dark:bg-[#090D16]/88 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="h-[2px] w-full vektor-tricolor-bar opacity-85" />
        <div className="max-w-[1440px] mx-auto px-4 h-12 flex items-center justify-between gap-5 font-mono">
          {/* Brand with 3D Isometric Extruded Prism V Logo */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('opportunities');
              setOppSubTab('feed');
            }}
            className="group flex items-center gap-2.5 text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span className="relative flex h-7 w-7 items-center justify-center transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:scale-105">
              <svg
                viewBox="0 0 36 36"
                className="h-7 w-7 drop-shadow-[0_4px_10px_rgba(250,204,21,0.32)]"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="vektorTopFace" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#ef4444" />
                    <stop offset="50%" stopColor="#facc15" />
                    <stop offset="100%" stopColor="#10b981" />
                  </linearGradient>
                  <linearGradient id="vektorLeftExtrude" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#b91c1c" />
                    <stop offset="100%" stopColor="#7f1d1d" />
                  </linearGradient>
                  <linearGradient id="vektorRightExtrude" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#047857" />
                    <stop offset="100%" stopColor="#064e3b" />
                  </linearGradient>
                  <linearGradient id="vektorPrismFace" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#1e293b" />
                    <stop offset="100%" stopColor="#090d16" />
                  </linearGradient>
                </defs>
                {/* 3D Isometric Cube / Shield Base */}
                <polygon points="18,2 33,10 18,18 3,10" fill="url(#vektorTopFace)" opacity="0.95" />
                <polygon points="3,10 18,18 18,34 3,26" fill="url(#vektorLeftExtrude)" />
                <polygon points="33,10 18,18 18,34 33,26" fill="url(#vektorRightExtrude)" />
                {/* Inset dark beveled face */}
                <polygon points="18,5 30,11.5 30,24.5 18,31 6,24.5 6,11.5" fill="url(#vektorPrismFace)" stroke="rgba(255,255,255,0.22)" strokeWidth="0.7" />
                {/* Extruded 3D V Wedge */}
                <polygon points="10.5,11.5 14.2,11.5 18,22.2 21.8,11.5 25.5,11.5 19.6,27 16.4,27" fill="#0f172a" transform="translate(1.1,1.4)" opacity="0.85" />
                <polygon points="10.5,11.5 14.2,11.5 18,22.2 21.8,11.5 25.5,11.5 19.6,27 16.4,27" fill="url(#vektorTopFace)" />
                {/* Specular highlight ridge */}
                <polyline points="10.8,11.8 14,11.8 18,22.5 22,11.8 25.2,11.8" fill="none" stroke="rgba(255,255,255,0.75)" strokeWidth="0.85" strokeLinecap="round" />
              </svg>
            </span>
            <span className="bg-gradient-to-r from-red-400 via-amber-300 to-emerald-400 bg-clip-text text-transparent font-extrabold tracking-tight">
              Vektor
            </span>
          </button>

          {/* Zone 2: 5 concise single-line text nav links */}
          <nav className="hidden md:flex items-center gap-5 text-[11px] font-medium">
            <button
              type="button"
              onClick={() => {
                setActiveTab('opportunities');
                setOppSubTab('feed');
              }}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'opportunities' && oppSubTab === 'feed'
                  ? 'border-amber-400 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Arbitrage Feed
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('opportunities');
                setOppSubTab('executions');
              }}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'opportunities' && oppSubTab === 'executions'
                  ? 'border-emerald-400 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              My Trades
            </button>
            {(
              [
                ['lenders', 'Live Lenders'],
                ['fork_sim', 'Fork Sim'],
                ['backtester', 'Backtester'],
                ['wallet', 'Wallet & Funds'],
                ['admin_org', 'AI Org & Admin'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === key
                    ? 'border-amber-400 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Compact status controls */}
          <div className="flex items-center gap-1.5 shrink-0 text-[10px]">
            <button
              type="button"
              onClick={() =>
                handleChangeExecutionMode(modeResolution.mode === 'live' ? 'simulation' : 'live')
              }
              title={
                modeResolution.mode === 'live'
                  ? 'Live execution mode active — click to switch back to Simulation'
                  : liveExecutionEnabled
                    ? 'Simulation mode active — click to switch to Live Mode'
                    : 'Simulation mode active (Server LIVE_EXECUTION_ENABLED=false — click to open executor settings)'
              }
              className={`rounded px-2 py-1 font-bold cursor-pointer transition-colors ${
                effectiveLiveMode
                  ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                  : 'bg-amber-400 text-slate-950 hover:bg-amber-300'
              }`}
            >
              {effectiveLiveMode ? 'LIVE' : 'SIMULATION'}
            </button>
            <button
              type="button"
              onClick={() => openExecutorSetup(executorStatus.chainId)}
              title="Open Executor Contract & Chain Configuration"
              className="hidden xl:inline rounded border border-slate-800 bg-[#0F1622] px-2 py-1 text-slate-300 hover:border-amber-400/50 cursor-pointer"
            >
              Executor · #{liveChainBlocks.ethereum?.toLocaleString() ?? '247078392'}
            </button>
            <button
              type="button"
              disabled={activeMevChainId !== 1 && activeMevChainId !== 11155111}
              onClick={() =>
                setMevProtectionDefault((mode) =>
                  getMevProtectionModeForChain(
                    activeMevChainId,
                    mode === 'public_mempool' ? 'flashbots_fast' : 'public_mempool'
                  )
                )
              }
              title={`${activeMevRoute.providerLabel}${activeMevRoute.warning ? ` · ${activeMevRoute.warning}` : ` · ${activeMevRoute.endpointUrl}`}`}
              aria-label={`MEV route ${activeMevRoute.status.replace('_', ' ')}: ${activeMevRoute.providerLabel}.`}
              aria-pressed={activeMevRoute.status !== 'public_mempool'}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 font-bold cursor-pointer disabled:cursor-not-allowed disabled:opacity-70 ${activeMevRoute.protected ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'}`}
            >
              <ShieldCheck className="h-3 w-3" />
              <span>MEV Shield</span>
              <span className="hidden 2xl:inline font-normal">{activeMevRoute.providerLabel}</span>
            </button>
            <button type="button" onClick={() => setEmergencyPaused((value) => !value)} className={`rounded border px-2 py-1 font-bold cursor-pointer ${emergencyPaused ? 'border-red-500 bg-red-600 text-white' : 'border-slate-800 bg-[#0F1622] text-slate-200 hover:border-red-500/60'}`}>
              {emergencyPaused ? 'Paused' : 'Kill switch'}
            </button>
            <button type="button" onClick={() => setActiveTab('wallet')} className={`rounded border px-2 py-1 text-slate-200 cursor-pointer ${activeTab === 'wallet' ? 'border-emerald-400/60 bg-emerald-400/10' : 'border-slate-800 bg-[#0F1622] hover:border-amber-400/60'}`}>
              <span className="font-mono tabular-nums">
                {wallet.connected && truncatedAddress
                  ? `${truncatedAddress} · ${(liveBalance?.activeChain?.nativeBalance ?? Number(wallet.balanceNative ?? 0)).toFixed(4)} ETH`
                  : 'Connect Account'}
              </span>
            </button>
            {authReady && !authUser && (
              <button
                type="button"
                onClick={() => setAuthPromptOpen(true)}
                className="inline-flex items-center gap-1.5 rounded border border-slate-800 bg-[#111724] px-2 py-1 text-slate-200 hover:bg-slate-800"
              >
                <LogIn className="h-3.5 w-3.5 text-amber-400" />
                <span>Sign In</span>
              </button>
            )}
            {authReady && authUser && (
              <div className="inline-flex max-w-[220px] items-center gap-1.5 rounded border border-slate-800 bg-[#0F1622] px-2 py-1 text-slate-200">
                {authUser.photoURL ? (
                  <img
                    src={authUser.photoURL}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-5 w-5 shrink-0 rounded-full object-cover"
                  />
                ) : (
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-gradient-to-br from-red-500/80 via-amber-400/80 to-emerald-500/80 text-[9px] font-bold text-slate-950">
                    {(authUser.displayName || authUser.email || 'U')
                      .split(/[\s@._-]+/)
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((part) => part[0])
                      .join('')
                      .toUpperCase()}
                  </span>
                )}
                <span
                  title={authUser.displayName || authUser.email || 'Signed in'}
                  className="hidden max-w-[105px] truncate sm:inline"
                >
                  {authUser.displayName || authUser.email}
                </span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  disabled={authBusy}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[9px] text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
                >
                  <LogOut className="h-3 w-3" />
                  <span>{authBusy ? 'Signing out…' : 'Sign out'}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="relative z-10 flex-1 max-w-[1440px] w-full mx-auto px-3 pb-24 md:pb-4">
        {firestoreQuotaBanner && (
          <div
            role="status"
            className="mt-2.5 flex items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-200"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
              <span>
                Firestore daily write quota exceeded; cloud sync is paused until daily limits reset at midnight Pacific. Local preferences and simulations remain active.{' '}
                <a
                  href="https://console.firebase.google.com/project/mineral-doodad-m1w5c/firestore/databases/ai-studio-privaterepo20-e235b056-8d03-44dd-97a9-7c3245cca5a1/data?openUpgradeDialog=true"
                  target="_blank"
                  rel="noreferrer"
                  className="underline font-semibold"
                >
                  View database quota
                </a>
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  void retryFirestoreSync().then(() => {
                    if (authUser) {
                      void ensureUserDocuments(authUser).catch(() => undefined);
                    }
                  });
                }}
                className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 font-medium cursor-pointer"
              >
                Retry sync
              </button>
              <button
                type="button"
                onClick={() => setFirestoreQuotaBanner(false)}
                className="p-1 rounded hover:bg-amber-500/20 cursor-pointer"
                aria-label="Dismiss quota notice"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
        {/* Workspace Utility Row */}
        <div className={`${(activeTab === 'opportunities' && oppSubTab === 'feed') || activeTab === 'wallet' ? 'hidden' : 'flex'} flex-wrap items-center justify-between gap-3 py-3 border-b border-slate-200/80 dark:border-slate-800/80`}>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-md mr-2 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('opportunities');
                  setOppSubTab('feed');
                }}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'opportunities' && oppSubTab === 'feed'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Arbitrage Feed
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('opportunities');
                  setOppSubTab('executions');
                }}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'opportunities' && oppSubTab === 'executions'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {(() => {
                  const waiting = executions.filter((e) => e.status === 'waiting').length;
                  return waiting > 0 ? `My Trades (${waiting})` : 'My Trades';
                })()}
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('opportunities');
                  setOppSubTab('telemetry');
                }}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'opportunities' && oppSubTab === 'telemetry'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {gasBreaches.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400 font-semibold">
                    <span>Gas &amp; Latency ({gasBreaches.length})</span>
                  </span>
                ) : (
                  <span>Gas &amp; Latency</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('tests_manual')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'tests_manual'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Tests &amp; Manual
              </button>
            </div>

            {activeTab === 'backtester' && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-md mr-2">
                <button
                  type="button"
                  onClick={() => setBtSubTab('backtest')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                    btSubTab === 'backtest'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Strategy Backtester
                </button>
                <button
                  type="button"
                  onClick={() => setBtSubTab('import')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                    btSubTab === 'import'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Contracts &amp; Import
                </button>
              </div>
            )}

            <span>
              {wallet.connected
                ? `${wallet.walletName} · Chain ID ${wallet.chainIdNum} · ${wallet.balanceNative} native`
                : 'Live lender verification & fork simulation active'}
            </span>
            {(privateRpcCount > 0 || wsStreamsActive > 0) && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                  {privateRpcCount > 0 ? `${privateRpcCount} Private RPC` : ''}
                  {privateRpcCount > 0 && wsStreamsActive > 0 ? ' · ' : ''}
                  {wsStreamsActive > 0 ? `${wsStreamsActive} WS Feed` : ''}
                </span>
              </>
            )}
            {lastUpdated && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  Updated {formatZambiaTime(lastUpdated)}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {formatZambiaTime(nowMs, { includeSeconds: false })} (Zambia)
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setEmergencyPaused((p) => !p)}
              title="Emergency Kill Switch — immediately blocks all Live Mode broadcasts across the terminal"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                emergencyPaused
                  ? 'border-red-500 bg-red-600 text-white shadow-sm'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-slate-600 dark:text-slate-300 hover:border-red-500/50 hover:text-red-500'
              }`}
            >
              {emergencyPaused ? (
                <PlayCircle className="w-3.5 h-3.5" />
              ) : (
                <PauseCircle className="w-3.5 h-3.5" />
              )}
              <span>{emergencyPaused ? 'PAUSED · Resume Live' : 'Kill Switch'}</span>
            </button>

            <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-[11px]">
              <span className="text-slate-500 dark:text-slate-400">Max Gas:</span>
              <input
                type="number"
                min={0}
                step={5}
                placeholder="Any"
                aria-label="Max Gas Gwei"
                value={maxGasGwei ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  if (!val) setMaxGasGwei(null);
                  else {
                    const num = Number(val);
                    if (Number.isFinite(num) && num >= 0) setMaxGasGwei(num);
                  }
                }}
                className="w-12 bg-transparent font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              <span className="text-slate-400 font-mono">Gwei</span>
            </div>

            <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-[11px]">
              <span className="text-slate-500 dark:text-slate-400">L2 Priority:</span>
              <select
                aria-label="L2 Priority Boost Global"
                title="Configurable L2 Priority Fee Boost (Base 8453 & Arbitrum 42161) enforcing maxGasGwei and minProfitUsd"
                value={priorityBoost}
                onChange={(e) => setPriorityBoost(normalizePriorityBoost(e.target.value))}
                className="bg-transparent font-mono font-semibold text-amber-500 dark:text-amber-300 focus:outline-none cursor-pointer"
              >
                {PRIORITY_BOOST_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} className="bg-white dark:bg-[#111724]">
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-[11px]">
              <span className="text-slate-500 dark:text-slate-400">Loss Cap:</span>
              <span className="text-slate-400 font-mono">$</span>
              <input
                type="number"
                min={0}
                step={25}
                placeholder="None"
                aria-label="Daily Loss Limit USD"
                value={dailyLossLimitUsd ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  if (!val) setDailyLossLimitUsd(null);
                  else {
                    const num = Number(val);
                    if (Number.isFinite(num) && num >= 0) setDailyLossLimitUsd(num);
                  }
                }}
                className="w-12 bg-transparent font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              {todayLiveLossUsd > 0 && (
                <span className="font-mono text-red-500">(-${todayLiveLossUsd.toFixed(0)})</span>
              )}
            </div>

            <div
              role="group"
              aria-label="Execution Mode"
              className="inline-flex items-center p-0.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#111724]"
            >
              <button
                type="button"
                aria-pressed={modeResolution.mode === 'simulation'}
                onClick={() => handleChangeExecutionMode('simulation')}
                title="Simulation Mode: paper dry-runs and read-only eth_call only (no real funds spent)"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  modeResolution.mode === 'simulation'
                    ? 'vektor-tricolor-btn shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <FlaskConical className="w-3.5 h-3.5" />
                <span>Simulation Mode</span>
              </button>
              <button
                type="button"
                aria-pressed={modeResolution.mode === 'live'}
                onClick={() => handleChangeExecutionMode('live')}
                title={
                  liveExecutionEnabled
                    ? 'Live Wallet Mode: unlock wallet-signed contract deployment and on-chain execution'
                    : 'Locked by server policy (LIVE_EXECUTION_ENABLED=false)'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
                  modeResolution.mode === 'live'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : liveExecutionEnabled
                      ? 'text-slate-600 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400'
                      : 'text-slate-400 dark:text-slate-600 opacity-75'
                }`}
              >
                <Zap className="w-3.5 h-3.5" />
                <span>{liveExecutionEnabled ? 'Live Wallet Mode' : 'Live Mode (Locked)'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkMode ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </div>

        {((circuitBreakerTripReason && !circuitBreakerBannerDismissed) ||
          (emergencyPaused && !circuitBreakerTripReason)) && (
          <div
            role="alert"
            className="px-4 py-2.5 rounded-md border border-red-500/60 bg-red-500/15 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 font-semibold">
              <AlertOctagon className="w-4 h-4 text-red-500 shrink-0" />
              <span>
                {circuitBreakerTripReason
                  ? `CIRCUIT BREAKER TRIPPED — ${circuitBreakerTripReason}`
                  : 'EMERGENCY KILL SWITCH ACTIVE — Live Mode transaction signing and broadcasting are paused. Simulation dry-runs remain isolated.'}
              </span>
            </div>
            {circuitBreakerTripReason ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCircuitBreakerBannerDismissed(true)}
                  className="px-2.5 py-1 rounded border border-red-500/40 text-[11px] font-semibold hover:bg-red-500/10 cursor-pointer"
                >
                  Dismiss
                </button>
                <button
                  type="button"
                  onClick={resetCircuitBreaker}
                  className="px-2.5 py-1 rounded bg-red-600 text-white text-[11px] font-semibold hover:bg-red-500 cursor-pointer"
                >
                  Reset breaker
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setEmergencyPaused(false)}
                className="px-2.5 py-1 rounded bg-red-600 text-white text-[11px] font-semibold hover:bg-red-500 cursor-pointer"
              >
                Resume Live Execution
              </button>
            )}
          </div>
        )}

        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] px-4 py-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
              {wallet.connected && (
                <>
                  <div className="inline-flex items-center gap-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Active Chain:</span>
                    <select
                      aria-label="Switch active blockchain network"
                      value={wallet.chainIdNum ?? liveBalance?.activeChainIdNum ?? 1}
                      disabled={switchingChainId !== null}
                      onChange={(e) => {
                        const nextId = Number(e.target.value);
                        if (Number.isFinite(nextId)) void handleWebAppSwitchChain(nextId);
                      }}
                      className="rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] px-2 py-0.5 text-xs font-semibold text-slate-900 dark:text-slate-100 cursor-pointer focus:border-amber-400 focus:outline-none"
                    >
                      <option value={1}>Ethereum Mainnet</option>
                      <option value={42161}>Arbitrum One</option>
                      <option value={8453}>Base</option>
                      <option value={10}>Optimism</option>
                      <option value={137}>Polygon PoS</option>
                      <option value={56}>BNB Smart Chain</option>
                      <option value={43114}>Avalanche C-Chain</option>
                      <option value={11155111}>Ethereum Sepolia (Testnet)</option>
                    </select>
                    {switchingChainId !== null && (
                      <span className="text-[11px] text-amber-400">Switching…</span>
                    )}
                    {liveBalance?.activeChain?.blockNumber ? (
                      <span className="font-mono tabular-nums text-[11px] text-slate-400">
                        #{liveBalance.activeChain.blockNumber.toLocaleString()}
                      </span>
                    ) : null}
                  </div>

                  <div className="font-mono tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400 font-sans">Native: </span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {liveBalance?.activeChain
                        ? `${liveBalance.activeChain.nativeBalance.toFixed(4)} ${liveBalance.activeChain.nativeSymbol}`
                        : `${wallet.balanceNative ?? '0.0000'}`}
                    </span>
                    {liveBalance?.activeChain ? (
                      <span className="ml-1 text-slate-500 dark:text-slate-400">
                        (${liveBalance.activeChain.nativeUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
                      </span>
                    ) : null}
                  </div>

                  <div className="font-mono tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400 font-sans">USDC: </span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {liveBalance?.activeChain
                        ? `${liveBalance.activeChain.usdcBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`
                        : '—'}
                    </span>
                  </div>

                  <div className="font-mono tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400 font-sans">Multi-Chain Liquid: </span>
                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                      {liveBalance
                        ? `$${liveBalance.totalPortfolioUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                        : 'Loading...'}
                    </span>
                  </div>
                </>
              )}

            </div>

            <div className="flex items-center gap-2">
              {wallet.connected && (
                <>
                  {liveBalance && (
                    <span className="text-[11px] font-mono tabular-nums text-slate-400">
                      {formatZambiaTime(liveBalance.updatedAt)}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void fetchLiveBalance()}
                    disabled={balanceLoading}
                    title="Refresh live balances"
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${balanceLoading ? 'animate-spin' : ''}`} />
                    <span>Sync</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowMultiChainBalances((prev) => !prev)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <span>All Chains</span>
                    {showMultiChainBalances ? (
                      <ChevronUp className="w-3 h-3" />
                    ) : (
                      <ChevronDown className="w-3 h-3" />
                    )}
                  </button>
                </>
              )}
            </div>
          </div>

          {wallet.connected && showMultiChainBalances && liveBalance && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-slate-200/80 dark:border-slate-800">
              {liveBalance.chains.map((c) => {
                const isActive = c.chainIdNum === liveBalance.activeChainIdNum;
                return (
                  <button
                    type="button"
                    key={c.chainId}
                    disabled={switchingChainId !== null}
                    onClick={() => void handleWebAppSwitchChain(c.chainIdNum, c.chainName)}
                    title={`Switch wallet to ${c.chainName}`}
                    className={`text-left rounded-md border px-3 py-2 text-xs transition cursor-pointer ${
                      isActive
                        ? 'vektor-tricolor-pill border-amber-400/60'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] hover:border-amber-400/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {c.chainName}
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                        ${c.totalUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      <span>
                        {c.nativeBalance.toFixed(4)} {c.nativeSymbol}
                      </span>
                      <span>
                        {c.usdcBalance.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {walletNotice && (
          <div className="px-4 py-3 rounded-md border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-between gap-4">
            <span>{walletNotice}</span>
            <button
              type="button"
              onClick={() => setWalletNotice(null)}
              className="font-medium underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {gasBreaches.length > 0 && !(activeTab === 'opportunities' && oppSubTab === 'telemetry') && (
          <div
            role="alert"
            className="px-4 py-2.5 rounded-md border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-red-500 shrink-0" />
              <span className="truncate">
                <strong>Gas Threshold Alert:</strong>{' '}
                {gasBreaches
                  .map((b) => `${b.shortName} (${b.totalGasGwei.toFixed(3)} Gwei / $${b.estTxCostUsd.toFixed(4)})`)
                  .join(' · ')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveTab('opportunities');
                setOppSubTab('telemetry');
              }}
              className="font-semibold underline shrink-0 cursor-pointer"
            >
              Inspect Gas Monitor
            </button>
          </div>
        )}

        {error && (
          <div className="px-4 py-3 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        {activeTab === 'opportunities' && oppSubTab === 'feed' && (
          <>
            <OperationalStreamsPanel maxGasGwei={maxGasGwei} />
            <ArbitrageFeed
              opportunities={opportunities}
              chains={chains}
              loading={loading}
              autoScan={autoScan}
              onToggleAutoScan={() => setAutoScan((prev) => !prev)}
              onRefresh={() => fetchMarketData(true)}
              executionMode={modeResolution.mode}
              onChangeExecutionMode={handleChangeExecutionMode}
              maxGasGwei={maxGasGwei}
              onChangeMaxGas={setMaxGasGwei}
              priorityBoost={priorityBoost}
              onChangePriorityBoost={setPriorityBoost}
              dailyLossLimitUsd={dailyLossLimitUsd}
              onChangeLossLimit={setDailyLossLimitUsd}
              lastUpdated={lastUpdated}
              liveChainBlocks={liveChainBlocks}
              wallet={wallet}
              liveBalance={liveBalance}
              dryRunLedger={dryRunLedger}
              emergencyPaused={emergencyPaused}
              onToggleEmergencyPause={() => setEmergencyPaused((value) => !value)}
              selectedOpportunityId={selectedOpportunityId}
              onSelectOpportunity={setSelectedOpportunityId}
              customPrivateRpcUrls={customPrivateRpcUrls}
              mevProtectionDefault={mevProtectionDefault}
              todayLiveLossUsd={todayLiveLossUsd}
              consecutiveReverts={consecutiveLiveReverts.count}
              cooldownStartedAt={consecutiveLiveReverts.cooldownStartedAt}
              onNavigateWorkflowStep={handleNavigateWorkflowStep}
              onOpenFullGuide={handleOpenTradePlaybook}
              getExecutorAddress={getExecutorAddress}
              onFastExec={handleFastExec}
              onSimulate={(opportunity, optimalLoanUsd) => {
                setSelectedOpportunityId(opportunity.id);
                const baseAsset = opportunity.baseSymbol.trim();
                const assetPriceUsd =
                  Number.isFinite(opportunity.buyPriceUsd) && opportunity.buyPriceUsd > 0
                    ? opportunity.buyPriceUsd
                    : Number.isFinite(opportunity.sellPriceUsd) && opportunity.sellPriceUsd > 0
                      ? opportunity.sellPriceUsd
                      : ['USDC', 'USDT'].includes(baseAsset.toUpperCase())
                        ? 1
                        : null;
                setForkSimPrefill({
                  chainId: opportunity.chainId,
                  chainIdNum: opportunity.chainIdNum,
                  baseAsset,
                  baseAssetAddress: opportunity.baseAddress,
                  ...(opportunity.baseDecimals !== undefined
                    ? { baseAssetDecimals: opportunity.baseDecimals }
                    : {}),
                  quoteAsset: opportunity.quoteSymbol,
                  quoteAssetAddress: opportunity.quoteAddress,
                  ...(opportunity.quoteDecimals !== undefined
                    ? { quoteAssetDecimals: opportunity.quoteDecimals }
                    : {}),
                  buyPairAddress: opportunity.buyPairAddress,
                  sellPairAddress: opportunity.sellPairAddress,
                  optimalLoanUsd,
                  assetPriceUsd,
                  buyPriceUsd: opportunity.buyPriceUsd,
                  sellPriceUsd: opportunity.sellPriceUsd,
                  expectedNetUsd: opportunity.netProfitUsd,
                  buyDex: opportunity.buyDex,
                  sellDex: opportunity.sellDex,
                  dataSource: opportunity.dataSource,
                });
                setActiveTab('fork_sim');
              }}
            />
          </>
        )}

        {activeTab === 'opportunities' && oppSubTab === 'telemetry' && (
          <GasLatencyMonitor
            chains={chains}
            loading={loading}
            onRefresh={() => fetchMarketData(true)}
            gasUnits={gasUnits}
            onChangeGasUnits={setGasUnits}
            thresholds={gasThresholds}
            onChangeThresholds={setGasThresholds}
          />
        )}

        {activeTab === 'opportunities' && oppSubTab === 'executions' && (
          <MyTradesTab
            executions={executions}
            dryRunLedger={dryRunLedger}
            loading={executionsLoading}
            wallet={wallet}
            liveBalance={liveBalance}
            walletBalanceHistory={walletBalanceHistory}
            executorAddress={defaultExecutorAddress}
            getExecutorAddress={getExecutorAddress}
            liveExecutionEnabled={effectiveLiveMode}
            serverLiveAllowed={liveExecutionEnabled}
            executionMode={modeResolution.mode}
            onChangeExecutionMode={handleChangeExecutionMode}
            onConnectWallet={handleWalletClick}
            onRefresh={async () => {
              await fetchExecutions();
            }}
            onCreateExecution={handleCreateExecution}
            onUpdateExecution={handleUpdateExecution}
            onDeleteExecution={handleDeleteExecution}
            onClearHistory={handleClearExecutions}
            autoExecuteExecutionId={autoExecuteExecutionId}
            onAutoExecuteHandled={() => setAutoExecuteExecutionId(null)}
            onUpdateDryRunLedger={handleUpdateDryRunLedger}
            onWalletExecuted={() => {
              void fetchLiveBalance();
            }}
            onGoToFeed={() => {
              setActiveTab('opportunities');
              setOppSubTab('feed');
            }}
            customPrivateRpcUrls={customPrivateRpcUrls}
            chains={chains}
            emergencyPaused={emergencyPaused}
            maxGasGwei={maxGasGwei}
            dailyLossLimitUsd={dailyLossLimitUsd}
            todayLiveLossUsd={todayLiveLossUsd}
            consecutiveReverts={consecutiveLiveReverts.count}
            cooldownStartedAt={consecutiveLiveReverts.cooldownStartedAt}
            onNavigateWorkflowStep={handleNavigateWorkflowStep}
            onOpenFullGuide={handleOpenTradePlaybook}
          />
        )}

        {activeTab === 'lenders' && (
          <LenderVerifier
            onSimulateWithLender={({ chainId: cId, assetSymbol, assetAddress, assetPriceUsd, loanSizeTokens }) => {
              const chainNumMap: Record<string, number> = { ethereum: 1, arbitrum: 42161, base: 8453, optimism: 10, polygon: 137, bsc: 56, avalanche: 43114 };
              setForkSimPrefill({
                chainId: cId,
                chainIdNum: chainNumMap[cId] ?? 42161,
                baseAsset: assetSymbol,
                baseAssetAddress: assetAddress,
                quoteAsset: "USDC",
                optimalLoanUsd: Math.max(100, loanSizeTokens * (assetPriceUsd || 2500)),
                assetPriceUsd: assetPriceUsd || null,
                buyDex: cId === "base" ? "Aerodrome" : "Camelot V3",
                sellDex: "Uniswap V3",
                dataSource: "live_dex",
              });
              setActiveTab("fork_sim");
            }}
          />
        )}

        {activeTab === 'fork_sim' && (
          <ForkSimulator
            executorAddress={defaultExecutorAddress}
            getExecutorAddress={getExecutorAddress}
            onSetChainExecutorAddress={(ch, addr) => setChainExecutorAddress(ch, addr)}
            onOpenExecutorSetup={openExecutorSetup}
            onQueueExecution={handleCreateExecution}
            onExecuteLive={handleFastExec}
            liveExecutionEnabled={effectiveLiveMode}
            executionMode={modeResolution.mode}
            prefill={forkSimPrefill}
            customPrivateRpcUrls={customPrivateRpcUrls}
            mevProtectionDefault={mevProtectionDefault}
            isAuthenticated={Boolean(authUser)}
            onRequestAuth={() => setAuthPromptOpen(true)}
            onNavigateWorkflowStep={handleNavigateWorkflowStep}
            onOpenFullGuide={handleOpenTradePlaybook}
          />
        )}

        {activeTab === 'backtester' && btSubTab === 'backtest' && (
          <StrategyBacktester
            initialConfig={importedBacktestConfig}
            executions={executions}
            dryRunLedger={dryRunLedger}
            isAuthenticated={Boolean(authUser)}
            onRequestAuth={() => setAuthPromptOpen(true)}
          />
        )}

        {activeTab === 'backtester' && btSubTab === 'import' && (
          <ContractsAndImport
            executorAddress={defaultExecutorAddress}
            initialChainId={executorSetupChainId}
            simExecutorAddresses={simExecutorAddresses}
            liveExecutorAddresses={liveExecutorAddresses}
            envExecutorAddresses={envExecutorAddresses}
            envExecutorWarnings={envExecutorWarnings}
            envRpcWarnings={envRpcWarnings}
            onSetChainExecutorAddress={setChainExecutorAddress}
            onBulkSetChainExecutorAddresses={bulkSetChainExecutorAddresses}
            onChangeExecutorAddress={(addr) => setChainExecutorAddress(executorSetupChainId, addr)}
            onApplyImportedConfig={handleApplyImportedConfig}
            wallet={wallet}
            onConnectWallet={handleWalletClick}
            liveExecutionEnabled={effectiveLiveMode}
            serverLiveAllowed={liveExecutionEnabled}
            executionMode={modeResolution.mode}
            onChangeExecutionMode={handleChangeExecutionMode}
            onWalletExecuted={() => {
              void fetchLiveBalance();
            }}
            onRequestAuth={() => setAuthPromptOpen(true)}
          />
        )}

        {activeTab === 'wallet' && (
          <WalletFunds
            wallet={wallet}
            liveBalance={liveBalance}
            chains={chains}
            dryRunLedger={dryRunLedger}
            executorAddress={defaultExecutorAddress}
            getExecutorAddress={getExecutorAddress}
            isLiveMode={effectiveLiveMode}
            emergencyPaused={emergencyPaused}
            isSignedIn={Boolean(authUser)}
            authUserEmail={authUser?.email ?? null}
            onRequestAuth={() => setAuthPromptOpen(true)}
            onDisconnect={() => {
              void disconnectActiveWallet();
              handleWalletDisconnected();
            }}
              onConnect={() => setWalletModalOpen(true)}
              onManageExecutors={(chainId) => openExecutorSetup(chainId)}
              onNavigateWorkflowStep={handleNavigateWorkflowStep}
              onOpenFullGuide={handleOpenTradePlaybook}
            />
          )}

          {activeTab === 'admin_org' && (
            <AdminOrgPanel />
          )}

          {activeTab === 'tests_manual' && (
            <ContractTestsAndManual
              onRequestAuth={() => setAuthPromptOpen(true)}
              onNavigateWorkflowStep={handleNavigateWorkflowStep}
            />
          )}
      </main>

      {/* Mobile Bottom Navigation Bar (< md) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white/95 dark:bg-[#0D121D]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 items-center"
      >
        <button
          type="button"
          onClick={() => {
            setActiveTab('opportunities');
            setOppSubTab('feed');
          }}
          className={`flex flex-col items-center justify-center h-full text-[10px] font-medium cursor-pointer ${
            activeTab === 'opportunities' && oppSubTab === 'feed'
              ? 'text-amber-500 dark:text-amber-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Zap className="w-4 h-4 mb-0.5" />
          <span>Arbitrage</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('opportunities');
            setOppSubTab('executions');
          }}
          className={`flex flex-col items-center justify-center h-full text-[10px] font-medium cursor-pointer ${
            activeTab === 'opportunities' && oppSubTab === 'executions'
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <History className="w-4 h-4 mb-0.5" />
          <span>My Trades</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('opportunities');
            setOppSubTab('telemetry');
          }}
          className={`flex flex-col items-center justify-center h-full text-[10px] font-medium cursor-pointer ${
            activeTab === 'opportunities' && oppSubTab === 'telemetry'
              ? 'text-red-500 dark:text-red-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Activity className="w-4 h-4 mb-0.5" />
          <span>Chains</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('wallet')}
          className={`flex flex-col items-center justify-center h-full text-[10px] font-medium cursor-pointer ${
            activeTab === 'wallet'
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Wallet className="w-4 h-4 mb-0.5" />
          <span className="whitespace-nowrap text-[8px]">Wallet &amp; Funds</span>
        </button>

        <button
          type="button"
          onClick={() => openExecutorSetup(executorStatus.chainId)}
          className={`flex flex-col items-center justify-center h-full text-[10px] font-medium cursor-pointer ${
            activeTab === 'backtester' && btSubTab === 'import'
              ? 'text-amber-500 dark:text-amber-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Settings className="w-4 h-4 mb-0.5" />
          <span>Settings</span>
        </button>
      </nav>

      <WalletConnectModal
        open={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
        onConnected={(next) => {
          setWalletNotice(null);
          setWallet(next);
        }}
        onDisconnected={handleWalletDisconnected}
        onRefreshState={handleRefreshWalletState}
      />

      {authPromptOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Sign in to Vektor"
          onClick={() => setAuthPromptOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D121D] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0" />
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    Sign In to Vektor
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Sync executor settings, safety limits, and isolated execution audit logs.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAuthPromptOpen(false)}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 cursor-pointer"
                aria-label="Close sign in dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Your wallet private keys never leave your connected browser wallet or hardware signer. Vektor only syncs public contract addresses, RPC endpoints, safety caps, and execution logs under your verified account.
            </div>

            {authError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-600 dark:text-red-400">
                {authError}
              </div>
            )}

            <button
              type="button"
              disabled={authBusy}
              onClick={() => void handleGoogleSignIn()}
              className="w-full py-2.5 px-4 rounded-xl vektor-tricolor-btn text-xs flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>{authBusy ? 'Signing in...' : 'Continue with Google'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
