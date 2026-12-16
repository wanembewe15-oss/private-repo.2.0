import { ethers } from 'ethers';
import { DEAD_BURN_ADDRESS, isZeroOrBurnAddress } from './addressValidation.ts';
import type { ChainKey } from '../types/arbitrage.ts';

export type ExecutorAddressBook = Partial<Record<ChainKey, string>>;

export const SIM_EXECUTOR_STORAGE_KEY = 'vektor:sim_executor_addresses_v1';
export const LIVE_EXECUTOR_STORAGE_KEY = 'vektor:live_executor_addresses_v1';
export const LEGACY_EXECUTOR_STORAGE_KEY = 'vektor:executor_address';

export const EXECUTOR_CHAIN_KEYS: ChainKey[] = [
  'arbitrum',
  'base',
  'base_sepolia',
  'ethereum',
  'ethereum_sepolia',
  'optimism',
  'polygon',
  'bsc',
  'avalanche',
];

const DEFAULT_SIM_DEPLOYER = '0x71C95911E9a5D330f4D621842EC243EE1343292e';

const CHAIN_CREATE_NONCE_BASE: Partial<Record<ChainKey, number>> = {
  ethereum: 10,
  arbitrum: 20,
  base: 30,
  base_sepolia: 35,
  ethereum_sepolia: 15,
  optimism: 40,
  polygon: 50,
  bsc: 60,
  avalanche: 70,
};

export function sanitizeExecutorAddress(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || !ethers.isAddress(trimmed)) return '';
  return ethers.getAddress(trimmed);
}

export function sanitizeAddressBook(raw: unknown): ExecutorAddressBook {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const next: ExecutorAddressBook = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const clean = sanitizeExecutorAddress(v);
    if (clean) {
      next[k as ChainKey] = clean;
    }
  }
  return next;
}

export function loadExecutorAddressBook(mode: 'simulation' | 'live'): ExecutorAddressBook {
  if (typeof window === 'undefined') return {};
  const storageKey = mode === 'live' ? LIVE_EXECUTOR_STORAGE_KEY : SIM_EXECUTOR_STORAGE_KEY;
  let parsed: ExecutorAddressBook = {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw) {
      parsed = sanitizeAddressBook(JSON.parse(raw));
    }
  } catch {
    parsed = {};
  }

  // One-time migration from legacy single global executor_address into Arbitrum Live if non-burn
  if (mode === 'live' && Object.keys(parsed).length === 0) {
    try {
      const legacy = sanitizeExecutorAddress(window.localStorage.getItem(LEGACY_EXECUTOR_STORAGE_KEY));
      if (legacy && !isZeroOrBurnAddress(legacy)) {
        parsed.arbitrum = legacy;
        window.localStorage.setItem(storageKey, JSON.stringify(parsed));
      }
    } catch {
      // ignore storage errors
    }
  }

  return parsed;
}

export function saveExecutorAddressBook(
  mode: 'simulation' | 'live',
  book: ExecutorAddressBook
): void {
  if (typeof window === 'undefined') return;
  const storageKey = mode === 'live' ? LIVE_EXECUTOR_STORAGE_KEY : SIM_EXECUTOR_STORAGE_KEY;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(sanitizeAddressBook(book)));
  } catch {
    // ignore storage errors
  }
}

export function readEnvExecutorAddresses(
  env: Record<string, string | undefined>
): ExecutorAddressBook {
  const result: ExecutorAddressBook = {};
  for (const chainId of EXECUTOR_CHAIN_KEYS) {
    const envKey = `EXECUTOR_ADDRESS_${chainId.toUpperCase()}`;
    const raw = env[envKey]?.trim();
    if (!raw) continue;
    if (ethers.isAddress(raw)) {
      if (!isZeroOrBurnAddress(raw)) {
        result[chainId] = ethers.getAddress(raw);
      }
    } else {
      result[chainId] = raw;
    }
  }
  return result;
}

export function resolveChainExecutorAddress(params: {
  chainId: ChainKey;
  executionMode: 'simulation' | 'live';
  simAddresses: ExecutorAddressBook;
  liveAddresses: ExecutorAddressBook;
  envAddresses?: ExecutorAddressBook;
}): string {
  const book = params.executionMode === 'live' ? params.liveAddresses : params.simAddresses;
  const candidate = sanitizeExecutorAddress(book[params.chainId]);
  if (candidate) return candidate;
  const envCandidate = sanitizeExecutorAddress(params.envAddresses?.[params.chainId]);
  return envCandidate || DEAD_BURN_ADDRESS;
}

export function createSimulatedExecutorAddress(params: {
  chainId: ChainKey;
  deployerAddress?: string | null;
  nonceOffset?: number;
}): { contractAddress: string; deployerAddress: string; nonce: number } {
  const cleanDeployer = sanitizeExecutorAddress(params.deployerAddress);
  const deployerAddress =
    cleanDeployer && !isZeroOrBurnAddress(cleanDeployer)
      ? cleanDeployer
      : DEFAULT_SIM_DEPLOYER;
  const baseNonce = CHAIN_CREATE_NONCE_BASE[params.chainId] ?? 100;
  const offset =
    typeof params.nonceOffset === 'number' && Number.isFinite(params.nonceOffset) && params.nonceOffset >= 0
      ? Math.floor(params.nonceOffset)
      : 0;
  const nonce = baseNonce + offset;
  const contractAddress = ethers.getAddress(
    ethers.getCreateAddress({ from: deployerAddress, nonce })
  );
  return { contractAddress, deployerAddress, nonce };
}

