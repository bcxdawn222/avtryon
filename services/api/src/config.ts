// Service settings from the environment. Limits from the plan are checked here, so a wrong .env stops the start.

export type Config = {
  readonly host: string;
  readonly port: number;
  readonly dbPath: string;
  readonly ticketSecret: string;
  readonly allowedOrigins: readonly string[];
  readonly garmentUrls: readonly string[];
  readonly xmax: {
    readonly apiKey: string;
    readonly apiBase: string;
    readonly keyExpireSeconds: number;
    readonly keyPointsLimit: number;
    readonly model: string;
    /** Sent upstream as X-SDK-Version; the SDK version apps/ui bundles. */
    readonly sdkVersion: string;
  };
};

/** Plan PR5a: one temporary key covers at most 15 minutes and 600 points. */
export const KEY_LIMITS = { seconds: 900, points: 600 } as const;

const list = (value: string | undefined) => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);

function int(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const ticketSecret = env.TICKET_SECRET ?? '';
  if (ticketSecret.length < 32) throw new Error('TICKET_SECRET must be at least 32 characters');
  const keyExpireSeconds = int(env.XMAX_KEY_EXPIRE_SECONDS, KEY_LIMITS.seconds, 'XMAX_KEY_EXPIRE_SECONDS');
  const keyPointsLimit = int(env.XMAX_KEY_POINTS_LIMIT, KEY_LIMITS.points, 'XMAX_KEY_POINTS_LIMIT');
  if (keyExpireSeconds > KEY_LIMITS.seconds) throw new Error(`XMAX_KEY_EXPIRE_SECONDS above ${KEY_LIMITS.seconds}`);
  if (keyPointsLimit > KEY_LIMITS.points) throw new Error(`XMAX_KEY_POINTS_LIMIT above ${KEY_LIMITS.points}`);
  return {
    host: env.HOST || '127.0.0.1',
    port: int(env.PORT, 8310, 'PORT'),
    dbPath: env.DB_PATH || 'data/avtryon.db',
    ticketSecret,
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    garmentUrls: list(env.GARMENT_URLS),
    xmax: {
      apiKey: env.XMAX_API_KEY ?? '',
      apiBase: (env.XMAX_API_BASE ?? '').replace(/\/+$/, ''),
      keyExpireSeconds,
      keyPointsLimit,
      model: env.XMAX_MODEL || 'x2.1',
      sdkVersion: '1.1.4',
    },
  };
}
