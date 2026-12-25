import { Injectable, computed, inject } from '@angular/core';

import { computePredictedTurnOrder } from '@/lib/chat/turn-manager/client';

import { SalonSession } from '../salon/salon-session';

/** The seats in the order they are likely to speak, for the drawer's cards and its strip of faces. Shown, never decided, here. */
@Injectable()
export class TurnOrder {
  private readonly session = inject(SalonSession);

  private readonly entries = computed(() =>
    computePredictedTurnOrder({
      participants: this.session.participantData(),
      turnState: this.session.turnState(),
      turnSelectionResult: this.session.turnSelection(),
      isGenerating: this.session.streams.responding(),
      respondingParticipantId: this.session.streams.respondingParticipantId(),
      userParticipantId: this.session.userParticipantId(),
    }),
  );
  /** Seat to its place and standing. */
  readonly byParticipant = computed(() => new Map(this.entries().map((entry) => [entry.participantId, entry])));
  readonly seats = computed(() => {
    const place = new Map(this.entries().map((entry, index) => [entry.participantId, index]));
    const last = place.size;
    return [...this.session.participantData()].sort((a, b) => (place.get(a.id) ?? last) - (place.get(b.id) ?? last));
  });
  /** Who is speaking, or whose turn it is. */
  readonly currentId = computed(() => {
    const { streams } = this.session;
    const speaking = streams.responding() ? (streams.respondingParticipantId() ?? this.session.turnState().lastSpeakerId) : null;
    return speaking ?? this.session.turnSelection()?.nextSpeakerId ?? null;
  });
  /** How many characters there are who may answer the operator. */
  readonly answering = computed(() => {
    const mine = this.session.userParticipantId();
    return this.session.participantData().filter((p) => p.isActive && p.controlledBy !== 'user' && p.id !== mine).length;
  });
}
