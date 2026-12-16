import type { MevProtectionMode } from '../types/arbitrage.ts';

const WRAPPED_NATIVE_BY_CHAIN: Readonly<Record<number, string>> = {
  1: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  10: '0x4200000000000000000000000000000000000006',
  56: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
  137: '0x0d500b1d8e8ef31e21c99d1dba6444d3adf1270',
  8453: '0x4200000000000000000000000000000000000006',
  84532: '0x4200000000000000000000000000000000000006',
  42161: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1',
  11155111: '0xfff9976782d46cc05630d1f6ebab18b2324d6b14',
};

const BUILDER_TIP_BPS: Partial<Record<MevProtectionMode, number>> = {
  flashbots_fast: 600,
  flashbots: 800,
};

export function getBuilderTipBps(
  chainId: number,
  profitAsset: string,
  relayMode: MevProtectionMode
): number {
  const wrappedNative = WRAPPED_NATIVE_BY_CHAIN[chainId];
  if (!wrappedNative || profitAsset.toLowerCase() !== wrappedNative) return 0;
  if (chainId !== 1 && chainId !== 11155111) return 0;
  return BUILDER_TIP_BPS[relayMode] ?? 0;
}

export function isWrappedNativeAsset(chainId: number, asset: string): boolean {
  const wrappedNative = WRAPPED_NATIVE_BY_CHAIN[chainId];
  return Boolean(wrappedNative && asset.toLowerCase() === wrappedNative);
}
