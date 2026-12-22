import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { provideTanStackQuery, type QueryClient } from '@tanstack/angular-query';

import { RealtimeService } from '../../data/realtime.service';
import { clearBody, mount, settle } from '../../testing/dom';
import { createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { DialogService, type ConfirmOptions } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { TasksQueueCard } from './tasks-queue-card';
import type { JobDetail, QueueData } from './types';

const QUEUE_URL = '/api/v1/system/tools?action=tasks-queue';

function job(id: string, type: string, overrides: Partial<JobDetail> = {}): JobDetail {
  return {
    id,
    type,
    typeName: type,
    status: 'PENDING',
    priority: 200,
    attempts: 0,
    maxAttempts: 3,
    scheduledAt: '2026-03-01T11:57:00.000Z',
    startedAt: null,
    lastError: null,
    estimatedTokens: 100,
    ...overrides,
  };
}

const JOBS = [
  job('job-oilcan', 'MEMORY_EXTRACTION'),
  job('job-spanner', 'TITLE_UPDATE'),
  job('job-gasket', 'LLM_LOG_CLEANUP'),
];

function queueBody(overrides: Partial<QueueData> = {}): QueueData {
  return {
    stats: { pending: 3, processing: 1, failed: 2, completed: 17, dead: 0, paused: 0, held: 0, activeTotal: 6 },
    jobs: JOBS,
    totalEstimatedTokens: 2500,
    processorStatus: { running: true, processing: true, embeddingInFlight: 0, embeddingConcurrency: 1 },
    maxConcurrentJobs: 6,
    ...overrides,
  };
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TasksQueueCard],
  template: `<qt-tasks-queue-card [focusKind]="focusKind()" />`,
})
class Host {
  readonly focusKind = signal<string | null>(null);
}

