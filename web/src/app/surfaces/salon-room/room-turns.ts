import { Injectable, inject } from '@angular/core';

import { addToQueue, computeSkipEligibility, isUserDrivenSeat, nudgeParticipant, removeFromQueue, type TurnState } from '@/lib/chat/turn-manager/client';
import type { Character } from '@/lib/schemas/types';
import { resolveChatSetting } from '@/lib/settings/chat-ladder';
import { applyServerResponse, callTurnAction, type TurnActionResponse } from '@/lib/ui/salon/turn-actions';
import { toTurnEvents } from '@/lib/ui/salon/turn-events';

import { ToastService } from '../../ui/toast.service';
import { SalonSession } from '../salon/salon-session';

/**
 * Who is asked to speak next: nudge, queue, the next round and Skip. The server
 * decides; what is shown at once is laid over the turn on screen and put back
 * when the server refuses.
 */
@Injectable()
export class RoomTurns {
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);

  /** A seat the operator plays: their own, or one taken over (the overlay; its `controlledBy` stays `llm`, #672). */
  private played(participantId: string): boolean {
    const seat = this.session.participantsAsBase().find((p) => p.id === participantId);
    return !!seat && isUserDrivenSeat(seat, this.session.impersonatingParticipantIds());
  }

  /** Everyone else has passed, so this seat may not: the server refuses it too. Unsure, Skip is offered. */
  mustSpeak(participantId: string): boolean {
    const seat = this.session.participantData().find((p) => p.id === participantId);
    if (!seat?.character) return false;
    try {
      return (
        computeSkipEligibility({
          events: toTurnEvents(this.session.messages()),
          participants: this.session.participantsAsBase(),
          respondingParticipantId: seat.id,
          respondingCharacter: seat.character as unknown as Character,
          summoned: false,
          turnSkippingEnabled: resolveChatSetting('turnSkipping', { chat: this.session.chat() }).value,
        }).mustSpeakReason === 'all-others-skipped'
      );
    } catch {
      return false;
    }
  }

  private refused(message: string, retry: () => Promise<void>): void {
    this.toasts.error(message, { action: { label: 'Retry', onClick: () => void retry() } });
  }

  private apply(response: TurnActionResponse): void {
    this.session.releaseFloor();
    this.session.setTurnQueue(response.state.queue);
    applyServerResponse(
      response,
      (state) => this.session.turnState.set(state),
      (selection) => this.session.turnSelection.set(selection),
      this.session.turnState(),
    );
  }

  /**
   * Ask for one turn, when the floor is free: a turn asked for as the last one
   * closes waits for it. One at a time; the buttons are shut meanwhile, and a
   * press that gets through does nothing. While somebody speaks it is refused
   * before the server hears of it, so no pass is recorded for a turn that
   * cannot be had.
   */
  private async ask(turn: () => Promise<void> | void): Promise<void> {
    if (this.session.turnAsked()) return;
    this.session.turnAsked.set(true);
    try {
      if (await this.session.streams.floorFree()) await turn();
    } finally {
      this.session.turnAsked.set(false);
    }
  }

  /**
   * Summon a character to speak now, and not to pass. It never lifts a pause:
   * a paused room grants the one turn asked for. It goes straight to the
   * stream; queued as well, the character would answer twice.
   */
  async nudge(participantId: string): Promise<void> {
    if (this.played(participantId)) {
      this.toasts.error('A character you play cannot be nudged for an AI response. Use Queue instead.');
      return;
    }
    await this.ask(() => {
      this.session.turnState.update((state) => nudgeParticipant(state, participantId));
      void this.session.streams.continueAs(participantId, true);
    });
  }

  queue(participantId: string): Promise<void> {
    return this.requeue('queue', participantId, addToQueue, 'Could not add them to the queue. Please try again.');
  }

  dequeue(participantId: string): Promise<void> {
    return this.requeue('dequeue', participantId, removeFromQueue, 'Could not take them out of the queue. Please try again.');
  }

  private async requeue(
    action: 'queue' | 'dequeue',
    participantId: string,
    change: (state: TurnState, participantId: string) => TurnState,
    failure: string,
  ): Promise<void> {
    const { queue } = this.session.turnState();
    this.session.setTurnQueue(change(this.session.turnState(), participantId).queue);
    // A reading of the chat that overlaps this may hold the queue as it was.
    const response = await this.session.data.changing(callTurnAction(this.session.chatId(), action, participantId));
    if (response) {
      this.apply(response);
      return;
    }
    // Refused: the queue goes back as it was, and the rest of the turn stays as it is now (#306).
    this.session.setTurnQueue(queue);
    this.refused(failure, () => this.requeue(action, participantId, change, failure));
  }

  /** Ask the server who is next, and them to speak: Next Round, Skip on the operator's card, and a room set going again. */
  async next(): Promise<void> {
    if (!this.session.participantsAsBase().some((p) => p.type === 'CHARACTER' && p.isActive && p.controlledBy !== 'user')) {
      this.toasts.error('No characters available. Add a character to continue.');
      return;
    }
    await this.ask(() => this.nextTurn());
  }

  private async nextTurn(): Promise<void> {
    const response = await callTurnAction(this.session.chatId(), 'query');
    if (!response) {
      this.refused('Failed to determine next speaker. Please try again.', () => this.next());
      return;
    }
    this.apply(response);
    const { nextSpeakerId, nextSpeakerControlledBy } = response.turn;
    if (!nextSpeakerId) {
      this.toasts.info('No characters available to speak. Try adding or activating a character.');
      return;
    }
    // Nobody to summon: the seat on deck is one the operator plays, as where a fresh round opens on them.
    if (nextSpeakerId === this.session.userParticipantId() || nextSpeakerControlledBy === 'user' || this.played(nextSpeakerId)) {
      this.toasts.info('The floor is yours — post a line, or skip your turn.');
      return;
    }
    void this.session.streams.continueAs(nextSpeakerId);
  }

  /**
   * Pass the turn of a seat the operator plays, and let the next one speak.
   * Like a nudge it is one turn and no more, paused or not (bug 137).
   */
  async skip(participantId: string): Promise<void> {
    if (!this.played(participantId)) {
      this.toasts.error('Only a character you are speaking as can be skipped.');
      return;
    }
    await this.ask(() => this.pass(participantId));
  }

  private async pass(participantId: string): Promise<void> {
    const response = await callTurnAction(this.session.chatId(), 'skipUserTurn', participantId);
    if (!response) {
      this.refused('Failed to skip turn. Please try again.', () => this.skip(participantId));
      return;
    }
    this.apply(response);
    const { nextSpeakerId, nextSpeakerControlledBy } = response.turn;
    if (nextSpeakerId && nextSpeakerControlledBy !== 'user' && !this.played(nextSpeakerId)) {
      void this.session.streams.continueAs(nextSpeakerId);
    }
  }
}
