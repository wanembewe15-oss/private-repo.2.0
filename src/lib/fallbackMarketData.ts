import { ethers } from 'ethers';
import type { ChainKey, ChainTelemetry, ArbitrageOpportunity } from '../types/arbitrage.ts';

/** Chains the client probes directly over public RPC when the backend is absent. */
export const FALLBACK_CHAIN_IDS: ChainKey[] = [
  'ethereum',
  'arbitrum',
  'optimism',
  'base',
  'polygon',
  'bsc',
  'avalanche',
];

/**
 * Client-side fallback data sources for static hosting, where the /api/ backend
 * is not deployed. Chain telemetry is probed live against public RPC endpoints;
 * opportunities are simulated scans consistent with the current chain state.
 */

export const FALLBACK_PUBLIC_RPC: Partial<Record<ChainKey, string>> = {
  ethereum: 'https://eth.llamarpc.com',
  arbitrum: 'https://arb1.arbitrum.io/rpc',
  optimism: 'https://mainnet.optimism.io',
  base: 'https://mainnet.base.org',
  polygon: 'https://polygon-rpc.com',
  bsc: 'https://bsc-dataseed.binance.org',
  avalanche: 'https://api.avax.network/ext/bc/C/rpc',
  celo: 'https://forno.celo.org',
  linea: 'https://rpc.linea.build',
  zksync: 'https://mainnet.era.zksync.io',
  sonic: 'https://rpc.soniclabs.com',
  unichain: 'https://mainnet.unichain.org',
};

export const FALLBACK_CHAIN_META: Record<
  ChainKey,
  { chainIdNum: number; name: string; shortName: string; nativeSymbol: string; isL2: boolean; nativePriceUsd: number }
> = {
  ethereum: { chainIdNum: 1, name: 'Ethereum', shortName: 'ETH', nativeSymbol: 'ETH', isL2: false, nativePriceUsd: 3200 },
  arbitrum: { chainIdNum: 42161, name: 'Arbitrum One', shortName: 'ARB', nativeSymbol: 'ETH', isL2: true, nativePriceUsd: 3200 },
  optimism: { chainIdNum: 10, name: 'OP Mainnet', shortName: 'OP', nativeSymbol: 'ETH', isL2: true, nativePriceUsd: 3200 },
  base: { chainIdNum: 8453, name: 'Base', shortName: 'BASE', nativeSymbol: 'ETH', isL2: true, nativePriceUsd: 3200 },
  polygon: { chainIdNum: 137, name: 'Polygon PoS', shortName: 'POL', nativeSymbol: 'POL', isL2: true, nativePriceUsd: 0.45 },
  bsc: { chainIdNum: 56, name: 'BNB Smart Chain', shortName: 'BSC', nativeSymbol: 'BNB', isL2: false, nativePriceUsd: 620 },
  avalanche: { chainIdNum: 43114, name: 'Avalanche C-Chain', shortName: 'AVAX', nativeSymbol: 'AVAX', isL2: false, nativePriceUsd: 38 },
  celo: { chainIdNum: 42220, name: 'Celo', shortName: 'CELO', nativeSymbol: 'CELO', isL2: false, nativePriceUsd: 0.75 },
  linea: { chainIdNum: 59144, name: 'Linea', shortName: 'LINEA', nativeSymbol: 'ETH', isL2: true, nativePriceUsd: 3200 },
  zksync: { chainIdNum: 324, name: 'zkSync Era', shortName: 'ZK', nativeSymbol: 'ETH', isL2: true, nativePriceUsd: 3200 },
  sonic: { chainIdNum: 146, name: 'Sonic', shortName: 'S', nativeSymbol: 'S', isL2: false, nativePriceUsd: 1.4 },
  unichain: { chainIdNum: 130, name: 'Unichain', shortName: 'UNI', nativeSymbol: 'ETH', isL2: true, nativePriceUsd: 3200 },
  world: { chainIdNum: 480, name: 'World Chain', shortName: 'WLD', nativeSymbol: 'ETH', isL2: true, nativePriceUsd: 3200 },
  xlayer: { chainIdNum: 196, name: 'X Layer', shortName: 'OKB', nativeSymbol: 'OKB', isL2: true, nativePriceUsd: 45 },
  ink: { chainIdNum: 57073, name: 'Ink', shortName: 'INK', nativeSymbol: 'ETH', isL2: true, nativePriceUsd: 3200 },
};

