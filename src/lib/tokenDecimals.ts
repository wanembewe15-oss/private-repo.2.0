import { ethers } from 'ethers';
import type { ChainKey } from '../types/arbitrage.ts';

export class TokenDecimalError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'TokenDecimalError';
  }
}

export interface TokenMetadata {
  symbol: string;
  decimals: number;
}

/**
 * Canonical verified ERC-20 token metadata per EVM chain (lowercase address keys).
 * Prevents assuming 18 decimals for 6-decimal stables (USDC/USDT) or 8-decimal assets (WBTC).
 */
export const CANONICAL_TOKENS: Partial<Record<ChainKey, Record<string, TokenMetadata>>> = {
  ethereum_sepolia: {
    '0x94a9d9ac8a22534e3faca9f4e7f2e2cf85d5e4c8': { symbol: 'USDC', decimals: 6 },
    '0xfff9976782d46cc05630d1f6ebab18b2324d6b14': { symbol: 'WETH', decimals: 18 },
    '0xc558dbdd856501fcd9aaf1e62eae57a9f0629a3c': { symbol: 'WETH', decimals: 18 },
  },
  base_sepolia: {
    '0x4200000000000000000000000000000000000006': { symbol: 'WETH', decimals: 18 },
    '0x036cbd53842c5426634e7929541ec2318f3dcf7c': { symbol: 'USDC', decimals: 6 },
  },
  ethereum: {
    '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': { symbol: 'WETH', decimals: 18 },
    '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': { symbol: 'WBTC', decimals: 8 },
    '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { symbol: 'USDC', decimals: 6 },
    '0xdac17f958d2ee523a2206206994597c13d831ec7': { symbol: 'USDT', decimals: 6 },
    '0x6b175474e89094c44da98b954eedeac495271d0f': { symbol: 'DAI', decimals: 18 },
    '0x94a9d9ac8a22534e3faca9f4e7f2e2cf85d5e4c8': { symbol: 'USDC', decimals: 6 },
    '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238': { symbol: 'USDC', decimals: 6 },
    '0xfff9976782d46cc05630d1f6ebab18b2324d6b14': { symbol: 'WETH', decimals: 18 },
    '0xc558dbdd856501fcd9aaf1e62eae57a9f0629a3c': { symbol: 'WETH', decimals: 18 },
    '0xaa8e23fb1079ea71e0a56f48a2aa51851d8433d0': { symbol: 'USDT', decimals: 6 },
  },
  arbitrum: {
    '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': { symbol: 'WETH', decimals: 18 },
    '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f': { symbol: 'WBTC', decimals: 8 },
    '0xaf88d065e77c8cc2239327c5edb3a432268e5831': { symbol: 'USDC', decimals: 6 },
    '0xff970a61a04b1ca14834a43f5de4533ebddb5cc8': { symbol: 'USDC.e', decimals: 6 },
    '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': { symbol: 'USDT', decimals: 6 },
    '0xda10009cbd5d07dd0cecc66161fc93d7c9000da1': { symbol: 'DAI', decimals: 18 },
    '0x912ce59144191c1204e64559fe8253a0e49e6548': { symbol: 'ARB', decimals: 18 },
    '0xfc5a1a6eb076a2c7ad06ed22c90d7e710e35ad0a': { symbol: 'GMX', decimals: 18 },
    '0x5979d7b546e38e414f7e9822514be443a4800529': { symbol: 'wstETH', decimals: 18 },
  },
  base: {
    '0x4200000000000000000000000000000000000006': { symbol: 'WETH', decimals: 18 },
    '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': { symbol: 'USDC', decimals: 6 },
    '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca': { symbol: 'USDbC', decimals: 6 },
    '0x50c5725949a6f0c72e6c4a641f24049a917db0cb': { symbol: 'DAI', decimals: 18 },
    '0x940181a94a35a4569e4529a3cdfb74e38fd98631': { symbol: 'AERO', decimals: 18 },
    '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': { symbol: 'cbBTC', decimals: 8 },
    '0xc1cba3fcea344f92d9239c08c0568f6f2f0ee452': { symbol: 'wstETH', decimals: 18 },
  },
  optimism: {
    '0x4200000000000000000000000000000000000006': { symbol: 'WETH', decimals: 18 },
    '0x68f180fcce6836688e9084f035309e29bf0a2095': { symbol: 'WBTC', decimals: 8 },
    '0x0b2c639c533813f4aa9d7837caf62653d097ff85': { symbol: 'USDC', decimals: 6 },
    '0x7f5c764cbc14f9669b88837ca1490cca17c31607': { symbol: 'USDC.e', decimals: 6 },
    '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58': { symbol: 'USDT', decimals: 6 },
    '0xda10009cbd5d07dd0cecc66161fc93d7c9000da1': { symbol: 'DAI', decimals: 18 },
    '0x4200000000000000000000000000000000000042': { symbol: 'OP', decimals: 18 },
    '0x1f32b1c2345538c0c6f582fcb022739c4a194ebb': { symbol: 'wstETH', decimals: 18 },
  },
  polygon: {
    '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270': { symbol: 'WPOL', decimals: 18 },
    '0x7ceb23fd6bc0add59e62ac25578270cff1b9f619': { symbol: 'WETH', decimals: 18 },
    '0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6': { symbol: 'WBTC', decimals: 8 },
    '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': { symbol: 'USDC', decimals: 6 },
    '0x2791bca1f2de4661ed88a30c99a7a9449aa84174': { symbol: 'USDC.e', decimals: 6 },
    '0xc2132d05d31c914a87c6611c10748aeb04b58e8f': { symbol: 'USDT', decimals: 6 },
  },
  bsc: {
    '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': { symbol: 'WBNB', decimals: 18 },
    '0x2170ed0880ac9a755fd29b2688956bd959f933f8': { symbol: 'ETH', decimals: 18 },
    '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': { symbol: 'BTCB', decimals: 18 },
    '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': { symbol: 'USDC', decimals: 18 },
    '0x55d398326f99059ff775485246999027b3197955': { symbol: 'USDT', decimals: 18 },
  },
  avalanche: {
    '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7': { symbol: 'WAVAX', decimals: 18 },
    '0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab': { symbol: 'WETH.e', decimals: 18 },
    '0x50b7545627a5162f82a992c33b87adc75187b218': { symbol: 'WBTC.e', decimals: 8 },
    '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': { symbol: 'USDC', decimals: 6 },
    '0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7': { symbol: 'USDT', decimals: 6 },
  },
  celo: {
    '0x471ece3750da237f93b8e339c536989b8978a438': { symbol: 'CELO', decimals: 18 },
    '0xceba9300f2b948710d2653dd7b07f33a8b32118c': { symbol: 'USDC', decimals: 6 },
  },
  linea: {
    '0xe5d7c2a44ffddf6b295a15c148167daaaf5cf34f': { symbol: 'WETH', decimals: 18 },
    '0x176211869ca2b568f2a7d4ee941e073a821ee1ff': { symbol: 'USDC', decimals: 6 },
  },
  zksync: {
    '0x5aea5775959fbc2557cc8789bc1bf90a239d9a91': { symbol: 'WETH', decimals: 18 },
    '0x1d17cbcf0d6d143135ae902365d2e5e2a16538d4': { symbol: 'USDC', decimals: 6 },
  },
  sonic: {
    '0x039e2fb66102314ce7b64ce5ce3e5183bc94ad38': { symbol: 'wS', decimals: 18 },
    '0x29219dd400f2bf60e5a23d13be72b486d4038894': { symbol: 'USDC', decimals: 6 },
  },
  unichain: {
    '0x4200000000000000000000000000000000000006': { symbol: 'WETH', decimals: 18 },
    '0x078d782b760474a361dda0af3839290b0ef57ad6': { symbol: 'USDC', decimals: 6 },
  },
  world: {
    '0x4200000000000000000000000000000000000006': { symbol: 'WETH', decimals: 18 },
    '0x79a02482a880bce3f13e09da970dc34db4cd24d1': { symbol: 'USDC', decimals: 6 },
  },
  xlayer: {
    '0xb6ceceab302e2e4948951ee7843fc24e92933061': { symbol: 'USDC', decimals: 6 },
  },
  ink: {
    '0x4200000000000000000000000000000000000006': { symbol: 'WETH', decimals: 18 },
    '0x2d270e6886d130d724215a266106e6832161eaed': { symbol: 'USDC', decimals: 6 },
  },
};

