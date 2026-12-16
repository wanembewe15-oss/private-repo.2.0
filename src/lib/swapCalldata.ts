import { ethers } from 'ethers';
import type { ChainKey } from '../types/arbitrage.ts';
import type { DexRouterKind } from './routeValidation.ts';
import type { CurveRouteParams } from './dexQuoter.ts';

export type DirectDexType = 'uniswap_v2' | 'uniswap_v3' | 'balancer' | 'aerodrome';

export function getDirectPoolDexType(routerKind: DexRouterKind): DirectDexType | null {
  if (routerKind === 'uniswap_v2_router') return 'uniswap_v2';
  if (routerKind === 'uniswap_v3_router') return 'uniswap_v3';
  if (routerKind === 'balancer_vault') return 'balancer';
  if (routerKind === 'aerodrome_router') return 'aerodrome';
  return null;
}

export interface DirectPoolHop {
  pool: string;
  dexType: DirectDexType;
  zeroForOne: boolean;
  recipient: string;
  tokenIn: string;
  tokenOut: string;
  amountOutMinimum: bigint;
  poolId: string;
}

const uniswapV2PairIface = new ethers.Interface([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
  'function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes data)',
]);

const uniswapV3PoolIface = new ethers.Interface([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes data)',
]);

const aerodromePoolIface = new ethers.Interface([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function getAmountOut(uint256 amountIn,address tokenIn) view returns (uint256 amountOut)',
  'function swap(uint256 amount0Out,uint256 amount1Out,address to,bytes data)',
]);

const balancerVaultIface = new ethers.Interface([
  'function swap(tuple(bytes32 poolId, uint8 kind, address assetIn, address assetOut, uint256 amount, bytes userData) singleSwap, tuple(address sender, bool fromInternalBalance, address recipient, bool toInternalBalance) funds, uint256 limit, uint256 deadline) payable returns (uint256)',
]);

// Legacy named ABI exports kept for compatibility; direct-hop encoding
// is performed separately and does not call router methods.
const swapRouter02Iface = new ethers.Interface([
  'function exactInputSingle(tuple(address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params)',
]);
const swapRouterV1Iface = new ethers.Interface([
  'function exactInputSingle(tuple(address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params)',
]);
const algebraRouterIface = new ethers.Interface([
  'function exactInputSingle(tuple(address tokenIn,address tokenOut,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 limitSqrtPrice) params)',
]);
const v2RouterIface = new ethers.Interface([
  'function swapExactTokensForTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline)',
]);
const solidlyRouterIface = new ethers.Interface([
  'function swapExactTokensForTokens(uint256 amountIn,uint256 amountOutMin,tuple(address from,address to,bool stable,address factory)[] routes,address to,uint256 deadline)',
]);
const curveRouterNgIface = new ethers.Interface([
  'function exchange(address[11] route,uint256[5][5] swapParams,uint256 amount,uint256 minDy,address[5] pools,address receiver)',
]);

export interface SwapLegEncodeParams {
  chainId: ChainKey;
  routerKind: DexRouterKind;
  tokenIn: string;
  tokenOut: string;
  recipient: string;
  amountInRaw: bigint;
  minAmountOutRaw: bigint;
  poolAddress?: string | null;
  rawPairAddress?: string | null;
  feePpm?: number | null;
  stable?: boolean;
  factoryAddress?: string | null;
  balancerPoolId?: string | null;
  curveRouteParams?: CurveRouteParams | null;
  deadlineUnix?: bigint;
}

export interface SwapLegEncodeResult {
  ok: boolean;
  calldata: string;
  methodSignature: string | null;
  reason: string;
}

const hopCoder = new ethers.AbiCoder();
const hopTuple =
  'tuple(address pool,uint8 dexType,bool zeroForOne,address recipient,address tokenIn,address tokenOut,uint256 amountOutMinimum,bytes32 poolId)';

export function encodeDirectPoolHop(hop: DirectPoolHop): string {
  const pool = ethers.getAddress(hop.pool);
  const recipient = ethers.getAddress(hop.recipient);
  const tokenIn = ethers.getAddress(hop.tokenIn);
  const tokenOut = ethers.getAddress(hop.tokenOut);
  const dexType =
    hop.dexType === 'uniswap_v2'
      ? 0
      : hop.dexType === 'uniswap_v3'
        ? 1
        : hop.dexType === 'balancer'
          ? 2
          : 3;
  const poolId = hop.poolId && /^0x[0-9a-fA-F]{64}$/.test(hop.poolId)
    ? hop.poolId
    : ethers.ZeroHash;

  return hopCoder.encode([hopTuple], [[
    pool,
    dexType,
    hop.zeroForOne,
    recipient,
    tokenIn,
    tokenOut,
    hop.amountOutMinimum,
    poolId,
  ]]);
}

