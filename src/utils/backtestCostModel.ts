import type { BacktestCostModel } from '../types/arbitrage.ts';

export const DEFAULT_BACKTEST_COST_MODEL: BacktestCostModel = {
  failedTxGasPct: 0,
  competitionRatePct: 0,
  latencyDriftBps: 0.6,
  peakPriorityFeeMultiplier: 1.5,
};

export const REALISTIC_BACKTEST_COST_MODEL: BacktestCostModel = {
  failedTxGasPct: 8,
  competitionRatePct: 18,
  latencyDriftBps: 1.8,
  peakPriorityFeeMultiplier: 1.5,
};

export interface BacktestCostStatus {
  activeCount: number;
  totalCount: number;
  missingCount: number;
  allActive: boolean;
  missingLabels: string[];
}

export function getBacktestCostStatus(
  costs: readonly boolean[],
  costModel: BacktestCostModel
): BacktestCostStatus {
  const checks: Array<{ active: boolean; label: string }> = [
    { active: Boolean(costs[0]) && costModel.failedTxGasPct > 0, label: 'Failed-transaction gas' },
    { active: Boolean(costs[1]) && costModel.competitionRatePct > 0, label: 'Bot competition' },
    { active: Boolean(costs[2]) && costModel.latencyDriftBps > 0, label: 'Latency drift' },
    { active: Boolean(costs[3]) && costModel.peakPriorityFeeMultiplier > 1, label: 'Priority fees' },
  ];
  const missingLabels = checks.filter((c) => !c.active).map((c) => c.label);
  const activeCount = checks.length - missingLabels.length;
  return {
    activeCount,
    totalCount: checks.length,
    missingCount: missingLabels.length,
    allActive: missingLabels.length === 0,
    missingLabels,
  };
}

export function turnAllBacktestCostsOn(
  currentModel: BacktestCostModel,
  empiricalModel?: Partial<BacktestCostModel>
): { costs: [boolean, boolean, boolean, boolean]; costModel: BacktestCostModel } {
  const pickPositive = (cur: number, emp: number | undefined, fallback: number, minThreshold = 0) => {
    if (Number.isFinite(cur) && cur > minThreshold) return cur;
    if (typeof emp === 'number' && Number.isFinite(emp) && emp > minThreshold) return emp;
    return fallback;
  };

  return {
    costs: [true, true, true, true],
    costModel: {
      failedTxGasPct: pickPositive(
        currentModel.failedTxGasPct,
        empiricalModel?.failedTxGasPct,
        REALISTIC_BACKTEST_COST_MODEL.failedTxGasPct
      ),
      competitionRatePct: pickPositive(
        currentModel.competitionRatePct,
        empiricalModel?.competitionRatePct,
        REALISTIC_BACKTEST_COST_MODEL.competitionRatePct
      ),
      latencyDriftBps: pickPositive(
        currentModel.latencyDriftBps,
        empiricalModel?.latencyDriftBps,
        REALISTIC_BACKTEST_COST_MODEL.latencyDriftBps
      ),
      peakPriorityFeeMultiplier: pickPositive(
        currentModel.peakPriorityFeeMultiplier,
        empiricalModel?.peakPriorityFeeMultiplier,
        REALISTIC_BACKTEST_COST_MODEL.peakPriorityFeeMultiplier,
        1
      ),
    },
  };
}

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
