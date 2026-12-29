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
