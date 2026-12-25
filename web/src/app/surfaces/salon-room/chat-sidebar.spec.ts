import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { takePendingMessageReveal } from '@/lib/chat/message-navigation';
import type { GreenRoomState } from '@/lib/ui/salon/green-room';

import { clearBody } from '../../testing/dom';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { SalonSession } from '../salon/salon-session';
import { CHAT_ID, HeldTurn, SalonServer, button, message } from '../salon/testing';
import { ChatUpkeep } from '../salon-keeping/chat-upkeep';
import { ChatSidebar } from './chat-sidebar';
import { ConceptsNamed } from './concepts-named';
import { GreenRoomPanel } from './green-room-panel';
import { EditContentSection, OrganizeSection } from './organize-section';
import { RoomDrawer } from './room-drawer';
import { openRoom, write } from './testing';


const lines = () => [message('m-1', 'ASSISTANT', 'Good evening.')];

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const header = (root: ParentNode, title: string) =>
  [...root.querySelectorAll<HTMLElement>('[aria-expanded]')].find((one) => one.textContent?.trim().startsWith(title))!;

describe('the drawer', () => {
  it('starts as a strip, and remembers that it was opened', async () => {
    new SalonServer(lines());
    const { element, until } = await openRoom(ChatSidebar);
    button(element, 'Expand chat sidebar').click();
    await until(() => expect(element.querySelector('.qt-chat-sidebar')).not.toBeNull());
    await until(() => expect(localStorage.getItem('quilltap.chat-sidebar.collapsed')).toBe('false'));
    expect(element.textContent).toContain('1 character');
    button(element, 'Collapse chat sidebar').click();
    await until(() => expect(element.querySelector('.qt-chat-sidebar')).toBeNull());
  });

  it('has one section open at a time, and none for concepts when nothing is named', async () => {
    localStorage.setItem('quilltap.chat-sidebar.collapsed', 'false');
    new SalonServer(lines());
    const { element, until } = await openRoom(ChatSidebar);
    await until(() => expect(element.querySelector('[role="radiogroup"]')).not.toBeNull());
    expect(header(element, 'Concepts Named')).toBeUndefined();
    header(element, 'Organize').click();
    await until(() => expect(element.textContent).toContain('Export Markdown'));
    expect(element.querySelector('[role="radiogroup"]')).toBeNull();
  });

  it('keeps a scene that was typed when its section is folded', async () => {
    localStorage.setItem('quilltap.chat-sidebar.collapsed', 'false');
    new SalonServer(lines(), { scenarioText: 'A quiet parlour.' } as object);
    const { element, until } = await openRoom(ChatSidebar);
    header(element, 'Chat').click();
    const box = () => element.querySelector<HTMLTextAreaElement>('textarea');
    await until(() => expect(box()?.value).toBe('A quiet parlour.'));
    write(box()!, 'A loud parlour.');
    header(element, 'Participants').click();
    await until(() => expect(box()).toBeNull());
    header(element, 'Chat').click();
    await until(() => expect(box()?.value).toBe('A loud parlour.'));
  });

  it('is widened by the keys, within its bounds, and keeps the width', async () => {
    localStorage.setItem('quilltap.chat-sidebar.collapsed', 'false');
    new SalonServer(lines());
    const { element, until, get } = await openRoom(ChatSidebar);
    const edge = () => element.querySelector<HTMLElement>('[role="separator"]')!;
    await until(() => expect(edge().getAttribute('aria-valuenow')).toBe('288'));
    edge().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await until(() => expect(edge().getAttribute('aria-valuenow')).toBe('304'));
    edge().dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(get(RoomDrawer).width()).toBe(240);
    await until(() => expect(localStorage.getItem('quilltap.chat-sidebar.width')).toBe('240'));
  });
});

describe('Organize', () => {
  it('asks the server for the chat’s two exports', async () => {
    new SalonServer(lines());
    const { element } = await openRoom(OrganizeSection);
    const hrefs: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      hrefs.push(this.getAttribute('href') ?? '');
    });
    button(element, 'Export').click();
    button(element, 'Export Markdown').click();
    await vi.waitFor(() => expect(hrefs).toEqual([`/api/v1/chats/${CHAT_ID}?action=export`, `/api/v1/chats/${CHAT_ID}?action=export-markdown`]));
  });
});

