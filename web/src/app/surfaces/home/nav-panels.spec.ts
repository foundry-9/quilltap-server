import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import type { ThemeSummary } from '@/lib/ui/theme/types';

import { QuickHideState } from '../../data/quick-hide';
import { clearBody } from '../../testing/dom';
import { ThemeService } from '../../theme/theme.service';
import { NavPanelViews } from '../../workspace/doors';
import { NavRailService } from '../../workspace/nav-rail.service';
import { provideNavPanels } from './nav-panels';
import { NavQuickHidePanel } from './nav-quick-hide-panel';
import { NavThemePanel } from './nav-theme-panel';
import { FakeQuickHide, mountHome, words } from './spec-fixtures';

const colours = (primary: string) => ({ background: '#010101', primary, secondary: '#030303', accent: '#040404' });
const theme = (id: string, name: string, over: Partial<ThemeSummary> = {}): ThemeSummary => ({
  id,
  name,
  supportsDarkMode: true,
  previewColors: { light: colours('#111111'), dark: colours('#222222') },
  ...over,
});

function fakeTheme() {
  return {
    activeThemeId: signal<string | null>('rains'),
    availableThemes: signal<ThemeSummary[]>([
      theme('rains', 'Rains', { headingFont: { family: 'Raincoat Serif', url: '/fonts/rain.woff2' } }),
      theme('old', 'Old School', { previewColors: undefined }),
    ]),
    defaultTheme: signal<ThemeSummary | null>(theme('default', 'Professional Neutral')),
    colorMode: signal('system'),
    resolvedColorMode: signal<'light' | 'dark'>('dark'),
    isLoading: signal(false),
    setTheme: vi.fn(async () => {}),
    setColorMode: vi.fn(async () => {}),
  };
}

describe("the rail's panels", () => {
  afterEach(clearBody);

  it('gives the shell a view for each', async () => {
    TestBed.configureTestingModule({ providers: [provideNavPanels()] });
    const { views } = TestBed.inject(NavPanelViews);
    expect(await views.themes!()).toBe(NavThemePanel);
    expect(await views['quick-hide']!()).toBe(NavQuickHidePanel);
  });

  describe('Theme', () => {
    const mountPanel = (service: ReturnType<typeof fakeTheme>) => {
      const rail = { closeFlyout: vi.fn() };
      const mounted = mountHome(NavThemePanel, {}, {
        providers: [{ provide: ThemeService, useValue: service }, { provide: NavRailService, useValue: rail }],
      });
      return { ...mounted, rail, rows: () => [...mounted.element.querySelectorAll('button')] };
    };

    it('lists the default, the installed themes and the colour modes, the chosen ones ticked', () => {
      const { rows } = mountPanel(fakeTheme());
      expect(rows().map((row) => words(row) + (row.querySelector('[data-icon="check"]') ? ' *' : ''))).toEqual([
        'Default',
        'Rains *',
        'Old School',
        'Light',
        'Dark',
        'System *',
      ]);
      const rains = rows()[1]!;
      // The swatches follow the colour mode in force; the name wears the theme's heading face.
      expect([...rains.querySelectorAll<HTMLElement>('[title]')].map((swatch) => [swatch.title, swatch.style.backgroundColor])).toEqual([
        ['Background', 'rgb(1, 1, 1)'],
        ['Primary', 'rgb(34, 34, 34)'],
        ['Secondary', 'rgb(3, 3, 3)'],
      ]);
      expect(rains.querySelector<HTMLElement>('.font-semibold')!.style.fontFamily).toContain('Raincoat Serif');
      expect(rains.style.borderLeft).toBe('3px solid rgb(34, 34, 34)');
      // A theme with no swatches of its own gets the neutral ones.
      expect(rows()[2]!.querySelector<HTMLElement>('[title="Primary"]')!.style.backgroundColor).toBe('rgb(59, 130, 246)');
      expect(document.getElementById('theme-preview-fonts')?.textContent).toContain('/fonts/rain.woff2');
    });

    it('wears a chosen theme and closes; a colour mode leaves the panel open', async () => {
      const service = fakeTheme();
      const { rows, rail } = mountPanel(service);
      rows()[3]!.click();
      expect(service.setColorMode).toHaveBeenCalledWith('light');
      expect(rail.closeFlyout).not.toHaveBeenCalled();

      rows()[0]!.click();
      expect(service.setTheme).toHaveBeenCalledWith(null);
      await vi.waitFor(() => expect(rail.closeFlyout).toHaveBeenCalledTimes(1));
    });

    it('says it is loading, and what to do when no theme is installed', () => {
      const service = fakeTheme();
      service.isLoading.set(true);
      const { element, fixture } = mountPanel(service);
      expect(words(element)).toBe('Loading themes...');
      service.isLoading.set(false);
      service.availableThemes.set([]);
      fixture.detectChanges();
      expect(words(element)).toContain('Install theme bundles for more options');
    });
  });

  describe('Quick-hide', () => {
    const rows = (element: HTMLElement) =>
      [...element.querySelectorAll('button')].map((row) => [
        words(row),
        row.querySelector('.qt-icon')?.getAttribute('data-icon'),
        row.classList.contains('qt-navbar-dropdown-item-active'),
      ]);

    it('says it is not ported while lane L7 has not brought its state', () => {
      const { element } = mountHome(NavQuickHidePanel);
      expect(words(element)).toBe('The Quick-hide panel has not been ported to the Angular app yet.');
    });

    it('switches the tags and the content filters', () => {
      const state = new FakeQuickHide();
      state.quickHideTags.set([{ id: 't-1', name: 'Secrets' }]);
      const { element, fixture } = mountHome(NavQuickHidePanel, {}, { providers: [{ provide: QuickHideState, useValue: state }] });
      expect([...element.querySelectorAll('.qt-navbar-dropdown-label')].map(words)).toEqual(['Quick Hide Tags', 'Content Filters']);
      expect(rows(element)).toEqual([
        ['Secrets', 'eye', false],
        ['Dangerous Chats', 'eye', false],
        ['Show Autonomous Rooms', 'eye-off', false],
        ['Salon Images', 'eye', false],
      ]);
      expect(words(element.querySelector('button .qt-tag-badge.qt-tag-badge-sm'))).toBe('Secrets');
      expect(element.querySelector('button')!.getAttribute('aria-pressed')).toBe('false');

      for (const row of element.querySelectorAll('button')) row.click();
      fixture.detectChanges();
      expect(rows(element)).toEqual([
        ['Secrets', 'eye-off', true],
        ['Dangerous Chats', 'eye-off', true],
        ['Show Autonomous Rooms', 'eye', true],
        ['Salon Images', 'eye-off', true],
      ]);
      expect(element.querySelector('button')!.getAttribute('aria-pressed')).toBe('true');
    });

    it('leaves the tags out when none is marked, and waits for them', () => {
      const state = new FakeQuickHide();
      state.loading.set(true);
      const { element, fixture } = mountHome(NavQuickHidePanel, {}, { providers: [{ provide: QuickHideState, useValue: state }] });
      expect(words(element)).toBe('Loading tags...');
      state.loading.set(false);
      fixture.detectChanges();
      expect(words(element)).not.toContain('Quick Hide Tags');
      expect(rows(element)).toHaveLength(3);
    });
  });
});
