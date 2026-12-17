import type { Config } from '../config.ts';
import type { AdminDeps } from './context.ts';

// Xmax points balance sampler and consumption-rate estimator (docs/plans/admin.md).

export const POINTS_SAMPLE_INTERVAL_MS = 10 * 60_000;
export const POINTS_FRESH_MS = 15 * 60_000;
export const POINTS_RETENTION_MS = 30 * 86_400_000;
export const POINTS_WINDOW_24H_MS = 24 * 3_600_000;
export const POINTS_HISTORY_7D_MS = 7 * 86_400_000;

export type PointsPoint = { readonly at: number; readonly balance: number };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseBalance(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Reads data.currentBalance from Xmax GET /points/balance using the permanent API key. */
export async function fetchPointsBalance(config: Config, fetchImpl: typeof fetch): Promise<number | null> {
  const { apiKey, apiBase } = config.xmax;
  if (!apiKey || !apiBase) return null;
  try {
    const res = await fetchImpl(`${apiBase}/points/balance`, {
      method: 'GET',
      redirect: 'error',
      headers: { Accept: 'application/json', 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as unknown;
    const data = isObject(payload) && isObject(payload.data) ? payload.data : null;
    return data ? parseBalance(data.currentBalance) : null;
  } catch {
    return null;
  }
}

/** Fetches the current balance, records one snapshot, and prunes rows older than 30 days. */
export async function samplePoints(deps: AdminDeps): Promise<number | null> {
  const balance = await fetchPointsBalance(deps.config, deps.fetchImpl);
  if (balance === null) return null;
  const at = deps.now();
  deps.db.prepare('INSERT OR REPLACE INTO points_snapshot (at, balance) VALUES (?, ?)').run(at, balance);
  deps.db.prepare('DELETE FROM points_snapshot WHERE at < ?').run(at - POINTS_RETENTION_MS);
  return balance;
}

/**
 * Points consumed per hour across oldest-first snapshots.
 * Intervals where the balance rose are treated as top-ups and skipped (both points and time).
 */
export function computePointsRate(snapshots: readonly PointsPoint[]): number | null {
  if (snapshots.length < 2) return null;
  let used = 0;
  let elapsedMs = 0;
  for (let i = 1; i < snapshots.length; i += 1) {
    const prev = snapshots[i - 1]!;
    const cur = snapshots[i]!;
    const dt = cur.at - prev.at;
    if (dt <= 0 || cur.balance > prev.balance) continue;
    used += prev.balance - cur.balance;
    elapsedMs += dt;
  }
  if (elapsedMs <= 0) return null;
  return used / (elapsedMs / 3_600_000);
}

/** Samples every 10 minutes in the background. Started in server.ts only, never in buildApp. */
export function startPointsSampler(deps: AdminDeps): () => void {
  void samplePoints(deps).catch(() => undefined);
  const timer = setInterval(() => {
    void samplePoints(deps).catch(() => undefined);
  }, POINTS_SAMPLE_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
