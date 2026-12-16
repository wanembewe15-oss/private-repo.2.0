import { ethers } from 'ethers';
import type { ChainKey } from '../types/arbitrage.ts';
import type { DexRouterKind } from './routeValidation.ts';

export const UNISWAP_V3_QUOTER_V2: Partial<Record<ChainKey, string>> = {
  ethereum: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
  arbitrum: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
  optimism: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
  polygon: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
  base: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a',
  bsc: '0x78D78E420Da98ad378D7799bE8f4AF69033EB077',
  avalanche: '0xbe0F5544EC67e9B3b2D979aaA43f18Fd87E6257F',
};

export const PANCAKE_V3_QUOTER_V2: Partial<Record<ChainKey, string>> = {
  ethereum: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997',
  arbitrum: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997',
  base: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997',
  bsc: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997',
};

export const SUSHI_V3_QUOTER_V2: Partial<Record<ChainKey, string>> = {
  arbitrum: '0x0524E833cCD057e4d7A296e3aaAb9f7675964Ce1',
  base: '0xb1E835Dc2785b52265711e17fCCb0fd018226a6e',
};

export const BASESWAP_V3_QUOTER_V2: Partial<Record<ChainKey, string>> = {
  base: '0x222cA98F00eD15B1faE10B61c277703a194cf5d2',
};

export const ALIENBASE_V3_QUOTER_V2: Partial<Record<ChainKey, string>> = {
  base: '0xd9820a17053d6314B20642E465a84Bf01a3D64f5',
};

export const ALGEBRA_CAMELOT_QUOTER: Partial<Record<ChainKey, string>> = {
  arbitrum: '0x0Fc73040b26E9bC8514fA028D998E73A254Fa76E',
};

export const SOLIDLY_FACTORIES: Partial<Record<ChainKey, string>> = {
  base: '0x420DD381b31aEf6683db6B902084cB0FFECe40Da',
  optimism: '0xF1046053aa5682b4F9a81b5481394DA16BE5FF5a',
};


const quoterV2Iface = new ethers.Interface([
  'function quoteExactInputSingle(tuple(address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
]);

const algebraQuoterIface = new ethers.Interface([
  'function quoteExactInputSingle(address tokenIn, address tokenOut, uint256 amountIn, uint160 limitSqrtPrice) external returns (uint256 amountOut, uint16 fee)',
]);

const v2RouterQuoteIface = new ethers.Interface([
  'function getAmountsOut(uint256 amountIn, address[] path) external view returns (uint256[] amounts)',
]);

const solidlyQuoteIface = new ethers.Interface([
  'function getAmountsOut(uint256 amountIn, tuple(address from, address to, bool stable, address factory)[] routes) external view returns (uint256[] amounts)',
]);

const balancerPoolIdIface = new ethers.Interface([
  'function getPoolId() external view returns (bytes32)',
]);

const balancerQueryIface = new ethers.Interface([
  'function queryBatchSwap(uint8 kind, tuple(bytes32 poolId, uint256 assetInIndex, uint256 assetOutIndex, uint256 amount, bytes userData)[] swaps, address[] assets, tuple(address sender, bool fromInternalBalance, address recipient, bool toInternalBalance) funds) external returns (int256[] assetDeltas)',
]);

const curvePoolCoinsUintIface = new ethers.Interface([
  'function coins(uint256 index) external view returns (address)',
]);

const curvePoolCoinsIntIface = new ethers.Interface([
  'function coins(int128 index) external view returns (address)',
]);

const curvePoolDyUintIface = new ethers.Interface([
  'function get_dy(uint256 i, uint256 j, uint256 dx) external view returns (uint256)',
]);

const curvePoolDyIntIface = new ethers.Interface([
  'function get_dy(int128 i, int128 j, uint256 dx) external view returns (uint256)',
]);

const curveRouterNgQuoteIface = new ethers.Interface([
  'function get_dy(address[11] _route, uint256[5][5] _swap_params, uint256 _amount, address[5] _pools) external view returns (uint256)',
]);

const v3PoolFeeIface = new ethers.Interface([
  'function fee() external view returns (uint24)',
]);

