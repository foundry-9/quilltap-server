import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { queryKeys } from '@/lib/query/keys';

import { clearBody, pressKey } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { CHAT_ID, SalonServer, button, message, type SalonRequest } from '../salon/testing';
import { dialog, field, openKeptSalon, type, words } from './testing';

const CHAT = `/api/v1/chats/${CHAT_ID}`;
const press = (name: string) => button(dialog()!, name).click();

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('renaming the chat', () => {
  const name = () => dialog()!.querySelector<HTMLInputElement>('#chat-title')!;
  async function open(chat: object = { isManuallyRenamed: true }, answers: Record<string, unknown> = {}) {
    const server = new SalonServer([], chat, answers);
    const salon = await openKeptSalon();
    void salon.host.dialogs.open('rename');
    await salon.until(() => expect(name().value).toBe('Tea at Four'));
    return { ...salon, server };
  }

  it('keeps the name written, and no longer names it by itself', async () => {
    const { server, session, until, toasts } = await open();
    type(name(), '  Tea at Five ');
    await until(() => expect(button(dialog()!, 'Save').disabled).toBe(false));
    pressKey('Enter', name());
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('PUT', CHAT)[0].body).toEqual({ chat: { title: 'Tea at Five', isManuallyRenamed: true } });
    expect(session.chat()).toMatchObject({ title: 'Tea at Five', isManuallyRenamed: true });
    expect(toasts.success).toHaveBeenCalledWith('Chat renamed');
  });

  it('is not undone by a read of the chat that was already under way', async () => {
    const { server, session, until } = await open();
    const before = server.chat;
    let release = (): void => {};
    let reads = 0;
    server.answers[`GET ${CHAT}`] = async () => {
      reads += 1;
      if (reads > 1) return { chat: { ...before, title: 'Tea at Five', isManuallyRenamed: true } };
      await new Promise<void>((resolve) => (release = resolve));
      return { chat: before };
    };
    const reading = session.data.fetchChat();
    type(name(), 'Tea at Five');
    await until(() => expect(button(dialog()!, 'Save').disabled).toBe(false));
    press('Save');
    await until(() => expect(dialog()).toBeNull());
    release();
    await reading;
    expect(session.chat()?.title).toBe('Tea at Five');
  });

  it('sends nothing when nothing changed, and is not taken for an empty name', async () => {
    const { server, until } = await open();
    type(name(), '   ');
    await until(() => expect(button(dialog()!, 'Save').disabled).toBe(true));
    type(name(), 'Tea at Four');
    await until(() => expect(button(dialog()!, 'Save').disabled).toBe(false));
    press('Save');
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('PUT', CHAT)).toEqual([]);
  });

  it('keeps what is typed when the chat is renamed meanwhile', async () => {
    const { session, until } = await open();
    type(name(), 'My own');
    session.data.chat.update((chat) => chat && { ...chat, title: 'A new title' });
    await until(() => expect(name().value).toBe('My own'));
  });

  it('asks before it drops a name not saved', async () => {
    const { until, confirm } = await open();
    type(name(), 'Half a na');
    await until(() => expect(name().value).toBe('Half a na'));
    confirm.mockResolvedValueOnce(false);
    pressKey('Escape', name());
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(name().value).toBe('Half a na');
  });

  it('names the chat at once when told to name it by itself, and goes back when it cannot', async () => {
    let refuse = true;
    const { session, until, toasts } = await open(undefined, {
      [`POST ${CHAT}?action=regenerate-title`]: () => (refuse ? jsonResponse({ error: 'No model is at home.' }, 502) : { title: 'The Long Tea' }),
    });
    const auto = () => dialog()!.querySelector<HTMLInputElement>('.qt-checkbox')!;
    auto().click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('No model is at home.'));
    await until(() => expect(auto().checked).toBe(false));
    refuse = false;
    auto().click();
    await until(() => expect(dialog()).toBeNull());
    expect(session.chat()).toMatchObject({ title: 'The Long Tea', isManuallyRenamed: false });
  });

  it('cannot be typed in while the chat names itself', async () => {
    await open({ isManuallyRenamed: false });
    expect(name().disabled).toBe(true);
    expect(words(dialog())).toContain('updated automatically');
    expect(words(dialog())).not.toContain('Save');
  });
});

