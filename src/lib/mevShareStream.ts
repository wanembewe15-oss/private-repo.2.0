export interface MevShareHintSummary {
  hintTypes: Array<'txs' | 'logs'>;
  matchedPoolCount: number;
}

export interface MevShareStreamStatus {
  state: 'stopped' | 'connecting' | 'connected' | 'reconnecting';
  endpoint: string;
  connectedAt: number | null;
  lastEventAt: number | null;
  matchedEvents: number;
  reconnectCount: number;
  lastError: string | null;
}

export function resolveMevShareSseUrl(
  configuredUrl = process.env.MEV_SHARE_SSE_URL,
  network = process.env.MEV_SHARE_NETWORK
): string {
  const defaultHost =
    network?.toLowerCase() === 'sepolia'
      ? 'https://mev-share-sepolia.flashbots.net'
      : 'https://mev-share.flashbots.net';
  const url = new URL(configuredUrl?.trim() || defaultHost);
  if (url.protocol !== 'https:') {
    throw new Error('MEV_SHARE_SSE_URL must use HTTPS.');
  }
  return url.toString();
}

function getPublicEndpoint(endpoint: string): string {
  return new URL(endpoint).origin;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseMevShareHint(
  payload: unknown,
  trackedPoolAddresses: ReadonlySet<string> | readonly string[]
): MevShareHintSummary | null {
  let event = payload;
  if (typeof event === 'string') {
    try {
      event = JSON.parse(event) as unknown;
    } catch {
      return null;
    }
  }
  if (!isRecord(event)) return null;

  const hintTypes: MevShareHintSummary['hintTypes'] = [];
  if (Array.isArray(event.txs)) hintTypes.push('txs');
  if (Array.isArray(event.logs)) hintTypes.push('logs');
  if (hintTypes.length === 0) return null;

  const poolSet = new Set(
    Array.from(trackedPoolAddresses, (address) => address.toLowerCase())
  );
  const matchedPools = new Set<string>();
  if (Array.isArray(event.logs)) {
    for (const log of event.logs) {
      if (!isRecord(log) || typeof log.address !== 'string') continue;
      const address = log.address.toLowerCase();
      if (/^0x[0-9a-f]{40}$/.test(address) && poolSet.has(address)) {
        matchedPools.add(address);
      }
    }
  }

  return { hintTypes, matchedPoolCount: matchedPools.size };
}

export class MevShareStreamClient {
  private readonly endpoint: string;
  private readonly onHint: (hint: MevShareHintSummary) => void;
  private readonly onStatus?: (status: MevShareStreamStatus) => void;
  private readonly minRetryMs: number;
  private readonly maxRetryMs: number;
  private readonly trackedPools = new Set<string>();
  private abortController: AbortController | null = null;
  private running = false;
  private status: MevShareStreamStatus;

  constructor(options: {
    endpoint?: string;
    onHint: (hint: MevShareHintSummary) => void;
    onStatus?: (status: MevShareStreamStatus) => void;
    minRetryMs?: number;
    maxRetryMs?: number;
  }) {
    this.endpoint = options.endpoint ?? resolveMevShareSseUrl();
    this.onHint = options.onHint;
    this.onStatus = options.onStatus;
    this.minRetryMs = options.minRetryMs ?? 500;
    this.maxRetryMs = options.maxRetryMs ?? 30_000;
    this.status = {
      state: 'stopped',
      endpoint: getPublicEndpoint(this.endpoint),
      connectedAt: null,
      lastEventAt: null,
      matchedEvents: 0,
      reconnectCount: 0,
      lastError: null,
    };
  }

  setTrackedPools(addresses: Iterable<string>): void {
    this.trackedPools.clear();
    for (const address of addresses) {
      if (/^0x[0-9a-fA-F]{40}$/.test(address)) {
        this.trackedPools.add(address.toLowerCase());
      }
    }
  }

  getStatus(): MevShareStreamStatus {
    return { ...this.status };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.run();
  }

  stop(): void {
    this.running = false;
    this.abortController?.abort();
    this.abortController = null;
    this.updateStatus({ state: 'stopped' });
  }

  private updateStatus(patch: Partial<MevShareStreamStatus>): void {
    this.status = { ...this.status, ...patch };
    this.onStatus?.(this.getStatus());
  }

  private async run(): Promise<void> {
    let retryMs = this.minRetryMs;
    while (this.running) {
      this.abortController = new AbortController();
      this.updateStatus({
        state: this.status.reconnectCount === 0 ? 'connecting' : 'reconnecting',
      });
      try {
        const response = await fetch(this.endpoint, {
          headers: { Accept: 'text/event-stream' },
          signal: this.abortController.signal,
        });
        if (!response.ok || !response.body) {
          throw new Error(`MEV-Share returned HTTP ${response.status} without an SSE body.`);
        }

        retryMs = this.minRetryMs;
        this.updateStatus({
          state: 'connected',
          connectedAt: Date.now(),
          lastError: null,
        });
        await this.consume(response.body, this.abortController.signal);
        if (this.running) throw new Error('MEV-Share SSE connection closed.');
      } catch (error) {
        if (!this.running) break;
        this.updateStatus({
          state: 'reconnecting',
          reconnectCount: this.status.reconnectCount + 1,
          lastError: error instanceof Error ? error.message : String(error),
        });
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, retryMs);
          this.abortController?.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
        retryMs = Math.min(this.maxRetryMs, Math.max(this.minRetryMs, retryMs * 2));
      }
    }
    this.abortController = null;
  }

  private async consume(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let separator = /\r?\n\r?\n/.exec(buffer);
        while (separator && separator.index !== undefined) {
          const frame = buffer.slice(0, separator.index);
          buffer = buffer.slice(separator.index + separator[0].length);
          this.consumeFrame(frame);
          separator = /\r?\n\r?\n/.exec(buffer);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private consumeFrame(frame: string): void {
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) return;
    const hint = parseMevShareHint(data, this.trackedPools);
    if (!hint) return;
    this.updateStatus({
      lastEventAt: Date.now(),
      matchedEvents:
        this.status.matchedEvents + (hint.matchedPoolCount > 0 ? 1 : 0),
    });
    if (hint.matchedPoolCount > 0) this.onHint(hint);
  }
}
