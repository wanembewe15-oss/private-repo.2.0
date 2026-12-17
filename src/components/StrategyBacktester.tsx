import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, Play } from 'lucide-react';
import type {
  BacktestRequest,
  BacktestResult,
  BacktestCostModel,
  BacktestStrategyType,
  BacktestTradeRecord,
  ChainKey,
  ContractExecutionRecord,
  DryRunLedgerSummary,
  FlashLoanProviderKey,
} from '../types/arbitrage.ts';
import { formatZambiaShortDate } from '../lib/timezone.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { authFetch } from '../utils/wallet.ts';
import { summarizeBottleneckStats } from '../utils/bottleneckTagger.ts';
import {
  DEFAULT_BACKTEST_COST_MODEL,
  getBacktestCostStatus,
  turnAllBacktestCostsOn,
} from '../utils/backtestCostModel.ts';

interface StrategyBacktesterProps {
  initialConfig: Partial<BacktestRequest> | null;
  executions: ContractExecutionRecord[];
  dryRunLedger: DryRunLedgerSummary;
  isAuthenticated?: boolean;
  onRequestAuth?: () => void;
}

interface BacktestRunSnapshot {
  id: string;
  label: string;
  netPnlUsd: number;
  winRatePct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
}

const ALL_CHAINS: Array<{ key: ChainKey; label: string }> = [
  { key: 'ethereum', label: 'Ethereum' },
  { key: 'arbitrum', label: 'Arbitrum' },
  { key: 'base', label: 'Base' },
  { key: 'optimism', label: 'Optimism' },
  { key: 'polygon', label: 'Polygon' },
  { key: 'bsc', label: 'BSC' },
  { key: 'avalanche', label: 'Avalanche' },
];

const QUICK_PAIRS = ['WETH/USDC', 'ARB/USDC', 'WBTC/USDC', 'OP/USDC', 'AERO/USDC'];

function buildCostModel(
  toggles: readonly boolean[],
  model: BacktestCostModel
): BacktestCostModel {
  return {
    failedTxGasPct: toggles[0] ? model.failedTxGasPct : 0,
    competitionRatePct: toggles[1] ? model.competitionRatePct : 0,
    latencyDriftBps: toggles[2] ? model.latencyDriftBps : 0,
    peakPriorityFeeMultiplier: toggles[3] ? model.peakPriorityFeeMultiplier : 1,
  };
}

