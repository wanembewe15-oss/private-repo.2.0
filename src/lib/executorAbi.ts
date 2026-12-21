import { ethers } from 'ethers';
import { FLASH_EXECUTOR_ARTIFACT } from '../generated/FlashArbitrageExecutor.artifact.ts';
import type { FlashLoanProviderKey } from '../types/arbitrage.ts';

export const FLASH_EXECUTOR_ABI = FLASH_EXECUTOR_ARTIFACT.abi;
export const FLASH_EXECUTOR_BYTECODE = FLASH_EXECUTOR_ARTIFACT.bytecode;
export const FLASH_EXECUTOR_SOLC_VERSION = FLASH_EXECUTOR_ARTIFACT.solcVersion;

export const flashExecutorInterface = new ethers.Interface(FLASH_EXECUTOR_ABI);

export const FLAG_AUTO_SWEEP = 0x01;
export const FLAG_INVENTORY_ONLY = 0x02;
const ALLOWED_FLAGS_MASK = FLAG_AUTO_SWEEP | FLAG_INVENTORY_ONLY;

export const LENDER_TYPE_INDEX = {
  aave_v3: 0,
  balancer_v2: 1,
  uniswap_v3: 2,
  uniswap_v2: 3,
} as const;

export type SupportedExecutorLender = keyof typeof LENDER_TYPE_INDEX;

export function isSupportedExecutorLender(
  provider: FlashLoanProviderKey | string
): provider is SupportedExecutorLender {
  return (
    provider === 'aave_v3' ||
    provider === 'balancer_v2' ||
    provider === 'uniswap_v3' ||
    provider === 'uniswap_v2'
  );
}

export interface EncodeFlashArbitrageParams {
  lender: FlashLoanProviderKey;
  asset: string;
  amount: bigint;
  minProfit: bigint;
  flags?: number;
  deadline?: number | bigint;
  maxBaseFee?: bigint;
  builderTipBps?: number;
  hops: readonly EncodeDirectPoolHop[];
}

export interface EncodeDirectPoolHop {
  pool: string;
  dexType: 0 | 1 | 2 | 3 | 4 | 5;
  zeroForOne: boolean;
  poolId?: string;
  tokenIn?: string;
  tokenOut?: string;
  curveI?: number;
  curveJ?: number;
}

