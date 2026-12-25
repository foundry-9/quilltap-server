import { TestBed } from '@angular/core/testing';
import { signal, type Provider } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseQtapUri } from '@/lib/doc-edit/qtap-uri';
import type { WorkspaceState } from '@/lib/workspace/types';

import { clearBody } from '../../testing/dom';
import { qtapDoors } from '../../testing/doors';
import { routedFetch } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { ChatDocumentOpener, ChatImageViewer } from './doors';
import { dressQtapLinks } from './dress-qtap-links';
import { QtapLinks } from './qtap-links';

const STATE = {
  tabs: {
    files: { id: 'files', kind: 'files', title: 'Files' },
    salon: { id: 'salon', kind: 'salon', title: 'Tea', payload: { chatId: 'chat-1' } },
  },
  panes: { left: { order: ['files'], activeTabId: 'files' }, right: { order: ['salon'], activeTabId: 'salon' } },
  focusedPane: 'right',
  splitRatio: 0.5,
} as unknown as WorkspaceState;

const HREF = 'qtap://The%20Attic/notes/tea.md';
const PARTS = parseQtapUri(HREF);
const ALONE = 'POST /api/v1/documents?action=resolve-document';
const IN_CHAT = 'POST /api/v1/chats/chat-1?action=resolve-document';
const FOUND = { exists: true, kind: 'document', mountPointId: 'store-1' } as const;

const openTab = vi.fn();
const toasts = { warning: vi.fn(), error: vi.fn() };

function links(routes: Parameters<typeof routedFetch>[0] = {}, providers: Provider[] = []) {
  const { fetchImpl, requests } = routedFetch(routes);
  vi.stubGlobal('fetch', fetchImpl);
  TestBed.configureTestingModule({
    providers: [
      { provide: WorkspaceService, useValue: { state: signal(STATE), openTab } },
      { provide: ToastService, useValue: toasts },
      ...qtapDoors(),
      ...providers,
    ],
  });
  return { service: TestBed.inject(QtapLinks), requests };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('finding a target', () => {
  it('asks the chat of the tab a link is in, and no chat from any other, whatever is in the other pane (#248)', async () => {
    const { service, requests } = links({ [ALONE]: FOUND, [IN_CHAT]: { exists: true, kind: 'image' } });
    expect(await service.resolve(PARTS, { tabId: 'files' })).toEqual(FOUND);
    expect(await service.resolve(PARTS, { tabId: 'salon' })).toEqual({ exists: true, kind: 'image', mountPointId: null });
    // Asked once each, however many links name it.
    await service.resolve(PARTS, { tabId: 'files' });
    expect(requests.map((one) => [one.url, one.body])).toEqual([
      ['/api/v1/documents?action=resolve-document', { scope: 'document_store', mountPoint: 'The Attic', filePath: 'notes/tea.md' }],
      ['/api/v1/chats/chat-1?action=resolve-document', { filePath: 'notes/tea.md', scope: 'document_store', mountPoint: 'The Attic' }],
    ]);
  });

  it('a target only a chat can address is not there outside one, and nothing is asked; nor is a refusal', async () => {
    const { service, requests } = links();
    expect((await service.resolve(parseQtapUri('qtap://self/note.md'), { tabId: 'files' })).exists).toBe(false);
    expect(requests).toEqual([]);
    expect((await service.resolve(PARTS, { tabId: 'files' })).exists).toBe(false);
  });

  it.each([
    ['a check that failed', () => new Response('{"error":"Not now"}', { status: 503 })],
    ['a target that was not there', () => ({ exists: false, kind: 'other' })],
  ])('asks again after %s, and keeps the target once found (#885)', async (_what, first) => {
    let asked = 0;
    const { service, requests } = links({ [ALONE]: () => (asked++ === 0 ? first() : FOUND) });
    // Links drawn together still share the one question.
    const together = await Promise.all([1, 2].map(() => service.resolve(PARTS, { tabId: 'files' })));
    expect(together.map((one) => one.exists)).toEqual([false, false]);
    expect(requests).toHaveLength(1);
    expect(await service.resolve(PARTS, { tabId: 'files' })).toEqual(FOUND);
    expect(await service.resolve(PARTS, { tabId: 'files' })).toEqual(FOUND);
    expect(requests).toHaveLength(2);
  });
});

describe('opening a target', () => {
  it('outside a chat, in a document tab of its own, by the store’s id', () => {
    links().service.open(PARTS, FOUND, HREF, { tabId: 'files' });
    expect(openTab).toHaveBeenCalledWith(
      'document-standalone',
      expect.objectContaining({ scope: 'document_store', mountPoint: 'store-1', filePath: 'notes/tea.md', displayTitle: 'tea.md' }),
      { title: 'tea.md', focus: true },
    );
  });

  it('says so when there is no way to', () => {
    const { service } = links();
    service.open(PARTS, { exists: true, kind: 'other' }, HREF, { tabId: 'files' });
    expect(toasts.warning).toHaveBeenLastCalledWith(`We do not have a way to open ${HREF} yet.`);
    service.open(parseQtapUri('qtap://self/a.md'), FOUND, 'qtap://self/a.md', { tabId: 'files' });
    expect(toasts.warning).toHaveBeenLastCalledWith('Open qtap://self/a.md from its chat.');
    expect(openTab).not.toHaveBeenCalled();
  });

  it('in a chat, a document beside the chat and a picture over the window', async () => {
    const documents = { open: vi.fn(async () => undefined) };
    const images = { open: vi.fn() };
    const { service } = links({}, [
      { provide: ChatDocumentOpener, useValue: documents },
      { provide: ChatImageViewer, useValue: images },
    ]);
    service.open(PARTS, FOUND, HREF, { tabId: 'salon' });
    expect(openTab).toHaveBeenCalledWith('salon', { chatId: 'chat-1' }, { focus: true });
    expect(documents.open).toHaveBeenCalledWith('chat-1', { filePath: 'notes/tea.md', scope: 'document_store', mountPoint: 'store-1', mode: 'split' });
    service.open(PARTS, { exists: true, kind: 'image' }, HREF, { tabId: 'salon' });
    expect(images.open).toHaveBeenCalledWith({
      src: '/api/v1/chats/chat-1/qtap-target?filePath=notes%2Ftea.md&scope=document_store&mountPoint=The+Attic',
      filename: 'tea.md',
    });

    documents.open.mockRejectedValueOnce(new Error('The page is torn'));
    service.open(PARTS, FOUND, HREF, { tabId: 'salon' });
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('The page is torn'));
  });
});

