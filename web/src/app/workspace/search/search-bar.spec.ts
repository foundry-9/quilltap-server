import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { ConversationSearchSource } from '@/lib/chat/conversation-search';
import { ALL_SEARCH_TYPES } from '@/lib/schemas/search.types';
import type { SearchGroup, SearchResponse, SearchResult } from '@/lib/schemas/search.types';
import { createInitialState } from '@/lib/workspace/workspace-reducer';

import { byText, clearBody, mount, pressKey, pressMouse } from '../../testing/dom';
import { shellDoors } from '../../testing/doors';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RecordedRequest,
  type RouteAnswer,
} from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { shortcutKeys } from '../shortcut';
import { WorkspaceToolbar } from '../tab-toolbar';
import { WorkspaceService } from '../workspace.service';
import { SearchBar } from './search-bar';

const ALL = ALL_SEARCH_TYPES.join(',');
const INLINE = (term: string) => `GET /api/v1/ui/search?q=${encodeURIComponent(term)}&perType=5`;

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

function response(groups: SearchGroup[]): SearchResponse {
  return { query: '', groups, totalCount: groups.reduce((n, g) => n + g.total, 0), countsByType: {} };
}

const LAMP = response([
  { type: 'chats', total: 8, results: [chat('h1', 'The lamp room'), chat('h2', 'Lamp oil')], hasMore: true },
]);
const NOTHING = response([]);

