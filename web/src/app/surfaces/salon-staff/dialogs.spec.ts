import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { standInForTheBrowser } from '../../editor/pin/lexical-driver';
import { RichEditor } from '../../editor/rich-editor';
import { clearBody, pressKey } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { ledgerRow } from '../disguises/disguise-fixtures';
import { DISGUISE_OVERLAY } from '../disguises/disguise-overlay';
import { SalonDialogs, SalonDialogsOutlet } from '../salon/salon-dialogs';
import { SALON_PIECE_PROVIDERS } from '../salon/salon-pieces';
import type { SalonDialogId } from '../salon/salon-places';
import { SALON_PROVIDERS, SalonSession } from '../salon/salon-session';
import { CHAT_ID, HeldTurn, SalonServer, button, connectSession, openSalon, seat } from '../salon/testing';
import { PendingInformChips } from './pending-inform-chips';

@Component({
  selector: 'qt-dialogs-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PendingInformChips, SalonDialogsOutlet],
  template: `<qt-pending-inform-chips /><qt-salon-dialogs />`,
  providers: [
    ...SALON_PROVIDERS,
    ...SALON_PIECE_PROVIDERS,
    { provide: DISGUISE_OVERLAY, useFactory: () => inject(SalonSession).disguises },
  ],
})
class DialogsSalon {
  readonly session = connectSession();
  readonly dialogs = inject(SalonDialogs);
}

const participants = [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow', 'llm', { status: 'silent' })];
const row = (id: string, name: string, more: object = {}) => ({ id, name, title: null, controlledBy: 'llm', systemPrompts: [], defaultImage: null, ...more });
const CHARACTERS = 'GET /api/v1/characters';
const PROFILES = 'GET /api/v1/connection-profiles';
const action = (name: string) => `POST /api/v1/chats/${CHAT_ID}?action=${name}`;

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

async function open(id: SalonDialogId, answers: Record<string, unknown> = {}, payload?: unknown, chat: object = {}) {
  const server = new SalonServer([], { participants, ...chat } as object, answers);
  const salon = await openSalon(DialogsSalon);
  void salon.host.dialogs.open(id, payload);
  await salon.until(() => expect(dialog()).not.toBeNull());
  /** Writes in the dialog's rich editor, as a person's typing would. */
  const write = async (text: string, which = 0) => {
    const editor = () => findEditors(salon.fixture.debugElement)[which]!;
    await salon.until(() => expect(editor()).toBeDefined());
    editor().setMarkdown(text);
    editor().changed.emit(true);
    await salon.until(() => {});
  };
  return { ...salon, server, write };
}

function findEditors(root: { queryAll: (match: (node: { componentInstance: unknown }) => boolean) => Array<{ componentInstance: unknown }> }): RichEditor[] {
  return root.queryAll((node) => node.componentInstance instanceof RichEditor && !!node.componentInstance).map((node) => node.componentInstance as RichEditor).filter((editor, at, all) => all.indexOf(editor) === at);
}

const select = (id: string) => document.querySelector<HTMLSelectElement>(`#${id}`)!;
const choose = (id: string, value: string) => {
  select(id).value = value;
  select(id).dispatchEvent(new Event('change'));
};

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

describe('a whisper', () => {
  const to = { participantId: 'seat-percival' };
  const field = () => dialog()!.querySelector('textarea')!;
  const type = (text: string) => {
    field().value = text;
    field().dispatchEvent(new Event('input'));
  };

  it('goes on Enter, closes at once, and has the chat read when the answer has come', async () => {
    const held = new HeldTurn();
    const { server, until } = await open('whisper', { [`POST /api/v1/chats/${CHAT_ID}/messages`]: () => held.response }, to);
    expect(dialog()!.textContent).toContain('This message will only be visible to you and Percival Quoin.');
    type(' Behind the clock. ');
    pressKey('Enter', field(), { shiftKey: true });
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}/messages`)).toHaveLength(0);
    const reads = () => server.asked('GET', `/api/v1/chats/${CHAT_ID}`).filter((asked) => asked.path === `/api/v1/chats/${CHAT_ID}`).length;
    const before = reads();
    pressKey('Enter', field());
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}/messages`)[0]!.body).toEqual({ content: 'Behind the clock.', targetParticipantIds: ['seat-percival'] });
    expect(reads()).toBe(before);
    held.end();
    await vi.waitFor(() => expect(reads()).toBe(before + 1));
  });

  it('says so when the answer fails after it was taken', async () => {
    const held = new HeldTurn();
    const { toasts, until } = await open('whisper', { [`POST /api/v1/chats/${CHAT_ID}/messages`]: () => held.response }, to);
    type('Behind the clock.');
    await until(() => button(dialog()!, 'Whisper').click());
    await until(() => expect(dialog()).toBeNull());
    held.frame({ kind: 'error', message: 'The line is down', errorType: 'provider', details: 'no carrier', userMessagePersisted: true });
    held.end();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The whisper reached Percival Quoin, but no answer came back. The line is down: no carrier'));
  });

  it('stays, words and all, when it does not go through', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { toasts, until } = await open('whisper', { [`POST /api/v1/chats/${CHAT_ID}/messages`]: () => jsonResponse({}, 500) }, to);
    type('Behind the clock.');
    await until(() => button(dialog()!, 'Whisper').click());
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The whisper to Percival Quoin did not go through.'));
    expect(field().value).toBe('Behind the clock.');
  });
});

