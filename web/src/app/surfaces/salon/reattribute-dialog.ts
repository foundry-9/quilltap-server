import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';

import { Avatar } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter, ModalHeaderActions } from '../../ui/modal';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';
import { SalonSession } from './salon-session';

/**
 * Says another participant wrote a line: the port of
 * `ReattributeMessageDialog`. The line's memories go with the change. Mount it
 * while `SalonSession.reattributing` names a line.
 */
@Component({
  selector: 'qt-reattribute-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon, Modal, ModalFooter, ModalHeaderActions, Spinner],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Re-attribute Message"
      maxWidth="md"
      [dirty]="false"
      [busy]="working()"
      footerClass="qt-dialog-footer-default flex justify-end gap-2"
      (closed)="close()"
    >
      <ng-container qtModalHeaderActions>
        <button type="button" aria-label="Close" class="qt-button qt-button-ghost p-2" [disabled]="working()" (click)="close()">
          <qt-icon name="close" class="w-6 h-6" />
        </button>
      </ng-container>

      @if (others().length === 0) {
        <div class="text-center py-8 qt-text-secondary">No other participants available in this chat.</div>
      } @else {
        <div class="space-y-4">
          <p class="qt-text-secondary text-sm">
            Select who should be attributed as the sender of this message. Any memories associated with this message will be deleted.
          </p>
          <div class="space-y-2 max-h-64 overflow-y-auto">
            @for (seat of others(); track seat.id) {
              <button
                type="button"
                class="w-full p-3 rounded-lg border text-left transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                [class]="
                  chosen() === seat.id
                    ? 'qt-border-primary qt-bg-primary/10 ring-2 qt-ring-brand'
                    : 'qt-border-default hover:qt-border-primary/50 hover:qt-bg-muted/50'
                "
                [attr.aria-pressed]="chosen() === seat.id"
                [disabled]="working()"
                (click)="chosen.set(seat.id)"
              >
                <div class="flex items-center gap-3">
                  <qt-avatar [name]="seat.character?.name || 'Unknown'" [src]="seat.character" size="md" styleOverride="RECTANGULAR" />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2">
                      <span class="font-semibold qt-text truncate">{{ seat.character?.name || 'Unknown' }}</span>
                      <span class="qt-text-xs px-1.5 py-0.5 rounded qt-bg-muted qt-text-secondary">Character</span>
                    </div>
                    @if (seat.character?.title; as title) {
                      <div class="qt-text-xs italic truncate qt-text-secondary">{{ title }}</div>
                    }
                  </div>
                  @if (chosen() === seat.id) {
                    <qt-icon name="check-circle" class="w-5 h-5 qt-text-brand flex-shrink-0" />
                  }
                </div>
              </button>
            }
          </div>
        </div>
      }

      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="working()" (click)="close()">Cancel</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="working() || !chosen()" (click)="reattribute()">
          @if (working()) {
            <span class="flex items-center gap-2"><qt-spinner class="h-4 w-4" />Re-attributing...</span>
          } @else {
            <ng-container>Re-attribute</ng-container>
          }
        </button>
      </ng-container>
    </qt-modal>
  `,
})
export class ReattributeDialog {
  /** The line has a new author; carries its id. */
  readonly done = output<string>();

  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  protected readonly chosen = signal<string | null>(null);
  protected readonly working = signal(false);

  protected readonly others = computed(() => {
    const message = this.session.messages().find((m) => m.id === this.session.reattributing());
    return (this.session.chat()?.participants ?? []).filter((p) => p.id !== (message?.participantId ?? null));
  });

  protected close(): void {
    this.session.reattributing.set(null);
  }

  protected async reattribute(): Promise<void> {
    const messageId = this.session.reattributing();
    const seat = this.others().find((p) => p.id === this.chosen());
    if (!messageId || !seat) return;
    this.working.set(true);
    try {
      const { memoriesDeleted = 0 } = await apiFetch<{ memoriesDeleted?: number }>(
        `/api/v1/messages/${messageId}?action=reattribute`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ newParticipantId: seat.id }),
        },
      );
      const name = seat.character?.name || 'participant';
      this.toasts.success(
        memoriesDeleted > 0
          ? `Message re-attributed to ${name}. ${memoriesDeleted} ${memoriesDeleted === 1 ? 'memory' : 'memories'} deleted.`
          : `Message re-attributed to ${name}.`,
      );
      this.close();
      this.done.emit(messageId);
    } catch (error) {
      const message = apiErrorMessage(error, '') || 'Failed to re-attribute message';
      console.error('[ReattributeMessageDialog] Error re-attributing message', { error: message });
      this.toasts.error(message);
    } finally {
      this.working.set(false);
    }
  }
}
