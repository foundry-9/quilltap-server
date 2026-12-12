/**
 * @jest-environment node
 *
 * The theme registry turns away what it cannot wear: a version 1 bundle is
 * recorded as refused, never registered, so it never reaches the injector.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const mockRoot = path.join(os.tmpdir(), `qtap-test-refusals-${process.pid}-${Date.now()}`);
const mockBundledDir = path.join(mockRoot, 'bundled');
const mockThemesDir = path.join(mockRoot, 'installed');

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getThemesDir: () => mockThemesDir,
  getBundledThemesDir: () => mockBundledDir,
}));

import { themeRegistry } from '@/lib/themes/theme-registry';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const FIXTURES = path.join(REPO_ROOT, '__tests__/fixtures/themes');

beforeAll(async () => {
  await fs.mkdir(mockBundledDir, { recursive: true });
  await fs.mkdir(mockThemesDir, { recursive: true });
  await fs.cp(path.join(FIXTURES, 'v2-sample'), path.join(mockBundledDir, 'v2-sample'), { recursive: true });
  await fs.cp(path.join(FIXTURES, 'v1-sample'), path.join(mockThemesDir, 'v1-sample'), { recursive: true });
  await themeRegistry.initialize();
});

afterAll(async () => {
  themeRegistry.unregisterTheme('v2-sample');
  await fs.rm(mockRoot, { recursive: true, force: true });
});

describe('theme refusals', () => {
  it('records an installed version 1 bundle as refused and never registers it', () => {
    expect(themeRegistry.getRefusedTheme('v1-sample')).toMatchObject({ reason: 'earlier-format', source: 'bundle' });
    expect(themeRegistry.get('v1-sample')).toBeNull();
    expect(themeRegistry.getThemeList().map((t) => t.id)).not.toContain('v1-sample');
  });

  it('gives the injector nothing for a refused theme', () => {
    expect(themeRegistry.getCSS('v1-sample')).toBe('');
    expect(themeRegistry.getServedAssets('v1-sample').size).toBe(0);
    expect(themeRegistry.getCSS('v2-sample')).not.toBe('');
  });

  it('forgets an uninstalled refused bundle', () => {
    themeRegistry.recordRefused({ ...themeRegistry.getRefusedTheme('v1-sample')!, id: 'v2-sample' });
    expect(themeRegistry.forgetRefused('v2-sample')).toBe(true);
    expect(themeRegistry.getRefusedTheme('v2-sample')).toBeNull();
  });
});
