import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import type { ThemePreview } from '@/lib/themes/editor-model';
import { FALLBACK_NOTICE_KEY, THEME_PREFERENCE_SAVE_FAILED } from '@/lib/ui/theme/fallback-notice';

import { RealtimeService } from '../data/realtime.service';
import { SessionService, type SessionStatus } from '../startup/session.service';
import { clearBody } from '../testing/dom';
import { jsonResponse, routedFetch, type RouteAnswer } from '../testing/query-harness';
import { ToastService } from '../ui/toast.service';
import { THEME_STYLE_ELEMENT_ID, ThemeService } from './theme.service';

const PREFERENCE_URL = '/api/v1/user/profile?action=theme-preference';
const tokensUrl = (id: string) => `/api/v1/themes/${id}?action=tokens`;

const FEATURES = { pageBackground: false, focusRing: false, scrollbar: false };

const THEMES = {
  themes: [
    { id: 'default', name: 'Default', supportsDarkMode: true, isDefault: true },
    { id: 'gaslight', name: 'Gaslight', supportsDarkMode: true },
    { id: 'verdigris', name: 'Verdigris', supportsDarkMode: true },
  ],
  refused: [
    {
      id: 'antimacassar',
      name: 'Antimacassar',
      version: '1.0.0',
      reason: 'earlier-format',
      source: 'bundle',
      message: 'Antimacassar was cut for an earlier Quilltap.',
    },
  ],
};

const GASLIGHT = { css: ':root { --theme-primary: #b8860b; }', choices: { density: 'comfortable' }, features: { ...FEATURES, focusRing: true } };
const VERDIGRIS = { css: ':root { --theme-primary: #43b3ae; }', choices: {}, features: FEATURES, subsystems: { salon: { name: 'The Conservatory' } } };

/** A matchMedia whose answer the spec turns. */
function installSystemPreference(initialDark: boolean) {
  let dark = initialDark;
  const listeners = new Set<(event: Event) => void>();
  class FakeMediaQueryListEvent extends Event {
    constructor(readonly matches: boolean) {
      super('change');
    }
  }
  vi.stubGlobal('MediaQueryListEvent', FakeMediaQueryListEvent);
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return dark;
    },
    media: query,
    addEventListener: (_: string, fn: (event: Event) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (event: Event) => void) => listeners.delete(fn),
  }));
  return {
    listenerCount: () => listeners.size,
    set(next: boolean) {
      dark = next;
      for (const fn of [...listeners]) fn(new FakeMediaQueryListEvent(next));
    },
  };
}

