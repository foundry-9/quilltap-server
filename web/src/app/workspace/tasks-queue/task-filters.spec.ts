import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../../testing/dom';
import { TaskFilters } from './task-filters';
import type { QueueData } from './types';

function queue(running: boolean, activeTotal: number): QueueData {
  return {
    stats: { pending: activeTotal, processing: 0, failed: 0, completed: 0, dead: 0, paused: 0, held: 0, activeTotal },
    jobs: [],
    totalEstimatedTokens: 0,
    processorStatus: { running, processing: false, embeddingInFlight: 0, embeddingConcurrency: 1 },
    maxConcurrentJobs: 4,
  };
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TaskFilters],
  template: `
    <qt-task-filters
      [data]="data()"
      [loading]="loading()"
      [controlLoading]="controlLoading()"
      [autoRefresh]="autoRefresh()"
      (refreshed)="events.push('refresh')"
      (started)="events.push('start')"
      (stopped)="events.push('stop')"
      (autoRefreshChanged)="events.push($event)"
    />
  `,
})
class Host {
  readonly data = signal<QueueData | null>(queue(false, 2));
  readonly loading = signal(false);
  readonly controlLoading = signal(false);
  readonly autoRefresh = signal(false);
  readonly events: (string | boolean)[] = [];
}

describe('qt-task-filters', () => {
  afterEach(() => clearBody());

  const button = (element: HTMLElement, label: string) =>
    [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;

  /** The classes of an element, or of a class string, in one order. */
  const classes = (of: Element | string) =>
    (typeof of === 'string' ? of : (of.getAttribute('class') ?? '')).split(/\s+/).filter(Boolean).sort();
  const state = (element: HTMLElement) => element.querySelector<HTMLElement>('span.ml-auto')!;

  it('draws Refresh, Start Queue, Stop Queue and the fallback switch', () => {
    const { element } = mount(Host);
    expect([...element.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([
      'Refresh',
      'Start Queue',
      'Stop Queue',
    ]);
    expect(button(element, 'Refresh').className).toBe('qt-button qt-button-secondary');
    expect(button(element, 'Start Queue').className).toBe('qt-button qt-button-primary');
    expect(button(element, 'Stop Queue').className).toBe('qt-button qt-button-secondary');
    const label = element.querySelector('label')!;
    expect(label.textContent?.trim()).toBe('Fallback polling (5s)');
    expect(label.title).toBe('Should the ledger be re-read every five seconds whenever the live wire is down?');
    expect(label.querySelector('input[type="checkbox"]')).not.toBeNull();
  });

  it('reports each press', () => {
    const { fixture, element } = mount(Host);
    button(element, 'Refresh').click();
    button(element, 'Start Queue').click();
    expect(fixture.componentInstance.events).toEqual(['refresh', 'start']);
  });

  it('offers Start only while stopped, and Stop only while running', async () => {
    const { fixture, element } = mount(Host);
    expect(button(element, 'Start Queue').disabled).toBe(false);
    expect(button(element, 'Stop Queue').disabled).toBe(true);
    expect(state(element).textContent?.trim()).toBe('Queue Stopped');
    expect(classes(state(element))).toEqual(classes('qt-text-small flex items-center gap-1.5 ml-auto qt-text-secondary'));
    expect(classes(state(element).querySelector('span')!)).toEqual(classes('w-2 h-2 rounded-full qt-bg-muted-foreground'));

    fixture.componentInstance.data.set(queue(true, 2));
    await settle(fixture);
    expect(button(element, 'Start Queue').disabled).toBe(true);
    expect(button(element, 'Stop Queue').disabled).toBe(false);
    expect(state(element).textContent?.trim()).toBe('Queue Running');
    expect(classes(state(element))).toEqual(classes('qt-text-small flex items-center gap-1.5 ml-auto qt-text-success'));
    expect(classes(state(element).querySelector('span')!)).toEqual(classes('w-2 h-2 rounded-full qt-bg-success animate-pulse'));

    button(element, 'Stop Queue').click();
    expect(fixture.componentInstance.events).toEqual(['stop']);
  });

  it('offers neither with nothing active, nor before the queue is read', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.data.set(queue(true, 0));
    await settle(fixture);
    expect(button(element, 'Start Queue').disabled).toBe(true);
    expect(button(element, 'Stop Queue').disabled).toBe(true);

    fixture.componentInstance.data.set(null);
    await settle(fixture);
    expect(button(element, 'Start Queue').disabled).toBe(true);
    expect(button(element, 'Stop Queue').disabled).toBe(true);
    expect(element.textContent).not.toContain('Queue Stopped');
    expect(element.textContent).not.toContain('Queue Running');
  });

  it('disables Refresh and spins while loading; Start and Stop while a control is in flight', async () => {
    const { fixture, element } = mount(Host);
    expect(element.querySelectorAll('svg.animate-spin')).toHaveLength(0);
    expect(button(element, 'Refresh').querySelector('[data-icon="refresh"]')).not.toBeNull();

    fixture.componentInstance.loading.set(true);
    await settle(fixture);
    expect(button(element, 'Refresh').disabled).toBe(true);
    expect(button(element, 'Refresh').querySelector('svg.animate-spin')).not.toBeNull();

    fixture.componentInstance.loading.set(false);
    fixture.componentInstance.controlLoading.set(true);
    await settle(fixture);
    expect(button(element, 'Refresh').disabled).toBe(false);
    expect(button(element, 'Start Queue').disabled).toBe(true);
    expect(button(element, 'Stop Queue').disabled).toBe(true);
    expect(element.querySelectorAll('svg.animate-spin')).toHaveLength(2);
  });

  it('shows the switch as given and reports a turn of it', async () => {
    const { fixture, element } = mount(Host);
    const box = element.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(false);
    box.click();
    expect(fixture.componentInstance.events).toEqual([true]);

    fixture.componentInstance.autoRefresh.set(true);
    await settle(fixture);
    expect(box.checked).toBe(true);
    box.click();
    expect(fixture.componentInstance.events).toEqual([true, false]);
  });
});
