import { ChangeDetectionStrategy, Component, OnInit, computed, input, output, signal } from '@angular/core';

import { jsonEqual } from '@/lib/query/draft';
import { INITIAL_FORM_DATA, type PromptFormData } from '@/lib/ui/character/system-prompts';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { MarkdownField } from '../../../ui/markdown-field';
import { Modal, ModalFooter } from '../../../ui/modal';
import { PromptFieldLabel } from '../../../ui/prompt-field-label';
import { elementId } from '../element-id';

/**
 * Creates or edits one named system prompt. It keeps its own form, seeded from
 * `opening` once; the caller mounts it while open.
 */
@Component({
  selector: 'qt-system-prompt-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownField, Modal, ModalFooter, PromptFieldLabel],
  host: { class: 'contents' },
  template: `
    @let form = this.form();
    <!-- Wide enough for the editor's full toolbar. A stray click must not lose what was typed (#516). -->
    <qt-modal
      [title]="editing() ? 'Edit Prompt' : 'Create Prompt'"
      maxWidth="4xl"
      [showCloseButton]="true"
      [dirty]="dirty()"
      (closed)="closed.emit()"
    >
      <div class="space-y-4">
        <div>
          <label [attr.for]="id + '-name'" class="qt-label">Name *</label>
          <input
            #name
            [id]="id + '-name'"
            type="text"
            maxlength="100"
            class="qt-input"
            placeholder="e.g., Romantic, Companion, Professional"
            [value]="form.name"
            (input)="set({ name: name.value })"
          />
        </div>

        <div>
          <qt-prompt-field-label [hint]="hint" label="Content" [required]="true" [helper]="helper" />
          <qt-markdown-field ariaLabel="System prompt content" minHeight="12rem" [value]="form.content" (changed)="set({ content: $event })" />
        </div>

        <div class="flex items-center gap-2">
          <input
            #isDefault
            type="checkbox"
            [id]="id + '-default'"
            class="qt-checkbox"
            [checked]="form.isDefault"
            (change)="set({ isDefault: isDefault.checked })"
          />
          <label [attr.for]="id + '-default'" class="text-sm qt-text">Set as default prompt</label>
        </div>
      </div>

      <ng-container qtModalFooter>
        <div class="w-full space-y-3">
          <!-- In the footer, which stays put: a long prompt scrolls the body away. -->
          @if (error(); as message) {
            <div role="alert" class="qt-alert-error">{{ message }}</div>
          }
          <div class="flex justify-end gap-3">
            <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
            <button type="button" class="qt-button-primary" [disabled]="saving() || incomplete()" (click)="submit()">
              {{ saving() ? 'Saving...' : editing() ? 'Update' : 'Create' }}
            </button>
          </div>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class PromptModal implements OnInit {
  /** What the form opens with. */
  readonly opening = input<PromptFormData>(INITIAL_FORM_DATA);
  /** An existing prompt is being edited, not a new one made. */
  readonly editing = input(false);
  readonly saving = input(false);
  /** Why the last save was refused, told here because the dialog covers the page (#878). */
  readonly error = input<string | null>(null);
  readonly closed = output<void>();
  readonly submitted = output<PromptFormData>();

  protected readonly id = elementId('prompt');
  protected readonly hint = PROMPT_FIELD_HINTS.systemPrompt;
  protected readonly helper = `${PROMPT_FIELD_HINTS.systemPrompt.helper} Markdown is supported, and {{char}} / {{user}} substitute the character and user names.`;
  protected readonly form = signal<PromptFormData>(INITIAL_FORM_DATA);
  protected readonly dirty = computed(() => !jsonEqual(this.form(), this.opening()));
  protected readonly incomplete = computed(() => !this.form().name.trim() || !this.form().content.trim());

  ngOnInit(): void {
    this.form.set({ ...this.opening() });
  }

  protected set(patch: Partial<PromptFormData>): void {
    this.form.update((form) => ({ ...form, ...patch }));
  }

  protected submit(): void {
    this.submitted.emit(this.form());
  }
}
