import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { laneDisplayForPriority } from '@/lib/background-jobs/job-lanes';
import { formatRelativeDate } from '@/lib/format-time';
import { formatTokenCount } from '@/lib/utils/format-tokens';

import { Icon } from '../../ui/icon';
import { now } from '../../ui/now';
import { Spinner } from '../../ui/spinner';
import { jobStatusColor } from './job-status';
import type { JobDetail } from './types';

/**
 * One row of the Tasks Queue: the job's type, lane, character, attempts, when
 * it is due (or what it waits for), its last error, its token estimate, and
 * the Pause / Resume, View Details and Delete buttons. The port of `TaskItem`
 * (`components/tools/tasks-queue/TaskItem.tsx`).
 *
 * The element is the row's card itself, so a list's spacing reaches it.
 *
 * @example
 * <qt-task-item
 *   [job]="job"
 *   [jobActionLoading]="queue.jobActionLoading()"
 *   (viewRequested)="queue.viewJob($event)"
 *   (pauseRequested)="queue.pauseJob($event)"
 *   (resumeRequested)="queue.resumeJob($event)"
 *   (deleteRequested)="queue.deleteJob($event)"
 * />
 */
@Component({
  selector: 'qt-task-item',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Spinner],
  host: { class: 'block qt-card p-3 hover:qt-bg-muted/50 transition-colors' },
  template: `
    <div class="flex items-start justify-between gap-3">
      <div class="flex items-start gap-2 min-w-0 flex-1">
        <span [class]="statusColor()">
          @switch (job().status) {
            @case ('PROCESSING') {
              <qt-spinner svgClass="w-4 h-4" />
            }
            @case ('PENDING') {
              <qt-icon name="clock" class="w-4 h-4" />
            }
            @case ('HELD') {
              <qt-icon name="clock" class="w-4 h-4" />
            }
            @case ('FAILED') {
              <qt-icon name="alert-triangle" class="w-4 h-4" />
            }
            @case ('PAUSED') {
              <qt-icon name="pause" class="w-4 h-4" />
            }
          }
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="qt-text-primary">{{ job().typeName }}</span>
            @if (lane(); as badge) {
              <span class="text-xs px-1.5 py-0.5 qt-bg-primary/10 qt-text-brand rounded" [attr.title]="badge.title">{{
                badge.label
              }}</span>
            }
          </div>
          <div class="qt-text-xs mt-0.5">
            @if (job().characterName) {
              <span class="mr-2">Character: {{ job().characterName }}</span>
            }
            @if (job().attempts > 0) {
              <span class="mr-2">Attempt {{ job().attempts }}/{{ job().maxAttempts }}</span>
            }
            <span>{{
              job().awaitingTurn
                ? 'Waiting for the next turn'
                : job().awaitingKey
                  ? 'Waiting for an API key'
                  : scheduled()
            }}</span>
          </div>
          @if (job().lastError) {
            <div class="text-xs qt-text-destructive mt-1 truncate">Error: {{ job().lastError }}</div>
          }
        </div>
      </div>
      <div class="flex items-center gap-2">
        <div class="text-right qt-text-xs whitespace-nowrap">~{{ tokens() }} tokens</div>
        <!-- Job Action Buttons -->
        <div class="flex items-center gap-1">
          <!-- Pause/Resume Button -->
          @if (job().status === 'PAUSED') {
            <button
              type="button"
              class="p-1 rounded hover:qt-bg-success/10 qt-text-success"
              title="Resume"
              aria-label="Resume"
              [disabled]="busy()"
              (click)="resumeRequested.emit(job().id)"
            >
              <qt-icon name="play" class="w-4 h-4" />
            </button>
          } @else if (job().status === 'PENDING' || job().status === 'FAILED') {
            <button
              type="button"
              class="p-1 rounded hover:qt-bg-warning/10 qt-text-warning"
              title="Pause"
              aria-label="Pause"
              [disabled]="busy()"
              (click)="pauseRequested.emit(job().id)"
            >
              <qt-icon name="pause" class="w-4 h-4" />
            </button>
          }
          <!-- View Button -->
          <button
            type="button"
            class="p-1 rounded hover:qt-bg-info/10 qt-text-info"
            title="View Details"
            aria-label="View Details"
            [disabled]="busy()"
            (click)="viewRequested.emit(job().id)"
          >
            <qt-icon name="eye" class="w-4 h-4" />
          </button>
          <!-- Delete Button -->
          @if (job().status !== 'PROCESSING') {
            <button
              type="button"
              class="p-1 rounded hover:qt-bg-destructive/10 qt-text-destructive"
              title="Delete"
              aria-label="Delete"
              [disabled]="busy()"
              (click)="deleteRequested.emit(job().id)"
            >
              <qt-icon name="trash" class="w-4 h-4" />
            </button>
          }
          <!-- Loading indicator -->
          @if (busy()) {
            <qt-spinner svgClass="w-4 h-4 qt-text-secondary" />
          }
        </div>
      </div>
    </div>
  `,
})
export class TaskItem {
  /** The job, as the queue listing reports it. */
  readonly job = input.required<JobDetail>();
  /** The id of the job an action is in flight for. */
  readonly jobActionLoading = input.required<string | null>();

  /** View Details was pressed; carries the job's id. */
  readonly viewRequested = output<string>();
  /** Pause was pressed; carries the job's id. */
  readonly pauseRequested = output<string>();
  /** Resume was pressed; carries the job's id. */
  readonly resumeRequested = output<string>();
  /** Delete was pressed; carries the job's id. */
  readonly deleteRequested = output<string>();

  // The shared minute clock, so a queued task's "3m ago" becomes "4m ago"
  // without waiting for something else to redraw the row.
  private readonly nowMs = now(60_000);

  protected readonly lane = computed(() => laneDisplayForPriority(this.job().priority));
  protected readonly statusColor = computed(() => jobStatusColor(this.job().status));
  protected readonly scheduled = computed(() => formatRelativeDate(this.job().scheduledAt, this.nowMs()));
  protected readonly tokens = computed(() => formatTokenCount(this.job().estimatedTokens));
  protected readonly busy = computed(() => this.jobActionLoading() === this.job().id);
}
