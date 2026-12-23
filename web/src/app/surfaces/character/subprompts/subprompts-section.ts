import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';

import { subpromptErrorMessage, type SubpromptRecord } from '@/lib/ui/character/subprompts';
import { truncateText } from '@/lib/utils/truncate-text';

import { DeleteConfirmPopover } from '../../../ui/delete-confirm-popover';
import { Icon } from '../../../ui/icon';
import { ToastService } from '../../../ui/toast.service';
import { SubpromptEditorModal } from './subprompt-editor-modal';
import { injectCharacterSubprompts, injectSubpromptMutations } from './subprompts-data';

/**
 * The list of a character's subprompts, under the system prompts: the port of
 * `SubpromptsSection`
 * (`components/characters/system-prompts-editor/SubpromptsSection.tsx`).
 * Adding and editing open the editor the New Chat and Salon pickers open.
 */
@Component({
  selector: 'qt-subprompts-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover, Icon, SubpromptEditorModal],
  host: { class: 'block space-y-4' },
  template: `
    <div class="flex justify-between items-center">
      <div>
        <h3 class="qt-heading-4 qt-text">Subprompts</h3>
        <p class="qt-text-small">
          Smaller instructions {{ characterName() }} may carry into a particular chat. Each lives as a Markdown file in the vault’s <code>Subprompts/</code> folder, and is switched on or off per conversation from the New Chat dialog or the Participants drawer. Write them to the character in the second person, as you would a system prompt.
        </p>
      </div>
      <button type="button" class="qt-button-primary flex-shrink-0" (click)="editing.set('new')">+ Add Subprompt</button>
    </div>

    @if (list.isLoading()) {
      <div class="text-center py-4 qt-text-secondary">Loading subprompts...</div>
    } @else if (list.subprompts().length === 0) {
      <div class="qt-card text-center">
        <p class="qt-text-small mb-4">No subprompts yet. Add one to have it on offer when a chat begins.</p>
        <button type="button" class="qt-button-primary" (click)="editing.set('new')">Create First Subprompt</button>
      </div>
    } @else {
      <div class="space-y-3">
        @for (one of list.subprompts(); track one.id) {
          <div class="qt-card hover:qt-bg-surface-hover transition">
            <div class="flex justify-between items-start">
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 mb-1">
                  <h4 class="qt-text-primary truncate">{{ one.title }}</h4>
                  <span class="text-xs qt-text-secondary truncate" [title]="one.path">{{ one.path }}</span>
                </div>
                <p class="qt-text-small line-clamp-2">{{ excerpt(one) }}</p>
              </div>
              <div class="flex items-center gap-1 ml-4">
                <button type="button" class="qt-button-icon qt-button-ghost" title="Edit" [attr.aria-label]="'Edit subprompt ' + one.title" (click)="editing.set(one)">
                  <qt-icon name="pencil" class="w-4 h-4" />
                </button>
                <div class="relative">
                  <button
                    type="button"
                    class="qt-button-icon qt-button-ghost hover:qt-text-destructive"
                    title="Delete"
                    [attr.aria-label]="'Delete subprompt ' + one.title"
                    [attr.aria-expanded]="deleting() === one.id"
                    [attr.aria-controls]="'delete-subprompt-' + one.id"
                    (click)="deleting.set(deleting() === one.id ? null : one.id)"
                  >
                    <qt-icon name="trash" class="w-4 h-4" />
                  </button>
                  <qt-delete-confirm-popover
                    [popoverId]="'delete-subprompt-' + one.id"
                    align="end"
                    [open]="deleting() === one.id"
                    message="Delete this subprompt? Any chat with it in play drops it."
                    confirmLabel="Delete subprompt"
                    [deleting]="mutations.remove.isPending()"
                    (cancelled)="deleting.set(null)"
                    (confirmed)="remove(one.id)"
                  />
                </div>
              </div>
            </div>
          </div>
        }
      </div>
    }

    @if (editing(); as target) {
      <qt-subprompt-editor-modal
        [characterId]="characterId()"
        [characterName]="characterName()"
        [editing]="target === 'new' ? null : target"
        (closed)="editing.set(null)"
      />
    }
  `,
})
export class SubpromptsSection {
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();

  private readonly toasts = inject(ToastService);
  protected readonly list = injectCharacterSubprompts(this.characterId);
  protected readonly mutations = injectSubpromptMutations(this.characterId);
  protected readonly editing = signal<SubpromptRecord | 'new' | null>(null);
  protected readonly deleting = signal<string | null>(null);

  protected excerpt(one: SubpromptRecord): string {
    return truncateText(one.content, 150, { ellipsis: '...' });
  }

  protected async remove(id: string): Promise<void> {
    try {
      await this.mutations.remove.mutateAsync(id);
      this.toasts.success('Subprompt deleted');
    } catch (error) {
      this.toasts.error(subpromptErrorMessage(error, 'Failed to delete subprompt'));
    } finally {
      this.deleting.set(null);
    }
  }
}
