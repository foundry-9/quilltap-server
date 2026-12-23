import { ChangeDetectionStrategy, Component, computed, input, viewChild } from '@angular/core';

import { placeholderFromHint } from '@/lib/ui/character/prose-fields';
import type { PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints';

import { PromptFieldLabel } from '../../../ui/prompt-field-label';
import type { MarkdownFieldBinding } from '../field-bindings';
import { ProseEditor } from './prose-editor';

/**
 * A labelled prose field: the hint above, the editor below, the hint's example
 * as the empty editor's placeholder, and an outline when a save failed. The
 * editor is the view: a filled field reads as prose, an empty one invites. The
 * port of `MarkdownField` (`components/characters/fields/MarkdownField.tsx`).
 *
 * Focus is watched on the whole frame: the binding's `focus` when it enters,
 * its `commit` when it leaves altogether.
 */
@Component({
  selector: 'qt-character-markdown-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PromptFieldLabel, ProseEditor],
  host: { class: 'block' },
  template: `
    <!-- Watches the focus of what is inside it; it is no control itself. -->
    <div #frame class="space-y-1" (focusin)="binding().focus?.()" (focusout)="onFocusOut($event)">
      <div><qt-prompt-field-label [hint]="hint()" /></div>
      <div [class]="failed() ? 'rounded-lg border-2 qt-border-destructive' : ''" [attr.data-save-failed]="failed() ? 'true' : null">
        <qt-prose-editor
          [value]="binding().value()"
          [hold]="binding().hold?.() ?? false"
          [epoch]="binding().epoch?.() ?? 0"
          [ariaLabel]="hint().label"
          [minHeight]="minHeight()"
          [disabled]="disabled()"
          [placeholder]="placeholder() ?? hintPlaceholder()"
          (changed)="binding().change($event)"
        />
      </div>
      @if (failed()) {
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

  private readonly editor = viewChild.required(ProseEditor);
  protected readonly failed = computed(() => this.binding().failed?.() ?? false);
  protected readonly hintPlaceholder = computed(() => placeholderFromHint(this.hint()));

  protected onFocusOut(event: FocusEvent): void {
    if ((event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) return;
    this.editor().flush();
    this.binding().commit?.();
  }
}
