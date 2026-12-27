/** The save machine's host for a chat's documents. */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTOSAVE_DEBOUNCE_MS } from '@/lib/ui/document-mode/document-saver';
import { CONFLICT_HELD_MESSAGE, conflictCopiedMessage } from '@/lib/ui/document-mode/document-conflict';
import { UNSAVED_EDITS_MESSAGE } from '@/lib/ui/document-mode/document-mode';

import { jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { ChatDocuments, type DocumentModeChat } from './chat-documents';

/** A chat's documents as the server has them. */
class Shelf {
  readonly files = new Map<string, { content: string; mtime: number }>();
  open: { id: string; filePath: string; scope: 'project'; displayTitle: string }[] = [];
  readonly calls: { action: string; body: any }[] = [];
  /** Held answers, by action: the request waits until its gate opens. */
  readonly gates = new Map<string, Promise<void>>();
  readonly refusals = new Map<string, Response>();

  put(filePath: string, content: string): void {
    this.files.set(filePath, { content, mtime: (this.files.get(filePath)?.mtime ?? 0) + 1 });
  }

  /** Keep the next answers of `action` back; the returned function lets them go. */
  hold(action: string): () => void {
    let release!: () => void;
    this.gates.set(action, new Promise((resolve) => (release = resolve)));
    return () => {
      this.gates.delete(action);
      release();
    };
  }

  of(action: string) {
    return this.calls.filter((call) => call.action === action).map((call) => call.body);
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const action = new URL(String(input), 'http://x').searchParams.get('action') ?? `${init?.method ?? 'GET'} chat`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    this.calls.push({ action, body });
    const refusal = this.refusals.get(action);
    // What is read is read as the request arrives; only the answer is late.
    const status = action === 'write-document' && this.stale(body) ? 409 : 200;
    const answer = refusal ? refusal.clone() : jsonResponse(this.answer(action, body), status);
    await this.gates.get(action);
    return answer;
  };

  private stale(body: { filePath: string; mtime?: number; createOnly?: boolean }): boolean {
    return body.mtime !== undefined && body.createOnly ? this.files.has(body.filePath) : body.mtime !== undefined && body.mtime !== (this.files.get(body.filePath)?.mtime ?? body.mtime);
  }

  private answer(action: string, body: any): unknown {
    switch (action) {
      case 'open-document': {
        const document = { id: `doc:${body.filePath}`, filePath: body.filePath, scope: 'project' as const, displayTitle: body.filePath };
        if (!this.open.some((one) => one.id === document.id)) this.open.push(document);
        return { document, ...this.files.get(body.filePath), librarianMessage: { id: 'opened' } };
      }
      case 'open-documents':
        return { documents: this.open };
      case 'read-document':
        return { ...this.files.get(body.filePath) };
      case 'write-document':
        if (this.stale(body)) return { error: 'Changed' };
        this.put(body.filePath, body.content);
        return { mtime: this.files.get(body.filePath)!.mtime, librarianMessage: { id: 'saved' } };
      case 'close-document':
        this.open = this.open.filter((one) => one.id !== body.chatDocumentId);
        return { success: true };
      case 'rename-document': {
        const record = this.open.find((one) => one.id === body.chatDocumentId)!;
        this.files.set(body.newTitle, this.files.get(record.filePath)!);
        this.files.delete(record.filePath);
        Object.assign(record, { filePath: body.newTitle, displayTitle: body.newTitle });
        return { document: record, librarianMessage: { id: 'renamed' } };
      }
      case 'delete-document':
        this.open = this.open.filter((one) => one.id !== body.chatDocumentId);
        return { success: true, librarianMessage: { id: 'deleted' } };
      default:
        return { chat: { documentMode: 'split' } };
    }
  }
}

let shelf: Shelf;
const error = vi.fn();
const success = vi.fn();
const dismiss = vi.fn();
const chat = signal<DocumentModeChat | null>(null);
let heard: unknown[];

beforeEach(() => {
  shelf = new Shelf();
  heard = [];
  chat.set(null);
  error.mockClear();
  success.mockClear();
  dismiss.mockClear();
  vi.stubGlobal('fetch', shelf.fetch);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function connected(): ChatDocuments {
  TestBed.configureTestingModule({ providers: [ChatDocuments, { provide: ToastService, useValue: { error, success, dismiss } }] });
  const docs = TestBed.inject(ChatDocuments);
  docs.connect({ chatId: () => 'chat-1', chat, onLibrarianMessage: (message) => heard.push(message) });
  TestBed.tick();
  return docs;
}

const entryOf = (docs: ChatDocuments, path: string) => docs.openDocs().find((entry) => entry.document.filePath === path)!;

/** Type `content` into a document, as its pane reports it. */
function type(docs: ChatDocuments, path: string, content: string): void {
  const { document, contentVersion } = entryOf(docs, path);
  docs.change(document.id, { content, version: contentVersion });
}

async function opened(path = 'a.md', content = 'one') {
  const docs = connected();
  shelf.put(path, content);
  await docs.openDocument({ filePath: path });
  return { docs, id: `doc:${path}` };
}

describe('saving', () => {
  it('writes the text once, half a minute after the last key, and says what changed', async () => {
    vi.useFakeTimers();
    const { docs } = await opened();
    type(docs, 'a.md', 'one two');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS - 1);
    type(docs, 'a.md', 'one two three');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS - 1);
    expect(shelf.of('write-document')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(shelf.of('write-document')).toMatchObject([{ filePath: 'a.md', content: 'one two three', mtime: 1, diffContent: expect.stringContaining('one two three') }]);
    expect(entryOf(docs, 'a.md')).toMatchObject({ isDirty: false, isSaving: false, document: { mtime: 2 } });
    expect(docs.baselineContent('doc:a.md')).toBe('one two three');
    expect(heard).toEqual([{ id: 'opened' }, { id: 'saved' }]);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS * 2);
    expect(shelf.of('write-document')).toHaveLength(1);
  });

  it('writes nothing for a document only looked at, or typed in and put back', async () => {
    const { docs, id } = await opened();
    docs.flushSave(id);
    type(docs, 'a.md', 'one!');
    type(docs, 'a.md', 'one');
    expect(entryOf(docs, 'a.md').isDirty).toBe(false);
    await docs.closeDocument(id);
    expect(shelf.of('write-document')).toEqual([]);
  });

  it('writes text typed during an in-flight save (#174)', async () => {
    const { docs, id } = await opened();
    type(docs, 'a.md', 'one two');
    const release = shelf.hold('write-document');
    const saving = docs.saveDocument(id);
    await vi.waitFor(() => expect(shelf.of('write-document')).toHaveLength(1));
    type(docs, 'a.md', 'one two three');
    release();
    expect(await saving).toBe(true);
    expect(shelf.of('write-document').map((body) => body.content)).toEqual(['one two', 'one two three']);
    expect(shelf.files.get('a.md')!.content).toBe('one two three');
  });

  it('keeps each document to its own file', async () => {
    const { docs } = await opened();
    shelf.put('b.md', 'bee');
    await docs.openDocument({ filePath: 'b.md' });
    type(docs, 'a.md', 'one A');
    type(docs, 'b.md', 'bee B');
    await Promise.all([docs.saveDocument('doc:b.md'), docs.saveDocument('doc:a.md')]);
    expect(shelf.files.get('a.md')!.content).toBe('one A');
    expect(shelf.files.get('b.md')!.content).toBe('bee B');
  });

  it('drops an edit made on an earlier load of the document', async () => {
    const { docs, id } = await opened();
    const { contentVersion } = entryOf(docs, 'a.md');
    shelf.put('a.md', 'written by the Librarian');
    await docs.handleLLMEditEnd();
    docs.change(id, { content: 'one, late', version: contentVersion });
    expect(entryOf(docs, 'a.md')).toMatchObject({ isDirty: false, document: { content: 'written by the Librarian' } });
    docs.flushSave(id);
    expect(shelf.of('write-document')).toEqual([]);
  });
});

describe('closing, renaming and deleting', () => {
  it('saves, then closes, and the mode goes back to normal with the last one', async () => {
    const { docs, id } = await opened();
    expect(docs.documentMode()).toBe('split');
    type(docs, 'a.md', 'one two');
    await docs.closeDocument(id);
    expect(shelf.calls.map((call) => call.action).filter((action) => /write|close/.test(action))).toEqual(['write-document', 'close-document']);
    expect(docs.openDocs()).toEqual([]);
    expect(docs.documentMode()).toBe('normal');
    expect(shelf.calls.at(-1)!.body).toEqual({ chat: { documentMode: 'normal' } });
  });

  it('neither closes nor renames over a refused save (#175)', async () => {
    const { docs, id } = await opened();
    type(docs, 'a.md', 'one two');
    shelf.refusals.set('write-document', jsonResponse({ error: 'The store is sealed.' }, 403));
    await docs.closeDocument(id);
    await docs.renameDocument(id, 'c.md');
    expect(shelf.of('close-document')).toEqual([]);
    expect(shelf.of('rename-document')).toEqual([]);
    expect(entryOf(docs, 'a.md')).toMatchObject({ isDirty: true, document: { content: 'one two' } });
    expect(error.mock.calls.map(([message]) => message)).toEqual(['The store is sealed.', UNSAVED_EDITS_MESSAGE, 'The store is sealed.', UNSAVED_EDITS_MESSAGE]);
  });

  it('keeps a document the server would not close, with a Retry (#306)', async () => {
    const { docs, id } = await opened();
    shelf.refusals.set('close-document', jsonResponse({ error: 'Not now.' }, 500));
    await docs.closeDocument(id);
    expect(docs.openDocs()).toHaveLength(1);
    shelf.refusals.clear();
    const [message, options] = error.mock.calls[0]!;
    expect(message).toBe('Not now.');
    options.action.onClick();
    await vi.waitFor(() => expect(docs.openDocs()).toEqual([]));
  });

  it('takes the refused close down once the document is closed from the pane (#1052)', async () => {
    const { docs, id } = await opened();
    shelf.refusals.set('close-document', jsonResponse({ error: 'Not now.' }, 500));
    await docs.closeDocument(id);
    expect(error.mock.calls).toEqual([['Not now.', { id: expect.any(String), action: { label: 'Retry', onClick: expect.any(Function) } }]]);
    expect(dismiss).not.toHaveBeenCalled();

    shelf.refusals.clear();
    await docs.closeDocument(id);
    expect(docs.openDocs()).toEqual([]);
    expect(dismiss).toHaveBeenCalledWith(error.mock.calls[0]![1].id);
  });

  it('gives every reason a document would not close the same toast (#1052)', async () => {
    const { docs, id } = await opened();
    shelf.refusals.set('close-document', jsonResponse({ error: 'Not now.' }, 500));
    await docs.closeDocument(id);
    shelf.refusals.set('close-document', jsonResponse({ error: 'Still not.' }, 500));
    await docs.closeDocument(id);
    type(docs, 'a.md', 'one two');
    shelf.refusals.set('write-document', jsonResponse({ error: 'The store is sealed.' }, 403));
    await docs.closeDocument(id);

    const closing = error.mock.calls.filter(([message]) => message !== 'The store is sealed.');
    expect(closing.map(([message]) => message)).toEqual(['Not now.', 'Still not.', UNSAVED_EDITS_MESSAGE]);
    const [toastId, ...others] = closing.map(([, options]) => options?.id);
    expect(toastId).toEqual(expect.any(String));
    expect(others).toEqual([toastId, toastId]);

    shelf.refusals.clear();
    await docs.closeDocument(id);
    expect(docs.openDocs()).toEqual([]);
    expect(dismiss).toHaveBeenCalledWith(toastId);
  });

  it('asks the pane for its pending keystrokes before it closes', async () => {
    const { docs, id } = await opened();
    docs.registerPane(id, () => type(docs, 'a.md', 'one and a last word'));
    await docs.closeDocument(id);
    expect(shelf.files.get('a.md')!.content).toBe('one and a last word');
  });

  it('writes what is typed during a rename to the new path', async () => {
    const { docs, id } = await opened();
    const release = shelf.hold('rename-document');
    const renaming = docs.renameDocument(id, 'b.md');
    await vi.waitFor(() => expect(shelf.of('rename-document')).toHaveLength(1));
    type(docs, 'a.md', 'one two');
    const saving = docs.saveDocument(id);
    release();
    await Promise.all([renaming, saving]);
    expect(shelf.of('write-document').map((body) => body.filePath)).toEqual(['b.md']);
    expect(shelf.files.get('b.md')!.content).toBe('one two');
    expect(shelf.files.has('a.md')).toBe(false);
  });

  // Nobody else has written the file, so a rename there and back is no conflict: the pane must
  // hold the newest text by itself (`document-pane.spec.ts`), for no save would stop an older one.
  it('saves without a conflict after a rename to another type and back', async () => {
    const { docs, id } = await opened();
    await docs.renameDocument(id, 'a.txt');
    type(docs, 'a.txt', 'one two');
    await docs.renameDocument(id, 'a.md');
    expect(entryOf(docs, 'a.md')).toMatchObject({ contentVersion: 1, isDirty: false, document: { content: 'one two' } });
    type(docs, 'a.md', 'one two three');
    await docs.saveDocument(id);
    expect(entryOf(docs, 'a.md')).toMatchObject({ inConflict: false, isDirty: false });
    expect(shelf.files.get('a.md')!.content).toBe('one two three');
  });

  it('deletes without writing, and brings a neighbour forward', async () => {
    const { docs, id } = await opened();
    shelf.put('b.md', 'bee');
    await docs.openDocument({ filePath: 'b.md' });
    docs.setFocusedDoc(id);
    type(docs, 'a.md', 'one two');
    await docs.deleteDocument(id);
    expect(shelf.of('write-document')).toEqual([]);
    expect(docs.focusedDocId()).toBe('doc:b.md');
    expect(heard.at(-1)).toEqual({ id: 'deleted' });
  });

  it('says why a rename was refused, and takes that down once one succeeds (#884)', async () => {
    const { docs, id } = await opened();
    shelf.refusals.set('rename-document', jsonResponse({ error: 'A file named b.md already exists.' }, 409));
    await docs.renameDocument(id, 'b.md');
    expect(error.mock.calls).toEqual([['A file named b.md already exists.', { id: expect.any(String) }]]);
    expect(entryOf(docs, 'a.md').document).toMatchObject({ filePath: 'a.md', displayTitle: 'a.md' });
    expect(dismiss).not.toHaveBeenCalled();

    shelf.refusals.clear();
    await docs.renameDocument(id, 'c.md');
    expect(entryOf(docs, 'c.md')).toBeDefined();
    expect(dismiss).toHaveBeenCalledWith(error.mock.calls[0]![1].id);
  });

  it('writes what is typed during a refused rename to the old path (#884)', async () => {
    const { docs, id } = await opened();
    shelf.refusals.set('rename-document', jsonResponse({ error: 'A file named b.md already exists.' }, 409));
    const release = shelf.hold('rename-document');
    const renaming = docs.renameDocument(id, 'b.md');
    await vi.waitFor(() => expect(shelf.of('rename-document')).toHaveLength(1));
    type(docs, 'a.md', 'one two');
    const saving = docs.saveDocument(id);
    release();
    await Promise.all([renaming, saving]);
    expect(shelf.files.get('a.md')!.content).toBe('one two');
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('says why a delete was refused, and keeps the document open (#884)', async () => {
    const { docs, id } = await opened();
    shelf.refusals.set('delete-document', jsonResponse({ error: 'The file is locked.' }, 423));
    await docs.deleteDocument(id);
    expect(error.mock.calls).toEqual([['The file is locked.', { id: expect.any(String) }]]);
    expect(entryOf(docs, 'a.md')).toBeDefined();
    expect(docs.documentMode()).toBe('split');

    shelf.refusals.clear();
    await docs.deleteDocument(id);
    expect(docs.openDocs()).toEqual([]);
    expect(dismiss).toHaveBeenCalledWith(error.mock.calls[0]![1].id);
  });

  it('still autosaves unsaved text after a refused delete (#884)', async () => {
    vi.useFakeTimers();
    const { docs, id } = await opened();
    type(docs, 'a.md', 'one two');
    shelf.refusals.set('delete-document', jsonResponse({ error: 'The file is locked.' }, 423));
    await docs.deleteDocument(id);
    expect(shelf.of('write-document')).toEqual([]);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(shelf.files.get('a.md')!.content).toBe('one two');
    expect(entryOf(docs, 'a.md').isDirty).toBe(false);
  });
});

describe('a document written elsewhere', () => {
  it('is shown again when nothing is unsaved, and only when its text differs', async () => {
    const { docs } = await opened();
    const { contentVersion } = entryOf(docs, 'a.md');
    await docs.handleLLMEditEnd();
    expect(entryOf(docs, 'a.md').contentVersion).toBe(contentVersion);
    shelf.put('a.md', 'one, amended');
    await docs.handleLLMEditEnd();
    expect(entryOf(docs, 'a.md')).toMatchObject({ contentVersion: contentVersion + 1, isDirty: false, document: { content: 'one, amended', mtime: 2 } });
  });

  it('is not read over unsaved text', async () => {
    const { docs } = await opened();
    type(docs, 'a.md', 'one of mine');
    shelf.put('a.md', 'one, amended');
    await docs.handleLLMEditEnd();
    expect(entryOf(docs, 'a.md')).toMatchObject({ isDirty: true, document: { content: 'one of mine' } });
    expect(shelf.of('read-document')).toEqual([]);
  });

  it('is not shown over text typed, or saved, while it was being read', async () => {
    const { docs, id } = await opened();
    shelf.put('a.md', 'one, amended');
    const release = shelf.hold('read-document');
    const reading = docs.handleLLMEditEnd();
    await vi.waitFor(() => expect(shelf.of('read-document')).toHaveLength(1));
    type(docs, 'a.md', 'one of mine');
    release();
    await reading;
    expect(entryOf(docs, 'a.md').document.content).toBe('one of mine');

    // The save finds the store changed: nothing is written, and nothing more is until a version is chosen.
    expect(await docs.saveDocument(id)).toBe(false);
    expect(entryOf(docs, 'a.md')).toMatchObject({ isDirty: true, inConflict: true, document: { content: 'one of mine', mtime: 2 } });
    docs.flushSave(id);
    await docs.closeDocument(id);
    expect(error).toHaveBeenLastCalledWith(CONFLICT_HELD_MESSAGE, { id: expect.any(String) });
    expect(await docs.settleAll()).toBe(id);
    expect(shelf.files.get('a.md')!.content).toBe('one, amended');
    expect(shelf.of('write-document')).toHaveLength(1);
    await docs.resolveConflict(id, 'mine');
    expect(shelf.files.get('a.md')!.content).toBe('one of mine');
    expect(entryOf(docs, 'a.md')).toMatchObject({ isDirty: false, inConflict: false });
    expect(await docs.settleAll()).toBeNull();

    const late = shelf.hold('read-document');
    const again = docs.handleLLMEditEnd();
    await vi.waitFor(() => expect(shelf.of('read-document')).toHaveLength(3));
    type(docs, 'a.md', 'one of mine, twice');
    await docs.saveDocument(id);
    late();
    await again;
    expect(entryOf(docs, 'a.md').document.content).toBe('one of mine, twice');
  });

  it('is taken, or kept beside a copy of mine that the Librarian announces', async () => {
    const { docs, id } = await opened();
    for (const choice of ['theirs', 'both'] as const) {
      type(docs, 'a.md', `mine, ${choice}`);
      shelf.put('a.md', `amended, ${choice}`);
      expect(await docs.saveDocument(id)).toBe(false);
      await docs.resolveConflict(id, choice);
      expect(entryOf(docs, 'a.md')).toMatchObject({ isDirty: false, inConflict: false, document: { content: `amended, ${choice}` } });
      expect(shelf.files.get('a.md')!.content).toBe(`amended, ${choice}`);
    }
    expect([...shelf.files.keys()]).toEqual(['a.md', 'a (my copy).md']);
    expect(shelf.files.get('a (my copy).md')!.content).toBe('mine, both');
    expect(success).toHaveBeenCalledExactlyOnceWith(conflictCopiedMessage('a (my copy).md'));
    expect(heard.at(-1)).toEqual({ id: 'saved' });
  });

  it('gives way to mine even where mine is the text it opened with, and the Librarian says what was replaced', async () => {
    const { docs, id } = await opened();
    type(docs, 'a.md', 'one of mine');
    shelf.put('a.md', 'written by the other');
    expect(await docs.saveDocument(id)).toBe(false);
    type(docs, 'a.md', 'one');
    await docs.resolveConflict(id, 'mine');
    expect(shelf.files.get('a.md')!.content).toBe('one');
    expect(shelf.of('write-document').at(-1)).toMatchObject({ content: 'one', mtime: 2, diffContent: expect.stringContaining('written by the other') });
    expect(entryOf(docs, 'a.md')).toMatchObject({ isDirty: false, inConflict: false, document: { mtime: 3 } });
  });

  it('is followed when a character moves it, even with text unsaved', async () => {
    const { docs, id } = await opened();
    type(docs, 'a.md', 'one two');
    shelf.files.set('moved/a.md', shelf.files.get('a.md')!);
    shelf.files.delete('a.md');
    Object.assign(shelf.open[0]!, { filePath: 'moved/a.md' });
    await docs.reloadFromServer();
    expect(await docs.saveDocument(id)).toBe(true);
    expect(shelf.files.has('a.md')).toBe(false);
    expect(shelf.files.get('moved/a.md')!.content).toBe('one two');
  });
});

describe('what the server says is open', () => {
  it('restores the open documents once the chat is read, the last in front', async () => {
    shelf.put('a.md', 'one');
    shelf.put('b.md', 'bee');
    shelf.open = ['a.md', 'b.md'].map((filePath) => ({ id: `doc:${filePath}`, filePath, scope: 'project', displayTitle: filePath }));
    const docs = connected();
    chat.set({ documentMode: 'split' });
    TestBed.tick();
    await vi.waitFor(() => expect(docs.focusedDocId()).toBe('doc:b.md'));
    expect(docs.openDocs().map((entry) => entry.document.content)).toEqual(['one', 'bee']);
    expect(docs.documentActive()).toBe(true);
  });

  it('saves a dirty document before a server-side close takes it down (#261)', async () => {
    const { docs } = await opened();
    type(docs, 'a.md', 'one two');
    shelf.open = [];
    await docs.reloadFromServer();
    expect(shelf.files.get('a.md')!.content).toBe('one two');
    expect(docs.openDocs()).toEqual([]);
  });

  it('keeps a server-closed document open when its save is refused, and the mode with it (#261)', async () => {
    const { docs } = await opened();
    chat.set({ documentMode: 'split' });
    TestBed.tick();
    await vi.waitFor(() => expect(shelf.of('open-documents')).toHaveLength(1));
    type(docs, 'a.md', 'one two');
    shelf.refusals.set('write-document', jsonResponse({ error: 'Sealed.' }, 403));
    chat.set({ documentMode: 'normal' });
    TestBed.tick();
    await vi.waitFor(() => expect(error).toHaveBeenLastCalledWith(UNSAVED_EDITS_MESSAGE));
    expect(entryOf(docs, 'a.md').document.content).toBe('one two');
    expect(docs.documentMode()).toBe('split');
  });

  it('is not read while a change of this page\'s own is still being saved', async () => {
    const { docs } = await opened();
    shelf.put('b.md', 'bee');
    const release = shelf.hold('open-document');
    const opening = docs.openDocument({ filePath: 'b.md' });
    const reads = shelf.of('open-documents').length;
    const reloading = docs.reloadFromServer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // A read now could be from before the open was saved.
    expect(shelf.of('open-documents')).toHaveLength(reads);
    release();
    await Promise.all([opening, reloading]);
    expect(shelf.of('open-documents').length).toBeGreaterThan(reads);
    expect(docs.openDocs().map((entry) => entry.document.filePath)).toEqual(['a.md', 'b.md']);
  });

  it('is read once at a time, and once more for every call made meanwhile', async () => {
    const { docs } = await opened();
    const reads = shelf.of('open-documents').length;
    const release = shelf.hold('open-documents');
    const first = docs.reloadFromServer();
    await vi.waitFor(() => expect(shelf.of('open-documents')).toHaveLength(reads + 1));
    // Closed on the server while the first read is out; three hints arrive.
    shelf.open = [];
    const later = [docs.reloadFromServer(), docs.reloadFromServer(), docs.reloadFromServer()];
    release();
    await Promise.all([first, ...later]);
    expect(shelf.of('open-documents')).toHaveLength(reads + 2);
    // The older answer, which still had the document, is not what stays.
    expect(docs.openDocs()).toEqual([]);
  });

  it('opens and brings forward a document opened in this chat from elsewhere', async () => {
    const docs = connected();
    shelf.put('a.md', 'one');
    shelf.open = [{ id: 'doc:a.md', filePath: 'a.md', scope: 'project', displayTitle: 'a.md' }];
    window.dispatchEvent(new CustomEvent('qtap-document-opened', { detail: { chatId: 'another', chatDocumentId: 'x' } }));
    expect(shelf.calls).toEqual([]);
    expect(docs.documentMode()).toBe('normal');
    window.dispatchEvent(new CustomEvent('qtap-document-opened', { detail: { chatId: 'chat-1', chatDocumentId: 'doc:a.md', mode: 'split' } }));
    await vi.waitFor(() => expect(docs.activeDocument()?.content).toBe('one'));
    // Without waiting for the chat to be read again.
    await vi.waitFor(() => expect(docs.documentMode()).toBe('split'));
  });
});

describe("a character's doc_focus", () => {
  it('goes to the document it names, brings it forward, and is cleared', async () => {
    const { docs, id } = await opened();
    shelf.put('b.md', 'bee');
    await docs.openDocument({ filePath: 'b.md' });
    docs.handleDocFocus({ filePath: 'a.md', anchor: 'one' });
    expect(docs.focusedDocId()).toBe(id);
    expect(entryOf(docs, 'a.md').focusRequest).toMatchObject({ anchor: 'one' });
    docs.setDocAttentionTop(id, 40);
    docs.clearDocFocusRequest(id);
    expect(entryOf(docs, 'a.md')).toMatchObject({ focusRequest: null, attentionTop: 40 });
    docs.handleDocFocus({ filePath: 'a.md', clear_focus: true });
    expect(entryOf(docs, 'a.md').attentionTop).toBeNull();
  });
});
