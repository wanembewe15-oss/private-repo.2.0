import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const runtimeLedgerPaths = [
  '.vektor-executions.json',
  '.vektor-dryrun-ledger.json',
  '.vektor-executions-by-user.json',
  '.vektor-dryrun-ledger-by-user.json',
];

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function isIgnoredByGitignore(filePath: string, gitignoreContent: string): boolean {
  const normalized = filePath.replace(/^\.?\//, '');
  let ignored = false;

  for (const rawLine of gitignoreContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const isNegated = line.startsWith('!');
    const pattern = (isNegated ? line.slice(1) : line).replace(/^\//, '');
    if (!pattern) continue;
    if (globToRegExp(pattern).test(normalized)) {
      ignored = !isNegated;
    }
  }

  return ignored;
}

test('runtime execution ledgers are ignored and not tracked', () => {
  const rootDir = process.cwd();
  const hasGitRepo = fs.existsSync(path.join(rootDir, '.git'));

  if (hasGitRepo) {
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
    return;
  }

  const gitignorePath = path.join(rootDir, '.gitignore');
  assert.equal(fs.existsSync(gitignorePath), true, '.gitignore must exist');
  const gitignoreContent = fs.readFileSync(gitignorePath, 'utf8');

  for (const ledgerPath of runtimeLedgerPaths) {
    assert.equal(
      isIgnoredByGitignore(ledgerPath, gitignoreContent),
      true,
      `${ledgerPath} must match an ignore pattern in .gitignore`
    );
  }
});
