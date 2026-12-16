import { ethers } from 'ethers';
import type { ChainKey, ValidationStageSummary } from '../types/arbitrage.ts';

export type DexRouterKind =
  | 'uniswap_v3_router'
  | 'uniswap_v3_v1_router'
  | 'algebra_v3_router'
  | 'uniswap_v2_router'
  | 'balancer_vault'
  | 'curve_router'
  | 'solidly_router'
  | 'aerodrome_router';

export interface DexRouterEntry {
  dexName: string;
  routerAddress: string | null;
  kind: DexRouterKind;
  directOnly?: boolean;
}

export const CHAIN_DEX_ROUTERS: Partial<Record<ChainKey, DexRouterEntry[]>> = {
  ethereum: [
    { dexName: 'Uniswap V3', routerAddress: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', kind: 'uniswap_v3_router' },
    { dexName: 'Uniswap V2', routerAddress: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D', kind: 'uniswap_v2_router' },
    { dexName: 'PancakeSwap V3', routerAddress: '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4', kind: 'uniswap_v3_router' },
    { dexName: 'SushiSwap', routerAddress: '0xd9e1cE17f2641f24aE83637ab66a2cca9C378B9F', kind: 'uniswap_v2_router' },
    { dexName: 'Balancer V2', routerAddress: '0xBA12222222228d8Ba445958a75a0704d566BF2C8', kind: 'balancer_vault' },
    { dexName: 'Curve', routerAddress: '0x16C6521Dff6baB339122a0FE25a9116693265353', kind: 'curve_router' },
  ],
  arbitrum: [
    { dexName: 'Uniswap V3', routerAddress: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', kind: 'uniswap_v3_router' },
    { dexName: 'Uniswap V2', routerAddress: '0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24', kind: 'uniswap_v2_router' },
    { dexName: 'PancakeSwap V3', routerAddress: '0x32226588378236Fd0c7c4053999F88aC0e5cAc77', kind: 'uniswap_v3_router' },
    { dexName: 'Camelot V3', routerAddress: '0x1F721E2E82F6676FCE4eA07A5958cF098D339e18', kind: 'algebra_v3_router' },
    { dexName: 'SushiSwap V3', routerAddress: '0x8A21F6768C1f8075791D08546Dadf6daA0bE820c', kind: 'uniswap_v3_v1_router' },
    { dexName: 'SushiSwap', routerAddress: '0x1b02dA8Cb0d097eB8D57A175b88c7D8b47997506', kind: 'uniswap_v2_router' },
    { dexName: 'Balancer V2', routerAddress: '0xBA12222222228d8Ba445958a75a0704d566BF2C8', kind: 'balancer_vault' },
    { dexName: 'Curve', routerAddress: '0x16C6521Dff6baB339122a0FE25a9116693265353', kind: 'curve_router' },
  ],
   base: [
    { dexName: 'Uniswap V3', routerAddress: '0x2626664c2603336E57B271c5C0b26F421741e481', kind: 'uniswap_v3_router' },
    { dexName: 'Uniswap V2', routerAddress: '0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24', kind: 'uniswap_v2_router' },
    { dexName: 'PancakeSwap V3', routerAddress: '0x1b81D678ffb9C0263b24A97847620C99d213eB14', kind: 'uniswap_v3_v1_router' },
    { dexName: 'PancakeSwap V2', routerAddress: '0x8cFe327CEc66d1C090Dd72bd0FF11d690C33a2Eb', kind: 'uniswap_v2_router' },
    { dexName: 'Aerodrome', routerAddress: '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43', kind: 'aerodrome_router' },
    { dexName: 'BaseSwap', routerAddress: '0x327Df1E6de05895d2ab08513aaDD9313Fe505d86', kind: 'uniswap_v2_router' },
    { dexName: 'BaseSwap V3', routerAddress: '0x1B8eea9315bE495187D873DA7773a874545D9D48', kind: 'uniswap_v3_v1_router' },
    { dexName: 'Alien Base', routerAddress: '0x8c1A3cF8f83074169FE5D7aD50B978e1cD6b37c7', kind: 'uniswap_v2_router' },
    { dexName: 'Alien Base V3', routerAddress: '0xB20C411FC84FBB27e78608C24d0056D974ea9411', kind: 'uniswap_v3_router' },
    { dexName: 'RocketSwap', routerAddress: '0x4cf76043B3f97ba06917cBd90F9e3A2AAC1B306e', kind: 'uniswap_v2_router' },
    { dexName: 'SushiSwap V3', routerAddress: '0xFB7eF66a7e61224DD6FcD0D7d9C3be5C8B049b9f', kind: 'uniswap_v3_v1_router' },
    { dexName: 'SushiSwap', routerAddress: '0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891', kind: 'uniswap_v2_router' },
    { dexName: 'Balancer V2', routerAddress: '0xBA12222222228d8Ba445958a75a0704d566BF2C8', kind: 'balancer_vault' },
  ],
  base_sepolia: [
    { dexName: 'Uniswap V3', routerAddress: null, kind: 'uniswap_v3_router', directOnly: true },
  ],

  optimism: [
    { dexName: 'Uniswap V3', routerAddress: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', kind: 'uniswap_v3_router' },
    { dexName: 'Uniswap V2', routerAddress: '0x4A7b5Da61326A6379179b40d00F57E5bbDC962c2', kind: 'uniswap_v2_router' },
    { dexName: 'Velodrome', routerAddress: '0xa062aE8A9c5e11aaA026fc2670B0D65cCc8B2858', kind: 'solidly_router' },
    { dexName: 'SushiSwap', routerAddress: '0x4C5D5234f232BD2D76B96aA33F5AE4FCF0E4BFAb', kind: 'uniswap_v2_router' },
    { dexName: 'Balancer V2', routerAddress: '0xBA12222222228d8Ba445958a75a0704d566BF2C8', kind: 'balancer_vault' },
    { dexName: 'Curve', routerAddress: '0x16C6521Dff6baB339122a0FE25a9116693265353', kind: 'curve_router' },
  ],
  polygon: [
    { dexName: 'Uniswap V3', routerAddress: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', kind: 'uniswap_v3_router' },
    { dexName: 'Uniswap V2', routerAddress: '0xedf6066a2b290C185783862C7F4776A2C8077AD1', kind: 'uniswap_v2_router' },
    { dexName: 'QuickSwap', routerAddress: '0xa5E0829CaCEd8fFDD4De3c43696c57F7D7A678ff', kind: 'uniswap_v2_router' },
    { dexName: 'SushiSwap', routerAddress: '0x1b02dA8Cb0d097eB8D57A175b88c7D8b47997506', kind: 'uniswap_v2_router' },
    { dexName: 'Balancer V2', routerAddress: '0xBA12222222228d8Ba445958a75a0704d566BF2C8', kind: 'balancer_vault' },
  ],
  bsc: [
    { dexName: 'PancakeSwap V3', routerAddress: '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4', kind: 'uniswap_v3_router' },
    { dexName: 'PancakeSwap V2', routerAddress: '0x10ED43C718714eb63d5aA57B78B54704E256024E', kind: 'uniswap_v2_router' },
    { dexName: 'Uniswap V3', routerAddress: '0xB971eF87ede563556b2ED4b1C0b0019111Dd85d2', kind: 'uniswap_v3_router' },
  ],
  avalanche: [
    { dexName: 'Trader Joe', routerAddress: '0x60aE616a2155Ee3d9A68541Ba4544862310933d4', kind: 'uniswap_v2_router' },
    { dexName: 'Uniswap V3', routerAddress: '0xbb00FF08d01D300023C629E8fFfFcb65A5a578cE', kind: 'uniswap_v3_router' },
  ],
};

export interface RouterResolution {
  verified: boolean;
  routerAddress: string | null;
  matchedDex: string | null;
  kind: DexRouterKind | null;
  reason: string;
}

/**
 * Extracts a checksummed EVM pool contract address from single or compound
 * DexScreener pool identifiers (e.g. Curve `<pool>-<tok0>-<tok1>` or Balancer `<poolId>-<tok0>-<tok1>`).
 */
export function extractPoolAddress(rawPairAddress?: string): string | null {
  if (typeof rawPairAddress !== 'string') return null;
  const trimmed = rawPairAddress.trim();
  if (!trimmed) return null;

  const isAddr = (val: string): boolean => ethers.isAddress(val);

  if (isAddr(trimmed)) {
    const addr = ethers.getAddress(trimmed);
    return addr === ethers.ZeroAddress ? null : addr;
  }

  const firstSegment = trimmed.split(/[-:_]/)[0]?.trim() ?? '';
  if (isAddr(firstSegment)) {
    const addr = ethers.getAddress(firstSegment);
    return addr === ethers.ZeroAddress ? null : addr;
  }

  // Balancer V2 poolId (bytes32): upper 20 bytes are the pool contract address
  if (/^0x[0-9a-fA-F]{64}$/.test(firstSegment)) {
    const candidate = `0x${firstSegment.slice(2, 42)}`;
    if (ethers.isAddress(candidate)) {
      const addr = ethers.getAddress(candidate);
      return addr === ethers.ZeroAddress ? null : addr;
    }
  }

  return null;
}

function extractDexVersionToken(label: string): string | null {
  const m = label.match(/\bv(\d+)\b/i);
  return m ? `v${m[1].toLowerCase()}` : null;
}

export function resolveVerifiedDexRouter(chainId: ChainKey, dexLabel: string): RouterResolution {
  const entries = CHAIN_DEX_ROUTERS[chainId] ?? [];
  const normalized = (dexLabel || '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
  if (!normalized) {
    return {
      verified: false,
      routerAddress: null,
      matchedDex: null,
      kind: null,
      reason: 'DEX label is empty.',
    };
  }

  const inputVersion = extractDexVersionToken(normalized);

  // Pass 1: exact normalized match
  for (const entry of entries) {
    const key = entry.dexName.toLowerCase();
    if (normalized === key || normalized.replace(/\s+/g, '') === key.replace(/\s+/g, '')) {
      return {
        verified: true,
        routerAddress: entry.routerAddress ? ethers.getAddress(entry.routerAddress) : null,
        matchedDex: entry.dexName,
        kind: entry.kind,
        reason: entry.directOnly
          ? `Verified ${entry.dexName} direct-pool executor handler on ${chainId}.`
          : `Verified ${entry.dexName} router (${entry.routerAddress}) on ${chainId}.`,
      };
    }
  }

  // Pass 2: brand match respecting explicit version tokens (e.g. Uniswap V2 must not match Uniswap V3)
  for (const entry of entries) {
    const key = entry.dexName.toLowerCase();
    const baseWord = key.split(' ')[0];
    const entryVersion = extractDexVersionToken(key);
    const hasBrandWord = new RegExp(`\\b${baseWord}\\b`, 'i').test(normalized);
    if (!hasBrandWord) continue;
    if (inputVersion && entryVersion && inputVersion !== entryVersion) continue;
    if (inputVersion && !entryVersion) continue;

    return {
      verified: true,
      routerAddress: entry.routerAddress ? ethers.getAddress(entry.routerAddress) : null,
      matchedDex: entry.dexName,
      kind: entry.kind,
      reason: entry.directOnly
        ? `Verified ${entry.dexName} direct-pool executor handler on ${chainId}.`
        : `Verified ${entry.dexName} router (${entry.routerAddress}) on ${chainId}.`,
    };
  }

  return {
    verified: false,
    routerAddress: null,
    matchedDex: null,
    kind: null,
    reason: `No verified router registered for "${dexLabel}" on ${chainId}.`,
  };
}

export interface RouteValidationInputs {
  quoteDataSource: 'live_dex' | 'reference_feed' | 'demo' | 'manual';
  quoteValid: boolean;
  tokensValid: boolean;
  lenderValid: boolean;
  routersValid: boolean;
  economicProfitable: boolean;
  slippageWithinCap: boolean;
  poolDepthSafe: boolean;
  calldataEncoded: boolean;
  hasSwapCalldata: boolean;
  executorAddressValid: boolean;
  executorHasCode: boolean;
  ethCallPassed: boolean;
}

export function buildValidationStageSummary(inputs: RouteValidationInputs): ValidationStageSummary {
  const reasons: string[] = [];

  const observedOpportunity = inputs.quoteValid;
  if (!observedOpportunity) {
    reasons.push('Quote data is missing, inverted, or failed freshness validation.');
  } else if (inputs.quoteDataSource === 'reference_feed') {
    reasons.push('Opportunity originates from reference benchmark data rather than live DEX pool quotes.');
  } else if (inputs.quoteDataSource === 'demo') {
    reasons.push('Opportunity uses illustrative demo data and is not backed by live DEX pool quotes.');
  }

  const estimatedProfitability =
    observedOpportunity && inputs.economicProfitable && inputs.slippageWithinCap && inputs.poolDepthSafe;
  if (!inputs.economicProfitable) reasons.push('Estimated net profit after fees and gas is non-positive.');
  if (!inputs.slippageWithinCap) reasons.push('Estimated AMM price impact exceeds slippage cap.');
  if (!inputs.poolDepthSafe) reasons.push('Pool liquidity depth is below minimum safety ratio.');

  const simulatedExecutableRoute =
    estimatedProfitability &&
    inputs.quoteDataSource === 'live_dex' &&
    inputs.tokensValid &&
    inputs.lenderValid &&
    inputs.routersValid &&
    inputs.calldataEncoded &&
    inputs.hasSwapCalldata;

  if (!inputs.tokensValid) reasons.push('Base or quote token address/decimals failed validation.');
  if (!inputs.lenderValid) reasons.push('Selected flash-loan lender is unconfigured, paused, or unsupported by executor.');
  if (!inputs.routersValid) reasons.push('Buy or sell DEX router could not be resolved to a verified router contract.');
  if (!inputs.calldataEncoded) reasons.push('Executor calldata encoding failed.');
  if (!inputs.hasSwapCalldata) reasons.push('DEX leg swap calldata (buyCalldata/sellCalldata) has not been quoted/encoded.');

  const verifiedContractAndDeployment =
    simulatedExecutableRoute &&
    inputs.executorAddressValid &&
    inputs.executorHasCode &&
    inputs.ethCallPassed;

  if (!inputs.executorAddressValid) {
    reasons.push('Executor contract address is missing, zero, or a burn address.');
  } else if (!inputs.executorHasCode) {
    reasons.push('No deployed contract bytecode found at executor address on target chain.');
  } else if (!inputs.ethCallPassed) {
    reasons.push('Pinned-block eth_call against deployed executor did not pass.');
  }

  let stage: ValidationStageSummary['stage'] = 'observed';
  if (verifiedContractAndDeployment) {
    stage = 'verified_deployment';
  } else if (simulatedExecutableRoute) {
    stage = 'simulated_route';
  } else if (estimatedProfitability) {
    stage = 'estimated_profitable';
  }

  return {
    stage,
    observedOpportunity,
    estimatedProfitability,
    simulatedExecutableRoute,
    verifiedContractAndDeployment,
    reasons,
  };
}