export type EthCallFn = (to: string, data: string) => Promise<string>;

export interface CurveRouteParams {
  poolAddress: string;
  i: number;
  j: number;
  swapType: number;
  poolType: number;
  nCoins: number;
}

export interface OnChainLegQuote {
  amountOutRaw: bigint;
  feePpm: number | null;
  stable: boolean;
  factoryAddress: string | null;
  quoterAddress: string;
  source: 'onchain_quoter';
  balancerPoolId?: string | null;
  curveRouteParams?: CurveRouteParams | null;
}

export function extractBalancerPoolId(rawPairAddress?: string | null): string | null {
  if (typeof rawPairAddress !== 'string') return null;
  const firstSegment = rawPairAddress.trim().split(/[-:_]/)[0]?.trim() ?? '';
  if (/^0x[0-9a-fA-F]{64}$/.test(firstSegment)) {
    return firstSegment.toLowerCase();
  }
  return null;
}

export async function fetchPoolFeePpm(
  poolAddress: string | null | undefined,
  ethCall: EthCallFn
): Promise<number | null> {
  if (!poolAddress || !ethers.isAddress(poolAddress) || ethers.getAddress(poolAddress) === ethers.ZeroAddress) {
    return null;
  }
  try {
    const res = await ethCall(ethers.getAddress(poolAddress), v3PoolFeeIface.encodeFunctionData('fee'));
    const [fee] = v3PoolFeeIface.decodeFunctionResult('fee', res);
    const feeNum = Number(fee);
    if (Number.isInteger(feeNum) && feeNum > 0 && feeNum <= 100_000) {
      return feeNum;
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveCurveCoins(
  poolAddress: string,
  ethCall: EthCallFn
): Promise<{ coins: string[]; isUintCoins: boolean }> {
  const coins: string[] = [];
  let isUintCoins = true;
  for (let idx = 0; idx < 5; idx++) {
    try {
      const res = await ethCall(
        poolAddress,
        curvePoolCoinsUintIface.encodeFunctionData('coins', [idx])
      );
      const [coin] = curvePoolCoinsUintIface.decodeFunctionResult('coins', res);
      coins.push(ethers.getAddress(coin));
    } catch {
      if (idx === 0) {
        isUintCoins = false;
      } else {
        break;
      }
      break;
    }
  }
  if (!isUintCoins && coins.length === 0) {
    for (let idx = 0; idx < 5; idx++) {
      try {
        const res = await ethCall(
          poolAddress,
          curvePoolCoinsIntIface.encodeFunctionData('coins', [idx])
        );
        const [coin] = curvePoolCoinsIntIface.decodeFunctionResult('coins', res);
        coins.push(ethers.getAddress(coin));
      } catch {
        break;
      }
    }
  }
  return { coins, isUintCoins };
}

export async function resolveCurveRouteParams(
  poolAddress: string,
  tokenIn: string,
  tokenOut: string,
  ethCall: EthCallFn
): Promise<CurveRouteParams | null> {
  if (
    !ethers.isAddress(poolAddress) ||
    !ethers.isAddress(tokenIn) ||
    !ethers.isAddress(tokenOut) ||
    ethers.getAddress(tokenIn) === ethers.getAddress(tokenOut)
  ) {
    return null;
  }
  const cleanPool = ethers.getAddress(poolAddress);
  const { coins, isUintCoins } = await resolveCurveCoins(cleanPool, ethCall);
  const i = coins.findIndex((coin) => coin.toLowerCase() === tokenIn.toLowerCase());
  const j = coins.findIndex((coin) => coin.toLowerCase() === tokenOut.toLowerCase());
  if (i < 0 || j < 0 || i === j || i > 127 || j > 127) return null;
  return {
    poolAddress: cleanPool,
    i,
    j,
    swapType: 1,
    poolType: isUintCoins ? 2 : 1,
    nCoins: coins.length,
  };
}

export async function quoteDexLegOnChain(params: {
  chainId: ChainKey;
  dexName: string;
  routerKind: DexRouterKind;
  routerAddress: string;
  tokenIn: string;
  tokenOut: string;
  amountInRaw: bigint;
  poolAddress?: string | null;
  rawPairAddress?: string | null;
  explicitFeePpm?: number | null;
  ethCall: EthCallFn;
}): Promise<OnChainLegQuote | null> {
  if (params.amountInRaw <= 0n) return null;
  if (!ethers.isAddress(params.tokenIn) || !ethers.isAddress(params.tokenOut)) return null;
  const tokenIn = ethers.getAddress(params.tokenIn);
  const tokenOut = ethers.getAddress(params.tokenOut);
  if (tokenIn === tokenOut) return null;

    const lowerDex = params.dexName.toLowerCase();
  const isPancake = lowerDex.includes('pancake');
  const isSushi = lowerDex.includes('sushi');
  const isBaseSwap = lowerDex.includes('baseswap');
  const isAlienBase = lowerDex.includes('alien');

  if (params.routerKind === 'uniswap_v3_router' || params.routerKind === 'uniswap_v3_v1_router') {
    const quoterAddress = isPancake
      ? PANCAKE_V3_QUOTER_V2[params.chainId] ?? UNISWAP_V3_QUOTER_V2[params.chainId]
      : isSushi
        ? SUSHI_V3_QUOTER_V2[params.chainId] ?? UNISWAP_V3_QUOTER_V2[params.chainId]
        : isBaseSwap
          ? BASESWAP_V3_QUOTER_V2[params.chainId] ?? UNISWAP_V3_QUOTER_V2[params.chainId]
          : isAlienBase
            ? ALIENBASE_V3_QUOTER_V2[params.chainId] ?? UNISWAP_V3_QUOTER_V2[params.chainId]
            : UNISWAP_V3_QUOTER_V2[params.chainId];

    if (!quoterAddress) return null;

    const poolFee =
      typeof params.explicitFeePpm === 'number' && params.explicitFeePpm > 0
        ? params.explicitFeePpm
        : await fetchPoolFeePpm(params.poolAddress, params.ethCall);

    const candidateTiers = Array.from(
      new Set([poolFee, 500, 3000, 100, 2500, 10000].filter((x): x is number => typeof x === 'number' && x > 0))
    );

    // Try detected poolFee first; if it succeeds with >0, keep that exact pool quote; otherwise fall back through standard tiers.
    let bestOut = 0n;
    let bestFee: number | null = null;
    for (const tier of candidateTiers) {
      try {
        const calldata = quoterV2Iface.encodeFunctionData('quoteExactInputSingle', [
          {
            tokenIn,
            tokenOut,
            amountIn: params.amountInRaw,
            fee: tier,
            sqrtPriceLimitX96: 0n,
          },
        ]);
        const raw = await params.ethCall(quoterAddress, calldata);
        const decoded = quoterV2Iface.decodeFunctionResult('quoteExactInputSingle', raw);
        const out = BigInt(decoded[0]);
        if (out > bestOut) {
          bestOut = out;
          bestFee = tier;
        }
        if (poolFee && tier === poolFee && out > 0n) {
          break;
        }
      } catch {
        // Pool tier may not exist on-chain
      }
    }

    if (bestOut > 0n) {
      return {
        amountOutRaw: bestOut,
        feePpm: bestFee,
        stable: false,
        factoryAddress: null,
        quoterAddress,
        source: 'onchain_quoter',
      };
    }
    return null;
  }

  if (params.routerKind === 'algebra_v3_router') {
    const quoterAddress = ALGEBRA_CAMELOT_QUOTER[params.chainId];
    if (!quoterAddress) return null;
    try {
      const calldata = algebraQuoterIface.encodeFunctionData('quoteExactInputSingle', [
        tokenIn,
        tokenOut,
        params.amountInRaw,
        0n,
      ]);
      const raw = await params.ethCall(quoterAddress, calldata);
      const decoded = algebraQuoterIface.decodeFunctionResult('quoteExactInputSingle', raw);
      const out = BigInt(decoded[0]);
      const feeNum = Number(decoded[1]);
      if (out > 0n) {
        return {
          amountOutRaw: out,
          feePpm: Number.isFinite(feeNum) ? feeNum : null,
          stable: false,
          factoryAddress: null,
          quoterAddress,
          source: 'onchain_quoter',
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  if (params.routerKind === 'uniswap_v2_router') {
    try {
      const calldata = v2RouterQuoteIface.encodeFunctionData('getAmountsOut', [
        params.amountInRaw,
        [tokenIn, tokenOut],
      ]);
      const raw = await params.ethCall(params.routerAddress, calldata);
      const [amounts] = v2RouterQuoteIface.decodeFunctionResult('getAmountsOut', raw);
      const out = BigInt(amounts[amounts.length - 1]);
      if (out > 0n) {
        return {
          amountOutRaw: out,
          feePpm: 3000,
          stable: false,
          factoryAddress: null,
          quoterAddress: params.routerAddress,
          source: 'onchain_quoter',
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  if (params.routerKind === 'solidly_router' || params.routerKind === 'aerodrome_router') {
    const factory = SOLIDLY_FACTORIES[params.chainId];
    if (!factory) return null;
    let bestOut = 0n;
    let bestStable = false;
    for (const stable of [false, true]) {
      try {
        const calldata = solidlyQuoteIface.encodeFunctionData('getAmountsOut', [
          params.amountInRaw,
          [{ from: tokenIn, to: tokenOut, stable, factory }],
        ]);
        const raw = await params.ethCall(params.routerAddress, calldata);
        const [amounts] = solidlyQuoteIface.decodeFunctionResult('getAmountsOut', raw);
        const out = BigInt(amounts[amounts.length - 1]);
        if (out > bestOut) {
          bestOut = out;
          bestStable = stable;
        }
      } catch {
        // route pair may only exist in volatile or stable pool
      }
    }
    if (bestOut > 0n) {
      return {
        amountOutRaw: bestOut,
        feePpm: bestStable ? 400 : 3000,
        stable: bestStable,
        factoryAddress: factory,
        quoterAddress: params.routerAddress,
        source: 'onchain_quoter',
      };
    }
    return null;
  }

  if (params.routerKind === 'balancer_vault') {
    let poolId = extractBalancerPoolId(params.rawPairAddress);
    if (
      !poolId &&
      params.poolAddress &&
      ethers.isAddress(params.poolAddress) &&
      ethers.getAddress(params.poolAddress) !== ethers.ZeroAddress
    ) {
      try {
        const pidRaw = await params.ethCall(
          ethers.getAddress(params.poolAddress),
          balancerPoolIdIface.encodeFunctionData('getPoolId')
        );
        const [decodedPid] = balancerPoolIdIface.decodeFunctionResult('getPoolId', pidRaw);
        if (typeof decodedPid === 'string' && /^0x[0-9a-fA-F]{64}$/.test(decodedPid)) {
          poolId = decodedPid.toLowerCase();
        }
      } catch {
        poolId = null;
      }
    }
    if (!poolId) return null;
    try {
      const queryData = balancerQueryIface.encodeFunctionData('queryBatchSwap', [
        0,
        [
          {
            poolId,
            assetInIndex: 0n,
            assetOutIndex: 1n,
            amount: params.amountInRaw,
            userData: '0x',
          },
        ],
        [tokenIn, tokenOut],
        {
          sender: params.routerAddress,
          fromInternalBalance: false,
          recipient: params.routerAddress,
          toInternalBalance: false,
        },
      ]);
      const raw = await params.ethCall(params.routerAddress, queryData);
      const [deltas] = balancerQueryIface.decodeFunctionResult('queryBatchSwap', raw);
      const deltaOut = BigInt(deltas[1]);
      const out = deltaOut < 0n ? -deltaOut : 0n;
      if (out > 0n) {
        return {
          amountOutRaw: out,
          feePpm: 1000,
          stable: false,
          factoryAddress: null,
          quoterAddress: params.routerAddress,
          source: 'onchain_quoter',
          balancerPoolId: poolId,
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  if (params.routerKind === 'curve_router') {
    const cleanPool =
      params.poolAddress &&
      ethers.isAddress(params.poolAddress) &&
      ethers.getAddress(params.poolAddress) !== ethers.ZeroAddress
        ? ethers.getAddress(params.poolAddress)
        : null;
    if (!cleanPool) return null;

    const { coins, isUintCoins } = await resolveCurveCoins(cleanPool, params.ethCall);
    if (coins.length < 2) return null;

    const i = coins.findIndex((c) => c.toLowerCase() === tokenIn.toLowerCase());
    const j = coins.findIndex((c) => c.toLowerCase() === tokenOut.toLowerCase());
    if (i < 0 || j < 0 || i === j) return null;

    const nCoins = coins.length;
    const candidatePoolTypes = isUintCoins ? [2, 1] : [1, 2];

    for (const poolType of candidatePoolTypes) {
      try {
        const route: string[] = [tokenIn, cleanPool, tokenOut, ...Array(8).fill(ethers.ZeroAddress)];
        const swapParams: number[][] = [
          [i, j, 1, poolType, nCoins],
          [0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0],
        ];
        const pools: string[] = [cleanPool, ...Array(4).fill(ethers.ZeroAddress)];
        const quoteData = curveRouterNgQuoteIface.encodeFunctionData('get_dy', [
          route,
          swapParams,
          params.amountInRaw,
          pools,
        ]);
        const raw = await params.ethCall(params.routerAddress, quoteData);
        const [outRaw] = curveRouterNgQuoteIface.decodeFunctionResult('get_dy', raw);
        const out = BigInt(outRaw);
        if (out > 0n) {
          return {
            amountOutRaw: out,
            feePpm: 400,
            stable: poolType === 1,
            factoryAddress: null,
            quoterAddress: params.routerAddress,
            source: 'onchain_quoter',
            curveRouteParams: {
              poolAddress: cleanPool,
              i,
              j,
              swapType: 1,
              poolType,
              nCoins,
            },
          };
        }
      } catch {
        // try next poolType or fall back to direct pool get_dy probe
      }
    }

    // Fallback: query pool's own get_dy if CurveRouterNG.get_dy failed
    for (const useUint of isUintCoins ? [true, false] : [false, true]) {
      try {
        const iface = useUint ? curvePoolDyUintIface : curvePoolDyIntIface;
        const raw = await params.ethCall(
          cleanPool,
          iface.encodeFunctionData('get_dy', [i, j, params.amountInRaw])
        );
        const [outRaw] = iface.decodeFunctionResult('get_dy', raw);
        const out = BigInt(outRaw);
        if (out > 0n) {
          return {
            amountOutRaw: out,
            feePpm: 400,
            stable: !useUint,
            factoryAddress: null,
            quoterAddress: cleanPool,
            source: 'onchain_quoter',
            curveRouteParams: {
              poolAddress: cleanPool,
              i,
              j,
              swapType: 1,
              poolType: useUint ? 2 : 1,
              nCoins,
            },
          };
        }
      } catch {
        // continue
      }
    }
    return null;
  }

  return null;
}

export function scaleTokenUnitsAcrossDecimals(params: {
  amountRaw: bigint;
  fromDecimals: number;
  toDecimals: number;
  priceRatio: number;
}): bigint {
  if (params.amountRaw <= 0n || !Number.isFinite(params.priceRatio) || params.priceRatio <= 0) {
    return 0n;
  }
  const PRECISION = 100_000_000n;
  const scaledRatio = BigInt(Math.max(1, Math.round(params.priceRatio * Number(PRECISION))));
  const diff = params.toDecimals - params.fromDecimals;

  let value = (params.amountRaw * scaledRatio) / PRECISION;
  if (diff > 0) {
    value *= 10n ** BigInt(diff);
  } else if (diff < 0) {
    value /= 10n ** BigInt(-diff);
  }
  return value > 0n ? value : 1n;
}

export function applySlippageFloor(amountRaw: bigint, slippageBps: number): bigint {
  if (amountRaw <= 0n) return 0n;
  const clampedBps = Math.max(0, Math.min(5000, Math.round(slippageBps)));
  const floored = (amountRaw * BigInt(10_000 - clampedBps)) / 10_000n;
  return floored > 0n ? floored : 1n;
}
