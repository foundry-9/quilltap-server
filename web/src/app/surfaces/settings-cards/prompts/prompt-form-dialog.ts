import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';

import { jsonEqual } from '../../../data/draft';
import { FormActions } from '../../../ui/form-actions';
import { MarkdownField } from '../../../ui/markdown-field';
import { Modal, ModalFooter } from '../../../ui/modal';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';
import { EMPTY_PROMPT, type PromptForm } from './prompt-template';

/**
 * The prompt template editor. Made afresh each time it opens; what was typed is
 * guarded against a stray click (#516).
 */
@Component({
  selector: 'qt-prompt-form-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, FormActions, MarkdownField, Modal, ModalFooter],
  host: { class: 'block' },
  template: `
    <qt-modal
      maxWidth="4xl"
      [title]="editing() ? 'Edit Prompt' : 'Create Prompt'"
      [dirty]="dirty()"
      (closed)="closed.emit()"
    >
      <div class="space-y-4">
        <div>
          <label class="qt-label mb-1" [attr.for]="id + '-name'">
            Name <span class="qt-text-destructive">*</span>
          </label>
          <input
            type="text"
            maxlength="100"
            class="qt-input"
            placeholder="My Custom Prompt"
            [id]="id + '-name'"
            [qtValue]="form().name"
            (qtValueChange)="edit({ name: $event })"
          />
          <p class="qt-text-xs mt-1">{{ form().name.length }}/100 characters</p>
        </div>

        <div>
          <label class="qt-label mb-1" [attr.for]="id + '-description'">Description</label>
          <input
            type="text"
            maxlength="500"
            class="qt-input"
            placeholder="A brief description of what this prompt does"
            [id]="id + '-description'"
            [qtValue]="form().description"
            (qtValueChange)="edit({ description: $event })"
          />
          <p class="qt-text-xs mt-1">{{ form().description.length }}/500 characters</p>
        </div>

        <div>
          <div class="qt-label mb-1">Content <span class="qt-text-destructive">*</span></div>
          <p class="qt-text-xs mb-2">
            Markdown is supported. Toggle the source view from the toolbar if you want to see or edit the raw markdown.
          </p>
          <qt-markdown-field
            ariaLabel="Prompt content"
            minHeight="18rem"
            [value]="form().content"
            (changed)="edit({ content: $event })"
          />
        </div>
      </div>

      <ng-container qtModalFooter>
        <div class="w-full space-y-3">
          <!-- In the footer, which stays put: a long prompt scrolls the body away (#1049). -->
          @if (error(); as message) {
            <div role="alert" class="qt-alert-error">{{ message }}</div>
          }
          <qt-form-actions
            [loading]="saving()"
            [disabled]="!form().name.trim() || !form().content.trim()"
            [submitLabel]="editing() ? 'Save Changes' : 'Create Prompt'"
            (cancelled)="closed.emit()"
            (submitted)="submitted.emit(form())"
          />
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class PromptFormDialog {
  /** What the form opens with; a new prompt's blanks unless given. */
  readonly opening = input<PromptForm>(EMPTY_PROMPT);
  /** An existing prompt is being changed, not a new one made. */
  readonly editing = input(false);
  readonly saving = input(false);
  /** Why the last save was refused: said here, where it can be seen (#252). */
  readonly error = input<string | null>(null);
  readonly submitted = output<PromptForm>();
  readonly closed = output<void>();

  protected readonly id = fieldId();
  protected readonly form = linkedSignal(() => this.opening());
  protected readonly dirty = computed(() => !jsonEqual(this.form(), this.opening()));

  protected edit(change: Partial<PromptForm>): void {
    this.form.update((form) => ({ ...form, ...change }));
  }
}
