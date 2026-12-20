import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyUnverifiedReason, sweepCachedRoutesOnChain } from '../src/lib/periodicSweep.ts';
import type { ArbitrageOpportunity } from '../src/types/arbitrage.ts';

const baseOpp = (over: Partial<ArbitrageOpportunity> = {}): ArbitrageOpportunity =>
  ({
    id: 'o1', chainId: 'base', chainName: 'Base', buyDex: 'Uniswap V3', sellDex: 'Aerodrome',
    buyPriceUsd: 2000, sellPriceUsd: 2010, buyLiquidityUsd: 1e6, sellLiquidityUsd: 1e6,
    estGasUsd: 0.05, flashLoanProvider: 'uniswap_v3', dataSource: 'live_dex',
    baseAddress: '0x4200000000000000000000000000000000000006', quoteAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bDa02913',
    status: 'estimated_profitable', validationStage: 'estimated_profitable', blockNumber: 100,
    ...over,
  }) as ArbitrageOpportunity;

test('classifyUnverifiedReason distinguishes unwatched chains, unsupported venues, and verified rows', () => {
  assert.equal(classifyUnverifiedReason(baseOpp({ verifiedBy: 'periodic_requote' })), undefined);
  assert.match(classifyUnverifiedReason(baseOpp({ chainId: 'ethereum', chainName: 'Ethereum' })) ?? '', /not watched/);
  assert.match(classifyUnverifiedReason(baseOpp({ buyDex: 'Curve' })) ?? '', /Fork Sim/);
});

test('sweepCachedRoutesOnChain re-reads Base/Arbitrum routes and stamps periodic_requote', async () => {
  const out: ArbitrageOpportunity[] = [];
  const count = await sweepCachedRoutesOnChain({
    opportunities: [baseOpp(), baseOpp({ id: 'eth1', chainId: 'ethereum', chainName: 'Ethereum' })],
    getChainHead: () => 105,
    readLegPrice: async (_c, _o, side) => (side === 'buy' ? 2001 : 2012),
    evaluate: () => ({
      grossSpreadBps: 55, optimalBorrowUsd: 5000, flashLoanFeeBps: 0, flashLoanFeeUsd: 0,
      dexFeesUsd: 1, slippageImpactUsd: 1, netProfitUsd: 10, netRoiBps: 20,
      status: 'estimated_profitable', validationStage: 'estimated_profitable', safetyNotes: [],
    }),
    onVerified: (u) => out.push(u),
  });
  assert.equal(count, 1);
  assert.equal(out[0].verifiedBy, 'periodic_requote');
  assert.equal(out[0].verifiedAtBlock, 105);
});
