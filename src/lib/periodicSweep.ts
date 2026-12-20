import type { ArbitrageOpportunity } from '../types/arbitrage.ts';
import type { OpportunityEconomicsParams, OpportunityEconomicsResult } from './economics.ts';

const WATCHED_CHAINS = new Set(['base', 'arbitrum']);
const READABLE_DEX = (dex: string): boolean =>
  !/v4/i.test(dex) && /uniswap|aerodrome|camelot/i.test(dex);

export function classifyUnverifiedReason(opp: ArbitrageOpportunity): string | undefined {
  if (opp.verifiedBy === 'event_requote' || opp.verifiedBy === 'periodic_requote') return undefined;
  if (!WATCHED_CHAINS.has(opp.chainId)) return `Chain ${opp.chainName} not watched by on-chain collector`;
  if (!READABLE_DEX(opp.buyDex) || !READABLE_DEX(opp.sellDex)) {
    return `Venue (${opp.buyDex} -> ${opp.sellDex}) requires manual Fork Sim verification`;
  }
  return 'Awaiting periodic on-chain sweep';
}

export async function sweepCachedRoutesOnChain(params: {
  opportunities: ArbitrageOpportunity[];
  getChainHead: (chainId: string) => number | null;
  readLegPrice: (chainId: string, opp: ArbitrageOpportunity, side: 'buy' | 'sell') => Promise<number | null>;
  evaluate: (p: OpportunityEconomicsParams) => OpportunityEconomicsResult;
  onVerified: (updated: ArbitrageOpportunity) => void;
  maxRoutes?: number;
}): Promise<number> {
  const candidates = params.opportunities
    .filter((o) => WATCHED_CHAINS.has(o.chainId) && READABLE_DEX(o.buyDex) && READABLE_DEX(o.sellDex))
    .slice(0, params.maxRoutes ?? 8);
  let verifiedCount = 0;
  for (const opp of candidates) {
    try {
      const readBlock = params.getChainHead(opp.chainId) ?? opp.blockNumber;
      const [buy, sell] = await Promise.all([
        params.readLegPrice(opp.chainId, opp, 'buy'),
        params.readLegPrice(opp.chainId, opp, 'sell'),
      ]);
      if (buy === null || sell === null || !(buy > 0) || !(sell > 0)) continue;
      const econ = params.evaluate({
        buyPriceUsd: buy, sellPriceUsd: sell, buyDex: opp.buyDex, sellDex: opp.sellDex,
        buyLiquidityUsd: opp.buyLiquidityUsd, sellLiquidityUsd: opp.sellLiquidityUsd,
        estGasUsd: opp.estGasUsd, flashProvider: opp.flashLoanProvider,
        dataSource: opp.dataSource, baseAddress: opp.baseAddress, quoteAddress: opp.quoteAddress,
      });
      const head = params.getChainHead(opp.chainId) ?? readBlock;
      params.onVerified({
        ...opp,
        buyPriceUsd: buy, sellPriceUsd: sell, grossSpreadBps: econ.grossSpreadBps,
        optimalBorrowUsd: econ.optimalBorrowUsd, flashLoanFeeBps: econ.flashLoanFeeBps,
        flashLoanFeeUsd: econ.flashLoanFeeUsd, dexFeesUsd: econ.dexFeesUsd,
        slippageImpactUsd: econ.slippageImpactUsd, netProfitUsd: econ.netProfitUsd, netRoiBps: econ.netRoiBps,
        status: opp.status === 'observed' ? opp.status : econ.status,
        validationStage: opp.status === 'observed' ? opp.validationStage : econ.validationStage,
        blockNumber: head, blockAge: Math.max(0, head - readBlock),
        wsConnected: true, verifiedBy: 'periodic_requote', verifiedAtBlock: readBlock, detectedAt: Date.now(),
      });
      verifiedCount += 1;
    } catch {
      // skip failing pool on periodic sweep
    }
  }
  return verifiedCount;
}
