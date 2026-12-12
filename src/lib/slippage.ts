import type { ChainKey, MevProtectionMode } from '../types/arbitrage.ts';

export const MIN_SLIPPAGE_BPS = 1; // 0.01%
export const DEFAULT_SLIPPAGE_BPS = 50; // 0.50%
export const BATCH_DEFAULT_SLIPPAGE_BPS = 30; // 0.30%
export const MAX_SLIPPAGE_BPS = 500; // 5.00%
export const PUBLIC_MEMPOOL_SAFE_SLIPPAGE_CAP_BPS = 50; // 0.50%
export const HIGH_SANDWICH_RISK_BPS = 100; // 1.00%
export const CRITICAL_SANDWICH_RISK_BPS = 200; // 2.00%
export const CONFIRMATION_REQUIRED_SLIPPAGE_BPS = 150; // 1.50%

export interface SlippagePresetOption {
  bps: number;
  label: string;
  tierLabel: string;
  description: string;
}

export const SLIPPAGE_PRESETS: readonly SlippagePresetOption[] = [
  {
    bps: 10,
    label: '0.10%',
    tierLabel: 'Tight',
    description: 'Minimal sandwich surface; best for deep stablecoin or major L2 pools.',
  },
  {
    bps: 25,
    label: '0.25%',
    tierLabel: 'Low MEV',
    description: 'Strong protection against front-running on low-impact routes.',
  },
  {
    bps: 50,
    label: '0.50%',
    tierLabel: 'Balanced',
    description: 'Standard arbitrage ceiling balancing volatility fill rate and MEV safety.',
  },
  {
    bps: 100,
    label: '1.00%',
    tierLabel: 'Volatile',
    description: 'Wider band for fast-moving mid-cap pairs; pair with private MEV RPC.',
  },
] as const;

export type SlippageRiskTier = 'tight' | 'balanced' | 'elevated' | 'extreme';
export type FrontRunRiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type VolatilityRevertRiskLevel = 'low' | 'medium' | 'high';

export interface SlippageWarningItem {
  severity: 'warn' | 'critical';
  kind: 'front_run' | 'volatility_revert' | 'spread_erosion';
  message: string;
}

export interface SlippageRiskAssessment {
  slippageBps: number;
  slippagePct: number;
  tier: SlippageRiskTier;
  frontRunRisk: FrontRunRiskLevel;
  volatilityRevertRisk: VolatilityRevertRiskLevel;
  exceedsGrossSpread: boolean;
  slippageBufferUsd: number;
  worstCaseNetProfitUsd: number | null;
  recommendedBps: number;
  requiresExplicitConfirm: boolean;
  badgeLabel: string;
  warnings: SlippageWarningItem[];
}

export function isValidSlippageBpsInput(raw: unknown): boolean {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(num) && num >= MIN_SLIPPAGE_BPS && num <= MAX_SLIPPAGE_BPS;
}

export function clampSlippageBps(raw: unknown, fallback = DEFAULT_SLIPPAGE_BPS): number {
  const fallbackClamped = Math.min(
    MAX_SLIPPAGE_BPS,
    Math.max(MIN_SLIPPAGE_BPS, Math.round(Number.isFinite(fallback) ? fallback : DEFAULT_SLIPPAGE_BPS))
  );
  if (raw === null || raw === undefined || raw === '') return fallbackClamped;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallbackClamped;
  return Math.min(MAX_SLIPPAGE_BPS, Math.max(MIN_SLIPPAGE_BPS, Math.round(num)));
}

export function bpsToPercent(bps: number): number {
  const safeBps = clampSlippageBps(bps);
  return Number((safeBps / 100).toFixed(2));
}

export function bpsToPercentString(bps: number): string {
  return (clampSlippageBps(bps) / 100).toFixed(2);
}

