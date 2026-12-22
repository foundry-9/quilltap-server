import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { injectQuery, QueryClient } from '@tanstack/angular-query';

import { ACTIVITY_CHIPS, ACTIVITY_KINDS, type ActivityKind } from '@/lib/background-jobs/activity-kinds';
import {
  ACTIVE_POLL_INTERVAL,
  IDLE_POLL_INTERVAL,
  PULSE_DURATION,
  QUEUE_CHANGE_EVENT,
  chipSummary,
  coerceCounts,
  hasActivity,
  notifyQueueChange,
  type ActivityResponse,
  type Counts,
} from '@/lib/background-jobs/queue-status';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { tasksQueueHref } from '@/lib/settings/hrefs';
import { openHrefInWorkspace } from '@/lib/ui/workspace-navigation';

import { RealtimeService } from '../data/realtime.service';
import { Icon } from '../ui/icon';
import { Tooltip, TooltipContent } from '../ui/tooltip';
import { WorkspaceService } from './workspace.service';

// The chips' pure logic is `lib/background-jobs/queue-status`, shared with React.
export { chipSummary, notifyQueueChange };

/** One chip as the template draws it. */
interface ChipView {
  kind: ActivityKind;
  label: string;
  title: string;
  badgeClass: string;
  count: number;
  failures: number;
  pulsing: boolean;
  summary: string;
}

/**
 * The compact chip group in the page toolbar ("Mem", "Emb", "Sum", "Dgr",
 * "Img"), reporting how much work of each kind is in flight right now, and
 * whether any of its jobs failed and waits to be retried: the port of
 * `QueueStatusBadges` (`components/layout/queue-status-badges.tsx`).
 *
 * Each chip is a button. Its visible text is the short label and the count;
 * its tooltip (which also opens on keyboard focus) uses the plain name from
 * `ACTIVITY_CHIPS` ("Memory: 2 running, 1 failed"), and its accessible name is
 * the visible text followed by that sentence ("Mem 2, Memory: 2 running, 1
 * failed"), so the name contains what is shown (WCAG 2.5.3). A
 * chip with failures adds `qt-queue-badge-failed` and an alert icon. A click
 * opens the Tasks Queue filtered to the chip's kind as a workspace tab, so a
 * streaming Salon is never torn down.
 *
 * What a chip counts is defined once, server-side and client-side alike, in
 * `lib/background-jobs/activity-kinds`.
 *
 * How the counts arrive:
 * - **Push, normally.** The server publishes a `jobs` hint from every queue
 *   chokepoint and the realtime hub invalidates this query.
 * - **Polling, as the fallback.** While the socket is down the adaptive
 *   heartbeat comes back: a fast tick while something is in flight, a slow one
 *   while everything is idle. A dropped connection costs latency, not
 *   correctness.
 * - `notifyQueueChange()` remains as an instant same-tab kick after a
 *   known-enqueuing action, but nothing depends on it.
 *
 * Work that starts and finishes between two reads would otherwise be
 * invisible, so the API also returns a monotonic `startedByKind` counter; a
 * chip that has advanced since the previous read pulses even if its live count
 * is back to zero.
 *
 * @example
 * <qt-queue-status-badges />
 */
@Component({
  selector: 'qt-queue-status-badges',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip, TooltipContent],
  template: `
    <div class="qt-queue-badge-group" role="group" aria-label="Background activity">
      @for (chip of chips(); track chip.kind) {
        <qt-tooltip placement="bottom">
          <button
            type="button"
            [attr.data-kind]="chip.kind"
            [class]="chip.badgeClass"
            [class.qt-queue-badge-idle]="chip.count === 0"
            [class.qt-queue-badge-pulse]="chip.pulsing"
            [class.qt-queue-badge-failed]="chip.failures > 0"
            [attr.aria-label]="chip.label + ' ' + chip.count + ', ' + chip.summary"
            (click)="openTasksQueue(chip.kind)"
          >
            <span aria-hidden="true">{{ chip.label }}</span>&ngsp;
            <span aria-hidden="true">{{ chip.count }}</span>
            @if (chip.failures > 0) {
              <qt-icon name="alert-triangle" class="qt-queue-badge-failed-icon" />
            }
          </button>
          <ng-template qtTooltipContent>
            <p class="qt-tooltip-title">{{ chip.summary }}</p>
            <p>{{ chip.title }}</p>
            <p class="qt-tooltip-hint">Opens the Tasks Queue, showing only this kind of work.</p>
          </ng-template>
        </qt-tooltip>
      }
    </div>
  `,
})
export class QueueStatusBadges {
  private readonly queryClient = inject(QueryClient);
  private readonly realtime = inject(RealtimeService);
  private readonly workspace = inject(WorkspaceService);