export function encodePackedRoute(params: Pick<
  EncodeFlashArbitrageParams,
  'flags' | 'deadline' | 'maxBaseFee' | 'minProfit' | 'builderTipBps' | 'hops'
>): string {
  const flags = params.flags ?? 0;
  const deadline = BigInt(params.deadline ?? 0);
  const maxBaseFee = params.maxBaseFee ?? 0n;
  const builderTipBps = params.builderTipBps ?? 0;
  const hops = params.hops;

  if (!Number.isInteger(flags) || (flags & ~ALLOWED_FLAGS_MASK) !== 0) {
    throw new Error('Packed route flags may only set FLAG_AUTO_SWEEP (0x01) or FLAG_INVENTORY_ONLY (0x02).');
  }
  if (deadline < 0n || deadline >= 1n << 40n) {
    throw new Error('deadline must fit in uint40.');
  }
  if (maxBaseFee < 0n || maxBaseFee >= 1n << 64n) {
    throw new Error('maxBaseFee must fit in uint64.');
  }
  if (!Number.isInteger(builderTipBps) || builderTipBps < 0 || builderTipBps > 10_000) {
    throw new Error('builderTipBps must be an integer between 0 and 10000.');
  }
  if (params.minProfit < 0n || params.minProfit >= 1n << 256n) {
    throw new Error('minProfit must fit in uint256.');
  }
  if (hops.length === 0 || hops.length > 8) {
    throw new Error('Packed route must contain between 1 and 8 hops.');
  }

  const packedParts: string[] = [
    ethers.solidityPacked(
      ['uint8', 'uint40', 'uint64', 'uint256', 'uint16', 'uint8'],
      [flags, deadline, maxBaseFee, params.minProfit, builderTipBps, hops.length]
    ),
  ];

  for (const [index, hop] of hops.entries()) {
    if (!ethers.isAddress(hop.pool) || ethers.getAddress(hop.pool) === ethers.ZeroAddress) {
      throw new Error(`Hop #${index + 1}: invalid or zero pool address.`);
    }
    if (hop.dexType < 0 || hop.dexType > 5) {
      throw new Error(`Hop #${index + 1}: unsupported DEX type.`);
    }

    packedParts.push(
      ethers.solidityPacked(
        ['uint8', 'uint8', 'address'],
        [hop.dexType, hop.zeroForOne ? 1 : 0, ethers.getAddress(hop.pool)]
      )
    );

    if (hop.dexType === 2) {
      const poolId = hop.poolId;
      const tokenIn = hop.tokenIn;
      const tokenOut = hop.tokenOut;
      if (!poolId || !/^0x[0-9a-fA-F]{64}$/.test(poolId) || BigInt(poolId) === 0n) {
        throw new Error(`Hop #${index + 1}: Balancer hop requires a non-zero bytes32 poolId.`);
      }
      if (ethers.getAddress(`0x${poolId.slice(2, 42)}`) !== ethers.getAddress(hop.pool)) {
        throw new Error(`Hop #${index + 1}: Balancer pool address must match the poolId prefix.`);
      }
      if (
        !tokenIn ||
        !tokenOut ||
        !ethers.isAddress(tokenIn) ||
        !ethers.isAddress(tokenOut) ||
        ethers.getAddress(tokenIn) === ethers.ZeroAddress ||
        ethers.getAddress(tokenOut) === ethers.ZeroAddress ||
        ethers.getAddress(tokenIn) === ethers.getAddress(tokenOut)
      ) {
        throw new Error(`Hop #${index + 1}: Balancer hop requires distinct non-zero token addresses.`);
      }
      packedParts.push(
        ethers.solidityPacked(
          ['bytes32', 'address', 'address'],
          [poolId, ethers.getAddress(tokenIn), ethers.getAddress(tokenOut)]
        )
      );
    } else if (hop.dexType === 4) {
      if (
        !Number.isInteger(hop.curveI) ||
        !Number.isInteger(hop.curveJ) ||
        hop.curveI! < 0 ||
        hop.curveI! > 127 ||
        hop.curveJ! < 0 ||
        hop.curveJ! > 127 ||
        hop.curveI === hop.curveJ ||
        !hop.tokenIn ||
        !ethers.isAddress(hop.tokenIn) ||
        ethers.getAddress(hop.tokenIn) === ethers.ZeroAddress
      ) {
        throw new Error(`Hop #${index + 1}: Curve hop requires valid i, j, and tokenIn metadata.`);
      }
      packedParts.push(
        ethers.solidityPacked(
          ['uint8', 'uint8', 'address'],
          [hop.curveI, hop.curveJ, ethers.getAddress(hop.tokenIn)]
        )
      );
    }
  }
  return ethers.concat(packedParts);
}

export interface DecodedPackedRoute {
  flags: number;
  deadline: number;
  maxBaseFee: bigint;
  minProfit: bigint;
  builderTipBps: number;
  hops: Array<{
    dexType: 0 | 1 | 2 | 3 | 4 | 5;
    zeroForOne: boolean;
    pool: string;
    poolId?: string;
    tokenIn?: string;
    tokenOut?: string;
    curveI?: number;
    curveJ?: number;
  }>;
}