export function percentToBps(pct: unknown, fallback = DEFAULT_SLIPPAGE_BPS): number {
  if (pct === null || pct === undefined || pct === '') {
    return clampSlippageBps(fallback);
  }
  const num = typeof pct === 'number' ? pct : Number(pct);
  if (!Number.isFinite(num)) return clampSlippageBps(fallback);
  return clampSlippageBps(Math.round(num * 100), fallback);
}

export function computeRecommendedSlippageBps(params: {
  priceImpactBps?: number;
  grossSpreadBps?: number;
  mevProtection?: MevProtectionMode;
  chainId?: ChainKey;
}): number {
  const impact = Math.max(0, Number.isFinite(params.priceImpactBps) ? Number(params.priceImpactBps) : 0);
  const spread = Math.max(0, Number.isFinite(params.grossSpreadBps) ? Number(params.grossSpreadBps) : 0);
  const isPublic = params.mevProtection === 'public_mempool';
  const baseBuffer = params.chainId === 'ethereum' ? 10 : 8;

  let recommended = Math.max(15, Math.ceil(impact * 1.25 + baseBuffer));
  if (spread > 0) {
    const spreadSafeCeiling = Math.max(10, Math.floor(spread * 0.75));
    recommended = Math.min(recommended, Math.max(15, spreadSafeCeiling));
  }
  const modeCap = isPublic ? PUBLIC_MEMPOOL_SAFE_SLIPPAGE_CAP_BPS : HIGH_SANDWICH_RISK_BPS;
  return clampSlippageBps(Math.min(recommended, modeCap));
}

