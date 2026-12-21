import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuditFindingsJson, readSanitizedAuditModules } from '../src/lib/platformAudit.ts';

test('readSanitizedAuditModules loads numbered module snippets without .env files', () => {
  const mods = readSanitizedAuditModules(process.cwd());
  assert.ok(mods.length >= 4);
  assert.equal(mods.some((m) => m.file.includes('.env')), false);
  assert.ok(mods[0].snippet.startsWith('1: '));
});

test('parseAuditFindingsJson extracts structured severity, file:line, evidence, fix, and CONFIRMED/SUSPECTED', () => {
  const raw = 'Review:\n[{"severity":"HIGH","file":"server.ts","line":42,"evidence":"Missing cap","fix":"Add cap","confidence":"CONFIRMED"}]';
  const parsed = parseAuditFindingsJson(raw);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].severity, 'HIGH');
  assert.equal(parsed[0].line, 42);
  assert.equal(parsed[0].confidence, 'CONFIRMED');
});
