import type { ChainKey } from '../types/arbitrage.ts';

export type CircuitBreakerRule =
  | 'none'
  | 'daily_loss_cap'
  | 'consecutive_reverts'
  | 'stale_block'
  | 'gas_ceiling';

export interface CircuitBreakerState {
  todayLiveLossUsd: number;
  dailyLossLimitUsd: number | null;
  consecutiveReverts: number;
  cooldownStartedAt?: number | null;
  chainId: ChainKey;
  latestBlockTimestamp?: number | null;
  currentGasGwei?: number | null;
  maxGasGwei: number | null;
  now?: number;
}

export interface CircuitBreakerEvaluation {
  allowed: boolean;
  trippedRule: CircuitBreakerRule;
  reason?: string;
  autoTripKillSwitch: boolean;
  cooldownRemainingSec?: number;
}

const COOLDOWN_MS = 180_000;
const L2_CHAIN_KEYS = new Set<ChainKey>([
  'arbitrum',
  'base',
  'optimism',
  'polygon',
  'bsc',
  'avalanche',
]);

export function evaluateCircuitBreakers(
  state: CircuitBreakerState
): CircuitBreakerEvaluation {
  const now = state.now ?? Date.now();
  const consecutiveReverts = Math.max(0, Math.floor(state.consecutiveReverts));
  const hasRevertCooldown = consecutiveReverts >= 3;
  const cooldownStartedAt = state.cooldownStartedAt ?? now;
  const cooldownRemainingSec = hasRevertCooldown
    ? Math.max(0, Math.ceil((COOLDOWN_MS - Math.max(0, now - cooldownStartedAt)) / 1000))
    : undefined;
  const autoTripKillSwitch =
    (state.dailyLossLimitUsd !== null &&
      state.dailyLossLimitUsd > 0 &&
      state.todayLiveLossUsd >= state.dailyLossLimitUsd) ||
    hasRevertCooldown;
  const cooldown = hasRevertCooldown ? { cooldownRemainingSec } : {};

  if (
    state.dailyLossLimitUsd !== null &&
    state.dailyLossLimitUsd > 0 &&
    state.todayLiveLossUsd >= state.dailyLossLimitUsd
  ) {
    return {
      allowed: false,
      trippedRule: 'daily_loss_cap',
      reason: `Today's live loss ($${state.todayLiveLossUsd.toFixed(2)}) has reached the $${state.dailyLossLimitUsd.toFixed(2)} daily cap.`,
      autoTripKillSwitch,
      ...cooldown,
    };
  }

  if (hasRevertCooldown && cooldownRemainingSec && cooldownRemainingSec > 0) {
    return {
      allowed: false,
      trippedRule: 'consecutive_reverts',
      reason: `Three consecutive live transaction reverts; execution is paused for ${cooldownRemainingSec}s.`,
      autoTripKillSwitch,
      cooldownRemainingSec,
    };
  }

  const staleLimitSec =
    state.chainId === 'ethereum' ? 15 : L2_CHAIN_KEYS.has(state.chainId) ? 6 : 15;
  const blockAgeMs =
    typeof state.latestBlockTimestamp === 'number' && Number.isFinite(state.latestBlockTimestamp)
      ? Math.max(0, now - state.latestBlockTimestamp)
      : Number.POSITIVE_INFINITY;
  if (blockAgeMs > staleLimitSec * 1000) {
    const ageText = Number.isFinite(blockAgeMs)
      ? `${(blockAgeMs / 1000).toFixed(1)}s`
      : 'unavailable';
    return {
      allowed: false,
      trippedRule: 'stale_block',
      reason: `Latest ${state.chainId} block is ${ageText} old; the freshness limit is ${staleLimitSec}s.`,
      autoTripKillSwitch,
      ...cooldown,
    };
  }

  if (
    state.maxGasGwei !== null &&
    state.maxGasGwei > 0 &&
    typeof state.currentGasGwei === 'number' &&
    state.currentGasGwei > state.maxGasGwei
  ) {
    return {
      allowed: false,
      trippedRule: 'gas_ceiling',
      reason: `Current gas (${state.currentGasGwei.toFixed(2)} gwei) exceeds the ${state.maxGasGwei.toFixed(2)} gwei ceiling.`,
      autoTripKillSwitch,
      ...cooldown,
    };
  }

  return {
    allowed: true,
    trippedRule: 'none',
    autoTripKillSwitch,
    ...cooldown,
  };
}
