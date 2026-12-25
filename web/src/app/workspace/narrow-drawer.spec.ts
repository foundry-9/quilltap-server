import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints';

import { clearBody, mount, settle } from '../testing/dom';
import { NARROW_DRAWER_ID, NarrowDrawer, NarrowMenuButton } from './narrow-drawer';

type Listener = () => void;

/** A controllable matchMedia: `set(true)` narrows the window. */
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
    set(next: boolean) {
      matches = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('NarrowDrawer', () => {
  const start = () => {
    TestBed.configureTestingModule({ providers: [NarrowDrawer] });
    const drawer = TestBed.inject(NarrowDrawer);
    TestBed.tick();
    return drawer;
  };

  it('asks the one narrow breakpoint', () => {
    const media = installMatchMedia(true);
    const drawer = start();
    expect(media.queries).toContain(NARROW_MEDIA_QUERY);
    expect(drawer.narrow()).toBe(true);
  });

  it('starts closed', () => {
    installMatchMedia(true);
    expect(start().open()).toBe(false);
  });

  it('opens and closes on toggle while the viewport is narrow', () => {
    installMatchMedia(true);
    const drawer = start();
    drawer.toggle();
    expect(drawer.open()).toBe(true);
    drawer.toggle();
    expect(drawer.open()).toBe(false);
  });

  it('closes on close, and closing a closed drawer changes nothing', () => {
    installMatchMedia(true);
    const drawer = start();
    drawer.toggle();
    drawer.close();
    expect(drawer.open()).toBe(false);
    drawer.close();
    expect(drawer.open()).toBe(false);
  });

  it('is never open on a wide viewport', () => {
    installMatchMedia(false);
    const drawer = start();
    expect(drawer.narrow()).toBe(false);
    drawer.toggle();
    expect(drawer.open()).toBe(false);
  });

  it('closes when the window widens, so a later narrowing starts closed', () => {
    const media = installMatchMedia(true);
    const drawer = start();
    drawer.toggle();
    expect(drawer.open()).toBe(true);

    media.set(false);
    TestBed.tick();
    expect(drawer.narrow()).toBe(false);
    expect(drawer.open()).toBe(false);

    media.set(true);
    TestBed.tick();
    expect(drawer.narrow()).toBe(true);
    expect(drawer.open()).toBe(false);
  });
});

describe('qt-narrow-menu-button', () => {
  let fixture: ComponentFixture<NarrowMenuButton>;
  const button = () => document.querySelector<HTMLButtonElement>('button.qt-narrow-menu-button') as HTMLButtonElement;

  const start = async (narrow: boolean) => {
    const media = installMatchMedia(narrow);
    fixture = mount(NarrowMenuButton, [NarrowDrawer]).fixture;
    await settle(fixture);
    return media;
  };

  it('is a button that says Menu and names the rail it controls', async () => {
    await start(true);
    expect(button().textContent?.trim()).toBe('Menu');
    expect(button().getAttribute('type')).toBe('button');
    expect(NARROW_DRAWER_ID).toBe('main-navigation-drawer');
    expect(button().getAttribute('aria-controls')).toBe('main-navigation-drawer');
  });

  it('says whether the drawer is open, and toggles it', async () => {
    await start(true);
    expect(button().getAttribute('aria-expanded')).toBe('false');

    button().click();
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(TestBed.inject(NarrowDrawer).open()).toBe(true);

    button().click();
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('follows a drawer closed from elsewhere (the scrim, Escape, a choice in the rail)', async () => {
    await start(true);
    button().click();
    await settle(fixture);
    TestBed.inject(NarrowDrawer).close();
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('is always drawn (CSS hides it at wide widths) and reads collapsed there', async () => {
    const media = await start(false);
    expect(button()).not.toBeNull();
    expect(button().getAttribute('aria-expanded')).toBe('false');

    media.set(true);
    await settle(fixture);
    button().click();
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('true');

    media.set(false);
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });
});
