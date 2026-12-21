import fs from 'fs';
import path from 'path';
import { scrubSecrets } from './aiOrgRouter.ts';

export interface AuditFinding {
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  file: string;
  line: number;
  evidence: string;
  fix: string;
  confidence: 'CONFIRMED' | 'SUSPECTED';
}

export interface PlatformAuditReport {
  id: string;
  at: number;
  mode: 'github_actions_triggered' | 'ai_module_review';
  githubRunUrl?: string;
  findings: AuditFinding[];
  notChecked: string[];
  summary: string;
}

export const AUDIT_MODULES = [
  'contracts/FlashArbitrageExecutor.sol',
  'src/lib/autoExecutionGuard.ts',
  'src/lib/executorAbi.ts',
  'src/lib/adminAuth.ts',
  'scripts/operatorRunner.ts',
] as const;

export function readSanitizedAuditModules(rootDir: string): Array<{ file: string; snippet: string }> {
  return AUDIT_MODULES.filter((rel) => !path.basename(rel).startsWith('.env')).map((rel) => {
    const full = path.resolve(rootDir, rel);
    if (!fs.existsSync(full)) return { file: rel, snippet: '(file not found)' };
    const numbered = fs.readFileSync(full, 'utf8').split('\n').slice(0, 140).map((l, i) => `${i + 1}: ${l}`).join('\n');
    return { file: rel, snippet: scrubSecrets(numbered) };
  });
}

export function parseAuditFindingsJson(raw: string): AuditFinding[] {
  const match = raw.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const arr = JSON.parse(match[0]) as Array<Partial<AuditFinding>>;
    return arr.filter((x) => x && x.file && x.evidence).map((x) => ({
      severity: (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'].includes(String(x.severity)) ? x.severity : 'MEDIUM') as AuditFinding['severity'],
      file: String(x.file),
      line: Number(x.line) || 1,
      evidence: scrubSecrets(String(x.evidence)),
      fix: String(x.fix || 'Review manually.'),
      confidence: x.confidence === 'CONFIRMED' ? 'CONFIRMED' : 'SUSPECTED',
    }));
  } catch { return []; }
}