describe('qt-search-bar', () => {
  let queryClient: QueryClient;
  let fixture: ComponentFixture<SearchBar>;
  let element: HTMLElement;
  let requests: RecordedRequest[];
  const conversation = signal<ConversationSearchSource | null>(null);
  const openTab = vi.fn(() => 'tab-1');
  const chord = shortcutKeys('search.focus');

  const input = () => element.querySelector<HTMLInputElement>('input[aria-label="Search"]') as HTMLInputElement;
  // The list the box controls, found by its id: it is a listbox only while it holds an option.
  const listbox = () => element.querySelector<HTMLElement>('[id^="qt-search-bar-results-"]');
  const options = () => [...(listbox()?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const dialogInput = () => document.querySelector<HTMLInputElement>('[role="dialog"] input') as HTMLInputElement;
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

  /** A click on a link that does not leave the page: jsdom would otherwise try to follow it. */
  const withoutLeaving = (act: () => void) => {
    const stay = (event: Event) => event.preventDefault();
    document.addEventListener('click', stay);
    act();
    document.removeEventListener('click', stay);
  };

  const status = () => element.querySelector('[role="status"]')?.textContent?.trim();

  const start = async (routes: Record<string, RouteAnswer> = {}) => {
    vi.useFakeTimers();
    const routed = routedFetch(routes);
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
    const mounted = mount(SearchBar, [
      { provide: WorkspaceToolbar, useValue: { conversationSearch: conversation } },
      { provide: WorkspaceService, useValue: { state: signal(createInitialState('home')), openTab } },
      { provide: ToastService, useValue: { error: vi.fn(), info: vi.fn() } },
      ...shellDoors(),
    ]);
    fixture = mounted.fixture;
    element = mounted.element;
    await advance(0);
  };

  const conversationSource = (total = 1): ConversationSearchSource => ({
    chatId: 'chat-9',
    search: vi.fn((query: string) => ({
      matches:
        total === 0
          ? []
          : [
              {
                messageId: 'm-7',
                speaker: 'Thaddeus Crow',
                isAnnouncement: false,
                snippet: `Bring the ${query} down`,
                occurrences: 1,
                createdAt: '2026-03-04T09:15:00.000Z',
              },
            ],
      total,
    })),
    reveal: vi.fn(),
    setHighlight: vi.fn(),
  });

  beforeEach(() => {
    conversation.set(null);
    openTab.mockClear();
  });

  afterEach(() => {
    queryClient?.clear();
    clearBody();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('says which documents it could not search, also when nothing was found', async () => {
    await start({ [INLINE('lamp')]: { ...NOTHING, unreadStores: 1 }, [INLINE('oil')]: LAMP });
    await type('lamp');
    expect(status()).toBe('One document store could not be read, and its shelves went unsearched.');
    await type('oil');
    expect(status()).toBeUndefined();
  });

  it('draws the box for a wide window and a button for a narrow one', async () => {
    await start();
    expect(input().placeholder).toBe(`Search... (${chord})`);
    expect(input().className).toBe('qt-input w-48 lg:w-64 pl-9 pr-8 py-1.5 focus:border-transparent transition-all');
    expect(input().getAttribute('role')).toBe('combobox');
    expect(input().getAttribute('aria-expanded')).toBe('false');
    expect(input().closest('.relative.hidden')?.className).toBe('relative hidden md:block');

    const button = element.querySelector<HTMLButtonElement>('button[aria-label="Search"]') as HTMLButtonElement;
    expect(button.className).toBe('md:hidden p-2 qt-text-secondary qt-hover-accent rounded-md transition-colors');
    expect(button.querySelector('.qt-icon')?.getAttribute('data-icon')).toBe('search');
    expect(listbox()).toBeNull();
    expect(dialog()).toBeNull();
    expect(element.querySelector('button[aria-label="Clear search"]')).toBeNull();
  });

  it('stays shut for one character, and asks for two once the dropdown shows', async () => {
    await start();
    await type('l', 0);
    expect(listbox()).toBeNull();
    await type('la', 0);
    expect(byText('Type at least 2 characters to search', element).className).toBe('p-4 text-center qt-text-small');
    expect(input().getAttribute('aria-expanded')).toBe('true');
    expect(input().getAttribute('aria-controls')).toBe(listbox()?.id);
    expect(requests).toHaveLength(0);
  });

  it('searches a pause after typing and draws the results beneath the box', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp', 299);
    expect(requests).toHaveLength(0);
    await advance(1);
    expect(urls()).toEqual(['/api/v1/ui/search?q=lamp&perType=5']);
    expect(requests[0].signal).toBeInstanceOf(AbortSignal);

    expect(listbox()?.getAttribute('aria-label')).toBe('Search results');
    expect(listbox()?.className).toBe('max-h-96 overflow-y-auto');
    expect(listbox()?.parentElement?.className).toBe(
      'absolute top-full left-0 mt-2 w-96 qt-bg-popover rounded-lg qt-shadow-lg border qt-border-default overflow-hidden z-50',
    );
    expect(options().map((option) => option.id.replace(listbox()?.id ?? '', ''))).toEqual([
      '-chats-h1',
      '-chats-h2',
      '-show-all-chats',
    ]);
    expect(byText('See all results →', element).className).toBe('text-xs qt-text-brand hover:underline');
  });

  it('offers no "See all results" when nothing was found', async () => {
    await start({ [INLINE('zzz')]: NOTHING });
    await type('zzz');
    expect(byText('No results found for "zzz"', element)).toBeTruthy();
    expect(element.textContent).not.toContain('See all results');
  });

  it('encodes the term in the address', async () => {
    await start({ [INLINE('a lamp & oil')]: NOTHING });
    await type('a lamp & oil');
    expect(urls()).toEqual(['/api/v1/ui/search?q=a%20lamp%20%26%20oil&perType=5']);
  });

  it('says it is searching while the next term is fetched, then draws that term\'s answer', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp');
    expect(options()).toHaveLength(3);

    // The next term's answer is held back until released.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async () => {
      await held;
      return jsonResponse(NOTHING);
    });
    await type('lamps');
    expect(byText('Searching...', element)).toBeTruthy();
    // The last term's rows give way to the busy mark.
    expect(options()).toHaveLength(0);
    release();
    await advance(0);
    expect(byText('No results found for "lamps"', element)).toBeTruthy();
  });

  it('closes and clears when a result is opened', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp');
    withoutLeaving(() => options()[0].click());
    await advance(0);
    expect(listbox()).toBeNull();
    expect(input().value).toBe('');
    await type('la', 0);
    expect(byText('Type at least 2 characters to search', element)).toBeTruthy();
  });

  it('moves through the results with the arrow keys and opens the first on Enter', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp');
    pressKey('ArrowDown', input());
    pressKey('ArrowDown', input());
    await advance(0);
    expect(input().getAttribute('aria-activedescendant')).toBe(options()[1].id);
    expect(options()[1].getAttribute('data-keyboard-active')).toBe('true');

    // A new term forgets the active row.
    await type('lam', 0);
    expect(input().hasAttribute('aria-activedescendant')).toBe(false);
  });

  it('opens the first result on Enter when the results answer the term in the box', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp');
    const clicked = vi.fn();
    options()[0].addEventListener('click', clicked);
    withoutLeaving(() => pressKey('Enter', input()));
    await advance(0);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
    expect(input().value).toBe('');
  });

  it('gives up the keyboard when Enter opens a result, so a chat can take the caret (#1027)', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    input().focus();
    await type('lamp');
    expect(document.activeElement).toBe(input());
    withoutLeaving(() => pressKey('Enter', input()));
    await advance(0);
    expect(document.activeElement).toBe(document.body);
    expect(listbox()).toBeNull();
  });

  describe('the dialog the box opened with Enter on a "Show all" row (#1027)', () => {
    const openFromBox = async () => {
      await start({
        [INLINE('lamp')]: LAMP,
        'GET /api/v1/ui/search?q=lamp&types=chats&perType=20&offset=0': LAMP,
      });
      input().focus();
      await type('lamp');
      pressKey('End', input());
      pressKey('Enter', input());
      await advance(100);
      expect(dialog()?.contains(document.activeElement)).toBe(true);
    };

    it('leaves the box without the keyboard when a result is opened there', async () => {
      await openFromBox();
      withoutLeaving(() => pressKey('Enter', dialogInput()));
      await advance(0);
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(document.body);
      expect(listbox()).toBeNull();
    });

    it('gives the box the keyboard back when it is only closed', async () => {
      await openFromBox();
      pressKey('Escape', dialogInput());
      await advance(0);
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(input());
    });
  });

  it('searches at once on Enter before the pause is over, and again for the term on screen', async () => {
    await start({ [INLINE('lamp')]: NOTHING });
    await type('lamp', 0);
    pressKey('Enter', input());
    await advance(0);
    expect(requests).toHaveLength(1);
    await advance(300);
    expect(requests).toHaveLength(1);

    // No rows to open: Enter asks again rather than reading the cache.
    pressKey('Enter', input());
    await advance(0);
    expect(requests).toHaveLength(2);
  });

  it('closes on the first Escape, clears on the second and leaves the box on the third', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    input().focus();
    await type('lamp');
    expect(listbox()).not.toBeNull();

    pressKey('Escape', input());
    await advance(0);
    expect(listbox()).toBeNull();
    expect(input().value).toBe('lamp');

    pressKey('Escape', input());
    await advance(0);
    expect(input().value).toBe('');
    expect(document.activeElement).toBe(input());

    pressKey('Escape', input());
    await advance(0);
    expect(document.activeElement).not.toBe(input());
  });

  it('opens a closed dropdown with an arrow key', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp');
    pressKey('Escape', input());
    await advance(0);
    expect(listbox()).toBeNull();
    pressKey('ArrowDown', input());
    await advance(0);
    expect(options()).toHaveLength(3);
    expect(input().hasAttribute('aria-activedescendant')).toBe(false);
  });

  it('closes on a press outside, and searches again when the box is focused', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp');
    pressMouse(document.body);
    await advance(0);
    expect(listbox()).toBeNull();

    input().dispatchEvent(new FocusEvent('focus'));
    await advance(0);
    expect(options()).toHaveLength(3);
    expect(requests).toHaveLength(2);
  });

  it('keeps the dropdown open on a press inside it', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp');
    pressMouse(options()[0]);
    await advance(0);
    expect(listbox()).not.toBeNull();
  });

  it('clears the term from the clear button and returns to the box', async () => {
    await start({ [INLINE('lamp')]: LAMP });
    await type('lamp');
    const clear = element.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]') as HTMLButtonElement;
    expect(clear.className).toBe('absolute right-1.5 top-1/2 -translate-y-1/2 p-1 qt-text-secondary hover:qt-text');
    clear.click();
    await advance(300);
    expect(input().value).toBe('');
    expect(document.activeElement).toBe(input());
    expect(element.querySelector('button[aria-label="Clear search"]')).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it('opens the dialog on every type from "See all results"', async () => {
    await start({ [INLINE('lamp')]: LAMP, [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: LAMP });
    await type('lamp');
    byText('See all results →', element).click();
    await advance(0);
    expect(listbox()).toBeNull();
    expect(dialogInput().value).toBe('lamp');
    expect(urls()[1]).toBe(`/api/v1/ui/search?q=lamp&types=${ALL}&perType=5`);
  });

  it('opens the dialog on one type from a group\'s "Show all" row', async () => {
    await start({
      [INLINE('lamp')]: LAMP,
      'GET /api/v1/ui/search?q=lamp&types=chats&perType=20&offset=0': LAMP,
    });
    await type('lamp');
    options()[2].click();
    await advance(0);
    expect(listbox()).toBeNull();
    expect(dialogInput().value).toBe('lamp');
    expect(urls()[1]).toBe('/api/v1/ui/search?q=lamp&types=chats&perType=20&offset=0');
  });

  it('opens an empty dialog from the narrow window\'s button, and forgets it on close', async () => {
    await start({ [INLINE('lamp')]: LAMP, [`GET /api/v1/ui/search?q=lamp&types=${ALL}&perType=5`]: LAMP });
    await type('lamp');
    byText('See all results →', element).click();
    await advance(100);
    pressKey('Escape', dialogInput());
    await advance(0);
    expect(dialog()).toBeNull();

    (element.querySelector('button[aria-label="Search"]') as HTMLButtonElement).click();
    await advance(0);
    expect(dialogInput().value).toBe('');
    expect(input().value).toBe('');
    expect(requests).toHaveLength(2);
  });

  it('focuses the box on the search shortcut in a wide window', async () => {
    await start();
    await type('la', 0);
    pressMouse(document.body);
    await advance(0);
    expect(listbox()).toBeNull();

    const event = pressKey('k', document.body, { code: 'KeyK', ctrlKey: true });
    await advance(0);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input());
    expect(listbox()).not.toBeNull();
    expect(dialog()).toBeNull();
  });

  it('opens the dialog on the search shortcut in a narrow window', async () => {
    await start();
    vi.stubGlobal('innerWidth', 500);
    pressKey('k', document.body, { code: 'KeyK', ctrlKey: true });
    await advance(0);
    expect(dialog()).not.toBeNull();
    expect(document.activeElement).not.toBe(input());
  });

  describe('with a conversation in front', () => {
    it('says so in the box, searches it first and paints the term on it', async () => {
      const source = conversationSource();
      conversation.set(source);
      await start({ [INLINE('lamp')]: LAMP });
      expect(input().placeholder).toBe(`Search this chat & all… (${chord})`);
      expect(source.setHighlight).toHaveBeenLastCalledWith(null);

      await type(' lamp ', 0);
      expect(source.search).toHaveBeenLastCalledWith('lamp', 5);
      expect(source.setHighlight).toHaveBeenLastCalledWith('lamp');
      expect(options().map((option) => option.id.replace(listbox()?.id ?? '', ''))).toEqual(['-conversation-m-7']);
      expect(byText('Everywhere', element).className).toBe(
        'px-3 pt-2 pb-1 border-t qt-border-default qt-text-xs font-semibold uppercase tracking-wider',
      );
      expect(byText('Type at least 2 characters to search', element)).toBeTruthy();
    });

    it('says when the conversation holds no match', async () => {
      conversation.set(conversationSource(0));
      await start();
      await type('lamp', 0);
      expect(byText('Not a whisper of "lamp" in this conversation', element)).toBeTruthy();
    });

    it('reveals a picked match and keeps the term, so the highlight stays', async () => {
      const source = conversationSource();
      conversation.set(source);
      await start();
      await type('lamp', 0);
      options()[0].click();
      await advance(0);
      expect(source.reveal).toHaveBeenCalledWith('m-7');
      expect(listbox()).toBeNull();
      expect(input().value).toBe('lamp');
      expect(source.setHighlight).toHaveBeenLastCalledWith('lamp');
    });

    it('clears the highlight when the term goes, and when the conversation does', async () => {
      const source = conversationSource();
      conversation.set(source);
      await start();
      await type('lamp', 0);
      await type('l', 0);
      expect(source.setHighlight).toHaveBeenLastCalledWith(null);

      await type('lamp', 0);
      expect(source.setHighlight).toHaveBeenLastCalledWith('lamp');
      conversation.set(null);
      await advance(0);
      expect(source.setHighlight).toHaveBeenLastCalledWith(null);
      expect(input().placeholder).toBe(`Search... (${chord})`);
    });

    it('clears the highlight when the bar goes', async () => {
      const source = conversationSource();
      conversation.set(source);
      await start();
      await type('lamp', 0);
      fixture.destroy();
      expect(source.setHighlight).toHaveBeenLastCalledWith(null);
    });

    it('takes the dialog\'s term back when a match is picked there, so the highlight outlives it', async () => {
      const source = conversationSource();
      conversation.set(source);
      await start();
      (element.querySelector('button[aria-label="Search"]') as HTMLButtonElement).click();
      await advance(0);
      dialogInput().value = 'oil';
      dialogInput().dispatchEvent(new Event('input', { bubbles: true }));
      await advance(0);
      (document.querySelector('[role="dialog"] [role="option"]') as HTMLElement).click();
      await advance(0);
      expect(source.reveal).toHaveBeenCalledWith('m-7');
      expect(dialog()).toBeNull();
      expect(input().value).toBe('oil');
      expect(source.setHighlight).toHaveBeenLastCalledWith('oil');
      expect(listbox()).toBeNull();
    });
  });
});
