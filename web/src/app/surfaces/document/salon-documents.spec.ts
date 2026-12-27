/** Document Mode as the Salon mounts it: what a character does to the documents, their keys, and the pieces in the Salon's slots. */

import { signal } from '@angular/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { standInForTheBrowser } from '../../editor/pin/lexical-driver';
import { clearBody, pressKey } from '../../testing/dom';
import { fakeSession } from '../../testing/workspace';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import type { SalonSession } from '../salon/salon-session';
import { CHAT_ID, HeldTurn, SalonServer, button, openSalon } from '../salon/testing';
import { SalonView } from '../salon/view';
import { ChatDocuments } from './chat-documents';

const CHAT = `/api/v1/chats/${CHAT_ID}`;
const LEDGER = { id: 'doc-1', filePath: 'ledger.md', scope: 'general', displayTitle: 'ledger.md' };

/** The chat in the workspace's front tab, with the ledger open beside it or not. */
async function open({ documents = [LEDGER], documentMode = 'split', chat = {}, answers = {} }: { documents?: object[]; documentMode?: string; chat?: object; answers?: Record<string, unknown> } = {}) {
  const server = new SalonServer([], { documentMode, ...chat } as object, {
    [`POST ${CHAT}?action=open-documents`]: { documents },
    [`POST ${CHAT}?action=read-document`]: { content: 'As it was.', mtime: 1 },
    ...answers,
  });
  const tab = signal({ id: '', kind: 'salon', payload: { chatId: CHAT_ID }, title: 'Chat', icon: 'chat' });
  const ref = { id: '', tab, visible: signal(true) };
  const view = await openSalon(SalonView as unknown as new () => { session: SalonSession }, [
    fakeSession().provider,
    {
      provide: WorkspaceTabRef,
      useFactory: (workspace: WorkspaceService) => {
        ref.id ||= workspace.openTab('salon', { chatId: CHAT_ID });
        return ref;
      },
      deps: [WorkspaceService],
    },
  ]);
  const docs = view.fixture.debugElement.injector.get(ChatDocuments);
  await view.until(() => expect(docs.openDocs()).toHaveLength(documentMode === 'normal' ? 0 : documents.length));
  return { ...view, server, docs };
}

/** The dialog in front. The LLM Inspector is a dialog too, and stays drawn while it is shut, parked and inert. */
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:not([inert])');

const landed = (session: SalonSession, name: string, success = true, result: unknown = {}) =>
  session.tools.settled({ kind: 'toolResult', name, success, result } as never);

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

