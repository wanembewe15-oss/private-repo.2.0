import { ethers } from 'ethers';
import { readApiJson } from '../lib/apiResponse.ts';
import { EthereumProvider } from '@walletconnect/ethereum-provider';
import type { ChainKey, MevProtectionMode, PriorityBoostTier } from '../types/arbitrage.ts';
import { syncServerUtcClock } from '../lib/clockSync.ts';
import { isZeroOrBurnAddress } from '../lib/addressValidation.ts';
import { decodeEvmRevertData } from '../lib/revertDecoder.ts';
import {
  encodeSweepETH,
  encodeSweepToken,
  flashExecutorInterface,
  decodePackedRoute,
  updateExecuteFlashArbitrageCalldata,
} from '../lib/executorAbi.ts';
import { getBuilderTipBps } from '../lib/builderTips.ts';
import { evaluateLiveProfitGate } from '../lib/blockAge.ts';
import {
  buildL2ExecutionGasPlan,
  isL2PriorityBoostChain,
  normalizePriorityBoost,
} from '../lib/priorityBoost.ts';
import {
  getFlashbotsProtectTxUrl,
  isFlashbotsMode,
  isValidSignedRawTxHex,
  resolveFlashbotsRpcTarget,
} from '../lib/flashbots.ts';
import { assertLiveMevRoute } from './mevRouter.ts';
import {
  MIN_SLIPPAGE_BPS,
  MAX_SLIPPAGE_BPS,
  clampSlippageBps,
} from '../lib/slippage.ts';

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (typeof window !== 'undefined') {
    try {
      const { getFirebaseIdToken } = await import('../lib/firebase.ts');
      const token = await getFirebaseIdToken();
      if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    } catch {
      // Ignore if auth unavailable
    }
  }
  return fetch(input, { ...init, headers });
}

export interface WalletState {
  connected: boolean;
  address: string | null;
  chainIdNum: number | null;
  walletName: string | null;
  balanceNative: string | null;
  hasInjectedProvider: boolean;
  connectionMethod?: 'injected' | 'walletconnect' | 'watch' | null;
}

export interface ExecutionReceipt {
  mode: 'onchain' | 'paper_dry_run';
  txHash: string;
  chainIdNum: number;
  blockNumber: number | null;
  status: 'confirmed' | 'simulated' | 'failed';
  detail: string;
  explorerUrl?: string;
  flashbotsStatusUrl?: string;
  submissionTarget?: string;
  gasPaidUsd?: number;
  blockAgeAtExecution?: number | null;
  timestamp: number;
}

export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
  isMetaMask?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  isWalletConnect?: boolean;
}

const RPC_MAP: Record<number, string> = {
  1: 'https://ethereum-rpc.publicnode.com',
  42161: 'https://arbitrum-one-rpc.publicnode.com',
  10: 'https://optimism-rpc.publicnode.com',
  8453: 'https://base-rpc.publicnode.com',
  84532: 'https://sepolia.base.org',
  137: 'https://polygon-bor-rpc.publicnode.com',
  56: 'https://bsc-rpc.publicnode.com',
  43114: 'https://avalanche-c-chain-rpc.publicnode.com',
  42220: 'https://forno.celo.org',
  59144: 'https://rpc.linea.build',
  324: 'https://mainnet.era.zksync.io',
  146: 'https://rpc.soniclabs.com',
  130: 'https://mainnet.unichain.org',
  480: 'https://worldchain-mainnet.g.alchemy.com/public',
  196: 'https://rpc.xlayer.tech',
  57073: 'https://rpc-gel.inkonchain.com',
  11155111: 'https://ethereum-sepolia-rpc.publicnode.com',
};

const CHAIN_ADD_PARAMS: Record<
  number,
  {
    chainId: string;
    chainName: string;
    nativeCurrency: { name: string; symbol: string; decimals: number };
    rpcUrls: string[];
    blockExplorerUrls: string[];
  }
> = {
  1: {
    chainId: '0x1',
    chainName: 'Ethereum Mainnet',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[1]],
    blockExplorerUrls: ['https://etherscan.io'],
  },
  11155111: {
    chainId: '0xaa36a7',
    chainName: 'Sepolia',
    nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[11155111]],
    blockExplorerUrls: ['https://sepolia.etherscan.io'],
  },
  84532: {
    chainId: '0x14a34',
    chainName: 'Base Sepolia',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[84532]],
    blockExplorerUrls: ['https://sepolia.basescan.org'],
  },
  42161: {
    chainId: '0xa4b1',
    chainName: 'Arbitrum One',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[42161]],
    blockExplorerUrls: ['https://arbiscan.io'],
  },
  10: {
    chainId: '0xa',
    chainName: 'OP Mainnet',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[10]],
    blockExplorerUrls: ['https://optimistic.etherscan.io'],
  },
  8453: {
    chainId: '0x2105',
    chainName: 'Base',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[8453]],
    blockExplorerUrls: ['https://basescan.org'],
  },
  137: {
    chainId: '0x89',
    chainName: 'Polygon PoS',
    nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
    rpcUrls: [RPC_MAP[137]],
    blockExplorerUrls: ['https://polygonscan.com'],
  },
  56: {
    chainId: '0x38',
    chainName: 'BNB Smart Chain',
    nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
    rpcUrls: [RPC_MAP[56]],
    blockExplorerUrls: ['https://bscscan.com'],
  },
  43114: {
    chainId: '0xa86a',
    chainName: 'Avalanche C-Chain',
    nativeCurrency: { name: 'AVAX', symbol: 'AVAX', decimals: 18 },
    rpcUrls: [RPC_MAP[43114]],
    blockExplorerUrls: ['https://snowtrace.io'],
  },
  42220: {
    chainId: '0xa4ec',
    chainName: 'Celo',
    nativeCurrency: { name: 'CELO', symbol: 'CELO', decimals: 18 },
    rpcUrls: [RPC_MAP[42220]],
    blockExplorerUrls: ['https://celoscan.io'],
  },
  59144: {
    chainId: '0xe708',
    chainName: 'Linea',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[59144]],
    blockExplorerUrls: ['https://lineascan.build'],
  },
  324: {
    chainId: '0x144',
    chainName: 'zkSync Era',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[324]],
    blockExplorerUrls: ['https://explorer.zksync.io'],
  },
  146: {
    chainId: '0x92',
    chainName: 'Sonic',
    nativeCurrency: { name: 'Sonic', symbol: 'S', decimals: 18 },
    rpcUrls: [RPC_MAP[146]],
    blockExplorerUrls: ['https://sonicscan.org'],
  },
  130: {
    chainId: '0x82',
    chainName: 'Unichain',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[130]],
    blockExplorerUrls: ['https://uniscan.xyz'],
  },
  480: {
    chainId: '0x1e0',
    chainName: 'World Chain',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[480]],
    blockExplorerUrls: ['https://worldscan.org'],
  },
  196: {
    chainId: '0xc4',
    chainName: 'X Layer',
    nativeCurrency: { name: 'OKB', symbol: 'OKB', decimals: 18 },
    rpcUrls: [RPC_MAP[196]],
    blockExplorerUrls: ['https://www.oklink.com/xlayer'],
  },
  57073: {
    chainId: '0xdef1',
    chainName: 'Ink',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: [RPC_MAP[57073]],
    blockExplorerUrls: ['https://explorer.inkonchain.com'],
  },
};

type WcProviderInstance = Awaited<ReturnType<typeof EthereumProvider.init>>;

let activeProvider: Eip1193Provider | null = null;
let activeMethod: 'injected' | 'walletconnect' | 'watch' | null = null;
let wcInstance: WcProviderInstance | null = null;
let wcRelayInUse: string | null = null;
let activeConnectRunId = 0;
let activeSessionCleanup: (() => void) | null = null;

export function sanitizeWalletConnectProjectId(raw?: string | null): string {
  const trimmed = (raw ?? '').trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!trimmed || /^MY_|placeholder|your_|example/i.test(trimmed) || trimmed.length < 16) {
    return '';
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return '';
  }
  return trimmed;
}

export function getWalletConnectProjectId(): string {
  const raw = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_WALLETCONNECT_PROJECT_ID;
  return sanitizeWalletConnectProjectId(raw);
}

export function getExplorerUrl(chainId: ChainKey, chainIdNum?: number): string {
  if (chainIdNum === 11155111) {
    return 'https://sepolia.etherscan.io';
  }
  if (chainIdNum === 84532 || chainId === 'base_sepolia') {
    return 'https://sepolia.basescan.org';
  }
  switch (chainId) {
    case 'ethereum':
    case 'ethereum_sepolia':
      return chainId === 'ethereum_sepolia'
        ? 'https://sepolia.etherscan.io'
        : 'https://etherscan.io';
    case 'arbitrum':
      return 'https://arbiscan.io';
    case 'optimism':
      return 'https://optimistic.etherscan.io';
    case 'base':
      return 'https://basescan.org';
    case 'polygon':
      return 'https://polygonscan.com';
    case 'bsc':
      return 'https://bscscan.com';
    case 'avalanche':
      return 'https://snowtrace.io';
    case 'celo':
      return 'https://celoscan.io';
    case 'linea':
      return 'https://lineascan.build';
    case 'zksync':
      return 'https://explorer.zksync.io';
    case 'sonic':
      return 'https://sonicscan.org';
    case 'unichain':
      return 'https://uniscan.xyz';
    case 'world':
      return 'https://worldscan.org';
    case 'xlayer':
      return 'https://www.oklink.com/xlayer';
    case 'ink':
      return 'https://explorer.inkonchain.com';
  }
  return 'https://etherscan.io';
}

export interface DiscoveredInjectedWallet {
  id: string;
  name: string;
  icon?: string;
  rdns?: string;
  provider: Eip1193Provider;
}

const eip6963Wallets = new Map<string, DiscoveredInjectedWallet>();
let eip6963Initialized = false;
let extensionGuardInstalled = false;

export function isTransportTimeoutError(err: unknown): boolean {
  if (!err) return false;
  const msg =
    err instanceof Error
      ? `${err.message} ${err.stack ?? ''}`
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : String(err);
  const lower = msg.toLowerCase();
  return (
    lower.includes('transport request timed out') ||
    lower.includes('error restoring session') ||
    lower.includes('extension context invalidated') ||
    lower.includes('message channel closed before a response') ||
    lower.includes('wallet transport timed out')
  );
}

