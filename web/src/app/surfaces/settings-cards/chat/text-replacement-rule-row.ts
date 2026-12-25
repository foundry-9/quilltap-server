import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { type TextReplacementRule } from '@/lib/schemas/text-replacement.types';

import { draftOf } from '../../../data/draft';
import { CONTROLLED } from '../shared/controlled';

/**
 * One text-replacement rule in the card's list, each field saved when it is left or
 * on Enter. Its fields are the cells of the list item's grid.
 */
@Component({
  selector: 'qt-replacement-rule-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: { class: 'contents' },
  template: `
    <input
      type="text"
      class="qt-input"
      aria-label="Replace this text"
      maxlength="100"
      [disabled]="disabled()"
      [qtValue]="from.value()"
      (qtValueChange)="from.set($event)"
      (qtCommit)="commitFrom()"
      enterCommits
    />
    <input
      type="text"
      class="qt-input"
      aria-label="With this text"
      maxlength="1000"
      [disabled]="disabled()"
      [qtValue]="to.value()"
      (qtValueChange)="to.set($event)"
      (qtCommit)="commitTo()"
      enterCommits
    />
    <label class="flex items-center gap-1 qt-text-small whitespace-nowrap">
      <input
        type="checkbox"
        class="qt-checkbox"
        [qtChecked]="rule().caseSensitive"
        [disabled]="disabled()"
        (qtCheckedChange)="patched.emit({ caseSensitive: $event })"
      />
      <span>Case</span>
    </label>
    <label class="flex items-center gap-1 qt-text-small whitespace-nowrap">
      <input
        type="checkbox"
        class="qt-checkbox"
        [qtChecked]="rule().enabled"
        [disabled]="disabled()"
        (qtCheckedChange)="patched.emit({ enabled: $event })"
      />
      <span>On</span>
    </label>
    <button
      type="button"
      class="qt-button-secondary"
      [attr.aria-label]="'Delete rule for &quot;' + rule().fromText + '&quot;'"
      [disabled]="disabled()"
      (click)="deleted.emit()"
    >
      Delete
    </button>
  `,
})
export class TextReplacementRuleRow {
  readonly rule = input.required<TextReplacementRule>();
  readonly disabled = input(false);
  readonly patched = output<Partial<TextReplacementRule>>();
  readonly deleted = output<void>();

  // The row belongs to one rule for as long as it is drawn. A field nobody has
  // typed in follows the stored rule, so leaving it cannot write back what
  // another window has replaced (#1064); one that was typed in keeps its text,
  // through a refused save too.
  protected readonly from = draftOf(() => this.rule().fromText);
  protected readonly to = draftOf(() => this.rule().toText);

  protected commitFrom(): void {
    const fromText = this.from.value().trim();
    this.from.set(fromText);
    if (fromText && fromText !== this.rule().fromText) this.patched.emit({ fromText });
  }

  protected commitTo(): void {
    const toText = this.to.value();
    if (toText && toText !== this.rule().toText) this.patched.emit({ toText });
  }
}