export function decodePackedRoute(packedRoute: string): DecodedPackedRoute {
  const bytes = ethers.getBytes(packedRoute);
  if (bytes.length < 49) throw new Error('Packed route is shorter than its 49-byte header.');
  const flags = bytes[0]!;
  const deadline = Number(BigInt(ethers.hexlify(bytes.slice(1, 6))));
  const maxBaseFee = BigInt(ethers.hexlify(bytes.slice(6, 14)));
  const minProfit = BigInt(ethers.hexlify(bytes.slice(14, 46)));
  const builderTipBps = Number(BigInt(ethers.hexlify(bytes.slice(46, 48))));
  const hopCount = bytes[48]!;

  if (hopCount === 0 || hopCount > 8) {
    throw new Error('Packed route must contain between 1 and 8 hops.');
  }
  if ((flags & ~ALLOWED_FLAGS_MASK) !== 0 || builderTipBps > 10_000) {
    throw new Error('Packed route header contains unsupported values.');
  }

  const hops: DecodedPackedRoute['hops'] = [];
  let cursor = 49;
  for (let i = 0; i < hopCount; i++) {
    if (cursor + 22 > bytes.length) throw new Error(`Packed route hop #${i + 1} is truncated.`);
    const dexType = bytes[cursor]!;
    const direction = bytes[cursor + 1]!;
    if (dexType > 5 || direction > 1) throw new Error(`Packed route hop #${i + 1} is invalid.`);
    const pool = ethers.getAddress(ethers.hexlify(bytes.slice(cursor + 2, cursor + 22)));
    if (pool === ethers.ZeroAddress) throw new Error(`Packed route hop #${i + 1} has a zero pool.`);
    const hop = {
      dexType: dexType as 0 | 1 | 2 | 3 | 4 | 5,
      zeroForOne: direction === 1,
      pool,
    };
    cursor += 22;
    if (hop.dexType === 2) {
      if (cursor + 72 > bytes.length) throw new Error(`Packed Balancer hop #${i + 1} is truncated.`);
      const poolId = ethers.hexlify(bytes.slice(cursor, cursor + 32));
      const tokenIn = ethers.getAddress(ethers.hexlify(bytes.slice(cursor + 32, cursor + 52)));
      const tokenOut = ethers.getAddress(ethers.hexlify(bytes.slice(cursor + 52, cursor + 72)));
      if (
        poolId === ethers.ZeroHash ||
        ethers.getAddress(`0x${poolId.slice(2, 42)}`) !== hop.pool ||
        tokenIn === ethers.ZeroAddress ||
        tokenOut === ethers.ZeroAddress ||
        tokenIn === tokenOut
      ) {
        throw new Error(`Packed Balancer hop #${i + 1} contains invalid pool data.`);
      }
      Object.assign(hop, { poolId, tokenIn, tokenOut });
      cursor += 72;
    } else if (hop.dexType === 4) {
      if (cursor + 22 > bytes.length) throw new Error(`Packed Curve hop #${i + 1} is truncated.`);
      const curveI = bytes[cursor]!;
      const curveJ = bytes[cursor + 1]!;
      const tokenIn = ethers.getAddress(ethers.hexlify(bytes.slice(cursor + 2, cursor + 22)));
      if (curveI > 127 || curveJ > 127 || curveI === curveJ || tokenIn === ethers.ZeroAddress) {
        throw new Error(`Packed Curve hop #${i + 1} contains invalid pool data.`);
      }
      Object.assign(hop, { curveI, curveJ, tokenIn });
      cursor += 22;
    }
    hops.push(hop);
  }
  if (cursor !== bytes.length) throw new Error('Packed route has trailing bytes.');
  return { flags, deadline, maxBaseFee, minProfit, builderTipBps, hops };
}

function validateFlashCall(
  params: EncodeFlashArbitrageParams,
  index?: number
): { lender: SupportedExecutorLender; asset: string; route: string } {
  const prefix = index === undefined ? '' : `Batch item #${index + 1}: `;
  if (!isSupportedExecutorLender(params.lender)) {
    throw new Error(`${prefix}flash-loan provider "${params.lender}" is unsupported.`);
  }
  if (!ethers.isAddress(params.asset) || ethers.getAddress(params.asset) === ethers.ZeroAddress) {
    throw new Error(`${prefix}invalid or zero borrowed asset address.`);
  }
  if (params.amount <= 0n) throw new Error(`${prefix}flash borrow amount must be greater than 0.`);
  if (
    params.lender === 'uniswap_v3' &&
    params.hops[0]?.dexType !== 0 &&
    params.hops[0]?.dexType !== 1
  ) {
    throw new Error(`${prefix}This first-hop DEX requires an Aave V3 or Balancer V2 fallback lender.`);
  }
  if ((params.lender as string) === 'uniswap_v2' && params.hops[0]?.dexType !== 0) {
    throw new Error(`${prefix}Uniswap V2 flash swap requires a Uniswap V2 first hop.`);
  }
  return {
    lender: params.lender,
    asset: ethers.getAddress(params.asset),
    route: encodePackedRoute(params),
  };
}

export function encodeExecuteFlashArbitrage(params: EncodeFlashArbitrageParams): string {
  const validated = validateFlashCall(params);
  return flashExecutorInterface.encodeFunctionData('executeFlashArbitrage', [
    LENDER_TYPE_INDEX[validated.lender],
    validated.asset,
    params.amount,
    validated.route,
  ]);
}

