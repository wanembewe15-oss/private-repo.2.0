import type { FlashLoanProviderKey } from '../types/arbitrage.ts';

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
  lenderUsed: 'Balancer V2' | 'Aave V3' | 'Uniswap V3';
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

export interface BalancerFirstLenderParams {
  spreadBps: number;
  dexFeeBps?: number;
  buyPoolLiquidityUsd: number;
  sellPoolLiquidityUsd: number;
  gasCostUsd: number;
  balancerConfigured?: boolean;
  balancerLiquidityUsd?: number | null;
  aaveConfigured?: boolean;
  aaveFeeBps?: number;
  aaveLiquidityUsd?: number | null;
  uniswapV3Configured?: boolean;
  uniswapV3FeeBps?: number;
  uniswapV3LiquidityUsd?: number | null;
  minLoanUsd?: number;
  maxPoolImpactPct?: number;
}

export interface BalancerFirstLenderResult {
  provider: Exclude<FlashLoanProviderKey, 'spark_dai'>;
  feeBps: number;
  targetQStarUsd: number;
  balancerLiquidityUsd: number | null;
  fallbackUsed: boolean;
  reason: string;
  solution: OptimalLoanSolution;
}

/**
 * Zero-Fee Balancer-First Lender Routing:
 * Checks Balancer V2 (0.00% / 0 bps fee) first against Q* (pool-optimal borrow size).
 * Assigns `balancer_v2` whenever Balancer is configured and holds sufficient verified
 * token liquidity for Q* (unlocking tight 15-25 bps spreads). Falls back cleanly to
 * `aave_v3` (5 bps) or `uniswap_v3` only when Balancer depth is below Q* or unconfigured.
 */
