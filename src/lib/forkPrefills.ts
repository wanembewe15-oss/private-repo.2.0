import type { ChainKey, ForkSimulationRequest, ForkSimulationResult } from '../types/arbitrage.ts';

export interface SavedForkPrefill {
  id: string;
  name: string;
  chainId: ChainKey;
  chainIdNum: number;
  baseAsset: string;
  baseAssetAddress: string;
  baseAssetDecimals: number;
  quoteAsset: string;
  quoteAssetAddress: string;
  quoteAssetDecimals: number;
  buyDex: string;
  sellDex: string;
  buyPairAddress: string;
  sellPairAddress: string;
  optimalLoanUsd: number;
  minProfitUsd: number;
  slippageBps: number;
  lender: ForkSimulationRequest['lender'];
  savedAt: number;
}

export const FORK_PREFILLS_STORAGE_KEY = 'vektor_fork_prefills_v1';

export function evaluateProfitGate(params: {
  result: ForkSimulationResult | null;
  minProfitUsd: number;
  liveExecutionEnabled: boolean;
  hasExecutor: boolean;
}): { allowed: boolean; reason: string } {
  if (!params.liveExecutionEnabled) {
    return { allowed: false, reason: 'Live mode is off — simulation only (no tx sent).' };
  }
  if (!params.hasExecutor) {
    return { allowed: false, reason: 'No verified executor contract configured for this chain.' };
  }
  if (!params.result) {
    return { allowed: false, reason: 'Simulation did not return a result.' };
  }
  if (!params.result.success) {
    return { allowed: false, reason: params.result.revertInfo?.reason ?? 'Simulation reverted on pinned block.' };
  }
  if (params.result.netProfitUsd < params.minProfitUsd) {
    return {
      allowed: false,
      reason: `Net profit $${params.result.netProfitUsd.toFixed(2)} is below min profit $${params.minProfitUsd.toFixed(2)}.`,
    };
  }
  return { allowed: true, reason: `Verified +$${params.result.netProfitUsd.toFixed(2)} >= $${params.minProfitUsd.toFixed(2)}.` };
}
