export type PriorityBoostTier = 1 | 1.25 | 1.5;

export const PRIORITY_BOOST_OPTIONS: Array<{
  value: PriorityBoostTier;
  shortLabel: string;
  label: string;
}> = [
  { value: 1, shortLabel: '1.0x', label: '1.0x Normal' },
  { value: 1.25, shortLabel: '1.25x', label: '1.25x Fast' },
  { value: 1.5, shortLabel: '1.5x', label: '1.5x Aggressive' },
];

export const L2_PRIORITY_BOOST_CHAIN_IDS = new Set<number>([8453, 84532, 42161]); // Base, Base Sepolia, Arbitrum One

export function normalizePriorityBoost(raw: unknown): PriorityBoostTier {
  const num = Number(raw);
  if (num >= 1.5) return 1.5;
  if (num >= 1.25) return 1.25;
  return 1;
}

export function isL2PriorityBoostChain(chainIdNum: number): boolean {
  return L2_PRIORITY_BOOST_CHAIN_IDS.has(chainIdNum);
}

export interface L2PriorityGasInput {
  chainIdNum: number;
  baseFeeGwei: number;
  suggestedPriorityFeeGwei: number;
  estimatedGasUnits: number;
  nativePriceUsd: number;
  l1DataFeeUsd?: number;
  requestedBoost?: unknown;
  maxGasGwei?: number | null;
  preGasProfitUsd?: number;
  minProfitUsd?: number;
}

export interface L2PriorityGasPlan {
  isL2PriorityChain: boolean;
  requestedBoost: PriorityBoostTier;
  effectiveBoostApplied: number;
  baseFeeGwei: number;
  basePriorityFloorGwei: number;
  maxPriorityFeePerGasGwei: number;
  maxFeePerGasGwei: number;
  totalEffectiveGasGwei: number;
  gasCostUsd: number;
  netProfitAfterBoostUsd: number;
  minProfitUsd: number;
  maxGasGwei: number | null;
  boostWasCapped: boolean;
  capReason: 'none' | 'max_gas_ceiling' | 'min_profit_floor' | 'base_exceeds_max_gas';
  withinGasCeiling: boolean;
  withinProfitFloor: boolean;
  allowed: boolean;
}

/**
 * Computes execution gas pricing with configurable L2 Priority Fee Boost
 * (1.0x normal / 1.25x fast / 1.5x aggressive) for Base (8453) and Arbitrum One (42161).
 * Strictly enforces gas <= maxGasGwei and netProfitAfterBoost >= minProfitUsd.
 */
