import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import type { PaneId, WorkspaceTab } from '@/lib/workspace/types';

import { clearBody, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../testing/query-harness';
import { fakeSession } from '../testing/workspace';
import { DialogPaneScopeSource, WORKSPACE_TAB_VISIBLE } from '../ui/dialog-layer';
import { TabView, WORKSPACE_VIEW_MAP } from './tab-view';
import { PageToolbar } from './tab-toolbar';
import type { WorkspaceViewMap } from './views';
import { WorkspaceTabRef } from './workspace-tab';

let created = 0;
let destroyed = 0;
let lastView: PortedView | null = null;

/** A lane's view: it reads its tab, and what the tab view provides around it. */
@Component({
  selector: 'qt-test-ported-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p data-testid="ported">Chat {{ chatId() }}</p>`,
})
class PortedView {
  readonly ref = inject(WorkspaceTabRef);
  readonly visible = inject(WORKSPACE_TAB_VISIBLE);
  readonly scope = inject(DialogPaneScopeSource);
  readonly toolbar = inject(PageToolbar);
  protected readonly chatId = () => (this.ref.tab().payload as { chatId: string }).chatId;
  constructor() {
    created += 1;
    lastView = this;
  }
  ngOnDestroy() {
    destroyed += 1;
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabView],
  template: `
    <qt-tab-view
      [tab]="tab()"
      [pane]="pane()"
      [column]="column()"
      [active]="active()"
      [visible]="visible()"
      (pressed)="pressed.push($event)"
    />
  `,
})
class Host {
  readonly tab = signal<WorkspaceTab>({ id: 'tab-1', kind: 'salon', payload: { chatId: 'chat-9' }, title: 'A chat', icon: 'chat' });
  readonly pane = signal<PaneId>('left');
  readonly column = signal(1);
  readonly active = signal(false);
  readonly visible = signal(false);
  readonly pressed: PaneId[] = [];
}

describe('TabView', () => {
  let queryClient: QueryClient;
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let element: HTMLElement;
  let loads: number;

  async function render(views: WorkspaceViewMap) {
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient, [fakeSession().provider, { provide: WORKSPACE_VIEW_MAP, useValue: views }]);
    fixture = TestBed.createComponent(Host);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    host = fixture.componentInstance;
    element = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('qt-tab-view')!;
    await settle(fixture);
  }

  const salonViews = (): WorkspaceViewMap => ({
    salon: () => {
      loads += 1;
      return Promise.resolve(PortedView);
    },
  });

  async function show(visible: boolean) {
    host.active.set(visible);
    host.visible.set(visible);
    await settle(fixture);
    await settle(fixture);
  }

  beforeEach(() => {
    created = 0;
    destroyed = 0;
    lastView = null;
    loads = 0;
    localStorage.clear();
  });

  afterEach(() => {
    clearBody();
    localStorage.clear();
  });

  it('draws nothing until the tab first comes to the front', async () => {
    await render(salonViews());
    expect(loads).toBe(0);
    expect(element.children).toHaveLength(0);
    expect(element.style.display).toBe('none');
    expect(element.getAttribute('aria-hidden')).toBe('true');
    expect(element.classList.contains('qt-tab-pane')).toBe(true);
  });

  it('loads the kind\'s view once and keeps it alive while hidden', async () => {
    await render(salonViews());
    await show(true);
    expect(element.querySelector('[data-testid="ported"]')?.textContent).toBe('Chat chat-9');
    expect(element.style.display).toBe('');
    expect(element.getAttribute('aria-hidden')).toBe('false');

    await show(false);
    expect(element.style.display).toBe('none');
    expect(element.querySelector('[data-testid="ported"]')).not.toBeNull();
    await show(true);
    expect([loads, created, destroyed]).toEqual([1, 1, 0]);
  });

  it('keeps the view through a move to the other pane: only its column changes', async () => {
    await render(salonViews());
    await show(true);
    host.pane.set('right');
    host.column.set(3);
    await settle(fixture);
    expect(element.style.gridColumn).toBe('3');
    expect(element.dataset['pane']).toBe('right');
    expect(element.dataset['qtWorkspacePane']).toBe('right');
    expect([created, destroyed]).toEqual([1, 0]);
    expect(lastView!.scope.scope()).toEqual({ pane: 'right', shown: true });
  });

  it('creates a Salon\'s view while its child tab is in front, without showing it', async () => {
    await render(salonViews());
    host.active.set(true);
    await settle(fixture);
    await settle(fixture);
    expect(created).toBe(1);
    expect(element.style.display).toBe('none');
    expect(lastView!.visible()).toBe(false);
  });

  it('gives the view its tab, whether it is on screen, and a toolbar of its own', async () => {
    await render(salonViews());
    await show(true);
    expect(lastView!.ref.id).toBe('tab-1');
    expect(lastView!.ref.tab().kind).toBe('salon');
    expect(lastView!.visible()).toBe(true);
    expect(lastView!.toolbar).toBeDefined();
    await show(false);
    expect(lastView!.visible()).toBe(false);
  });

  it('shows the not-ported pane for a kind no lane has given a view', async () => {
    await render({});
    await show(true);
    expect(element.querySelector('qt-not-ported-pane')).not.toBeNull();
    expect(element.querySelector('[data-testid="ported"]')).toBeNull();
  });

  it('says so when a view fails to load, and loads it on a second try', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    await render({ salon: () => (fail ? Promise.reject(new Error('chunk missing')) : Promise.resolve(PortedView)) });
    await show(true);
    expect(element.querySelector('.qt-alert-error')).not.toBeNull();
    fail = false;
    element.querySelector<HTMLButtonElement>('.qt-alert-error button')!.click();
    await settle(fixture);
    await settle(fixture);
    expect(element.querySelector('[data-testid="ported"]')).not.toBeNull();
    error.mockRestore();
  });

  it('refreshes the tab\'s lists when a person comes back to it, never on the first showing', async () => {
    await render(salonViews());
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    host.tab.set({ id: 'tab-2', kind: 'salon-list', title: 'Chats', icon: 'chat' });
    await show(true);
    expect(invalidate).not.toHaveBeenCalled();
    await show(false);
    await show(true);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.chats.lists });
  });

  it('reports a press anywhere in the cell, before the view sees it', async () => {
    await render(salonViews());
    await show(true);
    element.querySelector('[data-testid="ported"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(host.pressed).toEqual(['left']);
  });
});
