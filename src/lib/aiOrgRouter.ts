export type AiDepartmentRole =
  | 'chief_coordinator' | 'engineering' | 'smart_contract' | 'qa_audit'
  | 'security' | 'trading_strategy' | 'risk' | 'operations'
  | 'technical_support' | 'finance' | 'compliance';

const OPUS_ROLES = new Set<AiDepartmentRole>(['chief_coordinator', 'smart_contract', 'qa_audit', 'security', 'risk']);

export const ROLE_INSTRUCTIONS: Record<AiDepartmentRole, string> = {
  chief_coordinator: 'Chief Coordinator: assign work across departments, synthesize reports, and highlight any inter-department disagreements for the Owner.',
  engineering: 'Engineering: analyze TypeScript/Express/React code quality, bugs, and safe performance improvements.',
  smart_contract: 'Smart Contract: audit FlashArbitrageExecutor.sol changes, flash-loan invariants, reentrancy, and packed route encoding.',
  qa_audit: 'QA & Audit: review test coverage, defects, and module-by-module audit findings (severity, file:line, evidence, fix, CONFIRMED/SUSPECTED).',
  security: 'Security: audit key isolation, admin login, dependencies, and attack surfaces. Never request private keys or .env secrets.',
  trading_strategy: 'Trading & Strategy: evaluate DEX spreads, liquidity depth, routing, and Fork Sim results.',
  risk: 'Risk: evaluate trade sizing, gas spend, revert rates, and recommend a halt if thresholds are breached.',
  operations: 'Operations: monitor Render uptime, server logs, RPC health, and Swap collector lag.',
  technical_support: 'Technical Support: explain RPC/revert errors clearly and maintain a concise open-ticket list.',
  finance: 'Finance: track net P&L, L2 gas costs, and daily AI API spend.',
  compliance: 'Compliance: flag regulatory, tax, or legal questions for a qualified human professional.',
};

export function selectAdvisorModel(role: AiDepartmentRole, escalated = false): {
  provider: 'anthropic'; model: string; tier: 'opus' | 'routine';
} {
  const useOpus = escalated || OPUS_ROLES.has(role);
  return {
    provider: 'anthropic',
    model: useOpus
      ? (process.env.ANTHROPIC_OPUS_MODEL || 'claude-opus-4-6')
      : (process.env.ANTHROPIC_ROUTINE_MODEL || 'claude-haiku-4-5-20251001'),
    tier: useOpus ? 'opus' : 'routine',
  };
}

export function scrubSecrets(text: string): string {
  return text
    .replace(/0x[0-9a-fA-F]{64}/g, '0x[REDACTED_KEY]')
    .replace(/\b(sk-ant-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{20,})\b/g, '[REDACTED_API_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]');
}

export function estimateClaudeCostUsd(tier: 'opus' | 'routine', inputTokens: number, outputTokens: number): number {
  const [inRate, outRate] = tier === 'opus' ? [15 / 1e6, 75 / 1e6] : [0.8 / 1e6, 4 / 1e6];
  return Number((inputTokens * inRate + outputTokens * outRate).toFixed(6));
}
