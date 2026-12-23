/** A document in a tab of its own. The counterpart of `standalone-document-save.test.tsx`. */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CONFLICT_HELD_MESSAGE, CONFLICT_TITLE } from '@/lib/ui/document-mode/document-conflict';
import { UNSAVED_EDITS_MESSAGE } from '@/lib/ui/document-mode/document-mode';

import { byText, clearBody } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { DocumentPane } from '../document/document-pane';
import { StandaloneDocumentView } from './standalone-document-view';

const payload = { docKey: 'doc-1', scope: 'document_store', mountPoint: 'Orchard', filePath: 'notes.txt', displayTitle: 'Notes' };
const error = vi.fn();
const success = vi.fn();
const openTab = vi.fn();
const closeTab = vi.fn();
let guard: (() => boolean | Promise<boolean>) | null = null;

const action = (name: string) => `POST /api/v1/documents?action=${name}`;
let routes: Record<string, RouteAnswer>;
let server: ReturnType<typeof routedFetch>;

beforeEach(() => {
  guard = null;
  for (const mock of [error, openTab, closeTab]) mock.mockClear();
  routes = {
    'GET /api/v1/settings/chat': {},
    [action('open-document')]: { document: { filePath: 'notes.txt', scope: 'document_store', mountPoint: 'store-id', displayTitle: 'Notes' }, content: 'v0', mtime: 1 },
    [action('write-document')]: { mtime: 2 },
    [action('rename-document')]: { document: { filePath: 'later.txt', displayTitle: 'later.txt' } },
    [action('delete-document')]: { success: true },
  };
  server = routedFetch(routes);
  vi.stubGlobal('fetch', server.fetchImpl);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  clearBody();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sent = (name: string) => server.requests.filter((request) => request.url.endsWith(name)).map((request) => request.body);

async function open() {
  configureQueryTestBed(createTestQueryClient(), [
    { provide: ToastService, useValue: { error, success } },
    { provide: WorkspaceTabRef, useValue: { id: 'tab-1', tab: signal({ id: 'tab-1', kind: 'document-standalone', title: '', payload }), visible: signal(true) } },
    {
      provide: WorkspaceService,
      useValue: { openTab, closeTab, setTabTitle: vi.fn(), registerCloseGuard: (_id: string, ask: typeof guard) => ((guard = ask), () => undefined) },
    },
  ]);
  const fixture = TestBed.createComponent(StandaloneDocumentView);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  await vi.waitFor(async () => {
    await fixture.whenStable();
    expect(element.textContent).not.toContain('Fetching the manuscript…');
  });
  const type = (text: string) => {
    const area = element.querySelector('textarea')!;
    area.value = text;
    area.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const pane = () => fixture.debugElement.query(By.directive(DocumentPane)).componentInstance as DocumentPane;
  return { fixture, element, type, pane };
}

describe('opening', () => {
  it('asks for the file its payload names, and keeps the store by id', async () => {
    await open();
    expect(sent('open-document')).toEqual([{ filePath: 'notes.txt', title: 'Notes', scope: 'document_store', mountPoint: 'Orchard' }]);
    expect(openTab).toHaveBeenCalledWith('document-standalone', { ...payload, mountPoint: 'store-id' }, { focus: false });
  });

  it('says why it could not, with a way to close the tab', async () => {
    routes[action('open-document')] = jsonResponse({ error: 'No such paper.' }, 404);
    const { element } = await open();
    expect(element.textContent).toContain('This document could not be opened.');
    expect(element.textContent).toContain('No such paper.');
    byText('Close tab', element).click();
    expect(closeTab).toHaveBeenCalledWith('tab-1');
  });
});

describe('saving', () => {
  it('writes text typed during an in-flight save', async () => {
    const { fixture, type, pane } = await open();
    let release!: () => void;
    let gate: Promise<void> | null = new Promise((resolve) => (release = resolve));
    // The first write's answer is held.
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const answer = await server.fetchImpl(input, init);
      const held = String(input).endsWith('write-document') ? gate : null;
      if (held) gate = null;
      await held;
      return answer;
    });

    type('v1');
    pane().blurred.emit();
    await vi.waitFor(() => expect(sent('write-document')).toHaveLength(1));
    type('v2');
    release();
    await vi.waitFor(() => expect(sent('write-document')).toHaveLength(2));
    expect(sent('write-document')).toMatchObject([
      { filePath: 'notes.txt', mountPoint: 'store-id', content: 'v1', mtime: 1 },
      { filePath: 'notes.txt', mountPoint: 'store-id', content: 'v2', mtime: 2 },
    ]);
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(pane().isDirty()).toBe(false);
    });
  });

  it.each([500, 409])('holds the tab open with its text when the save is refused with %i', async (status) => {
    routes[action('write-document')] = jsonResponse({ error: 'nope' }, status);
    routes[action('read-document')] = { content: 'theirs', mtime: 5 };
    const { fixture, element, type } = await open();
    type('unsaved words');
    expect(await guard!()).toBe(false);
    expect(error).toHaveBeenLastCalledWith(status === 409 ? CONFLICT_HELD_MESSAGE : UNSAVED_EDITS_MESSAGE);
    expect(element.querySelector('textarea')!.value).toBe('unsaved words');
    if (status === 500) return;
    // The tab comes forward with its question, and nothing more is written until it is answered.
    expect(openTab).toHaveBeenLastCalledWith('document-standalone', expect.objectContaining({ filePath: 'notes.txt' }), { focus: true });
    await fixture.whenStable();
    expect(element.querySelector('[role="alert"]')!.textContent).toContain(CONFLICT_TITLE);
    expect(element.textContent).toContain('Changed elsewhere');
    expect(await guard!()).toBe(false);
    expect(sent('write-document')).toHaveLength(1);
    routes[action('write-document')] = { mtime: 6 };
    byText('Keep mine, replace theirs', element).click();
    await vi.waitFor(async () => expect(await guard!()).toBe(true));
    expect(sent('write-document').slice(1)).toMatchObject([{ filePath: 'notes.txt', content: 'unsaved words', mtime: 5 }]);
  });

  it('files a copy as a new file, moving to the next name when one is held', async () => {
    const held = jsonResponse({ error: 'nope' }, 409);
    routes[action('write-document')] = ({ body }: { body: unknown }) => {
      const { filePath } = body as { filePath: string };
      return filePath === 'notes (my copy 2).txt' ? { mtime: 1 } : held;
    };
    routes[action('read-document')] = { content: 'theirs', mtime: 5 };
    const { fixture, element, type } = await open();
    type('mine');
    expect(await guard!()).toBe(false);
    await fixture.whenStable();
    byText('Keep both', element).click();
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(element.querySelector('textarea')!.value).toBe('theirs');
    });
    const copies = sent('write-document').slice(1) as { filePath: string; createOnly?: boolean; mtime?: number }[];
    expect(copies.map(({ filePath, createOnly, mtime }) => [filePath, createOnly, mtime])).toEqual([
      ['notes (my copy).txt', true, undefined],
      ['notes (my copy 2).txt', true, undefined],
    ]);
  });

  it('closes after a successful save, from its own button and from the strip', async () => {
    const { type, pane } = await open();
    type('v1');
    pane().closeAsked.emit();
    await vi.waitFor(() => expect(closeTab).toHaveBeenCalledWith('tab-1'));
    expect(sent('write-document')).toHaveLength(1);
    expect(await guard!()).toBe(true);
    expect(sent('write-document')).toHaveLength(1);
  });
});