describe('the documents beside a chat', () => {
  it('are read again after a tool that opens, writes, moves or deletes one, and after no other', async () => {
    const { session, docs } = await open();
    const reload = vi.spyOn(docs, 'reloadFromServer').mockResolvedValue();
    for (const name of ['doc_open_document', 'doc_write_file', 'doc_move_file', 'doc_move_folder', 'doc_delete_file', 'doc_delete_blob', 'doc_delete_folder']) landed(session, name);
    expect(reload).toHaveBeenCalledTimes(7);
    landed(session, 'doc_read_file');
    landed(session, 'doc_move_file', false);
    expect(reload).toHaveBeenCalledTimes(7);
  });

  it('are taken down when the server says the chat’s open documents changed, while others stay open (#1151, #1153)', async () => {
    const other = { ...LEDGER, id: 'doc-2', filePath: 'tides.md', displayTitle: 'tides.md' };
    const { session, docs, server, realtime, until } = await open({ documents: [LEDGER, other] });
    const reload = vi.spyOn(docs, 'reloadFromServer');
    server.answers[`POST ${CHAT}?action=open-documents`] = { documents: [LEDGER] };
    // A Librarian note is not what says so: a scenario deleted on its own page posts none.
    const note = { id: 'n1', role: 'ASSISTANT', content: 'Gone.', createdAt: new Date().toISOString(), systemSender: 'librarian', systemKind: 'deleted-by-user' };
    session.data.setMessages((rows) => [...rows, note] as typeof rows);
    realtime.hint('chats');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reload).not.toHaveBeenCalled();
    realtime.hint('chatDocuments');
    await until(() => expect(docs.openDocs().map((entry) => entry.document.id)).toEqual(['doc-1']));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keep one that was opened here while a read that the server’s hint began was on its way', async () => {
    const { docs, server, realtime } = await open({
      documents: [],
      answers: { [`POST ${CHAT}?action=open-document`]: { document: LEDGER, content: 'As it was.', mtime: 1 } },
    });
    let release = (): void => {};
    let reads = 0;
    server.answers[`POST ${CHAT}?action=open-documents`] = async () => {
      reads += 1;
      if (reads > 1) return { documents: [LEDGER] };
      await new Promise<void>((resolve) => (release = resolve));
      return { documents: [] };
    };
    realtime.hint('chatDocuments');
    await vi.waitFor(() => expect(reads).toBe(1));
    await docs.openDocument({ filePath: 'ledger.md', scope: 'general' });
    release();
    await vi.waitFor(() => expect(reads).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(docs.openDocs().map((entry) => entry.document.filePath)).toEqual(['ledger.md']);
  });

  it('follow a character’s doc_focus', async () => {
    const { session, docs } = await open();
    const focus = vi.spyOn(docs, 'handleDocFocus');
    landed(session, 'doc_focus', true, { file_path: 'ledger.md', anchor: 'As it was.' });
    expect(focus).toHaveBeenCalledWith({ file_path: 'ledger.md', anchor: 'As it was.' });
  });

  it('are read again when a turn ends, once', async () => {
    const turn = new HeldTurn();
    const { session, docs, until } = await open({ answers: { [`POST /api/v1/messages?chatId=${CHAT_ID}`]: turn.response } });
    const ended = vi.spyOn(docs, 'handleLLMEditEnd');
    session.composer.setText('Amend it, please.');
    session.sendComposer(false);
    await until(() => expect(session.streams.responding()).toBe(true));
    expect(ended).not.toHaveBeenCalled();
    turn.frame({ kind: 'done', outcome: 'finished', messageId: 'r', usage: null, cacheUsage: null, attachmentResults: null, toolsExecuted: false });
    turn.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
    await until(() => expect(ended).toHaveBeenCalledTimes(1));
  });

  it('stay open when a read of the chat that set out before one was opened comes after it', async () => {
    const { session, docs, server } = await open({
      documents: [],
      answers: { [`POST ${CHAT}?action=open-document`]: { document: LEDGER, content: 'As it was.', mtime: 1 } },
    });
    const before = { ...server.chat, documentMode: 'normal' };
    const opened = { ...server.chat, documentMode: 'split' };
    let release = (): void => {};
    let reads = 0;
    server.answers[`GET ${CHAT}`] = async () => {
      reads += 1;
      if (reads > 1) return { chat: opened };
      await new Promise<void>((resolve) => (release = resolve));
      return { chat: before };
    };
    server.answers[`POST ${CHAT}?action=open-documents`] = { documents: [LEDGER] };
    const late = session.data.fetchChat();
    await vi.waitFor(() => expect(reads).toBe(1));
    await docs.openDocument({ filePath: 'ledger.md', scope: 'general' });
    release();
    await late;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(docs.openDocs().map((entry) => entry.document.filePath)).toEqual(['ledger.md']);
    expect(session.chat()?.documentMode).toBe('split');
  });

  it('put the Librarian’s word of an open in the transcript, once', async () => {
    const librarianMessage = { id: 'said', role: 'ASSISTANT', content: 'The ledger is open.', createdAt: new Date().toISOString(), systemSender: 'librarian' };
    const { session, docs } = await open({ documents: [], answers: { [`POST ${CHAT}?action=open-document`]: { document: LEDGER, content: '', mtime: 1, librarianMessage } } });
    await docs.openDocument({ filePath: 'ledger.md', scope: 'general' });
    await docs.openDocument({ filePath: 'ledger.md', scope: 'general' });
    expect(session.messages().filter((message) => message.id === 'said')).toHaveLength(1);
  });

  it('answer the keys: the picker with none open, closed with one', async () => {
    const key = () => pressKey('D', document.body, { code: 'KeyD', ctrlKey: true, shiftKey: true });
    const none = await open({ documentMode: 'normal' });
    key();
    await none.until(() => expect(dialog()?.textContent).toContain('Open Document'));
    none.fixture.destroy();
    clearBody();
    const one = await open();
    const close = vi.spyOn(one.docs, 'closeDocument').mockResolvedValue();
    key();
    expect(close).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it('go between split and focus by their keys, and Escape leaves focus only', async () => {
    const { docs } = await open();
    const focus = () => pressKey('F', document.body, { code: 'KeyF', ctrlKey: true, shiftKey: true });
    pressKey('Escape', document.body);
    expect(docs.documentMode()).toBe('split');
    focus();
    expect(docs.documentMode()).toBe('focus');
    pressKey('Escape', document.body);
    expect(docs.documentMode()).toBe('split');
  });

  it('change what the composer’s button is called', async () => {
    const { element, docs, until } = await open();
    await until(() => expect(button(element, 'Open another document')).toBeTruthy());
    await docs.closeDocument();
    await until(() => expect(button(element, 'Open document')).toBeTruthy());
  });
});

describe('the pieces in the Salon’s slots', () => {
  it('format the composer’s source, which is what is sent', async () => {
    const { element, session, until } = await open({ documentMode: 'normal', chat: { documentEditingMode: true } });
    session.composer.setText('Pears');
    await until(() => expect(button(element, 'Edit markdown source')).toBeTruthy());
    button(element, 'Edit markdown source').click();
    await until(() => expect(element.querySelector<HTMLTextAreaElement>('.qt-chat-composer textarea')?.value).toBe('Pears'));
    element.querySelector<HTMLTextAreaElement>('.qt-chat-composer textarea')!.select();
    element.querySelector<HTMLButtonElement>('.qt-formatting-button-bold')!.click();
    expect(session.composer.text()).toBe('**Pears**');
    await until(() => expect(button(element, 'Switch to rich text editor')).toBeTruthy());
    button(element, 'Switch to rich text editor').click();
    await until(() => expect(element.querySelector('.qt-chat-composer strong, .qt-chat-composer b')?.textContent).toBe('Pears'));
    expect(session.composer.text()).toBe('**Pears**');
  });

  it('ask about a file the project already has, and go when it is settled', async () => {
    const clash = { duplicate: true, conflictType: 'filename', existingFile: { id: 'old', filename: 'map.png', size: 1, createdAt: '2026-12-01T00:00:00Z', sha256: '' }, newFile: { filename: 'map.png', size: 2, sha256: '' } };
    let asked = 0;
    const { session, until } = await open({
      documentMode: 'normal',
      answers: { [`POST ${CHAT}/files`]: () => ((asked += 1) === 1 ? clash : { file: { id: 'new', filename: 'map (1).png', filepath: '/x', mimeType: 'image/png', url: '/x' } }) },
    });
    await session.composer.attachChosen(new File(['x'], 'map.png'));
    await until(() => expect(dialog()?.textContent).toContain('File Already Exists'));
    button(dialog()!, 'Keep Both').click();
    await until(() => expect(dialog()).toBeNull());
    expect(session.composer.attachedFiles().map((file) => file.filename)).toEqual(['map (1).png']);
  });
});
