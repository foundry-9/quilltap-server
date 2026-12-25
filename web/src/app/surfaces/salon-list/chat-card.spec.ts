import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import type { ChatCardData } from '@/lib/ui/chat-card';

import { DataFeedback } from '../../data/feedback';
import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { ChatCard, type ChatCardAction } from './chat-card';

const CHAT: ChatCardData = {
  id: 'chat-1',
  title: 'The lamp room',
  messageCount: 3,
  memoryCount: 2,
  participants: [
    { id: 'a', name: 'Odile' },
    { id: 'b', name: 'Tobias' },
  ],
  createdAt: '2026-01-01T12:00:00Z',
  updatedAt: '2026-01-01T12:00:00Z',
  scriptoriumStatus: 'none',
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatCard],
  template: `
    <qt-chat-card
      [chat]="chat()"
      [action]="action()"
      [showAvatars]="avatars()"
      [showPreview]="true"
      [highlighted]="highlighted()"
      characterName="Odile"
      (deleted)="heard('deleted', $event)"
      (removed)="heard('removed', $event)"
      (memoriesPressed)="heard('memories', $event)"
      (renderPressed)="heard('render', $event)"
    />
  `,
})
class Host {
  readonly chat = signal(CHAT);
  readonly action = signal<ChatCardAction | null>(null);
  readonly avatars = signal(true);
  readonly highlighted = signal(false);
  readonly log: string[] = [];
  heard(what: string, id: string): void {
    this.log.push(`${what} ${id}`);
  }
}

function open(chat: Partial<ChatCardData> = {}) {
  const openTab = vi.fn();
  const { fetchImpl } = routedFetch({
    'GET /api/v1/characters?controlledBy=user': {
      characters: [
        { id: 'w1', name: 'Wren', title: 'of the Quay' },
        { id: 'w2', name: 'Wren', title: 'of the Moor' },
      ],
    },
    'GET /api/v1/settings/chat': {},
    'GET /api/v1/system/unlock': { state: 'resolved' },
    'GET /api/v1/tags': { tags: [] },
  });
  vi.stubGlobal('fetch', fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [
    { provide: WorkspaceService, useValue: { openTab } },
    { provide: Router, useValue: { navigateByUrl: vi.fn() } },
    { provide: DataFeedback, useExisting: ToastService },
  ]);
  const { fixture, element } = mount(Host);
  fixture.componentInstance.chat.set({ ...CHAT, ...chat });
  fixture.detectChanges();
  const card = element.querySelector<HTMLElement>('.chat-card')!;
  const named = (name: string) => card.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  return { host: fixture.componentInstance, card, named, openTab, refresh: () => settle(fixture) };
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('qt-chat-card', () => {
  it('is itself the card: a button with the theme’s hook', () => {
    const { card } = open();
    expect(card.tagName).toBe('QT-CHAT-CARD');
    expect(card.classList.contains('qt-entity-card')).toBe(true);
    expect(card.getAttribute('role')).toBe('button');
    expect(card.tabIndex).toBe(0);
    expect(card.querySelector('h3.qt-card-title')?.textContent).toBe('The lamp room');
    expect(card.textContent).toContain('Odile + Tobias • ');
  });

  it('opens the chat on a press or on Enter, but not from a control inside (#245)', () => {
    const { host, card, named, openTab } = open();
    named('2 memories — delete and re-extract').click();
    pressKey('Enter', named('2 memories — delete and re-extract'));
    expect(openTab).not.toHaveBeenCalled();
    expect(host.log).toEqual(['memories chat-1']);

    card.click();
    pressKey('Enter', card);
    expect(openTab).toHaveBeenCalledTimes(2);
    expect(openTab.mock.calls[0]?.slice(0, 2)).toEqual(['salon', { chatId: 'chat-1' }]);
  });

  it('colours and words the transcription badge by its state', async () => {
    const { host, card, refresh } = open();
    const badge = () => card.querySelector<HTMLElement>('button[aria-label^="Search index"]')!;
    expect(badge().getAttribute('aria-label')).toBe('Search index: not yet transcribed — click to render and index');
    expect(badge().classList.contains('qt-text-destructive')).toBe(true);
    badge().click();
    expect(host.log).toEqual(['render chat-1']);
    host.chat.set({ ...CHAT, scriptoriumStatus: 'embedded' });
    await refresh();
    expect(badge().classList.contains('qt-text-success')).toBe(true);
  });

  it('has the action it is given, quiet for a delete (S13.P3)', async () => {
    const { host, named, refresh } = open();
    expect(named('Delete chat')).toBeNull();
    host.action.set('delete');
    await refresh();
    expect([...named('Delete chat').classList].sort()).toEqual(
      ['chat-card__action', 'qt-button-icon', 'qt-button-ghost', 'h-10', 'w-10', 'hover:qt-text-destructive'].sort(),
    );
    named('Delete chat').click();
    host.action.set('remove');
    await refresh();
    named('Remove from project').click();
    expect(host.log).toEqual(['deleted chat-1', 'removed chat-1']);
  });

  it('shows the story’s picture in place of the avatars, the project, the room badge and the arrow', async () => {
    const { host, card, refresh } = open({
      storyBackgroundUrl: '/api/files/moor.webp',
      project: { id: 'p1', name: 'The Lighthouse', color: '#336699' },
      isAutonomous: true,
      previewText: 'Where things stand.',
    });
    expect(card.querySelector('img')?.getAttribute('src')).toBe('/api/files/moor.webp');
    expect(card.querySelector('qt-avatar-stack')).toBeNull();
    const project = card.querySelector<HTMLAnchorElement>('a[href="/prospero/p1"]')!;
    expect(project.textContent?.trim()).toBe('The Lighthouse');
    expect(card.textContent).toContain('Autonomous');
    expect(card.textContent).toContain('Where things stand.');
    expect(card.querySelector('.chat-card-highlight-arrow')).toBeNull();
    host.highlighted.set(true);
    await refresh();
    expect(card.querySelector('.chat-card-highlight-arrow')?.textContent).toBe('←');
  });

  it('on a character’s page names an untitled chat after them and tells two Wrens apart', async () => {
    const { host, card, refresh } = open({ title: null, userCharacter: { id: 'w1', name: 'Wren', title: 'of the Quay' } });
    host.avatars.set(false);
    await vi.waitFor(async () => {
      await refresh();
      expect(card.querySelector('p.qt-text-small')?.textContent).toMatch(/^with Wren \(of the Quay\) • /);
    });
    expect(card.querySelector('h3')?.textContent).toBe('Chat with Odile');
  });

  it('draws the chat’s tags, and no row for a chat with neither tags nor a project', async () => {
    const { host, card, refresh } = open({ tags: [{ tag: { id: 't1', name: 'fog' } }, { tag: { id: 't2', name: 'harbour' } }] });
    const badges = () => [...card.querySelectorAll('qt-tag-badge')].map((badge) => badge.textContent?.trim());
    expect(badges()).toEqual(['fog', 'harbour']);
    host.chat.set({ ...CHAT, tags: [] });
    await refresh();
    expect(badges()).toEqual([]);
    expect(card.querySelector('qt-tag-display')).toBeNull();
  });

  it('copies its link and says so', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { named, openTab } = open();
    named('Copy link to this chat').click();
    await vi.waitFor(() =>
      expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toEqual(['Link copied to clipboard']),
    );
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/salon/chat-1`);
    expect(openTab).not.toHaveBeenCalled();
  });
});
