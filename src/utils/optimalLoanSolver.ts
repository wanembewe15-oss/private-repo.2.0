export interface OptimalLoanSolverParams {
  spreadBps: number;
  buyPoolLiquidityUsd: number;
  sellPoolLiquidityUsd: number;
  lenderFeeBps: number;
  availableLenderLiquidityUsd: number;
  gasCostUsd: number;
  minLoanUsd?: number;
  maxPoolImpactPct?: number;
}

export interface OptimalLoanSolution {
  optimalLoanUsd: number;
  optimalLoanFormatted: string;
  expectedGrossUsd: number;
  expectedFeesUsd: number;
  expectedNetUsd: number;
  priceImpactBps: number;
  lenderUsed: 'Balancer V2' | 'Aave V3';
  cappedBy: 'pool_depth' | 'lender_liquidity' | 'unprofitable';
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function solveOptimalLoanSize({
  spreadBps,
  buyPoolLiquidityUsd,
  sellPoolLiquidityUsd,
  lenderFeeBps,
  availableLenderLiquidityUsd,
  gasCostUsd,
  minLoanUsd = 500,
  maxPoolImpactPct = 0.15,
}: OptimalLoanSolverParams): OptimalLoanSolution {
  const inputs = [
    spreadBps,
    buyPoolLiquidityUsd,
    sellPoolLiquidityUsd,
    lenderFeeBps,
    availableLenderLiquidityUsd,
    gasCostUsd,
    minLoanUsd,
    maxPoolImpactPct,
  ];
  if (!inputs.every(Number.isFinite)) {
    throw new RangeError('Loan solver inputs must be finite numbers.');
  }
  if (
    buyPoolLiquidityUsd <= 0 ||
    sellPoolLiquidityUsd <= 0 ||
    availableLenderLiquidityUsd < 0 ||
    lenderFeeBps < 0 ||
    gasCostUsd < 0 ||
    minLoanUsd <= 0 ||
    maxPoolImpactPct <= 0 ||
    maxPoolImpactPct > 1
  ) {
    throw new RangeError('Loan solver liquidity and cost inputs are outside valid ranges.');
  }

  const poolLimit = Math.min(
    buyPoolLiquidityUsd * maxPoolImpactPct,
    sellPoolLiquidityUsd * maxPoolImpactPct
  );
  const maxLoanUsd = Math.min(poolLimit, availableLenderLiquidityUsd);
  const limitingCap: 'pool_depth' | 'lender_liquidity' =
    poolLimit <= availableLenderLiquidityUsd ? 'pool_depth' : 'lender_liquidity';
  const lenderUsed: OptimalLoanSolution['lenderUsed'] =
    lenderFeeBps === 0 ? 'Balancer V2' : 'Aave V3';

  const emptySolution = (): OptimalLoanSolution => ({
    optimalLoanUsd: 0,
    optimalLoanFormatted: formatUsd(0),
    expectedGrossUsd: 0,
    expectedFeesUsd: 0,
    expectedNetUsd: 0,
    priceImpactBps: 0,
    lenderUsed,
    cappedBy: 'unprofitable',
  });

  if (maxLoanUsd < minLoanUsd) return emptySolution();

  const impactCoefficient =
    1 / (2 * buyPoolLiquidityUsd) + 1 / (2 * sellPoolLiquidityUsd);
  const netAt = (loanUsd: number): number =>
    (loanUsd * (spreadBps - lenderFeeBps)) / 10_000 -
    loanUsd * loanUsd * impactCoefficient -
    gasCostUsd;

  let low = minLoanUsd;
  let high = maxLoanUsd;
  const ratio = (Math.sqrt(5) - 1) / 2;
  let left = high - ratio * (high - low);
  let right = low + ratio * (high - low);

  for (let iteration = 0; iteration < 80 && high - low > 0.005; iteration += 1) {
    if (netAt(left) < netAt(right)) {
      low = left;
      left = right;
      right = low + ratio * (high - low);
    } else {
      high = right;
      right = left;
      left = high - ratio * (high - low);
    }
  }

  const candidateLoans = [
    minLoanUsd,
    maxLoanUsd,
    (low + high) / 2,
    Math.max(minLoanUsd, (Math.floor(((low + high) / 2) * 100) - 1) / 100),
    Math.min(maxLoanUsd, (Math.ceil(((low + high) / 2) * 100) + 1) / 100),
  ];
  const bestLoanUsd = candidateLoans.reduce(
    (best, candidate) => (netAt(candidate) > netAt(best) ? candidate : best),
    minLoanUsd
  );
  const expectedNetUsd = netAt(bestLoanUsd);

  if (expectedNetUsd <= 0) return emptySolution();

  const roundedLoanUsd = Number(bestLoanUsd.toFixed(2));
  const expectedGrossUsd = (roundedLoanUsd * spreadBps) / 10_000;
  const impactUsd = roundedLoanUsd * roundedLoanUsd * impactCoefficient;
  const lenderFeeUsd = (roundedLoanUsd * lenderFeeBps) / 10_000;
  const expectedFeesUsd = impactUsd + lenderFeeUsd + gasCostUsd;

  return {
    optimalLoanUsd: roundedLoanUsd,
    optimalLoanFormatted: formatUsd(roundedLoanUsd),
    expectedGrossUsd: Number(expectedGrossUsd.toFixed(2)),
    expectedFeesUsd: Number(expectedFeesUsd.toFixed(2)),
    expectedNetUsd: Number((expectedGrossUsd - expectedFeesUsd).toFixed(2)),
    priceImpactBps: Number(((impactUsd / roundedLoanUsd) * 10_000).toFixed(2)),
    lenderUsed,
    cappedBy: limitingCap,
  };
}
