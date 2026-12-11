import { ethers } from 'ethers';
import type {
  FlashLoanProviderKey,
  OpportunityStatus,
  ValidationStage,
} from '../types/arbitrage.ts';

export const FLASH_LOAN_FEES_BPS: Record<FlashLoanProviderKey, number> = {
  aave_v3: 5,
  balancer_v2: 0,
  uniswap_v3: 5,
  spark_dai: 0,
};

const DEX_FEE_ESTIMATE_BPS: Record<string, number> = {
  uniswap: 5,
  pancakeswap: 5,
  aerodrome: 5,
  camelot: 25,
  sushiswap: 30,
  quickswap: 30,
  traderjoe: 20,
  curve: 4,
  balancer: 10,
  velodrome: 5,
};

export function getDexFeeBps(dexId: string): number {
  const normalized = dexId.toLowerCase();
  for (const [key, fee] of Object.entries(DEX_FEE_ESTIMATE_BPS)) {
    if (normalized.includes(key)) return fee;
  }
  return 25;
}

export function formatDexName(dexId: string, labels?: string[]): string {
  const normalized = dexId.toLowerCase();
  const normalizedLabels = Array.isArray(labels)
    ? labels.map((l) => String(l).trim().toLowerCase())
    : [];
  const hasLabel = (token: string) =>
    normalizedLabels.some((l) => l === token || l.includes(token));

  if (normalized.includes('uniswap')) {
    if (hasLabel('v4')) return 'Uniswap V4';
    if (hasLabel('v2')) return 'Uniswap V2';
    return 'Uniswap V3';
  }
  if (normalized.includes('pancakeswap')) {
    if (hasLabel('v2')) return 'PancakeSwap V2';
    return 'PancakeSwap V3';
  }
  if (normalized.includes('aerodrome')) return 'Aerodrome';
  if (normalized.includes('velodrome')) return 'Velodrome';
  if (normalized.includes('sushiswap')) {
    if (hasLabel('v3')) return 'SushiSwap V3';
    return 'SushiSwap';
  }
  if (normalized.includes('camelot')) {
    if (hasLabel('v2')) return 'Camelot V2';
    return 'Camelot V3';
  }
  if (normalized.includes('quickswap')) {
    if (hasLabel('v3')) return 'QuickSwap V3';
    return 'QuickSwap';
  }
  if (normalized.includes('traderjoe') || normalized.includes('lfj')) return 'Trader Joe';
  if (normalized.includes('curve')) return 'Curve';
  if (normalized.includes('balancer')) return 'Balancer V2';
  return dexId.slice(0, 1).toUpperCase() + dexId.slice(1);
}

export interface OpportunityEconomicsParams {
  buyPriceUsd: number;
  sellPriceUsd: number;
  buyDex: string;
  sellDex: string;
  buyLiquidityUsd: number;
  sellLiquidityUsd: number;
  estGasUsd: number;
  flashProvider: FlashLoanProviderKey;
  dataSource?: 'live_dex' | 'reference_feed' | 'demo';
  baseAddress?: string;
  quoteAddress?: string;
  lenderConfigured?: boolean;
  buyRouterVerified?: boolean;
  sellRouterVerified?: boolean;
}

export interface OpportunityEconomicsResult {
  grossSpreadBps: number;
  optimalBorrowUsd: number;
  flashLoanFeeBps: number;
  flashLoanFeeUsd: number;
  dexFeesUsd: number;
  slippageImpactUsd: number;
  netProfitUsd: number;
  netRoiBps: number;
  status: OpportunityStatus;
  validationStage: ValidationStage;
  safetyNotes: string[];
}

