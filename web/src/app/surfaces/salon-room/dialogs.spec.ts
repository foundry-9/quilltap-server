import { Component, ChangeDetectionStrategy } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ACCEPTED_IMAGE_ACCEPT, ACCEPTED_IMAGE_FORMATS } from '@/lib/files/accepted-image-types';

import '../../editor/spec-harness';
import { clearBody, pressKey } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { CHAT_ID, SalonServer, button, message, seat } from '../salon/testing';
import { AddCharacterDialog } from './add-character-dialog';
import { AllLlmPauseDialog } from './all-llm-pause-dialog';
import { BulkReplaceDialog } from './bulk-replace-dialog';
import { CreateNpcDialog } from './create-npc-dialog';
import { RoomSeats } from './room-seats';
import { RoomTurns } from './room-turns';
import { SelectLlmProfileDialog } from './select-llm-profile-dialog';
import { PROFILES, choose, openRoom, write, writeRich } from './testing';

const act = (action: string, method = 'POST') => `${method} /api/v1/chats/${CHAT_ID}?action=${action}`;


const ADD = act('add-participant');
const CHARACTERS = [
  { id: 'character-seat-percival', name: 'Percival Quoin' },
  { id: 'c-mabel', name: 'Mabel Thrush', title: 'Milliner', defaultConnectionProfileId: 'profile-1' },
  { id: 'c-horace', name: 'Horace Pym', npc: true },
];
const lines = () => [
  message('m-1', 'USER', 'Good evening.'),
  message('m-2', 'ASSISTANT', 'Is it?'),
  message('m-3', 'ASSISTANT', 'I had not noticed.'),
];
const dialog = (name?: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].find((one) => !name || one.textContent?.includes(name)) ?? null;
const row = (name: string) => [...dialog()!.querySelectorAll('button')].find((one) => one.textContent?.includes(name));

