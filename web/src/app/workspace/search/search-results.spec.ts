import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type {
  CharacterSearchResult,
  ChatSearchResult,
  DocumentSearchResultItem,
  MemorySearchResult,
  MessageSearchResult,
  SearchGroup,
  SearchType,
  TagSearchResult,
} from '@/lib/schemas/search.types';
import type { WorkspaceState } from '@/lib/workspace/types';
import { createInitialState } from '@/lib/workspace/workspace-reducer';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { shellDoors } from '../../testing/doors';
import { ToastService } from '../../ui/toast.service';
import { WORKSPACE_IN_PLACE_ATTR } from '../workspace-link-interceptor';
import { WorkspaceService } from '../workspace.service';
import { SearchResults } from './search-results';

const BASE = {
  matchedField: 'name',
  matchedValue: '',
  matchPriority: 1 as const,
  createdAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

const CHARACTER: CharacterSearchResult = {
  ...BASE,
  id: 'c1',
  type: 'characters',
  name: 'Ottoline Vane',
  snippet: 'Keeper of the lamp room',
  url: '/aurora/c1',
  title: 'Lamplighter',
  isFavorite: true,
};
const CHAT: ChatSearchResult = {
  ...BASE,
  id: 'h1',
  type: 'chats',
  name: 'The lamp room at night',
  snippet: 'A long talk about the lamp',
  url: '/salon/h1',
  characterNames: ['Ottoline Vane', 'Thaddeus Crow'],
  messageCount: 12,
};
const TAG: TagSearchResult = {
  ...BASE,
  id: 't1',
  type: 'tags',
  name: 'lamplight',
  snippet: '',
  url: '/gallery?tag=lamplight',
  usageCount: 1,
  quickHide: true,
};
const MEMORY: MemorySearchResult = {
  ...BASE,
  id: 'y1',
  type: 'memories',
  name: 'The night the lamp went out',
  snippet: 'She remembers the lamp guttering',
  url: '/aurora/c1?tab=memories',
  characterId: 'c1',
  characterName: 'Ottoline Vane',
  importance: 0.4,
  source: 'MANUAL',
};
const MESSAGE: MessageSearchResult = {
  ...BASE,
  id: 'g1',
  type: 'messages',
  name: 'Message',
  snippet: 'Mind the lamp, would you?',
  url: '/salon/h1?msg=g1',
  chatId: 'h1',
  chatTitle: 'The lamp room at night',
  characterNames: ['Thaddeus Crow'],
  role: 'USER',
  messageId: 'g1',
};
const DOCUMENT: DocumentSearchResultItem = {
  ...BASE,
  id: 'd1',
  type: 'documents',
  name: 'Lamp ledger.md',
  snippet: 'Oil bought for the lamp',
  url: '/workspace?open=document-standalone&scope=document_store&mountPoint=store-1&path=ledgers%2FLamp%20ledger.md',
  mountPointId: 'store-1',
  mountPointName: 'Household books',
  storeType: 'character',
  relativePath: 'ledgers/Lamp ledger.md',
};

function group(type: SearchType, results: SearchGroup['results'], total = results.length): SearchGroup {
  return { type, total, results, hasMore: total > results.length };
}

const GROUPS: SearchGroup[] = [
  group('chats', [CHAT]),
  group('characters', [CHARACTER], 9),
  group('tags', [TAG]),
  group('memories', [MEMORY]),
  group('messages', [MESSAGE]),
  group('documents', [DOCUMENT]),
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SearchResults],
  template: `
    <qt-search-results
      [groups]="groups()"
      [query]="query()"
      [isLoading]="loading()"
      listboxId="box"
      [activeOptionId]="active()"
      [showAllOffered]="showAllOffered()"
      (resultClicked)="clicks.set(clicks() + 1)"
      (showAll)="shownAll.set($event)"
    />
  `,
})
class Host {
  readonly groups = signal(GROUPS);
  readonly query = signal('lamp');
  readonly loading = signal(false);
  readonly active = signal<string | null>(null);
  readonly showAllOffered = signal(true);
  readonly clicks = signal(0);
  readonly shownAll = signal<SearchType | null>(null);
}