describe('qt-tasks-queue-card', () => {
  let queryClient: QueryClient;
  const confirm = vi.fn<(options: ConfirmOptions) => Promise<boolean>>();
  const toastError = vi.fn<(message: string) => string>();

  async function show(routes: Record<string, RouteAnswer> = {}, focusKind: string | null = null) {
    const fetched = routedFetch({ [`GET ${QUEUE_URL}`]: queueBody(), ...routes });
    vi.stubGlobal('fetch', fetched.fetchImpl);
    queryClient = createTestQueryClient();
    const mounted = mount(Host, [
      provideTanStackQuery(() => queryClient) as never,
      {
        provide: RealtimeService,
        useValue: { connected: signal(true), refetchInterval: () => false },
      },
      { provide: DialogService, useValue: { confirm } },
      { provide: ToastService, useValue: { error: toastError } },
    ]);
    mounted.fixture.componentInstance.focusKind.set(focusKind);
    await drawn(mounted.fixture, () => !mounted.element.textContent?.includes('Loading queue...'));
    return { fixture: mounted.fixture, element: mounted.element, requests: fetched.requests, host: mounted.fixture.componentInstance };
  }

  /** Render until `ready` answers true. */
  async function drawn(fixture: ComponentFixture<unknown>, ready: () => boolean): Promise<void> {
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(ready()).toBe(true);
    });
  }

  const rows = (element: HTMLElement) =>
    [...element.querySelectorAll('qt-task-item .qt-text-primary')].map((row) => row.textContent?.trim());
  const select = (element: HTMLElement) => element.querySelector<HTMLSelectElement>('select.qt-select')!;
  const slider = (element: HTMLElement) => element.querySelector<HTMLInputElement>('#maxConcurrentJobs')!;
  const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim();

  beforeEach(() => {
    confirm.mockReset().mockResolvedValue(true);
    toastError.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    clearBody();
    queryClient?.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('draws the heading, the blurb and the concurrency slider with its house wording', async () => {
    const { element } = await show();
    const card = element.querySelector('qt-tasks-queue-card > div')!;
    expect(card.className).toBe('qt-card p-6');
    expect(text(card.querySelector('h2.qt-heading-2'))).toBe('Tasks Queue');
    expect(text(card.querySelector('h2 + p'))).toBe('Background job queue for memory extraction and other LLM tasks');
    expect(card.querySelector('[data-icon="layers"]')).not.toBeNull();

    const range = slider(element);
    expect(range.className).toBe('qt-range w-full mt-2');
    expect([range.min, range.max, range.step, range.type]).toEqual(['1', '32', '1', 'range']);
    expect(range.value).toBe('6');
    expect(text(element.querySelector('label[for="maxConcurrentJobs"]'))).toBe('Simultaneous Labours — 6');
    expect(text(element.querySelector('.qt-range + p'))).toBe(
      'How many background errands the engine may undertake at once. Four suits most households; a stouter machine may shoulder up to two-and-thirty. Mind that an errand once begun is never turned out for a grander one: the next free hand goes to the highest station waiting.',
    );
    expect(text(element.querySelector('h3.qt-heading-4'))).toBe('Queue Items');
  });

  it('shows four labours until the queue has been read', async () => {
    vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
    queryClient = createTestQueryClient();
    const { fixture, element } = mount(Host, [
      provideTanStackQuery(() => queryClient) as never,
      { provide: RealtimeService, useValue: { connected: signal(true), refetchInterval: () => false } },
      { provide: DialogService, useValue: { confirm } },
      { provide: ToastService, useValue: { error: toastError } },
    ]);
    // The read never answers, so the app never settles: draw what there is.
    fixture.detectChanges();
    expect(text(element.querySelector('label[for="maxConcurrentJobs"]'))).toBe('Simultaneous Labours — 4');
    expect(element.textContent).toContain('Loading queue...');
    expect(element.querySelector('.grid.grid-cols-3')).toBeNull();
    expect(element.textContent).not.toContain('Queue is empty');
  });

  it('counts the queue: the three tiles, then the row of states', async () => {
    const { element } = await show();
    const tiles = [...element.querySelectorAll('.grid.grid-cols-3 > .qt-card')].map((tile) =>
      [...tile.children].map((line) => text(line)),
    );
    expect(tiles).toEqual([
      ['6', 'Active Jobs'],
      ['~2.5K', 'Est. Tokens'],
      ['17', 'Completed'],
    ]);
    const states = [...element.querySelectorAll('.flex.flex-wrap.gap-4.qt-text-small > span')].map((s) => text(s));
    expect(states).toEqual(['1 processing', '3 pending', '2 failed']);
  });

  it('counts paused and dead jobs only when there are some', async () => {
    const stats = { pending: 0, processing: 0, failed: 0, completed: 0, dead: 2, paused: 5, held: 0, activeTotal: 5 };
    const { element } = await show({ [`GET ${QUEUE_URL}`]: queueBody({ stats }) });
    const states = [...element.querySelectorAll('.flex.flex-wrap.gap-4.qt-text-small > span')].map((s) => text(s));
    expect(states).toEqual(['0 processing', '0 pending', '0 failed', '5 paused', '2 dead']);
  });

  it('lists every job under All, in the order the server gives', async () => {
    const { element } = await show();
    expect(select(element).value).toBe('all');
    expect(rows(element)).toEqual(['MEMORY_EXTRACTION', 'TITLE_UPDATE', 'LLM_LOG_CLEANUP']);
    expect(element.querySelector('.space-y-2')!.className).toBe('space-y-2 max-h-[300px] overflow-y-auto');
  });

  it('filters by kind; a type no chip counts shows only under All', async () => {
    const { fixture, element } = await show();
    select(element).value = 'summary';
    select(element).dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(rows(element)).toEqual(['TITLE_UPDATE']);

    select(element).value = 'image';
    select(element).dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(rows(element)).toEqual([]);
    expect(text(element.querySelector('.qt-card.p-6.text-center'))).toBe(
      'Nothing of that kind waits in the queue. Choose All to see the other 3 tasks.',
    );
  });

  it('says "task" for one job of another kind', async () => {
    const { element } = await show({ [`GET ${QUEUE_URL}`]: queueBody({ jobs: [JOBS[0]!] }) }, 'image');
    expect(text(element.querySelector('.qt-card.p-6.text-center'))).toBe(
      'Nothing of that kind waits in the queue. Choose All to see the other 1 task.',
    );
  });

  it('opens filtered to the kind its link names, follows a new link, and keeps a choice made since', async () => {
    const { fixture, element, host } = await show({}, 'memory');
    expect(select(element).value).toBe('memory');
    expect(rows(element)).toEqual(['MEMORY_EXTRACTION']);

    select(element).value = 'all';
    select(element).dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(rows(element)).toHaveLength(3);

    host.focusKind.set('summary');
    await settle(fixture);
    expect(select(element).value).toBe('summary');
    expect(rows(element)).toEqual(['TITLE_UPDATE']);

    host.focusKind.set('not-a-kind');
    await settle(fixture);
    expect(select(element).value).toBe('all');
  });

  it('says the queue is empty when it is', async () => {
    const { element } = await show({ [`GET ${QUEUE_URL}`]: queueBody({ jobs: [] }) }, 'memory');
    expect(text(element.querySelector('.qt-card.p-6.text-center'))).toBe('Queue is empty. All tasks completed!');
    expect(element.querySelector('.qt-card.p-6.text-center svg')!.getAttribute('class')).toBe(
      'w-12 h-12 mx-auto mb-3 qt-text-secondary/50',
    );
  });

  it('shows a failed read in the error line, over an empty queue', async () => {
    const { fixture, element } = await show({ [`GET ${QUEUE_URL}`]: () => jsonResponse({ error: 'Shut' }, 500) });
    await drawn(fixture, () => element.querySelector('.qt-border-destructive') !== null);
    const line = element.querySelector('.qt-border-destructive')!;
    expect(line.className).toBe('qt-bg-destructive/10 border qt-border-destructive qt-text-destructive px-4 py-3 rounded mb-4');
    expect(text(line)).toBe(`Request to ${QUEUE_URL} failed: 500`);
    expect(element.textContent).toContain('Queue is empty. All tasks completed!');
  });

  it('saves the slider on release, clamped, and shows the step meanwhile', async () => {
    const address = 'POST /api/v1/system/tools?action=job-concurrency';
    const { fixture, element, requests } = await show({ [address]: { success: true } });
    const range = slider(element);
    range.value = '12';
    range.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
    expect(text(element.querySelector('label[for="maxConcurrentJobs"]'))).toBe('Simultaneous Labours — 12');
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(0);

    range.dispatchEvent(new Event('pointerup', { bubbles: true }));
    range.dispatchEvent(new Event('blur'));
    await drawn(fixture, () => requests.filter((r) => r.method === 'GET').length === 2);
    const posts = requests.filter((r) => r.method === 'POST');
    expect(posts.map((r) => r.url)).toEqual(['/api/v1/system/tools?action=job-concurrency']);
    expect(posts[0]?.body).toEqual({ concurrency: 12 });
  });

  it('wires the controls: Refresh reads again, Stop Queue posts', async () => {
    const address = 'POST /api/v1/system/tools?action=tasks-queue-stop';
    const { fixture, element, requests } = await show({ [address]: { success: true } });
    const button = (label: string) => [...element.querySelectorAll('button')].find((b) => text(b) === label)!;

    button('Refresh').click();
    await drawn(fixture, () => requests.length === 2);
    button('Stop Queue').click();
    await drawn(fixture, () => requests.length === 4);
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET ${QUEUE_URL}`,
      `GET ${QUEUE_URL}`,
      address,
      `GET ${QUEUE_URL}`,
    ]);
  });

  it('opens Job Details on a row’s job, dates on the card’s clock, and closes it', async () => {
    const stored = {
      id: 'job-spanner',
      type: 'TITLE_UPDATE',
      status: 'PENDING',
      payload: { chatId: 'chat-brass' },
      priority: 200,
      attempts: 0,
      maxAttempts: 3,
      scheduledAt: '2020-01-05T09:00:00.000Z',
    };
    const { fixture, element } = await show({ 'GET /api/v1/system/jobs/job-spanner': { job: stored } });
    expect(document.querySelector('.qt-dialog')).toBeNull();

    element.querySelectorAll<HTMLButtonElement>('button[aria-label="View Details"]')[1]!.click();
    await drawn(fixture, () => document.querySelector('.qt-dialog') !== null);
    const dialog = document.querySelector<HTMLElement>('.qt-dialog')!;
    expect(text(dialog.querySelector('p.qt-text-small'))).toBe('TITLE_UPDATE');
    expect(dialog.textContent).toContain('"chatId": "chat-brass"');
    expect(dialog.querySelector('.qt-text-label')!.textContent?.trim()).not.toBe('');

    [...dialog.querySelectorAll('button')].find((b) => text(b) === 'Close')!.click();
    await drawn(fixture, () => document.querySelector('.qt-dialog') === null);
  });

  it('deletes from the dialog after asking, and closes it', async () => {
    const stored = { id: 'job-oilcan', type: 'MEMORY_EXTRACTION', status: 'PENDING', payload: {}, priority: 200, attempts: 0, maxAttempts: 3, scheduledAt: '2020-01-05T09:00:00.000Z' };
    const { fixture, element, requests } = await show({
      'GET /api/v1/system/jobs/job-oilcan': { job: stored },
      'DELETE /api/v1/system/jobs/job-oilcan': { success: true },
    });
    element.querySelector<HTMLButtonElement>('button[aria-label="View Details"]')!.click();
    await drawn(fixture, () => document.querySelector('.qt-dialog') !== null);

    [...document.querySelectorAll<HTMLButtonElement>('.qt-dialog button')].find((b) => text(b) === 'Delete Job')!.click();
    await drawn(fixture, () => document.querySelector('.qt-dialog') === null);
    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      body: 'Strike this errand from the queue? Once struck, it cannot be restored.',
      confirmLabel: 'Delete task',
      tone: 'danger',
    });
    expect(requests.map((r) => r.method)).toContain('DELETE');
  });

  it('a row’s Pause posts for that job; a refusal reaches the error line and a toast', async () => {
    const { fixture, element } = await show({
      'POST /api/v1/system/jobs/job-oilcan?action=pause': () => jsonResponse({ error: 'Too late to pause' }, 409),
    });
    element.querySelector<HTMLButtonElement>('button[aria-label="Pause"]')!.click();
    await drawn(fixture, () => element.querySelector('.qt-border-destructive') !== null);
    expect(text(element.querySelector('.qt-border-destructive'))).toBe('Too late to pause');
    expect(toastError).toHaveBeenCalledExactlyOnceWith('Too late to pause');
  });
});
