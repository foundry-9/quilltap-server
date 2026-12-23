import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';

import { injectPatchChat } from '../../data/patch-chat';
import { Modal, ModalFooter } from '../../ui/modal';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';

/**
 * Naming the chat, or leaving its name to the server: the port of
 * `ChatRenameModal` (`components/chat/ChatRenameModal.tsx`). It takes the name
 * as it is when it opens, and a new one arriving meanwhile replaces nothing
 * typed (#275). Unlike React's, it asks before it drops a name not saved.
 */
@Component({
  selector: 'qt-chat-rename-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, Spinner],
  host: { class: 'contents' },
  template: `
    <qt-modal title="Rename Chat" maxWidth="md" [busy]="working()" [dirty]="dirty()" (closed)="dialog.close()">
      <div class="mb-4">
        <label for="chat-title" class="qt-label mb-1">Chat Title</label>
        <input
          #name
          id="chat-title"
          type="text"
          class="qt-input"
          placeholder="Enter a title for this chat..."
          [value]="title()"
          [disabled]="working() || automatic()"
          (input)="title.set(name.value)"
          (keydown.enter)="onEnter($event)"
        />
      </div>

      <div class="mb-2">
        <label class="flex items-center gap-2 cursor-pointer">
          <input
            #auto
            type="checkbox"
            class="qt-checkbox"
            [checked]="automatic()"
            [disabled]="working()"
            (change)="setAutomatic(auto.checked)"
          />
          <span class="qt-text-small">Use automatic naming</span>
        </label>
        <p class="qt-text-xs mt-1 ml-6">
          {{
            automatic()
              ? 'The chat title will be updated automatically based on the conversation.'
              : "The chat will keep the title you set and won't be renamed automatically."
          }}
        </p>
      </div>

      @if (regenerating()) {
        <div class="qt-text-small flex items-center gap-2 mt-3">
          <qt-spinner svgClass="h-4 w-4" />
          Generating title...
        </div>
      }

      <ng-container qtModalFooter>
        <div class="flex justify-end gap-2">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="working()" (click)="dialog.close()">Cancel</button>
          @if (!automatic()) {
            <button type="button" class="qt-button qt-button-primary" [disabled]="working() || !title().trim()" (click)="save()">
              {{ saving() ? 'Saving...' : 'Save' }}
            </button>
          }
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class ChatRenameDialog {
  protected readonly dialog = inject(SalonDialogRef);
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly writer = injectPatchChat(this.session.chatId);
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('name');

  private readonly opened = {
    title: this.session.chat()?.title ?? '',
    automatic: !(this.session.chat()?.isManuallyRenamed ?? false),
  };
  protected readonly title = signal(this.opened.title);
  protected readonly automatic = signal(this.opened.automatic);
  protected readonly regenerating = signal(false);
  protected readonly saving = computed(() => this.writer.isSaving('title'));
  protected readonly working = computed(() => this.saving() || this.regenerating());
  protected readonly dirty = computed(() => !this.automatic() && this.title().trim() !== this.opened.title);

  constructor() {
    // The name is ready to be written over whenever it may be.
    afterRenderEffect(() => {
      if (this.automatic()) return;
      const field = this.field().nativeElement;
      field.focus();
      field.select();
    });
  }

  private show(title: string, isManuallyRenamed: boolean): void {
    this.session.data.chat.update((chat) => (chat ? { ...chat, title, isManuallyRenamed } : chat));
  }

  /** Automatic naming names the chat at once. */
  protected async setAutomatic(automatic: boolean): Promise<void> {
    this.automatic.set(automatic);
    if (!automatic) return;
    this.regenerating.set(true);
    try {
      const { title } = await apiFetch<{ title: string }>(`/api/v1/chats/${this.session.chatId()}?action=regenerate-title`, {
        method: 'POST',
      });
      this.toasts.success('Title regenerated');
      this.show(title, false);
      this.dialog.close();
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to regenerate title');
      console.error('[ChatRenameDialog] Failed to regenerate title', { error: message });
      this.toasts.error(message);
      this.automatic.set(false);
    } finally {
      this.regenerating.set(false);
    }
  }

  protected onEnter(event: Event): void {
    if ((event as KeyboardEvent).shiftKey) return;
    event.preventDefault();
    void this.save();
  }

  protected async save(): Promise<void> {
    const title = this.title().trim();
    if (!title) {
      this.toasts.error('Title cannot be empty');
      return;
    }
    // Compared with the chat as it is now: a name that came while the dialog was open is written over.
    const chat = this.session.chat();
    if (title === (chat?.title ?? '') && (chat?.isManuallyRenamed ?? false)) {
      this.dialog.close();
      return;
    }
    const saved = await this.writer.patch(
      { title, isManuallyRenamed: true },
      { success: 'Chat renamed', failure: 'Failed to rename chat' },
    );
    if (!saved) return;
    this.show(title, true);
    this.dialog.close();
  }
}
