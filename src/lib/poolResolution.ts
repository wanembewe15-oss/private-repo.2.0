import { ethers } from 'ethers';
import type { ChainKey } from '../types/arbitrage.ts';

export interface IndexedDexPool {
  chainId: string;
  dexId: string;
  pairAddress: string;
  baseToken?: { address?: string };
  quoteToken?: { address?: string };
  labels?: string[];
  liquidity?: { usd?: number };
}

export function mergeIndexedDexPools(
  ...poolGroups: readonly (readonly IndexedDexPool[])[]
): IndexedDexPool[] {
  const merged = new Map<string, IndexedDexPool>();
  for (const pool of poolGroups.flat()) {
    const key = pool.pairAddress.toLowerCase();
    const existing = merged.get(key);
    if (!existing || (pool.liquidity?.usd ?? 0) > (existing.liquidity?.usd ?? 0)) {
      merged.set(key, pool);
    }
  }
  return [...merged.values()];
}

const DEX_BRANDS: Record<string, string[]> = {
  uniswap: ['uniswap'],
  pancakeswap: ['pancake', 'pancakeswap'],
  sushi: ['sushi', 'sushiswap'],
  aerodrome: ['aerodrome'],
  balancer: ['balancer'],
  curve: ['curve'],
  camelot: ['camelot'],
  baseswap: ['baseswap'],
  quickswap: ['quickswap'],
  velodrome: ['velodrome'],
  traderjoe: ['traderjoe', 'trader joe'],
  pangolin: ['pangolin'],
};

function dexLabelKey(dexName: string): string {
  return dexName.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function findIndexedDexPoolCandidates(
  pools: readonly IndexedDexPool[],
  chainId: ChainKey,
  dexName: string,
  tokenA: string,
  tokenB: string
): IndexedDexPool[] {
  if (
    !ethers.isAddress(tokenA) ||
    !ethers.isAddress(tokenB) ||
    tokenA.toLowerCase() === tokenB.toLowerCase()
  ) return [];
  const normalizedDex = dexLabelKey(dexName);
  const brand = Object.entries(DEX_BRANDS).find(([key]) => normalizedDex.includes(key));
  if (!brand) return [];
  const version = normalizedDex.match(/v([23])/i)?.[1];
  const matching = pools.filter((pool) => {
    if (pool.chainId.toLowerCase() !== chainId) return false;
    const dexId = dexLabelKey(pool.dexId);
    if (!brand[1].some((alias) => dexId.includes(dexLabelKey(alias)))) return false;
    const tokenAddresses = [pool.baseToken?.address, pool.quoteToken?.address];
    if (
      !tokenAddresses.every((address) => typeof address === 'string' && ethers.isAddress(address)) ||
      !tokenAddresses.some((address) => address!.toLowerCase() === tokenA.toLowerCase()) ||
      !tokenAddresses.some((address) => address!.toLowerCase() === tokenB.toLowerCase())
    ) {
      return false;
    }
    if (version) {
      const versionLabels = [pool.dexId, ...(pool.labels ?? [])]
        .join(' ')
        .match(/\bv([23])\b/gi)
        ?.map((label) => label.slice(-1));
      if (versionLabels?.length && versionLabels.some((label) => label !== version)) return false;
    }
    return ethers.isAddress(pool.pairAddress) && ethers.getAddress(pool.pairAddress) !== ethers.ZeroAddress;
  });
  matching.sort((left, right) => (right.liquidity?.usd ?? 0) - (left.liquidity?.usd ?? 0));
  return matching;
}

export function findIndexedDexPool(
  pools: readonly IndexedDexPool[],
  chainId: ChainKey,
  dexName: string,
  tokenA: string,
  tokenB: string
): IndexedDexPool | null {
  return findIndexedDexPoolCandidates(pools, chainId, dexName, tokenA, tokenB)[0] ?? null;
}
