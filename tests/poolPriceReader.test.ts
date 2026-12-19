import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  driftBps,
  quotePerBase,
  readAddress,
  readWord,
  v2Price1Per0,
  v3Price1Per0,
} from '../src/lib/poolPriceReader.ts';

const close = (actual: number, expected: number, rel = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= Math.abs(expected) * rel, `${actual} !~ ${expected}`);

test('v3Price1Per0: sqrtPriceX96 = 2^96 with equal decimals is exactly 1', () => {
  assert.equal(v3Price1Per0(2n ** 96n, 18, 18), 1);
});

test('v3Price1Per0: WETH(18)/USDC(6) at 2000 USDC per WETH scales decimals correctly', () => {
  const sqrt = BigInt(Math.round(Math.sqrt(2e-9) * 2 ** 96));
  close(v3Price1Per0(sqrt, 18, 6), 2000, 1e-9);
});

test('v2Price1Per0: reserves 1000 WETH / 2,000,000 USDC give 2000', () => {
  close(v2Price1Per0(1000n * 10n ** 18n, 2_000_000n * 10n ** 6n, 18, 6), 2000);
});

test('quotePerBase flips the price when the base token is token1', () => {
  const base = '0x4200000000000000000000000000000000000006';
  const other = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  assert.equal(quotePerBase(2000, base, base), 2000);
  assert.equal(quotePerBase(2000, other, base), 1 / 2000);
  assert.equal(quotePerBase(2000, base.toUpperCase().replace('0X', '0x'), base), 2000);
});

test('price helpers throw on empty or zero inputs instead of returning a fake price', () => {
  assert.throws(() => v3Price1Per0(0n, 18, 6));
  assert.throws(() => v2Price1Per0(0n, 1n, 18, 6));
  assert.throws(() => v2Price1Per0(1n, 0n, 18, 6));
  assert.throws(() => quotePerBase(0, '0x1', '0x1'));
});

test('readWord and readAddress parse 32-byte words and reject short data', () => {
  const addr = '833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  const hex = '0x' + '0'.repeat(63) + '5' + '0'.repeat(24) + addr;
  assert.equal(readWord(hex, 0), 5n);
  assert.equal(readAddress(hex, 1), '0x' + addr);
  assert.throws(() => readWord('0x1234', 0));
});

test('driftBps measures on-chain vs reference in basis points', () => {
  close(driftBps(101, 100), 100);
  close(driftBps(99, 100), -100);
  assert.equal(driftBps(50, 0), 0);
});