describe('ThemeService', () => {
  const status = signal<SessionStatus>('authenticated');
  let system: ReturnType<typeof installSystemPreference>;
  /** What the service listens for; `hint` sends one from the server. */
  let listeners: Array<{ topic: string; onChange: () => void }>;
  const hint = (topic: string) => {
    for (const listener of listeners) if (listener.topic === topic) listener.onChange();
  };

  const providers = () => [
    { provide: SessionService, useValue: { status, data: signal(null) } },
    { provide: RealtimeService, useValue: { onTopic: (topic: string, onChange: () => void) => listeners.push({ topic, onChange }) } },
  ];

  function start(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/themes': THEMES, ...routes });
    vi.stubGlobal('fetch', fetchImpl);
    TestBed.configureTestingModule({
      providers: providers(),
    });
    const theme = TestBed.inject(ThemeService);
    TestBed.tick();
    return { theme, requests, toasts: TestBed.inject(ToastService) };
  }

  /** Wait until the first load has finished and its effects have run. */
  async function loaded(theme: ThemeService) {
    await vi.waitFor(() => {
      TestBed.tick();
      expect(theme.isLoading()).toBe(false);
    });
    TestBed.tick();
  }

  const root = () => document.documentElement;
  const styleElement = () => document.getElementById(THEME_STYLE_ELEMENT_ID);

  beforeEach(() => {
    status.set('authenticated');
    listeners = [];
    system = installSystemPreference(false);
    localStorage.clear();
  });

  afterEach(() => {
    clearBody();
    styleElement()?.remove();
    for (const name of [...root().getAttributeNames()]) root().removeAttribute(name);
    vi.unstubAllGlobals();
  });

  describe('at start', () => {
    it('lists the themes, the default apart, with those it refused', async () => {
      const { theme } = start({ [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'system' } });
      expect(theme.isLoading()).toBe(true);
      await loaded(theme);

      expect(theme.availableThemes().map((entry) => entry.id)).toEqual(['gaslight', 'verdigris']);
      expect(theme.defaultTheme()?.id).toBe('default');
      expect(theme.refusedThemes().map((entry) => entry.id)).toEqual(['antimacassar']);
    });

    it('wears the default with no style element when none is preferred', async () => {
      const { theme, requests } = start({ [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'system' } });
      await loaded(theme);

      expect(theme.activeThemeId()).toBeNull();
      expect(root().getAttribute('data-theme')).toBe('default');
      expect(root().getAttribute('data-color-mode')).toBe('light');
      expect(root().classList.contains('light')).toBe(true);
      expect(styleElement()).toBeNull();
      expect(theme.themeRevision()).toBe(0);
      expect(requests.some((request) => request.url.includes('action=tokens'))).toBe(false);
    });

    it('applies the stored preference: the theme, its CSS, its features and choices, the colour mode', async () => {
      const { theme } = start({
        [`GET ${PREFERENCE_URL}`]: { data: { activeThemeId: 'gaslight', colorMode: 'dark' } },
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
      });
      await loaded(theme);

      expect(theme.activeThemeId()).toBe('gaslight');
      expect(theme.colorMode()).toBe('dark');
      expect(theme.resolvedColorMode()).toBe('dark');
      expect(root().getAttribute('data-theme')).toBe('gaslight');
      expect(root().getAttribute('data-color-mode')).toBe('dark');
      expect(root().classList.contains('dark')).toBe(true);
      expect(root().classList.contains('light')).toBe(false);
      expect(root().hasAttribute('data-qt-focus-ring')).toBe(true);
      expect(root().hasAttribute('data-qt-scrollbar')).toBe(false);
      expect(root().getAttribute('data-qt-density')).toBe('comfortable');
      expect(styleElement()?.textContent).toBe(GASLIGHT.css);
      expect(styleElement()?.parentElement).toBe(document.head);
      expect(styleElement()?.getAttribute('data-theme-id')).toBe('gaslight');
      expect(styleElement()?.getAttribute('data-color-mode')).toBe('dark');
      expect(theme.themeRevision()).toBe(1);
    });

    it('reads no preference until the session has answered, then reads it', async () => {
      status.set('loading');
      const { theme, requests } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: 'gaslight', colorMode: 'light' },
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
      });
      await loaded(theme);
      expect(requests.some((request) => request.url === PREFERENCE_URL)).toBe(false);
      expect(theme.availableThemes()).toHaveLength(2);

      status.set('authenticated');
      await vi.waitFor(() => {
        TestBed.tick();
        expect(theme.activeThemeId()).toBe('gaslight');
        expect(styleElement()?.textContent).toBe(GASLIGHT.css);
      });
    });

    it('reads no preference when there is no session', async () => {
      status.set('unauthenticated');
      const { theme, requests } = start({});
      await loaded(theme);

      expect(requests.some((request) => request.url === PREFERENCE_URL)).toBe(false);
      expect(theme.activeThemeId()).toBeNull();
    });

    it('keeps the error when the preference is refused', async () => {
      const { theme } = start({ [`GET ${PREFERENCE_URL}`]: jsonResponse({ error: 'No' }, 500) });
      await loaded(theme);

      expect(theme.error()).toBe('Failed to load preference: 500');
      expect(theme.activeThemeId()).toBeNull();
    });
  });

  describe('a preferred theme that cannot be worn', () => {
    it('falls back to the default and holds the refusal’s own words', async () => {
      const { theme } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: 'antimacassar', colorMode: 'system' },
        [`GET ${tokensUrl('antimacassar')}`]: jsonResponse({ error: 'Not found' }, 404),
      });
      await loaded(theme);

      expect(theme.activeThemeId()).toBeNull();
      expect(root().getAttribute('data-theme')).toBe('default');
      expect(styleElement()).toBeNull();
      expect(theme.fallbackNotice()).toBe(
        'Antimacassar was cut for an earlier Quilltap. Quilltap has returned to its Default attire for the present.',
      );

      theme.clearFallbackNotice();
      expect(theme.fallbackNotice()).toBeNull();
    });

    it('names a theme that is simply gone', async () => {
      const { theme } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: 'moth-eaten', colorMode: 'system' },
      });
      await loaded(theme);

      expect(theme.fallbackNotice()).toBe(
        'The theme “moth-eaten” could not be found in the wardrobe, so Quilltap has returned to its Default attire for the present.',
      );
    });

    it('says it once per browser, per theme', async () => {
      localStorage.setItem(FALLBACK_NOTICE_KEY, JSON.stringify(['moth-eaten']));
      const { theme } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: 'moth-eaten', colorMode: 'system' },
      });
      await loaded(theme);

      expect(theme.activeThemeId()).toBeNull();
      expect(theme.fallbackNotice()).toBeNull();
    });
  });

  describe('a theme switch', () => {
    it('shows: the style element and the data-theme attributes follow, and the choice is saved', async () => {
      const { theme, requests } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: 'gaslight', colorMode: 'light' },
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
        [`GET ${tokensUrl('verdigris')}`]: VERDIGRIS,
        [`PUT ${PREFERENCE_URL}`]: { success: true },
      });
      await loaded(theme);
      const revision = theme.themeRevision();

      await theme.setTheme('verdigris');
      TestBed.tick();

      expect(theme.activeThemeId()).toBe('verdigris');
      expect(root().getAttribute('data-theme')).toBe('verdigris');
      expect(styleElement()?.textContent).toBe(VERDIGRIS.css);
      expect(styleElement()?.getAttribute('data-theme-id')).toBe('verdigris');
      expect(document.querySelectorAll(`#${THEME_STYLE_ELEMENT_ID}`)).toHaveLength(1);
      // The earlier theme's features and choices are taken off.
      expect(root().hasAttribute('data-qt-focus-ring')).toBe(false);
      expect(root().hasAttribute('data-qt-density')).toBe(false);
      expect(theme.subsystems()).toEqual({ salon: { name: 'The Conservatory' } });
      expect(theme.themeRevision()).toBe(revision + 1);
      const saves = requests.filter((request) => request.method === 'PUT');
      expect(saves.map((request) => request.body)).toEqual([{ activeThemeId: 'verdigris' }]);
    });

    it('back to the default removes the style element without a fetch', async () => {
      const { theme, requests } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: 'gaslight', colorMode: 'light' },
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
        [`PUT ${PREFERENCE_URL}`]: { success: true },
      });
      await loaded(theme);
      const reads = requests.length;

      await theme.setTheme(null);
      TestBed.tick();

      expect(root().getAttribute('data-theme')).toBe('default');
      expect(styleElement()).toBeNull();
      expect(requests.slice(reads).map((request) => `${request.method} ${request.url}`)).toEqual([`PUT ${PREFERENCE_URL}`]);
      expect(requests.at(-1)?.body).toEqual({ activeThemeId: null });
    });

    it('never lets a slow load for an earlier choice land over a later one (#276)', async () => {
      let releaseGaslight!: () => void;
      const gaslightHeld = new Promise<void>((resolve) => (releaseGaslight = resolve));
      const { fetchImpl } = routedFetch({
        'GET /api/v1/themes': THEMES,
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
        [`GET ${tokensUrl('verdigris')}`]: VERDIGRIS,
        [`PUT ${PREFERENCE_URL}`]: { success: true },
      });
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === tokensUrl('gaslight')) await gaslightHeld;
        return fetchImpl(input, init);
      });
      TestBed.configureTestingModule({
        providers: providers(),
      });
      const theme = TestBed.inject(ThemeService);
      await loaded(theme);

      const first = theme.setTheme('gaslight');
      const second = theme.setTheme('verdigris');
      await second;
      releaseGaslight();
      await first;
      TestBed.tick();

      expect(theme.activeThemeId()).toBe('verdigris');
      expect(styleElement()?.textContent).toBe(VERDIGRIS.css);
      expect(root().hasAttribute('data-qt-focus-ring')).toBe(false);
    });

    it('saves nothing when there is no session', async () => {
      status.set('unauthenticated');
      const { theme, requests } = start({ [`GET ${tokensUrl('gaslight')}`]: GASLIGHT });
      await loaded(theme);

      await theme.setTheme('gaslight');
      await theme.setColorMode('dark');
      TestBed.tick();

      expect(styleElement()?.textContent).toBe(GASLIGHT.css);
      expect(requests.some((request) => request.method === 'PUT')).toBe(false);
    });
  });

  describe('the colour mode', () => {
    it('switches the class and the attribute, and is saved', async () => {
      const { theme, requests } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
        [`PUT ${PREFERENCE_URL}`]: { success: true },
      });
      await loaded(theme);

      await theme.setColorMode('dark');
      TestBed.tick();

      expect(theme.colorMode()).toBe('dark');
      expect(theme.resolvedColorMode()).toBe('dark');
      expect(root().classList.contains('dark')).toBe(true);
      expect(root().classList.contains('light')).toBe(false);
      expect(root().getAttribute('data-color-mode')).toBe('dark');
      expect(requests.at(-1)?.body).toEqual({ colorMode: 'dark' });
    });

    it('leaves the worn theme’s CSS in place, unparsed again', async () => {
      const { theme } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: 'gaslight', colorMode: 'light' },
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
        [`PUT ${PREFERENCE_URL}`]: { success: true },
      });
      await loaded(theme);
      const text = styleElement()?.firstChild;
      expect(text?.textContent).toBe(GASLIGHT.css);

      await theme.setColorMode('dark');
      TestBed.tick();

      // Writing the text again, even the same text, makes a new node and a new stylesheet.
      expect(styleElement()?.firstChild).toBe(text);
      expect(styleElement()?.getAttribute('data-color-mode')).toBe('dark');
    });

    it('follows the system while the preference is “system”, and not otherwise', async () => {
      const { theme } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'system' },
        [`PUT ${PREFERENCE_URL}`]: { success: true },
      });
      await loaded(theme);
      expect(theme.resolvedColorMode()).toBe('light');

      system.set(true);
      TestBed.tick();
      expect(theme.resolvedColorMode()).toBe('dark');
      expect(root().classList.contains('dark')).toBe(true);

      await theme.setColorMode('light');
      TestBed.tick();
      expect(theme.resolvedColorMode()).toBe('light');
      expect(root().classList.contains('light')).toBe(true);
    });
  });

  describe('saving the preference', () => {
    it('says so in a toast when a save fails, and keeps the choice for this visit', async () => {
      const { theme, toasts } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
        [`PUT ${PREFERENCE_URL}`]: jsonResponse({ error: 'The ledger is shut' }, 500),
      });
      await loaded(theme);

      await theme.setColorMode('dark');

      expect(theme.colorMode()).toBe('dark');
      expect(toasts.toasts().map((toast) => [toast.type, toast.message])).toEqual([['error', THEME_PREFERENCE_SAVE_FAILED]]);
    });

    it('sends saves one after another, in the order they were made', async () => {
      const order: string[] = [];
      let releaseFirst!: () => void;
      const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve));
      const { fetchImpl } = routedFetch({
        'GET /api/v1/themes': THEMES,
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
        [`PUT ${PREFERENCE_URL}`]: { success: true },
      });
      let puts = 0;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          order.push(`start ${String(init.body)}`);
          if (puts++ === 0) await firstHeld;
          order.push(`end ${String(init.body)}`);
        }
        return fetchImpl(input, init);
      });
      TestBed.configureTestingModule({
        providers: providers(),
      });
      const theme = TestBed.inject(ThemeService);
      await loaded(theme);

      const first = theme.setColorMode('dark');
      const second = theme.setColorMode('light');
      await Promise.resolve();
      await Promise.resolve();
      expect(order).toEqual(['start {"colorMode":"dark"}']);
      releaseFirst();
      await Promise.all([first, second]);

      expect(order).toEqual([
        'start {"colorMode":"dark"}',
        'end {"colorMode":"dark"}',
        'start {"colorMode":"light"}',
        'end {"colorMode":"light"}',
      ]);
    });
  });

  describe('the preview slot', () => {
    const PREVIEW: ThemePreview = {
      themeId: 'draft-brass',
      css: ':root { --theme-primary: #cd7f32; }',
      features: { pageBackground: true, focusRing: false, scrollbar: false },
      choices: {},
      subsystems: { aurora: { name: 'The Green Room' } },
    };

    it('shows a theme in place of the worn one and restores it without a fetch', async () => {
      const { theme, requests } = start({
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: 'gaslight', colorMode: 'light' },
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
      });
      await loaded(theme);
      const asked = requests.length;
      const revision = theme.themeRevision();

      theme.setPreview(PREVIEW);
      TestBed.tick();

      expect(theme.preview()).toEqual({ themeId: 'draft-brass' });
      expect(theme.activeThemeId()).toBe('gaslight');
      expect(root().getAttribute('data-theme')).toBe('draft-brass');
      expect(root().hasAttribute('data-qt-page-background')).toBe(true);
      expect(root().hasAttribute('data-qt-focus-ring')).toBe(false);
      expect(styleElement()?.textContent).toBe(PREVIEW.css);
      expect(styleElement()?.getAttribute('data-theme-id')).toBe('draft-brass');
      expect(theme.subsystems()).toEqual({ aurora: { name: 'The Green Room' } });
      expect(theme.themeRevision()).toBe(revision + 1);

      theme.setPreview(null);
      TestBed.tick();

      expect(theme.preview()).toBeNull();
      expect(root().getAttribute('data-theme')).toBe('gaslight');
      expect(root().hasAttribute('data-qt-focus-ring')).toBe(true);
      expect(styleElement()?.textContent).toBe(GASLIGHT.css);
      expect(theme.subsystems()).toBeNull();
      expect(theme.themeRevision()).toBe(revision + 2);
      expect(requests).toHaveLength(asked);
    });
  });

  describe('refreshPreference, after something else has written the preference (#1063)', () => {
    type Preference = { activeThemeId: string | null; colorMode: string };

    /** A service over a stored preference the spec can change behind its back; saves are kept in it. */
    async function over(first: Preference, routes: Record<string, RouteAnswer> = {}) {
      const kept = { preference: first };
      const bed = start({
        [`GET ${PREFERENCE_URL}`]: () => kept.preference,
        [`PUT ${PREFERENCE_URL}`]: (request: { body: unknown }) => {
          kept.preference = { ...kept.preference, ...(request.body as Partial<Preference>) };
          return { success: true };
        },
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
        [`GET ${tokensUrl('verdigris')}`]: VERDIGRIS,
        ...routes,
      });
      await loaded(bed.theme);
      return { ...bed, kept };
    }

    function held<T>() {
      let release!: (value: T) => void;
      const promise = new Promise<T>((resolve) => (release = resolve));
      return { promise, release };
    }

    it('wears a changed theme and colour mode without a reload, and saves nothing', async () => {
      const { theme, requests, kept } = await over({ activeThemeId: 'gaslight', colorMode: 'light' });

      kept.preference = { activeThemeId: 'verdigris', colorMode: 'dark' };
      await theme.refreshPreference();
      TestBed.tick();

      expect(theme.activeThemeId()).toBe('verdigris');
      expect(theme.colorMode()).toBe('dark');
      expect(root().getAttribute('data-theme')).toBe('verdigris');
      expect(root().classList.contains('dark')).toBe(true);
      expect(root().hasAttribute('data-qt-focus-ring')).toBe(false);
      expect(styleElement()?.textContent).toBe(VERDIGRIS.css);
      expect(requests.some((request) => request.method === 'PUT')).toBe(false);
    });

    it('takes the worn theme off when the default is stored', async () => {
      const { theme, kept } = await over({ activeThemeId: 'gaslight', colorMode: 'light' });

      kept.preference = { activeThemeId: null, colorMode: 'light' };
      await theme.refreshPreference();
      TestBed.tick();

      expect(theme.activeThemeId()).toBeNull();
      expect(root().getAttribute('data-theme')).toBe('default');
      expect(root().hasAttribute('data-qt-focus-ring')).toBe(false);
      expect(styleElement()).toBeNull();
    });

    it('does not load the worn theme again when it has not changed', async () => {
      const { theme, requests } = await over({ activeThemeId: 'gaslight', colorMode: 'light' });
      const reads = requests.length;

      await theme.refreshPreference();
      TestBed.tick();

      expect(requests.slice(reads).map((request) => request.url)).toEqual([PREFERENCE_URL]);
      expect(styleElement()?.textContent).toBe(GASLIGHT.css);
    });

    it('falls back to the default when the stored theme cannot be worn', async () => {
      const { theme, kept } = await over({ activeThemeId: 'gaslight', colorMode: 'light' });

      kept.preference = { activeThemeId: 'antimacassar', colorMode: 'light' };
      await theme.refreshPreference();
      TestBed.tick();

      expect(theme.activeThemeId()).toBeNull();
      expect(styleElement()).toBeNull();
      expect(theme.fallbackNotice()).toContain('Antimacassar was cut for an earlier Quilltap.');
    });

    it('keeps a theme chosen while the read is under way, and still takes the colour mode', async () => {
      const answer = held<Preference>();
      let reads = 0;
      const { theme } = await over(
        { activeThemeId: null, colorMode: 'light' },
        { [`GET ${PREFERENCE_URL}`]: () => (reads++ === 0 ? { activeThemeId: null, colorMode: 'light' } : answer.promise) },
      );

      const refresh = theme.refreshPreference();
      await vi.waitFor(() => expect(reads).toBe(2));
      await theme.setTheme('verdigris');
      answer.release({ activeThemeId: 'gaslight', colorMode: 'dark' });
      await refresh;
      TestBed.tick();

      expect(theme.activeThemeId()).toBe('verdigris');
      expect(styleElement()?.textContent).toBe(VERDIGRIS.css);
      expect(theme.colorMode()).toBe('dark');
    });

    it('keeps a colour mode chosen while the read is under way, and still takes the theme', async () => {
      const answer = held<Preference>();
      let reads = 0;
      const { theme } = await over(
        { activeThemeId: null, colorMode: 'light' },
        { [`GET ${PREFERENCE_URL}`]: () => (reads++ === 0 ? { activeThemeId: null, colorMode: 'light' } : answer.promise) },
      );

      const refresh = theme.refreshPreference();
      await vi.waitFor(() => expect(reads).toBe(2));
      await theme.setColorMode('dark');
      answer.release({ activeThemeId: 'gaslight', colorMode: 'system' });
      await refresh;

      expect(theme.colorMode()).toBe('dark');
      expect(theme.activeThemeId()).toBe('gaslight');
    });

    it('waits for choices still loading or being saved, one made during the wait included', async () => {
      const css = held<unknown>();
      const { theme, requests } = await over(
        { activeThemeId: null, colorMode: 'light' },
        { [`GET ${tokensUrl('gaslight')}`]: () => css.promise },
      );
      const reads = requests.length;

      const choice = theme.setTheme('gaslight');
      const refresh = theme.refreshPreference();
      const mode = theme.setColorMode('dark');
      await mode;
      expect(requests.slice(reads).some((request) => request.method === 'GET' && request.url === PREFERENCE_URL)).toBe(false);
      css.release(GASLIGHT);
      await Promise.all([choice, refresh]);
      TestBed.tick();

      expect(requests.slice(reads).filter((request) => request.url === PREFERENCE_URL).map((request) => request.method)).toEqual(['PUT', 'PUT', 'GET']);
      expect(theme.activeThemeId()).toBe('gaslight');
      expect(theme.colorMode()).toBe('dark');
      expect(styleElement()?.textContent).toBe(GASLIGHT.css);
    });

    it('takes the newest of two reads, whichever answers first', async () => {
      const older = held<Preference>();
      const newer = held<Preference>();
      const answers: unknown[] = [{ activeThemeId: null, colorMode: 'light' }, older.promise, newer.promise];
      const { theme } = await over({ activeThemeId: null, colorMode: 'light' }, { [`GET ${PREFERENCE_URL}`]: () => answers.shift() });

      const first = theme.refreshPreference();
      const second = theme.refreshPreference();
      older.release({ activeThemeId: 'gaslight', colorMode: 'system' });
      await first;
      newer.release({ activeThemeId: 'verdigris', colorMode: 'dark' });
      await second;

      expect(theme.activeThemeId()).toBe('verdigris');
      expect(theme.colorMode()).toBe('dark');
    });

    it('keeps an older read when the newer one fails', async () => {
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const older = held<Preference>();
      const answers: unknown[] = [{ activeThemeId: null, colorMode: 'light' }, older.promise, jsonResponse({ error: 'No' }, 500)];
      const { theme } = await over({ activeThemeId: null, colorMode: 'light' }, { [`GET ${PREFERENCE_URL}`]: () => answers.shift() });

      const first = theme.refreshPreference();
      await theme.refreshPreference();
      expect(warned).toHaveBeenCalledTimes(1);
      older.release({ activeThemeId: 'gaslight', colorMode: 'dark' });
      await first;

      expect(theme.activeThemeId()).toBe('gaslight');
      expect(theme.colorMode()).toBe('dark');
      warned.mockRestore();
    });

    it('wears the newer read’s theme while the older one’s is still loading', async () => {
      const css = held<typeof GASLIGHT>();
      const answers: unknown[] = [
        { activeThemeId: null, colorMode: 'light' },
        { activeThemeId: 'gaslight', colorMode: 'light' },
        { activeThemeId: 'verdigris', colorMode: 'light' },
      ];
      const { theme, requests } = await over(
        { activeThemeId: null, colorMode: 'light' },
        { [`GET ${PREFERENCE_URL}`]: () => answers.shift(), [`GET ${tokensUrl('gaslight')}`]: () => css.promise },
      );

      const first = theme.refreshPreference();
      const second = theme.refreshPreference();
      await vi.waitFor(() => expect(requests.some((request) => request.url === tokensUrl('gaslight'))).toBe(true));
      await second;
      css.release(GASLIGHT);
      await first;
      TestBed.tick();

      expect(theme.activeThemeId()).toBe('verdigris');
      expect(styleElement()?.textContent).toBe(VERDIGRIS.css);
    });

    it('drops an older read that answers after the newer one', async () => {
      const older = held<Preference>();
      const answers: unknown[] = [
        { activeThemeId: null, colorMode: 'light' },
        older.promise,
        { activeThemeId: null, colorMode: 'dark' },
      ];
      const { theme } = await over({ activeThemeId: null, colorMode: 'light' }, { [`GET ${PREFERENCE_URL}`]: () => answers.shift() });

      const first = theme.refreshPreference();
      await theme.refreshPreference();
      older.release({ activeThemeId: 'gaslight', colorMode: 'light' });
      await first;

      expect(theme.activeThemeId()).toBeNull();
      expect(theme.colorMode()).toBe('dark');
    });

    it('leaves what is shown when the read fails', async () => {
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      let reads = 0;
      const { theme } = await over(
        { activeThemeId: 'gaslight', colorMode: 'dark' },
        {
          [`GET ${PREFERENCE_URL}`]: () =>
            reads++ === 0 ? { activeThemeId: 'gaslight', colorMode: 'dark' } : jsonResponse({ error: 'No' }, 500),
        },
      );

      await expect(theme.refreshPreference()).resolves.toBeUndefined();
      TestBed.tick();

      expect(theme.activeThemeId()).toBe('gaslight');
      expect(theme.colorMode()).toBe('dark');
      expect(theme.error()).toBeNull();
      expect(styleElement()?.textContent).toBe(GASLIGHT.css);
      expect(warned).toHaveBeenCalledTimes(1);
      warned.mockRestore();
    });

    it('asks nothing before the session has answered', async () => {
      status.set('loading');
      const { theme, requests } = await over({ activeThemeId: 'gaslight', colorMode: 'dark' });

      await theme.refreshPreference();

      expect(requests.some((request) => request.url === PREFERENCE_URL)).toBe(false);
    });
  });

  it('reads the list again on refreshThemes', async () => {
    let themes = THEMES.themes;
    const { theme } = start({
      'GET /api/v1/themes': () => ({ themes, refused: [] }),
      [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
    });
    await loaded(theme);
    expect(theme.availableThemes()).toHaveLength(2);

    themes = [...themes, { id: 'isinglass', name: 'Isinglass', supportsDarkMode: false }];
    await theme.refreshThemes();

    expect(theme.availableThemes().map((entry) => entry.id)).toEqual(['gaslight', 'verdigris', 'isinglass']);
  });

  /** L113: the list is no query, so the hint for the themes passed this service by. */
  describe('what another window did', () => {
    it('an uninstalled theme leaves the list, and an installed one joins it', async () => {
      let themes = THEMES.themes;
      let refused = THEMES.refused;
      const { theme } = start({
        'GET /api/v1/themes': () => ({ themes, refused }),
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
      });
      await loaded(theme);

      themes = [THEMES.themes[0], THEMES.themes[2], { id: 'isinglass', name: 'Isinglass', supportsDarkMode: false }];
      refused = [];
      hint('themes');

      await vi.waitFor(() => expect(theme.availableThemes().map((entry) => entry.id)).toEqual(['verdigris', 'isinglass']));
      expect(theme.refusedThemes()).toEqual([]);
    });

    it('a theme or a colour mode chosen there is worn here', async () => {
      let preference = { activeThemeId: 'gaslight' as string | null, colorMode: 'light' };
      const { theme } = start({
        [`GET ${PREFERENCE_URL}`]: () => preference,
        [`GET ${tokensUrl('gaslight')}`]: GASLIGHT,
      });
      await loaded(theme);
      expect(theme.activeThemeId()).toBe('gaslight');

      // What the window that uninstalled the worn theme saves.
      preference = { activeThemeId: null, colorMode: 'dark' };
      hint('settings');

      await vi.waitFor(() => expect(theme.activeThemeId()).toBeNull());
      expect(theme.colorMode()).toBe('dark');
    });

    it('a list that cannot be read leaves the one on show', async () => {
      let broken = false;
      const { theme, requests } = start({
        'GET /api/v1/themes': () => (broken ? jsonResponse({ error: 'No' }, 500) : THEMES),
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
      });
      await loaded(theme);
      broken = true;
      const before = requests.length;
      hint('themes');
      await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before));
      await theme.refreshThemes();
      expect(theme.availableThemes()).toHaveLength(2);
      expect(theme.defaultTheme()?.id).toBe('default');
    });

    it('the newest of two readings of the list stands, whichever answers first', async () => {
      const answers: Array<(body: unknown) => void> = [];
      let held = false;
      const { theme } = start({
        'GET /api/v1/themes': () => (held ? new Promise((resolve) => answers.push(resolve)) : THEMES),
        [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
      });
      await loaded(theme);
      held = true;
      const older = theme.refreshThemes();
      const newer = theme.refreshThemes();
      answers[1]({ themes: [THEMES.themes[0], THEMES.themes[1]], refused: [] });
      await newer;
      answers[0](THEMES);
      await older;
      expect(theme.availableThemes().map((entry) => entry.id)).toEqual(['gaslight']);
    });

    it('a good reading of the list stands when the newer one fails, whichever answers first', async () => {
      for (const order of [[0, 1], [1, 0]]) {
        const answers: Array<(body: unknown) => void> = [];
        const { theme } = start({
          'GET /api/v1/themes': () => new Promise((resolve) => answers.push(resolve)),
          [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'light' },
        });
        // The one at start, and the socket's first opening.
        hint('themes');
        await vi.waitFor(() => expect(answers).toHaveLength(2));
        const bodies = [THEMES, jsonResponse({ error: 'No' }, 500)];
        for (const at of order) {
          answers[at](bodies[at]);
          await new Promise((resolve) => setTimeout(resolve));
        }
        await loaded(theme);
        expect(theme.availableThemes()).toHaveLength(2);
        TestBed.resetTestingModule();
        listeners = [];
      }
    });
  });

  it('stops listening to the system preference when it is destroyed', async () => {
    const { theme } = start({ [`GET ${PREFERENCE_URL}`]: { activeThemeId: null, colorMode: 'system' } });
    await loaded(theme);
    expect(system.listenerCount()).toBe(1);

    TestBed.resetTestingModule();

    expect(system.listenerCount()).toBe(0);
  });
});
