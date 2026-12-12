import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Copy,
  ExternalLink,
  Flame,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wallet,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  ArbitrageOpportunity,
  BatchSimulationResult,
  ChainKey,
  ContractExecutionRecord,
  FlashLoanProviderKey,
  LivePreflightReport,
  MevProtectionMode,
  PriorityBoostTier,
} from '../types/arbitrage.ts';
import { isZeroOrBurnAddress } from '../lib/addressValidation.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { formatZambiaTime } from '../lib/timezone.ts';
import {
  authFetch,
  type ExecutionReceipt,
  type WalletState,
} from '../utils/wallet.ts';
import { executionService } from '../lib/ExecutionService.ts';
import { normalizePriorityBoost } from '../lib/priorityBoost.ts';
import {
  BATCH_DEFAULT_SLIPPAGE_BPS,
  MAX_SLIPPAGE_BPS,
  MIN_SLIPPAGE_BPS,
  SLIPPAGE_PRESETS,
  bpsToPercentString,
  clampSlippageBps,
  evaluateSlippageToleranceRisk,
} from '../lib/slippage.ts';
import { ChainIcon, DexIcon } from './TerminalBadges.tsx';

interface BatchExecuteDrawerProps {
  opportunities: ArbitrageOpportunity[];
  executorAddress: string;
  wallet: WalletState;
  liveExecutionEnabled: boolean;
  serverLiveAllowed: boolean;
  executionMode: 'simulation' | 'live';
  onChangeExecutionMode?: (mode: 'simulation' | 'live') => void;
  onConnectWallet: () => Promise<void>;
  onExecuted?: () => void;
  onRecordExecution?: (
    payload: Omit<ContractExecutionRecord, 'id' | 'chainIdNum' | 'chainName' | 'createdAt' | 'executedAt'>
  ) => Promise<void>;
  onOpenExecutorSetup?: () => void;
  onRemoveOpportunity: (id: string) => void;
  onClose: () => void;
  customPrivateRpcUrl?: string;
  onChangeCustomPrivateRpcUrl?: (url: string) => void;
  mevProtectionDefault?: MevProtectionMode;
  priorityBoostDefault?: PriorityBoostTier;
  slippageBpsDefault?: number;
  emergencyPaused?: boolean;
  maxGasGwei?: number | null;
  dailyLossLimitUsd?: number | null;
  todayLiveLossUsd?: number;
  liveBlockHeight?: number;
  isAuthenticated?: boolean;
  authReady?: boolean;
  onRequestAuth?: () => void;
}

