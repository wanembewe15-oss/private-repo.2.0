import type { ArbitrageOpportunity, ChainKey } from '../types/arbitrage.ts';

export const MAX_OPPORTUNITY_BLOCK_AGE = 2;

export interface BlockAgeEvaluation {
  currentBlock: number;
  liquidityBlockHeight: number;
  blockAge: number;
  isStale: boolean;
}

export function evaluateOpportunityBlockAge(
  opp: Pick<ArbitrageOpportunity, 'chainId' | 'blockNumber' | 'liquidityBlockHeight'>,
  liveBlocksByChain: Partial<Record<ChainKey, number>>
): BlockAgeEvaluation {
  const liquidityBlockHeight =
    typeof opp.liquidityBlockHeight === 'number' && opp.liquidityBlockHeight > 0
      ? opp.liquidityBlockHeight
      : opp.blockNumber;
  const wsOrTelemetryHead = liveBlocksByChain[opp.chainId] ?? 0;
  const currentBlock = Math.max(opp.blockNumber || 0, wsOrTelemetryHead || 0);
  if (currentBlock <= 0 || liquidityBlockHeight <= 0) {
    return {
      currentBlock,
      liquidityBlockHeight,
      blockAge: 0,
      isStale: false,
    };
  }
  const blockAge = Math.max(0, currentBlock - liquidityBlockHeight);
  return {
    currentBlock,
    liquidityBlockHeight,
    blockAge,
    isStale: blockAge > MAX_OPPORTUNITY_BLOCK_AGE,
  };
}

export interface LiveProfitGateEvaluation {
  passed: boolean;
  expectedProfitBeforeGasUsd: number;
  estimatedGasCostUsd: number;
  slippageBufferUsd: number;
  expectedNetProfitUsd: number;
  requiredThresholdUsd: number;
  reason: string;
}

/**
 * Enforces the mandatory Live Mode net-profit gate:
 * `expectedNetProfit > estimatedGasCost + slippageBuffer`
 * where expectedNetProfit here represents gross spread net of DEX/flash-loan/MEV fees
 * compared against gas cost + slippage buffer (equivalently netProfitAfterGas > slippageBuffer).
 */
export function evaluateLiveProfitGate(params: {
  grossSpreadUsd: number;
  dexFeeUsd: number;
  flashLoanFeeUsd: number;
  mevBribeUsd?: number;
  estimatedGasCostUsd: number;
  borrowUsd: number;
  slippageBps: number;
}): LiveProfitGateEvaluation {
  const mevBribe = Math.max(0, params.mevBribeUsd ?? 0);
  const expectedProfitBeforeGasUsd = Number(
    (params.grossSpreadUsd - params.dexFeeUsd - params.flashLoanFeeUsd - mevBribe).toFixed(4)
  );
  const estimatedGasCostUsd = Number(Math.max(0, params.estimatedGasCostUsd).toFixed(4));
  const slippageBufferUsd = Number(
    Math.max(0, (params.borrowUsd * Math.max(0, params.slippageBps)) / 10_000).toFixed(4)
  );
  const requiredThresholdUsd = Number((estimatedGasCostUsd + slippageBufferUsd).toFixed(4));
  const expectedNetProfitUsd = Number(
    (expectedProfitBeforeGasUsd - estimatedGasCostUsd).toFixed(4)
  );

  const passed =
    expectedProfitBeforeGasUsd > requiredThresholdUsd && expectedNetProfitUsd > 0;

  return {
    passed,
    expectedProfitBeforeGasUsd,
    estimatedGasCostUsd,
    slippageBufferUsd,
    expectedNetProfitUsd,
    requiredThresholdUsd,
    reason: passed
      ? `Profit gate passed: pre-gas edge $${expectedProfitBeforeGasUsd.toFixed(2)} > gas $${estimatedGasCostUsd.toFixed(2)} + slippage buffer $${slippageBufferUsd.toFixed(2)}.`
      : `Profit gate blocked broadcast: pre-gas edge ($${expectedProfitBeforeGasUsd.toFixed(2)}) must exceed estimated gas ($${estimatedGasCostUsd.toFixed(2)}) + slippage buffer ($${slippageBufferUsd.toFixed(2)}) = $${requiredThresholdUsd.toFixed(2)}.`,
  };
}
