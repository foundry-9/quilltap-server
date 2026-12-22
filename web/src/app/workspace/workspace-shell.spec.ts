import { BrowserPlatformLocation, PlatformLocation } from '@angular/common';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter, withRouterConfig } from '@angular/router';
import axe from 'axe-core';

import { clearBody, nextFrame, pressKey, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { fakeSession, layoutKey, REACT_SAVED_LAYOUT, type FakeSession } from '../testing/workspace';
import { ToastRegion } from '../ui/toast-region';
import { HelpChatDoor } from './doors';
import { StartupGate } from './startup-gate';
import { WorkspaceShell } from './workspace-shell';
import { WorkspaceService } from './workspace.service';

/** The shell as the app mounts it: beside the one toast region. */
@Component({
  selector: 'qt-test-shell-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WorkspaceShell, ToastRegion],
  template: `<qt-workspace-shell /><qt-toast-region />`,
})
class ShellHost {}

@Component({
  selector: 'qt-test-gate-screen',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p data-testid="gate-screen">Lighting the lamps</p>`,
})
class GateScreen {}

/** Rules axe cannot run in jsdom (see `primitives-gallery.spec.ts`); `web/scripts/axe-shell.mjs` runs them in a browser. */
const NOT_IN_JSDOM: Record<string, { enabled: false }> = { 'color-contrast': { enabled: false } };

/**
 * Violations that are real and left in place: each is React's own markup,
 * which the port keeps, and the same finding comes from the React app (the
 * browser run of `web/scripts/axe-shell.mjs` against each UI). A pass fails
 * on any violation that is not here, and on a row here it no longer finds.
 */
const KNOWN: readonly { rule: string; target: RegExp; passes?: readonly string[]; except?: readonly string[]; reason: string }[] = [
  {
    rule: 'label-content-name-mismatch',
    target: /^\.qt-queue-badge-(memory|embedding|summary|danger|story)$/,
    reason:
      'WCAG 2.5.3: an activity chip is named by `aria-label` with a sentence ("Memory: nothing running") while it shows ' +
      'an abbreviation and a count. React\'s DOM contract (`components/layout/queue-status-badges.tsx`).',
  },
  {
    rule: 'label-content-name-mismatch',
    target: /^\.qt-left-sidebar-profile$/,
    // The closed drawer is inert, so nothing in it is examined.
    except: ['narrow: the drawer closed'],
    reason:
      'WCAG 2.5.3: the profile button is named "User menu" and carries the label "Profile", which the sheets show only ' +
      'in the narrow drawer (jsdom applies no sheet, so it is found in every pass; a browser finds it with the drawer ' +
      'open). React\'s DOM contract (`components/layout/left-sidebar/profile-menu.tsx`).',
  },
  {
    rule: 'region',
    target: /^\.qt-left-sidebar-popout$/,
    passes: ["a group's menu open"],
    reason:
      'Best practice, not WCAG: the flyout is placed on the window so that the rail cannot clip it, which puts it ' +
      'outside the page\'s landmarks. Its rail button owns it through `aria-controls`. React places it the same way ' +
      '(`components/layout/left-sidebar/nav-flyout.tsx`, a portal to the body).',
  },
];

const JOBS = {
  byKind: { memory: { pending: 0, processing: 0 }, embedding: { pending: 0, processing: 0 }, summary: { pending: 0, processing: 0 }, danger: { pending: 0, processing: 0 }, image: { pending: 0, processing: 0 } },
};

describe('WorkspaceShell', () => {
  let fixture: ComponentFixture<ShellHost>;
  let session: FakeSession;
  let narrow: boolean;
  let narrowListeners: (() => void)[];

  async function render(options: { status?: Parameters<typeof fakeSession>[0]; providers?: unknown[]; saved?: string | null } = {}) {
    window.history.replaceState(null, '', '/workspace');
    localStorage.clear();
    if (options.saved) localStorage.setItem(layoutKey(), options.saved);
    narrowListeners = [];
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return narrow && query.includes('max-width');
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => narrowListeners.push(listener),
      removeEventListener: () => {},
    }));
    const { fetchImpl } = routedFetch({
      'GET /api/v1/system/unlock': { state: 'resolved' },
      'GET /api/v1/system/data-dir': { path: '/home/example/quilltap', backend: 'sqlite' },
      'GET /api/v1/system/jobs': JOBS,
      'GET /api/v1/system/autonomous-rooms': { rooms: [] },
      'GET /api/v1/characters': { characters: [] },
    });
    vi.stubGlobal('fetch', fetchImpl);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    session = fakeSession(options.status ?? 'authenticated');
    configureQueryTestBed(createTestQueryClient(), [
      session.provider,
      { provide: PlatformLocation, useClass: BrowserPlatformLocation },
      provideRouter([{ path: 'workspace', component: ShellHost }], withRouterConfig({ onSameUrlNavigation: 'reload' })),
      ...((options.providers ?? []) as never[]),
    ]);
    fixture = TestBed.createComponent(ShellHost);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    await drawn();
  }

  async function drawn() {
    await settle(fixture);
    await nextFrame();
    await settle(fixture);
  }

  async function audit(label: string): Promise<void> {
    const results = await axe.run(document.body, { rules: NOT_IN_JSDOM });
    const found = results.violations.flatMap((violation) =>
      violation.nodes.map((node) => ({ rule: violation.id, target: node.target.join(' '), html: node.html, help: violation.help })),
    );
    const known = KNOWN.filter((row) => (!row.passes || row.passes.includes(label)) && !row.except?.includes(label));
    const isKnown = (v: { rule: string; target: string }) => known.some((row) => row.rule === v.rule && row.target.test(v.target));
    console.info(
      `axe: ${label} — ${found.filter((v) => !isKnown(v)).length} violations (and ${found.filter(isKnown).length} known, see KNOWN), ${results.passes.length} passes`,
    );
    for (const v of found) console.info(`  ${isKnown(v) ? 'known' : 'NEW'} ${v.rule}: ${v.target} (${v.help}) ${v.html}`);
    expect(found.filter((v) => !isKnown(v)).map(({ rule, target }) => ({ rule, target }))).toEqual([]);
    const stale = known.filter((row) => !found.some((v) => row.rule === v.rule && row.target.test(v.target)));
    expect(stale.map(({ rule, target }) => ({ rule, target: String(target) }))).toEqual([]);
  }

  const one = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const rail = (id: string) => one(`.qt-left-sidebar [data-nav="${id}"]`)!;
  const tabs = () =>
    [...document.querySelectorAll<HTMLElement>('.qt-workspace-pane-chrome[data-pane="left"] [role="tab"]')].map(
      (tab) => tab.textContent?.trim() + (tab.getAttribute('aria-selected') === 'true' ? '*' : ''),
    );

  beforeEach(() => {
    narrow = false;
  });

  afterEach(() => {
    clearBody();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  describe('the layout', () => {
    it('draws the skip link, the rail, the toolbar, the workspace and the footer, in that order', async () => {
      await render();
      const layout = one('.qt-app-layout')!;
      const order = [...layout.querySelectorAll('.qt-skip-link, aside.qt-left-sidebar, qt-page-toolbar, qt-workspace-host, qt-footer')].map(
        (el) => el.tagName.toLowerCase(),
      );
      expect(order).toEqual(['a', 'aside', 'qt-page-toolbar', 'qt-workspace-host', 'qt-footer']);
      expect(document.querySelectorAll('main')).toHaveLength(1);
      expect(one('main')!.id).toBe('main-content');
    });

    it('shows the not-ported pane for Home, which lane L1 has yet to port', async () => {
      await render();
      expect(tabs()).toEqual(['Home*']);
      expect(one('qt-tab-view qt-not-ported-pane')).not.toBeNull();
    });

    it('opens a layout saved by React, and names the tab in front in the address and the title', async () => {
      await render({ saved: REACT_SAVED_LAYOUT });
      expect(tabs()).toEqual(['Home', 'Characters · Aurora', 'Settings · The Foundry', 'About*']);
      expect(window.location.pathname + window.location.search).toBe('/workspace?open=about');
      expect(document.title).toBe('About — Quilltap');
    });

    it('moves focus to the content from the skip link, without leaving the page', async () => {
      await render();
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      one('.qt-skip-link')!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(one('main'));
      expect(window.location.pathname).toBe('/workspace');
    });

    it('navigates from the rail\'s menu', async () => {
      await render();
      rail('library').click();
      await drawn();
      one('.qt-left-sidebar-popout [data-nav="scriptorium"]')!.click();
      await drawn();
      expect(tabs()).toEqual(['Home', 'The Scriptorium*']);
      expect(window.location.search).toBe('?open=scriptorium');
    });

    it('opens the tab an in-app link names, wherever the link is', async () => {
      await render();
      const link = document.createElement('a');
      link.href = '/about';
      link.textContent = 'About';
      one('main')!.appendChild(link);
      link.click();
      await drawn();
      expect(tabs()).toEqual(['Home', 'About*']);
    });

    it('tells the help chat which page is showing', async () => {
      const reportWorkspacePageUrl = vi.fn();
      await render({
        providers: [
          {
            provide: HelpChatDoor,
            useValue: { isEligible: signal(true), eligibilityLoading: signal(false), openHelpChat: vi.fn(), reportWorkspacePageUrl },
          },
        ],
      });
      TestBed.inject(WorkspaceService).openTab('about');
      await drawn();
      expect(reportWorkspacePageUrl).toHaveBeenLastCalledWith('/about');
    });
  });

  describe('the start-up gate\'s slot', () => {
    it('draws nothing of the workspace until the gate opens', async () => {
      await render({ status: 'loading' });
      expect(one('.qt-app-layout')).toBeNull();
      expect(one('[data-testid="startup-gate"] [role="status"]')?.textContent).toBe('The house is not yet open.');

      session.status.set('authenticated');
      await drawn();
      expect(one('[data-testid="startup-gate"]')).toBeNull();
      expect(one('.qt-app-layout')).not.toBeNull();
    });

    it('draws the screen of a gate that is provided in its place', async () => {
      const open = signal(false);
      await render({ providers: [{ provide: StartupGate, useValue: { open, screen: GateScreen } }] });
      expect(one('[data-testid="gate-screen"]')?.textContent).toBe('Lighting the lamps');
      expect(one('.qt-app-layout')).toBeNull();

      open.set(true);
      await drawn();
      expect(one('[data-testid="gate-screen"]')).toBeNull();
      expect(one('qt-workspace-host')).not.toBeNull();
    });
  });

  describe('axe', () => {
    it('passes at rest', async () => {
      await render({ saved: REACT_SAVED_LAYOUT });
      await audit('at rest');
    }, 60_000);

    it('passes with the gate shut', async () => {
      await render({ status: 'loading' });
      const results = await axe.run(document.body, { rules: NOT_IN_JSDOM });
      expect(results.violations.map((v) => v.id)).toEqual([]);
    }, 60_000);

    it('passes with a group\'s menu open, and with a panel open', async () => {
      await render();
      rail('conversations').click();
      await drawn();
      expect(one('.qt-left-sidebar-popout [role="menu"]')).not.toBeNull();
      await audit("a group's menu open");
      pressKey('Escape');
      await drawn();

      rail('quick-hide').click();
      await drawn();
      expect(one('.qt-left-sidebar-popout[role="dialog"]')).not.toBeNull();
      await audit('a panel open');
    }, 60_000);

    it('passes with the shortcut dialog open', async () => {
      await render();
      pressKey('?', document.body, { code: 'Slash', shiftKey: true });
      await drawn();
      expect(one('[role="dialog"]')?.textContent).toContain('Keyboard Shortcuts');
      await audit('the shortcut dialog open');
    }, 60_000);

    it('passes with the workspace split', async () => {
      await render({ saved: REACT_SAVED_LAYOUT });
      TestBed.inject(WorkspaceService).splitTo('tab-about', 'right');
      await drawn();
      expect(one('[role="separator"]')).not.toBeNull();
      await audit('the workspace split');
    }, 60_000);

    it('passes at a phone\'s width, with the drawer closed and open', async () => {
      narrow = true;
      await render({ saved: REACT_SAVED_LAYOUT });
      expect(one('#main-navigation-drawer')!.hasAttribute('inert')).toBe(true);
      await audit('narrow: the drawer closed');

      one('.qt-narrow-menu-button')!.click();
      await drawn();
      expect(one('#main-navigation-drawer')!.dataset['drawer']).toBe('open');
      await audit('narrow: the drawer open');
    }, 60_000);
  });
});
