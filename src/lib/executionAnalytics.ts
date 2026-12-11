import type {
  ContractExecutionRecord,
  DryRunLedgerSummary,
} from '../types/arbitrage.ts';
import {
  formatZambiaDateHeader,
  formatZambiaDateTime,
  formatZambiaShortTimestamp,
  getZambiaDateParts,
  toZambiaDateKey,
} from './timezone.ts';

export interface WalletBalanceSnapshot {
  timestamp: number;
  totalUsd: number;
}

export interface PnlChartPoint {
  timestamp: number;
  label: string;
  timeFull: string;
  dateKey: string;
  dryRunPnlUsd: number;
  dryRunBalanceUsd: number;
  realTimePnlUsd: number;
  realTimeBalanceUsd: number | null;
  eventPair: string | null;
  eventType: 'baseline' | 'dry_run' | 'confirmed' | 'wallet_snapshot';
  tradeDeltaUsd: number;
}

export type HeatmapScope = 'combined' | 'dry_run' | 'real_time';

export interface DailyPnlBucket {
  dateKey: string;
  pnlUsd: number;
  dryRunPnlUsd: number;
  realTimePnlUsd: number;
  tradeCount: number;
  winCount: number;
  lossCount: number;
  revertCount: number;
  volumeUsd: number;
}

export interface CalendarHeatmapCell {
  dateKey: string;
  dayOfMonth: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  bucket: DailyPnlBucket | null;
  /** -3..-1 loss intensity, 0 neutral/none, 1..4 profit intensity */
  intensityLevel: -3 | -2 | -1 | 0 | 1 | 2 | 3 | 4;
}

export interface ExecutionDateGroup {
  dateKey: string;
  dateLabel: string;
  dayDryRunPnlUsd: number;
  dayRealTimePnlUsd: number;
  dayVolumeUsd: number;
  waitingCount: number;
  items: ContractExecutionRecord[];
}

export function toLocalDateKey(timestamp: number): string {
  return toZambiaDateKey(timestamp);
}

