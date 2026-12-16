import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Config } from './config.ts';

// The calls made with the permanent key: a temporary key, and uploading a picture to Xmax's COS bucket (after
// shanshang apps/server/src/lib/xmax.js).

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

export const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
export type ImageType = keyof typeof IMAGE_TYPES;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Uploads a picture as the SDK does: GET /cos/sts for temporary COS credentials, PUT under the given prefix, and the
 * public URL is the reference Xmax reads. The object name is ours and ASCII only.
 */
export async function uploadImage(config: Config, fetchImpl: typeof fetch, now: number, image: Uint8Array, type: ImageType): Promise<string> {
  const { apiKey, apiBase } = config.xmax;
  let sts: unknown;
  try {
    const res = await fetchImpl(`${apiBase}/cos/sts`, {
      method: 'GET',
      redirect: 'error',
      headers: { Accept: 'application/json', 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(10_000),
    });
    sts = res.ok ? ((await res.json()) as { data?: unknown })?.data : undefined;
  } catch {
    throw new UpstreamError('cos/sts request failed');
  }
  const cred = isObject(sts) && isObject(sts.credentials) ? sts.credentials : {};
  const { bucket, region, prefix } = isObject(sts) ? sts : {};
  // These end up in the host name and path, so only plain values pass.
  if (typeof cred.accessKeyId !== 'string' || !cred.accessKeyId || typeof cred.secretAccessKey !== 'string' || !cred.secretAccessKey ||
    typeof bucket !== 'string' || !/^[a-z0-9-]{1,64}$/.test(bucket) || typeof region !== 'string' || !/^[a-z0-9-]{1,32}$/.test(region) ||
    typeof prefix !== 'string' || !/^[A-Za-z0-9_/-]{0,200}$/.test(prefix)) {
    throw new UpstreamError('cos/sts returned no usable credentials');
  }
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const pathname = `/${prefix}${now}_${randomBytes(6).toString('hex')}.${IMAGE_TYPES[type]}`;
  const authorization = cosAuthorization({
    secretId: cred.accessKeyId, secretKey: cred.secretAccessKey, method: 'PUT', pathname, headers: { host }, nowSec: Math.floor(now / 1000),
  });
  let ok = false;
  try {
    const res = await fetchImpl(`https://${host}${pathname}`, {
      method: 'PUT',
      redirect: 'error',
      headers: { Authorization: authorization, 'Content-Type': type, 'x-cos-security-token': typeof cred.sessionToken === 'string' ? cred.sessionToken : '' },
      body: new Uint8Array(image),
      signal: AbortSignal.timeout(30_000),
    });
    ok = res.ok;
    await res.body?.cancel().catch(() => undefined);
  } catch {
    throw new UpstreamError('cos upload failed');
  }
  if (!ok) throw new UpstreamError('cos upload refused');
  return `https://${host}${pathname}`;
}

// COS wants encodeURIComponent plus !'()*.
const cosEncode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const hmacSha1 = (key: string, s: string) => createHmac('sha1', key).update(s).digest('hex');

/** COS v5 request signature (q-sign-algorithm=sha1), signing the given headers and no URL parameters. */
export function cosAuthorization(input: {
  secretId: string; secretKey: string; method: string; pathname: string; headers: Record<string, string>; nowSec: number; ttlSec?: number;
}): string {
  const keyTime = `${input.nowSec - 60};${input.nowSec + (input.ttlSec ?? 600)}`;
  const entries = Object.entries(input.headers)
    .map(([k, v]) => [cosEncode(k.toLowerCase()), cosEncode(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const httpString = `${input.method.toLowerCase()}\n${input.pathname}\n\n${entries.map(([k, v]) => `${k}=${v}`).join('&')}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1(httpString)}\n`;
  const signature = hmacSha1(hmacSha1(input.secretKey, keyTime), stringToSign);
  return [
    'q-sign-algorithm=sha1', `q-ak=${input.secretId}`, `q-sign-time=${keyTime}`, `q-key-time=${keyTime}`,
    `q-header-list=${entries.map(([k]) => k).join(';')}`, 'q-url-param-list=', `q-signature=${signature}`,
  ].join('&');
}

// Seen as seconds, milliseconds and ISO strings.
function upstreamExpiry(value: unknown): number | null {
  const n = typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : typeof value === 'string' ? Date.parse(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return n < 1e12 ? n * 1000 : n;
}
