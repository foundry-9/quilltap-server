import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { countImportedTurns, seatedCharacterNames, type MemoryCreationChat } from '@/lib/ui/import-export/imported-chat';

import { Modal, ModalFooter } from '../../../ui/modal';
import { ToastService } from '../../../ui/toast.service';

/**
 * Offers to read an imported chat for memories: one background job per turn,
 * for every character who spoke, as a live chat's are read. The port of
 * `MemoryCreationDialog` (`components/import/memory-creation-dialog.tsx`). The
 * action takes no character and finds its own connection profile, so the
 * dialog names none (#330).
 */
@Component({
  selector: 'qt-memory-creation-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Analyze Messages for Memories"
      subtitle="Queue message analysis to extract meaningful memories from this conversation."
      [busy]="creating()"
      maxWidth="lg"
      bodyClass="qt-dialog-body-default"
      (closed)="closed.emit()"
    >
      <div class="qt-bg-muted/50 rounded-lg p-4">
        <p class="qt-text-small">
          This will analyze each message exchange using AI to extract meaningful memories, just like live chats. The analysis runs in the background.
        </p>
        @if (turns() > 0) {
          <p class="qt-text-small mt-2"><strong>{{ turns() }}</strong> turn{{ turns() === 1 ? '' : 's' }} will be analyzed for every character in the chat{{ cast() }}.</p>
        } @else {
          <p class="qt-text-small mt-2">There are no turns in this chat to analyze.</p>
        }
      </div>
      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="creating()" (click)="closed.emit()">Skip</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="creating() || turns() === 0" (click)="analyze()">
          @if (creating()) {
            <span class="animate-spin inline-block mr-2">&#8987;</span>
            Queueing...
          } @else {
            Analyze {{ turns() }} Turn{{ turns() === 1 ? '' : 's' }}
          }
        </button>
      </ng-container>
    </qt-modal>
  `,
})
export class MemoryCreationDialog {
  readonly chat = input.required<MemoryCreationChat>();
  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly creating = signal(false);
  protected readonly turns = computed(() => countImportedTurns(this.chat()));
  protected readonly cast = computed(() => {
    const names = seatedCharacterNames(this.chat());
    return names.length > 0 ? ` (${names.join(', ')})` : '';
  });

  protected async analyze(): Promise<void> {
    const { id } = this.chat();
    this.creating.set(true);
    try {
      const { jobCount } = await apiFetch<{ jobCount?: number }>(`/api/v1/chats/${id}?action=queue-memories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const queued = jobCount ?? this.turns();
      this.toasts.success(`Queued ${queued} turn${queued === 1 ? '' : 's'} for memory analysis`);
      this.closed.emit();
    } catch (error) {
      console.error('Failed to queue memory analysis', { chatId: id, error: getErrorMessage(error) });
      this.toasts.error(apiErrorMessage(error, 'Failed to queue memory analysis jobs'));
    } finally {
      this.creating.set(false);
    }
  }
}
