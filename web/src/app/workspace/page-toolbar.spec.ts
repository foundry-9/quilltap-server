import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { WorkspaceTab } from '@/lib/workspace/types';

import { RealtimeService } from '../data/realtime.service';
import { clearBody } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RecordedRequest } from '../testing/query-harness';
import { DialogLayerService } from '../ui/dialog-layer';
import { NarrowDrawer } from './narrow-drawer';
import { PageToolbarBar } from './page-toolbar';
import { WorkspaceSession } from './session';
import { PageToolbar, TabPageToolbar, TabToolbarLeft, TabToolbarRight } from './tab-toolbar';
import { WorkspaceTabRef } from './workspace-tab';
import { WorkspaceService } from './workspace.service';

const JOBS = 'GET /api/v1/system/jobs';
const ROOMS = 'GET /api/v1/system/autonomous-rooms';

/** What `qt-tab-view` provides beneath it, for the tab `id`. */
function tabProviders(id: string) {
  const tab: WorkspaceTab = { id, kind: 'salon', title: id };
  return [
    { provide: WorkspaceTabRef, useValue: { id, tab: signal(tab), visible: signal(true) } },
    { provide: PageToolbar, useClass: TabPageToolbar },
  ];
}

/** A chat's view: a project link on the left, a summary and an action on the right. */
@Component({
  selector: 'qt-test-chat-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabToolbarLeft, TabToolbarRight],
  providers: tabProviders('tab-chat'),
  template: `
    <ng-template qtTabToolbarLeft><a href="/prospero/p-1">The Orchard Papers</a></ng-template>
    <ng-template qtTabToolbarRight><button type="button">Regenerate</button></ng-template>
  `,
})
class ChatView {}

/** Another tab's view, with content on the right only. */
@Component({
  selector: 'qt-test-files-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabToolbarRight],
  providers: tabProviders('tab-files'),
  template: `<ng-template qtTabToolbarRight><button type="button">Upload</button></ng-template>`,
})
class FilesView {}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageToolbarBar, ChatView, FilesView],
  template: `
    <qt-page-toolbar />
    <qt-test-chat-view />
    <qt-test-files-view />
  `,
})
class Host {}

/** Wide enough for the width toggle, not narrow. */
function installWideViewport(): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('min-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
}

