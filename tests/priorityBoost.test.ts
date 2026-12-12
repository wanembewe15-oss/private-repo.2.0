import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildL2ExecutionGasPlan,
  isL2PriorityBoostChain,
} from '../src/lib/priorityBoost.ts';

test('applies 1.0x / 1.25x / 1.5x L2 priority boosts monotonically for Base (8453) and Arbitrum One (42161)', () => {
  for (const chainIdNum of [8453, 42161]) {
    assert.equal(isL2PriorityBoostChain(chainIdNum), true);

    const normal = buildL2ExecutionGasPlan({
      chainIdNum,
      baseFeeGwei: 0.05,
      suggestedPriorityFeeGwei: 0.01,
      estimatedGasUnits: 350_000,
      nativePriceUsd: 3000,
      requestedBoost: 1,
      maxGasGwei: 2,
      preGasProfitUsd: 15,
      minProfitUsd: 1,
    });
    const fast = buildL2ExecutionGasPlan({
      chainIdNum,
      baseFeeGwei: 0.05,
      suggestedPriorityFeeGwei: 0.01,
      estimatedGasUnits: 350_000,
      nativePriceUsd: 3000,
      requestedBoost: 1.25,
      maxGasGwei: 2,
      preGasProfitUsd: 15,
      minProfitUsd: 1,
    });
    const aggressive = buildL2ExecutionGasPlan({
      chainIdNum,
      baseFeeGwei: 0.05,
      suggestedPriorityFeeGwei: 0.01,
      estimatedGasUnits: 350_000,
      nativePriceUsd: 3000,
      requestedBoost: 1.5,
      maxGasGwei: 2,
      preGasProfitUsd: 15,
      minProfitUsd: 1,
    });

    assert.equal(normal.allowed, true);
    assert.equal(fast.allowed, true);
    assert.equal(aggressive.allowed, true);
    assert.ok(fast.maxPriorityFeePerGasGwei > normal.maxPriorityFeePerGasGwei);
    assert.ok(aggressive.maxPriorityFeePerGasGwei > fast.maxPriorityFeePerGasGwei);
    assert.ok(aggressive.maxPriorityFeePerGasGwei > aggressive.basePriorityFloorGwei);
  }
});

test('strictly clamps L2 priority boost to maxGasGwei and blocks when baseFee exceeds maxGasGwei', () => {
  const clamped = buildL2ExecutionGasPlan({
    chainIdNum: 8453,
    baseFeeGwei: 0.4,
    suggestedPriorityFeeGwei: 0.3,
    estimatedGasUnits: 350_000,
    nativePriceUsd: 3000,
    requestedBoost: 1.5,
    maxGasGwei: 0.5,
    preGasProfitUsd: 25,
    minProfitUsd: 1,
  });

  assert.equal(clamped.allowed, true);
  assert.equal(clamped.boostWasCapped, true);
  assert.equal(clamped.capReason, 'max_gas_ceiling');
  assert.ok(clamped.totalEffectiveGasGwei <= 0.5 + 1e-9);
  assert.ok(clamped.maxFeePerGasGwei <= 0.5 + 1e-9);

  const blocked = buildL2ExecutionGasPlan({
    chainIdNum: 42161,
    baseFeeGwei: 0.75,
    suggestedPriorityFeeGwei: 0.05,
    estimatedGasUnits: 350_000,
    nativePriceUsd: 3000,
    requestedBoost: 1.5,
    maxGasGwei: 0.5,
    preGasProfitUsd: 25,
    minProfitUsd: 1,
  });

  assert.equal(blocked.allowed, false);
  assert.equal(blocked.withinGasCeiling, false);
  assert.equal(blocked.capReason, 'base_exceeds_max_gas');
});

test('never overpays priority gas if it violates netProfitAfterBoost >= minProfitUsd', () => {
  // High gas scenario where 1.5x boost would push netProfitAfterBoost below $5 floor
  const plan = buildL2ExecutionGasPlan({
    chainIdNum: 8453,
    baseFeeGwei: 1.0,
    suggestedPriorityFeeGwei: 2.0,
    estimatedGasUnits: 500_000,
    nativePriceUsd: 3000,
    requestedBoost: 1.5,
    maxGasGwei: 20,
    preGasProfitUsd: 8.0,
    minProfitUsd: 5.0,
  });

  assert.equal(plan.boostWasCapped, true);
  assert.equal(plan.capReason, 'min_profit_floor');
  assert.ok(plan.netProfitAfterBoostUsd >= 5.0 - 1e-6);
  assert.equal(plan.allowed, true);

  // When even baseFee alone leaves net profit below minProfitUsd, allowed must be false
  const unprofitable = buildL2ExecutionGasPlan({
    chainIdNum: 42161,
    baseFeeGwei: 3.0,
    suggestedPriorityFeeGwei: 0.5,
    estimatedGasUnits: 500_000,
    nativePriceUsd: 3000,
    requestedBoost: 1.5,
    maxGasGwei: 20,
    preGasProfitUsd: 4.0,
    minProfitUsd: 2.0,
  });

  assert.equal(unprofitable.allowed, false);
  assert.equal(unprofitable.withinProfitFloor, false);
});
