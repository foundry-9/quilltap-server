import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { ConversationSearchSource } from '@/lib/chat/conversation-search';
import { ALL_SEARCH_TYPES } from '@/lib/schemas/search.types';
import type { SearchGroup, SearchResponse, SearchResult, SearchType } from '@/lib/schemas/search.types';
import { createInitialState } from '@/lib/workspace/workspace-reducer';

import { byText, clearBody, mount, pressKey } from '../../testing/dom';
import { shellDoors } from '../../testing/doors';
import {
  configureQueryTestBed,
  createTestQueryClient,
  routedFetch,
  type RecordedRequest,
  type RouteAnswer,
} from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../workspace.service';
import { SearchDialog, searchUrl } from './search-dialog';

const ALL = ALL_SEARCH_TYPES.join(',');

function chat(id: string, name: string): SearchResult {
  return {
    id,
    type: 'chats',
    name,
    matchedField: 'title',
    matchedValue: name,
    snippet: `${name} by lamplight`,
    url: `/salon/${id}`,
    matchPriority: 1,
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  };
}

function character(id: string, name: string): SearchResult {
  return { ...chat(id, name), type: 'characters', url: `/aurora/${id}` };
}

function response(groups: SearchGroup[], countsByType: SearchResponse['countsByType'] = {}): SearchResponse {
  return { query: 'lamp', groups, totalCount: groups.reduce((n, g) => n + g.total, 0), countsByType };
}

const PREVIEW = response(
  [
    { type: 'chats', total: 1, results: [chat('h1', 'The lamp room')], hasMore: false },
    { type: 'characters', total: 30, results: [character('c1', 'Ottoline Vane')], hasMore: true },
  ],
  { chats: 1, characters: 30, tags: 0 },
);

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SearchDialog],
  template: `
    <qt-search-dialog
      [open]="open()"
      [initialQuery]="initialQuery()"
      [initialTypes]="initialTypes()"
      [conversation]="conversation()"
      (closed)="closes.set(closes() + 1)"
      (conversationRevealed)="revealed.set($event)"
    />
  `,
})
class Host {
  readonly open = signal(false);
  readonly initialQuery = signal('');
  readonly initialTypes = signal<SearchType[] | undefined>(undefined);
  readonly conversation = signal<ConversationSearchSource | null>(null);
  readonly closes = signal(0);
  readonly revealed = signal<string | null>(null);
}

describe('searchUrl', () => {
  it('asks for every chosen type at once, a few of each', () => {
    expect(searchUrl('a lamp', ['chats', 'tags'], 40)).toBe('/api/v1/ui/search?q=a%20lamp&types=chats,tags&perType=5');
  });

  it('pages one type', () => {
    expect(searchUrl('lamp', ['memories'], 40)).toBe('/api/v1/ui/search?q=lamp&types=memories&perType=20&offset=40');
  });
});

