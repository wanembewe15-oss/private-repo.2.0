import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FULL_TRADE_LIFECYCLE_PROMPT,
  TRADE_WORKFLOW_PROMPTS,
  getTradeWorkflowPrompt,
} from '../src/lib/workflowPrompts.ts';

test('provides complete 4-step workflow prompts from spotting opportunity through fork sim to final withdrawal', () => {
  assert.deepEqual(
    TRADE_WORKFLOW_PROMPTS.map((step) => step.id),
    ['spot', 'fork_sim', 'execute', 'withdraw']
  );

  for (const step of TRADE_WORKFLOW_PROMPTS) {
    assert.ok(step.summaryPrompt.length > 40);
    assert.ok(step.checklist.length >= 4);
    assert.ok(step.copyPrompt.length > 60);
    assert.equal(getTradeWorkflowPrompt(step.id).id, step.id);
  }

  assert.match(FULL_TRADE_LIFECYCLE_PROMPT, /L2 Mid-Cap Focus/);
  assert.match(FULL_TRADE_LIFECYCLE_PROMPT, /Balancer V2/);
  assert.match(FULL_TRADE_LIFECYCLE_PROMPT, /Run fork simulation/);
  assert.match(FULL_TRADE_LIFECYCLE_PROMPT, /eth_call/);
  assert.match(FULL_TRADE_LIFECYCLE_PROMPT, /Review withdrawal/);
  assert.match(FULL_TRADE_LIFECYCLE_PROMPT, /sweepETH/);
});
