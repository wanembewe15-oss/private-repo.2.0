import test from 'node:test';
import assert from 'node:assert/strict';
import { canTransitionExecutionStatus } from '../src/lib/executionTransitions.ts';

test('waiting executions may remain queued or transition to a terminal state', () => {
  for (const next of ['waiting', 'confirmed', 'dry_run', 'failed'] as const) {
    assert.equal(canTransitionExecutionStatus('waiting', next), true);
  }
});

test('terminal execution states cannot transition or be edited through the status path', () => {
  for (const current of ['confirmed', 'dry_run', 'failed'] as const) {
    for (const next of ['waiting', 'confirmed', 'dry_run', 'failed'] as const) {
      assert.equal(canTransitionExecutionStatus(current, next), false);
    }
  }
});