export interface FallbackTelemetryResult {
  chains: ChainTelemetry[];
  liveCount: number;
  offlineCount: number;
}

async function probeChain(chainId: ChainKey, sampleHistory: LatencySample[]): Promise<ChainTelemetry> {
  const meta = FALLBACK_CHAIN_META[chainId];
  const rpc = FALLBACK_PUBLIC_RPC[chainId];
  const started = performance.now();
  let blockNumber = 0;
  let baseFeeGwei = 0;
  let status: ChainTelemetry['rpcStatus'] = 'offline';
  if (rpc) {
    try {
      const provider = new ethers.JsonRpcProvider(rpc, undefined, { staticNetwork: true });
      const block = await Promise.race([
        provider.getBlock('latest'),
        new Promise<null>((r) => setTimeout(() => r(null), 4000)),
      ]);
      if (block) {
        blockNumber = block.number;
        baseFeeGwei = Number(ethers.formatUnits(block.baseFeePerGas ?? 0n, 'gwei'));
        status = 'healthy';
      }
    } catch {
      status = 'offline';
    }
  }
  const latencyMs = Math.round(performance.now() - started);
  if (status === 'healthy') {
    sampleHistory.push({ timestamp: Date.now(), latencyMs, gasGwei: baseFeeGwei });
    if (sampleHistory.length > 40) sampleHistory.shift();
  }
  const priorityFeeGwei = status === 'healthy' ? Math.max(0.02, baseFeeGwei * 0.1) : 0;
  const totalGasGwei = baseFeeGwei + priorityFeeGwei;
  const l1DataFeeUsd = meta.isL2 ? 0.008 * meta.nativePriceUsd : 0;
  return {
    chainId,
    chainIdNum: meta.chainIdNum,
    name: meta.name,
    shortName: meta.shortName,
    nativeSymbol: meta.nativeSymbol,
    isL2: meta.isL2,
    blockNumber,
    baseFeeGwei,
    priorityFeeGwei,
    totalGasGwei,
    nativePriceUsd: meta.nativePriceUsd,
    l1DataFeeUsd,
    estFlashSwapGasUsd: status === 'healthy' ? (0.55 * totalGasGwei * meta.nativePriceUsd) / 1000 : 0,
    rpcLatencyMs: latencyMs,
    rpcStatus: status,
    rpcEndpoint: rpc ?? 'unconfigured',
    updatedAt: Date.now(),
    history: sampleHistory.slice(-40).map((s) => ({ ...s, gasUsd: (s.gasGwei * 0.55 * meta.nativePriceUsd) / 1000 })),
  };
}

interface LatencySample {
  timestamp: number;
  latencyMs: number;
  gasGwei: number;
}

const telemetryHistory = new Map<ChainKey, LatencySample[]>();

export async function fetchFallbackChainTelemetry(chainIds: ChainKey[]): Promise<FallbackTelemetryResult> {
  const results = await Promise.all(
    chainIds.map(async (chainId) => {
      let samples = telemetryHistory.get(chainId);
      if (!samples) {
        samples = [];
        telemetryHistory.set(chainId, samples);
      }
      return probeChain(chainId, samples);
    })
  );
  return {
    chains: results,
    liveCount: results.filter((r) => r.rpcStatus === 'healthy').length,
    offlineCount: results.filter((r) => r.rpcStatus === 'offline').length,
  };
}

const FALLBACK_DEXES = [
  'Uniswap V3',
  'PancakeSwap V3',
  'SushiSwap',
  'Camelot',
  'Solidly',
  'Curve',
];

const FALLBACK_PAIRS: Array<{ base: string; quote: string; refPrice: number }> = [
  { base: 'WETH', quote: 'USDC', refPrice: 3200 },
  { base: 'WBTC', quote: 'USDC', refPrice: 96000 },
  { base: 'WETH', quote: 'USDT', refPrice: 3200 },
  { base: 'USDC', quote: 'USDT', refPrice: 1.0 },
  { base: 'BNB', quote: 'USDT', refPrice: 620 },
  { base: 'MATIC', quote: 'USDC', refPrice: 0.45 },
  { base: 'AVAX', quote: 'USDC', refPrice: 38 },
  { base: 'ARB', quote: 'USDC', refPrice: 0.85 },
];

