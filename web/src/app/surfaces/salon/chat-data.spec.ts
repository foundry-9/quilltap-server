import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { BareSalon, CHAT_ID, SalonServer, message, openSalon } from './testing';

const TRANSCRIPT = `GET /api/v1/messages?chatId=${CHAT_ID}&action=transcript`;
const CHAT = `GET /api/v1/chats/${CHAT_ID}`;

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * L355: a chat deleted elsewhere and brought back by a restore counts its
 * transcript from a lower number than the tab still open on it holds.
 */
describe('a chat that is deleted and comes back', () => {
  const RESTORED = { version: 2, messages: [message('m-0', 'USER', 'As the backup has it.')] };
  const ids = (session: { messages: () => Array<{ id: string }> }) => session.messages().map((m) => m.id);
  const open = async () => {
    const server = new SalonServer([message('m-1', 'USER', 'Good morning.')], { transcriptVersion: 40 } as object);
    return { server, ...(await openSalon(BareSalon)) };
  };
  /** One hinted read, answered with `status`; the reads after it get the restored transcript. */
  const refused = async (salon: Awaited<ReturnType<typeof open>>, status: number) => {
    const { server, realtime, until } = salon;
    let asked = false;
    server.answers[`${TRANSCRIPT}&knownVersion=40`] = () => {
      if (asked) return RESTORED;
      asked = true;
      return jsonResponse({ error: 'No' }, status);
    };
    server.answers[TRANSCRIPT] = RESTORED;
    realtime.hint('chatLists');
    await until(() => expect(asked).toBe(true));
  };

  it('is shown as it is now, once a read has said that it was gone', async () => {
    const salon = await open();
    await refused(salon, 404);
    // The lines stay on screen while the chat is gone.
    expect(ids(salon.session)).toEqual(['m-1']);
    salon.realtime.hint('chats');
    await salon.until(() => expect(ids(salon.session)).toEqual(['m-0']));
    // The version it has now is the one that counts from here on.
    salon.server.answers[`${TRANSCRIPT}&knownVersion=2`] = { version: 1, messages: [] };
    salon.realtime.hint('chats');
    await salon.until(() => expect(salon.server.asked('GET', `/api/v1/messages?chatId=${CHAT_ID}&action=transcript&knownVersion=2`)).toHaveLength(1));
    expect(ids(salon.session)).toEqual(['m-0']);
  });

  it('is shown as it is now when it was the read of the whole chat that found it gone', async () => {
    const { server, session, realtime, until } = await open();
    server.answers[CHAT] = () => jsonResponse({ error: 'No' }, 404);
    await session.data.fetchChat();
    expect(session.data.error()).toBe('Failed to fetch chat');
    server.answers[TRANSCRIPT] = RESTORED;
    server.answers[`${TRANSCRIPT}&knownVersion=40`] = RESTORED;
    realtime.hint('chats');
    await until(() => expect(ids(session)).toEqual(['m-0']));
  });

  it('is not taken for gone by a read that failed for another reason: an older version is still dropped', async () => {
    const salon = await open();
    await refused(salon, 500);
    salon.realtime.hint('chats');
    const KNOWN = `/api/v1/messages?chatId=${CHAT_ID}&action=transcript&knownVersion=40`;
    await salon.until(() => expect(salon.server.asked('GET', KNOWN)).toHaveLength(2));
    expect(ids(salon.session)).toEqual(['m-1']);

    salon.server.answers[CHAT] = () => jsonResponse({ error: 'No' }, 500);
    await salon.session.data.fetchChat();
    salon.realtime.hint('chats');
    await salon.until(() => expect(salon.server.asked('GET', KNOWN)).toHaveLength(3));
    expect(ids(salon.session)).toEqual(['m-1']);
  });
});

/**
 * S6.P7: a restore or an import of everything ends with the topic `all`. It is
 * also what a tab gets when its socket comes back, having heard nothing.
 */
describe('a tab that is told that everything changed', () => {
  const known = (version: number) => `${TRANSCRIPT}&knownVersion=${version}`;
  const open = async (version: number, line = message('m-1', 'USER', 'Good morning.')) => {
    const server = new SalonServer([line], { transcriptVersion: version } as object);
    server.answers[known(version)] = () => ({ unchanged: true, version, title: server.chat.title });
    return { server, line, ...(await openSalon(BareSalon)) };
  };

  it('shows the picture of a line whose files came after it, although the version has not moved', async () => {
    const { server, line, session, realtime, until } = await open(7);
    const picture = { id: 'f-1', filename: 'lamp.webp', filepath: '/lamp.webp', mimeType: 'image/webp' };
    server.chat = { ...server.chat, messages: [{ ...line, attachments: [picture] }] } as never;

    realtime.hint('chatLists');
    await until(() => expect(server.asked('GET', known(7).slice(4)).length).toBeGreaterThan(0));
    expect(session.messages()[0].attachments).toBeUndefined();

    realtime.hint('all');
    await until(() => expect(session.messages()[0].attachments).toEqual([picture]));
    // The chat's own read brought the transcript: the other listeners did not each fetch it whole as well.
    expect(server.requests.filter((request) => request.path === TRANSCRIPT.slice(4))).toEqual([]);
  });

  it('shows the cast, the pause and the title of a chat that an import replaced', async () => {
    const { server, session, realtime, until } = await open(7);
    const [ada] = server.chat.participants;
    server.chat = { ...server.chat, title: 'Tea at Five', isPaused: true, participants: [ada] };

    realtime.hint('all');

    await until(() => expect(session.chat()?.title).toBe('Tea at Five'));
    await until(() => expect(session.isPaused()).toBe(true));
    expect(session.chat()?.participants.map((seat) => seat.id)).toEqual(['seat-ada']);
  });

  it('takes a chat that came back with a lower version, and its next line', async () => {
    const { server, session, realtime, until } = await open(40);
    const restored = message('m-0', 'USER', 'As the backup has it.');
    server.chat = { ...server.chat, transcriptVersion: 1, messages: [restored] } as never;
    server.answers[known(40)] = { version: 1, title: 'Tea at Four', messages: [restored] };
    server.answers[known(1)] = { unchanged: true, version: 1 };

    realtime.hint('all');
    await until(() => expect(session.messages().map((m) => m.id)).toEqual(['m-0']));

    server.answers[known(1)] = { version: 2, messages: [restored, message('m-2', 'ASSISTANT', 'And so to bed.')] };
    realtime.hint('chats');
    await until(() => expect(session.messages().map((m) => m.id)).toEqual(['m-0', 'm-2']));
  });

  it('drops a read that set out before it and comes back after', async () => {
    const { server, session, realtime, until } = await open(40);
    let answerLate!: (answer: unknown) => void;
    server.answers[known(40)] = () => new Promise((resolve) => (answerLate = resolve));
    realtime.hint('chats');
    await until(() => expect(answerLate).toBeDefined());
    const early = answerLate;

    const restored = message('m-0', 'USER', 'As the backup has it.');
    server.chat = { ...server.chat, transcriptVersion: 1, messages: [restored] } as never;
    server.answers[known(1)] = { unchanged: true, version: 1 };
    realtime.hint('all');
    await until(() => expect(session.messages().map((m) => m.id)).toEqual(['m-0']));

    early({ version: 41, title: 'Tea at Four', messages: [message('m-41', 'USER', 'From before the restore.')] });
    await until(() => expect(server.asked('GET', known(1).slice(4)).length).toBeGreaterThan(0));
    expect(session.messages().map((m) => m.id)).toEqual(['m-0']);
  });
});
