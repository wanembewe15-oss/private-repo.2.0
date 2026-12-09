export async function readApiJson<T = Record<string, unknown>>(
  response: Response,
  endpoint: string
): Promise<T> {
  const body = await response.text();
  let payload: unknown;

  try {
    payload = body ? JSON.parse(body) : {};
  } catch {
    const excerpt = body.replace(/\s+/g, ' ').trim().slice(0, 180);
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
    throw new Error(
      `${endpoint} returned a non-JSON response (HTTP ${status})${excerpt ? `: ${excerpt}` : '.'}`
    );
  }

  if (!response.ok) {
    const details =
      payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
        ? payload.error
        : response.statusText || 'Request failed';
    throw new Error(`${endpoint} failed (HTTP ${response.status}): ${details}`);
  }

  return payload as T;
}