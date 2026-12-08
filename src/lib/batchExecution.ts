import type { ArbitrageOpportunity, ChainKey } from '../types/arbitrage.ts';
import { evaluateOpportunityBlockAge, MAX_OPPORTUNITY_BLOCK_AGE } from './blockAge.ts';
import { extractPoolAddress } from './routeValidation.ts';

export const MAX_BATCH_OPPORTUNITIES = 6;

export type BatchConflictReason =
  | 'duplicate'
  | 'different_chain'
  | 'stale_block'
  | 'unprofitable'
  | 'batch_limit'
  | 'shared_pool'
  | 'same_dex_pair';

export interface BatchConflictEvaluation {
  conflict: boolean;
  reason?: BatchConflictReason;
  conflictingId?: string;
  detail?: string;
}

function normalizePairKey(opp: Pick<ArbitrageOpportunity, 'pair' | 'baseAddress' | 'quoteAddress'>): string {
  if (opp.baseAddress && opp.quoteAddress) {
    const tokens = [opp.baseAddress.toLowerCase(), opp.quoteAddress.toLowerCase()].sort();
    return `${tokens[0]}:${tokens[1]}`;
  }
  return opp.pair.toUpperCase().replace(/\s+/g, '');
}

function normalizeDexKey(dexName: string): string {
  return dexName.trim().toLowerCase().replace(/\s+/g, ' ');
}

function collectOpportunityPools(
  opp: Pick<ArbitrageOpportunity, 'buyPairAddress' | 'sellPairAddress'>
): string[] {
  const pools: string[] = [];
  const buyPool = extractPoolAddress(opp.buyPairAddress);
  const sellPool = extractPoolAddress(opp.sellPairAddress);
  if (buyPool) pools.push(buyPool.toLowerCase());
  if (sellPool) pools.push(sellPool.toLowerCase());
  return pools;
}

/**
 * Evaluates whether adding `candidate` to `selected` creates a chain, freshness,
 * profitability, pool-liquidity, or DEX-pair contention conflict in a single atomic multi-call tx.
 */
export function detectBatchOpportunityConflict(
  candidate: ArbitrageOpportunity,
  selected: readonly ArbitrageOpportunity[],
  liveBlocksByChain: Partial<Record<ChainKey, number>> = {}
): BatchConflictEvaluation {
  if (selected.some((item) => item.id === candidate.id)) {
    return {
      conflict: true,
      reason: 'duplicate',
      conflictingId: candidate.id,
      detail: 'Already selected in batch.',
    };
  }

  if (selected.length >= MAX_BATCH_OPPORTUNITIES) {
    return {
      conflict: true,
      reason: 'batch_limit',
      detail: `Batch limit reached (max ${MAX_BATCH_OPPORTUNITIES} calls per transaction).`,
    };
  }

  if (candidate.netProfitUsd <= 0) {
    return {
      conflict: true,
      reason: 'unprofitable',
      detail: `Negative/zero net profit ($${candidate.netProfitUsd.toFixed(2)}).`,
    };
  }

  const ageEval = evaluateOpportunityBlockAge(candidate, liveBlocksByChain);
  if (ageEval.isStale) {
    return {
      conflict: true,
      reason: 'stale_block',
      detail: `Stale liquidity quote (block age ${ageEval.blockAge} > ${MAX_OPPORTUNITY_BLOCK_AGE}).`,
    };
  }

  if (selected.length > 0 && candidate.chainId !== selected[0].chainId) {
    return {
      conflict: true,
      reason: 'different_chain',
      conflictingId: selected[0].id,
      detail: `Requires ${selected[0].chainName} (single tx cannot span multiple chains).`,
    };
  }

  const candidatePools = collectOpportunityPools(candidate);
  const candidatePairKey = normalizePairKey(candidate);
  const candidateBuyDex = normalizeDexKey(candidate.buyDex);
  const candidateSellDex = normalizeDexKey(candidate.sellDex);

  for (const existing of selected) {
    const existingPools = collectOpportunityPools(existing);
    for (const pool of candidatePools) {
      if (existingPools.includes(pool)) {
        return {
          conflict: true,
          reason: 'shared_pool',
          conflictingId: existing.id,
          detail: `Pool contention with ${existing.pair} on ${pool.slice(0, 8)}...${pool.slice(-4)}.`,
        };
      }
    }

    const existingPairKey = normalizePairKey(existing);
    if (candidatePairKey === existingPairKey) {
      const existingBuyDex = normalizeDexKey(existing.buyDex);
      const existingSellDex = normalizeDexKey(existing.sellDex);
      if (
        candidateBuyDex === existingBuyDex ||
        candidateBuyDex === existingSellDex ||
        candidateSellDex === existingBuyDex ||
        candidateSellDex === existingSellDex
      ) {
        return {
          conflict: true,
          reason: 'same_dex_pair',
          conflictingId: existing.id,
          detail: `Overlapping ${candidate.pair} route with ${existing.pair} (${existing.buyDex} → ${existing.sellDex}).`,
        };
      }
    }
  }

  return { conflict: false };
}

