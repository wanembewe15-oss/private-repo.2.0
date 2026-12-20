import { useCallback, useEffect, useState } from 'react';
import { Activity, PauseCircle, PlayCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import type { CexDexOpportunity } from '../lib/cexDexScanner.ts';
import type { DryRunWorkerStatus } from '../lib/dryRunWorker.ts';
import type { MevShareStreamStatus } from '../lib/mevShareStream.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { OperatorGuardCard } from './OperatorGuardCard.tsx';

interface PanelData {
  worker: DryRunWorkerStatus;
  mevShare: MevShareStreamStatus;
  opportunities: CexDexOpportunity[];
  quoteErrors: Record<string, string>;
  updatedAt: number;
}

interface OperationalStreamsPanelProps {
  maxGasGwei: number | null;
}

export function OperationalStreamsPanel({ maxGasGwei }: OperationalStreamsPanelProps) {
  const [data, setData] = useState<PanelData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [maxBorrowUsdInput, setMaxBorrowUsdInput] = useState('25000');
  const [manualBorrowUsdInput, setManualBorrowUsdInput] = useState('5000');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [workerResponse, streamResponse, marketResponse] = await Promise.all([
        fetch('/api/worker/status'),
        fetch('/api/streams/status'),
        fetch('/api/cex-dex/opportunities'),
      ]);
      const workerPayload = await readApiJson<{
        worker: DryRunWorkerStatus;
        timestamp: number;
      }>(workerResponse, '/api/worker/status');
      const streamPayload = await readApiJson<{
        mevShare: MevShareStreamStatus;
        timestamp: number;
      }>(streamResponse, '/api/streams/status');
      const marketPayload = await readApiJson<{
        opportunities: CexDexOpportunity[];
        quoteErrors: Record<string, string>;
        timestamp: number;
      }>(marketResponse, '/api/cex-dex/opportunities');
      setData({
        worker: workerPayload.worker,
        mevShare: streamPayload.mevShare,
        opportunities: marketPayload.opportunities,
        quoteErrors: marketPayload.quoteErrors,
        updatedAt: marketPayload.timestamp,
      });
      setMaxBorrowUsdInput(String(workerPayload.worker.maxBorrowUsd));
      setManualBorrowUsdInput(String(workerPayload.worker.manualBorrowUsd));
      setError(null);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : String(requestError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    let active = true;
    const updateGasLimit = async () => {
      const response = await fetch('/api/worker/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxGasGwei }),
      });
      const payload = await readApiJson<{ worker: DryRunWorkerStatus }>(
        response,
        '/api/worker/config'
      );
      if (active) {
        setData((current) => current ? { ...current, worker: payload.worker } : current);
      }
    };
    void updateGasLimit().catch((requestError: unknown) => {
      if (active) {
        setError(requestError instanceof Error ? requestError.message : String(requestError));
      }
    });
    return () => {
      active = false;
    };
  }, [maxGasGwei]);

  const updateWorkerConfig = async (config: {
    borrowSizingMode?: DryRunWorkerStatus['borrowSizingMode'];
    maxBorrowUsd?: number;
    manualBorrowUsd?: number;
  }) => {
    const response = await fetch('/api/worker/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    const payload = await readApiJson<{ worker: DryRunWorkerStatus }>(
      response,
      '/api/worker/config'
    );
    setData((current) => current ? { ...current, worker: payload.worker } : current);
  };

  const controlWorker = async () => {
    setActionPending(true);
    try {
      const starting = data?.worker.state !== 'running';
      const endpoint = starting ? '/api/worker/start' : '/api/worker/stop';
      const response = await fetch(endpoint, {
        method: 'POST',
        ...(starting
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ maxGasGwei }),
            }
          : {}),
      });
      await readApiJson<{ worker: DryRunWorkerStatus }>(response, endpoint);
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : String(requestError));
    } finally {
      setActionPending(false);
    }
  };

  const statusColor =
    data?.mevShare.state === 'connected'
      ? 'text-emerald-500'
      : data?.mevShare.state === 'reconnecting'
        ? 'text-amber-500'
        : 'text-slate-400';

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-amber-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              24/7 Worker &amp; Streams
            </h2>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Read-only market monitoring and dry-run guardrails. No signing, nonce allocation, or transaction submission.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void controlWorker()}
            disabled={actionPending || !data}
            className="inline-flex items-center gap-1 rounded-md bg-amber-500 px-2.5 py-1.5 text-[11px] font-semibold text-slate-950 disabled:opacity-50"
          >
            {data?.worker.state === 'running' ? (
              <PauseCircle className="h-3.5 w-3.5" />
            ) : (
              <PlayCircle className="h-3.5 w-3.5" />
            )}
            {data?.worker.state === 'running' ? 'Stop monitor' : 'Start monitor'}
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </p>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">MEV-Share stream</span>
            <span className={`text-[11px] font-semibold uppercase ${statusColor}`}>
              {data?.mevShare.state ?? 'loading'}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {data?.mevShare.matchedEvents ?? 0} matching pool-hint events · {data?.mevShare.reconnectCount ?? 0} reconnects
          </p>
          {data?.mevShare.lastError && (
            <p className="mt-1 truncate text-[10px] text-amber-600 dark:text-amber-400">
              {data.mevShare.lastError}
            </p>
          )}
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">Dry-run monitor</span>
            <span className="text-[11px] font-semibold uppercase text-slate-500">
              {data?.worker.state ?? 'loading'}
            </span>
          </div>
          <p className="mt-1 flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-3 w-3 text-emerald-500" />
            DRY_RUN enforced · live execution unavailable
          </p>
          <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
            Min net ${data?.worker.minNetProfitUsd ?? '—'} · max gas {data?.worker.maxGasGwei ?? '—'} Gwei · paper loss cap ${data?.worker.maxDailyLossUsd ?? '—'}
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-500">
              Borrow sizing
              <select
                aria-label="Worker borrow sizing mode"
                value={data?.worker.borrowSizingMode ?? 'auto_optimal'}
                onChange={(event) => {
                  void updateWorkerConfig({
                    borrowSizingMode: event.target.value as DryRunWorkerStatus['borrowSizingMode'],
                  }).catch((requestError: unknown) => {
                    setError(requestError instanceof Error ? requestError.message : String(requestError));
                  });
                }}
                className="mt-1 w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-[10px] text-slate-700 dark:text-slate-300"
              >
                <option value="auto_optimal">Auto-Optimal</option>
                <option value="manual_fixed">Manual Fixed</option>
              </select>
            </label>
            <label className="text-[9px] text-slate-500">
              Max borrow USD
              <input
                aria-label="Worker maximum borrow USD"
                type="number"
                min="1"
                step="any"
                value={maxBorrowUsdInput}
                onChange={(event) => setMaxBorrowUsdInput(event.target.value)}
                onBlur={() => {
                  const value = Number(maxBorrowUsdInput);
                  if (Number.isFinite(value) && value > 0) {
                    void updateWorkerConfig({ maxBorrowUsd: value }).catch((requestError: unknown) => {
                      setError(requestError instanceof Error ? requestError.message : String(requestError));
                    });
                  }
                }}
                className="mt-1 w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-[10px] text-slate-700 dark:text-slate-300"
              />
            </label>
            <label className="col-span-2 text-[9px] text-slate-500">
              Manual fixed USD
              <input
                aria-label="Worker manual fixed borrow USD"
                type="number"
                min="1"
                step="any"
                value={manualBorrowUsdInput}
                disabled={data?.worker.borrowSizingMode !== 'manual_fixed'}
                onChange={(event) => setManualBorrowUsdInput(event.target.value)}
                onBlur={() => {
                  const value = Number(manualBorrowUsdInput);
                  if (Number.isFinite(value) && value > 0) {
                    void updateWorkerConfig({ manualBorrowUsd: value }).catch((requestError: unknown) => {
                      setError(requestError instanceof Error ? requestError.message : String(requestError));
                    });
                  }
                }}
                className="mt-1 w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-[10px] text-slate-700 dark:text-slate-300 disabled:opacity-50"
              />
            </label>
          </div>
          {data?.worker.pauseReason && (
            <p className="mt-1 text-[10px] text-red-500">{data.worker.pauseReason}</p>
          )}
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            CEX-DEX spread alerts
          </h3>
          <span className="text-[10px] text-slate-500">Inventory / Dual-Leg Execution</span>
        </div>
        {data?.opportunities.filter((item) => item.netSpreadUsd > 0).slice(0, 5).length ? (
          <div className="space-y-1.5">
            {data.opportunities
              .filter((item) => item.netSpreadUsd > 0)
              .slice(0, 5)
              .map((item, index) => (
                <div
                  key={`${item.pair}-${item.venue}-${item.direction}-${index}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-emerald-500/5 px-3 py-2 text-[11px]"
                >
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    {item.pair} · {item.venue} · {item.direction.replace('_', ' → ')}
                  </span>
                  <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                    +${item.netSpreadUsd.toFixed(2)} ({item.netSpreadBps.toFixed(1)} bps)
                  </span>
                </div>
              ))}
          </div>
        ) : (
          <p className="rounded-md bg-slate-50 dark:bg-slate-900 px-3 py-2 text-[11px] text-slate-500">
            No positive net spread alerts at this time.
          </p>
        )}
        {data && Object.keys(data.quoteErrors).length > 0 && (
          <p className="mt-2 text-[10px] text-amber-600 dark:text-amber-400">
            Venue fallback status: {Object.keys(data.quoteErrors).join(', ')} unavailable.
          </p>
        )}
      </div>

      <OperatorGuardCard />

      <div>
        <h3 className="mb-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
          Recent structured monitor logs
        </h3>
        <div className="max-h-28 space-y-1 overflow-y-auto rounded-md bg-slate-50 dark:bg-slate-950 p-2">
          {(data?.worker.logs ?? []).slice(-5).reverse().map((entry, index) => (
            <p key={`${entry.at}-${index}`} className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
              {new Date(entry.at).toLocaleTimeString()} [{entry.level}] {entry.message}
              {entry.bestNetProfitUsd !== undefined
                ? ` · best $${entry.bestNetProfitUsd.toFixed(2)} / ${entry.gasGwei?.toFixed(4)} Gwei${entry.borrowUsd !== undefined ? ` · $${entry.borrowUsd.toFixed(2)} size` : ''}`
                : ''}
            </p>
          ))}
          {!data?.worker.logs.length && (
            <p className="text-[10px] text-slate-500">No worker activity yet.</p>
          )}
        </div>
      </div>
    </section>
  );
}
