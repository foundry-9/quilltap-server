import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { getNextPauseThreshold } from '@/lib/chat/turn-manager/client';

import { Avatar } from '../../ui/avatar';
import { Modal, ModalFooter } from '../../ui/modal';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { RoomSeats } from './room-seats';
import { RoomTurns } from './room-turns';

/**
 * A room of models alone has been paused by the server at a threshold: go on,
 * stop, or take one of them over. The port of `AllLLMPauseModal`.
 */
@Component({
  selector: 'qt-all-llm-pause-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal title="All Characters Controlled by AI" maxWidth="md" [dirty]="false" [closeOnClickOutside]="false" (closed)="dialog.close()">
      <div class="space-y-4">
        <p class="qt-text">
          This chat has been running automatically for <strong>{{ turns() }} turns</strong> without user input. All characters are currently
          controlled by AI.
        </p>
        <div class="qt-card p-3">
          <div class="qt-text-small"><span class="font-semibold">Pause intervals:</span> 3, 6, 12, 24, 48...</div>
          <div class="qt-text-xs mt-1">The next pause will occur at turn {{ next() }}.</div>
        </div>
        <p class="qt-text-small">
          You can continue for more turns, stop the conversation, or take control of one of the characters to participate directly.
        </p>
      </div>
      <ng-container qtModalFooter>
        <div class="flex flex-col gap-3">
          <div class="flex gap-2">
            <button type="button" class="flex-1 qt-button qt-button-primary" (click)="goOn()">Continue ({{ next() - turns() }} more turns)</button>
            <button type="button" class="qt-button qt-button-secondary" (click)="stop()">Stop</button>
          </div>
          @if (session.llmParticipants().length > 0) {
            <div class="border-t pt-3 mt-1">
              <div class="qt-text-small mb-2">Or take control of a character:</div>
              <div class="flex flex-wrap gap-2">
                @for (seat of session.llmParticipants(); track seat.id) {
                  <button type="button" class="qt-button qt-button-secondary qt-button-sm flex items-center gap-2" (click)="play(seat.id)">
                    <qt-avatar [name]="seat.characterName" [src]="seat.character" size="xs" styleOverride="RECTANGULAR" />
                    <span>Play as {{ seat.characterName }}</span>
                  </button>
                }
              </div>
            </div>
          }
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class AllLlmPauseDialog {
  protected readonly dialog = inject(SalonDialogRef);
  protected readonly session = inject(SalonSession);
  private readonly roomTurns = inject(RoomTurns);
  private readonly seats = inject(RoomSeats);

  protected readonly turns = computed(() => this.session.chat()?.allLLMPauseTurnCount ?? 0);
  protected readonly next = computed(() => getNextPauseThreshold(this.turns()));

  /** Lift the pause, and then ask for the next turn: one without the other leaves the room quiet (bug 139). */
  protected async goOn(): Promise<void> {
    this.dialog.close();
    await this.session.setPauseState(false);
    await this.roomTurns.next();
  }

  protected stop(): void {
    this.dialog.close();
    void this.session.setPauseState(true);
  }

  protected play(participantId: string): void {
    this.dialog.close();
    void this.seats.take(participantId);
  }
}
