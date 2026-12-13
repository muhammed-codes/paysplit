import { ProviderError } from './ports';

/** Small fetch wrapper with a timeout. Network failures and 5xx are retryable; 4xx are not. */
export async function callJson<T>(
  provider: string,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<{ status: number; body: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      throw new ProviderError(provider, `Non-JSON response (${res.status})`, res.status >= 500);
    }
    if (res.status >= 500) throw new ProviderError(provider, `Server error ${res.status}`, true);
    return { status: res.status, body: body as T };
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(provider, err instanceof Error ? err.message : 'Network error', true);
  } finally {
    clearTimeout(timer);
  }
}