export function BatchExecuteDrawer({
  opportunities,
  executorAddress,
  wallet,
  liveExecutionEnabled,
  serverLiveAllowed,
  executionMode,
  onChangeExecutionMode,
  onConnectWallet,
  onExecuted,
  onRecordExecution,
  onOpenExecutorSetup,
  onRemoveOpportunity,
  onClose,
  customPrivateRpcUrl = '',
  onChangeCustomPrivateRpcUrl,
  mevProtectionDefault = 'flashbots_fast',
  priorityBoostDefault = 1,
  slippageBpsDefault = BATCH_DEFAULT_SLIPPAGE_BPS,
  emergencyPaused = false,
  maxGasGwei = null,
  dailyLossLimitUsd = null,
  todayLiveLossUsd = 0,
  liveBlockHeight,
  isAuthenticated = false,
  authReady = true,
  onRequestAuth,
}: BatchExecuteDrawerProps) {
  const lead = opportunities[0];
  const chainId: ChainKey = lead.chainId;
  const chainName = lead.chainName;

  const [flashLoanProvider, setFlashLoanProvider] = useState<FlashLoanProviderKey>(
    lead.flashLoanProvider === 'spark_dai' ? 'balancer_v2' : lead.flashLoanProvider
  );
  const [slippageBps, setSlippageBps] = useState<number>(() =>
    clampSlippageBps(slippageBpsDefault, BATCH_DEFAULT_SLIPPAGE_BPS)
  );
  const [gasMultiplier, setGasMultiplier] = useState<number>(1.2);
  const [mevProtection, setMevProtection] = useState<MevProtectionMode>(mevProtectionDefault);
  const priorityBoost = normalizePriorityBoost(priorityBoostDefault);

  const [batchSim, setBatchSim] = useState<BatchSimulationResult | null>(null);
  const [simLoading, setSimLoading] = useState<boolean>(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simTrigger, setSimTrigger] = useState<number>(0);

  const [preflight, setPreflight] = useState<LivePreflightReport | null>(null);
  const [preflightLoading, setPreflightLoading] = useState<boolean>(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);

  const [execBusy, setExecBusy] = useState<boolean>(false);
  const [receipt, setReceipt] = useState<ExecutionReceipt | null>(null);
  const [copiedCalldata, setCopiedCalldata] = useState<boolean>(false);
  const [lastPreflightKey, setLastPreflightKey] = useState<string | null>(null);

  const opportunitiesRef = useRef(opportunities);
  opportunitiesRef.current = opportunities;
  const batchSimRef = useRef<BatchSimulationResult | null>(batchSim);
  batchSimRef.current = batchSim;
  const simLoadingRef = useRef<boolean>(simLoading);
  simLoadingRef.current = simLoading;
  const inFlightBatchParamKeyRef = useRef<string | null>(null);
  const lastBatchTriggerRef = useRef<number>(0);
  const simReqIdRef = useRef<number>(0);
  const simAbortRef = useRef<AbortController | null>(null);
  const preflightReqIdRef = useRef<number>(0);
  const preflightAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      simAbortRef.current?.abort();
      preflightAbortRef.current?.abort();
      inFlightBatchParamKeyRef.current = null;
      executionService.clearContext('BatchExecuteDrawer');
    };
  }, []);

  const batchParamKey = useMemo(
    () =>
      [
        chainId,
        executorAddress.toLowerCase(),
        flashLoanProvider,
        slippageBps,
        gasMultiplier,
        priorityBoost,
        maxGasGwei ?? 'none',
        mevProtection,
        executionMode === 'live' && liveExecutionEnabled ? 'live' : 'simulation',
        opportunities.map((o) => `${o.id}:${Math.round(o.optimalBorrowUsd)}`).join(','),
      ].join('|'),
    [
      chainId,
      executorAddress,
      flashLoanProvider,
      slippageBps,
      gasMultiplier,
      priorityBoost,
      maxGasGwei,
      mevProtection,
      executionMode,
      liveExecutionEnabled,
      opportunities,
    ]
  );

  const batchItemsKey = useMemo(
    () =>
      opportunities
        .map(
          (opp) =>
            `${opp.id}:${opp.buyPriceUsd.toFixed(6)}:${opp.sellPriceUsd.toFixed(6)}:${Math.round(opp.optimalBorrowUsd)}`
        )
        .join('|'),
    [opportunities]
  );

  const runBatchSimulation = useCallback(
    async (reason: 'params' | 'quote' | 'manual' = 'params') => {
      const activeOpps = opportunitiesRef.current;
      if (activeOpps.some((opportunity) => opportunity.dataSource === 'demo')) {
        setSimError('Demo opportunities cannot be included in batch execution.');
        setBatchSim(null);
        return;
      }
      if (activeOpps.length < 2) return;

      if (!authReady) {
        setSimLoading(true);
        setSimError(null);
        return;
      }

      if (!isAuthenticated) {
        simAbortRef.current?.abort();
        inFlightBatchParamKeyRef.current = null;
        setSimLoading(false);
        setSimError('Sign in with Google to simulate and verify multi-call batch execution.');
        setBatchSim(null);
        return;
      }

      if (
        reason === 'quote' &&
        simLoadingRef.current &&
        inFlightBatchParamKeyRef.current === batchParamKey
      ) {
        return;
      }

      const reqId = ++simReqIdRef.current;
      simAbortRef.current?.abort();
      inFlightBatchParamKeyRef.current = batchParamKey;

      const controller = new AbortController();
      simAbortRef.current = controller;
      let timedOut = false;
      const timeoutHandle = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 16_000);

      setSimLoading(true);
      setSimError(null);
      try {
        const res = await authFetch('/api/batch-simulate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            chainId,
            executorAddress,
            callerAddress: wallet.address ?? undefined,
            flashLoanProvider,
            slippageBps,
            gasMultiplier,
            priorityBoost,
            maxGasGwei,
            mevProtection,
            executionMode: executionMode === 'live' && liveExecutionEnabled ? 'live' : 'simulation',
            items: activeOpps.map((opp) => ({
              opportunityId: opp.id,
              pair: opp.pair,
              baseSymbol: opp.baseSymbol,
              quoteSymbol: opp.quoteSymbol,
              baseAddress: opp.baseAddress,
              quoteAddress: opp.quoteAddress,
              baseDecimals: opp.baseDecimals,
              quoteDecimals: opp.quoteDecimals,
              buyDex: opp.buyDex,
              sellDex: opp.sellDex,
              buyPairAddress: opp.buyPairAddress,
              sellPairAddress: opp.sellPairAddress,
              buyPriceUsd: opp.buyPriceUsd,
              sellPriceUsd: opp.sellPriceUsd,
              borrowUsd: Math.max(500, Math.round(opp.optimalBorrowUsd)),
              buyLiquidityUsd: opp.buyLiquidityUsd,
              sellLiquidityUsd: opp.sellLiquidityUsd,
              dataSource: opp.dataSource,
              liquidityBlockHeight: opp.liquidityBlockHeight,
              blockNumber: opp.blockNumber,
            })),
          }),
        });
        if (reqId !== simReqIdRef.current) return;
        const json = await readApiJson<BatchSimulationResult>(res, '/api/batch-simulate');
        if (reqId !== simReqIdRef.current) return;
        setBatchSim(json);
      } catch (err) {
        if (reqId !== simReqIdRef.current) return;
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        if (timedOut) {
          setSimError('Batch simulation timed out — click Refresh Simulation to retry.');
          setBatchSim(null);
        } else if (!isAbort) {
          setSimError(err instanceof Error ? err.message : 'Batch simulation error');
          setBatchSim(null);
        }
      } finally {
        window.clearTimeout(timeoutHandle);
        if (reqId === simReqIdRef.current) {
          inFlightBatchParamKeyRef.current = null;
          setSimLoading(false);
        }
      }
    },
    [
      authReady,
      isAuthenticated,
      batchParamKey,
      chainId,
      executorAddress,
      wallet.address,
      flashLoanProvider,
      slippageBps,
      gasMultiplier,
      priorityBoost,
      maxGasGwei,
      mevProtection,
      executionMode,
      liveExecutionEnabled,
    ]
  );

  useEffect(() => {
    const isManual = simTrigger !== lastBatchTriggerRef.current;
    lastBatchTriggerRef.current = simTrigger;
    const timer = window.setTimeout(() => {
      void runBatchSimulation(isManual ? 'manual' : 'params');
    }, isManual ? 10 : 120);
    return () => {
      window.clearTimeout(timer);
    };
  }, [runBatchSimulation, simTrigger]);

  useEffect(() => {
    if (!batchSimRef.current || simLoadingRef.current || !authReady || !isAuthenticated) {
      return;
    }
    const timer = window.setTimeout(() => {
      void runBatchSimulation('quote');
    }, 350);
    return () => {
      window.clearTimeout(timer);
    };
  }, [batchItemsKey, authReady, isAuthenticated, runBatchSimulation]);

  const currentPreflightKey = useMemo(() => {
    if (!batchSim || !batchSim.batchCalldataEncoded) return null;
    return [
      executionMode,
      batchSim.chainId,
      batchSim.targetContract.toLowerCase(),
      (wallet.address ?? '').toLowerCase(),
      batchSim.batchCalldataHex,
      batchSim.totalBorrowUsd,
      batchSim.netProfitUsd.toFixed(4),
      slippageBps,
      maxGasGwei ?? 'none',
      dailyLossLimitUsd ?? 'none',
      todayLiveLossUsd,
      emergencyPaused ? 'paused' : 'active',
      customPrivateRpcUrl.trim(),
    ].join('|');
  }, [
    executionMode,
    batchSim?.chainId,
    batchSim?.targetContract,
    wallet.address,
    batchSim?.batchCalldataEncoded,
    batchSim?.batchCalldataHex,
    batchSim?.totalBorrowUsd,
    batchSim?.netProfitUsd,
    slippageBps,
    maxGasGwei,
    dailyLossLimitUsd,
    todayLiveLossUsd,
    emergencyPaused,
    customPrivateRpcUrl,
  ]);

  const effectiveLiveMode = executionMode === 'live' && liveExecutionEnabled;

  // Run Live Pre-Flight verification whenever Live Mode is active with encoded batch calldata
  const runLivePreflight = useCallback(async () => {
    if (
      !effectiveLiveMode ||
      !batchSim ||
      !batchSim.batchCalldataEncoded ||
      !isAuthenticated ||
      !wallet.address
    ) {
      preflightAbortRef.current?.abort();
      preflightReqIdRef.current += 1;
      setPreflightLoading(false);
      setPreflight(null);
      setPreflightError(null);
      setLastPreflightKey(null);
      return;
    }

    if (currentPreflightKey && currentPreflightKey === lastPreflightKey && preflight) {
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

    const keySnapshot = currentPreflightKey;
    setPreflightLoading(true);
    setPreflightError(null);
    try {
      const res = await authFetch('/api/live-preflight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          chainId: batchSim.chainId,
          executorAddress: batchSim.targetContract,
          callerAddress: wallet.address,
          calldataHex: batchSim.batchCalldataHex,
          borrowUsd: batchSim.totalBorrowUsd,
          grossSpreadUsd: batchSim.totalGrossSpreadUsd,
          dexFeeUsd: batchSim.totalDexFeesUsd,
          flashLoanFeeUsd: batchSim.totalFlashLoanFeesUsd,
          slippageBps,
          mevProtection,
          mevBribeUsd: batchSim.totalMevBribeUsd,
          maxGasGwei,
          priorityBoost,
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
      setLastPreflightKey(keySnapshot);
    } catch (err) {
      if (reqId !== preflightReqIdRef.current) return;
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      if (timedOut) {
        setPreflightError('Batch pre-flight timed out — click Refresh Simulation to retry.');
        setPreflight(null);
      } else if (!isAbort) {
        setPreflightError(
          err instanceof Error ? err.message : 'Unable to complete live batch pre-flight check.'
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
    batchSim,
    isAuthenticated,
    wallet.address,
    slippageBps,
    mevProtection,
    maxGasGwei,
    priorityBoost,
    dailyLossLimitUsd,
    todayLiveLossUsd,
    emergencyPaused,
    customPrivateRpcUrl,
    currentPreflightKey,
    lastPreflightKey,
    preflight,
  ]);

  useEffect(() => {
    void runLivePreflight();
  }, [runLivePreflight]);

  const liveBlockers = useMemo(() => {
    const reasons: string[] = [];
    if (!effectiveLiveMode) return reasons;
    if (!isAuthenticated) {
      reasons.push('Sign in with Google to run verified Live Mode pre-flight checks.');
    }
    if (emergencyPaused) {
      reasons.push('Emergency Kill Switch is ACTIVE — all Live Mode broadcasts are paused.');
    }
    if (!liveExecutionEnabled) {
      reasons.push('Server Live Execution policy is disabled (LIVE_EXECUTION_ENABLED=false).');
    }
    if (!wallet.connected || wallet.connectionMethod === 'watch') {
      reasons.push('Connect MetaMask, Rabby, or WalletConnect (non-watch signer) to sign the batch tx.');
    }
    if (batchSim && batchSim.executorHasCode && !batchSim.supportsBatchMethod) {
      reasons.push(
        `Executor ${batchSim.targetContract.slice(0, 10)}... lacks executeBatchFlashArbitrage() — redeploy updated FlashArbitrageExecutor.sol.`
      );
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
    batchSim,
    preflightError,
    preflight,
  ]);

  const batchReadiness = useMemo(
    () =>
      executionService.evaluateBatchReadiness({
        executionMode,
        liveExecutionEnabled,
        emergencyPaused,
        isAuthenticated: isAuthenticated !== false,
        walletConnected: wallet.connected,
        walletConnectionMethod: wallet.connectionMethod,
        hasBatchSim: Boolean(batchSim),
        batchCalldataEncoded: Boolean(batchSim?.batchCalldataEncoded),
        supportsBatchMethod: Boolean(batchSim?.supportsBatchMethod),
        simLoading,
        preflightReady: Boolean(preflight?.ready),
        preflightLoading,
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
      batchSim,
      simLoading,
      preflight?.ready,
      preflightLoading,
      execBusy,
      simError,
      receipt?.status,
    ]
  );

  useEffect(() => {
    executionService.traceTransition('BatchExecuteDrawer', batchReadiness, {
      chainId,
      itemCount: opportunities.length,
      authReady,
      isAuthenticated,
      hasBatchSim: Boolean(batchSim),
      simLoading,
    });
  }, [batchReadiness, chainId, opportunities.length, authReady, isAuthenticated, batchSim, simLoading]);

  const canBroadcastLive = batchReadiness.canBroadcastLive;

  const buildBatchPairLabel = () => {
    const firstPair = opportunities[0]?.pair ?? 'ARB';
    return `Batch (${opportunities.length}): ${firstPair}`.slice(0, 48);
  };

  const buildBatchRouteLabel = () => {
    const joined = opportunities.map((o) => `${o.pair} (${o.buyDex}->${o.sellDex})`).join(' | ');
    return `Multi-Call x${opportunities.length}: ${joined}`.slice(0, 120);
  };

  const handleExecuteBatch = async (dryRunOnly: boolean) => {
    if (opportunities.some((opportunity) => opportunity.dataSource === 'demo')) {
      setReceipt({
        mode: 'paper_dry_run',
        txHash: '',
        chainIdNum: opportunities[0]?.chainIdNum ?? 0,
        blockNumber: null,
        status: 'failed',
        detail: 'Demo opportunities cannot be included in batch execution.',
        timestamp: Date.now(),
      });
      return;
    }
    if (!batchSim) return;

    if (!dryRunOnly && (liveBlockers.length > 0 || !preflight?.ready)) {
      setReceipt({
        mode: 'onchain',
        txHash: '',
        chainIdNum: batchSim.chainIdNum,
        blockNumber: preflight?.blockNumber ?? batchSim.blockNumber ?? null,
        status: 'failed',
        detail:
          liveBlockers[0] ||
          'Live Mode batch broadcast blocked by pre-flight safety gates.',
        timestamp: Date.now(),
      });
      return;
    }

    setExecBusy(true);
    setReceipt(null);
    const totalFeesAndGasUsd =
      batchSim.totalDexFeesUsd +
      batchSim.totalFlashLoanFeesUsd +
      batchSim.totalSlippageImpactUsd +
      batchSim.gasCostUsd +
      batchSim.totalMevBribeUsd;

    try {
      const res = await executionService.executeTrade('BatchExecuteDrawer', {
        chainId: batchSim.chainId,
        chainIdNum: batchSim.chainIdNum,
        targetContract: batchSim.targetContract,
        calldataHex: batchSim.batchCalldataHex,
        maxFeePerGasGwei: batchSim.maxFeePerGasGwei,
        maxPriorityFeeGwei: batchSim.priorityGasGwei,
        estimatedGasUnits: batchSim.estimatedGasUnits,
        dryRunOnly,
        mevProtection,
        customPrivateRpcUrl: customPrivateRpcUrl.trim() || undefined,
        emergencyPaused,
        maxGasGwei,
        priorityBoost,
        dailyLossLimitUsd,
        todayLiveLossUsd,
        grossSpreadUsd: batchSim.totalGrossSpreadUsd,
        dexFeeUsd: batchSim.totalDexFeesUsd,
        flashLoanFeeUsd: batchSim.totalFlashLoanFeesUsd,
        mevBribeUsd: batchSim.totalMevBribeUsd,
        borrowUsd: batchSim.totalBorrowUsd,
        slippageBps,
        nativePriceUsd: batchSim.nativePriceUsd,
        l1DataFeeUsd: batchSim.l1DataFeeUsd,
        liquidityBlockHeight: batchSim.earliestLiquidityBlockHeight,
        simulatedAt: batchSim.simulatedAt,
        simulatedBlockNumber: batchSim.blockNumber ?? undefined,
        maxQuoteAgeMs: 15_000,
      });

      setReceipt(res);
      const resolvedGasPaidUsd = res.gasPaidUsd ?? batchSim.gasCostUsd;
      const resolvedNetPnlUsd =
        res.status === 'failed'
          ? -Math.abs(dryRunOnly ? 0 : resolvedGasPaidUsd)
          : batchSim.netProfitUsd;
      const headBlockForAge = res.blockNumber ?? liveBlockHeight ?? batchSim.blockNumber ?? 0;
      const resolvedBlockAge =
        res.blockAgeAtExecution ??
        (headBlockForAge > 0 && batchSim.earliestLiquidityBlockHeight
          ? Math.max(0, headBlockForAge - batchSim.earliestLiquidityBlockHeight)
          : null);

      await onRecordExecution?.({
        chainId: batchSim.chainId,
        pair: buildBatchPairLabel(),
        route: buildBatchRouteLabel(),
        flashLoanProvider,
        targetContract: batchSim.targetContract,
        calldataHex: batchSim.batchCalldataHex,
        borrowUsd: batchSim.totalBorrowUsd,
        expectedNetProfitUsd: batchSim.netProfitUsd,
        grossProfitUsd: batchSim.totalGrossSpreadUsd,
        feesAndGasUsd: totalFeesAndGasUsd,
        gasPaidUsd: resolvedGasPaidUsd,
        estimatedGasUsd: batchSim.gasCostUsd,
        expectedSlippageUsd: batchSim.totalSlippageImpactUsd,
        netPnlUsd: resolvedNetPnlUsd,
        isDryRun: res.mode === 'paper_dry_run',
        estimatedGasUnits: batchSim.estimatedGasUnits,
        maxFeePerGasGwei: batchSim.maxFeePerGasGwei,
        maxPriorityFeeGwei: batchSim.priorityGasGwei,
        status:
          res.mode === 'paper_dry_run'
            ? res.status === 'failed'
              ? 'failed'
              : 'dry_run'
            : res.status === 'failed'
              ? 'failed'
              : 'confirmed',
        mode: res.mode,
        txHash: res.txHash,
        blockNumber: res.blockNumber,
        liquidityBlockHeight: batchSim.earliestLiquidityBlockHeight,
        blockAgeAtExecution: resolvedBlockAge,
        mevProtection,
        explorerUrl: res.explorerUrl,
        detail: `[BATCH x${batchSim.itemCount}] ${res.detail}`.slice(0, 512),
        walletAddress: wallet.address,
      });

      onExecuted?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Batch execution failed';
      setReceipt({
        mode: dryRunOnly ? 'paper_dry_run' : 'onchain',
        txHash: '',
        chainIdNum: batchSim.chainIdNum,
        blockNumber: batchSim.blockNumber,
        status: 'failed',
        detail: msg,
        timestamp: Date.now(),
      });
    } finally {
      setExecBusy(false);
    }
  };

  const handleQueueBatch = async () => {
    if (!batchSim || !onRecordExecution) return;
    setExecBusy(true);
    try {
      await onRecordExecution({
        chainId: batchSim.chainId,
        pair: buildBatchPairLabel(),
        route: buildBatchRouteLabel(),
        flashLoanProvider,
        targetContract: batchSim.targetContract,
        calldataHex: batchSim.batchCalldataHex,
        borrowUsd: batchSim.totalBorrowUsd,
        expectedNetProfitUsd: batchSim.netProfitUsd,
        grossProfitUsd: batchSim.totalGrossSpreadUsd,
        feesAndGasUsd:
          batchSim.totalDexFeesUsd +
          batchSim.totalFlashLoanFeesUsd +
          batchSim.totalSlippageImpactUsd +
          batchSim.gasCostUsd +
          batchSim.totalMevBribeUsd,
        gasPaidUsd: 0,
        estimatedGasUsd: batchSim.gasCostUsd,
        expectedSlippageUsd: batchSim.totalSlippageImpactUsd,
        netPnlUsd: 0,
        isDryRun: executionMode !== 'live',
        estimatedGasUnits: batchSim.estimatedGasUnits,
        maxFeePerGasGwei: batchSim.maxFeePerGasGwei,
        maxPriorityFeeGwei: batchSim.priorityGasGwei,
        status: 'waiting',
        mode: 'queued',
        liquidityBlockHeight: batchSim.earliestLiquidityBlockHeight,
        mevProtection,
        detail: `[QUEUED BATCH x${batchSim.itemCount}] Multi-call bundle staged for ${chainName}.`,
        walletAddress: wallet.address,
      });
      setReceipt({
        mode: executionMode === 'live' ? 'onchain' : 'paper_dry_run',
        txHash: '',
        chainIdNum: batchSim.chainIdNum,
        blockNumber: batchSim.blockNumber,
        status: 'simulated',
        detail: `Queued ${batchSim.itemCount}-call batch transaction in Contract Execution History.`,
        timestamp: Date.now(),
      });
    } finally {
      setExecBusy(false);
    }
  };

  const handleCopyCalldata = async () => {
    if (!batchSim?.batchCalldataHex) return;
    try {
      await navigator.clipboard.writeText(batchSim.batchCalldataHex);
      setCopiedCalldata(true);
      setTimeout(() => setCopiedCalldata(false), 1500);
    } catch {
      // ignore clipboard errors in sandbox iframe
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-end md:items-stretch md:justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Batch Multi-Call Arbitrage Execution"
    >
      <div className="w-full md:w-[580px] max-h-[92vh] md:max-h-none md:h-full bg-white dark:bg-[#0F1522] border-t md:border-t-0 md:border-l border-slate-200 dark:border-slate-800 flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-amber-400 shrink-0" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                Batch Execute ({opportunities.length} Calls) · {chainName}
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Atomic single-transaction multi-call via <code className="font-mono text-amber-600 dark:text-amber-300">executeBatchFlashArbitrage()</code>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Batch Execute drawer"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Execution Mode Banner */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3">
            <div className="text-xs">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Execution Mode
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {executionMode === 'live'
                  ? 'LIVE ON-CHAIN — Real signed multi-call broadcast'
                  : 'SIMULATION — Isolated paper dry-run & eth_call'}
              </div>
            </div>
            {onChangeExecutionMode && (
              <div className="flex items-center gap-1 p-1 rounded-md bg-slate-200/70 dark:bg-slate-900 border border-slate-300 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => onChangeExecutionMode('simulation')}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded cursor-pointer border ${
                    executionMode === 'simulation'
                      ? 'vektor-tricolor-pill text-amber-800 dark:text-amber-200 shadow-sm'
                      : 'border-transparent text-slate-500'
                  }`}
                >
                  Simulation
                </button>
                <button
                  type="button"
                  disabled={!serverLiveAllowed}
                  onClick={() => onChangeExecutionMode('live')}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    executionMode === 'live'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-500'
                  }`}
                >
                  Live
                </button>
              </div>
            )}
          </div>

          {!isAuthenticated && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 flex items-center justify-between gap-3 text-xs text-amber-700 dark:text-amber-300">
              <span>Sign in with Google to simulate and execute batch transactions.</span>
              {onRequestAuth && (
                <button
                  type="button"
                  onClick={onRequestAuth}
                  className="px-3 py-1 rounded bg-amber-500 text-slate-950 font-semibold shrink-0 cursor-pointer"
                >
                  Sign In
                </button>
              )}
            </div>
          )}

          {/* Selected Non-Conflicting Opportunities List */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Queued Multi-Call Legs ({opportunities.length})
              </span>
              <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                Non-conflicting pools verified
              </span>
            </div>
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {opportunities.map((opp, idx) => {
                const simItem = batchSim?.items.find((i) => i.opportunityId === opp.id);
                return (
                  <div
                    key={opp.id}
                    className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-slate-400">#{idx + 1}</span>
                        <ChainIcon chainId={opp.chainId} size="xs" />
                        <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {opp.pair}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          ${Math.round(opp.optimalBorrowUsd).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        <DexIcon dexName={opp.buyDex} size="xs" />
                        <span>{opp.buyDex}</span>
                        <ArrowRight className="w-3 h-3 text-amber-400 shrink-0" />
                        <DexIcon dexName={opp.sellDex} size="xs" />
                        <span>{opp.sellDex}</span>
                        {simItem?.errorReason && (
                          <span className="text-red-500 ml-1 truncate">· {simItem.errorReason}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <div className="text-right font-mono tabular-nums">
                        <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                          +${(simItem?.estimatedNetContributionUsd ?? opp.netProfitUsd).toFixed(2)}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {simItem ? (simItem.calldataEncoded ? 'Encoded' : 'Error') : 'Pre-gas'}
                        </div>
                      </div>
                      {opportunities.length > 2 && (
                        <button
                          type="button"
                          onClick={() => onRemoveOpportunity(opp.id)}
                          aria-label={`Remove ${opp.pair} from batch`}
                          className="p-1 text-slate-400 hover:text-red-500 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Batch Parameters */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Flash Lender
              </label>
              <select
                value={flashLoanProvider}
                onChange={(e) => setFlashLoanProvider(e.target.value as FlashLoanProviderKey)}
                className="w-full px-2.5 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              >
                <option value="balancer_v2">Balancer V2 (0.00%)</option>
                <option value="aave_v3">Aave V3 (0.05%)</option>
                <option value="uniswap_v3">Uniswap V3 Flash</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="batch-slippage-bps"
                className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
              >
                <span>Max Slippage (bps)</span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {bpsToPercentString(slippageBps)}%
                </span>
              </label>
              <input
                id="batch-slippage-bps"
                type="number"
                min={MIN_SLIPPAGE_BPS}
                max={MAX_SLIPPAGE_BPS}
                value={slippageBps}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw.trim() === '') return;
                  setSlippageBps(clampSlippageBps(raw, BATCH_DEFAULT_SLIPPAGE_BPS));
                }}
                className="w-full px-2.5 py-2 text-xs font-mono tabular-nums rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                MEV Routing
              </label>
              <select
                value={mevProtection}
                onChange={(e) => setMevProtection(e.target.value as MevProtectionMode)}
                className="w-full px-2.5 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              >
                <option value="flashbots_fast">Flashbots Fast</option>
                <option value="flashbots">Flashbots Protect</option>
                <option value="mev_blocker">MEV Blocker</option>
                <option value="public_mempool">Public Mempool</option>
              </select>
            </div>
          </div>

          {(() => {
            const totalBorrow =
              batchSim?.totalBorrowUsd ??
              opportunities.reduce((sum, opp) => sum + opp.optimalBorrowUsd, 0);
            const batchRisk = evaluateSlippageToleranceRisk({
              slippageBps,
              borrowUsd: totalBorrow,
              netProfitUsd: batchSim?.netProfitUsd,
              mevProtection,
              chainId,
            });
            return (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-3 py-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {SLIPPAGE_PRESETS.map((preset) => (
                      <button
                        key={preset.bps}
                        type="button"
                        onClick={() => setSlippageBps(preset.bps)}
                        className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded border cursor-pointer ${
                          slippageBps === preset.bps
                            ? 'vektor-tricolor-btn border-amber-400'
                            : 'bg-white dark:bg-[#111724] border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
                    <span className="text-slate-500 dark:text-slate-400">
                      Buffer -${batchRisk.slippageBufferUsd.toFixed(2)}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 text-[10px] rounded border ${
                        batchRisk.frontRunRisk === 'critical'
                          ? 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400'
                          : batchRisk.warnings.length > 0
                            ? 'border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {batchRisk.badgeLabel}
                    </span>
                  </div>
                </div>
                {batchRisk.warnings.length > 0 && (
                  <div
                    role="alert"
                    className={`flex flex-wrap items-center justify-between gap-2 text-[11px] ${
                      batchRisk.warnings[0].severity === 'critical'
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    <span>{batchRisk.warnings[0].message}</span>
                    {mevProtection === 'public_mempool' && (
                      <button
                        type="button"
                        onClick={() =>
                          setMevProtection(chainId === 'ethereum' ? 'flashbots_fast' : 'mev_blocker')
                        }
                        className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold cursor-pointer shrink-0"
                      >
                        Enable Private MEV RPC
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {lead.chainIdNum === 1 && onChangeCustomPrivateRpcUrl && (
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Chain 1 Custom Private HTTPS RPC (Optional)
              </label>
              <input
                type="url"
                value={customPrivateRpcUrl}
                onChange={(e) => onChangeCustomPrivateRpcUrl(e.target.value)}
                placeholder="https://rpc.flashbots.net/fast"
                className="w-full px-3 py-1.5 text-xs font-mono rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>
          )}

          {/* Executor Status */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-3 py-2 flex items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <span className="text-slate-500 dark:text-slate-400">Target Executor: </span>
              <span className="font-mono text-slate-900 dark:text-slate-100">
                {isZeroOrBurnAddress(executorAddress)
                  ? 'Placeholder (0x0000...dEaD)'
                  : `${executorAddress.slice(0, 10)}...${executorAddress.slice(-6)}`}
              </span>
            </div>
            {onOpenExecutorSetup && (
              <button
                type="button"
                onClick={onOpenExecutorSetup}
                className="text-amber-600 dark:text-amber-400 font-semibold hover:underline shrink-0 cursor-pointer"
              >
                Configure
              </button>
            )}
          </div>

          {/* Simulation Loading / Error / Results */}
          {simLoading && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-4 flex items-center gap-2.5 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              <span>Quoting all {opportunities.length} legs & encoding multi-call batch calldata...</span>
            </div>
          )}

          {simError && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{simError}</span>
            </div>
          )}

          {batchSim && (
            <div className="space-y-3">
              {/* Net Profit + Gas Amortization */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Combined Batch Net Profit
                  </div>
                  <div
                    className={`text-xl font-bold font-mono tabular-nums mt-0.5 ${
                      batchSim.netProfitUsd >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-500'
                    }`}
                  >
                    {batchSim.netProfitUsd >= 0 ? '+' : '-'}${Math.abs(batchSim.netProfitUsd).toFixed(2)}
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                    Gross +${batchSim.totalGrossSpreadUsd.toFixed(2)} · Borrow ${batchSim.totalBorrowUsd.toLocaleString()}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <Flame className="w-3 h-3 text-amber-500" />
                    <span>Single-Tx Gas Amortization</span>
                  </div>
                  <div className="text-xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                    -{batchSim.gasSavingsPct.toFixed(1)}% gas
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                    {batchSim.estimatedGasUnits.toLocaleString()} vs {batchSim.individualGasUnitsBaseline.toLocaleString()} gas (${batchSim.gasCostUsd.toFixed(2)})
                  </div>
                </div>
              </div>

              {/* Safety Checks */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-800 dark:text-slate-200">
                  <span>Multi-Call Safety Audit</span>
                  <button
                    type="button"
                    onClick={() => setSimTrigger((v) => v + 1)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Re-Simulate</span>
                  </button>
                </div>
                {batchSim.safetyChecks.map((chk) => (
                  <div key={chk.label} className="flex items-start justify-between gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300 shrink-0">
                      {chk.status === 'pass' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                      ) : chk.status === 'warn' ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-red-500" />
                      )}
                      <span>{chk.label}</span>
                    </span>
                    <span className="font-mono text-right text-slate-500 dark:text-slate-400">
                      {chk.detail}
                    </span>
                  </div>
                ))}
              </div>

              {/* Encoded Multi-Call Calldata Preview */}
              {batchSim.batchCalldataEncoded && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] px-3 py-2 flex items-center justify-between gap-2 text-[11px] font-mono">
                  <span className="text-slate-500 truncate">
                    executeBatchFlashArbitrage({batchSim.itemCount} calls) · {(batchSim.batchCalldataHex.length - 2) / 2} bytes
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyCalldata}
                    className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 shrink-0 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{copiedCalldata ? 'Copied' : 'Copy Hex'}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Live Mode Pre-Flight Gate Banner */}
          {batchReadiness.effectiveLiveMode && (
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
                  {liveBlockers.length > 0 ? (
                    <AlertOctagon className="w-3.5 h-3.5 text-red-500 shrink-0" />
                  ) : preflightLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  )}
                  <span>
                    {liveBlockers.length > 0
                      ? 'Live Batch Broadcast Blocked — Safety Gate Failed'
                      : preflightLoading
                        ? 'Verifying Live Multi-Call Pre-Flight...'
                        : preflight?.ready
                          ? 'Live Batch Pre-Flight Cleared (Ready to Broadcast)'
                          : 'Awaiting Live Batch Pre-Flight'}
                  </span>
                </span>
                {preflight && (
                  <span className="font-mono text-[10px]">
                    {!preflight.syncing ? 'Synced' : 'Syncing'} · #{preflight.blockNumber.toLocaleString()}
                  </span>
                )}
              </div>

              {liveBlockers.length > 0 && (
                <ul className="space-y-1 list-disc list-inside">
                  {liveBlockers.slice(0, 4).map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Execution Receipt */}
          {receipt && (
            <div
              className={`rounded-lg border p-3 space-y-1.5 text-xs ${
                receipt.status === 'failed'
                  ? 'border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              <div className="flex items-center justify-between font-semibold">
                <span>
                  {receipt.mode === 'onchain' ? 'LIVE ON-CHAIN BATCH' : 'SIMULATION DRY-RUN BATCH'} ·{' '}
                  {receipt.status.toUpperCase()}
                </span>
                <span className="font-mono text-[10px]">{formatZambiaTime(receipt.timestamp)}</span>
              </div>
              <p className="text-[11px] leading-relaxed">{receipt.detail}</p>
              {receipt.txHash && receipt.txHash.startsWith('0x') && receipt.txHash.length === 66 && (
                <div className="flex items-center gap-2 font-mono text-[11px] pt-1">
                  <span className="truncate">{receipt.txHash}</span>
                  {receipt.explorerUrl && (
                    <a
                      href={receipt.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 underline shrink-0"
                    >
                      <span>Explorer</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer Action Bar */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17]/90 flex flex-wrap items-center justify-between gap-2.5">
          {!wallet.connected && batchReadiness.effectiveLiveMode ? (
            <button
              type="button"
              onClick={() => void onConnectWallet()}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs rounded-lg vektor-tricolor-btn cursor-pointer"
            >
              <Wallet className="w-4 h-4" />
              <span>Connect Signer Wallet</span>
            </button>
          ) : batchReadiness.effectiveLiveMode ? (
            <>
              <button
                type="button"
                disabled={!batchReadiness.canExecuteDryRun}
                title={batchReadiness.disabledReason ?? 'Execute batch paper dry-run'}
                onClick={() => void handleExecuteBatch(true)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Dry-Run Batch</span>
              </button>
              <button
                type="button"
                disabled={!canBroadcastLive}
                title={batchReadiness.disabledReason ?? 'Broadcast live multi-call batch transaction'}
                onClick={() => void handleExecuteBatch(false)}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shadow-sm"
              >
                {execBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
                <span>Broadcast Batch Tx ({opportunities.length} Calls)</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={!batchReadiness.canExecuteDryRun}
                onClick={() => void handleQueueBatch()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 cursor-pointer"
              >
                <span>Queue Batch</span>
              </button>
              <button
                type="button"
                disabled={!batchReadiness.canExecuteDryRun}
                title={batchReadiness.disabledReason ?? 'Simulate batch paper dry-run'}
                onClick={() => void handleExecuteBatch(true)}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs rounded-lg vektor-tricolor-btn disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {execBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Layers className="w-4 h-4" />}
                <span>Simulate Batch Dry-Run ({opportunities.length} Calls)</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