export function installExtensionTransportGuard(): void {
  if (typeof window === 'undefined' || extensionGuardInstalled) return;
  extensionGuardInstalled = true;

  window.addEventListener('unhandledrejection', (event) => {
    if (isTransportTimeoutError(event.reason)) {
      event.preventDefault();
    }
  });

  const origWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    try {
      const joined = args
        .map((a) => {
          if (typeof a === 'string') return a;
          if (a instanceof Error) return `${a.message} ${a.stack ?? ''}`;
          if (a && typeof a === 'object' && 'message' in a) {
            return String((a as { message?: unknown }).message ?? '');
          }
          return '';
        })
        .join(' ');
      if (
        joined.includes('Error restoring session') &&
        (joined.includes('Transport request timed out') || joined.includes('scripts/inpage.js'))
      ) {
        return;
      }
    } catch {
      // fall through to origWarn
    }
    origWarn(...args);
  };
}

function initEip6963Discovery(): void {
  if (typeof window === 'undefined' || eip6963Initialized) return;
  eip6963Initialized = true;

  const handler = (event: Event) => {
    const custom = event as CustomEvent<{
      info?: { uuid?: string; name?: string; icon?: string; rdns?: string };
      provider?: Eip1193Provider;
    }>;
    const info = custom.detail?.info;
    const provider = custom.detail?.provider;
    if (!provider || typeof provider.request !== 'function') return;
    const id = info?.uuid || info?.rdns || info?.name || `eip6963-${eip6963Wallets.size}`;
    eip6963Wallets.set(id, {
      id,
      name: info?.name || detectWalletLabel(provider, 'injected'),
      icon: info?.icon,
      rdns: info?.rdns,
      provider,
    });
  };

  window.addEventListener('eip6963:announceProvider', handler);
  try {
    window.dispatchEvent(new Event('eip6963:requestProvider'));
  } catch {
    // ignore
  }
}

export function getDiscoveredInjectedWallets(): DiscoveredInjectedWallet[] {
  initEip6963Discovery();
  const list = Array.from(eip6963Wallets.values());
  if (list.length > 0) return list;

  if (typeof window === 'undefined') return [];
  const w = window as unknown as {
    ethereum?: Eip1193Provider & { providers?: Eip1193Provider[] };
  };
  const rawProviders = Array.isArray(w.ethereum?.providers) && w.ethereum.providers.length > 0
    ? w.ethereum.providers
    : w.ethereum
      ? [w.ethereum]
      : [];

  return rawProviders
    .filter((p): p is Eip1193Provider => Boolean(p && typeof p.request === 'function'))
    .map((provider, idx) => ({
      id: `legacy-${idx}`,
      name: detectWalletLabel(provider, 'injected'),
      provider,
    }));
}

export function getInjectedEthereum(): Eip1193Provider | null {
  if (typeof window === 'undefined') return null;
  initEip6963Discovery();
  const discovered = Array.from(eip6963Wallets.values());
  if (discovered.length > 0) {
    // Prefer Rabby if present, otherwise first discovered EIP-6963 provider
    const rabby = discovered.find((d) => d.provider.isRabby || /rabby/i.test(d.name));
    return (rabby ?? discovered[0]).provider;
  }
  const w = window as unknown as { ethereum?: Eip1193Provider };
  return w.ethereum ?? null;
}

export function getActiveEthereumProvider(): Eip1193Provider | null {
  if (activeMethod === 'watch') return null;
  return activeProvider ?? getInjectedEthereum();
}

async function requestWithTimeoutAndRetry<T = unknown>(
  eth: Eip1193Provider,
  args: { method: string; params?: unknown[] },
  options: { timeoutMs?: number; retries?: number } = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 9000;
  const maxRetries = options.retries ?? 1;
  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await Promise.race([
        eth.request(args) as Promise<T>,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('Wallet transport timed out while waiting for extension response.'));
          }, timeoutMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      return result;
    } catch (err) {
      if (timer) clearTimeout(timer);
      lastErr = err;
      if (isTransportTimeoutError(err) && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      if (isTransportTimeoutError(err)) {
        throw new Error(
          'Browser wallet transport timed out (MetaMask extension worker asleep or blocked in preview iframe). Click your wallet extension icon once to wake/unlock it—or open the app in a standalone browser tab—and try again.'
        );
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Browser wallet request failed.');
}

export function detectWalletLabel(
  provider: Eip1193Provider | null,
  method?: 'injected' | 'walletconnect' | 'watch' | null
): string {
  if (method === 'watch') return 'Read-Only Address';
  if (method === 'walletconnect' || provider?.isWalletConnect) {
    const peerName = wcInstance?.session?.peer?.metadata?.name;
    return peerName ? `${peerName} (WalletConnect)` : 'WalletConnect';
  }
  if (!provider) return 'No Browser Wallet';
  if (provider.isRabby) return 'Rabby Wallet';
  if (provider.isMetaMask) return 'MetaMask';
  if (provider.isCoinbaseWallet) return 'Coinbase Wallet';
  return 'Browser Wallet';
}

async function buildWalletStateFromProvider(
  eth: Eip1193Provider,
  method: 'injected' | 'walletconnect'
): Promise<WalletState> {
  const provider = new ethers.BrowserProvider(eth);
  let address: string;
  if (method === 'injected') {
    const accounts = await requestWithTimeoutAndRetry<string[]>(
      eth,
      { method: 'eth_accounts' },
      { timeoutMs: 4000, retries: 1 }
    );
    const first = Array.isArray(accounts) && accounts[0] ? ethers.getAddress(accounts[0]) : null;
    if (!first) {
      const signer = await provider.getSigner();
      address = await signer.getAddress();
    } else {
      address = first;
    }
  } else {
    const signer = await provider.getSigner();
    address = await signer.getAddress();
  }

  let chainIdNum = 1;
  try {
    const chainHex = await requestWithTimeoutAndRetry<string>(
      eth,
      { method: 'eth_chainId' },
      { timeoutMs: 3500, retries: 1 }
    );
    const parsed = Number.parseInt(String(chainHex), 16);
    if (Number.isInteger(parsed) && parsed > 0) chainIdNum = parsed;
  } catch {
    const network = await provider.getNetwork().catch(() => null);
    if (network) chainIdNum = Number(network.chainId);
  }

  let balanceNative = '0.0000';
  try {
    const balanceWeiHex = await requestWithTimeoutAndRetry<string>(
      eth,
      { method: 'eth_getBalance', params: [address, 'latest'] },
      { timeoutMs: 3500, retries: 0 }
    );
    balanceNative = Number(ethers.formatEther(BigInt(balanceWeiHex || '0x0'))).toFixed(4);
  } catch {
    balanceNative = '0.0000';
  }

  return {
    connected: true,
    address,
    chainIdNum,
    walletName: detectWalletLabel(eth, method),
    balanceNative,
    hasInjectedProvider: Boolean(getInjectedEthereum()),
    connectionMethod: method,
  };
}

export async function refreshConnectedWalletState(): Promise<WalletState | null> {
  const eth = getActiveEthereumProvider();
  if (!eth || !activeMethod || activeMethod === 'watch') return null;
  return buildWalletStateFromProvider(eth, activeMethod);
}

export async function restoreInjectedWalletSession(): Promise<WalletState | null> {
  const eth = getInjectedEthereum();
  if (!eth) return null;
  try {
    const accounts = await requestWithTimeoutAndRetry<string[]>(
      eth,
      { method: 'eth_accounts' },
      { timeoutMs: 2500, retries: 0 }
    );
    if (!Array.isArray(accounts) || accounts.length === 0 || !ethers.isAddress(accounts[0])) {
      return null;
    }
    activeProvider = eth;
    activeMethod = 'injected';
    return await buildWalletStateFromProvider(eth, 'injected');
  } catch {
    return null;
  }
}

export async function connectInjectedWallet(
  preferredProvider?: Eip1193Provider | null
): Promise<WalletState> {
  const eth = preferredProvider ?? getInjectedEthereum();
  if (!eth) {
    return {
      connected: false,
      address: null,
      chainIdNum: null,
      walletName: null,
      balanceNative: null,
      hasInjectedProvider: false,
      connectionMethod: null,
    };
  }

  await requestWithTimeoutAndRetry(
    eth,
    { method: 'eth_requestAccounts' },
    { timeoutMs: 12000, retries: 1 }
  );
  activeProvider = eth;
  activeMethod = 'injected';
  return buildWalletStateFromProvider(eth, 'injected');
}

export async function connectWatchAddress(rawAddress: string, chainIdNum = 1): Promise<WalletState> {
  const trimmed = rawAddress.trim();
  if (!ethers.isAddress(trimmed)) {
    throw new Error('Enter a valid 0x EVM wallet address.');
  }
  const address = ethers.getAddress(trimmed);
  activeProvider = null;
  activeMethod = 'watch';
  return {
    connected: true,
    address,
    chainIdNum,
    walletName: 'Read-Only Tracker',
    balanceNative: '0.0000',
    hasInjectedProvider: Boolean(getInjectedEthereum()),
    connectionMethod: 'watch',
  };
}

function clearWalletConnectStorage(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('wc@2:')) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }
}

