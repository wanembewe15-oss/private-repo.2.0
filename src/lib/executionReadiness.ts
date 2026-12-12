import type {
  ArbitrageOpportunity,
  ChainKey,
  FlashLoanProviderKey,
  LivePreflightReport,
  MevProtectionMode,
  PriorityBoostTier,
  SimulationResult,
} from '../types/arbitrage.ts';

export interface SimulationKeyParams {
  opportunity: Pick<
    ArbitrageOpportunity,
    | 'id'
    | 'chainId'
    | 'baseAddress'
    | 'quoteAddress'
    | 'buyDex'
    | 'sellDex'
    | 'buyPairAddress'
    | 'sellPairAddress'
    | 'dataSource'
    | 'buyPriceUsd'
    | 'sellPriceUsd'
    | 'buyLiquidityUsd'
    | 'sellLiquidityUsd'
  >;
  borrowUsd: number;
  flashLoanProvider: FlashLoanProviderKey;
  slippageBps: number;
  mevProtection: MevProtectionMode;
  gasMultiplier: number;
  priorityBoost?: PriorityBoostTier;
  maxGasGwei?: number | null;
  executorAddress: string;
  executionMode: 'simulation' | 'live';
  liveExecutionEnabled: boolean;
  manualBuyCalldata?: string;
  manualSellCalldata?: string;
}

/**
 * Stable key for simulation parameters edited by the user or tied to opportunity identity.
 * Intentionally excludes volatile feed timestamps/block heights so live ticker refreshes
 * do not cancel an in-flight simulation or lock out the Execute button.
 */
export function buildUserSimulationParamKey(params: SimulationKeyParams): string {
  const effectiveMode =
    params.executionMode === 'live' && params.liveExecutionEnabled ? 'live' : 'simulation';
  return [
    params.opportunity.id,
    params.opportunity.chainId,
    params.opportunity.baseAddress.toLowerCase(),
    params.opportunity.quoteAddress.toLowerCase(),
    params.borrowUsd,
    params.flashLoanProvider,
    params.slippageBps,
    params.mevProtection,
    params.gasMultiplier,
    params.priorityBoost ?? 1,
    params.maxGasGwei ?? 'none',
    params.executorAddress.toLowerCase(),
    effectiveMode,
    (params.manualBuyCalldata ?? '').trim(),
    (params.manualSellCalldata ?? '').trim(),
  ].join('|');
}

/**
 * Stable key for background re-simulation sensitivity when quote prices or liquidity update.
 */
export function buildSimulationQuoteKey(params: SimulationKeyParams): string {
  return [
    buildUserSimulationParamKey(params),
    params.opportunity.buyPriceUsd.toFixed(8),
    params.opportunity.sellPriceUsd.toFixed(8),
    Math.round(params.opportunity.buyLiquidityUsd),
    Math.round(params.opportunity.sellLiquidityUsd),
  ].join('|');
}

export interface PreflightKeyParams {
  executionMode: 'simulation' | 'live';
  chainId: ChainKey;
  targetContract: string;
  walletAddress: string | null | undefined;
  calldataHex: string;
  borrowUsd: number;
  netProfitUsd: number;
  slippageBps: number;
  maxGasGwei: number | null;
  priorityBoost?: PriorityBoostTier;
  dailyLossLimitUsd: number | null;
  todayLiveLossUsd: number;
  emergencyPaused: boolean;
  customPrivateRpcUrl?: string;
}

/**
 * Critical pre-flight configuration key (user safety limits, executor, wallet, borrow size).
 * Changes to this key require blocking pre-flight re-verification before Live broadcast.
 */
export function buildCriticalPreflightKey(
  params: Omit<PreflightKeyParams, 'calldataHex' | 'netProfitUsd'>
): string {
  return [
    params.executionMode,
    params.chainId,
    params.targetContract.toLowerCase(),
    (params.walletAddress ?? '').toLowerCase(),
    params.borrowUsd,
    params.slippageBps,
    params.maxGasGwei ?? 'none',
    params.priorityBoost ?? 1,
    params.dailyLossLimitUsd ?? 'none',
    params.todayLiveLossUsd,
    params.emergencyPaused ? 'paused' : 'active',
    (params.customPrivateRpcUrl ?? '').trim(),
  ].join('|');
}

/**
 * Full pre-flight payload key (adds calldata + expected netProfitUsd, still excludes simulatedAt timestamp).
 */
export function buildFullPreflightKey(params: PreflightKeyParams): string {
  return [
    buildCriticalPreflightKey(params),
    params.calldataHex,
    params.netProfitUsd.toFixed(4),
  ].join('|');
}

export interface ExecutionReadinessInput {
  executionMode: 'simulation' | 'live';
  liveExecutionEnabled: boolean;
  emergencyPaused: boolean;
  isAuthenticated: boolean;
  walletConnected: boolean;
  walletConnectionMethod?: 'injected' | 'walletconnect' | 'watch' | null;
  simulation: SimulationResult | null;
  simLoading: boolean;
  lastCompletedSimUserKey: string | null;
  currentSimUserKey: string;
  preflight: LivePreflightReport | null;
  preflightLoading: boolean;
  lastCompletedCriticalPreflightKey: string | null;
  currentCriticalPreflightKey: string;
  execBusy: boolean;
  simError: string | null;
  receiptStatus?: 'confirmed' | 'simulated' | 'failed' | null;
}

