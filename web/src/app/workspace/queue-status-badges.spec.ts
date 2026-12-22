import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../data/realtime.service';
import { clearBody, mount } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RecordedRequest, type RouteAnswer } from '../testing/query-harness';
import { QueueStatusBadges, chipSummary, notifyQueueChange } from './queue-status-badges';
import { WorkspaceService } from './workspace.service';

const JOBS = 'GET /api/v1/system/jobs';

interface Snapshot {
  activeByKind?: Record<string, unknown>;
  startedByKind?: Record<string, unknown>;
  failedByKind?: Record<string, unknown>;
}

describe('chipSummary', () => {
  it('words a chip by its plain name, its running count and its failures', () => {
    expect(chipSummary('Memory', 0, 0)).toBe('Memory: nothing running');
    expect(chipSummary('Memory', 2, 0)).toBe('Memory: 2 running');
    expect(chipSummary('Memory', 2, 1)).toBe('Memory: 2 running, 1 failed');
    expect(chipSummary('Images', 0, 3)).toBe('Images: nothing running, 3 failed');
  });
});

describe('qt-queue-status-badges', () => {
  let queryClient: QueryClient;
  let fixture: ComponentFixture<QueueStatusBadges>;
  let requests: RecordedRequest[];
  let snapshot: Snapshot;
  const connected = signal(true);
  const openTab = vi.fn(() => 'tab-1');

  const chip = (kind: string) => document.querySelector<HTMLButtonElement>(`button[data-kind="${kind}"]`) as HTMLButtonElement;

  /** Faked timers: let the pending read land, then draw. */
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };

  const start = async (answer: RouteAnswer = () => snapshot) => {
    vi.useFakeTimers();
    const routed = routedFetch({ [JOBS]: answer });
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
    fixture = mount(QueueStatusBadges, [
      { provide: RealtimeService, useValue: { connected } },
      { provide: WorkspaceService, useValue: { openTab } },
    ]).fixture;
    await advance(0);
  };

  beforeEach(() => {
    connected.set(true);
    openTab.mockClear();
    snapshot = {};
  });

  afterEach(() => {
    fixture.destroy();
    queryClient.clear();
    clearBody();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('draws the five chips from one read of the jobs route', async () => {
    snapshot = { activeByKind: { memory: 2, image: 1 }, failedByKind: { memory: 1 }, startedByKind: {} };
    await start();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(queryClient.getQueryData(queryKeys.system.jobs)).toEqual(snapshot);

    const group = document.querySelector('.qt-queue-badge-group') as HTMLElement;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Background activity');
    const chips = [...group.querySelectorAll('button')];
    expect(chips.map((button) => button.dataset['kind'])).toEqual(['memory', 'embedding', 'summary', 'danger', 'image']);
    expect(chips.map((button) => button.textContent?.trim())).toEqual([
      'Mem 2',
      'Emb 0',
      'Sum 0',
      'Dgr 0',
      'Img 1',
    ]);

    const memory = chip('memory');
    expect(memory.className).toBe('qt-queue-badge-memory qt-queue-badge-failed');
    expect(memory.getAttribute('aria-label')).toBe('Mem 2, Memory: 2 running, 1 failed');
    expect(memory.getAttribute('type')).toBe('button');
    const icon = memory.querySelector('qt-icon') as HTMLElement;
    expect(icon.dataset['icon']).toBe('alert-triangle');
    expect(icon.className).toContain('qt-queue-badge-failed-icon');
    expect([...memory.querySelectorAll('span')].every((span) => span.getAttribute('aria-hidden') === 'true')).toBe(true);

    const embedding = chip('embedding');
    expect(embedding.className).toBe('qt-queue-badge-embedding qt-queue-badge-idle');
    expect(embedding.getAttribute('aria-label')).toBe('Emb 0, Indexing: nothing running');
    expect(embedding.querySelector('qt-icon')).toBeNull();
    expect(chip('image').className).toBe('qt-queue-badge-story');
  });

  it('reads anything that is not a finite number as zero', async () => {
    snapshot = { activeByKind: { memory: 'many', embedding: Number.NaN, summary: 4 } };
    await start();
    expect(chip('memory').textContent).toContain('0');
    expect(chip('embedding').textContent).toContain('0');
    expect(chip('summary').textContent).toContain('4');
  });

  it('shows the summary, what the kind covers and the hint in the tooltip', async () => {
    snapshot = { activeByKind: { summary: 3 } };
    await start();

    const anchor = chip('summary').closest('qt-tooltip') as HTMLElement;
    anchor.dispatchEvent(new MouseEvent('pointerenter'));
    await advance(250);

    const bubble = document.querySelector('[role="tooltip"]') as HTMLElement;
    expect(bubble.dataset['placement']).toBe('bottom');
    expect([...bubble.querySelectorAll('p')].map((p) => [p.className, p.textContent])).toEqual([
      ['qt-tooltip-title', 'Summaries: 3 running'],
      ['', 'Summarization and post-turn processing (summaries, titles, scene state, rendering)'],
      ['qt-tooltip-hint', 'Opens the Tasks Queue, showing only this kind of work.'],
    ]);
  });

  it('opens the Tasks Queue as a tab, filtered to the kind', async () => {
    await start();
    chip('danger').click();
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab.mock.calls[0]?.slice(0, 2)).toEqual(['settings', { section: 'tasks-queue', kind: 'danger' }]);
  });

  it('pulses a chip whose started counter advanced between two reads, for 1.2 s', async () => {
    snapshot = { startedByKind: { embedding: 4, image: 7 } };
    await start();
    // The first read is only the baseline.
    expect(chip('embedding').classList.contains('qt-queue-badge-pulse')).toBe(false);

    snapshot = { startedByKind: { embedding: 5, image: 7 } };
    notifyQueueChange();
    await advance(0);
    expect(requests).toHaveLength(2);
    expect(chip('embedding').className).toBe('qt-queue-badge-embedding qt-queue-badge-idle qt-queue-badge-pulse');
    expect(chip('image').classList.contains('qt-queue-badge-pulse')).toBe(false);

    await advance(1_199);
    expect(chip('embedding').classList.contains('qt-queue-badge-pulse')).toBe(true);
    await advance(1);
    expect(chip('embedding').classList.contains('qt-queue-badge-pulse')).toBe(false);
  });

  it('takes a counter that went down (a restarted server) as a new baseline', async () => {
    snapshot = { startedByKind: { memory: 9 } };
    await start();
    snapshot = { startedByKind: { memory: 1 } };
    notifyQueueChange();
    await advance(0);
    expect(chip('memory').classList.contains('qt-queue-badge-pulse')).toBe(false);

    snapshot = { startedByKind: { memory: 2 } };
    notifyQueueChange();
    await advance(0);
    expect(chip('memory').classList.contains('qt-queue-badge-pulse')).toBe(true);
  });

  it('does not poll while the socket is up', async () => {
    snapshot = { activeByKind: { memory: 1 } };
    await start();
    await advance(60_000);
    expect(requests).toHaveLength(1);
  });

  it('polls every 8 s while idle and every 1.5 s while busy, once the socket drops', async () => {
    await start();
    connected.set(false);
    await advance(0);
    const afterDrop = requests.length;

    await advance(7_999);
    expect(requests).toHaveLength(afterDrop);
    snapshot = { activeByKind: { image: 1 } };
    await advance(1);
    expect(requests).toHaveLength(afterDrop + 1);
    expect(chip('image').textContent).toContain('1');

    await advance(1_500);
    expect(requests).toHaveLength(afterDrop + 2);
    await advance(1_500);
    expect(requests).toHaveLength(afterDrop + 3);

    connected.set(true);
    await advance(0);
    const afterReturn = requests.length;
    await advance(30_000);
    expect(requests).toHaveLength(afterReturn);
  });

  it('keeps the last good counts when a read fails', async () => {
    snapshot = { activeByKind: { memory: 3 } };
    let failing = false;
    await start(() =>
      failing ? new Response('{"error":"The engine room is unreachable"}', { status: 500 }) : snapshot,
    );
    expect(chip('memory').textContent).toContain('3');

    failing = true;
    notifyQueueChange();
    await advance(0);
    expect(requests).toHaveLength(2);
    expect(chip('memory').textContent).toContain('3');
  });

  it('stops listening for the same-tab kick when it goes', async () => {
    await start();
    fixture.destroy();
    notifyQueueChange();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);
  });
});