describe('a note to the cast', () => {
  it('offers the seats a model plays, and goes to everyone unless some are ticked', async () => {
    const { server, toasts, until, write } = await open('inform');
    expect(dialog()!.textContent).not.toContain('Ada Thimble');
    expect(dialog()!.textContent).toContain('(silent)');
    expect(button(dialog()!, 'Everyone').getAttribute('aria-pressed')).toBe('true');
    expect(button(dialog()!, 'Inform').disabled).toBe(true);
    await write('You hear a carriage.');
    button(dialog()!, 'Percival Quoin').click();
    await until(() => expect(button(dialog()!, 'Everyone').getAttribute('aria-pressed')).toBe('false'));
    button(dialog()!, 'Inform').click();
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('POST', action('inform').slice(5))[0]!.body).toEqual({ contentMarkdown: 'You hear a carriage.', targetParticipantIds: ['seat-percival'], permanent: false });
    expect(toasts.success).toHaveBeenCalledWith('Informed Percival Quoin');
  });

  it('stands until withdrawn when asked to, and keeps the words when refused', async () => {
    const { server, toasts, until, write } = await open('inform', { [action('inform')]: () => jsonResponse({ error: 'Not now.' }, 400) });
    await write('It is Tuesday.');
    dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await until(() => expect(dialog()!.textContent).toContain('until you withdraw it.'));
    button(dialog()!, 'Inform').click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('Not now.'));
    expect(dialog()!.textContent).toContain('It is Tuesday.');
    server.answers[action('inform')] = {};
    await until(() => button(dialog()!, 'Inform').click());
    await until(() => expect(toasts.success).toHaveBeenCalledWith('A standing note for the company, for the rest of this chat'));
    expect(server.asked('POST', action('inform').slice(5)).at(-1)!.body).toMatchObject({ targetParticipantIds: null, permanent: true });
  });

  it('is not thrown away by an Escape: it asks, and Cancel does not', async () => {
    const { confirm, until, write } = await open('inform');
    await write('A long passage.');
    confirm.mockResolvedValueOnce(false);
    pressKey('Escape', dialog()!);
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]![0]).toMatchObject({ confirmLabel: 'Discard changes', cancelLabel: 'Keep editing', tone: 'danger' });
    expect(dialog()!.textContent).toContain('A long passage.');
    button(dialog()!, 'Cancel').click();
    await until(() => expect(dialog()).toBeNull());
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('keeps its words when it is asked for again while it is open', async () => {
    const { host, until, write } = await open('inform');
    await write('Half a thought');
    await host.dialogs.open('inform');
    await until(() => expect(dialog()!.textContent).toContain('Half a thought'));
  });

  it('waits over the composer, and can be withdrawn', async () => {
    const informs = `GET /api/v1/chats/${CHAT_ID}?action=informs`;
    const batch = { batchId: 'b-1', contentMarkdown: '\n\nYou hear a carriage.\nThen nothing.', pendingParticipantIds: ['seat-percival', 'gone'], permanent: true };
    const { element, server, toasts, until } = await open('inform', { [informs]: { batches: [batch, { ...batch, batchId: 'b-2', pendingParticipantIds: ['gone'] }] } });
    await until(() => expect(element.querySelector('.qt-chat-tool-result-chip')?.textContent).toContain('Informing Percival Quoin on every turn in this chat'));
    expect(element.querySelectorAll('.qt-chat-tool-result-chip')).toHaveLength(1);
    button(element, 'Withdraw the inform for Percival Quoin').click();
    await until(() => expect(toasts.success).toHaveBeenCalledWith('The note has been withdrawn'));
    expect(server.asked('POST', action('cancel-inform').slice(5))[0]!.body).toEqual({ batchId: 'b-1' });
  });
});