describe('moving the chat to a project', () => {
  const projects = { 'GET /api/v1/projects': { projects: [{ id: 'p-1', name: 'Harbour Lights' }, { id: 'p-2', name: 'The Mill' }] } };
  const select = () => dialog()!.querySelector('select')!;

  it('moves it, and takes it out', async () => {
    const server = new SalonServer([], { projectId: 'p-1', projectName: 'Harbour Lights' } as object, projects);
    const { host, until, toasts } = await openKeptSalon();
    void host.dialogs.open('chat-project');
    await until(() => expect(select().value).toBe('p-1'));
    expect(words(dialog())).toContain('Currently in: Harbour Lights');
    type(select(), 'p-2');
    press('Save');
    await until(() => expect(dialog()).toBeNull());
    expect(toasts.success).toHaveBeenCalledWith('Chat moved to "The Mill"');
    void host.dialogs.open('chat-project');
    await until(() => expect(select().value).toBe('p-1'));
    type(select(), '');
    press('Save');
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Chat removed from project'));
    expect(server.asked('PUT', CHAT).map((r) => r.body)).toEqual([{ chat: { projectId: 'p-2' } }, { chat: { projectId: null } }]);
  });
});

describe('merging a conversation in', () => {
  const row = (id: string, title: string, names: string[], more: object = {}) => ({
    id,
    title,
    updatedAt: '2026-11-01T09:00:00.000Z',
    createdAt: '2026-11-01T09:00:00.000Z',
    participants: names.map((n) => ({ type: 'CHARACTER', status: 'active', character: { id: `character-${n}`, name: n } })),
    ...more,
  });
  const answers = {
    'GET /api/v1/chats?includeAutonomous=true': {
      chats: [
        row(CHAT_ID, 'Tea at Four', []),
        row('c-2', 'The Regatta', ['seat-percival', 'Lucasta', 'Orlando']),
        row('c-3', 'Only us', ['seat-ada']),
        row('c-4', 'A room', ['Nora'], { chatType: 'autonomous', runState: 'paused' }),
        row('c-5', 'Busy room', ['Bram'], { chatType: 'autonomous', runState: 'running' }),
      ],
    },
    'GET /api/v1/chats/c-2?action=outfit-summary': { summary: {} },
    'GET /api/v1/chats/c-4?action=outfit-summary': { summary: {} },
    [`POST ${CHAT}?action=merge-conversation`]: { merge: { mergedCharacterIds: ['character-Lucasta'] } },
  };
  const buttons = () => [...dialog()!.querySelectorAll<HTMLButtonElement>('button.w-full')];
  const rows = () => buttons().map((one) => words(one.querySelector('.font-semibold')));

  async function open() {
    const server = new SalonServer([], {}, answers);
    const salon = await openKeptSalon();
    void salon.host.dialogs.open('merge');
    await salon.until(() => expect(rows()).toEqual(['The Regatta', 'Only us', 'A room', 'Busy room']));
    return { ...salon, server };
  }

  it('finds a conversation or autonomous room by its title or its company', async () => {
    const { until } = await open();
    type(field(dialog()!, 'Search conversations'), 'orlan');
    await until(() => expect(rows()).toEqual(['The Regatta']));
    type(field(dialog()!, 'Search conversations'), 'nora');
    await until(() => expect(rows()).toEqual(['A room']));
    type(field(dialog()!, 'Search conversations'), 'nobody');
    await until(() => expect(words(dialog())).toContain('No matching conversations.'));
  });

  it('badges autonomous rooms, disables running ones, and leaves the default Salon list cache untouched', async () => {
    const { until } = await open();
    const listButtons = buttons();
    expect(words(listButtons[0])).not.toContain('Autonomous');
    expect(words(listButtons[2])).toContain('Autonomous');
    expect(listButtons[2].disabled).toBe(false);
    expect(words(listButtons[3])).toContain('Autonomous');
    expect(words(listButtons[3])).toContain('Running');
    expect(words(listButtons[3])).toContain('Pause or stop this room before merging it in.');
    expect(listButtons[3].disabled).toBe(true);

    const queryClient = TestBed.inject(QueryClient);
    expect(queryClient.getQueryData(queryKeys.chats.list({ includeAutonomous: true }))).toBeDefined();
    expect(queryClient.getQueryData(queryKeys.chats.list({ includeAutonomous: false }))).toBeUndefined();

    // A non-running room can be picked and configured just like an ordinary chat.
    listButtons[2].click();
    await until(() => expect(button(dialog()!, 'Merge In').disabled).toBe(false));
    expect(words(dialog())).toContain('Nora');
  });

  it('says when the conversations could not be read, and does not say there are none', async () => {
    let shut = true;
    new SalonServer([], {}, {
      ...answers,
      'GET /api/v1/chats?includeAutonomous=true': () =>
        (shut ? jsonResponse({ error: 'The ledger is shut.' }, 500) : answers['GET /api/v1/chats?includeAutonomous=true']),
    });
    const { host, until } = await openKeptSalon();
    void host.dialogs.open('merge');
    await until(() => expect(words(dialog()!.querySelector('.qt-alert-error p'))).toBe('The ledger is shut.'));
    expect(words(dialog())).not.toContain('No other conversations to merge in.');

    shut = false;
    press('Retry');
    await until(() => expect(rows()).toEqual(['The Regatta', 'Only us', 'A room', 'Busy room']));
  });

  it('brings only those who are not here, and only those chosen', async () => {
    const { server, until, toasts } = await open();
    dialog()!.querySelector<HTMLElement>('button.w-full')!.click();
    await until(() => expect(button(dialog()!, 'Merge In (2)').disabled).toBe(false));
    const joining = () => [...dialog()!.querySelectorAll<HTMLInputElement>('[aria-labelledby="merge-who-joins"] input')];
    expect(joining()).toHaveLength(2);
    joining()[1].click();
    await until(() => button(dialog()!, 'Merge In'));
    press('Merge In');
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('POST', `${CHAT}?action=merge-conversation`)[0].body).toMatchObject({ sourceChatId: 'c-2', characterIds: ['character-Lucasta'] });
    expect(toasts.success).toHaveBeenCalledWith('Merged 1 character from “The Regatta”');
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it('names whoever could not be seated, and says why', async () => {
    new SalonServer([], {}, { ...answers, [`POST ${CHAT}?action=merge-conversation`]: {
      merge: { mergedCharacterIds: ['character-Orlando'], notSeated: [{ characterId: 'character-Lucasta', reason: '"The Magpie" already belongs to someone in the room.' }] },
    } });
    const { host, until, toasts } = await openKeptSalon();
    void host.dialogs.open('merge');
    await until(() => expect(rows()).toContain('The Regatta'));
    dialog()!.querySelector<HTMLElement>('button.w-full')!.click();
    await until(() => expect(button(dialog()!, 'Merge In (2)').disabled).toBe(false));
    press('Merge In (2)');
    await until(() => expect(dialog()).toBeNull());
    expect(toasts.success).toHaveBeenCalledWith('Merged 1 character from “The Regatta”');
    expect(toasts.error).toHaveBeenCalledWith('Lucasta was not merged in: "The Magpie" already belongs to someone in the room.');
  });

  it('says so when everyone is here already', async () => {
    const { until } = await open();
    [...dialog()!.querySelectorAll<HTMLElement>('button.w-full')][1].click();
    await until(() => expect(words(dialog())).toContain('Everyone from that conversation is already here — nothing to merge.'));
    expect(button(dialog()!, 'Merge In').disabled).toBe(true);
    press('← Back');
    await until(() => expect(rows()).toHaveLength(4));
  });
});

describe('the chat gallery', () => {
  const entry = (id: string, more: object = {}) => ({
    id,
    filename: `${id}.png`,
    url: `/files/${id}.png`,
    mimeType: 'image/png',
    source: 'generated',
    createdAt: '2026-11-03T09:00:00.000Z',
    deletable: true,
    ...more,
  });
  const gallery = { entries: [entry('one', { messageId: 'm-1', characterName: 'Lucasta', linkSummary: { count: 2 } }), entry('two', { source: 'portrait', deletable: false })], counts: { generated: 1, portrait: 1 }, total: 2 };
  const viewer = () => document.querySelector<HTMLElement>('[data-qt-window-layer][role="dialog"]');

  it('enlarges a picture, says where it came from, and goes to its line', async () => {
    new SalonServer([message('m-1', 'ASSISTANT', 'Look.')], {}, { [`GET ${CHAT}?action=gallery`]: gallery });
    const { host, until } = await openKeptSalon();
    void host.dialogs.open('gallery');
    await until(() => expect(dialog()?.querySelectorAll('img')).toHaveLength(2));
    dialog()!.querySelector<HTMLElement>('[title="one.png"]')!.click();
    await until(() => expect(words(viewer())).toMatch(/one\.png.*Generated in this conversation · Lucasta · painted .+ · \[2 links\] · Jump to message/));
    button(viewer()!, 'Next image (Right Arrow)').click();
    await until(() => expect(words(viewer())).toContain('Standing portrait'));
    // Its own character's, so not this chat's to delete.
    expect(viewer()!.querySelector('[aria-label="Delete image permanently"]')).toBeNull();
    button(viewer()!, 'Previous image (Left Arrow)').click();
    await until(() => button(viewer()!, 'Jump to message'));
    button(viewer()!, 'Jump to message').click();
    await until(() => expect(dialog()).toBeNull());
    expect(host.reveal.reveal).toHaveBeenCalledWith('m-1');
  });

  it('files a picture in an album, the keys being that dialog’s while it is up', async () => {
    const server = new SalonServer([], {}, {
      [`GET ${CHAT}?action=gallery`]: gallery,
      [`GET ${CHAT}?action=photo-albums`]: { albums: [{ mountPointId: 'a', name: 'Ada Thimble', kind: 'character', isDefault: true }] },
      [`POST ${CHAT}?action=save-image`]: { data: { mountPoint: 'Ada Thimble', relativePath: 'photos/one.png' } },
    });
    const { host, until, toasts } = await openKeptSalon();
    void host.dialogs.open('gallery');
    await until(() => expect(dialog()?.querySelectorAll('img')).toHaveLength(2));
    dialog()!.querySelector<HTMLElement>('[title="one.png"]')!.click();
    await until(() => expect(viewer()).not.toBeNull());
    button(viewer()!, 'Save to a photo album').click();
    await until(() => expect(button(dialog()!, 'Save image').disabled).toBe(false));
    pressKey('ArrowRight', document.body);
    await until(() => expect(words(viewer())).toContain('one.png'));
    press('Save image');
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Saved to Ada Thimble'));
    expect(server.asked('POST', `${CHAT}?action=save-image`)[0].body).toEqual({ fileId: 'one', mountPointId: 'a' });
  });
});

describe('Search & Replace in the chat', () => {
  const PREVIEW = 'POST /api/v1/search-replace?action=preview';
  const EXECUTE = 'POST /api/v1/search-replace?action=execute';
  const found = { messageMatches: 3, memoryMatches: 1, affectedChats: 1, affectedMemories: 1 };
  const find = () => dialog()!.querySelector<HTMLInputElement>('#scoped-replace-find')!;

  async function open(answers: Record<string, unknown> = {}) {
    const server = new SalonServer([], {}, {
      'GET /api/v1/characters': { characters: [{ id: 'c-1', name: 'Lucasta', controlledBy: 'llm' }, { id: 'c-2', name: 'Ada', controlledBy: 'user' }] },
      [PREVIEW]: found,
      [EXECUTE]: { messagesUpdated: 3, memoriesUpdated: 1, chatsAffected: 1, errors: [] },
      ...answers,
    });
    const salon = await openKeptSalon();
    void salon.host.dialogs.open('search-replace');
    await salon.until(() => expect(find()).not.toBeNull());
    const reads = () => server.asked('GET', CHAT).filter((r) => r.path === CHAT).length;
    return { ...salon, server, reads };
  }
  const ready = (name: string) => () => expect(button(dialog()!, name).disabled).toBe(false);

  it('counts what it would change in this chat, and changes it only once told it is understood', async () => {
    const { server, reads, until } = await open();
    expect(button(dialog()!, 'Next').disabled).toBe(true);
    type(find(), 'mill');
    type(dialog()!.querySelector('#scoped-replace-with'), 'wharf');
    await until(ready('Next'));
    expect(words(dialog())).toContain('Messages:3 matches in 1 chat');
    expect(words(dialog())).toContain('Total:4 matches');
    press('Next');
    await until(() => expect(button(dialog()!, 'Replace All').disabled).toBe(true));
    expect(words(dialog())).toContain('"mill"');
    dialog()!.querySelector<HTMLInputElement>('.qt-checkbox')!.click();
    await until(ready('Replace All'));
    const before = reads();
    press('Replace All');
    await until(() => expect(words(dialog())).toContain('Successfully updated 4 items.'));
    const sent = server.requests.filter((r) => r.path.endsWith('action=execute'));
    expect(sent.map((r) => r.body)).toEqual([
      { scope: { type: 'chat', chatId: CHAT_ID }, searchText: 'mill', replaceText: 'wharf', includeMessages: true, includeMemories: true },
    ]);
    await until(() => expect(reads()).toBe(before + 1));
  });

  it('goes by no count but that of the words as they stand (#324)', async () => {
    const waiting: Array<(preview: object) => void> = [];
    const { server, until } = await open({ [PREVIEW]: () => new Promise((resolve) => waiting.push(resolve)) });
    type(find(), 'mil');
    await until(() => expect(waiting).toHaveLength(1));
    type(find(), 'mill');
    await until(() => expect(waiting).toHaveLength(2));
    waiting[0]({ ...found, messageMatches: 99 });
    await until(() => expect(words(dialog())).toContain('Searching...'));
    expect(button(dialog()!, 'Next').disabled).toBe(true);
    waiting[1](found);
    await until(ready('Next'));
    expect(words(dialog())).not.toContain('99');
    type(find(), 'mills');
    await until(() => expect(button(dialog()!, 'Next').disabled).toBe(true));
    expect(server.requests.filter((r) => r.path.endsWith('action=execute'))).toEqual([]);
  });

  it('looks in every chat of a character only once one is chosen', async () => {
    const { server, until } = await open();
    press('Back');
    await until(() => expect(words(dialog())).toContain('Current Chat'));
    expect(words(dialog())).toContain('Tea at Four');
    const [, character] = dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    character.click();
    // The old React dialog went on searching this chat here, with the other box
    // ticked.
    await until(() => expect(button(dialog()!, 'Next').disabled).toBe(true));
    await until(() => expect(field(dialog()!, 'Character').disabled).toBe(false));
    type(field(dialog()!, 'Character'), 'c-1');
    await until(ready('Next'));
    press('Next');
    await until(() => expect(find()).not.toBeNull());
    type(find(), 'mill');
    await until(() => expect((server.requests.at(-1)?.body as { scope?: object })?.scope).toEqual({ type: 'character', characterId: 'c-1' }));
  });

  it('reads the chat again after a replace that failed, since part of it may have been done', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { reads, until } = await open({ [EXECUTE]: () => jsonResponse({ error: 'The ink ran out.' }, 500) });
    type(find(), 'mill');
    await until(ready('Next'));
    press('Next');
    await until(() => button(dialog()!, 'Replace All'));
    dialog()!.querySelector<HTMLInputElement>('.qt-checkbox')!.click();
    await until(ready('Replace All'));
    const before = reads();
    press('Replace All');
    await until(() => expect(words(dialog())).toContain('Operation Failed'));
    expect(words(dialog())).toContain('The ink ran out.');
    await until(() => expect(reads()).toBe(before + 1));
  });
});

