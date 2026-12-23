import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { SalonServer, button, message, seat } from '../salon/testing';
import { AutonomousNotice } from './autonomous-notice';
import { RaisedHandChip } from './raised-hand-chip';
import { RoomSeats } from './room-seats';
import { SeatlessNotice } from './seatless-notice';
import { SpeakerSelector } from './speaker-selector';
import { choose, openRoom } from './testing';

// Mirrors `SeatlessComposerNotice.test.tsx`, `AutonomousRoomComposerNotice.test.tsx` and `RaisedHandChip.test.tsx`.

const PERCIVAL = seat('seat-percival', 'Percival Quoin');
const MABEL = seat('seat-mabel', 'Mabel Thrush');
const lines = () => [message('m-1', 'ASSISTANT', 'Good evening.')];

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a chat with no seat for the operator', () => {
  it('offers the company’s, and one of their own', async () => {
    new SalonServer(lines(), { participants: [PERCIVAL, MABEL] } as object);
    const { element, get, opened } = await openRoom(SeatlessNotice);
    const take = vi.spyOn(get(RoomSeats), 'take').mockResolvedValue();
    choose(element.querySelector('select')!, 'seat-mabel');
    button(element, 'Take over a character').click();
    expect(take).toHaveBeenCalledWith('seat-mabel');
    button(element, 'Add a character you play').click();
    expect(opened).toHaveBeenCalledWith('add-character', { asOperator: true });
  });

  it('takes the first when the one picked has gone', async () => {
    const server = new SalonServer(lines(), { participants: [PERCIVAL, MABEL] } as object);
    const { element, get, session, until } = await openRoom(SeatlessNotice);
    const take = vi.spyOn(get(RoomSeats), 'take').mockResolvedValue();
    choose(element.querySelector('select')!, 'seat-mabel');
    server.chat = { ...server.chat, participants: [PERCIVAL] };
    await session.data.fetchChat();
    await until(() => expect(element.querySelector('select')!.value).toBe('seat-percival'));
    button(element, 'Take over a character').click();
    expect(take).toHaveBeenCalledWith('seat-percival');
  });
});

describe('an autonomous room', () => {
  it('says how the run stands, by the shared list, and offers what may be done', async () => {
    const rooms = { rooms: [{ id: 'chat-1', title: 'The Night Shift', runState: 'stopped', runStateMessage: null }] };
    new SalonServer(lines(), { chatType: 'autonomous', runState: 'running', participants: [PERCIVAL, MABEL] } as object, { 'GET /api/v1/system/autonomous-rooms': rooms });
    const { element, opened, until, session } = await openRoom(AutonomousNotice);
    await until(() => expect(element.querySelector('.qt-badge')!.textContent).toBe('Stopped'));
    expect(button(element, 'Stop').disabled).toBe(true);
    button(element, 'Inform the cast').click();
    expect(opened).toHaveBeenCalledWith('inform');
    button(element, 'Edit Enclave').click();
    expect(session.editingEnclave()).toBe(true);
  });
});

describe('the raised hand', () => {
  it('is lowered while it is up, and put away once it is answered', async () => {
    new SalonServer(lines());
    const { element, session, until } = await openRoom(RaisedHandChip);
    expect(element.querySelector('[aria-live]')).not.toBeNull();
    const lower = vi.spyOn(session.streams, 'toggleRaisedHand').mockImplementation(() => undefined as never);
    session.streams.handStatus.set({ kind: 'raised' } as never);
    await until(() => button(element, 'Lower your hand'));
    button(element, 'Lower your hand').click();
    expect(lower).toHaveBeenCalled();
    session.streams.handStatus.set({ kind: 'unasked' } as never);
    await until(() => button(element, 'Dismiss the raised-hand note'));
    button(element, 'Dismiss the raised-hand note').click();
    await until(() => expect(element.querySelector('[data-hand-state]')).toBeNull());
  });
});

describe('the choice of speaker', () => {
  it('lists the seats the operator plays, and speaks as the one chosen', async () => {
    new SalonServer(lines(), { impersonatingParticipantIds: ['seat-percival'], activeTypingParticipantId: 'seat-percival' } as object);
    const { element, get, session, until } = await openRoom(SpeakerSelector);
    session.activeTypingParticipantId.set('seat-percival');
    const speakAs = vi.spyOn(get(RoomSeats), 'speakAs').mockResolvedValue();
    const menu = element.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
    await until(() => expect(menu.textContent).toContain('Speaking as Percival Quoin'));
    menu.click();
    await until(() => expect(element.querySelectorAll('[role="option"]')).toHaveLength(2));
    const option = (name: string) => [...element.querySelectorAll<HTMLElement>('[role="option"]')].find((one) => one.textContent?.includes(name))!;
    expect(option('Percival Quoin').getAttribute('aria-selected')).toBe('true');
    option('Ada Thimble').click();
    expect(speakAs).toHaveBeenCalledWith('seat-ada');
    await until(() => expect(element.querySelector('[role="listbox"]')).toBeNull());
  });
});
