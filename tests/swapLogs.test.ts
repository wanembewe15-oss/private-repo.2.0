import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import {
  SWAP_V2_TOPIC,
  SWAP_V3_TOPIC,
  backoffDelayMs,
  decodeSwapLog,
  nextPollRange,
  swapKind,
} from '../src/lib/swapLogs.ts';

const v2 = new ethers.Interface([
  'event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)',
]);
const v3 = new ethers.Interface([
  'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)',
]);
const A = '0x' + '11'.repeat(20);
const B = '0x' + '22'.repeat(20);
const POOL = '0xAbCdEf' + '0'.repeat(30) + '1234';
const TX = '0x' + 'ab'.repeat(32);

const v3Enc = v3.encodeEventLog('Swap', [A, B, -5n, 7n, 2n ** 96n, 1000n, -42]);
const v2Enc = v2.encodeEventLog('Swap', [A, 1n, 2n, 3n, 4n, B]);
const v3Log = { address: POOL, ...v3Enc, blockNumber: '0x10', transactionHash: TX, logIndex: 3 };
const v2Log = { address: POOL, ...v2Enc, blockNumber: 7 };

test('swap topics match the well-known Uniswap V2 and V3 Swap event hashes', () => {
  assert.equal(SWAP_V2_TOPIC, '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822');
  assert.equal(SWAP_V3_TOPIC, '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67');
});

test('swapKind classifies V2 and V3 logs and rejects unknown or empty topics', () => {
  assert.equal(swapKind(v3Log), 'v3');
  assert.equal(swapKind(v2Log), 'v2');
  assert.equal(swapKind({ ...v3Log, topics: [] }), null);
  assert.equal(swapKind({ ...v3Log, topics: ['0x' + '00'.repeat(32)] }), null);
});

test('decodeSwapLog decodes a V3 log: lowercase pool, hex block number, tx:index key', () => {
  const d = decodeSwapLog(v3Log);
  assert.deepEqual(d, { kind: 'v3', pool: POOL.toLowerCase(), blockNumber: 16, key: `${TX}:3` });
});

test('decodeSwapLog decodes a V2 log and defaults a missing log index to 0', () => {
  const d = decodeSwapLog(v2Log);
  assert.deepEqual(d, { kind: 'v2', pool: POOL.toLowerCase(), blockNumber: 7, key: 'none:0' });
});

test('decodeSwapLog returns null for malformed data or unrelated logs instead of throwing', () => {
  assert.equal(decodeSwapLog({ ...v3Log, data: '0x1234' }), null);
  assert.equal(decodeSwapLog({ ...v3Log, topics: ['0x' + '00'.repeat(32)] }), null);
});

test('backoffDelayMs doubles from 1s and caps at 30s', () => {
  const delays = [0, 1, 2, 3, 4, 5, 6, 10].map((n) => backoffDelayMs(n));
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('nextPollRange starts at head, catches up in capped chunks, and idles when current', () => {
  assert.deepEqual(nextPollRange(null, 100), { from: 100, to: 100 });
  assert.equal(nextPollRange(100, 100), null);
  assert.equal(nextPollRange(100, 99), null);
  assert.deepEqual(nextPollRange(100, 103), { from: 101, to: 103 });
  assert.deepEqual(nextPollRange(100, 500, 10), { from: 101, to: 110 });
  assert.equal(nextPollRange(null, 0), null);
});