function formatShortTimestamp(timestamp: number): string {
  return formatZambiaShortTimestamp(timestamp);
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function getExecutionGasCostUsd(item: ContractExecutionRecord): number {
  if (typeof item.gasPaidUsd === 'number' && Number.isFinite(item.gasPaidUsd) && item.gasPaidUsd >= 0) {
    return item.gasPaidUsd;
  }
  if (
    typeof item.feesAndGasUsd === 'number' &&
    Number.isFinite(item.feesAndGasUsd) &&
    item.feesAndGasUsd >= 0
  ) {
    return item.feesAndGasUsd;
  }
  return 0;
}

export function getExecutionNetPnlUsd(item: ContractExecutionRecord): number {
  if (typeof item.netPnlUsd === 'number' && Number.isFinite(item.netPnlUsd)) {
    return item.netPnlUsd;
  }
  if (item.status === 'failed') {
    return -getExecutionGasCostUsd(item);
  }
  return Number.isFinite(item.expectedNetProfitUsd) ? item.expectedNetProfitUsd : 0;
}

export function buildPnlTimeline(params: {
  executions: ContractExecutionRecord[];
  dryRunLedger: DryRunLedgerSummary;
  walletBalanceHistory?: WalletBalanceSnapshot[];
}): PnlChartPoint[] {
  const { executions, dryRunLedger, walletBalanceHistory = [] } = params;
  const resetAt = dryRunLedger.resetAt || 0;

  type TimelineEvent =
    | {
        timestamp: number;
        type: 'dry_run';
        delta: number;
        pair: string;
      }
    | {
        timestamp: number;
        type: 'confirmed';
        delta: number;
        pair: string;
      }
    | {
        timestamp: number;
        type: 'wallet_snapshot';
        totalUsd: number;
      };

  const events: TimelineEvent[] = [];

  for (const r of executions) {
    if (r.dataSource === 'demo') continue;
    const ts = r.executedAt ?? r.createdAt;
    if (!Number.isFinite(ts)) continue;
    const isDryRun = r.status === 'dry_run' || (r.status === 'failed' && Boolean(r.isDryRun));
    const isReal = r.status === 'confirmed' || (r.status === 'failed' && !r.isDryRun);
    if (isDryRun) {
      if (ts < resetAt) continue;
      events.push({
        timestamp: ts,
        type: 'dry_run',
        delta: getExecutionNetPnlUsd(r),
        pair: r.pair,
      });
    } else if (isReal) {
      events.push({
        timestamp: ts,
        type: 'confirmed',
        delta: getExecutionNetPnlUsd(r),
        pair: r.pair,
      });
    }
  }

  const sortedSnapshots = walletBalanceHistory
    .filter((s) => Number.isFinite(s.timestamp) && Number.isFinite(s.totalUsd))
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp);

  const walletBaselineUsd = sortedSnapshots.length > 0 ? sortedSnapshots[0].totalUsd : null;
  for (const snap of sortedSnapshots) {
    events.push({
      timestamp: snap.timestamp,
      type: 'wallet_snapshot',
      totalUsd: snap.totalUsd,
    });
  }

  events.sort((a, b) => a.timestamp - b.timestamp);

  const now = Date.now();
  const earliestTs =
    events.length > 0 ? Math.max(0, events[0].timestamp - 1000) : resetAt > 0 ? resetAt : now;

  let cumDryRunPnl = 0;
  let cumRealConfirmedPnl = 0;
  let latestWalletUsd: number | null = walletBaselineUsd;
  let latestWalletDelta = 0;

  const points: PnlChartPoint[] = [
    {
      timestamp: earliestTs,
      label: events.length === 0 ? 'Baseline' : formatShortTimestamp(earliestTs),
      timeFull: formatZambiaDateTime(earliestTs),
      dateKey: toLocalDateKey(earliestTs),
      dryRunPnlUsd: 0,
      dryRunBalanceUsd: round2(dryRunLedger.startingBalanceUsd),
      realTimePnlUsd: 0,
      realTimeBalanceUsd: walletBaselineUsd !== null ? round2(walletBaselineUsd) : null,
      eventPair: null,
      eventType: 'baseline',
      tradeDeltaUsd: 0,
    },
  ];

  for (const ev of events) {
    let tradeDeltaUsd = 0;
    let eventPair: string | null = null;
    if (ev.type === 'dry_run') {
      cumDryRunPnl += ev.delta;
      tradeDeltaUsd = ev.delta;
      eventPair = ev.pair;
    } else if (ev.type === 'confirmed') {
      cumRealConfirmedPnl += ev.delta;
      tradeDeltaUsd = ev.delta;
      eventPair = ev.pair;
    } else {
      latestWalletUsd = ev.totalUsd;
      if (walletBaselineUsd !== null) {
        tradeDeltaUsd = ev.totalUsd - walletBaselineUsd - latestWalletDelta;
        latestWalletDelta = ev.totalUsd - walletBaselineUsd;
      }
      eventPair = 'Wallet Balance Sync';
    }

    const realTimePnlUsd = round2(cumRealConfirmedPnl + latestWalletDelta);
    const dryRunPnlUsd = round2(cumDryRunPnl);

    points.push({
      timestamp: ev.timestamp,
      label: formatShortTimestamp(ev.timestamp),
      timeFull: formatZambiaDateTime(ev.timestamp),
      dateKey: toLocalDateKey(ev.timestamp),
      dryRunPnlUsd,
      dryRunBalanceUsd: round2(dryRunLedger.startingBalanceUsd + cumDryRunPnl),
      realTimePnlUsd,
      realTimeBalanceUsd:
        latestWalletUsd !== null ? round2(latestWalletUsd + cumRealConfirmedPnl) : null,
      eventPair,
      eventType: ev.type,
      tradeDeltaUsd: round2(tradeDeltaUsd),
    });
  }

  // If no points beyond baseline exist, append a "Now" anchor so Recharts draws a flat $0.00 line cleanly
  if (points.length === 1) {
    const endTs = Math.max(earliestTs + 1000, now);
    points.push({
      ...points[0],
      timestamp: endTs,
      label: formatShortTimestamp(endTs),
      timeFull: formatZambiaDateTime(endTs),
      dateKey: toLocalDateKey(endTs),
    });
  }

  return points;
}