export function evaluateSlippageToleranceRisk(params: {
  slippageBps: number;
  priceImpactBps?: number;
  grossSpreadBps?: number;
  borrowUsd?: number;
  netProfitUsd?: number;
  slippageImpactUsd?: number;
  mevProtection?: MevProtectionMode;
  chainId?: ChainKey;
}): SlippageRiskAssessment {
  const slippageBps = clampSlippageBps(params.slippageBps);
  const slippagePct = bpsToPercent(slippageBps);
  const priceImpactBps = Math.max(
    0,
    Number.isFinite(params.priceImpactBps) ? Number(params.priceImpactBps) : 0
  );
  const grossSpreadBps = Math.max(
    0,
    Number.isFinite(params.grossSpreadBps) ? Number(params.grossSpreadBps) : 0
  );
  const borrowUsd = Math.max(0, Number.isFinite(params.borrowUsd) ? Number(params.borrowUsd) : 0);
  const mevProtection = params.mevProtection ?? 'flashbots_fast';
  const isPublicMempool = mevProtection === 'public_mempool';

  const tier: SlippageRiskTier =
    slippageBps <= 25
      ? 'tight'
      : slippageBps <= 100
        ? 'balanced'
        : slippageBps <= 200
          ? 'elevated'
          : 'extreme';

  let frontRunRisk: FrontRunRiskLevel = 'low';
  if (isPublicMempool) {
    if (slippageBps > HIGH_SANDWICH_RISK_BPS) frontRunRisk = 'critical';
    else if (slippageBps > PUBLIC_MEMPOOL_SAFE_SLIPPAGE_CAP_BPS) frontRunRisk = 'high';
    else if (slippageBps > 25) frontRunRisk = 'medium';
  } else {
    if (slippageBps > CRITICAL_SANDWICH_RISK_BPS) frontRunRisk = 'high';
    else if (slippageBps > HIGH_SANDWICH_RISK_BPS) frontRunRisk = 'medium';
  }

  let volatilityRevertRisk: VolatilityRevertRiskLevel = 'low';
  if (priceImpactBps > 0 && slippageBps < priceImpactBps) {
    volatilityRevertRisk = 'high';
  } else if (
    slippageBps < 10 ||
    (priceImpactBps > 0 && slippageBps < priceImpactBps * 1.15)
  ) {
    volatilityRevertRisk = 'medium';
  }

  const exceedsGrossSpread = grossSpreadBps > 0 && slippageBps >= grossSpreadBps;
  const slippageBufferUsd = Number(((borrowUsd * slippageBps) / 10_000).toFixed(2));
  const realizedImpactUsd = Math.max(
    0,
    Number.isFinite(params.slippageImpactUsd) ? Number(params.slippageImpactUsd) : 0
  );
  const worstCaseNetProfitUsd =
    typeof params.netProfitUsd === 'number' && Number.isFinite(params.netProfitUsd)
      ? Number((params.netProfitUsd - Math.max(0, slippageBufferUsd - realizedImpactUsd)).toFixed(2))
      : null;

  const recommendedBps = computeRecommendedSlippageBps({
    priceImpactBps,
    grossSpreadBps,
    mevProtection,
    chainId: params.chainId,
  });

  const warnings: SlippageWarningItem[] = [];

  if (frontRunRisk === 'critical' || frontRunRisk === 'high') {
    warnings.push({
      severity: frontRunRisk === 'critical' ? 'critical' : 'warn',
      kind: 'front_run',
      message: isPublicMempool
        ? `Public mempool + ${slippagePct.toFixed(2)}% max slippage exposes both swap legs to sandwich front-running. Switch to Flashbots / MEV Blocker or tighten to ≤ 0.50%.`
        : `${slippagePct.toFixed(2)}% slippage ceiling leaves a wide execution band on volatile orderflow. Tighten tolerance or confirm high-volatility routing.`,
    });
  } else if (frontRunRisk === 'medium') {
    warnings.push({
      severity: 'warn',
      kind: 'front_run',
      message: isPublicMempool
        ? `Public mempool at ${slippagePct.toFixed(2)}% increases front-run surface; private MEV RPC is recommended.`
        : `Elevated slippage tolerance (${slippagePct.toFixed(2)}%) relies on private orderflow to shield swap floors.`,
    });
  }

  if (volatilityRevertRisk === 'high') {
    warnings.push({
      severity: 'critical',
      kind: 'volatility_revert',
      message: `Tolerance (${slippageBps} bps) is below estimated pool price impact (${priceImpactBps.toFixed(1)} bps) — route is likely to revert on volatile ticks.`,
    });
  } else if (volatilityRevertRisk === 'medium') {
    warnings.push({
      severity: 'warn',
      kind: 'volatility_revert',
      message:
        slippageBps < 10
          ? `Ultra-tight ${slippagePct.toFixed(2)}% floor can revert under normal block latency.`
          : `Thin volatility headroom (${slippageBps} bps vs ${priceImpactBps.toFixed(1)} bps impact) may revert during fast price swings.`,
    });
  }

  if (exceedsGrossSpread) {
    warnings.push({
      severity: 'warn',
      kind: 'spread_erosion',
      message: `Max slippage (${slippageBps} bps) exceeds gross spread (${grossSpreadBps.toFixed(1)} bps); worst-case fill would erode arbitrage profit.`,
    });
  }

  const requiresExplicitConfirm =
    slippageBps > CONFIRMATION_REQUIRED_SLIPPAGE_BPS ||
    (isPublicMempool && slippageBps > PUBLIC_MEMPOOL_SAFE_SLIPPAGE_CAP_BPS);

  let badgeLabel = 'MEV Balanced';
  if (frontRunRisk === 'critical') badgeLabel = 'Critical Sandwich Risk';
  else if (frontRunRisk === 'high') badgeLabel = 'Front-Run Risk';
  else if (volatilityRevertRisk === 'high') badgeLabel = 'High Revert Risk';
  else if (exceedsGrossSpread) badgeLabel = 'Spread Erosion Risk';
  else if (frontRunRisk === 'medium') badgeLabel = 'Elevated Slippage';
  else if (tier === 'tight') badgeLabel = 'Tight MEV Guard';

  return {
    slippageBps,
    slippagePct,
    tier,
    frontRunRisk,
    volatilityRevertRisk,
    exceedsGrossSpread,
    slippageBufferUsd,
    worstCaseNetProfitUsd,
    recommendedBps,
    requiresExplicitConfirm,
    badgeLabel,
    warnings,
  };
}
