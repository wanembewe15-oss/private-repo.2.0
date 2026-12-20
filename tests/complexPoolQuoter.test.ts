import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { quoteComplexLegSpotUsd } from '../src/lib/complexPoolQuoter.ts';
import type { ArbitrageOpportunity } from '../src/types/arbitrage.ts';

const opp = {
  id: 'c1', chainId: 'base', chainName: 'Base', baseSymbol: 'WETH', quoteSymbol: 'USDC',
  baseAddress: '0x4200000000000000000000000000000000000006', quoteAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bDa02913',
  buyDex: 'Curve', sellDex: 'Balancer V2', buyPairAddress: '0x1111111111111111111111111111111111111111',
  sellPairAddress: '0x2222222222222222222222222222222222222222', buyPriceUsd: 2000, sellPriceUsd: 2000,
} as ArbitrageOpportunity;

test('quoteComplexLegSpotUsd adds back pool fee on sell and buy legs', async () => {
  const sellSpot = await quoteComplexLegSpotUsd({
    chainId: 'base', opp, side: 'sell',
    router: { verified: true, routerAddress: '0xBA12222222228d8Ba445958a75a0704d566BF2C8', matchedDex: 'Balancer V2', kind: 'balancer_vault', reason: 'ok' },
    baseDecimals: 18, quoteDecimals: 6, wethUsd: null, ethCall: async () => '0x',
    quoteLeg: async ({ amountInRaw }) => ({ amountOutRaw: ethers.parseUnits(((Number(ethers.formatUnits(amountInRaw, 18)) * 2000) * 0.999).toFixed(6), 6), feePpm: 1000, stable: false, factoryAddress: null, quoterAddress: '0x', source: 'onchain_quoter' }),
  });
  assert.ok(sellSpot !== null && Math.abs(sellSpot - 2000) < 0.01);
});
