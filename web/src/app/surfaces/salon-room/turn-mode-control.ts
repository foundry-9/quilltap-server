import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import type { TurnPosition } from '@/lib/schemas/storyteller.types';

import { RoomControls } from '../salon/room-controls';
import { SalonSession } from '../salon/salon-session';

const POSITIONS: ReadonlyArray<{ id: TurnPosition; label: string; title: string }> = [
  { id: 'normal', label: 'Normal', title: 'The company takes turns on its own' },
  { id: 'manual', label: 'Manual', title: 'Nobody answers until you nudge them' },
  { id: 'turns', label: 'Turns', title: 'Everyone has their turn once, then the room waits for you' },
  { id: 'storyteller', label: 'Storyteller', title: 'Each of your posts asks the company who wishes to answer; you choose' },
];

/** How the room takes its turns. Manual is the pause: the other three lift it. */
@Component({
  selector: 'qt-turn-mode-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-storyteller-mode mt-3" role="radiogroup" aria-label="Turn mode">
      @for (position of positions; track position.id) {
        @let chosen = position.id === current();
        <button
          type="button"
          role="radio"
          class="qt-storyteller-mode-option"
          [class]="chosen ? (position.id === 'manual' ? 'qt-storyteller-mode-option-paused' : 'qt-storyteller-mode-option-active') : ''"
          [title]="position.title"
          [attr.aria-checked]="chosen"
          (click)="chosen || controls.setTurnPosition(position.id)"
        >
          <span>{{ position.label }}</span>
        </button>
      }
    </div>
  `,
})
export class TurnModeControl {
  private readonly session = inject(SalonSession);
  protected readonly controls = inject(RoomControls);
  protected readonly positions = POSITIONS;
  protected readonly current = computed<TurnPosition>(() => {
    if (this.session.isPaused()) return 'manual';
    const mode = this.session.chat()?.turnMode;
    return mode === 'storyteller' || mode === 'turns' ? mode : 'normal';
  });
}
