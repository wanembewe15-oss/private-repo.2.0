import { scrubSecrets, type AiDepartmentRole } from './aiOrgRouter.ts';

export interface VektorOrgSnapshot {
  timestamp: number;
  guardEnabled: boolean;
  minNetProfitUsd: number;
  maxGasGwei: number;
  dailyLossCapUsd: number;
  operatorConfigured: boolean;
  opportunityCount: number;
  topOpportunitySummary: string;
  collectorSummary: string;
  aiSpendSummary: string;
  executorsSummary: string;
}

export function buildDepartmentContext(role: AiDepartmentRole, snap: VektorOrgSnapshot): string {
  const base = `Snapshot @ ${new Date(snap.timestamp).toISOString()} | 24/7 Armed: ${snap.guardEnabled} | Operator Configured: ${snap.operatorConfigured}`;
  const sections: Record<AiDepartmentRole, string> = {
    chief_coordinator: `${base}\n- Trading: ${snap.opportunityCount} routes (${snap.topOpportunitySummary})\n- Ops: ${snap.collectorSummary}\n- Finance: ${snap.aiSpendSummary}\n- Executors: ${snap.executorsSummary}`,
    engineering: `${base}\n- Collectors: ${snap.collectorSummary}\n- Executors: ${snap.executorsSummary}`,
    smart_contract: `${base}\n- Deployed Executors: ${snap.executorsSummary}\n- Auto-Sweep Policy: FLAG_AUTO_SWEEP (0x01) mandatory`,
    qa_audit: `${base}\n- Collectors: ${snap.collectorSummary}\n- Guard: minProfit=$${snap.minNetProfitUsd}, maxGas=${snap.maxGasGwei} gwei`,
    security: `${base}\n- Operator Configured: ${snap.operatorConfigured} (owner() key excluded from server)\n- Executors: ${snap.executorsSummary}`,
    trading_strategy: `${base}\n- Active Opportunities (${snap.opportunityCount}): ${snap.topOpportunitySummary}`,
    risk: `${base}\n- Limits: minProfit=$${snap.minNetProfitUsd}, maxGas=${snap.maxGasGwei} gwei, dailyLossCap=$${snap.dailyLossCapUsd}\n- Top Route: ${snap.topOpportunitySummary}`,
    operations: `${base}\n- Collector & RPC Telemetry: ${snap.collectorSummary}`,
    technical_support: `${base}\n- Collector & RPC Telemetry: ${snap.collectorSummary}\n- Guard Armed: ${snap.guardEnabled}`,
    finance: `${base}\n- AI Spend & Budget: ${snap.aiSpendSummary}\n- Guard Min Profit: $${snap.minNetProfitUsd}`,
    compliance: `${base}\n- Scope: Non-custodial flash arbitrage on Base & Arbitrum One; Owner-controlled treasury.`,
    system_ui: `${base}\n- UI Scope: Verify Execute/Simulate/Arm controls respond on touch & click, charts update cleanly, and Real (Live) vs Demo (Paper) modes stay strictly separated.`,
  };
  return scrubSecrets(sections[role]);
}
