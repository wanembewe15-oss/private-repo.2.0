import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArbitrageOpportunity } from '../src/types/arbitrage.ts';
import {
  L2_MIDCAP_PRIORITY_TOKENS,
  isL2MidCapOpportunity,
  prioritizeL2MidCapOpportunities,
} from '../src/lib/opportunityFilters.ts';

function makeOpp(overrides: Partial<ArbitrageOpportunity>): ArbitrageOpportunity {
  return {
    id: overrides.id ?? 'opp-1',
    chainId: overrides.chainId ?? 'base',
    chainIdNum: overrides.chainIdNum ?? 8453,
    chainName: overrides.chainName ?? 'Base',
    pair: overrides.pair ?? 'WETH/USDC',
    baseSymbol: overrides.baseSymbol ?? 'WETH',
    quoteSymbol: overrides.quoteSymbol ?? 'USDC',
    baseAddress: overrides.baseAddress ?? '0x4200000000000000000000000000000000000006',
    quoteAddress: overrides.quoteAddress ?? '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    buyDex: 'Aerodrome',
    sellDex: 'Uniswap V3',
    buyPairAddress: '',
    sellPairAddress: '',
    buyPriceUsd: 3000,
    sellPriceUsd: 3009,
    grossSpreadBps: 30,
    optimalBorrowUsd: 10000,
    flashLoanProvider: 'balancer_v2',
    flashLoanFeeBps: 0,
    flashLoanFeeUsd: 0,
    dexFeesUsd: 10,
    slippageImpactUsd: 2,
    estGasUsd: 0.25,
    netProfitUsd: 18,
    netRoiBps: 18,
    buyLiquidityUsd: 500000,
    sellLiquidityUsd: 500000,
    volume24hUsd: 1000000,
    status: 'estimated_profitable',
    blockNumber: 100,
    liquidityBlockHeight: 100,
    detectedAt: Date.now(),
    dataSource: 'live_dex',
    safetyNotes: [],
    ...overrides,
  };
}

test('identifies all L2 mid-cap priority tokens (AERO, cbBTC, ARB, GMX, wstETH, OP)', () => {
  for (const token of L2_MIDCAP_PRIORITY_TOKENS) {
    assert.equal(
      isL2MidCapOpportunity({ baseSymbol: token, quoteSymbol: 'USDC', pair: `${token}/USDC` }),
      true
    );
  }
  assert.equal(
    isL2MidCapOpportunity({ baseSymbol: 'WETH', quoteSymbol: 'USDC', pair: 'WETH/USDC' }),
    false
  );
});

test('L2 Mid-Cap Focus surfaces AERO, cbBTC, ARB, GMX, wstETH, OP pairs ahead of hyper-competitive WETH/USDC majors', () => {
  const majorHighNet = makeOpp({
    id: 'weth-usdc-arb',
    chainId: 'arbitrum',
    chainIdNum: 42161,
    pair: 'WETH/USDC',
    baseSymbol: 'WETH',
    quoteSymbol: 'USDC',
    netProfitUsd: 95,
  });
  const aeroOpp = makeOpp({
    id: 'aero-usdc',
    chainId: 'base',
    chainIdNum: 8453,
    pair: 'AERO/USDC',
    baseSymbol: 'AERO',
    quoteSymbol: 'USDC',
    netProfitUsd: 14,
  });
  const cbbtcOpp = makeOpp({
    id: 'cbbtc-usdc',
    chainId: 'base',
    chainIdNum: 8453,
    pair: 'cbBTC/USDC',
    baseSymbol: 'cbBTC',
    quoteSymbol: 'USDC',
    netProfitUsd: 21,
  });
  const arbOpp = makeOpp({
    id: 'arb-usdc',
    chainId: 'arbitrum',
    chainIdNum: 42161,
    pair: 'ARB/USDC',
    baseSymbol: 'ARB',
    quoteSymbol: 'USDC',
    netProfitUsd: 12,
  });
  const gmxOpp = makeOpp({
    id: 'gmx-weth',
    chainId: 'arbitrum',
    chainIdNum: 42161,
    pair: 'GMX/WETH',
    baseSymbol: 'GMX',
    quoteSymbol: 'WETH',
    netProfitUsd: 16,
  });
  const wstEthOpp = makeOpp({
    id: 'wsteth-weth',
    chainId: 'optimism',
    chainIdNum: 10,
    pair: 'wstETH/WETH',
    baseSymbol: 'wstETH',
    quoteSymbol: 'WETH',
    netProfitUsd: 11,
  });
  const opOpp = makeOpp({
    id: 'op-usdc',
    chainId: 'optimism',
    chainIdNum: 10,
    pair: 'OP/USDC',
    baseSymbol: 'OP',
    quoteSymbol: 'USDC',
    netProfitUsd: 9,
  });

  const sorted = prioritizeL2MidCapOpportunities([
    majorHighNet,
    opOpp,
    aeroOpp,
    gmxOpp,
    arbOpp,
    wstEthOpp,
    cbbtcOpp,
  ]);

  // All 6 L2 mid-cap pairs appear strictly ahead of WETH/USDC regardless of raw major-pair net profit
  const majorIndex = sorted.findIndex((o) => o.id === 'weth-usdc-arb');
  assert.equal(majorIndex, 6);
  assert.deepEqual(
    sorted.slice(0, 6).map((o) => o.id),
    ['cbbtc-usdc', 'gmx-weth', 'aero-usdc', 'arb-usdc', 'wsteth-weth', 'op-usdc']
  );
});
