import type { Signal } from '@angular/core';

/**
 * What the page tells a card's body: the props React's bodies take
 * (`SettingsCardBodyProps`, `components/settings/cards.tsx`), here injected, so
 * a body that needs none of it is a component with no inputs.
 *
 *   private readonly card = inject(SettingsCardContext);
 */
export abstract class SettingsCardContext {
  /** The hosted card a deep link or search asked for (used by cards that host others). */
  abstract readonly focusCard: Signal<string | null>;
  /** A provider whose card to open inside the Providers card. */
  abstract readonly focusProvider: Signal<string | null>;
  /** An activity kind the Tasks Queue card's list opens filtered to (`&kind=`). */
  abstract readonly focusKind: Signal<string | null>;
  /** Active search terms, for cards that draw titles of their own. */
  abstract readonly highlight: Signal<readonly string[]>;
}