export function buildL2ExecutionGasPlan(input: L2PriorityGasInput): L2PriorityGasPlan {
  const requestedBoost = normalizePriorityBoost(input.requestedBoost);
  const isL2PriorityChain = isL2PriorityBoostChain(input.chainIdNum);
  const baseFeeGwei = Math.max(0, Number.isFinite(input.baseFeeGwei) ? input.baseFeeGwei : 0);
  const suggestedPriority = Math.max(
    0,
    Number.isFinite(input.suggestedPriorityFeeGwei) ? input.suggestedPriorityFeeGwei : 0
  );
  const estimatedGasUnits = Math.max(
    21_000,
    Number.isFinite(input.estimatedGasUnits) ? input.estimatedGasUnits : 345_000
  );
  const nativePriceUsd = Math.max(
    0,
    Number.isFinite(input.nativePriceUsd) ? input.nativePriceUsd : 0
  );
  const l1DataFeeUsd = Math.max(
    0,
    Number.isFinite(input.l1DataFeeUsd ?? 0) ? (input.l1DataFeeUsd ?? 0) : 0
  );
  const maxGasGwei =
    typeof input.maxGasGwei === 'number' &&
    Number.isFinite(input.maxGasGwei) &&
    input.maxGasGwei > 0
      ? input.maxGasGwei
      : null;
  const minProfitUsd = Math.max(
    0,
    Number.isFinite(input.minProfitUsd ?? 0) ? (input.minProfitUsd ?? 0) : 0
  );
  const hasProfitContext =
    typeof input.preGasProfitUsd === 'number' && Number.isFinite(input.preGasProfitUsd);
  const preGasProfitUsd = hasProfitContext ? (input.preGasProfitUsd as number) : 0;

  // Baseline floor stays above 0 so L2 priority bumps remain strictly monotonic above base floor.
  const basePriorityFloorGwei = isL2PriorityChain
    ? Math.max(0.005, suggestedPriority, baseFeeGwei * 0.1)
    : Math.max(0.01, suggestedPriority);

  let desiredPriorityGwei = basePriorityFloorGwei;
  if (isL2PriorityChain && requestedBoost > 1) {
    desiredPriorityGwei = Math.max(
      basePriorityFloorGwei * requestedBoost,
      basePriorityFloorGwei + baseFeeGwei * (requestedBoost - 1) * 0.5,
      basePriorityFloorGwei + (requestedBoost - 1) * 0.01
    );
  }

  let priorityGwei = desiredPriorityGwei;
  let boostWasCapped = false;
  let capReason: L2PriorityGasPlan['capReason'] = 'none';

  const usdPerGwei = 1e-9 * estimatedGasUnits * nativePriceUsd;
  const calcGasUsd = (prioGwei: number) =>
    Number(((baseFeeGwei + prioGwei) * usdPerGwei + l1DataFeeUsd).toFixed(6));

  // Guard 1: Strict Max Gas Ceiling enforcement (maxFeePerGas <= maxGasGwei)
  if (maxGasGwei !== null) {
    if (baseFeeGwei > maxGasGwei) {
      priorityGwei = 0;
      boostWasCapped = requestedBoost > 1;
      capReason = 'base_exceeds_max_gas';
    } else {
      const maxPriorityAllowedByMaxFee = Math.max(0, maxGasGwei - baseFeeGwei);
      if (priorityGwei > maxPriorityAllowedByMaxFee) {
        priorityGwei = maxPriorityAllowedByMaxFee;
        boostWasCapped = true;
        capReason = 'max_gas_ceiling';
      }
    }
  }

  // Guard 2: Minimum Profit Floor enforcement (netProfitAfterBoost >= minProfitUsd)
  if (hasProfitContext && usdPerGwei > 0) {
    const gasAtCurrent = calcGasUsd(priorityGwei);
    if (preGasProfitUsd - gasAtCurrent < minProfitUsd) {
      const baseAndL1Usd = baseFeeGwei * usdPerGwei + l1DataFeeUsd;
      const maxAffordableGasUsd = preGasProfitUsd - minProfitUsd;
      const maxAffordablePriorityGwei = Math.max(0, (maxAffordableGasUsd - baseAndL1Usd) / usdPerGwei);

      if (maxAffordablePriorityGwei < priorityGwei) {
        priorityGwei = Math.min(priorityGwei, maxAffordablePriorityGwei);
        boostWasCapped = true;
        if (capReason === 'none') {
          capReason = 'min_profit_floor';
        }
      }
    }
  }

  const resolvedPriorityGwei = Number(Math.max(0, priorityGwei).toFixed(6));
  const rawMaxFeeGwei = baseFeeGwei * 1.25 + resolvedPriorityGwei;
  const cappedMaxFeeGwei =
    maxGasGwei !== null && baseFeeGwei <= maxGasGwei
      ? Math.min(maxGasGwei, Math.max(baseFeeGwei + resolvedPriorityGwei, rawMaxFeeGwei))
      : rawMaxFeeGwei;
  const maxFeePerGasGwei = Number(cappedMaxFeeGwei.toFixed(6));
  const totalEffectiveGasGwei = Number((baseFeeGwei + resolvedPriorityGwei).toFixed(6));
  const gasCostUsd = Number(calcGasUsd(resolvedPriorityGwei).toFixed(4));
  const netProfitAfterBoostUsd = Number((preGasProfitUsd - gasCostUsd).toFixed(4));

  const withinGasCeiling = maxGasGwei === null || totalEffectiveGasGwei <= maxGasGwei + 1e-9;
  const withinProfitFloor = !hasProfitContext || netProfitAfterBoostUsd >= minProfitUsd - 1e-6;
  const effectiveBoostApplied =
    basePriorityFloorGwei > 0
      ? Number(Math.min(requestedBoost, Math.max(0, resolvedPriorityGwei / basePriorityFloorGwei)).toFixed(3))
      : 1;

  return {
    isL2PriorityChain,
    requestedBoost,
    effectiveBoostApplied: isL2PriorityChain ? effectiveBoostApplied : 1,
    baseFeeGwei: Number(baseFeeGwei.toFixed(6)),
    basePriorityFloorGwei: Number(basePriorityFloorGwei.toFixed(6)),
    maxPriorityFeePerGasGwei: resolvedPriorityGwei,
    maxFeePerGasGwei,
    totalEffectiveGasGwei,
    gasCostUsd,
    netProfitAfterBoostUsd,
    minProfitUsd,
    maxGasGwei,
    boostWasCapped,
    capReason,
    withinGasCeiling,
    withinProfitFloor,
    allowed: withinGasCeiling && withinProfitFloor,
  };
}
