import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VerifiedOverlay, routeKey } from '../src/lib/verifiedOverlay.ts';
import type { ArbitrageOpportunity } from '../src/types/arbitrage.ts';

const POOL_A = '0x' + 'aa'.repeat(20);
const POOL_B = '0x' + 'bb'.repeat(20);
const POOL_C = '0x' + 'cc'.repeat(20);

const opp = (over: Record<string, unknown> = {}): ArbitrageOpportunity =>
  ({
    id: 'scan-1', chainId: 'base', buyPairAddress: POOL_A, sellPairAddress: POOL_B,
    buyPriceUsd: 2000, sellPriceUsd: 2010, grossSpreadBps: 50, optimalBorrowUsd: 5000,
    flashLoanFeeBps: 0, flashLoanFeeUsd: 0, dexFeesUsd: 1, slippageImpactUsd: 1,
    netProfitUsd: 3, netRoiBps: 6, status: 'estimated_profitable', validationStage: 'estimated_profitable',
    safetyNotes: ['scanner note'], blockNumber: 100, blockAge: 5, wsConnected: false, detectedAt: 1000,
    ...over,
  }) as unknown as ArbitrageOpportunity;

const verified = (over: Record<string, unknown> = {}) =>
  opp({
    id: 'strategy-1', buyPriceUsd: 2001, sellPriceUsd: 2013, grossSpreadBps: 60, optimalBorrowUsd: 9000,
    netProfitUsd: 12, netRoiBps: 13, safetyNotes: ['fresh'], blockNumber: 104, verifiedBy: 'event_requote',
    verifiedAtBlock: 104, detectedAt: 5000, wsConnected: true, ...over,
  });

test('routeKey ignores address case and separates chains', () => {
  const upper = opp({ buyPairAddress: POOL_A.toUpperCase().replace('0X', '0x') });
  assert.equal(routeKey(opp()), routeKey(upper));
  assert.notEqual(routeKey(opp()), routeKey(opp({ chainId: 'arbitrum' })));
});

test('applyTo returns the very same row when no entry exists', () => {
  const row = opp();
  assert.equal(new VerifiedOverlay().applyTo(row, 106), row);
});

test('applyTo merges verified prices, economics and stamps but keeps the scanner identity', () => {
  const overlay = new VerifiedOverlay();
  overlay.set(verified());
  const out = overlay.applyTo(opp(), 106);
  assert.equal(out.id, 'scan-1');
  assert.equal(out.buyPriceUsd, 2001);
  assert.equal(out.netProfitUsd, 12);
  assert.deepEqual(out.safetyNotes, ['fresh']);
  assert.equal(out.blockNumber, 106);
  assert.equal(out.blockAge, 2);
  assert.equal(out.wsConnected, true);
  assert.equal(out.verifiedBy, 'event_requote');
  assert.equal(out.verifiedAtBlock, 104);
  assert.equal(out.detectedAt, 5000);
});

test('entries expire after the TTL and are pruned', () => {
  const clock = { t: 0 };
  const overlay = new VerifiedOverlay({ ttlMs: 15_000, now: () => clock.t });
  overlay.set(verified());
  clock.t = 15_000;
  assert.notEqual(overlay.get(opp()), null);
  clock.t = 15_001;
  assert.equal(overlay.get(opp()), null);
  assert.equal(overlay.size(), 0);
});

test('setting the same route replaces its entry, and the oldest entry is evicted at maxEntries', () => {
  const overlay = new VerifiedOverlay({ maxEntries: 2 });
  overlay.set(verified());
  overlay.set(verified({ buyPriceUsd: 2005 }));
  assert.equal(overlay.size(), 1);
  assert.equal(overlay.get(opp())?.buyPriceUsd, 2005);
  overlay.set(verified({ sellPairAddress: POOL_C }));
  overlay.set(verified({ sellPairAddress: POOL_A, buyPairAddress: POOL_C }));
  assert.equal(overlay.size(), 2);
  const firstRow = opp();
  assert.equal(overlay.applyTo(firstRow, 106), firstRow);
});

test('a verified route on one chain does not affect the same pools on another chain', () => {
  const overlay = new VerifiedOverlay();
  overlay.set(verified());
  const other = opp({ chainId: 'arbitrum' });
  assert.equal(overlay.applyTo(other, 106), other);
});
