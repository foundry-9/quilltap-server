import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { CHAT_ID, SalonServer, message, seat } from '../salon/testing';
import { RoomControls } from '../salon/room-controls';
import { RoomSeats } from './room-seats';
import { openRoom } from './testing';

const act = (action: string, method = 'POST') => `${method} /api/v1/chats/${CHAT_ID}?action=${action}`;

// Mirrors `__tests__/unit/app/salon/hooks/useImpersonation.test.ts`.

const TAKE = act('impersonate');
const STOP = act('stop-impersonate', 'DELETE');
const TAKEN = { impersonatingParticipantIds: ['seat-percival'], activeTypingParticipantId: 'seat-percival' };
const PERCIVAL = seat('seat-percival', 'Percival Quoin', 'llm', { connectionProfile: { id: 'profile-1', name: 'Slow', provider: 'X', modelName: 'tortoise' } });
const ADA = seat('seat-ada', 'Ada Thimble', 'user');

async function open(answers: Record<string, unknown> = {}, chat: object = {}) {
  const server = new SalonServer([message('m-1', 'ASSISTANT', 'Good evening.')], { participants: [ADA, PERCIVAL], ...chat } as object, answers);
  const room = await openRoom();
  return { ...room, server, seats: room.get(RoomSeats) };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('taking a seat', () => {
  it('is an overlay: the seat stays its model’s, and the operator has the floor as them', async () => {
    const { seats, session, toasts } = await open({ [TAKE]: TAKEN });
    await seats.take('seat-percival');
    expect(session.impersonatingParticipantIds()).toEqual(['seat-percival']);
    expect(session.activeTypingParticipantId()).toBe('seat-percival');
    expect(session.turnSelection()?.nextSpeakerId).toBe('seat-percival');
    expect(session.participantsAsBase().find((p) => p.id === 'seat-percival')?.controlledBy).toBe('llm');
    expect(toasts.success).toHaveBeenCalledWith('Now speaking as Percival Quoin');
  });

  it('keeps the floor through another read of the chat, until the next line', async () => {
    const { seats, session, server, until } = await open({ [TAKE]: TAKEN });
    await seats.take('seat-percival');
    server.chat = { ...server.chat, ...TAKEN, messages: [...server.chat.messages, message('m-2', 'ASSISTANT', 'Enter, quietly.', { systemSender: 'host' })] } as never;
    await session.data.fetchChat();
    await until(() => expect(session.messages()).toHaveLength(2));
    expect(session.turnSelection()?.nextSpeakerId).toBe('seat-percival');
    expect(session.activeTypingParticipantId()).toBe('seat-percival');

    server.chat = { ...server.chat, messages: [...server.chat.messages, message('m-3', 'USER', 'I never touched it.', { participantId: 'seat-percival' })] } as never;
    await session.data.fetchChat();
    await until(() => expect(session.turnSelection()?.nextSpeakerId).not.toBe('seat-percival'));
  });

  it('keeps the floor when the bubble of the last line is saved under an id of its own', async () => {
    const { seats, session, server, until } = await open({ [TAKE]: TAKEN });
    session.data.setMessages((rows) => [...rows, message('temp-user-1', 'USER', 'A word.')]);
    await seats.take('seat-percival');
    server.chat = { ...server.chat, ...TAKEN, messages: [...server.chat.messages, message('m-2', 'USER', 'A word.')] } as never;
    await session.data.fetchChat();
    await until(() => expect(session.messages().at(-1)?.id).toBe('m-2'));
    expect(session.turnSelection()?.nextSpeakerId).toBe('seat-percival');
    expect(session.activeTypingParticipantId()).toBe('seat-percival');
  });

  it('is not undone by a read of the chat that was already under way', async () => {
    const { seats, session, server } = await open({ [TAKE]: TAKEN });
    const before = server.chat;
    let release = (): void => {};
    let reads = 0;
    server.answers['GET /api/v1/chats/chat-1'] = async () => {
      reads += 1;
      if (reads > 1) return { chat: { ...before, ...TAKEN } };
      await new Promise<void>((resolve) => (release = resolve));
      return { chat: { ...before, impersonatingParticipantIds: [] } };
    };
    const reading = session.data.fetchChat();
    await seats.take('seat-percival');
    release();
    await reading;
    expect(reads).toBe(2);
    expect(session.chat()?.impersonatingParticipantIds).toEqual(['seat-percival']);
  });

  it('leaves the turn where it is when the server refuses', async () => {
    const { seats, session, toasts } = await open({ [TAKE]: () => jsonResponse({ error: 'Participant is not active or silent' }, 400) });
    const turn = session.turnSelection();
    await seats.take('seat-percival');
    expect(session.turnSelection()).toBe(turn);
    expect(session.impersonatingParticipantIds()).toEqual([]);
    expect(toasts.error).toHaveBeenCalledWith('Participant is not active or silent');
  });

  it('asks first in an autonomous room, and nothing happens on a no', async () => {
    const { seats, server, confirm, session } = await open({ [TAKE]: TAKEN }, { chatType: 'autonomous' });
    confirm.mockResolvedValueOnce(false);
    const turn = session.turnSelection();
    await seats.take('seat-percival');
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=impersonate')).toHaveLength(0);
    expect(session.turnSelection()).toBe(turn);
    await seats.take('seat-percival');
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=impersonate')[0].body).toEqual({ participantId: 'seat-percival', convertToSalon: true });
  });
});

it('a pause is not undone by a read that overlaps it', async () => {
  const { session, server } = await open({ 'PUT /api/v1/chats/chat-1': {} });
  let release = (): void => {};
  let reads = 0;
  const before = server.chat;
  server.answers['GET /api/v1/chats/chat-1'] = async () => {
    reads += 1;
    if (reads > 1) return { chat: { ...before, isPaused: true } };
    await new Promise<void>((resolve) => (release = resolve));
    return { chat: { ...before, isPaused: false } };
  };
  const reading = session.data.fetchChat();
  await session.setPauseState(true);
  release();
  await reading;
  expect(reads).toBe(2);
  expect(session.isPaused()).toBe(true);
});

it('composition mode is not undone by a read that overlaps it', async () => {
  const { session, server } = await open({ 'PUT /api/v1/chats/chat-1': {} });
  let release = (): void => {};
  let reads = 0;
  const before = server.chat;
  server.answers['GET /api/v1/chats/chat-1'] = async () => {
    reads += 1;
    if (reads > 1) return { chat: { ...before, documentEditingMode: true } };
    await new Promise<void>((resolve) => (release = resolve));
    return { chat: { ...before, documentEditingMode: false } };
  };
  const reading = session.data.fetchChat();
  await session.toggleDocumentEditingMode();
  release();
  await reading;
  expect(reads).toBe(2);
  expect(session.documentEditingMode()).toBe(true);
});

it('a write that never answers holds up no read: the transcript comes, and the fields when it is over', async () => {
  let refuse = (): void => {};
  const { session, server, until } = await open({
    'PUT /api/v1/chats/chat-1': () => new Promise((_resolve, reject) => (refuse = () => reject(new Error('The line is down.')))),
  });
  const pausing = session.setPauseState(true);
  server.chat = { ...server.chat, isPaused: false, title: 'Supper', messages: [...server.chat.messages, message('m-2', 'USER', 'Well?')] } as never;
  await session.data.fetchChat();
  expect(session.messages()).toHaveLength(2);
  expect(session.isPaused()).toBe(true);
  expect(session.chat()?.title).toBe('Tea at Four');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  refuse();
  await pausing;
  await until(() => expect(session.chat()?.title).toBe('Supper'));
  expect(session.isPaused()).toBe(false);
});

it('an older read that comes late does not put back what a newer one brought', async () => {
  const { session, server } = await open();
  const before = server.chat;
  let release = (): void => {};
  let reads = 0;
  server.answers['GET /api/v1/chats/chat-1'] = async () => {
    reads += 1;
    if (reads > 1) return { chat: { ...before, title: 'Supper' } };
    await new Promise<void>((resolve) => (release = resolve));
    return { chat: before };
  };
  const late = session.data.fetchChat();
  await vi.waitFor(() => expect(reads).toBe(1));
  await session.data.fetchChat();
  release();
  await late;
  expect(session.chat()?.title).toBe('Supper');
});

it('a seat’s own edit is not undone by a read that overlaps it', async () => {
  const removed = { ...PERCIVAL, status: 'silent' };
  const { session, server, host } = await open({ [act('update-participant')]: {} });
  const before = server.chat;
  let release = (): void => {};
  let reads = 0;
  server.answers['GET /api/v1/chats/chat-1'] = async () => {
    reads += 1;
    if (reads > 1) return { chat: { ...before, participants: [ADA, removed] } };
    await new Promise<void>((resolve) => (release = resolve));
    return { chat: before };
  };
  const reading = session.data.fetchChat();
  await vi.waitFor(() => expect(reads).toBe(1));
  await host.injector.get(RoomControls).setSeatStatus('seat-percival', { status: 'silent', isActive: true });
  release();
  await reading;
  expect(session.chat()?.participants[1].status).toBe('silent');
});

describe('giving a seat back', () => {
  it('goes to its model', async () => {
    const { seats, session, server, toasts } = await open({ [TAKE]: TAKEN, [STOP]: { impersonatingParticipantIds: [], activeTypingParticipantId: null } });
    await seats.take('seat-percival');
    await seats.release('seat-percival');
    expect(session.impersonatingParticipantIds()).toEqual([]);
    expect(server.asked('DELETE', '/api/v1/chats/')[0].body).toEqual({ participantId: 'seat-percival' });
    expect(toasts.success).toHaveBeenCalledWith('Stopped speaking as Percival Quoin');
  });

  it('asks which model when it has none', async () => {
    const { seats, server, opened } = await open({}, { participants: [ADA, seat('seat-percival', 'Percival Quoin')] });
    await seats.release('seat-percival');
    expect(opened).toHaveBeenCalledWith('select-llm-profile', { participantId: 'seat-percival' });
    expect(server.asked('DELETE', '/api/v1/chats/')).toHaveLength(0);
  });
});
