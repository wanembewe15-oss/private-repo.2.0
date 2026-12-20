import { ethers } from 'ethers';
import type { ArbitrageOpportunity, ChainKey } from '../types/arbitrage.ts';
import type { EthCallFn, OnChainLegQuote } from './dexQuoter.ts';
import type { RouterResolution } from './routeValidation.ts';
import { getDexFeeBps } from './economics.ts';

const USD_QUOTES = new Set(['USDC', 'USDT', 'DAI', 'USDC.E', 'USDBC', 'USD₮0', 'USDT0']);

export type LegQuoterFn = (params: {
  chainId: ChainKey; dexName: string; routerKind: NonNullable<RouterResolution['kind']>;
  routerAddress: string; tokenIn: string; tokenOut: string; amountInRaw: bigint;
  poolAddress?: string | null; rawPairAddress?: string | null; ethCall: EthCallFn;
}) => Promise<OnChainLegQuote | null>;

export async function quoteComplexLegSpotUsd(params: {
  chainId: ChainKey; opp: ArbitrageOpportunity; side: 'buy' | 'sell'; router: RouterResolution;
  baseDecimals: number; quoteDecimals: number; wethUsd: number | null; ethCall: EthCallFn; quoteLeg: LegQuoterFn;
}): Promise<number | null> {
  const { opp, side, router, baseDecimals, quoteDecimals } = params;
  const quoteSym = opp.quoteSymbol.toUpperCase();
  const isUsd = USD_QUOTES.has(quoteSym);
  const isWeth = quoteSym === 'WETH' && (params.wethUsd ?? 0) > 0;
  if (!router.verified || !router.kind || !router.routerAddress || !(isUsd || isWeth)) return null;
  if (!ethers.isAddress(opp.baseAddress.toLowerCase()) || !ethers.isAddress(opp.quoteAddress.toLowerCase())) return null;
  const isBuy = side === 'buy';
  const dexName = isBuy ? opp.buyDex : opp.sellDex;
  const pairAddress = isBuy ? opp.buyPairAddress : opp.sellPairAddress;
  const refPrice = isBuy ? opp.buyPriceUsd : opp.sellPriceUsd;
  const quoteUnitUsd = isUsd ? 1 : (params.wethUsd ?? 0);
  if (!(refPrice > 0) || !(quoteUnitUsd > 0)) return null;
  const tokenIn = isBuy ? opp.quoteAddress : opp.baseAddress;
  const tokenOut = isBuy ? opp.baseAddress : opp.quoteAddress;
  const inDec = isBuy ? quoteDecimals : baseDecimals;
  const outDec = isBuy ? baseDecimals : quoteDecimals;
  const amountInFloat = Math.max(1e-6, 500 / (isBuy ? quoteUnitUsd : refPrice));
  const amountInRaw = ethers.parseUnits(amountInFloat.toFixed(Math.min(inDec, 8)), inDec);
  const q = await params.quoteLeg({ chainId: params.chainId, dexName, routerKind: router.kind, routerAddress: router.routerAddress, tokenIn, tokenOut, amountInRaw, poolAddress: pairAddress, rawPairAddress: pairAddress, ethCall: params.ethCall });
  const outFloat = q && q.amountOutRaw > 0n ? Number(ethers.formatUnits(q.amountOutRaw, outDec)) : 0;
  if (!(outFloat > 0)) return null;
  const feeBps = q!.feePpm !== null && q!.feePpm >= 0 ? q!.feePpm / 100 : getDexFeeBps(dexName);
  const feeFactor = Math.max(0.9, 1 - feeBps / 10_000);
  const netQuote = isBuy ? amountInFloat / outFloat : outFloat / amountInFloat;
  return (isBuy ? netQuote * feeFactor : netQuote / feeFactor) * quoteUnitUsd;
}
