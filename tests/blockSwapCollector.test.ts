import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { BlockSwapCollector } from '../src/lib/blockSwapCollector.ts';
import { SWAP_TOPICS } from '../src/lib/swapLogs.ts';
import type { RawLog } from '../src/lib/swapLogs.ts';

const v3 = new ethers.Interface([
  'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)',
]);
const A = '0x' + '11'.repeat(20);
const POOL = '0x' + '33'.repeat(20);
const enc = v3.encodeEventLog('Swap', [A, A, -5n, 7n, 2n ** 96n, 1000n, -42]);

const logAt = (block: number, index = 0): RawLog => ({
  address: POOL,
  ...enc,
  blockNumber: '0x' + block.toString(16),
  transactionHash: '0x' + block.toString(16).padStart(64, '0'),
  logIndex: index,
});

interface Harness {
  head: number;
  failLogs: number;
  calls: number;
  ranges: Array<[number, number]>;
  params: Array<Record<string, unknown>>;
  rpc: (method: string, params: unknown[]) => Promise<unknown>;
}

function makeHarness(head: number, logs: (from: number, to: number) => RawLog[] = () => []): Harness {
  const h: Harness = {
    head,
    failLogs: 0,
    calls: 0,
    ranges: [],
    params: [],
    rpc: async (method, params) => {
      h.calls += 1;
      if (method === 'eth_blockNumber') return '0x' + h.head.toString(16);
      if (method !== 'eth_getLogs') throw new Error('unexpected ' + method);
      if (h.failLogs > 0) {
        h.failLogs -= 1;
        throw new Error('rpc down');
      }
      const p = params[0] as { fromBlock: string; toBlock: string };
      const from = Number(BigInt(p.fromBlock));
      const to = Number(BigInt(p.toBlock));
      h.ranges.push([from, to]);
      h.params.push(p as unknown as Record<string, unknown>);
      return logs(from, to);
    },
  };
  return h;
}

type Extra = Partial<ConstructorParameters<typeof BlockSwapCollector>[0]>;
const make = (h: Harness, extra: Extra = {}) =>
  new BlockSwapCollector({
    chainId: 'base',
    rpc: h.rpc,
    getTrackedPools: () => [POOL],
    onSwap: () => {},
    ...extra,
  });

test('emits a swap once and ignores the same log when it is returned again', async () => {
  const h = makeHarness(100, () => [logAt(100)]);
  const seen: string[] = [];
  const c = make(h, { onSwap: (s) => seen.push(s.key) });
  await c.pollOnce();
  h.head = 101;
  await c.pollOnce();
  assert.equal(seen.length, 1);
  assert.equal(c.getStatus().swapsSeen, 1);
  assert.equal(c.getStatus().lastScannedBlock, 101);
});

test('a failed fetch does not advance the position, so the same range is retried', async () => {
  const h = makeHarness(100);
  h.failLogs = 1;
  const c = make(h);
  await assert.rejects(() => c.pollOnce());
  assert.equal(c.getStatus().lastScannedBlock, null);
  await c.pollOnce();
  assert.deepEqual(h.ranges, [[100, 100]]);
  assert.equal(c.getStatus().lastScannedBlock, 100);
});

test('a throwing onSwap is reported and does not stop collection', async () => {
  const h = makeHarness(100, () => [logAt(100)]);
  const errors: unknown[] = [];
  const c = make(h, {
    onSwap: () => {
      throw new Error('consumer bug');
    },
    onError: (e) => errors.push(e),
  });
  await c.pollOnce();
  assert.equal(errors.length, 1);
  assert.equal(c.getStatus().lastScannedBlock, 100);
  assert.equal(c.getStatus().swapsSeen, 1);
});

test('no tracked pools means no RPC calls at all', async () => {
  const h = makeHarness(100);
  await make(h, { getTrackedPools: () => [] }).pollOnce();
  assert.equal(h.calls, 0);
});

test('a long gap is caught up in capped chunks and then idles', async () => {
  const h = makeHarness(100);
  const c = make(h, { maxSpan: 10 });
  await c.pollOnce();
  h.head = 130;
  for (let i = 0; i < 4; i += 1) await c.pollOnce();
  assert.deepEqual(h.ranges, [[100, 100], [101, 110], [111, 120], [121, 130]]);
});

test('tracked pools are capped and the request filters on both swap topics', async () => {
  const h = makeHarness(100);
  const pools = Array.from({ length: 5 }, (_, i) => '0x' + String(i + 1).repeat(40));
  await make(h, { getTrackedPools: () => pools, maxPools: 2 }).pollOnce();
  const p = h.params[0] as { address: string[]; topics: unknown[] };
  assert.deepEqual(p.address, pools.slice(0, 2));
  assert.deepEqual(p.topics, [SWAP_TOPICS]);
});

test('start() polls on a timer, stop() halts it, and failures are recorded', async () => {
  const h = makeHarness(100);
  const c = make(h, { pollIntervalMs: 10 });
  c.start();
  await new Promise((r) => setTimeout(r, 80));
  c.stop();
  assert.equal(c.getStatus().running, false);
  assert.equal(c.getStatus().lastScannedBlock, 100);
  const callsAfterStop = h.calls;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(h.calls, callsAfterStop);

  const bad = make(makeHarness(100), {
    rpc: async () => {
      throw new Error('boom');
    },
  });
  bad.start();
  await new Promise((r) => setTimeout(r, 50));
  bad.stop();
  assert.equal(bad.getStatus().consecutiveFailures, 1);
  assert.equal(bad.getStatus().lastError, 'boom');
});

test('status reports the latest chain head even when the log fetch fails', async () => {
  const h = makeHarness(100);
  const c = make(h);
  await c.pollOnce();
  assert.equal(c.getStatus().latestBlock, 100);
  h.head = 105;
  h.failLogs = 1;
  await assert.rejects(() => c.pollOnce());
  assert.equal(c.getStatus().latestBlock, 105);
  assert.equal(c.getStatus().lastScannedBlock, 100);
});
