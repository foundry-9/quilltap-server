import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { changeLineText } from '@/lib/themes/assist/change-set';
import { contrastPairText } from '@/lib/themes/engine/client';
import type { ProposalView } from '@/lib/ui/theme-editor/calliope-client';

import { Icon } from '../../../ui/icon';
import { mintId } from '../dom';

const STATE_LABEL: Record<ProposalView['state'], string> = {
  offered: 'Proposed',
  kept: 'Kept',
  discarded: 'Discarded',
  stale: 'No longer applies',
};

const ratio = (value?: number): string => (value === undefined ? 'unchecked' : `${value}:1`);

/**
 * One of Calliope's proposals, as the author decides it: its title and reason,
 * each operation in words, what it brings in and mends, and three actions: Try
 * (the live preview wears its result; the draft is untouched), Keep (the editor
 * applies it through its own edit path, one undo step) and Discard. A stale
 * proposal says why and offers to ask her again; a decided one shows its
 * decision.
 */
@Component({
  selector: 'qt-proposal-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block' },
  template: `
    @let offer = proposal();
    <article [attr.aria-labelledby]="titleId" [attr.data-proposal-state]="offer.state" class="qt-card p-3 space-y-2" [class.qt-border-primary]="trying()">
      <header class="flex items-start justify-between gap-2">
        <h4 [id]="titleId" class="qt-text-label">{{ offer.title }}</h4>
        <span
          class="qt-badge flex-shrink-0"
          [class.qt-badge-primary]="trying()"
          [class.qt-badge-outline]="!trying() && offer.state === 'stale'"
          [class.qt-badge-success]="!trying() && offer.state === 'kept'"
          [class.qt-badge-secondary]="!trying() && (offer.state === 'offered' || offer.state === 'discarded')"
          >{{ trying() ? 'Trying' : STATE_LABEL[offer.state] }}</span
        >
      </header>

      @if (offer.state === 'offered' || offer.state === 'stale') {
        <p class="qt-text-xs qt-text-secondary">{{ offer.reason }}</p>
      }

      @if (offer.review; as review) {
        <ul class="qt-text-xs space-y-0.5 list-disc pl-4" aria-label="What it does">
          @for (line of review.lines; track $index) {
            <li class="break-words">{{ changeLineText(line) }}</li>
          }
        </ul>
        @if (review.contrastWorse.length > 0) {
          <div class="qt-alert-warning qt-text-xs" role="note">
            <p class="qt-text-label-xs">Contrast it breaks</p>
            <ul class="list-disc pl-4">
              @for (change of review.contrastWorse; track change.foreground + '|' + change.background + '|' + change.over + '|' + change.mode) {
                <li>{{ pairText(change) }} ({{ change.mode }}): {{ ratio(change.before.ratio) }} → {{ ratio(change.after.ratio) }}, needs {{ change.threshold }}:1</li>
              }
            </ul>
          </div>
        }
        @if (review.warnings.length > 0) {
          <div class="qt-alert-warning qt-text-xs" role="note">
            <p class="qt-text-label-xs">Warnings it brings in</p>
            <ul class="list-disc pl-4">
              @for (warning of review.warnings; track $index) {
                <li class="break-words">{{ warning.message }}</li>
              }
            </ul>
          </div>
        }
        @if (mends()) {
          <p class="qt-text-xs qt-text-success">Mends {{ mends() }}.</p>
        }
        @if (offer.draftChanged) {
          <p class="qt-text-xs qt-text-muted">The draft has changed since she proposed this; it still applies.</p>
        }
      }

      @if (offer.state === 'stale') {
        <div class="space-y-2">
          <p class="qt-text-xs qt-text-secondary">The draft has changed and this no longer applies: {{ offer.staleReason }}</p>
          <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="askedAgain.emit()">Ask her again</button>
        </div>
      }

      @if (offer.state === 'offered') {
        <div class="flex flex-wrap gap-2" role="group" [attr.aria-label]="'Decide on ' + offer.title">
          @if (trying()) {
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="busy()" (click)="tryingStopped.emit()">
              <qt-icon name="eye-off" class="w-4 h-4" />
              <span class="ml-1">Stop trying</span>
            </button>
          } @else {
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="busy()" (click)="tried.emit()">
              <qt-icon name="eye" class="w-4 h-4" />
              <span class="ml-1">Try</span>
            </button>
          }
          <button type="button" class="qt-button qt-button-primary qt-button-sm" [disabled]="busy()" (click)="kept.emit()">
            <qt-icon name="check" class="w-4 h-4" />
            <span class="ml-1">Keep</span>
          </button>
          <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="busy()" (click)="discarded.emit()">Discard</button>
        </div>
      }
    </article>
  `,
})
export class ProposalCard {
  readonly proposal = input.required<ProposalView>();
  /** This proposal is what the preview is wearing. */
  readonly trying = input.required<boolean>();
  /** An action on this card is under way. */
  readonly busy = input.required<boolean>();

  readonly tried = output<void>();
  readonly tryingStopped = output<void>();
  readonly kept = output<void>();
  readonly discarded = output<void>();
  readonly askedAgain = output<void>();

  protected readonly STATE_LABEL = STATE_LABEL;
  protected readonly titleId = mintId('proposal');
  protected readonly changeLineText = changeLineText;
  protected readonly pairText = contrastPairText;
  protected readonly ratio = ratio;

  /** What it mends, in words; empty when it mends nothing. */
  protected readonly mends = computed(() => {
    const review = this.proposal().review;
    if (!review) return '';
    const pairs = review.contrastFixed.length;
    const issues = review.removed.length;
    return [pairs > 0 ? `${pairs} contrast ${pairs === 1 ? 'pair' : 'pairs'}` : '', issues > 0 ? `${issues} ${issues === 1 ? 'issue' : 'issues'}` : '']
      .filter(Boolean)
      .join(' and ');
  });
}