describe('dressQtapLinks', () => {
  const page = () => {
    const root = document.createElement('div');
    root.innerHTML =
      `<p><span class="qt-qtap-doc qt-qtap-doc--inert" data-href="${HREF}"><span class="qt-icon"></span>tea <em>notes</em></span></p>` +
      '<p><span class="qt-qtap-doc qt-qtap-doc--inert" data-href="qtap://The%20Attic/lost.md">lost</span></p>';
    document.body.append(root);
    return root;
  };

  it('makes a link of a mark whose target is there, and leaves the rest', async () => {
    const { service } = links({ [ALONE]: (asked: { body: unknown }) => ({ exists: (asked.body as { filePath: string }).filePath !== 'lost.md', kind: 'document' }) });
    const root = page();
    dressQtapLinks(root, service, { tabId: 'files' });
    await vi.waitFor(() => expect(root.querySelector('a')).not.toBeNull());
    const link = root.querySelector('a')!;
    expect(link.className).toBe('qt-link qt-qtap-doc');
    expect(link.title).toBe(`Open ${HREF} in Document Mode`);
    expect(link.innerHTML).toBe('<span class="qt-icon"></span>tea <em>notes</em>');
    expect(root.querySelectorAll('.qt-qtap-doc--inert')).toHaveLength(1);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(openTab).toHaveBeenCalledTimes(1);
  });

  it('touches nothing once the document is gone', async () => {
    const { service } = links({ [ALONE]: FOUND });
    const root = page();
    dressQtapLinks(root, service, { tabId: 'files' })();
    await service.resolve(PARTS, { tabId: 'files' });
    await Promise.resolve();
    expect(root.querySelector('a')).toBeNull();
  });
});
