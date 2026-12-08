import { ethers } from 'ethers';
import type { ChainKey } from '../types/arbitrage.ts';
import type { DexRouterKind } from './routeValidation.ts';
import { SOLIDLY_FACTORIES, type CurveRouteParams } from './dexQuoter.ts';

const swapRouter02Iface = new ethers.Interface([
  'function exactInputSingle(tuple(address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) external payable returns (uint256 amountOut)',
]);

const swapRouterV1Iface = new ethers.Interface([
  'function exactInputSingle(tuple(address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) external payable returns (uint256 amountOut)',
]);

const algebraRouterIface = new ethers.Interface([
  'function exactInputSingle(tuple(address tokenIn, address tokenOut, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 limitSqrtPrice) params) external payable returns (uint256 amountOut)',
]);

const v2RouterIface = new ethers.Interface([
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) external returns (uint256[] amounts)',
]);

const solidlyRouterIface = new ethers.Interface([
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, tuple(address from, address to, bool stable, address factory)[] routes, address to, uint256 deadline) external returns (uint256[] amounts)',
]);

const balancerVaultIface = new ethers.Interface([
  'function swap(tuple(bytes32 poolId, uint8 kind, address assetIn, address assetOut, uint256 amount, bytes userData) singleSwap, tuple(address sender, bool fromInternalBalance, address recipient, bool toInternalBalance) funds, uint256 limit, uint256 deadline) external payable returns (uint256 amountCalculated)',
]);

const curveRouterNgIface = new ethers.Interface([
  'function exchange(address[11] _route, uint256[5][5] _swap_params, uint256 _amount, uint256 _min_dy, address[5] _pools, address _receiver) external payable returns (uint256)',
]);

export interface SwapLegEncodeParams {
  chainId: ChainKey;
  routerKind: DexRouterKind;
  tokenIn: string;
  tokenOut: string;
  recipient: string;
  amountInRaw: bigint;
  minAmountOutRaw: bigint;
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
  if (params.minAmountOutRaw < 0n) {
    return { ok: false, calldata: '0x', methodSignature: null, reason: 'minAmountOut cannot be negative.' };
  }

  const tokenIn = ethers.getAddress(params.tokenIn);
  const tokenOut = ethers.getAddress(params.tokenOut);
  if (tokenIn === tokenOut) {
    return { ok: false, calldata: '0x', methodSignature: null, reason: 'tokenIn and tokenOut must differ.' };
  }
  const recipient = ethers.getAddress(params.recipient);
  const deadline = params.deadlineUnix ?? BigInt(Math.floor(Date.now() / 1000) + 45);
  const fee =
    typeof params.feePpm === 'number' && Number.isInteger(params.feePpm) && params.feePpm > 0
      ? params.feePpm
      : 500;