export function evaluateOpportunityEconomics(
  params: OpportunityEconomicsParams
): OpportunityEconomicsResult {
  const {
    buyPriceUsd,
    sellPriceUsd,
    buyDex,
    sellDex,
    buyLiquidityUsd,
    sellLiquidityUsd,
    estGasUsd,
    flashProvider,
  } = params;

  const grossSpreadBps = ((sellPriceUsd - buyPriceUsd) / buyPriceUsd) * 10_000;
  const minDepth = Math.max(1000, Math.min(buyLiquidityUsd, sellLiquidityUsd));

  const feeBpsTotal =
    getDexFeeBps(buyDex) + getDexFeeBps(sellDex) + FLASH_LOAN_FEES_BPS[flashProvider];
  const rawEdgeFraction = Math.max(0, (grossSpreadBps - feeBpsTotal) / 10_000);
  const optimalBorrowUsd = Math.round(
    Math.min(
      250_000,
      Math.max(5_000, Math.min(minDepth * 0.028, minDepth * rawEdgeFraction * 0.45 || 15_000))
    )
  );

  const flashLoanFeeBps = FLASH_LOAN_FEES_BPS[flashProvider];
  const flashLoanFeeUsd = Number(((optimalBorrowUsd * flashLoanFeeBps) / 10_000).toFixed(2));
  const dexFeesUsd = Number(
    ((optimalBorrowUsd * (getDexFeeBps(buyDex) + getDexFeeBps(sellDex))) / 10_000).toFixed(2)
  );
  const slippageImpactUsd = Number(
    (
      optimalBorrowUsd * (optimalBorrowUsd / (2 * Math.max(buyLiquidityUsd, 10_000))) +
      optimalBorrowUsd * (optimalBorrowUsd / (2 * Math.max(sellLiquidityUsd, 10_000)))
    ).toFixed(2)
  );

  const grossProfitUsd = (optimalBorrowUsd * grossSpreadBps) / 10_000;
  const netProfitUsd = Number(
    (grossProfitUsd - flashLoanFeeUsd - dexFeesUsd - slippageImpactUsd - estGasUsd).toFixed(2)
  );
  const netRoiBps = Number(((netProfitUsd / optimalBorrowUsd) * 10_000).toFixed(2));

  const hasValidTokens =
    ethers.isAddress(params.baseAddress ?? '') &&
    ethers.getAddress(params.baseAddress!) !== ethers.ZeroAddress &&
    ethers.isAddress(params.quoteAddress ?? '') &&
    ethers.getAddress(params.quoteAddress!) !== ethers.ZeroAddress;
  const lenderConfigured = params.lenderConfigured !== false;
  const routersVerified = params.buyRouterVerified !== false && params.sellRouterVerified !== false;
  const isLiveFeed = params.dataSource !== 'reference_feed' && params.dataSource !== 'demo';

  const safetyNotes: string[] = [];
  let status: OpportunityStatus = 'estimated_profitable';
  let validationStage: ValidationStage = 'estimated_profitable';

  if (minDepth < 40_000) {
    status = 'low_liquidity';
    validationStage = 'observed';
    safetyNotes.push(
      `Shallow pool depth ($${Math.round(minDepth).toLocaleString()}) increases sandwich risk.`
    );
  } else if (slippageImpactUsd > grossProfitUsd * 0.45 && grossSpreadBps > feeBpsTotal) {
    status = 'slippage_risk';
    validationStage = 'observed';
    safetyNotes.push('Price impact consumes >45% of gross spread at target borrow size.');
  } else if (netProfitUsd <= 0) {
    status = 'gas_unprofitable';
    validationStage = 'observed';
    safetyNotes.push('Net spread fails to cover combined DEX, flash-loan, and gas costs.');
  } else if (!isLiveFeed || !hasValidTokens || !lenderConfigured || !routersVerified) {
    status = 'observed';
    validationStage = 'observed';
    if (!isLiveFeed) {
      safetyNotes.push(
        params.dataSource === 'demo'
          ? 'Demo sample observation only — values are illustrative, not live DEX pool quotes.'
          : 'Reference benchmark observation only — not backed by live DEX pool quotes.'
      );
    }
    if (!hasValidTokens) {
      safetyNotes.push('Base or quote token address missing or unverified.');
    }
    if (!lenderConfigured) {
      safetyNotes.push('Selected flash-loan lender is not deployed on this chain.');
    }
    if (!routersVerified) {
      safetyNotes.push('One or both DEX routers are not in the verified router registry.');
    }
  } else {
    status = 'estimated_profitable';
    validationStage = 'estimated_profitable';
    safetyNotes.push(
      'Estimated profitable after DEX fees, flash fee, slippage, and gas. Run Pre-Trade / Fork Simulation with a deployed executor to verify executability.'
    );
  }

  if (grossSpreadBps > 300) {
    safetyNotes.push('Wide spread (>300 bps) — verify pool oracle alignment and token transfer fees.');
  }

  return {
    grossSpreadBps: Number(grossSpreadBps.toFixed(2)),
    optimalBorrowUsd,
    flashLoanFeeBps,
    flashLoanFeeUsd,
    dexFeesUsd,
    slippageImpactUsd,
    netProfitUsd,
    netRoiBps,
    status,
    validationStage,
    safetyNotes,
  };
}
