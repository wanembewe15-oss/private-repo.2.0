import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateProviderCostUsd, scrubSecrets, selectAdvisorModel } from '../src/lib/aiOrgRouter.ts';

test('selectAdvisorModel routes Claude Opus, ChatGPT, and DeepSeek by fixed server rules', () => {
  assert.deepEqual(selectAdvisorModel('smart_contract').provider, 'anthropic');
  assert.equal(selectAdvisorModel('smart_contract').tier, 'opus');
  assert.equal(selectAdvisorModel('trading_strategy').provider, 'openai');
  assert.equal(selectAdvisorModel('system_ui').provider, 'openai');
  assert.equal(selectAdvisorModel('operations').provider, 'deepseek');
  assert.equal(selectAdvisorModel('operations', true).provider, 'anthropic');
  assert.equal(selectAdvisorModel('operations', true).tier, 'opus');
});

test('scrubSecrets redacts keys and estimateProviderCostUsd computes multi-provider costs', () => {
  const clean = scrubSecrets('key=0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef token=sk-ant-api03-secret12345');
  assert.equal(clean.includes('1234567890abcdef'), false);
  assert.ok(estimateProviderCostUsd('deepseek', 'routine', 1000, 500) > 0);
});
