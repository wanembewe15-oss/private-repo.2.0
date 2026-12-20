import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateProfitGate } from '../src/lib/forkPrefills.ts';
import type { ForkSimulationResult } from '../src/types/arbitrage.ts';

const okSim = (netProfitUsd: number): ForkSimulationResult =>
  ({ success: true, netProfitUsd } as unknown as ForkSimulationResult);

test('evaluateProfitGate blocks when live mode is off, executor missing, sim failed, or profit below threshold', () => {
  assert.equal(evaluateProfitGate({ result: okSim(10), minProfitUsd: 2, liveExecutionEnabled: false, hasExecutor: true }).allowed, false);
  assert.equal(evaluateProfitGate({ result: okSim(10), minProfitUsd: 2, liveExecutionEnabled: true, hasExecutor: false }).allowed, false);
  assert.equal(evaluateProfitGate({ result: null, minProfitUsd: 2, liveExecutionEnabled: true, hasExecutor: true }).allowed, false);
  assert.equal(evaluateProfitGate({ result: { success: false, netProfitUsd: 0 } as unknown as ForkSimulationResult, minProfitUsd: 2, liveExecutionEnabled: true, hasExecutor: true }).allowed, false);
  assert.equal(evaluateProfitGate({ result: okSim(1.5), minProfitUsd: 2, liveExecutionEnabled: true, hasExecutor: true }).allowed, false);
});

test('evaluateProfitGate allows execution only when sim succeeds and netProfitUsd >= minProfitUsd in live mode', () => {
  const gate = evaluateProfitGate({ result: okSim(3.25), minProfitUsd: 2, liveExecutionEnabled: true, hasExecutor: true });
  assert.equal(gate.allowed, true);
});
