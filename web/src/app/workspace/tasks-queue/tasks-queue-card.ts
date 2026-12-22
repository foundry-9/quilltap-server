import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';

import { activityKindForJobType } from '@/lib/background-jobs/activity-kinds';
import { formatRelativeDate } from '@/lib/format-time';
import { formatTokenCount } from '@/lib/utils/format-tokens';

import { CommittedRangeInput, committedRange } from '../../ui/committed-range';
import { Icon } from '../../ui/icon';
import { now } from '../../ui/now';
import { Spinner } from '../../ui/spinner';
import { TaskDetails } from './task-details';
import { TaskFilters } from './task-filters';
import { TaskItem } from './task-item';
import { TaskKindFilter, kindFilterFrom, type KindFilter } from './task-kind-filter';
import { injectTasksQueue } from './tasks-queue';

const DEFAULT_CONCURRENCY = 4;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 32;

/**
 * The Tasks Queue settings card: the background-job queue, its concurrency
 * cap, its controls, its counts, and the jobs themselves, each of which can
 * be paused, resumed, inspected and deleted. The port of `TasksQueueCard`
 * (`components/tools/tasks-queue/index.tsx`).
 *
 * @example
 * <qt-tasks-queue-card [focusKind]="kind()" />
 */
@Component({
  selector: 'qt-tasks-queue-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommittedRangeInput, Icon, Spinner, TaskDetails, TaskFilters, TaskItem, TaskKindFilter],
  host: { class: 'contents' },
  template: `
    <div class="qt-card p-6">
      <!-- Header -->
      <div class="flex items-start gap-4 mb-6">
        <div class="flex-1">
          <h2 class="qt-heading-2 qt-text mb-1">Tasks Queue</h2>
          <p class="qt-text-small">Background job queue for memory extraction and other LLM tasks</p>
        </div>
        <div class="flex-shrink-0 qt-text-brand">
          <qt-icon name="layers" class="w-8 h-8" />
        </div>
      </div>

      <!-- Simultaneous Labours: the global background-job concurrency cap -->
      <div class="qt-card p-4 mb-6">
        <label for="maxConcurrentJobs" class="qt-body qt-text font-medium">
          Simultaneous Labours — {{ concurrencyRange.value() }}
        </label>
        <input
          id="maxConcurrentJobs"
          type="range"
          [attr.min]="minConcurrency"
          [attr.max]="maxConcurrency"
          step="1"
          [qtCommittedRange]="concurrencyRange"
          class="qt-range w-full mt-2"
        />
        <p class="qt-text-small qt-text-muted mt-1">
          How many background errands the engine may undertake at once. Four suits most households; a stouter machine
          may shoulder up to two-and-thirty. Mind that an errand once begun is never turned out for a grander one: the
          next free hand goes to the highest station waiting.
        </p>
      </div>

      <!-- Error Message -->
      @if (queue.error(); as error) {
        <div class="qt-bg-destructive/10 border qt-border-destructive qt-text-destructive px-4 py-3 rounded mb-4">
          {{ error }}
        </div>
      }

      <!-- Filters and Controls -->
      <qt-task-filters
        [data]="queue.data()"
        [loading]="queue.loading()"
        [controlLoading]="queue.controlLoading()"
        [autoRefresh]="queue.autoRefresh()"
        (refreshed)="queue.fetchQueueStatus()"
        (started)="queue.controlQueue('start')"
        (stopped)="queue.controlQueue('stop')"
        (autoRefreshChanged)="queue.autoRefresh.set($event)"
      />

      @if (queue.data(); as data) {
        <!-- Stats Summary -->
        <div class="grid grid-cols-3 gap-4 mb-6">
          <div class="qt-card p-3 text-center">
            <div class="qt-heading-2 qt-text">{{ data.stats.activeTotal }}</div>
            <div class="qt-text-xs">Active Jobs</div>
          </div>
          <div class="qt-card p-3 text-center">
            <div class="qt-heading-2 qt-text">~{{ totalTokens() }}</div>
            <div class="qt-text-xs">Est. Tokens</div>
          </div>
          <div class="qt-card p-3 text-center">
            <div class="qt-heading-2 qt-text-success">{{ data.stats.completed }}</div>
            <div class="qt-text-xs">Completed</div>
          </div>
        </div>

        <!-- Detailed Stats Row -->
        <div class="flex flex-wrap gap-4 qt-text-small mb-4">
          <span>
            <span class="qt-text-info font-medium">{{ data.stats.processing }}</span>
            processing
          </span>
          <span>
            <span class="qt-text-warning font-medium">{{ data.stats.pending }}</span>
            pending
          </span>
          <span>
            <span class="qt-text-destructive font-medium">{{ data.stats.failed }}</span>
            failed
          </span>
          @if (data.stats.paused > 0) {
            <span>
              <span class="qt-text-warning font-medium">{{ data.stats.paused }}</span>
              paused
            </span>
          }
          @if (data.stats.dead > 0) {
            <span>
              <span class="qt-text-secondary font-medium">{{ data.stats.dead }}</span>
              dead
            </span>
          }
        </div>
      }

      <!-- Jobs List -->
      <div>
        <div class="flex items-center justify-between gap-3 flex-wrap mb-3">
          <h3 class="qt-heading-4 qt-text">Queue Items</h3>
          <qt-task-kind-filter [value]="kindFilter()" (changed)="kindFilter.set($event)" />
        </div>

        @if (queue.loading() && !queue.data()) {
          <div class="text-center py-6 qt-text-secondary">
            <qt-spinner svgClass="h-6 w-6 mx-auto mb-2" />
            Loading queue...
          </div>
        } @else if (jobCount() === 0) {
          <div class="qt-card p-6 text-center">
            <svg class="w-12 h-12 mx-auto mb-3 qt-text-secondary/50" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="1.5"
                d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"
              />
            </svg>
            <p class="qt-text-secondary">Queue is empty. All tasks completed!</p>
          </div>
        } @else if (shownJobs().length === 0) {
          <div class="qt-card p-6 text-center">
            <p class="qt-text-secondary">
              Nothing of that kind waits in the queue. Choose All to see the other {{ jobCount() }}
              {{ jobCount() === 1 ? 'task' : 'tasks' }}.
            </p>
          </div>
        } @else {
          <div class="space-y-2 max-h-[300px] overflow-y-auto">
            @for (job of shownJobs(); track job.id) {
              <qt-task-item
                [job]="job"
                [jobActionLoading]="queue.jobActionLoading()"
                (viewRequested)="queue.viewJob($event)"
                (pauseRequested)="queue.pauseJob($event)"
                (resumeRequested)="queue.resumeJob($event)"
                (deleteRequested)="queue.deleteJob($event)"
              />
            }
          </div>
        }
      </div>

      <!-- Job Detail Dialog -->
      @if (queue.showJobDialog()) {
        @if (queue.selectedJob(); as selectedJob) {
          <qt-task-details
            [job]="selectedJob"
            [open]="queue.showJobDialog()"
            [jobActionLoading]="queue.jobActionLoading()"
            [formatDate]="formatDate"
            (closed)="queue.showJobDialog.set(false)"
            (deleteRequested)="queue.deleteJob(selectedJob.id)"
          />
        }
      }
    </div>
  `,
})
export class TasksQueueCard {
  /**
   * An activity kind the list opens filtered to (a settings deep link's
   * `&kind=`, from a toolbar chip or a "queued" toast). Anything that is not a
   * kind opens the list unfiltered.
   */
  readonly focusKind = input<string | null>(null);

