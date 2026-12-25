import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { CHAT_ID, HeldTurn, SalonServer, message } from '../salon/testing';
import { RoomSeats } from './room-seats';
import { RoomTurns } from './room-turns';
import { openRoom } from './testing';

const act = (action: string, method = 'POST') => `${method} /api/v1/chats/${CHAT_ID}?action=${action}`;


const QUEUE = act('turn-queue');
const QUERY = act('turn-query');
const SKIP = act('turn-skip-user');
const answer = (turn: object, state: object = { queue: [] }) => ({ success: true, turn: { nextSpeakerId: null, reason: 'x', cycleComplete: false, ...turn }, state });

async function open(answers: Record<string, unknown> = {}, chat: object = {}) {
  const server = new SalonServer([message('m-1', 'ASSISTANT', 'Good evening.')], chat, answers);
  const room = await openRoom();
  const summoned = vi.spyOn(room.session.streams, 'continueAs').mockResolvedValue(undefined as never);
  return { ...room, server, summoned, turns: room.get(RoomTurns) };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('RoomTurns', () => {
  it('summons a character to speak at once, and never one the operator plays, their own or taken over', async () => {
    const { turns, summoned, toasts, session } = await open();
    await turns.nudge('seat-percival');
    expect(summoned).toHaveBeenCalledWith('seat-percival', true);
    session.impersonatingParticipantIds.set(['seat-percival']);
    await turns.nudge('seat-percival');
    await turns.nudge('seat-ada');
    expect(summoned).toHaveBeenCalledTimes(1);
    expect(toasts.error).toHaveBeenCalledTimes(2);
  });

  /** A room where somebody is speaking, whose stream the spec holds. */
  async function speaking(answers: Record<string, unknown>) {
    const turn = new HeldTurn();
    const next = new HeldTurn();
    const posts = [turn.response, next.response];
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Good evening.')], {}, { 'POST /api/v1/messages?chatId=chat-1': () => posts.shift(), ...answers });
    const room = await openRoom();
    void room.session.streams.send({ text: 'Your news?', attachedFiles: [], pendingToolResults: [] } as never);
    turn.frame({ kind: 'turnStart', participantId: 'seat-percival', chainDepth: 0 }, { kind: 'content', text: 'Quite so.' });
    await room.until(() => expect(room.session.streams.streamingContent()).toBe('Quite so.'));
    const spoken = () => server.asked('POST', '/api/v1/messages');
    /** The reply is whole, and the stream still open. */
    const close = async () => {
      let answer = (): void => {};
      const slow = new Promise<void>((resolve) => (answer = resolve));
      server.answers['GET /api/v1/chats/chat-1'] = async () => {
        await slow;
        return { chat: server.chat };
      };
      turn.frame({ kind: 'done', outcome: 'finished', messageId: 'reply-1', participantId: 'seat-percival', usage: null, cacheUsage: null, attachmentResults: null, toolsExecuted: false });
      await room.until(() => expect(room.session.streams.closing()).toBe(true));
      return () => {
        turn.end();
        answer();
      };
    };
    return { ...room, server, turn, next, spoken, close, turns: room.get(RoomTurns) };
  }

  it('records no pass, and shows nobody first in the queue, while somebody speaks', async () => {
    const { turns, session, server, toasts, spoken } = await speaking({});
    await turns.skip('seat-ada');
    await turns.nudge('seat-percival');
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=turn-')).toHaveLength(0);
    expect(session.turnState().queue).toEqual([]);
    expect(spoken()).toHaveLength(1);
    expect(toasts.info).toHaveBeenCalledWith('One moment — the room is still speaking.');
  });

  it('passes a turn as the last one closes, and the next speaker answers', async () => {
    const { turns, spoken, close, next, until, session, toasts } = await speaking({ [SKIP]: answer({ nextSpeakerId: 'seat-percival' }) });
    const settle = await close();
    const passed = turns.skip('seat-ada');
    // The composer stays open for the operator meanwhile.
    expect(session.streams.sending()).toBe(false);
    settle();
    await passed;
    await until(() => expect(spoken()).toHaveLength(2));
    expect(spoken()[1].body).toMatchObject({ continueMode: true, respondingParticipantId: 'seat-percival' });
    expect(toasts.info).not.toHaveBeenCalledWith('One moment — the room is still speaking.');
    next.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
  });

  it('queues at once and takes the server’s word for the turn', async () => {
    const { turns, session, server } = await open({ [QUEUE]: answer({}, { queue: ['seat-percival', 'seat-ada'] }) });
    const asked = turns.queue('seat-percival');
    expect(session.turnState().queue).toEqual(['seat-percival']);
    await asked;
    expect(session.turnState().queue).toEqual(['seat-percival', 'seat-ada']);
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=turn-queue')[0].body).toEqual({ participantId: 'seat-percival' });
  });

  it('shows who is queued as the chat holds it, from the first reading', async () => {
    const { session, until } = await open({}, { turnQueue: '["seat-percival","seat-gone","seat-ada"]' });
    await until(() => expect(session.turnState().queue).toEqual(['seat-percival', 'seat-ada']));
  });

  it('keeps the queue on show as the transcript changes, and lets a character go as it speaks', async () => {
    const { turns, session, server, until, realtime } = await open({ [QUEUE]: answer({ nextSpeakerId: 'seat-percival' }, { queue: ['seat-percival'] }) });
    await turns.queue('seat-percival');
    server.chat = { ...server.chat, messages: [...server.chat.messages, message('m-2', 'USER', 'One moment.')] } as never;
    realtime.hint('chats');
    await until(() => expect(session.messages()).toHaveLength(2));
    expect(session.turnState().queue).toEqual(['seat-percival']);

    server.chat = { ...server.chat, turnQueue: '[]', messages: [...server.chat.messages, message('m-3', 'ASSISTANT', 'At last.')] } as never;
    await session.data.fetchChat();
    await until(() => expect(session.turnState().queue).toEqual([]));
  });

  it('puts only the queue back when it is refused, whatever the turn did meanwhile', async () => {
    const { turns, session, toasts } = await open({ [QUEUE]: () => jsonResponse({ error: 'no' }, 500) });
    const asked = turns.queue('seat-percival');
    session.turnState.update((state) => ({ ...state, lastSpeakerId: 'seat-ada' }));
    await asked;
    expect(session.turnState()).toMatchObject({ queue: [], lastSpeakerId: 'seat-ada' });
    expect(toasts.error).toHaveBeenCalledWith('Could not add them to the queue. Please try again.', expect.objectContaining({ action: expect.objectContaining({ label: 'Retry' }) }));
  });

  it('asks who is next, and summons them unless the seat is one the operator plays', async () => {
    let next = 'seat-percival';
    const { turns, summoned, toasts, session } = await open({ [QUERY]: () => answer({ nextSpeakerId: next }) });
    await turns.next();
    expect(summoned).toHaveBeenCalledWith('seat-percival');
    next = 'seat-ada';
    await turns.next();
    session.impersonatingParticipantIds.set(['seat-percival']);
    next = 'seat-percival';
    await turns.next();
    expect(summoned).toHaveBeenCalledTimes(1);
    expect(toasts.info).toHaveBeenCalledTimes(2);
    expect(toasts.info).toHaveBeenCalledWith('The floor is yours — post a line, or skip your turn.');
  });

  it('passes the turn of a seat the operator plays, and of no other', async () => {
    const { turns, summoned, toasts, server } = await open({ [SKIP]: answer({ nextSpeakerId: 'seat-percival' }) });
    await turns.skip('seat-percival');
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=turn-')).toHaveLength(0);
    expect(toasts.error).toHaveBeenCalledWith('Only a character you are speaking as can be skipped.');
    void turns.skip('seat-ada');
    await vi.waitFor(() => expect(summoned).toHaveBeenCalledWith('seat-percival'));
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=turn-')[0].body).toEqual({ participantId: 'seat-ada' });
  });

  it('asks once, however often it is pressed as a turn closes', async () => {
    const { turns, server, spoken, close, next, until, session, toasts } = await speaking({ [SKIP]: answer({ nextSpeakerId: 'seat-percival' }) });
    const settle = await close();
    const presses = [turns.skip('seat-ada'), turns.skip('seat-ada'), turns.next(), turns.nudge('seat-percival')];
    expect(session.turnAsked()).toBe(true);
    settle();
    await Promise.all(presses);
    await until(() => expect(spoken()).toHaveLength(2));
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=turn-').map((r) => r.path)).toEqual(['/api/v1/chats/chat-1?action=turn-skip-user']);
    expect(toasts.info).not.toHaveBeenCalled();
    expect(session.turnAsked()).toBe(false);
    next.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
  });

  describe('a seat taken over gives the floor up to the server’s word', () => {
    const TAKEN = { impersonatingParticipantIds: ['seat-percival'], activeTypingParticipantId: 'seat-percival' };
    const toAda = answer({ nextSpeakerId: 'seat-ada', nextSpeakerControlledBy: 'user' });

    it.each([
      ['a Skip', SKIP, (turns: RoomTurns) => turns.skip('seat-percival')],
      ['a Queue', QUEUE, (turns: RoomTurns) => turns.queue('seat-ada')],
      ['Next Round', QUERY, (turns: RoomTurns) => turns.next()],
    ])('after %s, and a hint does not give it back', async (_name, asked, press) => {
      const server = new SalonServer([message('m-1', 'ASSISTANT', 'Good evening.')], {}, { [act('impersonate')]: TAKEN, [asked]: toAda });
      const { get, session, until, realtime } = await openRoom();
      await get(RoomSeats).take('seat-percival');
      await until(() => expect(session.activeTypingParticipantId()).toBe('seat-percival'));
      await press(get(RoomTurns));
      await until(() => expect(session.activeTypingParticipantId()).toBe('seat-ada'));

      // The Host notes the pass, and says so to every open chat.
      server.chat = { ...server.chat, ...TAKEN, messages: [...server.chat.messages, message('m-2', 'ASSISTANT', 'Percival passes.', { systemSender: 'host', participantId: null })] } as never;
      realtime.hint('chats');
      await until(() => expect(session.messages()).toHaveLength(2));
      expect(session.turnSelection()?.nextSpeakerId).toBe('seat-ada');
      await session.data.fetchChat();
      await until(() => expect(session.activeTypingParticipantId()).toBe('seat-ada'));
      expect(session.turnSelection()?.nextSpeakerId).toBe('seat-ada');
    });
  });
});
