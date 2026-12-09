import { readApiJson } from './apiResponse.ts';

const OFFSET_KEY = '__vektorUtcOffsetMs';
const SYNCED_AT_KEY = '__vektorUtcSyncedAt';
const STORAGE_KEY = 'vektor:utc_offset_ms';

type GlobalClockStore = typeof globalThis & {
  [OFFSET_KEY]?: number;
  [SYNCED_AT_KEY]?: number;
};

let inflightSync: Promise<number> | null = null;

export function getUtcClockOffsetMs(): number {
  const store = globalThis as GlobalClockStore;
  const val = store[OFFSET_KEY];
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const saved = window.sessionStorage.getItem(STORAGE_KEY);
      if (saved !== null) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed)) {
          store[OFFSET_KEY] = parsed;
          return parsed;
        }
      }
    }
  } catch {
    // ignore storage restriction
  }
  return 0;
}

export function getSyncedUtcMs(): number {
  return Date.now() + getUtcClockOffsetMs();
}

export function getSyncedUtcSeconds(): number {
  return Math.floor(getSyncedUtcMs() / 1000);
}

export async function syncServerUtcClock(force = false): Promise<number> {
  const store = globalThis as GlobalClockStore;
  const lastSynced = store[SYNCED_AT_KEY] ?? 0;
  if (!force && lastSynced > 0 && Date.now() - lastSynced < 300_000) {
    return getUtcClockOffsetMs();
  }
  if (inflightSync) {
    return inflightSync;
  }

  inflightSync = (async () => {
    try {
      const t0 = Date.now();
      const res = await fetch('/api/time', { cache: 'no-store' });
      const t1 = Date.now();
      const data = await readApiJson<{ utcMs?: number }>(res, '/api/time');
      if (typeof data.utcMs === 'number' && Number.isFinite(data.utcMs)) {
        const midpoint = t0 + (t1 - t0) / 2;
        const offset = Math.round(data.utcMs - midpoint);
        store[OFFSET_KEY] = offset;
        store[SYNCED_AT_KEY] = t1;
        try {
          if (typeof window !== 'undefined' && window.sessionStorage) {
            window.sessionStorage.setItem(STORAGE_KEY, String(offset));
          }
        } catch {
          // ignore storage restriction
        }
        return offset;
      }
    } catch {
      // Keep previously measured offset if network request fails
    } finally {
      inflightSync = null;
    }
    return getUtcClockOffsetMs();
  })();

  return inflightSync;
}
