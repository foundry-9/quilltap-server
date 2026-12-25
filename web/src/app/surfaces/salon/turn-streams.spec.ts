import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PendingToolResult } from '@/lib/ui/salon/types';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { BareSalon, HeldTurn, SalonServer, message, openSalon, seat, CHAT_ID } from './testing';
import type { Submission } from './turn-streams';

const POST = `POST /api/v1/messages?chatId=${CHAT_ID}`;
const STOP = `POST /api/v1/chats/${CHAT_ID}?action=stop-turn`;
const HAND = `POST /api/v1/chats/${CHAT_ID}?action=raise-hand`;

const line = (text: string, more: Partial<Submission> = {}): Submission => ({
  text,
  attachedFiles: [],
  pendingToolResults: [],
  establishedFact: false,
  ...more,
});
const done = (more: object = {}) => ({
  kind: 'done',
  outcome: 'finished',
  messageId: 'reply-1',
  usage: null,
  cacheUsage: null,
  attachmentResults: null,
  toolsExecuted: false,
  ...more,
});
const start = (participantId: string) => ({ kind: 'turnStart', participantId, characterName: 'Someone', chainDepth: 0 });
const words = (session: { messages: () => Array<{ content: string }> }) => session.messages().map((m) => m.content);

async function speaking(server: SalonServer) {
  const turn = new HeldTurn();
  server.answers[POST] = turn.response;
  return turn;
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sending a line', () => {
  it('shows the line at once, the reply as it comes, and then what the server has', async () => {
    const server = new SalonServer();
    const { session, until } = await openSalon(BareSalon);
    const turn = await speaking(server);
    session.composer.setText('Sugar, if you please.');
    session.sendComposer(false);

    expect(words(session)).toEqual(['Sugar, if you please.']);
    expect(session.messages()[0].participantId).toBe('seat-ada');
    expect(session.composer.text()).toBe('');
    expect(session.streams.waitingForResponse()).toBe(true);

    turn.frame(start('seat-percival'), { kind: 'reasoning', text: 'He takes one lump.' }, { kind: 'content', text: 'One ' }, { kind: 'content', text: 'lump?' });
    await until(() => expect(session.streams.streamingContent()).toBe('One lump?'));
    expect(session.streams.streamingReasoning()).toBe('He takes one lump.');
    expect(session.respondingCharacter()?.name).toBe('Percival Quoin');

    server.chat = { ...server.chat, messages: [message('m-1', 'USER', 'Sugar, if you please.'), message('reply-1', 'ASSISTANT', 'One lump?')] };
    turn.frame(done());
    turn.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
    expect(session.messages().map((m) => m.id)).toEqual(['m-1', 'reply-1']);
    expect(session.streams.responding()).toBe(false);
  });

  it('never sends reasoning back: the request holds the line and nothing of the transcript', async () => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Quite.', { reasoningContent: 'A private thought.' } as object)]);
    const { session, until } = await openSalon(BareSalon);
    const turn = await speaking(server);
    void session.streams.send(line('And you?'));
    await until(() => expect(server.asked('POST', '/api/v1/messages')).toHaveLength(1));
    const sent = JSON.stringify(server.asked('POST', '/api/v1/messages')[0].body);
    expect(sent).toContain('And you?');
    expect(sent).not.toContain('private thought');
    turn.end();
  });

  it('refuses a second line while the room is speaking, and keeps it', async () => {
    const server = new SalonServer();
    const { session, toasts, until } = await openSalon(BareSalon);
    const turn = await speaking(server);
    void session.streams.send(line('First.'));
    session.composer.setText('Second.');
    void session.streams.send(line('Second.'));
    expect(toasts.info).toHaveBeenCalledWith('One moment — the room is still speaking. Your remark waits in the composer.');
    expect(session.composer.text()).toBe('Second.');
    await until(() => expect(server.asked('POST', '/api/v1/messages')).toHaveLength(1));
    turn.end();
  });
});

