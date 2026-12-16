import type { Config } from './config.ts';

// The one call made with the permanent key: a temporary key (after shanshang apps/server/src/lib/xmax.js).

export class UpstreamError extends Error {}

export async function issueTemporaryKey(config: Config, fetchImpl: typeof fetch, now: number): Promise<{ key: string; expiresAt: number }> {
  const { apiKey, apiBase, keyExpireSeconds, keyPointsLimit } = config.xmax;
  let data: Record<string, unknown> | undefined;
  try {
    const res = await fetchImpl(`${apiBase}/temporary-api-key`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Api-Key': apiKey },
      body: JSON.stringify({ expireSeconds: keyExpireSeconds, pointsLimit: keyPointsLimit }),
      signal: AbortSignal.timeout(10_000),
    });
    const payload = (await res.json()) as { data?: Record<string, unknown> };
    data = res.ok ? payload?.data : undefined;
  } catch {
    throw new UpstreamError('temporary key request failed');
  }
  const key = data?.temporaryApiKey;
  if (typeof key !== 'string' || !key) throw new UpstreamError('no temporary key in the response');
  const cap = now + keyExpireSeconds * 1000;
  return { key, expiresAt: Math.min(cap, upstreamExpiry(data?.expireTimestamp) ?? cap) };
}

// Seen as seconds, milliseconds and ISO strings.
function upstreamExpiry(value: unknown): number | null {
  const n = typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : typeof value === 'string' ? Date.parse(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return n < 1e12 ? n * 1000 : n;
}