export function updateExecuteFlashArbitrageCalldata(
  calldata: string,
  additionalMinProfit: bigint,
  builderTipBps?: number
): string {
  if (additionalMinProfit < 0n) throw new Error('Additional minProfit cannot be negative.');
  const parsed = flashExecutorInterface.parseTransaction({ data: calldata });
  if (!parsed || parsed.name !== 'executeFlashArbitrage') {
    throw new Error('Only executeFlashArbitrage calldata can be adjusted.');
  }
  const route = decodePackedRoute(String(parsed.args[3]));
  const updatedRoute = encodePackedRoute({
    flags: route.flags,
    deadline: route.deadline,
    maxBaseFee: route.maxBaseFee,
    minProfit: route.minProfit + additionalMinProfit,
    builderTipBps: builderTipBps ?? route.builderTipBps,
    hops: route.hops,
  });
  return flashExecutorInterface.encodeFunctionData('executeFlashArbitrage', [
    parsed.args[0],
    parsed.args[1],
    parsed.args[2],
    updatedRoute,
  ]);
}

export function calculateNativeBuilderTip(
  profitAfterRepayment: bigint,
  minProfit: bigint,
  builderTipBps: number
): bigint {
  if (profitAfterRepayment < minProfit) throw new Error('Profit after repayment is below minProfit.');
  if (!Number.isInteger(builderTipBps) || builderTipBps < 0 || builderTipBps > 10_000) {
    throw new Error('builderTipBps must be an integer between 0 and 10000.');
  }
  const distributableProfit = profitAfterRepayment - minProfit;
  return (distributableProfit / 10_000n) * BigInt(builderTipBps) +
    ((distributableProfit % 10_000n) * BigInt(builderTipBps)) / 10_000n;
}

export function encodeExecuteBatchFlashArbitrage(calls: readonly EncodeFlashArbitrageParams[]): string {
  if (!Array.isArray(calls) || calls.length === 0 || calls.length > 10) {
    throw new Error('Batch arbitrage transaction must contain between 1 and 10 calls.');
  }
  const formattedCalls = calls.map((params, index) => {
    const validated = validateFlashCall(params, index);
    return {
      lender: LENDER_TYPE_INDEX[validated.lender],
      asset: validated.asset,
      amount: params.amount,
      route: validated.route,
    };
  });
  return flashExecutorInterface.encodeFunctionData('executeBatchFlashArbitrage', [formattedCalls]);
}

export function encodeSweepToken(tokenAddress: string, recipientAddress: string): string {
  if (!ethers.isAddress(tokenAddress) || ethers.getAddress(tokenAddress) === ethers.ZeroAddress) {
    throw new Error('Invalid or zero ERC-20 token address to sweep.');
  }
  if (!ethers.isAddress(recipientAddress) || ethers.getAddress(recipientAddress) === ethers.ZeroAddress) {
    throw new Error('Invalid or zero recipient wallet address.');
  }
  return flashExecutorInterface.encodeFunctionData('sweepToken(address,address)', [
    ethers.getAddress(tokenAddress),
    ethers.getAddress(recipientAddress),
  ]);
}

export function encodeSweepETH(recipientAddress: string): string {
  if (!ethers.isAddress(recipientAddress) || ethers.getAddress(recipientAddress) === ethers.ZeroAddress) {
    throw new Error('Invalid or zero recipient wallet address.');
  }
  return flashExecutorInterface.encodeFunctionData('sweepETH(address)', [
    ethers.getAddress(recipientAddress),
  ]);
}

export function encodeSetOperator(operatorAddress: string, allowed: boolean): string {
  return flashExecutorInterface.encodeFunctionData('setOperator', [
    ethers.getAddress(operatorAddress.trim().toLowerCase()),
    allowed,
  ]);
}

export function enforceAutoSweepOnCalldata(calldata: string): string {
  const parsed = flashExecutorInterface.parseTransaction({ data: calldata });
  if (!parsed || parsed.name !== 'executeFlashArbitrage') {
    throw new Error('Only executeFlashArbitrage calldata can enforce FLAG_AUTO_SWEEP.');
  }
  const route = decodePackedRoute(String(parsed.args[3]));
  const updatedRoute = encodePackedRoute({
    flags: route.flags | FLAG_AUTO_SWEEP,
    deadline: route.deadline,
    maxBaseFee: route.maxBaseFee,
    minProfit: route.minProfit,
    builderTipBps: route.builderTipBps,
    hops: route.hops,
  });
  return flashExecutorInterface.encodeFunctionData('executeFlashArbitrage', [
    parsed.args[0], parsed.args[1], parsed.args[2], updatedRoute,
  ]);
}
