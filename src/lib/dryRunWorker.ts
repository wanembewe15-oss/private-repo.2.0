export interface DryRunWorkerConfig {
  minNetProfitUsd: number;
  maxGasGwei: number;
  maxDailyLossUsd: number;
  intervalMs: number;
  maxConsecutiveFailures: number;
  borrowSizingMode: 'auto_optimal' | 'manual_fixed';
  maxBorrowUsd: number;
  manualBorrowUsd: number;
}

export interface DryRunObservation {
  bestNetProfitUsd: number;
  gasGwei: number;
  lossUsd?: number;
  failed?: boolean;
  summary?: string;
  evaluatedBorrowUsd?: number;
}

export interface DryRunWorkerLog {
  at: number;
  level: 'info' | 'warning' | 'error';
  message: string;
  bestNetProfitUsd?: number;
  gasGwei?: number;
  borrowUsd?: number;
}

export interface DryRunWorkerStatus {
  state: 'stopped' | 'running' | 'paused';
  dryRun: true;
  liveExecutionArmed: false;
  inFlight: boolean;
  minNetProfitUsd: number;
  maxGasGwei: number;
  maxDailyLossUsd: number;
  borrowSizingMode: DryRunWorkerConfig['borrowSizingMode'];
  maxBorrowUsd: number;
  manualBorrowUsd: number;
  dailyLossUsd: number;
  consecutiveFailures: number;
  lastScanAt: number | null;
  pauseReason: string | null;
  logs: DryRunWorkerLog[];
}

export const DEFAULT_DRY_RUN_WORKER_CONFIG: DryRunWorkerConfig = {
  minNetProfitUsd: 10,
  maxGasGwei: 50,
  maxDailyLossUsd: 100,
  intervalMs: 15_000,
  maxConsecutiveFailures: 3,
  borrowSizingMode: 'auto_optimal',
  maxBorrowUsd: 25_000,
  manualBorrowUsd: 5_000,
};

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/https?:\/\/[^\s)]+/gi, (candidate) => {
    try {
      return new URL(candidate).origin;
    } catch {
      return '[redacted endpoint]';
    }
  });
}

export class DryRunWorker {
  private readonly config: DryRunWorkerConfig;
  private readonly defaultMaxGasGwei: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  private dailyLossUsd = 0;
  private dailyLossDay = new Date().toISOString().slice(0, 10);
  private consecutiveFailures = 0;
  private lastScanAt: number | null = null;
  private state: DryRunWorkerStatus['state'] = 'stopped';
  private pauseReason: string | null = null;
  private logs: DryRunWorkerLog[] = [];

  constructor(
    config: DryRunWorkerConfig = DEFAULT_DRY_RUN_WORKER_CONFIG,
    private readonly onTick: () => Promise<DryRunObservation>
  ) {
    this.config = { ...config };
    this.defaultMaxGasGwei = config.maxGasGwei;
  }

  setMaxGasGwei(maxGasGwei: number | null): DryRunWorkerStatus {
    if (
      maxGasGwei !== null &&
      (!Number.isFinite(maxGasGwei) || maxGasGwei < 0)
    ) {
      throw new RangeError('maxGasGwei must be null or a finite non-negative number.');
    }
    this.config.maxGasGwei = maxGasGwei ?? this.defaultMaxGasGwei;
    return this.getStatus();
  }

  configure(params: {
    maxGasGwei?: number | null;
    borrowSizingMode?: DryRunWorkerConfig['borrowSizingMode'];
    maxBorrowUsd?: number;
    manualBorrowUsd?: number;
  }): DryRunWorkerStatus {
    if (
      params.maxGasGwei !== undefined &&
      params.maxGasGwei !== null &&
      (!Number.isFinite(params.maxGasGwei) || params.maxGasGwei < 0)
    ) {
      throw new RangeError('maxGasGwei must be null or a finite non-negative number.');
    }
    if (
      params.borrowSizingMode !== undefined &&
      params.borrowSizingMode !== 'auto_optimal' &&
      params.borrowSizingMode !== 'manual_fixed'
    ) {
      throw new RangeError('borrowSizingMode must be auto_optimal or manual_fixed.');
    }
    for (const [label, value] of [
      ['maxBorrowUsd', params.maxBorrowUsd],
      ['manualBorrowUsd', params.manualBorrowUsd],
    ] as const) {
      if (value !== undefined && (!Number.isFinite(value) || value <= 0 || value > 100_000_000)) {
        throw new RangeError(`${label} must be greater than $0 and at most $100,000,000.`);
      }
    }
    if (params.maxGasGwei !== undefined) {
      this.config.maxGasGwei = params.maxGasGwei ?? this.defaultMaxGasGwei;
    }
    if (params.borrowSizingMode !== undefined) {
      this.config.borrowSizingMode = params.borrowSizingMode;
    }
    if (params.maxBorrowUsd !== undefined) this.config.maxBorrowUsd = params.maxBorrowUsd;
    if (params.manualBorrowUsd !== undefined) this.config.manualBorrowUsd = params.manualBorrowUsd;
    return this.getStatus();
  }

