import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReserveRequoteStrategy } from '../src/lib/reserveRequote.ts';
import type { LegSide, RequoteDeps, SwapEvent } from '../src/lib/reserveRequote.ts';
import type { ArbitrageOpportunity } from '../src/types/arbitrage.ts';
import type { OpportunityEconomicsResult } from '../src/lib/economics.ts';

const BUY_POOL = '0x' + 'aa'.repeat(20);
const SELL_POOL = '0x' + 'bb'.repeat(20);
const OTHER_POOL = '0x' + 'cc'.repeat(20);

function makeOpp(over: Record<string, unknown> = {}): ArbitrageOpportunity {
  return {
    id: 'opp-1', chainId: 'base', chainIdNum: 8453, chainName: 'Base', pair: 'WETH/USDC',
    baseSymbol: 'WETH', quoteSymbol: 'USDC',
    baseAddress: '0x4200000000000000000000000000000000000006',
    quoteAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    buyDex: 'Uniswap V3', sellDex: 'Aerodrome',
    buyPairAddress: BUY_POOL, sellPairAddress: SELL_POOL,
    buyPriceUsd: 2000, sellPriceUsd: 2010, grossSpreadBps: 50,
    optimalBorrowUsd: 10000, flashLoanProvider: 'balancer_v2', flashLoanFeeBps: 0, flashLoanFeeUsd: 0,
    dexFeesUsd: 0, slippageImpactUsd: 0, estGasUsd: 1, netProfitUsd: 1, netRoiBps: 1,
    buyLiquidityUsd: 5_000_000, sellLiquidityUsd: 5_000_000, volume24hUsd: 1_000_000,
    status: 'estimated_profitable', blockNumber: 100, liquidityBlockHeight: 100,
    detectedAt: 0, dataSource: 'live_dex', safetyNotes: ['old note'],
    ...over,
  } as unknown as ArbitrageOpportunity;
}

// Borrow is fixed at $10k, so net profit in dollars equals the spread in bps.
const fakeEvaluate: RequoteDeps['evaluate'] = (p) => {
  const bps = ((p.sellPriceUsd - p.buyPriceUsd) / p.buyPriceUsd) * 10_000;
  return {
    grossSpreadBps: bps, optimalBorrowUsd: 10_000, flashLoanFeeBps: 0, flashLoanFeeUsd: 0,
    dexFeesUsd: 0, slippageImpactUsd: 0, netProfitUsd: bps, netRoiBps: 0,
    status: 'estimated_profitable', validationStage: 'estimated_profitable', safetyNotes: ['fresh note'],
  } as unknown as OpportunityEconomicsResult;
};

interface Harness {
  opps: ArbitrageOpportunity[];
  head: number;
  prices: Partial<Record<LegSide, number | null>>;
  reads: Array<[string, LegSide]>;
  verified: ArbitrageOpportunity[];
  previous: ArbitrageOpportunity[];
  errors: unknown[];
  sleeps: number[];
  strategy: ReserveRequoteStrategy;
}

function makeHarness(opps: ArbitrageOpportunity[], extra: Partial<RequoteDeps> = {}): Harness {
  const h = {
    opps, head: 100, prices: { buy: 2001, sell: 2012 }, reads: [], verified: [], previous: [], errors: [], sleeps: [],
  } as unknown as Harness;
  h.strategy = new ReserveRequoteStrategy({
    getOpportunities: () => h.opps,
    getChainHead: () => h.head,
    readLegPrice: async (_chain, opp, side) => { h.reads.push([opp.id, side]); return h.prices[side] ?? null; },
    evaluate: fakeEvaluate,
    onVerified: (u, p) => { h.verified.push(u); h.previous.push(p); },
    onError: (e) => h.errors.push(e),
    now: () => 0,
    sleep: async (ms) => { h.sleeps.push(ms); },
    ...extra,
  });
  return h;
}

const swap = (pool: string, block: number, chainId = 'base'): SwapEvent =>
  ({ kind: 'v3', pool, blockNumber: block, key: `tx${block}:0`, chainId });

test('a swap on a route pool requotes both legs and stamps the route as event-verified', async () => {
  const h = makeHarness([makeOpp()]);
  h.head = 105;
  h.strategy.handleSwap(swap(BUY_POOL.toUpperCase().replace('0X', '0x'), 104));
  await h.strategy.flush();
  assert.equal(h.verified.length, 1);
  const u = h.verified[0];
  assert.equal(u.buyPriceUsd, 2001);
  assert.equal(u.sellPriceUsd, 2012);
  assert.equal(u.verifiedBy, 'event_requote');
  assert.equal(u.verifiedAtBlock, 105);
  assert.equal(u.wsConnected, true);
  assert.equal(u.blockAge, 0);
  assert.equal(u.blockNumber, 105);
  assert.deepEqual(u.safetyNotes, ['fresh note', 'Re-quoted on-chain at block 105 after a pool swap at block 104.']);
  assert.equal(h.previous[0].buyPriceUsd, 2000);
  assert.deepEqual(h.reads.map((r) => r[1]).sort(), ['buy', 'sell']);
});

