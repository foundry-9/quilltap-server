/**
 * The theme registry says when the list of themes changed (refactor 5.1,
 * S6.P7, L113): an install, an uninstall of a worn or a refused theme, and a
 * folder removed that the registry never held. The routes and the draft install
 * used to say it, each for itself. Loading the themes at start says nothing;
 * loading them again says it once.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const mockRoot = path.join(os.tmpdir(), `qtap-test-announces-${process.pid}-${Date.now()}`);
const mockBundledDir = path.join(mockRoot, 'bundled');
const mockThemesDir = path.join(mockRoot, 'installed');

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getThemesDir: () => mockThemesDir,
  getBundledThemesDir: () => mockBundledDir,
}));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

import { loadInstalledBundles } from '@/lib/themes/bundle-loader';
import { hotLoadInstalledTheme } from '@/lib/themes/hot-load';
import { addSource, removeSource } from '@/lib/themes/registry-client';
import { themeRegistry } from '@/lib/themes/theme-registry';
import { publishRealtime } from '@/lib/realtime/bus';
import { defineFence } from '../../../helpers/fence';

const FIXTURES = path.resolve(__dirname, '../../../fixtures/themes');
const announced = () => jest.mocked(publishRealtime).mock.calls;

beforeAll(async () => {
  await fs.mkdir(mockBundledDir, { recursive: true });
  await fs.mkdir(mockThemesDir, { recursive: true });
  await fs.cp(path.join(FIXTURES, 'v2-sample'), path.join(mockThemesDir, 'v2-sample'), { recursive: true });
  await fs.cp(path.join(FIXTURES, 'v1-sample'), path.join(mockThemesDir, 'v1-sample'), { recursive: true });
});

beforeEach(async () => {
  themeRegistry.reset();
  jest.mocked(publishRealtime).mockClear();
  await themeRegistry.initialize();
});

afterAll(async () => {
  themeRegistry.reset();
  await fs.rm(mockRoot, { recursive: true, force: true });
});

it('says nothing while the themes load at start, and once when they are loaded again', async () => {
  expect(themeRegistry.has('v2-sample')).toBe(true);
  expect(announced()).toEqual([]);

  await themeRegistry.initialize();
  expect(announced()).toEqual([['themes']]);
});

it('says that a theme was installed, once', async () => {
  await hotLoadInstalledTheme('v2-sample');
  expect(announced()).toEqual([['themes']]);

  jest.mocked(publishRealtime).mockClear();
  themeRegistry.registerBundleTheme((await loadInstalledBundles()).loaded[0]);
  expect(announced()).toEqual([['themes']]);
});

it('says that a theme was uninstalled', () => {
  expect(themeRegistry.unregisterTheme('v2-sample')).toBe(true);
  expect(announced()).toEqual([['themes']]);
});

it('says that a refused theme was forgotten', () => {
  expect(themeRegistry.forgetRefused('v1-sample')).toBe(true);
  expect(announced()).toEqual([['themes']]);
});

it('says nothing when there was nothing to take out', () => {
  expect(themeRegistry.unregisterTheme('no-such-theme')).toBe(false);
  expect(themeRegistry.unregisterTheme('default')).toBe(false);
  expect(themeRegistry.forgetRefused('no-such-theme')).toBe(false);
  expect(announced()).toEqual([]);
});

it.each(['v2-sample', 'v1-sample', 'never-registered'])('says once that %s was removed from the disk', (themeId) => {
  themeRegistry.dropUninstalled(themeId);
  expect(themeRegistry.has(themeId)).toBe(false);
  expect(themeRegistry.getRefusedTheme(themeId)).toBeNull();
  expect(announced()).toEqual([['themes']]);
});

it('says that a registry joined or left the list of registries', async () => {
  await addSource({ name: 'Example', url: 'https://themes.example.com/index.json' });
  expect(announced()).toEqual([['themes']]);

  await removeSource('Example');
  expect(announced()).toEqual([['themes'], ['themes']]);

  await removeSource('Example');
  expect(announced()).toHaveLength(2);
});

defineFence({
  name: 'the themes topic is published by the theme registry and the list of registries',
  door: 'the methods of themeRegistry, which announce what they change (lib/themes/theme-registry.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/themes/theme-registry.ts', 'server/routes/v1/themes/[themeId]/route.ts'],
  find: /publishRealtime\(\s*['"`]themes['"`]/g,
  allowed: {
    'lib/themes/theme-registry.ts': 'the door itself: the list of themes is its state',
    'lib/themes/registry-client.ts': 'the list of registries, which Browse Themes shows beside the themes',
  },
  catches: ["publishRealtime('themes', themeId)", 'publishRealtime("themes")'],
  passes: ["publishRealtime('characters')", '// publishRealtime(\'themes\') is the registry\'s'],
});
