/**
 * Theme registry route answers (S15.P8):
 * - POST ?action=refresh answers `{ message, themeCount, registries }` with 200 even when one failed
 * - GET ?action=registry answers `{ themes, registries }`
 * - GET ?action=registry-sources answers `{ sources, unusable }` with only `{ name, enabled }` per unusable row
 */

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

jest.mock('@/lib/themes/theme-registry', () => ({ themeRegistry: {} }));
jest.mock('@/lib/themes/hot-load', () => ({ hotLoadInstalledTheme: jest.fn() }));
jest.mock('@/lib/themes/bundle-loader', () => ({
  installThemeBundle: jest.fn(),
  installThemeBundleFromUrl: jest.fn(),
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
import * as registryClient from '@/lib/themes/registry-client';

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
