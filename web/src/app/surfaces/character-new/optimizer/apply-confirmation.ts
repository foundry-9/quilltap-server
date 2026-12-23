import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { AcceptedRefinement } from '@/lib/ui/character/optimizer-apply';
import { truncateText } from '@/lib/utils/truncate-text';

import { Icon } from '../../../ui/icon';
import { asText, suggestionBadge, suggestionLabel } from './suggestion-text';

/**
 * The accepted refinements, listed before they are written to the character.
 * The port of `ApplyConfirmation`
 * (`components/characters/optimizer/components/ApplyConfirmation.tsx`).
 */
@Component({
  selector: 'qt-optimizer-apply-confirmation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'flex flex-col gap-4' },
  template: `
    @if (rows().length === 0) {
      <div class="flex flex-col items-center gap-4 py-8 text-center">
        <qt-icon name="file" class="w-12 h-12 qt-text-secondary" />
        <div class="flex flex-col gap-1">
          <h3 class="qt-section-title text-base">No Changes Accepted</h3>
          <p class="qt-section-subtitle text-sm">
            It appears you have declined all proposed amendments. Return to the review to reconsider, or close the proceedings altogether.
          </p>
        </div>
        <button type="button" class="qt-button-secondary" (click)="back.emit()">Return to Review</button>
      </div>
    } @else {
      <div class="qt-card p-4 qt-bg-primary/5 qt-border-primary/20">
        <div class="flex items-center gap-2 mb-1">
          <qt-icon name="check-circle" class="w-4 h-4 qt-text-brand" />
          <h3 class="qt-section-title text-sm">{{ rows().length }} {{ rows().length === 1 ? 'Amendment' : 'Amendments' }} Awaiting Commission</h3>
        </div>
        <p class="qt-body-sm qt-text-secondary">
          The following refinements shall be inscribed permanently into the character record. This act, once performed, admits of no mechanical undoing — though you may of course return and amend matters by hand thereafter.
        </p>
      </div>

      <div class="flex flex-col gap-2">
        @for (row of rows(); track row.id) {
          <div class="qt-card p-3 flex flex-col gap-2">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs" [class]="row.badge">{{ row.label }}</span>
              @if (row.revised) {
                <span class="qt-caption">Revised</span>
              } @else {
                <span class="qt-badge-success text-xs">Newly Added</span>
              }
            </div>
            <p class="qt-body-sm qt-text-secondary leading-relaxed">{{ row.words }}</p>
          </div>
        }
      </div>

      <div class="flex gap-3 justify-between pt-2">
        <button type="button" class="qt-button-secondary disabled:opacity-50" [disabled]="applying()" (click)="back.emit()">
          <qt-icon name="arrow-left" class="w-4 h-4" />
          Back to Review
        </button>
        <button type="button" class="qt-button-primary disabled:opacity-50" [disabled]="applying()" (click)="confirmed.emit()">
          @if (applying()) {
            <qt-icon name="refresh" class="w-4 h-4 animate-spin" />
            Applying Refinements…
          } @else {
            <qt-icon name="check" class="w-4 h-4" />
            Apply {{ rows().length }} {{ rows().length === 1 ? 'Change' : 'Changes' }}
          }
        </button>
      </div>
    }
  `,
})
export class OptimizerApplyConfirmation {
  readonly changes = input.required<readonly AcceptedRefinement[]>();
  readonly applying = input(false);
  readonly confirmed = output<void>();
  readonly back = output<void>();

  protected readonly rows = computed(() =>
    this.changes().map(({ suggestion, finalValue }) => ({
      id: suggestion.id,
      label: suggestionLabel(suggestion),
      badge: suggestionBadge(suggestion),
      revised: !!suggestion.currentValue,
      words: truncateText(asText(finalValue), 120, { trimEnd: true }),
    })),
  );
}
