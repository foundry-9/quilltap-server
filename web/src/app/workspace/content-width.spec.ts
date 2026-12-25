import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { ContentWidth, ContentWidthToggle } from './content-width';

const STORAGE_KEY = 'quilltap.contentWidth.isWide';

type Listener = () => void;

/** A controllable matchMedia: `set(true)` makes the viewport wide enough for wide mode. */
function installMatchMedia(initial: boolean) {
  let matches = initial;
  const listeners = new Set<Listener>();
  const queries: string[] = [];
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => {
      queries.push(query);
      return {
        get matches() {
          return matches;
        },
        media: query,
        addEventListener: (_: string, fn: Listener) => listeners.add(fn),
        removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
      } as unknown as MediaQueryList;
    }),
  );
  return {
    queries,
    listenerCount: () => listeners.size,
    set(next: boolean) {
      matches = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

const root = () => document.documentElement;
/** What the service wrote on `<html>`. */
const applied = () => ({
  row: root().style.getPropertyValue('--qt-chat-message-row-max-width'),
  page: root().style.getPropertyValue('--qt-page-max-width'),
  full: root().getAttribute('data-full-width'),
});
const NARROW = { row: '900px', page: '75rem', full: null };
const WIDE = { row: '100%', page: '100%', full: 'true' };

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  root().style.removeProperty('--qt-chat-message-row-max-width');
  root().style.removeProperty('--qt-page-max-width');
  root().removeAttribute('data-full-width');
});

describe('ContentWidth', () => {
  const start = () => {
    const width = TestBed.inject(ContentWidth);
    TestBed.tick();
    return width;
  };

  it('starts narrow, and says so on <html>', () => {
    installMatchMedia(true);
    const width = start();
    expect(width.isWide()).toBe(false);
    expect(applied()).toEqual(NARROW);
  });

  it('asks whether the viewport is 1000px or wider', () => {
    const media = installMatchMedia(true);
    const width = start();
    expect(media.queries).toEqual(['(min-width: 1000px)']);
    expect(width.canApplyWide()).toBe(true);
  });

  it('reads the saved choice under the key React uses', () => {
    installMatchMedia(true);
    window.localStorage.setItem(STORAGE_KEY, 'true');
    const width = start();
    expect(width.isWide()).toBe(true);
    expect(applied()).toEqual(WIDE);
  });

  it('saves the choice when it is toggled, and applies it', () => {
    installMatchMedia(true);
    const width = start();

    width.toggleWidth();
    TestBed.tick();
    expect(width.isWide()).toBe(true);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true');
    expect(applied()).toEqual(WIDE);

    width.toggleWidth();
    TestBed.tick();
    expect(width.isWide()).toBe(false);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('false');
    expect(applied()).toEqual(NARROW);
  });

  it('sets the choice outright', () => {
    installMatchMedia(true);
    const width = start();
    width.setWidth(true);
    TestBed.tick();
    expect(applied()).toEqual(WIDE);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true');

    width.setWidth(false);
    TestBed.tick();
    expect(applied()).toEqual(NARROW);
  });

  it('keeps a wide choice but does not apply it while the viewport is too small', () => {
    const media = installMatchMedia(false);
    window.localStorage.setItem(STORAGE_KEY, 'true');
    const width = start();
    expect(width.isWide()).toBe(true);
    expect(width.canApplyWide()).toBe(false);
    expect(applied()).toEqual(NARROW);

    media.set(true);
    TestBed.tick();
    expect(width.canApplyWide()).toBe(true);
    expect(applied()).toEqual(WIDE);

    media.set(false);
    TestBed.tick();
    expect(applied()).toEqual(NARROW);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true');
  });

  it('never applies wide mode where matchMedia is missing', () => {
    vi.stubGlobal('matchMedia', undefined);
    const width = start();
    width.setWidth(true);
    TestBed.tick();
    expect(width.canApplyWide()).toBe(false);
    expect(applied()).toEqual(NARROW);
  });

  it('stops listening to the viewport when it is destroyed', () => {
    const media = installMatchMedia(true);
    start();
    expect(media.listenerCount()).toBe(1);
    TestBed.resetTestingModule();
    expect(media.listenerCount()).toBe(0);
  });
});

describe('qt-content-width-toggle', () => {
  let fixture: ComponentFixture<ContentWidthToggle>;
  const button = () => document.querySelector<HTMLButtonElement>('button.qt-navbar-toggle');

  const start = async () => {
    fixture = mount(ContentWidthToggle).fixture;
    await settle(fixture);
  };

  it('offers the wide layout while the narrow one is on', async () => {
    installMatchMedia(true);
    await start();
    expect(button()?.getAttribute('aria-label')).toBe('Switch to wide layout');
    expect(button()?.getAttribute('title')).toBe('Switch to wide layout');
    expect(button()?.getAttribute('aria-pressed')).toBe('false');
    expect(button()?.getAttribute('type')).toBe('button');
    expect(button()?.classList.contains('qt-navbar-toggle-active')).toBe(false);
  });

  it('switches on a click, and then offers the narrow layout', async () => {
    installMatchMedia(true);
    await start();
    button()?.click();
    await settle(fixture);
    expect(button()?.getAttribute('aria-label')).toBe('Switch to narrow layout');
    expect(button()?.getAttribute('title')).toBe('Switch to narrow layout');
    expect(button()?.getAttribute('aria-pressed')).toBe('true');
    expect(button()?.classList.contains('qt-navbar-toggle-active')).toBe(true);
    expect(applied()).toEqual(WIDE);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true');

    button()?.click();
    await settle(fixture);
    expect(button()?.getAttribute('aria-pressed')).toBe('false');
    expect(applied()).toEqual(NARROW);
  });

  it('shows a saved wide choice as pressed', async () => {
    installMatchMedia(true);
    window.localStorage.setItem(STORAGE_KEY, 'true');
    await start();
    expect(button()?.getAttribute('aria-pressed')).toBe('true');
    expect(button()?.getAttribute('aria-label')).toBe('Switch to narrow layout');
  });

  it('is not drawn where the viewport is too small for the wide layout, and comes back when it widens', async () => {
    const media = installMatchMedia(false);
    await start();
    expect(button()).toBeNull();

    media.set(true);
    await settle(fixture);
    expect(button()).not.toBeNull();

    media.set(false);
    await settle(fixture);
    expect(button()).toBeNull();
  });
});
