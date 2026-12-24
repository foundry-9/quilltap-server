import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, expect, it, vi } from 'vitest';

import { appConfig } from '../../app.config';
import { routedFetch } from '../../testing/query-harness';
import { DocumentInChatDoor } from '../../workspace/search/open-document-from-search';
import { WorkspaceService } from '../../workspace/workspace.service';
import { ChatDocumentOpener } from '../qtap-links/doors';

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

async function follow(chatPane: 'left' | 'right' | null) {
  const { fetchImpl, requests } = routedFetch({ 'POST /api/v1/chats/c1?action=open-document': { document: { id: 'd1', displayTitle: 'Notes' } } });
  vi.stubGlobal('fetch', fetchImpl);
  const openTab = vi.fn(() => 'tab');
  const tab = { id: 'chat-tab', kind: 'salon', title: 'Tea', payload: { chatId: 'c1' } };
  const state = signal({
    tabs: chatPane ? { 'chat-tab': tab } : {},
    panes: { left: { order: chatPane === 'left' ? ['chat-tab'] : [] }, right: chatPane === 'right' ? { order: ['chat-tab'] } : null },
    // The link was pressed in the chat, so its pane has the focus.
    focusedPane: chatPane ?? 'left',
  });
  TestBed.configureTestingModule({ providers: [...appConfig.providers, { provide: WorkspaceService, useValue: { openTab, state } }] });
  const heard = vi.fn();
  window.addEventListener('qtap-document-opened', heard, { once: true });

  const opener = TestBed.inject(ChatDocumentOpener);
  expect(opener).toBe(TestBed.inject(DocumentInChatDoor));
  await opener.open('c1', { filePath: 'notes.md', scope: 'document_store', mountPoint: 'store-id', mode: 'split' });
  return { requests, openTab, detail: (heard.mock.calls[0]![0] as CustomEvent).detail };
}

const PAYLOAD = { chatId: 'c1', chatDocumentId: 'd1', displayTitle: 'Notes' };

it('a document link followed in a chat opens the document in that chat: its row, its tab, and the word to the Salon', async () => {
  const { requests, openTab, detail } = await follow('left');
  expect(requests[0]!.body).toEqual({ filePath: 'notes.md', scope: 'document_store', mountPoint: 'store-id', mode: 'split' });
  expect(openTab).toHaveBeenCalledExactlyOnceWith('document', PAYLOAD, { focus: true, parentTabId: 'chat-tab', pane: 'right' });
  expect(detail).toEqual({ chatId: 'c1', chatDocumentId: 'd1', mode: 'split' });
});

it('the tab goes opposite the chat, whichever pane that is in', async () => {
  const { openTab } = await follow('right');
  expect(openTab).toHaveBeenCalledExactlyOnceWith('document', PAYLOAD, { focus: true, parentTabId: 'chat-tab', pane: 'left' });
});

it('with the chat in no tab, it goes where any tab would', async () => {
  const { openTab } = await follow(null);
  expect(openTab).toHaveBeenCalledExactlyOnceWith('document', PAYLOAD, { focus: true, parentTabId: undefined });
});
