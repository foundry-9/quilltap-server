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

it('a document link followed in a chat opens the document in that chat: its row, its tab, and the word to the Salon', async () => {
  const { fetchImpl, requests } = routedFetch({ 'POST /api/v1/chats/c1?action=open-document': { document: { id: 'd1', displayTitle: 'Notes' } } });
  vi.stubGlobal('fetch', fetchImpl);
  const openTab = vi.fn(() => 'tab');
  TestBed.configureTestingModule({ providers: [...appConfig.providers, { provide: WorkspaceService, useValue: { openTab } }] });
  const heard = vi.fn();
  window.addEventListener('qtap-document-opened', heard, { once: true });

  const opener = TestBed.inject(ChatDocumentOpener);
  expect(opener).toBe(TestBed.inject(DocumentInChatDoor));
  await opener.open('c1', { filePath: 'notes.md', scope: 'document_store', mountPoint: 'store-id', mode: 'split' });

  expect(requests[0]!.body).toEqual({ filePath: 'notes.md', scope: 'document_store', mountPoint: 'store-id', mode: 'split' });
  expect(openTab).toHaveBeenCalledWith('document', { chatId: 'c1', chatDocumentId: 'd1', displayTitle: 'Notes' }, { focus: true, parentTabId: undefined });
  expect((heard.mock.calls[0]![0] as CustomEvent).detail).toEqual({ chatId: 'c1', chatDocumentId: 'd1' });
});
