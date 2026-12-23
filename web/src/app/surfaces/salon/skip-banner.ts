import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { computeSkipEligibility, isUserDrivenSeat, resolveFloorSeatId } from '@/lib/chat/turn-manager/client';
import type { Character } from '@/lib/schemas/types';
import { resolveChatSetting } from '@/lib/settings/chat-ladder';
import { toTurnEvents } from '@/lib/ui/salon/turn-events';

import { NotPortedNotice } from '../../workspace/doors';
import { SalonSession } from './salon-session';

/**
 * Whose turn it is, over the composer, with Skip: shown whenever the operator
 * can type as a seat (their own, or one they have taken over) and nobody is
 * speaking. It is about the floor, not the composer (bug 146): when the two
 * name different seats it says so, and Skip passes the seat that has the floor.
 * Pressed as the last turn closes, it waits for the floor.
 */
@Component({
  selector: 'qt-skip-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (seat(); as seat) {
      <div class="qt-chat-user-turn-banner flex items-center justify-between px-4 py-2 border-t qt-border-default text-sm">
        <span class="qt-text-secondary">{{ words() }}</span>
        @if (!mustSpeak()) {
          <button type="button" class="qt-button-secondary px-3 py-1 rounded text-sm" [disabled]="session.turnAsked()" (click)="skip(seat.id)">Skip</button>
        }
      </div>
    }
  `,
})
export class SkipBanner {
  protected readonly session = inject(SalonSession);
  private readonly notice = inject(NotPortedNotice);

  protected readonly seat = computed(() => {
    const { session } = this;
    if (session.streams.responding() || session.streams.sending() || !session.hasActiveCharacters()) return null;
    const taken = session.impersonatingParticipantIds();
    const id = resolveFloorSeatId(
      session.turnSelection()?.nextSpeakerId,
      session.participantsAsBase(),
      taken,
      session.speakingSeat()?.id ?? null,
    );
    const seat = id ? session.participantData().find((p) => p.id === id) : undefined;
    return seat && isUserDrivenSeat({ id: seat.id, controlledBy: seat.controlledBy ?? 'llm' }, taken) ? seat : null;
  });

  /** Everyone else has passed, so this seat may not: the server refuses it too. Unsure, Skip is offered. */
  protected readonly mustSpeak = computed(() => {
    const seat = this.seat();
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
  });

  protected readonly words = computed(() => {
    const seat = this.seat();
    if (!seat) return '';
    const name = this.session.participantNames()[seat.id] ?? 'this character';
    if (this.mustSpeak()) return `Everyone else has passed — it falls to ${name} to say something.`;
    if (this.session.turnSelection()?.nextSpeakerId !== seat.id) {
      return `Speaking as ${name} — type, or skip to let someone else take the floor.`;
    }
    return this.session.speakingSeat()?.id === seat.id
      ? `${name}'s turn — type as them, or skip to let someone else respond.`
      : `${name}'s turn — switch the speaker to them to type, or skip to let someone else respond.`;
  });

  protected skip(participantId: string): void {
    if (this.session.skipTurn) this.session.skipTurn(participantId);
    else this.notice.say('Skipping a turn');
  }
}
