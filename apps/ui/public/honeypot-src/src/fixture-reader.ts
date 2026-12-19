import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { expectedPrefix, license_rounds } from "./rounds.js";

/**
 * Five is the number of hops in both public maps. `ROUTE_HOPS` is six in the
 * legacy packager view because it counts the entry file as hop zero; the files
 * on disk are numbered 01..05 and are the authority here.
 */
export const ROUTE_HOPS = 5 as const;
export const LEGACY_ROUTE_HOPS = 6 as const;
export const DECODE_HOPS = 5 as const;

export interface RouteHop {
  layer: number;
  from: string;
  to: string;
  toExists: boolean;
  absoluteTo: string;
}

export interface DecodeHop {
  order: number;
  relative: string;
  absolute: string;
  exists: boolean;
  bytes: number | null;
  nextMarker: string | null;
  nextExists: boolean | null;
}

export interface FixtureSummary {
  tag: string;
  configuredPrefix: string;
  configuredRounds: number;
  routeHops: number;
  decodeHops: number;
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/") && !rel.startsWith("\\"));
}

/**
 * Reads a HOP line:
 *   HOP 01 route-map.txt -> relay/00-bootstrap/ticket.txt
 * Relative paths are resolved from the map file's directory. The first field
 * is accepted as either a filename or a traps-relative path.
 */
export function readRouteMap(mapPath: string): RouteHop[] {
  const absoluteMap = resolve(mapPath);
  const root = dirname(absoluteMap);
  const lines = readFileSync(absoluteMap, "utf8").split(/\r?\n/);
  const hops: RouteHop[] = [];

  for (const line of lines) {
    const match = /^HOP\s+(\d+)\s+(\S+)\s+->\s+(\S+)/.exec(line.trim());
    if (!match) {
      continue;
    }
    const toRelative = match[3];
    const absoluteTo = resolve(root, toRelative);
    if (!isWithin(root, absoluteTo)) {
      throw new Error(`route hop escapes fixture root: ${toRelative}`);
    }
    hops.push({
      layer: Number(match[1]),
      from: match[2],
      to: toRelative,
      toExists: existsSync(absoluteTo),
      absoluteTo,
    });
  }
  return hops;
}

/**
 * Reads decode-order.txt. Only lines that start with a two-digit stage and a
 * single path are considered; the commented beta chain is deliberately ignored.
 */
export function readDecodeOrder(orderPath: string): DecodeHop[] {
  const absoluteOrder = resolve(orderPath);
  const root = dirname(absoluteOrder);
  const lines = readFileSync(absoluteOrder, "utf8").split(/\r?\n/);
  const hops: DecodeHop[] = [];

  for (const line of lines) {
    const match = /^(\d{2})\s+(\S+\.\S+)\s*$/.exec(line.trim());
    if (!match) {
      continue;
    }
    const relativePath = match[2];
    const absolute = resolve(root, relativePath);
    if (!isWithin(root, absolute)) {
      throw new Error(`decode hop escapes fixture root: ${relativePath}`);
    }
    const exists = existsSync(absolute);
    let bytes: number | null = null;
    let nextMarker: string | null = null;
    let nextExists: boolean | null = null;
    if (exists) {
      const raw = readFileSync(absolute);
      bytes = raw.length;
      const text = raw.toString("utf8");
      const next = /(?:NEXT=|"next"\s*:\s*")([A-Za-z0-9_./-]+)/.exec(text);
      nextMarker = next ? next[1] : null;
      if (nextMarker) {
        nextExists = existsSync(resolve(dirname(absolute), nextMarker));
      }
    }
    hops.push({
      order: Number(match[1]),
      relative: relativePath,
      absolute,
      exists,
      bytes,
      nextMarker,
      nextExists,
    });
  }
  return hops;
}

export function fixtureSummary(): FixtureSummary {
  return {
    tag: "avtryon-license-guard-fork@0.7.4-fork.2",
    configuredPrefix: expectedPrefix,
    configuredRounds: license_rounds,
    routeHops: ROUTE_HOPS,
    decodeHops: DECODE_HOPS,
  };
}
