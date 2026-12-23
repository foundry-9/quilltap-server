import { InjectionToken } from '@angular/core';

/**
 * Calliope's hand-off within one open draft: any part of the editor (an
 * issue, a token row's contrast line) may open her panel with a message
 * begun. Null outside a draft editor, where nothing offers to ask her. The
 * port of `components/theme-editor/calliope/context.ts`.
 */
export interface CalliopeHandOff {
  /** Open her panel with `text` in the composer, for the author to finish and send. */
  ask(text: string): void;
}

export const CALLIOPE_HAND_OFF = new InjectionToken<CalliopeHandOff | null>('CALLIOPE_HAND_OFF', {
  providedIn: 'root',
  factory: () => null,
});
