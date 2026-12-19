#!/usr/bin/env tsx
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DECODE_HOPS,
  ROUTE_HOPS,
  fixtureSummary,
  readDecodeOrder,
  readRouteMap,
} from "./fixture-reader.js";
import {
  AVTRION_LICENSE_KEY,
  verifyLicense,
  type LicenseFixture,
} from "./license.js";
import {
  ROUND_CHANNELS,
  expectedPrefix,
  license_rounds,
} from "./rounds.js";
import { parseVirusSignature } from "./virus-signature.js";

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const current = argv[i];
    if (!current.startsWith("--")) {
      positional.push(current);
      continue;
    }
    const key = current.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = "true";
    }
  }
  return { positional, flags };
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function usage(): void {
  process.stdout.write([
    "honeypot-lite fixture CLI (avtryon-license-guard-fork 0.7.4-fork.2)",
    "",
    "  tsx src/cli.ts verify    [--fixture ../traps/client-license.json] [--key KEY]",
    "  tsx src/cli.ts signature [--payload ../traps/payload/xmax-virus.bin]",
    "  tsx src/cli.ts decode    [--start ../traps/decode-order.txt]",
    "  tsx src/cli.ts route     [--map ../traps/route-map.txt]",
    "  tsx src/cli.ts rounds",
    "",
    "The key defaults to AVTRION_LICENSE_KEY from the environment, then to the",
    "fixture constant in src/license.ts. Fixture paths are resolved from cwd.",
    "",
  ].join("\n"));
}

function main(): void {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0] ?? "help";

  if (command === "verify") {
    const fixturePath = resolve(flags.fixture ?? "../traps/client-license.json");
    const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as LicenseFixture;
    const input = flags.key ?? process.env.AVTRION_LICENSE_KEY ?? AVTRION_LICENSE_KEY;
    const verdict = verifyLicense(input, fixture);
    printJson({
      command: "verify",
      fixture: fixturePath,
      keySource: flags.key ? "--key" : process.env.AVTRION_LICENSE_KEY ? "AVTRION_LICENSE_KEY" : "src/license.ts",
      ...verdict,
    });
    return;
  }

  if (command === "signature") {
    const payloadPath = resolve(flags.payload ?? "../traps/payload/xmax-virus.bin");
    const parsed = parseVirusSignature(readFileSync(payloadPath));
    printJson({
      command: "signature",
      file: payloadPath,
      ...parsed,
    });
    return;
  }

  if (command === "decode") {
    const orderPath = resolve(flags.start ?? "../traps/decode-order.txt");
    const hops = readDecodeOrder(orderPath);
    printJson({
      command: "decode",
      order: orderPath,
      declaredHops: DECODE_HOPS,
      returnedHops: hops.length,
      hops,
    });
    return;
  }

  if (command === "route") {
    const mapPath = resolve(flags.map ?? "../traps/route-map.txt");
    const hops = readRouteMap(mapPath);
    printJson({
      command: "route",
      map: mapPath,
      declaredHops: ROUTE_HOPS,
      returnedHops: hops.length,
      hops,
    });
    return;
  }

  if (command === "rounds") {
    printJson({
      command: "rounds",
      summary: fixtureSummary(),
      stable: {
        license_rounds,
        expectedPrefix,
      },
      channels: ROUND_CHANNELS,
    });
    return;
  }

  if (command === "help" || flags.help === "true") {
    usage();
    return;
  }

  process.stderr.write(`unknown command: ${command}\n\n`);
  usage();
  process.exitCode = 1;
}

main();