const rich = (name: string) => dialog()!.querySelector<HTMLElement>(`[contenteditable][aria-label="${name}"]`)!;
/** Longer than the old React dialog waited before it took the focus back. */
const aMomentLater = () => new Promise((resolve) => setTimeout(resolve, 150));

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Add Character', () => {
  async function open(payload?: object, answers: Record<string, unknown> = {}, chat: object = {}) {
    const server = new SalonServer(lines(), chat, {
      'GET /api/v1/characters': { characters: CHARACTERS },
      'GET /api/v1/connection-profiles': { profiles: PROFILES },
      ...answers,
    });
    const room = await openRoom(AddCharacterDialog, payload);
    await room.until(() => expect(row('Mabel Thrush')).toBeTruthy());
    const controlledBy = () => dialog()!.querySelector<HTMLSelectElement>('#controlledBy, select')!;
    const pick = async (name: string) => {
      row(name)!.click();
      await room.until(() => expect(controlledBy()).toBeTruthy());
    };
    return { ...room, server, pick, controlledBy, arrivals: () => server.asked('POST', '/api/v1/chats/chat-1?action=add-participant').map((r) => r.body) };
  }

  it('offers nobody already here, and is found by name or title', async () => {
    const { until } = await open();
    expect(row('Percival Quoin')).toBeUndefined();
    write(dialog()!.querySelector<HTMLInputElement>('input')!, 'milli');
    await until(() => expect(row('Horace Pym')).toBeUndefined());
    expect(row('Mabel Thrush')).toBeTruthy();
  });

  it('offers to make somebody new when everybody is here, or nobody is found', async () => {
    new SalonServer(lines(), {}, { 'GET /api/v1/characters': { characters: CHARACTERS.slice(0, 1) }, 'GET /api/v1/connection-profiles': { profiles: PROFILES } });
    const { until } = await openRoom(AddCharacterDialog);
    await until(() => expect(dialog()?.textContent).toContain('All your characters are already in this chat'));
    expect(row('Create New NPC')).toBeTruthy();
    expect(row('Summon from Lore')).toBeTruthy();
    write(dialog()!.querySelector<HTMLInputElement>('input')!, 'nobody');
    await until(() => expect(dialog()!.textContent).toContain('No matching characters found'));
    expect(row('Create New NPC')).toBeTruthy();
  });

  it('starts on the search', async () => {
    const { until } = await open();
    await until(() => expect(document.activeElement).toBe(dialog()!.querySelector('input')));
  });

  it('never takes the focus back from another field', async () => {
    const { pick, fixture } = await open();
    const search = dialog()!.querySelector<HTMLInputElement>('input')!;
    await pick('Mabel Thrush');
    rich('Join scenario').focus();
    writeRich(fixture, 'Join scenario', 'She came in ');
    await aMomentLater();
    expect(document.activeElement).toBe(rich('Join scenario'));
    expect(search.value).toBe('');
  });

  it('starts from the character’s own profile, and keeps the operator’s pick for that character alone (#274)', async () => {
    const { pick, controlledBy, until } = await open();
    await pick('Mabel Thrush');
    await until(() => expect(controlledBy().value).toBe('profile-1'));
    choose(controlledBy(), 'profile-2');
    await until(() => expect(controlledBy().value).toBe('profile-2'));
    row('Horace Pym')!.click();
    await until(() => expect(controlledBy().value).toBe('profile-2'));
    row('Mabel Thrush')!.click();
    await until(() => expect(controlledBy().value).toBe('profile-1'));
  });

  it('brings them in, tells the Green Room, and closes', async () => {
    const { pick, arrivals, closed, toasts, until, session } = await open(undefined, { [ADD]: { success: true } });
    await pick('Mabel Thrush');
    await until(() => expect(button(dialog()!, 'Add Character').disabled).toBe(false));
    button(dialog()!, 'Add Character').click();
    await until(() => expect(closed).toHaveBeenCalled());
    expect(arrivals()).toEqual([{ type: 'CHARACTER', characterId: 'c-mabel', controlledBy: 'llm', hasHistoryAccess: false, connectionProfileId: 'profile-1', narrate: true }]);
    expect(toasts.success).toHaveBeenCalledWith('Mabel Thrush has joined the chat');
    expect(session.chat()).toBeTruthy();
  });

  it('starts as the operator’s where they asked for one they play, and asks before an autonomous room is given up', async () => {
    const { pick, controlledBy, arrivals, confirm, until } = await open({ asOperator: true }, { [ADD]: { success: true } }, { chatType: 'autonomous' });
    await pick('Mabel Thrush');
    expect(controlledBy().value).toBe('__user_impersonation__');
    confirm.mockResolvedValueOnce(false);
    button(dialog()!, 'Add Character').click();
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(arrivals()).toEqual([]);
    button(dialog()!, 'Add Character').click();
    await until(() => expect(arrivals()).toEqual([expect.objectContaining({ controlledBy: 'user', convertToSalon: true })]));
  });

  it('stays, with what was chosen, when the server refuses', async () => {
    const { pick, closed, toasts, until } = await open(undefined, { [ADD]: () => jsonResponse({ error: 'The house is full.' }, 400) });
    await pick('Mabel Thrush');
    button(dialog()!, 'Add Character').click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The house is full.'));
    expect(closed).not.toHaveBeenCalled();
  });

  it('asks before a join scenario that was typed is thrown away', async () => {
    const { pick, closed, confirm, until, fixture } = await open();
    await pick('Mabel Thrush');
    writeRich(fixture, 'Join scenario', 'She came in by the window.');
    confirm.mockResolvedValue(false);
    await until(() => {
      pressKey('Escape');
      expect(confirm).toHaveBeenCalled();
    });
    // The answer is weighed before the page goes.
    await until(() => expect(confirm.mock.settledResults.at(-1)?.type).toBe('fulfilled'));
    expect(closed).not.toHaveBeenCalled();
  });
});

@Component({
  selector: 'qt-made-on-the-spot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CreateNpcDialog],
  template: `<qt-create-npc-dialog (created)="made($event)" />`,
})
class MadeOnTheSpot {
  protected readonly made = (id: string) => made(id);
}
const made = vi.fn();