export function buildDailyPnlMap(
  executions: ContractExecutionRecord[],
  scope: HeatmapScope = 'combined'
): Map<string, DailyPnlBucket> {
  const map = new Map<string, DailyPnlBucket>();

  for (const r of executions) {
    if (r.dataSource === 'demo') continue;
    if (r.status === 'waiting') continue;
    const isDryRun = r.status === 'dry_run' || (r.status === 'failed' && Boolean(r.isDryRun));
    const isReal = r.status === 'confirmed' || (r.status === 'failed' && !r.isDryRun);

    if (scope === 'dry_run' && !isDryRun) continue;
    if (scope === 'real_time' && !isReal) continue;

    const ts = r.executedAt ?? r.createdAt;
    if (!Number.isFinite(ts)) continue;
    const dateKey = toLocalDateKey(ts);

    const existing = map.get(dateKey) ?? {
      dateKey,
      pnlUsd: 0,
      dryRunPnlUsd: 0,
      realTimePnlUsd: 0,
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      revertCount: 0,
      volumeUsd: 0,
    };

    existing.tradeCount += 1;
    const net = getExecutionNetPnlUsd(r);
    if (r.status === 'failed') {
      existing.revertCount += 1;
      if (isDryRun) existing.dryRunPnlUsd = round2(existing.dryRunPnlUsd + net);
      if (isReal) existing.realTimePnlUsd = round2(existing.realTimePnlUsd + net);
      existing.pnlUsd = round2(existing.pnlUsd + net);
      existing.lossCount += 1;
    } else {
      if (r.status === 'dry_run') existing.dryRunPnlUsd = round2(existing.dryRunPnlUsd + net);
      if (r.status === 'confirmed') existing.realTimePnlUsd = round2(existing.realTimePnlUsd + net);
      existing.pnlUsd = round2(existing.pnlUsd + net);
      existing.volumeUsd = round2(existing.volumeUsd + (Number.isFinite(r.borrowUsd) ? r.borrowUsd : 0));
      if (net >= 0) existing.winCount += 1;
      else existing.lossCount += 1;
    }

    map.set(dateKey, existing);
  }

  return map;
}

export function buildCalendarMonthGrid(
  year: number,
  monthZeroIndexed: number,
  dailyMap: Map<string, DailyPnlBucket>,
  nowMs: number = Date.now()
): {
  cells: CalendarHeatmapCell[];
  maxProfitUsd: number;
  maxLossUsd: number;
  monthNetPnlUsd: number;
  activeDays: number;
} {
  const firstDayUtcNoon = new Date(Date.UTC(year, monthZeroIndexed, 1, 12, 0, 0));
  const startOffset = firstDayUtcNoon.getUTCDay(); // 0 = Sun
  const todayKey = toLocalDateKey(nowMs);

  // Normalize intensity across all visible & month buckets
  let maxProfitUsd = 0;
  let maxLossUsd = 0;
  let monthNetPnlUsd = 0;
  let activeDays = 0;

  for (const bucket of dailyMap.values()) {
    if (bucket.pnlUsd > maxProfitUsd) maxProfitUsd = bucket.pnlUsd;
    if (bucket.pnlUsd < 0 && Math.abs(bucket.pnlUsd) > maxLossUsd) {
      maxLossUsd = Math.abs(bucket.pnlUsd);
    }
  }

  const cells: CalendarHeatmapCell[] = [];
  for (let i = 0; i < 42; i++) {
    const cellTs = Date.UTC(year, monthZeroIndexed, 1 - startOffset + i, 12, 0, 0);
    const parts = getZambiaDateParts(cellTs);
    const dateKey = toLocalDateKey(cellTs);
    const inCurrentMonth = parts.year === year && parts.month - 1 === monthZeroIndexed;
    const bucket = dailyMap.get(dateKey) ?? null;

    if (inCurrentMonth && bucket) {
      monthNetPnlUsd = round2(monthNetPnlUsd + bucket.pnlUsd);
      if (bucket.tradeCount > 0) activeDays += 1;
    }

    let intensityLevel: CalendarHeatmapCell['intensityLevel'] = 0;
    if (bucket) {
      if (bucket.pnlUsd > 0 && maxProfitUsd > 0) {
        const ratio = bucket.pnlUsd / maxProfitUsd;
        if (ratio >= 0.75) intensityLevel = 4;
        else if (ratio >= 0.5) intensityLevel = 3;
        else if (ratio >= 0.25) intensityLevel = 2;
        else intensityLevel = 1;
      } else if (bucket.pnlUsd < 0 && maxLossUsd > 0) {
        const ratio = Math.abs(bucket.pnlUsd) / maxLossUsd;
        if (ratio >= 0.66) intensityLevel = -3;
        else if (ratio >= 0.33) intensityLevel = -2;
        else intensityLevel = -1;
      }
    }

    cells.push({
      dateKey,
      dayOfMonth: parts.day,
      inCurrentMonth,
      isToday: dateKey === todayKey,
      bucket,
      intensityLevel,
    });
  }

  return {
    cells,
    maxProfitUsd: round2(maxProfitUsd),
    maxLossUsd: round2(maxLossUsd),
    monthNetPnlUsd,
    activeDays,
  };
}

