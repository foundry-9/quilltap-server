/**
 * Unit tests for `mergeThemeSources` in `lib/themes/theme-files.ts` (S15.P5).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/lib/logger', () => {
  const l: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child = jest.fn(() => l);
  return { logger: l };
});

import { addThemeSource, mergeThemeSources, themeSourcesStore } from '@/lib/themes/theme-files';
import type { RegistrySource } from '@/lib/themes/types';

function makeSource(name: string, url: string): RegistrySource {
  return {
    name,
    url,
    enabled: true,
    trusted: false,
    addedAt: '2026-01-01T00:00:00.000Z',
    lastFetched: null,
  };
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-merge-sources-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('mergeThemeSources (S15.P5)', () => {
  it('keeps a taken name as it is and adds a free name', async () => {
    const store = themeSourcesStore(dir);
    await addThemeSource(store, { name: 'Example', url: 'https://local.example.com/index.json' });

    const added = await mergeThemeSources(store, {
      sources: [
        makeSource('Example', 'https://backup.example.com/index.json'),
        makeSource('Forest', 'https://forest.example.com/index.json'),
      ],
      unusable: [],
    });

    expect(added).toBe(1);
    const list = await store.read();
    expect(list.sources.map((s) => [s.name, s.url])).toEqual([
      ['Example', 'https://local.example.com/index.json'],
      ['Forest', 'https://forest.example.com/index.json'],
    ]);
  });

  it('treats an unusable local row name as taken', async () => {
    fs.writeFileSync(
      path.join(dir, 'sources.json'),
      JSON.stringify({ version: 1, sources: [{ name: 'Example', url: 42 }] }),
    );
    const store = themeSourcesStore(dir);

    const added = await mergeThemeSources(store, {
      sources: [makeSource('Example', 'https://backup.example.com/index.json')],
      unusable: [],
    });

    expect(added).toBe(0);
    const list = await store.read();
    expect(list.sources).toEqual([]);
    expect(list.unusable).toEqual([{ name: 'Example', url: 42 }]);
  });

  it('carries a named unusable incoming row once and skips a nameless one', async () => {
    const store = themeSourcesStore(dir);
    const namedBad = { name: 'Broken', url: 123 };
    const namelessBad = { url: 456 };

    const first = await mergeThemeSources(store, {
      sources: [],
      unusable: [namedBad, namelessBad],
    });
    expect(first).toBe(1);
    expect((await store.read()).unusable).toEqual([namedBad]);

    const second = await mergeThemeSources(store, {
      sources: [],
      unusable: [namedBad, namelessBad],
    });
    expect(second).toBe(0);
    expect((await store.read()).unusable).toEqual([namedBad]);
  });

  it('writes nothing when nothing is new', async () => {
    const store = themeSourcesStore(dir);
    const sourcesPath = path.join(dir, 'sources.json');
    await addThemeSource(store, { name: 'Example', url: 'https://local.example.com/index.json' });
    const oldTime = new Date('2026-01-01T00:00:00.000Z');
    fs.utimesSync(sourcesPath, oldTime, oldTime);

    const added = await mergeThemeSources(store, {
      sources: [makeSource('Example', 'https://other.example.com/index.json')],
      unusable: [],
    });

    expect(added).toBe(0);
    expect(fs.statSync(sourcesPath).mtimeMs).toBe(oldTime.getTime());
  });
});
