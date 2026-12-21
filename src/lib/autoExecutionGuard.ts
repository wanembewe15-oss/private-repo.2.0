import { ethers } from 'ethers';
import type { ChainKey } from '../types/arbitrage.ts';

export interface AutoExecutionRules {
  enabled: boolean;
  allowedChains: ChainKey[];
  allowedPairs: string[];
  minNetProfitUsd: number;
  maxGasGwei: number;
  maxConsecutiveReverts: number;
  dailyLossCapUsd: number;
  requireAutoSweep: boolean;
}

export const DEFAULT_AUTO_EXECUTION_RULES: AutoExecutionRules = {
  enabled: process.env.AUTO_EXEC_ENABLED === 'true',
  allowedChains: ['base', 'arbitrum'],
  allowedPairs: ['WETH/USDC', 'CBBTC/WETH', 'AERO/USDC', 'ARB/USDC'],
  minNetProfitUsd: 2.0,
  maxGasGwei: 0.15,
  maxConsecutiveReverts: 3,
  dailyLossCapUsd: 25,
  requireAutoSweep: true,
};

export function evaluateAutoExecutionGuard(params: {
  rules: AutoExecutionRules;
  chainId: ChainKey;
  pair: string;
  netProfitUsd: number;
  gasGwei: number;
  consecutiveReverts: number;
  todayLiveLossUsd: number;
  operatorAddress: string | null;
  ownerAddress: string | null;
}): { allowed: boolean; reason: string } {
  const { rules } = params;
  if (!rules.enabled) return { allowed: false, reason: '24/7 auto-execution is paused (observe-only).' };
  if (!params.operatorAddress || !ethers.isAddress(params.operatorAddress)) {
    return { allowed: false, reason: 'OPERATOR_PRIVATE_KEY is not configured on the server.' };
  }
  if (params.ownerAddress && params.operatorAddress.toLowerCase() === params.ownerAddress.toLowerCase()) {
    return { allowed: false, reason: 'Security block: operator hot wallet must be separate from owner() withdrawal wallet.' };
  }
  if (!rules.allowedChains.includes(params.chainId)) {
    return { allowed: false, reason: `Chain ${params.chainId} is not in allowedChains.` };
  }
  const normPair = params.pair.trim().toUpperCase();
  if (!rules.allowedPairs.includes('*') && !rules.allowedPairs.map((p) => p.toUpperCase()).includes(normPair)) {
    return { allowed: false, reason: `Pair ${normPair} is not in allowedPairs whitelist.` };
  }
  if (params.consecutiveReverts >= rules.maxConsecutiveReverts) {
    return { allowed: false, reason: `Auto-paused: consecutive reverts (${params.consecutiveReverts}) reached limit (${rules.maxConsecutiveReverts}).` };
  }
  if (params.todayLiveLossUsd >= rules.dailyLossCapUsd) {
    return { allowed: false, reason: `Daily loss cap ($${rules.dailyLossCapUsd}) reached.` };
  }
  if (params.gasGwei > rules.maxGasGwei) {
    return { allowed: false, reason: `Gas ${params.gasGwei.toFixed(4)} gwei exceeds ceiling ${rules.maxGasGwei} gwei.` };
  }
  if (params.netProfitUsd < rules.minNetProfitUsd) {
    return { allowed: false, reason: `Net profit $${params.netProfitUsd.toFixed(2)} below minimum $${rules.minNetProfitUsd.toFixed(2)}.` };
  }
  return { allowed: true, reason: `Approved for 24/7 operator execution (+$${params.netProfitUsd.toFixed(2)}, FLAG_AUTO_SWEEP=${rules.requireAutoSweep}).` };
}
