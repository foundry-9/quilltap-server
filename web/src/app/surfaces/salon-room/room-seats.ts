import { Injectable, inject } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { postChatAction } from '@/lib/ui/salon/chat-actions';
import { roomConversionWarning } from '@/lib/ui/salon/room-conversion';

import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';

/** What the impersonation actions answer with. */
interface SeatsAnswer {
  impersonatingParticipantIds?: string[];
  activeTypingParticipantId?: string | null;
}

/**
 * Taking a character's seat, giving it back, and choosing which of them to
 * speak as: the port of `useImpersonation`.
 *
 * A seat taken over is an overlay on the chat, never a change of the seat's own
 * `controlledBy`: whether the operator plays it is asked with
 * `isUserDrivenSeat`, over `SalonSession.impersonatingParticipantIds`.
 */
@Injectable()
export class RoomSeats {
  private readonly session = inject(SalonSession);
  private readonly dialogs = inject(DialogService);
  private readonly salonDialogs = inject(SalonDialogs);
  private readonly toasts = inject(ToastService);

  private name(participantId: string): string {
    return this.session.chat()?.participants.find((p) => p.id === participantId)?.character?.name || 'Character';
  }

  /** Ask before a seat taken in an autonomous room makes it an ordinary chat for good (#671). */
  readonly confirmConversion = (characterName: string): Promise<boolean> =>
    this.dialogs.confirm({ body: roomConversionWarning(characterName), confirmLabel: 'Make it an ordinary chat', tone: 'danger' });

  /**
   * Speak as this character from now on, and take the floor as them, unless a
   * reply is on its way. Nothing changes when the operator thinks better of it
   * or the server refuses.
   */
  async take(participantId: string): Promise<void> {
    const name = this.name(participantId);
    const convertToSalon = this.session.isAutonomousRoom();
    if (convertToSalon && !(await this.confirmConversion(name))) return;
    try {
      const answer = await postChatAction<SeatsAnswer>(this.session.chatId(), 'impersonate', {
        participantId,
        ...(convertToSalon ? { convertToSalon } : {}),
      });
      this.session.data.outdateReads();
      this.session.impersonatingParticipantIds.set(answer.impersonatingParticipantIds ?? []);
      this.session.activeTypingParticipantId.set(answer.activeTypingParticipantId || participantId);
      this.toasts.success(`Now speaking as ${name}`);
      if (convertToSalon) await this.session.data.fetchChat();
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to start impersonation'));
      return;
    }
    if (!this.session.streams.responding()) this.session.takeFloor(participantId);
  }

  /** Give a seat back to its model; one that has none is asked for one first. */
  async release(participantId: string): Promise<void> {
    const seat = this.session.chat()?.participants.find((p) => p.id === participantId);
    if (seat?.character && !seat.connectionProfile) {
      void this.salonDialogs.open('select-llm-profile', { participantId });
      return;
    }
    await this.stop({ participantId }, `Stopped speaking as ${this.name(participantId)}`);
  }

  /** Give a seat to a model it did not have. */
  async handOff(participantId: string, newConnectionProfileId: string): Promise<void> {
    const given = await this.stop({ participantId, newConnectionProfileId }, `${this.name(participantId)} is now controlled by AI`);
    if (given) await this.session.data.fetchChat();
  }

  private async stop(body: { participantId: string; newConnectionProfileId?: string }, done: string): Promise<boolean> {
    try {
      const answer = await postChatAction<SeatsAnswer>(this.session.chatId(), 'stop-impersonate', body, 'DELETE');
      this.session.data.outdateReads();
      this.session.impersonatingParticipantIds.set(answer.impersonatingParticipantIds ?? []);
      this.session.activeTypingParticipantId.set(answer.activeTypingParticipantId || null);
      this.toasts.success(done);
      return true;
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to stop impersonation'));
      return false;
    }
  }

  /** Whose voice the composer takes, of the seats the operator plays. */
  async speakAs(participantId: string): Promise<void> {
    try {
      const answer = await postChatAction<SeatsAnswer>(this.session.chatId(), 'set-active-speaker', { participantId });
      this.session.activeTypingParticipantId.set(participantId);
      this.session.data.outdateReads();
      if (answer.impersonatingParticipantIds) this.session.impersonatingParticipantIds.set(answer.impersonatingParticipantIds);
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to set active speaker'));
    }
  }
}