export function validateTokenDecimals(raw: unknown, tokenLabel = 'token'): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 36) {
    throw new TokenDecimalError(
      `Unsupported or invalid ${tokenLabel} decimals (${String(raw)}). Expected an integer between 0 and 36.`
    );
  }
  return raw;
}

export function lookupCanonicalToken(
  chainId: ChainKey,
  address: string
): TokenMetadata | null {
  if (!ethers.isAddress(address)) return null;
  const map = CANONICAL_TOKENS[chainId];
  if (!map) return null;
  return map[address.toLowerCase()] ?? null;
}

export async function resolveTokenDecimals(params: {
  chainId: ChainKey;
  address: string;
  tokenLabel?: string;
  providedDecimals?: unknown;
  fetchOnChainDecimals?: (tokenAddress: string) => Promise<number | null>;
}): Promise<{ decimals: number; source: 'explicit' | 'registry' | 'onchain_erc20' }> {
  const label = params.tokenLabel ?? 'token';
  if (!ethers.isAddress(params.address) || ethers.getAddress(params.address) === ethers.ZeroAddress) {
    throw new TokenDecimalError(`Cannot resolve decimals for invalid or zero ${label} address.`);
  }
  const checksum = ethers.getAddress(params.address);

  // Direct Sepolia token decimals avoid an RPC decimals() call for known testnet assets.
  const sepoliaTokenDecimals: Record<string, number> = {
    '0x94a9d9ac8a22534e3faca9f4e7f2e2cf85d5e4c8': 6,
    '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238': 6,
    '0xaa8e23fb1079ea71e0a56f48a2aa51851d8433d0': 6,
    '0xfff9976782d46cc05630d1f6ebab18b2324d6b14': 18,
    '0xc558dbdd856501fcd9aaf1e62eae57a9f0629a3c': 18,
  };
  const sepoliaDecimals = sepoliaTokenDecimals[params.address.toLowerCase()];
  if (sepoliaDecimals !== undefined) {
    return {
      decimals: validateTokenDecimals(sepoliaDecimals, label),
      source: 'registry',
    };
  }

  // 1. Explicit caller-supplied decimals (0 is valid; reject non-integer / out-of-range)
  if (
    params.providedDecimals !== undefined &&
    params.providedDecimals !== null &&
    params.providedDecimals !== ''
  ) {
    const parsed =
      typeof params.providedDecimals === 'string'
        ? Number(params.providedDecimals.trim())
        : params.providedDecimals;
    return {
      decimals: validateTokenDecimals(parsed, label),
      source: 'explicit',
    };
  }

  // 2. Canonical per-chain token registry
  const known = lookupCanonicalToken(params.chainId, checksum);
  if (known) {
    return {
      decimals: validateTokenDecimals(known.decimals, label),
      source: 'registry',
    };
  }

  // 3. On-chain ERC-20 decimals() call (0x313ce567)
  if (params.fetchOnChainDecimals) {
    const onChain = await params.fetchOnChainDecimals(checksum);
    if (onChain !== null) {
      return {
        decimals: validateTokenDecimals(onChain, label),
        source: 'onchain_erc20',
      };
    }
  }

  // Never silently assume 18 decimals for unknown tokens
  throw new TokenDecimalError(
    `Unknown ${label} decimals for ${checksum} on ${params.chainId}. Specify explicit token decimals (0-36) or ensure the ERC-20 contract implements decimals().`
  );
}