describe('a send that fails', () => {
  const attached = [{ id: 'file-1', filename: 'map.png', filepath: 'files/map.png', mimeType: 'image/png', url: '/files/map.png' }];
  const rolled = [{ id: 'roll-1', tool: 'rng', displayName: 'Dice', icon: 'dice', summary: 'd20: 17', formattedResult: 'Rolled 17', requestPrompt: 'Roll', createdAt: '2026-11-01T09:00:00.000Z' }] as unknown as PendingToolResult[];

  it('gives back the words, files and results the server refused', async () => {
    const server = new SalonServer([], {}, { [POST]: () => jsonResponse({ error: 'The ledger is shut.' }, 503) });
    const { session, toasts, until } = await openSalon(BareSalon);
    await session.streams.send(line('Of some consequence.', { attachedFiles: attached, pendingToolResults: rolled }));
    expect(session.composer.text()).toBe('Of some consequence.');
    expect(session.composer.attachedFiles().map((f) => f.id)).toEqual(['file-1']);
    expect(session.composer.pendingToolResults().map((r) => r.id)).toEqual(['roll-1']);
    expect(toasts.error.mock.calls[0][0]).toContain('The ledger is shut.');
    await until(() => expect(session.messages()).toEqual([]));
    expect(session.streams.turnError()).toBeNull();
    // A reload would bring it back too.
    expect(localStorage.getItem(`quilltap-draft-${CHAT_ID}`)).toBe('Of some consequence.');
  });

  // The old React UI dropped the failed line when the composer was no longer
  // empty.
  it('puts the words above those typed since, losing neither', async () => {
    const server = new SalonServer();
    const { session } = await openSalon(BareSalon);
    let refuse = (_: Response) => {};
    server.answers[POST] = () => new Promise<Response>((resolve) => (refuse = resolve));
    const sent = session.streams.send(line('The first thing.'));
    session.composer.setText('The next thing.');
    await vi.waitFor(() => expect(server.asked('POST', '/api/v1/messages')).toHaveLength(1));
    refuse(jsonResponse({ error: 'No.' }, 500));
    await sent;
    expect(session.composer.text()).toBe('The first thing.\n\nThe next thing.');
  });

  it('says why beside the line when the line was saved, and restores nothing', async () => {
    const server = new SalonServer();
    const { session, toasts } = await openSalon(BareSalon);
    const turn = await speaking(server);
    const sent = session.streams.send(line('Any news?'));
    server.chat = { ...server.chat, messages: [message('m-1', 'USER', 'Any news?')] };
    turn.frame({ kind: 'error', message: 'The line is down', errorType: 'provider', details: 'no carrier', userMessagePersisted: true });
    turn.end();
    await sent;
    expect(session.streams.turnError()?.message).toContain('The line is down');
    expect(session.composer.text()).toBe('');
    expect(session.actions.canResend('m-1')).toBe(true);
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  it('takes a stream that just ends for a failure, never for a reply', async () => {
    const server = new SalonServer();
    const { session, toasts } = await openSalon(BareSalon);
    const turn = await speaking(server);
    const sent = session.streams.send(line('Hello?'));
    turn.frame({ kind: 'content', text: 'Hel' });
    turn.end();
    await sent;
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(session.streams.responding()).toBe(false);
  });

  it('says why when the model answered with nothing', async () => {
    const server = new SalonServer();
    const { session } = await openSalon(BareSalon);
    const turn = await speaking(server);
    const sent = session.streams.send(line('Well?'));
    server.chat = { ...server.chat, messages: [message('m-1', 'USER', 'Well?')] };
    turn.frame(done({ outcome: 'empty', messageId: null, emptyResponseReason: 'It had nothing to say.' }));
    turn.end();
    await sent;
    expect(session.streams.turnError()).toEqual({ message: 'It had nothing to say.' });
    expect(words(session)).toEqual(['Well?']);
  });
});

describe('interrupting', () => {
  it('stops the turn, and pauses a room of several', async () => {
    const server = new SalonServer([], { participants: [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow')] }, { [STOP]: { stopped: 1 } });
    const { session, toasts, until } = await openSalon(BareSalon);
    const turn = await speaking(server);
    const sent = session.streams.send(line('Go on.'));
    turn.frame({ kind: 'content', text: 'I was about to' });
    await until(() => expect(session.streams.streaming()).toBe(true));
    await session.streams.stop();
    expect(session.isPaused()).toBe(true);
    expect(server.asked('PUT', '/api/v1/chats/')[0].body).toEqual({ chat: { isPaused: true } });
    expect(session.streams.stopping()).toBe(true);
    turn.frame(done({ outcome: 'stopped' }));
    turn.end();
    await sent;
    expect(session.streams.stopping()).toBe(false);
    expect(toasts.info).toHaveBeenCalledWith('Stopped. The floor is yours, and the room is paused.');
  });

  it('says nothing of a pause as a stopped line closes, when the room has been resumed by then', async () => {
    const server = new SalonServer([], { participants: [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow')] }, { [STOP]: { stopped: 1 } });
    const { session, toasts, until } = await openSalon(BareSalon);
    const turn = await speaking(server);
    const sent = session.streams.send(line('Go on.'));
    turn.frame({ kind: 'content', text: 'I was about to' });
    await until(() => expect(session.streams.streaming()).toBe(true));
    await session.streams.stop();
    await session.setPauseState(false);
    turn.frame({ kind: 'chainComplete', reason: 'paused', paused: true, nextSpeakerId: null, chainDepth: 0 });
    turn.end();
    await sent;
    expect(session.isPaused()).toBe(false);
    expect(toasts.info.mock.calls.map(([said]) => said)).toEqual(['Stopped. The floor is yours, and the room is paused.']);
  });

  it('lets go of the stream itself when the server cannot be told, and the floor is free', async () => {
    const server = new SalonServer([], {}, { [STOP]: () => jsonResponse({}, 500) });
    const { session, toasts, until } = await openSalon(BareSalon);
    await speaking(server);
    void session.streams.send(line('Go on.'));
    await until(() => expect(session.streams.waitingForResponse()).toBe(true));
    await session.streams.stop();
    expect(session.streams.inFlight()).toBe(false);
    expect(session.streams.responding()).toBe(false);
    // The reply goes on there, so nothing says it was stopped.
    expect(toasts.info).not.toHaveBeenCalled();
    expect(toasts.error.mock.calls[0][0]).toContain('The reply will be finished there');
  });

  it('asks again when Stop was pressed before the server had opened the run', async () => {
    let runs = 0;
    const server = new SalonServer([], {}, { [STOP]: () => ({ stopped: runs }) });
    const { session, toasts, until } = await openSalon(BareSalon);
    const turn = new HeldTurn();
    let open!: () => void;
    server.answers[POST] = () => new Promise<Response>((resolve) => (open = () => resolve(turn.response)));
    const sent = session.streams.send(line('Go on.'));
    await until(() => expect(server.asked('POST', '/api/v1/messages')).toHaveLength(1));
    await session.streams.stop();
    expect(session.streams.stopping()).toBe(true);
    expect(toasts.info).not.toHaveBeenCalled();
    runs = 1;
    open();
    await until(() => expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=stop-turn`)).toHaveLength(2));
    turn.frame(done({ outcome: 'stopped' }));
    turn.end();
    await sent;
    expect(session.streams.stopping()).toBe(false);
    expect(toasts.info.mock.calls.map(([said]) => said)).toEqual(['Stopped. The floor is yours, and the room is paused.']);
  });

  /** A POST that never reaches the server, and ends only when it is aborted. */
  const unsent = (server: SalonServer) => {
    const serve = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST' || String(input) !== `/api/v1/messages?chatId=${CHAT_ID}`) return serve(input, init);
      return new Promise<Response>((_, refuse) => {
        init.signal?.addEventListener('abort', () => refuse(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })));
      });
    });
    return server;
  };

  // The old React UI emptied the composer, swept the bubble and kept the words
  // nowhere.
  it('gives back a line stopped before it reached the server, with its files', async () => {
    unsent(new SalonServer([], {}, { [STOP]: { stopped: 0 } }));
    const { session, until, toasts } = await openSalon(BareSalon);
    const file = { id: 'f', filename: 'a.png', filepath: 'a.png', mimeType: 'image/png', url: '/a.png' };
    session.composer.setText('A precious paragraph.');
    session.composer.addAttachments([file]);
    session.sendComposer(false);
    await until(() => expect(session.streams.waitingForResponse()).toBe(true));
    await session.streams.stop();
    await until(() => expect(session.composer.text()).toBe('A precious paragraph.'));
    expect(session.composer.attachedFiles()).toEqual([file]);
    expect(localStorage.getItem(`quilltap-draft-${CHAT_ID}`)).toBe('A precious paragraph.');
    await until(() => expect(session.messages()).toEqual([]));
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it('gives nothing back when the line was saved after all', async () => {
    const server = unsent(new SalonServer([], {}, { [STOP]: { stopped: 0 } }));
    const { session, until } = await openSalon(BareSalon);
    session.composer.setText('A precious paragraph.');
    session.sendComposer(false);
    await until(() => expect(session.streams.waitingForResponse()).toBe(true));
    server.chat = { ...server.chat, messages: [message('m-1', 'USER', 'A precious paragraph.')] };
    await session.streams.stop();
    await until(() => expect(session.messages().map((m) => m.id)).toEqual(['m-1']));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(session.composer.text()).toBe('');
  });

  it('raises a hand, and lowers it when nobody is speaking after all', async () => {
    const server = new SalonServer([], {}, { [HAND]: { active: true } });
    const { session, toasts } = await openSalon(BareSalon);
    await session.streams.toggleRaisedHand();
    expect(session.streams.handRaised()).toBe(true);
    server.answers[HAND] = { active: false };
    await session.streams.toggleRaisedHand();
    await session.streams.toggleRaisedHand();
    expect(session.streams.handRaised()).toBe(false);
    expect(toasts.info).toHaveBeenCalledWith('Nobody is speaking just now. The floor is already yours.');
  });
});

describe('a paused room', () => {
  it('says that the remark was heard, and what sets the room going again', async () => {
    const server = new SalonServer([], { isPaused: true });
    const { session, toasts } = await openSalon(BareSalon);
    const turn = await speaking(server);
    const sent = session.streams.send(line('Hello?'));
    server.chat = { ...server.chat, messages: [message('m-1', 'USER', 'Hello?')] };
    turn.frame({ kind: 'chainComplete', reason: 'paused', nextSpeakerId: null, chainDepth: 0, paused: true, heldUserTurn: true });
    turn.end();
    await sent;
    const said = toasts.info.mock.calls.map(([words]) => words as string);
    expect(said).toEqual(['Your remark is in the record. The room stays paused — nudge a character for a single turn, or press Resume.']);
    expect(session.composer.text()).toBe('');
  });
});

describe('a chain stopped by a failed turn', () => {
  it('says whose turn failed and why', async () => {
    const server = new SalonServer([], { participants: [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow')] });
    const { session, toasts } = await openSalon(BareSalon);
    const turn = await speaking(server);
    const sent = session.streams.send(line('Go on.'));
    server.chat = { ...server.chat, isPaused: true };
    turn.frame({
      kind: 'chainComplete', reason: 'error', nextSpeakerId: null, chainDepth: 1, paused: true,
      failure: { characterName: 'Inez Marrow', reason: 'You have reached your usage limits.' },
    });
    turn.end();
    await sent;
    expect(toasts.warning.mock.calls.map(([said]) => said)).toEqual([
      "Inez Marrow's turn failed, so auto-responses are paused. The reason given: You have reached your usage limits. Press Resume in the sidebar to carry on.",
    ]);
  });
});

describe('a line sent while the last turn is closing', () => {
  /** A finished reply, whose reading back the server is slow about. */
  async function closing() {
    const server = new SalonServer();
    const salon = await openSalon(BareSalon);
    const { session, until } = salon;
    const turn = await speaking(server);
    void session.streams.send(line('First.'));
    turn.frame(start('seat-percival'), { kind: 'content', text: 'Quite so.' });
    await until(() => expect(session.streams.streamingContent()).toBe('Quite so.'));
    server.chat = { ...server.chat, messages: [message('m-1', 'USER', 'First.'), message('reply-1', 'ASSISTANT', 'Quite so.')] };
    let answer = () => {};
    const slow = new Promise<void>((resolve) => (answer = resolve));
    server.answers[`GET /api/v1/chats/${CHAT_ID}`] = async () => {
      await slow;
      return { chat: server.chat };
    };
    turn.frame(done());
    await until(() => expect(session.streams.closing()).toBe(true));
    expect(session.streams.responding()).toBe(false);
    return { ...salon, server, turn, answer, posts: () => server.asked('POST', '/api/v1/messages') };
  }

  it('waits for the floor, and goes', async () => {
    const { session, server, turn, answer, posts, until } = await closing();
    expect(session.streams.sending()).toBe(false);
    session.composer.setText('Second.');
    expect(session.sendComposer(false)).toBe(true);
    // Kept in sight, and out of reach, until it has gone.
    expect(session.composer.text()).toBe('Second.');
    expect(session.streams.sending()).toBe(true);
    expect(posts()).toHaveLength(1);
    const next = await speaking(server);
    turn.end();
    answer();
    await until(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].body).toMatchObject({ content: 'Second.' });
    expect(session.composer.text()).toBe('');
    expect(words(session)).toContain('Second.');
    next.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
  });

  it('goes as the fact it was sent as, and leaves the composer unarmed', async () => {
    const { session, server, turn, answer, posts, until } = await closing();
    session.composer.setText('The bridge fell overnight.');
    session.sendComposer(true);
    const next = await speaking(server);
    turn.end();
    answer();
    await until(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].body).toMatchObject({ content: 'The bridge fell overnight.', isEstablishedFact: true });
    expect(session.composer.factArmed()).toBe(false);
    next.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
  });

  it('goes as an ordinary line when it is disarmed while it waits', async () => {
    const { session, server, turn, answer, posts, until } = await closing();
    session.composer.setText('The bridge fell overnight.');
    session.composer.factArmed.set(true);
    session.sendComposer(false);
    session.composer.factArmed.set(false);
    const next = await speaking(server);
    turn.end();
    answer();
    await until(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].body).not.toHaveProperty('isEstablishedFact');
    next.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
  });

  it('is still a fact when somebody speaks first', async () => {
    const { session, turn, answer, posts, until } = await closing();
    session.composer.setText('The bridge fell overnight.');
    session.composer.factArmed.set(true);
    session.sendComposer(false);
    turn.frame(start('seat-percival'));
    answer();
    turn.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
    expect(session.composer.text()).toBe('The bridge fell overnight.');
    expect(session.composer.factArmed()).toBe(true);
    expect(posts()).toHaveLength(1);
  });

  it('stays in the composer, and says so, when somebody speaks first', async () => {
    const { session, turn, answer, posts, toasts, until } = await closing();
    session.composer.setText('Second.');
    session.sendComposer(false);
    turn.frame(start('seat-percival'));
    answer();
    await until(() => expect(toasts.info).toHaveBeenCalledWith('One moment — the room is still speaking. Your remark waits in the composer.'));
    turn.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
    expect(session.composer.text()).toBe('Second.');
    expect(posts()).toHaveLength(1);
  });
});

describe('a fact that was not sent', () => {
  const FACT = 'The bridge fell overnight.';

  it.each([
    ['a run is open on the server', () => jsonResponse({ error: 'A reply is still being written.', code: 'RUN_OPEN' }, 409)],
    ['the server is in trouble', () => jsonResponse({ error: 'Out of ink.' }, 500)],
    ['the server cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('comes back armed when %s, and goes as a fact the next time', async (_case, answer) => {
    const server = new SalonServer();
    server.answers[POST] = answer;
    const { session, until } = await openSalon(BareSalon);
    session.composer.setText(FACT);
    session.composer.factArmed.set(true);
    session.sendComposer(false);
    expect(session.composer.factArmed()).toBe(false);
    await until(() => expect(session.composer.text()).toBe(FACT));
    expect(session.composer.factArmed()).toBe(true);
    await until(() => expect(session.streams.inFlight()).toBe(false));

    const turn = await speaking(server);
    const posts = () => server.asked('POST', '/api/v1/messages');
    const before = posts().length;
    session.sendComposer(false);
    await until(() => expect(posts()).toHaveLength(before + 1));
    expect(posts().at(-1)!.body).toMatchObject({ content: FACT, isEstablishedFact: true });
    turn.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
  });

  it('stays armed when a run found open holds the floor, though it was armed for the one line alone', async () => {
    const server = new SalonServer([], { runOpen: true });
    const { session, until } = await openSalon(BareSalon);
    await until(() => expect(session.streams.responding()).toBe(true));
    session.composer.setText(FACT);
    session.sendComposer(true);
    expect(session.composer.text()).toBe(FACT);
    expect(session.composer.factArmed()).toBe(true);
    expect(server.asked('POST', '/api/v1/messages')).toHaveLength(0);
  });

  it('is not armed by an ordinary line that comes back', async () => {
    const server = new SalonServer();
    server.answers[POST] = () => jsonResponse({ error: 'Out of ink.' }, 500);
    const { session, until } = await openSalon(BareSalon);
    session.composer.setText('Good evening.');
    session.sendComposer(false);
    await until(() => expect(session.composer.text()).toBe('Good evening.'));
    expect(session.composer.factArmed()).toBe(false);
  });
});

describe('a room of characters', () => {
  it('names each speaker in turn, and keeps each reply', async () => {
    const server = new SalonServer([], { participants: [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow')] });
    const { session, until } = await openSalon(BareSalon);
    const turn = await speaking(server);
    const sent = session.streams.continueAs('seat-percival', true);
    await until(() => expect(server.asked('POST', '/api/v1/messages')).toHaveLength(1));
    expect(server.asked('POST', '/api/v1/messages')[0].body).toMatchObject({ continueMode: true, respondingParticipantId: 'seat-percival', nudge: true });
    turn.frame(start('seat-inez'), { kind: 'content', text: 'My turn.' });
    await until(() => expect(session.respondingCharacter()?.name).toBe('Inez Marrow'));
    server.chat = { ...server.chat, messages: [message('reply-1', 'ASSISTANT', 'My turn.', { participantId: 'seat-inez' })] };
    turn.frame(done({ participantId: 'seat-inez' }), { kind: 'chainComplete', reason: 'user_turn', nextSpeakerId: null, chainDepth: 1 });
    turn.end();
    await sent;
    expect(words(session)).toEqual(['My turn.']);
  });

  it('will not ask a seat that has gone', async () => {
    const server = new SalonServer();
    const { session, toasts } = await openSalon(BareSalon);
    await session.streams.continueAs('seat-gone');
    expect(toasts.error).toHaveBeenCalledWith('This participant is no longer available in the chat.');
    expect(server.asked('POST', '/api/v1/messages')).toEqual([]);
    expect(session.streams.inFlight()).toBe(false);
  });
});

describe('a chat read while the server is writing in it', () => {
  it('shows that a reply is on its way and holds Send, and the reply when the run has ended', async () => {
    const asked = message('m-1', 'USER', 'Where were we?');
    const server = new SalonServer([asked], { runOpen: true });
    const { session, toasts, until, realtime } = await openSalon(BareSalon);
    await until(() => expect(session.streams.responding()).toBe(true));
    expect(session.streams.inFlight()).toBe(false);
    session.composer.setText('And another thing.');
    session.sendComposer(false);
    await until(() => expect(toasts.info).toHaveBeenCalledWith(expect.stringContaining('the room is still speaking')));
    expect(server.asked('POST', '/api/v1/messages')).toHaveLength(0);
    expect(session.composer.text()).toBe('And another thing.');

    server.chat = { ...server.chat, runOpen: false, isPaused: true, messages: [asked, message('m-2', 'ASSISTANT', 'By the river.')] } as never;
    server.answers[`GET /api/v1/messages?chatId=${CHAT_ID}&action=transcript`] = () => ({ messages: server.chat.messages, runOpen: false });
    realtime.hint('chatRuns');
    await until(() => expect(session.streams.responding()).toBe(false));
    await until(() => expect(words(session)).toEqual(['Where were we?', 'By the river.']));
    // The whole chat is read again, not only its lines.
    await until(() => expect(session.isPaused()).toBe(true));
  });

  it('stops the run through the server, and reads what it kept', async () => {
    const server = new SalonServer([], { runOpen: true });
    server.answers[STOP] = () => {
      server.chat = { ...server.chat, runOpen: false, messages: [message('m-2', 'ASSISTANT', 'By the ri')] } as never;
      return { stopped: 1, settled: true };
    };
    const { session, toasts, until } = await openSalon(BareSalon);
    await until(() => expect(session.streams.responding()).toBe(true));
    await session.streams.stop();
    expect(session.streams.stopping()).toBe(false);
    expect(session.streams.responding()).toBe(false);
    expect(words(session)).toEqual(['By the ri']);
    expect(toasts.info).toHaveBeenCalledWith('Stopped. The floor is yours, and the room is paused.');
  });

  it('gives the words back when the server refuses a second run, and shows the one that is open', async () => {
    const server = new SalonServer();
    server.answers[POST] = () => {
      server.chat = { ...server.chat, runOpen: true };
      return jsonResponse({ error: 'A reply is still being written.', code: 'RUN_OPEN' }, 409);
    };
    const { session, toasts, until } = await openSalon(BareSalon);
    session.composer.setText('Good evening.');
    session.sendComposer(false);
    await until(() => expect(session.composer.text()).toBe('Good evening.'));
    expect(toasts.error.mock.calls[0][0]).toContain('A reply is still being written.');
    await until(() => expect(session.streams.responding()).toBe(true));
    expect(session.messages()).toEqual([]);
  });

  it('is not taken for another’s run when its own stream has ended', async () => {
    const server = new SalonServer([], { runOpen: true });
    const { session, until } = await openSalon(BareSalon);
    server.chat = { ...server.chat, runOpen: false };
    await session.data.fetchChat();
    const turn = await speaking(server);
    server.chat = { ...server.chat, runOpen: true };
    const sent = session.streams.send(line('Go on.'));
    turn.frame({ kind: 'content', text: 'Very well.' }, done());
    turn.end();
    await sent;
    await until(() => expect(session.streams.inFlight()).toBe(false));
    expect(session.streams.responding()).toBe(false);
  });
});
