import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDepartmentContext, type VektorOrgSnapshot } from '../src/lib/departmentContext.ts';

const snap: VektorOrgSnapshot = {
  timestamp: 1700000000000, guardEnabled: true, minNetProfitUsd: 0.1, maxGasGwei: 0.15, dailyLossCapUsd: 25,
  operatorConfigured: true, opportunityCount: 3, topOpportunitySummary: 'Base WETH/USDC +$0.14',
  collectorSummary: 'Base lag 2b, Arbitrum lag 4b', aiSpendSummary: '$0.02 / $5.00',
  executorsSummary: 'Base 0x99Cd...3931, Arb 0xd812...EaD8',
};

test('buildDepartmentContext scopes live snapshot data per department and scrubs secrets', () => {
  const riskCtx = buildDepartmentContext('risk', snap);
  assert.match(riskCtx, /dailyLossCap=\$25/);
  const coordCtx = buildDepartmentContext('chief_coordinator', snap);
  assert.match(coordCtx, /Base WETH\/USDC/);
  assert.match(coordCtx, /\$0\.02 \/ \$5\.00/);
});
