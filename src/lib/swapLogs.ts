// Pure helpers for the block-swap collector: topic hashes, log decoding, backoff, poll ranges.
import { ethers } from 'ethers';

const v2Iface = new ethers.Interface([
  'event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)',
]);
const v3Iface = new ethers.Interface([
  'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)',
]);

function topicOf(iface: ethers.Interface): string {
  const fragment = iface.getEvent('Swap');
  if (!fragment) throw new Error('Swap event missing');
  return fragment.topicHash;
}

export const SWAP_V2_TOPIC = topicOf(v2Iface);
export const SWAP_V3_TOPIC = topicOf(v3Iface);
export const SWAP_TOPICS = [SWAP_V2_TOPIC, SWAP_V3_TOPIC];

export type SwapKind = 'v2' | 'v3';
export interface RawLog {
  address: string;
  topics: readonly string[];
  data: string;
  blockNumber: number | string;
  transactionHash?: string;
  logIndex?: number | string;
}
export interface DecodedSwap {
  kind: SwapKind;
  pool: string;
  blockNumber: number;
  key: string;
}

export function swapKind(log: RawLog): SwapKind | null {
  const topic = log.topics[0]?.toLowerCase();
  if (topic === SWAP_V2_TOPIC) return 'v2';
  if (topic === SWAP_V3_TOPIC) return 'v3';
  return null;
}

/** Returns null (never throws) for unrelated or malformed logs. */
export function decodeSwapLog(log: RawLog): DecodedSwap | null {
  const kind = swapKind(log);
  if (!kind) return null;
  try {
    const parsed = (kind === 'v2' ? v2Iface : v3Iface).parseLog({
      topics: [...log.topics],
      data: log.data,
    });
    if (!parsed) return null;
    const blockNumber = Number(BigInt(log.blockNumber));
    const index = log.logIndex === undefined ? 0 : Number(BigInt(log.logIndex));
    return {
      kind,
      pool: log.address.toLowerCase(),
      blockNumber,
      key: `${log.transactionHash ?? 'none'}:${index}`,
    };
  } catch {
    return null;
  }
}

export function backoffDelayMs(attempt: number, baseMs = 1000, maxMs = 30_000): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
}

/** Next block span to poll. Catches up in capped chunks so a long gap never becomes one huge getLogs. */
export function nextPollRange(
  lastScanned: number | null,
  latest: number,
  maxSpan = 10
): { from: number; to: number } | null {
  if (!(latest > 0)) return null;
  if (lastScanned === null) return { from: latest, to: latest };
  if (latest <= lastScanned) return null;
  const from = lastScanned + 1;
  return { from, to: Math.min(latest, from + maxSpan - 1) };
}
