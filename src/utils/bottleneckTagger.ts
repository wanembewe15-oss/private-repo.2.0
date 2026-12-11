import type { ContractExecutionRecord } from '../types/arbitrage.ts';

export type ExecutionBottleneck = 'Frontrun' | 'Slippage' | 'Gas spike' | 'None';

export type BottleneckTrade = Pick<
  ContractExecutionRecord,
  'status' | 'detail' | 'expectedNetProfitUsd' | 'netPnlUsd' | 'gasPaidUsd' | 'blockAgeAtExecution'
> &
  Partial<
    Pick<
      ContractExecutionRecord,
      | 'mode'
      | 'estimatedGasUsd'
      | 'expectedSlippageUsd'
      | 'actualSlippageUsd'
      | 'blockDelayMs'
    >
  > & {
    revertReason?: string | null;
  };

export interface BottleneckStats {
  frontrunRatePct: number;
  slippageRatePct: number;
  gasSpikeRatePct: number;
  totalAnalyzed: number;
}

function isAnalyzable(trade: BottleneckTrade): boolean {
  return trade.status !== 'waiting' && trade.mode !== 'queued';
}

function toPct(count: number, total: number): number {
  return total > 0 ? Number(((count / total) * 100).toFixed(2)) : 0;
}

export function classifyExecutionBottleneck(trade: BottleneckTrade): ExecutionBottleneck {
  if (!isAnalyzable(trade)) return 'None';

  const reason = `${trade.revertReason ?? ''} ${trade.detail ?? ''}`.toLowerCase();
  if (/front[\s-]?run|sandwich|mev extraction|transaction replaced|nonce (?:too low|already used)/i.test(reason)) {
    return 'Frontrun';
  }
  if (/slippage|price impact|minimum (?:amount|output)|too little received|insufficient output|amountout|minout/i.test(reason)) {
    return 'Slippage';
  }
  if (/out of gas|intrinsic gas|gas too low/i.test(reason)) {
    return 'Gas spike';
  }

  const blockAge = trade.blockAgeAtExecution ?? 0;
  if (blockAge >= 2 || (trade.blockDelayMs ?? 0) >= 15_000) {
    return 'Frontrun';
  }

  const gasPaidUsd = trade.gasPaidUsd;
  const estimatedGasUsd = trade.estimatedGasUsd;
  if (
    typeof gasPaidUsd === 'number' &&
    typeof estimatedGasUsd === 'number' &&
    estimatedGasUsd >= 0 &&
    gasPaidUsd - estimatedGasUsd > Math.max(0.1, estimatedGasUsd * 0.2)
  ) {
    return 'Gas spike';
  }

  if (
    typeof trade.actualSlippageUsd === 'number' &&
    typeof trade.expectedSlippageUsd === 'number' &&
    trade.actualSlippageUsd - trade.expectedSlippageUsd >
      Math.max(1, trade.expectedSlippageUsd * 0.25)
  ) {
    return 'Slippage';
  }

  if (trade.status !== 'failed' && typeof trade.netPnlUsd === 'number') {
    const gasOverage =
      typeof gasPaidUsd === 'number' && typeof estimatedGasUsd === 'number'
        ? Math.max(0, gasPaidUsd - estimatedGasUsd)
        : 0;
    const unexplainedShortfall =
      trade.expectedNetProfitUsd - trade.netPnlUsd - gasOverage;
    const varianceThreshold = Math.max(
      1,
      typeof trade.expectedSlippageUsd === 'number'
        ? trade.expectedSlippageUsd * 0.25
        : Math.abs(trade.expectedNetProfitUsd) * 0.25
    );
    if (unexplainedShortfall > varianceThreshold) return 'Slippage';
  }

  return 'None';
}

export function summarizeBottleneckStats(trades: BottleneckTrade[]): BottleneckStats {
  const analyzed = trades.filter(isAnalyzable);
  let frontrunCount = 0;
  let slippageCount = 0;
  let gasSpikeCount = 0;

  for (const trade of analyzed) {
    switch (classifyExecutionBottleneck(trade)) {
      case 'Frontrun':
        frontrunCount += 1;
        break;
      case 'Slippage':
        slippageCount += 1;
        break;
      case 'Gas spike':
        gasSpikeCount += 1;
        break;
      default:
        break;
    }
  }

  return {
    frontrunRatePct: toPct(frontrunCount, analyzed.length),
    slippageRatePct: toPct(slippageCount, analyzed.length),
    gasSpikeRatePct: toPct(gasSpikeCount, analyzed.length),
    totalAnalyzed: analyzed.length,
  };
}
