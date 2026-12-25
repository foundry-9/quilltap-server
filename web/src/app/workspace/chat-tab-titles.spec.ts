import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { clearBody, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../testing/query-harness';
import { fakeSession, layoutKey } from '../testing/workspace';
import { keepChatTabTitles } from './chat-tab-titles';
import { closeDeadChatTabs } from './dead-chat-tabs';
import { WorkspaceService } from './workspace.service';

@Component({ selector: 'qt-test-tab-titles', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class Host {
  readonly workspace = inject(WorkspaceService);
  constructor() {
    closeDeadChatTabs();
    keepChatTabTitles();
  }
}

/** A saved layout with Home in front, and behind it a chat with a terminal and a document. */
const SAVED = JSON.stringify({
  tabs: {
    home: { id: 'home', kind: 'home', title: 'Home', icon: 'sparkles' },
    salon: { id: 'salon', kind: 'salon', payload: { chatId: 'chat-1' }, title: 'New chat', icon: 'chat' },
    term: { id: 'term', kind: 'terminal', payload: { chatId: 'chat-1' }, title: 'Terminal: New chat', icon: 'code', parentTabId: 'salon' },
    doc: { id: 'doc', kind: 'document', payload: { chatId: 'chat-1', chatDocumentId: 'd-1' }, title: 'Notes', icon: 'file', parentTabId: 'salon' },
  },
  panes: { left: { order: ['home', 'salon', 'term', 'doc'], activeTabId: 'home' }, right: null },
  focusedPane: 'left',
  splitRatio: 0.5,
});

const EXISTING = 'GET /api/v1/chats?action=existing&ids=chat-1';

describe('keepChatTabTitles (#995)', () => {
  /** What the server calls the chat; a spec retitles it. */
  let title: string;

  async function render(routes: Record<string, RouteAnswer> = { [EXISTING]: () => ({ ids: ['chat-1'], titles: { 'chat-1': title } }) }) {
    localStorage.setItem(layoutKey(), SAVED);
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(createTestQueryClient(), [fakeSession().provider]);
    const fixture = TestBed.createComponent(Host);
    const settled = async () => {
      await settle(fixture);
      await settle(fixture);
    };
    await settled();
    const { workspace } = fixture.componentInstance;
    return { workspace, requests, settled, titles: () => Object.values(workspace.tabs()).map((tab) => tab.title) };
  }

  /** What the `chatLists` topic does when a chat is retitled. */
  const chatListsChanged = () => TestBed.inject(QueryClient).invalidateQueries({ queryKey: queryKeys.chats.lists });

  beforeEach(() => {
    localStorage.clear();
    title = 'Tea at Four';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
    localStorage.clear();
  });

  it('names a restored chat and its terminal without opening either, in the one request', async () => {
    const { workspace, requests, titles } = await render();
    expect(titles()).toEqual(['Home', 'Tea at Four', 'Terminal: Tea at Four', 'Notes']);
    expect(workspace.state().panes.left.activeTabId).toBe('home');
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([EXISTING]);
  });

  it('follows a chat retitled while its tab is open', async () => {
    const { requests, settled, titles } = await render();
    title = 'Supper at Nine';
    await chatListsChanged();
    await settled();
    expect(titles()).toEqual(['Home', 'Supper at Nine', 'Terminal: Supper at Nine', 'Notes']);
    expect(requests).toHaveLength(2);
  });

  it('does not ask again, or undo it, when a view renames its tab first', async () => {
    const { workspace, requests, settled, titles } = await render();
    workspace.setTabTitle('salon', 'Supper at Nine');
    await settled();
    expect(titles()[1]).toBe('Supper at Nine');
    expect(requests).toHaveLength(1);
  });

  it('names a tab opened later', async () => {
    const both = 'GET /api/v1/chats?action=existing&ids=chat-1%2Cchat-2';
    const { workspace, settled, titles } = await render({
      [EXISTING]: { ids: ['chat-1'], titles: { 'chat-1': 'Tea at Four' } },
      [both]: { ids: ['chat-1', 'chat-2'], titles: { 'chat-1': 'Tea at Four', 'chat-2': 'A Walk by the Canal' } },
    });
    workspace.openTab('salon', { chatId: 'chat-2' });
    await settled();
    expect(titles().at(-1)).toBe('A Walk by the Canal');
  });

  it('keeps the titles it has when the read fails', async () => {
    const kept = ['Home', 'New chat', 'Terminal: New chat', 'Notes'];
    expect((await render({ [EXISTING]: jsonResponse({ error: 'no' }, 500) })).titles()).toEqual(kept);
  });
});
