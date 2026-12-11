import type {
  ArbitrageOpportunity,
  ChainGasThresholds,
  ChainKey,
  ChainTelemetry,
  GasThresholdBreach,
  GasThresholdRule,
  ProfitAlertConfig,
  ProfitAlertEvent,
} from '../types/arbitrage.ts';

export const DEFAULT_PROFIT_ALERT_CONFIG: ProfitAlertConfig = {
  enabled: true,
  minNetProfitUsd: 5,
  minSpreadBps: 15,
  minLiquidityUsd: 25_000,
  liveDexOnly: true,
  chains: [],
  soundEnabled: false,
  browserNotifications: false,
};

export function computeEstimatedGasUsd(chain: ChainTelemetry, gasUnits: number): number {
  const safeUnits = Number.isFinite(gasUnits) && gasUnits > 0 ? gasUnits : 340_000;
  const execEth = chain.totalGasGwei * 1e-9 * safeUnits;
  return execEth * chain.nativePriceUsd + chain.l1DataFeeUsd;
}

export function evaluateSingleChainGasAlert(
  chain: ChainTelemetry,
  rule: GasThresholdRule | undefined,
  gasUnits: number
): GasThresholdBreach | null {
  if (!rule || !rule.enabled) return null;

  const estTxCostUsd = computeEstimatedGasUsd(chain, gasUnits);
  const maxGwei =
    typeof rule.maxGwei === 'number' && Number.isFinite(rule.maxGwei) && rule.maxGwei > 0
      ? rule.maxGwei
      : null;
  const maxTxCostUsd =
    typeof rule.maxTxCostUsd === 'number' && Number.isFinite(rule.maxTxCostUsd) && rule.maxTxCostUsd > 0
      ? rule.maxTxCostUsd
      : null;

  if (maxGwei === null && maxTxCostUsd === null) return null;

  const exceededGwei = maxGwei !== null && chain.totalGasGwei > maxGwei;
  const exceededUsd = maxTxCostUsd !== null && estTxCostUsd > maxTxCostUsd;

  if (!exceededGwei && !exceededUsd) return null;

  const reasons: string[] = [];
  if (exceededGwei && maxGwei !== null) {
    reasons.push(
      `Gas ${chain.totalGasGwei.toFixed(3)} Gwei exceeds ${maxGwei.toFixed(3)} Gwei limit`
    );
  }
  if (exceededUsd && maxTxCostUsd !== null) {
    reasons.push(
      `Est. tx cost $${estTxCostUsd.toFixed(4)} exceeds $${maxTxCostUsd.toFixed(4)} limit`
    );
  }

  return {
    chainId: chain.chainId,
    chainName: chain.name,
    shortName: chain.shortName,
    totalGasGwei: chain.totalGasGwei,
    maxGwei,
    estTxCostUsd,
    maxTxCostUsd,
    exceededGwei,
    exceededUsd,
    reasons,
  };
}

export function evaluateChainGasAlerts(
  chains: ChainTelemetry[],
  thresholds: ChainGasThresholds,
  gasUnits: number
): GasThresholdBreach[] {
  const breaches: GasThresholdBreach[] = [];
  for (const chain of chains) {
    const breach = evaluateSingleChainGasAlert(chain, thresholds[chain.chainId], gasUnits);
    if (breach) breaches.push(breach);
  }
  return breaches;
}

export function matchesProfitAlertRule(
  opp: ArbitrageOpportunity,
  config: ProfitAlertConfig
): boolean {
  if (!config.enabled) return false;
  if (opp.dataSource === 'demo') return false;
  if (config.liveDexOnly && opp.dataSource !== 'live_dex') return false;
  if (opp.status === 'gas_unprofitable' || opp.status === 'slippage_risk' || opp.status === 'low_liquidity') {
    return false;
  }
  if (config.chains.length > 0 && !config.chains.includes(opp.chainId)) return false;

  const minNet = Number.isFinite(config.minNetProfitUsd) ? config.minNetProfitUsd : 0;
  const minSpread = Number.isFinite(config.minSpreadBps) ? config.minSpreadBps : 0;
  const minLiq = Number.isFinite(config.minLiquidityUsd) ? config.minLiquidityUsd : 0;

  if (opp.netProfitUsd <= 0 || opp.netProfitUsd < minNet) return false;
  if (opp.grossSpreadBps < minSpread) return false;
  const floorLiq = Math.min(opp.buyLiquidityUsd, opp.sellLiquidityUsd);
  if (floorLiq < minLiq) return false;

  return true;
}

