// Event-driven requote: when a tracked pool swaps, re-read the affected routes on-chain and
// recompute their economics. Read-only: it never sends transactions.
import type { ArbitrageOpportunity } from '../types/arbitrage.ts';
import type { OpportunityEconomicsParams, OpportunityEconomicsResult } from './economics.ts';
import type { DecodedSwap } from './swapLogs.ts';

export type SwapEvent = DecodedSwap & { chainId: string };
export type LegSide = 'buy' | 'sell';

export interface RequoteDeps {
  getOpportunities: () => ArbitrageOpportunity[];
  getChainHead: (chainId: string) => number | null;
  readLegPrice: (chainId: string, opp: ArbitrageOpportunity, side: LegSide) => Promise<number | null>;
  evaluate: (params: OpportunityEconomicsParams) => OpportunityEconomicsResult;
  onVerified: (updated: ArbitrageOpportunity, previous: ArbitrageOpportunity) => void;
  onError?: (error: unknown) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxStaleBlocks?: number;
  minIntervalMs?: number;
  maxPriceMoveBps?: number;
}

export interface RequoteStats {
  received: number;
  staleDropped: number;
  irrelevant: number;
  coalesced: number;
  requoted: number;
  unverifiable: number;
  errors: number;
}

interface PendingSwap {
  chainId: string;
  pool: string;
  block: number;
}

const touches = (o: ArbitrageOpportunity, pool: string): boolean =>
  o.buyPairAddress?.toLowerCase() === pool || o.sellPairAddress?.toLowerCase() === pool;

export class ReserveRequoteStrategy {
  private readonly pending = new Map<string, PendingSwap>();
  private readonly queues = new Map<string, string[]>();
  private readonly drains = new Map<string, Promise<void>>();
  private readonly stats: RequoteStats = {
    received: 0, staleDropped: 0, irrelevant: 0, coalesced: 0, requoted: 0, unverifiable: 0, errors: 0,
  };
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxStaleBlocks: number;
  private readonly minIntervalMs: number;
  private readonly maxPriceMoveBps: number;

  constructor(private readonly deps: RequoteDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.maxStaleBlocks = deps.maxStaleBlocks ?? 3;
    this.minIntervalMs = deps.minIntervalMs ?? 200;
    this.maxPriceMoveBps = deps.maxPriceMoveBps ?? 500;
  }

  getStats(): RequoteStats {
    return { ...this.stats };
  }

  async flush(): Promise<void> {
    while (this.drains.size > 0) await Promise.all([...this.drains.values()]);
  }

  /** Synchronous and cheap: filters, coalesces and queues. Safe to call from the collector callback. */
  handleSwap(swap: SwapEvent): void {
    this.stats.received += 1;
    const head = this.deps.getChainHead(swap.chainId) ?? swap.blockNumber;
    if (head - swap.blockNumber > this.maxStaleBlocks) {
      this.stats.staleDropped += 1;
      return;
    }
    const pool = swap.pool.toLowerCase();
    const key = `${swap.chainId}:${pool}`;
    const existing = this.pending.get(key);
    if (existing) {
      existing.block = Math.max(existing.block, swap.blockNumber);
      this.stats.coalesced += 1;
      return;
    }
    if (!this.deps.getOpportunities().some((o) => o.chainId === swap.chainId && touches(o, pool))) {
      this.stats.irrelevant += 1;
      return;
    }
    this.pending.set(key, { chainId: swap.chainId, pool, block: swap.blockNumber });
    const queue = this.queues.get(swap.chainId) ?? [];
    queue.push(key);
    this.queues.set(swap.chainId, queue);
    if (!this.drains.has(swap.chainId)) {
      this.drains.set(swap.chainId, this.drain(swap.chainId));
    }
  }

  private report(error: unknown): void {
    this.stats.errors += 1;
    try {
      this.deps.onError?.(error);
    } catch {
      // a failing error handler must never break the strategy
    }
  }

