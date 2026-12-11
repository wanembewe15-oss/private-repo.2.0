import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyExecutionBottleneck,
  summarizeBottleneckStats,
  type BottleneckTrade,
} from '../src/utils/bottleneckTagger.ts';

function trade(overrides: Partial<BottleneckTrade> = {}): BottleneckTrade {
  return {
    status: 'confirmed',
    mode: 'onchain',
    detail: 'Transaction confirmed.',
    expectedNetProfitUsd: 20,
    netPnlUsd: 20,
    gasPaidUsd: 2,
    estimatedGasUsd: 2,
    expectedSlippageUsd: 2,
    blockAgeAtExecution: 0,
    ...overrides,
  };
}

test('classifies explicit front-run and slippage revert reasons', () => {
  assert.equal(
    classifyExecutionBottleneck(trade({ status: 'failed', detail: 'Sandwich attack reverted the route.' })),
    'Frontrun'
  );
  assert.equal(
    classifyExecutionBottleneck(trade({ status: 'failed', detail: 'Slippage exceeded minimum output.' })),
    'Slippage'
  );
});

test('classifies gas overrun, slippage variance, and delayed blocks', () => {
  assert.equal(classifyExecutionBottleneck(trade({ gasPaidUsd: 3, estimatedGasUsd: 2 })), 'Gas spike');
  assert.equal(
    classifyExecutionBottleneck(trade({ expectedSlippageUsd: 2, actualSlippageUsd: 5 })),
    'Slippage'
  );
  assert.equal(
    classifyExecutionBottleneck(trade({ expectedSlippageUsd: 2, netPnlUsd: 12 })),
    'Slippage'
  );
  assert.equal(classifyExecutionBottleneck(trade({ blockAgeAtExecution: 2 })), 'Frontrun');
});

test('summarizes rates over settled trades and ignores queued or waiting entries', () => {
  const stats = summarizeBottleneckStats([
    trade({ status: 'failed', detail: 'Front-run detected.' }),
    trade({ status: 'failed', detail: 'Slippage exceeded.' }),
    trade({ gasPaidUsd: 3, estimatedGasUsd: 2 }),
    trade(),
    trade({ status: 'waiting', mode: 'queued', detail: 'Front-run pending.' }),
  ]);

  assert.deepEqual(stats, {
    frontrunRatePct: 25,
    slippageRatePct: 25,
    gasSpikeRatePct: 25,
    totalAnalyzed: 4,
  });
});
