import {
  MEV_BLOCKER_MAINNET,
  isValidSignedRawTxHex,
  isValidTxHash,
  resolveFlashbotsRpcTarget,
} from '../lib/flashbots.ts';
import type { ChainKey, MevProtectionMode } from '../types/arbitrage.ts';

type MevProtectionSetting = MevProtectionMode | boolean;
type MevRouteStatus = 'private_relay' | 'sequencer_direct' | 'public_mempool';

export interface MevRoute {
  protected: boolean;
  status: MevRouteStatus;
  endpointUrl: string;
  providerLabel: string;
  revertProtection: boolean;
  warning?: string;
}

export interface SendMevProtectedTransactionParams {
  chainId: number | ChainKey;
  signedTx: string;
  customPrivateRpcUrls: Partial<Record<ChainKey, string>>;
  mevProtectionDefault: MevProtectionSetting;
}

const CHAIN_IDS: Record<ChainKey, number> = {
  ethereum: 1,
  ethereum_sepolia: 11155111,
  arbitrum: 42161,
  optimism: 10,
  base: 8453,
  base_sepolia: 84532,
  polygon: 137,
  bsc: 56,
  avalanche: 43114,
  celo: 42220,
  linea: 59144,
  zksync: 324,
  sonic: 146,
  unichain: 130,
  world: 480,
  xlayer: 196,
  ink: 57073,
};

const CHAIN_KEYS = Object.fromEntries(
  Object.entries(CHAIN_IDS).map(([key, id]) => [id, key as ChainKey])
) as Partial<Record<number, ChainKey>>;

const LOCAL_OR_TEST_CHAIN_IDS = new Set([5, 1337, 31337, 84532, 11155111]);

const DIRECT_RPC_URLS: Partial<Record<number, string>> = {
  1: 'https://ethereum-rpc.publicnode.com',
  10: 'https://mainnet.optimism.io',
  56: 'https://bsc-dataseed.binance.org',
  137: 'https://polygon-rpc.com',
  8453: 'https://mainnet.base.org',
  84532: 'https://sepolia.base.org',
  42161: 'https://arb1.arbitrum.io/rpc',
  43114: 'https://api.avax.network/ext/bc/C/rpc',
  11155111: 'https://rpc.sepolia.org',
};

function normalizeChainId(chainId: number | ChainKey): number {
  if (typeof chainId === 'number' && Number.isSafeInteger(chainId) && chainId > 0) {
    return chainId;
  }
  if (typeof chainId === 'string' && chainId in CHAIN_IDS) {
    return CHAIN_IDS[chainId as ChainKey];
  }
  throw new RangeError(`Unsupported chain identifier: ${String(chainId)}`);
}

function normalizeProtectionSetting(setting: MevProtectionSetting): MevProtectionMode {
  if (typeof setting === 'boolean') return setting ? 'flashbots_fast' : 'public_mempool';
  return setting;
}

export function getMevProtectionModeForChain(
  chainId: number | ChainKey,
  preferredMode: MevProtectionMode
): MevProtectionMode {
  const chainIdNum = normalizeChainId(chainId);
  if (chainIdNum === 1) return preferredMode;
  if (chainIdNum === 11155111) {
    return preferredMode === 'mev_blocker' ? 'flashbots_fast' : preferredMode;
  }
  return 'public_mempool';
}

function resolveConfiguredRpc(
  chainId: number,
  customPrivateRpcUrls: Partial<Record<ChainKey, string>>
): { endpointUrl?: string; warning?: string } {
  const chainKey = CHAIN_KEYS[chainId];
  const configuredUrl = chainKey ? customPrivateRpcUrls[chainKey]?.trim() : undefined;
  if (!configuredUrl) return {};
  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    return { warning: `The configured private RPC URL for chain ${chainId} is invalid.` };
  }
  if (url.protocol !== 'https:') {
    return { warning: `The configured private RPC URL for chain ${chainId} must use HTTPS.` };
  }
  return { endpointUrl: url.toString() };
}

export function assertLiveMevRoute(
  route: Pick<MevRoute, 'protected' | 'providerLabel'> & Partial<Pick<MevRoute, 'status'>>,
  chainId: number | ChainKey,
  requestedMode?: MevProtectionMode
): void {
  if (requestedMode && requestedMode !== 'public_mempool' && route.status === 'public_mempool') {
    throw new Error(
      `No private relay is available for chain ${String(chainId)} in ${requestedMode} mode.`
    );
  }
  if (route.protected) return;
  const chainIdNum = normalizeChainId(chainId);
  const allowPublicMempool =
    typeof process !== 'undefined' &&
    process.env.ALLOW_PUBLIC_MEMPOOL === 'true' &&
    LOCAL_OR_TEST_CHAIN_IDS.has(chainIdNum);
  if (!allowPublicMempool) {
    throw new Error(
      `Live execution requires a private relay or sequencer route; ${route.providerLabel} is unprotected. Set ALLOW_PUBLIC_MEMPOOL=true only for local/testnet testing.`
    );
  }
}

