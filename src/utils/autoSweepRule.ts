export interface AutoSweepParams {
  enabled: boolean;
  asset: 'ETH' | 'USDC';
  executorBalanceUsd: number;
  executorBalanceNative: number;
  minThresholdUsd: number;
  estimatedSweepGasUsd: number;
  maxGasRatioPct?: number;
  isLiveMode: boolean;
  emergencyPaused: boolean;
}

export interface AutoSweepEvaluation {
  shouldTrigger: boolean;
  reason: string;
  sweepAmountNative: number;
  estimatedNetAfterGasUsd: number;
}

export function evaluateAutoSweep(params: AutoSweepParams): AutoSweepEvaluation {
  const {
    enabled,
    asset,
    executorBalanceUsd,
    executorBalanceNative,
    minThresholdUsd,
    estimatedSweepGasUsd,
    maxGasRatioPct = 0.05,
    isLiveMode,
    emergencyPaused,
  } = params;
  const hasValidAmounts =
    Number.isFinite(executorBalanceUsd) &&
    executorBalanceUsd >= 0 &&
    Number.isFinite(executorBalanceNative) &&
    executorBalanceNative > 0 &&
    Number.isFinite(minThresholdUsd) &&
    minThresholdUsd >= 0 &&
    Number.isFinite(estimatedSweepGasUsd) &&
    estimatedSweepGasUsd >= 0 &&
    Number.isFinite(maxGasRatioPct) &&
    maxGasRatioPct >= 0;
  const estimatedNetAfterGasUsd =
    Number.isFinite(executorBalanceUsd) && Number.isFinite(estimatedSweepGasUsd)
      ? executorBalanceUsd - estimatedSweepGasUsd
      : 0;
  const result = (
    shouldTrigger: boolean,
    reason: string
  ): AutoSweepEvaluation => ({
    shouldTrigger,
    reason,
    sweepAmountNative: shouldTrigger ? executorBalanceNative : 0,
    estimatedNetAfterGasUsd,
  });

  if (!hasValidAmounts || (asset !== 'ETH' && asset !== 'USDC')) {
    return result(false, 'Invalid sweep balance or cost estimate');
  }
  if (!enabled) return result(false, 'Auto-sweep is disabled');
  if (!isLiveMode) return result(false, 'Live mode is required');
  if (emergencyPaused) return result(false, 'Paused by kill switch');
  if (executorBalanceUsd < minThresholdUsd) {
    return result(false, 'Executor balance is below the sweep threshold');
  }
  if (estimatedSweepGasUsd > executorBalanceUsd * maxGasRatioPct) {
    return result(false, 'Estimated sweep gas exceeds the configured profit ratio');
  }

  return result(true, `Ready to sweep ${asset}`);
}
