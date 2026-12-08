import { ethers } from 'ethers';

export interface DecodedAaveReserve {
  isActive: boolean;
  isFrozen: boolean;
  borrowingEnabled: boolean;
  isPaused: boolean;
  flashLoanEnabled: boolean;
  aTokenAddress: string;
}

/**
 * Decodes Aave V3 Pool.getReserveData(asset) word 0 configuration bitmap and word 8 aTokenAddress.
 */
export function decodeAaveReserveData(hexResult: string): DecodedAaveReserve {
  const clean = hexResult.startsWith('0x') ? hexResult.slice(2) : hexResult;
  if (clean.length < 64 * 9) {
    throw new Error('Unexpected Aave getReserveData payload length');
  }

  const configMap = BigInt('0x' + clean.slice(0, 64));
  const isActive = ((configMap >> 56n) & 1n) === 1n;
  const isFrozen = ((configMap >> 57n) & 1n) === 1n;
  const borrowingEnabled = ((configMap >> 58n) & 1n) === 1n;
  const isPaused = ((configMap >> 60n) & 1n) === 1n;
  // Bit 63 is FLASHLOAN_ENABLED_MASK in Aave V3.1+. On earlier V3 deployments bit 63 may be 0 while active reserves allow flash loans.
  const explicitFlashBit = ((configMap >> 63n) & 1n) === 1n;
  const flashLoanEnabled = isActive && !isPaused && (explicitFlashBit || borrowingEnabled);

  const aTokenWord = clean.slice(64 * 8, 64 * 9);
  const aTokenAddress = ethers.getAddress('0x' + aTokenWord.slice(24));

  return {
    isActive,
    isFrozen,
    borrowingEnabled,
    isPaused,
    flashLoanEnabled,
    aTokenAddress,
  };
}

/**
 * Scales Balancer ProtocolFeesCollector.getFlashLoanFeePercentage() (1e18 = 100%) into basis points.
 */
export function balancerFeeWeiToBps(feePercentageWei: bigint): number {
  // 1e18 = 100% = 10,000 bps -> divide by 1e14
  return Number(feePercentageWei) / 1e14;
}

/**
 * Scales Uniswap V3 pool fee (1e6 = 100%, e.g. 500 = 0.05%) into basis points.
 */
export function uniswapFeeTierToBps(feeTier: number): number {
  return feeTier / 100;
}
