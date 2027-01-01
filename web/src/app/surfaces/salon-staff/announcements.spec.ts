import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Message } from '@/lib/ui/salon/types';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { MessageRow } from '../salon/message-row';
import { SALON_PIECE_PROVIDERS } from '../salon/salon-pieces';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { CHAT_ID, SalonServer, button, connectSession, message, openSalon } from '../salon/testing';
import { AnnouncementGroup } from './announcement-group';
import { ConciergeBadge } from './concierge-badge';

/** The column of a narrow chat: chips, and open rows. */
@Component({
  selector: 'qt-column-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnnouncementGroup, ConciergeBadge, MessageRow],
  template: `
    <qt-concierge-badge />
    @for (item of items(); track item.id) {
      @if (item.group) { <qt-announcement-group [messages]="item.group" /> }
      @if (item.line) { <qt-message-row [message]="item.line" /> }
    }
  `,
  providers: [...SALON_PROVIDERS, ...SALON_PIECE_PROVIDERS],
})
class ColumnSalon {
  readonly session = connectSession();
  readonly items = computed(() =>
    this.session.renderItems().map((item) => ({
      id: item.id,
      group: item.kind === 'announcement-group' ? item.members.map((member) => member.message) : null,
      line: item.kind === 'message' ? item.message : null,
    })),
  );
}

const staff = (id: string, systemSender: string, systemKind: string, content: string, more: object = {}) =>
  message(id, 'ASSISTANT', content, { participantId: null, systemSender, systemKind, ...more } as Partial<Message>);

async function open(lines: Message[], chat: object = {}, answers: Record<string, unknown> = {}) {
  const server = new SalonServer(lines, chat, answers);
  const salon = await openSalon(ColumnSalon);
  return { ...salon, server, chip: (id: string) => salon.element.querySelector<HTMLElement>(`#message-${id}`)! };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a folded announcement', () => {
  it('is a chip that opens to its words under a bar, and folds from the bar', async () => {
    const { element, chip, until } = await open([staff('n-1', 'host', 'add', 'Welcome.'), staff('n-2', 'aurora', 'avatar', 'A portrait.'), message('m-1', 'ASSISTANT', 'Tea?')]);
    expect(element.querySelectorAll('.qt-chat-announcement-group .qt-chat-announcement-chip')).toHaveLength(2);
    expect(chip('n-1').getAttribute('aria-expanded')).toBe('false');
    expect(chip('n-1').dataset['staff']).toBe('host');
    expect(element.textContent).not.toContain('Welcome.');
    chip('n-1').click();
    await until(() => expect(element.textContent).toContain('Welcome.'));
    const bar = () => element.querySelector<HTMLElement>('.qt-chat-system-bar-expanded');
    await until(() => expect(bar()?.textContent).toContain('The Host'));
    bar()!.click();
    await until(() => expect(element.textContent).not.toContain('Welcome.'));
  });

  it('says whom it is whispered to, and to the operator “you”', async () => {
    const { chip, session, until } = await open([
      staff('n-1', 'prospero', 'tool-run', 'Ran.', { targetParticipantIds: ['user-1'] }),
      staff('n-2', 'host', 'announcement', 'Psst.', { targetParticipantIds: ['seat-percival'] }),
    ]);
    session.showAllWhispers.set(true);
    await until(() => expect(chip('n-1').textContent).toContain('whispered to you'));
    expect(chip('n-2').textContent).toContain('whispered to Percival Quoin');
    expect(chip('n-2').className).toContain('qt-chat-announcement-chip-whisper');
  });

  it('keeps a whisper between others out of sight until all are shown', async () => {
    const { chip, session, until } = await open([staff('n-1', 'commonplaceBook', 'relevant-memories', 'You recall…', { targetParticipantIds: ['seat-percival'] }), message('m-1', 'ASSISTANT', 'Tea?')]);
    expect(chip('n-1')).toBeNull();
    session.showAllWhispers.set(true);
    await until(() => expect(chip('n-1')).not.toBeNull());
  });

  it('is never made of an answer, a letter, a roll or a fact: those are read in full', async () => {
    const { element, until } = await open([
      staff('n-1', 'carina', 'carina-response', 'Paris.'),
      staff('n-2', 'suparna', 'mail-delivery', 'Dear Ada.'),
      staff('n-3', 'pascal', 'custom-tool-result', 'A six.'),
      staff('n-4', 'host', 'established-fact', 'It rains.'),
    ]);
    await until(() => expect(element.textContent).toMatch(/Paris\.[\s\S]*Dear Ada\.[\s\S]*A six\.[\s\S]*It rains\./));
    expect(element.querySelector('.qt-chat-announcement-chip')).toBeNull();
  });
});

