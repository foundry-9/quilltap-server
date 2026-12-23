import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { Icon } from '../../../ui/icon';
import { ProgressBar, type ProgressSegment } from '../../../ui/progress-bar';
import type { OptimizerPassProgress } from './optimizer-run';

const SEGMENTS: readonly ProgressSegment[] = [
  { key: 'loading', label: 'Retrieving', estimatedDurationMs: 3000 },
  { key: 'analyzing', label: 'Analysing', estimatedDurationMs: 15000 },
  { key: 'generating', label: 'Composing', estimatedDurationMs: 20000 },
];

/** Whether the run has gone past `key`. */
function isDone(key: string, current: string | null): boolean {
  if (key === 'loading') return current !== null && current !== 'loading';
  if (key === 'analyzing') return current === 'generating';
  return current === null;
}

/**
 * How far a refinement run has come: the bar, the three steps and the passes
 * under way. The port of `ProgressBar`
 * (`components/characters/optimizer/components/ProgressBar.tsx`) and of the
 * step list in `CharacterOptimizerModal`.
 */
@Component({
  selector: 'qt-optimizer-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ProgressBar],
  host: { class: 'flex flex-col gap-4' },
  template: `
    <qt-progress-bar [segments]="segments" [currentKey]="step()" [startedAt]="startedAt()" />

    <div class="flex flex-col gap-1 qt-card p-3">
      @for (row of rows(); track row.key) {
        <div
          class="flex items-center gap-3 py-2 px-3 rounded-md transition-colors"
          [class]="row.active ? 'qt-bg-primary/10' : row.done ? 'opacity-60' : 'opacity-40'"
        >
          <div class="w-6 h-6 flex-shrink-0 flex items-center justify-center">
            @if (row.active) {
              <qt-icon name="refresh" class="w-4 h-4 qt-text-brand animate-spin" />
            } @else if (row.done) {
              <qt-icon name="check" class="w-4 h-4 qt-text-success" />
            } @else {
              <div class="w-2 h-2 rounded-full qt-bg-muted-foreground"></div>
            }
          </div>
          <span class="text-sm" [class]="row.active ? 'qt-text font-medium' : 'qt-text-secondary'">{{ row.label }}</span>
        </div>
      }
    </div>

    @if (step() === 'generating' && passes(); as now) {
      <p class="qt-caption text-center" aria-live="polite">
        {{ now.completed }} of {{ now.total }} passes finished
        @if (now.active.length > 0) {
          &mdash; now at work on: {{ labelsOf(now) }}
        }
      </p>
    }
  `,
})
export class OptimizerProgress {
  readonly step = input.required<string | null>();
  readonly startedAt = input.required<number | null>();
  readonly passes = input.required<OptimizerPassProgress | null>();
  readonly useMemories = input.required<boolean>();
  readonly instructionsGiven = input.required<boolean>();

  protected readonly segments = SEGMENTS;
  /** The steps, worded for what the run is working from. */
  protected readonly rows = computed(() => {
    const current = this.step();
    const remembering = this.useMemories();
    const labels = {
      loading: remembering ? 'Retrieving the Commonplace Book…' : 'Fetching the character’s dossier…',
      analyzing: !remembering
        ? 'Studying your instructions…'
        : this.instructionsGiven()
          ? 'Weighing the memoirs against your instructions…'
          : 'Analysing the memoirs for behavioural patterns…',
      generating: 'Composing suggested refinements…',
    };
    return Object.entries(labels).map(([key, label]) => ({ key, label, active: key === current, done: isDone(key, current) }));
  });

  protected labelsOf({ active }: OptimizerPassProgress): string {
    return active.map((pass) => pass.label).join(' · ');
  }
}
