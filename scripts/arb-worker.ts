const baseUrl = (
  process.env.VEKTOR_SERVER_URL ??
  `http://127.0.0.1:${process.env.DEFAULT_APP_PORT || process.env.PORT || 3000}`
).replace(/\/+$/, '');

let stopping = false;
let lastLogAt = 0;

async function request(path: string, method = 'GET'): Promise<unknown> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(5_000),
  });
  const payload = (await response.json()) as { error?: string };
  if (!response.ok) {
    throw new Error(payload.error ?? `Worker API returned HTTP ${response.status}.`);
  }
  return payload;
}

async function main(): Promise<void> {
  await request('/api/worker/start', 'POST');
  console.log(JSON.stringify({ at: Date.now(), event: 'dry_run_monitor_started', baseUrl }));

  while (!stopping) {
    try {
      const payload = (await request('/api/worker/status')) as {
        worker?: { state?: string; logs?: Array<{ at: number; level: string; message: string }> };
      };
      for (const log of payload.worker?.logs ?? []) {
        if (log.at <= lastLogAt) continue;
        console.log(JSON.stringify({ at: log.at, level: log.level, message: log.message }));
        lastLogAt = Math.max(lastLogAt, log.at);
      }
      if (payload.worker?.state === 'paused') {
        console.error(JSON.stringify({ at: Date.now(), event: 'monitor_paused' }));
        break;
      }
    } catch (error) {
      console.error(JSON.stringify({
        at: Date.now(),
        level: 'error',
        message: error instanceof Error ? error.message : String(error),
      }));
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }

  await request('/api/worker/stop', 'POST');
  console.log(JSON.stringify({ at: Date.now(), event: 'dry_run_monitor_stopped' }));
}

process.once('SIGINT', () => {
  stopping = true;
});
process.once('SIGTERM', () => {
  stopping = true;
});

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
