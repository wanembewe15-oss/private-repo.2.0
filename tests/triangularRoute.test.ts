import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTriangularDirectHops } from '../src/lib/triangularRoute.ts';
import { decodePackedRoute, encodePackedRoute } from '../src/lib/executorAbi.ts';

const WETH = '0x4200000000000000000000000000000000000006';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bDa02913';
const CBBTC = '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf';
const P1 = '0x1111111111111111111111111111111111111111';
const P2 = '0x2222222222222222222222222222222222222222';
const P3 = '0x3333333333333333333333333333333333333333';

test('buildTriangularDirectHops encodes and decodes a 3-hop cycle (WETH -> USDC -> cbBTC -> WETH)', () => {
  const hops = buildTriangularDirectHops({
    asset: WETH, quoteAsset: USDC, midAsset: CBBTC,
    hop1Pool: P1, hop1DexType: 1,
    hop2Pool: P2, hop2DexType: 3,
    hop3Pool: P3, hop3DexType: 1,
  });
  assert.equal(hops.length, 3);
  assert.equal(hops[0].zeroForOne, true);
  assert.equal(hops[1].zeroForOne, true);
  assert.equal(hops[2].zeroForOne, false);
  const packed = encodePackedRoute({ minProfit: 1000n, hops });
  const decoded = decodePackedRoute(packed);
  assert.equal(decoded.hops.length, 3);
  assert.equal(decoded.hops[2].pool.toLowerCase(), P3);
});

test('buildTriangularDirectHops rejects duplicate tokens or invalid addresses', () => {
  assert.throws(() => buildTriangularDirectHops({
    asset: WETH, quoteAsset: WETH, midAsset: CBBTC,
    hop1Pool: P1, hop1DexType: 1, hop2Pool: P2, hop2DexType: 1, hop3Pool: P3, hop3DexType: 1,
  }));
});
