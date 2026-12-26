import { signal, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { standInForTheBrowser } from '../../editor/pin/lexical-driver';
import { clearBody, settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { QuickHideState } from '../../data/quick-hide';
import { fakeSession } from '../../testing/workspace';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { DISGUISE_OVERLAY } from '../disguises/disguise-overlay';
import { ComposerState } from './composer-state';
import { SalonDialogs } from './salon-dialogs';
import type { SalonSession } from './salon-session';
import { CHAT_ID, SalonServer, message, openSalon, seat } from './testing';
import { SalonView } from './view';

const TAB = { id: 'tab-1', kind: 'salon', payload: { chatId: CHAT_ID }, title: 'Chat', icon: 'chat' };

async function open(server: SalonServer, providers: Provider[] = []) {
  const view = await openSalon(SalonView as unknown as new () => { session: SalonSession }, [
    fakeSession().provider,
    { provide: WorkspaceTabRef, useValue: { id: 'tab-1', tab: signal(TAB), visible: signal(true) } },
    ...providers,
  ]);
  return { ...view, server };
}

beforeAll(() => {
  standInForTheBrowser();
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the Salon', () => {
  it('is named after its chat, and reads a new reply out, never the old ones', async () => {
    const { element, session } = await open(new SalonServer([message('m-1', 'ASSISTANT', 'An old line.')]));
    expect(element.querySelector('h1')?.textContent).toBe('Tea at Four');
    const said = () => element.querySelector('[role="status"][aria-atomic]')?.textContent;
    expect(said()).toBe('');
    session.data.setMessages((rows) => [...rows, message('m-2', 'ASSISTANT', 'A new\n\nline.')]);
    await vi.waitFor(() => expect(said()).toBe('Percival Quoin replied: A new line.'));
  });

  it('says why a chat will not open, and keeps one that is open when it cannot be read again', async () => {
    const shut = await open(new SalonServer([], {}, { [`GET /api/v1/chats/${CHAT_ID}`]: () => jsonResponse({}, 500) }));
    expect(shut.element.textContent).toContain('Error: Failed to fetch chat');
    clearBody();
    const { element, session, server, toasts, until } = await open(new SalonServer([message('m-1', 'USER', 'Still here.')]));
    server.answers[`GET /api/v1/chats/${CHAT_ID}`] = () => jsonResponse({}, 500);
    await session.data.fetchChat();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The chat could not be refreshed: Failed to fetch chat'));
    expect(element.querySelector('.qt-chat-layout')).not.toBeNull();
    expect(session.messages()).toHaveLength(1);
  });

  it('hides the backdrop, and every picture, while quick-hide says so', async () => {
    const hideSalonImages = signal(false);
    const background = `GET /api/v1/chats/${CHAT_ID}?action=get-background`;
    const { element, session, until } = await open(new SalonServer([], {}, { [background]: { backgroundUrl: '/dusk.webp' } }), [
      { provide: QuickHideState, useValue: { hideSalonImages } },
    ]);
    const layout = () => element.querySelector<HTMLElement>('.qt-chat-layout')!.style.getPropertyValue('--story-background-url');
    await until(() => expect(layout()).toBe("url('/dusk.webp')"));
    hideSalonImages.set(true);
    await until(() => expect(layout()).toBe(''));
    expect(session.backdrop()).toBeNull();
    hideSalonImages.set(false);
    await until(() => expect(layout()).toBe("url('/dusk.webp')"));
  });

  it('opens A Change of Face on a seat, shut while an autonomous room runs', async () => {
    const { session, fixture, until } = await open(new SalonServer([], { chatType: 'autonomous', runState: 'running' } as object));
    expect(session.isAutonomousRoom()).toBe(true);
    const dialogs = fixture.debugElement.injector.get(SalonDialogs);
    void dialogs.open('disguise', { participantId: 'seat-percival' });
    const dialog = () => document.querySelector('[data-qt-modal]');
    await until(() => expect(dialog()?.textContent).toContain('A Change of Face'));
    expect(dialog()?.textContent).toContain('The autonomous room is running.');
    dialogs.close('disguise');
    await until(() => expect(dialog()).toBeNull());
  });

  it('gives what is drawn in it the room’s disguises', async () => {
    const { session, fixture } = await open(new SalonServer());
    expect(fixture.debugElement.injector.get(DISGUISE_OVERLAY)).toBe(session.disguises);
  });

  it('has no composer where the operator plays nobody', async () => {
    const { element, until } = await open(new SalonServer([], { participants: [seat('seat-percival', 'Percival Quoin')] }));
    // The notice in its place has the composer's look.
    await until(() => expect(element.textContent).toContain('You have not taken a seat at this table'));
    expect(element.querySelector('qt-chat-composer')).toBeNull();
  });

  it('reads the transcript again when a terminal of this chat ends, and not for another’s', async () => {
    const { server, fixture } = await open(new SalonServer());
    const reads = () => server.asked('GET', `/api/v1/messages?chatId=${CHAT_ID}`).length;
    const before = reads();
    window.dispatchEvent(new CustomEvent('quilltap:terminal-exited', { detail: { chatId: 'another' } }));
    await settle(fixture);
    expect(reads()).toBe(before);
    window.dispatchEvent(new CustomEvent('quilltap:terminal-exited', { detail: { chatId: CHAT_ID } }));
    await vi.waitFor(() => expect(reads()).toBe(before + 1));
  });

  it('does not put an old name back on its terminal’s tab when another tab changes (#995)', async () => {
    const terminal = { id: 'term-1', chatId: CHAT_ID, exitedAt: null };
    const { until } = await open(
      new SalonServer([], { terminalMode: 'split', activeTerminalSessionId: 'term-1' } as object, {
        'GET /api/v1/terminals/term-1': { session: terminal },
      }),
    );
    const workspace = TestBed.inject(WorkspaceService);
    const tab = () => Object.values(workspace.tabs()).find((open) => open.kind === 'terminal');
    await until(() => expect(tab()?.title).toBe('Terminal: Tea at Four'));
    workspace.setTabTitle(tab()!.id, 'Terminal: Supper at Nine');
    workspace.openTab('about');
    TestBed.tick();
    expect(tab()?.title).toBe('Terminal: Supper at Nine');
  });

  it('leaves the caret with whoever is typing elsewhere when it opens (#1027)', async () => {
    const focus = vi.spyOn(ComposerState.prototype, 'focus');
    const scroll = vi.spyOn(ComposerState.prototype, 'scrollIntoView');
    const search = document.createElement('input');
    document.body.append(search);
    search.focus();
    const { element } = await open(new SalonServer());
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(element.querySelector('qt-chat-composer')).not.toBeNull();
    expect(document.activeElement).toBe(search);
    expect(focus).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
  });

  it.each(['nothing', 'a plain button'])('gives its composer the caret when it opens with %s focused', async (held) => {
    const focus = vi.spyOn(ComposerState.prototype, 'focus');
    const scroll = vi.spyOn(ComposerState.prototype, 'scrollIntoView');
    if (held === 'a plain button') {
      const button = document.createElement('button');
      document.body.append(button);
      button.focus();
      expect(document.activeElement).toBe(button);
    }
    await open(new SalonServer());
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('never leaves the workspace', async () => {
    const { session } = await open(new SalonServer());
    const workspace = TestBed.inject(WorkspaceService);
    const openTab = vi.spyOn(workspace, 'openTab');
    const at = location.href;
    session.tools.settled({ kind: 'toolResult', name: 'help_navigate', success: true, result: { navigationUrl: '/settings' } } as never);
    await vi.waitFor(() => expect(openTab.mock.calls[0]?.[0]).toBe('settings'));
    expect(location.href).toBe(at);
  });
});
