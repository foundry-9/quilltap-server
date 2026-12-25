import { signal, type Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse } from '../../testing/query-harness';
import { WORKSPACE_TAB_VISIBLE } from '../../ui/dialog-layer';
import { injectDynamicBackground } from './dynamic-background';

class FakeImage {
  static instances: FakeImage[] = [];
  onload: (() => void) | null = null;
  src = '';
  constructor() {
    FakeImage.instances.push(this);
  }
}

const PATH = '/api/v1/system/dynamic-backgrounds';

describe('injectDynamicBackground', () => {
  let client: QueryClient;
  let asked: URLSearchParams[];
  let urls: string[];
  let settings: { enabled: boolean; allowUncensored?: boolean; refreshMinutes?: number };
  const visible = signal(true);

  const flush = async () => {
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(0);
      TestBed.tick();
    }
  };
  const image = (url: string) => FakeImage.instances.filter((entry) => entry.src === url).at(-1);
  const load = async (url: string) => {
    image(url)!.onload?.();
    await flush();
  };

  async function start(read: () => Signal<string | null> = () => injectDynamicBackground('home')) {
    client = createTestQueryClient();
    configureQueryTestBed(client, [{ provide: WORKSPACE_TAB_VISIBLE, useValue: visible }]);
    const shown = inContext(read);
    await flush();
    return shown;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    visible.set(true);
    asked = [];
    FakeImage.instances = [];
    urls = ['/collage/one.webp', '/collage/two.webp', '/collage/three.webp'];
    settings = { enabled: true, refreshMinutes: 1 };
    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname !== PATH) return jsonResponse({ id: 'settings-1', dynamicBackgrounds: settings });
      asked.push(url.searchParams);
      return jsonResponse({ enabled: true, available: true, count: 5, refreshMinutes: 1, url: urls[Math.min(asked.length, urls.length) - 1] });
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks for nothing while the setting is off, or while the tab is hidden', async () => {
    settings = { enabled: false };
    expect((await start())()).toBeNull();
    expect(client.getQueryData(queryKeys.settings.chat)).toBeDefined();
    expect(asked).toHaveLength(0);
    TestBed.resetTestingModule();

    settings = { enabled: true };
    visible.set(false);
    expect((await start())()).toBeNull();
    expect(asked).toHaveLength(0);
  });

  it('gives the home collage only once the picture has loaded, and nothing while off screen', async () => {
    const shown = await start();
    expect(asked.map((params) => Object.fromEntries(params))).toEqual([{ scope: 'home', orientation: 'landscape' }]);
    expect(shown()).toBeNull();
    await load('/collage/one.webp');
    expect(shown()).toBe('/collage/one.webp');
    visible.set(false);
    expect(shown()).toBeNull();
    visible.set(true);
    expect(shown()).toBe('/collage/one.webp');
  });

  it('sends the id for a project or a character, and waits for one', async () => {
    const id = signal<string | undefined>(undefined);
    await start(() => injectDynamicBackground('character', id));
    expect(asked).toHaveLength(0);
    id.set('abc-123');
    await flush();
    expect(asked.map((params) => [params.get('scope'), params.get('id')])).toEqual([['character', 'abc-123']]);
  });

  it('draws a new one each interval, keeping the last until the next has loaded, or for good if it fails', async () => {
    const shown = await start();
    await load('/collage/one.webp');

    await vi.advanceTimersByTimeAsync(59_000);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(asked).toHaveLength(2);
    expect(shown()).toBe('/collage/one.webp');
    await load('/collage/two.webp');
    expect(shown()).toBe('/collage/two.webp');

    // The third is asked for and never loads.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(image('/collage/three.webp')).toBeDefined();
    expect(shown()).toBe('/collage/two.webp');
  });

  it('asks for the other shape once a resize that turns the window has settled', async () => {
    await start();
    vi.stubGlobal('innerWidth', 300);
    window.dispatchEvent(new Event('resize'));
    await flush();
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250);
    await flush();
    expect(asked.at(-1)!.get('orientation')).toBe('portrait');
  });
});
