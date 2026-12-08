import type { MevProtectionMode } from '../types/arbitrage.ts';

export interface FlashbotsRpcTarget {
  id: 'flashbots_fast' | 'flashbots' | 'flashbots_sepolia' | 'mev_blocker';
  mode: Exclude<MevProtectionMode, 'public_mempool'>;
  label: string;
  walletChainName: string;
  rpcUrl: string;
  chainIdNum: number;
  explorerBaseUrl: string;
  protectStatusBaseUrl: string | null;
}

export const FLASHBOTS_MAINNET_FAST: FlashbotsRpcTarget = {
  id: 'flashbots_fast',
  mode: 'flashbots_fast',
  label: 'Flashbots Protect Fast',
  walletChainName: 'Flashbots Protect Fast (Mainnet)',
  rpcUrl: 'https://rpc.flashbots.net/fast',
  chainIdNum: 1,
  explorerBaseUrl: 'https://etherscan.io',
  protectStatusBaseUrl: 'https://protect.flashbots.net/tx',
};

export const FLASHBOTS_MAINNET_STANDARD: FlashbotsRpcTarget = {
  id: 'flashbots',
  mode: 'flashbots',
  label: 'Flashbots Protect Standard',
  walletChainName: 'Flashbots Protect (Mainnet)',
  rpcUrl: 'https://rpc.flashbots.net',
  chainIdNum: 1,
  explorerBaseUrl: 'https://etherscan.io',
  protectStatusBaseUrl: 'https://protect.flashbots.net/tx',
};

export const MEV_BLOCKER_MAINNET: FlashbotsRpcTarget = {
  id: 'mev_blocker',
  mode: 'mev_blocker',
  label: 'MEV Blocker No-Reverts',
  walletChainName: 'MEV Blocker No-Reverts (Mainnet)',
  rpcUrl: 'https://rpc.mevblocker.io/noreverts',
  chainIdNum: 1,
  explorerBaseUrl: 'https://etherscan.io',
  protectStatusBaseUrl: null,
};

export const FLASHBOTS_SEPOLIA: FlashbotsRpcTarget = {
  id: 'flashbots_sepolia',
  mode: 'flashbots',
  label: 'Flashbots Protect Sepolia',
  walletChainName: 'Flashbots Protect (Sepolia)',
  rpcUrl: 'https://rpc-sepolia.flashbots.net',
  chainIdNum: 11155111,
  explorerBaseUrl: 'https://sepolia.etherscan.io',
  protectStatusBaseUrl: 'https://protect-sepolia.flashbots.net/tx',
};

export function resolveFlashbotsRpcTarget(
  mode: MevProtectionMode | string | undefined,
  chainIdNum: number
): FlashbotsRpcTarget | null {
  if (mode === 'public_mempool') {
    return null;
  }

  if (chainIdNum === 11155111) {
    if (mode === 'flashbots_fast' || mode === 'flashbots' || mode === undefined) {
      return FLASHBOTS_SEPOLIA;
    }
    return null;
  }

  if (chainIdNum !== 1) {
    return null;
  }

  if (mode === 'mev_blocker') {
    return MEV_BLOCKER_MAINNET;
  }
  if (mode === 'flashbots') {
    return FLASHBOTS_MAINNET_STANDARD;
  }
  return FLASHBOTS_MAINNET_FAST;
}

export function isFlashbotsMode(mode: MevProtectionMode | string | undefined): boolean {
  return mode === 'flashbots_fast' || mode === 'flashbots';
}

export function getFlashbotsProtectTxUrl(txHash: string, chainIdNum: number): string {
  const cleanHash = txHash.trim();
  const base =
    chainIdNum === 11155111
      ? 'https://protect-sepolia.flashbots.net/tx'
      : 'https://protect.flashbots.net/tx';
  return `${base}/${cleanHash}`;
}

export function isValidSignedRawTxHex(rawHex: unknown): rawHex is string {
  if (typeof rawHex !== 'string') return false;
  const trimmed = rawHex.trim();
  return /^0x[0-9a-fA-F]{64,}$/.test(trimmed) && trimmed.length % 2 === 0;
}

export function isValidTxHash(hash: unknown): hash is string {
  if (typeof hash !== 'string') return false;
  return /^0x[0-9a-fA-F]{64}$/.test(hash.trim());
}

export function formatMevProtectionLabel(mode: MevProtectionMode | string | undefined): string {
  switch (mode) {
    case 'flashbots_fast':
      return 'Flashbots Protect Fast';
    case 'flashbots':
      return 'Flashbots Protect Standard';
    case 'mev_blocker':
      return 'MEV Blocker No-Reverts';
    case 'public_mempool':
      return 'Public Mempool (Unprotected)';
    default:
      return 'Flashbots Protect Fast';
  }
}
