import { TestBed } from '@angular/core/testing';

import { hydrateWorkspaceState, readScopedLayout, serializeWorkspaceState } from '@/lib/workspace/workspace-persistence';
import { PERSIST_DEBOUNCE_MS } from '@/lib/workspace/workspace-store';

import { fakeSession, layoutKey, REACT_SAVED_LAYOUT, TEST_INSTANCE_ID, type FakeSession } from '../testing/workspace';
import { WorkspaceService } from './workspace.service';

describe('WorkspaceService', () => {
  let session: FakeSession;

  function make(status: Parameters<typeof fakeSession>[0] = 'authenticated'): WorkspaceService {
    session = fakeSession(status);
    TestBed.configureTestingModule({ providers: [session.provider] });
    const service = TestBed.inject(WorkspaceService);
    TestBed.tick();
    return service;
  }

  const kinds = (service: WorkspaceService, pane: 'left' | 'right' = 'left') =>
    (service.state().panes[pane]?.order ?? []).map((id) => service.state().tabs[id]?.kind);

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('starts with the home tab and reads nothing until the session names the instance', () => {
    localStorage.setItem(layoutKey(), REACT_SAVED_LAYOUT);
    const service = make('loading');
    expect(service.hydrated()).toBe(false);
    expect(kinds(service)).toEqual(['home']);

    session.status.set('authenticated');
    TestBed.tick();
    expect(service.hydrated()).toBe(true);
    expect(kinds(service)).toEqual(['home', 'aurora', 'settings', 'about']);
  });

  it('opens a layout saved by React as React left it', () => {
    localStorage.setItem(layoutKey(), REACT_SAVED_LAYOUT);
    const service = make();
    const state = service.state();
    expect(state.panes.left.order).toEqual(['home', 'tab-aurora', 'tab-settings', 'tab-about']);
    expect(state.panes.left.activeTabId).toBe('tab-about');
    expect(state.panes.right).toBeNull();
    expect(state.tabs['tab-settings']).toMatchObject({ kind: 'settings', title: 'Settings · The Foundry', icon: 'settings' });
  });

  it('saves a layout React opens: the same key, the shape its reader takes', () => {
    vi.useFakeTimers();
    const service = make();
    const aurora = service.openTab('aurora');
    service.openTab('settings', { persona: 'lantern' });
    service.splitTo(aurora, 'right');
    service.setSplitRatio(0.3);
    TestBed.tick();
    expect(localStorage.getItem(layoutKey())).toBeNull();
    vi.advanceTimersByTime(PERSIST_DEBOUNCE_MS);

    // Read it the way the workspace service does (`readScopedLayout`, then
    // `hydrateWorkspaceState`).
    const raw = readScopedLayout(localStorage, layoutKey(), TEST_INSTANCE_ID);
    expect(raw).toBe(serializeWorkspaceState(service.state()));
    const reopened = hydrateWorkspaceState(raw!, {}, 'fallback-home');
    expect(reopened.panes.left.order.map((id) => reopened.tabs[id]?.kind)).toEqual(['home', 'settings']);
    expect(reopened.panes.right?.order.map((id) => reopened.tabs[id]?.kind)).toEqual(['aurora']);
    expect(reopened.splitRatio).toBe(0.3);
    expect(reopened.focusedPane).toBe(service.state().focusedPane);
  });

  it('never loads another instance\'s layout (#663)', () => {
    localStorage.setItem(layoutKey('some-other-instance'), REACT_SAVED_LAYOUT);
    const service = make();
    expect(service.hydrated()).toBe(true);
    expect(kinds(service)).toEqual(['home']);
  });

  it('keeps the default when the saved layout is not readable', () => {
    localStorage.setItem(layoutKey(), '{not json');
    const service = make();
    expect(service.hydrated()).toBe(true);
    expect(kinds(service)).toEqual(['home']);
  });

  it('opens a tab once: a second request for the same thing focuses the first', () => {
    const service = make();
    const first = service.openTab('salon', { chatId: 'chat-1' });
    service.openTab('about');
    const again = service.openTab('salon', { chatId: 'chat-1' });
    expect(again).toBe(first);
    expect(kinds(service)).toEqual(['home', 'salon', 'about']);
    expect(service.state().panes.left.activeTabId).toBe(first);
    expect(service.openTab('salon', { chatId: 'chat-2' })).not.toBe(first);
  });

  it('closes a tab and its child tabs, and keeps a home tab when the last one goes', () => {
    const service = make();
    const salon = service.openTab('salon', { chatId: 'chat-1' });
    service.openTab('terminal', { chatId: 'chat-1', sessionId: 's-1' }, { parentTabId: salon });
    expect(kinds(service)).toEqual(['home', 'salon', 'terminal']);
    service.closeTab(salon);
    expect(kinds(service)).toEqual(['home']);
    service.closeTab('home');
    expect(kinds(service)).toEqual(['home']);
  });

  it('asks a tab\'s close guard, and its children\'s, before a person\'s close', async () => {
    const service = make();
    const salon = service.openTab('salon', { chatId: 'chat-1' });
    const doc = service.openTab('document', { chatId: 'chat-1', chatDocumentId: 'doc-1' }, { parentTabId: salon });
    let allow = false;
    const guard = vi.fn(async () => allow);
    const unregister = service.registerCloseGuard(doc, guard);

    expect(await service.requestCloseTab(salon)).toBe(false);
    expect(service.state().tabs[salon]).toBeDefined();
    allow = true;
    expect(await service.requestCloseTab(salon)).toBe(true);
    expect(service.state().tabs[salon]).toBeUndefined();
    expect(guard).toHaveBeenCalledTimes(2);
    unregister();
  });

  it('joins a close already being decided, so a guard runs once for a double click', async () => {
    const service = make();
    const about = service.openTab('about');
    let release!: (allowed: boolean) => void;
    const guard = vi.fn(() => new Promise<boolean>((resolve) => (release = resolve)));
    service.registerCloseGuard(about, guard);
    const first = service.requestCloseTab(about);
    const second = service.requestCloseTab(about);
    release(true);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(guard).toHaveBeenCalledTimes(1);
  });

  it('keeps the tab when a guard throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const service = make();
    const about = service.openTab('about');
    service.registerCloseGuard(about, () => {
      throw new Error('no');
    });
    expect(await service.requestCloseTab(about)).toBe(false);
    expect(service.state().tabs[about]).toBeDefined();
    warn.mockRestore();
  });

  it('moves, reorders, focuses and renames through the shared reducer', () => {
    const service = make();
    const about = service.openTab('about');
    const profile = service.openTab('profile');
    service.reorderTab(profile, 0);
    expect(kinds(service)).toEqual(['profile', 'home', 'about']);
    service.moveTab(about, 'right');
    expect(kinds(service, 'right')).toEqual(['about']);
    service.setFocusedPane('left');
    expect(service.state().focusedPane).toBe('left');
    service.setActive('left', 'home');
    expect(service.state().panes.left.activeTabId).toBe('home');
    service.setTabTitle(about, 'About the house');
    expect(service.tabs()[about]?.title).toBe('About the house');
    service.unsplit();
    expect(service.state().panes.right).toBeNull();
    expect(kinds(service)).toContain('about');
  });
});
