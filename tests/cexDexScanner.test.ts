import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateCexDexNetSpreads,
  type CexTopOfBook,
} from '../src/lib/cexDexScanner.ts';

const quotes: CexTopOfBook[] = [
  {
    venue: 'Coinbase',
    pair: 'WETH/USDC',
    bid: 101,
    ask: 101.2,
    fetchedAt: 1,
  },
];

test('subtracts CEX taker fees, selected DEX fee, and estimated network gas', () => {
  const spreads = calculateCexDexNetSpreads(
    [{
      pair: 'WETH/USDC',
      baseSymbol: 'WETH',
      quoteSymbol: 'USDC',
      buyPriceUsd: 100,
      sellPriceUsd: 102,
      buyDex: 'uniswap_v3',
      sellDex: 'aerodrome',
      notionalUsd: 1_000,
      estimatedGasUsd: 3,
    }],
    quotes,
    () => 25
  );

  const dexToCex = spreads.find((item) => item.direction === 'DEX_TO_CEX');
  const cexToDex = spreads.find((item) => item.direction === 'CEX_TO_DEX');
  assert.ok(dexToCex);
  assert.ok(cexToDex);
  assert.equal(dexToCex.cexFeeUsd, 1.01);
  assert.equal(dexToCex.dexFeeUsd, 2.5);
  assert.equal(dexToCex.netSpreadUsd, 3.49);
  assert.equal(cexToDex.cexFeeUsd, 1);
  assert.equal(cexToDex.dexFeeUsd, 2.5);
  assert.equal(cexToDex.estimatedGasUsd, 3);
  assert.ok(Math.abs(cexToDex.netSpreadUsd - 1.4051383399) < 0.000001);
  assert.equal(dexToCex.executionLabel, 'Inventory / Dual-Leg Execution');
});

test('ignores unsupported pairs and invalid quote economics', () => {
  const result = calculateCexDexNetSpreads(
    [{
      pair: 'UNKNOWN/USDC',
      baseSymbol: 'UNKNOWN',
      quoteSymbol: 'USDC',
      buyPriceUsd: 10,
      sellPriceUsd: 11,
      buyDex: 'uniswap',
      sellDex: 'aerodrome',
      notionalUsd: 500,
      estimatedGasUsd: 1,
    }],
    quotes,
    () => 5
  );
  assert.deepEqual(result, []);
});