/**
 * Formats a positive USD amount into exact raw token base units given tokenPriceUsd and token decimals.
 * Avoids rounding to whole tokens and avoids JS Number overflow on large BigInts.
 */
export function parseUsdToTokenUnits(params: {
  usdAmount: number;
  tokenPriceUsd: number;
  decimals: number;
  allowZero?: boolean;
}): { rawUnits: bigint; tokenAmount: number; tokenAmountFixed: string } {
  const decimals = validateTokenDecimals(params.decimals, 'asset');
  if (!Number.isFinite(params.usdAmount) || params.usdAmount < 0 || (!params.allowZero && params.usdAmount <= 0)) {
    throw new TokenDecimalError('USD amount must be a positive finite number.');
  }
  if (!Number.isFinite(params.tokenPriceUsd) || params.tokenPriceUsd <= 0) {
    throw new TokenDecimalError('Token USD price must be greater than zero for unit conversion.');
  }

  const tokenAmount = params.usdAmount / params.tokenPriceUsd;
  const precision = Math.min(decimals, 8);
  const fixedStr = tokenAmount.toFixed(precision);
  const rawUnits = ethers.parseUnits(fixedStr, decimals);

  if (!params.allowZero && rawUnits <= 0n) {
    throw new TokenDecimalError(
      `USD amount $${params.usdAmount} at $${params.tokenPriceUsd}/token rounds to 0 base units at ${decimals} decimals.`
    );
  }

  return {
    rawUnits,
    tokenAmount: Number(fixedStr),
    tokenAmountFixed: fixedStr,
  };
}

/**
 * Scales a BigInt token amount by a floating-point ratio safely without losing 18-decimal precision.
 */
export function scaleBigIntByRatio(amount: bigint, ratio: number): bigint {
  if (amount < 0n) throw new TokenDecimalError('Cannot scale negative token amount.');
  if (!Number.isFinite(ratio) || ratio < 0) {
    throw new TokenDecimalError('Scale ratio must be a non-negative finite number.');
  }
  const scaledBps = BigInt(Math.round(ratio * 1_000_000));
  return (amount * scaledBps) / 1_000_000n;
}
