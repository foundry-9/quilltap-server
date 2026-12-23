import { ChangeDetectionStrategy, Component, input, linkedSignal, output, untracked } from '@angular/core';

import { type TextReplacementRule } from '@/lib/schemas/text-replacement.types';

import { CONTROLLED } from '../shared/controlled';

/**
 * One text-replacement rule in the card's list, each field saved when it is left
 * or on Enter. The port of `RuleRow`
 * (`components/settings/chat-settings/TextReplacementSettings.tsx`). The host is
 * the list item.
 */
@Component({
  selector: 'li[qtTextReplacementRuleRow]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: {
    class:
      'grid grid-cols-1 sm:grid-cols-[1fr,1fr,auto,auto,auto] gap-2 items-center p-3 border-t qt-border-default first:border-t-0',
  },
  template: `
    <input
      type="text"
      class="qt-input"
      aria-label="Replace this text"
      maxlength="100"
      [disabled]="disabled()"
      [qtValue]="from()"
      (qtValueChange)="from.set($event)"
      (blur)="commitFrom()"
      (keydown.enter)="$event.preventDefault(); commitFrom()"
    />
    <input
      type="text"
      class="qt-input"
      aria-label="With this text"
      maxlength="1000"
      [disabled]="disabled()"
      [qtValue]="to()"
      (qtValueChange)="to.set($event)"
      (blur)="commitTo()"
      (keydown.enter)="$event.preventDefault(); commitTo()"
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

  // The row belongs to one rule for as long as it is drawn, and keeps what was typed when a save is refused.
  protected readonly from = linkedSignal({ source: () => this.rule().id, computation: () => untracked(this.rule).fromText });
  protected readonly to = linkedSignal({ source: () => this.rule().id, computation: () => untracked(this.rule).toText });

  protected commitFrom(): void {
    const fromText = this.from().trim();
    if (fromText && fromText !== this.rule().fromText) this.patched.emit({ fromText });
    else this.from.set(fromText);
  }

  protected commitTo(): void {
    const toText = this.to();
    if (toText && toText !== this.rule().toText) this.patched.emit({ toText });
  }
}
