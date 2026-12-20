import { ethers } from 'ethers';
import type { EncodeDirectPoolHop } from './executorAbi.ts';

export interface TriangularHopInput {
  asset: string;
  quoteAsset: string;
  midAsset: string;
  hop1Pool: string;
  hop1DexType: 0 | 1 | 2 | 3 | 4 | 5;
  hop1PoolId?: string;
  hop2Pool: string;
  hop2DexType: 0 | 1 | 2 | 3 | 4 | 5;
  hop2PoolId?: string;
  hop3Pool: string;
  hop3DexType: 0 | 1 | 2 | 3 | 4 | 5;
  hop3PoolId?: string;
}

function normAddr(raw: string): string | null {
  const clean = raw.trim().toLowerCase();
  if (!ethers.isAddress(clean) || clean === ethers.ZeroAddress) return null;
  return ethers.getAddress(clean);
}

export function buildTriangularDirectHops(p: TriangularHopInput): EncodeDirectPoolHop[] {
  const asset = normAddr(p.asset);
  const quoteAsset = normAddr(p.quoteAsset);
  const midAsset = normAddr(p.midAsset);
  const hop1Pool = normAddr(p.hop1Pool);
  const hop2Pool = normAddr(p.hop2Pool);
  const hop3Pool = normAddr(p.hop3Pool);
  if (!asset || !quoteAsset || !midAsset || !hop1Pool || !hop2Pool || !hop3Pool) {
    throw new Error('All 3 tokens and 3 pool addresses must be valid non-zero EVM addresses.');
  }
  const [a, q, m] = [asset.toLowerCase(), quoteAsset.toLowerCase(), midAsset.toLowerCase()];
  if (a === q || q === m || a === m) {
    throw new Error('Triangular cycle requires 3 distinct tokens (asset -> quote -> mid -> asset).');
  }
  return [
    {
      pool: hop1Pool,
      dexType: p.hop1DexType,
      zeroForOne: a < q,
      tokenIn: asset,
      tokenOut: quoteAsset,
      ...(p.hop1DexType === 2 ? { poolId: p.hop1PoolId ?? ethers.ZeroHash } : {}),
    },
    {
      pool: hop2Pool,
      dexType: p.hop2DexType,
      zeroForOne: q < m,
      tokenIn: quoteAsset,
      tokenOut: midAsset,
      ...(p.hop2DexType === 2 ? { poolId: p.hop2PoolId ?? ethers.ZeroHash } : {}),
    },
    {
      pool: hop3Pool,
      dexType: p.hop3DexType,
      zeroForOne: m < a,
      tokenIn: midAsset,
      tokenOut: asset,
      ...(p.hop3DexType === 2 ? { poolId: p.hop3PoolId ?? ethers.ZeroHash } : {}),
    },
  ];
}
