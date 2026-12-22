import { BrowserPlatformLocation, PlatformLocation } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withRouterConfig } from '@angular/router';

import { takePendingMessageReveal } from '@/lib/chat/message-navigation';

import { clearBody } from '../testing/dom';
import { fakeSession, layoutKey, REACT_SAVED_LAYOUT, type FakeSession } from '../testing/workspace';
import { NewChatDoor } from './doors';
import { WorkspaceAddress } from './workspace-address';
import { WorkspaceService } from './workspace.service';

@Component({ selector: 'qt-test-page', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class Page {}

const here = () => window.location.pathname + window.location.search;

describe('WorkspaceAddress', () => {
  let session: FakeSession;
  let workspace: WorkspaceService;
  let router: Router;
  let newChat: { open: ReturnType<typeof vi.fn> };

  /** Start the workspace on `address`, as a load of that address would. */
  async function start(address: string, status: Parameters<typeof fakeSession>[0] = 'authenticated') {
    window.history.replaceState(null, '', address);
    session = fakeSession(status);
    newChat = { open: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        session.provider,
        WorkspaceAddress,
        { provide: NewChatDoor, useValue: newChat },
        // The test bed's stand-in location never moves `window.location`, which is what the service reads.
        { provide: PlatformLocation, useClass: BrowserPlatformLocation },
        provideRouter(
          [
            { path: 'workspace', component: Page },
            { path: 'elsewhere', component: Page },
          ],
          withRouterConfig({ onSameUrlNavigation: 'reload' }),
        ),
      ],
    });
    workspace = TestBed.inject(WorkspaceService);
    router = TestBed.inject(Router);
    TestBed.inject(WorkspaceAddress);
    await router.navigateByUrl(address);
    await settle();
  }

  async function settle() {
    TestBed.tick();
    await Promise.resolve();
    TestBed.tick();
  }

  const frontKind = () => {
    const state = workspace.state();
    const pane = state.focusedPane === 'right' && state.panes.right ? state.panes.right : state.panes.left;
    return pane.activeTabId ? state.tabs[pane.activeTabId]?.kind : null;
  };

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    clearBody();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('opens the tab a loaded address names and leaves the address canonical', async () => {
    await start('/workspace?open=aurora');
    expect(frontKind()).toBe('aurora');
    expect(here()).toBe('/workspace?open=aurora');
  });

  it('waits for the saved layout, then applies the address on top of it', async () => {
    localStorage.setItem(layoutKey(), REACT_SAVED_LAYOUT);
    await start('/workspace?open=profile', 'loading');
    expect(frontKind()).toBe('home');
    expect(here()).toBe('/workspace?open=profile');

    session.status.set('authenticated');
    await settle();
    const kinds = workspace.state().panes.left.order.map((id) => workspace.state().tabs[id]?.kind);
    expect(kinds).toEqual(['home', 'aurora', 'settings', 'about', 'profile']);
    expect(frontKind()).toBe('profile');
  });

  it('writes the address of the tab in front, without a history entry', async () => {
    await start('/workspace');
    expect(here()).toBe('/workspace?open=home');
    const length = window.history.length;
    workspace.openTab('settings', { persona: 'lantern' });
    await settle();
    expect(here()).toBe('/workspace?open=settings&persona=lantern');
    workspace.openTab('salon', { chatId: 'chat-9' });
    await settle();
    expect(here()).toBe('/workspace?open=salon&chatId=chat-9');
    expect(window.history.length).toBe(length);
  });

  it('follows the focused pane', async () => {
    await start('/workspace');
    const about = workspace.openTab('about');
    workspace.splitTo(about, 'right');
    await settle();
    expect(here()).toBe('/workspace?open=about');
    workspace.setFocusedPane('left');
    await settle();
    expect(here()).toBe('/workspace?open=home');
  });

  it('applies a link the router takes, then drops its one-shot extras from the address', async () => {
    await start('/workspace');
    await router.navigateByUrl('/workspace?open=salon&chatId=chat-9&msg=message-5');
    await settle();
    expect(frontKind()).toBe('salon');
    expect(takePendingMessageReveal('chat-9')).toBe('message-5');
    expect(here()).toBe('/workspace?open=salon&chatId=chat-9');
  });

  it('applies the same link again after the address has moved on (#467)', async () => {
    await start('/workspace');
    await router.navigateByUrl('/workspace?open=about');
    await settle();
    expect(frontKind()).toBe('about');
    workspace.setActive('left', 'home');
    await settle();
    expect(here()).toBe('/workspace?open=home');
    await router.navigateByUrl('/workspace?open=about');
    await settle();
    expect(frontKind()).toBe('about');
  });

  it('opens the New Chat dialog for open=new-chat and for a character link asking for it', async () => {
    await start('/workspace?open=new-chat&characterId=char-1&autonomous=1');
    expect(newChat.open).toHaveBeenCalledWith({ projectId: undefined, characterId: 'char-1', autonomous: true });
    expect(here()).toBe('/workspace?open=home');

    await router.navigateByUrl('/workspace?open=character&characterId=char-2&action=chat');
    await settle();
    expect(frontKind()).toBe('character');
    expect(newChat.open).toHaveBeenLastCalledWith({ characterId: 'char-2' });
    expect(here()).toBe('/workspace?open=character&characterId=char-2');
  });

  it('opens a terminal under its conversation', async () => {
    await start('/workspace?open=terminal&chatId=chat-9&sessionId=term-2');
    const tabs = Object.values(workspace.state().tabs);
    const salon = tabs.find((tab) => tab.kind === 'salon');
    const terminal = tabs.find((tab) => tab.kind === 'terminal');
    expect(salon).toBeDefined();
    expect(terminal?.parentTabId).toBe(salon?.id);
  });

  it('leaves Back and Forward alone: a traversal changes no tab, only the address', async () => {
    await start('/workspace');
    workspace.openTab('about');
    await settle();
    expect(here()).toBe('/workspace?open=about');

    // Back lands on an older address that names another tab.
    window.history.replaceState(window.history.state, '', '/workspace?open=aurora');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await router.navigateByUrl('/workspace?open=aurora');
    await settle();
    expect(frontKind()).toBe('about');
    expect(Object.values(workspace.state().tabs).some((tab) => tab.kind === 'aurora')).toBe(false);
    expect(here()).toBe('/workspace?open=about');
  });

  it('does nothing away from the workspace', async () => {
    await start('/workspace');
    await router.navigateByUrl('/elsewhere');
    workspace.openTab('about');
    await settle();
    expect(here()).toBe('/elsewhere');
  });
});
