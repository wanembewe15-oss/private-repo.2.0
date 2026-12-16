import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DRY_RUN_WORKER_CONFIG,
  DryRunWorker,
} from '../src/lib/dryRunWorker.ts';

const waitForNextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('single-flight guard skips overlapping dry-run scans', async () => {
  let release: ((value: { bestNetProfitUsd: number; gasGwei: number }) => void) | null = null;
  let calls = 0;
  const worker = new DryRunWorker(
    { ...DEFAULT_DRY_RUN_WORKER_CONFIG, intervalMs: 60_000 },
    () => {
      calls += 1;
      return new Promise((resolve) => {
        release = resolve;
      });
    }
  );

  worker.start();
  await worker.tick();
  assert.equal(calls, 1);
  assert.equal(worker.getStatus().inFlight, true);

  release?.({ bestNetProfitUsd: 0, gasGwei: 1 });
  await waitForNextTurn();
  assert.equal(worker.getStatus().inFlight, false);
  worker.stop();
});

test('pauses after consecutive dry-run failures', async () => {
  const worker = new DryRunWorker(
    {
      ...DEFAULT_DRY_RUN_WORKER_CONFIG,
      intervalMs: 60_000,
      maxConsecutiveFailures: 2,
    },
    async () => ({ bestNetProfitUsd: 0, gasGwei: 1, failed: true })
  );

  worker.start();
  await waitForNextTurn();
  await worker.tick();
  assert.equal(worker.getStatus().state, 'paused');
  assert.match(worker.getStatus().pauseReason ?? '', /Consecutive dry-run failures/);
});

test('trips the daily paper-loss circuit breaker without enabling live execution', async () => {
  const worker = new DryRunWorker(
    {
      ...DEFAULT_DRY_RUN_WORKER_CONFIG,
      intervalMs: 60_000,
      maxDailyLossUsd: 5,
    },
    async () => ({ bestNetProfitUsd: 0, gasGwei: 1, lossUsd: 5 })
  );

  worker.start();
  await waitForNextTurn();
  assert.equal(worker.getStatus().state, 'paused');
  assert.equal(worker.getStatus().dryRun, true);
  assert.equal(worker.getStatus().liveExecutionArmed, false);
});

test('uses the UI gas ceiling and preserves the live gas quote precision', async () => {
  const worker = new DryRunWorker(
    { ...DEFAULT_DRY_RUN_WORKER_CONFIG, intervalMs: 60_000 },
    async () => ({ bestNetProfitUsd: 12, gasGwei: 12.3456 })
  );
  worker.setMaxGasGwei(15);
  worker.start();
  await waitForNextTurn();

  const status = worker.getStatus();
  assert.equal(status.maxGasGwei, 15);
  assert.equal(status.logs.at(-1)?.gasGwei, 12.3456);
  assert.match(status.logs.at(-1)?.message ?? '', /Eligible observation/);

  assert.equal(worker.setMaxGasGwei(null).maxGasGwei, DEFAULT_DRY_RUN_WORKER_CONFIG.maxGasGwei);
  assert.throws(() => worker.setMaxGasGwei(-1), /finite non-negative number/);
  worker.stop();
});

test('configures auto-optimal and manual fixed sizing with a borrow cap', () => {
  const worker = new DryRunWorker(
    { ...DEFAULT_DRY_RUN_WORKER_CONFIG, intervalMs: 60_000 },
    async () => ({ bestNetProfitUsd: 0, gasGwei: 1 })
  );
  const status = worker.configure({
    borrowSizingMode: 'manual_fixed',
    maxBorrowUsd: 20_000,
    manualBorrowUsd: 7_500,
  });

  assert.equal(status.borrowSizingMode, 'manual_fixed');
  assert.equal(status.maxBorrowUsd, 20_000);
  assert.equal(status.manualBorrowUsd, 7_500);
  assert.throws(
    () => worker.configure({ borrowSizingMode: 'manual_fixed', maxBorrowUsd: 0 }),
    /maxBorrowUsd/
  );
  assert.equal(worker.getStatus().maxBorrowUsd, 20_000);
});
