import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints';

import { clearBody, mount, nextFrame, pressKey, settle } from '../testing/dom';
import { WORKSPACE_TAB_VISIBLE } from './dialog-layer';
import { SlideOverActions, SlideOverPanel } from './slide-over-panel';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SlideOverActions, SlideOverPanel],
  template: `
    <button type="button" data-testid="opener" (click)="open.set(true)">Open</button>
    @if (mounted()) {
      <qt-slide-over-panel
        [open]="open()"
        title="Inspector"
        [width]="width()"
        [ariaLabel]="ariaLabel()"
        panelClass="qt-llm-inspector"
        (closed)="closes.set(closes() + 1)"
      >
        <ng-container qtSlideOverActions><button type="button">Refresh</button></ng-container>
        <button type="button">Inside</button>
      </qt-slide-over-panel>
    }
  `,
})
class Host {
  readonly mounted = signal(true);
  readonly open = signal(true);
  readonly width = signal('720px');
  readonly ariaLabel = signal<string | undefined>(undefined);
  readonly closes = signal(0);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SlideOverPanel],
  template: `<qt-slide-over-panel [open]="true" title="Inspector"><p>Inside</p></qt-slide-over-panel>`,
})
class DefaultWidth {}

function installViewport(narrow: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === NARROW_MEDIA_QUERY ? narrow : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
}

const panel = () => document.querySelector<HTMLElement>('.qt-slide-over-panel') as HTMLElement;
const scrim = () => document.querySelector<HTMLElement>('.qt-slide-over-overlay') as HTMLElement;

describe('qt-slide-over-panel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
  });

  // Below 640 pixels it takes the full width, whatever width the caller asks
  // for (the LLM Inspector asks for a fixed one); wider, the caller's stands.
  describe('width', () => {
    it.each([
      ['a narrow viewport', true, '100%'],
      ['a wide viewport', false, '720px'],
    ])('on %s it is %s wide', async (_label, narrow, width) => {
      installViewport(narrow);
      const { fixture } = mount(Host);
      await settle(fixture);
      expect(panel().getAttribute('role')).toBe('dialog');
      expect(panel().getAttribute('aria-label')).toBe('Inspector');
      expect(panel().style.width).toBe(width);
    });

    it('reads the container by default', async () => {
      installViewport(false);
      const { fixture } = mount(DefaultWidth);
      await settle(fixture);
      // jsdom drops a width it cannot parse (cqw), so the binding is read from the attribute.
      expect(panel().getAttribute('style') ?? '').toContain('min(480px, 85cqw)');
    });
  });

  // Closed, it stays drawn (parked off-screen so it can slide in) and must be
  // inert: otherwise its controls sit in the Tab order beyond the viewport
  // edge and the focus trap holds keyboard users there.
  describe('inert when closed', () => {
    it('marks the closed panel inert', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.open.set(false);
      await settle(fixture);
      expect(panel().hasAttribute('inert')).toBe(true);
      // Parked, it is no modal: a floating dialog asks for one before it takes an Escape.
      expect(panel().hasAttribute('aria-modal')).toBe(false);
      expect(panel().getAttribute('data-open')).toBe('false');
      expect(scrim().getAttribute('data-open')).toBe('false');
    });

    it('leaves the open panel interactive', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      expect(panel().hasAttribute('inert')).toBe(false);
      expect(panel().getAttribute('data-open')).toBe('true');
      expect(scrim().getAttribute('data-open')).toBe('true');
      expect([...panel().querySelectorAll('button')].some((button) => button.textContent === 'Inside')).toBe(true);
    });
  });

  describe('in a hidden workspace tab (#278)', () => {
    it('stands down and ignores Escape', async () => {
      const { fixture } = mount(Host, [{ provide: WORKSPACE_TAB_VISIBLE, useValue: signal(false) }]);
      await settle(fixture);
      expect(panel().getAttribute('data-open')).toBe('false');
      expect(panel().hasAttribute('inert')).toBe(true);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(fixture.componentInstance.closes()).toBe(0);
    });
  });

  describe('the shell', () => {
    it('places the scrim, then the panel, on the window, and draws the header', async () => {
      const { fixture, element } = mount(Host);
      await settle(fixture);
      expect(scrim().parentElement?.tagName).toBe('BODY');
      expect(panel().parentElement?.tagName).toBe('BODY');
      expect(scrim().nextElementSibling).toBe(panel());
      expect(element.contains(panel())).toBe(false);
      expect(scrim().getAttribute('aria-hidden')).toBe('true');

      expect(panel().classList.contains('qt-llm-inspector')).toBe(true);
      expect(panel().getAttribute('aria-modal')).toBe('true');
      expect(panel().getAttribute('tabindex')).toBe('-1');
      expect(document.querySelector('qt-slide-over-panel')?.hasAttribute('title')).toBe(false);

      const header = panel().querySelector('.qt-slide-over-header') as HTMLElement;
      expect(header).toBe(panel().firstElementChild);
      const heading = header.querySelector('h2') as HTMLElement;
      expect(heading.textContent).toBe('Inspector');
      expect([...heading.classList].sort()).toEqual(['font-semibold', 'qt-text', 'text-base', 'truncate']);
      const controls = [...(header.lastElementChild as HTMLElement).querySelectorAll('button')];
      expect(controls.map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Refresh', 'Close panel']);
      expect(controls[1]?.querySelector('[data-icon="close"]')).not.toBeNull();
    });

    it('is named by ariaLabel when one is given', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.ariaLabel.set('LLM Inspector');
      await settle(fixture);
      expect(panel().getAttribute('aria-label')).toBe('LLM Inspector');
    });

    it('closes on Escape, the scrim and the close button, and not on a click inside', async () => {
      const { fixture } = mount(Host);
      const host = fixture.componentInstance;
      await settle(fixture);

      const escape = pressKey('Escape', document.body);
      expect(host.closes()).toBe(1);
      expect(escape.defaultPrevented).toBe(false);

      scrim().click();
      expect(host.closes()).toBe(2);

      (panel().querySelector('button[aria-label="Close panel"]') as HTMLButtonElement).click();
      expect(host.closes()).toBe(3);

      panel().click();
      pressKey('Enter', document.body);
      expect(host.closes()).toBe(3);
    });

    it('ignores Escape while closed', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.open.set(false);
      await settle(fixture);
      pressKey('Escape', document.body);
      expect(fixture.componentInstance.closes()).toBe(0);
    });

    it('takes focus on open, traps Tab, and hands focus back on close', async () => {
      const { fixture, element } = mount(Host);
      const host = fixture.componentInstance;
      host.open.set(false);
      await settle(fixture);
      const opener = element.querySelector('[data-testid="opener"]') as HTMLButtonElement;
      opener.focus();

      opener.click();
      await settle(fixture);
      await nextFrame();
      expect(document.activeElement).toBe(panel());

      const buttons = [...panel().querySelectorAll('button')];
      buttons[buttons.length - 1]?.focus();
      const tab = pressKey('Tab');
      expect(tab.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons[0]);

      host.open.set(false);
      await settle(fixture);
      expect(document.activeElement).toBe(opener);
    });

    it('takes the scrim and the panel with it when it is destroyed', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      fixture.componentInstance.mounted.set(false);
      await settle(fixture);
      expect(document.querySelector('.qt-slide-over-panel')).toBeNull();
      expect(document.querySelector('.qt-slide-over-overlay')).toBeNull();
    });
  });
});
