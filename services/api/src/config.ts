// Service settings from the environment. Limits from the plan are checked here, so a wrong .env stops the start.

export type Garment = { readonly id: string; readonly name: string; readonly url: string };

/** One official catalog character seed; see CHARACTERS in .env.example. */
export type CharacterSeed = {
  readonly name: string;
  readonly prompt: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
};

export type Config = {
  readonly host: string;
  readonly port: number;
  readonly dbPath: string;
  readonly ticketSecret: string;
  readonly allowedOrigins: readonly string[];
  /** Proxies whose X-Forwarded-For is believed (nginx on the same host: 127.0.0.1). Empty: the socket address is the client. */
  readonly trustProxy: readonly string[];
  /** The admin page's origin (https://47.116.6.0); admin requests that change things must carry it. Empty: admin is off. */
  readonly adminOrigin: string;
  /** Garments a session may try on; relay refuses any other reference image. */
  readonly garments: readonly Garment[];
  /** Seed the 37 bundled official presets into catalog_character on first start (PRESET_SEED=0 disables). */
  readonly seedPresets: boolean;
  /** Public origin including any reverse-proxy path, e.g. https://host/avtryon; empty uses the request origin. */
  readonly publicBase: string;
  /** Official character catalog entries imported once when catalog_character is empty. */
  readonly characters: readonly CharacterSeed[];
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

// GARMENTS=name|https-url,name|https-url (images already uploaded to Xmax storage).
function parseGarments(value: string | undefined): Garment[] {
  return list(value).map((item, i) => {
    const bar = item.lastIndexOf('|');
    const name = item.slice(0, bar).trim();
    const url = item.slice(bar + 1).trim();
    if (bar < 1 || !name || !/^https:\/\/[^\s|]+$/.test(url)) throw new Error(`GARMENTS item ${i + 1} must be name|https-url`);
    return { id: `g${i + 1}`, name, url };
  });
}

// CHARACTERS=name|https-url|width|height|bytes|prompt, comma-separated. The prompt is the rest of the item (may contain |).
function parseCharacters(value: string | undefined): CharacterSeed[] {
  return list(value).map((item, i) => {
    const parts = item.split('|');
    const name = (parts[0] ?? '').trim();
    const url = (parts[1] ?? '').trim();
    const width = Number((parts[2] ?? '').trim());
    const height = Number((parts[3] ?? '').trim());
    const bytes = Number((parts[4] ?? '').trim());
    const prompt = parts.slice(5).join('|').trim();
    if (parts.length < 5 || !name || !/^https:\/\/[^\s|]+$/.test(url) ||
      ![width, height, bytes].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error(`CHARACTERS item ${i + 1} must be name|https-url|width|height|bytes|prompt`);
    }
    return { name, prompt, url, width, height, bytes };
  });
}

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
    trustProxy: list(env.TRUST_PROXY),
    adminOrigin: (env.ADMIN_ORIGIN ?? '').replace(/\/+$/, ''),
    garments: parseGarments(env.GARMENTS),
    characters: parseCharacters(env.CHARACTERS),
    seedPresets: env.PRESET_SEED !== '0',
    publicBase: (env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, ''),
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
