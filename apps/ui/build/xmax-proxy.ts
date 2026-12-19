import type { Plugin } from 'vite';

// Points the Xmax Web SDK at avtryon's proxy (services/api /api/rt) instead of Xmax: the SDK then sends our av1
// ticket where it puts the API key, and only the proxy talks to Xmax. The SDK keeps its upstream hosts in one
// table (API_BASE_URLS ... nonRealtimeApiBaseURL); that table is replaced, and the build fails if it is not found or
// if any output file still names an Xmax host or holds a permanent key (plan PR5a: no uk- in the client).

const SDK_CHUNK = /\/@xmaxai\/web-sdk\/dist\/chunk-[A-Za-z0-9]+\.js$/;
const BASE_TABLE = /var API_BASE_URLS\s*=\s*\{[\s\S]*?function nonRealtimeApiBaseURL\([^)]*\)\s*\{[\s\S]*?\}/;
const UPSTREAM = /22duck|xmaxai\.com|api\.xmax\.(ai|cloud)/;
const PERMANENT_KEY = /\buk-[A-Za-z0-9]{8,}/;
// Packages the SDK lazy-loads for features avtryon never uses; leaving them out keeps unlicensed code (beauty, TRTC)
// and about 2.3 MB of unused transports out of the product. Each import resolves to a stub that throws if reached.
const NOT_SHIPPED: Record<string, string> = {
  'agora-extension-beauty-effect': 'beauty effects are not shipped in avtryon',
  // x2.1 runs on Agora only (supportedRtcProviders) and src/tryon/link.ts pins Agora.
  'trtc-sdk-v5': 'the TRTC transport is not shipped in avtryon',
  '@volcengine/rtc': 'the VeRTC transport is not shipped in avtryon',
  // Garments (and later character pictures) are uploaded by services/api, never by the client.
  'cos-js-sdk-v5': 'uploads from the client are not shipped in avtryon',
};
const STUB = '\0avtryon-not-shipped:';

export function xmaxProxy(rtBase: string): Plugin {
  const path = JSON.stringify(rtBase.replace(/\/+$/, ''));
  const base = rtBase.startsWith('/') ? `location.origin + ${path}` : path;
  let patched = 0;
  return {
    name: 'avtryon-xmax-proxy',
    enforce: 'pre',
    buildStart() {
      patched = 0;
    },
    resolveId(source) {
      return source in NOT_SHIPPED ? STUB + source : null;
    },
    load(id) {
      if (!id.startsWith(STUB)) return null;
      const why = JSON.stringify(NOT_SHIPPED[id.slice(STUB.length)]);
      return `const fail = () => { throw new Error(${why}); };\nexport default new Proxy(class NotShipped { constructor() { fail(); } }, { get: (target, key) => (key === 'prototype' ? target.prototype : fail()) });`;
    },
    transform(code, id) {
      if (!SDK_CHUNK.test(id.replaceAll('\\', '/').split('?')[0]!)) return null;
      const next = code.replace(BASE_TABLE, [
        `function apiBaseURL() { return ${base}; }`,
        `function realtimeApiBaseURL() { return ${base}; }`,
        `function nonRealtimeApiBaseURL() { return ${base}; }`,
      ].join('\n'));
      if (next === code) this.error('Xmax SDK changed: its API_BASE_URLS table was not found, so requests would go to Xmax directly');
      patched += 1;
      return { code: next, map: null };
    },
    generateBundle(_options, bundle) {
      for (const [name, file] of Object.entries(bundle)) {
        const text = file.type === 'chunk' ? file.code : typeof file.source === 'string' ? file.source : '';
        if (UPSTREAM.test(text)) this.error(`${name} still names an Xmax upstream host; the SDK must only call ${base}`);
        if (PERMANENT_KEY.test(text)) this.error(`${name} contains what looks like a permanent Xmax key (uk-...)`);
      }
      const usesSdk = Object.values(bundle).some((f) => f.type === 'chunk' && Object.keys(f.modules).some((m) => m.includes('/@xmaxai/web-sdk/')));
      if (usesSdk && patched === 0) this.error('Xmax SDK is bundled but its upstream table was not replaced');
    },
  };
}