  // The filter follows the link that opened the card: a new `focusKind`
  // resets it; the select changes it after.
  protected readonly kindFilter = linkedSignal<KindFilter>(() => kindFilterFrom(this.focusKind()));

  protected readonly queue = injectTasksQueue();

  protected readonly minConcurrency = MIN_CONCURRENCY;
  protected readonly maxConcurrency = MAX_CONCURRENCY;

  // The concurrency slider shows its value live and saves on release:
  // pointer, touch, pen or keyboard (#259).
  protected readonly concurrencyRange = committedRange({
    persisted: () => this.queue.data()?.maxConcurrentJobs ?? DEFAULT_CONCURRENCY,
    normalize: (v) => Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.round(v))),
    commit: (value) => this.queue.saveConcurrency(value),
  });

  // One shared minute tick drives every relative timestamp in the card,
  // including the ones the details dialog draws through this same function.
  private readonly nowMs = now(60_000);
  protected readonly formatDate = (dateString: string | null | undefined): string =>
    formatRelativeDate(dateString, this.nowMs());

  protected readonly totalTokens = computed(() => formatTokenCount(this.queue.data()?.totalEstimatedTokens ?? 0));
  protected readonly jobCount = computed(() => this.queue.data()?.jobs.length ?? 0);

  // A job type no chip counts (`JOB_TYPE_ACTIVITY` null) shows only under All.
  protected readonly shownJobs = computed(() => {
    const data = this.queue.data();
    if (!data) return [];
    const kind = this.kindFilter();
    return kind === 'all' ? data.jobs : data.jobs.filter((job) => activityKindForJobType(job.type) === kind);
  });
}
