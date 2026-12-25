import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { clearBody, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../testing/query-harness';
import { fakeSession, layoutKey } from '../testing/workspace';
import { closeDeadChatTabs } from './dead-chat-tabs';
import { WorkspaceService } from './workspace.service';

@Component({ selector: 'qt-test-dead-tabs', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class Host {
  readonly workspace = inject(WorkspaceService);
  constructor() {
    closeDeadChatTabs();
  }
}

/** A saved layout with two Salons, one of them with a terminal and a document. */
const SAVED = JSON.stringify({
  tabs: {
    home: { id: 'home', kind: 'home', title: 'Home', icon: 'sparkles' },
    'salon-gone': { id: 'salon-gone', kind: 'salon', payload: { chatId: 'chat-gone' }, title: 'A deleted chat', icon: 'chat' },
    'term-gone': { id: 'term-gone', kind: 'terminal', payload: { chatId: 'chat-gone', sessionId: 's-1' }, title: 'Terminal', icon: 'terminal', parentTabId: 'salon-gone' },
    'doc-gone': { id: 'doc-gone', kind: 'document', payload: { chatId: 'chat-gone', chatDocumentId: 'd-1' }, title: 'Notes', icon: 'file-text', parentTabId: 'salon-gone' },
    'salon-kept': { id: 'salon-kept', kind: 'salon', payload: { chatId: 'chat-kept' }, title: 'A chat that stays', icon: 'chat' },
  },
  panes: { left: { order: ['home', 'salon-gone', 'term-gone', 'doc-gone', 'salon-kept'], activeTabId: 'salon-gone' }, right: null },
  focusedPane: 'left',
  splitRatio: 0.5,
});

describe('closeDeadChatTabs', () => {
  async function render(routes: Record<string, RouteAnswer>, saved: string | null = SAVED) {
    localStorage.clear();
    if (saved) localStorage.setItem(layoutKey(), saved);
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(createTestQueryClient(), [fakeSession().provider]);
    const fixture = TestBed.createComponent(Host);
    await settle(fixture);
    await settle(fixture);
    return { workspace: fixture.componentInstance.workspace, requests };
  }

  const EXISTING = 'GET /api/v1/chats?action=existing&ids=chat-gone%2Cchat-kept';

  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
    localStorage.clear();
  });

  it('closes the restored tabs of a chat that is gone, with its terminal and document tabs', async () => {
    const { workspace, requests } = await render({ [EXISTING]: { ids: ['chat-kept'], titles: {} } });
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([EXISTING]);
    expect(workspace.state().panes.left.order).toEqual(['home', 'salon-kept']);
  });

  it('closes nothing when every chat exists, or when the check fails', async () => {
    let result = await render({ [EXISTING]: { ids: ['chat-kept', 'chat-gone'], titles: {} } });
    expect(result.workspace.state().panes.left.order).toHaveLength(5);
    vi.unstubAllGlobals();
    clearBody();

    result = await render({ [EXISTING]: jsonResponse({ error: 'no' }, 500) });
    expect(result.workspace.state().panes.left.order).toHaveLength(5);
  });

  it('asks no more once it has its answer, though a retitle refreshes the chat lists', async () => {
    const { workspace, requests } = await render({ [EXISTING]: { ids: ['chat-kept'], titles: {} } });
    await TestBed.inject(QueryClient).invalidateQueries({ queryKey: queryKeys.chats.lists });
    expect(requests).toHaveLength(1);
    expect(workspace.state().panes.left.order).toEqual(['home', 'salon-kept']);
  });

  it('asks nothing when no restored tab belongs to a chat, and never checks a tab opened later', async () => {
    const { workspace, requests } = await render({}, null);
    workspace.openTab('salon', { chatId: 'chat-new' });
    TestBed.tick();
    await Promise.resolve();
    expect(requests).toEqual([]);
    expect(Object.values(workspace.state().tabs).map((tab) => tab.kind)).toEqual(['home', 'salon']);
  });
});