export function selectOptimalFlashLoanProvider(
  params: BalancerFirstLenderParams
): BalancerFirstLenderResult {
  const minLoanUsd = params.minLoanUsd ?? 500;
  const maxPoolImpactPct = params.maxPoolImpactPct ?? 0.15;
  const dexFeeBps = Math.max(0, Number.isFinite(params.dexFeeBps ?? 0) ? (params.dexFeeBps ?? 0) : 0);
  const netSpreadBeforeLenderBps = Math.max(0, params.spreadBps - dexFeeBps);
  const buyPoolLiquidityUsd = Math.max(1_000, params.buyPoolLiquidityUsd);
  const sellPoolLiquidityUsd = Math.max(1_000, params.sellPoolLiquidityUsd);
  const aaveFeeBps = Math.max(0, params.aaveFeeBps ?? 5);
  const uniswapV3FeeBps = Math.max(0, params.uniswapV3FeeBps ?? 5);

  const balancerTargetSolution = solveOptimalLoanSize({
    spreadBps: netSpreadBeforeLenderBps,
    buyPoolLiquidityUsd,
    sellPoolLiquidityUsd,
    lenderFeeBps: 0,
    availableLenderLiquidityUsd: Number.MAX_SAFE_INTEGER,
    gasCostUsd: params.gasCostUsd,
    minLoanUsd,
    maxPoolImpactPct,
  });

  const targetQStarUsd = balancerTargetSolution.optimalLoanUsd;
  const hasVerifiedBalancerDepth =
    typeof params.balancerLiquidityUsd === 'number' &&
    Number.isFinite(params.balancerLiquidityUsd) &&
    params.balancerLiquidityUsd >= 0;
  const balancerLiq = hasVerifiedBalancerDepth
    ? Math.max(0, params.balancerLiquidityUsd as number)
    : null;
  const requiredThresholdUsd = targetQStarUsd > 0 ? targetQStarUsd : minLoanUsd;

  if (
    params.balancerConfigured !== false &&
    (balancerLiq === null || balancerLiq >= requiredThresholdUsd)
  ) {
    return {
      provider: 'balancer_v2',
      feeBps: 0,
      targetQStarUsd,
      balancerLiquidityUsd: balancerLiq,
      fallbackUsed: false,
      reason:
        balancerLiq !== null
          ? `Zero-fee Balancer V2 verified ($${Math.round(balancerLiq).toLocaleString()} >= Q* $${Math.round(requiredThresholdUsd).toLocaleString()}).`
          : 'Zero-fee Balancer V2 selected as primary 0 bps lender.',
      solution: balancerTargetSolution,
    };
  }

  const aaveAvailable =
    params.aaveConfigured !== false &&
    (params.aaveLiquidityUsd == null ||
      (Number.isFinite(params.aaveLiquidityUsd) && params.aaveLiquidityUsd >= minLoanUsd));

  if (aaveAvailable) {
    const aaveSolution = solveOptimalLoanSize({
      spreadBps: netSpreadBeforeLenderBps,
      buyPoolLiquidityUsd,
      sellPoolLiquidityUsd,
      lenderFeeBps: aaveFeeBps,
      availableLenderLiquidityUsd:
        params.aaveLiquidityUsd != null && Number.isFinite(params.aaveLiquidityUsd)
          ? Math.max(0, params.aaveLiquidityUsd)
          : Number.MAX_SAFE_INTEGER,
      gasCostUsd: params.gasCostUsd,
      minLoanUsd,
      maxPoolImpactPct,
    });

    if (aaveSolution.optimalLoanUsd > 0 || params.uniswapV3Configured === false) {
      return {
        provider: 'aave_v3',
        feeBps: aaveFeeBps,
        targetQStarUsd,
        balancerLiquidityUsd: balancerLiq,
        fallbackUsed: true,
        reason:
          params.balancerConfigured === false
            ? `Balancer V2 unconfigured on chain — fell back to Aave V3 (${aaveFeeBps} bps).`
            : `Balancer V2 depth ($${Math.round(balancerLiq ?? 0).toLocaleString()}) below Q* ($${Math.round(requiredThresholdUsd).toLocaleString()}) — fell back to Aave V3 (${aaveFeeBps} bps).`,
        solution: aaveSolution,
      };
    }
  }

  if (params.uniswapV3Configured !== false) {
    const rawUniSolution = solveOptimalLoanSize({
      spreadBps: netSpreadBeforeLenderBps,
      buyPoolLiquidityUsd,
      sellPoolLiquidityUsd,
      lenderFeeBps: uniswapV3FeeBps,
      availableLenderLiquidityUsd:
        params.uniswapV3LiquidityUsd != null && Number.isFinite(params.uniswapV3LiquidityUsd)
          ? Math.max(0, params.uniswapV3LiquidityUsd)
          : Number.MAX_SAFE_INTEGER,
      gasCostUsd: params.gasCostUsd,
      minLoanUsd,
      maxPoolImpactPct,
    });
    return {
      provider: 'uniswap_v3',
      feeBps: uniswapV3FeeBps,
      targetQStarUsd,
      balancerLiquidityUsd: balancerLiq,
      fallbackUsed: true,
      reason:
        params.balancerConfigured === false
          ? `Balancer V2 unconfigured and Aave V3 unavailable — fell back to Uniswap V3 Flash (${uniswapV3FeeBps} bps).`
          : `Balancer V2 depth ($${Math.round(balancerLiq ?? 0).toLocaleString()}) below Q* and Aave V3 unavailable/unprofitable — fell back to Uniswap V3 Flash (${uniswapV3FeeBps} bps).`,
      solution: {
        ...rawUniSolution,
        lenderUsed: 'Uniswap V3',
      },
    };
  }

  const fallbackAaveSolution = solveOptimalLoanSize({
    spreadBps: netSpreadBeforeLenderBps,
    buyPoolLiquidityUsd,
    sellPoolLiquidityUsd,
    lenderFeeBps: aaveFeeBps,
    availableLenderLiquidityUsd:
      params.aaveLiquidityUsd != null && Number.isFinite(params.aaveLiquidityUsd)
        ? Math.max(0, params.aaveLiquidityUsd)
        : 0,
    gasCostUsd: params.gasCostUsd,
    minLoanUsd,
    maxPoolImpactPct,
  });

  return {
    provider: 'aave_v3',
    feeBps: aaveFeeBps,
    targetQStarUsd,
    balancerLiquidityUsd: balancerLiq,
    fallbackUsed: true,
    reason: 'Balancer V2 depth below Q* — defaulted to Aave V3.',
    solution: fallbackAaveSolution,
  };
}