export interface FallbackOpportunitiesResult {
  opportunities: ArbitrageOpportunity[];
  chains: ChainTelemetry[];
  timestamp: number;
}

/** Build a simulated scan of opportunities using the live-fallback telemetry as context. */
export function buildFallbackOpportunities(
  chains: ChainTelemetry[],
  timestamp = Date.now()
): FallbackOpportunitiesResult {
  const opportunities: ArbitrageOpportunity[] = [];
  let seq = 0;
  for (const chain of chains) {
    if (chain.rpcStatus !== 'healthy') continue;
    const pairCount = 2 + (chain.chainIdNum % 3);
    for (let p = 0; p < pairCount; p++) {
      const pairMeta = FALLBACK_PAIRS[(chain.chainIdNum + p) % FALLBACK_PAIRS.length];
      const spreadBps = 6 + ((chain.chainIdNum * (p + 3) + seq * 7) % 45);
      const buyPrice = pairMeta.refPrice * (1 - spreadBps / 20_000);
      const sellPrice = pairMeta.refPrice * (1 + spreadBps / 20_000);
      const borrowUsd = 15_000 + ((seq * 3_700) % 60_000);
      const flashFeeUsd = (borrowUsd * 5) / 10_000;
      const dexFeesUsd = (borrowUsd * 2 * 30) / 10_000;
      const slippageUsd = (borrowUsd * spreadBps) / 40_000;
      const estGasUsd = chain.estFlashSwapGasUsd;
      const netProfitUsd = (borrowUsd * spreadBps) / 10_000 - flashFeeUsd - dexFeesUsd - slippageUsd - estGasUsd;
      const buyDex = FALLBACK_DEXES[seq % FALLBACK_DEXES.length];
      const sellDex = FALLBACK_DEXES[(seq + 3) % FALLBACK_DEXES.length];
      const status: ArbitrageOpportunity['status'] =
        netProfitUsd <= 0 ? 'gas_unprofitable' : spreadBps > 25 ? 'executable' : 'estimated_profitable';
      opportunities.push({
        id: `sim_${chain.chainId}_${p}_${timestamp}`,
        chainId: chain.chainId,
        chainIdNum: chain.chainIdNum,
        chainName: chain.name,
        pair: `${pairMeta.base}/${pairMeta.quote}`,
        baseSymbol: pairMeta.base,
        quoteSymbol: pairMeta.quote,
        baseAddress: ethers.ZeroAddress,
        quoteAddress: ethers.ZeroAddress,
        buyDex,
        sellDex,
        buyPairAddress: ethers.ZeroAddress,
        sellPairAddress: ethers.ZeroAddress,
        buyPriceUsd: buyPrice,
        sellPriceUsd: sellPrice,
        grossSpreadBps: spreadBps,
        optimalBorrowUsd: borrowUsd,
        flashLoanProvider: chain.isL2 ? 'balancer_v2' : 'aave_v3',
        flashLoanFeeBps: 5,
        flashLoanFeeUsd: flashFeeUsd,
        dexFeesUsd,
        slippageImpactUsd: slippageUsd,
        estGasUsd,
        netProfitUsd,
        netRoiBps: borrowUsd > 0 ? Math.round((netProfitUsd / borrowUsd) * 10_000) : 0,
        buyLiquidityUsd: 120_000 + ((seq * 45_000) % 900_000),
        sellLiquidityUsd: 100_000 + ((seq * 55_000) % 900_000),
        volume24hUsd: 1_500_000 + ((seq * 250_000) % 20_000_000),
        status,
        blockNumber: chain.blockNumber,
        liquidityBlockHeight: chain.blockNumber,
        blockAge: 0,
        wsConnected: false,
        detectedAt: timestamp,
        dataSource: 'reference_feed',
        safetyNotes: [
          'Simulated scan data — backend API not available on this host',
          'Live DEX quotes unavailable; reference pricing used',
        ],
      });
      seq += 1;
    }
  }
  return { opportunities, chains, timestamp };
}
