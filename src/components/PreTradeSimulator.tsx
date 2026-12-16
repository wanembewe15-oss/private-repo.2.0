import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  FlaskConical,
  Loader2,
  Lock,
  ShieldCheck,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  ArbitrageOpportunity,
  ChainKey,
  ContractExecutionRecord,
  FlashbotsEndpointStatus,
  FlashbotsStatusReport,
  FlashbotsTxStatus,
  FlashLoanProviderKey,
  LivePreflightReport,
  MevProtectionMode,
  PriorityBoostTier,
  SimulationResult,
} from '../types/arbitrage.ts';
import {
  authFetch,
  type ExecutionReceipt,
  type WalletState,
} from '../utils/wallet.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { getMevProtectionModeForChain } from '../utils/mevRouter.ts';
import {
  ChainIcon,
  DexIcon,
  getProviderLabel,
  PairIcons,
} from './TerminalBadges.tsx';
import {
  buildCriticalPreflightKey,
  buildFullPreflightKey,
  buildSimulationQuoteKey,
  buildUserSimulationParamKey,
} from '../lib/executionReadiness.ts';
import {
  PRIORITY_BOOST_OPTIONS,
  isL2PriorityBoostChain,
  normalizePriorityBoost,
} from '../lib/priorityBoost.ts';
import {
  CONFIRMATION_REQUIRED_SLIPPAGE_BPS,
  DEFAULT_SLIPPAGE_BPS,
  MAX_SLIPPAGE_BPS,
  MIN_SLIPPAGE_BPS,
  SLIPPAGE_PRESETS,
  bpsToPercentString,
  clampSlippageBps,
  evaluateSlippageToleranceRisk,
  percentToBps,
} from '../lib/slippage.ts';
import { executionService } from '../lib/ExecutionService.ts';

interface PreTradeSimulatorProps {
  opportunity: ArbitrageOpportunity;
  executorAddress: string;
  wallet: WalletState;
  liveExecutionEnabled?: boolean;
  serverLiveAllowed?: boolean;
  executionMode?: 'simulation' | 'live';
  onChangeExecutionMode?: (mode: 'simulation' | 'live') => void;
  onConnectWallet: () => Promise<void>;
  onExecuted?: () => void;
  onRecordExecution?: (
    payload: Omit<ContractExecutionRecord, 'id' | 'chainIdNum' | 'chainName' | 'createdAt' | 'executedAt'>
  ) => Promise<void>;
  onOpenExecutorSetup?: () => void;
  onClose: () => void;
  customPrivateRpcUrl?: string;
  onChangeCustomPrivateRpcUrl?: (url: string) => void;
  mevProtectionDefault?: MevProtectionMode;
  priorityBoostDefault?: PriorityBoostTier;
  onChangePriorityBoost?: (boost: PriorityBoostTier) => void;
  slippageBpsDefault?: number;
  onChangeSlippageBpsDefault?: (bps: number) => void;
  emergencyPaused?: boolean;
  maxGasGwei?: number | null;
  dailyLossLimitUsd?: number | null;
  todayLiveLossUsd?: number;
  liveBlockHeight?: number;
  isAuthenticated?: boolean;
  authReady?: boolean;
  onRequestAuth?: () => void;
}

