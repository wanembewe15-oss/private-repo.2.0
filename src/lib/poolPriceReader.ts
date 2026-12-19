// Pure helpers for turning raw on-chain pool state into prices. No network access.
export const POOL_SELECTORS = {
  slot0: '0x3850c7bd',
  getReserves: '0x0902f1ac',
  token0: '0x0dfe1681',
  token1: '0xd21220a7',
  decimals: '0x313ce567',
  // Algebra (Camelot V3): first word of the result is the sqrt price, like slot0.
  globalState: '0xe76c01e4',
} as const;

const SCALE = 10n ** 36n;

export function readWord(hex: string, index: number): bigint {
  const body = hex.startsWith('0x') ? hex.slice(2) : hex;
  const chunk = body.slice(index * 64, (index + 1) * 64);
  if (chunk.length !== 64) throw new Error('eth_call result too short');
  return BigInt('0x' + chunk);
}

export function readAddress(hex: string, index: number): string {
  return '0x' + readWord(hex, index).toString(16).padStart(40, '0');
}

/** Uniswap V3-style: price of token0 denominated in token1, from slot0.sqrtPriceX96. */
export function v3Price1Per0(sqrtPriceX96: bigint, decimals0: number, decimals1: number): number {
  if (sqrtPriceX96 <= 0n) throw new Error('sqrtPriceX96 must be positive');
  const raw = Number((sqrtPriceX96 * sqrtPriceX96 * SCALE) >> 192n) / 1e36;
  return raw * 10 ** (decimals0 - decimals1);
}

/** Uniswap V2 / Aerodrome volatile style: price of token0 denominated in token1. */
export function v2Price1Per0(
  reserve0: bigint,
  reserve1: bigint,
  decimals0: number,
  decimals1: number
): number {
  if (reserve0 <= 0n || reserve1 <= 0n) throw new Error('pool has empty reserves');
  const raw = Number((reserve1 * SCALE) / reserve0) / 1e36;
  return raw * 10 ** (decimals0 - decimals1);
}

/** Converts a token1-per-token0 price into quote-per-base, given which token is the base. */
export function quotePerBase(price1Per0: number, token0: string, baseToken: string): number {
  if (!(price1Per0 > 0)) throw new Error('price must be positive');
  return token0.toLowerCase() === baseToken.toLowerCase() ? price1Per0 : 1 / price1Per0;
}

export function driftBps(onChainPrice: number, referencePrice: number): number {
  return referencePrice > 0 ? ((onChainPrice - referencePrice) / referencePrice) * 10_000 : 0;
}
