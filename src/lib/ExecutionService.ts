import { resolveEffectiveExecutionMode, type ExecutionMode } from './executionPolicy.ts';
import {
  computeTradeExecutionReadiness,
  type ExecutionReadinessInput,
  type ExecutionReadinessState,
} from './executionReadiness.ts';
import { executeArbitrageTransaction, type ExecutionReceipt } from '../utils/wallet.ts';

export type ExecutionStage = ExecutionReadinessState['trackerStage'];

export interface TradeButtonEvaluation {
  effectiveLiveMode: boolean;
  walletConnected: boolean;
  hasSignerWallet: boolean;
  canExecuteDryRun: boolean;
  canBroadcastLive: boolean;
  buttonEnabled: boolean;
  disabledReason: string | null;
  stage: ExecutionStage;
}

export interface ExecutionTransitionEvent {
  context: string;
  previousStage: ExecutionStage | null;
  nextStage: ExecutionStage;
  evaluation: TradeButtonEvaluation;
  timestamp: number;
}

export class ExecutionService {
  private lastStageByContext = new Map<string, ExecutionStage>();
  private lastSummaryKeyByContext = new Map<string, string>();

  evaluateReadiness(input: ExecutionReadinessInput): ExecutionReadinessState & TradeButtonEvaluation {
    const modeResolution = resolveEffectiveExecutionMode(
      input.liveExecutionEnabled,
      input.executionMode
    );
    const readiness = computeTradeExecutionReadiness({
      ...input,
      executionMode: modeResolution.mode,
      liveExecutionEnabled: modeResolution.effectiveLive,
    });
    const hasSignerWallet =
      Boolean(input.walletConnected) && input.walletConnectionMethod !== 'watch';

    return {
      ...readiness,
      effectiveLiveMode: modeResolution.effectiveLive,
      walletConnected: Boolean(input.walletConnected),
      hasSignerWallet,
      stage: readiness.trackerStage,
    };
  }

  evaluateBatchReadiness(params: {
    executionMode: ExecutionMode;
    liveExecutionEnabled: boolean;
    emergencyPaused: boolean;
    isAuthenticated: boolean;
    walletConnected: boolean;
    walletConnectionMethod?: 'injected' | 'walletconnect' | 'watch' | null;
    hasBatchSim: boolean;
    batchCalldataEncoded: boolean;
    supportsBatchMethod: boolean;
    simLoading: boolean;
    preflightReady: boolean;
    preflightLoading: boolean;
    execBusy: boolean;
    simError: string | null;
    receiptStatus?: 'confirmed' | 'simulated' | 'failed' | null;
  }): TradeButtonEvaluation {
    const modeResolution = resolveEffectiveExecutionMode(
      params.liveExecutionEnabled,
      params.executionMode
    );
    const effectiveLiveMode = modeResolution.effectiveLive;
    const walletConnected = Boolean(params.walletConnected);
    const hasSignerWallet = walletConnected && params.walletConnectionMethod !== 'watch';

    const canExecuteDryRun =
      params.hasBatchSim && !params.simLoading && !params.execBusy;

    const canBroadcastLive =
      effectiveLiveMode &&
      !params.emergencyPaused &&
      params.isAuthenticated &&
      hasSignerWallet &&
      params.hasBatchSim &&
      params.batchCalldataEncoded &&
      params.supportsBatchMethod &&
      params.preflightReady &&
      !params.preflightLoading &&
      !params.simLoading &&
      !params.execBusy;

    const buttonEnabled = effectiveLiveMode ? canBroadcastLive : canExecuteDryRun;

    let stage: ExecutionStage = 'waiting';
    if (params.simError || params.receiptStatus === 'failed') {
      stage = 'failed';
    } else if (params.receiptStatus === 'confirmed' || params.receiptStatus === 'simulated') {
      stage = 'done';
    } else if (params.execBusy) {
      stage = 'executing';
    } else if (params.simLoading && !params.hasBatchSim) {
      stage = 'simulating';
    } else if (params.hasBatchSim) {
      stage = 'ready';
    } else if (params.simLoading) {
      stage = 'simulating';
    }

    let disabledReason: string | null = null;
    if (!buttonEnabled) {
      if (params.execBusy) disabledReason = 'Batch transaction in progress';
      else if (params.simError && !params.hasBatchSim) disabledReason = params.simError;
      else if (params.simLoading) disabledReason = 'Batch simulation in progress';
      else if (!params.hasBatchSim) disabledReason = 'Awaiting batch simulation';
      else if (effectiveLiveMode) {
        if (params.emergencyPaused) disabledReason = 'Emergency kill switch is active';
        else if (!params.isAuthenticated) disabledReason = 'Google sign-in required for Live Mode';
        else if (!walletConnected) disabledReason = 'Connect signer wallet for Live Mode';
        else if (!hasSignerWallet) disabledReason = 'Read-only watch wallet cannot sign';
        else if (!params.batchCalldataEncoded) disabledReason = 'Batch calldata not encoded';
        else if (!params.supportsBatchMethod) disabledReason = 'Executor lacks batch method';
        else if (params.preflightLoading) disabledReason = 'Batch pre-flight in progress';
        else if (!params.preflightReady) disabledReason = 'Batch pre-flight checks not cleared';
      }
    }

    return {
      effectiveLiveMode,
      walletConnected,
      hasSignerWallet,
      canExecuteDryRun,
      canBroadcastLive,
      buttonEnabled,
      disabledReason,
      stage,
    };
  }

