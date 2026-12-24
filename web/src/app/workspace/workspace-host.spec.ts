import { ChangeDetectionStrategy, Component, inject, type OnDestroy } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints';
import { TAB_KINDS } from '@/lib/workspace/types';

import { clearBody, pressMouse, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../testing/query-harness';
import { fakeSession, layoutKey, REACT_SAVED_LAYOUT } from '../testing/workspace';
import { DialogLayerService } from '../ui/dialog-layer';
import { WORKSPACE_VIEW_MAP } from './tab-view';
import { WorkspaceHost } from './workspace-host';
import { WorkspaceTabRef } from './workspace-tab';
import { WorkspaceService } from './workspace.service';

const alive = new Set<string>();

/** A view that stands for any surface and records its life. */
@Component({
  selector: 'qt-test-surface',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p data-testid="surface">{{ id }}</p>`,
})
class Surface implements OnDestroy {
  protected readonly id = inject(WorkspaceTabRef).id;
  constructor() {
    alive.add(this.id);
  }
  ngOnDestroy() {
    alive.delete(this.id);
  }
}

describe('WorkspaceHost', () => {
  let fixture: ComponentFixture<WorkspaceHost>;
  let element: HTMLElement;
  let workspace: WorkspaceService;
  let narrowListeners: (() => void)[];
  let narrow: boolean;

  async function render(saved: string | null = null) {
    localStorage.clear();
    if (saved) localStorage.setItem(layoutKey(), saved);
    narrowListeners = [];
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query === NARROW_MEDIA_QUERY && narrow;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => narrowListeners.push(listener),
      removeEventListener: () => {},
    }));
    const load = () => Promise.resolve(Surface);
    configureQueryTestBed(createTestQueryClient(), [
      fakeSession().provider,
      { provide: WORKSPACE_VIEW_MAP, useValue: Object.fromEntries(TAB_KINDS.map((kind) => [kind, load])) },
    ]);
    fixture = TestBed.createComponent(WorkspaceHost);
    element = fixture.nativeElement as HTMLElement;
    document.body.appendChild(element);
    workspace = TestBed.inject(WorkspaceService);
    await flush();
  }

  async function flush() {
    await settle(fixture);
    await settle(fixture);
  }

  async function setNarrow(value: boolean) {
    narrow = value;
    for (const listener of narrowListeners) listener();
    await flush();
  }

  const strip = (pane: 'left' | 'right') =>
    [...element.querySelectorAll<HTMLElement>(`.qt-workspace-pane-chrome[data-pane="${pane}"] [role="tab"]`)].map(
      (tab) => tab.textContent?.trim() + (tab.getAttribute('aria-selected') === 'true' ? '*' : ''),
    );
  const view = (id: string) =>
    [...element.querySelectorAll<HTMLElement>('qt-tab-view')].find((v) => v.querySelector('[data-testid="surface"]')?.textContent === id);
  const chrome = (pane: 'left' | 'right') => element.querySelector<HTMLElement>(`.qt-workspace-pane-chrome[data-pane="${pane}"]`);

  beforeEach(() => {
    alive.clear();
    narrow = false;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
    localStorage.clear();
  });

  it('draws a layout React saved: its tabs in its order, the active one in front', async () => {
    await render(REACT_SAVED_LAYOUT);
    expect(strip('left')).toEqual(['Home', 'Characters · Aurora', 'Settings · The Foundry', 'About*']);
    expect(element.classList.contains('qt-workspace')).toBe(true);
    expect(element.style.gridTemplateColumns).toBe('1fr');
    expect(chrome('right')).toBeNull();
    // Only the tab in front has ever been drawn.
    expect([...alive]).toEqual(['tab-about']);
    expect(view('tab-about')!.style.display).toBe('');
  });

  it('keeps every visited view alive through tab switches, a split and a join', async () => {
    await render(REACT_SAVED_LAYOUT);
    workspace.setActive('left', 'tab-aurora');
    await flush();
    expect([...alive].sort()).toEqual(['tab-about', 'tab-aurora']);
    expect(view('tab-about')!.style.display).toBe('none');

    const aboutView = view('tab-about')!;
    const parent = aboutView.parentElement;
    workspace.splitTo('tab-about', 'right');
    await flush();
    expect(strip('right')).toEqual(['About*']);
    expect(element.style.gridTemplateColumns).toBe('minmax(0px, 0.5fr) 8px minmax(0px, 0.5fr)');
    expect(view('tab-about')).toBe(aboutView);
    expect(aboutView.parentElement).toBe(parent);
    expect(aboutView.style.gridColumn).toBe('3');
    expect(aboutView.style.display).toBe('');
    expect(element.querySelector('[role="separator"]')).not.toBeNull();

    workspace.unsplit();
    await flush();
    expect(view('tab-about')).toBe(aboutView);
    expect(aboutView.style.gridColumn).toBe('1');
    expect([...alive].sort()).toEqual(['tab-about', 'tab-aurora']);
  });

  it('destroys a view only when its tab closes', async () => {
    await render(REACT_SAVED_LAYOUT);
    workspace.closeTab('tab-about');
    await flush();
    expect(alive.has('tab-about')).toBe(false);
    expect(strip('left')).toEqual(['Home', 'Characters · Aurora', 'Settings · The Foundry*']);
  });

  it('keeps a Salon alive, not shown, while its terminal tab is in front', async () => {
    await render();
    const salon = workspace.openTab('salon', { chatId: 'chat-9' });
    await flush();
    workspace.setActive('left', 'home');
    const terminal = workspace.openTab('terminal', { chatId: 'chat-9', sessionId: 's-1' }, { parentTabId: salon });
    await flush();
    expect(alive.has(salon)).toBe(true);
    expect(alive.has(terminal)).toBe(true);
    expect(view(salon)!.style.display).toBe('none');
    expect(view(terminal)!.style.display).toBe('');
  });

  it('selects and closes from the strip, and focuses a pane a person presses in', async () => {
    await render(REACT_SAVED_LAYOUT);
    element.querySelectorAll<HTMLElement>('.qt-workspace-pane-chrome[data-pane="left"] [role="tab"]')[1]!.click();
    await flush();
    expect(strip('left')[1]).toBe('Characters · Aurora*');

    workspace.splitTo('tab-about', 'right');
    await flush();
    expect(workspace.state().focusedPane).toBe('right');
    pressMouse(view('tab-aurora')!);
    expect(workspace.state().focusedPane).toBe('left');
  });

  it('tells the dialog layer where each pane is, and gives each drawn pane a dialog host', async () => {
    await render(REACT_SAVED_LAYOUT);
    const setLayout = vi.spyOn(TestBed.inject(DialogLayerService), 'setLayout');
    expect(element.querySelectorAll('qt-pane-dialog-host')).toHaveLength(1);
    workspace.splitTo('tab-about', 'right');
    await flush();
    expect(element.querySelectorAll('qt-pane-dialog-host')).toHaveLength(2);
    expect(setLayout).toHaveBeenCalled();
    fixture.destroy();
    expect(setLayout).toHaveBeenLastCalledWith(null);
  });

  it('shows one pane of a split on a narrow viewport, with a switch to the other', async () => {
    await render(REACT_SAVED_LAYOUT);
    workspace.splitTo('tab-about', 'right');
    await flush();
    await setNarrow(true);

    expect(element.style.gridTemplateColumns).toBe('1fr');
    expect(chrome('left')!.style.display).toBe('none');
    expect(chrome('right')!.style.display).toBe('');
    const toOther = element.querySelector<HTMLButtonElement>('.qt-narrow-pane-switch')!;
    expect(toOther.textContent?.trim()).toBe('Other pane · 3 tabs');
    expect(toOther.getAttribute('aria-label')).toBe('Show the other pane (3 tabs)');
    expect(view('tab-about')!.style.gridColumn).toBe('1');

    toOther.click();
    await flush();
    expect(workspace.state().focusedPane).toBe('left');
    expect(chrome('left')!.style.display).toBe('');
    expect(chrome('right')!.style.display).toBe('none');
    expect(element.querySelector('.qt-narrow-pane-switch')!.textContent?.trim()).toBe('Other pane · 1 tab');
    // Hidden, never destroyed; and the saved split is untouched.
    expect(alive.has('tab-about')).toBe(true);
    expect(workspace.state().panes.right?.order).toEqual(['tab-about']);

    await setNarrow(false);
    expect(element.style.gridTemplateColumns).toBe('minmax(0px, 0.5fr) 8px minmax(0px, 0.5fr)');
    expect(element.querySelector('.qt-narrow-pane-switch')).toBeNull();
  });

  it('writes the browser\'s title from the tab in front', async () => {
    await render(REACT_SAVED_LAYOUT);
    expect(document.title).toBe('About — Quilltap');
    workspace.setActive('left', 'home');
    await flush();
    expect(document.title).not.toBe('About — Quilltap');
  });
});
