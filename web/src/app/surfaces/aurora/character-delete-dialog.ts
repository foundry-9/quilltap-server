import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { characterDeleteLabel, type CascadePreview, type CharacterDeleteOptions } from '@/lib/characters/delete-character';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { DestructiveActions } from '../../ui/destructive-actions';
import { Modal, ModalTitle } from '../../ui/modal';

/**
 * Asks before a character is deleted, showing what goes with it and offering
 * its own chats and images as well. The shelf and the character page mount it
 * with `@if` while a character is to be deleted.
 *
 * `deleteWith` runs the delete and returns its promise: both buttons stay
 * disabled until it settles, so a second click cannot send a second DELETE
 * (#271). On success the caller unmounts the dialog; on failure it stays open
 * and the buttons come back.
 *
 * @example
 * <qt-character-delete-dialog [characterId]="c.id" [characterName]="c.name" [deleteWith]="remove" (closed)="target.set(null)" />
 */
@Component({
  selector: 'qt-character-delete-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestructiveActions, Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal
      role="alertdialog"
      dialogClass="p-6"
      bodyClass="overflow-y-auto"
      [headerless]="true"
      [busy]="deleting()"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      <qt-modal-title titleClass="qt-dialog-title text-xl mb-4">Delete Character</qt-modal-title>

      @if (query.isPending()) {
        <div class="py-8 text-center qt-text-small">Loading...</div>
      } @else if (query.error()) {
        <div class="py-4 qt-text-destructive">Failed to load preview</div>
        <p class="qt-text-small mb-4">
          Deleting <strong class="qt-text">{{ characterName() }}</strong> now removes the character only; its chats and images are kept.
        </p>
      } @else if (query.data(); as preview) {
        <p class="qt-text-small mb-4">
          <strong class="qt-text">{{ characterName() }}</strong> is to be shown the door for good, with every memory they hold, and no butler in the land can fetch them back.
        </p>

        @if (preview.imagesUnchecked; as reason) {
          <p class="qt-alert-warning text-sm mb-4">
            The pictures could not be accounted for, so not one of them will be touched. The trouble: {{ reason }}.
          </p>
        }

        @if (hasExclusiveData()) {
          <div class="qt-alert-warning mb-4">
            <p class="font-medium mb-3">This character has associated data:</p>

            @if (preview.exclusiveChats.length > 0) {
              <div class="mb-3">
                <p class="text-sm mb-2">
                  <strong>{{ preview.exclusiveChats.length }}</strong> exclusive chat{{ preview.exclusiveChats.length !== 1 ? 's' : '' }} (only with this character):
                </p>
                <ul class="text-sm ml-4 list-disc max-h-32 overflow-y-auto">
                  @for (chat of preview.exclusiveChats; track chat.id) {
                    <li>{{ chat.title }} ({{ chat.messageCount }} message{{ chat.messageCount !== 1 ? 's' : '' }})</li>
                  }
                </ul>
              </div>
            }

            @if (preview.totalExclusiveImageCount > 0) {
              <p class="text-sm">
                <strong>{{ preview.totalExclusiveImageCount }}</strong> exclusive image{{ preview.totalExclusiveImageCount !== 1 ? 's' : '' }} (not used elsewhere):
              </p>
              <ul class="text-sm ml-4 list-disc">
                @if (preview.exclusiveCharacterImageCount > 0) {
                  <li>{{ preview.exclusiveCharacterImageCount }} of the character’s own portraits</li>
                }
                @if (preview.exclusiveChatImageCount > 0) {
                  <li>{{ preview.exclusiveChatImageCount }} made in the exclusive chats or uploaded there, which leave only when the chats do</li>
                }
              </ul>
              <p class="text-sm mb-3">Whatever was merely attached or chosen from the Library, an album or a document store stays upon its shelf.</p>
            }

            @if (preview.memoryCount > 0) {
              <p class="text-sm">
                <strong>{{ preview.memoryCount }}</strong> memor{{ preview.memoryCount !== 1 ? 'ies' : 'y' }} (will always be deleted)
              </p>
            }
          </div>

          <div class="space-y-3 mb-6">
            @if (preview.exclusiveChats.length > 0) {
              <label class="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  class="w-4 h-4 rounded qt-border-default qt-text-destructive"
                  [checked]="chatsTicked()"
                  (change)="chatsTicked.set($any($event.target).checked)"
                />
                <span class="qt-text-secondary">Delete exclusive chats</span>
              </label>
            }

            @if (preview.totalExclusiveImageCount > 0) {
              <label class="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  class="w-4 h-4 rounded qt-border-default qt-text-destructive"
                  [checked]="imagesTicked()"
                  (change)="imagesTicked.set($any($event.target).checked)"
                />
                <span class="qt-text-secondary">Delete exclusive images</span>
              </label>
            }
          </div>
        } @else {
          <p class="qt-text-small mb-4">This character has no exclusive chats{{ preview.imagesUnchecked ? '' : ' or images' }} that would be deleted.</p>
        }
      }

      <qt-destructive-actions
        [confirmLabel]="confirmLabel()"
        [busy]="deleting()"
        [confirmDisabled]="query.isPending()"
        (confirmed)="confirm()"
        (cancelled)="closed.emit()"
      />
    </qt-modal>
  `,
})
export class CharacterDeleteDialog {
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();
  /** Runs the delete with the choices made; the dialog is busy until it settles. */
  readonly deleteWith = input.required<(options: CharacterDeleteOptions) => Promise<void>>();

  readonly closed = output<void>();

  // Both start unticked: with no undo, taking more than the character must be
  // the person's own act.
  protected readonly chatsTicked = signal(false);
  protected readonly imagesTicked = signal(false);
  protected readonly deleting = signal(false);

  // Read fresh on every opening (no cache kept, no retry): it is the account
  // of what this delete would take.
  protected readonly query = injectQuery(() => {
    const id = this.characterId();
    return {
      queryKey: queryKeys.characters.cascadePreview(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<CascadePreview>(`/api/v1/characters/${id}?action=cascade-preview`, { signal }),
      gcTime: 0,
      retry: false,
    };
  });

  protected readonly hasExclusiveData = computed(() => {
    const preview = this.query.data();
    return !!preview && (preview.exclusiveChats.length > 0 || preview.totalExclusiveImageCount > 0 || preview.memoryCount > 0);
  });

  // Cascade only what the preview showed and offered a choice over (#241).
  // When it failed, or showed nothing of a kind, the character goes alone.
  private readonly chatsTaken = computed(() => (this.chatsTicked() ? (this.query.data()?.exclusiveChats.length ?? 0) : 0));
  // The chats' own images go only with the chats.
  private readonly imagesTaken = computed(() => {
    const preview = this.query.data();
    if (!preview || !this.imagesTicked()) return 0;
    return this.chatsTicked() ? preview.totalExclusiveImageCount : preview.exclusiveCharacterImageCount;
  });
  protected readonly confirmLabel = computed(() => characterDeleteLabel(this.chatsTaken(), this.imagesTaken()));

  protected async confirm(): Promise<void> {
    if (this.deleting()) return;
    this.deleting.set(true);
    try {
      await this.deleteWith()({ cascadeChats: this.chatsTaken() > 0, cascadeImages: this.imagesTaken() > 0 });
    } finally {
      this.deleting.set(false);
    }
  }
}
