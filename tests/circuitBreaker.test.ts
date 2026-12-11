import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCircuitBreakers } from '../src/utils/circuitBreaker.ts';

const now = 1_000_000;

function baseState() {
  return {
    todayLiveLossUsd: 0,
    dailyLossLimitUsd: null,
    consecutiveReverts: 0,
    chainId: 'ethereum' as const,
    latestBlockTimestamp: now,
    currentGasGwei: 20,
    maxGasGwei: 40,
    now,
  };
}

test('trips the daily loss cap at the configured threshold', () => {
  const result = evaluateCircuitBreakers({
    ...baseState(),
    todayLiveLossUsd: 250,
    dailyLossLimitUsd: 250,
  });

  assert.equal(result.allowed, false);
  assert.equal(result.trippedRule, 'daily_loss_cap');
  assert.equal(result.autoTripKillSwitch, true);
});

test('starts a 180 second cooldown after three consecutive reverts', () => {
  const result = evaluateCircuitBreakers({
    ...baseState(),
    consecutiveReverts: 3,
    cooldownStartedAt: now - 20_000,
  });

  assert.equal(result.allowed, false);
  assert.equal(result.trippedRule, 'consecutive_reverts');
  assert.equal(result.cooldownRemainingSec, 160);
  assert.equal(result.autoTripKillSwitch, true);
});

test('allows execution after the revert cooldown expires', () => {
  const result = evaluateCircuitBreakers({
    ...baseState(),
    consecutiveReverts: 3,
    cooldownStartedAt: now - 181_000,
  });

  assert.equal(result.allowed, true);
  assert.equal(result.trippedRule, 'none');
  assert.equal(result.cooldownRemainingSec, 0);
});

test('uses the Ethereum and L2 stale-block limits', () => {
  const staleEthereum = evaluateCircuitBreakers({
    ...baseState(),
    latestBlockTimestamp: now - 15_001,
  });
  assert.equal(staleEthereum.trippedRule, 'stale_block');

  const staleArbitrum = evaluateCircuitBreakers({
    ...baseState(),
    chainId: 'arbitrum',
    latestBlockTimestamp: now - 6_001,
  });
  assert.equal(staleArbitrum.trippedRule, 'stale_block');

  const freshArbitrum = evaluateCircuitBreakers({
    ...baseState(),
    chainId: 'arbitrum',
    latestBlockTimestamp: now - 6_000,
  });
  assert.equal(freshArbitrum.allowed, true);
});

test('blocks gas above the configured ceiling', () => {
  const result = evaluateCircuitBreakers({
    ...baseState(),
    currentGasGwei: 40.01,
    maxGasGwei: 40,
  });

  assert.equal(result.allowed, false);
  assert.equal(result.trippedRule, 'gas_ceiling');
  assert.equal(result.autoTripKillSwitch, false);
});