  traceTransition(
    context: string,
    evaluation: TradeButtonEvaluation,
    extra: Record<string, unknown> = {}
  ): ExecutionTransitionEvent | null {
    const previousStage = this.lastStageByContext.get(context) ?? null;
    const summaryKey = [
      evaluation.stage,
      evaluation.effectiveLiveMode,
      evaluation.walletConnected,
      evaluation.hasSignerWallet,
      evaluation.canExecuteDryRun,
      evaluation.canBroadcastLive,
      evaluation.buttonEnabled,
      evaluation.disabledReason ?? '',
      extra.opportunityId ?? '',
    ].join('|');

    const prevSummary = this.lastSummaryKeyByContext.get(context);
    if (prevSummary === summaryKey) {
      return null;
    }

    this.lastStageByContext.set(context, evaluation.stage);
    this.lastSummaryKeyByContext.set(context, summaryKey);

    const event: ExecutionTransitionEvent = {
      context,
      previousStage,
      nextStage: evaluation.stage,
      evaluation,
      timestamp: Date.now(),
    };

    if (previousStage !== evaluation.stage) {
      console.info(
        `[ExecutionService][${context}] state transition: ${previousStage ?? 'init'} -> ${evaluation.stage}`,
        {
          effectiveLiveMode: evaluation.effectiveLiveMode,
          walletConnected: evaluation.walletConnected,
          hasSignerWallet: evaluation.hasSignerWallet,
          canExecuteDryRun: evaluation.canExecuteDryRun,
          canBroadcastLive: evaluation.canBroadcastLive,
          buttonEnabled: evaluation.buttonEnabled,
          disabledReason: evaluation.disabledReason,
          ...extra,
        }
      );
    } else {
      console.info(
        `[ExecutionService][${context}] readiness evaluated (${evaluation.stage})`,
        {
          effectiveLiveMode: evaluation.effectiveLiveMode,
          walletConnected: evaluation.walletConnected,
          hasSignerWallet: evaluation.hasSignerWallet,
          canExecuteDryRun: evaluation.canExecuteDryRun,
          canBroadcastLive: evaluation.canBroadcastLive,
          buttonEnabled: evaluation.buttonEnabled,
          disabledReason: evaluation.disabledReason,
          ...extra,
        }
      );
    }

    return event;
  }

  clearContext(context: string): void {
    this.lastStageByContext.delete(context);
    this.lastSummaryKeyByContext.delete(context);
  }

  async executeTrade(
    context: string,
    params: Parameters<typeof executeArbitrageTransaction>[0]
  ): Promise<ExecutionReceipt> {
    console.info(`[ExecutionService][${context}] executeTrade requested`, {
      chainId: params.chainId,
      dryRunOnly: params.dryRunOnly,
      targetContract: params.targetContract,
    });
    const receipt = await executeArbitrageTransaction(params);
    console.info(`[ExecutionService][${context}] executeTrade completed`, {
      mode: receipt.mode,
      status: receipt.status,
      blockNumber: receipt.blockNumber,
      detail: receipt.detail,
    });
    return receipt;
  }
}

export const executionService = new ExecutionService();