export function PreTradeSimulator({
  opportunity,
  executorAddress,
  wallet,
  liveExecutionEnabled = false,
  serverLiveAllowed = false,
  executionMode = 'simulation',
  onChangeExecutionMode,
  onConnectWallet,
  onExecuted,
  onRecordExecution,
  onOpenExecutorSetup,
  onClose,
  customPrivateRpcUrl = '',
  onChangeCustomPrivateRpcUrl,
  mevProtectionDefault = 'flashbots_fast',
  priorityBoostDefault = 1,
  onChangePriorityBoost,
  slippageBpsDefault = DEFAULT_SLIPPAGE_BPS,
  onChangeSlippageBpsDefault,
  emergencyPaused = false,
  maxGasGwei = null,
  dailyLossLimitUsd = null,
  todayLiveLossUsd = 0,
  liveBlockHeight,
  isAuthenticated = true,
  authReady = true,
  onRequestAuth,
}: PreTradeSimulatorProps) {
  const initialSlippageBps = clampSlippageBps(slippageBpsDefault, DEFAULT_SLIPPAGE_BPS);
  const [borrowUsd, setBorrowUsd] = useState<number>(opportunity.optimalBorrowUsd);
  const [flashLoanProvider, setFlashLoanProvider] = useState<FlashLoanProviderKey>(
    opportunity.flashLoanProvider
  );
  const [slippageBps, setSlippageBps] = useState<number>(initialSlippageBps);
  const [slippagePctDraft, setSlippagePctDraft] = useState<string>(
    bpsToPercentString(initialSlippageBps)
  );
  const [customSlippageOpen, setCustomSlippageOpen] = useState<boolean>(
    !SLIPPAGE_PRESETS.some((p) => p.bps === initialSlippageBps)
  );
  const [highSlippageConfirmed, setHighSlippageConfirmed] = useState<boolean>(false);
  const [mevProtection, setMevProtection] = useState<MevProtectionMode>(
    getMevProtectionModeForChain(opportunity.chainIdNum, mevProtectionDefault)
  );
  const [priorityBoost, setPriorityBoost] = useState<PriorityBoostTier>(() =>
    normalizePriorityBoost(priorityBoostDefault)
  );
  const [minProfitUsd, setMinProfitUsd] = useState<number>(0);
  const [gasMultiplier, setGasMultiplier] = useState<number>(1.15);
  const [manualBuyCalldata, setManualBuyCalldata] = useState<string>('');
  const [manualSellCalldata, setManualSellCalldata] = useState<string>('');
  const [showLegCalldata, setShowLegCalldata] = useState<boolean>(false);
  const [showAdvancedDetails, setShowAdvancedDetails] = useState<boolean>(false);

  const [simulation, setSimulation] = useState<SimulationResult | null>(null);
  const [simLoading, setSimLoading] = useState<boolean>(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simAuthRequired, setSimAuthRequired] = useState<boolean>(false);
  const [simTrigger, setSimTrigger] = useState<number>(0);

  const [preflight, setPreflight] = useState<LivePreflightReport | null>(null);
  const [preflightLoading, setPreflightLoading] = useState<boolean>(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);

  const [execBusy, setExecBusy] = useState<boolean>(false);
  const [receipt, setReceipt] = useState<ExecutionReceipt | null>(null);
  const [copiedCalldata, setCopiedCalldata] = useState<boolean>(false);
  const [copiedTxHash, setCopiedTxHash] = useState<boolean>(false);
  const [queuedFeedback, setQueuedFeedback] = useState<boolean>(false);
  const [autoRevalidate, setAutoRevalidate] = useState<boolean>(true);
  const [autoArmSniper, setAutoArmSniper] = useState<boolean>(false);
  const [minArmedProfitUsd, setMinArmedProfitUsd] = useState<number>(1);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [flashbotsEndpoints, setFlashbotsEndpoints] = useState<FlashbotsEndpointStatus[]>([]);
  const [addingFlashbotsRpc, setAddingFlashbotsRpc] = useState<boolean>(false);
  const [flashbotsRpcNote, setFlashbotsRpcNote] = useState<string | null>(null);
  const [flashbotsTxStatus, setFlashbotsTxStatus] = useState<FlashbotsTxStatus | null>(null);
  const [lastSimUserKey, setLastSimUserKey] = useState<string | null>(null);
  const [lastCriticalPreflightKey, setLastCriticalPreflightKey] = useState<string | null>(null);
  const [lastFullPreflightKey, setLastFullPreflightKey] = useState<string | null>(null);
  const armedTriggeredRef = useRef<boolean>(false);
  const opportunityRef = useRef(opportunity);
  opportunityRef.current = opportunity;
  const simulationRef = useRef<SimulationResult | null>(simulation);
  simulationRef.current = simulation;
  const simLoadingRef = useRef<boolean>(simLoading);
  simLoadingRef.current = simLoading;
  const inFlightSimUserKeyRef = useRef<string | null>(null);
  const lastRequestedTriggerRef = useRef<number>(0);
  const simReqIdRef = useRef<number>(0);
  const simAbortRef = useRef<AbortController | null>(null);
  const preflightReqIdRef = useRef<number>(0);
  const preflightAbortRef = useRef<AbortController | null>(null);

  // Close drawer on Escape key
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Sync defaults ONLY when user selects a different opportunity ID (not when live ticker updates optimalBorrowUsd)
  useEffect(() => {
    const nextOpp = opportunityRef.current;
    simAbortRef.current?.abort();
    preflightAbortRef.current?.abort();
    simReqIdRef.current += 1;
    preflightReqIdRef.current += 1;
    inFlightSimUserKeyRef.current = null;
    executionService.clearContext('PreTradeSimulator');
    setBorrowUsd(nextOpp.optimalBorrowUsd);
    setFlashLoanProvider(nextOpp.flashLoanProvider);
    setMevProtection(getMevProtectionModeForChain(nextOpp.chainIdNum, mevProtectionDefault));
    setManualBuyCalldata('');
    setManualSellCalldata('');
    setSimulation(null);
    setSimLoading(false);
    setSimError(null);
    setSimAuthRequired(false);
    setLastSimUserKey(null);
    setPreflight(null);
    setPreflightLoading(false);
    setPreflightError(null);
    setLastCriticalPreflightKey(null);
    setLastFullPreflightKey(null);
    setReceipt(null);
    setFlashbotsTxStatus(null);
    setFlashbotsRpcNote(null);
    setHighSlippageConfirmed(false);
    setAutoArmSniper(false);
    armedTriggeredRef.current = false;
  }, [opportunity.id, opportunity.chainIdNum, mevProtectionDefault]);

  useEffect(() => {
    setPriorityBoost(normalizePriorityBoost(priorityBoostDefault));
  }, [priorityBoostDefault]);

  const applySlippageBps = useCallback(
    (nextBps: number, keepCustomOpen = false) => {
      const safe = clampSlippageBps(nextBps, DEFAULT_SLIPPAGE_BPS);
      setSlippageBps(safe);
      setSlippagePctDraft(bpsToPercentString(safe));
      if (!keepCustomOpen && SLIPPAGE_PRESETS.some((p) => p.bps === safe)) {
        setCustomSlippageOpen(false);
      }
      if (safe <= CONFIRMATION_REQUIRED_SLIPPAGE_BPS) {
        setHighSlippageConfirmed(false);
      }
      onChangeSlippageBpsDefault?.(safe);
    },
    [onChangeSlippageBpsDefault]
  );

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // Cleanup any in-flight controllers on unmount
  useEffect(() => {
    return () => {
      simAbortRef.current?.abort();
      preflightAbortRef.current?.abort();
      inFlightSimUserKeyRef.current = null;
      executionService.clearContext('PreTradeSimulator');
    };
  }, []);

  const currentSimUserKey = useMemo(
    () =>
      buildUserSimulationParamKey({
        opportunity,
        borrowUsd,
        flashLoanProvider,
        slippageBps,
        mevProtection,
        gasMultiplier,
        priorityBoost,
        maxGasGwei,
        executorAddress,
        executionMode,
        liveExecutionEnabled,
        manualBuyCalldata,
        manualSellCalldata,
      }),
    [
      opportunity.id,
      opportunity.chainId,
      opportunity.baseAddress,
      opportunity.quoteAddress,
      borrowUsd,
      flashLoanProvider,
      slippageBps,
      mevProtection,
      gasMultiplier,
      priorityBoost,
      maxGasGwei,
      executorAddress,
      executionMode,
      liveExecutionEnabled,
      manualBuyCalldata,
      manualSellCalldata,
    ]
  );

  const currentSimQuoteKey = useMemo(
    () =>
      buildSimulationQuoteKey({
        opportunity,
        borrowUsd,
        flashLoanProvider,
        slippageBps,
        mevProtection,
        gasMultiplier,
        priorityBoost,
        maxGasGwei,
        executorAddress,
        executionMode,
        liveExecutionEnabled,
        manualBuyCalldata,
        manualSellCalldata,
      }),
    [
      currentSimUserKey,
      opportunity.buyPriceUsd,
      opportunity.sellPriceUsd,
      opportunity.buyLiquidityUsd,
      opportunity.sellLiquidityUsd,
    ]
  );

  const currentCriticalPreflightKey = useMemo(
    () =>
      buildCriticalPreflightKey({
        executionMode,
        chainId: simulation?.chainId ?? opportunity.chainId,
        targetContract: simulation?.targetContract ?? executorAddress,
        walletAddress: wallet.address,
        borrowUsd: simulation?.borrowUsd ?? borrowUsd,
        slippageBps,
        maxGasGwei,
        priorityBoost,
        dailyLossLimitUsd,
        todayLiveLossUsd,
        emergencyPaused,
        customPrivateRpcUrl,
      }),
    [
      executionMode,
      simulation?.chainId,
      opportunity.chainId,
      simulation?.targetContract,
      executorAddress,
      wallet.address,
      simulation?.borrowUsd,
      borrowUsd,
      slippageBps,
      maxGasGwei,
      priorityBoost,
      dailyLossLimitUsd,
      todayLiveLossUsd,
      emergencyPaused,
      customPrivateRpcUrl,
    ]
  );

  const currentFullPreflightKey = useMemo(() => {
    if (!simulation) return null;
    return buildFullPreflightKey({
      executionMode,
      chainId: simulation.chainId,
      targetContract: simulation.targetContract,
      walletAddress: wallet.address,
      calldataHex: simulation.calldataHex,
      borrowUsd: simulation.borrowUsd,
      netProfitUsd: simulation.netProfitUsd,
      slippageBps,
      maxGasGwei,
      dailyLossLimitUsd,
      todayLiveLossUsd,
      emergencyPaused,
      customPrivateRpcUrl,
    });
  }, [
    executionMode,
    simulation?.chainId,
    simulation?.targetContract,
    wallet.address,
    simulation?.calldataHex,
    simulation?.borrowUsd,
    simulation?.netProfitUsd,
    slippageBps,
    maxGasGwei,
    dailyLossLimitUsd,
    todayLiveLossUsd,
    emergencyPaused,
    customPrivateRpcUrl,
  ]);

  // Schedule background block refresh ONLY after current simulation/preflight completes so in-flight requests are never cancelled every 3s
  useEffect(() => {
    if (
      !autoRevalidate ||
      simLoading ||
      preflightLoading ||
      execBusy ||
      !isAuthenticated ||
      receipt?.status === 'confirmed' ||
      receipt?.status === 'simulated'
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      setSimTrigger((n) => n + 1);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [
    autoRevalidate,
    simLoading,
    preflightLoading,
    execBusy,
    isAuthenticated,
    receipt?.status,
    simulation?.simulatedAt,
  ]);

  const runSimulation = useCallback(
    async (reason: 'params' | 'quote' | 'manual' = 'params') => {
      if (!authReady) {
        setSimLoading(true);
        setSimError(null);
        setSimAuthRequired(false);
        return;
      }

      if (!isAuthenticated) {
        simAbortRef.current?.abort();
        inFlightSimUserKeyRef.current = null;
        setSimLoading(false);
        setSimAuthRequired(true);
        setSimError(
          'Sign in with Google to run server-verified pre-trade simulations and Live Mode pre-flight checks.'
        );
        return;
      }

      // Do not abort an active simulation when only background quote prices ticked for the same user params
      if (
        reason === 'quote' &&
        simLoadingRef.current &&
        inFlightSimUserKeyRef.current === currentSimUserKey
      ) {
        return;
      }

      const reqId = ++simReqIdRef.current;
      simAbortRef.current?.abort();

      const opp = opportunityRef.current;
      const userKeySnapshot = currentSimUserKey;
      inFlightSimUserKeyRef.current = userKeySnapshot;
      const controller = new AbortController();
      simAbortRef.current = controller;
      let timedOut = false;
      const timeoutHandle = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 14_000);

      setSimLoading(true);
      setSimError(null);
      setSimAuthRequired(false);

      try {
        const res = await authFetch('/api/simulate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            opportunityId: opp.id,
            chainId: opp.chainId,
            pair: opp.pair,
            baseAddress: opp.baseAddress,
            quoteAddress: opp.quoteAddress,
            baseDecimals: opp.baseDecimals,
            quoteDecimals: opp.quoteDecimals,
            buyDex: opp.buyDex,
            sellDex: opp.sellDex,
            buyPairAddress: opp.buyPairAddress,
            sellPairAddress: opp.sellPairAddress,
            dataSource: opp.dataSource,
            buyPriceUsd: opp.buyPriceUsd,
            sellPriceUsd: opp.sellPriceUsd,
            buyLiquidityUsd: opp.buyLiquidityUsd,
            sellLiquidityUsd: opp.sellLiquidityUsd,
            borrowUsd,
            flashLoanProvider,
            slippageBps,
            mevProtection,
            gasMultiplier,
            priorityBoost,
            maxGasGwei,
            minProfitUsd,
            executorAddress,
            executionMode: executionMode === 'live' && liveExecutionEnabled ? 'live' : 'simulation',
            ...(manualBuyCalldata.trim() ? { buyCalldata: manualBuyCalldata.trim() } : {}),
            ...(manualSellCalldata.trim() ? { sellCalldata: manualSellCalldata.trim() } : {}),
          }),
        });
        if (reqId !== simReqIdRef.current) return;
        if (res.status === 401) {
          setSimAuthRequired(true);
          setSimError(
            'Sign in with Google to run server-verified pre-trade simulations and Live Mode pre-flight checks.'
          );
          return;
        }
        const data = await readApiJson<SimulationResult>(res, '/api/simulate');
        if (reqId !== simReqIdRef.current) return;
        setSimulation(data);
        setLastSimUserKey(userKeySnapshot);
      } catch (err) {
        if (reqId !== simReqIdRef.current) return;
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        if (timedOut) {
          setSimError('Simulation request timed out after 14s — click Re-Simulate to retry.');
        } else if (!isAbort) {
          setSimError(err instanceof Error ? err.message : 'Simulation failed');
        }
      } finally {
        window.clearTimeout(timeoutHandle);
        if (reqId === simReqIdRef.current) {
          inFlightSimUserKeyRef.current = null;
          setSimLoading(false);
        }
      }
    },
    [
      authReady,
      isAuthenticated,
      currentSimUserKey,
      borrowUsd,
      flashLoanProvider,
      slippageBps,
      mevProtection,
      gasMultiplier,
      priorityBoost,
      maxGasGwei,
      minProfitUsd,
      executorAddress,
      executionMode,
      liveExecutionEnabled,
      manualBuyCalldata,
      manualSellCalldata,
    ]
  );

  // Auto-run pre-trade simulation on user param change or manual trigger
  useEffect(() => {
    const isManual = simTrigger !== lastRequestedTriggerRef.current;
    lastRequestedTriggerRef.current = simTrigger;
    const timer = window.setTimeout(() => {
      void runSimulation(isManual ? 'manual' : 'params');
    }, isManual ? 10 : 120);

    return () => {
      window.clearTimeout(timer);
    };
  }, [runSimulation, simTrigger]);

  // Background quote refresh only when simulation already exists & is idle (never aborts initial blocking run)
  useEffect(() => {
    if (!simulationRef.current || simLoadingRef.current || !authReady || !isAuthenticated) {
      return;
    }
    const timer = window.setTimeout(() => {
      void runSimulation('quote');
    }, 350);

    return () => {
      window.clearTimeout(timer);
    };
  }, [currentSimQuoteKey, authReady, isAuthenticated, runSimulation]);

  const effectiveLiveMode = executionMode === 'live' && liveExecutionEnabled;

  // Run Live Pre-Flight Safety Verification whenever Live Mode is active with changed meaningful inputs
  const runLivePreflight = useCallback(async () => {
    if (!effectiveLiveMode || !simulation || !isAuthenticated || !wallet.address) {
      preflightAbortRef.current?.abort();
      preflightReqIdRef.current += 1;
      setPreflightLoading(false);
      setPreflight(null);
      setPreflightError(null);
      setLastCriticalPreflightKey(null);
      setLastFullPreflightKey(null);
      return;
    }

    if (currentFullPreflightKey && currentFullPreflightKey === lastFullPreflightKey && preflight) {
      setPreflightLoading(false);
      return;
    }

    const reqId = ++preflightReqIdRef.current;
    preflightAbortRef.current?.abort();
    const controller = new AbortController();
    preflightAbortRef.current = controller;
    let timedOut = false;
    const timeoutHandle = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 14_000);

    const criticalKeySnapshot = currentCriticalPreflightKey;
    const fullKeySnapshot = currentFullPreflightKey;

    setPreflightLoading(true);
    setPreflightError(null);
    try {
      const res = await authFetch('/api/live-preflight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          chainId: simulation.chainId,
          dataSource: opportunity.dataSource,
          executorAddress: simulation.targetContract,
          callerAddress: wallet.address,
          calldataHex: simulation.calldataHex,
          borrowUsd: simulation.borrowUsd,
          grossSpreadUsd: simulation.grossSpreadUsd,
          dexFeeUsd: simulation.dexFeeUsd,
          flashLoanFeeUsd: simulation.flashLoanFeeUsd,
          slippageBps,
          mevProtection,
          mevBribeUsd: simulation.mevBribeUsd,
          maxGasGwei,
          priorityBoost,
          minProfitUsd,
          estimatedGasCostUsd: simulation.gasCostUsd,
          builderTipBps: simulation.builderTipBps,
          profitAssetPriceUsd: simulation.assetPriceUsd,
          assetDecimals: simulation.baseDecimals,
          dailyLossLimitUsd,
          todayLiveLossUsd,
          emergencyPaused,
          customRpcUrl: customPrivateRpcUrl.trim() || undefined,
        }),
      });
      if (reqId !== preflightReqIdRef.current) return;
      const json = await readApiJson<LivePreflightReport>(res, '/api/live-preflight');
      if (reqId !== preflightReqIdRef.current) return;
      setPreflight(json);
      setLastCriticalPreflightKey(criticalKeySnapshot);
      setLastFullPreflightKey(fullKeySnapshot);
    } catch (err) {
      if (reqId !== preflightReqIdRef.current) return;
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      if (timedOut) {
        setPreflightError('Live pre-flight verification timed out after 14s — click Re-Simulate to retry.');
        setPreflight(null);
      } else if (!isAbort) {
        setPreflightError(
          err instanceof Error ? err.message : 'Unable to complete live pre-flight verification.'
        );
        setPreflight(null);
      }
    } finally {
      window.clearTimeout(timeoutHandle);
      if (reqId === preflightReqIdRef.current) {
        setPreflightLoading(false);
      }
    }
  }, [
    effectiveLiveMode,
    simulation,
    borrowUsd,
    flashLoanProvider,
    slippageBps,
    mevProtection,
    maxGasGwei,
    priorityBoost,
    minProfitUsd,
    dailyLossLimitUsd,
    todayLiveLossUsd,
    emergencyPaused,
    customPrivateRpcUrl,
    currentCriticalPreflightKey,
    currentFullPreflightKey,
    lastFullPreflightKey,
    preflight,
  ]);

  useEffect(() => {
    void runLivePreflight();
  }, [runLivePreflight]);

  const liveBlockers = useMemo(() => {
    const reasons: string[] = [];
    if (!effectiveLiveMode) return reasons;
    if (!isAuthenticated) {
      reasons.push('Sign in with Google to run verified Live Mode pre-flight checks and audit logging.');
    }
    if (emergencyPaused) {
      reasons.push('Emergency Kill Switch is ACTIVE — all Live Mode broadcasts are paused.');
    }
    if (!liveExecutionEnabled) {
      reasons.push('Server Live Execution policy is disabled (LIVE_EXECUTION_ENABLED=false).');
    }
    if (!wallet.connected || wallet.connectionMethod === 'watch') {
      reasons.push('Connect MetaMask, Rabby, or WalletConnect (non-watch signer) to sign Live transactions.');
    }
    if (preflightError) {
      reasons.push(preflightError);
    } else if (preflight && !preflight.ready) {
      for (const chk of preflight.checks) {
        if (!chk.passed) {
          reasons.push(`${chk.label}: ${chk.detail}`);
        }
      }
    }
    return reasons;
  }, [
    effectiveLiveMode,
    isAuthenticated,
    emergencyPaused,
    liveExecutionEnabled,
    wallet.connected,
    wallet.connectionMethod,
    preflightError,
    preflight,
  ]);

  const readiness = useMemo(
    () =>
      executionService.evaluateReadiness({
        executionMode,
        liveExecutionEnabled,
        emergencyPaused,
        isAuthenticated: isAuthenticated !== false,
        walletConnected: wallet.connected,
        walletConnectionMethod: wallet.connectionMethod,
        simulation,
        simLoading,
        lastCompletedSimUserKey: lastSimUserKey,
        currentSimUserKey,
        preflight,
        preflightLoading,
        lastCompletedCriticalPreflightKey: lastCriticalPreflightKey,
        currentCriticalPreflightKey,
        execBusy,
        simError,
        receiptStatus: receipt?.status ?? null,
      }),
    [
      executionMode,
      liveExecutionEnabled,
      emergencyPaused,
      isAuthenticated,
      wallet.connected,
      wallet.connectionMethod,
      simulation,
      simLoading,
      lastSimUserKey,
      currentSimUserKey,
      preflight,
      preflightLoading,
      lastCriticalPreflightKey,
      currentCriticalPreflightKey,
      execBusy,
      simError,
      receipt?.status,
    ]
  );

  useEffect(() => {
    executionService.traceTransition('PreTradeSimulator', readiness, {
      opportunityId: opportunity.id,
      pair: opportunity.pair,
      chainId: opportunity.chainId,
      authReady,
      isAuthenticated,
      hasSimulation: Boolean(simulation),
      simLoading,
      lastSimUserKeyMatch: lastSimUserKey === currentSimUserKey,
    });
  }, [
    readiness,
    opportunity.id,
    opportunity.pair,
    opportunity.chainId,
    authReady,
    isAuthenticated,
    simulation,
    simLoading,
    lastSimUserKey,
    currentSimUserKey,
  ]);

  const netProfitUsd = simulation?.netProfitUsd ?? opportunity.netProfitUsd;
  const slippageRisk = useMemo(
    () =>
      evaluateSlippageToleranceRisk({
        slippageBps,
        priceImpactBps: simulation?.priceImpactBps ?? 0,
        grossSpreadBps: simulation?.grossSpreadBps ?? opportunity.grossSpreadBps,
        borrowUsd,
        netProfitUsd,
        slippageImpactUsd: simulation?.slippageImpactUsd ?? 0,
        mevProtection,
        chainId: opportunity.chainId,
      }),
    [
      slippageBps,
      simulation?.priceImpactBps,
      simulation?.grossSpreadBps,
      simulation?.slippageImpactUsd,
      opportunity.grossSpreadBps,
      opportunity.chainId,
      borrowUsd,
      netProfitUsd,
      mevProtection,
    ]
  );

  const highSlippageGateBlocked =
    readiness.effectiveLiveMode && slippageRisk.requiresExplicitConfirm && !highSlippageConfirmed;

  const liveBlockersWithSlippage = useMemo(() => {
    if (!highSlippageGateBlocked) return liveBlockers;
    return [
      ...liveBlockers,
      `Confirm elevated max slippage (${bpsToPercentString(slippageBps)}%) to protect against sandwich front-running before live broadcast.`,
    ];
  }, [liveBlockers, highSlippageGateBlocked, slippageBps]);

  const canBroadcastLive = readiness.canBroadcastLive && !highSlippageGateBlocked;

  const handleCopyText = async (text: string, which: 'calldata' | 'txhash') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'calldata') {
        setCopiedCalldata(true);
        setTimeout(() => setCopiedCalldata(false), 1600);
      } else {
        setCopiedTxHash(true);
        setTimeout(() => setCopiedTxHash(false), 1600);
      }
    } catch {
      setSimError('Clipboard access blocked in preview frame.');
    }
  };

  const handleRunTransaction = async (dryRunOnly: boolean) => {
    if (!simulation) return;
    if (opportunity.dataSource === 'demo') {
      setSimError('Demo sample opportunities can be simulated but cannot be recorded or executed.');
      return;
    }

    // Strict isolation: Live Mode NEVER silently falls back to paper_dry_run
    if (!dryRunOnly) {
      if (liveBlockersWithSlippage.length > 0 || !preflight?.ready) {
        setReceipt({
          mode: 'onchain',
          txHash: '',
          chainIdNum: simulation.chainIdNum,
          blockNumber: preflight?.blockNumber ?? liveBlockHeight ?? null,
          status: 'failed',
          detail:
            liveBlockersWithSlippage[0] ||
            'Live Mode blocked by pre-flight safety gates. Resolve failing checks before broadcasting.',
          timestamp: Date.now(),
        });
        return;
      }
    }

    setExecBusy(true);
    setReceipt(null);
    const totalFeesAndGasUsd =
      simulation.dexFeeUsd +
      simulation.flashLoanFeeUsd +
      simulation.slippageImpactUsd +
      simulation.gasCostUsd +
      simulation.l1DataFeeUsd +
      simulation.mevBribeUsd;
    const estGasDenominator = (simulation.estimatedGasUnits * simulation.maxFeePerGasGwei) / 1e9;
    const derivedNativePriceUsd =
      estGasDenominator > 0 && simulation.gasCostUsd > 0
        ? simulation.gasCostUsd / estGasDenominator
        : undefined;

    try {
      const res = await executionService.executeTrade('PreTradeSimulator', {
        chainId: simulation.chainId,
        chainIdNum: simulation.chainIdNum,
        targetContract: simulation.targetContract,
        calldataHex: simulation.calldataHex,
        maxFeePerGasGwei: simulation.maxFeePerGasGwei,
        maxPriorityFeeGwei: simulation.maxPriorityFeeGwei,
        estimatedGasUnits: simulation.estimatedGasUnits,
        dryRunOnly,
        mevProtection,
        customPrivateRpcUrl: customPrivateRpcUrl.trim() || undefined,
        simulatedAt: simulation.simulatedAt,
        simulatedBlockNumber: simulation.blockNumber,
        maxQuoteAgeMs: 15_000,
        emergencyPaused,
        maxGasGwei,
        priorityBoost,
        minProfitUsd,
        dailyLossLimitUsd,
        todayLiveLossUsd,
        grossSpreadUsd: simulation.grossSpreadUsd,
        dexFeeUsd: simulation.dexFeeUsd,
        flashLoanFeeUsd: simulation.flashLoanFeeUsd,
        mevBribeUsd: simulation.mevBribeUsd,
        borrowUsd: simulation.borrowUsd,
        slippageBps,
        nativePriceUsd: derivedNativePriceUsd,
        l1DataFeeUsd: simulation.l1DataFeeUsd,
        liquidityBlockHeight: opportunity.liquidityBlockHeight,
      });
      setReceipt(res);

      const isLiveConfirmed = !dryRunOnly && res.status === 'confirmed';
      const resolvedGasPaidUsd =
        typeof res.gasPaidUsd === 'number'
          ? res.gasPaidUsd
          : dryRunOnly
            ? 0
            : Number((simulation.gasCostUsd + simulation.l1DataFeeUsd).toFixed(4));
      const resolvedBlockAge =
        res.blockAgeAtExecution ??
        (typeof liveBlockHeight === 'number' &&
        liveBlockHeight > 0 &&
        typeof opportunity.liquidityBlockHeight === 'number' &&
        opportunity.liquidityBlockHeight > 0
          ? Math.max(0, liveBlockHeight - opportunity.liquidityBlockHeight)
          : null);
      const resolvedNetPnlUsd =
        res.status === 'failed'
          ? -resolvedGasPaidUsd
          : Number(simulation.netProfitUsd.toFixed(4));

      await onRecordExecution?.({
        chainId: simulation.chainId,
        dataSource: opportunity.dataSource,
        pair: opportunity.pair,
        route: `${opportunity.buyDex} -> ${opportunity.sellDex}`,
        flashLoanProvider,
        targetContract: simulation.targetContract,
        calldataHex: simulation.calldataHex,
        borrowUsd: simulation.borrowUsd,
        expectedNetProfitUsd: simulation.netProfitUsd,
        grossProfitUsd: simulation.grossSpreadUsd,
        feesAndGasUsd: totalFeesAndGasUsd,
        gasPaidUsd: resolvedGasPaidUsd,
        estimatedGasUsd: simulation.gasCostUsd + simulation.l1DataFeeUsd,
        expectedSlippageUsd: simulation.slippageImpactUsd,
        netPnlUsd: resolvedNetPnlUsd,
        isDryRun: dryRunOnly,
        estimatedGasUnits: simulation.estimatedGasUnits,
        maxFeePerGasGwei: simulation.maxFeePerGasGwei,
        maxPriorityFeeGwei: simulation.maxPriorityFeeGwei,
        status: res.status === 'failed' ? 'failed' : isLiveConfirmed ? 'confirmed' : 'dry_run',
        mode: dryRunOnly ? 'paper_dry_run' : 'onchain',
        txHash: res.txHash || undefined,
        blockNumber: res.blockNumber,
        liquidityBlockHeight: opportunity.liquidityBlockHeight ?? null,
        blockAgeAtExecution: resolvedBlockAge,
        mevProtection,
        explorerUrl: res.explorerUrl,
        detail: res.detail,
        walletAddress: wallet.address,
      });
      onExecuted?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Transaction rejected or failed.';
      setReceipt({
        mode: dryRunOnly ? 'paper_dry_run' : 'onchain',
        txHash: '',
        chainIdNum: simulation.chainIdNum,
        blockNumber: null,
        status: 'failed',
        detail: msg,
        timestamp: Date.now(),
      });
      await onRecordExecution?.({
        chainId: simulation.chainId,
        pair: opportunity.pair,
        route: `${opportunity.buyDex} -> ${opportunity.sellDex}`,
        flashLoanProvider,
        targetContract: simulation.targetContract,
        calldataHex: simulation.calldataHex,
        borrowUsd: simulation.borrowUsd,
        expectedNetProfitUsd: simulation.netProfitUsd,
        grossProfitUsd: simulation.grossSpreadUsd,
        feesAndGasUsd: totalFeesAndGasUsd,
        gasPaidUsd: 0,
        estimatedGasUsd: simulation.gasCostUsd + simulation.l1DataFeeUsd,
        expectedSlippageUsd: simulation.slippageImpactUsd,
        netPnlUsd: 0,
        isDryRun: dryRunOnly,
        estimatedGasUnits: simulation.estimatedGasUnits,
        maxFeePerGasGwei: simulation.maxFeePerGasGwei,
        maxPriorityFeeGwei: simulation.maxPriorityFeeGwei,
        status: 'failed',
        mode: dryRunOnly ? 'paper_dry_run' : 'onchain',
        liquidityBlockHeight: opportunity.liquidityBlockHeight ?? null,
        blockAgeAtExecution:
          typeof liveBlockHeight === 'number' &&
          liveBlockHeight > 0 &&
          typeof opportunity.liquidityBlockHeight === 'number'
            ? Math.max(0, liveBlockHeight - opportunity.liquidityBlockHeight)
            : null,
        mevProtection,
        detail: msg,
        walletAddress: wallet.address,
      });
    } finally {
      setExecBusy(false);
    }
  };

  useEffect(() => {
    if (
      !autoArmSniper ||
      armedTriggeredRef.current ||
      simLoading ||
      preflightLoading ||
      execBusy ||
      !readiness.effectiveLiveMode ||
      opportunity.dataSource === 'demo' ||
      emergencyPaused ||
      !isAuthenticated ||
      !simulation ||
      !simulation.executable ||
      !preflight?.ready ||
      !wallet.connected ||
      wallet.connectionMethod === 'watch'
    ) {
      return;
    }
    const ageMs = Date.now() - simulation.simulatedAt;
    if (ageMs <= 6000 && simulation.netProfitUsd >= minArmedProfitUsd) {
      armedTriggeredRef.current = true;
      setAutoArmSniper(false);
      void handleRunTransaction(false);
    }
  });

  const handleQueueContract = async () => {
    if (!simulation || !onRecordExecution) return;
    if (opportunity.dataSource === 'demo') {
      setSimError('Demo sample opportunities cannot be queued as executions.');
      return;
    }
    setExecBusy(true);
    try {
      await onRecordExecution({
        chainId: simulation.chainId,
        dataSource: opportunity.dataSource,
        pair: opportunity.pair,
        route: `${opportunity.buyDex} -> ${opportunity.sellDex}`,
        flashLoanProvider,
        targetContract: simulation.targetContract,
        calldataHex: simulation.calldataHex,
        borrowUsd: simulation.borrowUsd,
        expectedNetProfitUsd: simulation.netProfitUsd,
        grossProfitUsd: simulation.grossSpreadUsd,
        feesAndGasUsd:
          simulation.dexFeeUsd +
          simulation.flashLoanFeeUsd +
          simulation.slippageImpactUsd +
          simulation.gasCostUsd +
          simulation.l1DataFeeUsd +
          simulation.mevBribeUsd,
        isDryRun: false,
        estimatedGasUnits: simulation.estimatedGasUnits,
        maxFeePerGasGwei: simulation.maxFeePerGasGwei,
        maxPriorityFeeGwei: simulation.maxPriorityFeeGwei,
        status: 'waiting',
        mode: 'queued',
        detail: `Queued from Execution Panel (${simulation.executable ? 'Cleared' : 'Pending review'}).`,
        walletAddress: wallet.address,
      });
      setQueuedFeedback(true);
      setTimeout(() => setQueuedFeedback(false), 2200);
    } finally {
      setExecBusy(false);
    }
  };

  // Live values falling back to opportunity before first /api/simulate completes
  const expectedGrossUsd =
    simulation?.grossSpreadUsd ?? (opportunity.optimalBorrowUsd * opportunity.grossSpreadBps) / 10_000;
  const estGasCostUsd = simulation?.gasCostUsd ?? opportunity.estGasUsd;
  const providerLabel = getProviderLabel(flashLoanProvider);

  // Live Status Stage Calculation: Waiting -> Simulating -> Executing -> Done / Failed
  const trackerState = useMemo(
    () => ({
      activeStep: readiness.trackerActiveStep,
      failed: readiness.trackerStage === 'failed',
      done: readiness.trackerStage === 'done',
      simPassed: Boolean(simulation) && !readiness.simPendingBlocking,
    }),
    [readiness.trackerActiveStep, readiness.trackerStage, simulation, readiness.simPendingBlocking]
  );

  const validTxHash =
    receipt?.txHash &&
    receipt.txHash !== '0x0000000000000000000000000000000000000000000000000000000000000000'
      ? receipt.txHash
      : null;

  // Fetch live Flashbots Protect / MEV Blocker RPC health when Ethereum drawer is active
  useEffect(() => {
    if (opportunity.chainId !== 'ethereum') {
      setFlashbotsEndpoints([]);
      return;
    }
    let active = true;
    fetch('/api/flashbots/status')
      .then((r) => readApiJson<FlashbotsStatusReport>(r, '/api/flashbots/status'))
      .then((data: FlashbotsStatusReport | null) => {
        if (active && data && Array.isArray(data.endpoints)) {
          setFlashbotsEndpoints(data.endpoints);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [opportunity.chainId, mevProtection]);

  // Poll Flashbots Protect transaction status API after a live Flashbots submission
  useEffect(() => {
    if (!receipt || receipt.mode !== 'onchain' || !receipt.flashbotsStatusUrl || !validTxHash) {
      setFlashbotsTxStatus(null);
      return;
    }
    let active = true;
    let attempts = 0;

    const pollStatus = async () => {
      attempts++;
      try {
        const res = await fetch(
          `/api/flashbots/tx/${encodeURIComponent(validTxHash)}?chainIdNum=${receipt.chainIdNum}`
        );
        const data = await readApiJson<FlashbotsTxStatus>(
          res,
          '/api/flashbots/tx/:txHash'
        );
        if (!active) return;
        setFlashbotsTxStatus(data);
        if (
          data.status === 'INCLUDED' ||
          data.status === 'FAILED' ||
          data.status === 'CANCELLED'
        ) {
          clearInterval(timer);
        }
      } catch {
        // Ignore transient status fetch error
      }
      if (attempts >= 12) {
        clearInterval(timer);
      }
    };

    const timer = window.setInterval(() => {
      void pollStatus();
    }, 4000);
    void pollStatus();

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [receipt, validTxHash]);

  const activeFlashbotsStatus = useMemo(() => {
    if (flashbotsEndpoints.length === 0) return null;
    if (mevProtection === 'mev_blocker') {
      return flashbotsEndpoints.find((ep) => ep.id === 'mev_blocker') ?? null;
    }
    if (mevProtection === 'flashbots') {
      return flashbotsEndpoints.find((ep) => ep.id === 'flashbots') ?? null;
    }
    if (mevProtection === 'flashbots_fast') {
      return flashbotsEndpoints.find((ep) => ep.id === 'flashbots_fast') ?? null;
    }
    return null;
  }, [flashbotsEndpoints, mevProtection]);

  const handleAddFlashbotsWalletRpc = async () => {
    if (mevProtection === 'public_mempool' && !customPrivateRpcUrl.trim()) return;
    setAddingFlashbotsRpc(true);
    setFlashbotsRpcNote(null);
    try {
      const { addFlashbotsNetworkToWallet } = await import('../utils/wallet.ts');
      const targetChain = simulation?.chainIdNum ?? (wallet.chainIdNum === 11155111 ? 11155111 : 1);
      const res = await addFlashbotsNetworkToWallet(
        mevProtection === 'public_mempool' ? 'flashbots_fast' : mevProtection,
        targetChain,
        customPrivateRpcUrl.trim() || undefined
      );
      setFlashbotsRpcNote(res.note);
    } catch (err) {
      setFlashbotsRpcNote(err instanceof Error ? err.message : 'Unable to add Flashbots RPC.');
    } finally {
      setAddingFlashbotsRpc(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-sm flex items-end md:items-stretch md:justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Execute ${opportunity.pair} Arbitrage`}
      onClick={onClose}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="w-full h-[72vh] md:h-full md:w-[400px] lg:w-[420px] bg-white dark:bg-[#0D121D] border-t md:border-t-0 md:border-l border-slate-200 dark:border-slate-800 rounded-t-2xl md:rounded-none shadow-2xl flex flex-col overflow-hidden animate-sheet-up md:animate-none md:animate-drawer-right"
      >
        {/* Mobile bottom-sheet drag handle */}
        <div className="md:hidden pt-2.5 pb-1 flex justify-center shrink-0">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* 1. HEADER: Token pair with icons + Profit badge (green if > $1) + Close X */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <PairIcons
              baseSymbol={opportunity.baseSymbol}
              quoteSymbol={opportunity.quoteSymbol}
              size="lg"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 truncate">
                  {opportunity.pair}
                </h2>
                {opportunity.dataSource === 'demo' && <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-600 dark:text-amber-300">DEMO SAMPLE</span>}
                <span
                  className={`px-2 py-0.5 text-xs font-mono font-semibold tabular-nums rounded-md border ${
                    netProfitUsd > 1
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      : netProfitUsd >= 0
                        ? 'border-amber-400/40 bg-amber-500/10 text-amber-600 dark:text-amber-300'
                        : 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400'
                  }`}
                >
                  {netProfitUsd >= 0 ? '+' : '-'}${Math.abs(netProfitUsd).toFixed(2)}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                <ChainIcon chainId={opportunity.chainId} size="xs" />
                <span>{opportunity.chainName}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {opportunity.grossSpreadBps.toFixed(1)} bps
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close execution panel"
            className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* 2. ROUTE STEPS: Step 1 Borrow -> Step 2 Swap A -> Step 3 Swap B -> Step 4 Repay */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#111724] p-3.5 space-y-2.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Atomic Flash-Loan Route
            </div>
            <div className="space-y-2">
              {/* Step 1 */}
              <div className="flex items-center gap-2.5 text-xs">
                <span className="w-5 h-5 rounded-full bg-red-500/15 border border-red-500/40 text-red-600 dark:text-red-400 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                  1
                </span>
                <span className="text-slate-600 dark:text-slate-300 font-medium">
                  Borrow {opportunity.baseSymbol} from{' '}
                  <strong className="text-slate-900 dark:text-slate-100">{providerLabel}</strong>
                </span>
              </div>

              <div className="pl-2 text-slate-400">
                <ArrowRight className="w-3 h-3 rotate-90" />
              </div>

              {/* Step 2 */}
              <div className="flex items-center gap-2.5 text-xs">
                <span className="w-5 h-5 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-600 dark:text-amber-300 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                  2
                </span>
                <DexIcon dexName={opportunity.buyDex} size="xs" />
                <span className="text-slate-600 dark:text-slate-300 font-medium truncate">
                  Swap on <strong className="text-slate-900 dark:text-slate-100">{opportunity.buyDex}</strong>
                </span>
              </div>

              <div className="pl-2 text-slate-400">
                <ArrowRight className="w-3 h-3 rotate-90" />
              </div>

              {/* Step 3 */}
              <div className="flex items-center gap-2.5 text-xs">
                <span className="w-5 h-5 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-600 dark:text-amber-300 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                  3
                </span>
                <DexIcon dexName={opportunity.sellDex} size="xs" />
                <span className="text-slate-600 dark:text-slate-300 font-medium truncate">
                  Swap on <strong className="text-slate-900 dark:text-slate-100">{opportunity.sellDex}</strong>
                </span>
              </div>

              <div className="pl-2 text-slate-400">
                <ArrowRight className="w-3 h-3 rotate-90" />
              </div>

              {/* Step 4 */}
              <div className="flex items-center gap-2.5 text-xs">
                <span className="w-5 h-5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                  4
                </span>
                <span className="text-slate-600 dark:text-slate-300 font-medium">
                  Repay <strong className="text-slate-900 dark:text-slate-100">{providerLabel}</strong>{' '}
                  + keep spread
                </span>
              </div>
            </div>
          </section>

          {/* 3. DETAILS BOX: Borrow Amount, Expected Profit, Estimated Gas Cost, Slippage, Net Profit After Gas */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#111724] p-4 space-y-3">
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Borrow Amount</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                  ${borrowUsd.toLocaleString()}
                  {simulation ? ` (${simulation.borrowAmountTokens.toFixed(3)} ${opportunity.baseSymbol})` : ''}
                </span>
              </div>
              <input
                aria-label="Borrow Amount USD"
                type="range"
                min={1000}
                max={250000}
                step={1000}
                value={borrowUsd}
                onChange={(e) => setBorrowUsd(Number(e.target.value))}
                className="w-full accent-amber-400 cursor-pointer h-1.5"
              />

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-slate-500 dark:text-slate-400">Expected Profit</span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  +${expectedGrossUsd.toFixed(2)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Estimated Gas Cost</span>
                <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400">
                  -${estGasCostUsd.toFixed(2)}
                </span>
              </div>

              <div className="pt-1.5 border-t border-slate-200/80 dark:border-slate-800/80 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-300 font-medium">
                    Max Slippage Tolerance
                  </span>
                  <div className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11px]">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {bpsToPercentString(slippageBps)}%
                    </span>
                    <span className="text-slate-400">({slippageBps} bps)</span>
                    <span
                      className={`px-1.5 py-0.5 text-[10px] rounded border ${
                        slippageRisk.frontRunRisk === 'critical' ||
                        slippageRisk.volatilityRevertRisk === 'high'
                          ? 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400'
                          : slippageRisk.warnings.length > 0
                            ? 'border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {slippageRisk.badgeLabel}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  {SLIPPAGE_PRESETS.map((preset) => {
                    const active = !customSlippageOpen && slippageBps === preset.bps;
                    return (
                      <button
                        key={preset.bps}
                        type="button"
                        title={preset.description}
                        onClick={() => applySlippageBps(preset.bps, false)}
                        className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border cursor-pointer transition-colors ${
                          active
                            ? 'vektor-tricolor-btn border-amber-400'
                            : 'bg-white dark:bg-[#0B0F17] border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-400/60'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setCustomSlippageOpen((v) => !v)}
                    className={`px-2 py-1 text-[11px] font-medium rounded border cursor-pointer transition-colors ${
                      customSlippageOpen || !SLIPPAGE_PRESETS.some((p) => p.bps === slippageBps)
                        ? 'border-amber-400/60 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'bg-white dark:bg-[#0B0F17] border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Custom
                  </button>
                </div>

                {(customSlippageOpen || !SLIPPAGE_PRESETS.some((p) => p.bps === slippageBps)) && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] px-2.5 py-1.5">
                    <label
                      htmlFor="sim-slippage-pct-custom"
                      className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap"
                    >
                      Custom (%)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="sim-slippage-pct-custom"
                        aria-label="Custom Max Slippage Percent"
                        type="number"
                        min={0.01}
                        max={5}
                        step={0.05}
                        value={slippagePctDraft}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setSlippagePctDraft(raw);
                          const num = Number(raw);
                          if (raw.trim() !== '' && Number.isFinite(num) && num >= 0.01) {
                            const nextBps = percentToBps(num, slippageBps);
                            setSlippageBps(nextBps);
                            if (nextBps <= CONFIRMATION_REQUIRED_SLIPPAGE_BPS) {
                              setHighSlippageConfirmed(false);
                            }
                            onChangeSlippageBpsDefault?.(nextBps);
                          }
                        }}
                        onBlur={() => applySlippageBps(percentToBps(slippagePctDraft, slippageBps), true)}
                        className="w-20 px-2 py-0.5 text-right text-[11px] font-mono tabular-nums rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#111724] text-slate-900 dark:text-slate-100"
                      />
                      <span className="text-[10px] font-mono text-slate-400 whitespace-nowrap">
                        % · {MIN_SLIPPAGE_BPS}–{MAX_SLIPPAGE_BPS} bps
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span>Max Slippage Buffer · Worst-Case Net</span>
                  <span className="font-mono tabular-nums">
                    <span className="text-amber-600 dark:text-amber-400">
                      -${slippageRisk.slippageBufferUsd.toFixed(2)}
                    </span>
                    {' · '}
                    <span
                      className={
                        (slippageRisk.worstCaseNetProfitUsd ?? netProfitUsd) >= 0
                          ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                          : 'text-red-500 font-semibold'
                      }
                    >
                      {(slippageRisk.worstCaseNetProfitUsd ?? netProfitUsd) >= 0 ? '+' : '-'}$
                      {Math.abs(slippageRisk.worstCaseNetProfitUsd ?? netProfitUsd).toFixed(2)}
                    </span>
                  </span>
                </div>

                {simulation?.quoteData && (
                  <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2">
                    <span>Protected Min Out</span>
                    <span className="truncate">
                      Leg 1 {Number(simulation.quoteData.minQuoteOut).toFixed(4)} {opportunity.quoteSymbol}
                      {' · '}
                      Leg 2 {Number(simulation.quoteData.minBaseBack).toFixed(4)} {opportunity.baseSymbol}
                    </span>
                  </div>
                )}

                {slippageRisk.warnings.length > 0 && (
                  <div
                    role="alert"
                    className={`rounded-lg border px-2.5 py-2 text-[11px] space-y-1.5 ${
                      slippageRisk.warnings.some((w) => w.severity === 'critical')
                        ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                        : 'border-amber-400/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    <div className="flex items-start gap-1.5 leading-snug">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{slippageRisk.warnings[0].message}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {mevProtection === 'public_mempool' &&
                        (opportunity.chainIdNum === 1 || opportunity.chainIdNum === 11155111) &&
                        slippageRisk.frontRunRisk !== 'low' && (
                        <button
                          type="button"
                          onClick={() => setMevProtection('flashbots_fast')}
                          className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold text-[10px] cursor-pointer"
                        >
                          Switch to Private MEV RPC
                        </button>
                      )}
                      {slippageBps !== slippageRisk.recommendedBps && (
                        <button
                          type="button"
                          onClick={() => applySlippageBps(slippageRisk.recommendedBps, false)}
                          className="px-2 py-0.5 rounded border border-amber-400/40 bg-amber-500/15 text-amber-800 dark:text-amber-200 font-semibold text-[10px] cursor-pointer"
                        >
                          Apply Safe {bpsToPercentString(slippageRisk.recommendedBps)}% ({slippageRisk.recommendedBps} bps)
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {readiness.effectiveLiveMode && slippageRisk.requiresExplicitConfirm && (
                  <label className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-700 dark:text-red-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={highSlippageConfirmed}
                      onChange={(e) => setHighSlippageConfirmed(e.target.checked)}
                      className="mt-0.5 accent-red-500 cursor-pointer"
                    />
                    <span>
                      Confirm elevated slippage tolerance ({bpsToPercentString(slippageBps)}%) for live on-chain routing.
                    </span>
                  </label>
                )}
              </div>

              {isL2PriorityBoostChain(opportunity.chainIdNum) && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    L2 Priority Boost
                    {simulation?.priorityBoostCapReason && simulation.priorityBoostCapReason !== 'none' ? (
                      <span className="ml-1 text-[10px] text-amber-500 font-mono">
                        ({simulation.priorityBoostCapReason === 'min_profit_floor' ? 'profit-capped' : 'gas-capped'})
                      </span>
                    ) : null}
                  </span>
                  <div className="inline-flex items-center gap-1">
                    {PRIORITY_BOOST_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setPriorityBoost(opt.value);
                          onChangePriorityBoost?.(opt.value);
                        }}
                        title={opt.label}
                        className={`px-1.5 py-0.5 text-[11px] font-mono rounded border cursor-pointer transition-colors ${
                          priorityBoost === opt.value
                            ? 'bg-emerald-600 text-white border-emerald-500'
                            : 'bg-white dark:bg-[#0B0F17] border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {opt.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Min Profit Floor ($)</span>
                <input
                  aria-label="Min Profit Floor USD"
                  type="number"
                  min={0}
                  step={0.5}
                  value={minProfitUsd}
                  onChange={(e) => setMinProfitUsd(Math.max(0, Number(e.target.value) || 0))}
                  className="w-20 px-2 py-0.5 text-right text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-baseline justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Net Profit After Gas
              </span>
              <span
                className={`text-2xl font-bold font-mono tabular-nums tracking-tight ${
                  netProfitUsd > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {netProfitUsd >= 0 ? '+' : '-'}${Math.abs(netProfitUsd).toFixed(2)}
              </span>
            </div>
          </section>

          {/* 4. LIVE STATUS: Progress Tracker (Waiting -> Simulating -> Executing -> Done / Failed) */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#111724] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Live Status
              </span>
              {readiness.trackerStage === 'executing' || readiness.trackerStage === 'simulating' ? (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>{execBusy ? 'Executing...' : 'Simulating...'}</span>
                </span>
              ) : readiness.simRefreshingBackground ? (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Ready · Refreshing quote</span>
                </span>
              ) : readiness.trackerStage === 'ready' || simulation ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>Ready to Execute</span>
                </span>
              ) : null}
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {(
                [
                  { idx: 0, label: 'Waiting' },
                  { idx: 1, label: 'Simulating' },
                  { idx: 2, label: 'Executing' },
                  { idx: 3, label: trackerState.failed ? 'Failed' : 'Done' },
                ] as const
              ).map((step) => {
                const isDone =
                  (step.idx < trackerState.activeStep && !trackerState.failed) ||
                  (step.idx === 3 && trackerState.done) ||
                  (step.idx === 1 &&
                    (readiness.trackerStage === 'ready' || trackerState.simPassed) &&
                    !execBusy &&
                    !receipt);
                const isSpinning =
                  (step.idx === 1 &&
                    readiness.trackerStage === 'simulating' &&
                    (readiness.simPendingBlocking || (!simulation && simLoading))) ||
                  (step.idx === 2 && execBusy);
                const isFailedStep = step.idx === 3 && trackerState.failed;

                return (
                  <div
                    key={step.label}
                    className={`rounded-lg border px-2 py-2 text-center transition-colors ${
                      isFailedStep
                        ? 'border-red-500/50 bg-red-500/15 text-red-600 dark:text-red-400'
                        : isDone
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : isSpinning
                            ? 'border-amber-400/50 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <div className="flex justify-center mb-1">
                      {isFailedStep ? (
                        <XCircle className="w-3.5 h-3.5" />
                      ) : isSpinning ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : isDone ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 opacity-60" />
                      )}
                    </div>
                    <div className="text-[10px] font-semibold truncate">{step.label}</div>
                  </div>
                );
              })}
            </div>

            {simError && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
                <span>{simError}</span>
                {simAuthRequired && onRequestAuth && (
                  <button
                    type="button"
                    onClick={onRequestAuth}
                    className="px-2.5 py-1 rounded vektor-tricolor-btn text-[11px] shrink-0 cursor-pointer"
                  >
                    Sign In
                  </button>
                )}
              </div>
            )}

            {/* Live Pre-Flight Safety Gate Banner & Checklist */}
            {readiness.effectiveLiveMode && (
              <div
                className={`rounded-lg border p-3 space-y-2 text-[11px] ${
                  liveBlockers.length > 0
                    ? 'border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300'
                    : preflight?.ready
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    {liveBlockersWithSlippage.length > 0 ? (
                      <AlertOctagon className="w-3.5 h-3.5 text-red-500 shrink-0" />
                    ) : preflightLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    )}
                    <span>
                      {liveBlockersWithSlippage.length > 0
                        ? 'Live Mode Blocked — Safety Gate Failed'
                        : preflightLoading
                          ? 'Running Live On-Chain Pre-Flight Checks...'
                          : preflight?.ready
                            ? 'Live Mode Pre-Flight Cleared (Ready to Sign)'
                            : 'Awaiting Live Pre-Flight Verification'}
                    </span>
                  </span>
                  {preflight && (
                    <span className="font-mono text-[10px]">
                      {!preflight.syncing ? 'RPC Synced' : 'RPC Syncing'} · #{preflight.blockNumber.toLocaleString()}
                    </span>
                  )}
                </div>

                {liveBlockersWithSlippage.length > 0 && (
                  <ul className="space-y-1 text-[11px] list-disc list-inside">
                    {liveBlockersWithSlippage.slice(0, 4).map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                )}

                {liveBlockers.some((r) => /executor|bytecode/i.test(r)) && onOpenExecutorSetup && (
                  <button
                    type="button"
                    onClick={onOpenExecutorSetup}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold underline cursor-pointer"
                  >
                    <span>Configure / Deploy Live Executor on {opportunity.chainName}</span>
                  </button>
                )}

                {preflight && preflight.checks.length > 0 && (
                  <div className="grid grid-cols-1 gap-1 pt-1.5 border-t border-current/15">
                    {preflight.checks.map((chk) => (
                      <div key={chk.id} className="flex items-start justify-between gap-2 text-[10px]">
                        <span className="inline-flex items-center gap-1 font-medium">
                          {chk.passed ? (
                            <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                          ) : (
                            <XCircle className="w-3 h-3 text-red-500 shrink-0" />
                          )}
                          <span>{chk.label}</span>
                        </span>
                        <span className="font-mono text-right truncate max-w-[200px]" title={chk.detail}>
                          {chk.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* MEV & Revert Shield + Auto-Arm Sniper */}
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80 space-y-2 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                  <span>MEV &amp; Revert Shield</span>
                </span>
                <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                  {simulation
                    ? `Block #${simulation.blockNumber.toLocaleString()} · ${Math.max(0, Math.round((nowMs - simulation.simulatedAt) / 1000))}s old`
                    : 'Waiting for block...'}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoRevalidate}
                    onChange={(e) => setAutoRevalidate(e.target.checked)}
                    className="rounded border-slate-300 dark:border-slate-700 accent-amber-400"
                  />
                  <span>Auto-revalidate fresh block (8s)</span>
                </label>

                <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoArmSniper}
                    disabled={
                      !readiness.effectiveLiveMode ||
                      emergencyPaused ||
                      !wallet.connected ||
                      wallet.connectionMethod === 'watch'
                    }
                    onChange={(e) => {
                      armedTriggeredRef.current = false;
                      setAutoArmSniper(e.target.checked);
                    }}
                    className="rounded border-slate-300 dark:border-slate-700 accent-emerald-500"
                  />
                  <span className={autoArmSniper ? 'font-semibold text-emerald-600 dark:text-emerald-400' : ''}>
                    Auto-Prompt Wallet
                  </span>
                </label>
              </div>

              {autoArmSniper && (
                <div className="flex items-center justify-between gap-2 rounded-md bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                  <span>
                    Armed: triggers wallet sign immediately when pre-flight &amp; <span className="font-mono">eth_call</span> pass &ge;
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <span>$</span>
                    <input
                      type="number"
                      min={0.1}
                      step={0.5}
                      value={minArmedProfitUsd}
                      onChange={(e) => setMinArmedProfitUsd(Math.max(0.1, Number(e.target.value) || 0.1))}
                      className="w-14 px-1.5 py-0.5 font-mono rounded bg-white dark:bg-[#0B0F17] border border-emerald-500/40 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              )}

              <div className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                {[10, 8453, 42161].includes(opportunity.chainIdNum)
                  ? 'Sequencer-direct ordering relies on priority gas and latency; it is not private builder orderflow.'
                  : opportunity.chainIdNum === 1 || opportunity.chainIdNum === 11155111
                    ? mevProtection === 'public_mempool' && !customPrivateRpcUrl.trim()
                      ? 'Warning: Public mempool broadcasts raw calldata to searchers. Enable Flashbots Protect or set a custom private HTTPS RPC.'
                      : 'Private orderflow via the selected Flashbots or custom private RPC route.'
                    : customPrivateRpcUrl.trim()
                      ? 'Submitting through the configured custom private RPC.'
                      : 'No private relay is configured for this chain; live public-mempool execution is blocked.'}
              </div>

              {(opportunity.chainId === 'ethereum' || executionMode === 'live') && (
                <div className="rounded-lg bg-white dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 px-2.5 py-2 space-y-2">
                  {opportunity.chainId === 'ethereum' && (
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <label className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={mevProtection !== 'public_mempool'}
                          onChange={(e) =>
                            setMevProtection(e.target.checked ? 'flashbots_fast' : 'public_mempool')
                          }
                          className="rounded border-slate-300 dark:border-slate-700 accent-emerald-500"
                        />
                        <span>Private RPC / Flashbots Protect (Chain 1)</span>
                      </label>
                      <button
                        type="button"
                        disabled={addingFlashbotsRpc || !wallet.hasInjectedProvider}
                        onClick={() => void handleAddFlashbotsWalletRpc()}
                        className="text-amber-600 dark:text-amber-400 font-medium hover:underline disabled:opacity-50 shrink-0 cursor-pointer"
                      >
                        {addingFlashbotsRpc ? 'Adding...' : 'Add RPC to Wallet'}
                      </button>
                    </div>
                  )}

                  {onChangeCustomPrivateRpcUrl && (
                    <div className="space-y-1">
                      <label
                        htmlFor="sim-custom-private-rpc"
                        className="block text-[10px] font-medium text-slate-500 dark:text-slate-400"
                      >
                        Custom Private RPC URL ({opportunity.chainName}, optional HTTPS)
                      </label>
                      <input
                        id="sim-custom-private-rpc"
                        type="url"
                        value={customPrivateRpcUrl}
                        onChange={(e) => onChangeCustomPrivateRpcUrl(e.target.value)}
                        placeholder={
                          opportunity.chainId === 'ethereum'
                            ? 'https://rpc.flashbots.net/fast'
                            : 'https://your-private-rpc.example'
                        }
                        className="w-full px-2 py-1 text-[10px] font-mono rounded bg-slate-50 dark:bg-[#111724] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  )}

                  {opportunity.chainId === 'ethereum' && mevProtection !== 'public_mempool' && (
                    <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      {customPrivateRpcUrl.trim()
                        ? `Custom RPC: ${customPrivateRpcUrl.trim()}`
                        : activeFlashbotsStatus
                          ? `${activeFlashbotsStatus.rpcUrl.replace('https://', '')} · ${
                              activeFlashbotsStatus.healthy
                                ? `${activeFlashbotsStatus.latencyMs ?? 0}ms`
                                : 'unreachable'
                            }`
                          : mevProtection === 'mev_blocker'
                            ? 'rpc.mevblocker.io/noreverts'
                            : mevProtection === 'flashbots'
                              ? 'rpc.flashbots.net'
                              : 'rpc.flashbots.net/fast'}
                    </div>
                  )}

                  {flashbotsRpcNote && (
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {flashbotsRpcNote}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* 6. AFTER EXECUTE: Transaction Hash with copy button, Explorer link, and success/error message */}
          {receipt && (
            <section
              className={`rounded-xl border p-3.5 text-xs space-y-2 ${
                receipt.status === 'failed'
                  ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  : receipt.mode === 'onchain'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-amber-400/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span className="inline-flex items-center gap-1.5">
                  {receipt.status === 'failed' ? (
                    <XCircle className="w-4 h-4 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  )}
                  <span>
                    {receipt.status === 'failed'
                      ? receipt.mode === 'onchain'
                        ? 'Live Broadcast Blocked / Failed'
                        : 'Simulation Dry-Run Failed'
                      : receipt.mode === 'paper_dry_run'
                        ? 'Simulation Dry-Run Passed'
                        : 'Trade Confirmed On-Chain'}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${
                      receipt.mode === 'onchain'
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                        : 'border-amber-400/40 bg-amber-500/15 text-amber-400'
                    }`}
                  >
                    {receipt.mode === 'onchain' ? 'LIVE ON-CHAIN' : 'SIM DRY-RUN'}
                  </span>
                </span>
                <div className="flex items-center gap-2.5 shrink-0">
                  {receipt.flashbotsStatusUrl && (
                    <a
                      href={receipt.flashbotsStatusUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 underline font-medium"
                    >
                      <span>
                        Flashbots{flashbotsTxStatus ? ` · ${flashbotsTxStatus.status}` : ''}
                      </span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {receipt.explorerUrl && (
                    <a
                      href={receipt.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 underline font-medium"
                    >
                      <span>Explorer</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>

              <p className="leading-relaxed opacity-90">{receipt.detail}</p>

              {validTxHash && (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-white/60 dark:bg-[#0B0F17]/80 border border-slate-200/70 dark:border-slate-700/70 px-2.5 py-1.5">
                  <span className="font-mono text-[11px] truncate">
                    {validTxHash}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyText(validTxHash, 'txhash')}
                    aria-label="Copy transaction hash"
                    className="inline-flex items-center gap-1 text-[11px] font-medium shrink-0 cursor-pointer hover:underline"
                  >
                    {copiedTxHash ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedTxHash ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Collapsible Advanced Controls, Quotes & Encoded Calldata */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvancedDetails((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
            >
              <span>Protocol, Quote Verification &amp; Calldata</span>
              {showAdvancedDetails ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>

            {showAdvancedDetails && (
              <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="sim-provider"
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      Flash-Loan Source
                    </label>
                    <select
                      id="sim-provider"
                      value={flashLoanProvider}
                      onChange={(e) =>
                        setFlashLoanProvider(e.target.value as FlashLoanProviderKey)
                      }
                      className="w-full px-2 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    >
                      <option value="balancer_v2">Balancer V2 (0.00%)</option>
                      <option value="aave_v3">Aave V3 (0.05%)</option>
                      <option value="uniswap_v3">Uniswap V3 Flash (0.05%)</option>
                      <option value="spark_dai">Spark DAI (0.00%)</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="sim-mev"
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      MEV Routing
                    </label>
                    <select
                      id="sim-mev"
                      value={mevProtection}
                      onChange={(e) =>
                        setMevProtection(e.target.value as MevProtectionMode)
                      }
                      className="w-full px-2 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    >
                      {(opportunity.chainIdNum === 1 ||
                        opportunity.chainIdNum === 11155111) && (
                        <>
                          <option value="flashbots_fast">Flashbots Protect Fast</option>
                          <option value="flashbots">Flashbots Protect Standard</option>
                        </>
                      )}
                      {opportunity.chainIdNum === 1 && (
                        <option value="mev_blocker">MEV Blocker No-Reverts</option>
                      )}
                      <option value="public_mempool">
                        {[10, 8453, 42161].includes(opportunity.chainIdNum)
                          ? 'Sequencer Direct'
                          : customPrivateRpcUrl.trim()
                            ? 'Custom Private RPC'
                            : 'Public RPC (Unprotected)'}
                      </option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="sim-gas-mult"
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      Gas Multiplier
                    </label>
                    <select
                      id="sim-gas-mult"
                      value={gasMultiplier}
                      onChange={(e) => setGasMultiplier(Number(e.target.value))}
                      className="w-full px-2 py-1.5 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    >
                      <option value={1.0}>1.00x (Standard)</option>
                      <option value={1.15}>1.15x (Fast)</option>
                      <option value={1.35}>1.35x (Priority)</option>
                      <option value={1.75}>1.75x (Aggressive)</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="sim-slippage-bps"
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      Max Slippage (bps)
                    </label>
                    <input
                      id="sim-slippage-bps"
                      type="number"
                      min={MIN_SLIPPAGE_BPS}
                      max={MAX_SLIPPAGE_BPS}
                      value={slippageBps}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw.trim() === '') return;
                        applySlippageBps(Number(raw), true);
                      }}
                      className="w-full px-2 py-1.5 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                {simulation && (
                  <>
                    <div className="space-y-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-2.5 text-[11px] font-mono">
                      <div className="flex items-center justify-between font-sans font-semibold text-slate-700 dark:text-slate-200">
                        <span>
                          {simulation.quoteData.quoteSource === 'onchain_quoter'
                            ? 'Live On-Chain Quoter'
                            : simulation.quoteData.quoteSource === 'manual_calldata'
                              ? 'Manual Calldata'
                              : 'Spot Derived'}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 ${
                            simulation.executable ? 'text-emerald-500' : 'text-amber-500'
                          }`}
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>{simulation.executable ? 'Verified' : 'Sim Review'}</span>
                        </span>
                      </div>
                      <div className="text-slate-500 dark:text-slate-400">
                        Leg 1 ({opportunity.sellDex}):{' '}
                        {Number(simulation.quoteData.expectedQuoteOut).toFixed(4)}{' '}
                        {opportunity.quoteSymbol}
                      </div>
                      <div className="text-slate-500 dark:text-slate-400">
                        Leg 2 ({opportunity.buyDex}):{' '}
                        {Number(simulation.quoteData.expectedBaseBack).toFixed(4)}{' '}
                        {opportunity.baseSymbol}
                      </div>

                      <button
                        type="button"
                        onClick={() => setShowLegCalldata((v) => !v)}
                        className="font-sans text-amber-600 dark:text-amber-400 hover:underline pt-1 cursor-pointer"
                      >
                        {showLegCalldata ? 'Hide manual leg calldata' : 'Override leg calldata'}
                      </button>

                      {showLegCalldata && (
                        <div className="pt-2 space-y-1.5 font-sans">
                          <input
                            type="text"
                            value={manualBuyCalldata}
                            onChange={(e) => setManualBuyCalldata(e.target.value)}
                            placeholder={`buyCalldata: ${simulation.buyCalldata.slice(0, 26)}...`}
                            className="w-full px-2 py-1 text-[11px] font-mono rounded bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-700"
                          />
                          <input
                            type="text"
                            value={manualSellCalldata}
                            onChange={(e) => setManualSellCalldata(e.target.value)}
                            placeholder={`sellCalldata: ${simulation.sellCalldata.slice(0, 26)}...`}
                            className="w-full px-2 py-1 text-[11px] font-mono rounded bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-700"
                          />
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      {simulation.checks.map((chk) => (
                        <div key={chk.label} className="flex items-start gap-2 text-[11px]">
                          {chk.status === 'pass' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                          ) : chk.status === 'warn' ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <span className="font-medium text-slate-800 dark:text-slate-200">
                              {chk.label}:
                            </span>{' '}
                            <span className="text-slate-500 dark:text-slate-400">{chk.detail}</span>
                          </div>
                        </div>
                      ))}
                    </div>

                    {!simulation.validationSummary.verifiedContractAndDeployment &&
                      onOpenExecutorSetup && (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-2.5 py-2 text-[11px]">
                          <span className="font-mono text-slate-500 truncate">
                            {simulation.targetContract}
                          </span>
                          <button
                            type="button"
                            onClick={onOpenExecutorSetup}
                            className="text-amber-600 dark:text-amber-400 font-medium hover:underline shrink-0 cursor-pointer"
                          >
                            Setup Executor
                          </button>
                        </div>
                      )}

                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-slate-500">Encoded Calldata</span>
                      <button
                        type="button"
                        onClick={() => void handleCopyText(simulation.calldataHex, 'calldata')}
                        className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        {copiedCalldata ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedCalldata ? 'Copied' : 'Copy Hex'}</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 5. BUTTONS FOOTER: [Simulate] grey outline, [Execute Trade] blue/purple gradient, [Cancel] text */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-[#0B0F17]/95 space-y-2.5 shrink-0">
          {!wallet.connected && wallet.hasInjectedProvider && (
            <button
              type="button"
              onClick={onConnectWallet}
              className="w-full py-1.5 px-3 text-[11px] font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Connect Wallet for RPC Dry-Run / Signing
            </button>
          )}

          {onChangeExecutionMode && (
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                {executionMode === 'live' && liveExecutionEnabled
                  ? 'Live Wallet Mode · Real Tx'
                  : 'Simulation Mode · Paper Dry-Run'}
              </span>
              <div className="inline-flex items-center p-0.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724]">
                <button
                  type="button"
                  onClick={() => onChangeExecutionMode('simulation')}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                    executionMode === 'simulation' || !liveExecutionEnabled
                      ? 'vektor-tricolor-btn'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <FlaskConical className="w-3 h-3" />
                  <span>Sim</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeExecutionMode('live')}
                  title={
                    serverLiveAllowed
                      ? 'Switch to Live Wallet Mode'
                      : 'Locked by server policy (LIVE_EXECUTION_ENABLED=false)'
                  }
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                    executionMode === 'live' && liveExecutionEnabled
                      ? 'bg-emerald-600 text-white'
                      : serverLiveAllowed
                        ? 'text-slate-500 dark:text-slate-400 hover:text-emerald-500'
                        : 'text-slate-400 dark:text-slate-600 opacity-70'
                  }`}
                >
                  <Zap className="w-3 h-3" />
                  <span>Live</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            {/* [Re-Simulate] refreshes quote & calldata cleanly without locking Execute */}
            <button
              type="button"
              disabled={simLoading || execBusy}
              onClick={() => setSimTrigger((n) => n + 1)}
              className="flex-1 min-h-[44px] px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1.5"
            >
              {simLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
              ) : (
                <FlaskConical className="w-3.5 h-3.5 text-amber-400" />
              )}
              <span>{simLoading ? 'Refreshing...' : 'Re-Simulate'}</span>
            </button>

            {/* Primary action: strictly Live broadcast when effectiveLiveMode=true, or isolated Paper Dry-Run in Simulation Mode */}
            {readiness.effectiveLiveMode ? (
              <button
                type="button"
                disabled={!canBroadcastLive}
                title={
                  liveBlockersWithSlippage.length > 0
                    ? liveBlockersWithSlippage[0]
                    : readiness.disabledReason ?? 'Sign and broadcast real on-chain transaction'
                }
                onClick={() => void handleRunTransaction(false)}
                className={`flex-[1.5] min-h-[44px] px-4 py-2 text-xs rounded-xl transition-all whitespace-nowrap inline-flex items-center justify-center gap-1.5 ${
                  canBroadcastLive
                    ? 'vektor-tricolor-btn cursor-pointer'
                    : 'bg-slate-700/80 text-slate-300 font-bold opacity-70 cursor-not-allowed'
                }`}
              >
                {execBusy ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Signing Live Tx...</span>
                  </>
                ) : readiness.simPendingBlocking || (!simulation && simLoading) ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Simulating Route...</span>
                  </>
                ) : readiness.preflightPendingBlocking ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Checking Gates...</span>
                  </>
                ) : !canBroadcastLive ? (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    <span>Live Blocked</span>
                  </>
                ) : (
                  <>
                    <Zap className="w-3.5 h-3.5" />
                    <span>Broadcast Live Tx</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                disabled={!readiness.canExecuteDryRun || opportunity.dataSource === 'demo'}
                title={readiness.disabledReason ?? 'Execute simulated paper dry-run'}
                onClick={() => void handleRunTransaction(true)}
                className="flex-[1.5] min-h-[44px] px-4 py-2 text-xs rounded-xl vektor-tricolor-btn disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1.5"
              >
                {execBusy ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Executing Dry-Run...</span>
                  </>
                ) : readiness.simPendingBlocking || (!simulation && simLoading) ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Simulating Route...</span>
                  </>
                ) : (
                  <>
                    <Zap className="w-3.5 h-3.5" />
                    <span>Execute Paper Trade</span>
                  </>
                )}
              </button>
            )}
          </div>

          <div className="flex items-center justify-between pt-0.5">
            <button
              type="button"
              disabled={!simulation || execBusy || opportunity.dataSource === 'demo'}
              onClick={handleQueueContract}
              className="text-[11px] font-medium text-amber-600 dark:text-amber-400 hover:underline disabled:opacity-50 cursor-pointer"
            >
              {queuedFeedback ? 'Added to Queue' : 'Save to Queue'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