  getStatus(): DryRunWorkerStatus {
    this.resetDailyLossIfNeeded();
    return {
      state: this.state,
      dryRun: true,
      liveExecutionArmed: false,
      inFlight: this.inFlight,
      minNetProfitUsd: this.config.minNetProfitUsd,
      maxGasGwei: this.config.maxGasGwei,
      maxDailyLossUsd: this.config.maxDailyLossUsd,
      borrowSizingMode: this.config.borrowSizingMode,
      maxBorrowUsd: this.config.maxBorrowUsd,
      manualBorrowUsd: this.config.manualBorrowUsd,
      dailyLossUsd: this.dailyLossUsd,
      consecutiveFailures: this.consecutiveFailures,
      lastScanAt: this.lastScanAt,
      pauseReason: this.pauseReason,
      logs: this.logs.slice(-20),
    };
  }

  start(): DryRunWorkerStatus {
    if (this.state === 'running') return this.getStatus();
    this.consecutiveFailures = 0;
    this.state = 'running';
    this.pauseReason = null;
    this.log('info', 'Read-only dry-run monitor started; no transaction signing or submission is enabled.');
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.config.intervalMs);
    return this.getStatus();
  }

  stop(): DryRunWorkerStatus {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.state !== 'paused') this.state = 'stopped';
    this.log('info', 'Dry-run monitor stopped.');
    return this.getStatus();
  }

  async tick(): Promise<void> {
    if (this.state !== 'running' || this.inFlight) return;
    this.resetDailyLossIfNeeded();
    this.inFlight = true;
    try {
      const observation = await this.onTick();
      this.lastScanAt = Date.now();
      this.consecutiveFailures = observation.failed
        ? this.consecutiveFailures + 1
        : 0;
      if (observation.lossUsd && observation.lossUsd > 0) {
        this.dailyLossUsd += observation.lossUsd;
      }

      if (this.dailyLossUsd >= this.config.maxDailyLossUsd) {
        this.pause('Daily paper-loss limit reached.');
        return;
      }
      if (this.consecutiveFailures >= this.config.maxConsecutiveFailures) {
        this.pause('Consecutive dry-run failures reached the configured limit.');
        return;
      }
      if (observation.failed) {
        this.log('warning', observation.summary ?? 'Dry-run observation failed.');
      } else if (!Number.isFinite(observation.gasGwei) || observation.gasGwei < 0) {
        this.log('warning', 'Live network gas price is unavailable; observation was not evaluated.', observation);
      } else if (observation.gasGwei > this.config.maxGasGwei) {
        this.log('warning', 'Observation exceeds the configured gas ceiling.', observation);
      } else if (observation.bestNetProfitUsd < this.config.minNetProfitUsd) {
        this.log('info', 'No observation meets the minimum net-profit threshold.', observation);
      } else {
        this.log('info', observation.summary ?? 'Eligible observation found; no transaction was created.', observation);
      }
    } catch (error) {
      this.consecutiveFailures += 1;
      this.log('error', safeErrorMessage(error));
      if (this.consecutiveFailures >= this.config.maxConsecutiveFailures) {
        this.pause('Consecutive dry-run failures reached the configured limit.');
      }
    } finally {
      this.inFlight = false;
    }
  }

  private pause(reason: string): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.state = 'paused';
    this.pauseReason = reason;
    this.log('error', reason);
  }

  private resetDailyLossIfNeeded(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.dailyLossDay) {
      this.dailyLossDay = today;
      this.dailyLossUsd = 0;
    }
  }

  private log(
    level: DryRunWorkerLog['level'],
    message: string,
    observation?: DryRunObservation
  ): void {
    this.logs.push({
      at: Date.now(),
      level,
      message,
      ...(observation
        ? {
            bestNetProfitUsd: observation.bestNetProfitUsd,
            gasGwei: observation.gasGwei,
            ...(observation.evaluatedBorrowUsd !== undefined
              ? { borrowUsd: observation.evaluatedBorrowUsd }
              : {}),
          }
        : {}),
    });
    this.logs = this.logs.slice(-100);
  }
}
