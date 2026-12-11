import type { BacktestCostModel } from '../types/arbitrage.ts';

export const DEFAULT_BACKTEST_COST_MODEL: BacktestCostModel = {
  failedTxGasPct: 0,
  competitionRatePct: 0,
  latencyDriftBps: 0.6,
  peakPriorityFeeMultiplier: 1.5,
};

export function normalizeBacktestCostModel(value: unknown): BacktestCostModel | null {
  if (value === undefined || value === null) return { ...DEFAULT_BACKTEST_COST_MODEL };
  if (typeof value !== 'object' || Array.isArray(value)) return null;

  const model = value as Record<string, unknown>;
  const normalized = {
    failedTxGasPct: model.failedTxGasPct,
    competitionRatePct: model.competitionRatePct,
    latencyDriftBps: model.latencyDriftBps,
    peakPriorityFeeMultiplier: model.peakPriorityFeeMultiplier,
  };
  const values = Object.values(normalized);
  if (!values.every((item) => typeof item === 'number' && Number.isFinite(item))) return null;

  const costModel = normalized as BacktestCostModel;
  if (
    costModel.failedTxGasPct < 0 ||
    costModel.failedTxGasPct > 100 ||
    costModel.competitionRatePct < 0 ||
    costModel.competitionRatePct > 100 ||
    costModel.latencyDriftBps < 0 ||
    costModel.latencyDriftBps > 1000 ||
    costModel.peakPriorityFeeMultiplier < 1 ||
    costModel.peakPriorityFeeMultiplier > 10
  ) {
    return null;
  }

  return costModel;
}

export function calculateBacktestCostAdjustments(params: {
  grossUsd: number;
  gasUsd: number;
  maxBorrowUsd: number;
  priorityFeeShare: number;
  costModel: BacktestCostModel;
}) {
  const { grossUsd, gasUsd, maxBorrowUsd, costModel } = params;
  const priorityFeeShare = Math.min(1, Math.max(0, params.priorityFeeShare));
  const adjustedGasUsd =
    gasUsd * (1 + priorityFeeShare * (costModel.peakPriorityFeeMultiplier - 1));

  return {
    adjustedGasUsd,
    failedTxGasUsd: adjustedGasUsd * (costModel.failedTxGasPct / 100),
    competitionCostUsd: Math.max(0, grossUsd) * (costModel.competitionRatePct / 100),
    latencyDriftUsd: maxBorrowUsd * (costModel.latencyDriftBps / 10_000),
  };
}
