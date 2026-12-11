import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAutoSweep } from '../src/utils/autoSweepRule.ts';

const readyParams = {
  enabled: true,
  asset: 'ETH' as const,
  executorBalanceUsd: 500,
  executorBalanceNative: 0.2,
  minThresholdUsd: 250,
  estimatedSweepGasUsd: 10,
  isLiveMode: true,
  emergencyPaused: false,
};

test('triggers only when enabled in live mode and above threshold with efficient gas', () => {
  assert.deepEqual(evaluateAutoSweep(readyParams), {
    shouldTrigger: true,
    reason: 'Ready to sweep ETH',
    sweepAmountNative: 0.2,
    estimatedNetAfterGasUsd: 490,
  });
});

test('allows an exact threshold balance and gas ratio boundary', () => {
  const result = evaluateAutoSweep({
    ...readyParams,
    executorBalanceUsd: 250,
    executorBalanceNative: 0.1,
    minThresholdUsd: 250,
    estimatedSweepGasUsd: 12.5,
  });
  assert.equal(result.shouldTrigger, true);
});

test('blocks simulation, kill switch, disabled, and below-threshold cases', () => {
  assert.equal(evaluateAutoSweep({ ...readyParams, isLiveMode: false }).shouldTrigger, false);
  assert.equal(evaluateAutoSweep({ ...readyParams, emergencyPaused: true }).shouldTrigger, false);
  assert.equal(evaluateAutoSweep({ ...readyParams, enabled: false }).shouldTrigger, false);
  assert.equal(
    evaluateAutoSweep({ ...readyParams, executorBalanceUsd: 249 }).shouldTrigger,
    false
  );
});

test('rejects gas above the default five-percent ratio and invalid values', () => {
  const highGas = evaluateAutoSweep({ ...readyParams, estimatedSweepGasUsd: 25.01 });
  assert.equal(highGas.shouldTrigger, false);
  assert.equal(highGas.estimatedNetAfterGasUsd, 474.99);
  assert.equal(
    evaluateAutoSweep({ ...readyParams, executorBalanceNative: Number.NaN }).shouldTrigger,
    false
  );
});

test('supports USDC and an explicitly configured gas ratio', () => {
  const result = evaluateAutoSweep({
    ...readyParams,
    asset: 'USDC',
    executorBalanceNative: 500,
    estimatedSweepGasUsd: 30,
    maxGasRatioPct: 0.1,
  });
  assert.equal(result.shouldTrigger, true);
  assert.equal(result.sweepAmountNative, 500);
});
