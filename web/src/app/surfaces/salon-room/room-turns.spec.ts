import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { CHAT_ID, SalonServer, message } from '../salon/testing';
import { RoomTurns } from './room-turns';
import { openRoom } from './testing';

const act = (action: string, method = 'POST') => `${method} /api/v1/chats/${CHAT_ID}?action=${action}`;

// Mirrors `__tests__/unit/app/salon/hooks/useTurnManagement.test.ts`.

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
    turns.nudge('seat-percival');
    expect(summoned).toHaveBeenCalledWith('seat-percival', true);
    session.impersonatingParticipantIds.set(['seat-percival']);
    turns.nudge('seat-percival');
    turns.nudge('seat-ada');
    expect(summoned).toHaveBeenCalledTimes(1);
    expect(toasts.error).toHaveBeenCalledTimes(2);
  });

  it('does not show a character first in the queue for a summons the open stream refuses', async () => {
    const { turns, session } = await open();
    vi.spyOn(session.streams, 'inFlight').mockReturnValue(true);
    turns.nudge('seat-percival');
    expect(session.turnState().queue).toEqual([]);
  });

  it('queues at once and takes the server’s word for the turn', async () => {
    const { turns, session, server } = await open({ [QUEUE]: answer({}, { queue: ['seat-percival', 'seat-ada'] }) });
    const asked = turns.queue('seat-percival');
    expect(session.turnState().queue).toEqual(['seat-percival']);
    await asked;
    expect(session.turnState().queue).toEqual(['seat-percival', 'seat-ada']);
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=turn-queue')[0].body).toEqual({ participantId: 'seat-percival' });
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
    const { turns, summoned, toasts, server, session } = await open({ [SKIP]: answer({ nextSpeakerId: 'seat-percival' }) });
    await turns.skip('seat-percival');
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=turn-')).toHaveLength(0);
    expect(toasts.error).toHaveBeenCalledWith('Only a character you are speaking as can be skipped.');
    session.skipTurn?.('seat-ada');
    await vi.waitFor(() => expect(summoned).toHaveBeenCalledWith('seat-percival'));
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=turn-')[0].body).toEqual({ participantId: 'seat-ada' });
  });
});