  /** One drain per chain: at most one pool is requoted per minIntervalMs. */
  private async drain(chainId: string): Promise<void> {
    await Promise.resolve();
    const queue = this.queues.get(chainId) ?? [];
    try {
      while (queue.length > 0) {
        const key = queue.shift() as string;
        const item = this.pending.get(key);
        this.pending.delete(key);
        if (!item) continue;
        const started = this.now();
        try {
          await this.requote(item.chainId, item.pool, item.block);
        } catch (error) {
          this.report(error);
        }
        const wait = this.minIntervalMs - (this.now() - started);
        if (wait > 0 && queue.length > 0) await this.sleep(wait);
      }
    } finally {
      this.drains.delete(chainId);
    }
  }

  private async requote(chainId: string, pool: string, swapBlock: number): Promise<void> {
    for (const opp of this.deps.getOpportunities()) {
      if (opp.chainId !== chainId || !touches(opp, pool)) continue;
      try {
        const readBlock = this.deps.getChainHead(chainId) ?? swapBlock;
        const [buy, sell] = await Promise.all([
          this.deps.readLegPrice(chainId, opp, 'buy'),
          this.deps.readLegPrice(chainId, opp, 'sell'),
        ]);
        if (
          buy === null ||
          sell === null ||
          !this.plausible(buy, opp.buyPriceUsd) ||
          !this.plausible(sell, opp.sellPriceUsd)
        ) {
          this.stats.unverifiable += 1;
          continue;
        }
        this.deps.onVerified(this.build(opp, buy, sell, swapBlock, readBlock), opp);
        this.stats.requoted += 1;
      } catch (error) {
        this.report(error);
      }
    }
  }

  /** Rejects non-positive prices and moves of more than maxPriceMoveBps from the stored price. */
  private plausible(price: number, reference: number): boolean {
    if (!Number.isFinite(price) || price <= 0) return false;
    if (!(reference > 0)) return true;
    return (Math.abs(price - reference) / reference) * 10_000 <= this.maxPriceMoveBps;
  }

  private build(opp: ArbitrageOpportunity, buy: number, sell: number, swapBlock: number, readBlock: number): ArbitrageOpportunity {
    const econ = this.deps.evaluate({
      buyPriceUsd: buy,
      sellPriceUsd: sell,
      buyDex: opp.buyDex,
      sellDex: opp.sellDex,
      buyLiquidityUsd: opp.buyLiquidityUsd,
      sellLiquidityUsd: opp.sellLiquidityUsd,
      estGasUsd: opp.estGasUsd,
      flashProvider: opp.flashLoanProvider,
      dataSource: opp.dataSource as OpportunityEconomicsParams['dataSource'],
      baseAddress: opp.baseAddress,
      quoteAddress: opp.quoteAddress,
    });
    const head = this.deps.getChainHead(opp.chainId) ?? readBlock;
    return {
      ...opp,
      buyPriceUsd: buy,
      sellPriceUsd: sell,
      grossSpreadBps: econ.grossSpreadBps,
      optimalBorrowUsd: econ.optimalBorrowUsd,
      flashLoanFeeBps: econ.flashLoanFeeBps,
      flashLoanFeeUsd: econ.flashLoanFeeUsd,
      dexFeesUsd: econ.dexFeesUsd,
      slippageImpactUsd: econ.slippageImpactUsd,
      netProfitUsd: econ.netProfitUsd,
      netRoiBps: econ.netRoiBps,
      // Never promote past gates the scanner applied (router, lender, token checks) that this path does not re-run.
      status: opp.status === 'observed' ? opp.status : econ.status,
      validationStage: opp.status === 'observed' ? opp.validationStage : econ.validationStage,
      safetyNotes: [...econ.safetyNotes, `Re-quoted on-chain at block ${readBlock} after a pool swap at block ${swapBlock}.`],
      blockNumber: head,
      blockAge: Math.max(0, head - readBlock),
      wsConnected: true,
      verifiedBy: 'event_requote',
      verifiedAtBlock: readBlock,
      detectedAt: this.now(),
    };
  }
}