function hasStoredWalletConnectSession(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      if (k.startsWith('wc@2:client:') && k.endsWith('//session')) {
        const val = window.localStorage.getItem(k);
        if (val && val !== '[]' && val !== '{}') {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

async function destroyWalletConnectInstance(inst: WcProviderInstance | null): Promise<void> {
  if (!inst) return;
  try {
    const core = (
      inst as unknown as {
        signer?: {
          client?: {
            core?: {
              relayer?: {
                transportClose?: () => Promise<void>;
                provider?: { disconnect?: () => Promise<void> };
              };
            };
          };
        };
      }
    )?.signer?.client?.core;
    await core?.relayer?.provider?.disconnect?.().catch(() => {});
    await core?.relayer?.transportClose?.().catch(() => {});
  } catch {
    // ignore transport teardown errors
  }
  try {
    await inst.disconnect();
  } catch {
    // ignore session disconnect errors
  }
}

function attachSafeRelayerErrorHandlers(inst: WcProviderInstance): void {
  try {
    const core = (
      inst as unknown as {
        signer?: {
          client?: {
            core?: {
              relayer?: {
                on?: (ev: string, fn: () => void) => void;
                events?: { on?: (ev: string, fn: () => void) => void };
                provider?: {
                  on?: (ev: string, fn: () => void) => void;
                  events?: { on?: (ev: string, fn: () => void) => void };
                  connection?: {
                    on?: (ev: string, fn: () => void) => void;
                    events?: { on?: (ev: string, fn: () => void) => void };
                  };
                };
              };
            };
          };
        };
      }
    )?.signer?.client?.core;
    const noop = () => {};
    core?.relayer?.on?.('relayer_error', noop);
    core?.relayer?.on?.('relayer_connection_stalled', noop);
    core?.relayer?.events?.on?.('relayer_error', noop);
    core?.relayer?.events?.on?.('error', noop);
    core?.relayer?.provider?.on?.('error', noop);
    core?.relayer?.provider?.events?.on?.('error', noop);
    core?.relayer?.provider?.connection?.on?.('error', noop);
    core?.relayer?.provider?.connection?.on?.('register_error', noop);
    core?.relayer?.provider?.connection?.events?.on?.('error', noop);
    core?.relayer?.provider?.connection?.events?.on?.('register_error', noop);
  } catch {
    // ignore listener attachment errors
  }
}

function isWcRelayerConnected(inst: WcProviderInstance | null): boolean {
  if (!inst) return false;
  try {
    const relayer = (
      inst as unknown as {
        signer?: { client?: { core?: { relayer?: { connected?: boolean } } } };
      }
    )?.signer?.client?.core?.relayer;
    return Boolean(relayer && relayer.connected === true);
  } catch {
    return false;
  }
}

function attachWcSessionListeners(
  wc: WcProviderInstance,
  callbacks: { onDisconnected?: () => void; onUpdated?: () => void }
): void {
  activeSessionCleanup?.();
  const handleDisconnect = () => {
    activeSessionCleanup?.();
    activeSessionCleanup = null;
    activeProvider = null;
    activeMethod = null;
    clearWalletConnectStorage();
    callbacks.onDisconnected?.();
  };
  const handleChanged = () => {
    callbacks.onUpdated?.();
  };

  wc.on('disconnect', handleDisconnect);
  wc.on('accountsChanged', handleChanged);
  wc.on('chainChanged', handleChanged);

  activeSessionCleanup = () => {
    wc.removeListener('disconnect', handleDisconnect);
    wc.removeListener('accountsChanged', handleChanged);
    wc.removeListener('chainChanged', handleChanged);
  };
}

export function cancelPendingWalletConnect(): void {
  activeConnectRunId += 1;
  if (wcInstance && !wcInstance.session) {
    const stale = wcInstance;
    wcInstance = null;
    wcRelayInUse = null;
    void destroyWalletConnectInstance(stale);
  }
}

async function getOrInitWalletConnectProvider(
  relayUrl = 'wss://relay.walletconnect.org',
  forceClockSync = false
): Promise<WcProviderInstance> {
  const projectId = getWalletConnectProjectId();
  if (!projectId) {
    throw new Error('WalletConnect Project ID is not configured.');
  }
  await syncServerUtcClock(forceClockSync);
  if (
    wcInstance &&
    wcRelayInUse === relayUrl &&
    wcInstance.session &&
    isWcRelayerConnected(wcInstance)
  ) {
    return wcInstance;
  }
  if (wcInstance) {
    activeSessionCleanup?.();
    activeSessionCleanup = null;
    await destroyWalletConnectInstance(wcInstance);
    wcInstance = null;
    wcRelayInUse = null;
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://vektor.app';
  wcInstance = await EthereumProvider.init({
    projectId,
    optionalChains: [1, 42161, 10, 8453, 137, 56, 43114],
    rpcMap: RPC_MAP,
    showQrModal: false,
    relayUrl,
    logger: 'silent',
    metadata: {
      name: 'Vektor',
      description: 'Multi-Chain Flash-Loan Arbitrage Intelligence',
      url: origin,
      icons: [],
    },
  });
  attachSafeRelayerErrorHandlers(wcInstance);
  wcRelayInUse = relayUrl;
  return wcInstance;
}

export async function restoreWalletConnectSession(callbacks?: {
  onDisconnected?: () => void;
  onUpdated?: () => void;
}): Promise<WalletState | null> {
  const projectId = getWalletConnectProjectId();
  if (!projectId || !hasStoredWalletConnectSession()) return null;
  await syncServerUtcClock();
  try {
    const wc = await getOrInitWalletConnectProvider('wss://relay.walletconnect.org');
    if (!wc.session || wc.accounts.length === 0) {
      await destroyWalletConnectInstance(wc);
      wcInstance = null;
      wcRelayInUse = null;
      clearWalletConnectStorage();
      return null;
    }
    const eth = wc as unknown as Eip1193Provider;
    activeProvider = eth;
    activeMethod = 'walletconnect';
    attachWcSessionListeners(wc, callbacks ?? {});
    return await buildWalletStateFromProvider(eth, 'walletconnect');
  } catch {
    activeSessionCleanup?.();
    activeSessionCleanup = null;
    await destroyWalletConnectInstance(wcInstance);
    wcInstance = null;
    wcRelayInUse = null;
    clearWalletConnectStorage();
    return null;
  }
}

async function attemptWalletConnectWithRelay(
  relayUrl: string,
  runId: number,
  params: {
    onUri: (uri: string) => void;
    onDisconnected?: () => void;
    onUpdated?: () => void;
  },
  forceClockSync = false
): Promise<WalletState> {
  if (runId !== activeConnectRunId) {
    throw new Error('WalletConnect pairing cancelled.');
  }
  const wc = await getOrInitWalletConnectProvider(relayUrl, forceClockSync);
  if (runId !== activeConnectRunId) {
    throw new Error('WalletConnect pairing cancelled.');
  }

  if (wc.session && wc.accounts.length > 0) {
    const eth = wc as unknown as Eip1193Provider;
    activeProvider = eth;
    activeMethod = 'walletconnect';
    attachWcSessionListeners(wc, params);
    return buildWalletStateFromProvider(eth, 'walletconnect');
  }

  let uriEmitted = false;
  let settled = false;
  const handleUri = (uri: string) => {
    if (runId !== activeConnectRunId) return;
    uriEmitted = true;
    params.onUri(uri);
  };

  attachWcSessionListeners(wc, params);
  wc.on('display_uri', handleUri);

  try {
    await new Promise<void>((resolve, reject) => {
      const uriTimer = setTimeout(() => {
        if (!uriEmitted && !settled) {
          settled = true;
          reject(new Error(`Timed out connecting to relay ${relayUrl}`));
        }
      }, 10_000);

      wc.connect()
        .then(() => {
          clearTimeout(uriTimer);
          if (!settled) {
            settled = true;
            if (runId !== activeConnectRunId) {
              reject(new Error('WalletConnect pairing cancelled.'));
            } else {
              resolve();
            }
          }
        })
        .catch((err) => {
          clearTimeout(uriTimer);
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
    });

    if (runId !== activeConnectRunId) {
      throw new Error('WalletConnect pairing cancelled.');
    }
    const eth = wc as unknown as Eip1193Provider;
    activeProvider = eth;
    activeMethod = 'walletconnect';
    return await buildWalletStateFromProvider(eth, 'walletconnect');
  } catch (err) {
    activeSessionCleanup?.();
    activeSessionCleanup = null;
    throw err;
  } finally {
    wc.removeListener('display_uri', handleUri);
  }
}

export async function connectWalletConnect(params: {
  onUri: (uri: string) => void;
  onDisconnected?: () => void;
  onUpdated?: () => void;
}): Promise<WalletState> {
  activeConnectRunId += 1;
  const runId = activeConnectRunId;

  if (wcInstance && !wcInstance.session) {
    activeSessionCleanup?.();
    activeSessionCleanup = null;
    await destroyWalletConnectInstance(wcInstance);
    wcInstance = null;
    wcRelayInUse = null;
  }

  const relays = [
    'wss://relay.walletconnect.org',
    'wss://relay.reown.com',
    'wss://relay.walletconnect.com',
  ];
  let lastError: unknown = null;

  for (let i = 0; i < relays.length; i += 1) {
    if (runId !== activeConnectRunId) {
      throw new Error('WalletConnect pairing cancelled.');
    }
    const relayUrl = relays[i];
    try {
      return await attemptWalletConnectWithRelay(relayUrl, runId, params, i > 0);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (runId !== activeConnectRunId || /pairing cancelled/i.test(msg)) {
        throw new Error('WalletConnect pairing cancelled.');
      }
      // If user explicitly rejected or Project ID / origin is unauthorized, do not retry relays
      if (/rejected|cancelled|denied|user disapproved/i.test(msg)) {
        throw err;
      }
      if (/401|403|unauthorized|invalid project ?id|origin not allowed/i.test(msg)) {
        throw new Error(
          `WalletConnect relay rejected connection (${msg}). Verify VITE_WALLETCONNECT_PROJECT_ID and your app origin in Reown Cloud Dashboard.`
        );
      }
      activeSessionCleanup?.();
      activeSessionCleanup = null;
      await destroyWalletConnectInstance(wcInstance);
      wcInstance = null;
      wcRelayInUse = null;
    }
  }

  throw new Error(
    lastError instanceof Error && !/relay|websocket|socket/i.test(lastError.message)
      ? lastError.message
      : 'Could not reach WalletConnect relay WebSockets on this network or preview frame. Open Vektor in a standalone browser tab, check VPN/ad-blocker settings, or paste your 0x address below for real-time balance tracking.'
  );
}

export async function disconnectActiveWallet(): Promise<void> {
  activeConnectRunId += 1;
  activeSessionCleanup?.();
  activeSessionCleanup = null;
  if (wcInstance) {
    await destroyWalletConnectInstance(wcInstance);
    wcInstance = null;
    wcRelayInUse = null;
  }
  clearWalletConnectStorage();
  activeProvider = null;
  activeMethod = null;
}

export async function switchWalletChain(targetChainIdNum: number): Promise<void> {
  const eth = getActiveEthereumProvider();
  if (!eth) throw new Error('No connected EIP-1193 wallet found.');
  const hexChainId = `0x${targetChainIdNum.toString(16)}`;
  try {
    await requestWithTimeoutAndRetry(
      eth,
      {
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: hexChainId }],
      },
      { timeoutMs: 12000, retries: 1 }
    );
  } catch (err) {
    const code = (err as { code?: number })?.code;
    if (code === 4902 && CHAIN_ADD_PARAMS[targetChainIdNum]) {
      await requestWithTimeoutAndRetry(
        eth,
        {
          method: 'wallet_addEthereumChain',
          params: [CHAIN_ADD_PARAMS[targetChainIdNum]],
        },
        { timeoutMs: 12000, retries: 1 }
      );
    } else {
      throw err;
    }
  }
}

export interface ClientExecutionPolicy {
  liveExecutionEnabled: boolean;
  simulationOnly: boolean;
  reason: string;
}

export interface ContractDeployReceipt {
  contractAddress: string;
  txHash: string;
  chainIdNum: number;
  blockNumber: number | null;
  explorerUrl: string;
}

function extractRevertHexFromError(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { data?: unknown; info?: { error?: { data?: unknown } }; error?: { data?: unknown } };
  const candidates = [e.data, e.info?.error?.data, e.error?.data];
  for (const c of candidates) {
    if (typeof c === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(c)) {
      return c;
    }
  }
  return null;
}

export async function addFlashbotsNetworkToWallet(
  mode: Exclude<MevProtectionMode, 'public_mempool'>,
  chainIdNum = 1,
  customPrivateRpcUrl?: string
): Promise<{ added: boolean; rpcUrl: string; label: string; note: string }> {
  const customTrimmed = customPrivateRpcUrl?.trim() ?? '';
  const useCustom = customTrimmed && /^https:\/\//i.test(customTrimmed);
  const target = resolveFlashbotsRpcTarget(mode, chainIdNum);
  if (!useCustom && !target) {
    throw new Error(`No private MEV RPC endpoint configured for chain ${chainIdNum} (${mode}).`);
  }

  const rpcUrl = useCustom ? customTrimmed : target!.rpcUrl;
  const label = useCustom ? 'Custom Private RPC' : target!.label;
  const walletChainName = useCustom
    ? `Private RPC (Chain ${chainIdNum})`
    : target!.walletChainName;
  const explorerBaseUrl = target?.explorerBaseUrl ?? 'https://etherscan.io';

  const eth = getActiveEthereumProvider();
  if (!eth) {
    throw new Error('Connect MetaMask, Rabby, or WalletConnect first to add Private RPC.');
  }

  const hexChainId = `0x${chainIdNum.toString(16)}`;
  try {
    await requestWithTimeoutAndRetry(
      eth,
      {
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: hexChainId,
            chainName: walletChainName,
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: [rpcUrl],
            blockExplorerUrls: [explorerBaseUrl],
          },
        ],
      },
      { timeoutMs: 12000, retries: 0 }
    );
    return {
      added: true,
      rpcUrl,
      label,
      note: `${walletChainName} (${rpcUrl}) added to wallet.`,
    };
  } catch (err) {
    const code = (err as { code?: number })?.code;
    if (code === 4001) {
      throw new Error(`Wallet declined adding ${walletChainName}.`);
    }
    return {
      added: false,
      rpcUrl,
      label,
      note: `Provider kept current RPC (${rpcUrl} must be added manually in wallet settings if auto-add is restricted).`,
    };
  }
}

export async function ensureMevProtectedRpc(
  chainIdNum: number,
  mevProtection: MevProtectionMode,
  customPrivateRpcUrl?: string
): Promise<{ protected: boolean; note: string; endpointLabel?: string; rpcUrl?: string }> {
  const customTrimmed = customPrivateRpcUrl?.trim() ?? '';
  if (customTrimmed && /^https:\/\//i.test(customTrimmed)) {
    const eth = getActiveEthereumProvider();
    if (!eth) {
      return {
        protected: false,
        endpointLabel: 'Custom Private RPC',
        rpcUrl: customTrimmed,
        note: 'No active EIP-1193 wallet to add custom private RPC.',
      };
    }
    const hexChainId = `0x${chainIdNum.toString(16)}`;
    const baseParams = CHAIN_ADD_PARAMS[chainIdNum];
    try {
      await requestWithTimeoutAndRetry(
        eth,
        {
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: hexChainId,
              chainName: `${baseParams?.chainName ?? `Chain ${chainIdNum}`} (Private RPC)`,
              nativeCurrency: baseParams?.nativeCurrency ?? { name: 'Ether', symbol: 'ETH', decimals: 18 },
              rpcUrls: [customTrimmed],
              blockExplorerUrls: baseParams?.blockExplorerUrls ?? ['https://etherscan.io'],
            },
          ],
        },
        { timeoutMs: 10000, retries: 0 }
      );
      return {
        protected: true,
        endpointLabel: 'Custom Private RPC',
        rpcUrl: customTrimmed,
        note: `Routed via Custom Private RPC (${new URL(customTrimmed).hostname}).`,
      };
    } catch (err) {
      const code = (err as { code?: number })?.code;
      if (code === 4001) {
        throw new Error('Wallet declined switching to Custom Private RPC.');
      }
      return {
        protected: false,
        endpointLabel: 'Custom Private RPC',
        rpcUrl: customTrimmed,
        note: 'Wallet kept current RPC (custom private RPC switch not supported by provider).',
      };
    }
  }

  if ([10, 8453, 42161].includes(chainIdNum)) {
    return {
      protected: true,
      endpointLabel: 'Sequencer Direct',
      note: 'Sequencer-direct submission; ordering relies on priority gas and latency, not a private builder.',
    };
  }
  if (chainIdNum !== 1 && chainIdNum !== 11155111) {
    return {
      protected: false,
      note: `No private MEV relay is configured for chain ${chainIdNum}.`,
    };
  }
  if (mevProtection === 'public_mempool') {
    return {
      protected: false,
      note: 'Public Ethereum mempool selected.',
    };
  }

  const target = resolveFlashbotsRpcTarget(mevProtection, chainIdNum);
  const eth = getActiveEthereumProvider();
  if (!target || !eth) {
    return { protected: false, note: 'No active EIP-1193 wallet to route private MEV RPC.' };
  }

  const hexChainId = `0x${target.chainIdNum.toString(16)}`;
  try {
    await requestWithTimeoutAndRetry(
      eth,
      {
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: hexChainId,
            chainName: target.walletChainName,
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: [target.rpcUrl],
            blockExplorerUrls: [target.explorerBaseUrl],
          },
        ],
      },
      { timeoutMs: 10000, retries: 0 }
    );
    return {
      protected: true,
      endpointLabel: target.label,
      rpcUrl: target.rpcUrl,
      note: `Routed via ${target.label}.`,
    };
  } catch (err) {
    const code = (err as { code?: number })?.code;
    if (code === 4001) {
      throw new Error(`Wallet declined switching to ${target.label} private RPC.`);
    }
    return {
      protected: false,
      endpointLabel: target.label,
      rpcUrl: target.rpcUrl,
      note: `Wallet kept current RPC (${target.label} auto-switch not supported by provider).`,
    };
  }
}

