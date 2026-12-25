import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { ProviderBadge, ProviderIcon } from './provider-icon';

const ICON_PATH = 'M12 2L3 7.5v9L12 22l9-5.5v-9L12 2z';
const RAW_SVG = '<svg viewBox="0 0 8 8"><rect width="8" height="8"></rect></svg>';

const CATALOGUE = [
  {
    name: 'WIDGETWORKS',
    displayName: 'Widgetworks',
    abbreviation: 'WGW',
    icon: { viewBox: '0 0 24 24', paths: [{ d: ICON_PATH, fill: 'currentColor', fillRule: 'evenodd' }] },
    type: 'llm',
    legacyNames: ['Widget_Works_Classic'],
  },
  { name: 'GADGETRY', displayName: 'Gadgetry Local', abbreviation: 'GDG', icon: null, type: 'llm' },
  // Icon data with nothing in it to draw: the abbreviation stands in.
  { name: 'HOLLOW', displayName: 'Hollow Co', abbreviation: 'HLW', icon: { viewBox: '0 0 24 24' }, type: 'llm' },
  { name: 'INKWELL', displayName: 'Inkwell', abbreviation: 'INK', icon: { svg: RAW_SVG }, type: 'llm' },
  {
    name: 'ROUNDEL',
    displayName: 'Roundel',
    abbreviation: 'RND',
    icon: {
      viewBox: '0 0 24 24',
      circles: [{ cx: 12, cy: 12, r: 11, stroke: 'black', strokeWidth: '2', opacity: '0.5' }],
      text: { content: 'R' },
    },
    type: 'llm',
  },
  { name: 'LONGHAND', displayName: 'Longhand', abbreviation: 'LONG', icon: null, type: 'llm' },
  // A plugin that names neither itself nor an abbreviation.
  { name: 'NAMELESS', type: 'llm' },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderIcon, ProviderBadge],
  template: `
    @for (provider of icons(); track provider) {
      <qt-provider-icon [provider]="provider" [markClass]="markClass()" [decorative]="decorative()" />
    }
    @for (provider of badges(); track provider) {
      <qt-provider-badge [provider]="provider" />
    }
  `,
})
class Host {
  readonly icons = signal<string[]>([]);
  readonly badges = signal<string[]>([]);
  readonly markClass = signal('');
  readonly decorative = signal(false);
}

const markOf = (provider: string) => document.querySelector<HTMLElement>(`[data-provider-icon="${provider}"]`)!;

/** The host with a fresh query cache behind it. */
function mountWithQueries() {
  configureQueryTestBed(createTestQueryClient());
  return mount(Host);
}

async function until(fixture: ComponentFixture<unknown>, done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 50 && !done(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await settle(fixture);
  }
  expect(done()).toBe(true);
}