export interface BatchValidationSummary {
  valid: boolean;
  errors: string[];
  chainId: ChainKey | null;
}

export function validateNonConflictingBatch(
  items: readonly ArbitrageOpportunity[],
  liveBlocksByChain: Partial<Record<ChainKey, number>> = {}
): BatchValidationSummary {
  if (items.length < 2) {
    return {
      valid: false,
      errors: ['Select at least 2 non-conflicting profitable opportunities for a batch transaction.'],
      chainId: items[0]?.chainId ?? null,
    };
  }

  if (items.length > MAX_BATCH_OPPORTUNITIES) {
    return {
      valid: false,
      errors: [`Batch cannot exceed ${MAX_BATCH_OPPORTUNITIES} calls per transaction.`],
      chainId: items[0]?.chainId ?? null,
    };
  }

  const accepted: ArbitrageOpportunity[] = [];
  const errors: string[] = [];

  for (const item of items) {
    const res = detectBatchOpportunityConflict(item, accepted, liveBlocksByChain);
    if (res.conflict) {
      errors.push(`${item.pair}: ${res.detail ?? res.reason}`);
    } else {
      accepted.push(item);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    chainId: items[0]?.chainId ?? null,
  };
}

/**
 * Selects up to `maxItems` highest-profit non-conflicting opportunities on a single chain.
 * If `preferredChainId` is omitted or `'all'`, chooses the chain yielding the highest combined batch profit.
 */
export function selectNonConflictingBatch(
  opportunities: readonly ArbitrageOpportunity[],
  options?: {
    preferredChainId?: ChainKey | 'all';
    liveBlocksByChain?: Partial<Record<ChainKey, number>>;
    maxItems?: number;
  }
): ArbitrageOpportunity[] {
  const maxItems = Math.min(MAX_BATCH_OPPORTUNITIES, Math.max(2, options?.maxItems ?? 4));
  const liveBlocks = options?.liveBlocksByChain ?? {};

  const candidateChains: ChainKey[] =
    options?.preferredChainId && options.preferredChainId !== 'all'
      ? [options.preferredChainId]
      : Array.from(new Set(opportunities.map((o) => o.chainId)));

  let bestBatch: ArbitrageOpportunity[] = [];
  let bestProfit = -Infinity;

  for (const chainId of candidateChains) {
    const chainSorted = opportunities
      .filter((o) => o.chainId === chainId && o.netProfitUsd > 0)
      .slice()
      .sort((a, b) => b.netProfitUsd - a.netProfitUsd);

    const selected: ArbitrageOpportunity[] = [];
    for (const candidate of chainSorted) {
      if (selected.length >= maxItems) break;
      const conflict = detectBatchOpportunityConflict(candidate, selected, liveBlocks);
      if (!conflict.conflict) {
        selected.push(candidate);
      }
    }

    const totalProfit = selected.reduce((sum, item) => sum + item.netProfitUsd, 0);
    if (
      selected.length >= 2 &&
      (totalProfit > bestProfit || (totalProfit === bestProfit && selected.length > bestBatch.length))
    ) {
      bestBatch = selected;
      bestProfit = totalProfit;
    }
  }

  return bestBatch;
}
