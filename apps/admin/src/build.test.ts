// @vitest-environment node
import { build } from 'vite';
import { describe, expect, it } from 'vitest';
import { MOCK_SENTINEL } from './mock';

describe('production build tree-shaking', () => {
  it('excludes mock code and sentinel strings from production build output', async () => {
    const result = await build({
      configFile: './vite.config.ts',
      mode: 'production',
      logLevel: 'silent',
      build: { write: false },
    });

    const outputs = Array.isArray(result) ? result : 'output' in result ? [result] : [];
    const jsTexts: string[] = [];
    let htmlText = '';

    for (const bundle of outputs) {
      for (const item of bundle.output) {
        if (item.type === 'chunk') {
          jsTexts.push(item.code);
        } else if (item.fileName === 'index.html' && typeof item.source === 'string') {
          htmlText = item.source;
        }
      }
    }

    expect(jsTexts.length).toBeGreaterThan(0);
    const combinedJs = jsTexts.join('\n');
    expect(combinedJs).not.toContain(MOCK_SENTINEL);
    expect(combinedJs).not.toContain('createMockServer');
    expect(combinedJs).not.toContain('直播间一号');
    expect(htmlText).toContain('/avtryon/admin/assets/');
  }, 60_000);
});
