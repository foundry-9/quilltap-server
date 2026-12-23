import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { getQueuePosition } from '@/lib/chat/turn-manager/client';

import { Icon } from '../../ui/icon';
import { RoomControls } from '../salon/room-controls';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { ParticipantCard } from './participant-card';
import { RoomTurns } from './room-turns';
import { TurnModeControl } from './turn-mode-control';
import { TurnOrder } from './turn-order';

/** The drawer's Participants: whose turn it is, how turns are taken, the cast, and Add Character. */
@Component({
  selector: 'qt-participants-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ParticipantCard, TurnModeControl],
  host: { class: 'qt-chat-sidebar-section qt-chat-sidebar-section-participants block' },
  template: `
    @if (session.turnSelection(); as selection) {
      <div class="qt-chat-sidebar-meta">
        @if (order.answering() === 0) {
          <span style="color: var(--qt-status-warning-fg)">No characters available</span>
        } @else if (selection.nextSpeakerId === null) {
          <span style="color: var(--qt-status-success-fg)">{{ selection.cycleComplete ? 'All characters have spoken - your turn' : 'Your turn to speak' }}</span>
        } @else if (session.streams.responding()) {
          <span style="color: var(--qt-status-info-fg)">Generating response...</span>
        } @else {
          <span>Waiting for next turn...</span>
        }
      </div>
    }
    @if (session.turnState().queue.length; as waiting) {
      <div class="mt-1 qt-chat-sidebar-meta qt-chat-sidebar-queue">{{ waiting }} in queue</div>
    }

    <qt-turn-mode-control />
    @if (session.chat()?.turnMode === 'turns' && !session.isPaused()) {
      <button
        type="button"
        class="qt-button qt-button-secondary qt-button-sm mt-2 w-full"
        title="Everyone takes their turn once more, then the room waits again"
        [disabled]="session.streams.responding() || session.turnAsked()"
        (click)="turns.next()"
      >
        Next Round
      </button>
    }
    @if (session.chat()?.turnMode === 'storyteller') {
      <label
        class="flex items-center gap-2 cursor-pointer mt-2"
        title="Each round, a quiet character may be left out — the likelier the less talkative. Kept-quiet seats can still be asked from the board."
      >
        <input type="checkbox" class="qt-checkbox" [checked]="session.chat()?.storytellerInviteFilter === true" (change)="controls.toggleStorytellerInviteFilter()" />
        <span class="qt-label">Invite by talkativeness</span>
      </label>
    }

    <div class="qt-chat-sidebar-cards mt-3">
      @for (participant of order.seats(); track participant.id) {
        <qt-participant-card
          [participant]="participant"
          [current]="order.currentId() === participant.id"
          [queuePosition]="queuePosition(participant.id)"
          [turn]="order.byParticipant().get(participant.id)"
          [canRemove]="order.answering() > 1"
          [canWhisper]="present() >= 3"
        />
      } @empty {
        <div class="qt-empty-state py-8">
          <qt-icon name="users" class="qt-empty-state-icon" />
          <p class="qt-empty-state-title">No participants</p>
          <p class="qt-empty-state-description">Add a character to get started</p>
        </div>
      }
    </div>

    <div class="qt-chat-sidebar-add mt-3">
      <button
        type="button"
        class="w-full py-2 px-4 text-sm font-medium rounded-lg border border-dashed qt-border-default qt-text-secondary hover:qt-bg-surface-alt hover:qt-text transition-colors flex items-center justify-center gap-2"
        (click)="dialogs.open('add-character')"
      >
        <qt-icon name="plus" class="w-4 h-4" />
        Add Character
      </button>
    </div>
  `,
})
export class ParticipantsSection {
  protected readonly session = inject(SalonSession);
  protected readonly controls = inject(RoomControls);
  protected readonly dialogs = inject(SalonDialogs);
  protected readonly order = inject(TurnOrder);
  protected readonly turns = inject(RoomTurns);
  protected readonly present = computed(() => this.session.participantData().filter((p) => p.isActive).length);

  protected queuePosition(participantId: string): number {
    return getQueuePosition(this.session.turnState(), participantId);
  }
}