describe('the provider badge', () => {
  let requests: ReturnType<typeof routedFetch>['requests'];

  beforeEach(() => {
    const routed = routedFetch({ 'GET /api/v1/providers': { providers: CATALOGUE } });
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
  });

  /** Mount with these marks and wait until the catalogue has loaded: `provider`'s label is `label`. */
  async function show(setup: (host: Host) => void, provider: string, label: string) {
    const mounted = mountWithQueries();
    setup(mounted.fixture.componentInstance);
    await until(mounted.fixture, () => {
      const mark = markOf(provider);
      return !!mark && (mark.getAttribute('aria-label') === label || mark.textContent?.trim() === label);
    });
    return mounted;
  }

  describe('ProviderIcon', () => {
    it("draws the plugin's icon, named with the display name", async () => {
      await show(
        (host) => {
          host.icons.set(['WIDGETWORKS']);
          host.markClass.set('h-4 w-4');
        },
        'WIDGETWORKS',
        'Widgetworks',
      );
      const mark = markOf('WIDGETWORKS');
      expect(mark.tagName.toLowerCase()).toBe('svg');
      expect(mark.getAttribute('role')).toBe('img');
      expect(mark.getAttribute('class')).toBe('qt-provider-icon h-4 w-4');
      expect(mark.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(mark.getAttribute('fill')).toBe('currentColor');
      expect(mark.getAttribute('focusable')).toBe('false');
      expect(mark.hasAttribute('aria-hidden')).toBe(false);
      const path = mark.querySelector('path')!;
      expect(path.getAttribute('d')).toBe(ICON_PATH);
      expect(path.getAttribute('fill')).toBe('currentColor');
      expect(path.getAttribute('fill-rule')).toBe('evenodd');
      // What the plugin left out is left off.
      expect(path.hasAttribute('stroke')).toBe(false);
      expect(path.hasAttribute('opacity')).toBe(false);
      expect(mark.classList.contains('qt-badge-secondary')).toBe(false);
      expect(document.querySelectorAll('[role="img"][aria-label="Widgetworks"]')).toHaveLength(1);
    });

    it("draws the plugin's circles and its text, with the text's defaults", async () => {
      await show((host) => host.icons.set(['ROUNDEL']), 'ROUNDEL', 'Roundel');
      const mark = markOf('ROUNDEL');
      const circle = mark.querySelector('circle')!;
      expect(circle.getAttribute('cx')).toBe('12');
      expect(circle.getAttribute('cy')).toBe('12');
      expect(circle.getAttribute('r')).toBe('11');
      expect(circle.getAttribute('stroke')).toBe('black');
      expect(circle.getAttribute('stroke-width')).toBe('2');
      expect(circle.getAttribute('opacity')).toBe('0.5');
      expect(circle.hasAttribute('fill')).toBe(false);
      const text = mark.querySelector('text')!;
      expect(text.textContent?.trim()).toBe('R');
      expect(text.getAttribute('x')).toBe('50%');
      expect(text.getAttribute('y')).toBe('50%');
      expect(text.getAttribute('text-anchor')).toBe('middle');
      expect(text.getAttribute('dominant-baseline')).toBe('middle');
      expect(text.getAttribute('fill')).toBe('white');
      expect(text.getAttribute('font-size')).toBe('10');
      expect(text.getAttribute('font-weight')).toBe('bold');
      expect(text.getAttribute('font-family')).toBe('system-ui, -apple-system, sans-serif');
    });

    it("draws a plugin's raw SVG markup inside a named span", async () => {
      await show(
        (host) => {
          host.icons.set(['INKWELL']);
          host.markClass.set('h-6 w-6');
        },
        'INKWELL',
        'Inkwell',
      );
      const mark = markOf('INKWELL');
      expect(mark.tagName.toLowerCase()).toBe('span');
      expect(mark.getAttribute('class')).toBe('qt-provider-icon h-6 w-6');
      expect(mark.getAttribute('role')).toBe('img');
      expect(mark.innerHTML).toBe(RAW_SVG);
      expect(mark.hasAttribute('title')).toBe(false);
    });

    it("draws the plugin's abbreviation on a neutral tile when the plugin has no icon", async () => {
      await show((host) => host.icons.set(['GADGETRY']), 'GADGETRY', 'Gadgetry Local');
      const mark = markOf('GADGETRY');
      expect(mark.tagName.toLowerCase()).toBe('span');
      expect(mark.getAttribute('class')?.trim()).toBe('qt-badge-secondary qt-provider-icon qt-provider-icon-tile');
      expect(mark.getAttribute('title')).toBe('Gadgetry Local');
      expect(mark.getAttribute('role')).toBe('img');
      expect(mark.textContent?.trim()).toBe('GDG');
      expect(mark.querySelector('path')).toBeNull();
      expect(mark.getAttribute('style')).toBeNull();
      const glyph = mark.querySelector('svg')!;
      expect(glyph.getAttribute('class')).toBe('qt-provider-icon-tile-glyph');
      expect(glyph.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(glyph.getAttribute('aria-hidden')).toBe('true');
      expect(glyph.getAttribute('focusable')).toBe('false');
      const text = glyph.querySelector('text')!;
      expect(text.getAttribute('dominant-baseline')).toBe('central');
      expect(text.getAttribute('fill')).toBe('currentColor');
      expect(text.getAttribute('font-size')).toBe('10');
    });

    it('sets a long abbreviation smaller', async () => {
      await show((host) => host.icons.set(['LONGHAND']), 'LONGHAND', 'Longhand');
      expect(markOf('LONGHAND').querySelector('text')!.getAttribute('font-size')).toBe('8');
      expect(markOf('LONGHAND').textContent?.trim()).toBe('LONG');
    });

    it('falls back to the abbreviation when the icon data holds nothing to draw', async () => {
      await show((host) => host.icons.set(['HOLLOW']), 'HOLLOW', 'Hollow Co');
      const mark = markOf('HOLLOW');
      expect(mark.classList.contains('qt-badge-secondary')).toBe(true);
      expect(mark.textContent?.trim()).toBe('HLW');
    });

    it('names an unknown provider by its raw name and abbreviates it', async () => {
      await show((host) => host.icons.set(['WIDGETWORKS', 'RETIRED_ENGINE']), 'WIDGETWORKS', 'Widgetworks');
      const mark = markOf('RETIRED_ENGINE');
      expect(mark.getAttribute('aria-label')).toBe('RETIRED_ENGINE');
      expect(mark.classList.contains('qt-badge-secondary')).toBe(true);
      expect(mark.textContent?.trim()).toBe('RET');
    });

    it('makes do with the name when the plugin gives no display name or abbreviation', async () => {
      await show((host) => host.icons.set(['WIDGETWORKS', 'NAMELESS']), 'WIDGETWORKS', 'Widgetworks');
      const mark = markOf('NAMELESS');
      expect(mark.getAttribute('aria-label')).toBe('NAMELESS');
      expect(mark.textContent?.trim()).toBe('NAM');
    });

    it('resolves a legacy name to its plugin, whatever its case', async () => {
      await show((host) => host.icons.set(['widget_works_classic']), 'widget_works_classic', 'Widgetworks');
      const mark = markOf('widget_works_classic');
      expect(mark.tagName.toLowerCase()).toBe('svg');
      expect(mark.querySelector('path')!.getAttribute('d')).toBe(ICON_PATH);
    });

    it('is hidden from assistive technology when decorative', async () => {
      const { fixture } = mountWithQueries();
      fixture.componentInstance.icons.set(['GADGETRY', 'WIDGETWORKS', 'INKWELL']);
      fixture.componentInstance.decorative.set(true);
      await until(fixture, () => markOf('GADGETRY')?.textContent?.trim() === 'GDG' && markOf('INKWELL')?.innerHTML === RAW_SVG);
      for (const provider of ['GADGETRY', 'WIDGETWORKS', 'INKWELL']) {
        const mark = markOf(provider);
        expect(mark.getAttribute('aria-hidden')).toBe('true');
        expect(mark.hasAttribute('role')).toBe(false);
        expect(mark.hasAttribute('aria-label')).toBe(false);
        expect(mark.hasAttribute('title')).toBe(false);
      }
    });

    it('reads the catalogue once for every mark on the page', async () => {
      await show((host) => host.icons.set(['WIDGETWORKS', 'GADGETRY', 'HOLLOW']), 'HOLLOW', 'Hollow Co');
      expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual(['GET /api/v1/providers']);
    });

    it('draws the raw name on a tile until the catalogue has loaded', async () => {
      const { fixture } = mountWithQueries();
      fixture.componentInstance.icons.set(['WIDGETWORKS']);
      fixture.detectChanges();
      const mark = markOf('WIDGETWORKS');
      expect(mark.tagName.toLowerCase()).toBe('span');
      expect(mark.getAttribute('aria-label')).toBe('WIDGETWORKS');
      expect(mark.textContent?.trim()).toBe('WID');
      await until(fixture, () => markOf('WIDGETWORKS').tagName.toLowerCase() === 'svg');
    });
  });

  describe('ProviderBadge', () => {
    it("is a neutral pill with the plugin's mark and display name", async () => {
      const { fixture } = mountWithQueries();
      fixture.componentInstance.badges.set(['WIDGETWORKS']);
      await until(fixture, () => !!document.body.textContent?.includes('Widgetworks'));
      const pill = document.querySelector<HTMLElement>('[data-provider-badge="WIDGETWORKS"]')!;
      expect(pill.tagName.toLowerCase()).toBe('span');
      expect(pill.className).toBe('qt-badge-secondary qt-provider-badge');
      expect(pill.textContent).toBe('Widgetworks');
      // The name is written in the pill, so the mark inside is decorative.
      const mark = pill.querySelector('[data-provider-icon="WIDGETWORKS"]')!;
      expect(mark.getAttribute('aria-hidden')).toBe('true');
      expect(mark.getAttribute('class')).toBe('qt-provider-icon qt-provider-badge-icon');
      expect(mark.querySelector('path')!.getAttribute('d')).toBe(ICON_PATH);
      expect(document.querySelector('[role="img"]')).toBeNull();
    });

    it('shows the raw name for a provider the catalogue does not know', async () => {
      const { fixture } = mountWithQueries();
      fixture.componentInstance.badges.set(['GADGETRY', 'RETIRED_ENGINE']);
      await until(fixture, () => !!document.body.textContent?.includes('Gadgetry Local'));
      const pill = document.querySelector<HTMLElement>('[data-provider-badge="RETIRED_ENGINE"]')!;
      // The hidden tile carries "RET"; the written name is the raw provider name.
      expect(pill.lastChild?.textContent).toBe('RETIRED_ENGINE');
      expect(pill.querySelector('[data-provider-icon="RETIRED_ENGINE"]')!.textContent?.trim()).toBe('RET');
      expect(pill.classList.contains('qt-badge-secondary')).toBe(true);
    });
  });
});