export async function submitRawSignedTxToFlashbots(params: {
  signedTxHex: string;
  mode: Exclude<MevProtectionMode, 'public_mempool'>;
  chainIdNum: number;
}): Promise<{
  txHash: string;
  mode: string;
  endpoint: string;
  endpointLabel: string;
  chainIdNum: number;
  protected: boolean;
  statusUrl: string | null;
}> {
  if (!isValidSignedRawTxHex(params.signedTxHex)) {
    throw new Error('Invalid signed transaction hex payload.');
  }
  const res = await authFetch('/api/flashbots/send-raw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await readApiJson<{
    txHash?: string;
    mode?: string;
    endpoint?: string;
    endpointLabel?: string;
    chainIdNum?: number;
    protected?: boolean;
    statusUrl?: string | null;
    error?: string;
  }>(res, '/api/flashbots/send-raw');
  if (!res.ok || !data.txHash || !data.endpoint) {
    throw new Error(data.error || 'Flashbots private submission failed.');
  }
  return {
    txHash: data.txHash,
    mode: data.mode ?? params.mode,
    endpoint: data.endpoint,
    endpointLabel: data.endpointLabel ?? 'Flashbots Protect',
    chainIdNum: data.chainIdNum ?? params.chainIdNum,
    protected: data.protected !== false,
    statusUrl: data.statusUrl ?? null,
  };
}

export async function fetchExecutionPolicy(): Promise<ClientExecutionPolicy> {
  const envEnabled =
    typeof process !== 'undefined' &&
    typeof process.env?.LIVE_EXECUTION_ENABLED === 'string' &&
    process.env.LIVE_EXECUTION_ENABLED.trim().toLowerCase() === 'true';

  const fallback: ClientExecutionPolicy = envEnabled
    ? {
        liveExecutionEnabled: true,
        simulationOnly: false,
        reason:
          'Self-custody live wallet execution is unlocked (LIVE_EXECUTION_ENABLED=true).',
      }
    : {
        liveExecutionEnabled: false,
        simulationOnly: true,
        reason:
          'Live transaction execution is disabled (LIVE_EXECUTION_ENABLED=false). Only read-only RPC checks, eth_call simulations, and paper dry-runs are permitted.',
      };

  if (typeof fetch !== 'function' || typeof window === 'undefined') {
    return fallback;
  }

  try {
    const res = await fetch('/api/execution-policy');
    const data = await readApiJson<{
      liveExecutionEnabled?: boolean;
      simulationOnly?: boolean;
      reason?: string;
    }>(res, '/api/execution-policy');
    const enabled = Boolean(data.liveExecutionEnabled) && data.simulationOnly === false;
    return {
      liveExecutionEnabled: enabled,
      simulationOnly: !enabled,
      reason: data.reason || fallback.reason,
    };
  } catch {
    return fallback;
  }
}

const CHAIN_NATIVE_SYMBOLS: Partial<Record<ChainKey, string>> = {
  ethereum: 'ETH',
  arbitrum: 'ETH',
  base: 'ETH',
  optimism: 'ETH',
  polygon: 'POL',
  bsc: 'BNB',
  avalanche: 'AVAX',
};

