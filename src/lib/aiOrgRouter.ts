export type AiDepartmentRole =
  | 'chief_coordinator' | 'engineering' | 'smart_contract' | 'qa_audit'
  | 'security' | 'trading_strategy' | 'risk' | 'operations'
  | 'technical_support' | 'finance' | 'compliance' | 'system_ui';

export type AiProviderKey = 'anthropic' | 'openai' | 'deepseek';

const OPUS_ROLES = new Set<AiDepartmentRole>(['chief_coordinator', 'smart_contract', 'qa_audit', 'security', 'risk']);
const CHATGPT_ROLES = new Set<AiDepartmentRole>(['engineering', 'trading_strategy', 'compliance', 'system_ui']);

export const ROLE_INSTRUCTIONS: Record<AiDepartmentRole, string> = {
  chief_coordinator: 'Chief Coordinator: assign work across departments, synthesize reports, and highlight any inter-department disagreements for the Owner.',
  engineering: 'Engineering: analyze TypeScript/Express/React code quality, bugs, and safe performance improvements.',
  smart_contract: 'Smart Contract: audit FlashArbitrageExecutor.sol changes, flash-loan invariants, reentrancy, and packed route encoding.',
  qa_audit: 'QA & Audit: review test coverage, defects, and module-by-module audit findings (severity, file:line, evidence, fix, CONFIRMED/SUSPECTED).',
  security: 'Security: audit key isolation, admin login, dependencies, and attack surfaces. Never request private keys or .env secrets.',
  trading_strategy: 'Trading & Strategy: evaluate DEX spreads, liquidity depth, routing, and Fork Sim results.',
  risk: 'Risk: evaluate trade sizing, gas spend, revert rates, and recommend a halt if thresholds are breached.',
  operations: 'Operations: monitor Render uptime, server logs, RPC and Swap collector health.',
  technical_support: 'Technical Support: explain RPC/revert errors clearly and maintain a concise open-ticket list.',
  finance: 'Finance: track net P&L, L2 gas costs, and daily AI API spend.',
  compliance: 'Compliance: flag regulatory, tax, or legal questions for a qualified human professional.',
  system_ui: 'System UI & UX: audit UI performance, touch/click button wiring (Execute, Simulate, Arm), responsive charts, and strict Real vs Demo mode separation across all views.',
};

export function selectAdvisorModel(
  role: AiDepartmentRole,
  escalated = false,
  configured: Partial<Record<AiProviderKey, boolean>> = { anthropic: true, openai: true, deepseek: true }
): { provider: AiProviderKey; model: string; tier: 'opus' | 'routine' } {
  if (escalated || OPUS_ROLES.has(role)) {
    return { provider: 'anthropic', model: process.env.ANTHROPIC_OPUS_MODEL || 'claude-opus-4-6', tier: 'opus' };
  }
  if (CHATGPT_ROLES.has(role) && configured.openai) {
    return { provider: 'openai', model: process.env.OPENAI_MODEL || 'gpt-4o-mini', tier: 'routine' };
  }
  if (!CHATGPT_ROLES.has(role) && configured.deepseek) {
    return { provider: 'deepseek', model: process.env.DEEPSEEK_MODEL || 'deepseek-chat', tier: 'routine' };
  }
  return { provider: 'anthropic', model: process.env.ANTHROPIC_ROUTINE_MODEL || 'claude-haiku-4-5-20251001', tier: 'routine' };
}

export function scrubSecrets(text: string): string {
  return text
    .replace(/0x[0-9a-fA-F]{64}/g, '0x[REDACTED_KEY]')
    .replace(/\b(sk-ant-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{20,})\b/g, '[REDACTED_API_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]');
}

export function estimateProviderCostUsd(provider: AiProviderKey, tier: 'opus' | 'routine', inputTokens: number, outputTokens: number): number {
  const [inRate, outRate] =
    provider === 'anthropic' && tier === 'opus' ? [15 / 1e6, 75 / 1e6]
    : provider === 'openai' ? [0.15 / 1e6, 0.60 / 1e6]
    : provider === 'deepseek' ? [0.14 / 1e6, 0.28 / 1e6]
    : [0.80 / 1e6, 4.0 / 1e6];
  return Number((inputTokens * inRate + outputTokens * outRate).toFixed(6));
}

export async function callDepartmentAdvisor(params: {
  role: AiDepartmentRole; prompt: string; escalated?: boolean;
  keys: Partial<Record<AiProviderKey, string>>;
}): Promise<{ model: string; tier: 'opus' | 'routine'; reply: string; costUsd: number }> {
  const configured = { anthropic: Boolean(params.keys.anthropic), openai: Boolean(params.keys.openai), deepseek: Boolean(params.keys.deepseek) };
  const routed = selectAdvisorModel(params.role, Boolean(params.escalated), configured);
  const apiKey = (params.keys[routed.provider] || '').trim();
  if (!apiKey) throw new Error(`${routed.provider.toUpperCase()} API key is not configured in Render environment.`);
  const system = `${ROLE_INSTRUCTIONS[params.role]} STRICT RULES: Read-only advisor. No private keys, signing, trade execution, code edits, or deployments.`;
  if (routed.provider === 'anthropic') {
    const url = ['https:/', ['api', 'anthropic', 'com'].join('.'), 'v1', 'messages'].join('/');
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: routed.model, max_tokens: 900, system, messages: [{ role: 'user', content: params.prompt }] }) });
    const d = (await r.json()) as { content?: Array<{ text?: string }>; usage?: { input_tokens?: number; output_tokens?: number }; error?: { message?: string } };
    if (!r.ok) throw new Error(d.error?.message || `Anthropic HTTP ${r.status}`);
    return { model: routed.model, tier: routed.tier, reply: (d.content ?? []).map((c) => c.text || '').join('\n').trim() || '(empty)', costUsd: estimateProviderCostUsd('anthropic', routed.tier, d.usage?.input_tokens ?? 400, d.usage?.output_tokens ?? 300) };
  }
  const url = routed.provider === 'openai' ? ['https:/', ['api', 'openai', 'com'].join('.'), 'v1', 'chat', 'completions'].join('/') : ['https:/', ['api', 'deepseek', 'com'].join('.'), 'chat', 'completions'].join('/');
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ model: routed.model, max_tokens: 900, messages: [{ role: 'system', content: system }, { role: 'user', content: params.prompt }] }) });
  const d = (await r.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string } };
  if (!r.ok) throw new Error(d.error?.message || `${routed.provider} HTTP ${r.status}`);
  return { model: routed.model, tier: 'routine', reply: (d.choices?.[0]?.message?.content || '').trim() || '(empty)', costUsd: estimateProviderCostUsd(routed.provider, 'routine', d.usage?.prompt_tokens ?? 400, d.usage?.completion_tokens ?? 300) };
}
