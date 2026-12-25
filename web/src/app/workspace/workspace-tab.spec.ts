import { ChangeDetectionStrategy, Component, computed, inject, signal, type Provider, type Signal, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import type { ProsperoTabPayload, WorkspaceTab } from '@/lib/workspace/types';
import { portalKey as libPortalKey } from '@/lib/workspace/workspace-store';

import { clearBody } from '../testing/dom';
import { WORKSPACE_TAB_VISIBLE } from '../ui/dialog-layer';
import { WorkspaceSession } from './session';
import {
  WorkspacePortals,
  WorkspaceTabRef,
  inTabDrilldown,
  injectCloseSelfTab,
  injectWorkspaceTabId,
  injectWorkspaceTabVisible,
  onTabActivated,
  portalKey,
  tabCloseGuard,
  tabTitle,
  type InTabDrilldown,
} from './workspace-tab';
import { WorkspaceService } from './workspace.service';

const SESSION = {
  provide: WorkspaceSession,
  useValue: { status: signal('authenticated'), instanceId: signal('test-instance'), user: signal({ id: 'u1', name: 'Test' }) },
};

const TAB_ID = 'tab-chat';

// What the views below read; reset after each test.
const visible = signal(true);
const title = signal<string | null | undefined>(null);
/** Something else the title function reads, as a Salon's reads its whole chat. */
const otherwise = signal(0);
const payloadId = signal<string | undefined>(undefined);
const guardAnswer = signal(true);
const activations = { count: 0 };
const guardCalls = { count: 0 };

/** What `qt-tab-view` provides for the view beneath it. */
const IN_TAB: Provider[] = [
  {
    provide: WorkspaceTabRef,
    useFactory: (): WorkspaceTabRef => {
      const tab: WorkspaceTab = { id: TAB_ID, kind: 'salon', title: 'Chat', payload: { chatId: 'c-1' } };
      return { id: TAB_ID, tab: signal(tab), visible };
    },
  },
  { provide: WORKSPACE_TAB_VISIBLE, useValue: visible },
];

/** A view that asks everything a view may ask of its tab. */
@Component({ selector: 'qt-test-view', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class View {
  readonly tabId = injectWorkspaceTabId();
  readonly tabVisible: Signal<boolean> = injectWorkspaceTabVisible();
  readonly closeSelf = injectCloseSelfTab();
  readonly drilldown: InTabDrilldown = inTabDrilldown(() => payloadId());

  constructor() {
    tabTitle(() => {
      otherwise();
      return title();
    });
    onTabActivated(() => {
      activations.count += 1;
    });
    tabCloseGuard(async () => {
      guardCalls.count += 1;
      return guardAnswer();
    });
  }
}

/** A list view that drills into the entry its own tab's payload names, as Projects does. */
@Component({ selector: 'qt-test-list-view', changeDetection: ChangeDetectionStrategy.OnPush, template: '{{ drilldown.selectedId() }}' })
class ListView {
  private readonly tab = inject(WorkspaceTabRef);
  readonly drilldown = inTabDrilldown(() => (this.tab.tab().payload as ProsperoTabPayload | undefined)?.projectId);
}

/** A view whose close guard throws. */
@Component({ selector: 'qt-test-faulty-view', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class FaultyView {
  constructor() {
    tabCloseGuard(async () => {
      throw new Error('The draft could not be read');
    });
  }
}

describe('what a view asks of its workspace tab', () => {
  let workspace: WorkspaceService;
  let fixture: ComponentFixture<unknown>;

  /** Open the tab, then draw `component` inside it (or outside any tab). */
  function start<T>(component: Type<T>, inTab = true): T {
    TestBed.configureTestingModule({ providers: [SESSION, ...(inTab ? IN_TAB : [])] });
    workspace = TestBed.inject(WorkspaceService);
    workspace.dispatch({ type: 'OPEN_TAB', id: TAB_ID, kind: 'salon', payload: { chatId: 'c-1' }, title: 'Chat' });
    const created = TestBed.createComponent(component);
    fixture = created;
    document.body.appendChild(created.nativeElement as HTMLElement);
    created.detectChanges();
    return created.componentInstance;
  }

  const render = () => fixture.detectChanges();
  const tabNow = () => workspace.tabs()[TAB_ID];

  afterEach(() => {
    vi.restoreAllMocks();
    clearBody();
    window.localStorage.clear();
    visible.set(true);
    title.set(null);
    payloadId.set(undefined);
    guardAnswer.set(true);
    activations.count = 0;
    guardCalls.count = 0;
  });

  describe('which tab am I', () => {
    it('knows its tab’s id inside a tab, and has none outside the workspace', () => {
      expect(start(View).tabId).toBe(TAB_ID);
      clearBody();
      expect(start(View, false).tabId).toBeNull();
    });

    it('reads whether its tab is on screen', () => {
      const view = start(View);
      expect(view.tabVisible()).toBe(true);
      visible.set(false);
      expect(view.tabVisible()).toBe(false);
    });

    it('counts as on screen outside the workspace', () => {
      expect(start(View, false).tabVisible()).toBe(true);
    });
  });

  describe('tabTitle', () => {
    it('names the tab for what the view shows', () => {
      title.set('The Glasshouse Affair');
      start(View);
      expect(tabNow()?.title).toBe('The Glasshouse Affair');
    });

    it('follows every rename the view learns', () => {
      title.set('The Glasshouse Affair');
      start(View);
      title.set('The Glasshouse Affair, Revised');
      render();
      expect(tabNow()?.title).toBe('The Glasshouse Affair, Revised');
    });

    it('leaves the tab’s title alone while the view has none', () => {
      start(View);
      expect(tabNow()?.title).toBe('Chat');

      title.set('The Glasshouse Affair');
      render();
      title.set('');
      render();
      title.set(undefined);
      render();
      expect(tabNow()?.title).toBe('The Glasshouse Affair');
    });

    it('does not put its title back over a newer one when only something else changes (#995)', () => {
      title.set('The Glasshouse Affair');
      start(View);
      workspace.setTabTitle(TAB_ID, 'The Orangery Affair');
      otherwise.update((n) => n + 1);
      render();
      expect(tabNow()?.title).toBe('The Orangery Affair');
    });

    it('does nothing outside the workspace', () => {
      title.set('The Glasshouse Affair');
      start(View, false);
      expect(tabNow()?.title).toBe('Chat');
    });
  });

  describe('onTabActivated', () => {
    it('does not fire when the view is first drawn', () => {
      start(View);
      expect(activations.count).toBe(0);
    });

    it('fires when a view drawn while hidden (a Salon behind its child tab) is then shown', () => {
      visible.set(false);
      start(View);
      expect(activations.count).toBe(0);

      visible.set(true);
      render();
      expect(activations.count).toBe(1);
    });

    it('fires each time the tab comes back to the front', () => {
      start(View);
      visible.set(false);
      render();
      expect(activations.count).toBe(0);

      visible.set(true);
      render();
      expect(activations.count).toBe(1);

      visible.set(false);
      render();
      visible.set(true);
      render();
      expect(activations.count).toBe(2);
    });

    it('never fires outside the workspace', () => {
      start(View, false);
      visible.set(false);
      render();
      visible.set(true);
      render();
      expect(activations.count).toBe(0);
    });
  });

  describe('injectCloseSelfTab', () => {
    it('closes the view’s own tab and answers true', () => {
      const view = start(View);
      expect(view.closeSelf()).toBe(true);
      expect(tabNow()).toBeUndefined();
    });

    it('does not ask the close guard: the view has already settled', () => {
      guardAnswer.set(false);
      const view = start(View);
      expect(view.closeSelf()).toBe(true);
      expect(tabNow()).toBeUndefined();
      expect(guardCalls.count).toBe(0);
    });

    it('does nothing and answers false outside the workspace', () => {
      const view = start(View, false);
      expect(view.closeSelf()).toBe(false);
      expect(tabNow()).toBeDefined();
    });
  });

  describe('tabCloseGuard', () => {
    it('lets a person’s close through when the guard agrees', async () => {
      start(View);
      expect(await workspace.requestCloseTab(TAB_ID)).toBe(true);
      expect(guardCalls.count).toBe(1);
      expect(tabNow()).toBeUndefined();
    });

    it('keeps the tab open when the guard refuses', async () => {
      guardAnswer.set(false);
      start(View);
      expect(await workspace.requestCloseTab(TAB_ID)).toBe(false);
      expect(tabNow()).toBeDefined();
    });

    it('asks again at each close, so a view that has since saved may go', async () => {
      guardAnswer.set(false);
      start(View);
      await workspace.requestCloseTab(TAB_ID);
      guardAnswer.set(true);
      expect(await workspace.requestCloseTab(TAB_ID)).toBe(true);
      expect(guardCalls.count).toBe(2);
    });

    it('keeps the tab open when the guard throws', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      start(FaultyView);
      expect(await workspace.requestCloseTab(TAB_ID)).toBe(false);
      expect(tabNow()).toBeDefined();
    });

    it('is registered only for the life of the view', async () => {
      guardAnswer.set(false);
      start(View);
      fixture.destroy();
      expect(await workspace.requestCloseTab(TAB_ID)).toBe(true);
      expect(guardCalls.count).toBe(0);
    });

    it('guards nothing outside the workspace', async () => {
      guardAnswer.set(false);
      start(View, false);
      expect(await workspace.requestCloseTab(TAB_ID)).toBe(true);
      expect(guardCalls.count).toBe(0);
    });
  });

  describe('inTabDrilldown', () => {
    it('says whether the view is drawn in a tab', () => {
      expect(start(View).drilldown.inTab).toBe(true);
      clearBody();
      expect(start(View, false).drilldown.inTab).toBe(false);
    });

    it('shows the list when the payload asks for no entry', () => {
      expect(start(View).drilldown.selectedId()).toBeNull();
    });

    it('starts in the entry the payload asks for', () => {
      payloadId.set('project-7');
      expect(start(View).drilldown.selectedId()).toBe('project-7');
    });

    it('lets the view drill in and back out by itself', () => {
      const { drilldown } = start(View);
      drilldown.selectedId.set('project-7');
      expect(drilldown.selectedId()).toBe('project-7');
      drilldown.selectedId.set(null);
      expect(drilldown.selectedId()).toBeNull();
    });

    it('follows a deep link that re-opens the tab on another entry', () => {
      payloadId.set('project-7');
      const { drilldown } = start(View);
      drilldown.selectedId.set(null);

      payloadId.set('project-9');
      expect(drilldown.selectedId()).toBe('project-9');
    });

    it('stays where it is when the tab is re-opened with no entry named', () => {
      payloadId.set('project-7');
      const { drilldown } = start(View);
      // Read first, as the view's template has by now.
      expect(drilldown.selectedId()).toBe('project-7');
      payloadId.set(undefined);
      expect(drilldown.selectedId()).toBe('project-7');
    });

    describe('when the same link is followed twice (#891)', () => {
      const LIST_TAB = 'tab-projects';
      const follow = (projectId: string) =>
        workspace.dispatch({ type: 'OPEN_TAB', id: LIST_TAB, kind: 'prospero', payload: { projectId } });

      /** Follow a link to `project-7`, with the view reading the live tab. */
      function startAtProject(): InTabDrilldown {
        TestBed.configureTestingModule({
          providers: [
            SESSION,
            {
              provide: WorkspaceTabRef,
              useFactory: (): WorkspaceTabRef => {
                const service = inject(WorkspaceService);
                return { id: LIST_TAB, tab: computed(() => service.tabs()[LIST_TAB]!), visible };
              },
            },
          ],
        });
        workspace = TestBed.inject(WorkspaceService);
        follow('project-7');
        const created = TestBed.createComponent(ListView);
        fixture = created;
        render();
        expect(created.componentInstance.drilldown.selectedId()).toBe('project-7');
        return created.componentInstance.drilldown;
      }

      it('shows the entry again after a step back to the list', () => {
        const drilldown = startAtProject();
        drilldown.selectedId.set(null);
        render();
        expect(drilldown.selectedId()).toBeNull();

        follow('project-7');
        render();
        expect(drilldown.selectedId()).toBe('project-7');
      });

      it('shows the entry again after another was picked from the list', () => {
        const drilldown = startAtProject();
        drilldown.selectedId.set('project-9');
        render();
        expect(drilldown.selectedId()).toBe('project-9');

        follow('project-7');
        render();
        expect(drilldown.selectedId()).toBe('project-7');
      });
    });
  });
});

describe('WorkspacePortals', () => {
  let portals: WorkspacePortals;

  beforeEach(() => {
    portals = TestBed.inject(WorkspacePortals);
  });

  afterEach(() => {
    clearBody();
  });

  it('keys a pane by its kind, chat and document, as lib does', () => {
    expect(portalKey).toBe(libPortalKey);
    expect(portalKey('terminal', 'c-1')).not.toBe(portalKey('document', 'c-1', 'd-1'));
    expect(portalKey('document', 'c-1', 'd-1')).not.toBe(portalKey('document', 'c-1', 'd-2'));
  });

  it('starts with no nodes', () => {
    expect(portals.nodes()).toEqual({});
  });

  it('keeps the element a host tab registers, by key', () => {
    const terminal = document.createElement('div');
    const page = document.createElement('div');
    portals.setNode(portalKey('terminal', 'c-1'), terminal);
    portals.setNode(portalKey('document', 'c-1', 'd-1'), page);
    expect(portals.nodes()[portalKey('terminal', 'c-1')]).toBe(terminal);
    expect(portals.nodes()[portalKey('document', 'c-1', 'd-1')]).toBe(page);
  });

  it('replaces a node, and forgets one set to null', () => {
    const key = portalKey('terminal', 'c-1');
    const first = document.createElement('div');
    const second = document.createElement('div');
    portals.setNode(key, first);
    portals.setNode(key, second);
    expect(portals.nodes()[key]).toBe(second);

    portals.setNode(key, null);
    expect(key in portals.nodes()).toBe(false);
  });

  it('keeps the same value when nothing changes, so readers are not woken', () => {
    const key = portalKey('terminal', 'c-1');
    const node = document.createElement('div');
    portals.setNode(key, node);
    const before = portals.nodes();
    portals.setNode(key, node);
    expect(portals.nodes()).toBe(before);

    portals.setNode('never-set', null);
    expect(portals.nodes()).toBe(before);
  });
});
