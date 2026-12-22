import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateProviderCostUsd, scrubSecrets, selectAdvisorModel } from '../src/lib/aiOrgRouter.ts';

test('selectAdvisorModel routes paid providers when set and falls back to free Gemini/Groq ($0) otherwise', () => {
  assert.equal(selectAdvisorModel('smart_contract').provider, 'anthropic');
  assert.equal(selectAdvisorModel('system_ui').provider, 'openai');
  assert.equal(selectAdvisorModel('operations').provider, 'deepseek');
  assert.equal(selectAdvisorModel('smart_contract', false, { gemini: true }).provider, 'gemini');
  assert.equal(selectAdvisorModel('smart_contract', false, { gemini: true }).model, 'gemini-2.5-pro');
  assert.equal(selectAdvisorModel('operations', false, { gemini: true, groq: true }).provider, 'groq');
  assert.equal(estimateProviderCostUsd('gemini', 'opus', 2000, 1000), 0);
});

test('scrubSecrets redacts private keys and free/paid API keys', () => {
  const clean = scrubSecrets('k=0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef g=AIzaSyDummyKey123456789012345');
  assert.equal(clean.includes('1234567890abcdef'), false);
  assert.equal(clean.includes('AIzaSyDummyKey'), false);
});
