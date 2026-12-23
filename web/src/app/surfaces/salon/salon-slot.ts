import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, input, signal, type Type } from '@angular/core';

import { SALON_PIECES, type SalonPiece, type SalonPieceInputs } from './salon-pieces';

/** Whether a piece has been ported: a caller with something else to draw asks. */
export function isPiecePorted(piece: SalonPiece): boolean {
  return piece in SALON_PIECES;
}

/** Draws another lane's piece of the Salon, or nothing until that lane has ported it. */
@Component({
  selector: 'qt-salon-slot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgComponentOutlet],
  host: { class: 'contents' },
  template: `
    @if (component(); as piece) {
      <ng-container *ngComponentOutlet="piece; inputs: given()" />
    }
  `,
})
export class SalonSlot<Piece extends SalonPiece> {
  readonly piece = input.required<Piece>();
  readonly with = input<SalonPieceInputs[Piece]>();
  protected readonly component = signal<Type<unknown> | null>(null);
  protected readonly given = computed(() => (this.with() ?? {}) as Record<string, unknown>);

  constructor() {
    effect((onCleanup) => {
      let current = true;
      onCleanup(() => (current = false));
      void SALON_PIECES[this.piece()]?.().then((component) => {
        if (current) this.component.set(component);
      });
    });
  }
}
