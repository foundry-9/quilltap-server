import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { SalonSession } from '../salon/salon-session';
import { RoomSeats } from './room-seats';

let nextId = 0;

/** "Take over a character", with the choice of whom: in both notices that stand in the composer's place. */
@Component({
  selector: 'qt-seat-taker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <label [attr.for]="id" class="sr-only">Character to take over</label>
    <select #seat [id]="id" class="qt-select w-auto" [disabled]="disabled()" (change)="picked.set(seat.value)">
      @for (row of session.llmParticipants(); track row.id) {
        <option [value]="row.id" [selected]="row.id === chosen()">{{ row.characterName }}</option>
      }
    </select>
    <button type="button" class="qt-button qt-button-sm" [class]="buttonClass()" [disabled]="disabled() || !chosen()" (click)="seats.take(chosen())">
      Take over a character
    </button>
  `,
})
export class SeatTaker {
  readonly buttonClass = input('qt-button-secondary');
  readonly disabled = input(false);

  protected readonly session = inject(SalonSession);
  protected readonly seats = inject(RoomSeats);
  protected readonly id = `qt-seat-taker-${++nextId}`;
  protected readonly picked = signal('');
  /** The one picked, while they are still there to be taken; else the first. */
  protected readonly chosen = computed(() => {
    const seats = this.session.llmParticipants();
    return (seats.find((seat) => seat.id === this.picked()) ?? seats[0])?.id ?? '';
  });
}
