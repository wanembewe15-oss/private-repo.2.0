/**
 * Safe fetch layer for /api/ routes.
 *
 * On static hosting (e.g. Vercel without a server backend) /api/* requests
 * return a plain-text 404 page. Calling .json() on that body throws
 * "Unexpected token 'T', 'The page c'... is not valid JSON".
 * Every helper here checks response.ok AND the JSON content-type before
 * parsing, and reports `unavailable` when the backend is missing so callers
 * can fall back to client-side data sources.
 */

export type SafeApiResult<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'error'; reason: string };

let apiUnavailableLatched = false;
let availabilityListeners: Array<(available: boolean) => void> = [];

export function isApiUnavailable(): boolean {
  return apiUnavailableLatched;
}

export function onApiAvailabilityChange(cb: (available: boolean) => void): () => void {
  availabilityListeners.push(cb);
  return () => {
    availabilityListeners = availabilityListeners.filter((l) => l !== cb);
  };
}

function markUnavailable(reason: string): void {
  if (!apiUnavailableLatched) {
    apiUnavailableLatched = true;
    for (const l of availabilityListeners) {
      try {
        l(false);
      } catch {
        // listener errors must not break fetching
      }
    }
  }
  if (import.meta.env?.DEV) console.warn('[safeApi] backend unavailable:', reason);
}

export function looksLikeJsonResponse(res: Response): boolean {
  const ct = res.headers.get('content-type') ?? '';
  return ct.includes('application/json') || ct.includes('+json');
}

/** Fetch an /api/ route and parse JSON safely. Never throws for HTTP problems. */
export async function safeApiJson<T = unknown>(
  input: string,
  init?: RequestInit,
  fetchImpl: (i: RequestInfo | URL, r?: RequestInit) => Promise<Response> = fetch
): Promise<SafeApiResult<T>> {
  if (apiUnavailableLatched && !init?.method?.match(/^(POST|PUT|PATCH|DELETE)$/i)) {
    // GETs against a known-dead backend skip the network entirely
    return { kind: 'unavailable', reason: 'backend API is not deployed on this host' };
  }
  let res: Response;
  try {
    res = await fetchImpl(input, init);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'network error';
    markUnavailable(reason);
    return { kind: 'unavailable', reason };
  }
  if (!res.ok) {
    const reason = `HTTP ${res.status} from ${input}`;
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      markUnavailable(reason);
      return { kind: 'unavailable', reason };
    }
    return { kind: 'error', reason };
  }
  if (!looksLikeJsonResponse(res)) {
    markUnavailable(`non-JSON response (content-type: ${res.headers.get('content-type')}) from ${input}`);
    return { kind: 'unavailable', reason: `${input} did not return JSON` };
  }
  try {
    const data = (await res.json()) as T;
    return { kind: 'ok', data };
  } catch (err) {
    markUnavailable(`malformed JSON from ${input}`);
    return { kind: 'unavailable', reason: err instanceof Error ? err.message : 'invalid JSON' };
  }
}
