import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import type { CharacterSystemPrompt } from '@/lib/ui/character/system-prompts';
import { truncateText } from '@/lib/utils/truncate-text';

import { DeleteConfirmPopover } from '../../../ui/delete-confirm-popover';
import { Icon } from '../../../ui/icon';

/**
 * The named system prompts, or an invitation to make the first. The star is
 * the one control for the default. The port of `PromptList`
 * (`components/characters/system-prompts-editor/PromptList.tsx`). The caller
 * closes the delete's popover with `closeDelete()` once the prompt is gone.
 */
@Component({
  selector: 'qt-system-prompt-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover, Icon],
  host: { class: 'block' },
  template: `
    @if (prompts().length === 0) {
      <div class="qt-card text-center">
        <p class="qt-text-small mb-4">No system prompts yet. Add your first prompt or import from a template.</p>
        <div class="flex justify-center gap-2">
          <button type="button" class="qt-button-secondary" (click)="importAsked.emit()">Import Template</button>
          <button type="button" class="qt-button-primary" (click)="createAsked.emit()">Create First Prompt</button>
        </div>
      </div>
    } @else {
      <div class="space-y-3">
        @for (prompt of prompts(); track prompt.id) {
          <div class="qt-card hover:qt-bg-surface-hover transition">
            <div class="flex justify-between items-start">
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 mb-1">
                  <h4 class="qt-text-primary truncate">{{ prompt.name }}</h4>
                  @if (prompt.isDefault) {
                    <span class="qt-badge-primary">Default</span>
                  }
                </div>
                <p class="qt-text-small line-clamp-2">{{ excerpt(prompt) }}...</p>
              </div>
              <div class="flex items-center gap-1 ml-4">
                <button type="button" class="qt-button-icon qt-button-ghost" title="Preview" aria-label="Preview" (click)="previewAsked.emit(prompt)">
                  <qt-icon name="eye" class="w-4 h-4" />
                </button>
                <button type="button" class="qt-button-icon qt-button-ghost" title="Edit" aria-label="Edit" (click)="editAsked.emit(prompt)">
                  <qt-icon name="pencil" class="w-4 h-4" />
                </button>
                @if (!prompt.isDefault) {
                  <button
                    type="button"
                    class="qt-button-icon qt-button-ghost hover:qt-text-brand"
                    title="Set as default"
                    aria-label="Set as default"
                    [disabled]="saving()"
                    (click)="defaultAsked.emit(prompt.id)"
                  >
                    <qt-icon name="star" class="w-4 h-4" />
                  </button>
                }
                <div class="relative">
                  <button
                    type="button"
                    class="qt-button-icon qt-button-ghost hover:qt-text-destructive"
                    title="Delete"
                    [attr.aria-label]="'Delete prompt ' + prompt.name"
                    [attr.aria-expanded]="deleting() === prompt.id"
                    [attr.aria-controls]="'delete-prompt-' + prompt.id"
                    (click)="deleting.set(deleting() === prompt.id ? null : prompt.id)"
                  >
                    <qt-icon name="trash" class="w-4 h-4" />
                  </button>
                  <qt-delete-confirm-popover
                    [popoverId]="'delete-prompt-' + prompt.id"
                    align="end"
                    [open]="deleting() === prompt.id"
                    message="Delete this prompt?"
                    confirmLabel="Delete prompt"
                    [deleting]="saving()"
                    (cancelled)="deleting.set(null)"
                    (confirmed)="deleteAsked.emit(prompt.id)"
                  />
                </div>
              </div>
            </div>
          </div>
        }
      </div>
    }
  `,
})
export class PromptList {
  readonly prompts = input.required<readonly CharacterSystemPrompt[]>();
  readonly saving = input(false);

  readonly previewAsked = output<CharacterSystemPrompt>();
  readonly editAsked = output<CharacterSystemPrompt>();
  readonly defaultAsked = output<string>();
  readonly deleteAsked = output<string>();
  readonly createAsked = output<void>();
  readonly importAsked = output<void>();

  /** The prompt whose delete is being asked about. */
  protected readonly deleting = signal<string | null>(null);

  closeDelete(): void {
    this.deleting.set(null);
  }

  protected excerpt(prompt: CharacterSystemPrompt): string {
    return truncateText(prompt.content, 150, { ellipsis: '' });
  }
}
