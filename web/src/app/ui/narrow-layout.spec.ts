import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NARROW_MAX_WIDTH, NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { injectNarrowLayout } from './narrow-layout';

type Listener = () => void;

/** A controllable matchMedia: `set(true)` narrows the window. */
function installMatchMedia(initial: boolean) {
  let matches = initial;
  const listeners = new Set<Listener>();
  const queries: string[] = [];
  const matchMedia = vi.fn((query: string) => {
    queries.push(query);
    return {
      get matches() {
        return matches;
      },
      media: query,
      addEventListener: (_: string, fn: Listener) => listeners.add(fn),
      removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
    } as unknown as MediaQueryList;
  });
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    queries,
    listenerCount: () => listeners.size,
    set(next: boolean) {
      matches = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

/** A controllable visualViewport. */
function installVisualViewport(height: number) {
  const listeners = new Set<Listener>();
  const viewport = {
    height,
    addEventListener: (_: string, fn: Listener) => listeners.add(fn),
    removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
  };
  vi.stubGlobal('visualViewport', viewport);
  return {
    listenerCount: () => listeners.size,
    resize(next: number) {
      viewport.height = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p>{{ narrow() ? 'narrow' : 'wide' }}</p>`,
})
class Probe {
  protected readonly narrow = injectNarrowLayout();
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('injectNarrowLayout', () => {
  it('asks the one breakpoint', async () => {
    const media = installMatchMedia(false);
    await settle(mount(Probe).fixture);
    expect(NARROW_MEDIA_QUERY).toBe(`(max-width: ${NARROW_MAX_WIDTH}px)`);
    expect(media.queries).toContain(NARROW_MEDIA_QUERY);
  });

  it('follows the window as it narrows and widens', async () => {
    const media = installMatchMedia(false);
    const { fixture, element } = mount(Probe);
    await settle(fixture);
    expect(byText('wide', element)).toBeTruthy();
    media.set(true);
    await settle(fixture);
    expect(byText('narrow', element)).toBeTruthy();
    media.set(false);
    await settle(fixture);
    expect(byText('wide', element)).toBeTruthy();
  });

  // React answers wide on the server and while hydrating; this app is not
  // rendered on a server, so the first answer is already the window's.
  it('answers from the window on its first read', async () => {
    installMatchMedia(true);
    const { fixture, element } = mount(Probe);
    await settle(fixture);
    expect(byText('narrow', element)).toBeTruthy();
  });

  it('answers wide where matchMedia is missing', async () => {
    vi.stubGlobal('matchMedia', undefined);
    const { fixture, element } = mount(Probe);
    await settle(fixture);
    expect(byText('wide', element)).toBeTruthy();
  });

  it('stops listening when its owner is destroyed', async () => {
    const media = installMatchMedia(false);
    const { fixture } = mount(Probe);
    await settle(fixture);
    expect(media.listenerCount()).toBeGreaterThan(0);
    fixture.destroy();
    expect(media.listenerCount()).toBe(0);
  });

  it('is a signal a service can read too', () => {
    const media = installMatchMedia(false);
    const narrow = TestBed.runInInjectionContext(() => injectNarrowLayout());
    expect(narrow()).toBe(false);
    media.set(true);
    expect(narrow()).toBe(true);
  });
});
