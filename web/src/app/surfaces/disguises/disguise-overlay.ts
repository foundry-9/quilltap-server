import { InjectionToken, inject, signal, type Signal } from '@angular/core';

import { EMPTY_DISGUISE_OVERLAY, type DisguiseOverlay } from '@/lib/ui/disguises/ledger-overlay';

/**
 * The Salon's disguise overlay: provided once by the Salon's view, from
 * `injectDisguiseLedger`, and read by the surfaces that print a seat's name
 * or draw its face (the sidebar's cards and collapsed strip, Compose Mail).
 * The port of `components/disguises/disguise-overlay-context.tsx`.
 *
 * Outside a provider it is the empty one: nobody is disguised, so a component
 * used elsewhere (or in a spec) prints the real names.
 */
export const DISGUISE_OVERLAY = new InjectionToken<Signal<DisguiseOverlay>>('qt disguise overlay', {
  providedIn: 'root',
  factory: () => signal(EMPTY_DISGUISE_OVERLAY).asReadonly(),
});

/** The chat's disguise overlay; the empty one outside the Salon. Call it in an injection context. */
export function injectDisguiseOverlay(): Signal<DisguiseOverlay> {
  return inject(DISGUISE_OVERLAY);
}
