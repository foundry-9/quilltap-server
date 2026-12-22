import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { Icon } from '../../ui/icon';
import { Spinner } from '../../ui/spinner';
import type { QueueData } from './types';

/**
 * The Tasks Queue's controls: Refresh, Start Queue, Stop Queue, the
 * fallback-poll switch and the processor's state. The port of `TaskFilters`
 * (`components/tools/tasks-queue/TaskFilters.tsx`).
 *
 * @example
 * <qt-task-filters
 *   [data]="queue.data()"
 *   [loading]="queue.loading()"
 *   [controlLoading]="queue.controlLoading()"
 *   [autoRefresh]="queue.autoRefresh()"
 *   (refreshed)="queue.fetchQueueStatus()"
 *   (started)="queue.controlQueue('start')"
 *   (stopped)="queue.controlQueue('stop')"
 *   (autoRefreshChanged)="queue.autoRefresh.set($event)"
 * />
 */
@Component({
  selector: 'qt-task-filters',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Spinner],
  host: { class: 'contents' },
  template: `
    <div class="flex items-center gap-3 mb-4 flex-wrap">
      <button type="button" class="qt-button qt-button-secondary" [disabled]="loading()" (click)="refreshed.emit()">
        @if (loading()) {
          <qt-spinner svgClass="w-4 h-4" />
        } @else {
          <qt-icon name="refresh" class="w-4 h-4" />
        }
        Refresh
      </button>

      <!-- Queue Control Buttons -->
      <button
        type="button"
        class="qt-button qt-button-primary"
        [disabled]="controlLoading() || running() || !activeTotal()"
        (click)="started.emit()"
      >
        @if (controlLoading()) {
          <qt-spinner svgClass="w-4 h-4" />
        } @else {
          <qt-icon name="play" class="w-4 h-4" />
        }
        Start Queue
      </button>

      <button
        type="button"
        class="qt-button qt-button-secondary"
        [disabled]="controlLoading() || !running() || !activeTotal()"
        (click)="stopped.emit()"
      >
        @if (controlLoading()) {
          <qt-spinner svgClass="w-4 h-4" />
        } @else {
          <qt-icon name="stop" class="w-4 h-4" />
        }
        Stop Queue
      </button>

      <!-- The queue keeps itself current over the realtime socket; this switch
           governs the fallback poll, which only runs when that socket is down. -->
      <label
        class="flex items-center gap-2 qt-text-small cursor-pointer"
        title="Should the ledger be re-read every five seconds whenever the live wire is down?"
      >
        <input
          type="checkbox"
          class="rounded qt-border-default qt-text-brand qt-focus-ring"
          [checked]="autoRefresh()"
          (change)="toggle($event)"
        />
        Fallback polling (5s)
      </label>

      <!-- Processor Status Indicator -->
      @if (data()) {
        <span
          class="qt-text-small flex items-center gap-1.5 ml-auto"
          [class]="running() ? 'qt-text-success' : 'qt-text-secondary'"
        >
          <span
            class="w-2 h-2 rounded-full"
            [class]="running() ? 'qt-bg-success animate-pulse' : 'qt-bg-muted-foreground'"
          ></span>
          {{ running() ? 'Queue Running' : 'Queue Stopped' }}
        </span>
      }
    </div>
  `,
})
export class TaskFilters {
  /** The queue as last read; null until the first answer. */
  readonly data = input.required<QueueData | null>();
  /** The first read is in flight. */
  readonly loading = input.required<boolean>();
  /** A start or stop of the processor is in flight. */
  readonly controlLoading = input.required<boolean>();
  /** Whether the fallback poll is switched on. */
  readonly autoRefresh = input.required<boolean>();

  /** Refresh was pressed. */
  readonly refreshed = output<void>();
  /** Start Queue was pressed. */
  readonly started = output<void>();
  /** Stop Queue was pressed. */
  readonly stopped = output<void>();
  /** The fallback-poll switch was turned. */
  readonly autoRefreshChanged = output<boolean>();

  protected readonly running = computed(() => Boolean(this.data()?.processorStatus?.running));
  protected readonly activeTotal = computed(() => this.data()?.stats?.activeTotal ?? 0);

  protected toggle(event: Event): void {
    this.autoRefreshChanged.emit((event.target as HTMLInputElement).checked);
  }
}
