import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { postChatAction } from '@/lib/ui/salon/chat-actions';
import type { Participant } from '@/lib/ui/salon/types';

import { Icon } from '../../ui/icon';
import { Modal, ModalFooter, ModalHeaderActions } from '../../ui/modal';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';

/** The choice that stands for the lines filed under no seat: the operator's own. */
const UNASSIGNED = '__UNASSIGNED__';

const ROLES = [
  { value: 'ASSISTANT', label: 'AI responses only' },
  { value: 'USER', label: 'User messages only' },
  { value: 'both', label: 'All messages' },
] as const;

/** Gives one participant's lines to another, all at once; the memories taken from them go. The port of `BulkCharacterReplaceModal`. */
@Component({
  selector: 'qt-bulk-replace-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalFooter, ModalHeaderActions, Spinner],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Bulk Character Replace"
      maxWidth="lg"
      [dirty]="false"
      [busy]="working()"
      bodyClass="qt-dialog-body-default flex-1 overflow-y-auto space-y-5"
      footerClass="qt-dialog-footer-default flex justify-end gap-2"
      (closed)="dialog.close()"
    >
      <ng-container qtModalHeaderActions>
        <button type="button" aria-label="Close" class="qt-button qt-button-ghost p-2" [disabled]="working()" (click)="dialog.close()">
          <qt-icon name="close" class="w-6 h-6" />
        </button>
      </ng-container>

      @if (tooFew()) {
        <div class="text-center py-8 qt-text-secondary">This chat needs at least 2 participants to use bulk character replace.</div>
      } @else {
        <div class="space-y-2">
          <label for="qt-bulk-replace-from" class="block qt-label">Re-attribute from:</label>
          <select #from id="qt-bulk-replace-from" class="qt-select w-full" [disabled]="working()" (change)="source.set(from.value)">
            <option value="" [selected]="source() === ''">Select participant...</option>
            @if (hasUnassigned()) {
              <option [value]="unassigned" [selected]="source() === unassigned">Unassigned (You)</option>
            }
            @for (seat of seats(); track seat.id) {
              <option [value]="seat.id" [selected]="source() === seat.id">{{ labelOf(seat) }}</option>
            }
          </select>
        </div>
        <div class="space-y-2">
          <label for="qt-bulk-replace-to" class="block qt-label">Re-attribute to:</label>
          <select #to id="qt-bulk-replace-to" class="qt-select w-full" [disabled]="working() || !source()" (change)="target.set(to.value)">
            <option value="" [selected]="target() === ''">Select participant...</option>
            @for (seat of targets(); track seat.id) {
              <option [value]="seat.id" [selected]="target() === seat.id">{{ labelOf(seat) }}</option>
            }
          </select>
        </div>
        <div class="space-y-2">
          <span class="block qt-label">Which messages?</span>
          <div class="space-y-2">
            @for (choice of roles; track choice.value) {
              <label class="flex items-center gap-2 cursor-pointer">
                <input type="radio" name="roleFilter" class="qt-radio" [value]="choice.value" [checked]="role() === choice.value" [disabled]="working()" (change)="role.set(choice.value)" />
                <span class="text-sm">{{ choice.label }}</span>
              </label>
            }
          </div>
        </div>
        @if (source() && target()) {
          <div class="qt-alert qt-alert-warning">
            <div class="flex items-start gap-3">
              <qt-icon name="alert-triangle" class="w-5 h-5 flex-shrink-0 mt-0.5" />
              <div class="text-sm">
                <p class="font-medium">{{ affected() }} {{ affected() === 1 ? 'message' : 'messages' }} will be re-attributed</p>
                <p class="mt-1 opacity-80">Memories extracted from these messages will be permanently deleted.</p>
              </div>
            </div>
          </div>
        }
      }

      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="working()" (click)="dialog.close()">Cancel</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="working() || !source() || !target() || affected() === 0 || tooFew()" (click)="replace()">
          @if (working()) {
            <span class="flex items-center gap-2"><qt-spinner class="h-4 w-4" />Re-attributing...</span>
          } @else {
            <ng-container>Re-attribute Messages</ng-container>
          }
        </button>
      </ng-container>
    </qt-modal>
  `,
})
export class BulkReplaceDialog {
  protected readonly dialog = inject(SalonDialogRef);
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);

  protected readonly unassigned = UNASSIGNED;
  protected readonly roles = ROLES;
  protected readonly working = signal(false);
  protected readonly source = signal('');
  /** Dropped when the source becomes the same one. */
  protected readonly target = linkedSignal<string, string>({
    source: this.source,
    computation: (source, previous) => (previous && previous.value !== source ? previous.value : ''),
  });
  protected readonly role = signal<(typeof ROLES)[number]['value']>('both');

  protected readonly seats = computed(() => this.session.chat()?.participants ?? []);
  protected readonly targets = computed(() => this.seats().filter((seat) => seat.id !== this.source()));
  protected readonly hasUnassigned = computed(() => this.session.messages().some((message) => message.participantId == null));
  protected readonly tooFew = computed(() => this.seats().length < 2 && !this.hasUnassigned());
  protected readonly affected = computed(() => {
    const source = this.source();
    const role = this.role();
    if (!source) return 0;
    return this.session
      .messages()
      .filter(
        (message) =>
          (source === UNASSIGNED ? message.participantId == null : message.participantId === source) &&
          (role === 'both' || message.role.toUpperCase() === role),
      ).length;
  });

  protected labelOf(seat: Participant): string {
    return `${seat.character?.name || 'Unknown'} (${seat.controlledBy === 'user' ? 'Played by you' : 'Character'})`;
  }

  protected async replace(): Promise<void> {
    const source = this.source();
    const target = this.seats().find((seat) => seat.id === this.target());
    if (!source || !target) return;
    this.working.set(true);
    try {
      const { messagesUpdated, memoriesDeleted } = await postChatAction<{ messagesUpdated: number; memoriesDeleted: number }>(
        this.session.chatId(),
        'bulk-reattribute',
        { sourceParticipantId: source === UNASSIGNED ? null : source, targetParticipantId: target.id, roleFilter: this.role() },
      );
      const moved = `${messagesUpdated} ${messagesUpdated === 1 ? 'message' : 'messages'} re-attributed to ${target.character?.name || 'participant'}.`;
      const gone = memoriesDeleted > 0 ? ` ${memoriesDeleted} ${memoriesDeleted === 1 ? 'memory' : 'memories'} deleted.` : '';
      this.toasts.success(moved + gone);
      void this.session.data.fetchChat();
      this.dialog.close();
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to re-attribute messages');
      console.error('[BulkCharacterReplaceModal] Error during bulk re-attribution', { error: message });
      this.toasts.error(message);
    } finally {
      this.working.set(false);
    }
  }
}
