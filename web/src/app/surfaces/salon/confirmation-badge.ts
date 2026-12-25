import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { Message } from '@/lib/ui/salon/types';

import { Tooltip, TooltipContent } from '../../ui/tooltip';

type Verdict = { state: 'vouched' | 'amended' | 'stood-by' | 'unvetted'; glyph: string; label: string; summary: string };

/** What a check of the reply found; null when none ran. */
function verdictOf(message: Message): Verdict | null {
  // A verdict of "could not check" comes back from the database as undefined,
  // so `confirmationChecked` tells it from a line that was never checked.
  if (message.confirmed === undefined && message.confirmationChecked !== true) return null;
  if (message.confirmed === true && message.confirmationRevised === true) {
    return {
      state: 'amended',
      glyph: '✎',
      label: 'Amended',
      summary: 'On reflection the author corrected this reply to match the record.',
    };
  }
  if (message.confirmed === true) {
    return {
      state: 'vouched',
      glyph: '✓',
      label: 'Vouched',
      summary: 'Checked against what the character recalled and looked up this turn — no contradictions found.',
    };
  }
  if (message.confirmed === false) {
    return {
      state: 'stood-by',
      glyph: '!',
      label: 'Stood by',
      summary: 'The author was asked about apparent contradictions and stood by this reply unchanged.',
    };
  }
  return {
    state: 'unvetted',
    glyph: '—',
    label: 'Unvetted',
    summary: 'This reply could not be checked — the verifier was unavailable or the check timed out.',
  };
}

/** The answer-confirmation verdict on a line, with its notes on hover, held open by a click. */
@Component({
  selector: 'qt-confirmation-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Tooltip, TooltipContent],
  host: { class: 'contents' },
  template: `
    @if (verdict(); as v) {
      <qt-tooltip [pinnable]="hasDetail()" [interactive]="hasDetail()">
        <button
          type="button"
          class="qt-confirmation-badge qt-text-xs"
          [attr.data-confirmation-state]="v.state"
          [attr.data-has-detail]="hasDetail() ? 'true' : null"
          [attr.aria-label]="spoken()"
        >
          <span aria-hidden="true" class="qt-confirmation-badge-glyph">{{ v.glyph }}</span>
          <span class="qt-confirmation-badge-label">{{ v.label }}</span>
        </button>
        <ng-template qtTooltipContent>
          <div class="qt-tooltip-body">
            <p class="qt-tooltip-title">{{ v.label }}</p>
            <p>{{ v.summary }}</p>
            @if (message().confirmationNotes; as notes) {
              <div class="qt-tooltip-section">
                <p class="qt-tooltip-section-label">What looked off</p>
                <p class="qt-tooltip-quote">{{ notes }}</p>
              </div>
            }
            @if (message().confirmationOriginalContent; as original) {
              <div class="qt-tooltip-section">
                <p class="qt-tooltip-section-label">Originally written</p>
                <p class="qt-tooltip-quote">{{ original }}</p>
              </div>
            }
            @if (hasDetail()) {
              <p class="qt-tooltip-hint">Click the badge to pin this note; Esc dismisses it.</p>
            }
          </div>
        </ng-template>
      </qt-tooltip>
    }
  `,
})
export class ConfirmationBadge {
  readonly message = input.required<Message>();
  protected readonly verdict = computed(() => verdictOf(this.message()));
  protected readonly hasDetail = computed(
    () => !!(this.message().confirmationNotes || this.message().confirmationOriginalContent),
  );
  protected readonly spoken = computed(() => {
    const { confirmationNotes: notes, confirmationOriginalContent: original } = this.message();
    const verdict = this.verdict();
    return [
      verdict && `Answer confirmation: ${verdict.label}. ${verdict.summary}`,
      notes && `What looked off: ${notes}`,
      original && `Originally written: ${original}`,
    ]
      .filter(Boolean)
      .join(' ');
  });
}