describe('qt-page-toolbar', () => {
  let queryClient: QueryClient;
  let fixture: ComponentFixture<Host>;
  let requests: RecordedRequest[];
  let workspace: WorkspaceService;

  const bar = () => document.querySelector<HTMLElement>('.qt-page-toolbar') as HTMLElement;
  const group = (side: 'left' | 'center' | 'right') => bar().querySelector<HTMLElement>(`.qt-page-toolbar-${side}`) as HTMLElement;
  const slot = (side: 'left' | 'right') => group(side).querySelector<HTMLElement>('.qt-page-toolbar-slot');
  const render = () => {
    fixture.detectChanges();
    fixture.detectChanges();
  };
  const asked = (route: string) => requests.filter((request) => `${request.method} ${request.url}` === route);

  beforeEach(async () => {
    installWideViewport();
    const routed = routedFetch({
      [JOBS]: { activeByKind: {}, startedByKind: {}, failedByKind: {} },
      [ROOMS]: { rooms: [] },
    });
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient, [
      {
        provide: WorkspaceSession,
        useValue: { status: signal('authenticated'), instanceId: signal('test-instance'), user: signal({ id: 'u1', name: 'Test' }) },
      },
      {
        provide: RealtimeService,
        useValue: { connected: signal(true), refetchInterval: () => false },
      },
      NarrowDrawer,
    ]);
    workspace = TestBed.inject(WorkspaceService);
    // Home, then a chat and the files; Home stays in front.
    workspace.dispatch({ type: 'OPEN_TAB', id: 'tab-chat', kind: 'salon', payload: { chatId: 'c-1' }, focus: false });
    workspace.dispatch({ type: 'OPEN_TAB', id: 'tab-files', kind: 'files', focus: false });
    workspace.setActive('left', 'home');

    fixture = TestBed.createComponent(Host);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    render();
    await vi.waitFor(() => {
      expect(asked(JOBS).length).toBeGreaterThan(0);
      expect(asked(ROOMS).length).toBeGreaterThan(0);
    });
    await fixture.whenStable();
    render();
  });

  afterEach(() => {
    fixture.destroy();
    queryClient.clear();
    clearBody();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    for (const name of ['--qt-chat-message-row-max-width', '--qt-page-max-width']) {
      document.documentElement.style.removeProperty(name);
    }
    document.documentElement.removeAttribute('data-full-width');
  });

  it('has a left, a centre and a right group, in that order', () => {
    expect([...bar().children].map((child) => child.className)).toEqual([
      'qt-page-toolbar-left',
      'qt-page-toolbar-center',
      'qt-page-toolbar-right',
    ]);
  });

  it('starts the left group with the Menu button for the rail’s drawer', () => {
    const first = group('left').firstElementChild as HTMLElement;
    expect(first.tagName.toLowerCase()).toBe('qt-narrow-menu-button');
    expect(first.querySelector('button')?.textContent?.trim()).toBe('Menu');
  });

  it('holds the search bar in the centre', () => {
    expect(group('center').querySelector('input[aria-label="Search"]')).not.toBeNull();
  });

  it('holds the activity chips, then the tab’s content, then the width toggle on the right', () => {
    workspace.setActive('left', 'tab-chat');
    render();
    const order = [...group('right').children].map((child) =>
      child.classList.contains('qt-page-toolbar-slot') ? 'slot' : child.tagName.toLowerCase(),
    );
    expect(order).toEqual(['qt-autonomous-room-badges', 'qt-queue-status-badges', 'slot', 'qt-content-width-toggle']);
    expect(group('right').querySelector('button[aria-label="Switch to wide layout"]')).not.toBeNull();
  });

  it('reads the two activity routes once each', () => {
    expect(asked(JOBS)).toHaveLength(1);
    expect(asked(ROOMS)).toHaveLength(1);
  });

  it('draws no slot for a tab in front that placed nothing', () => {
    expect(slot('left')).toBeNull();
    expect(slot('right')).toBeNull();
  });

  it('draws the left and right content of the tab in front', () => {
    workspace.setActive('left', 'tab-chat');
    render();
    expect(slot('left')?.textContent?.trim()).toBe('The Orchard Papers');
    expect(slot('left')?.querySelector('a')?.getAttribute('href')).toBe('/prospero/p-1');
    expect(slot('right')?.textContent?.trim()).toBe('Regenerate');
    // The Menu button stays ahead of the tab's own content.
    expect(group('left').lastElementChild).toBe(slot('left'));
  });

  it('swaps the content when another tab comes to the front', () => {
    workspace.setActive('left', 'tab-chat');
    render();
    workspace.setActive('left', 'tab-files');
    render();
    expect(slot('left')).toBeNull();
    expect(slot('right')?.textContent?.trim()).toBe('Upload');

    workspace.setActive('left', 'home');
    render();
    expect(slot('right')).toBeNull();
  });

  it('shows the focused pane’s tab when the workspace is split', () => {
    workspace.splitTo('tab-files', 'right');
    workspace.setActive('left', 'tab-chat');
    workspace.setFocusedPane('left');
    render();
    expect(slot('right')?.textContent?.trim()).toBe('Regenerate');

    workspace.setFocusedPane('right');
    render();
    expect(slot('right')?.textContent?.trim()).toBe('Upload');
    expect(slot('left')).toBeNull();
  });

  describe('while a dialog covers the pane in front', () => {
    let dialogs: DialogLayerService;

    beforeEach(() => {
      dialogs = TestBed.inject(DialogLayerService);
      workspace.setActive('left', 'tab-chat');
      render();
    });

    it('leaves the tab’s content live until then', () => {
      for (const side of ['left', 'right'] as const) {
        expect(slot(side)?.hasAttribute('inert')).toBe(false);
        expect(slot(side)?.hasAttribute('data-disabled')).toBe(false);
      }
    });

    it('makes the tab’s content inert and marks it, on both sides', () => {
      dialogs.setPaneOpen('left', true);
      render();
      for (const side of ['left', 'right'] as const) {
        expect(slot(side)?.getAttribute('inert')).toBe('');
        expect(slot(side)?.getAttribute('data-disabled')).toBe('');
      }
      // Still drawn: dimmed, not removed.
      expect(slot('right')?.textContent?.trim()).toBe('Regenerate');
    });

    it('leaves the toolbar’s own controls alone', () => {
      dialogs.setPaneOpen('left', true);
      render();
      expect(bar().querySelectorAll('[inert]')).toHaveLength(2);
      expect(group('left').querySelector('qt-narrow-menu-button')?.closest('[inert]')).toBeNull();
      expect(group('center').querySelector('input')?.closest('[inert]')).toBeNull();
      expect(group('right').querySelector('qt-content-width-toggle')?.closest('[inert]')).toBeNull();
    });

    it('gives the content back when the dialog closes', () => {
      dialogs.setPaneOpen('left', true);
      render();
      dialogs.setPaneOpen('left', false);
      render();
      expect(slot('left')?.hasAttribute('inert')).toBe(false);
      expect(slot('right')?.hasAttribute('data-disabled')).toBe(false);
    });

    it('is not covered by a dialog over the other pane', () => {
      workspace.splitTo('tab-files', 'right');
      workspace.setFocusedPane('left');
      dialogs.setPaneOpen('right', true);
      render();
      expect(slot('right')?.textContent?.trim()).toBe('Regenerate');
      expect(slot('right')?.hasAttribute('inert')).toBe(false);

      workspace.setFocusedPane('right');
      render();
      expect(slot('right')?.textContent?.trim()).toBe('Upload');
      expect(slot('right')?.getAttribute('inert')).toBe('');
    });
  });
});
