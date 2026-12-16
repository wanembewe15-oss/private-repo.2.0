export interface BorrowProfitCurvePoint {
  borrowAmountUsd: number;
  netProfitUsd: number;
}

export interface OptimalBorrowAmountResult {
  optimalBorrowAmountUsd: number;
  maxNetProfitUsd: number;
  profitCurve: BorrowProfitCurvePoint[];
}

export interface FindOptimalBorrowAmountParams {
  minBorrowAmountUsd: number;
  maxBorrowAmountUsd: number;
  flashLoanFeeBps: number;
  estimatedGasCostUsd: number;
  quoteGrossOutputUsd: (borrowAmountUsd: number) => number | Promise<number>;
  curvePointCount?: number;
  iterations?: number;
}

const GOLDEN_RATIO = (Math.sqrt(5) - 1) / 2;

export async function findOptimalBorrowAmount(
  params: FindOptimalBorrowAmountParams
): Promise<OptimalBorrowAmountResult> {
  const {
    minBorrowAmountUsd,
    maxBorrowAmountUsd,
    flashLoanFeeBps,
    estimatedGasCostUsd,
    quoteGrossOutputUsd,
  } = params;
  if (
    !Number.isFinite(minBorrowAmountUsd) ||
    !Number.isFinite(maxBorrowAmountUsd) ||
    minBorrowAmountUsd <= 0 ||
    maxBorrowAmountUsd < minBorrowAmountUsd
  ) {
    throw new RangeError('Borrow-size bounds must be finite, positive, and ordered.');
  }
  if (
    !Number.isFinite(flashLoanFeeBps) ||
    flashLoanFeeBps < 0 ||
    flashLoanFeeBps >= 10_000 ||
    !Number.isFinite(estimatedGasCostUsd) ||
    estimatedGasCostUsd < 0
  ) {
    throw new RangeError('Flash-loan fee and estimated gas cost must be finite and non-negative.');
  }

  const pointCount = Math.max(10, Math.min(15, Math.round(params.curvePointCount ?? 12)));
  const iterations = Math.max(24, Math.min(120, Math.round(params.iterations ?? 72)));
  const cache = new Map<number, number>();
  const evaluate = async (borrowAmountUsd: number): Promise<number> => {
    const cached = cache.get(borrowAmountUsd);
    if (cached !== undefined) return cached;
    const grossOutputUsd = await quoteGrossOutputUsd(borrowAmountUsd);
    if (!Number.isFinite(grossOutputUsd) || grossOutputUsd < 0) {
      throw new RangeError('Pool quote must return a finite, non-negative gross output.');
    }
    const flashLoanFeeUsd = (borrowAmountUsd * flashLoanFeeBps) / 10_000;
    const netProfitUsd =
      grossOutputUsd - borrowAmountUsd - flashLoanFeeUsd - estimatedGasCostUsd;
    cache.set(borrowAmountUsd, netProfitUsd);
    return netProfitUsd;
  };

  let low = minBorrowAmountUsd;
  let high = maxBorrowAmountUsd;
  let left = high - GOLDEN_RATIO * (high - low);
  let right = low + GOLDEN_RATIO * (high - low);
  let leftProfit = await evaluate(left);
  let rightProfit = await evaluate(right);

  for (let index = 0; index < iterations; index += 1) {
    if (leftProfit > rightProfit) {
      high = right;
      right = left;
      rightProfit = leftProfit;
      left = high - GOLDEN_RATIO * (high - low);
      leftProfit = await evaluate(left);
    } else {
      low = left;
      left = right;
      leftProfit = rightProfit;
      right = low + GOLDEN_RATIO * (high - low);
      rightProfit = await evaluate(right);
    }
  }

  const candidates = [
    minBorrowAmountUsd,
    maxBorrowAmountUsd,
    (low + high) / 2,
    left,
    right,
  ];
  let optimalBorrowAmountUsd = candidates[0];
  let maxNetProfitUsd = await evaluate(optimalBorrowAmountUsd);
  for (const candidate of candidates.slice(1)) {
    const profit = await evaluate(candidate);
    if (profit > maxNetProfitUsd) {
      optimalBorrowAmountUsd = candidate;
      maxNetProfitUsd = profit;
    }
  }

  const sampledAmounts = Array.from({ length: pointCount }, (_, index) =>
    minBorrowAmountUsd +
      ((maxBorrowAmountUsd - minBorrowAmountUsd) * index) / (pointCount - 1)
  );
  sampledAmounts.push(optimalBorrowAmountUsd);
  const uniqueAmounts = [...new Set(sampledAmounts)].sort((a, b) => a - b);
  const profitCurve = await Promise.all(
    uniqueAmounts.map(async (borrowAmountUsd) => ({
      borrowAmountUsd,
      netProfitUsd: await evaluate(borrowAmountUsd),
    }))
  );

  return {
    optimalBorrowAmountUsd,
    maxNetProfitUsd,
    profitCurve,
  };
}
