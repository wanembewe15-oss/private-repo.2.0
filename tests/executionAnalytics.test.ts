import test from 'node:test';
import assert from 'node:assert/strict';
import type { ContractExecutionRecord } from '../src/types/arbitrage.ts';
import {
  buildDailyPerformanceSeries,
  buildDailyPnlMap,
} from '../src/lib/executionAnalytics.ts';

function execution(
  id: string,
  dataSource: 'live_dex' | 'demo',
  netPnlUsd: number
): ContractExecutionRecord {
  return {
    id,
    chainId: 'ethereum',
    chainIdNum: 1,
    chainName: 'Ethereum',
    pair: 'WETH/USDC',
    route: 'DEX A -> DEX B',
    flashLoanProvider: 'aave_v3',
    targetContract: `0x${'1'.repeat(40)}`,
    calldataHex: '0x',
    borrowUsd: 10_000,
    expectedNetProfitUsd: netPnlUsd,
    netPnlUsd,
    estimatedGasUnits: 210_000,
    maxFeePerGasGwei: 1,
    maxPriorityFeeGwei: 0.1,
    status: 'confirmed',
    mode: 'onchain',
    detail: 'test',
    dataSource,
    createdAt: Date.UTC(2026, 0, 15, 12),
    executedAt: Date.UTC(2026, 0, 15, 12),
  };
}

test('demo execution records never contribute to live profit analytics', () => {
  const records = [
    execution('live-record', 'live_dex', 12),
    execution('demo-record', 'demo', 500),
  ];

  const dailyPnl = buildDailyPnlMap(records, 'real_time');
  assert.equal(dailyPnl.size, 1);
  assert.equal([...dailyPnl.values()][0].pnlUsd, 12);

  const performance = buildDailyPerformanceSeries({
    executions: records,
    scope: 'live',
    timeframe: 'all',
    nowMs: Date.UTC(2026, 0, 15, 12),
  });
  assert.equal(performance.totalNetPnlUsd, 12);
  assert.equal(performance.totalTrades, 1);
});