  /**
   * The activity snapshot: pushed while the socket is up, polled on the
   * adaptive cadence while it is down.
   */
  private readonly snapshot = injectQuery(() => ({
    queryKey: queryKeys.system.jobs,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<ActivityResponse>('/api/v1/system/jobs', { signal, cache: 'no-store' }),
    // Counts are a live readout; a cached one is worse than none.
    staleTime: 0,
    // The adaptive heartbeat, gated. Reading the cadence off the query's own
    // last response is what lets it stay adaptive without a second timer
    // racing the first.
    refetchInterval: this.realtime.connected()
      ? (false as const)
      : (query: { state: { data: ActivityResponse | undefined } }) =>
          hasActivity(coerceCounts(query.state.data?.activeByKind)) ? ACTIVE_POLL_INTERVAL : IDLE_POLL_INTERVAL,
    // Keep the last good snapshot on a transient error rather than blanking
    // every chip.
    retry: false,
  }));

  /** The kinds that did work between two reads, each for {@link PULSE_DURATION}. */
  private readonly pulsing = signal<ReadonlySet<ActivityKind>>(new Set());
  private previousStarted: Counts | null = null;
  private readonly pulseTimers = new Map<ActivityKind, ReturnType<typeof setTimeout>>();

  protected readonly chips = computed<ChipView[]>(() => {
    const data = this.snapshot.data();
    const counts = coerceCounts(data?.activeByKind);
    const failed = coerceCounts(data?.failedByKind);
    const pulsing = this.pulsing();
    return ACTIVITY_CHIPS.map((chip) => ({
      kind: chip.kind,
      label: chip.label,
      title: chip.title,
      badgeClass: chip.badgeClass,
      count: counts[chip.kind],
      failures: failed[chip.kind],
      pulsing: pulsing.has(chip.kind),
      summary: chipSummary(chip.name, counts[chip.kind], failed[chip.kind]),
    }));
  });

  constructor() {
    // A kind whose monotonic completed-span counter advanced did work since
    // the last read: pulse it even though the work has already finished. The
    // counter resets when the server restarts, so a decrease is a fresh
    // baseline rather than a blip.
    effect(() => {
      const data = this.snapshot.data();
      if (!data) return;
      untracked(() => this.notePulses(coerceCounts(data.startedByKind)));
    });

    // Same-tab zero-latency kick: an action that just enqueued something
    // invalidates instead of driving a bespoke re-poll.
    const onQueueChange = () => {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.system.jobs });
    };
    window.addEventListener(QUEUE_CHANGE_EVENT, onQueueChange);

    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener(QUEUE_CHANGE_EVENT, onQueueChange);
      // Clear any pulse timers still running when the toolbar goes.
      for (const timer of this.pulseTimers.values()) clearTimeout(timer);
      this.pulseTimers.clear();
    });
  }

  /** Open the Tasks Queue, showing only this kind of work. */
  protected openTasksQueue(kind: ActivityKind): void {
    openHrefInWorkspace(tasksQueueHref(kind), (k, p, o) => this.workspace.openTab(k, p, o));
  }

  private notePulses(started: Counts): void {
    const previous = this.previousStarted;
    this.previousStarted = started;
    if (!previous) return;

    const blipped = ACTIVITY_KINDS.filter((kind) => started[kind] > previous[kind]);
    if (blipped.length === 0) return;

    this.pulsing.update((current) => {
      const next = new Set(current);
      for (const kind of blipped) next.add(kind);
      return next;
    });

    for (const kind of blipped) {
      const existing = this.pulseTimers.get(kind);
      if (existing) clearTimeout(existing);
      this.pulseTimers.set(
        kind,
        setTimeout(() => {
          this.pulseTimers.delete(kind);
          this.pulsing.update((current) => {
            if (!current.has(kind)) return current;
            const next = new Set(current);
            next.delete(kind);
            return next;
          });
        }, PULSE_DURATION),
      );
    }
  }
}