export function findMatchingProfitableOpportunities(
  opportunities: ArbitrageOpportunity[],
  config: ProfitAlertConfig
): ArbitrageOpportunity[] {
  return opportunities
    .filter((opp) => matchesProfitAlertRule(opp, config))
    .slice()
    .sort((a, b) => b.netProfitUsd - a.netProfitUsd);
}

const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_ALERT_HISTORY = 40;

export function reconcileProfitAlertHistory(params: {
  matches: ArbitrageOpportunity[];
  existingHistory: ProfitAlertEvent[];
  now?: number;
  cooldownMs?: number;
}): {
  nextHistory: ProfitAlertEvent[];
  newlyTriggered: ProfitAlertEvent[];
} {
  const now = params.now ?? Date.now();
  const cooldownMs = params.cooldownMs ?? ALERT_COOLDOWN_MS;
  const newlyTriggered: ProfitAlertEvent[] = [];

  // Map most recent triggered alert per opportunityId
  const latestByOpp = new Map<string, ProfitAlertEvent>();
  for (const evt of params.existingHistory) {
    const prev = latestByOpp.get(evt.opportunityId);
    if (!prev || evt.triggeredAt > prev.triggeredAt) {
      latestByOpp.set(evt.opportunityId, evt);
    }
  }

  for (const opp of params.matches) {
    const prev = latestByOpp.get(opp.id);
    const cooledDown = !prev || now - prev.triggeredAt >= cooldownMs;
    const profitJumpedSignificantly =
      Boolean(prev) && prev!.netProfitUsd > 0 && opp.netProfitUsd >= prev!.netProfitUsd * 1.25;

    if (cooledDown || profitJumpedSignificantly) {
      const evt: ProfitAlertEvent = {
        id: `${opp.id}:${now}`,
        opportunityId: opp.id,
        chainId: opp.chainId,
        chainName: opp.chainName,
        pair: opp.pair,
        buyDex: opp.buyDex,
        sellDex: opp.sellDex,
        netProfitUsd: opp.netProfitUsd,
        grossSpreadBps: opp.grossSpreadBps,
        optimalBorrowUsd: opp.optimalBorrowUsd,
        dataSource: opp.dataSource,
        triggeredAt: now,
        acknowledged: false,
      };
      newlyTriggered.push(evt);
    }
  }

  const nextHistory = [...newlyTriggered, ...params.existingHistory]
    .sort((a, b) => b.triggeredAt - a.triggeredAt)
    .slice(0, MAX_ALERT_HISTORY);

  return { nextHistory, newlyTriggered };
}

export function sanitizeProfitAlertConfig(raw: unknown): ProfitAlertConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_PROFIT_ALERT_CONFIG;
  const obj = raw as Record<string, unknown>;
  const validChains = Array.isArray(obj.chains)
    ? obj.chains.filter((c): c is ChainKey => typeof c === 'string')
    : [];

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_PROFIT_ALERT_CONFIG.enabled,
    minNetProfitUsd:
      typeof obj.minNetProfitUsd === 'number' && Number.isFinite(obj.minNetProfitUsd) && obj.minNetProfitUsd >= 0
        ? obj.minNetProfitUsd
        : DEFAULT_PROFIT_ALERT_CONFIG.minNetProfitUsd,
    minSpreadBps:
      typeof obj.minSpreadBps === 'number' && Number.isFinite(obj.minSpreadBps) && obj.minSpreadBps >= 0
        ? obj.minSpreadBps
        : DEFAULT_PROFIT_ALERT_CONFIG.minSpreadBps,
    minLiquidityUsd:
      typeof obj.minLiquidityUsd === 'number' && Number.isFinite(obj.minLiquidityUsd) && obj.minLiquidityUsd >= 0
        ? obj.minLiquidityUsd
        : DEFAULT_PROFIT_ALERT_CONFIG.minLiquidityUsd,
    liveDexOnly:
      typeof obj.liveDexOnly === 'boolean' ? obj.liveDexOnly : DEFAULT_PROFIT_ALERT_CONFIG.liveDexOnly,
    chains: validChains,
    soundEnabled:
      typeof obj.soundEnabled === 'boolean' ? obj.soundEnabled : DEFAULT_PROFIT_ALERT_CONFIG.soundEnabled,
    browserNotifications:
      typeof obj.browserNotifications === 'boolean'
        ? obj.browserNotifications
        : DEFAULT_PROFIT_ALERT_CONFIG.browserNotifications,
  };
}

export function playAlertChime(kind: 'profit' | 'gas' = 'profit'): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs = kind === 'profit' ? [587.33, 880] : [440, 349.23];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.19);
    });
  } catch {
    // Ignore audio context restrictions
  }
}
