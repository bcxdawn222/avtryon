import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import type { Runtime, ThirdPartyComponent, ThirdPartyList } from '../src/third-party';

// Writes dist/THIRD-PARTY-NOTICES.txt (no page shows it; owner 2026-12-17), so the notices name exactly what ships:
// - npm packages that end up in the UI bundle, with their license text. Build-only tools never appear, and a bundled
//   package without a license file fails the build unless third_party/npm-notices.json covers that exact version
//   with a notice of what the package states; a covered package that no longer ships fails it too.
// - host and camera components from third_party/native.json (lint third_party_manifest keeps it equal to the csproj,
//   CMake and vendored sources), with the license files it names.

type NativeManifest = {
  components: { name: string; version: string; license: string; layer: 'host' | 'vcam'; files: string[] }[];
  runtimes: Runtime[];
};

// The last node_modules segment is the package, also inside pnpm's .pnpm/<name>@<version>/node_modules/ layout.
const PACKAGE = /^(.*[/]node_modules[/]((?:@[^/]+[/])?[^/]+))[/]/;
const LICENSE_FILE = /^(licen[cs]e|copying)(\.|-|$)/i;

type NpmNotices = Record<string, { version: string; file: string }>;

export function thirdParty(repoRoot: string): Plugin {
  return {
    name: 'avtryon-third-party',
    apply: 'build',
    generateBundle(_options, bundle) {
      // Only modules with code in an output chunk ship; the module graph also holds tree-shaken ones. Ids of
      // generated wrappers carry a \0 prefix and a ?query (commonjs proxies) around the real file path.
      const notices = JSON.parse(readFileSync(join(repoRoot, 'third_party', 'npm-notices.json'), 'utf8')) as NpmNotices;
      const dirs = new Map<string, string>();
      for (const file of Object.values(bundle)) {
        if (file.type !== 'chunk') continue;
        for (const [id, mod] of Object.entries(file.modules)) {
          if (mod.renderedLength === 0) continue;
          const match = id.replace(/^\0/, '').split('?')[0]!.split('\\').join('/').match(PACKAGE);
          if (match) dirs.set(match[2]!, match[1]!);
        }
      }
      const npm: ThirdPartyComponent[] = [...dirs]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, dir]) => {
          const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string; license?: string };
          const license = pkg.license || 'UNKNOWN';
          const file = readdirSync(dir).find((f) => LICENSE_FILE.test(f));
          if (file) return { name, version: pkg.version, license, layer: 'ui' as const, text: readFileSync(join(dir, file), 'utf8') };
          const notice = notices[name];
          if (!notice) this.error(`${name} is in the UI bundle but has no license file in ${dir}; add a notice to third_party/npm-notices.json or do not ship it`);
          if (notice.version !== pkg.version) this.error(`${name} ships ${pkg.version}, third_party/npm-notices.json covers ${notice.version}: check its license again`);
          return { name, version: pkg.version, license, layer: 'ui' as const, text: readFileSync(join(repoRoot, notice.file), 'utf8').replace(/^\uFEFF/, '') };
        });
      const stale = Object.keys(notices).filter((name) => !dirs.has(name));
      if (stale.length > 0) this.error(`third_party/npm-notices.json covers ${stale.join(', ')}, which no longer ships: remove it`);
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'third_party', 'native.json'), 'utf8')) as NativeManifest;
      const native: ThirdPartyComponent[] = manifest.components.map((c) => ({
        name: c.name,
        version: c.version,
        license: c.license,
        layer: c.layer,
        text: c.files.map((f) => readFileSync(join(repoRoot, f), 'utf8').replace(/^\uFEFF/, '')).join('\n\n'),
      }));
      const list: ThirdPartyList = { components: [...npm, ...native], runtimes: manifest.runtimes };
      // Owner 2026-12-17: no license page in the app. MIT/BSD still ask for the notices whenever a copy is given to
      // someone, so they ship as one plain file next to the program instead.
      const text = [
        'avtryon third-party notices',
        '',
        ...list.components.map((c) => `==== ${c.name} ${c.version} (${c.license}) [${c.layer}] ====\n\n${c.text.trim()}\n`),
        '==== Runtimes ====',
        ...list.runtimes.map((r) => `${r.name}: ${r.terms}`),
        '',
      ].join('\n');
      this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-NOTICES.txt', source: text });
    },
  };
}