export interface EnvExecutorAuditResult {
  validAddresses: ExecutorAddressBook;
  warnings: Array<{
    chainId: ChainKey;
    envKey: string;
    rawValue: string;
    reason: string;
  }>;
}

export function auditEnvExecutorAddresses(
  env: Record<string, string | undefined>
): EnvExecutorAuditResult {
  const validAddresses: ExecutorAddressBook = {};
  const warnings: EnvExecutorAuditResult['warnings'] = [];

  for (const chainId of EXECUTOR_CHAIN_KEYS) {
    const envKey = `EXECUTOR_ADDRESS_${chainId.toUpperCase()}`;
    const raw = env[envKey]?.trim();
    if (!raw) continue;
    const rawLen = raw.length;
    if (!ethers.isAddress(raw)) {
      warnings.push({
        chainId,
        envKey,
        rawValue: raw,
        reason: `Malformed EVM address (${rawLen} characters; expected 42-character 0x hex address).`,
      });
      continue;
    }
    const checksum = ethers.getAddress(raw);
    if (isZeroOrBurnAddress(checksum)) {
      warnings.push({
        chainId,
        envKey,
        rawValue: raw,
        reason: `Cannot use zero/burn address (${checksum}) as an executor contract.`,
      });
      continue;
    }
    validAddresses[chainId] = checksum;
  }

  return { validAddresses, warnings };
}

const CHAIN_ALIAS_MAP: Record<string, ChainKey> = {
  arbitrum: 'arbitrum',
  'arbitrum one': 'arbitrum',
  arb: 'arbitrum',
  base: 'base',
  'base sepolia': 'base_sepolia',
  ethereum: 'ethereum',
  'ethereum mainnet': 'ethereum',
  'ethereum sepolia': 'ethereum_sepolia',
  sepolia: 'ethereum_sepolia',
  eth: 'ethereum',
  mainnet: 'ethereum',
  optimism: 'optimism',
  'op mainnet': 'optimism',
  op: 'optimism',
  polygon: 'polygon',
  'polygon pos': 'polygon',
  matic: 'polygon',
  pol: 'polygon',
  bsc: 'bsc',
  bnb: 'bsc',
  'bnb chain': 'bsc',
  'bnb smart chain': 'bsc',
  avalanche: 'avalanche',
  'avalanche c-chain': 'avalanche',
  'avalanche c chain': 'avalanche',
  avax: 'avalanche',
};

function normalizeChainAlias(rawKey: string): ChainKey | null {
  const normalized = rawKey
    .trim()
    .toLowerCase()
    .replace(/^executor_address_/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
  return CHAIN_ALIAS_MAP[normalized] ?? null;
}

export function parseBulkExecutorAddresses(rawText: string): {
  parsed: ExecutorAddressBook;
  invalidLines: string[];
} {
  const trimmed = rawText.trim();
  const parsed: ExecutorAddressBook = {};
  const invalidLines: string[] = [];

  if (!trimmed) {
    return { parsed, invalidLines };
  }

  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          const chainId = normalizeChainAlias(k);
          const addrStr = typeof v === 'string' ? v.trim() : '';
          if (!chainId) {
            invalidLines.push(`Unknown chain "${k}"`);
            continue;
          }
          if (!ethers.isAddress(addrStr) || isZeroOrBurnAddress(addrStr)) {
            invalidLines.push(`${chainId}: invalid or burn address (${addrStr || 'empty'})`);
            continue;
          }
          parsed[chainId] = ethers.getAddress(addrStr);
        }
        return { parsed, invalidLines };
      }
    } catch {
      invalidLines.push('Invalid JSON syntax — check braces and quotes.');
      return { parsed, invalidLines };
    }
  }

  const lines = trimmed.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const match = line.match(/^([a-zA-Z0-9_\-\s]+?)\s*[:=,\s]\s*(0x[0-9a-fA-F]+)$/);
    if (!match) {
      invalidLines.push(`Unrecognized entry: "${line}"`);
      continue;
    }

    const chainId = normalizeChainAlias(match[1]);
    const addr = match[2].trim();
    if (!chainId) {
      invalidLines.push(`Unknown network in "${line}"`);
      continue;
    }
    if (!ethers.isAddress(addr) || isZeroOrBurnAddress(addr)) {
      invalidLines.push(
        `${chainId}: invalid address (${addr.length} chars; expected valid 42-char 0x address)`
      );
      continue;
    }
    parsed[chainId] = ethers.getAddress(addr);
  }

  return { parsed, invalidLines };
}

export function buildAllSimulationExecutors(
  existing: ExecutorAddressBook,
  deployerAddress?: string | null
): ExecutorAddressBook {
  const next: ExecutorAddressBook = {};
  for (const chainId of EXECUTOR_CHAIN_KEYS) {
    const current = sanitizeExecutorAddress(existing[chainId]);
    if (current && !isZeroOrBurnAddress(current)) {
      next[chainId] = current;
    } else {
      next[chainId] = createSimulatedExecutorAddress({
        chainId,
        deployerAddress,
        nonceOffset: 0,
      }).contractAddress;
    }
  }
  return next;
}

