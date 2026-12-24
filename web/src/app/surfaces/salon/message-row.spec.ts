import { ChangeDetectionStrategy, Component } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Message } from '@/lib/ui/salon/types';

import { clearBody } from '../../testing/dom';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { ledgerRow } from '../disguises/disguise-fixtures';
import { MessageRow } from './message-row';
import { SALON_PROVIDERS } from './salon-session';
import { CHAT_ID, SalonServer, button, connectSession, message, openSalon, seat } from './testing';

/** Every line of the chat, one under another, without the virtual list. */
@Component({
  selector: 'qt-listed-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageRow],
  template: `@for (line of session.renderMessages(); track line.id) { <qt-message-row [message]="line" /> }`,
  providers: SALON_PROVIDERS,
})
class ListedSalon {
  readonly session = connectSession();
}

const CONCIERGE = { display: { mode: 'COLLAPSE' } };
const FLAG = [{ category: 'violence', score: 0.9 }] as unknown as Message['dangerFlags'];

async function show(lines: Message[], { chat = {}, settings = {}, answers = {} }: { chat?: object; settings?: object; answers?: Record<string, unknown> } = {}, imagesHidden = false) {
  const server = new SalonServer(lines, chat, { settings, ...answers });
  const salon = await openSalon(ListedSalon, [{ provide: IMAGES_HIDDEN, useValue: () => imagesHidden }]);
  const row = (id: string) => salon.element.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
  return { ...salon, server, row };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a line of the transcript', () => {
  it('stands on its speaker’s side, under their name', async () => {
    const { row, until } = await show([message('m-1', 'USER', 'Good **morning**.'), message('m-2', 'ASSISTANT', 'Is it?')]);
    expect(row('m-1').className).toContain('qt-chat-message-row-user');
    await until(() => expect(row('m-1').querySelector('strong')?.textContent).toBe('morning'));
    expect(row('m-1').textContent).toContain('Ada Thimble');
    expect(row('m-2').className).toContain('qt-chat-message-row-assistant');
    expect(row('m-2').textContent).toContain('Percival Quoin');
  });

  it('says whom a whisper is for, and that it was overheard', async () => {
    const { row, session, until } = await show([message('m-1', 'ASSISTANT', 'Psst.', { targetParticipantIds: ['seat-inez'] })], { chat: { participants: [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow')] } });
    session.showAllWhispers.set(true);
    await until(() => expect(row('m-1')).not.toBeNull());
    expect(row('m-1').querySelector('.qt-chat-whisper-label')?.textContent).toBe('whispered to Inez Marrow (overheard)');
  });

  it('goes by the face in force when it was spoken, and tells the operator whose it is', async () => {
    const lines = [message('m-1', 'ASSISTANT', 'As myself.'), message('m-2', 'ASSISTANT', 'As the Count.')];
    const rows = [ledgerRow(1, 'seat-percival', { id: 'orlov', name: 'Count Orlov' }, { effectiveAt: lines[1].createdAt })];
    const { row, session, until } = await show(lines, {
      answers: { [`GET /api/v1/chats/${CHAT_ID}?action=disguise-ledger`]: { data: { rows, portraitUrls: {} } } },
    });
    await until(() => expect(row('m-2').textContent).toContain('Count Orlov'));
    expect(row('m-2').querySelector('[aria-label="Percival Quoin, as Count Orlov"]')).not.toBeNull();
    expect(row('m-1').textContent).toContain('Percival Quoin');
    expect(row('m-1').textContent).not.toContain('Count Orlov');
    expect(session.participantNames()['seat-percival']).toBe('Count Orlov');
    // A reply still arriving, too, and never the wearer's own face.
    expect(session.shownCharacter('seat-percival')).toMatchObject({ name: 'Count Orlov', disguisePlaceholder: true });
  });

  it('is not to be changed until the server has it', async () => {
    const attachments = [{ id: 'f', filename: 'map.png', filepath: 'files/map.png', mimeType: 'image/png' }];
    const { row, until } = await show([message('m-1', 'USER', 'Saved.', { attachments }), message('temp-user-1', 'USER', 'On its way.', { attachments })]);
    await until(() => expect(row('temp-user-1')).not.toBeNull());
    for (const name of ['Edit message', 'Delete message', 'Re-attribute to a different participant', 'Resend this message', 'Save image to a photo album']) {
      expect(button(row('temp-user-1'), name).disabled).toBe(true);
    }
    expect(button(row('temp-user-1'), 'Copy message').disabled).toBe(false);
    expect(button(row('m-1'), 'Edit message').disabled).toBe(false);
    expect(button(row('m-1'), 'Save image to a photo album').disabled).toBe(false);
  });

  it('marks a silent line, and a fact', async () => {
    const { row } = await show([message('m-1', 'ASSISTANT', 'Hmm.', { isSilentMessage: true }), message('m-2', 'USER', 'It rained.', { isEstablishedFact: true })]);
    expect(row('m-1').textContent).toContain('silent — inner thoughts and actions only');
    expect(row('m-2').textContent).toContain('Deus Ex Machina — established as fact');
  });

  it('shows a character’s thinking only when it is wanted', async () => {
    const thought = message('m-1', 'ASSISTANT', 'Yes.', { reasoningContent: 'She means no.' } as object);
    const shown = await show([thought], { settings: { thinkingDisplay: { showThinking: true, defaultCollapsed: false } } });
    await shown.until(() => expect(shown.row('m-1').textContent).toContain('She means no.'));
    clearBody();
    const hidden = await show([thought], { chat: { showThinking: false } });
    expect(hidden.row('m-1').textContent).not.toContain('She means no.');
  });

  it('shows its pictures, and a tile for each while images are hidden', async () => {
    const pictured = [message('m-1', 'USER', 'Look.', { attachments: [{ id: 'f', filename: 'map.png', filepath: 'files/map.png', mimeType: 'image/png' }] })];
    const { row, session } = await show(pictured);
    expect(row('m-1').querySelector('img[alt="map.png"]')?.getAttribute('src')).toBe('/files/map.png');
    expect(button(row('m-1'), 'Save image to a photo album')).toBeDefined();
    expect(session).toBeDefined();
    clearBody();
    const hidden = await show(pictured, {}, true);
    expect(hidden.row('m-1').querySelector('img')).toBeNull();
  });

  it('covers flagged words as the Concierge is set to, until they are asked for', async () => {
    const flagged = [message('m-1', 'ASSISTANT', 'The dreadful part.', { dangerFlags: FLAG })];
    const { row, until } = await show(flagged, { settings: { conciergeSettings: CONCIERGE } });
    await until(() => expect(row('m-1').textContent).not.toContain('The dreadful part.'));
    button(row('m-1'), '[Flagged Content - Click to reveal]').click();
    await until(() => expect(row('m-1').textContent).toContain('The dreadful part.'));
  });

  it('shows the words as written, and drawn again', async () => {
    const { row, until } = await show([message('m-1', 'ASSISTANT', 'A **bold** claim.')]);
    button(row('m-1'), 'View source').click();
    await until(() => expect(row('m-1').textContent).toContain('A **bold** claim.'));
    button(row('m-1'), 'View rendered').click();
    await until(() => expect(row('m-1').querySelector('strong')?.textContent).toBe('bold'));
  });

  it('is edited in place, and cannot be saved empty', async () => {
    const { row, until, server } = await show([message('m-1', 'USER', 'At nine.')], { answers: { 'GET /api/v1/messages/m-1?action=edit-impact': { impact: { seenByLlm: false, memoryCount: 1, canRegenerateMemories: false } }, 'PUT /api/v1/messages/m-1': { message: { content: 'At ten.' } } } });
    button(row('m-1'), 'Edit message').click();
    const words = () => row('m-1').querySelector('textarea')!;
    await until(() => expect(row('m-1').textContent).toContain('The Commonplace Book holds 1 memory'));
    const write = (text: string) => {
      words().value = text;
      words().dispatchEvent(new Event('input'));
    };
    write('  ');
    await until(() => expect(button(row('m-1'), 'Save').disabled).toBe(true));
    write('At ten.');
    await until(() => expect(button(row('m-1'), 'Save').disabled).toBe(false));
    button(row('m-1'), 'Save').click();
    await until(() => expect(row('m-1').textContent).toContain('At ten.'));
    expect(server.asked('PUT', '/api/v1/messages/m-1')[0].body).toEqual({ content: 'At ten.', regenerateMemories: false });
  });

  // The old React UI gave the composer the focus when a reply ended, wherever a person
  // was writing.
  it('keeps the caret in the line being edited when a reply ends', async () => {
    const { row, session, until } = await show([message('m-1', 'USER', 'At nine.')]);
    const focus = vi.spyOn(session.composer, 'focus');
    button(row('m-1'), 'Edit message').click();
    await until(() => expect(row('m-1').querySelector('textarea')).not.toBeNull());
    row('m-1').querySelector('textarea')!.focus();
    await session.streams.continueAs('seat-percival');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(focus).not.toHaveBeenCalled();
    row('m-1').querySelector('textarea')!.blur();
    await session.streams.continueAs('seat-percival');
    await vi.waitFor(() => expect(focus).toHaveBeenCalled());
  });

  it('offers Resend, with the reason, only on a last line nobody answered', async () => {
    const { row, session, until } = await show([message('m-1', 'USER', 'One.'), message('m-2', 'ASSISTANT', 'Two.'), message('m-3', 'USER', 'Three?')]);
    session.streams.turnError.set({ message: 'The line is down.' });
    await until(() => expect(row('m-3').textContent).toContain('The reply went astray: The line is down.'));
    expect(button(row('m-3'), 'Resend this message')).toBeDefined();
    expect(row('m-1').textContent).not.toContain('astray');
    expect(() => button(row('m-1'), 'Resend this message')).toThrow();
  });

  it('wears the first mention of a thing as a chip, and is whole again without it', async () => {
    const mention = { messageId: 'm-1', entryId: 'a-1', text: 'the boat', card: { name: 'Blue Yacht', aliases: [], body: 'It leaks at the stern.', graphicPrompt: null, origin: { scope: 'general' } } };
    const { row, session, until, fixture } = await show([message('m-1', 'ASSISTANT', 'Shall we take **the boat** or the boat?')], {
      answers: { [`GET /api/v1/chats/${CHAT_ID}?action=atlas-mentions`]: { mentions: [mention] } },
    });
    await until(() => expect(row('m-1').querySelectorAll('[role="button"][aria-label="Blue Yacht, from the Atlas"]')).toHaveLength(1));
    expect(row('m-1').querySelector('.qt-prose')?.textContent?.trim()).toBe('Shall we take the boat or the boat?');
    session.data.setMessages((rows) => rows.map((m) => ({ ...m, content: 'The boat has gone.' })));
    await until(() => expect(row('m-1').querySelector('.qt-prose')?.textContent?.trim()).toBe('The boat has gone.'));
    fixture.destroy();
  });
});