describe('the Concierge', () => {
  it('has a refused picture painted elsewhere, and says why he will not', async () => {
    const path = `POST /api/v1/chats/${CHAT_ID}?action=retry-image-uncensored`;
    const { session, toasts, server } = await open([], {}, { [path]: () => jsonResponse({ error: 'no-understudy' }, 409) });
    await session.retryPicture('tool-1');
    expect(toasts.info).toHaveBeenCalledWith('The Concierge has taken the commission across the street…');
    expect(toasts.error.mock.calls[0]![0]).toContain('There is no uncensored desk to send this to');
    server.answers[path] = {};
    await Promise.all([session.retryPicture('tool-1'), session.retryPicture('tool-1')]);
    expect(server.asked('POST', path.slice(5)).map((asked) => asked.body)).toEqual([{ toolMessageId: 'tool-1' }, { toolMessageId: 'tool-1' }]);
    expect(toasts.success).toHaveBeenCalledWith('The uncensored desk has delivered the picture');
  });

  it('names a chat’s state in its header, and nothing for a Moderated one', async () => {
    const { element, session, until } = await open([], { conciergeMode: 'locked' });
    await until(() => expect(element.querySelector('[role="img"][aria-label="Concierge: Locked"]')?.className).toContain('qt-danger-badge-muted'));
    session.chat.update((chat) => ({ ...chat!, conciergeMode: 'moderated' }) as typeof chat);
    await until(() => expect(element.querySelector('.qt-danger-badge')).toBeNull());
  });

  it('marks what he flagged a line for, and lifts it when told', async () => {
    const flags = [
      { category: 'violence', score: 0.912, userOverridden: false, wasRerouted: true, reroutedProvider: 'NANOGPT', reroutedModel: 'candid' },
      { category: 'odd', score: 0.5, userOverridden: true, wasRerouted: false },
    ];
    const { element, server, until } = await open([message('m-1', 'ASSISTANT', 'Hm.', { dangerFlags: flags } as unknown as Partial<Message>)]);
    await until(() => expect(element.querySelector('[title="Score: 0.91 (rerouted)"]')?.textContent).toBe('Violence'));
    expect(element.querySelector('[title="Score: 0.50"]')?.className).toContain('line-through');
    expect(element.querySelector('[title="Rerouted to NANOGPT/candid"]')?.textContent).toBe('Rerouted');
    button(element, 'Not Dangerous').click();
    await vi.waitFor(() => expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}/messages/m-1?action=override-danger-flag`)).toHaveLength(1));
  });
});

describe('a turn the Courier carries', () => {
  const carried = () =>
    message('m-1', 'ASSISTANT', '', {
      pendingExternalPrompt: 'only what is new',
      pendingExternalPromptFull: 'everything',
      pendingExternalAttachments: [{ fileId: 'f-1', filename: 'map.png', mimeType: 'image/png', sizeBytes: 2048, downloadUrl: '/api/v1/files/f-1' }],
    } as unknown as Partial<Message>);
  const RESOLVE = `POST /api/v1/chats/${CHAT_ID}/messages/m-1?action=resolve-external-turn`;
  const field = (element: HTMLElement) => element.querySelector<HTMLTextAreaElement>('#courier-paste-m-1')!;
  const paste = (element: HTMLElement, text: string) => {
    field(element).value = text;
    field(element).dispatchEvent(new Event('input'));
  };

  it('shows the prompt, whole or only what is new, and the files to take', async () => {
    const { element, until } = await open([carried()]);
    const prompt = () => element.querySelector('pre')?.textContent;
    await until(() => expect(prompt()).toBe('only what is new'));
    expect(element.textContent).toContain('✉ Percival Quoin — awaiting carrier');
    button(element, '↧ Use full context').click();
    await until(() => expect(prompt()).toBe('everything'));
    const link = element.querySelector<HTMLAnchorElement>('a[download="map.png"]')!;
    expect(link.getAttribute('href')).toBe('/api/v1/files/f-1');
  });

  it('keeps a pasted reply when its row is taken away, and gives it up once it is sent', async () => {
    const { element, session, server, until } = await open([carried()]);
    await until(() => paste(element, 'My dear fellow.'));
    const all = session.messages();
    session.data.setMessages(() => []);
    await until(() => expect(field(element)).toBeNull());
    session.data.setMessages(() => all);
    await until(() => expect(field(element)?.value).toBe('My dear fellow.'));

    button(element, 'Submit reply').click();
    await vi.waitFor(() => expect(server.asked('POST', RESOLVE.slice(5))[0]?.body).toEqual({ replyContent: 'My dear fellow.' }));
    await until(() => expect(field(element).value).toBe(''));
  });

  it.each([
    ['says where the reply was cut, until told to go', 'Ada Thistlewood', 1],
    ['says nothing of a reply that was kept whole', null, 0],
  ])('%s', async (_what, cutAt, notices) => {
    const { element, server, toasts, until } = await open([carried()], {}, { [RESOLVE]: () => jsonResponse({ resolved: true, cutAt }) });
    await until(() => paste(element, 'My dear fellow.\nAda Thistlewood: Quite.'));
    await until(() => expect(button(element, 'Submit reply').disabled).toBe(false));
    button(element, 'Submit reply').click();
    await vi.waitFor(() => expect(server.asked('POST', RESOLVE.slice(5))).toHaveLength(1));
    await until(() => expect(field(element).value).toBe(''));
    expect(toasts.warning).toHaveBeenCalledTimes(notices);
    if (cutAt) expect(toasts.warning).toHaveBeenCalledWith(expect.stringContaining(`speak for ${cutAt}`), { duration: 'sticky' });
  });

  it('keeps the reply, and says why, when it is refused', async () => {
    const { element, until } = await open([carried()], {}, { [RESOLVE]: () => jsonResponse({ error: 'That turn is over.' }, 409) });
    await until(() => paste(element, 'Too late.'));
    await until(() => expect(button(element, 'Submit reply').disabled).toBe(false));
    button(element, 'Submit reply').click();
    await until(() => expect(element.querySelector('.qt-courier-bubble-error')?.textContent).toBe("Couldn't dispatch the reply: That turn is over."));
    expect(field(element).value).toBe('Too late.');
  });
});