export interface ExecutionReadinessState {
  effectiveLiveMode: boolean;
  simPendingBlocking: boolean;
  simRefreshingBackground: boolean;
  preflightPendingBlocking: boolean;
  preflightRefreshingBackground: boolean;
  canExecuteDryRun: boolean;
  canBroadcastLive: boolean;
  buttonEnabled: boolean;
  disabledReason: string | null;
  trackerStage: 'waiting' | 'simulating' | 'ready' | 'executing' | 'done' | 'failed';
  trackerActiveStep: 0 | 1 | 2 | 3;
}

/**
 * Computes deterministic UI readiness so background re-simulations or quote refreshes
 * do not perpetually cancel pre-flight checks or lock the Execute button in "Simulating...".
 */
export function computeTradeExecutionReadiness(
  input: ExecutionReadinessInput
): ExecutionReadinessState {
  const effectiveLiveMode = input.executionMode === 'live' && input.liveExecutionEnabled;
  const hasSignerWallet = input.walletConnected && input.walletConnectionMethod !== 'watch';

  const hasSimulation = Boolean(input.simulation);
  const simUserParamsMatch =
    hasSimulation && input.lastCompletedSimUserKey === input.currentSimUserKey;

  const simPendingBlocking = input.simLoading && !simUserParamsMatch;
  const simRefreshingBackground = input.simLoading && simUserParamsMatch;

  const hasPreflight = Boolean(input.preflight);
  const criticalPreflightMatch =
    hasPreflight && input.lastCompletedCriticalPreflightKey === input.currentCriticalPreflightKey;

  const preflightPendingBlocking =
    effectiveLiveMode && input.preflightLoading && !criticalPreflightMatch;
  const preflightRefreshingBackground =
    effectiveLiveMode && input.preflightLoading && criticalPreflightMatch;

  // In Simulation Mode (effectiveLiveMode === false), paper dry-run does NOT require wallet.connected.
  const canExecuteDryRun = hasSimulation && !simPendingBlocking && !input.execBusy;

  // In Live Mode (effectiveLiveMode === true), both signed-in auth and a connected non-watch wallet are required.
  const canBroadcastLive =
    effectiveLiveMode &&
    !input.emergencyPaused &&
    input.isAuthenticated &&
    hasSignerWallet &&
    hasSimulation &&
    !simPendingBlocking &&
    Boolean(input.preflight?.ready) &&
    !preflightPendingBlocking &&
    !input.execBusy;

  const buttonEnabled = effectiveLiveMode ? canBroadcastLive : canExecuteDryRun;

  let disabledReason: string | null = null;
  if (!buttonEnabled) {
    if (input.execBusy) {
      disabledReason = effectiveLiveMode ? 'Live transaction in progress' : 'Paper dry-run in progress';
    } else if (!hasSimulation && input.simError) {
      disabledReason = input.simError;
    } else if (simPendingBlocking || (!hasSimulation && input.simLoading)) {
      disabledReason = 'Simulation in progress';
    } else if (!hasSimulation) {
      disabledReason = 'Awaiting simulation result';
    } else if (effectiveLiveMode) {
      if (input.emergencyPaused) disabledReason = 'Emergency kill switch is active';
      else if (!input.isAuthenticated) disabledReason = 'Google sign-in required for Live Mode';
      else if (!input.walletConnected) disabledReason = 'Connect wallet to sign Live transactions';
      else if (input.walletConnectionMethod === 'watch') {
        disabledReason = 'Read-only watch wallet cannot sign Live transactions';
      } else if (preflightPendingBlocking) disabledReason = 'Live pre-flight verification in progress';
      else if (!input.preflight?.ready) disabledReason = 'Live pre-flight checks not cleared';
    }
  }

  let trackerStage: ExecutionReadinessState['trackerStage'] = 'waiting';
  let trackerActiveStep: 0 | 1 | 2 | 3 = 0;

  if (input.simError || input.receiptStatus === 'failed') {
    trackerStage = 'failed';
    trackerActiveStep = 3;
  } else if (input.receiptStatus === 'confirmed' || input.receiptStatus === 'simulated') {
    trackerStage = 'done';
    trackerActiveStep = 3;
  } else if (input.execBusy) {
    trackerStage = 'executing';
    trackerActiveStep = 2;
  } else if (simPendingBlocking || (!hasSimulation && input.simLoading)) {
    trackerStage = 'simulating';
    trackerActiveStep = 1;
  } else if (hasSimulation) {
    trackerStage = 'ready';
    trackerActiveStep = 1;
  }

  return {
    effectiveLiveMode,
    simPendingBlocking,
    simRefreshingBackground,
    preflightPendingBlocking,
    preflightRefreshingBackground,
    canExecuteDryRun,
    canBroadcastLive,
    buttonEnabled,
    disabledReason,
    trackerStage,
    trackerActiveStep,
  };
}
