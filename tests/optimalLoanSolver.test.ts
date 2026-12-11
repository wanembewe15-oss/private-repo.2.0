import assert from 'node:assert/strict';
import test from 'node:test';
import { solveOptimalLoanSize } from '../src/utils/optimalLoanSolver.ts';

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
