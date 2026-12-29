/**
 * The theme fonts route serves the fonts a bundle declares, by an address the
 * router has already percent-decoded: the theme name is not decoded again.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const mockThemesDir = path.join(os.tmpdir(), `qtap-test-font-route-${process.pid}-${Date.now()}`);

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getThemesDir: () => mockThemesDir,
}));

jest.mock('@/lib/startup/plugin-initialization', () => ({
  isPluginSystemInitialized: () => true,
  initializePlugins: jest.fn(),
}));

import { GET } from '@/server/routes/themes/fonts/[...path]/route';
import { createRouter } from '@/server/http/router';
import { compileRoutePattern } from '@/lib/api/contract/route-pattern';
import { loadInstalledBundles } from '@/lib/themes/bundle-loader';
import { themeRegistry } from '@/lib/themes/theme-registry';

const FIXTURE = path.resolve(__dirname, '../../../../fixtures/themes/v2-sample');
const PATTERN = '/api/themes/fonts/[...path]';
const router = createRouter([
  {
    pattern: PATTERN,
    file: 'server/routes/themes/fonts/[...path]/route.ts',
    segments: compileRoutePattern(PATTERN),
    load: async () => ({ GET }),
  },
]);

/** Requests an address as the browser sends it, through the router that decodes it. */
async function request(address: string, headers: Record<string, string> = {}) {
  return router.handle(new Request(`http://localhost:3000/api/themes/fonts/${address}`, { headers }));
}

let fontSrc: string;

beforeAll(async () => {
  await fs.cp(FIXTURE, path.join(mockThemesDir, 'v2-sample'), { recursive: true });
  const bundle = (await loadInstalledBundles()).loaded.find((b) => b.manifest.id === 'v2-sample');
  themeRegistry.registerBundleTheme(bundle!);
  fontSrc = themeRegistry.getFonts('v2-sample')[0].src;
});

afterAll(async () => {
  themeRegistry.unregisterTheme('v2-sample');
  await fs.rm(mockThemesDir, { recursive: true, force: true });
});

describe('GET /api/themes/fonts', () => {
  it.each(['bundle:v2-sample', 'bundle%3Av2-sample', 'bundle/v2-sample'])('serves a font addressed by %s', async (name) => {
    const res = await request(`${name}/${fontSrc}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('font/woff2');
  });

  it.each([
    ['a literal percent sign', 'bundle:50%25'],
    ['an escape sequence in the name itself', 'bundle:v2%252Dsample'],
  ])('decodes the theme name once: %s is an unknown theme', async (_label, name) => {
    expect((await request(`${name}/${fontSrc}`)).status).toBe(404);
  });

  it('refuses a font the theme does not declare', async () => {
    expect((await request('bundle:v2-sample/fonts/OFL.txt')).status).toBe(404);
  });

  describe('how long a browser may keep it', () => {
    const versionOf = () => encodeURIComponent(themeRegistry.get('v2-sample')!.version!);

    it('for good, when the address names the version being served', async () => {
      const res = await request(`bundle:v2-sample/${fontSrc}?v=${versionOf()}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    });

    it.each([
      ['no version', ''],
      ['an empty version', '?v='],
      ['a version that is not the one installed', '?v=99.0.0'],
    ])('only until its next use, when the address names %s', async (_label, query) => {
      const res = await request(`bundle:v2-sample/${fontSrc}${query}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-cache');
      const again = await request(`bundle:v2-sample/${fontSrc}${query}`, { 'If-None-Match': res.headers.get('etag') ?? 'no tag was sent' });
      expect(again.status).toBe(304);
    });
  });
});