describe('a letter', () => {
  const cast = { characters: [row('character-seat-ada', 'Ada Thimble'), row('c-zed', 'Zebedee Crane', { title: 'Clockmaker' }), row('c-bea', 'Beatrix Holm')] };
  const mailbox = `GET /api/v1/chats/${CHAT_ID}?action=mailbox&characterId=character-seat-ada`;

  it('goes from the seat played here to anybody in the house, answering one received', async () => {
    const letters = [{ path: 'Mail/one.md', from: 'Beatrix Holm', sentAt: '2026-11-02T12:00:00.000Z' }];
    const { server, toasts, until, write } = await open('compose-mail', { [CHARACTERS]: cast, [mailbox]: { letters } });
    await until(() => expect(select('mail-to')?.options.length).toBe(2));
    expect([...select('mail-to').options].map((option) => option.textContent)).toEqual(['Beatrix Holm', 'Zebedee Crane — Clockmaker']);
    expect(select('mail-from').disabled).toBe(true);
    await until(() => expect(select('mail-reply').options[1]?.textContent).toContain('From Beatrix Holm · Nov 2'));
    choose('mail-to', 'c-zed');
    choose('mail-reply', 'Mail/one.md');
    await write('Dear sir,');
    button(dialog()!, 'Send').click();
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('POST', action('send-mail').slice(5))[0]!.body).toEqual({
      fromCharacterId: 'character-seat-ada',
      toCharacterId: 'c-zed',
      bodyMarkdown: 'Dear sir,',
      inReplyToPath: 'Mail/one.md',
    });
    expect(toasts.success).toHaveBeenCalledWith('Suparṇā has the letter and is already aloft.');
  });

  it('can be addressed to a disguise worn here, but not to the sender’s own', async () => {
    const rows = [ledgerRow(1, 'seat-percival', { id: 'orlov', name: 'Count Orlov' }), ledgerRow(2, 'seat-ada', { id: 'grey', name: 'The Grey Lady' })];
    const { server, until, write } = await open('compose-mail', {
      [CHARACTERS]: cast,
      [mailbox]: { letters: [] },
      [`GET /api/v1/chats/${CHAT_ID}?action=disguise-ledger`]: { data: { rows, portraitUrls: {} } },
    });
    await until(() => expect(select('mail-to')?.querySelector('optgroup[label="Disguises worn in this chat"]')?.textContent?.trim()).toBe('Count Orlov (a disguise)'));
    expect(select('mail-from').options[0]!.textContent).toBe('The Grey Lady (Ada Thimble)');
    choose('mail-to', 'disguise:orlov');
    await write('My dear Count,');
    button(dialog()!, 'Send').click();
    await vi.waitFor(() => expect(server.asked('POST', action('send-mail').slice(5))[0]?.body).toMatchObject({ toDisguiseId: 'orlov' }));
  });

  it('says that the list of characters could not be read, not that there is nobody', async () => {
    const { server, until } = await open('compose-mail', { [CHARACTERS]: () => jsonResponse({ error: 'No.' }, 500), [mailbox]: { letters: [] } });
    await until(() => expect(dialog()!.textContent).toContain('The address book could not be read.'));
    expect(dialog()!.textContent).not.toContain('There’s no one else to address a letter to.');
    server.answers[CHARACTERS] = cast;
    button(dialog()!, 'Retry').click();
    await until(() => expect(select('mail-to')?.options.length).toBe(2));
    expect(dialog()!.textContent).not.toContain('could not be read');
  });

  it('says why it was not posted, and keeps every word', async () => {
    const { until, write } = await open('compose-mail', { [CHARACTERS]: cast, [mailbox]: { letters: [] }, [action('send-mail')]: () => jsonResponse({ error: 'No such address.' }, 400) });
    await until(() => expect(select('mail-to')).not.toBeNull());
    await write('Dear sir,');
    button(dialog()!, 'Send').click();
    await until(() => expect(dialog()!.textContent).toContain('No such address.'));
    expect(dialog()!.textContent).toContain('Dear sir,');
  });

  it('has nobody to sign it where the operator plays nobody', async () => {
    await open('compose-mail', { [CHARACTERS]: cast }, undefined, { participants: [seat('seat-percival', 'Percival Quoin')] });
    expect(dialog()!.textContent).toContain('there’s no one to sign the letter.');
    expect(button(dialog()!, 'Send').disabled).toBe(true);
  });
});

