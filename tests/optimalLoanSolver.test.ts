import assert from 'node:assert/strict';
import test from 'node:test';
import {
  selectOptimalFlashLoanProvider,
  solveOptimalLoanSize,
} from '../src/utils/optimalLoanSolver.ts';

test('solves a positive net-profit optimum and reports estimated costs', () => {
  const solution = solveOptimalLoanSize({
    spreadBps: 400,
    buyPoolLiquidityUsd: 100_000,
    sellPoolLiquidityUsd: 100_000,
    lenderFeeBps: 0,
    availableLenderLiquidityUsd: 1_000_000,
    gasCostUsd: 1,
  });

  assert.equal(solution.optimalLoanUsd, 2_000);
  assert.equal(solution.expectedGrossUsd, 80);
  assert.equal(solution.expectedFeesUsd, 41);
  assert.equal(solution.expectedNetUsd, 39);
  assert.equal(solution.priceImpactBps, 200);
  assert.equal(solution.lenderUsed, 'Balancer V2');
});

test('caps the optimum at the limiting pool-depth bound', () => {
  const solution = solveOptimalLoanSize({
    spreadBps: 10_000,
    buyPoolLiquidityUsd: 10_000,
    sellPoolLiquidityUsd: 20_000,
    lenderFeeBps: 5,
    availableLenderLiquidityUsd: 1_000_000,
    gasCostUsd: 0,
  });

  assert.equal(solution.optimalLoanUsd, 1_500);
  assert.equal(solution.cappedBy, 'pool_depth');
});

test('caps the optimum at available lender liquidity', () => {
  const solution = solveOptimalLoanSize({
    spreadBps: 10_000,
    buyPoolLiquidityUsd: 100_000,
    sellPoolLiquidityUsd: 100_000,
    lenderFeeBps: 5,
    availableLenderLiquidityUsd: 750,
    gasCostUsd: 0,
  });

  assert.equal(solution.optimalLoanUsd, 750);
  assert.equal(solution.cappedBy, 'lender_liquidity');
  assert.equal(solution.lenderUsed, 'Aave V3');
});

test('returns no recommended loan when every candidate is unprofitable', () => {
  const solution = solveOptimalLoanSize({
    spreadBps: 5,
    buyPoolLiquidityUsd: 100_000,
    sellPoolLiquidityUsd: 100_000,
    lenderFeeBps: 5,
    availableLenderLiquidityUsd: 50_000,
    gasCostUsd: 2,
  });

  assert.equal(solution.optimalLoanUsd, 0);
  assert.equal(solution.expectedNetUsd, 0);
  assert.equal(solution.cappedBy, 'unprofitable');
});

test('Balancer-first routing selects balancer_v2 (0 bps) to capture tight 15-25 bps spreads unprofitable on Aave V3', () => {
  // 20 bps spread after 16 bps DEX fees = 4 bps net edge (0 bps Balancer clears L2 gas profitably; 5 bps Aave cannot)
  const routing = selectOptimalFlashLoanProvider({
    spreadBps: 20,
    dexFeeBps: 16,
    buyPoolLiquidityUsd: 10_000_000,
    sellPoolLiquidityUsd: 10_000_000,
    gasCostUsd: 0.05,
    balancerConfigured: true,
    balancerLiquidityUsd: 250_000,
    aaveConfigured: true,
    aaveFeeBps: 5,
    aaveLiquidityUsd: 5_000_000,
  });

  assert.equal(routing.provider, 'balancer_v2');
  assert.equal(routing.feeBps, 0);
  assert.equal(routing.fallbackUsed, false);
  assert.ok(routing.solution.optimalLoanUsd > 0);
  assert.ok(routing.solution.expectedNetUsd > 0);

  // Confirm Aave-only (5 bps fee) cannot profitably execute the exact same 4 bps net edge
  const aaveOnly = solveOptimalLoanSize({
    spreadBps: 4,
    buyPoolLiquidityUsd: 10_000_000,
    sellPoolLiquidityUsd: 10_000_000,
    lenderFeeBps: 5,
    availableLenderLiquidityUsd: 5_000_000,
    gasCostUsd: 0.05,
  });
  assert.equal(aaveOnly.optimalLoanUsd, 0);
  assert.equal(aaveOnly.cappedBy, 'unprofitable');
});

test('Balancer-first routing falls back cleanly to aave_v3 (5 bps) and uniswap_v3 when Balancer depth < Q*', () => {
  const aaveFallback = selectOptimalFlashLoanProvider({
    spreadBps: 35,
    dexFeeBps: 5,
    buyPoolLiquidityUsd: 1_000_000,
    sellPoolLiquidityUsd: 1_000_000,
    gasCostUsd: 0.3,
    balancerConfigured: true,
    balancerLiquidityUsd: 1_000, // strictly below target Q*
    aaveConfigured: true,
    aaveFeeBps: 5,
    aaveLiquidityUsd: 2_000_000,
    uniswapV3Configured: true,
    uniswapV3FeeBps: 5,
    uniswapV3LiquidityUsd: 2_000_000,
  });

  assert.equal(aaveFallback.provider, 'aave_v3');
  assert.equal(aaveFallback.feeBps, 5);
  assert.equal(aaveFallback.fallbackUsed, true);
  assert.ok(aaveFallback.targetQStarUsd > 1_000);
  assert.equal(aaveFallback.solution.lenderUsed, 'Aave V3');

  const uniFallback = selectOptimalFlashLoanProvider({
    spreadBps: 35,
    dexFeeBps: 5,
    buyPoolLiquidityUsd: 1_000_000,
    sellPoolLiquidityUsd: 1_000_000,
    gasCostUsd: 0.3,
    balancerConfigured: true,
    balancerLiquidityUsd: 500,
    aaveConfigured: false,
    aaveLiquidityUsd: 0,
    uniswapV3Configured: true,
    uniswapV3FeeBps: 5,
    uniswapV3LiquidityUsd: 2_000_000,
  });

  assert.equal(uniFallback.provider, 'uniswap_v3');
  assert.equal(uniFallback.feeBps, 5);
  assert.equal(uniFallback.fallbackUsed, true);
  assert.equal(uniFallback.solution.lenderUsed, 'Uniswap V3');
});

