import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';

import { placeholderFromHint } from '@/lib/ui/character/prose-fields';
import type { PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints';

import type { TemplateTokenNames } from '../../../editor/plugin-sets';
import { MarkdownField } from '../../../ui/markdown-field';
import { PromptFieldLabel } from '../../../ui/prompt-field-label';
import type { MarkdownFieldBinding } from '../field-bindings';

/**
 * A labelled prose field: the hint above, the editor below, the hint's example
 * as the empty editor's placeholder, and an outline when a save failed or
 * the text cannot be saved as it stands (with the reason below it). The
 * editor is the view: a filled field reads as prose, an empty one invites.
 *
 * Focus is watched on the whole frame: the binding's `focus` when it enters,
 * its `commit` when it leaves altogether.
 */
@Component({
  selector: 'qt-character-markdown-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownField, PromptFieldLabel],
  host: { class: 'block' },
  template: `
    <!-- Watches the focus of what is inside it; it is no control itself. -->
    <div #frame class="space-y-1" (focusin)="binding().focus?.()" (focusout)="onFocusOut($event)">
      <div><qt-prompt-field-label [hint]="hint()" /></div>
      <div [class]="failed() || error() ? 'rounded-lg border-2 qt-border-destructive' : ''" [attr.data-save-failed]="failed() ? 'true' : null">
        <qt-markdown-field
          [value]="given()"
          [ariaLabel]="hint().label"
          [minHeight]="minHeight()"
          [disabled]="disabled()"
          [placeholder]="placeholder() ?? hintPlaceholder()"
          [templateHighlight]="templateHighlight()"
          (changed)="onChanged($event)"
        />
      </div>
      @if (error(); as reason) {
        <p class="qt-text-small qt-text-destructive" role="alert">{{ reason }}</p>
      } @else if (failed()) {
        <p class="qt-text-small qt-text-destructive" role="alert">This field could not be saved. Your words are still here; the header will retry.</p>
      }
    </div>
  `,
})
export class CharacterMarkdownField {
  readonly binding = input.required<MarkdownFieldBinding>();
  readonly hint = input.required<PromptFieldHint>();
  readonly minHeight = input('6rem');
  readonly disabled = input(false);
  /** Takes the place of the one made from the hint. */
  readonly placeholder = input<string>();
  /** Tint `{{char}}` and `{{user}}`, and these names, which could become them. */
  readonly templateHighlight = input<TemplateTokenNames | null>(null);

  /**
   * What the editor is given: the binding's value, but for a value written
   * elsewhere while the binding holds the editor to its own text. A new
   * `epoch` gives it the value whatever holds it.
   */
  protected readonly given = linkedSignal<{ value: string; hold: boolean; epoch: number }, string>({
    source: () => {
      const { value, hold, epoch } = this.binding();
      return { value: value(), hold: hold?.() ?? false, epoch: epoch?.() ?? 0 };
    },
    computation: ({ value, hold, epoch }, previous) => (previous && hold && previous.source.epoch === epoch ? previous.value : value),
  });
  protected readonly failed = computed(() => this.binding().failed?.() ?? false);
  protected readonly error = computed(() => this.binding().error?.() ?? null);
  protected readonly hintPlaceholder = computed(() => placeholderFromHint(this.hint()));

  protected onChanged(markdown: string): void {
    // The editor's own text: going back to the value from here is a change again.
    this.given.set(markdown);
    this.binding().change(markdown);
  }

  protected onFocusOut(event: FocusEvent): void {
    if ((event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) return;
    this.binding().commit?.();
  }
}