export function groupExecutionsByDate(
  executions: ContractExecutionRecord[],
  nowMs: number = Date.now()
): ExecutionDateGroup[] {
  const todayKey = toLocalDateKey(nowMs);
  const yesterdayKey = toLocalDateKey(nowMs - 86_400_000);

  const sorted = executions
    .slice()
    .sort((a, b) => (b.executedAt ?? b.createdAt) - (a.executedAt ?? a.createdAt));

  const groupMap = new Map<string, ExecutionDateGroup>();

  for (const item of sorted) {
    if (item.dataSource === 'demo') continue;
    const ts = item.executedAt ?? item.createdAt;
    const dateKey = toLocalDateKey(ts);
    let group = groupMap.get(dateKey);
    if (!group) {
      const formatted = formatZambiaDateHeader(ts);
      const prefix =
        dateKey === todayKey ? 'Today · ' : dateKey === yesterdayKey ? 'Yesterday · ' : '';
      group = {
        dateKey,
        dateLabel: `${prefix}${formatted}`,
        dayDryRunPnlUsd: 0,
        dayRealTimePnlUsd: 0,
        dayVolumeUsd: 0,
        waitingCount: 0,
        items: [],
      };
      groupMap.set(dateKey, group);
    }

    group.items.push(item);
    if (item.status === 'waiting') {
      group.waitingCount += 1;
    } else {
      const net = getExecutionNetPnlUsd(item);
      const isDryRun =
        item.status === 'dry_run' || (item.status === 'failed' && Boolean(item.isDryRun));
      if (isDryRun) {
        group.dayDryRunPnlUsd = round2(group.dayDryRunPnlUsd + net);
      } else {
        group.dayRealTimePnlUsd = round2(group.dayRealTimePnlUsd + net);
      }
      if (item.status !== 'failed') {
        group.dayVolumeUsd = round2(
          group.dayVolumeUsd + (Number.isFinite(item.borrowUsd) ? item.borrowUsd : 0)
        );
      }
    }
  }

  return Array.from(groupMap.values());
}

export type PerformanceTimeframe = '7d' | '14d' | '30d' | 'all';
export type PerformanceScope = 'all' | 'live' | 'dry_run';

export interface DailyPerformancePoint {
  dateKey: string;
  label: string;
  fullDate: string;
  dailyPnlUsd: number;
  cumulativePnlUsd: number;
  gasSpendUsd: number;
  cumulativeGasSpendUsd: number;
  winCount: number;
  lossCount: number;
  tradeCount: number;
  winRatePct: number | null;
  winLossRatio: number | null;
}

export interface PerformanceSeriesSummary {
  points: DailyPerformancePoint[];
  totalNetPnlUsd: number;
  totalGasSpendUsd: number;
  totalWins: number;
  totalLosses: number;
  totalTrades: number;
  overallWinRatePct: number;
  winLossRatioLabel: string;
  avgDailyPnlUsd: number;
  activeDays: number;
  bestDay: { label: string; pnlUsd: number } | null;
}

function formatDayShortLabel(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', {
    timeZone: 'Africa/Lusaka',
    month: 'short',
    day: 'numeric',
  });
}

function parseDateKeyToUtcNoonMs(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map((v) => Number(v));
  return Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0);
}