describe('an announcement', () => {
  const cast = {
    characters: [
      row('character-seat-percival', 'Percival Quoin'),
      row('c-zed', 'Zebedee Crane', { defaultConnectionProfileId: 'p-2', systemPrompts: [{ id: 's-1', name: 'Plain', isDefault: false }, { id: 's-2', name: 'Grand', isDefault: true }] }),
      row('c-bea', 'Beatrix Holm', { controlledBy: 'user' }),
    ],
  };
  const profiles = { profiles: [{ id: 'p-1', name: 'House', modelName: 'one', isDefault: true }, { id: 'p-2', name: 'Fine', modelName: 'two', isDefault: false }] };
  const answers = { [CHARACTERS]: cast, [PROFILES]: profiles };
  const posted = (server: SalonServer) => server.asked('POST', action('announcement').slice(5)).map((asked) => asked.body);

  it('is the Host’s, to everyone, unless somebody is ticked', async () => {
    const { server, toasts, until, write } = await open('insert-announcement', answers);
    await write('Dinner is served.');
    expect(button(dialog()!, 'Post Announcement').disabled).toBe(false);
    choose('announce-staff', 'librarian');
    dialog()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.click();
    await until(() => expect(dialog()!.textContent).toContain('Whispered to Percival Quoin. No other character receives it'));
    button(dialog()!, 'Post Whisper').click();
    await until(() => expect(dialog()).toBeNull());
    expect(posted(server)).toEqual([{ contentMarkdown: 'Dinner is served.', sender: { kind: 'staff', staffId: 'librarian' }, targetParticipantIds: ['seat-percival'] }]);
    expect(toasts.success).toHaveBeenCalledWith('Whispered announcement posted');
  });

  it('can be a fact, which is everyone’s, or signed by any name', async () => {
    const { server, toasts, until, write } = await open('insert-announcement', answers);
    dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await until(() => button(dialog()!, 'Deus Ex Machina').click());
    await until(() => expect(dialog()!.querySelector('input[type="checkbox"]')).toBeNull());
    await write('It is raining.');
    button(dialog()!, 'Establish').click();
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Established as fact'));
    expect(posted(server)[0]).toEqual({ contentMarkdown: 'It is raining.', sender: { kind: 'fact' }, targetParticipantIds: null });
  });

  it('is put in an absent character’s own words, which can be mended before it goes', async () => {
    const preview = action('announcement-preview');
    const { server, until, write, confirm, toasts } = await open('insert-announcement', { ...answers, [preview]: { proposedMarkdown: 'I shall be late, alas.' } });
    button(dialog()!, 'Off-scene character').click();
    await until(() => expect(button(dialog()!, 'Zebedee Crane')).toBeDefined());
    expect(dialog()!.querySelector('.max-h-40')!.textContent).not.toContain('Percival Quoin');
    button(dialog()!, 'Zebedee Crane').click();
    await until(() => expect(select('announce-profile')?.value).toBe('p-2'));
    expect(select('announce-prompt').value).toBe('s-2');
    await write('Late.');
    button(dialog()!, 'Preview in character').click();
    await until(() => expect(dialog()!.textContent).toContain('What Zebedee Crane will say'));
    // Its buttons are disabled, so the list that scrolls takes the keyboard itself.
    expect(dialog()!.querySelector('[aria-label="Characters absent from this chat"]')!.getAttribute('tabindex')).toBe('0');
    await until(() => expect(dialog()!.textContent).toContain('I shall be late, alas.'));
    expect(server.asked('POST', preview.slice(5))[0]!.body).toEqual({ seedMarkdown: 'Late.', characterId: 'c-zed', connectionProfileId: 'p-2', systemPromptId: 's-2', targetParticipantIds: null });

    await write('I shall be very late, alas.', 1);
    // What a person has mended is not dropped unasked, by another audience or another try.
    confirm.mockResolvedValue(false);
    const tick = dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    tick.click();
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    await until(() => expect(tick.checked).toBe(false));
    button(dialog()!, 'Regenerate').click();
    await until(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(server.asked('POST', preview.slice(5))).toHaveLength(1);
    // Nor by a try that fails.
    confirm.mockResolvedValue(true);
    server.answers[preview] = () => jsonResponse({ error: 'The wire is down.' }, 502);
    button(dialog()!, 'Regenerate').click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The wire is down.'));
    await until(() => expect(dialog()!.textContent).toContain('very late, alas.'));

    button(dialog()!, 'Post Announcement').click();
    await until(() => expect(dialog()).toBeNull());
    expect(posted(server).at(-1)).toMatchObject({ contentMarkdown: 'I shall be very late, alas.', sender: { kind: 'character', characterId: 'c-zed' } });
  });

  it('goes as written for a character the operator plays', async () => {
    const { until } = await open('insert-announcement', answers);
    button(dialog()!, 'Off-scene character').click();
    await until(() => button(dialog()!, 'Beatrix Holm').click());
    await until(() => expect(select('announce-profile').value).toBe('as-is'));
    expect(dialog()!.textContent).toContain('You play Beatrix Holm — by default the announcement is posted verbatim.');
  });
});