export async function deployExecutorWithWallet(params: {
  chainId: ChainKey;
  chainIdNum: number;
  deployDataHex: string;
}): Promise<ContractDeployReceipt> {
  const policy = await fetchExecutionPolicy();
  if (!policy.liveExecutionEnabled) {
    throw new Error(policy.reason);
  }

  const eth = getActiveEthereumProvider();
  if (!eth) {
    throw new Error(
      'Connect MetaMask, Rabby, or WalletConnect (non-watch) to deploy FlashArbitrageExecutor.'
    );
  }
  if (!/^0x([0-9a-fA-F]{2}){100,}$/.test(params.deployDataHex)) {
    throw new Error('Invalid compiled contract deployment bytecode.');
  }

  const provider = new ethers.BrowserProvider(eth);
  const currentNet = await provider.getNetwork();
  if (Number(currentNet.chainId) !== params.chainIdNum) {
    await switchWalletChain(params.chainIdNum);
  }

  const refreshedProvider = new ethers.BrowserProvider(eth);
  const verifiedNet = await refreshedProvider.getNetwork();
  if (Number(verifiedNet.chainId) !== params.chainIdNum) {
    throw new Error(
      `Wallet stayed on chain #${Number(verifiedNet.chainId)} instead of switching to #${params.chainIdNum}.`
    );
  }

  const signer = await refreshedProvider.getSigner();
  const from = await signer.getAddress();

  const [estimatedGas, feeData, balanceWei] = await Promise.all([
    refreshedProvider.estimateGas({
      from,
      data: params.deployDataHex,
      value: 0n,
    }),
    refreshedProvider.getFeeData(),
    refreshedProvider.getBalance(from),
  ]);
  const gasLimit = (estimatedGas * 120n) / 100n;
  const gasUnitPrice = feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n;
  const requiredWei = gasLimit * gasUnitPrice;

  if (requiredWei > 0n && balanceWei < requiredWei) {
    const sym = CHAIN_NATIVE_SYMBOLS[params.chainId] ?? 'ETH';
    const haveFmt = Number(ethers.formatEther(balanceWei)).toFixed(5);
    const needFmt = Number(ethers.formatEther(requiredWei)).toFixed(5);
    throw new Error(
      `Insufficient ${sym} gas on ${params.chainId} (chain #${params.chainIdNum}): wallet ${from.slice(0, 8)}… has ${haveFmt} ${sym}, need ~${needFmt} ${sym}.`
    );
  }

  const txResponse = await signer.sendTransaction({
    data: params.deployDataHex,
    value: 0n,
    gasLimit,
  });
  const receipt = await txResponse.wait(1);
  if (!receipt || receipt.status !== 1 || !receipt.contractAddress) {
    throw new Error(`Deployment transaction failed or did not produce a contract address (${txResponse.hash}).`);
  }

  const explorerBase = getExplorerUrl(params.chainId);
  return {
    contractAddress: ethers.getAddress(receipt.contractAddress),
    txHash: receipt.hash,
    chainIdNum: params.chainIdNum,
    blockNumber: receipt.blockNumber ?? null,
    explorerUrl: `${explorerBase}/tx/${receipt.hash}`,
  };
}

