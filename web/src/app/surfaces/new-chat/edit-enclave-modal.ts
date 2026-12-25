import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { unreadableAutonomousReason } from '@/lib/ui/new-chat/autonomous-room';
import { toAutonomousSettingsHint } from '@/lib/ui/new-chat/autonomous-settings-hint';
import {
  EMPTY_ENCLAVE_SETTINGS,
  enclaveSettingsRequest,
  statusToFormState,
  type RoomStatus,
} from '@/lib/ui/new-chat/enclave-settings';
import type { NewChatAutonomousState } from '@/lib/ui/new-chat/types';

import { injectChatSettings } from '../../data/chat-settings';
import { draftOf } from '../../data/draft';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { AutonomousRoomCard } from './autonomous-room-card';

/**
 * Edits an autonomous room ("enclave") in place with the New Room form's own
 * card. The Scheduled Autonomous Rooms settings card (L23) and the Salon
 * sidebar's Organize card (L4) open it.
 *
 * What is saved lands on the live chat row: a running run reads its caps and
 * policy again each turn, and later runs start from them.
 *
 * The dialog declares no unsaved work, so its backdrop discards an edit without
 * asking, as the old React dialog's did.
 *
 * @example
 * @if (editing(); as room) {
 *   <qt-edit-enclave-modal [chatId]="room.id" [currentTitle]="room.title" (closed)="editing.set(null)" />
 * }
 */
@Component({
  selector: 'qt-edit-enclave-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AutonomousRoomCard, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [open]="open()"
      title="Edit Enclave"
      maxWidth="2xl"
      [showCloseButton]="true"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      @if (failed()) {
        <div class="qt-alert-error">Could not load this enclave’s settings.</div>
      } @else if (loading()) {
        <div class="qt-text-secondary py-8 text-center">Loading enclave settings…</div>
      } @else {
        <div class="space-y-5">
          <div>
            <label for="edit-enclave-title" class="qt-label mb-1">Room Title</label>
            <input
              #name
              id="edit-enclave-title"
              type="text"
              [value]="title()"
              [disabled]="saving()"
              placeholder="Name this enclave…"
              class="qt-input"
              (input)="title.set(name.value)"
            />
            <p class="mt-1 qt-text-xs qt-text-muted">
              Setting a title here pins it — the automatic titler will leave it be.
            </p>
          </div>

          <qt-autonomous-room-card
            [value]="settings.value()"
            [settingsHint]="settingsHint.data()"
            [disabled]="saving()"
            [refusals]="refusals()"
            (changed)="update($event)"
          />
        </div>
      }

      <ng-container qtModalFooter>
        <div class="flex flex-wrap items-center justify-end gap-2">
          @if (blocker()) {
            <p id="edit-enclave-blocker" role="status" class="qt-text-small qt-text-muted mr-auto">{{ blocker() }}</p>
          }
          <button type="button" [disabled]="saving()" class="qt-button qt-button-secondary" (click)="closed.emit()">
            Cancel
          </button>
          <!-- A disabled button hears no click; the press on it is heard here. -->
          <span class="inline-flex" (pointerdown)="noteRefusal()">
            <button
              type="button"
              [disabled]="saving() || loading() || failed() || !title().trim() || !!blocker()"
              [attr.aria-describedby]="blocker() ? 'edit-enclave-blocker' : null"
              class="qt-button qt-button-primary"
              (click)="save()"
            >
              {{ saving() ? 'Saving…' : 'Save Changes' }}
            </button>
          </span>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class EditEnclaveModal {
  readonly open = input(true);
  readonly chatId = input.required<string>();
  /** The room's title now, shown and editable. */
  readonly currentTitle = input.required<string>();

  /** Told of the write as it goes: a chat that holds its own copy of the room keeps older reads off it. */
  readonly through = input<<T>(write: Promise<T>) => Promise<T>>((write) => write);

  readonly closed = output<void>();
  /** Saved; carries the new title, trimmed. */
  readonly saved = output<string>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  // The room's settings, read again each time the dialog opens.
  private readonly statusQuery = injectQuery(() => {
    const chatId = this.chatId();
    return {
      queryKey: queryKeys.chats.autonomousRoom(chatId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<RoomStatus>(`/api/v1/chats/${chatId}/autonomous-room`, { signal }),
      enabled: this.open() && Boolean(chatId),
      refetchOnMount: 'always' as const,
    };
  });
  protected readonly settingsHint = injectChatSettings(toAutonomousSettingsHint, () => ({ enabled: this.open() }));
  protected readonly loading = computed(() => this.statusQuery.isFetching() && !this.statusQuery.data());
  protected readonly failed = computed(() => Boolean(this.statusQuery.error()));

  /** Seeded from the room's title on each opening, and only then. */
  protected readonly title = linkedSignal<boolean, string>({
    source: this.open,
    computation: () => untracked(this.currentTitle),
  });
  // A draft of the server's settings (#302): a re-read of a running room (its
  // counters move every turn) must not overwrite edits in progress.
  protected readonly settings = draftOf<NewChatAutonomousState>(() => {
    const status = this.statusQuery.data();
    return status ? statusToFormState(status) : EMPTY_ENCLAVE_SETTINGS;
  });

  /** Why the settings cannot be saved as they are typed, or null: an unreadable cap must not clear the stored one. */
  protected readonly blocker = computed(() => unreadableAutonomousReason(this.settings.value()));
  /** How many times saving was refused: the card then notes what it cannot read. */
  protected readonly refusals = signal(0);

  private readonly saveMutation = injectMutation(() => ({
    mutationFn: (body: ReturnType<typeof enclaveSettingsRequest>) =>
      this.through()(
        apiFetch(`/api/v1/chats/${this.chatId()}/autonomous-room?action=update-settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      ),
    onSettled: () => {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.autonomousRoom(this.chatId()) });
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.system.autonomousRooms });
    },
  }));
  protected readonly saving = this.saveMutation.isPending;

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.settings.reset());
    });
  }

  protected update(patch: Partial<NewChatAutonomousState>): void {
    this.settings.update((previous) => ({ ...previous, ...patch }));
  }

  protected noteRefusal(): void {
    if (this.blocker()) this.refusals.update((times) => times + 1);
  }

  protected async save(): Promise<void> {
    if (this.blocker()) {
      this.noteRefusal();
      return;
    }
    const title = this.title().trim();
    if (!title) {
      this.toasts.error('Title cannot be empty');
      return;
    }
    try {
      await this.saveMutation.mutateAsync(enclaveSettingsRequest(title, this.settings.value()));
      this.toasts.success('Enclave updated');
      this.saved.emit(title);
      this.closed.emit();
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to update enclave');
      this.toasts.error(message);
      console.error('[EditEnclaveModal] Failed to save', { chatId: this.chatId(), error: message });
    }
  }
}
