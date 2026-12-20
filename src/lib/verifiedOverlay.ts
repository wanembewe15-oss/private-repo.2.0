// Holds recently event-verified routes so they survive the scanner's periodic rebuild of its list.
import type { ArbitrageOpportunity } from '../types/arbitrage.ts';

type RouteFields = Pick<ArbitrageOpportunity, 'chainId' | 'buyPairAddress' | 'sellPairAddress'>;

export function routeKey(o: RouteFields): string {
  return `${o.chainId}:${o.buyPairAddress.toLowerCase()}:${o.sellPairAddress.toLowerCase()}`;
}

export interface OverlayOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface Entry {
  opp: ArbitrageOpportunity;
  at: number;
}

export class VerifiedOverlay {
  private readonly entries = new Map<string, Entry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: OverlayOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 15_000;
    this.maxEntries = opts.maxEntries ?? 500;
    this.now = opts.now ?? Date.now;
  }

  set(opp: ArbitrageOpportunity): void {
    const key = routeKey(opp);
    this.entries.delete(key);
    this.entries.set(key, { opp, at: this.now() });
    this.prune();
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get(route: RouteFields): ArbitrageOpportunity | null {
    const key = routeKey(route);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() - entry.at > this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    return entry.opp;
  }

  size(): number {
    this.prune();
    return this.entries.size;
  }

  prune(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [key, entry] of this.entries) {
      if (entry.at < cutoff) this.entries.delete(key);
    }
  }

  /**
   * Merges a fresh verified entry onto a scanner row. Identity fields (id and so on) stay the scanner's;
   * prices, economics and the verification stamps come from the verified entry. blockAge is the current
   * head minus the block the route was verified at. Returns the row unchanged when there is no fresh entry.
   */
  applyTo(row: ArbitrageOpportunity, currentBlock: number): ArbitrageOpportunity {
    const v = this.get(row);
    if (!v) return row;
    const head = Math.max(currentBlock, v.blockNumber);
    const verifiedAt = v.verifiedAtBlock ?? v.blockNumber;
    return {
      ...row,
      buyPriceUsd: v.buyPriceUsd,
      sellPriceUsd: v.sellPriceUsd,
      grossSpreadBps: v.grossSpreadBps,
      optimalBorrowUsd: v.optimalBorrowUsd,
      flashLoanFeeBps: v.flashLoanFeeBps,
      flashLoanFeeUsd: v.flashLoanFeeUsd,
      dexFeesUsd: v.dexFeesUsd,
      slippageImpactUsd: v.slippageImpactUsd,
      netProfitUsd: v.netProfitUsd,
      netRoiBps: v.netRoiBps,
      status: v.status,
      validationStage: v.validationStage,
      safetyNotes: v.safetyNotes,
      blockNumber: head,
      blockAge: Math.max(0, head - verifiedAt),
      wsConnected: true,
      verifiedBy: v.verifiedBy ?? 'event_requote',
      verifiedAtBlock: verifiedAt,
      detectedAt: v.detectedAt,
    };
  }
}
