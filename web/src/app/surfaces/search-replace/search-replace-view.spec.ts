import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { queryKeys } from '@/lib/query/keys';
import { REPLACE_TARGET_IDS } from '@/lib/search-replace/targets';
import type { GlobalReplacePreview, GlobalReplaceResult } from '@/lib/search-replace/types';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { ThemeService } from '../../theme/theme.service';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { SearchReplaceView } from './search-replace-view';

const API = '/api/v1/search-replace?action=';
const IDLE = { running: null, last: null, scopedRuns: 0 };

const preview: GlobalReplacePreview = {
  targets: [
    {
      id: 'messages',
      records: 12,
      occurrences: 31,
      samples: [{ location: 'Chat: The Long Night', field: 'summary', excerpt: { before: 'Bob met ', match: 'Bob', after: ' at dusk' } }],
      notes: ['One conversation was left out.'],
    },
    { id: 'memories', records: 0, occurrences: 0, samples: [], notes: [] },
    { id: 'documents', records: 3, occurrences: 4, samples: [], notes: [] },
  ],
  totalRecords: 15,
  totalOccurrences: 35,
};

const result: GlobalReplaceResult = {
  targets: [
    {
      id: 'messages',
      recordsChanged: 12,
      occurrences: 31,
      reembedded: 2,
      reembedQueued: 5,
      errors: ['Chat 7 was locked'],
      errorCount: 1,
      notes: ['A note.'],
    },
  ],
  totalRecordsChanged: 12,
  totalOccurrences: 31,
  totalErrors: 1,
  durationMs: 1500,
  stopped: false,
};

const progressId = '00000000-0000-4000-8000-00000000feed';
const run = {
  progressId,
  startedAt: '2026-12-05T20:00:00.000Z',
  searchText: 'Alice',
  replaceText: 'Alicia',
  caseSensitive: true,
  wholeWord: false,
  targets: ['messages'],
  stopRequested: false,
};