describe('renaming and deleting', () => {
  it('does not rename over a refused save', async () => {
    routes[action('write-document')] = jsonResponse({}, 500);
    const { type, pane } = await open();
    type('unsaved words');
    pane().renameAsked.emit('New Title');
    await vi.waitFor(() => expect(error).toHaveBeenLastCalledWith(UNSAVED_EDITS_MESSAGE));
    expect(sent('rename-document')).toEqual([]);
  });

  it('saves first, then writes to the new path, and the tab follows', async () => {
    const { type, pane } = await open();
    type('v1');
    pane().renameAsked.emit('later.txt');
    await vi.waitFor(() => expect(openTab).toHaveBeenCalledTimes(2));
    expect(openTab).toHaveBeenLastCalledWith('document-standalone', { ...payload, filePath: 'later.txt', displayTitle: 'later.txt' }, { focus: false });
    type('v2');
    expect(await guard!()).toBe(true);
    expect(sent('write-document').map((body) => [(body as { filePath: string }).filePath, (body as { content: string }).content])).toEqual([
      ['notes.txt', 'v1'],
      ['later.txt', 'v2'],
    ]);
  });

  it('closes its tab once the file is deleted, and stays when it could not be', async () => {
    routes[action('delete-document')] = jsonResponse({ error: 'Locked away.' }, 403);
    const { type, pane } = await open();
    type('never mind');
    pane().deleteAsked.emit();
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith('Locked away.'));
    expect(closeTab).not.toHaveBeenCalled();
    routes[action('delete-document')] = { success: true };
    pane().deleteAsked.emit();
    await vi.waitFor(() => expect(closeTab).toHaveBeenCalled());
    expect(sent('write-document')).toEqual([]);
  });
});