export function encodeDexLegSwapCalldata(params: SwapLegEncodeParams): SwapLegEncodeResult {
  if (!ethers.isAddress(params.tokenIn) || ethers.getAddress(params.tokenIn) === ethers.ZeroAddress) {
    return { ok: false, calldata: '0x', methodSignature: null, reason: 'Invalid tokenIn address.' };
  }
  if (!ethers.isAddress(params.tokenOut) || ethers.getAddress(params.tokenOut) === ethers.ZeroAddress) {
    return { ok: false, calldata: '0x', methodSignature: null, reason: 'Invalid tokenOut address.' };
  }
  if (!ethers.isAddress(params.recipient) || ethers.getAddress(params.recipient) === ethers.ZeroAddress) {
    return { ok: false, calldata: '0x', methodSignature: null, reason: 'Invalid swap recipient address.' };
  }
  if (params.amountInRaw <= 0n) {
    return { ok: false, calldata: '0x', methodSignature: null, reason: 'Swap amountIn must be > 0.' };
  }

  const tokenIn = ethers.getAddress(params.tokenIn);
  const tokenOut = ethers.getAddress(params.tokenOut);
  const recipient = ethers.getAddress(params.recipient);
  if (tokenIn === tokenOut) {
    return { ok: false, calldata: '0x', methodSignature: null, reason: 'tokenIn and tokenOut must differ.' };
  }

  const poolAddress = params.poolAddress?.trim() || params.rawPairAddress?.trim();
  if (!poolAddress || !ethers.isAddress(poolAddress) || ethers.getAddress(poolAddress) === ethers.ZeroAddress) {
    return { ok: false, calldata: '0x', methodSignature: null, reason: 'Direct pool address is required.' };
  }
  const pool = ethers.getAddress(poolAddress);
  const dexType = getDirectPoolDexType(params.routerKind);
  if (!dexType) {
    return {
      ok: false,
      calldata: '0x',
      methodSignature: null,
      reason: `DEX kind ${params.routerKind} has no executor direct-pool handler.`,
    };
  }

  if (dexType === 'balancer') {
    const poolId = params.balancerPoolId?.trim();
    if (!poolId || !/^0x[0-9a-fA-F]{64}$/.test(poolId)) {
      return { ok: false, calldata: '0x', methodSignature: null, reason: 'Direct Balancer hop requires a 32-byte poolId.' };
    }
    const hop = encodeDirectPoolHop({
      pool,
      dexType: 'balancer',
      zeroForOne: true,
      recipient,
      tokenIn,
      tokenOut,
      amountOutMinimum: params.minAmountOutRaw,
      poolId,
    });
    return {
      ok: true,
      calldata: hop,
      methodSignature: 'Hop(address,DexType,bool,address,address,address,uint256,bytes32)',
      reason: `Encoded direct Balancer pool hop (${pool.slice(0, 10)}...).`,
    };
  }

  if (dexType === 'uniswap_v2') {
    const hop = encodeDirectPoolHop({
      pool,
      dexType,
      zeroForOne: tokenIn < tokenOut,
      recipient,
      tokenIn,
      tokenOut,
      amountOutMinimum: params.minAmountOutRaw,
      poolId: ethers.ZeroHash,
    });
    return {
      ok: true,
      calldata: hop,
      methodSignature: 'Hop(address,DexType,bool,address,address,address,uint256,bytes32)',
      reason: `Encoded direct Uniswap V2-compatible pair hop (${pool.slice(0, 10)}...).`,
    };
  }

  if (dexType === 'uniswap_v3') {
    const hop = encodeDirectPoolHop({
      pool,
      dexType,
      zeroForOne: tokenIn < tokenOut,
      recipient,
      tokenIn,
      tokenOut,
      amountOutMinimum: params.minAmountOutRaw,
      poolId: ethers.ZeroHash,
    });
    return {
      ok: true,
      calldata: hop,
      methodSignature: 'Hop(address,DexType,bool,address,address,address,uint256,bytes32)',
      reason: `Encoded direct Uniswap V3-compatible pool hop (${pool.slice(0, 10)}...).`,
    };
  }

  if (dexType === 'aerodrome') {
    const hop = encodeDirectPoolHop({
      pool,
      dexType,
      zeroForOne: tokenIn < tokenOut,
      recipient,
      tokenIn,
      tokenOut,
      amountOutMinimum: params.minAmountOutRaw,
      poolId: ethers.ZeroHash,
    });
    return {
      ok: true,
      calldata: hop,
      methodSignature: 'Hop(address,DexType,bool,address,address,address,uint256,bytes32)',
      reason: `Encoded direct Aerodrome volatile/stable pool hop (${pool.slice(0, 10)}...).`,
    };
  }

  return { ok: false, calldata: '0x', methodSignature: null, reason: 'Unsupported direct pool hop.' };
}

export const DIRECT_POOL_INTERFACES = {
  uniswapV2PairIface,
  uniswapV3PoolIface,
  aerodromePoolIface,
  balancerVaultIface,
};

export const SWAP_ROUTER_INTERFACES = {
  ...DIRECT_POOL_INTERFACES,
  swapRouter02Iface,
  swapRouterV1Iface,
  algebraRouterIface,
  v2RouterIface,
  solidlyRouterIface,
  curveRouterNgIface,
};
