import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { DataFeedback } from '../../data/feedback';
import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { ChatVisibility } from './chat-visibility';
import { SalonListView } from './salon-list-view';

const chat = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  createdAt: '2026-01-01T12:00:00Z',
  updatedAt: '2026-01-01T12:00:00Z',
  participants: [
    { id: `${id}-p`, type: 'CHARACTER', isActive: true, displayOrder: 0, character: { id: 'a', name: 'Odile', tags: ['tag-sea'] } },
  ],
  tags: [],
  project: null,
  storyBackground: null,
  _count: { messages: 4, memories: 1 },
  ...extra,
});

async function open(routes: Record<string, RouteAnswer> = {}, visibility?: Partial<ChatVisibility>) {
  const { fetchImpl, requests } = routedFetch({
    'GET /api/v1/chats': { chats: [chat('c1', 'The lamp room'), chat('c2', 'A quiet quay')] },
    'GET /api/v1/chats?includeAutonomous=true': { chats: [chat('r1', 'The long gallery', { chatType: 'autonomous' })] },
    'GET /api/v1/characters': { characters: [] },
    'GET /api/v1/characters?controlledBy=user': { characters: [] },
    'GET /api/v1/connection-profiles': { profiles: [] },
    'GET /api/v1/settings/chat': {},
    'GET /api/v1/system/autonomous-rooms': { rooms: [] },
    ...routes,
  });
  vi.stubGlobal('fetch', fetchImpl);
  const openTab = vi.fn();
  configureQueryTestBed(createTestQueryClient(), [
    { provide: WorkspaceService, useValue: { openTab } },
    { provide: Router, useValue: { navigateByUrl: vi.fn() } },
    { provide: DataFeedback, useExisting: ToastService },
    ...(visibility
      ? [{ provide: ChatVisibility, useValue: { includeAutonomousRooms: signal(false), shouldHideChat: () => false, ...visibility } }]
      : []),
  ]);
  const { fixture, element } = mount(SalonListView);
  const refresh = () => settle(fixture);
  await vi.waitFor(async () => {
    await refresh();
    expect(element.textContent).not.toContain('Loading chats...');
  });
  return { view: fixture.componentInstance, element, requests, openTab, refresh };
}

