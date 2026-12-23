import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { OptimizerAnalysis } from '@/lib/ui/character/optimizer';

import { Icon } from '../../../ui/icon';

/** The badge for how often a tendency shows, read from the model's own words. */
export function frequencyBadge(frequency: string | null | undefined): string {
  const said = (frequency ?? '').toLowerCase();
  const says = (...words: string[]) => words.some((word) => said.includes(word));
  if (says('often', 'frequent', 'always', 'consistent')) return 'qt-badge-info';
  if (says('occasion', 'sometimes', 'moderate')) return 'qt-badge-warning';
  if (says('rare', 'seldom', 'infreq')) return 'qt-badge-outline';
  return 'qt-badge-secondary';
}

/**
 * What the optimizer made of the memories and the instructions, before its
 * proposals come. The port of `AnalysisSummary`
 * (`components/characters/optimizer/components/AnalysisSummary.tsx`).
 */
@Component({
  selector: 'qt-optimizer-analysis',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'flex flex-col gap-4' },
  template: `
    <div class="qt-card p-4">
      <div class="flex items-center gap-2 mb-2">
        <qt-icon name="shield" class="w-4 h-4 qt-text-brand flex-shrink-0" />
        <h3 class="qt-section-title text-sm">Analysis Complete</h3>
        <span class="ml-auto flex flex-wrap justify-end gap-1.5">
          @if (memoryCount() > 0) {
            <span class="qt-badge-info">{{ memoryCount() }} {{ memoryCount() === 1 ? 'memory' : 'memories' }} consulted</span>
          }
          @if (instructionsGiven()) {
            <span class="qt-badge-info">Your instructions</span>
          }
        </span>
      </div>
      <p class="qt-body text-sm leading-relaxed">{{ analysis().summary }}</p>
    </div>

    @if (patterns().length > 0) {
      <div class="flex flex-col gap-2">
        <h4 class="qt-label text-xs uppercase tracking-wider qt-text-secondary">
          {{ memoryCount() > 0 ? 'Observed Behavioural Tendencies' : 'Changes Called For' }}
        </h4>
        <div class="flex flex-col gap-2">
          @for (one of patterns(); track $index) {
            <div class="qt-card p-3 flex flex-col gap-1.5 overflow-hidden">
              <div class="flex items-start justify-between gap-3 flex-wrap">
                <span class="text-sm font-semibold qt-text leading-snug">{{ one.pattern }}</span>
                <span class="flex-shrink whitespace-normal text-left" [class]="one.badge">{{ one.frequency }}</span>
              </div>
              <p class="text-xs italic qt-text-secondary leading-relaxed">{{ one.evidence }}</p>
            </div>
          }
        </div>
      </div>
    }
  `,
})
export class OptimizerAnalysisSummary {
  readonly analysis = input.required<OptimizerAnalysis>();
  readonly memoryCount = input.required<number>();
  /** The operator gave instructions for this run. */
  readonly instructionsGiven = input(false);

  protected readonly patterns = computed(() =>
    this.analysis().behavioralPatterns.map((pattern) => ({ ...pattern, badge: frequencyBadge(pattern.frequency) })),
  );
}
