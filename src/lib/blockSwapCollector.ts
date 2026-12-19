// Read-only swap collector. Polls eth_getLogs for tracked pools; never sends transactions.
import { SWAP_TOPICS, backoffDelayMs, decodeSwapLog, nextPollRange } from './swapLogs.ts';
import type { DecodedSwap, RawLog } from './swapLogs.ts';

export type CollectorRpc = (method: string, params: unknown[]) => Promise<unknown>;

export interface CollectorOptions {
  chainId: string;
  rpc: CollectorRpc;
  getTrackedPools: () => string[];
  onSwap: (swap: DecodedSwap & { chainId: string }) => void;
  onError?: (error: unknown) => void;
  pollIntervalMs?: number;
  maxSpan?: number;
  maxPools?: number;
}

export interface CollectorStatus {
  chainId: string;
  running: boolean;
  lastScannedBlock: number | null;
  latestBlock: number | null;
  swapsSeen: number;
  consecutiveFailures: number;
  lastError: string | null;
}

const MAX_SEEN_KEYS = 5000;

export class BlockSwapCollector {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private lastScanned: number | null = null;
  private latestHead: number | null = null;
  private failures = 0;
  private swapsSeen = 0;
  private lastError: string | null = null;
  private readonly seen = new Set<string>();
  private readonly pollIntervalMs: number;
  private readonly maxSpan: number;
  private readonly maxPools: number;

  constructor(private readonly opts: CollectorOptions) {
    this.pollIntervalMs = opts.pollIntervalMs ?? 2000;
    this.maxSpan = opts.maxSpan ?? 10;
    this.maxPools = opts.maxPools ?? 50;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  getStatus(): CollectorStatus {
    return {
      chainId: this.opts.chainId,
      running: this.running,
      lastScannedBlock: this.lastScanned,
      latestBlock: this.latestHead,
      swapsSeen: this.swapsSeen,
      consecutiveFailures: this.failures,
      lastError: this.lastError,
    };
  }

  private schedule(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => void this.tick(), delayMs);
  }

  private reportError(error: unknown): void {
    try {
      this.opts.onError?.(error);
    } catch {
      // a failing error handler must never stop collection
    }
  }

  private async tick(): Promise<void> {
    try {
      await this.pollOnce();
      this.failures = 0;
      this.schedule(this.pollIntervalMs);
    } catch (error) {
      this.failures += 1;
      this.lastError = error instanceof Error ? error.message : String(error);
      this.reportError(error);
      this.schedule(backoffDelayMs(this.failures - 1));
    }
  }

  /** One poll step for the next block span. Exposed so tests can drive it directly. */
  async pollOnce(): Promise<void> {
    const pools = this.opts.getTrackedPools().slice(0, this.maxPools);
    if (pools.length === 0) return;
    const latest = Number(BigInt((await this.opts.rpc('eth_blockNumber', [])) as string));
    this.latestHead = latest;
    const range = nextPollRange(this.lastScanned, latest, this.maxSpan);
    if (!range) return;
    const logs = await this.opts.rpc('eth_getLogs', [
      {
        fromBlock: '0x' + range.from.toString(16),
        toBlock: '0x' + range.to.toString(16),
        address: pools,
        topics: [SWAP_TOPICS],
      },
    ]);
    for (const raw of Array.isArray(logs) ? (logs as RawLog[]) : []) {
      const swap = decodeSwapLog(raw);
      if (!swap || this.seen.has(swap.key)) continue;
      this.seen.add(swap.key);
      if (this.seen.size > MAX_SEEN_KEYS) {
        const oldest = this.seen.values().next().value;
        if (oldest !== undefined) this.seen.delete(oldest);
      }
      this.swapsSeen += 1;
      try {
        this.opts.onSwap({ ...swap, chainId: this.opts.chainId });
      } catch (error) {
        this.reportError(error);
      }
    }
    this.lastScanned = range.to;
  }
}