const titles = (element: HTMLElement) => [...element.querySelectorAll('h3.qt-card-title')].map((h) => h.textContent);
const messages = () => TestBed.inject(ToastService).toasts().map((t) => t.message);
const press = (element: HTMLElement, label: string) =>
  element.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!.click();

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('qt-salon-list-view', () => {
  it('lists the chats under the page’s heading, with the two ways to start one', async () => {
    const { element } = await open();
    expect(element.querySelector('h1.qt-heading-1')?.textContent).toMatch(/^Chats/);
    expect(titles(element)).toEqual(['The lamp room', 'A quiet quay']);
    const links = [...element.querySelectorAll<HTMLAnchorElement>('a.chat-toolbar__button')];
    expect(links.map((a) => [a.textContent?.trim(), a.getAttribute('href')])).toEqual([
      ['New Autonomous Room', '/salon/new?autonomous=1'],
      ['New Chat', '/salon/new'],
    ]);
  });

  it('says there are none', async () => {
    const { element } = await open({ 'GET /api/v1/chats': { chats: [] } });
    expect(element.querySelector('.chat-empty-state')?.textContent).toContain('No chats yet');
    expect(element.querySelector('.chat-empty-state a')?.getAttribute('href')).toBe('/salon/new');
  });

  it('says the list could not be read', async () => {
    const { element } = await open({ 'GET /api/v1/chats': () => new Response(null, { status: 500 }) });
    expect(element.querySelector('.qt-text-destructive')?.textContent).toMatch(/^Error: /);
  });

  it('keeps the list, and the import dialog over it, when it cannot be refreshed', async () => {
    let down = false;
    const { element, refresh } = await open({ 'GET /api/v1/chats': () => (down ? new Response(null, { status: 503 }) : { chats: [chat('c1', 'The lamp room')] }) });
    [...element.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Import SillyTavern Chat')!.click();
    await refresh();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    down = true;
    await TestBed.inject(QueryClient).invalidateQueries({ queryKey: queryKeys.chats.lists });
    await vi.waitFor(() => expect(messages()).toEqual(['The list of chats could not be refreshed just now; what you see is the last copy in hand.']));
    await refresh();
    expect(titles(element)).toEqual(['The lamp room']);
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
  });

  it('hints at rooms the visibility default hides, and lists them when it does not', async () => {
    const hidden = await open({ 'GET /api/v1/system/autonomous-rooms': { rooms: [{ id: 'r1' }] } });
    await vi.waitFor(async () => {
      await hidden.refresh();
      expect(hidden.element.textContent).toContain('You have autonomous rooms hidden by your visibility default.');
    });
    clearBody();

    const shown = await open({ 'GET /api/v1/settings/chat': { autonomousRoomSettings: { visibilityDefault: 'open' } } });
    await vi.waitFor(async () => {
      await shown.refresh();
      expect(titles(shown.element)).toEqual(['The long gallery']);
    });
    expect(shown.element.textContent).not.toContain('hidden by your visibility default');
  });

  it('leaves out what quick-hide hides, by the tags of the chat and its cast', async () => {
    const asked: unknown[] = [];
    const { element } = await open({}, {
      shouldHideChat: (row) => {
        asked.push(row);
        return asked.length === 1;
      },
    });
    expect(asked[0]).toEqual({ characterTags: ['tag-sea'], conciergeState: undefined });
    expect(titles(element)).toHaveLength(1);
  });

  it('asks, deletes and reads the list again', async () => {
    const { element, requests, refresh } = await open({ 'DELETE /api/v1/chats/c1': {} });
    const confirm = vi.spyOn(TestBed.inject(DialogService), 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    press(element, 'Delete chat');
    await refresh();
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false);
    press(element, 'Delete chat');
    await vi.waitFor(() => expect(requests.filter((r) => r.method === 'GET' && r.url === '/api/v1/chats')).toHaveLength(2));
    expect(requests.some((r) => r.method === 'DELETE' && r.url === '/api/v1/chats/c1')).toBe(true);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ confirmLabel: 'Delete chat', tone: 'danger' });
  });

  it('says a delete failed, whatever the server’s words', async () => {
    const { element } = await open({ 'DELETE /api/v1/chats/c1': () => Response.json({ error: 'No.' }, { status: 500 }) });
    vi.spyOn(TestBed.inject(DialogService), 'confirm').mockResolvedValue(true);
    press(element, 'Delete chat');
    await vi.waitFor(() => expect(messages()).toEqual(['Failed to delete chat']));
  });

  it('queues a rebuild of the memories and a transcription, and says so', async () => {
    const { element } = await open({
      'POST /api/v1/chats/c1?action=reextract-memories': { turnCount: 1 },
      'POST /api/v1/chats/c1?action=render-conversation': {},
    });
    vi.spyOn(TestBed.inject(DialogService), 'confirm').mockResolvedValue(true);
    press(element, '1 memories');
    await vi.waitFor(() => expect(messages()).toEqual(['Re-extracting memories from 1 turn']));
    press(element, 'Search index');
    await vi.waitFor(() => expect(messages()).toContain('Conversation rendering queued'));
    expect(TestBed.inject(ToastService).toasts().at(-1)?.action?.label).toBe('Open Tasks Queue');
  });

  it('passes on the server’s refusal to transcribe', async () => {
    const { element } = await open({
      'POST /api/v1/chats/c1?action=render-conversation': () => Response.json({ error: 'Nothing to transcribe.' }, { status: 400 }),
    });
    press(element, 'Search index');
    await vi.waitFor(() => expect(messages()).toEqual(['Nothing to transcribe.']));
  });

  it('opens the SillyTavern import', async () => {
    const { element, refresh } = await open();
    [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Import SillyTavern Chat')!.click();
    await vi.waitFor(async () => {
      await refresh();
      expect(document.querySelector('[data-qt-modal] h2')?.textContent).toBe('Import SillyTavern Chat');
    });
  });

  it('brings an imported chat to view and points at it for a moment', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const { view, element, requests, refresh } = await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const done = view.importCompleted('c2');
      await vi.advanceTimersByTimeAsync(0);
      await done;
      await refresh();
      expect(requests.filter((r) => r.url === '/api/v1/chats')).toHaveLength(2);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      const cards = [...element.querySelectorAll('.chat-card')];
      expect(cards.map((c) => c.querySelector('.chat-card-highlight-arrow') !== null)).toEqual([false, true]);
      await vi.advanceTimersByTimeAsync(2500);
      await refresh();
      expect(element.querySelector('.chat-card-highlight-arrow')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
