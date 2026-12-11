import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildScanAuditPayload } from './src/lib/firestoreStore.ts';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rules = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));

test('Firestore Rules: enforces global default-deny and verified email auth', () => {
  assert.match(rules, /match \/{document=\*\*}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.match(rules, /request\.auth != null && request\.auth\.token\.email_verified == true/);
  assert.match(rules, /function isOwner\(userId\)\s*\{\s*return isSignedIn\(\) && request\.auth\.uid == userId;\s*\}/);
});

test('Firestore Rules: prevents PII leakage and profile role escalation', () => {
  assert.match(rules, /match \/users\/\{userId\}[\s\S]*allow list: if false;/);
  assert.match(rules, /data\.role == 'trader'/);
  assert.match(rules, /incoming\(\)\.role == existing\(\)\.role/);
  assert.match(rules, /match \/private\/\{docId\}[\s\S]*docId == 'info'/);
  assert.ok(!rules.includes("hasAll(['uid', 'email', 'role'"), 'Email must not live inside public UserProfile');
});

test('Firestore Rules: enforces strict allowlisting (hasOnly) and immutable fields on UserPreferences', () => {
  assert.match(rules, /function isValidUserPreferences\(data\)/);
  assert.match(rules, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rules, /data\.executionMode in \['simulation', 'live'\]/);
  assert.match(rules, /data\.emergencyPaused is bool/);
  assert.match(rules, /data\.blockAgeFeatureSeen is bool/);
  assert.ok(!rules.includes('privateKey'), 'Private keys must never appear in Firestore schema or rules');
  assert.ok(!rules.includes('mnemonic'), 'Mnemonics must never appear in Firestore schema or rules');
});

test('Firestore Rules: enforces ExecutionAuditLog & ScanAuditLog ownership, bounds, and immutability', () => {
  assert.match(rules, /function isValidExecutionAuditLog\(data\)/);
  assert.match(rules, /data\.status in \['waiting', 'confirmed', 'dry_run', 'failed'\]/);
  assert.match(rules, /data\.mode in \['onchain', 'paper_dry_run', 'queued'\]/);
  assert.match(rules, /existing\(\)\.status == 'waiting'/);
  assert.match(rules, /incoming\(\)\.status in \['waiting', 'confirmed', 'dry_run', 'failed'\]/);
  assert.match(rules, /incoming\(\)\.status != 'confirmed' \|\| incoming\(\)\.mode == 'onchain'/);
  assert.match(rules, /incoming\(\)\.status != 'dry_run' \|\| incoming\(\)\.mode == 'paper_dry_run'/);
  assert.match(rules, /existing\(\)\.txHash == '' \|\| incoming\(\)\.txHash == existing\(\)\.txHash/);
  assert.match(rules, /existing\(\)\.walletAddress == '' \|\| incoming\(\)\.walletAddress == existing\(\)\.walletAddress/);
  assert.match(rules, /match \/executions\/\{executionId\}[\s\S]*allow get:.*resource == null \|\| existing\(\)\.uid == request\.auth\.uid/);
  assert.match(rules, /match \/executions\/\{executionId\}[\s\S]*allow list: if isValidId\(userId\) && isOwner\(userId\);/);
  assert.match(rules, /match \/scanAudits\/\{auditId\}[\s\S]*allow get:.*resource == null \|\| existing\(\)\.uid == request\.auth\.uid/);
  assert.match(rules, /match \/scanAudits\/\{auditId\}[\s\S]*allow update: if false;/);
  assert.match(rules, /match \/scanAudits\/\{auditId\}[\s\S]*allow list: if isValidId\(userId\) && isOwner\(userId\);/);
});

test('Firestore Blueprint: matches security rules collection structure with no private key fields', () => {
  const serialized = JSON.stringify(blueprint);
  assert.ok(!serialized.toLowerCase().includes('privatekey'));
  assert.ok(!serialized.toLowerCase().includes('seedphrase'));
  assert.ok(blueprint.firestore['/users/{userId}']);
  assert.ok(blueprint.firestore['/users/{userId}/private/{docId}']);
  assert.ok(blueprint.firestore['/users/{userId}/settings/{settingId}']);
  assert.ok(blueprint.firestore['/users/{userId}/executions/{executionId}']);
  assert.ok(blueprint.firestore['/users/{userId}/scanAudits/{auditId}']);
});

test('ScanAuditLog payload sanitizer: clamps non-finite numbers and matches firestore.rules allowlist', () => {
  const payload = buildScanAuditPayload('MOViewYAXZSR6wFcZG3macyaPqI2', {
    id: 'scan_1796813929165_1',
    scannedAt: Number.NaN,
    totalScanned: -5,
    eligibleCount: Number.POSITIVE_INFINITY,
    filteredBlockAgeCount: -1,
    filteredLowProfitCount: 3.6,
    topPair: 'WETH/USDC'.repeat(10),
    topChainId: 'ethereum',
    topNetProfitUsd: Number.NaN,
    avgRpcLatencyMs: Number.NaN,
  });

  assert.equal(payload.uid, 'MOViewYAXZSR6wFcZG3macyaPqI2');
  assert.match(payload.id, /^[a-zA-Z0-9_-]{1,128}$/);
  assert.ok(Number.isFinite(payload.scannedAt) && payload.scannedAt > 0);
  assert.equal(payload.totalScanned, 0);
  assert.equal(payload.eligibleCount, 0);
  assert.equal(payload.filteredBlockAgeCount, 0);
  assert.equal(payload.filteredLowProfitCount, 4);
  assert.ok(payload.topPair.length <= 48);
  assert.ok(payload.topChainId.length <= 32);
  assert.equal(payload.topNetProfitUsd, 0);
  assert.equal(payload.avgRpcLatencyMs, 0);
});