export function resolveMevRoute(
  chainId: number | ChainKey,
  customPrivateRpcUrls: Partial<Record<ChainKey, string>>,
  mevProtectionDefault: MevProtectionSetting
): MevRoute {
  const chainIdNum = normalizeChainId(chainId);
  const configuredRpc = resolveConfiguredRpc(chainIdNum, customPrivateRpcUrls);

  if (chainIdNum === 10 || chainIdNum === 8453 || chainIdNum === 84532 || chainIdNum === 42161) {
    return {
      protected: true,
      status: 'sequencer_direct',
      endpointUrl: configuredRpc.endpointUrl ?? DIRECT_RPC_URLS[chainIdNum] ?? '',
      providerLabel: 'Sequencer Direct',
      revertProtection: false,
      ...(configuredRpc.warning
        ? { warning: configuredRpc.warning }
        : configuredRpc.endpointUrl
          ? { warning: 'Sequencer ordering is direct; the configured RPC privacy is not independently verified.' }
          : {}),
    };
  }

  if (configuredRpc.endpointUrl) {
    return {
      protected: true,
      status: 'private_relay',
      endpointUrl: configuredRpc.endpointUrl,
      providerLabel: 'Custom Private RPC',
      revertProtection: false,
      warning: 'The configured RPC is treated as private; its privacy and revert handling are not independently verified.',
    };
  }

  const mode = getMevProtectionModeForChain(
    chainIdNum,
    normalizeProtectionSetting(mevProtectionDefault)
  );
  if (chainIdNum === 1 || chainIdNum === 11155111) {
    if (mode === 'mev_blocker' && chainIdNum === 1) {
      return {
        protected: true,
        status: 'private_relay',
        endpointUrl: MEV_BLOCKER_MAINNET.rpcUrl,
        providerLabel: 'MEV Blocker',
        revertProtection: true,
        ...(configuredRpc.warning ? { warning: configuredRpc.warning } : {}),
      };
    }
    if (mode === 'flashbots' || mode === 'flashbots_fast') {
      const target = resolveFlashbotsRpcTarget(mode, chainIdNum);
      if (!target) {
        return {
          protected: false,
          status: 'public_mempool',
          endpointUrl: DIRECT_RPC_URLS[chainIdNum] ?? '',
          providerLabel: 'Public RPC (Unprotected)',
          revertProtection: false,
          warning: `No private relay is available for chain ${chainIdNum}.`,
        };
      }
      return {
        protected: true,
        status: 'private_relay',
        endpointUrl: target.rpcUrl,
        providerLabel: target.label,
        revertProtection: true,
        ...(configuredRpc.warning ? { warning: configuredRpc.warning } : {}),
      };
    }
  }

  const endpointUrl = DIRECT_RPC_URLS[chainIdNum] ?? '';
  return {
    protected: false,
    status: 'public_mempool',
    endpointUrl,
    providerLabel: 'Public RPC (Unprotected)',
    revertProtection: false,
    warning: configuredRpc.warning ?? (endpointUrl
      ? 'Transactions submitted through this RPC may be visible in the public mempool.'
      : `No RPC endpoint is configured for chain ${chainIdNum}.`),
  };
}

export async function sendMevProtectedTransaction({
  chainId,
  signedTx,
  customPrivateRpcUrls,
  mevProtectionDefault,
}: SendMevProtectedTransactionParams): Promise<{
  txHash: string;
  endpointUrl: string;
  providerLabel: string;
  protected: boolean;
  revertProtection: boolean;
}> {
  if (!isValidSignedRawTxHex(signedTx)) {
    throw new Error('Invalid signed transaction hex payload.');
  }

  const route = resolveMevRoute(chainId, customPrivateRpcUrls, mevProtectionDefault);
  assertLiveMevRoute(route, chainId);
  if (!route.endpointUrl) {
    throw new Error(`No transaction RPC endpoint is configured for chain ${String(chainId)}.`);
  }

  const response = await fetch(route.endpointUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_sendRawTransaction',
      params: [signedTx.trim()],
    }),
  });
  let payload: { result?: unknown; error?: { message?: string } };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new Error(`The ${route.providerLabel} RPC returned a non-JSON response (HTTP ${response.status}).`);
  }
  if (!response.ok || payload.error) {
    throw new Error(payload.error?.message ?? `${route.providerLabel} RPC returned HTTP ${response.status}.`);
  }
  if (!isValidTxHash(payload.result)) {
    throw new Error(`${route.providerLabel} RPC did not return a valid transaction hash.`);
  }

  return {
    txHash: payload.result,
    endpointUrl: route.endpointUrl,
    providerLabel: route.providerLabel,
    protected: route.protected,
    revertProtection: route.revertProtection,
  };
}
