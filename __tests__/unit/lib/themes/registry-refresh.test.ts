/**
 * Registry refresh always fetches every enabled registry, browsing uses a
 * 1-hour cache, each cache file belongs to name + url, unusable rows are
 * reported, and stale/old-format cache files are handled cleanly (S15.P8).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let themesDir = '';
jest.mock('@/lib/paths', () => ({
  getThemesDir: () => themesDir,
}));

jest.mock('@/lib/logger', () => {
  const l: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child = jest.fn(() => l);
  return { logger: l };
});

const mockSafeFetch = jest.fn();
jest.mock('@/lib/net/safe-fetch', () => ({
  safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
  SafeFetchError: class SafeFetchError extends Error {
    code = 'BLOCKED';
  },
}));

import {
  addSource,
  getUnusableSources,
  refreshAllRegistries,
  removeSource,
  searchThemes,
} from '@/lib/themes/registry-client';

function makeTheme(id: string, name: string) {
  return {
    id,
    name,
    version: '1.0.0',
    author: 'Tester',
    description: `${name} description`,
    tags: [id],
    supportsDarkMode: true,
    formatVersion: 2,
    downloadUrl: `https://example.com/themes/${id}.qtap-theme`,
    sha256: 'a'.repeat(64),
    publishedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeIndex(name: string, url: string, themes: Array<ReturnType<typeof makeTheme>>) {
  return {
    registry: { name, url, version: 1 as const },
    themes,
  };
}

function okResponse(body: unknown) {
  return { ok: true, status: 200, json: () => body };
}

function errorResponse(status: number) {
  return { ok: false, status, json: () => ({ error: `HTTP ${status}` }) };
}

beforeEach(() => {
  themesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-registry-refresh-'));
  mockSafeFetch.mockReset();
});

afterEach(() => {
  fs.rmSync(themesDir, { recursive: true, force: true });
});

describe('registry refresh and shared cache (S15.P8)', () => {
  it('refreshAllRegistries fetches twice within an hour and picks up newly added themes', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });

    mockSafeFetch
      .mockResolvedValueOnce(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])))
      .mockResolvedValueOnce(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss'), makeTheme('fern', 'Fern')])));

    const first = await refreshAllRegistries();
    const second = await refreshAllRegistries();

    expect(mockSafeFetch).toHaveBeenCalledTimes(2);
    expect(first.themes.map((t) => t.id)).toEqual(['moss']);
    expect(second.themes.map((t) => t.id)).toEqual(['moss', 'fern']);
  });

  it('searchThemes uses the cache on a second call within an hour', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])));

    await searchThemes('');
    await searchThemes('');

    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
  });

  it('reports per-registry reach and keeps older cached themes when one registry fails with HTTP 500', async () => {
    const url1 = 'https://first.example.com/index.json';
    const url2 = 'https://second.example.com/index.json';
    await addSource({ name: 'First', url: url1 });
    await addSource({ name: 'Second', url: url2 });

    mockSafeFetch.mockImplementation(async (url: string) => {
      if (url === url1) return okResponse(makeIndex('First', url1, [makeTheme('moss', 'Moss')]));
      return okResponse(makeIndex('Second', url2, [makeTheme('fern', 'Fern')]));
    });
    await refreshAllRegistries();

    mockSafeFetch.mockImplementation(async (url: string) => {
      if (url === url1) return okResponse(makeIndex('First', url1, [makeTheme('moss', 'Moss')]));
      return errorResponse(500);
    });

    const refreshed = await refreshAllRegistries();

    expect(refreshed.registries).toEqual([
      expect.objectContaining({ name: 'First', ok: true, themeCount: 1, error: null }),
      expect.objectContaining({ name: 'Second', ok: false, themeCount: 1, error: expect.stringMatching(/500/) }),
    ]);
    expect(refreshed.themes.map((t) => t.id).sort()).toEqual(['fern', 'moss']);
  });

  it('reports ok: false and themeCount: null when a registry fails with no earlier cached copy', async () => {
    const url = 'https://down.example.com/index.json';
    await addSource({ name: 'Down', url });
    mockSafeFetch.mockResolvedValue(errorResponse(503));

    const refreshed = await refreshAllRegistries();

    expect(refreshed.registries).toEqual([
      expect.objectContaining({ name: 'Down', ok: false, themeCount: null, error: expect.stringMatching(/503/) }),
    ]);
    expect(refreshed.themes).toEqual([]);
  });

  it('keeps separate cache files for registries whose sanitized names collide ("My Registry" vs "My_Registry")', async () => {
    const urlA = 'https://a.example.com/index.json';
    const urlB = 'https://b.example.com/index.json';
    await addSource({ name: 'My Registry', url: urlA });
    await addSource({ name: 'My_Registry', url: urlB });

    mockSafeFetch.mockImplementation(async (url: string) => {
      if (url === urlA) return okResponse(makeIndex('My Registry', urlA, [makeTheme('alpha', 'Alpha')]));
      return okResponse(makeIndex('My_Registry', urlB, [makeTheme('beta', 'Beta')]));
    });

    await refreshAllRegistries();
    const cacheFiles = fs.readdirSync(path.join(themesDir, '.cache')).filter((f) => f.endsWith('.json'));
    expect(cacheFiles).toHaveLength(2);

    mockSafeFetch.mockClear();
    const browsed = await searchThemes('');
    expect(mockSafeFetch).not.toHaveBeenCalled();
    expect(browsed.themes.map((t) => [t.registryName, t.id]).sort()).toEqual([
      ['My Registry', 'alpha'],
      ['My_Registry', 'beta'],
    ]);
  });

  it('keeps separate cache files for registries whose sanitized names collide at the same URL (#1461)', async () => {
    const sharedUrl = 'https://shared.example.com/index.json';
    await addSource({ name: 'My Registry', url: sharedUrl });
    await addSource({ name: 'My_Registry', url: sharedUrl });

    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Shared', sharedUrl, [makeTheme('moss', 'Moss')])));

    await refreshAllRegistries();
    const cacheDir = path.join(themesDir, '.cache');
    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toHaveLength(2);

    mockSafeFetch.mockClear();
    const browsed = await searchThemes('');
    expect(mockSafeFetch).not.toHaveBeenCalled();
    expect(browsed.themes.map((t) => t.registryName).sort()).toEqual(['My Registry', 'My_Registry']);

    await removeSource('My Registry');
    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toHaveLength(1);

    mockSafeFetch.mockClear();
    const afterRemove = await searchThemes('');
    expect(mockSafeFetch).not.toHaveBeenCalled();
    expect(afterRemove.themes.map((t) => t.registryName)).toEqual(['My_Registry']);
  });

  it('treats a non-JSON cache file as a miss and refetches without throwing', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])));

    await refreshAllRegistries();
    const cacheDir = path.join(themesDir, '.cache');
    for (const file of fs.readdirSync(cacheDir)) {
      fs.writeFileSync(path.join(cacheDir, file), '{ not json');
    }

    mockSafeFetch.mockClear();
    const browsed = await searchThemes('');
    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
    expect(browsed.themes.map((t) => t.id)).toEqual(['moss']);
  });

  it('refetches a cached entry whose fetchedAt lies in the future', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])));

    await refreshAllRegistries();
    const cacheDir = path.join(themesDir, '.cache');
    const files = fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'));
    expect(files).toHaveLength(1);
    const cachePath = path.join(cacheDir, files[0]);
    const entry = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as Record<string, unknown>;
    entry.fetchedAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    fs.writeFileSync(cachePath, JSON.stringify(entry));

    mockSafeFetch.mockClear();
    await searchThemes('');
    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
  });

  it('offers a registry that answered when its cache cannot be written, and names no place on disk', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    // A file where the cache folder belongs: every cache write fails.
    fs.writeFileSync(path.join(themesDir, '.cache'), 'in the way');
    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])));

    const refreshed = await refreshAllRegistries();
    expect(refreshed.registries).toEqual([
      expect.objectContaining({ name: 'Example', ok: true, themeCount: 1, error: null }),
    ]);
    expect(refreshed.themes.map((t) => t.id)).toEqual(['moss']);

    const browsed = await searchThemes('');
    expect(browsed.registries).toEqual([expect.objectContaining({ name: 'Example', ok: true, error: null })]);
    expect(JSON.stringify([refreshed, browsed])).not.toContain(themesDir);
  });

  it('keeps the older copy and gives a reason without a disk path when the new index is not a registry index', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])));
    await refreshAllRegistries();

    mockSafeFetch.mockResolvedValue(okResponse({ registry: 'not an index' }));
    const refreshed = await refreshAllRegistries();

    expect(refreshed.registries).toEqual([
      expect.objectContaining({ name: 'Example', ok: false, themeCount: 1, error: expect.any(String) }),
    ]);
    expect(refreshed.themes.map((t) => t.id)).toEqual(['moss']);
    expect(JSON.stringify(refreshed)).not.toContain(themesDir);
  });

  it('leaves a file another writer is in the middle of writing when it sweeps the cache', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    const cacheDir = path.join(themesDir, '.cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const midWrite = path.join(cacheDir, '.Other-12345678.json.3f1c.qtwrite');
    fs.writeFileSync(midWrite, '{');

    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [])));
    await refreshAllRegistries();

    expect(fs.existsSync(midWrite)).toBe(true);
  });

  it('deletes old-format cache files such as .cache/Example.json on refresh', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    const oldCache = path.join(themesDir, '.cache', 'Example.json');
    fs.mkdirSync(path.dirname(oldCache), { recursive: true });
    fs.writeFileSync(oldCache, JSON.stringify({ index: makeIndex('Example', url, []), verified: false }));

    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [])));
    await refreshAllRegistries();

    expect(fs.existsSync(oldCache)).toBe(false);
  });

  it('reports an unusable, non-disabled source row as ok: false during refresh', async () => {
    fs.writeFileSync(
      path.join(themesDir, 'sources.json'),
      JSON.stringify({ version: 1, sources: [{ name: 'Broken', url: 42 }] }),
    );

    const refreshed = await refreshAllRegistries();

    expect(refreshed.registries).toEqual([
      expect.objectContaining({ name: 'Broken', ok: false, themeCount: null, error: expect.any(String) }),
    ]);
  });

  it('removes the source cache file when removeSource is called', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])));
    await refreshAllRegistries();

    const cacheDir = path.join(themesDir, '.cache');
    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toHaveLength(1);

    await removeSource('Example');

    expect(fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))).toEqual([]);
  });

  it('searchThemes answers installed and installedVersion from themes-index.json (#1446)', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    fs.writeFileSync(
      path.join(themesDir, 'themes-index.json'),
      JSON.stringify({
        version: 1,
        themes: [
          {
            id: 'moss',
            version: '1.0.0',
            installedAt: '2026-01-01T00:00:00.000Z',
            source: 'registry',
            sourceUrl: null,
            registrySource: 'Example',
            signatureVerified: false,
          },
        ],
      }),
    );

    mockSafeFetch.mockResolvedValue(
      okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss'), makeTheme('fern', 'Fern')])),
    );

    const { themes } = await searchThemes('');
    const moss = themes.find((t) => t.id === 'moss') as Record<string, unknown> | undefined;
    const fern = themes.find((t) => t.id === 'fern') as Record<string, unknown> | undefined;

    expect(moss).toMatchObject({ id: 'moss', installed: true, installedVersion: '1.0.0' });
    expect(fern).toMatchObject({ id: 'fern', installed: false, installedVersion: null });
  });

  it('searchThemes still returns the listing with installed: false and logs a warn when themes-index.json is unreadable (#1446)', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    // Make themes-index.json a directory so reading it throws JsonStoreError (EISDIR).
    fs.mkdirSync(path.join(themesDir, 'themes-index.json'));

    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])));

    const { logger } = jest.requireMock('@/lib/logger') as { logger: { warn: jest.Mock } };
    logger.warn.mockClear();

    const { themes } = await searchThemes('');
    const moss = themes.find((t) => t.id === 'moss') as Record<string, unknown> | undefined;

    expect(moss).toMatchObject({ id: 'moss', installed: false, installedVersion: null });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/themes-index|installed themes/i),
      expect.any(Object),
    );
  });

  it('searchThemes still returns the listing when a damaged themes-index.json cannot be rebuilt (#1446)', async () => {
    const url = 'https://example.com/index.json';
    await addSource({ name: 'Example', url });
    // Not valid JSON, so the read sets it aside and rebuilds from the theme
    // folders; a folder whose theme.json cannot be read stops the rebuild
    // with a plain file error, not a JsonStoreError.
    fs.writeFileSync(path.join(themesDir, 'themes-index.json'), '{ not json');
    fs.mkdirSync(path.join(themesDir, 'fern', 'theme.json'), { recursive: true });

    mockSafeFetch.mockResolvedValue(okResponse(makeIndex('Example', url, [makeTheme('moss', 'Moss')])));

    const { themes } = await searchThemes('');

    expect(themes.find((t) => t.id === 'moss')).toMatchObject({ id: 'moss', installed: false, installedVersion: null });
    // The damaged file is still there for the next reader.
    expect(fs.readFileSync(path.join(themesDir, 'themes-index.json'), 'utf-8')).toBe('{ not json');
  });

  it('getUnusableSources and removeSource strip extra fields from sources.json rows (#1463)', async () => {
    fs.writeFileSync(
      path.join(themesDir, 'sources.json'),
      JSON.stringify({
        version: 1,
        sources: [
          { name: 'Crooked', url: 42, enabled: true, token: 'secret-unusable' },
          {
            name: 'Extra',
            url: 'https://extra.example.com/index.json',
            enabled: true,
            token: 'secret-valid',
          },
        ],
      }),
    );

    const unusable = await getUnusableSources();
    expect(unusable).toEqual([{ name: 'Crooked', enabled: true }]);
    expect(Object.keys(unusable[0]).sort()).toEqual(['enabled', 'name']);

    const removed = await removeSource('Extra');
    expect(removed).not.toBeNull();
    expect(removed).not.toHaveProperty('token');
    const allowedKeys = new Set(['name', 'url', 'enabled', 'publicKey', 'lastFetched']);
    for (const key of Object.keys(removed!)) {
      expect(allowedKeys.has(key)).toBe(true);
    }
  });
});
