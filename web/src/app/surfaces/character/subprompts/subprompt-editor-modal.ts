import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal, viewChild } from '@angular/core';

import { jsonEqual } from '@/lib/query/draft';
import { subpromptErrorMessage, type SubpromptRecord } from '@/lib/ui/character/subprompts';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { Modal, ModalFooter } from '../../../ui/modal';
import { PromptFieldLabel } from '../../../ui/prompt-field-label';
import { ToastService } from '../../../ui/toast.service';
import { ProseEditor } from '../fields/prose-editor';
import { injectSubpromptMutations } from './subprompts-data';

/** A subprompt that was saved, and how. */
export interface SubpromptSaved {
  subprompt: SubpromptRecord;
  mode: 'created' | 'updated';
}

/**
 * Creates or edits one subprompt: a title, a Markdown body and the reminder
 * that it is written to the character. The port of `SubpromptEditorModal`
 * (`components/subprompts/SubpromptEditorModal.tsx`). It keeps its own form,
 * so any list can open it with a character id alone. Mount it with `@if`:
 * each opening is a fresh form.
 *
 * @example
 * @if (adding()) {
 *   <qt-subprompt-editor-modal [characterId]="id()" (saved)="tick($event)" (closed)="adding.set(false)" />
 * }
 */
@Component({
  selector: 'qt-subprompt-editor-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, PromptFieldLabel, ProseEditor],
  host: { class: 'contents' },
  template: `
    <!-- A stray click must not throw away what was typed (#516). -->
    <qt-modal [title]="heading()" maxWidth="2xl" [showCloseButton]="true" [dirty]="dirty()" (closed)="closed.emit()">
      <div class="space-y-4">
        <div>
          <label for="subprompt-title" class="qt-label">Title <span class="qt-text-destructive">*</span></label>
          <input
            #titleField
            id="subprompt-title"
            type="text"
            class="qt-input"
            placeholder="e.g., Keep it brief, Speak in verse, No spoilers"
            maxlength="100"
            [value]="title()"
            [disabled]="saving()"
            (input)="title.set(titleField.value)"
          />
          @if (editing(); as kept) {
            <p class="text-xs qt-text-secondary mt-1">
              Kept on file as <code>{{ kept.path }}</code>. The file name stays put when the title changes, so chats that have this subprompt in play keep it.
            </p>
          }
        </div>

        <div>
          <qt-prompt-field-label [hint]="hint" label="Instruction" [required]="true" [helper]="helper" />
          <qt-prose-editor
            ariaLabel="Subprompt instruction"
            minHeight="10rem"
            [value]="content()"
            [disabled]="saving()"
            (changed)="content.set($event)"
          />
        </div>
      </div>

      <ng-container qtModalFooter>
        <div class="flex justify-end gap-3">
          <button type="button" class="qt-button-secondary" [disabled]="saving()" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button-primary" [disabled]="!canSave()" (click)="save()">
            {{ saving() ? 'Saving...' : editing() ? 'Update' : 'Create' }}
          </button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class SubpromptEditorModal implements OnInit {
  readonly characterId = input.required<string>();
  /** In the title, so the author knows whose vault it lands in. */
  readonly characterName = input<string>();
  /** The subprompt to edit; none makes a new one. */
  readonly editing = input<SubpromptRecord | null>(null);
  readonly closed = output<void>();
  /** It was saved; `closed` follows. */
  readonly saved = output<SubpromptSaved>();

  private readonly toasts = inject(ToastService);
  private readonly mutations = injectSubpromptMutations(this.characterId);
  private readonly editor = viewChild.required(ProseEditor);

  protected readonly hint = PROMPT_FIELD_HINTS.subprompt;
  protected readonly helper = `${PROMPT_FIELD_HINTS.subprompt.helper} Markdown is supported, and {{char}} / {{user}} substitute the character and user names.`;
  protected readonly title = signal('');
  protected readonly content = signal('');
  private readonly opening = signal({ title: '', content: '' });
  protected readonly dirty = computed(() => !jsonEqual({ title: this.title(), content: this.content() }, this.opening()));
  protected readonly saving = computed(() => this.mutations.create.isPending() || this.mutations.update.isPending());
  protected readonly canSave = computed(() => !!this.title().trim() && !!this.content().trim() && !this.saving());
  protected readonly heading = computed(() => {
    const name = this.characterName();
    return this.editing() ? `Edit Subprompt${name ? ` — ${name}` : ''}` : `New Subprompt${name ? ` for ${name}` : ''}`;
  });

  ngOnInit(): void {
    const { title, content } = this.editing() ?? { title: '', content: '' };
    this.opening.set({ title, content });
    this.title.set(title);
    this.content.set(content);
  }

  protected async save(): Promise<void> {
    this.editor().flush();
    if (!this.canSave()) return;
    const editing = this.editing();
    const input = { title: this.title().trim(), content: this.content() };
    try {
      const { subprompt } = editing
        ? await this.mutations.update.mutateAsync({ id: editing.id, ...input })
        : await this.mutations.create.mutateAsync(input);
      this.toasts.success(editing ? 'Subprompt updated' : 'Subprompt created');
      this.saved.emit({ subprompt, mode: editing ? 'updated' : 'created' });
      this.closed.emit();
    } catch (error) {
      this.toasts.error(subpromptErrorMessage(error, editing ? 'Failed to update subprompt' : 'Failed to create subprompt'));
    }
  }
}
