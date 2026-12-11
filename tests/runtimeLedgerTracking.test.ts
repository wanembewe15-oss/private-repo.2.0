import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const runtimeLedgerPaths = [
  '.vektor-executions.json',
  '.vektor-dryrun-ledger.json',
  '.vektor-executions-by-user.json',
  '.vektor-dryrun-ledger-by-user.json',
];

test('runtime execution ledgers are ignored and not tracked', () => {
  for (const ledgerPath of runtimeLedgerPaths) {
    assert.doesNotThrow(() =>
      execFileSync('git', ['check-ignore', '--no-index', '--quiet', ledgerPath])
    );
    assert.throws(() =>
      execFileSync('git', ['ls-files', '--error-unmatch', ledgerPath], {
        stdio: 'ignore',
      })
    );
  }
});
