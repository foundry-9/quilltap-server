import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { laneDisplayForPriority } from '@/lib/background-jobs/job-lanes';
import type { BackgroundJob } from '@/lib/schemas/job.types';

import { Icon } from '../../ui/icon';
import { Modal, ModalFooter, ModalTitle } from '../../ui/modal';
import { Spinner } from '../../ui/spinner';
import { jobHoldReason, type JobHoldReason } from './job-hold';
import { jobStatusColor } from './job-status';

/** What a held job's status and schedule read as, by why it waits. */
const HOLD_LABELS: Record<JobHoldReason, string> = {
  'next-turn': 'Waiting for the next turn',
  'api-key': 'Waiting for an API key',
};

/**
 * The Tasks Queue's Job Details dialog: status, lane, attempts, schedule, the
 * last error and the job's parameters, with Close and Delete Job. The port of
 * `TaskDetails` (`components/tools/tasks-queue/TaskDetails.tsx`).
 *
 * Mount it with `@if`, as the card does: it is drawn only while a job is
 * selected.
 *
 * @example
 * <qt-task-details
 *   [job]="job"
 *   [open]="queue.showJobDialog()"
 *   [jobActionLoading]="queue.jobActionLoading()"
 *   [formatDate]="formatDate"
 *   (closed)="queue.showJobDialog.set(false)"
 *   (deleteRequested)="queue.deleteJob(job.id)"
 * />
 */
@Component({
  selector: 'qt-task-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalFooter, ModalTitle, Spinner],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [open]="open()"
      [headerless]="true"
      maxWidth="2xl"
      dialogClass="w-full mx-4 !max-h-[80cqh] overflow-hidden"
      bodyClass="flex flex-col min-h-0 flex-1"
      footerClass="flex items-center justify-between p-4 border-t qt-bg-muted/30"
      (closed)="closed.emit()"
    >
      <!-- Dialog Header -->
      <div class="flex items-center justify-between p-4 border-b">
        <div>
          <qt-modal-title titleClass="qt-heading-4 qt-text">Job Details</qt-modal-title>
          <p class="qt-text-small">{{ job().type }}</p>
        </div>
        <button type="button" aria-label="Close" class="p-1 rounded hover:qt-bg-muted" (click)="closed.emit()">
          <qt-icon name="close" class="w-5 h-5" />
        </button>
      </div>

      <!-- Dialog Content -->
      <div class="p-4 overflow-y-auto max-h-[calc(80cqh-140px)]">
        <!-- Status and metadata -->
        <div class="grid grid-cols-2 gap-4 mb-4">
          <div>
            <span class="qt-text-xs">Status</span>
            <div class="font-medium" [class]="statusColor()">{{ holdLabel() ?? job().status }}</div>
          </div>
          <div>
            <span class="qt-text-xs">Lane</span>
            <div class="font-medium" [attr.title]="lane()?.title">{{ lane()?.label ?? '—' }}</div>
          </div>
          <div>
            <span class="qt-text-xs">Attempts</span>
            <div class="font-medium">{{ job().attempts }} / {{ job().maxAttempts }}</div>
          </div>
          <div>
            <span class="qt-text-xs">Scheduled</span>
            <div class="qt-text-label">{{ holdLabel() ?? formatDate()(job().scheduledAt) }}</div>
          </div>
        </div>

        @if (job().lastError) {
          <div class="mb-4">
            <span class="qt-text-xs">Last Error</span>
            <div class="text-sm qt-text-destructive qt-bg-destructive/10 p-2 rounded mt-1">{{ job().lastError }}</div>
          </div>
        }

        <!-- Job parameters -->
        <div>
          <span class="qt-text-xs">Job Parameters</span>
          <pre class="mt-1 p-3 qt-bg-muted rounded text-xs overflow-x-auto whitespace-pre-wrap break-words">{{ payload() }}</pre>
        </div>
      </div>

      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" (click)="closed.emit()">Close</button>
        @if (job().status !== 'PROCESSING') {
          <button
            type="button"
            class="qt-button qt-button-secondary hover:qt-text-destructive"
            [disabled]="busy()"
            (click)="deleteRequested.emit()"
          >
            @if (busy()) {
              <qt-spinner svgClass="w-4 h-4" />
            } @else {
              <qt-icon name="trash" class="w-4 h-4" />
            }
            Delete Job
          </button>
        }
      </ng-container>
    </qt-modal>
  `,
})
export class TaskDetails {
  /** The job as `GET /api/v1/system/jobs/[id]` answers it: the stored row. */
  readonly job = input.required<BackgroundJob>();
  /** Whether the dialog is open. */
  readonly open = input.required<boolean>();
  /** The id of the job an action is in flight for. */
  readonly jobActionLoading = input.required<string | null>();
  /** How a date reads; the card passes its own, on its minute clock. */
  readonly formatDate = input.required<(dateString: string) => string>();

  /** Close, the cross, Escape or the backdrop. */
  readonly closed = output<void>();
  /** Delete Job was pressed. */
  readonly deleteRequested = output<void>();

  protected readonly lane = computed(() => laneDisplayForPriority(this.job().priority));
  protected readonly holdLabel = computed(() => {
    const reason = jobHoldReason(this.job());
    return reason ? HOLD_LABELS[reason] : null;
  });
  protected readonly statusColor = computed(() => jobStatusColor(this.job().status));
  protected readonly payload = computed(() => JSON.stringify(this.job().payload, null, 2));
  protected readonly busy = computed(() => this.jobActionLoading() === this.job().id);
}
