export class ExecutionDisabledError extends Error {
  readonly statusCode = 403;

  constructor(
    message = 'Live transaction execution is disabled (LIVE_EXECUTION_ENABLED=false). Simulation-only mode is enforced.'
  ) {
    super(message);
    this.name = 'ExecutionDisabledError';
  }
}

export interface ExecutionPolicy {
  liveExecutionEnabled: boolean;
  simulationOnly: boolean;
  envSetting: 'true' | 'false';
  allowedRecordStatuses: readonly ('waiting' | 'dry_run' | 'confirmed' | 'failed')[];
  allowedRecordModes: readonly ('paper_dry_run' | 'queued' | 'onchain')[];
  reason: string;
}

/**
 * Authoritative server execution policy controlled exclusively via server environment (`LIVE_EXECUTION_ENABLED`).
 * Defaults to simulation-only ("false") unless LIVE_EXECUTION_ENABLED="true" is explicitly set on the server.
 * Client headers or query params cannot override this policy.
 */
export function getServerExecutionPolicy(): ExecutionPolicy {
  const rawEnv =
    typeof process !== 'undefined' && process.env ? process.env.LIVE_EXECUTION_ENABLED : undefined;
  const enabled = (rawEnv ?? 'false').trim().toLowerCase() === 'true';

  if (enabled) {
    return {
      liveExecutionEnabled: true,
      simulationOnly: false,
      envSetting: 'true',
      allowedRecordStatuses: ['waiting', 'dry_run', 'confirmed', 'failed'] as const,
      allowedRecordModes: ['paper_dry_run', 'queued', 'onchain'] as const,
      reason:
        'Self-custody live wallet execution is unlocked (LIVE_EXECUTION_ENABLED=true). Every transaction requires live eth_call pre-flight verification and your connected wallet signature.',
    };
  }

  return {
    liveExecutionEnabled: false,
    simulationOnly: true,
    envSetting: 'false',
    allowedRecordStatuses: ['waiting', 'dry_run', 'failed'] as const,
    allowedRecordModes: ['paper_dry_run', 'queued'] as const,
    reason:
      'Live transaction execution is disabled (LIVE_EXECUTION_ENABLED=false). Set LIVE_EXECUTION_ENABLED="true" in server Secrets to unlock wallet-signed deployment and execution.',
  };
}

export function isLiveExecutionEnabled(): boolean {
  return getServerExecutionPolicy().liveExecutionEnabled;
}

export function assertSimulationOnlyExecutionRequest(payload: {
  mode?: unknown;
  status?: unknown;
  dryRunOnly?: unknown;
  liveExecute?: unknown;
  broadcast?: unknown;
}): void {
  if (isLiveExecutionEnabled()) {
    return;
  }
  if (
    payload.mode === 'onchain' ||
    payload.status === 'confirmed' ||
    payload.dryRunOnly === false ||
    payload.liveExecute === true ||
    payload.broadcast === true
  ) {
    throw new ExecutionDisabledError();
  }
}

export type ExecutionMode = 'simulation' | 'live';

export function resolveEffectiveExecutionMode(
  serverLiveAllowed: boolean,
  requestedMode: ExecutionMode
): {
  mode: ExecutionMode;
  effectiveLive: boolean;
  lockedByServer: boolean;
} {
  if (!serverLiveAllowed) {
    return {
      mode: 'simulation',
      effectiveLive: false,
      lockedByServer: true,
    };
  }
  if (requestedMode === 'live') {
    return {
      mode: 'live',
      effectiveLive: true,
      lockedByServer: false,
    };
  }
  return {
    mode: 'simulation',
    effectiveLive: false,
    lockedByServer: false,
  };
}

