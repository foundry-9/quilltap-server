import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { SeatTaker } from './seat-taker';

/**
 * In the composer's place in an ordinary chat where the operator plays nobody
 * (#671): the server refuses a line in their hand, so the two ways to take a
 * seat are offered. The port of `SeatlessComposerNotice`.
 */
@Component({
  selector: 'qt-seatless-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SeatTaker],
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-composer" data-testid="seatless-composer-notice">
      <div class="qt-chat-composer-content">
        <div role="note" class="rounded-lg border qt-border-default qt-bg-card p-4 space-y-3">
          <p class="qt-label">You have not taken a seat at this table</p>
          <p class="qt-body-sm qt-text-secondary">
            The company carries on in your absence, but nothing may be written in your hand until you play somebody here. Take over one of
            the present company, or bring in a character of your own.
          </p>
          <div class="flex flex-wrap items-center gap-2">
            @if (session.llmParticipants().length > 0) {
              <qt-seat-taker buttonClass="qt-button-primary" [disabled]="busy()" />
            }
            <button
              type="button"
              class="qt-button qt-button-secondary qt-button-sm"
              [disabled]="busy()"
              (click)="dialogs.open('add-character', { asOperator: true })"
            >
              Add a character you play
            </button>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class SeatlessNotice {
  protected readonly session = inject(SalonSession);
  protected readonly dialogs = inject(SalonDialogs);
  protected readonly busy = computed(() => this.session.streams.responding() || this.session.streams.sending());
}