describe('the chat’s upkeep', () => {
  const MEMORIES = `/api/v1/memories?chatId=${CHAT_ID}`;

  it('counts the memories afresh before it asks to delete them, and says what was kept', async () => {
    let count = 0;
    new SalonServer([], {}, { [`GET ${MEMORIES}`]: () => ({ memoryCount: count }), [`DELETE ${MEMORIES}`]: { deletedCount: 5, sparedCount: 2 } });
    const { host, session, toasts, confirm } = await openKeptSalon();
    await host.upkeep.deleteMemories();
    expect(toasts.error).toHaveBeenCalledWith('This chat has no memories to delete');
    expect(confirm).not.toHaveBeenCalled();
    count = 7;
    await host.upkeep.deleteMemories();
    expect(confirm.mock.calls[0][0].body).toContain('(7 on record)');
    expect(toasts.success).toHaveBeenCalledWith('Deleted 5 memories; kept 2 hand-written, archived or digest entries');
    expect(session.data.chatMemoryCount()).toBe(2);
  });

  it('says why the memories were not deleted', async () => {
    new SalonServer([], {}, { [`GET ${MEMORIES}`]: { memoryCount: 1 }, [`DELETE ${MEMORIES}`]: () => jsonResponse({ error: 'The Book is locked.' }, 423) });
    const { host, toasts } = await openKeptSalon();
    await host.upkeep.deleteMemories();
    expect(toasts.error).toHaveBeenCalledWith('Failed to delete memories: The Book is locked.');
  });

  it('starts the summary over only when the operator is sure', async () => {
    const url = `${CHAT}?action=rebuild-summary`;
    let answer: (request: SalonRequest) => unknown = () => ({});
    const server = new SalonServer([], {}, { [`POST ${url}`]: (request: SalonRequest) => answer(request) });
    const { host, toasts, confirm } = await openKeptSalon();
    confirm.mockResolvedValueOnce(false);
    await host.upkeep.rebuildSummary();
    expect(server.asked('POST', url)).toEqual([]);
    await host.upkeep.rebuildSummary();
    expect(toasts.success).toHaveBeenCalledWith('Summary cleared — the Librarian is rebuilding it.');
    answer = () => jsonResponse({ error: 'The Librarian is out.' }, 503);
    await host.upkeep.rebuildSummary();
    expect(toasts.error).toHaveBeenCalledWith('Failed to rebuild the summary: The Librarian is out.');
  });

  it('exports the chat and its transcript under the server’s names', async () => {
    new SalonServer();
    const { host } = await openKeptSalon();
    const asked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      asked.push(this.getAttribute('href') ?? '');
    });
    host.upkeep.exportChat();
    host.upkeep.exportMarkdown();
    expect(asked).toEqual([`${CHAT}?action=export`, `${CHAT}?action=export-markdown`]);
  });
});