  switch (params.routerKind) {
    case 'uniswap_v3_router': {
      const calldata = swapRouter02Iface.encodeFunctionData('exactInputSingle', [
        {
          tokenIn,
          tokenOut,
          fee,
          recipient,
          amountIn: params.amountInRaw,
          amountOutMinimum: params.minAmountOutRaw,
          sqrtPriceLimitX96: 0n,
        },
      ]);
      return {
        ok: true,
        calldata,
        methodSignature: 'exactInputSingle(IV3SwapRouter.ExactInputSingleParams)',
        reason: `Encoded SwapRouter02 exactInputSingle (fee ${fee} ppm).`,
      };
    }

    case 'uniswap_v3_v1_router': {
      const calldata = swapRouterV1Iface.encodeFunctionData('exactInputSingle', [
        {
          tokenIn,
          tokenOut,
          fee,
          recipient,
          deadline,
          amountIn: params.amountInRaw,
          amountOutMinimum: params.minAmountOutRaw,
          sqrtPriceLimitX96: 0n,
        },
      ]);
      return {
        ok: true,
        calldata,
        methodSignature: 'exactInputSingle(ISwapRouter.ExactInputSingleParams)',
        reason: `Encoded V3 SwapRouter exactInputSingle with deadline (fee ${fee} ppm).`,
      };
    }

    case 'algebra_v3_router': {
      const calldata = algebraRouterIface.encodeFunctionData('exactInputSingle', [
        {
          tokenIn,
          tokenOut,
          recipient,
          deadline,
          amountIn: params.amountInRaw,
          amountOutMinimum: params.minAmountOutRaw,
          limitSqrtPrice: 0n,
        },
      ]);
      return {
        ok: true,
        calldata,
        methodSignature: 'exactInputSingle(IAlgebraRouter.ExactInputSingleParams)',
        reason: 'Encoded Camelot/Algebra V3 exactInputSingle.',
      };
    }

    case 'uniswap_v2_router': {
      const calldata = v2RouterIface.encodeFunctionData('swapExactTokensForTokens', [
        params.amountInRaw,
        params.minAmountOutRaw,
        [tokenIn, tokenOut],
        recipient,
        deadline,
      ]);
      return {
        ok: true,
        calldata,
        methodSignature: 'swapExactTokensForTokens(uint256,uint256,address[],address,uint256)',
        reason: 'Encoded Uniswap V2-compatible swapExactTokensForTokens.',
      };
    }

    case 'solidly_router': {
      const factory = params.factoryAddress ?? SOLIDLY_FACTORIES[params.chainId];
      if (!factory || !ethers.isAddress(factory)) {
        return {
          ok: false,
          calldata: '0x',
          methodSignature: null,
          reason: `No Solidly factory configured on ${params.chainId}.`,
        };
      }
      const calldata = solidlyRouterIface.encodeFunctionData('swapExactTokensForTokens', [
        params.amountInRaw,
        params.minAmountOutRaw,
        [
          {
            from: tokenIn,
            to: tokenOut,
            stable: Boolean(params.stable),
            factory: ethers.getAddress(factory),
          },
        ],
        recipient,
        deadline,
      ]);
      return {
        ok: true,
        calldata,
        methodSignature: 'swapExactTokensForTokens(uint256,uint256,Route[],address,uint256)',
        reason: `Encoded Solidly swapExactTokensForTokens (stable=${Boolean(params.stable)}).`,
      };
    }

    case 'balancer_vault': {
      const poolId = params.balancerPoolId?.trim();
      if (!poolId || !/^0x[0-9a-fA-F]{64}$/.test(poolId)) {
        return {
          ok: false,
          calldata: '0x',
          methodSignature: null,
          reason: 'Balancer V2 swap encoding requires a 32-byte poolId (unavailable for this pair).',
        };
      }
      const calldata = balancerVaultIface.encodeFunctionData('swap', [
        {
          poolId,
          kind: 0,
          assetIn: tokenIn,
          assetOut: tokenOut,
          amount: params.amountInRaw,
          userData: '0x',
        },
        {
          sender: recipient,
          fromInternalBalance: false,
          recipient,
          toInternalBalance: false,
        },
        params.minAmountOutRaw,
        deadline,
      ]);
      return {
        ok: true,
        calldata,
        methodSignature: 'swap(SingleSwap,FundManagement,uint256,uint256)',
        reason: `Encoded Balancer V2 Vault.swap (${poolId.slice(0, 10)}...).`,
      };
    }

    case 'curve_router': {
      const crp = params.curveRouteParams;
      if (!crp || !ethers.isAddress(crp.poolAddress)) {
        return {
          ok: false,
          calldata: '0x',
          methodSignature: null,
          reason: 'CurveRouterNG encoding requires resolved pool coin indices (coins() unavailable on pool).',
        };
      }
      const pool = ethers.getAddress(crp.poolAddress);
      const route: string[] = [tokenIn, pool, tokenOut, ...Array(8).fill(ethers.ZeroAddress)];
      const swapParams: number[][] = [
        [crp.i, crp.j, crp.swapType, crp.poolType, crp.nCoins],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
      ];
      const pools: string[] = [pool, ...Array(4).fill(ethers.ZeroAddress)];
      const calldata = curveRouterNgIface.encodeFunctionData('exchange', [
        route,
        swapParams,
        params.amountInRaw,
        params.minAmountOutRaw,
        pools,
        recipient,
      ]);
      return {
        ok: true,
        calldata,
        methodSignature: 'exchange(address[11],uint256[5][5],uint256,uint256,address[5],address)',
        reason: `Encoded CurveRouterNG.exchange (pool ${pool.slice(0, 8)}..., ${crp.i}->${crp.j}).`,
      };
    }
  }
}

export const SWAP_ROUTER_INTERFACES = {
  swapRouter02Iface,
  swapRouterV1Iface,
  algebraRouterIface,
  v2RouterIface,
  solidlyRouterIface,
  balancerVaultIface,
  curveRouterNgIface,
};
