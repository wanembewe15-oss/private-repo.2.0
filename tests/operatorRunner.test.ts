import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePackedRoute, encodeExecuteFlashArbitrage, enforceAutoSweepOnCalldata, FLAG_AUTO_SWEEP, flashExecutorInterface } from '../src/lib/executorAbi.ts';

test('enforceAutoSweepOnCalldata sets FLAG_AUTO_SWEEP (0x01) on packed route', () => {
  const raw = encodeExecuteFlashArbitrage({
    lender: 'uniswap_v3', asset: '0x4200000000000000000000000000000000000006', amount: 10n ** 18n, minProfit: 1000n,
    hops: [
      { pool: '0x1111111111111111111111111111111111111111', dexType: 1, zeroForOne: true },
      { pool: '0x2222222222222222222222222222222222222222', dexType: 3, zeroForOne: false },
    ],
  });
  const swept = enforceAutoSweepOnCalldata(raw);
  const parsed = flashExecutorInterface.parseTransaction({ data: swept })!;
  const decoded = decodePackedRoute(String(parsed.args[3]));
  assert.equal((decoded.flags & FLAG_AUTO_SWEEP) === FLAG_AUTO_SWEEP, true);
});