describe('qt-search-results', () => {
  const state = signal<WorkspaceState>(createInitialState('home'));
  const openTab = vi.fn(() => 'tab-1');
  const toasts = { error: vi.fn(), info: vi.fn() };

  const start = () =>
    mount(Host, [
      { provide: WorkspaceService, useValue: { state, openTab } },
      { provide: ToastService, useValue: toasts },
      ...shellDoors(),
    ]);

  const option = (element: HTMLElement, type: string, id: string) =>
    element.querySelector<HTMLElement>(`#box-${type}-${id}`) as HTMLElement;

  /** A click that does not leave the page: jsdom would otherwise try to follow the link. */
  const clickLink = (target: HTMLElement, init: MouseEventInit = {}) => {
    const stay = (event: Event) => event.preventDefault();
    document.addEventListener('click', stay);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    let preventedByRow = false;
    target.addEventListener('click', (e) => (preventedByRow = e.defaultPrevented), { once: true });
    target.dispatchEvent(event);
    document.removeEventListener('click', stay);
    return preventedByRow;
  };

  beforeEach(() => {
    openTab.mockClear();
    toasts.error.mockClear();
  });

  afterEach(() => clearBody());

  it('says it is searching while loading', async () => {
    const { fixture, element } = start();
    fixture.componentInstance.loading.set(true);
    await settle(fixture);
    expect(byText('Searching...', element).className).toBe('mt-2 qt-text-small');
    expect(element.querySelector('.qt-spinner')?.className).toBe('inline-block animate-spin rounded-full h-8 w-8 qt-spinner');
    expect(element.querySelectorAll('[role="option"]')).toHaveLength(0);
  });

  it('says nothing was found, and what may be searched for', async () => {
    const { fixture, element } = start();
    fixture.componentInstance.groups.set([]);
    await settle(fixture);
    expect(byText('No results found for "lamp"', element)).toBeTruthy();
    expect(byText('Try searching for characters, chats, messages, documents, tags, or memories', element)).toBeTruthy();
  });

  it('draws one labelled group per type, in the order given, with its count', () => {
    const { element } = start();
    const groups = [...element.querySelectorAll<HTMLElement>('[role="group"]')];
    expect(groups).toHaveLength(6);
    expect(element.querySelector('.divide-y')?.className).toBe('divide-y qt-divide-default');
    const headings = groups.map((g) => document.getElementById(g.getAttribute('aria-labelledby') ?? ''));
    expect(headings.map((h) => h?.id)).toEqual([
      'box-heading-chats',
      'box-heading-characters',
      'box-heading-tags',
      'box-heading-memories',
      'box-heading-messages',
      'box-heading-documents',
    ]);
    expect([...(headings[1]?.children ?? [])].map((span) => span.textContent)).toEqual(['🎭 Characters', '(9)']);
  });

  it('makes every result an option that links to its own address', () => {
    const { element } = start();
    const rows = [...element.querySelectorAll<HTMLAnchorElement>('a[role="option"]')];
    expect(rows.map((row) => row.id)).toEqual([
      'box-chats-h1',
      'box-characters-c1',
      'box-tags-t1',
      'box-memories-y1',
      'box-messages-g1',
      'box-documents-d1',
    ]);
    expect(rows.map((row) => row.getAttribute('href'))).toEqual([
      CHAT.url,
      CHARACTER.url,
      TAG.url,
      MEMORY.url,
      MESSAGE.url,
      DOCUMENT.url,
    ]);
    for (const row of rows) {
      expect(row.getAttribute('tabindex')).toBe('-1');
      expect(row.getAttribute('aria-selected')).toBe('false');
      expect(row.className).toBe('block p-3 qt-hover-accent rounded-lg transition-colors');
    }
  });

  it('draws a character with its title, its favourite star and the query marked', () => {
    const { element } = start();
    const row = option(element, 'characters', 'c1');
    expect(byText('Ottoline Vane', row).className).toBe('qt-text-primary truncate');
    expect(byText('★', row).className).toBe('qt-text-warning');
    expect(byText('Character', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-character');
    expect(byText('Lamplighter', row).className).toBe('qt-text-xs truncate');
    expect(row.querySelector('mark')?.textContent).toBe('lamp');
    expect(row.querySelector('img')).toBeNull();
  });

  it('draws a character portrait when the result carries one', async () => {
    const { fixture, element } = start();
    fixture.componentInstance.groups.set([group('characters', [{ ...CHARACTER, avatarUrl: '/api/v1/files/portrait-1' }])]);
    await settle(fixture);
    const image = option(element, 'characters', 'c1').querySelector('img') as HTMLImageElement;
    expect(image.getAttribute('src')).toBe('/api/v1/files/portrait-1');
    expect(image.alt).toBe('Ottoline Vane');
  });

  it('draws a chat with who is in it and how long it runs', () => {
    const { element } = start();
    const row = option(element, 'chats', 'h1');
    expect(byText('Chat', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-chat');
    expect(byText('with Ottoline Vane, Thaddeus Crow', row)).toBeTruthy();
    expect(byText('• 12 messages', row)).toBeTruthy();
    expect(row.textContent).not.toContain('Related');
  });

  it('marks a chat found through a character in it', async () => {
    const { fixture, element } = start();
    const related: ChatSearchResult = { ...CHAT, matchedViaCharacter: { id: 'c1', name: 'Ottoline Vane' } };
    fixture.componentInstance.groups.set([group('chats', [related])]);
    await settle(fixture);
    const row = option(element, 'chats', 'h1');
    expect(byText('Related', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-related');
    expect(byText('🎭 Ottoline Vane', row).className).toContain('qt-badge-character');
    expect(row.querySelector('p')?.textContent).toContain('Chat includes matching character');
  });

  it('shows the matched tag in place of the snippet lead', async () => {
    const { fixture, element } = start();
    const tagged: ChatSearchResult = {
      ...CHAT,
      matchedTag: { id: 't1', name: 'lamplight' },
      snippet: 'Tagged with "lamplight": a chat by the window',
    };
    fixture.componentInstance.groups.set([group('chats', [tagged])]);
    await settle(fixture);
    const paragraph = option(element, 'chats', 'h1').querySelector('p') as HTMLElement;
    expect(byText('🏷️ lamplight', paragraph).className).toBe(
      'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs mr-1 qt-badge-tag',
    );
    expect(paragraph.textContent?.trim()).toBe('🏷️ lamplighta chat by the window');
  });

  it('draws a tag with its use count and its quick-hide mark', async () => {
    const { fixture, element } = start();
    const row = option(element, 'tags', 't1');
    expect(row.querySelector('mark')?.textContent).toBe('lamp');
    expect(byText('Quick Hide', row).className).toBe('qt-text-xs px-1.5 py-0.5 qt-bg-muted rounded');
    expect(byText('Used 1 time across characters and chats', row)).toBeTruthy();

    fixture.componentInstance.groups.set([group('tags', [{ ...TAG, usageCount: 3, quickHide: false }])]);
    await settle(fixture);
    expect(byText('Used 3 times across characters and chats', option(element, 'tags', 't1'))).toBeTruthy();
    expect(option(element, 'tags', 't1').textContent).not.toContain('Quick Hide');
  });

  it('draws a memory with whose it is, how it was made and its importance', async () => {
    const { fixture, element } = start();
    const row = option(element, 'memories', 'y1');
    expect(byText('Memory', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-memory');
    expect(byText('Manual', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-manual');
    expect(byText('Memory for Ottoline Vane', row)).toBeTruthy();
    expect(byText('Importance:', row)).toBeTruthy();
    expect(row.querySelector<HTMLElement>('.qt-progress-fill')?.style.width).toBe('40%');

    fixture.componentInstance.groups.set([group('memories', [{ ...MEMORY, source: 'AUTO' }])]);
    await settle(fixture);
    expect(byText('Auto', option(element, 'memories', 'y1')).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-auto');
  });

  it('draws a message with its chat, who said it and who was there', async () => {
    const { fixture, element } = start();
    const row = option(element, 'messages', 'g1');
    expect(byText('The lamp room at night', row)).toBeTruthy();
    expect(byText('Message', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-message');
    expect(byText('You', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-info');
    expect(byText('with Thaddeus Crow', row)).toBeTruthy();

    fixture.componentInstance.groups.set([group('messages', [{ ...MESSAGE, role: 'ASSISTANT' }])]);
    await settle(fixture);
    expect(byText('Character', option(element, 'messages', 'g1')).className).toBe(
      'text-xs px-1.5 py-0.5 rounded qt-badge-character',
    );
  });

  it('draws a document with its store, its path and a vault mark', () => {
    const { element } = start();
    const row = option(element, 'documents', 'd1');
    expect(byText('Document', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-info');
    expect(byText('Vault', row).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-character');
    expect(byText('Household books · ledgers/Lamp ledger.md', row).className).toBe('qt-text-xs truncate');
    expect([...row.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['Lamp', 'lamp']);
  });

  it('reports a click on a result and leaves the link to the workspace', async () => {
    const { fixture, element } = start();
    expect(clickLink(option(element, 'chats', 'h1'))).toBe(false);
    await settle(fixture);
    expect(fixture.componentInstance.clicks()).toBe(1);
    expect(openTab).not.toHaveBeenCalled();
    expect(option(element, 'chats', 'h1').hasAttribute(WORKSPACE_IN_PLACE_ATTR)).toBe(false);
  });

  it('opens a document itself, in place, and reports the click', async () => {
    const { fixture, element } = start();
    const row = option(element, 'documents', 'd1');
    expect(row.hasAttribute(WORKSPACE_IN_PLACE_ATTR)).toBe(true);
    expect(clickLink(row)).toBe(true);
    await settle(fixture);
    expect(openTab).toHaveBeenCalledWith(
      'document-standalone',
      expect.objectContaining({ mountPoint: 'store-1', filePath: 'ledgers/Lamp ledger.md' }),
      { title: 'Lamp ledger.md' },
    );
    expect(fixture.componentInstance.clicks()).toBe(1);
  });

  it('leaves a modified click on a document to the browser and reports nothing', async () => {
    const { fixture, element } = start();
    expect(clickLink(option(element, 'documents', 'd1'), { ctrlKey: true })).toBe(false);
    await settle(fixture);
    expect(openTab).not.toHaveBeenCalled();
    expect(fixture.componentInstance.clicks()).toBe(0);
  });

  it('offers "Show all" for a group with more than it shows, as an option', async () => {
    const { fixture, element } = start();
    const rows = [...element.querySelectorAll<HTMLElement>('div[role="option"]')];
    expect(rows.map((row) => row.id)).toEqual(['box-show-all-characters']);
    expect(rows[0].textContent?.trim()).toBe('Show all 9 characters →');
    expect(rows[0].className).toBe(
      'block px-3 py-2 qt-text-small qt-text-brand qt-hover-accent rounded-lg transition-colors cursor-pointer',
    );
    rows[0].click();
    await settle(fixture);
    expect(fixture.componentInstance.shownAll()).toBe('characters');
  });

  it('does not call a cut count the whole, in the heading or in the row that opens the list', async () => {
    const { fixture, element } = start();
    fixture.componentInstance.groups.set([{ ...group('messages', [MESSAGE], 100), capped: true }]);
    await settle(fixture);
    expect(document.getElementById('box-heading-messages')?.textContent?.replace(/\s+/g, ' ').trim()).toContain('(100+)');
    expect(element.querySelector('[id^="box-show-all-"]')?.textContent?.trim()).toBe('Show the first 100 messages →');
  });

  it('draws no "Show all" row when it is not offered', async () => {
    const { fixture, element } = start();
    fixture.componentInstance.showAllOffered.set(false);
    await settle(fixture);
    expect(element.querySelectorAll('div[role="option"]')).toHaveLength(0);
  });

  it('paints the option the keyboard has made active', async () => {
    const { fixture, element } = start();
    fixture.componentInstance.active.set('box-memories-y1');
    await settle(fixture);
    const row = option(element, 'memories', 'y1');
    expect(row.getAttribute('aria-selected')).toBe('true');
    expect(row.getAttribute('data-keyboard-active')).toBe('true');
    expect(option(element, 'chats', 'h1').hasAttribute('data-keyboard-active')).toBe(false);

    fixture.componentInstance.active.set('box-show-all-characters');
    await settle(fixture);
    expect(element.querySelector('#box-show-all-characters')?.getAttribute('aria-selected')).toBe('true');
    expect(row.getAttribute('aria-selected')).toBe('false');
  });
});
