import type { ArbitrageOpportunity } from '../types/arbitrage.ts';

export const L2_MIDCAP_PRIORITY_TOKENS = [
  'AERO',
  'CBBTC',
  'ARB',
  'GMX',
  'WSTETH',
  'OP',
] as const;

const L2_MIDCAP_TOKEN_SET = new Set<string>(L2_MIDCAP_PRIORITY_TOKENS);
const L2_NATIVE_CHAIN_SET = new Set<string>(['base', 'arbitrum', 'optimism']);

function extractPairSymbols(opp: Pick<ArbitrageOpportunity, 'baseSymbol' | 'quoteSymbol' | 'pair'>): string[] {
  const symbols: string[] = [];
  if (opp.baseSymbol) symbols.push(opp.baseSymbol.trim().toUpperCase());
  if (opp.quoteSymbol) symbols.push(opp.quoteSymbol.trim().toUpperCase());
  if (opp.pair) {
    for (const part of opp.pair.split(/[\/\-_:]/)) {
      const cleaned = part.trim().toUpperCase();
      if (cleaned) symbols.push(cleaned);
    }
  }
  return symbols;
}

export function isL2MidCapOpportunity(
  opp: Pick<ArbitrageOpportunity, 'baseSymbol' | 'quoteSymbol' | 'pair'>
): boolean {
  const symbols = extractPairSymbols(opp);
  return symbols.some((sym) => L2_MIDCAP_TOKEN_SET.has(sym));
}

/**
 * Surfaces L2-native and mid-cap pairs (AERO, cbBTC, ARB, GMX, wstETH, OP)
 * ahead of hyper-competitive WETH/USDC major pairs so retail/mid-tier executions
 * land with higher inclusion win rates.
 */
export function prioritizeL2MidCapOpportunities<T extends ArbitrageOpportunity>(
  opportunities: readonly T[]
): T[] {
  const indexed = opportunities.map((opp, index) => ({
    opp,
    index,
    isMidCap: isL2MidCapOpportunity(opp),
    isL2Chain: L2_NATIVE_CHAIN_SET.has(opp.chainId),
    isZeroFeeBalancer: opp.flashLoanProvider === 'balancer_v2',
  }));

  indexed.sort((a, b) => {
    if (a.isMidCap !== b.isMidCap) {
      return a.isMidCap ? -1 : 1;
    }
    if (a.isMidCap && b.isMidCap && a.isL2Chain !== b.isL2Chain) {
      return a.isL2Chain ? -1 : 1;
    }
    if (a.isZeroFeeBalancer !== b.isZeroFeeBalancer) {
      return a.isZeroFeeBalancer ? -1 : 1;
    }
    if (b.opp.netProfitUsd !== a.opp.netProfitUsd) {
      return b.opp.netProfitUsd - a.opp.netProfitUsd;
    }
    return a.index - b.index;
  });

  return indexed.map((entry) => entry.opp);
}
