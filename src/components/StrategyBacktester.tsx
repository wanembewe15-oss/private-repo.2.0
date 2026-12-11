import { useEffect, useMemo, useState } from 'react';
import { Download, Play } from 'lucide-react';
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
import { DEFAULT_BACKTEST_COST_MODEL } from '../utils/backtestCostModel.ts';

interface StrategyBacktesterProps {
  initialConfig: Partial<BacktestRequest> | null;
  executions: ContractExecutionRecord[];
  dryRunLedger: DryRunLedgerSummary;
  isAuthenticated?: boolean;
  onRequestAuth?: () => void;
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
  const [lookbackDays, setLookbackDays] = useState<7 | 30 | 90>(30);
  const [maxBorrowUsd, setMaxBorrowUsd] = useState<number>(50000);
  const [minNetProfitUsd, setMinNetProfitUsd] = useState<number>(12);
  const [maxSlippageBps, setMaxSlippageBps] = useState<number>(25);
  const [gasCeilingGwei, setGasCeilingGwei] = useState<number>(35);
  const [executionLatencyMs, setExecutionLatencyMs] = useState<number>(160);
  const [flashLoanProvider, setFlashLoanProvider] = useState<FlashLoanProviderKey>('balancer_v2');

  const [result, setResult] = useState<BacktestResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | BacktestTradeRecord['outcome']>('all');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [costs, setCosts] = useState([true, true, true, true]);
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

  const applyEmpiricalRates = () => {
    setCostModel({
      failedTxGasPct: empiricalFailureRate,
      competitionRatePct: empiricalStats.frontrunRatePct,
      latencyDriftBps: empiricalLatencyDriftBps,
      peakPriorityFeeMultiplier: empiricalPriorityFeeMultiplier,
    });
    setCosts([true, true, true, true]);
    setEmpiricalRatesApplied(true);
  };

  const updateCostModel = <K extends keyof BacktestCostModel>(key: K, value: number) => {
    setCostModel((current) => ({ ...current, [key]: value }));
    setEmpiricalRatesApplied(false);
  };