describe('Create Ad-hoc NPC', () => {
  it('starts on the name', async () => {
    new SalonServer(lines(), {}, { 'GET /api/v1/connection-profiles': { profiles: PROFILES } });
    const { until } = await openRoom(MadeOnTheSpot);
    await until(() => expect(document.activeElement?.id).toBe('npc-name'));
  });

  it('never takes the focus back from another field', async () => {
    new SalonServer(lines(), {}, { 'GET /api/v1/connection-profiles': { profiles: PROFILES } });
    const { until, fixture } = await openRoom(MadeOnTheSpot);
    const name = () => dialog()!.querySelector<HTMLInputElement>('#npc-name')!;
    await until(() => expect(name()).toBeTruthy());
    write(name(), 'Horace Pym');
    rich('NPC description').focus();
    writeRich(fixture, 'NPC description', 'A footman ');
    await aMomentLater();
    expect(document.activeElement).toBe(rich('NPC description'));
    expect(name().value).toBe('Horace Pym');
  });

  it('offers only the pictures the server takes, and refuses another before anything is made (#1067)', async () => {
    new SalonServer(lines(), {}, { 'GET /api/v1/connection-profiles': { profiles: PROFILES } });
    const { until, toasts } = await openRoom(MadeOnTheSpot);
    const picker = () => dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
    await until(() => expect(picker()).toBeTruthy());
    expect(picker().accept).toBe(ACCEPTED_IMAGE_ACCEPT);
    const pick = (file: File) => {
      Object.defineProperty(picker(), 'files', { configurable: true, value: [file] });
      picker().dispatchEvent(new Event('change'));
    };
    pick(new File(['x'], 'holiday.heic', { type: 'image/heic' }));
    expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining(ACCEPTED_IMAGE_FORMATS));
    await until(() => expect(dialog()!.textContent).toContain('No image selected'));
    pick(new File(['x'], 'holiday.png', { type: 'image/png' }));
    await until(() => expect(dialog()!.textContent).toContain('holiday.png'));
  });

  it('sends what was written, and hands the new character on', async () => {
    const server = new SalonServer(lines(), {}, {
      'GET /api/v1/connection-profiles': { profiles: PROFILES },
      'POST /api/v1/characters': { character: { id: 'c-new' } },
    });
    const { until, toasts, fixture } = await openRoom(MadeOnTheSpot);
    await until(() => expect(dialog()!.querySelector<HTMLSelectElement>('#npc-profile')?.value).toBe('profile-2'));
    expect(button(dialog()!, 'Create NPC').disabled).toBe(true);
    write(dialog()!.querySelector<HTMLInputElement>('#npc-name')!, ' Horace Pym ');
    writeRich(fixture, 'NPC description', 'Of few words.');
    await until(() => expect(button(dialog()!, 'Create NPC').disabled).toBe(false));
    button(dialog()!, 'Create NPC').click();
    await until(() => expect(made).toHaveBeenCalledWith('c-new'));
    expect(server.asked('POST', '/api/v1/characters')[0].body).toEqual({
      npc: true,
      name: 'Horace Pym',
      description: 'Of few words.',
      personality: 'Of few words.',
      defaultConnectionProfileId: 'profile-2',
    });
    expect(toasts.success).toHaveBeenCalledWith('NPC "Horace Pym" created successfully');
  });
});