test('swaps more than 3 blocks behind the head are dropped; exactly 3 behind is accepted', async () => {
  const h = makeHarness([makeOpp()]);
  h.head = 110;
  h.strategy.handleSwap(swap(BUY_POOL, 106));
  h.strategy.handleSwap(swap(BUY_POOL, 107));
  await h.strategy.flush();
  assert.equal(h.strategy.getStats().staleDropped, 1);
  assert.equal(h.verified.length, 1);
  assert.equal(h.verified[0].verifiedAtBlock, 110);
});

test('swaps on pools or chains no route uses cause no RPC reads', async () => {
  const h = makeHarness([makeOpp()]);
  h.strategy.handleSwap(swap(OTHER_POOL, 100));
  h.strategy.handleSwap(swap(BUY_POOL, 100, 'arbitrum'));
  await h.strategy.flush();
  assert.equal(h.reads.length, 0);
  assert.equal(h.strategy.getStats().irrelevant, 2);
});

test('several swaps on one pool before processing coalesce into one requote at the latest block', async () => {
  const h = makeHarness([makeOpp()]);
  h.head = 103;
  h.strategy.handleSwap(swap(BUY_POOL, 101));
  h.strategy.handleSwap(swap(BUY_POOL, 103));
  h.strategy.handleSwap(swap(BUY_POOL, 102));
  await h.strategy.flush();
  assert.equal(h.verified.length, 1);
  assert.equal(h.verified[0].verifiedAtBlock, 103);
  assert.equal(h.strategy.getStats().coalesced, 2);
  assert.equal(h.reads.length, 2);
});

test('an unreadable leg means the route is not stamped as verified', async () => {
  const h = makeHarness([makeOpp()]);
  h.prices.sell = null;
  h.strategy.handleSwap(swap(BUY_POOL, 100));
  await h.strategy.flush();
  assert.equal(h.verified.length, 0);
  assert.equal(h.strategy.getStats().unverifiable, 1);
});

test('a re-read price more than 5% from the stored price is rejected; 4% and non-positive prices behave', async () => {
  const run = async (buy: number) => {
    const h = makeHarness([makeOpp()]);
    h.prices.buy = buy;
    h.strategy.handleSwap(swap(BUY_POOL, 100));
    await h.strategy.flush();
    return h;
  };
  const tooFar = await run(2000 * 1.06);
  assert.equal(tooFar.verified.length, 0);
  assert.equal(tooFar.strategy.getStats().unverifiable, 1);
  assert.equal((await run(2000 * 1.04)).verified.length, 1);
  assert.equal((await run(0)).verified.length, 0);
  assert.equal((await run(Number.NaN)).verified.length, 0);
});

test('requotes are spaced per chain: a second pool waits the interval, other chains do not', async () => {
  const h = makeHarness([
    makeOpp({ id: 'a' }),
    makeOpp({ id: 'b', buyPairAddress: OTHER_POOL, sellPairAddress: '0x' + 'dd'.repeat(20) }),
    makeOpp({ id: 'c', chainId: 'arbitrum' }),
  ]);
  h.strategy.handleSwap(swap(BUY_POOL, 100));
  h.strategy.handleSwap(swap(OTHER_POOL, 100));
  h.strategy.handleSwap(swap(BUY_POOL, 100, 'arbitrum'));
  await h.strategy.flush();
  assert.deepEqual(h.verified.map((o) => o.id).sort(), ['a', 'b', 'c']);
  assert.deepEqual(h.sleeps, [200]);
});

test('a read failure on one route is reported and the other routes are still requoted', async () => {
  const h = makeHarness([makeOpp({ id: 'boom' }), makeOpp({ id: 'fine' })], {
    readLegPrice: async (_chain, opp, side) => {
      if (opp.id === 'boom') throw new Error('rpc down');
      return side === 'buy' ? 2001 : 2012;
    },
  });
  h.strategy.handleSwap(swap(BUY_POOL, 100));
  await h.strategy.flush();
  assert.deepEqual(h.verified.map((o) => o.id), ['fine']);
  assert.equal(h.errors.length, 1);
  assert.equal(h.strategy.getStats().errors, 1);
});

test('a route the scanner marked observed is never promoted by a requote, but its prices still update', async () => {
  const h = makeHarness([makeOpp({ status: 'observed', validationStage: 'observed' })]);
  h.strategy.handleSwap(swap(BUY_POOL, 100));
  await h.strategy.flush();
  assert.equal(h.verified.length, 1);
  assert.equal(h.verified[0].status, 'observed');
  assert.equal(h.verified[0].validationStage, 'observed');
  assert.equal(h.verified[0].buyPriceUsd, 2001);
  assert.ok(h.verified[0].netProfitUsd > 0);
});

test('verifiedAtBlock is the head when the reads started, and blockAge counts blocks that passed during them', async () => {
  const h = makeHarness([makeOpp()], {
    readLegPrice: async (_chain, _opp, side) => {
      h.head += 1;
      return side === 'buy' ? 2001 : 2012;
    },
  });
  h.head = 200;
  h.strategy.handleSwap(swap(BUY_POOL, 198));
  await h.strategy.flush();
  const u = h.verified[0];
  assert.equal(u.verifiedAtBlock, 200);
  assert.equal(u.blockAge, 2);
  assert.equal(u.blockNumber, 202);
});
