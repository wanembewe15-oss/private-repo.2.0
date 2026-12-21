import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateClaudeCostUsd, scrubSecrets, selectAdvisorModel } from '../src/lib/aiOrgRouter.ts';

test('selectAdvisorModel enforces fixed server rules (Opus for high-stakes/escalated, routine for support/ops)', () => {
  assert.equal(selectAdvisorModel('smart_contract').tier, 'opus');
  assert.equal(selectAdvisorModel('security').tier, 'opus');
  assert.equal(selectAdvisorModel('operations').tier, 'routine');
  assert.equal(selectAdvisorModel('operations', true).tier, 'opus');
});

test('scrubSecrets redacts 64-hex private keys and API keys before AI transmission', () => {
  const dirty = 'key=0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef token=sk-ant-api03-secret12345';
  const clean = scrubSecrets(dirty);
  assert.equal(clean.includes('1234567890abcdef'), false);
  assert.equal(clean.includes('secret12345'), false);
  assert.ok(estimateClaudeCostUsd('routine', 1000, 500) > 0);
});
