import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateBacktestCostAdjustments,
  DEFAULT_BACKTEST_COST_MODEL,
  normalizeBacktestCostModel,
} from '../src/utils/backtestCostModel.ts';

test('normalizes omitted costs and rejects invalid cost-model values', () => {
  assert.deepEqual(normalizeBacktestCostModel(undefined), DEFAULT_BACKTEST_COST_MODEL);
  assert.equal(normalizeBacktestCostModel({ ...DEFAULT_BACKTEST_COST_MODEL, failedTxGasPct: 101 }), null);
  assert.equal(normalizeBacktestCostModel({ ...DEFAULT_BACKTEST_COST_MODEL, peakPriorityFeeMultiplier: 0.5 }), null);
});

test('computes expected gas, competition, and latency cost adjustments', () => {
  const adjustments = calculateBacktestCostAdjustments({
    grossUsd: 100,
    gasUsd: 10,
    maxBorrowUsd: 50_000,
    priorityFeeShare: 0.2,
    costModel: {
      failedTxGasPct: 10,
      competitionRatePct: 25,
      latencyDriftBps: 2,
      peakPriorityFeeMultiplier: 2,
    },
  });
  assert.equal(adjustments.adjustedGasUsd, 12);
  assert.ok(Math.abs(adjustments.failedTxGasUsd - 1.2) < 1e-10);
  assert.equal(adjustments.competitionCostUsd, 25);
  assert.equal(adjustments.latencyDriftUsd, 10);
});
