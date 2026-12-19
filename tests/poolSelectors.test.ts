import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { POOL_SELECTORS, readWord, v3Price1Per0 } from '../src/lib/poolPriceReader.ts';

const signatures: Record<keyof typeof POOL_SELECTORS, string> = {
  slot0: 'slot0()',
  globalState: 'globalState()',
  getReserves: 'getReserves()',
  token0: 'token0()',
  token1: 'token1()',
  decimals: 'decimals()',
};

test('every pool selector equals the first four bytes of its function signature hash', () => {
  for (const [name, signature] of Object.entries(signatures)) {
    const key = name as keyof typeof POOL_SELECTORS;
    assert.equal(POOL_SELECTORS[key], ethers.id(signature).slice(0, 10), name);
  }
});

test('an Algebra globalState result decodes through the V3 price math via its first word', () => {
  const word = (2n ** 96n).toString(16).padStart(64, '0');
  const result = '0x' + word + '0'.repeat(64 * 6);
  assert.equal(v3Price1Per0(readWord(result, 0), 18, 18), 1);
});
