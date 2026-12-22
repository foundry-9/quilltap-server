import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { clearBody } from '../testing/dom';
import { fakeSession } from '../testing/workspace';
import { NewChatDoor } from './doors';
import { interceptWorkspaceLinks, WORKSPACE_IN_PLACE_ATTR } from './workspace-link-interceptor';
import { injectWorkspaceNavigate } from './workspace-navigate';
import { WorkspaceService } from './workspace.service';
import { ToastService } from '../ui/toast.service';

@Component({
  selector: 'qt-test-links',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a href="/aurora" data-testid="tab"><span data-testid="inside">Characters</span></a>
    <a href="/salon/chat-9" data-testid="chat">A chat</a>
    <a href="/salon/new?characterId=char-1&autonomous=1" data-testid="new-chat">New chat</a>
    <a href="/foundry/lantern" data-testid="routed">The Lantern</a>
    <a href="/workspace?open=about" data-testid="workspace">About</a>
    <a href="/api/v1/files/file-1" data-testid="api">A file</a>
    <a href="https://example.com/" data-testid="external">Elsewhere</a>
    <a href="/aurora" target="_blank" data-testid="blank">New window</a>
    <a href="/aurora" download data-testid="download">Download</a>
    <a href="/aurora/char-1" data-workspace-in-place="" data-testid="in-place">In place</a>
  `,
})
class Links {
  readonly workspace = inject(WorkspaceService);
  readonly navigate = injectWorkspaceNavigate();
  constructor() {
    interceptWorkspaceLinks();
  }
}

describe('interceptWorkspaceLinks and injectWorkspaceNavigate', () => {
  let host: Links;
  let element: HTMLElement;
  let newChat: { open: ReturnType<typeof vi.fn> } | null;
  let routed: string[];

  function render(options: { withNewChat?: boolean; path?: string } = {}) {
    window.history.replaceState(null, '', options.path ?? '/workspace');
    newChat = options.withNewChat === false ? null : { open: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        fakeSession().provider,
        provideRouter([]),
        ...(newChat ? [{ provide: NewChatDoor, useValue: newChat }] : []),
      ],
    });
    routed = [];
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockImplementation(async (url) => {
      routed.push(String(url));
      return true;
    });
    const fixture = TestBed.createComponent(Links);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();
    host = fixture.componentInstance;
    element = fixture.nativeElement as HTMLElement;
  }

  /** Click a link; a click the interceptor leaves alone is stopped here so jsdom does not navigate. */
  function click(testId: string, init: MouseEventInit = {}): MouseEvent {
    const target = element.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    const stop = (e: Event) => e.preventDefault();
    const wasPrevented = { value: false };
    const observe = (e: Event) => (wasPrevented.value = e.defaultPrevented);
    document.addEventListener('click', observe);
    document.addEventListener('click', stop);
    target.dispatchEvent(event);
    document.removeEventListener('click', observe);
    document.removeEventListener('click', stop);
    Object.defineProperty(event, 'intercepted', { value: wasPrevented.value });
    return event;
  }

  const intercepted = (event: MouseEvent) => (event as MouseEvent & { intercepted: boolean }).intercepted;
  const kinds = () => Object.values(host.workspace.state().tabs).map((tab) => tab.kind);

  beforeEach(() => localStorage.clear());

  afterEach(() => {
    vi.restoreAllMocks();
    clearBody();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('opens the tab a link names, in place, from anywhere inside the anchor', () => {
    render();
    expect(intercepted(click('inside'))).toBe(true);
    expect(kinds()).toEqual(['home', 'aurora']);
    click('chat');
    expect(host.workspace.state().tabs[host.workspace.state().panes.left.activeTabId!]).toMatchObject({
      kind: 'salon',
      payload: { chatId: 'chat-9' },
    });
    expect(routed).toEqual([]);
  });

  it('opens the New Chat dialog for /salon/new', () => {
    render();
    expect(intercepted(click('new-chat'))).toBe(true);
    expect(newChat!.open).toHaveBeenCalledWith({ projectId: undefined, characterId: 'char-1', autonomous: true });
    expect(kinds()).toEqual(['home']);
  });

  it('says the New Chat dialog is not ported while no lane provides it', () => {
    render({ withNewChat: false });
    const toast = vi.spyOn(TestBed.inject(ToastService), 'info');
    click('new-chat');
    expect(toast).toHaveBeenCalledWith('The New Chat dialog has not been ported to the Angular app yet.');
  });

  it('hands an in-app address with no tab of its own to the router', () => {
    render();
    expect(intercepted(click('routed'))).toBe(true);
    expect(intercepted(click('workspace'))).toBe(true);
    expect(routed).toEqual(['/foundry/lantern', '/workspace?open=about']);
  });

  it('leaves the browser its own: files, other sites, new windows, downloads, modified clicks', () => {
    render();
    for (const id of ['api', 'external', 'blank', 'download']) expect(intercepted(click(id)), id).toBe(false);
    expect(intercepted(click('tab', { metaKey: true }))).toBe(false);
    expect(intercepted(click('tab', { ctrlKey: true }))).toBe(false);
    expect(intercepted(click('tab', { button: 1 }))).toBe(false);
    expect(kinds()).toEqual(['home']);
    expect(routed).toEqual([]);
  });

  it('leaves an anchor that handles its own click in place', () => {
    render();
    expect(WORKSPACE_IN_PLACE_ATTR).toBe('data-workspace-in-place');
    expect(intercepted(click('in-place'))).toBe(false);
    expect(kinds()).toEqual(['home']);
  });

  it('does nothing away from the workspace', () => {
    render({ path: '/gallery' });
    expect(intercepted(click('tab'))).toBe(false);
    expect(kinds()).toEqual(['home']);
  });

  it('navigates from code: a tab in place, or the router', () => {
    render();
    host.navigate('/scriptorium/store-4');
    expect(host.workspace.state().tabs[host.workspace.state().panes.left.activeTabId!]).toMatchObject({
      kind: 'scriptorium',
      payload: { storeId: 'store-4' },
    });
    // As in React, /salon/new from code goes by its address: the route
    // redirects it to open=new-chat, which the address reader answers.
    host.navigate('/salon/new?projectId=project-3');
    host.navigate('/foundry/lantern');
    expect(routed).toEqual(['/salon/new?projectId=project-3', '/foundry/lantern']);
    expect(newChat!.open).not.toHaveBeenCalled();
  });
});
