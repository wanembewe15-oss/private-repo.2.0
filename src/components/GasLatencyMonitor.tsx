import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  ChainGasThresholds,
  ChainKey,
  ChainTelemetry,
  GasThresholdRule,
} from '../types/arbitrage.ts';
import {
  computeEstimatedGasUsd,
  evaluateChainGasAlerts,
  evaluateSingleChainGasAlert,
} from '../lib/alerts.ts';
import { formatZambiaTime } from '../lib/timezone.ts';

interface GasLatencyMonitorProps {
  chains: ChainTelemetry[];
  loading: boolean;
  onRefresh: () => void;
  gasUnits?: number;
  onChangeGasUnits?: (units: number) => void;
  thresholds?: ChainGasThresholds;
  onChangeThresholds?: (next: ChainGasThresholds) => void;
}

function LatencySparkline({ values }: { values: number[] }) {
  if (values.length < 2) {
    return (
      <span className="text-[11px] font-mono tabular-nums text-slate-400">
        Collecting samples...
      </span>
    );
  }
  const width = 120;
  const height = 28;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);

  const points = values
    .map((v, idx) => {
      const x = (idx / (values.length - 1)) * width;
      const y = height - 3 - ((v - min) / span) * (height - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg width={width} height={height} className="overflow-visible" aria-hidden="true">
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={points}
        className="text-amber-400"
      />
    </svg>
  );
}

export function GasLatencyMonitor({
  chains,
  loading,
  onRefresh,
  gasUnits: controlledGasUnits,
  onChangeGasUnits,
  thresholds: controlledThresholds,
  onChangeThresholds,
}: GasLatencyMonitorProps) {
  const [localGasUnits, setLocalGasUnits] = useState<number>(340000);
  const [localThresholds, setLocalThresholds] = useState<ChainGasThresholds>({});
  const [selectedChain, setSelectedChain] = useState<ChainKey>('arbitrum');

  const gasUnits = controlledGasUnits ?? localGasUnits;
  const setGasUnits = (units: number) => {
    if (onChangeGasUnits) onChangeGasUnits(units);
    else setLocalGasUnits(units);
  };

  const thresholds = controlledThresholds ?? localThresholds;
  const updateThresholds = (next: ChainGasThresholds) => {
    if (onChangeThresholds) onChangeThresholds(next);
    else setLocalThresholds(next);
  };

  const activeChain = chains.find((c) => c.chainId === selectedChain) ?? chains[0];

  const breaches = useMemo(
    () => evaluateChainGasAlerts(chains, thresholds, gasUnits),
    [chains, thresholds, gasUnits]
  );

  const breachByChain = useMemo(() => {
    const map = new Map<ChainKey, (typeof breaches)[number]>();
    for (const b of breaches) map.set(b.chainId, b);
    return map;
  }, [breaches]);

  const activeRule: GasThresholdRule = thresholds[selectedChain] ?? {
    enabled: false,
    maxGwei: null,
    maxTxCostUsd: null,
  };

  const activeChainBreach = activeChain
    ? evaluateSingleChainGasAlert(activeChain, activeRule, gasUnits)
    : null;

  const configuredRuleCount = Object.values(thresholds).filter(
    (r) => r && r.enabled && ((r.maxGwei ?? 0) > 0 || (r.maxTxCostUsd ?? 0) > 0)
  ).length;

  const setChainRule = (chainId: ChainKey, patch: Partial<GasThresholdRule>) => {
    const current = thresholds[chainId] ?? {
      enabled: true,
      maxGwei: null,
      maxTxCostUsd: null,
    };
    const merged: GasThresholdRule = {
      ...current,
      ...patch,
    };
    updateThresholds({
      ...thresholds,
      [chainId]: merged,
    });
  };

  const removeChainRule = (chainId: ChainKey) => {
    const next = { ...thresholds };
    delete next[chainId];
    updateThresholds(next);
  };

  const applyRecommendedCeiling = (chain: ChainTelemetry) => {
    const estUsd = computeEstimatedGasUsd(chain, gasUnits);
    const maxGwei = Number(Math.max(0.005, chain.totalGasGwei * 1.15).toFixed(4));
    const maxTxCostUsd = Number(Math.max(0.001, estUsd * 1.15).toFixed(4));
    updateThresholds({
      ...thresholds,
      [chain.chainId]: {
        enabled: true,
        maxGwei,
        maxTxCostUsd,
      },
    });
  };

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Real-Time Gas Fees &amp; RPC Latency Telemetry
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Direct JSON-RPC measurements across 7 EVM networks (`eth_blockNumber`, `eth_gasPrice`, `eth_maxPriorityFeePerGas`) with custom per-chain fee threshold alerts.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor="gas-units-select" className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
              Tx Complexity:
            </label>
            <select
              id="gas-units-select"
              value={gasUnits}
              onChange={(e) => setGasUnits(Number(e.target.value))}
              className="px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
            >
              <option value={220000}>220,000 gas (2-hop)</option>
              <option value={340000}>340,000 gas (Flash + 2 swaps)</option>
              <option value={520000}>520,000 gas (Triangular 3-hop)</option>
            </select>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Probe RPCs</span>
          </button>
        </div>
      </div>

      {/* Visual Alert Banner when Custom Gas Thresholds are Exceeded */}
      {breaches.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-500/10 dark:bg-red-950/35 px-4 py-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-red-700 dark:text-red-300">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-500" />
              <span>
                Gas Fee Alert: {breaches.length}{' '}
                {breaches.length === 1 ? 'network exceeds' : 'networks exceed'} your custom ceiling
              </span>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-red-600/90 dark:text-red-300/80">
              Evaluated at {gasUnits.toLocaleString()} gas units
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {breaches.map((b) => (
              <div
                key={b.chainId}
                className="flex items-center justify-between gap-3 rounded-md border border-red-500/30 bg-white/80 dark:bg-[#0D121D]/90 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    {b.chainName}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-red-600 dark:text-red-400 truncate">
                    {b.reasons.join(' · ')}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setSelectedChain(b.chainId)}
                    className="px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Edit Limit
                  </button>
                  <button
                    type="button"
                    onClick={() => setChainRule(b.chainId, { enabled: false })}
                    title="Mute alert rule for this chain"
                    className="p-1 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <BellOff className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Multi-Chain Telemetry Grid */}
      <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Network</th>
                <th className="py-3 px-3 text-right">Head Block</th>
                <th className="py-3 px-3 text-right">Total Gas (Base+Tip)</th>
                <th className="py-3 px-3 text-right">L1 Data Fee</th>
                <th className="py-3 px-3 text-right">Est. Tx Cost</th>
                <th className="py-3 px-3">Gas Threshold</th>
                <th className="py-3 px-3 text-right">RPC Latency</th>
                <th className="py-3 px-3">Trend</th>
                <th className="py-3 px-4">Node Health</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
              {chains.map((chain) => {
                const estUsd = computeEstimatedGasUsd(chain, gasUnits);
                const isSelected = chain.chainId === selectedChain;
                const rule = thresholds[chain.chainId];
                const breach = breachByChain.get(chain.chainId);
                const hasActiveLimit =
                  Boolean(rule?.enabled) &&
                  ((rule?.maxGwei ?? 0) > 0 || (rule?.maxTxCostUsd ?? 0) > 0);

                return (
                  <tr
                    key={chain.chainId}
                    onClick={() => setSelectedChain(chain.chainId)}
                    className={`h-12 cursor-pointer transition-colors ${
                      breach
                        ? 'bg-red-500/8 dark:bg-red-950/25 border-l-2 border-l-red-500 hover:bg-red-500/12'
                        : isSelected
                          ? 'bg-amber-50/80 dark:bg-amber-500/10 border-l-2 border-l-amber-400'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                        {breach && (
                          <AlertTriangle
                            className="w-3.5 h-3.5 text-red-500 shrink-0"
                            aria-label="Threshold exceeded"
                          />
                        )}
                        <span>{chain.name}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                        {chain.rpcEndpoint} · ${chain.nativePriceUsd.toLocaleString()} {chain.nativeSymbol}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {chain.blockNumber > 0 ? `#${chain.blockNumber.toLocaleString()}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div
                        className={
                          breach?.exceededGwei
                            ? 'font-semibold text-red-600 dark:text-red-400'
                            : 'text-slate-700 dark:text-slate-300'
                        }
                      >
                        {chain.totalGasGwei.toFixed(3)} Gwei
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {chain.baseFeeGwei.toFixed(3)} + {chain.priorityFeeGwei.toFixed(3)}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {chain.isL2 ? `$${chain.l1DataFeeUsd.toFixed(4)}` : 'N/A'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                        breach?.exceededUsd
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      ${estUsd.toFixed(4)}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {breach ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-red-500/40 bg-red-500/15 text-[11px] font-mono font-semibold text-red-600 dark:text-red-300">
                          <AlertTriangle className="w-3 h-3" />
                          <span>
                            EXCEEDED
                            {breach.exceededGwei && breach.maxGwei
                              ? ` (${chain.totalGasGwei.toFixed(2)}/${breach.maxGwei} Gwei)`
                              : breach.maxTxCostUsd
                                ? ` ($${estUsd.toFixed(3)}/$${breach.maxTxCostUsd})`
                                : ''}
                          </span>
                        </span>
                      ) : hasActiveLimit ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-[11px] font-mono text-emerald-700 dark:text-emerald-300">
                          <Bell className="w-3 h-3" />
                          <span>
                            {rule?.maxGwei ? `≤${rule.maxGwei} Gwei` : ''}
                            {rule?.maxGwei && rule?.maxTxCostUsd ? ' · ' : ''}
                            {rule?.maxTxCostUsd ? `≤$${rule.maxTxCostUsd}` : ''}
                          </span>
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400 hover:text-amber-400">
                          Set threshold →
                        </span>
                      )}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                        chain.rpcLatencyMs === 0
                          ? 'text-red-500'
                          : chain.rpcLatencyMs <= 250
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : chain.rpcLatencyMs <= 700
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {chain.rpcLatencyMs > 0 ? `${chain.rpcLatencyMs} ms` : 'Timeout'}
                    </td>
                    <td className="py-2.5 px-3">
                      <LatencySparkline values={chain.history.map((h) => h.latencyMs)} />
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      {chain.rpcStatus === 'healthy' ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Healthy</span>
                        </span>
                      ) : chain.rpcStatus === 'degraded' ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>High Latency</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400 font-medium">
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Offline</span>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Custom Per-Chain Gas Fee Threshold Configurator */}
      {activeChain && (
        <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-amber-400" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Custom Gas Fee Thresholds · {activeChain.name}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Configure per-chain Gwei or USD cost alerts ({configuredRuleCount} active{' '}
                  {configuredRuleCount === 1 ? 'rule' : 'rules'} · {breaches.length} breaching).
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => applyRecommendedCeiling(activeChain)}
                className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Use Current +15%
              </button>
              {thresholds[activeChain.chainId] && (
                <button
                  type="button"
                  onClick={() => removeChainRule(activeChain.chainId)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-3">
              <label
                htmlFor="threshold-chain-select"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                Target Network
              </label>
              <select
                id="threshold-chain-select"
                value={activeChain.chainId}
                onChange={(e) => setSelectedChain(e.target.value as ChainKey)}
                className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
              >
                {chains.map((c) => (
                  <option key={c.chainId} value={c.chainId}>
                    {c.name} ({c.totalGasGwei.toFixed(3)} Gwei)
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <label
                htmlFor="threshold-max-gwei"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                Max Total Gas (Gwei)
              </label>
              <input
                id="threshold-max-gwei"
                type="number"
                step="0.001"
                min="0"
                placeholder={`Current: ${activeChain.totalGasGwei.toFixed(3)}`}
                value={activeRule.maxGwei ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  const parsed = val === '' ? null : Number(val);
                  setChainRule(activeChain.chainId, {
                    enabled: parsed !== null || (activeRule.maxTxCostUsd ?? null) !== null ? true : activeRule.enabled,
                    maxGwei: parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null,
                  });
                }}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
            </div>

            <div className="md:col-span-3">
              <label
                htmlFor="threshold-max-usd"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                Max Est. Tx Cost ($ USD)
              </label>
              <input
                id="threshold-max-usd"
                type="number"
                step="0.001"
                min="0"
                placeholder={`Current: $${computeEstimatedGasUsd(activeChain, gasUnits).toFixed(4)}`}
                value={activeRule.maxTxCostUsd ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  const parsed = val === '' ? null : Number(val);
                  setChainRule(activeChain.chainId, {
                    enabled: parsed !== null || (activeRule.maxGwei ?? null) !== null ? true : activeRule.enabled,
                    maxTxCostUsd: parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null,
                  });
                }}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
            </div>

            <div className="md:col-span-3 flex items-center justify-between gap-3 px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17]">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeRule.enabled}
                  onChange={(e) =>
                    setChainRule(activeChain.chainId, { enabled: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-amber-500 accent-amber-400 focus:ring-amber-400"
                />
                <span>Alert Active</span>
              </label>
              <span
                className={`text-[11px] font-mono font-semibold ${
                  activeChainBreach
                    ? 'text-red-600 dark:text-red-400'
                    : activeRule.enabled &&
                        ((activeRule.maxGwei ?? 0) > 0 || (activeRule.maxTxCostUsd ?? 0) > 0)
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-400'
                }`}
              >
                {activeChainBreach
                  ? 'EXCEEDED'
                  : activeRule.enabled &&
                      ((activeRule.maxGwei ?? 0) > 0 || (activeRule.maxTxCostUsd ?? 0) > 0)
                    ? 'WITHIN LIMIT'
                    : 'OFF'}
              </span>
            </div>
          </div>

          {chains.some((c) => {
            const r = thresholds[c.chainId];
            return r && r.enabled && ((r.maxGwei ?? 0) > 0 || (r.maxTxCostUsd ?? 0) > 0);
          }) && (
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center gap-2 text-[11px]">
              <span className="text-slate-500 dark:text-slate-400 font-medium">
                Active chain limits:
              </span>
              {chains.map((c) => {
                const r = thresholds[c.chainId];
                if (!r || !r.enabled || ((r.maxGwei ?? 0) <= 0 && (r.maxTxCostUsd ?? 0) <= 0)) {
                  return null;
                }
                const isBreaching = breachByChain.has(c.chainId);
                return (
                  <button
                    key={c.chainId}
                    type="button"
                    onClick={() => setSelectedChain(c.chainId)}
                    className={`px-2 py-1 rounded border font-mono transition-colors cursor-pointer ${
                      isBreaching
                        ? 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-300'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300 hover:border-amber-400/50'
                    }`}
                  >
                    {c.shortName}:{' '}
                    {[
                      r.maxGwei ? `${r.maxGwei} Gwei` : null,
                      r.maxTxCostUsd ? `$${r.maxTxCostUsd}` : null,
                    ]
                      .filter(Boolean)
                      .join(' / ')}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Selected Chain Latency & Inclusion Budget Analysis */}
      {activeChain && (
        <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 grid grid-cols-1 md:grid-cols-3 gap-6">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <Activity className="w-3.5 h-3.5 text-amber-400" />
              <span>Inclusion Budget · {activeChain.name}</span>
            </div>
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1.5">
              Measured Round-Trip: {activeChain.rpcLatencyMs} ms
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              {activeChain.chainId === 'arbitrum'
                ? 'Arbitrum sequences blocks every ~250 ms. Public RPC round-trip above 200 ms risks missing single-block backruns; co-located sequencer feeds are advised for sub-block races.'
                : activeChain.chainId === 'ethereum'
                  ? 'Ethereum 12-second slots provide generous simulation headroom for Flashbots bundle construction before slot cutoff.'
                  : '2-second L2/sidechain block cadence provides balanced latency margin for cross-DEX arbitrage execution.'}
            </p>
          </div>

          <div className="space-y-2 text-xs">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Break-Even Spread Required (at $25,000 borrow)
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500 dark:text-slate-400">Gas Cost ({gasUnits.toLocaleString()} units)</span>
              <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                ${computeEstimatedGasUsd(activeChain, gasUnits).toFixed(4)}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500 dark:text-slate-400">Gas in Basis Points</span>
              <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {((computeEstimatedGasUsd(activeChain, gasUnits) / 25000) * 10000).toFixed(2)} bps
              </span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-slate-500 dark:text-slate-400">Min Spread w/ 0.05% + 0.30% Fees</span>
              <span className="font-mono tabular-nums font-semibold text-amber-600 dark:text-amber-300">
                {(35 + (computeEstimatedGasUsd(activeChain, gasUnits) / 25000) * 10000).toFixed(2)} bps
              </span>
            </div>
          </div>

          <div className="space-y-2 text-xs">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Recent Measured Samples ({activeChain.history.length})
            </div>
            <div className="max-h-24 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums text-[11px]">
              {activeChain.history
                .slice()
                .reverse()
                .slice(0, 5)
                .map((s, idx) => (
                  <div key={`${s.timestamp}-${idx}`} className="py-1 flex justify-between text-slate-600 dark:text-slate-400">
                    <span>{formatZambiaTime(s.timestamp)}</span>
                    <span>{s.gasGwei.toFixed(3)} Gwei</span>
                    <span>{s.latencyMs} ms</span>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
