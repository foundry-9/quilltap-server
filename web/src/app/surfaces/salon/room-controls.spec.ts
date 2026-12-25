import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { InventoryDialog } from '../inventory/inventory-dialog';
import { NewChatDialogs } from '../new-chat/new-chat-dialogs';
import { WardrobeDialog } from '../wardrobe/wardrobe-dialog';
import { RoomControls } from './room-controls';
import { SALON_PROVIDERS } from './salon-session';
import { CHAT_ID, SalonServer, connectSession, openSalon, seat } from './testing';

@Component({ selector: 'qt-controlled-salon', changeDetection: ChangeDetectionStrategy.OnPush, template: '', providers: [...SALON_PROVIDERS, RoomControls] })
class ControlledSalon {
  readonly session = connectSession();
  readonly controls = inject(RoomControls);
}

const PUT = `PUT /api/v1/chats/${CHAT_ID}`;
const act = (action: string) => `POST /api/v1/chats/${CHAT_ID}?action=${action}`;
const open = async (server: SalonServer) => ({ ...(await openSalon(ControlledSalon, [fakeSession().provider])), server });

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('RoomControls', () => {
  it('sets a choice at once, and puts it back, aloud, when the server refuses it', async () => {
    const { host, session, toasts } = await open(new SalonServer([], { showThinking: true }, { [PUT]: () => jsonResponse({}, 500) }));
    const writing = host.controls.choose('showThinking', false);
    expect(session.chat()?.showThinking).toBe(false);
    expect(await writing).toBe(false);
    expect(session.chat()?.showThinking).toBe(true);
    expect(toasts.error).toHaveBeenCalledWith('Could not update Thinking visibility');
  });

  it('pauses without touching the turn mode, and lifts the pause with every other position', async () => {
    const { host, session, server } = await open(new SalonServer([], { turnMode: 'storyteller' } as object));
    await host.controls.setTurnPosition('manual');
    expect(session.isPaused()).toBe(true);
    expect(session.chat()?.turnMode).toBe('storyteller');
    await host.controls.setTurnPosition('turns');
    expect(server.asked('PUT', '/api/v1/chats/').map((r) => r.body)).toEqual([
      { chat: { isPaused: true } },
      { chat: { isPaused: false }, turnMode: 'turns' },
    ]);
  });

  it('continues elsewhere with the same company, the operator’s own character ticked as theirs', async () => {
    const { host } = await open(new SalonServer([], { projectId: 'p-1' } as object));
    const openFrom = vi.spyOn(TestBed.inject(NewChatDialogs), 'openFrom').mockImplementation(() => {});
    host.controls.continueElsewhere();
    expect(openFrom.mock.calls[0][0]).toMatchObject({
      continuationFromChatId: CHAT_ID,
      projectId: 'p-1',
      characterName: 'Percival Quoin',
      initialSelectedCharacterIds: ['character-seat-percival'],
      initialUserCharacterIds: ['character-seat-ada'],
      autonomous: false,
    });
  });

  it('opens a seat’s wardrobe and inventory in this chat', async () => {
    const { host } = await open(new SalonServer());
    const wardrobe = vi.spyOn(TestBed.inject(WardrobeDialog), 'open').mockImplementation(() => {});
    const inventory = vi.spyOn(TestBed.inject(InventoryDialog), 'open').mockImplementation(() => {});
    host.controls.openWardrobe('seat-percival');
    host.controls.openInventory('seat-percival');
    host.controls.openInventory('seat-gone');
    const there = { characterId: 'character-seat-percival', chatId: CHAT_ID };
    expect(wardrobe.mock.calls).toEqual([[there]]);
    expect(inventory.mock.calls).toEqual([[there]]);
  });

  it('asks before a character is removed', async () => {
    const { host, server, confirm, toasts } = await open(new SalonServer());
    confirm.mockResolvedValueOnce(false);
    await host.controls.removeCharacter('seat-percival');
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=remove`)).toEqual([]);
    await host.controls.removeCharacter('seat-percival');
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=remove`)[0].body).toEqual({ participantId: 'seat-percival' });
    expect(toasts.success).toHaveBeenCalledWith('Percival Quoin has been removed from the chat');
  });

  it('asks before a seat taken in an autonomous room makes it an ordinary chat', async () => {
    const { host, server } = await open(new SalonServer([], { chatType: 'autonomous', participants: [seat('seat-percival', 'Percival Quoin')] } as object));
    const convert = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await host.controls.setConnectionProfile('seat-percival', null, 'user', convert);
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=update`)).toEqual([]);
    await host.controls.setConnectionProfile('seat-percival', null, 'user', convert);
    expect(convert).toHaveBeenCalledWith('Percival Quoin');
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=update`)[0].body).toEqual({ updateParticipant: { participantId: 'seat-percival', controlledBy: 'user', convertToSalon: true } });
  });

  it('writes a talkativeness once, when the slider rests', async () => {
    const { host, server } = await open(new SalonServer());
    for (const value of [0.2, 0.5, 0.8]) host.controls.setTalkativeness('seat-percival', value);
    await vi.waitFor(() => expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=update`)).toHaveLength(1), { timeout: 2000 });
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=update`)[0].body).toEqual({ updateParticipant: { participantId: 'seat-percival', talkativeness: 0.8 } });
  });

  it('shows a repainted portrait when the chat says it is worn', async () => {
    const { host, session, server, realtime, toasts, until } = await open(new SalonServer([], {}, { [act('regenerate-avatar')]: {} }));
    await host.controls.regenerateAvatar('seat-percival');
    realtime.hint('chats');
    server.chat = { ...server.chat, participants: [seat('seat-percival', 'Percival Quoin', 'llm', { character: { id: 'character-seat-percival', name: 'Percival Quoin', avatarUrl: '/new.webp' } })] };
    await until(() => {
      realtime.hint('chats');
      expect(toasts.info).toHaveBeenCalledWith('Avatar updated');
    });
    expect(session.chat()?.participants[0].character?.avatarUrl).toBe('/new.webp');
  });
});