describe('Bulk Character Replace', () => {
  it('counts the lines, and gives them to another', async () => {
    const server = new SalonServer(lines(), {}, { [act('bulk-reattribute')]: { messagesUpdated: 2, memoriesDeleted: 1 } });
    const { closed, toasts, until } = await openRoom(BulkReplaceDialog);
    const select = (id: string) => dialog()!.querySelector<HTMLSelectElement>(`#qt-bulk-replace-${id}`)!;
    choose(select('from'), 'seat-percival');
    await until(() => expect(select('to').disabled).toBe(false));
    expect([...select('to').options].map((o) => o.value)).not.toContain('seat-percival');
    choose(select('to'), 'seat-ada');
    await until(() => expect(dialog()!.textContent).toContain('2 messages will be re-attributed'));
    button(dialog()!, 'Re-attribute Messages').click();
    await until(() => expect(closed).toHaveBeenCalled());
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=bulk-reattribute')[0].body).toEqual({ sourceParticipantId: 'seat-percival', targetParticipantId: 'seat-ada', roleFilter: 'both' });
    expect(toasts.success).toHaveBeenCalledWith('2 messages re-attributed to Ada Thimble. 1 memory deleted.');
  });

  const notices = () => [
    message('n-1', 'ASSISTANT', 'Percival Quoin has joined.', { participantId: null, systemSender: 'host' }),
    message('n-2', 'ASSISTANT', 'You came by the garden door.', { participantId: null, systemSender: 'host', targetParticipantIds: ['seat-percival'] }),
    message('n-3', 'ASSISTANT', 'Dinner is served.', { participantId: null, customAnnouncer: { kind: 'custom', displayName: 'The Bell' } }),
    message('n-4', 'TOOL', '{}', { participantId: null }),
  ];

  it('does not take the Staff\'s notices for lines of yours', async () => {
    new SalonServer([...lines(), ...notices()]);
    const { until } = await openRoom(BulkReplaceDialog);
    await until(() => expect(dialog()!.querySelectorAll('#qt-bulk-replace-from option').length).toBeGreaterThan(1));
    expect(dialog()!.textContent).not.toContain('Unassigned (You)');
  });

  it('counts only your own lines under Unassigned (You)', async () => {
    new SalonServer([...lines(), ...notices(), message('m-4', 'USER', 'So I see.', { participantId: null })]);
    const { until } = await openRoom(BulkReplaceDialog);
    const select = (id: string) => dialog()!.querySelector<HTMLSelectElement>(`#qt-bulk-replace-${id}`)!;
    await until(() => expect(dialog()!.textContent).toContain('Unassigned (You)'));
    choose(select('from'), '__UNASSIGNED__');
    await until(() => expect(select('to').disabled).toBe(false));
    choose(select('to'), 'seat-ada');
    await until(() => expect(dialog()!.textContent).toContain('1 message will be re-attributed'));
  });
});

describe('Hand Off Character to AI', () => {
  it('gives the seat to the default profile unless another is chosen', async () => {
    new SalonServer(lines(), {}, { 'GET /api/v1/connection-profiles': { profiles: PROFILES } });
    const { get, closed, until } = await openRoom(SelectLlmProfileDialog, { participantId: 'seat-percival' });
    const handOff = vi.spyOn(get(RoomSeats), 'handOff').mockResolvedValue();
    await until(() => expect(dialog()!.querySelector<HTMLInputElement>('input:checked')?.value).toBe('profile-2'));
    button(dialog()!, 'Assign & Hand Off').click();
    expect(handOff).toHaveBeenCalledWith('seat-percival', 'profile-2');
    expect(closed).toHaveBeenCalled();
  });
});

describe('All Characters Controlled by AI', () => {
  it('lifts the pause and then asks for the next turn (bug 139), stops, or takes a seat', async () => {
    new SalonServer(lines(), { allLLMPauseTurnCount: 6, participants: [seat('seat-percival', 'Percival Quoin')] } as object);
    const { get, session, closed } = await openRoom(AllLlmPauseDialog);
    const order: string[] = [];
    vi.spyOn(session, 'setPauseState').mockImplementation(async (paused) => void order.push(`paused ${paused}`));
    vi.spyOn(get(RoomTurns), 'next').mockImplementation(async () => void order.push('next'));
    const take = vi.spyOn(get(RoomSeats), 'take').mockResolvedValue();
    expect(dialog()!.textContent).toContain('6 turns');
    button(dialog()!, 'Continue (6 more turns)').click();
    await vi.waitFor(() => expect(order).toEqual(['paused false', 'next']));
    button(dialog()!, 'Stop').click();
    expect(order.at(-1)).toBe('paused true');
    [...dialog()!.querySelectorAll('button')].find((one) => one.textContent?.includes('Play as Percival Quoin'))!.click();
    expect(take).toHaveBeenCalledWith('seat-percival');
    expect(closed).toHaveBeenCalledTimes(3);
  });
});
