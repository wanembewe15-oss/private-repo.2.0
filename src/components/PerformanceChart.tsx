import { useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Fuel,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildDailyPerformanceSeries,
  type DailyPerformancePoint,
  type PerformanceScope,
  type PerformanceTimeframe,
} from '../lib/executionAnalytics.ts';
import type { ContractExecutionRecord } from '../types/arbitrage.ts';

interface PerformanceChartProps {
  executions: ContractExecutionRecord[];
  loading?: boolean;
  onGoToFeed?: () => void;
}

type ChartMetricView = 'combined' | 'pnl' | 'win_loss' | 'gas';

function formatSignedUsd(value: number): string {
  const prefix = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${prefix}$${Math.abs(value).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatUsd(value: number): string {
  return `$${value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: DailyPerformancePoint }>;
}

function PerformanceTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  const pnlPositive = point.dailyPnlUsd >= 0;
  const cumPositive = point.cumulativePnlUsd >= 0;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D121D] px-3.5 py-2.5 shadow-lg text-xs min-w-[210px] space-y-1.5">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-1.5">
        <span className="font-semibold text-slate-900 dark:text-slate-100">{point.fullDate}</span>
        <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
          {point.tradeCount} {point.tradeCount === 1 ? 'trade' : 'trades'}
        </span>
      </div>

      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-500 dark:text-slate-400">Daily PnL</span>
        <span
          className={`font-mono font-semibold tabular-nums ${
            pnlPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
          }`}
        >
          {formatSignedUsd(point.dailyPnlUsd)}
        </span>
      </div>

      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-500 dark:text-slate-400">Cumulative PnL</span>
        <span
          className={`font-mono font-medium tabular-nums ${
            cumPositive ? 'text-sky-600 dark:text-sky-400' : 'text-red-600 dark:text-red-400'
          }`}
        >
          {formatSignedUsd(point.cumulativePnlUsd)}
        </span>
      </div>

      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-500 dark:text-slate-400">Win / Loss</span>
        <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
          {point.tradeCount > 0
            ? `${point.winCount}W / ${point.lossCount}L · ${point.winRatePct}%`
            : 'No settled trades'}
        </span>
      </div>

      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-500 dark:text-slate-400">Gas Spend</span>
        <span className="font-mono font-medium tabular-nums text-amber-600 dark:text-amber-400">
          {formatUsd(point.gasSpendUsd)}
        </span>
      </div>
    </div>
  );
}

export function PerformanceChart({
  executions,
  loading = false,
  onGoToFeed,
}: PerformanceChartProps) {
  const [timeframe, setTimeframe] = useState<PerformanceTimeframe>('14d');
  const [scope, setScope] = useState<PerformanceScope>('all');
  const [metricView, setMetricView] = useState<ChartMetricView>('combined');

  const summary = useMemo(
    () =>
      buildDailyPerformanceSeries({
        executions,
        timeframe,
        scope,
      }),
    [executions, timeframe, scope]
  );

  const netUp = summary.totalNetPnlUsd >= 0;
  const hasAnyExecutions = executions.some((e) => e.status !== 'waiting');
  const hasFilteredTrades = summary.totalTrades > 0;

  return (
    <section
      aria-label="Performance Chart"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] overflow-hidden"
    >
      {/* Header & Controls */}
      <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Performance Chart
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Daily PnL · Win/Loss Ratio · Historical Gas Spend
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Execution Mode Scope */}
          <div
            role="group"
            aria-label="Trade scope filter"
            className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
          >
            {(
              [
                ['all', 'All Trades'],
                ['live', 'Live Only'],
                ['dry_run', 'Dry-Run Only'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setScope(value)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  scope === value
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Timeframe Selector */}
          <div
            role="group"
            aria-label="Timeframe filter"
            className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
          >
            {(
              [
                ['7d', '7D'],
                ['14d', '14D'],
                ['30d', '30D'],
                ['all', 'All'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setTimeframe(value)}
                className={`px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  timeframe === value
                    ? 'bg-sky-600 text-white shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Summary Strip (Hairline Divided, Single-Elevation) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 border-y border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-[#0B0F17]/40">
        <div className="px-5 py-3.5">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Window Net PnL</span>
            {netUp ? (
              <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <TrendingDown className="w-3.5 h-3.5 text-red-500" />
            )}
          </div>
          <div
            className={`mt-1 text-lg font-bold font-mono tabular-nums ${
              netUp
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {formatSignedUsd(summary.totalNetPnlUsd)}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Avg {formatSignedUsd(summary.avgDailyPnlUsd)} / active day
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Win / Loss Ratio</span>
            <span className="font-mono tabular-nums text-[11px] text-sky-600 dark:text-sky-400">
              {summary.winLossRatioLabel}
            </span>
          </div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {summary.overallWinRatePct}%
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {summary.totalWins}W / {summary.totalLosses}L across {summary.totalTrades} trades
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Historical Gas Spend</span>
            <Fuel className="w-3.5 h-3.5 text-amber-500" />
          </div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {formatUsd(summary.totalGasSpendUsd)}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {summary.totalTrades > 0
              ? `${formatUsd(summary.totalGasSpendUsd / summary.totalTrades)} avg / trade`
              : 'No gas recorded'}
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Best Trading Day</div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {summary.bestDay ? formatSignedUsd(summary.bestDay.pnlUsd) : '—'}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {summary.bestDay
              ? `${summary.bestDay.label} · ${summary.activeDays} active ${summary.activeDays === 1 ? 'day' : 'days'}`
              : '0 active days'}
          </div>
        </div>
      </div>

      {/* Metric View Tabs + Series Legend */}
      <div className="px-5 pt-4 flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Chart metric view"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
        >
          {(
            [
              ['combined', 'Combined Overview'],
              ['pnl', 'Daily & Cumulative PnL'],
              ['win_loss', 'Win / Loss Ratio'],
              ['gas', 'Historical Gas Spend'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={metricView === id}
              onClick={() => setMetricView(id)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                metricView === id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500 dark:text-slate-400">
          {metricView === 'combined' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" aria-hidden="true" />
                Daily PnL ($)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-sky-500" aria-hidden="true" />
                Win Rate (%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-amber-500" aria-hidden="true" />
                Gas Spend ($)
              </span>
            </>
          )}
          {metricView === 'pnl' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" aria-hidden="true" />
                Daily PnL ($)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-sky-400" aria-hidden="true" />
                Cumulative PnL ($)
              </span>
            </>
          )}
          {metricView === 'win_loss' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" aria-hidden="true" />
                Wins
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-red-500" aria-hidden="true" />
                Losses
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-sky-500" aria-hidden="true" />
                Win Rate (%)
              </span>
            </>
          )}
          {metricView === 'gas' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" aria-hidden="true" />
                Daily Gas Spend ($)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-orange-400" aria-hidden="true" />
                Cumulative Gas ($)
              </span>
            </>
          )}
        </div>
      </div>

      {/* Chart Body / Loading / Empty State */}
      <div className="p-5">
        {loading && executions.length === 0 ? (
          <div className="h-72 w-full rounded-lg bg-slate-100 dark:bg-slate-800/40 animate-pulse flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
            Loading historical trade performance...
          </div>
        ) : !hasFilteredTrades ? (
          <div className="h-72 w-full rounded-lg border border-dashed border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center text-center px-6 space-y-3">
            <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/25 flex items-center justify-center text-sky-500">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {hasAnyExecutions
                  ? 'No settled trades match this filter'
                  : 'No historical trade metrics yet'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
                {hasAnyExecutions
                  ? 'Try switching between All Trades, Live Only, or expanding your timeframe window.'
                  : 'Run a paper dry-run or live flash-loan execution to plot daily PnL, win/loss ratio, and gas spend.'}
              </p>
            </div>
            {hasAnyExecutions ? (
              <button
                type="button"
                onClick={() => {
                  setScope('all');
                  setTimeframe('all');
                }}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Reset Chart Filters
              </button>
            ) : onGoToFeed ? (
              <button
                type="button"
                onClick={onGoToFeed}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-500 text-white transition-colors cursor-pointer"
              >
                <span>Go to Arbitrage Feed</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : null}
          </div>
        ) : (
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              {metricView === 'combined' ? (
                <ComposedChart
                  data={summary.points}
                  margin={{ top: 10, right: 8, left: 0, bottom: 0 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="#334155"
                    strokeOpacity={0.22}
                    vertical={false}
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={16}
                  />
                  <YAxis
                    yAxisId="usd"
                    tickFormatter={(val: number) => `$${val}`}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                  />
                  <YAxis
                    yAxisId="pct"
                    orientation="right"
                    domain={[0, 100]}
                    tickFormatter={(val: number) => `${val}%`}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    width={42}
                  />
                  <ReferenceLine
                    yAxisId="usd"
                    y={0}
                    stroke="#64748B"
                    strokeDasharray="3 3"
                    strokeOpacity={0.45}
                  />
                  <Tooltip content={<PerformanceTooltip />} />
                  <Bar
                    yAxisId="usd"
                    dataKey="dailyPnlUsd"
                    name="Daily PnL ($)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={28}
                  >
                    {summary.points.map((entry) => (
                      <Cell
                        key={entry.dateKey}
                        fill={entry.dailyPnlUsd >= 0 ? '#10B981' : '#EF4444'}
                        fillOpacity={entry.tradeCount > 0 ? 0.85 : 0.25}
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="usd"
                    type="monotone"
                    dataKey="gasSpendUsd"
                    name="Gas Spend ($)"
                    stroke="#F59E0B"
                    strokeWidth={2}
                    dot={{ r: 2.5, fill: '#F59E0B', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                  <Line
                    yAxisId="pct"
                    type="monotone"
                    dataKey="winRatePct"
                    name="Win Rate (%)"
                    stroke="#0EA5E9"
                    strokeWidth={2}
                    connectNulls
                    dot={{ r: 3, fill: '#0EA5E9', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </ComposedChart>
              ) : metricView === 'pnl' ? (
                <ComposedChart
                  data={summary.points}
                  margin={{ top: 10, right: 8, left: 0, bottom: 0 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="#334155"
                    strokeOpacity={0.22}
                    vertical={false}
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={16}
                  />
                  <YAxis
                    tickFormatter={(val: number) => `$${val}`}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    width={58}
                  />
                  <ReferenceLine
                    y={0}
                    stroke="#64748B"
                    strokeDasharray="3 3"
                    strokeOpacity={0.45}
                  />
                  <Tooltip content={<PerformanceTooltip />} />
                  <Bar
                    dataKey="dailyPnlUsd"
                    name="Daily PnL ($)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={32}
                  >
                    {summary.points.map((entry) => (
                      <Cell
                        key={entry.dateKey}
                        fill={entry.dailyPnlUsd >= 0 ? '#10B981' : '#EF4444'}
                        fillOpacity={entry.tradeCount > 0 ? 0.85 : 0.25}
                      />
                    ))}
                  </Bar>
                  <Line
                    type="monotone"
                    dataKey="cumulativePnlUsd"
                    name="Cumulative PnL ($)"
                    stroke="#38BDF8"
                    strokeWidth={2.5}
                    dot={{ r: 2.5, fill: '#38BDF8', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </ComposedChart>
              ) : metricView === 'win_loss' ? (
                <ComposedChart
                  data={summary.points}
                  margin={{ top: 10, right: 8, left: 0, bottom: 0 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="#334155"
                    strokeOpacity={0.22}
                    vertical={false}
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={16}
                  />
                  <YAxis
                    yAxisId="counts"
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    width={36}
                  />
                  <YAxis
                    yAxisId="pct"
                    orientation="right"
                    domain={[0, 100]}
                    tickFormatter={(val: number) => `${val}%`}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    width={42}
                  />
                  <Tooltip content={<PerformanceTooltip />} />
                  <Bar
                    yAxisId="counts"
                    dataKey="winCount"
                    name="Wins"
                    stackId="wl"
                    fill="#10B981"
                    radius={[0, 0, 0, 0]}
                    maxBarSize={28}
                  />
                  <Bar
                    yAxisId="counts"
                    dataKey="lossCount"
                    name="Losses"
                    stackId="wl"
                    fill="#EF4444"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={28}
                  />
                  <Line
                    yAxisId="pct"
                    type="monotone"
                    dataKey="winRatePct"
                    name="Win Rate (%)"
                    stroke="#0EA5E9"
                    strokeWidth={2.5}
                    connectNulls
                    dot={{ r: 3, fill: '#0EA5E9', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </ComposedChart>
              ) : (
                <ComposedChart
                  data={summary.points}
                  margin={{ top: 10, right: 8, left: 0, bottom: 0 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="#334155"
                    strokeOpacity={0.22}
                    vertical={false}
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={16}
                  />
                  <YAxis
                    yAxisId="daily"
                    tickFormatter={(val: number) => `$${val}`}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                  />
                  <YAxis
                    yAxisId="cum"
                    orientation="right"
                    tickFormatter={(val: number) => `$${val}`}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    width={58}
                  />
                  <Tooltip content={<PerformanceTooltip />} />
                  <Bar
                    yAxisId="daily"
                    dataKey="gasSpendUsd"
                    name="Daily Gas ($)"
                    fill="#F59E0B"
                    fillOpacity={0.85}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={30}
                  />
                  <Line
                    yAxisId="cum"
                    type="monotone"
                    dataKey="cumulativeGasSpendUsd"
                    name="Cumulative Gas ($)"
                    stroke="#FB923C"
                    strokeWidth={2.5}
                    dot={{ r: 2.5, fill: '#FB923C', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </ComposedChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}
