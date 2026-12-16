import assert from 'node:assert/strict';
import test from 'node:test';
import { findOptimalBorrowAmount } from '../src/lib/arbitrage.ts';

function constantProductOut(
  amountIn: number,
  reserveIn: number,
  reserveOut: number,
  feeBps: number
): number {
  const amountAfterFee = amountIn * (1 - feeBps / 10_000);
  return (amountAfterFee * reserveOut) / (reserveIn + amountAfterFee);
}

function concentratedLiquidityOut(
  amountIn: number,
  liquidity: number,
  sqrtPrice: number,
  inputIsToken0: boolean,
  feeBps: number
): number {
  const amountAfterFee = amountIn * (1 - feeBps / 10_000);
  if (inputIsToken0) {
    const nextSqrtPrice =
      (liquidity * sqrtPrice) / (liquidity + amountAfterFee * sqrtPrice);
    return liquidity * (sqrtPrice - nextSqrtPrice);
  }
  const nextSqrtPrice = sqrtPrice + amountAfterFee / liquidity;
  return liquidity * (1 / sqrtPrice - 1 / nextSqrtPrice);
}

test('finds an interior optimum on a constant-product two-pool route', async () => {
  const quoteGrossOutputUsd = (borrowUsd: number) => {
    const quoteAmount = constantProductOut(borrowUsd, 1_000, 1_200, 30);
    return constantProductOut(quoteAmount, 1_000, 1_200, 30);
  };
  const result = await findOptimalBorrowAmount({
    minBorrowAmountUsd: 1,
    maxBorrowAmountUsd: 900,
    flashLoanFeeBps: 5,
    estimatedGasCostUsd: 1,
    quoteGrossOutputUsd,
  });

  assert.ok(result.optimalBorrowAmountUsd > 1);
  assert.ok(result.optimalBorrowAmountUsd < 900);
  assert.ok(result.maxNetProfitUsd > 0);
  assert.ok(result.profitCurve.length >= 10 && result.profitCurve.length <= 15);
  const atMax = result.profitCurve.find((point) => point.borrowAmountUsd === 900);
  assert.ok(atMax);
  assert.ok(result.maxNetProfitUsd > atMax.netProfitUsd);
  const bruteForcePeak = Math.max(
    ...Array.from({ length: 900 }, (_, index) => {
      const borrowUsd = index + 1;
      return quoteGrossOutputUsd(borrowUsd) - borrowUsd - (borrowUsd * 5) / 10_000 - 1;
    })
  );
  assert.ok(result.maxNetProfitUsd >= bruteForcePeak - 0.01);
});

test('finds the peak on a concentrated-liquidity curve and avoids oversized slippage losses', async () => {
  const result = await findOptimalBorrowAmount({
    minBorrowAmountUsd: 1,
    maxBorrowAmountUsd: 700,
    flashLoanFeeBps: 5,
    estimatedGasCostUsd: 0.5,
    quoteGrossOutputUsd: (borrowUsd) => {
      const intermediate = concentratedLiquidityOut(
        borrowUsd,
        1_000,
        1.1,
        true,
        30
      );
      return concentratedLiquidityOut(
        intermediate,
        1_000,
        1 / Math.sqrt(1.08),
        false,
        30
      );
    },
  });

  const finalPoint = result.profitCurve.at(-1);
  assert.ok(result.optimalBorrowAmountUsd > 1);
  assert.ok(result.optimalBorrowAmountUsd < 700);
  assert.ok(finalPoint);
  assert.ok(result.maxNetProfitUsd > finalPoint.netProfitUsd);
  assert.ok(
    result.profitCurve.some(
      (point) => point.borrowAmountUsd === result.optimalBorrowAmountUsd
    )
  );
});
