import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { __resetNowTickersForTests } from '../../ui/now';
import { clearBody, mount, settle } from '../../testing/dom';
import { TaskItem } from './task-item';
import type { JobDetail } from './types';

const NOW = new Date('2026-03-01T12:00:00.000Z');

function job(overrides: Partial<JobDetail> = {}): JobDetail {
  return {
    id: 'job-oilcan',
    type: 'TITLE_UPDATE',
    typeName: 'Title Update',
    status: 'PENDING',
    priority: 400,
    attempts: 0,
    maxAttempts: 3,
    scheduledAt: '2026-03-01T11:57:00.000Z',
    startedAt: null,
    lastError: null,
    estimatedTokens: 1500,
    ...overrides,
  };
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TaskItem],
  template: `
    <qt-task-item
      [job]="job()"
      [jobActionLoading]="loading()"
      (viewRequested)="events.push('view ' + $event)"
      (pauseRequested)="events.push('pause ' + $event)"
      (resumeRequested)="events.push('resume ' + $event)"
      (deleteRequested)="events.push('delete ' + $event)"
    />
  `,
})
class Host {
  readonly job = signal(job());
  readonly loading = signal<string | null>(null);
  readonly events: string[] = [];
}

describe('qt-task-item', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
    __resetNowTickersForTests();
  });

  afterEach(() => {
    clearBody();
    __resetNowTickersForTests();
    vi.useRealTimers();
  });

  async function show(overrides: Partial<JobDetail> = {}) {
    const mounted = mount(Host);
    mounted.fixture.componentInstance.job.set(job(overrides));
    mounted.fixture.detectChanges();
    const row = mounted.element.querySelector<HTMLElement>('qt-task-item')!;
    return { fixture: mounted.fixture, row, host: mounted.fixture.componentInstance };
  }

  const labels = (row: HTMLElement) => [...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
  const button = (row: HTMLElement, label: string) => row.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const statusMark = (row: HTMLElement) => row.querySelector<HTMLElement>('.flex.items-start.gap-2 > span')!;

  it('is the row’s card itself', async () => {
    const { row } = await show();
    expect(row.className).toBe('block qt-card p-3 hover:qt-bg-muted/50 transition-colors');
  });

  it('shows the type, the lane, when it is due and the token estimate', async () => {
    const { row } = await show();
    expect(row.querySelector('.qt-text-primary')!.textContent?.trim()).toBe('Title Update');
    const lane = row.querySelector<HTMLElement>('.qt-text-brand')!;
    expect(lane.textContent?.trim()).toBe('Front of House');
    expect(lane.title).toBe('Titles, scenery and portraits: whatever the room is waiting to see. Attended to first.');
    expect(row.querySelector('.qt-text-xs.mt-0\\.5')!.textContent?.trim()).toBe('3m ago');
    expect(row.querySelector('.whitespace-nowrap')!.textContent?.trim()).toBe('~1.5K tokens');
    expect(row.textContent).not.toContain('Error:');
    expect(row.textContent).not.toContain('Attempt');
    expect(row.textContent).not.toContain('Character:');
  });

  it('draws no lane badge for a priority no lane uses', async () => {
    const { row } = await show({ priority: 10 });
    expect(row.querySelector('.qt-text-brand')).toBeNull();
  });

  it('names the character, the attempt and the last error when there are any', async () => {
    const { row } = await show({
      characterName: 'Ottoline Brasswick',
      attempts: 2,
      status: 'FAILED',
      lastError: 'The provider hung up',
    });
    const meta = [...row.querySelectorAll('.qt-text-xs.mt-0\\.5 > span')].map((s) => s.textContent?.trim());
    expect(meta).toEqual(['Character: Ottoline Brasswick', 'Attempt 2/3', '3m ago']);
    expect(row.querySelector('.qt-text-destructive.truncate')!.textContent?.trim()).toBe('Error: The provider hung up');
  });

  it('says what a held job waits for instead of when it is due', async () => {
    const { fixture, row, host } = await show({ status: 'HELD', awaitingTurn: true });
    expect(row.querySelector('.qt-text-xs.mt-0\\.5')!.textContent?.trim()).toBe('Waiting for the next turn');
    host.job.set(job({ status: 'HELD', awaitingKey: true }));
    fixture.detectChanges();
    expect(row.querySelector('.qt-text-xs.mt-0\\.5')!.textContent?.trim()).toBe('Waiting for an API key');
  });

  it.each([
    ['PROCESSING', 'qt-text-info', 'svg.animate-spin'],
    ['PENDING', 'qt-text-warning', '[data-icon="clock"]'],
    ['HELD', 'qt-text-warning', '[data-icon="clock"]'],
    ['FAILED', 'qt-text-destructive', '[data-icon="alert-triangle"]'],
    ['PAUSED', 'qt-text-warning', '[data-icon="pause"]'],
  ] as const)('marks %s in %s with its icon', async (status, colour, icon) => {
    const { row } = await show({ status });
    expect(statusMark(row).className).toBe(colour);
    expect(statusMark(row).querySelector(icon)).not.toBeNull();
  });

  it.each([
    ['PENDING', ['Pause', 'View Details', 'Delete']],
    ['FAILED', ['Pause', 'View Details', 'Delete']],
    ['PAUSED', ['Resume', 'View Details', 'Delete']],
    ['HELD', ['View Details', 'Delete']],
    ['PROCESSING', ['View Details']],
  ] as const)('offers a %s job %j', async (status, expected) => {
    const { row } = await show({ status });
    expect(labels(row)).toEqual(expected);
    for (const b of row.querySelectorAll('button')) expect(b.title).toBe(b.getAttribute('aria-label'));
  });

  it('reports each press with the job’s id', async () => {
    const { fixture, row, host } = await show();
    button(row, 'Pause').click();
    button(row, 'View Details').click();
    button(row, 'Delete').click();
    host.job.set(job({ status: 'PAUSED' }));
    fixture.detectChanges();
    button(row, 'Resume').click();
    expect(host.events).toEqual(['pause job-oilcan', 'view job-oilcan', 'delete job-oilcan', 'resume job-oilcan']);
  });

  it('disables its buttons and spins while an action on this job is in flight, and only then', async () => {
    const { fixture, row, host } = await show();
    expect(row.querySelector('svg.animate-spin')).toBeNull();

    host.loading.set('job-spanner');
    fixture.detectChanges();
    expect([...row.querySelectorAll('button')].every((b) => !b.disabled)).toBe(true);
    expect(row.querySelector('svg.animate-spin')).toBeNull();

    host.loading.set('job-oilcan');
    fixture.detectChanges();
    expect([...row.querySelectorAll('button')].every((b) => b.disabled)).toBe(true);
    expect(row.querySelector('svg.animate-spin')!.getAttribute('class')?.split(' ').sort()).toEqual(
      ['animate-spin', 'h-4', 'qt-text-secondary', 'w-4'],
    );
  });

  it('moves its relative time on with the minute clock', async () => {
    const { fixture, row } = await show();
    expect(row.querySelector('.qt-text-xs.mt-0\\.5')!.textContent?.trim()).toBe('3m ago');
    await vi.advanceTimersByTimeAsync(61_000);
    await settle(fixture);
    expect(row.querySelector('.qt-text-xs.mt-0\\.5')!.textContent?.trim()).toBe('4m ago');
  });
});
