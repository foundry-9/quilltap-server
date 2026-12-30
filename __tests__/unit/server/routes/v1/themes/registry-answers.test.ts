/**
 * Theme registry route answers (S15.P8):
 * - POST ?action=refresh answers `{ message, themeCount, registries }` with 200 even when one failed
 * - GET ?action=registry answers `{ themes, registries }`
 * - GET ?action=registry-sources answers `{ sources, unusable }` with only `{ name, enabled }` per unusable row
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let mockThemesDir = '';
jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getThemesDir: () => mockThemesDir,
}));

jest.mock('@/lib/logger', () => {
  const mock: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  mock.child = jest.fn(() => mock);
  return { logger: mock };
});

jest.mock('@/lib/startup/plugin-initialization', () => ({
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}));

jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: jest.fn(() => true),
    isPepperResolved: jest.fn(() => true),
    getPepperState: jest.fn(() => 'resolved'),
    isLockedMode: jest.fn(() => false),
    getStartupStop: jest.fn(() => null),
  },
}));

jest.mock('@/lib/themes/theme-registry', () => ({
  themeRegistry: {
    get: jest.fn(),
    getRefusedTheme: jest.fn(),
    unregisterTheme: jest.fn(),
    forgetRefused: jest.fn(),
  },
}));
jest.mock('@/lib/themes/hot-load', () => ({ hotLoadInstalledTheme: jest.fn() }));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/themes/bundle-loader', () => ({
  installThemeBundle: jest.fn(),
  installThemeBundleFromUrl: jest.fn(),
  uninstallThemeBundle: jest.fn(),
  exportThemeAsBundle: jest.fn(),
}));

jest.mock('@/lib/themes/registry-client', () => ({
  refreshAllRegistries: jest.fn(),
  searchThemes: jest.fn(),
  getSources: jest.fn(),
  getUnusableSources: jest.fn(),
  addSource: jest.fn(),
  removeSource: jest.fn(),
  installFromRegistry: jest.fn(),
  checkForUpdates: jest.fn(),
}));

import { GET, POST } from '@/server/routes/v1/themes/route';
import { DELETE } from '@/server/routes/v1/themes/[themeId]/route';
import * as registryClient from '@/lib/themes/registry-client';
import { uninstallThemeBundle } from '@/lib/themes/bundle-loader';
import { publishRealtime } from '@/lib/realtime/bus';
import { themeRegistry } from '@/lib/themes/theme-registry';
import { ThemeSourceError } from '@/lib/themes/theme-files';

describe('theme registry route answers (S15.P8)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('POST ?action=refresh answers 200 with registries even when one failed', async () => {
    const registries = [
      { name: 'Good', url: 'https://good.example.com/index.json', ok: true, themeCount: 2, error: null },
      { name: 'Bad', url: 'https://bad.example.com/index.json', ok: false, themeCount: null, error: 'HTTP 503' },
    ];
    jest.mocked(registryClient.refreshAllRegistries).mockResolvedValue({
      registries,
      themes: [{ id: 'moss' }, { id: 'fern' }],
    } as never);

    const res = await POST(new Request('http://localhost/api/v1/themes?action=refresh', { method: 'POST' }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.themeCount).toBe(2);
    expect(body.registries).toEqual(registries);
  });

  it('GET ?action=registry answers themes and registries', async () => {
    const registries = [
      { name: 'Good', url: 'https://good.example.com/index.json', ok: true, themeCount: 1, error: null },
    ];
    jest.mocked(registryClient.searchThemes).mockResolvedValue({
      themes: [{ id: 'moss', name: 'Moss' }],
      registries,
    } as never);

    const res = await GET(new Request('http://localhost/api/v1/themes?action=registry'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.themes).toEqual([{ id: 'moss', name: 'Moss' }]);
    expect(body.registries).toEqual(registries);
  });

  it('GET ?action=registry-sources answers sources and sanitized unusable rows ({ name, enabled } only)', async () => {
    jest.mocked(registryClient.getSources).mockResolvedValue([
      { name: 'Good', url: 'https://good.example.com/index.json', enabled: true, trusted: false, addedAt: '2026-01-01T00:00:00.000Z', lastFetched: null },
    ]);
    (registryClient as unknown as { getUnusableSources: jest.Mock }).getUnusableSources.mockResolvedValue([
      { name: 'Broken', enabled: true },
      { name: null, enabled: false },
    ]);

    const res = await GET(new Request('http://localhost/api/v1/themes?action=registry-sources'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.unusable).toEqual([
      { name: 'Broken', enabled: true },
      { name: null, enabled: false },
    ]);
    for (const row of body.unusable) {
      expect(Object.keys(row).sort()).toEqual(['enabled', 'name']);
    }
  });
});

describe('CLI-aligned route statuses and disk fallback (S15.P18)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockThemesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-theme-routes-p18-'));
  });

  afterEach(() => {
    fs.rmSync(mockThemesDir, { recursive: true, force: true });
  });

  it('POST ?action=add-source answers 409 when the registry name is taken', async () => {
    jest.mocked(registryClient.addSource).mockRejectedValue(
      new ThemeSourceError('NAME_TAKEN', 'A registry source named "example" already exists'),
    );

    const res = await POST(new Request('http://localhost/api/v1/themes?action=add-source', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'example', url: 'https://example.com/index.json' }),
    }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toBe('A registry source named "example" already exists');
  });

  it('POST ?action=remove-source answers 404 for an unknown name and 200 with source for a known one', async () => {
    jest.mocked(registryClient.removeSource).mockResolvedValueOnce(null as never);
    const missing = await POST(new Request('http://localhost/api/v1/themes?action=remove-source', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'missing' }),
    }));
    expect(missing.status).toBe(404);

    const removed = {
      name: 'example',
      url: 'https://example.com/index.json',
      enabled: true,
      publicKey: null,
      lastFetched: null,
    };
    jest.mocked(registryClient.removeSource).mockResolvedValueOnce(removed as never);
    const ok = await POST(new Request('http://localhost/api/v1/themes?action=remove-source', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'example' }),
    }));
    const body = await ok.json();

    expect(ok.status).toBe(200);
    expect(body.source).toEqual(removed);
  });

  it('DELETE /api/v1/themes/[themeId] uninstalls a theme whose folder exists on disk even when the registry does not know it', async () => {
    fs.mkdirSync(path.join(mockThemesDir, 'off-registry'), { recursive: true });
    jest.mocked(themeRegistry.get).mockReturnValue(null);
    jest.mocked(themeRegistry.getRefusedTheme).mockReturnValue(null);
    jest.mocked(uninstallThemeBundle).mockResolvedValue({ success: true, themeId: 'off-registry' });

    const res = await DELETE(
      new Request('http://localhost/api/v1/themes/off-registry', { method: 'DELETE' }),
      { params: Promise.resolve({ themeId: 'off-registry' }) },
    );

    expect(res.status).toBe(200);
    expect(uninstallThemeBundle).toHaveBeenCalledWith('off-registry');
    // Open tabs are told, as after an install: Browse Themes marks what is installed.
    expect(publishRealtime).toHaveBeenCalledWith('themes', 'off-registry');
  });

  it.each([
    ['a name in other letter case', 'OFF-REGISTRY'],
    ['a name that is not there', 'no-such-theme'],
    ['a dot folder', '.cache'],
    ['the parent folder', '..'],
    ['a plain file', 'sources.json'],
  ])('DELETE /api/v1/themes/[themeId] answers 404 and removes nothing for %s', async (_what, themeId) => {
    fs.mkdirSync(path.join(mockThemesDir, 'off-registry'), { recursive: true });
    fs.mkdirSync(path.join(mockThemesDir, '.cache'), { recursive: true });
    fs.writeFileSync(path.join(mockThemesDir, 'sources.json'), '{}');
    jest.mocked(themeRegistry.get).mockReturnValue(null);
    jest.mocked(themeRegistry.getRefusedTheme).mockReturnValue(null);

    const res = await DELETE(
      new Request(`http://localhost/api/v1/themes/${encodeURIComponent(themeId)}`, { method: 'DELETE' }),
      { params: Promise.resolve({ themeId }) },
    );

    expect(res.status).toBe(404);
    expect(uninstallThemeBundle).not.toHaveBeenCalled();
  });

  it('POST ?action=install and DELETE answer 409 when the theme is busy in another process (#1457)', async () => {
    const { installThemeBundle } = await import('@/lib/themes/bundle-loader');
    jest.mocked(installThemeBundle).mockResolvedValue({
      success: false,
      busy: true,
      error: 'Another install or removal of "moss" is under way (process 1234).',
    } as never);

    const form = new FormData();
    form.append('theme', new File([new Uint8Array([1, 2, 3])], 'moss.qtap-theme'));
    const installRes = await POST(new Request('http://localhost/api/v1/themes?action=install', {
      method: 'POST',
      body: form,
    }));
    expect(installRes.status).toBe(409);

    fs.mkdirSync(path.join(mockThemesDir, 'moss'), { recursive: true });
    jest.mocked(themeRegistry.get).mockReturnValue(null);
    jest.mocked(themeRegistry.getRefusedTheme).mockReturnValue(null);
    jest.mocked(uninstallThemeBundle).mockResolvedValue({
      success: false,
      themeId: 'moss',
      busy: true,
      error: 'Another install or removal of "moss" is under way (process 1234).',
    } as never);

    const deleteRes = await DELETE(
      new Request('http://localhost/api/v1/themes/moss', { method: 'DELETE' }),
      { params: Promise.resolve({ themeId: 'moss' }) },
    );
    expect(deleteRes.status).toBe(409);
  });
});
