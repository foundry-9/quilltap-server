import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { APP_HEIGHT_PROPERTY, keepAppHeight } from './app-height';

type Listener = () => void;

/** A controllable matchMedia: `set(true)` narrows the window. */
function installMatchMedia(initial: boolean) {
  let matches = initial;
  const listeners = new Set<Listener>();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return matches;
      },
      media: query,
      addEventListener: (_: string, fn: Listener) => listeners.add(fn),
      removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
    })),
  );
  return {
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
    addEventListener: (type: string, fn: Listener) => {
      if (type === 'resize') listeners.add(fn);
    },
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

/** The shell, as far as this goes. */
@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class Shell {
  constructor() {
    keepAppHeight();
  }
}

const height = () => document.documentElement.style.getPropertyValue(APP_HEIGHT_PROPERTY);

describe('keepAppHeight', () => {
  let fixture: ComponentFixture<Shell>;

  const start = async () => {
    fixture = mount(Shell).fixture;
    await settle(fixture);
  };

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty(APP_HEIGHT_PROPERTY);
  });

  it('writes the property the narrow layout takes its height from', () => {
    expect(APP_HEIGHT_PROPERTY).toBe('--qt-app-height');
  });

  it('sets the app’s height to the visual viewport’s, in whole pixels, while narrow', async () => {
    installMatchMedia(true);
    installVisualViewport(640.6);
    await start();
    expect(height()).toBe('641px');
  });

  it('follows the viewport as an on-screen keyboard resizes it', async () => {
    installMatchMedia(true);
    const viewport = installVisualViewport(700);
    await start();
    viewport.resize(412);
    expect(height()).toBe('412px');
    viewport.resize(700);
    expect(height()).toBe('700px');
  });

  it('sets nothing on a wide viewport, and does not listen', async () => {
    installMatchMedia(false);
    const viewport = installVisualViewport(700);
    await start();
    expect(height()).toBe('');
    expect(viewport.listenerCount()).toBe(0);
  });

  it('removes a height left by something else when the viewport is wide', async () => {
    document.documentElement.style.setProperty(APP_HEIGHT_PROPERTY, '300px');
    installMatchMedia(false);
    installVisualViewport(700);
    await start();
    expect(height()).toBe('');
  });

  it('takes the property away and stops listening when the window widens, and resumes when it narrows', async () => {
    const media = installMatchMedia(true);
    const viewport = installVisualViewport(700);
    await start();
    expect(height()).toBe('700px');
    expect(viewport.listenerCount()).toBe(1);

    media.set(false);
    await settle(fixture);
    expect(height()).toBe('');
    expect(viewport.listenerCount()).toBe(0);

    viewport.resize(500);
    expect(height()).toBe('');

    media.set(true);
    await settle(fixture);
    expect(height()).toBe('500px');
    expect(viewport.listenerCount()).toBe(1);
  });

  it('sets nothing where the browser has no visual viewport', async () => {
    installMatchMedia(true);
    vi.stubGlobal('visualViewport', undefined);
    await start();
    expect(height()).toBe('');
  });

  it('takes the property away and stops listening when its owner is destroyed', async () => {
    installMatchMedia(true);
    const viewport = installVisualViewport(700);
    await start();
    expect(height()).toBe('700px');

    fixture.destroy();
    expect(height()).toBe('');
    expect(viewport.listenerCount()).toBe(0);
  });
});