describe('qt-search-dialog', () => {
  let queryClient: QueryClient;
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let requests: RecordedRequest[];
  const openTab = vi.fn(() => 'tab-1');

  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const input = () => document.querySelector<HTMLInputElement>('[role="dialog"] input') as HTMLInputElement;
  // The list the box controls, found by its id: it is a listbox only while it holds an option.
  const listbox = () => document.querySelector<HTMLElement>('[role="dialog"] [id^="qt-search-dialog-results-"]') as HTMLElement;
  const options = () => [...listbox().querySelectorAll<HTMLElement>('[role="option"]')];
  const chip = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[aria-pressed]')].find((button) =>
      button.textContent?.trim().startsWith(label),
    ) as HTMLButtonElement;
  const urls = () => requests.map((request) => request.url);

  /** Faked timers: let timers and pending reads land, then draw. */
  const advance = async (ms: number) => {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };

  const type = async (value: string, wait = 300) => {
    input().value = value;
    input().dispatchEvent(new Event('input', { bubbles: true }));
    await advance(wait);
  };

  const start = async (routes: Record<string, RouteAnswer>, prepare: (host: Host) => void = () => {}) => {
    vi.useFakeTimers();
    const routed = routedFetch(routes);
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
    fixture = mount(Host, [
      { provide: WorkspaceService, useValue: { state: signal(createInitialState('home')), openTab } },
      { provide: ToastService, useValue: { error: vi.fn(), info: vi.fn() } },
      ...shellDoors(),
    ]).fixture;
    host = fixture.componentInstance;
    prepare(host);
    await advance(0);
  };

  const conversationSource = (): ConversationSearchSource => ({
    chatId: 'chat-9',
    search: vi.fn((query: string) => ({
      matches: [
        {
          messageId: 'm-7',
          speaker: 'Thaddeus Crow',
          isAnnouncement: false,
          snippet: `Bring the ${query} down`,
          occurrences: 1,
          createdAt: '2026-03-04T09:15:00.000Z',
        },
      ],
      total: 1,
    })),
    reveal: vi.fn(),
    setHighlight: vi.fn(),
  });

  beforeEach(() => openTab.mockClear());

  afterEach(() => {
    queryClient?.clear();
    clearBody();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('draws nothing while closed', async () => {
    await start({});
    expect(dialog()).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it('says which documents it could not search', async () => {
    const url = `GET ${searchUrl('lamp', [...ALL_SEARCH_TYPES], 0)}`;
    await start({ [url]: { ...PREVIEW, unreadStores: 2, vaultsUnread: true } }, (h) => h.open.set(true));
    await type('lamp');
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent?.trim()).toBe(
      '2 document stores could not be read, and their shelves went unsearched. '
      + "The characters' vaults could not be told apart, and none of them was searched.",
    );
  });

  it('opens as a palette named Search, with the box, the filters, the hint and the key legend', async () => {
    await start({}, (h) => h.open.set(true));
    const shell = dialog() as HTMLElement;
    for (const name of 'max-w-2xl qt-bg-popover rounded-lg shadow-2xl overflow-hidden border-0'.split(' ')) {
      expect(shell.classList.contains(name)).toBe(true);
    }
    for (const name of 'items-start pt-16 px-4 md:px-0'.split(' ')) {
      expect(shell.parentElement?.classList.contains(name)).toBe(true);
    }
    const title = document.getElementById(shell.getAttribute('aria-labelledby') ?? '') as HTMLElement;
    expect(title.textContent).toBe('Search');
    expect(title.className).toBe('sr-only');

    expect(input().getAttribute('aria-label')).toBe('Search');
    expect(input().placeholder).toBe('Search chats, characters, documents, tags, messages, memories...');
    expect(input().getAttribute('role')).toBe('combobox');
    expect(input().getAttribute('aria-expanded')).toBe('false');
    expect(input().getAttribute('aria-controls')).toBe(listbox().id);
    // Empty, so not a listbox yet: one with no option has no valid children.
    expect(listbox().getAttribute('role')).toBeNull();
    expect(listbox().getAttribute('aria-label')).toBeNull();
    expect(listbox().className).toBe('max-h-[60cqh] overflow-y-auto');

    const chips = [...shell.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
    expect(chips.map((button) => button.textContent?.trim())).toEqual([
      'Chats',
      'Characters',
      'Documents',
      'Tags',
      'Messages',
      'Memories',
    ]);
    for (const button of chips) {
      expect(button.getAttribute('aria-pressed')).toBe('true');
      expect(button.className).toBe('qt-filter-chip-active');
    }

    expect(byText('Type at least 2 characters to search', shell)).toBeTruthy();
    expect(byText('Search across your chats, characters, messages, documents, tags, and memories', shell)).toBeTruthy();
    const legend = [...shell.querySelectorAll('kbd')].map((key) => key.textContent);
    expect(legend).toEqual(['↑', '↓', '↵', 'Esc']);
    expect(shell.lastElementChild?.lastElementChild?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      '↑ ↓ to move, ↵ to open Esc to close',
    );
  });

  it('puts the caret in the box a moment after opening', async () => {
    await start({}, (h) => h.open.set(true));
    await advance(100);
    expect(document.activeElement).toBe(input());
  });

  it('searches every type a pause after typing, and counts each beside its filter', async () => {
    await start({ [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW }, (h) => h.open.set(true));
    await type('lamp', 299);
    expect(requests).toHaveLength(0);
    await advance(1);
    expect(urls()).toEqual([`/api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]);
    expect(requests[0].signal).toBeInstanceOf(AbortSignal);

    expect(options().map((option) => option.id.replace(listbox().id, ''))).toEqual([
      '-chats-h1',
      '-characters-c1',
      '-show-all-characters',
    ]);
    expect(chip('Chats').textContent?.trim()).toBe('Chats (1)');
    expect(chip('Characters').textContent?.trim()).toBe('Characters (30)');
    expect(chip('Tags').textContent?.trim()).toBe('Tags (0)');
    expect(chip('Memories').textContent?.trim()).toBe('Memories');
    expect(input().getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).not.toContain('Showing all');
  });

  it('does not search for fewer than two characters', async () => {
    await start({}, (h) => h.open.set(true));
    await type('l');
    expect(requests).toHaveLength(0);
    expect(byText('Type at least 2 characters to search')).toBeTruthy();
  });

  it('searches again when a filter is turned off, and keeps the last filter on', async () => {
    const withoutTags = ALL_SEARCH_TYPES.filter((t) => t !== 'tags').join(',');
    await start(
      {
        [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW,
        [`GET /api/v1/ui/search?q=lamp&types=${withoutTags}&perType=5`]: PREVIEW,
      },
      (h) => h.open.set(true),
    );
    await type('lamp');
    chip('Tags').click();
    await advance(0);
    expect(chip('Tags').getAttribute('aria-pressed')).toBe('false');
    expect(chip('Tags').className).toBe('qt-filter-chip');
    expect(urls()[1]).toBe(`/api/v1/ui/search?q=lamp&types=${withoutTags}&perType=5`);

    for (const label of ['Chats', 'Characters', 'Memories', 'Messages']) {
      chip(label).click();
      await advance(0);
    }
    expect(chip('Documents').getAttribute('aria-pressed')).toBe('true');
    chip('Documents').click();
    await advance(0);
    expect(chip('Documents').getAttribute('aria-pressed')).toBe('true');
    expect(urls()[urls().length - 1]).toBe('/api/v1/ui/search?q=lamp&types=documents&perType=20&offset=0');
  });

  it('narrows to one type from "Show all", pages it as the list is scrolled and says when it ends', async () => {
    const first = Array.from({ length: 20 }, (_, i) => character(`c${i}`, `Keeper ${i}`));
    // The second page repeats one row of the first: it is drawn once.
    const second = [first[19], character('c20', 'Keeper 20')];
    await start(
      {
        [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW,
        'GET /api/v1/ui/search?q=lamp&types=characters&perType=20&offset=0': response(
          [{ type: 'characters', total: 21, results: first, hasMore: true }],
          { characters: 21 },
        ),
        'GET /api/v1/ui/search?q=lamp&types=characters&perType=20&offset=20': response(
          [{ type: 'characters', total: 21, results: second, hasMore: false }],
          { characters: 21 },
        ),
      },
      (h) => h.open.set(true),
    );
    await type('lamp');
    options()
      .find((option) => option.id.endsWith('-show-all-characters'))
      ?.click();
    await advance(0);

    expect(chip('Characters').getAttribute('aria-pressed')).toBe('true');
    expect(chip('Chats').getAttribute('aria-pressed')).toBe('false');
    expect(urls()[1]).toBe('/api/v1/ui/search?q=lamp&types=characters&perType=20&offset=0');
    expect(options()).toHaveLength(20);
    expect(options().some((option) => option.id.includes('show-all'))).toBe(false);
    expect(document.body.textContent).not.toContain('Showing all');

    listbox().dispatchEvent(new Event('scroll'));
    await advance(0);
    expect(urls()[2]).toBe('/api/v1/ui/search?q=lamp&types=characters&perType=20&offset=20');
    expect(options()).toHaveLength(21);
    expect(byText('Showing all 21 results').className).toBe(
      'p-3 text-center qt-text-xs qt-text-secondary border-t qt-border-default',
    );

    listbox().dispatchEvent(new Event('scroll'));
    await advance(0);
    expect(requests).toHaveLength(3);
  });

  it('does not call a cut list the whole of it, beside its filter or at its end', async () => {
    const results = Array.from({ length: 20 }, (_, i) => character(`c${i}`, `Keeper ${i}`));
    await start(
      {
        'GET /api/v1/ui/search?q=lamp&types=documents&perType=20&offset=0': response(
          [{ type: 'documents', total: 100, results, hasMore: true, capped: true }],
          { documents: 100 },
        ),
        'GET /api/v1/ui/search?q=lamp&types=documents&perType=20&offset=20': response(
          [{ type: 'documents', total: 100, results: [character('c20', 'Keeper 20')], hasMore: false, capped: true }],
          { documents: 100 },
        ),
      },
      (h) => {
        h.initialQuery.set('lamp');
        h.initialTypes.set(['documents']);
        h.open.set(true);
      },
    );
    await advance(0);
    expect(chip('Documents').textContent?.trim()).toBe('Documents (100+)');

    listbox().dispatchEvent(new Event('scroll'));
    await advance(0);
    expect(options()).toHaveLength(21);
    expect(document.body.textContent).not.toContain('Showing all');
    expect(
      byText('Showing the first 100 results. There are more: type more words to narrow the search.'),
    ).toBeTruthy();
  });

  it('opens on the term and types it is given, and searches at once', async () => {
    await start(
      {
        'GET /api/v1/ui/search?q=lamp&types=memories&perType=20&offset=0': response([]),
      },
      (h) => {
        h.conversation.set(conversationSource());
        h.initialQuery.set('lamp');
        h.initialTypes.set(['memories']);
        h.open.set(true);
      },
    );
    expect(input().value).toBe('lamp');
    expect(urls()).toEqual(['/api/v1/ui/search?q=lamp&types=memories&perType=20&offset=0']);
    expect(chip('Memories').getAttribute('aria-pressed')).toBe('true');
    expect(chip('Chats').getAttribute('aria-pressed')).toBe('false');
    // Opened to look at one type: the conversation is not searched.
    expect(chip('This conversation').getAttribute('aria-pressed')).toBe('false');
    expect(document.body.textContent).not.toContain('Everywhere');
    expect(byText('No results found for "lamp"')).toBeTruthy();
  });

  it('searches the open conversation first, behind its own filter', async () => {
    const source = conversationSource();
    await start({ [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW }, (h) => {
      h.conversation.set(source);
      h.open.set(true);
    });
    expect(chip('This conversation').getAttribute('aria-pressed')).toBe('true');
    await type(' lamp ', 0);
    expect(source.search).toHaveBeenLastCalledWith('lamp', 50);
    expect(options().map((option) => option.id.replace(listbox().id, ''))).toEqual(['-conversation-m-7']);
    expect(byText('Everywhere').className).toBe(
      'px-3 pt-2 pb-1 border-t qt-border-default qt-text-xs font-semibold uppercase tracking-wider',
    );

    chip('This conversation').click();
    await advance(0);
    expect(chip('This conversation').className).toBe('qt-filter-chip');
    expect(options()).toHaveLength(0);
    expect(document.body.textContent).not.toContain('Everywhere');
  });

  it('hands a picked conversation match back with the term, reveals it and closes', async () => {
    const source = conversationSource();
    await start({}, (h) => {
      h.conversation.set(source);
      h.open.set(true);
    });
    await type(' lamp ', 0);
    options()[0].click();
    await advance(0);
    expect(host.revealed()).toBe('lamp');
    expect(source.reveal).toHaveBeenCalledWith('m-7');
    expect(host.closes()).toBe(1);
  });

  it('asks to close when a result is opened', async () => {
    await start({ [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW }, (h) => h.open.set(true));
    await type('lamp');
    const stay = (event: Event) => event.preventDefault();
    document.addEventListener('click', stay);
    options()[0].click();
    document.removeEventListener('click', stay);
    await advance(0);
    expect(host.closes()).toBe(1);
  });

  it('moves through the results with the arrow keys and opens the active one with Enter', async () => {
    await start({ [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW }, (h) => h.open.set(true));
    await type('lamp');
    pressKey('ArrowDown', input());
    pressKey('ArrowDown', input());
    await advance(0);
    const active = options()[1];
    expect(input().getAttribute('aria-activedescendant')).toBe(active.id);
    expect(active.getAttribute('aria-selected')).toBe('true');
    expect(active.getAttribute('data-keyboard-active')).toBe('true');

    const stay = (event: Event) => event.preventDefault();
    document.addEventListener('click', stay);
    pressKey('Enter', input());
    document.removeEventListener('click', stay);
    await advance(0);
    expect(host.closes()).toBe(1);
  });

  it('searches at once on Enter, without waiting for the pause', async () => {
    await start({ [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW }, (h) => h.open.set(true));
    await type('lamp', 0);
    expect(requests).toHaveLength(0);
    pressKey('Enter', input());
    await advance(0);
    expect(requests).toHaveLength(1);
    await advance(300);
    expect(requests).toHaveLength(1);
  });

  it('clears the term and the results from the clear button', async () => {
    await start({ [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW }, (h) => h.open.set(true));
    expect(document.querySelector('[role="dialog"] button[aria-label="Clear search"]')).toBeNull();
    await type('lamp');
    (document.querySelector('[role="dialog"] button[aria-label="Clear search"]') as HTMLButtonElement).click();
    await advance(0);
    expect(input().value).toBe('');
    expect(options()).toHaveLength(0);
    expect(byText('Type at least 2 characters to search')).toBeTruthy();
    expect(document.activeElement).toBe(input());
  });

  it('forgets its term and filters when it closes', async () => {
    await start({ 'GET /api/v1/ui/search?q=lamp&types=memories&perType=20&offset=0': response([]) }, (h) => {
      h.initialQuery.set('lamp');
      h.initialTypes.set(['memories']);
      h.open.set(true);
    });
    host.open.set(false);
    host.initialQuery.set('');
    host.initialTypes.set(undefined);
    await advance(0);
    expect(dialog()).toBeNull();

    host.open.set(true);
    await advance(0);
    expect(input().value).toBe('');
    expect(chip('Chats').getAttribute('aria-pressed')).toBe('true');
    expect(byText('Type at least 2 characters to search')).toBeTruthy();
    expect(requests).toHaveLength(1);
  });

  describe('closed before the pause after typing is up', () => {
    const LANTERN = `/api/v1/ui/search?q=lantern&types=${ALL}&perType=5`;
    const HARBOR = `/api/v1/ui/search?q=harbor&types=${ALL}&perType=5`;

    /** Type "lantern", close 100 ms later and stay closed past the pause. */
    const typeAndClose = async () => {
      await start({ [`GET ${LANTERN}`]: PREVIEW, [`GET ${HARBOR}`]: PREVIEW }, (h) => h.open.set(true));
      await type('lantern', 100);
      host.open.set(false);
      await advance(400);
      expect(dialog()).toBeNull();
    };

    it('drops the abandoned term', async () => {
      await typeAndClose();
      host.open.set(true);
      await advance(400);
      expect(input().value).toBe('');
      expect(byText('Type at least 2 characters to search')).toBeTruthy();
      expect(requests).toHaveLength(0);
    });

    it('searches only for the term it is next opened with', async () => {
      await typeAndClose();
      host.initialQuery.set('harbor');
      host.open.set(true);
      await advance(400);
      expect(input().value).toBe('harbor');
      expect(urls()).toEqual([HARBOR]);
    });

    it('searches only for the term typed next', async () => {
      await typeAndClose();
      host.open.set(true);
      await advance(0);
      await type('harbor');
      expect(input().value).toBe('harbor');
      expect(urls()).toEqual([HARBOR]);
    });
  });

  it('asks to close on Escape, through the shell', async () => {
    await start({}, (h) => h.open.set(true));
    await advance(100);
    pressKey('Escape', input());
    await advance(0);
    expect(host.closes()).toBe(1);
  });

  // The opening search runs whenever no search is on screen, so clearing the
  // box brings the opening term's results back.
  it('searches the opening term again once the box is cleared', async () => {
    await start({ [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: PREVIEW }, (h) => {
      h.initialQuery.set('lamp');
      h.open.set(true);
    });
    expect(options()).toHaveLength(3);
    (document.querySelector('[role="dialog"] button[aria-label="Clear search"]') as HTMLButtonElement).click();
    await advance(0);
    expect(input().value).toBe('');
    expect(options()).toHaveLength(3);
  });
});