export function buildDailyPerformanceSeries(params: {
  executions: ContractExecutionRecord[];
  timeframe?: PerformanceTimeframe;
  scope?: PerformanceScope;
  nowMs?: number;
}): PerformanceSeriesSummary {
  const { executions, timeframe = '14d', scope = 'all', nowMs = Date.now() } = params;

  interface RawDayBucket {
    dateKey: string;
    dailyPnlUsd: number;
    gasSpendUsd: number;
    winCount: number;
    lossCount: number;
  }

  const bucketMap = new Map<string, RawDayBucket>();

  for (const r of executions) {
    if (r.dataSource === 'demo') continue;
    if (r.status === 'waiting') continue;

    const isDryRun =
      r.status === 'dry_run' ||
      r.mode === 'paper_dry_run' ||
      (r.status === 'failed' && Boolean(r.isDryRun));
    const isLive = !isDryRun;

    if (scope === 'live' && !isLive) continue;
    if (scope === 'dry_run' && !isDryRun) continue;

    const ts = r.executedAt ?? r.createdAt;
    if (!Number.isFinite(ts)) continue;
    const dateKey = toLocalDateKey(ts);

    const gasUsd = getExecutionGasCostUsd(r);
    const netUsd = getExecutionNetPnlUsd(r);

    const bucket = bucketMap.get(dateKey) ?? {
      dateKey,
      dailyPnlUsd: 0,
      gasSpendUsd: 0,
      winCount: 0,
      lossCount: 0,
    };

    bucket.dailyPnlUsd += netUsd;
    bucket.gasSpendUsd += gasUsd;
    if (r.status === 'failed' || netUsd < 0) {
      bucket.lossCount += 1;
    } else {
      bucket.winCount += 1;
    }

    bucketMap.set(dateKey, bucket);
  }

  const todayParts = getZambiaDateParts(nowMs);
  const todayUtcNoon = Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day, 12, 0, 0);
  const dayKeys: string[] = [];

  if (timeframe === '7d' || timeframe === '14d' || timeframe === '30d') {
    const days = timeframe === '7d' ? 7 : timeframe === '14d' ? 14 : 30;
    for (let i = days - 1; i >= 0; i--) {
      dayKeys.push(toLocalDateKey(todayUtcNoon - i * 86_400_000));
    }
  } else {
    const existingKeys = Array.from(bucketMap.keys()).sort();
    if (existingKeys.length === 0) {
      for (let i = 6; i >= 0; i--) {
        dayKeys.push(toLocalDateKey(todayUtcNoon - i * 86_400_000));
      }
    } else {
      const startUtc = parseDateKeyToUtcNoonMs(existingKeys[0]);
      const spanDays = Math.max(1, Math.round((todayUtcNoon - startUtc) / 86_400_000) + 1);
      if (spanDays <= 45) {
        for (let i = 0; i < spanDays; i++) {
          dayKeys.push(toLocalDateKey(startUtc + i * 86_400_000));
        }
      } else {
        dayKeys.push(...existingKeys);
      }
    }
  }

  let cumulativePnl = 0;
  let cumulativeGas = 0;
  let totalWins = 0;
  let totalLosses = 0;
  let activeDays = 0;
  let bestDay: { label: string; pnlUsd: number } | null = null;

  const points: DailyPerformancePoint[] = dayKeys.map((dateKey) => {
    const tsNoon = parseDateKeyToUtcNoonMs(dateKey);
    const label = formatDayShortLabel(tsNoon);
    const fullDate = formatZambiaDateHeader(tsNoon);
    const bucket = bucketMap.get(dateKey);

    const dailyPnlUsd = round2(bucket?.dailyPnlUsd ?? 0);
    const gasSpendUsd = round2(bucket?.gasSpendUsd ?? 0);
    const winCount = bucket?.winCount ?? 0;
    const lossCount = bucket?.lossCount ?? 0;
    const tradeCount = winCount + lossCount;

    cumulativePnl = round2(cumulativePnl + dailyPnlUsd);
    cumulativeGas = round2(cumulativeGas + gasSpendUsd);
    totalWins += winCount;
    totalLosses += lossCount;
    if (tradeCount > 0) {
      activeDays += 1;
      if (!bestDay || dailyPnlUsd > bestDay.pnlUsd) {
        bestDay = { label, pnlUsd: dailyPnlUsd };
      }
    }

    const winRatePct = tradeCount > 0 ? Math.round((winCount / tradeCount) * 100) : null;
    const winLossRatio =
      tradeCount === 0
        ? null
        : lossCount === 0
          ? Number(winCount.toFixed(2))
          : Number((winCount / lossCount).toFixed(2));

    return {
      dateKey,
      label,
      fullDate,
      dailyPnlUsd,
      cumulativePnlUsd: cumulativePnl,
      gasSpendUsd,
      cumulativeGasSpendUsd: cumulativeGas,
      winCount,
      lossCount,
      tradeCount,
      winRatePct,
      winLossRatio,
    };
  });

  const totalTrades = totalWins + totalLosses;
  const overallWinRatePct = totalTrades > 0 ? Math.round((totalWins / totalTrades) * 100) : 0;
  const winLossRatioLabel =
    totalTrades === 0
      ? '0:0'
      : totalLosses === 0
        ? `${totalWins}:0`
        : `${(totalWins / totalLosses).toFixed(2)}:1`;
  const avgDailyPnlUsd = activeDays > 0 ? round2(cumulativePnl / activeDays) : 0;

  return {
    points,
    totalNetPnlUsd: cumulativePnl,
    totalGasSpendUsd: cumulativeGas,
    totalWins,
    totalLosses,
    totalTrades,
    overallWinRatePct,
    winLossRatioLabel,
    avgDailyPnlUsd,
    activeDays,
    bestDay,
  };
}

