export type AiDepartmentRole =
  | 'chief_coordinator' | 'engineering' | 'smart_contract' | 'qa_audit'
  | 'security' | 'trading_strategy' | 'risk' | 'operations'
  | 'technical_support' | 'finance' | 'compliance' | 'system_ui';

export type AiProviderKey = 'anthropic' | 'openai' | 'deepseek' | 'gemini' | 'groq';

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
  const highStakes = escalated || OPUS_ROLES.has(role);
  if (highStakes && configured.anthropic) {
    return { provider: 'anthropic', model: process.env.ANTHROPIC_OPUS_MODEL || 'claude-opus-4-6', tier: 'opus' };
  }
  if (!highStakes && CHATGPT_ROLES.has(role) && configured.openai) {
    return { provider: 'openai', model: process.env.OPENAI_MODEL || 'gpt-4o-mini', tier: 'routine' };
  }
  if (!highStakes && !CHATGPT_ROLES.has(role) && configured.deepseek) {
    return { provider: 'deepseek', model: process.env.DEEPSEEK_MODEL || 'deepseek-chat', tier: 'routine' };
  }
  if (!highStakes && !CHATGPT_ROLES.has(role) && configured.groq) {
    return { provider: 'groq', model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile', tier: 'routine' };
  }
  if (configured.gemini) {
    return {
      provider: 'gemini',
      model: highStakes ? (process.env.GEMINI_PRO_MODEL || 'gemini-2.5-pro') : (process.env.GEMINI_FLASH_MODEL || 'gemini-2.5-flash'),
      tier: highStakes ? 'opus' : 'routine',
    };
  }
  if (configured.groq) {
    return { provider: 'groq', model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile', tier: highStakes ? 'opus' : 'routine' };
  }
  return {
    provider: 'anthropic',
    model: highStakes ? (process.env.ANTHROPIC_OPUS_MODEL || 'claude-opus-4-6') : (process.env.ANTHROPIC_ROUTINE_MODEL || 'claude-haiku-4-5-20251001'),
    tier: highStakes ? 'opus' : 'routine',
  };
}

export function scrubSecrets(text: string): string {
  return text
    .replace(/0x[0-9a-fA-F]{64}/g, '0x[REDACTED_KEY]')
    .replace(/\b(sk-ant-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|AQ\.[0-9A-Za-z._-]{20,}|gsk_[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_API_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]');
}

export function estimateProviderCostUsd(provider: AiProviderKey, tier: 'opus' | 'routine', inputTokens: number, outputTokens: number): number {
  if (provider === 'gemini' || provider === 'groq') return 0;
  const [inRate, outRate] =
    provider === 'anthropic' && tier === 'opus' ? [15 / 1e6, 75 / 1e6]
    : provider === 'openai' ? [0.15 / 1e6, 0.60 / 1e6]
    : provider === 'deepseek' ? [0.14 / 1e6, 0.28 / 1e6]
    : [0.80 / 1e6, 4.0 / 1e6];
  return Number((inputTokens * inRate + outputTokens * outRate).toFixed(6));
}

export async function callDepartmentAdvisor(params: {
  role: AiDepartmentRole; prompt: string; escalated?: boolean; image?: { mime: string; data: string };
  keys: Partial<Record<AiProviderKey, string>>;
}): Promise<{ model: string; tier: 'opus' | 'routine'; reply: string; costUsd: number }> {
  const configured = {
    anthropic: Boolean(params.keys.anthropic?.trim()), openai: Boolean(params.keys.openai?.trim()),
    deepseek: Boolean(params.keys.deepseek?.trim()), gemini: Boolean(params.keys.gemini?.trim()), groq: Boolean(params.keys.groq?.trim()),
  };
  const routed = selectAdvisorModel(params.role, Boolean(params.escalated), configured);
  const apiKey = (params.keys[routed.provider] || '').trim();
  if (!apiKey) throw new Error('No AI provider key configured. Add free GEMINI_API_KEY or GROQ_API_KEY in Render Environment.');
  const STYLE = 'RESPONSE STYLE: Plain text only. No tables, no headings, no HTML tags, no emojis. Format: first line "Verdict: <one sentence>". Then at most 5 short bullets starting with "- ". Then one line "Next step: <one action>". Keep it under 150 words unless the user asks for detail. Use only facts from the provided context; if something is unknown, say so.';
  const system = `${ROLE_INSTRUCTIONS[params.role]} ${STYLE} STRICT RULES: Read-only advisor. No private keys, signing, trade execution, code edits, or deployments.`;
  const img = params.image;
  if (img) {
    if (!/^image\/(png|jpeg|webp)$/.test(img.mime)) throw new Error('Unsupported image type. Use PNG, JPEG or WebP.');
    if (img.data.length > 600000) throw new Error('Image is too large. Use a smaller screenshot.');
    if (routed.provider === 'groq' && process.env.GROQ_VISION_MODEL?.trim()) routed.model = process.env.GROQ_VISION_MODEL.trim();
    if (routed.provider === 'deepseek' || (routed.provider === 'groq' && routed.model.startsWith('openai/gpt-oss'))) {
      throw new Error(`The selected advisor model (${routed.model}) cannot read images. Remove the picture or use a vision-capable model.`);
    }
  }
  const openAiUserContent: string | Array<Record<string, unknown>> = img ? [{ type: 'text', text: params.prompt }, { type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.data}` } }] : params.prompt;
  const anthropicUserContent: string | Array<Record<string, unknown>> = img ? [{ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.data } }, { type: 'text', text: params.prompt }] : params.prompt;
  const vertexParts: Array<Record<string, unknown>> = img ? [{ text: params.prompt }, { inlineData: { mimeType: img.mime, data: img.data } }] : [{ text: params.prompt }];
  if (routed.provider === 'anthropic') {
    const url = ['https:/', ['api', 'anthropic', 'com'].join('.'), 'v1', 'messages'].join('/');
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: routed.model, max_tokens: 900, system, messages: [{ role: 'user', content: anthropicUserContent }] }) });
    const d = (await r.json()) as { content?: Array<{ text?: string }>; usage?: { input_tokens?: number; output_tokens?: number }; error?: { message?: string } };
    if (!r.ok) throw new Error(d.error?.message || `Anthropic HTTP ${r.status}`);
    return { model: routed.model, tier: routed.tier, reply: (d.content ?? []).map((c) => c.text || '').join('\n').trim() || '(empty)', costUsd: estimateProviderCostUsd('anthropic', routed.tier, d.usage?.input_tokens ?? 400, d.usage?.output_tokens ?? 300) };
  }
  if (routed.provider === 'gemini' && apiKey.startsWith('AQ.')) {
    const vUrl = `${['https:/', ['aiplatform', 'googleapis', 'com'].join('.'), 'v1', 'publishers', 'google', 'models', `${routed.model}:generateContent`].join('/')}?key=${encodeURIComponent(apiKey)}`;
    const vr = await fetch(vUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: vertexParts }], generationConfig: { maxOutputTokens: 900 } }) });
    const vd = (await vr.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>; error?: { message?: string } };
    if (!vr.ok) throw new Error(vd.error?.message || `Vertex Gemini HTTP ${vr.status}`);
    const reply = (vd.candidates?.[0]?.content?.parts ?? []).map((pt) => pt.text || '').join('\n').trim() || '(empty)';
    return { model: routed.model, tier: routed.tier, reply, costUsd: 0 };
  }
  const url =
    routed.provider === 'openai' ? ['https:/', ['api', 'openai', 'com'].join('.'), 'v1', 'chat', 'completions'].join('/')
    : routed.provider === 'deepseek' ? ['https:/', ['api', 'deepseek', 'com'].join('.'), 'chat', 'completions'].join('/')
    : routed.provider === 'groq' ? ['https:/', ['api', 'groq', 'com'].join('.'), 'openai', 'v1', 'chat', 'completions'].join('/')
    : ['https:/', ['generativelanguage', 'googleapis', 'com'].join('.'), 'v1beta', 'openai', 'chat', 'completions'].join('/');
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ model: routed.model, max_tokens: 900, messages: [{ role: 'system', content: system }, { role: 'user', content: openAiUserContent }] }) });
  const d = (await r.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string } };
  if (!r.ok) throw new Error(d.error?.message || `${routed.provider} HTTP ${r.status}`);
  return { model: routed.model, tier: routed.tier, reply: (d.choices?.[0]?.message?.content || '').trim() || '(empty)', costUsd: estimateProviderCostUsd(routed.provider, routed.tier, d.usage?.prompt_tokens ?? 400, d.usage?.completion_tokens ?? 300) };
}