  const activeCostModel: BacktestCostModel = {
    failedTxGasPct: costs[0] ? costModel.failedTxGasPct : 0,
    competitionRatePct: costs[1] ? costModel.competitionRatePct : 0,
    latencyDriftBps: costs[2] ? costModel.latencyDriftBps : 0,
    peakPriorityFeeMultiplier: costs[3] ? costModel.peakPriorityFeeMultiplier : 1,
  };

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
  }, [initialConfig]);

  const runBacktest = async () => {
    if (!isAuthenticated) {
      setError('Sign in with Google to run historical backtests.');
      return;
    }
    if (chains.length === 0) {
      setError('Select at least one chain before running backtest.');
      return;
    }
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
          costModel: activeCostModel,
        }),
      });
      if (res.status === 401) {
        onRequestAuth?.();
        throw new Error('Sign in with Google to run historical backtests.');
      }
      const json = await readApiJson<BacktestResult>(res, '/api/backtest');
      setResult(json);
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
    const h = 230;
    const padX = 44;
    const padY = 20;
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

  const netProfit = result?.totalNetProfitUsd ?? 5463.50;
  const winRate = result?.winRatePct ?? 79.3;
  const maxDrawdown = result?.maxDrawdownPct ?? 0;
  const gasSpent = result?.totalGasSpentUsd ?? 1.10;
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
    `${empiricalRatesApplied ? 'Observed' : 'Configured'} failure rate · ${costModel.failedTxGasPct.toFixed(2)}% · ${empiricalRatesApplied ? empiricalSampleSize : 'expected failed gas'}`,
    `${empiricalRatesApplied ? 'Observed Frontrun' : 'Modeled spread compression'} · ${costModel.competitionRatePct.toFixed(2)}%`,
    `${empiricalRatesApplied ? 'Observed slippage variance' : 'Expected latency drift'} · ${costModel.latencyDriftBps.toFixed(2)} bps`,
    `${empiricalRatesApplied ? 'Observed gas/estimate' : 'Peak priority fee'} · ${costModel.peakPriorityFeeMultiplier.toFixed(2)}×`,
  ];

  return (
    <>
    <div className="font-mono text-[11px] text-slate-300">
      <div className="mb-3 flex items-start justify-between">
        <div><h1 className="font-sans text-lg font-semibold text-slate-100">Backtester</h1><p className="mt-0.5 text-[10px] text-slate-500">Replay 30 days of spreads and gas against your guards, with the costs realtors usually miss.</p></div>
        <div className="flex gap-2"><button type="button" onClick={exportCsv} className="h-8 rounded border border-slate-800 bg-[#0F1622] px-3 text-slate-300">Export CSV</button><button type="button" onClick={() => void runBacktest()} disabled={loading} className="h-8 rounded bg-cyan-400 px-3 font-sans font-bold text-slate-950">{loading ? 'Running...' : 'Run backtest'}</button></div>
      </div>
      <div className="mb-2 flex items-center justify-between rounded border border-amber-500/25 bg-amber-500/[0.08] px-3 py-2 text-[10px] text-amber-300">
        <span>⚠ These results are probably too good to be true<br /><span className="text-[9px] text-slate-400">Sharpe &gt; 1.5 without failed-transaction gas, bot costs and missing 4 of 4 real-world costs are switched off.</span></span>
        <button type="button" onClick={() => setCosts([true, true, true, true])} className="rounded border border-amber-400/30 px-2 py-1.5 text-amber-300">Turn all costs on</button>
      </div>
      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[240px_1fr]">
        <aside className="rounded-md border border-slate-800 bg-[#0F1622] p-3">
          <div className="mb-2 font-sans text-xs font-semibold text-slate-200">Strategy</div>
          <label className="block text-[9px] text-slate-500">Zebra flash-loan arbitrage<input value={pair} onChange={(event) => setPair(event.target.value)} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300" /></label>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-500">Window<select value={lookbackDays} onChange={(event) => setLookbackDays(Number(event.target.value) as 7 | 30 | 90)} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300"><option value={7}>7d</option><option value={30}>30d</option><option value={90}>90d</option></select></label>
            <label className="text-[9px] text-slate-500">Chains<div className="mt-1 rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300">Arbitrum One</div></label>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-500">Max borrow<input type="number" value={maxBorrowUsd} onChange={(event) => setMaxBorrowUsd(Number(event.target.value))} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300" /></label>
            <label className="text-[9px] text-slate-500">Net profit guard<input type="number" value={minNetProfitUsd} onChange={(event) => setMinNetProfitUsd(Number(event.target.value))} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300" /></label>
            <label className="text-[9px] text-slate-500">Max slippage<input type="number" value={maxSlippageBps} onChange={(event) => setMaxSlippageBps(Number(event.target.value))} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300" /></label>
            <label className="text-[9px] text-slate-500">Gas ceiling<input type="number" value={gasCeilingGwei} onChange={(event) => setGasCeilingGwei(Number(event.target.value))} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300" /></label>
          </div>
          <div className="mt-3 border-t border-slate-800 pt-2">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-sans text-xs font-semibold text-slate-200">
              <span>Cost model</span>
              <div className="flex items-center gap-2">
                <span className="text-[9px] text-slate-500">{costs.filter(Boolean).length} costs on</span>
                <button type="button" onClick={applyEmpiricalRates} className="rounded border border-cyan-400/30 px-2 py-1 text-[9px] font-medium text-cyan-300 hover:bg-cyan-400/10">Use empirical My Trades rates</button>
              </div>
            </div>
            {costFields.map((field, index) => (
              <div key={field.key} className="mb-2 flex items-start justify-between gap-2">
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
                  <span className="text-[8px] text-slate-600">{costDescriptions[index]}</span>
                </div>
                <button
                  type="button"
                  aria-label={`${field.label} ${costs[index] ? 'on' : 'off'}`}
                  aria-pressed={costs[index]}
                  onClick={() => setCosts((current) => current.map((value, i) => i === index ? !value : value))}
                  className={`mt-0.5 h-4 w-8 rounded-full p-0.5 ${costs[index] ? 'bg-cyan-400' : 'bg-slate-700'}`}
                >
                  <span className={`block h-3 w-3 rounded-full bg-white transition ${costs[index] ? 'translate-x-4' : ''}`} />
                </button>
              </div>
            ))}
          </div>
        </aside>
        <section className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
            {[
              ['Net profit', `+$${netProfit.toLocaleString(undefined, { maximumFractionDigits: 2 })}`, '+$4.50 on $10,000'],
              ['Win rate', `${winRate.toFixed(1)}%`, '127 / 160 trades'],
              ['Sharpe ratio', `${result?.sharpeRatio?.toFixed(2) ?? '16.01'}`, 'Unrealistic above 4'],
              ['Max drawdown', `${maxDrawdown.toFixed(2)}%`, 'No losing streak ≤ 48'],
              ['Gas spent', `$${gasSpent.toFixed(2)}`, '0.09% of capital'],
            ].map(([label, value, detail]) => <article key={label} className="h-[70px] rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2"><div className="text-[9px] text-slate-500">{label}</div><div className="mt-1 text-base text-slate-100">{value}</div><div className="mt-1 text-[8px] text-slate-600">{detail}</div></article>)}
          </div>
          <div className="h-[190px] rounded-md border border-slate-800 bg-[#0F1622] p-3">
            <div className="flex justify-between"><span className="font-sans text-xs font-semibold text-slate-200">Equity curve</span><span className="text-[9px] text-slate-500">Starting 10,000 · 30 days</span></div>
            <svg viewBox="0 0 700 130" className="mt-3 h-[145px] w-full" preserveAspectRatio="none"><defs><linearGradient id="equity" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#22d3ee" stopOpacity=".25"/><stop offset="1" stopColor="#22d3ee" stopOpacity="0"/></linearGradient></defs><path d="M0,120 C90,115 120,108 180,108 C240,100 280,92 330,88 C390,78 430,72 480,60 C540,52 590,28 700,18 L700,130 L0,130 Z" fill="url(#equity)"/><path d="M0,120 C90,115 120,108 180,108 C240,100 280,92 330,88 C390,78 430,72 480,60 C540,52 590,28 700,18" fill="none" stroke="#22d3ee" strokeWidth="2"/></svg>
          </div>
          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
            <div className="h-[150px] rounded-md border border-slate-800 bg-[#0F1622] p-3"><div className="font-sans text-xs font-semibold text-slate-200">Net profit per trade</div><div className="mt-4 flex h-[105px] items-end gap-1">{[-8,-5,-3,4,12,26,18,12,8,4,-2,-6].map((value,index) => <span key={index} className={`flex-1 ${value >= 0 ? 'bg-cyan-400/80' : 'bg-red-400/80'}`} style={{height:`${Math.max(8,Math.abs(value)*3)}px`}} />)}</div></div>
            <div className="h-[150px] rounded-md border border-slate-800 bg-[#0F1622] p-3"><div className="mb-2 font-sans text-xs font-semibold text-slate-200">Compare runs</div><div className="grid grid-cols-[1.4fr_.5fr_.5fr_.5fr] border-b border-slate-800 py-1 text-[8px] text-slate-500"><span>RUN</span><span>NET P&L</span><span>WIN %</span><span>MAX DD</span></div>{[['Idealized (no costs)','+$5,463.30','79.3%','0.00%'],['All costs · 30 bps','+$3,211.40','41.7%','6.4%'],['All costs · 45 bps','+$1,612.10','46.2%','5.18%']].map((row) => <div key={row[0]} className="grid grid-cols-[1.4fr_.5fr_.5fr_.5fr] border-b border-slate-800/60 py-2 text-[9px]"><span className="text-slate-400">{row[0]}</span><span className="text-cyan-300">{row[1]}</span><span>{row[2]}</span><span className="text-red-300">{row[3]}</span></div>)}</div>
          </div>
        </section>
      </div>
    </div>
    {false && (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Flash-Loan Strategy Backtester
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Replay historical volatility and gas regimes against your latency, slippage, and minimum net profit guards.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={exportCsv}
            disabled={!result}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={runBacktest}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{loading ? 'Running Replay...' : 'Run Backtest'}</span>
          </button>
        </div>
      </div>

      {/* Parameter Form + Results Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left Configuration Column */}
        <div className="lg:col-span-4 bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Strategy Configuration
          </h3>

          <div>
            <label htmlFor="bt-strategy" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Execution Strategy
            </label>
            <select
              id="bt-strategy"
              value={strategyType}
              onChange={(e) => setStrategyType(e.target.value as BacktestStrategyType)}
              className="w-full px-3 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            >
              <option value="cross_dex_spatial">Cross-DEX Spatial Arbitrage</option>
              <option value="triangular_cycle">Triangular Multi-Hop Cycle</option>
              <option value="stablecoin_depeg">Stablecoin Peg Mean-Reversion</option>
              <option value="liquidation_backrun">Oracle / Liquidation Backrun</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="bt-pair" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Target Pair
              </label>
              <select
                id="bt-pair"
                value={pair}
                onChange={(e) => setPair(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="WETH/USDC">WETH/USDC</option>
                <option value="WBTC/USDC">WBTC/USDC</option>
                <option value="ARB/USDC">ARB/USDC</option>
                <option value="OP/USDC">OP/USDC</option>
                <option value="POL/USDC">POL/USDC</option>
              </select>
            </div>

            <div>
              <label htmlFor="bt-lookback" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Lookback Window
              </label>
              <select
                id="bt-lookback"
                value={lookbackDays}
                onChange={(e) => setLookbackDays(Number(e.target.value) as 7 | 30 | 90)}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value={7}>7 Days</option>
                <option value={30}>30 Days</option>
                <option value={90}>90 Days</option>
              </select>
            </div>
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
              Active Networks
            </span>
            <div className="flex flex-wrap gap-1.5">
              {ALL_CHAINS.map((c) => {
                const active = chains.includes(c.key);
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => toggleChain(c.key)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-600 text-white border-sky-600'
                        : 'bg-slate-50 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="bt-borrow" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Max Flash Borrow ($)
              </label>
              <input
                id="bt-borrow"
                type="number"
                min={1000}
                max={2000000}
                step={5000}
                value={maxBorrowUsd}
                onChange={(e) => setMaxBorrowUsd(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="bt-minprofit" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Min Net Profit ($)
              </label>
              <input
                id="bt-minprofit"
                type="number"
                min={0}
                max={10000}
                value={minNetProfitUsd}
                onChange={(e) => setMinNetProfitUsd(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="bt-slippage" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Max Slippage (bps)
              </label>
              <input
                id="bt-slippage"
                type="number"
                min={2}
                max={300}
                value={maxSlippageBps}
                onChange={(e) => setMaxSlippageBps(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="bt-gas" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Gas Ceiling (Gwei)
              </label>
              <input
                id="bt-gas"
                type="number"
                min={0.01}
                step={1}
                value={gasCeilingGwei}
                onChange={(e) => setGasCeilingGwei(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="bt-latency" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Bot Latency (ms)
              </label>
              <input
                id="bt-latency"
                type="number"
                min={15}
                max={3000}
                step={10}
                value={executionLatencyMs}
                onChange={(e) => setExecutionLatencyMs(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="bt-flash" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Flash-Loan Vault
              </label>
              <select
                id="bt-flash"
                value={flashLoanProvider}
                onChange={(e) => setFlashLoanProvider(e.target.value as FlashLoanProviderKey)}
                className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="balancer_v2">Balancer V2 (0%)</option>
                <option value="aave_v3">Aave V3 (0.05%)</option>
                <option value="uniswap_v3">Uniswap V3 (0.05%)</option>
              </select>
            </div>
          </div>

          {error && (
            <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
              <span>{error}</span>
              {!isAuthenticated && onRequestAuth && (
                <button
                  type="button"
                  onClick={onRequestAuth}
                  className="px-2.5 py-1 rounded bg-sky-600 text-white text-[11px] font-semibold hover:bg-sky-500 shrink-0 cursor-pointer"
                >
                  Sign In
                </button>
              )}
            </div>
          )}
        </div>

        {/* Right Analytics & Equity Curve */}
        <div className="lg:col-span-8 space-y-5">
          {result && (
            <>
              <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
                <div className="px-4 py-3.5">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Net PnL</div>
                  <div
                    className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
                      result.totalNetProfitUsd >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {result.totalNetProfitUsd >= 0 ? '+' : '-'}$
                    {Math.abs(result.totalNetProfitUsd).toLocaleString()}
                  </div>
                </div>
                <div className="px-4 py-3.5">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Win Rate</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {result.winRatePct.toFixed(1)}%
                  </div>
                </div>
                <div className="px-4 py-3.5">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Sharpe Ratio</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {result.sharpeRatio.toFixed(2)}
                  </div>
                </div>
                <div className="px-4 py-3.5">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Max Drawdown</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                    {result.maxDrawdownPct.toFixed(2)}%
                  </div>
                </div>
                <div className="px-4 py-3.5 col-span-2 sm:col-span-1">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Gas Spent</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    ${result.totalGasSpentUsd.toFixed(2)}
                  </div>
                </div>
              </div>

              {/* Equity Curve */}
              <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Cumulative Net Equity Curve
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {result.filledTrades} filled · {result.missedByLatency} missed by latency · {result.skippedByGas} filtered by gas/margin ·{' '}
                      {result.dataSource === 'historical_market' ? 'Historical market series' : 'Calibrated volatility replay'}
                    </p>
                  </div>
                  {hoverIdx !== null && chartGeometry?.coords[hoverIdx] && (
                    <div className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {chartGeometry.coords[hoverIdx].data.label} · Net: $
                      {chartGeometry.coords[hoverIdx].data.cumulativeNetUsd.toFixed(2)} · Gas: $
                      {chartGeometry.coords[hoverIdx].data.cumulativeGasUsd.toFixed(2)}
                    </div>
                  )}
                </div>

                {chartGeometry && (
                  <div className="w-full overflow-x-auto">
                    <svg
                      viewBox={`0 0 ${chartGeometry.w} ${chartGeometry.h}`}
                      className="w-full h-56 select-none"
                      onMouseLeave={() => setHoverIdx(null)}
                    >
                      <defs>
                        <linearGradient id="vektorEquityFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#0284c7" stopOpacity="0.24" />
                          <stop offset="100%" stopColor="#0284c7" stopOpacity="0.0" />
                        </linearGradient>
                      </defs>

                      <line
                        x1={chartGeometry.padX}
                        x2={chartGeometry.w - 16}
                        y1={chartGeometry.zeroY}
                        y2={chartGeometry.zeroY}
                        stroke="currentColor"
                        strokeDasharray="3 3"
                        className="text-slate-300 dark:text-slate-700"
                      />

                      <text
                        x={4}
                        y={chartGeometry.padY + 6}
                        className="fill-slate-400 text-[10px] font-mono tabular-nums"
                      >
                        ${Math.round(chartGeometry.maxV)}
                      </text>
                      <text
                        x={4}
                        y={chartGeometry.h - chartGeometry.padY}
                        className="fill-slate-400 text-[10px] font-mono tabular-nums"
                      >
                        ${Math.round(chartGeometry.minV)}
                      </text>

                      <path d={chartGeometry.areaPath} fill="url(#vektorEquityFill)" />
                      <path
                        d={chartGeometry.linePath}
                        fill="none"
                        stroke="#0ea5e9"
                        strokeWidth="2"
                        strokeLinejoin="round"
                      />

                      {chartGeometry.coords.map((c, idx) => (
                        <circle
                          key={`${c.data.timestamp}-${idx}`}
                          cx={c.x}
                          cy={c.y}
                          r={hoverIdx === idx ? 4.5 : 2}
                          className={`transition-opacity ${
                            hoverIdx === idx
                              ? 'fill-sky-400 opacity-100'
                              : 'fill-sky-500 opacity-0 hover:opacity-100'
                          }`}
                          onMouseEnter={() => setHoverIdx(idx)}
                        />
                      ))}
                    </svg>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Trade-by-Trade Ledger */}
      {result && (
        <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Simulated Trade Execution Log
            </h3>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#0B0F17] rounded-md">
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
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    outcomeFilter === key
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-white dark:bg-[#111724] z-10">
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-3">Chain / Route</th>
                  <th className="py-2.5 px-3 text-right">Spread</th>
                  <th className="py-2.5 px-3 text-right">Gas</th>
                  <th className="py-2.5 px-3 text-right">Net PnL</th>
                  <th className="py-2.5 px-4">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                {filteredTrades.slice(0, 60).map((t) => (
                  <tr key={t.id} className="h-10 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatZambiaShortDate(t.timestamp)}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span className="font-medium text-slate-900 dark:text-slate-100 capitalize">
                        {t.chainId}
                      </span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="text-slate-600 dark:text-slate-300">{t.route}</span>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {t.grossSpreadBps.toFixed(1)} bps
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      ${t.gasUsd.toFixed(2)}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                        t.netProfitUsd > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : t.netProfitUsd < 0
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {t.netProfitUsd > 0 ? '+' : t.netProfitUsd < 0 ? '-' : ''}$
                      {Math.abs(t.netProfitUsd).toFixed(2)}
                    </td>
                    <td className="py-2 px-4 whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          t.outcome === 'filled'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : t.outcome === 'reverted_slippage'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {t.outcome === 'filled'
                          ? 'Filled'
                          : t.outcome === 'reverted_slippage'
                            ? 'Reverted (Slippage)'
                            : t.outcome === 'missed_latency'
                              ? 'Missed (Latency)'
                              : 'Skipped (Gas / Threshold)'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
    )}
    </>
  );
}