export async function executeArbitrageTransaction(params: {
  chainId: ChainKey;
  chainIdNum: number;
  targetContract: string;
  calldataHex: string;
  maxFeePerGasGwei: number;
  maxPriorityFeeGwei: number;
  estimatedGasUnits: number;
  dryRunOnly: boolean;
  mevProtection?: MevProtectionMode;
  customPrivateRpcUrl?: string;
  emergencyPaused?: boolean;
  maxGasGwei?: number | null;
  priorityBoost?: PriorityBoostTier;
  minProfitUsd?: number;
  estimatedGasCostUsd?: number;
  builderTipBps?: number;
  profitAssetPriceUsd?: number;
  assetDecimals?: number;
  dailyLossLimitUsd?: number | null;
  todayLiveLossUsd?: number;
  grossSpreadUsd?: number;
  dexFeeUsd?: number;
  flashLoanFeeUsd?: number;
  mevBribeUsd?: number;
  borrowUsd?: number;
  slippageBps?: number;
  nativePriceUsd?: number;
  l1DataFeeUsd?: number;
  liquidityBlockHeight?: number | null;
  simulatedAt?: number;
  simulatedBlockNumber?: number;
  maxQuoteAgeMs?: number;
}): Promise<ExecutionReceipt> {
  const policy = await fetchExecutionPolicy();

  if (!params.dryRunOnly && !policy.liveExecutionEnabled) {
    throw new Error(policy.reason);
  }

  if (!params.dryRunOnly && params.emergencyPaused) {
    throw new Error(
      'Emergency Pause / Kill Switch is active — Live Mode broadcasts are blocked until resumed.'
    );
  }

  if (
    !params.dryRunOnly &&
    typeof params.dailyLossLimitUsd === 'number' &&
    params.dailyLossLimitUsd > 0 &&
    (params.todayLiveLossUsd ?? 0) >= params.dailyLossLimitUsd
  ) {
    throw new Error(
      `Daily Live Loss Limit reached ($${(params.todayLiveLossUsd ?? 0).toFixed(2)} >= $${params.dailyLossLimitUsd.toFixed(2)}). Live Mode broadcasts are blocked.`
    );
  }

  if (
    !params.dryRunOnly &&
    typeof params.maxGasGwei === 'number' &&
    params.maxGasGwei > 0 &&
    params.maxFeePerGasGwei > params.maxGasGwei
  ) {
    throw new Error(
      `Gas price ${params.maxFeePerGasGwei.toFixed(2)} Gwei exceeds configured Max Gas ceiling (${params.maxGasGwei.toFixed(2)} Gwei).`
    );
  }

  if (
    !params.dryRunOnly &&
    params.slippageBps !== undefined &&
    (!Number.isFinite(params.slippageBps) ||
      params.slippageBps < MIN_SLIPPAGE_BPS ||
      params.slippageBps > MAX_SLIPPAGE_BPS)
  ) {
    throw new Error(
      `Invalid slippage tolerance (${String(params.slippageBps)} bps). Must be between ${(MIN_SLIPPAGE_BPS / 100).toFixed(2)}% and ${(MAX_SLIPPAGE_BPS / 100).toFixed(2)}% before signing.`
    );
  }

  const safeSlippageBps = clampSlippageBps(params.slippageBps, 50);

  if (!ethers.isAddress(params.targetContract)) {
    throw new Error('Invalid target executor contract address format.');
  }

  const isPlaceholderExecutor = isZeroOrBurnAddress(params.targetContract);
  if (!params.dryRunOnly && isPlaceholderExecutor) {
    throw new Error(
      'Invalid or burn/zero target executor contract address. Deploy FlashArbitrageExecutor first before live execution.'
    );
  }

  const eth = getActiveEthereumProvider();

  if (params.dryRunOnly) {
    if (!eth || isPlaceholderExecutor) {
      const syntheticHash = ethers.keccak256(ethers.toUtf8Bytes(`${params.calldataHex}:${Date.now()}`));
      return {
        mode: 'paper_dry_run',
        txHash: syntheticHash,
        chainIdNum: params.chainIdNum,
        blockNumber: null,
        status: 'simulated',
        detail: isPlaceholderExecutor
          ? 'Paper dry-run simulated using route & gas model (placeholder executor 0x0000...dEaD; deploy FlashArbitrageExecutor in Contracts & Import to also run on-chain eth_call).'
          : 'Pre-flight calldata verified in local paper simulator (connect MetaMask or Rabby for read-only RPC eth_call; no live tx broadcast).',
        timestamp: Date.now(),
      };
    }

    const provider = new ethers.BrowserProvider(eth);
    const currentNet = await provider.getNetwork();
    if (Number(currentNet.chainId) !== params.chainIdNum) {
      await switchWalletChain(params.chainIdNum);
    }

    const refreshedProvider = new ethers.BrowserProvider(eth);
    const targetAddr = ethers.getAddress(params.targetContract);
    const targetCode = await refreshedProvider.getCode(targetAddr).catch(() => '0x');

    if (!targetCode || targetCode === '0x') {
      const syntheticHash = ethers.keccak256(
        ethers.toUtf8Bytes(`${params.calldataHex}:${targetAddr}:${Date.now()}`)
      );
      return {
        mode: 'paper_dry_run',
        txHash: syntheticHash,
        chainIdNum: params.chainIdNum,
        blockNumber: null,
        status: 'simulated',
        detail: `Paper dry-run simulated with Simulation Executor ${targetAddr.slice(0, 10)}... on chain ${params.chainIdNum} (no on-chain bytecode at address; no tx broadcast).`,
        timestamp: Date.now(),
      };
    }

    const signer = await refreshedProvider.getSigner();
    const from = await signer.getAddress();

    const txRequest = {
      from,
      to: targetAddr,
      data: params.calldataHex,
      value: 0n,
    };

    try {
      await refreshedProvider.call(txRequest);
      const block = await refreshedProvider.getBlockNumber();
      return {
        mode: 'paper_dry_run',
        txHash: ethers.ZeroHash,
        chainIdNum: params.chainIdNum,
        blockNumber: block,
        status: 'simulated',
        detail: `Read-only eth_call dry-run succeeded at block #${block} on chain ${params.chainIdNum} (simulation-only; no tx broadcast).`,
        timestamp: Date.now(),
      };
    } catch (err) {
      const revertHex = extractRevertHexFromError(err);
      const decoded = revertHex ? decodeEvmRevertData(revertHex) : null;
      return {
        mode: 'paper_dry_run',
        txHash: ethers.ZeroHash,
        chainIdNum: params.chainIdNum,
        blockNumber: null,
        status: 'failed',
        detail: decoded
          ? `eth_call reverted (${decoded.name}): ${decoded.reason}`
          : err instanceof Error
            ? `eth_call reverted: ${err.message.slice(0, 140)}`
            : 'eth_call reverted against current target contract.',
        timestamp: Date.now(),
      };
    }
  }

  // ---- Live Self-Custody Wallet Execution Path (NO SILENT FALLBACK TO PAPER DRY-RUN) ----
  if (!eth) {
    throw new Error('Connect MetaMask, Rabby, or WalletConnect (non-watch) to sign live transactions.');
  }
  if (!/^0x([0-9a-fA-F]{2}){4,}$/.test(params.calldataHex)) {
    throw new Error('Encoded executor calldata is missing or invalid; run pre-trade simulation first.');
  }

  const provider = new ethers.BrowserProvider(eth);
  const currentNet = await provider.getNetwork();
  if (Number(currentNet.chainId) !== params.chainIdNum) {
    await switchWalletChain(params.chainIdNum);
  }

  const effectiveMevMode: MevProtectionMode =
    params.mevProtection ?? (params.chainIdNum === 1 ? 'flashbots_fast' : 'mev_blocker');

  const refreshedProvider = new ethers.BrowserProvider(eth);
  const signer = await refreshedProvider.getSigner();
  const from = await signer.getAddress();
  const to = ethers.getAddress(params.targetContract);

  // Pre-flight Gate 1: Verify deployed contract bytecode at target executor address (eth_getCode)
  const targetBytecode = await refreshedProvider.getCode(to).catch(() => '0x');
  if (!targetBytecode || targetBytecode === '0x' || targetBytecode === '0x0') {
    return {
      mode: 'onchain',
      txHash: ethers.ZeroHash,
      chainIdNum: params.chainIdNum,
      blockNumber: null,
      status: 'failed',
      detail: `Blocked Live broadcast — no deployed bytecode (eth_getCode = 0x) at executor ${to} on chain ${params.chainIdNum}. Deploy FlashArbitrageExecutor first.`,
      timestamp: Date.now(),
    };
  }

  // Pre-flight Gate 2: Verify RPC node is synced (eth_syncing === false)
  const syncingState = await refreshedProvider.send('eth_syncing', []).catch(() => false);
  if (syncingState !== false && syncingState !== null) {
    return {
      mode: 'onchain',
      txHash: ethers.ZeroHash,
      chainIdNum: params.chainIdNum,
      blockNumber: null,
      status: 'failed',
      detail: `Blocked Live broadcast — connected RPC on chain ${params.chainIdNum} is still syncing.`,
      timestamp: Date.now(),
    };
  }

  // Pre-flight Gate 3: Freshness & block-drift guard
  const maxAgeMs = params.maxQuoteAgeMs ?? 15_000;
  if (params.simulatedAt && Date.now() - params.simulatedAt > maxAgeMs) {
    return {
      mode: 'onchain',
      txHash: ethers.ZeroHash,
      chainIdNum: params.chainIdNum,
      blockNumber: null,
      status: 'failed',
      detail: `Aborted before wallet sign — simulation is ${Math.round((Date.now() - params.simulatedAt) / 1000)}s old (limit ${Math.round(maxAgeMs / 1000)}s). Re-run on fresh block to avoid revert.`,
      timestamp: Date.now(),
    };
  }
  const headBlock = await refreshedProvider.getBlockNumber().catch(() => 0);
  if (params.simulatedBlockNumber && params.simulatedBlockNumber > 0) {
    const maxBlockDrift =
      params.chainId === 'arbitrum' || params.chainId === 'base' || params.chainId === 'optimism'
        ? 12
        : 2;
    if (headBlock > 0 && headBlock - params.simulatedBlockNumber > maxBlockDrift) {
      return {
        mode: 'onchain',
        txHash: ethers.ZeroHash,
        chainIdNum: params.chainIdNum,
        blockNumber: headBlock,
        status: 'failed',
        detail: `Aborted before wallet sign — chain moved ${headBlock - params.simulatedBlockNumber} blocks (#${params.simulatedBlockNumber} -> #${headBlock}). Re-simulate on latest block to prevent revert.`,
        timestamp: Date.now(),
      };
    }
  }
  const blockAgeAtExecution =
    headBlock > 0 && typeof params.liquidityBlockHeight === 'number' && params.liquidityBlockHeight > 0
      ? Math.max(0, headBlock - params.liquidityBlockHeight)
      : null;

  const txRequest = {
    from,
    to,
    data: params.calldataHex,
    value: 0n,
  };

  // Pre-flight Gate 4: Mandatory live eth_call simulation before prompting signature
  try {
    await refreshedProvider.call(txRequest);
  } catch (err) {
    const revertHex = extractRevertHexFromError(err);
    const decoded = revertHex ? decodeEvmRevertData(revertHex) : null;
    return {
      mode: 'onchain',
      txHash: ethers.ZeroHash,
      chainIdNum: params.chainIdNum,
      blockNumber: headBlock || null,
      status: 'failed',
      blockAgeAtExecution,
      detail: decoded
        ? `Aborted before wallet sign — live eth_call reverted (${decoded.name}): ${decoded.reason}`
        : err instanceof Error
          ? `Aborted before wallet sign — live eth_call reverted: ${err.message.slice(0, 140)}`
          : 'Aborted before wallet sign — live eth_call reverted.',
      timestamp: Date.now(),
    };
  }

  // Pre-flight Gate 5: estimateGas + native balance check + gas ceiling + net-profit gate
  const estGas = await refreshedProvider
    .estimateGas(txRequest)
    .catch(() => BigInt(Math.max(150_000, Math.round(params.estimatedGasUnits))));
  const gasLimit = (estGas * 120n) / 100n;

  const [feeData, latestBlock] = await Promise.all([
    refreshedProvider.getFeeData().catch(() => null),
    isL2PriorityBoostChain(params.chainIdNum)
      ? refreshedProvider.getBlock('latest').catch(() => null)
      : Promise.resolve(null),
  ]);
  const txPayload: ethers.TransactionRequest = {
    to,
    data: params.calldataHex,
    value: 0n,
    gasLimit,
  };
  let resolvedMaxPriorityFee = feeData?.maxPriorityFeePerGas ?? null;
  let resolvedMaxFee = feeData?.maxFeePerGas ?? null;
  if (isL2PriorityBoostChain(params.chainIdNum)) {
    const requestedBoost = normalizePriorityBoost(params.priorityBoost ?? 1);
    const livePriorityGwei =
      feeData?.maxPriorityFeePerGas != null
        ? Number(ethers.formatUnits(feeData.maxPriorityFeePerGas, 'gwei'))
        : params.maxPriorityFeeGwei;
    const liveBaseFeeGwei =
      latestBlock?.baseFeePerGas != null
        ? Number(ethers.formatUnits(latestBlock.baseFeePerGas, 'gwei'))
        : feeData?.maxFeePerGas != null && feeData?.maxPriorityFeePerGas != null
          ? Math.max(
              0.001,
              Number(ethers.formatUnits(feeData.maxFeePerGas - feeData.maxPriorityFeePerGas, 'gwei'))
            )
          : Math.max(0.001, params.maxFeePerGasGwei - params.maxPriorityFeeGwei);
    const nativePrice =
      params.nativePriceUsd && params.nativePriceUsd > 0 ? params.nativePriceUsd : 2500;
    const preGasProfitUsd =
      typeof params.grossSpreadUsd === 'number'
        ? params.grossSpreadUsd -
          (params.dexFeeUsd ?? 0) -
          (params.flashLoanFeeUsd ?? 0) -
          (params.mevBribeUsd ?? 0)
        : undefined;
    const l2Plan = buildL2ExecutionGasPlan({
      chainIdNum: params.chainIdNum,
      baseFeeGwei: liveBaseFeeGwei,
      suggestedPriorityFeeGwei: Math.max(livePriorityGwei, params.maxPriorityFeeGwei),
      estimatedGasUnits: Number(estGas),
      nativePriceUsd: nativePrice,
      l1DataFeeUsd: params.l1DataFeeUsd ?? 0,
      requestedBoost,
      maxGasGwei: params.maxGasGwei,
      preGasProfitUsd,
      minProfitUsd: params.minProfitUsd ?? 0,
    });
    if (!l2Plan.allowed) {
      return {
        mode: 'onchain',
        txHash: ethers.ZeroHash,
        chainIdNum: params.chainIdNum,
        blockNumber: headBlock || null,
        status: 'failed',
        blockAgeAtExecution,
        detail:
          !l2Plan.withinGasCeiling && l2Plan.maxGasGwei !== null
            ? `Aborted before wallet sign — L2 effective gas (${l2Plan.totalEffectiveGasGwei.toFixed(4)} Gwei) exceeds Max Gas limit (${l2Plan.maxGasGwei.toFixed(2)} Gwei).`
            : `Aborted before wallet sign — post-boost net profit ($${l2Plan.netProfitAfterBoostUsd.toFixed(2)}) is below minimum profit floor ($${l2Plan.minProfitUsd.toFixed(2)}).`,
        timestamp: Date.now(),
      };
    }
    resolvedMaxPriorityFee = ethers.parseUnits(
      Math.max(0.000001, l2Plan.maxPriorityFeePerGasGwei).toFixed(6),
      'gwei'
    );
    resolvedMaxFee = ethers.parseUnits(
      Math.max(0.005, l2Plan.maxFeePerGasGwei).toFixed(6),
      'gwei'
    );
    txPayload.maxPriorityFeePerGas = resolvedMaxPriorityFee;
    txPayload.maxFeePerGas = resolvedMaxFee;
  } else if (feeData?.maxFeePerGas && feeData?.maxPriorityFeePerGas) {
    const simPriorityWei = ethers.parseUnits(
      Math.max(0.01, params.maxPriorityFeeGwei).toFixed(6),
      'gwei'
    );
    const simMaxFeeWei = ethers.parseUnits(
      Math.max(0.05, params.maxFeePerGasGwei).toFixed(6),
      'gwei'
    );
    resolvedMaxPriorityFee =
      simPriorityWei > feeData.maxPriorityFeePerGas ? simPriorityWei : feeData.maxPriorityFeePerGas;
    resolvedMaxFee = simMaxFeeWei > feeData.maxFeePerGas ? simMaxFeeWei : feeData.maxFeePerGas;
    txPayload.maxPriorityFeePerGas = resolvedMaxPriorityFee;
    txPayload.maxFeePerGas = resolvedMaxFee;
  }

  const effectiveMaxFeeWei =
    resolvedMaxFee ?? ethers.parseUnits(Math.max(0.05, params.maxFeePerGasGwei).toFixed(6), 'gwei');
  const effectiveMaxFeeGwei = Number(ethers.formatUnits(effectiveMaxFeeWei, 'gwei'));

  if (
    typeof params.maxGasGwei === 'number' &&
    params.maxGasGwei > 0 &&
    effectiveMaxFeeGwei > params.maxGasGwei
  ) {
    return {
      mode: 'onchain',
      txHash: ethers.ZeroHash,
      chainIdNum: params.chainIdNum,
      blockNumber: headBlock || null,
      status: 'failed',
      blockAgeAtExecution,
      detail: `Aborted before wallet sign — live fee (${effectiveMaxFeeGwei.toFixed(2)} Gwei) exceeds Max Gas limit (${params.maxGasGwei.toFixed(2)} Gwei).`,
      timestamp: Date.now(),
    };
  }

  let executionCalldata = params.calldataHex;
  const nativePriceForGas =
    params.nativePriceUsd && params.nativePriceUsd > 0 ? params.nativePriceUsd : 2500;
  const actualEstimatedGasCostUsd =
    Number(ethers.formatEther(estGas * effectiveMaxFeeWei)) * nativePriceForGas +
    (params.l1DataFeeUsd ?? 0);
  if (
    !Number.isFinite(actualEstimatedGasCostUsd) ||
    (params.estimatedGasCostUsd !== undefined &&
      (!Number.isFinite(params.estimatedGasCostUsd) || params.estimatedGasCostUsd < 0))
  ) {
    throw new Error('Cannot gas-adjust executor minProfit from invalid gas-cost estimates.');
  }
  const additionalGasCostUsd = Math.max(
    0,
    actualEstimatedGasCostUsd - (params.estimatedGasCostUsd ?? 0)
  );
  const parsedExecutorCall = flashExecutorInterface.parseTransaction({ data: executionCalldata });
  const currentPackedRoute =
    parsedExecutorCall?.name === 'executeFlashArbitrage'
      ? decodePackedRoute(String(parsedExecutorCall.args[3]))
      : null;
  if (
    params.builderTipBps !== undefined &&
    (!Number.isInteger(params.builderTipBps) ||
      params.builderTipBps < 0 ||
      params.builderTipBps > 10_000)
  ) {
    throw new Error('builderTipBps must be an integer between 0 and 10000.');
  }
  const allowedBuilderTipBps =
    parsedExecutorCall?.name === 'executeFlashArbitrage'
      ? getBuilderTipBps(
          params.chainIdNum,
          String(parsedExecutorCall.args[1]),
          effectiveMevMode
        )
      : 0;
  const effectiveBuilderTipBps =
    currentPackedRoute === null
      ? 0
      : Math.min(
          params.builderTipBps ?? currentPackedRoute.builderTipBps,
          allowedBuilderTipBps
        );
  if (
    parsedExecutorCall?.name === 'executeFlashArbitrage' &&
    (additionalGasCostUsd > 0 ||
      effectiveBuilderTipBps !== currentPackedRoute?.builderTipBps ||
      params.builderTipBps !== undefined)
  ) {
    const borrowAmount = BigInt(parsedExecutorCall.args[2]);
    let additionalMinProfit = 0n;
    if (additionalGasCostUsd > 0) {
      if (
        typeof params.profitAssetPriceUsd !== 'number' ||
        !Number.isFinite(params.profitAssetPriceUsd) ||
        params.profitAssetPriceUsd <= 0 ||
        typeof params.assetDecimals !== 'number' ||
        !Number.isInteger(params.assetDecimals) ||
        params.assetDecimals < 0 ||
        params.assetDecimals > 36 ||
        borrowAmount === 0n
      ) {
        throw new Error('Cannot gas-adjust executor minProfit without valid profit-asset price and decimals.');
      }
      const usdScale = 1_000_000n;
      const additionalGasUsdMicros = BigInt(Math.ceil(additionalGasCostUsd * Number(usdScale)));
      const profitAssetPriceUsdMicros = BigInt(
        Math.floor(params.profitAssetPriceUsd * Number(usdScale))
      );
      if (profitAssetPriceUsdMicros <= 0n) {
        throw new Error('Cannot gas-adjust executor minProfit without a valid profit-asset price.');
      }
      const profitAssetScale = 10n ** BigInt(params.assetDecimals);
      additionalMinProfit =
        (additionalGasUsdMicros * profitAssetScale + profitAssetPriceUsdMicros - 1n) /
        profitAssetPriceUsdMicros;
    }
    executionCalldata = updateExecuteFlashArbitrageCalldata(
      executionCalldata,
      additionalMinProfit,
      effectiveBuilderTipBps
    );
    txRequest.data = executionCalldata;
    txPayload.data = executionCalldata;
    try {
      await refreshedProvider.call(txRequest);
    } catch (err) {
      const revertHex = extractRevertHexFromError(err);
      const decoded = revertHex ? decodeEvmRevertData(revertHex) : null;
      return {
        mode: 'onchain',
        txHash: ethers.ZeroHash,
        chainIdNum: params.chainIdNum,
        blockNumber: headBlock || null,
        status: 'failed',
        blockAgeAtExecution,
        detail: decoded
          ? `Aborted before wallet sign — gas-adjusted executor minProfit reverted (${decoded.name}): ${decoded.reason}`
          : err instanceof Error
            ? `Aborted before wallet sign — gas-adjusted executor minProfit reverted: ${err.message.slice(0, 140)}`
            : 'Aborted before wallet sign — gas-adjusted executor minProfit reverted.',
        timestamp: Date.now(),
      };
    }
  }

  const nativeBalanceWei = await refreshedProvider.getBalance(from).catch(() => 0n);
  const requiredGasWei = gasLimit * effectiveMaxFeeWei;
  if (nativeBalanceWei < requiredGasWei) {
    return {
      mode: 'onchain',
      txHash: ethers.ZeroHash,
      chainIdNum: params.chainIdNum,
      blockNumber: headBlock || null,
      status: 'failed',
      blockAgeAtExecution,
      detail: `Aborted before wallet sign — insufficient native gas (${Number(ethers.formatEther(nativeBalanceWei)).toFixed(5)} native < ${Number(ethers.formatEther(requiredGasWei)).toFixed(5)} required for ${gasLimit.toString()} gas).`,
      timestamp: Date.now(),
    };
  }

  if (typeof params.grossSpreadUsd === 'number' && typeof params.borrowUsd === 'number') {
    const nativePrice = params.nativePriceUsd && params.nativePriceUsd > 0 ? params.nativePriceUsd : 2500;
    const estGasCostUsd =
      Number(ethers.formatEther(estGas * effectiveMaxFeeWei)) * nativePrice +
      (params.l1DataFeeUsd ?? 0);
    const gate = evaluateLiveProfitGate({
      grossSpreadUsd: params.grossSpreadUsd,
      dexFeeUsd: params.dexFeeUsd ?? 0,
      flashLoanFeeUsd: params.flashLoanFeeUsd ?? 0,
      mevBribeUsd: params.mevBribeUsd ?? 0,
      estimatedGasCostUsd: estGasCostUsd,
      borrowUsd: params.borrowUsd,
      slippageBps: safeSlippageBps,
    });
    if (!gate.passed) {
      return {
        mode: 'onchain',
        txHash: ethers.ZeroHash,
        chainIdNum: params.chainIdNum,
        blockNumber: headBlock || null,
        status: 'failed',
        blockAgeAtExecution,
        detail: `Aborted before wallet sign — ${gate.reason}`,
        timestamp: Date.now(),
      };
    }
  }

  const explorerBase = getExplorerUrl(params.chainId, params.chainIdNum);
  const flashbotsTarget = resolveFlashbotsRpcTarget(effectiveMevMode, params.chainIdNum);
  const hasCustomPrivateRpc = Boolean(
    params.customPrivateRpcUrl && /^https:\/\//i.test(params.customPrivateRpcUrl.trim())
  );

  // Path A: Try eth_signTransaction + direct server Flashbots relay when no custom RPC override is set
  if (
    !hasCustomPrivateRpc &&
    flashbotsTarget &&
    effectiveMevMode !== 'public_mempool' &&
    (params.chainIdNum === 1 || params.chainIdNum === 11155111)
  ) {
    try {
      const nonce = await refreshedProvider.getTransactionCount(from, 'pending');
      const rawTxObj: Record<string, string> = {
        from,
        to,
        data: executionCalldata,
        value: '0x0',
        gas: ethers.toBeHex(gasLimit),
        nonce: ethers.toBeHex(nonce),
        chainId: ethers.toBeHex(params.chainIdNum),
      };
      if (resolvedMaxFee && resolvedMaxPriorityFee) {
        rawTxObj.type = '0x2';
        rawTxObj.maxFeePerGas = ethers.toBeHex(resolvedMaxFee);
        rawTxObj.maxPriorityFeePerGas = ethers.toBeHex(resolvedMaxPriorityFee);
      }
      const signedTx = await eth.request({
        method: 'eth_signTransaction',
        params: [rawTxObj],
      });
      if (isValidSignedRawTxHex(signedTx)) {
        const relayRes = await submitRawSignedTxToFlashbots({
          signedTxHex: signedTx,
          mode: effectiveMevMode,
          chainIdNum: params.chainIdNum,
        });
        const txExplorerUrl = `${explorerBase}/tx/${relayRes.txHash}`;
        const receipt = await refreshedProvider.waitForTransaction(relayRes.txHash, 1, 75_000).catch(() => null);
        const nativePrice = params.nativePriceUsd && params.nativePriceUsd > 0 ? params.nativePriceUsd : 2500;
        const gasPaidUsd = receipt
          ? Number(
              (
                Number(ethers.formatEther(receipt.gasUsed * (receipt.gasPrice ?? effectiveMaxFeeWei))) *
                nativePrice
              ).toFixed(4)
            )
          : undefined;

        if (receipt && receipt.status !== 1) {
          return {
            mode: 'onchain',
            txHash: relayRes.txHash,
            chainIdNum: params.chainIdNum,
            blockNumber: receipt.blockNumber ?? null,
            status: 'failed',
            explorerUrl: txExplorerUrl,
            flashbotsStatusUrl: relayRes.statusUrl ?? undefined,
            submissionTarget: relayRes.endpointLabel,
            gasPaidUsd,
            blockAgeAtExecution,
            detail: `Private tx reverted in block #${receipt.blockNumber ?? '?'} via ${relayRes.endpointLabel}`,
            timestamp: Date.now(),
          };
        }
        return {
          mode: 'onchain',
          txHash: relayRes.txHash,
          chainIdNum: params.chainIdNum,
          blockNumber: receipt?.blockNumber ?? null,
          status: 'confirmed',
          explorerUrl: txExplorerUrl,
          flashbotsStatusUrl: relayRes.statusUrl ?? undefined,
          submissionTarget: relayRes.endpointLabel,
          gasPaidUsd,
          blockAgeAtExecution,
          detail: receipt
            ? `Confirmed on-chain in block #${receipt.blockNumber} · Gas used: ${receipt.gasUsed.toString()} · Direct ${relayRes.endpointLabel}`
            : `Submitted privately via ${relayRes.endpointLabel} (awaiting builder block inclusion)`,
          timestamp: Date.now(),
        };
      }
    } catch (signErr) {
      const code = (signErr as { code?: number })?.code;
      if (code === 4001) {
        throw signErr;
      }
      // Wallet does not support raw eth_signTransaction (e.g. MetaMask -32601); fall back to Flashbots Protect wallet RPC
    }
  }

  // Path B: Switch wallet RPC to Custom Private RPC / Flashbots Protect / MEV Blocker and send via connected signer
  const mevNote = await ensureMevProtectedRpc(
    params.chainIdNum,
    effectiveMevMode,
    params.customPrivateRpcUrl
  );
  assertLiveMevRoute(
    { protected: mevNote.protected, providerLabel: mevNote.endpointLabel ?? 'Current wallet RPC' },
    params.chainIdNum
  );
  const txResponse = await signer.sendTransaction(txPayload);
  const receipt = await txResponse.wait(1);
  const txExplorerUrl = `${explorerBase}/tx/${txResponse.hash}`;
  const flashbotsStatusUrl =
    !hasCustomPrivateRpc &&
    isFlashbotsMode(effectiveMevMode) &&
    (params.chainIdNum === 1 || params.chainIdNum === 11155111)
      ? getFlashbotsProtectTxUrl(txResponse.hash, params.chainIdNum)
      : undefined;

  const nativePrice = params.nativePriceUsd && params.nativePriceUsd > 0 ? params.nativePriceUsd : 2500;
  const gasPaidUsd = receipt
    ? Number(
        (
          Number(ethers.formatEther(receipt.gasUsed * (receipt.gasPrice ?? effectiveMaxFeeWei))) *
          nativePrice
        ).toFixed(4)
      )
    : undefined;

  if (!receipt || receipt.status !== 1) {
    return {
      mode: 'onchain',
      txHash: txResponse.hash,
      chainIdNum: params.chainIdNum,
      blockNumber: receipt?.blockNumber ?? null,
      status: 'failed',
      explorerUrl: txExplorerUrl,
      flashbotsStatusUrl,
      submissionTarget: mevNote.endpointLabel ?? flashbotsTarget?.label,
      gasPaidUsd,
      blockAgeAtExecution,
      detail: `On-chain transaction reverted in block #${receipt?.blockNumber ?? '?'} (${mevNote.note})`,
      timestamp: Date.now(),
    };
  }

  return {
    mode: 'onchain',
    txHash: receipt.hash,
    chainIdNum: params.chainIdNum,
    blockNumber: receipt.blockNumber ?? null,
    status: 'confirmed',
    explorerUrl: txExplorerUrl,
    flashbotsStatusUrl,
    submissionTarget: mevNote.endpointLabel ?? flashbotsTarget?.label,
    gasPaidUsd,
    blockAgeAtExecution,
    detail: `Confirmed on-chain in block #${receipt.blockNumber} · Gas used: ${receipt.gasUsed.toString()} · ${mevNote.note}`,
    timestamp: Date.now(),
  };
}

