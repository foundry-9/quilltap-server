import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { RoomControls } from '../salon/room-controls';
import { SalonServer, button, message, seat } from '../salon/testing';
import { ParticipantsSection } from './participants-section';
import { RoomSeats } from './room-seats';
import { RoomTurns } from './room-turns';
import { PROFILES, choose, openRoom } from './testing';


const PROFILE = { id: 'profile-1', name: 'Slow and Steady', provider: 'OPENAI_COMPATIBLE', modelName: 'tortoise' };
const ADA = seat('seat-ada', 'Ada Thimble', 'user');
const PERCIVAL = seat('seat-percival', 'Percival Quoin', 'llm', { connectionProfile: PROFILE });
const MABEL = seat('seat-mabel', 'Mabel Thrush', 'llm', { connectionProfile: PROFILE });

async function open(chat: object = {}) {
  const server = new SalonServer([message('m-1', 'ASSISTANT', 'Good evening.')], { participants: [ADA, PERCIVAL, MABEL], ...chat } as object, {
    'GET /api/v1/connection-profiles': { profiles: PROFILES },
  });
  const room = await openRoom(ParticipantsSection);
  const card = (name: string) => [...room.element.querySelectorAll<HTMLElement>('.participant-card')].find((one) => one.textContent?.includes(name))!;
  const field = <T extends HTMLElement>(name: string) => room.element.querySelector<T>(`[aria-label="${name}"]`)!;
  return { ...room, server, card, field };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a seat’s card', () => {
  it('nudges a character, and queues a seat the operator plays, taken over or their own (#672)', async () => {
    const { card, get, session, until } = await open();
    const nudge = vi.spyOn(get(RoomTurns), 'nudge').mockResolvedValue();
    const queue = vi.spyOn(get(RoomTurns), 'queue').mockResolvedValue();
    button(card('Percival Quoin'), 'Nudge').click();
    expect(nudge).toHaveBeenCalledWith('seat-percival');
    session.impersonatingParticipantIds.set(['seat-percival']);
    await until(() => button(card('Percival Quoin'), 'Queue'));
    button(card('Percival Quoin'), 'Queue').click();
    button(card('Ada Thimble'), 'Queue').click();
    expect(queue.mock.calls).toEqual([['seat-percival'], ['seat-ada']]);
  });

  it('is taken over and given back, and stays its model’s to set up', async () => {
    const { card, get, session, until } = await open();
    const take = vi.spyOn(get(RoomSeats), 'take').mockResolvedValue();
    const release = vi.spyOn(get(RoomSeats), 'release').mockResolvedValue();
    button(card('Percival Quoin'), 'Speak as Percival Quoin').click();
    expect(take).toHaveBeenCalledWith('seat-percival');
    session.impersonatingParticipantIds.set(['seat-percival']);
    await until(() => button(card('Percival Quoin'), 'Stop speaking as Percival Quoin'));
    expect(card('Percival Quoin').querySelector<HTMLSelectElement>('select')!.value).toBe('profile-1');
    button(card('Percival Quoin'), 'Stop speaking as Percival Quoin').click();
    expect(release).toHaveBeenCalledWith('seat-percival');
  });

  it('has the operator’s buttons on every character of their own, and none of a model’s', async () => {
    const BASIL = seat('seat-basil', 'Basil Inkwell', 'user');
    const { card, get, session, until } = await open({ participants: [ADA, BASIL, PERCIVAL, MABEL] });
    const names = (name: string) => [...card(name).querySelectorAll('button')].map((one) => one.getAttribute('aria-label') ?? one.textContent!.trim().replace(/\s+/g, ' '));
    for (const name of ['Ada Thimble', 'Basil Inkwell']) {
      expect(names(name)).toEqual(expect.arrayContaining(['Queue', 'Skip']));
      expect(names(name).filter((one) => /^(Speak as|Stop speaking|Remove|Whisper)/.test(one))).toEqual([]);
      expect(card(name).querySelector('input[type="range"]')).toBeNull();
    }
    expect(names('Percival Quoin')).not.toContain('Skip');

    const skip = vi.spyOn(get(RoomTurns), 'skip').mockResolvedValue();
    const next = vi.spyOn(get(RoomTurns), 'next').mockResolvedValue();
    const turnOf = (nextSpeakerId: string | null) => session.turnSelection.set({ nextSpeakerId, reason: 'user_turn', cycleComplete: false });
    turnOf('seat-basil');
    await until(() => expect(button(card('Basil Inkwell'), 'Skip').disabled).toBe(false));
    expect(button(card('Ada Thimble'), 'Skip').disabled).toBe(true);
    button(card('Basil Inkwell'), 'Skip').click();
    expect(skip).toHaveBeenCalledWith('seat-basil');
    expect(next).not.toHaveBeenCalled();
    turnOf(null);
    await until(() => expect(button(card('Ada Thimble'), 'Skip').disabled).toBe(false));
    button(card('Ada Thimble'), 'Skip').click();
    expect(next).toHaveBeenCalledOnce();
  });

  it('may skip a seat taken over, and gives it back too', async () => {
    const { card, session, until } = await open();
    session.impersonatingParticipantIds.set(['seat-percival']);
    await until(() => button(card('Percival Quoin'), 'Skip'));
    expect(button(card('Percival Quoin'), 'Stop speaking as Percival Quoin')).toBeTruthy();
  });

  it('says that a character has left, where React’s select says Active', async () => {
    const { field } = await open({ participants: [ADA, PERCIVAL, { ...MABEL, status: 'removed', isActive: false }] });
    const standing = field<HTMLSelectElement>('Participation status for Mabel Thrush');
    expect(standing.selectedOptions[0].textContent).toBe('Removed');
    expect([...field<HTMLSelectElement>('Participation status for Percival Quoin').options].map((o) => o.textContent)).toEqual(['Active', 'Silent', 'Absent']);
  });

  it('sets who plays the seat and how it stands', async () => {
    const { field, get, until } = await open();
    const controls = get(RoomControls);
    const profile = vi.spyOn(controls, 'setConnectionProfile').mockResolvedValue();
    const status = vi.spyOn(controls, 'setSeatStatus').mockResolvedValue(undefined as never);
    await until(() => expect(field<HTMLSelectElement>('Connection profile for Percival Quoin').options.length).toBe(4));
    choose(field('Connection profile for Percival Quoin'), '__user__');
    expect(profile.mock.calls[0].slice(0, 3)).toEqual(['seat-percival', null, 'user']);
    choose(field('Connection profile for Percival Quoin'), 'profile-2');
    expect(profile.mock.calls[1].slice(0, 3)).toEqual(['seat-percival', 'profile-2', 'llm']);
    choose(field('Participation status for Mabel Thrush'), 'absent');
    expect(status).toHaveBeenCalledWith('seat-mabel', { status: 'absent', isActive: false });
  });

  it('offers a word aside among three, and Remove while another is left to answer', async () => {
    const three = await open();
    three.card('Mabel Thrush').querySelector<HTMLButtonElement>('[aria-label="Whisper to Mabel Thrush"]')!.click();
    expect(three.opened).toHaveBeenCalledWith('whisper', { participantId: 'seat-mabel' });
    expect(three.field('Remove Mabel Thrush from chat')).not.toBeNull();
    expect(three.field('Remove Ada Thimble from chat')).toBeNull();
    clearBody();
    const two = await open({ participants: [ADA, PERCIVAL] });
    expect(two.field('Whisper to Percival Quoin')).toBeNull();
    expect(two.field('Remove Percival Quoin from chat')).toBeNull();
  });
});

describe('the turns', () => {
  it('offers Next Round in Turns mode, and not while it is paused', async () => {
    const { element, get, session, until } = await open({ turnMode: 'turns' });
    const next = vi.spyOn(get(RoomTurns), 'next').mockResolvedValue();
    button(element, 'Next Round').click();
    expect(next).toHaveBeenCalled();
    await session.setPauseState(true);
    await until(() => expect(element.textContent).not.toContain('Next Round'));
  });

  it('sets the mode the chat is in', async () => {
    const { element, get, until } = await open({ turnMode: 'turns' });
    const set = vi.spyOn(get(RoomControls), 'setTurnPosition').mockResolvedValue(undefined as never);
    const radio = (name: string) => [...element.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]')].find((one) => (one.getAttribute('aria-label') ?? one.textContent?.trim() ?? '').startsWith(name) || one.closest('label')?.textContent?.trim() === name)!;
    await until(() => expect(radio('Turns')).toBeTruthy());
    radio('Manual').click();
    expect(set).toHaveBeenCalledWith('manual');
  });
});
