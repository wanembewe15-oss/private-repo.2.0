import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAdminAccess } from '../src/lib/adminAuth.ts';

test('evaluateAdminAccess enforces ADMIN_EMAILS and ADMIN_UIDS allowlists', () => {
  const env = { adminEmails: 'owner@vektor.io', adminUids: 'uid-admin-1' };
  assert.equal(evaluateAdminAccess({ uid: 'uid-x', email: 'owner@vektor.io' }, env, null).allowed, true);
  assert.equal(evaluateAdminAccess({ uid: 'uid-admin-1', email: 'other@x.io' }, env, null).allowed, true);
  assert.equal(evaluateAdminAccess({ uid: 'uid-intruder', email: 'intruder@x.io' }, env, null).allowed, false);
});

test('evaluateAdminAccess bootstraps single owner when allowlist env vars are unset', () => {
  const first = evaluateAdminAccess({ uid: 'uid-owner', email: 'me@gmail.com' }, {}, null);
  assert.equal(first.allowed, true);
  assert.equal(first.nextBootstrapUid, 'uid-owner');
  const second = evaluateAdminAccess({ uid: 'uid-other', email: 'other@gmail.com' }, {}, first.nextBootstrapUid);
  assert.equal(second.allowed, false);
});
