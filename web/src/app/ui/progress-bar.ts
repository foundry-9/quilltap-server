import { ChangeDetectionStrategy, Component, DestroyRef, booleanAttribute, computed, effect, inject, input, signal } from '@angular/core';

/**
 * The app's one segmented task-progress bar. The port of `ProgressBar`
 * (`components/ui/ProgressBar.tsx`).
 *
 * A bar of named segments, one per phase of whatever long operation is running.
 * Completed segments are full, the active one animates toward ~90% over its
 * estimated duration (never to 100%, so a slow phase reads as "still working"
 * rather than "finished and stuck"), and the rest sit empty.
 *
 * Lifted out of the character optimizer, which was the only real progress bar
 * in the app, when The Almanack needed the same thing. Both drive it, so the
 * segments are an input rather than a module constant.
 *
 * Styling comes entirely from the `qt-progress` class family, with no raw
 * colour utilities, so a theme can restyle every bar in the app from two
 * variables.
 *
 * The host element is the bar's root, so a class the caller writes on it sits
 * beside the bar's own, as React's `className` did.
 *
 * @example
 * <qt-progress-bar [segments]="phases" [currentKey]="phase()" [startedAt]="startedAt()" />
 */

export interface ProgressSegment {
  /** Stable key; also what `currentKey` is matched against. */
  key: string;
  /** Short label rendered under the bar. */
  label: string;
  /**
   * Roughly how long this phase takes. Only drives the fill animation: a
   * segment that outlives its estimate holds at 90% rather than overflowing.
   */
  estimatedDurationMs: number;
}

/** How often the fills and the elapsed timer are recomputed. */
const TICK_MS = 500;

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

/** One segment as a tick draws it. */
interface SegmentView {
  key: string;
  label: string;
  fillClass: string;
  /** Null on the indeterminate segment, which slides rather than fills. */
  width: number | null;
  labelClass: string;
}

@Component({
  selector: 'qt-progress-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col gap-2' },
  template: `
    <div class="flex gap-1">
      @for (view of views(); track view.key) {
        <div class="qt-progress flex-1" [attr.title]="view.label">
          <div class="qt-progress-fill" [class]="view.fillClass" [style.width.%]="view.width"></div>
        </div>
      }
    </div>

    @if (!hideLabels()) {
      <div class="flex justify-between">
        <div class="flex gap-2">
          @for (view of views(); track view.key) {
            <span class="text-[10px]" [class]="view.labelClass">{{ view.label }}</span>
          }
        </div>
        @if (startedAt() !== null) {
          <span class="text-[10px] qt-text-secondary tabular-nums">{{ elapsedLabel() }}</span>
        }
      </div>
    }
  `,
})
export class ProgressBar {
  readonly segments = input.required<readonly ProgressSegment[]>();
  /** The phase currently running, or `null` when finished (or not yet started). */
  readonly currentKey = input.required<string | null>();
  /** When the operation began; drives the elapsed timer. `null` hides it. */
  readonly startedAt = input.required<number | null>();
  /**
   * True between "started" and the first phase event, when there is nothing
   * honest to show a width for. Renders the sliding indeterminate animation.
   */
  readonly indeterminate = input(false, { transform: booleanAttribute });
  /** Hide the per-segment labels, for bars in tight rows. */
  readonly hideLabels = input(false, { transform: booleanAttribute });

  /**
   * When each segment first became current, so its fill animates from when it
   * actually started rather than from when the bar mounted. Not a signal: the
   * tick is what reads it.
   */
  private readonly segmentStartTimes: Record<string, number> = {};

  /** Each segment's fill as of the last tick. Empty until the first one, so the bar starts empty. */
  private readonly fillPercents = signal<Record<string, number>>({});
  private readonly elapsed = signal(0);

  private readonly currentIndex = computed(() => {
    const key = this.currentKey();
    return key ? this.segments().findIndex((s) => s.key === key) : -1;
  });

  /**
   * "No current phase, but we did start" is the finished state, as opposed to
   * "no current phase because nothing has begun".
   */
  private readonly finished = computed(() => this.currentKey() === null && this.startedAt() !== null);

  protected readonly elapsedLabel = computed(() => formatElapsed(this.elapsed()));

  protected readonly views = computed<SegmentView[]>(() => {
    const currentIndex = this.currentIndex();
    const finished = this.finished();
    const indeterminate = this.indeterminate();
    const fills = this.fillPercents();

    return this.segments().map((segment, index) => {
      const isActive = index === currentIndex;
      const isDone = finished || index < currentIndex;
      const showIndeterminate = indeterminate && index === 0;

      let fillClass = 'qt-progress-fill-idle';
      if (isDone) fillClass = 'qt-progress-fill-success';
      else if (isActive || showIndeterminate) fillClass = '';
      if (showIndeterminate) fillClass = `${fillClass} qt-progress-indeterminate`.trim();

      let labelClass = 'qt-text-secondary';
      if (isActive) labelClass = 'qt-text-brand font-medium';
      else if (isDone) labelClass = 'qt-text-success';

      return {
        key: segment.key,
        label: segment.label,
        fillClass,
        width: showIndeterminate ? null : (fills[segment.key] ?? 0),
        labelClass,
      };
    });
  });

  constructor() {
    // Stamp each segment the first time it becomes current.
    effect(() => {
      const key = this.currentKey();
      if (key && !this.segmentStartTimes[key]) {
        this.segmentStartTimes[key] = Date.now();
      }
    });

    const handle = setInterval(() => this.tick(), TICK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(handle));
  }

  private tick(): void {
    const now = Date.now();
    const currentIndex = this.currentIndex();
    const finished = this.finished();
    const next: Record<string, number> = {};
    for (const [index, segment] of this.segments().entries()) {
      if (finished || index < currentIndex) {
        next[segment.key] = 100;
      } else if (index === currentIndex) {
        const startTime = this.segmentStartTimes[segment.key] ?? now;
        next[segment.key] = Math.min((now - startTime) / segment.estimatedDurationMs, 0.9) * 100;
      } else {
        next[segment.key] = 0;
      }
    }
    this.fillPercents.set(next);

    const startedAt = this.startedAt();
    if (startedAt) this.elapsed.set(Math.floor((now - startedAt) / 1000));
  }
}