/** An event stream that says `events` and stays open. */
function progressStream(events: unknown[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')));
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

let queryClient: QueryClient;
const confirm = vi.fn<(options: { body: string; confirmLabel: string; tone?: string }) => Promise<boolean>>();

beforeEach(() => {
  queryClient = createTestQueryClient();
  confirm.mockReset().mockResolvedValue(true);
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  clearBody();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(routes: Record<string, RouteAnswer> = {}, special?: (url: string, init?: RequestInit) => Promise<Response> | undefined) {
  const { fetchImpl, requests } = routedFetch({
    [`GET ${API}global-status`]: IDLE,
    [`POST ${API}global-preview`]: preview,
    [`POST ${API}global-execute`]: result,
    [`POST ${API}global-stop`]: { stopRequested: true },
    ...routes,
  });
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => special?.(url, init) ?? fetchImpl(url, init));
  configureQueryTestBed(queryClient);
  const { fixture, element } = mount(SearchReplaceView, [
    { provide: DialogService, useValue: { confirm } },
    { provide: ThemeService, useValue: { subsystems: signal(null) } },
  ]);
  const button = (name: string) => [...element.querySelectorAll('button')].find((one) => one.textContent?.trim() === name);
  const labelled = (name: string): HTMLInputElement => {
    const label = [...element.querySelectorAll('label')].find((one) => one.textContent === name)!;
    return document.getElementById(label.htmlFor) as HTMLInputElement;
  };
  const type = (name: string, text: string) => {
    labelled(name).value = text;
    labelled(name).dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const press = (name: string) => {
    button(name)!.click();
    fixture.detectChanges();
  };
  const until = (check: () => void) =>
    vi.waitFor(() => {
      fixture.detectChanges();
      check();
    });
  const search = async () => {
    type('Find', 'Bob');
    type('Replace with', 'Robert');
    press('Search');
    await until(() => expect(element.textContent).toContain('12 messages · 31 occurrences'));
  };
  const asked = (action: string) => requests.filter((request) => request.url.includes(action));
  const toasts = () => TestBed.inject(ToastService).toasts().map((toast) => toast.message);
  return { fixture, element, requests, button, labelled, type, press, until, search, asked, toasts };
}

describe('the Search & Replace tab', () => {
  it('starts with nothing to run, every class chosen, and the background of the Commonplace Book', () => {
    const { element, button, labelled } = open();
    expect(element.querySelector('h1')!.textContent).toContain('Search & Replace');
    expect(button('Search')!.disabled).toBe(true);
    expect(button('Replace…')!.disabled).toBe(true);
    expect(element.textContent).toContain('Run a search first, and the tally of what would change will appear here.');
    expect(labelled('Match case').checked).toBe(true);
    expect(labelled('Whole words only').checked).toBe(true);
    expect(labelled('Find').getAttribute('maxlength')).toBe('1000');
    const boxes = [...element.querySelectorAll<HTMLInputElement>('fieldset input[type="checkbox"]')];
    expect(boxes).toHaveLength(REPLACE_TARGET_IDS.length);
    expect(boxes.every((box) => box.checked)).toBe(true);
    expect(element.querySelector('.qt-page-container')!.getAttribute('style')).toContain('--story-background-url');
  });

  it('refuses a blank term and a replacement that is the term itself', () => {
    const { button, type } = open();
    type('Find', '   ');
    expect(button('Search')!.disabled).toBe(true);
    type('Find', 'Bob');
    expect(button('Search')!.disabled).toBe(false);
    type('Replace with', 'Bob');
    expect(button('Search')!.disabled).toBe(true);
  });

  it('searches every class on Enter, and shows what each holds with samples of the result', async () => {
    const { element, labelled, type, press, until, asked, fixture } = open();
    type('Find', 'Bob');
    type('Replace with', 'Robert');
    pressKey('Enter', labelled('Find'));
    await until(() => expect(element.textContent).toContain('12 messages · 31 occurrences'));
    expect(asked('global-preview')[0].body).toEqual({
      searchText: 'Bob',
      replaceText: 'Robert',
      caseSensitive: true,
      wholeWord: true,
      targets: [...REPLACE_TARGET_IDS],
    });
    expect(element.textContent).toContain('35 occurrences in 15 records across 2 classes.');
    expect(element.textContent).toContain('Nothing found');
    expect(element.textContent).toContain('One conversation was left out.');

    const samples = document.getElementById(
      [...element.querySelectorAll('button')].find((one) => one.textContent === 'Show samples')!.getAttribute('aria-controls')!,
    )!;
    expect(samples.hidden).toBe(true);
    press('Show samples');
    await settle(fixture);
    expect(samples.hidden).toBe(false);
    expect(samples.textContent).toContain('Chat: The Long Night (summary)');
    expect(samples.textContent).toContain('Bob met Bob at dusk');
    expect(samples.textContent).toContain('becomes: Robert met Robert at dusk');
  });

  it('counts only the chosen classes, with no fresh search', async () => {
    const { element, labelled, button, press, search, asked, fixture } = open();
    await search();
    labelled('Documents').click();
    await settle(fixture);
    expect(element.textContent).toContain('31 occurrences in 12 records across 1 class.');
    press('Select none');
    expect(element.textContent).toContain('Nothing in the chosen classes would change.');
    expect(button('Replace…')!.disabled).toBe(true);
    press('Select all');
    expect(button('Replace…')!.disabled).toBe(false);
    expect(asked('global-preview')).toHaveLength(1);
  });

  it('drops the preview when the term changes, and has it back when the term does', async () => {
    const { element, button, type, search } = open();
    await search();
    type('Find', 'Bobby');
    expect(element.textContent).not.toContain('12 messages · 31 occurrences');
    expect(button('Replace…')!.disabled).toBe(true);
    type('Find', 'Bob');
    expect(element.textContent).toContain('12 messages · 31 occurrences');
  });

  it('abandons a search whose term changes, and is not left “Searching…” when it changes back', async () => {
    let abandoned: AbortSignal | null | undefined;
    const { button, type, press, until } = open({}, (url, init) => {
      if (!url.includes('global-preview')) return undefined;
      abandoned = init?.signal;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    type('Find', 'Bob');
    press('Search');
    expect(button('Searching…')!.disabled).toBe(true);
    await until(() => expect(abandoned).toBeDefined());
    type('Find', 'Bobb');
    expect(abandoned!.aborted).toBe(true);
    type('Find', 'Bob');
    await until(() => expect(button('Search')?.disabled).toBe(false));
  });

  it('says why a search failed', async () => {
    const { element, type, press, until } = open({ [`POST ${API}global-preview`]: jsonResponse({ error: 'The index is away.' }, 500) });
    type('Find', 'Bob');
    press('Search');
    await until(() => expect(element.querySelector('[role="alert"]')?.textContent).toBe('The index is away.'));
  });

  it('asks first, naming what will be rewritten, and does nothing on Cancel', async () => {
    confirm.mockResolvedValue(false);
    const { press, search, asked, fixture } = open();
    await search();
    press('Replace…');
    await settle(fixture);
    expect(confirm).toHaveBeenCalledWith({
      body: 'This will rewrite 35 occurrences in 15 records across 2 classes. It cannot be undone. Continue?',
      confirmLabel: 'Replace all',
      tone: 'danger',
    });
    expect(asked('global-execute')).toHaveLength(0);
  });

  it('sends only the chosen classes that hold the term, then shows the ledger and refreshes what it rewrote', async () => {
    const { element, labelled, press, search, until, asked } = open();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await search();
    labelled('Documents').click();
    press('Replace…');
    await until(() => expect(element.textContent).toContain('The Ledger'));

    const body = asked('global-execute')[0].body as Record<string, unknown>;
    expect(body).toMatchObject({ searchText: 'Bob', replaceText: 'Robert', caseSensitive: true, wholeWord: true, targets: ['messages'] });
    expect(body['progressId']).toMatch(/^[0-9a-f-]{36}$/);
    // The progress reader was asked for first, under the same id.
    const order = asked('global-').map((request) => request.url);
    expect(order.findIndex((url) => url.includes(`global-progress&id=${String(body['progressId'])}`))).toBeLessThan(
      order.findIndex((url) => url.includes('global-execute')),
    );

    const ledger = element.querySelector('[aria-labelledby="sr-results-heading"]')!;
    expect(ledger.textContent).toContain('31 occurrences replaced in 12 records, with 1 error, in 1.5 seconds.');
    expect(ledger.textContent).toContain('12 messages changed · 31 occurrences');
    expect(ledger.textContent).toContain('2 re-embedded');
    expect(ledger.textContent).toContain('5 queued for re-embedding');
    expect(ledger.textContent).toContain('A note.');
    const errors = ledger.querySelector<HTMLElement>('ul ul')!;
    expect(errors.hidden).toBe(true);
    press('Show errors');
    expect(errors.hidden).toBe(false);
    expect(errors.textContent).toContain('Chat 7 was locked');

    // The text the preview described is gone.
    expect(element.textContent).toContain('Run a search first');
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(
      expect.arrayContaining([queryKeys.chats.all, queryKeys.memories.all, queryKeys.characters.all, queryKeys.uiSearch.all]),
    );

    press('Start again');
    expect(element.textContent).not.toContain('The Ledger');
    expect(labelled('Find').value).toBe('Bob');
  });

  it('follows its own run while it goes, with the terms held still', async () => {
    let finish!: (response: Response) => void;
    const { element, labelled, button, press, search, until } = open({}, (url) => {
      if (url.includes('global-progress')) {
        return Promise.resolve(
          progressStream([
            { kind: 'target', targetId: 'messages', label: 'Messages', index: 1, total: 2, ts: 1 },
            { kind: 'progress', targetId: 'messages', done: 3, total: 12, ts: 2 },
          ]),
        );
      }
      if (url.includes('global-execute')) return new Promise((resolve) => (finish = resolve));
      return undefined;
    });
    await search();
    press('Replace…');
    await until(() => expect(element.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25'));
    const panel = element.querySelector('[aria-label="Replacement progress"]')!;
    expect(panel.querySelector('[aria-live]')!.textContent).toBe('Messages');
    expect(panel.textContent).toContain('Messages — 3 of 12');
    expect(panel.textContent).toContain('step 1 of 2');
    expect(panel.textContent).not.toContain('already under way');
    expect(labelled('Find').disabled).toBe(true);
    expect(labelled('Documents').disabled).toBe(true);
    expect(button('Select all')!.disabled).toBe(true);
    expect(button('Search')!.disabled).toBe(true);

    finish(jsonResponse({ ...result, stopped: true }));
    await until(() => expect(element.textContent).toContain('The replacement was stopped before it finished; the rest was left as it was.'));
    expect(element.querySelector('[role="progressbar"]')).toBeNull();
    expect(labelled('Find').disabled).toBe(false);
  });

  it('warns that some may be done when a run fails', async () => {
    const { element, button, press, search, until } = open({}, (url) =>
      url.includes('global-execute') ? Promise.reject(new TypeError('Failed to fetch')) : undefined,
    );
    await search();
    press('Replace…');
    await until(() =>
      expect(element.querySelector('[role="alert"]')?.textContent).toBe(
        'Failed to fetch Some records may already have been rewritten; search again to see what remains.',
      ),
    );
    expect(element.textContent).not.toContain('12 messages · 31 occurrences');
    expect(button('Replace…')!.disabled).toBe(true);
  });

  it('says a replace is already running on a 409, and follows that one', async () => {
    let refused = false;
    const { element, labelled, button, press, search, until } = open({
      [`GET ${API}global-status`]: () => (refused ? { ...IDLE, running: run } : IDLE),
      [`POST ${API}global-execute`]: () => {
        refused = true;
        return jsonResponse({ error: 'A search and replace is already running' }, 409);
      },
    });
    await search();
    press('Replace…');
    await until(() => expect(button('Stop')).toBeDefined());
    expect(element.querySelector('[role="alert"]')!.textContent).toContain('Another replacement was already under way');
    expect(element.textContent).not.toContain('Some records may already have been rewritten');
    expect(labelled('Find').value).toBe('Alice');
    expect(labelled('Whole words only').checked).toBe(false);
  });

  it('claims to follow nothing when the lock is held by one chat’s or character’s replace (#798)', async () => {
    const words = 'A search and replace in one chat or character is still running. Wait for it to finish, then search again.';
    const { element, button, press, search, until, asked, fixture } = open({
      [`GET ${API}global-status`]: { ...IDLE, scopedRuns: 1 },
      [`POST ${API}global-execute`]: () => jsonResponse({ error: words }, 409),
    });
    await search();
    press('Replace…');
    await until(() => expect(asked('global-status')).toHaveLength(2));
    await settle(fixture);
    expect(element.querySelector('[role="alert"]')!.textContent).toBe(words);
    expect(button('Stop')).toBeUndefined();
  });

  it('does not let a late word of another run speak for its own (#798)', async () => {
    let answerStatus!: (response: Response) => void;
    let finish!: (response: Response) => void;
    const { element, button, labelled, press, search, until, fixture } = open({}, (url) => {
      if (url.includes('global-status')) return new Promise((resolve) => (answerStatus = resolve));
      if (url.includes('global-execute')) return new Promise((resolve) => (finish = resolve));
      return undefined;
    });
    await search();
    press('Replace…');
    await until(() => expect(button('Stop')).toBeDefined());
    answerStatus(jsonResponse({ ...IDLE, running: run }));
    // Not `settle`: the replace is still out, so the page is not stable.
    await new Promise((resolve) => setTimeout(resolve, 40));
    fixture.detectChanges();
    expect(element.textContent).not.toContain('This replacement was already under way');
    expect(labelled('Find').value).toBe('Bob');
    await until(() => expect(finish).toBeDefined());
    finish(jsonResponse(result));
    await until(() => expect(element.textContent).toContain('The Ledger'));
    expect(element.querySelector('[role="alert"]')).toBeNull();
  });

  describe('a replace already running when the page opens', () => {
    it('is shown with its terms, followed, and its ledger drawn when it ends', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const answers: unknown[] = [
        { ...IDLE, running: run },
        { ...IDLE, running: run },
        { running: null, last: { progressId, finishedAt: 'x', outcome: 'completed', result, error: null }, scopedRuns: 0 },
      ];
      const { element, labelled, button, until, asked } = open({ [`GET ${API}global-status`]: () => answers.shift() });
      await until(() => expect(element.textContent).toContain('This replacement was already under way when the page opened.'));
      expect(labelled('Find').value).toBe('Alice');
      expect(labelled('Replace with').value).toBe('Alicia');
      expect(asked(`global-progress&id=${progressId}`)).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(2000);
      expect(button('Stop')).toBeDefined();
      await vi.advanceTimersByTimeAsync(2000);
      await until(() => expect(element.textContent).toContain('The Ledger'));
      expect(button('Stop')).toBeUndefined();
    });

    it.each([
      [{ progressId, finishedAt: 'x', outcome: 'failed', result: null, error: 'The disk is full.' }, 'The replacement failed: The disk is full. Some records'],
      [null, 'The replacement ended, but its result could not be read. Some records'],
    ])('says how it ended when it left no result (%#)', async (last, words) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const answers: unknown[] = [{ ...IDLE, running: run }, { ...IDLE, last }];
      const { element, button, until } = open({ [`GET ${API}global-status`]: () => answers.shift() });
      await until(() => expect(button('Stop')).toBeDefined());
      await vi.advanceTimersByTimeAsync(2000);
      await until(() => expect(element.querySelector('[role="alert"]')?.textContent).toContain(words));
    });

    it('can be asked to stop', async () => {
      const { element, button, press, until, asked } = open({ [`GET ${API}global-status`]: { ...IDLE, running: run } });
      await until(() => expect(button('Stop')).toBeDefined());
      press('Stop');
      expect(button('Stopping…')!.disabled).toBe(true);
      expect(element.textContent).toContain('The replacement will stop after the record it is on.');
      expect(asked('global-stop')).toHaveLength(1);
    });

    it.each([
      [500, 'The order to halt never reached the presses'],
      [409, 'The presses report nothing to halt'],
    ])('says so when a Stop is not taken (%i), and lets it be pressed again (#798)', async (status, words) => {
      const { button, press, until, asked, toasts } = open({
        [`GET ${API}global-status`]: { ...IDLE, running: run },
        [`POST ${API}global-stop`]: () => jsonResponse({ error: 'No.' }, status),
      });
      await until(() => expect(button('Stop')).toBeDefined());
      press('Stop');
      await until(() => expect(button('Stop')?.disabled).toBe(false));
      expect(toasts()).toEqual([expect.stringContaining(words)]);
      press('Stop');
      await until(() => expect(asked('global-stop')).toHaveLength(2));
    });

    it('is no longer asked after once the page closes', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { fixture, button, until, asked } = open({ [`GET ${API}global-status`]: { ...IDLE, running: run } });
      await until(() => expect(button('Stop')).toBeDefined());
      const before = asked('global-status').length;
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(asked('global-status')).toHaveLength(before);
    });
  });
});