export function StrategyBacktester({
  initialConfig,
  executions,
  dryRunLedger,
  isAuthenticated = true,
  onRequestAuth,
}: StrategyBacktesterProps) {
  const [chains, setChains] = useState<ChainKey[]>(['arbitrum', 'base']);
  const [pair, setPair] = useState<string>('WETH/USDC');
  const [strategyType, setStrategyType] = useState<BacktestStrategyType>('cross_dex_spatial');
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [savedPresets, setSavedPresets] = useState<Array<{ id: string; label: string; config: Partial<BacktestRequest> }>>(() => {
    try { return JSON.parse(localStorage.getItem('vektor_imported_presets') || '[]'); } catch { return []; }
  });
  const [lookbackDays, setLookbackDays] = useState<7 | 30 | 90>(30);
  const [maxBorrowUsd, setMaxBorrowUsd] = useState<number>(50000);
  const [minNetProfitUsd, setMinNetProfitUsd] = useState<number>(12);
  const [maxSlippageBps, setMaxSlippageBps] = useState<number>(25);
  const [gasCeilingGwei, setGasCeilingGwei] = useState<number>(35);
  const [executionLatencyMs, setExecutionLatencyMs] = useState<number>(160);
  const [flashLoanProvider, setFlashLoanProvider] = useState<FlashLoanProviderKey>('balancer_v2');

  const [result, setResult] = useState<BacktestResult | null>(null);
  const [runHistory, setRunHistory] = useState<BacktestRunSnapshot[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [costNotice, setCostNotice] = useState<string | null>(null);
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | BacktestTradeRecord['outcome']>('all');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoveredBarId, setHoveredBarId] = useState<string | null>(null);
  const [costs, setCosts] = useState<[boolean, boolean, boolean, boolean]>([
    false,
    false,
    true,
    true,
  ]);
  const [costModel, setCostModel] = useState<BacktestCostModel>(DEFAULT_BACKTEST_COST_MODEL);
  const [empiricalRatesApplied, setEmpiricalRatesApplied] = useState(false);

  const empiricalStats = useMemo(() => summarizeBottleneckStats(executions), [executions]);
  const empiricalFailureRate = useMemo(() => {
    const settled = executions.filter(
      (trade) => trade.status !== 'waiting' && trade.mode !== 'queued'
    );
    if (settled.length > 0) {
      return Number(
        ((settled.filter((trade) => trade.status === 'failed').length / settled.length) * 100).toFixed(2)
      );
    }
    return dryRunLedger.dryRunCount > 0
      ? Number(((dryRunLedger.revertedCount / dryRunLedger.dryRunCount) * 100).toFixed(2))
      : 0;
  }, [executions, dryRunLedger.dryRunCount, dryRunLedger.revertedCount]);

  const empiricalLatencyDriftBps = useMemo(() => {
    const observations = executions.flatMap((trade) => {
      if (
        trade.borrowUsd <= 0 ||
        typeof trade.expectedSlippageUsd !== 'number' ||
        typeof trade.actualSlippageUsd !== 'number'
      ) {
        return [];
      }
      return [Math.max(0, ((trade.actualSlippageUsd - trade.expectedSlippageUsd) / trade.borrowUsd) * 10_000)];
    });
    return observations.length > 0
      ? Number((observations.reduce((total, value) => total + value, 0) / observations.length).toFixed(2))
      : DEFAULT_BACKTEST_COST_MODEL.latencyDriftBps;
  }, [executions]);

  const empiricalPriorityFeeMultiplier = useMemo(() => {
    const observations = executions.flatMap((trade) =>
      typeof trade.estimatedGasUsd === 'number' &&
      trade.estimatedGasUsd > 0 &&
      typeof trade.gasPaidUsd === 'number' &&
      trade.gasPaidUsd > 0
        ? [trade.gasPaidUsd / trade.estimatedGasUsd]
        : []
    );
    return observations.length > 0
      ? Math.min(
          10,
          Math.max(
            1,
            Number((observations.reduce((total, value) => total + value, 0) / observations.length).toFixed(2))
          )
        )
      : DEFAULT_BACKTEST_COST_MODEL.peakPriorityFeeMultiplier;
  }, [executions]);

  const activeCostModel = useMemo(
    () => buildCostModel(costs, costModel),
    [costs, costModel]
  );

  const costStatus = useMemo(
    () => getBacktestCostStatus(costs, costModel),
    [costs, costModel]
  );

  useEffect(() => {
    if (!initialConfig) return;
    if (initialConfig.chains && initialConfig.chains.length > 0) setChains(initialConfig.chains);
    if (initialConfig.pair) setPair(initialConfig.pair);
    if (initialConfig.strategyType) setStrategyType(initialConfig.strategyType);
    if (initialConfig.maxBorrowUsd) setMaxBorrowUsd(initialConfig.maxBorrowUsd);
    if (initialConfig.minNetProfitUsd !== undefined) setMinNetProfitUsd(initialConfig.minNetProfitUsd);
    if (initialConfig.maxSlippageBps) setMaxSlippageBps(initialConfig.maxSlippageBps);
    if (initialConfig.gasCeilingGwei) setGasCeilingGwei(initialConfig.gasCeilingGwei);
    if (initialConfig.flashLoanProvider) setFlashLoanProvider(initialConfig.flashLoanProvider);
    const chainTag = (initialConfig.chains?.[0] ?? 'custom').toUpperCase();
    const pairTag = initialConfig.pair ?? 'WETH/USDC';
    const borrowTag = initialConfig.maxBorrowUsd ? `$${Math.round(initialConfig.maxBorrowUsd / 1000)}k` : '';
    const label = `${chainTag} · ${pairTag}${borrowTag ? ` (${borrowTag})` : ''}`;
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    setSelectedPresetId(id);
    setSavedPresets((prev) => {
      const next = [{ id, label, config: initialConfig }, ...prev.filter((p) => p.id !== id)].slice(0, 12);
      try { localStorage.setItem('vektor_imported_presets', JSON.stringify(next)); } catch {}
      return next;
    });
  }, [initialConfig]);

  const runBacktest = async (
    overrideCostModel?: BacktestCostModel,
    overrideCosts?: readonly boolean[],
    labelHint?: string
  ) => {
    if (!isAuthenticated) {
      setError('Sign in with Google to run historical backtests.');
      return;
    }
    if (chains.length === 0) {
      setError('Select at least one chain before running backtest.');
      return;
    }
    const effectiveCosts = overrideCosts ?? costs;
    const effectiveModel = overrideCostModel ?? activeCostModel;
    const effectiveStatus = getBacktestCostStatus(effectiveCosts, effectiveModel);

    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chains,
          pair,
          strategyType,
          lookbackDays,
          maxBorrowUsd,
          minNetProfitUsd,
          maxSlippageBps,
          gasCeilingGwei,
          executionLatencyMs,
          flashLoanProvider,
          costModel: effectiveModel,
        }),
      });
      if (res.status === 401) {
        onRequestAuth?.();
        throw new Error('Sign in with Google to run historical backtests.');
      }
      const json = await readApiJson<BacktestResult>(res, '/api/backtest');
      setResult(json);
      const runLabel =
        labelHint ??
        `${effectiveStatus.activeCount}/4 costs · ${pair} · ${lookbackDays}d`;
      setRunHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          label: runLabel,
          netPnlUsd: json.totalNetProfitUsd,
          winRatePct: json.winRatePct,
          maxDrawdownPct: json.maxDrawdownPct,
          sharpeRatio: json.sharpeRatio,
        },
        ...prev.slice(0, 3),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated) {
      void runBacktest();
    } else {
      setError('Sign in with Google to run historical backtests.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const handleTurnAllCostsOn = () => {
    const activated = turnAllBacktestCostsOn(costModel, {
      failedTxGasPct: empiricalFailureRate,
      competitionRatePct: empiricalStats.frontrunRatePct,
      latencyDriftBps: empiricalLatencyDriftBps,
      peakPriorityFeeMultiplier: empiricalPriorityFeeMultiplier,
    });
    setCosts(activated.costs);
    setCostModel(activated.costModel);
    setEmpiricalRatesApplied(false);
    setCostNotice(
      `All 4 real-world costs activated (Fail ${activated.costModel.failedTxGasPct}%, Bot comp ${activated.costModel.competitionRatePct}%, Drift ${activated.costModel.latencyDriftBps} bps, Priority ${activated.costModel.peakPriorityFeeMultiplier}×).`
    );
    void runBacktest(activated.costModel, activated.costs, `All 4 costs · ${pair} · ${lookbackDays}d`);
  };

  const handleTurnAllCostsOff = () => {
    const offCosts: [boolean, boolean, boolean, boolean] = [false, false, false, false];
    const zeroModel = buildCostModel(offCosts, costModel);
    setCosts(offCosts);
    setEmpiricalRatesApplied(false);
    setCostNotice('Switched to idealized zero-friction mode (all 4 costs off).');
    void runBacktest(zeroModel, offCosts, `Idealized (0/4 costs) · ${pair}`);
  };

  const applyEmpiricalRates = () => {
    const nextModel: BacktestCostModel = {
      failedTxGasPct: empiricalFailureRate,
      competitionRatePct: empiricalStats.frontrunRatePct,
      latencyDriftBps: empiricalLatencyDriftBps,
      peakPriorityFeeMultiplier: empiricalPriorityFeeMultiplier,
    };
    const nextCosts: [boolean, boolean, boolean, boolean] = [true, true, true, true];
    setCostModel(nextModel);
    setCosts(nextCosts);
    setEmpiricalRatesApplied(true);
    setCostNotice('Applied observed My Trades execution rates.');
    void runBacktest(nextModel, nextCosts, `Empirical rates · ${pair}`);
  };

  const updateCostModel = <K extends keyof BacktestCostModel>(key: K, value: number) => {
    setCostModel((current) => ({ ...current, [key]: value }));
    setEmpiricalRatesApplied(false);
    setCostNotice(null);
  };

  const toggleCostSwitch = (index: number) => {
    const nextCosts = costs.map((value, i) => (i === index ? !value : value)) as [
      boolean,
      boolean,
      boolean,
      boolean,
    ];
    let nextModel = costModel;
    if (nextCosts[index]) {
      const filled = turnAllBacktestCostsOn(costModel);
      const keyOrder: Array<keyof BacktestCostModel> = [
        'failedTxGasPct',
        'competitionRatePct',
        'latencyDriftBps',
        'peakPriorityFeeMultiplier',
      ];
      const key = keyOrder[index];
      if (
        (key === 'peakPriorityFeeMultiplier' && costModel[key] <= 1) ||
        (key !== 'peakPriorityFeeMultiplier' && costModel[key] <= 0)
      ) {
        nextModel = { ...costModel, [key]: filled.costModel[key] };
        setCostModel(nextModel);
      }
    }
    setCosts(nextCosts);
    setCostNotice(null);
    const nextEffective = buildCostModel(nextCosts, nextModel);
    void runBacktest(nextEffective, nextCosts);
  };

  const toggleChain = (key: ChainKey) => {
    setChains((prev) =>
      prev.includes(key) ? (prev.length > 1 ? prev.filter((c) => c !== key) : prev) : [...prev, key]
    );
  };

  const filteredTrades = useMemo(() => {
    if (!result) return [];
    if (outcomeFilter === 'all') return result.trades;
    return result.trades.filter((t) => t.outcome === outcomeFilter);
  }, [result, outcomeFilter]);

  const exportCsv = () => {
    if (!result) return;
    const headers = [
      'id',
      'timestamp',
      'chain',
      'pair',
      'route',
      'borrow_usd',
      'gross_spread_bps',
      'flash_fee_usd',
      'gas_usd',
      'slippage_usd',
      'net_profit_usd',
      'latency_ms',
      'outcome',
    ];
    const rows = result.trades.map((t) =>
      [
        t.id,
        new Date(t.timestamp).toISOString(),
        t.chainId,
        t.pair,
        `"${t.route}"`,
        t.borrowUsd,
        t.grossSpreadBps,
        t.flashFeeUsd,
        t.gasUsd,
        t.slippageUsd,
        t.netProfitUsd,
        t.latencyMs,
        t.outcome,
      ].join(',')
    );
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vektor-backtest-${pair.replace('/', '-')}-${lookbackDays}d.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // SVG chart coordinates
  const chartGeometry = useMemo(() => {
    if (!result || result.equityCurve.length < 2) return null;
    const w = 780;
    const h = 210;
    const padX = 44;
    const padY = 18;
    const pts = result.equityCurve;
    const values = pts.map((p) => p.cumulativeNetUsd);
    const minV = Math.min(0, ...values);
    const maxV = Math.max(10, ...values);
    const range = Math.max(1, maxV - minV);

    const coords = pts.map((p, idx) => {
      const x = padX + (idx / (pts.length - 1)) * (w - padX * 1.3);
      const y = h - padY - ((p.cumulativeNetUsd - minV) / range) * (h - padY * 2);
      return { x, y, data: p };
    });

    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(h - padY).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(h - padY).toFixed(1)} Z`;
    const zeroY = h - padY - ((0 - minV) / range) * (h - padY * 2);

    return { w, h, padX, padY, minV, maxV, zeroY, coords, linePath, areaPath };
  }, [result]);

  const tradeBars = useMemo(() => {
    if (!result || result.trades.length === 0) return [];
    const sample = result.trades.slice(0, 18);
    const maxAbs = Math.max(1, ...sample.map((t) => Math.abs(t.netProfitUsd)));
    return sample.map((t) => ({
      id: t.id,
      net: t.netProfitUsd,
      pctHeight: Math.max(10, Math.round((Math.abs(t.netProfitUsd) / maxAbs) * 100)),
      label: `${t.pair} · ${t.chainId}`,
    }));
  }, [result]);

  const netProfit = result?.totalNetProfitUsd ?? 0;
  const winRate = result?.winRatePct ?? 0;
  const maxDrawdown = result?.maxDrawdownPct ?? 0;
  const gasSpent = result?.totalGasSpentUsd ?? 0;
  const sharpeRatio = result?.sharpeRatio ?? 0;

  const costFields: Array<{
    label: string;
    key: keyof BacktestCostModel;
    min: number;
    max: number;
    step: number;
    unit: string;
  }> = [
    { label: 'Failed-transaction gas', key: 'failedTxGasPct', min: 0, max: 100, step: 0.1, unit: '%' },
    { label: 'Competition from other bots', key: 'competitionRatePct', min: 0, max: 100, step: 0.1, unit: '%' },
    { label: 'Latency price drift', key: 'latencyDriftBps', min: 0, max: 1000, step: 0.1, unit: 'bps' },
    { label: 'Priority fees at peak', key: 'peakPriorityFeeMultiplier', min: 1, max: 10, step: 0.1, unit: '×' },
  ];
  const empiricalSampleSize = empiricalStats.totalAnalyzed || dryRunLedger.dryRunCount;
  const costDescriptions = [
    `${empiricalRatesApplied ? 'Observed' : 'Configured'} failure rate · ${costModel.failedTxGasPct.toFixed(2)}%${empiricalRatesApplied ? ` (${empiricalSampleSize})` : ''}`,
    `${empiricalRatesApplied ? 'Observed frontrun' : 'Modeled spread compression'} · ${costModel.competitionRatePct.toFixed(2)}%`,
    `${empiricalRatesApplied ? 'Observed slippage variance' : 'Expected latency drift'} · ${costModel.latencyDriftBps.toFixed(2)} bps`,
    `${empiricalRatesApplied ? 'Observed gas/estimate' : 'Peak priority fee'} · ${costModel.peakPriorityFeeMultiplier.toFixed(2)}×`,
  ];

  return (
    <div className="font-mono text-[11px] text-slate-300 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-sans text-lg font-semibold text-slate-100">Backtester</h1>
          <p className="mt-0.5 text-[10px] text-slate-400">
            Replay {lookbackDays} days of spreads and gas against your guards, including failed tx gas, bot competition, drift, and priority fees.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            disabled={!result}
            title={result ? 'Download backtest ledger CSV' : 'Run a backtest first to export CSV'}
            className="inline-flex h-8 items-center gap-1.5 rounded border border-slate-800 bg-[#0F1622] px-3 text-slate-200 hover:border-slate-700 hover:bg-slate-800/70 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void runBacktest()}
            disabled={loading}
            className="inline-flex h-8 items-center gap-1.5 rounded vektor-tricolor-btn px-3 font-sans disabled:opacity-50 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{loading ? 'Running...' : 'Run backtest'}</span>
          </button>
        </div>
      </div>

      {/* Real-world Cost Status Banner */}
      {!costStatus.allActive ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/35 bg-amber-500/[0.09] px-3 py-2 text-[10px] text-amber-300">
          <span>
            ⚠ These results may be too good to be true
            <br />
            <span className="text-[9px] text-slate-300">
              {costStatus.missingCount} of 4 real-world costs missing or zeroed ({costStatus.missingLabels.join(', ')}).
              {result && result.sharpeRatio > 1.5 ? ` Sharpe ${result.sharpeRatio.toFixed(2)} omits full execution friction.` : ''}
            </span>
          </span>
          <button
            type="button"
            onClick={handleTurnAllCostsOn}
            disabled={loading}
            className="rounded border border-amber-400/50 bg-amber-400/15 px-3 py-1.5 font-sans text-[11px] font-semibold text-amber-200 hover:bg-amber-400/25 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50"
          >
            Turn all costs on
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-emerald-500/30 bg-emerald-500/[0.08] px-3 py-2 text-[10px] text-emerald-300">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>
              All 4 of 4 real-world execution costs active ({costModel.failedTxGasPct}% fail gas · {costModel.competitionRatePct}% bot competition · {costModel.latencyDriftBps} bps drift · {costModel.peakPriorityFeeMultiplier}× priority)
            </span>
          </span>
          <button
            type="button"
            onClick={handleTurnAllCostsOff}
            disabled={loading}
            className="rounded border border-slate-700 bg-[#090D16] px-2.5 py-1 text-[10px] text-slate-300 hover:border-amber-400/50 hover:text-amber-300 cursor-pointer disabled:opacity-50"
          >
            Compare idealized (costs off)
          </button>
        </div>
      )}

      {costNotice && (
        <div role="status" className="rounded border border-emerald-500/35 bg-emerald-500/[0.08] px-3 py-1.5 text-[10px] text-emerald-200">
          {costNotice}
        </div>
      )}

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2 text-[10px] text-red-300">
          <span>{error}</span>
          {!isAuthenticated && onRequestAuth && (
            <button
              type="button"
              onClick={onRequestAuth}
              className="rounded vektor-tricolor-btn px-2.5 py-1 font-sans text-[10px] cursor-pointer"
            >
              Sign In with Google
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[265px_1fr]">
        <aside className="rounded-md border border-slate-800 bg-[#0F1622] p-3 space-y-2.5">
          <div className="font-sans text-xs font-semibold text-slate-200">Strategy</div>

          <label className="block text-[9px] text-slate-400">
            Execution strategy
            <select
              value={selectedPresetId ? `preset:${selectedPresetId}` : strategyType}
              onChange={(event) => {
                const val = event.target.value;
                if (val.startsWith('preset:')) {
                  const id = val.slice(7);
                  const found = savedPresets.find((p) => p.id === id);
                  setSelectedPresetId(id);
                  if (found?.config) {
                    const c = found.config;
                    if (c.chains?.length) setChains(c.chains);
                    if (c.pair) setPair(c.pair);
                    if (c.strategyType) setStrategyType(c.strategyType);
                    if (c.maxBorrowUsd) setMaxBorrowUsd(c.maxBorrowUsd);
                    if (c.minNetProfitUsd !== undefined) setMinNetProfitUsd(c.minNetProfitUsd);
                    if (c.maxSlippageBps) setMaxSlippageBps(c.maxSlippageBps);
                    if (c.gasCeilingGwei) setGasCeilingGwei(c.gasCeilingGwei);
                    if (c.flashLoanProvider) setFlashLoanProvider(c.flashLoanProvider);
                  }
                } else {
                  setSelectedPresetId('');
                  setStrategyType(val as BacktestStrategyType);
                }
              }}
              className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
            >
              {savedPresets.length > 0 && (
                <optgroup label="Imported Strategies">
                  {savedPresets.map((p) => (
                    <option key={p.id} value={`preset:${p.id}`}>★ {p.label}</option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Built-in Simulation Models">
                <option value="cross_dex_spatial">Cross-DEX Spatial Arbitrage</option>
                <option value="triangular_cycle">Triangular Multi-Hop Cycle</option>
                <option value="stablecoin_depeg">Stablecoin Peg Mean-Reversion</option>
                <option value="liquidation_backrun">Oracle / Liquidation Backrun</option>
              </optgroup>
            </select>
          </label>

          <div>
            <label className="block text-[9px] text-slate-400">
              Target pair
              <input
                value={pair}
                onChange={(event) => setPair(event.target.value.toUpperCase())}
                className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
              />
            </label>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {QUICK_PAIRS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setPair(preset)}
                  className={`rounded border px-1.5 py-0.5 text-[8px] cursor-pointer ${
                    pair === preset
                      ? 'vektor-tricolor-pill text-amber-200 font-semibold'
                      : 'border-slate-800 bg-[#090D16] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-400">
              Window
              <select
                value={lookbackDays}
                onChange={(event) => setLookbackDays(Number(event.target.value) as 7 | 30 | 90)}
                className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
              >
                <option value={7}>7d</option>
                <option value={30}>30d</option>
                <option value={90}>90d</option>
              </select>
            </label>
            <label className="text-[9px] text-slate-400">
              Flash-loan vault
              <select
                value={flashLoanProvider}
                onChange={(event) => setFlashLoanProvider(event.target.value as FlashLoanProviderKey)}
                className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
              >
                <option value="balancer_v2">Balancer V2 (0%)</option>
                <option value="aave_v3">Aave V3 (0.05%)</option>
                <option value="uniswap_v3">Uniswap V3 (0.05%)</option>
              </select>
            </label>
          </div>

          <div>
            <span className="block text-[9px] text-slate-400">Active chains ({chains.length})</span>
            <div className="mt-1 flex flex-wrap gap-1">
              {ALL_CHAINS.map((c) => {
                const active = chains.includes(c.key);
                return (
                  <button
                    key={c.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleChain(c.key)}
                    className={`rounded border px-2 py-1 text-[9px] cursor-pointer transition-colors ${
                      active
                        ? 'vektor-tricolor-pill text-amber-200 font-semibold'
                        : 'border-slate-800 bg-[#090D16] text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-400">
              Max borrow ($)
              <input
                type="number"
                min={1000}
                step={5000}
                value={maxBorrowUsd}
                onChange={(event) => setMaxBorrowUsd(Math.max(1000, Number(event.target.value) || 1000))}
                className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
              />
            </label>
            <label className="text-[9px] text-slate-400">
              Net profit guard ($)
              <input
                type="number"
                min={0}
                value={minNetProfitUsd}
                onChange={(event) => setMinNetProfitUsd(Math.max(0, Number(event.target.value) || 0))}
                className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
              />
            </label>
            <label className="text-[9px] text-slate-400">
              Max slippage (bps)
              <input
                type="number"
                min={1}
                value={maxSlippageBps}
                onChange={(event) => setMaxSlippageBps(Math.max(1, Number(event.target.value) || 1))}
                className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
              />
            </label>
            <label className="text-[9px] text-slate-400">
              Gas ceiling (gwei)
              <input
                type="number"
                min={0.01}
                step={1}
                value={gasCeilingGwei}
                onChange={(event) => setGasCeilingGwei(Math.max(0.01, Number(event.target.value) || 0.01))}
                className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
              />
            </label>
          </div>

          <label className="block text-[9px] text-slate-400">
            Bot execution latency (ms)
            <input
              type="number"
              min={15}
              max={3000}
              step={10}
              value={executionLatencyMs}
              onChange={(event) => setExecutionLatencyMs(Math.max(15, Number(event.target.value) || 15))}
              className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
            />
          </label>

          <div className="border-t border-slate-800 pt-2.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-sans text-xs font-semibold text-slate-200">
              <span>Cost model</span>
              <div className="flex items-center gap-1.5">
                <span className={`text-[9px] ${costStatus.allActive ? 'text-emerald-400' : 'text-amber-300'}`}>
                  {costStatus.activeCount}/4 active
                </span>
                <button
                  type="button"
                  onClick={applyEmpiricalRates}
                  className="rounded border border-amber-400/40 px-2 py-1 text-[9px] font-medium text-amber-300 hover:bg-amber-400/10 cursor-pointer"
                >
                  Use empirical rates
                </button>
              </div>
            </div>
            {costFields.map((field, index) => (
              <div key={field.key} className="mb-2.5 flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <label className="block text-[10px] text-slate-300">{field.label}</label>
                  <div className="mt-1 flex items-center gap-1">
                    <input
                      type="number"
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      value={costModel[field.key]}
                      onChange={(event) => {
                        const value = Number(event.target.value);
                        if (Number.isFinite(value) && value >= field.min && value <= field.max) {
                          updateCostModel(field.key, value);
                        }
                      }}
                      className="w-20 rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 text-[9px] text-slate-200"
                    />
                    <span className="text-[8px] text-slate-500">{field.unit}</span>
                  </div>
                  <span className="text-[8px] text-slate-500">{costDescriptions[index]}</span>
                </div>
                <button
                  type="button"
                  aria-label={`${field.label} ${costs[index] ? 'on' : 'off'}`}
                  aria-pressed={costs[index]}
                  onClick={() => toggleCostSwitch(index)}
                  className={`mt-0.5 h-4 w-8 shrink-0 rounded-full p-0.5 cursor-pointer transition-colors ${
                    costs[index] ? 'bg-gradient-to-r from-red-500 via-amber-400 to-emerald-500' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`block h-3 w-3 rounded-full bg-white transition ${
                      costs[index] ? 'translate-x-4' : ''
                    }`}
                  />
                </button>
              </div>
            ))}
          </div>
        </aside>

        <section className="space-y-2.5 min-w-0">
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
            {[
              [
                'Net profit',
                result ? `${netProfit >= 0 ? '+' : '-'}$${Math.abs(netProfit).toLocaleString(undefined, { maximumFractionDigits: 2 })}` : '—',
                result ? `${result.filledTrades} filled trades` : 'Awaiting run',
              ],
              [
                'Win rate',
                result ? `${winRate.toFixed(1)}%` : '—',
                result ? `${result.filledTrades} / ${result.trades.length} executed` : 'No replay yet',
              ],
              [
                'Sharpe ratio',
                result ? sharpeRatio.toFixed(2) : '—',
                !costStatus.allActive && sharpeRatio > 1.5
                  ? 'Missing real-world costs'
                  : costStatus.allActive
                    ? 'Includes all 4 cost models'
                    : 'Risk-adjusted return',
              ],
              [
                'Max drawdown',
                result ? `${maxDrawdown.toFixed(2)}%` : '—',
                result ? `${result.missedByLatency} missed by latency` : 'Peak-to-trough',
              ],
              [
                'Gas spent',
                result ? `$${gasSpent.toFixed(2)}` : '—',
                result ? `${result.skippedByGas} skipped by gas guard` : 'Cumulative tx cost',
              ],
            ].map(([label, value, detail]) => (
              <article key={label} className="h-[74px] rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
                <div className="text-[9px] text-slate-500">{label}</div>
                <div className="mt-1 text-base font-semibold text-slate-100">{value}</div>
                <div className="mt-1 text-[8px] text-slate-500 truncate">{detail}</div>
              </article>
            ))}
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0F1622] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-sans text-xs font-semibold text-slate-200">Equity curve</span>
                {result && (
                  <span className="ml-2 text-[9px] text-slate-500">
                    {result.filledTrades} filled · {result.missedByLatency} missed latency · {result.skippedByGas} filtered · {result.dataSource === 'historical_market' ? 'Historical market series' : 'Calibrated volatility replay'}
                  </span>
                )}
              </div>
              <span className="text-[9px] text-amber-300">
                {hoverIdx !== null && chartGeometry?.coords[hoverIdx]
                  ? `${chartGeometry.coords[hoverIdx].data.label} · Net $${chartGeometry.coords[hoverIdx].data.cumulativeNetUsd.toFixed(2)} · Gas $${chartGeometry.coords[hoverIdx].data.cumulativeGasUsd.toFixed(2)}`
                  : `${lookbackDays}d · ${pair}`}
              </span>
            </div>
            {chartGeometry ? (
              <svg
                viewBox={`0 0 ${chartGeometry.w} ${chartGeometry.h}`}
                className="mt-2 h-[175px] w-full cursor-crosshair select-none"
                onMouseLeave={() => setHoverIdx(null)}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (!rect.width || chartGeometry.coords.length === 0) return;
                  const relX = ((e.clientX - rect.left) / rect.width) * chartGeometry.w;
                  let best = 0;
                  let bestDist = Infinity;
                  for (let i = 0; i < chartGeometry.coords.length; i++) {
                    const d = Math.abs(chartGeometry.coords[i]!.x - relX);
                    if (d < bestDist) { bestDist = d; best = i; }
                  }
                  setHoverIdx(best);
                }}
              >
                <defs>
                  <linearGradient id="vektorBacktestEquity" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" stopOpacity="0.3" />
                    <stop offset="50%" stopColor="#facc15" stopOpacity="0.14" />
                    <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
                  </linearGradient>
                  <linearGradient id="vektorBacktestLine" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#ef4444" />
                    <stop offset="50%" stopColor="#facc15" />
                    <stop offset="100%" stopColor="#10b981" />
                  </linearGradient>
                </defs>
                <line
                  x1={chartGeometry.padX}
                  x2={chartGeometry.w - 16}
                  y1={chartGeometry.zeroY}
                  y2={chartGeometry.zeroY}
                  stroke="#334155"
                  strokeDasharray="3 3"
                />
                <text x={4} y={chartGeometry.padY + 6} className="fill-slate-400 text-[10px]">
                  ${Math.round(chartGeometry.maxV)}
                </text>
                <text x={4} y={chartGeometry.h - chartGeometry.padY} className="fill-slate-400 text-[10px]">
                  ${Math.round(chartGeometry.minV)}
                </text>
                <path d={chartGeometry.areaPath} fill="url(#vektorBacktestEquity)" />
                <path d={chartGeometry.linePath} fill="none" stroke="url(#vektorBacktestLine)" strokeWidth="2.2" strokeLinejoin="round" />
                {hoverIdx !== null && chartGeometry.coords[hoverIdx] && (
                  <line
                    x1={chartGeometry.coords[hoverIdx]!.x}
                    x2={chartGeometry.coords[hoverIdx]!.x}
                    y1={chartGeometry.padY}
                    y2={chartGeometry.h - chartGeometry.padY}
                    stroke="#facc15"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                )}
                {chartGeometry.coords.map((c, idx) => (
                  <circle
                    key={`${c.data.timestamp}-${idx}`}
                    cx={c.x}
                    cy={c.y}
                    r={hoverIdx === idx ? 5 : 2.5}
                    className={hoverIdx === idx ? 'fill-amber-300 opacity-100' : 'fill-emerald-400 opacity-30'}
                  />
                ))}
              </svg>
            ) : (
              <div className="mt-3 grid h-[155px] place-items-center text-[10px] text-slate-500">
                {loading ? 'Running historical simulation...' : 'Click "Run backtest" or "Turn all costs on" to plot the cumulative net equity curve.'}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
            <div className="min-h-[155px] rounded-md border border-slate-800 bg-[#0F1622] p-3">
              <div className="flex items-center justify-between">
                <span className="font-sans text-xs font-semibold text-slate-200">Net profit per trade</span>
                <span className="text-[9px] text-amber-300">
                  {hoveredBarId
                    ? (() => {
                        const active = tradeBars.find((b) => b.id === hoveredBarId);
                        return active ? `${active.label}: ${active.net >= 0 ? '+' : '-'}$${Math.abs(active.net).toFixed(2)}` : `Latest ${tradeBars.length} simulated trades`;
                      })()
                    : `Latest ${tradeBars.length} simulated trades`}
                </span>
              </div>
              {tradeBars.length > 0 ? (
                <div className="mt-4 flex h-[100px] items-end gap-1" onMouseLeave={() => setHoveredBarId(null)}>
                  {tradeBars.map((bar) => (
                    <span
                      key={bar.id}
                      onMouseEnter={() => setHoveredBarId(bar.id)}
                      title={`${bar.label}: ${bar.net >= 0 ? '+' : '-'}$${Math.abs(bar.net).toFixed(2)}`}
                      className={`flex-1 cursor-pointer rounded-t transition-all ${
                        hoveredBarId === bar.id
                          ? 'bg-amber-300 ring-1 ring-amber-200'
                          : bar.net >= 0
                            ? 'bg-emerald-400/80 hover:bg-emerald-300'
                            : 'bg-red-400/80 hover:bg-red-300'
                      }`}
                      style={{ height: `${bar.pctHeight}%` }}
                    />
                  ))}
                </div>
              ) : (
                <div className="mt-8 text-center text-[10px] text-slate-500">Run backtest to inspect per-trade distribution.</div>
              )}
            </div>

            <div className="min-h-[155px] rounded-md border border-slate-800 bg-[#0F1622] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-sans text-xs font-semibold text-slate-200">Compare runs</span>
                <span className="text-[9px] text-slate-500">Recent session runs</span>
              </div>
              <div className="grid grid-cols-[1.5fr_.55fr_.45fr_.5fr] border-b border-slate-800 py-1 text-[8px] text-slate-500">
                <span>RUN</span>
                <span>NET P&amp;L</span>
                <span>WIN %</span>
                <span>MAX DD</span>
              </div>
              {runHistory.length > 0 ? (
                runHistory.map((row) => (
                  <div
                    key={row.id}
                    className="grid grid-cols-[1.5fr_.55fr_.45fr_.5fr] border-b border-slate-800/60 py-2 text-[9px]"
                  >
                    <span className="truncate pr-2 text-slate-300" title={row.label}>{row.label}</span>
                    <span className={row.netPnlUsd >= 0 ? 'text-emerald-300' : 'text-red-300'}>
                      {row.netPnlUsd >= 0 ? '+' : '-'}${Math.abs(row.netPnlUsd).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    </span>
                    <span>{row.winRatePct.toFixed(1)}%</span>
                    <span className="text-amber-300">{row.maxDrawdownPct.toFixed(2)}%</span>
                  </div>
                ))
              ) : (
                <div className="py-6 text-center text-[10px] text-slate-500">
                  Run once with costs off and once with "Turn all costs on" to compare.
                </div>
              )}
            </div>
          </div>

          {result && (
            <div className="rounded-md border border-slate-800 bg-[#0F1622] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2.5">
                <span className="font-sans text-xs font-semibold text-slate-200">
                  Simulated Trade Execution Log ({filteredTrades.length})
                </span>
                <div className="flex flex-wrap items-center gap-1 rounded border border-slate-800 bg-[#090D16] p-0.5">
                  {(
                    [
                      ['all', 'All'],
                      ['filled', 'Filled'],
                      ['reverted_slippage', 'Reverted'],
                      ['missed_latency', 'Missed Latency'],
                      ['skipped_gas', 'Skipped Gas'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setOutcomeFilter(key)}
                      className={`rounded px-2 py-1 text-[9px] cursor-pointer ${
                        outcomeFilter === key
                          ? 'vektor-tricolor-pill border text-amber-200 font-semibold'
                          : 'text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="max-h-72 overflow-auto">
                <table className="w-full border-collapse text-left">
                  <thead className="sticky top-0 bg-[#0F1622] text-[9px] text-slate-500">
                    <tr className="border-b border-slate-800">
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Chain / Route</th>
                      <th className="px-3 py-2 text-right">Spread</th>
                      <th className="px-3 py-2 text-right">Gas</th>
                      <th className="px-3 py-2 text-right">Net PnL</th>
                      <th className="px-3 py-2">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-[10px]">
                    {filteredTrades.slice(0, 60).map((t) => (
                      <tr key={t.id} className="hover:bg-slate-800/30">
                        <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                          {formatZambiaShortDate(t.timestamp)}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="capitalize text-slate-200">{t.chainId}</span>
                          <span className="mx-1 text-slate-600">·</span>
                          <span className="text-slate-400">{t.route}</span>
                        </td>
                        <td className="px-3 py-2 text-right text-slate-300">
                          {t.grossSpreadBps.toFixed(1)} bps
                        </td>
                        <td className="px-3 py-2 text-right text-slate-400">
                          ${t.gasUsd.toFixed(2)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-semibold ${
                            t.netProfitUsd > 0
                              ? 'text-emerald-400'
                              : t.netProfitUsd < 0
                                ? 'text-red-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {t.netProfitUsd > 0 ? '+' : t.netProfitUsd < 0 ? '-' : ''}$
                          {Math.abs(t.netProfitUsd).toFixed(2)}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span
                            className={
                              t.outcome === 'filled'
                                ? 'text-emerald-400'
                                : t.outcome === 'reverted_slippage'
                                  ? 'text-red-400'
                                  : 'text-amber-300'
                            }
                          >
                            {t.outcome === 'filled'
                              ? 'Filled'
                              : t.outcome === 'reverted_slippage'
                                ? 'Reverted'
                                : t.outcome === 'missed_latency'
                                  ? 'Missed Latency'
                                  : 'Skipped Gas'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