export async function sweepExecutorProfit(params: {
  chainId: ChainKey;
  chainIdNum: number;
  executorAddress: string;
  recipientAddress: string;
  kind: 'token' | 'native';
  tokenAddress?: string;
  assetSymbol: string;
  dryRunOnly: boolean;
}): Promise<ExecutionReceipt> {
  const policy = await fetchExecutionPolicy();

  if (!params.dryRunOnly && !policy.liveExecutionEnabled) {
    throw new Error(policy.reason);
  }

  if (!ethers.isAddress(params.executorAddress) || isZeroOrBurnAddress(params.executorAddress)) {
    throw new Error('Valid deployed FlashArbitrageExecutor address is required to sweep profits.');
  }
  if (!ethers.isAddress(params.recipientAddress) || isZeroOrBurnAddress(params.recipientAddress)) {
    throw new Error('Valid non-zero recipient wallet address is required.');
  }

  const executorAddr = ethers.getAddress(params.executorAddress);
  const recipientAddr = ethers.getAddress(params.recipientAddress);
  const calldataHex =
    params.kind === 'native'
      ? encodeSweepETH(recipientAddr)
      : encodeSweepToken(params.tokenAddress ?? '', recipientAddr);

  const eth = getActiveEthereumProvider();

  if (params.dryRunOnly) {
    if (!eth) {
      const syntheticHash = ethers.keccak256(
        ethers.toUtf8Bytes(`sweep:${executorAddr}:${recipientAddr}:${params.assetSymbol}:${Date.now()}`)
      );
      return {
        mode: 'paper_dry_run',
        txHash: syntheticHash,
        chainIdNum: params.chainIdNum,
        blockNumber: null,
        status: 'simulated',
        detail: `Dry-run verified ${params.kind === 'native' ? 'sweepETH' : 'sweepToken'} calldata for ${params.assetSymbol} -> ${recipientAddr.slice(0, 8)}...${recipientAddr.slice(-4)} (connect wallet to run live RPC eth_call).`,
        timestamp: Date.now(),
      };
    }

    const provider = new ethers.BrowserProvider(eth);
    const currentNet = await provider.getNetwork();
    if (Number(currentNet.chainId) !== params.chainIdNum) {
      await switchWalletChain(params.chainIdNum);
    }
    const refreshedProvider = new ethers.BrowserProvider(eth);
    const code = await refreshedProvider.getCode(executorAddr).catch(() => '0x');
    if (!code || code === '0x') {
      const syntheticHash = ethers.keccak256(
        ethers.toUtf8Bytes(`sweep:${executorAddr}:${recipientAddr}:${Date.now()}`)
      );
      return {
        mode: 'paper_dry_run',
        txHash: syntheticHash,
        chainIdNum: params.chainIdNum,
        blockNumber: null,
        status: 'simulated',
        detail: `Dry-run verified calldata for ${params.assetSymbol} -> ${recipientAddr.slice(0, 8)}... (simulated executor; no on-chain bytecode at ${executorAddr.slice(0, 10)}...).`,
        timestamp: Date.now(),
      };
    }

    const signer = await refreshedProvider.getSigner();
    const from = await signer.getAddress();
    try {
      await refreshedProvider.call({ from, to: executorAddr, data: calldataHex, value: 0n });
      const block = await refreshedProvider.getBlockNumber();
      return {
        mode: 'paper_dry_run',
        txHash: ethers.ZeroHash,
        chainIdNum: params.chainIdNum,
        blockNumber: block,
        status: 'simulated',
        detail: `Dry-run eth_call succeeded at block #${block}: ${params.assetSymbol} ready to sweep to ${recipientAddr.slice(0, 8)}...${recipientAddr.slice(-4)}.`,
        timestamp: Date.now(),
      };
    } catch (err) {
      const revertHex = extractRevertHexFromError(err);
      const decoded = revertHex ? decodeEvmRevertData(revertHex) : null;
      return {
        mode: 'paper_dry_run',
        txHash: ethers.ZeroHash,
        chainIdNum: params.chainIdNum,
        blockNumber: null,
        status: 'failed',
        detail: decoded
          ? `Dry-run reverted (${decoded.name}): ${decoded.reason}`
          : err instanceof Error
            ? `Dry-run reverted: ${err.message.slice(0, 140)}`
            : 'Dry-run reverted against executor contract.',
        timestamp: Date.now(),
      };
    }
  }

  // ---- Live Sweep Transaction ----
  if (!eth) {
    throw new Error('Connect MetaMask, Rabby, or WalletConnect (non-watch) to sweep profits on-chain.');
  }

  const provider = new ethers.BrowserProvider(eth);
  const currentNet = await provider.getNetwork();
  if (Number(currentNet.chainId) !== params.chainIdNum) {
    await switchWalletChain(params.chainIdNum);
  }

  const refreshedProvider = new ethers.BrowserProvider(eth);
  const signer = await refreshedProvider.getSigner();
  const from = await signer.getAddress();
  const txRequest = {
    from,
    to: executorAddr,
    data: calldataHex,
    value: 0n,
  };

  try {
    await refreshedProvider.call(txRequest);
  } catch (err) {
    const revertHex = extractRevertHexFromError(err);
    const decoded = revertHex ? decodeEvmRevertData(revertHex) : null;
    return {
      mode: 'onchain',
      txHash: ethers.ZeroHash,
      chainIdNum: params.chainIdNum,
      blockNumber: null,
      status: 'failed',
      detail: decoded
        ? `Aborted before wallet sign (${decoded.name}): ${decoded.reason}`
        : err instanceof Error
          ? `Aborted before wallet sign: ${err.message.slice(0, 140)}`
          : 'Pre-flight sweep eth_call reverted.',
      timestamp: Date.now(),
    };
  }

  const estGas = await refreshedProvider.estimateGas(txRequest).catch(() => 95_000n);
  const gasLimit = (estGas * 125n) / 100n;
  const feeData = await refreshedProvider.getFeeData().catch(() => null);

  const txPayload: ethers.TransactionRequest = {
    to: executorAddr,
    data: calldataHex,
    value: 0n,
    gasLimit,
  };
  if (feeData?.maxFeePerGas && feeData?.maxPriorityFeePerGas) {
    txPayload.maxFeePerGas = feeData.maxFeePerGas;
    txPayload.maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;
  }

  const txResponse = await signer.sendTransaction(txPayload);
  const receipt = await txResponse.wait(1);
  const explorerBase = getExplorerUrl(params.chainId, params.chainIdNum);
  const txExplorerUrl = `${explorerBase}/tx/${txResponse.hash}`;

  if (!receipt || receipt.status !== 1) {
    return {
      mode: 'onchain',
      txHash: txResponse.hash,
      chainIdNum: params.chainIdNum,
      blockNumber: receipt?.blockNumber ?? null,
      status: 'failed',
      explorerUrl: txExplorerUrl,
      detail: `Sweep transaction reverted in block #${receipt?.blockNumber ?? '?'}`,
      timestamp: Date.now(),
    };
  }

  return {
    mode: 'onchain',
    txHash: receipt.hash,
    chainIdNum: params.chainIdNum,
    blockNumber: receipt.blockNumber ?? null,
    status: 'confirmed',
    explorerUrl: txExplorerUrl,
    detail: `Swept ${params.assetSymbol} to ${recipientAddr.slice(0, 8)}...${recipientAddr.slice(-4)} in block #${receipt.blockNumber}.`,
    timestamp: Date.now(),
  };
}