describe('The chat’s upkeep', () => {
  it('is one press away in Organize and Edit Content', async () => {
    new SalonServer(lines(), {}, { [`GET /api/v1/memories?chatId=${CHAT_ID}`]: { memoryCount: 3 } });
    const organize = await openRoom(OrganizeSection);
    const rebuild = vi.spyOn(organize.get(ChatUpkeep), 'rebuildSummary').mockResolvedValue();
    button(organize.element, 'Rebuild Summary…').click();
    expect(rebuild).toHaveBeenCalledOnce();
    TestBed.resetTestingModule();

    const edit = await openRoom(EditContentSection);
    const upkeep = edit.get(ChatUpkeep);
    const again = vi.spyOn(upkeep, 'reextractMemories').mockResolvedValue();
    const forget = vi.spyOn(upkeep, 'deleteMemories').mockResolvedValue();
    edit.session.data.chatMemoryCount.set(3);
    await edit.until(() => expect(button(edit.element, 'Delete Memories (3)').disabled).toBe(false));
    button(edit.element, 'Delete Memories (3)').click();
    button(edit.element, 'Re-extract Memories').click();
    expect(forget).toHaveBeenCalledOnce();
    expect(again).toHaveBeenCalledOnce();
  });
});

describe('Concepts Named', () => {
  it('lists who was named and is not here, by the word used, and goes to the line', async () => {
    const mention = { kind: 'person', messageId: 'm-1', characterId: 'c-mabel', text: 'the milliner', avatarUrl: null, card: { name: 'Mabel Thrush', aliases: ['the milliner'] } };
    new SalonServer(lines(), {}, { [`GET /api/v1/chats/${CHAT_ID}?action=absent-mentions`]: { mentions: [mention] } });
    const { element, until } = await openRoom(ConceptsNamed);
    await until(() => expect(element.textContent).toContain('Mabel Thrush'));
    expect(element.textContent).toContain('as “the milliner”');
    button(element, 'Mabel Thrush: go to where it is first named').click();
    expect(takePendingMessageReveal(CHAT_ID)).toBe('m-1');
  });

  it('shows no picture while pictures are hidden', async () => {
    const person = { kind: 'person', messageId: 'm-1', characterId: 'c-mabel', text: 'Mabel Thrush', avatarUrl: '/mabel.png', card: { name: 'Mabel Thrush', aliases: [], facts: [] } };
    const thing = { kind: 'thing', messageId: 'm-1', entryId: 'e-1', text: 'The Gilded Kettle', card: { name: 'The Gilded Kettle', aliases: [], imageFileId: 'f-1', origin: { scope: 'general' } } };
    new SalonServer(lines(), {}, {
      [`GET /api/v1/chats/${CHAT_ID}?action=absent-mentions`]: { mentions: [person] },
      [`GET /api/v1/chats/${CHAT_ID}?action=atlas-mentions`]: { mentions: [thing] },
    });
    const hidden = signal(false);
    const { element, until } = await openRoom(ConceptsNamed, undefined, [{ provide: IMAGES_HIDDEN, useValue: hidden }]);
    await until(() => expect(element.querySelectorAll('img')).toHaveLength(2));
    const kettle = button(element, 'The Gilded Kettle: go to where it is first named');
    kettle.focus();
    await until(() => expect(document.querySelector('[role="tooltip"] img')).not.toBeNull());
    hidden.set(true);
    await until(() => expect(document.querySelectorAll('img')).toHaveLength(0));
    expect(document.querySelector('[role="tooltip"]')!.textContent).toContain('The Gilded Kettle');
    expect(element.querySelectorAll('.qt-chat-concepts-thumb-empty')).toHaveLength(2);
  });
});

@Component({
  selector: 'qt-green-room-corner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GreenRoomPanel],
  template: `
    @if (room(); as room) {
      <qt-green-room-panel [room]="room" />
    }
  `,
})
class GreenRoomCorner {
  private readonly session = inject(SalonSession);
  protected readonly room = computed(
    () => this.session.pinnedGreenRoom() ?? this.session.renderItems().map((item) => (item as { room?: GreenRoomState }).room).find(Boolean),
  );
}

describe('the Green Room', () => {
  it('shows what is packed while it runs, and keeps the record once it is closed', async () => {
    new SalonServer(lines());
    const { element, session, until } = await openRoom(GreenRoomCorner);
    session.beginGreenRoom('Mabel Thrush arrives');
    const held = new HeldTurn();
    const reading = session.streams.readGreenRoom(held.response);
    held.frame({ kind: 'greenRoom', greenRoom: { event: 'inventory', characterId: 'c-mabel', characterName: 'Mabel Thrush', items: ['opera glasses'] } });
    await until(() => expect(element.querySelector('.qt-green-room-packed')?.textContent ?? '').toContain('carries opera glasses'));
    expect(element.querySelector('[role="status"]')).not.toBeNull();
    held.end();
    await reading;
    await until(() => expect(element.textContent).toContain('the curtain is up.'));
    button(element, 'Close the Green Room; its record stays in the conversation').click();
    await until(() => expect(element.querySelector('.qt-green-room-docked')).not.toBeNull());
    if (!element.querySelector('.qt-green-room-packed')) element.querySelector<HTMLButtonElement>('.qt-green-room-disclosure')!.click();
    await until(() => expect(element.querySelector('.qt-green-room-packed')?.textContent ?? '').toContain('opera glasses'));
  });
});
