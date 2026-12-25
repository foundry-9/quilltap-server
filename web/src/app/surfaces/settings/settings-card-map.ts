/**
 * The two maps as the page's pieces read them. They are apart from the rows
 * (`settings-card-views.ts`) because the cards read
 * them too: a card that imported the rows would import what loads it. The page
 * provides both ({@link provideSettingsCardMaps}); a spec provides its own
 * above the page.
 */

import { InjectionToken, inject, type Provider, type Type } from '@angular/core';

import type { ProvidersCardParts } from './providers/providers-parts';

/** Loads a card's body: a dynamic import, so each is its own chunk. */
export type SettingsCardViewLoader = () => Promise<Type<unknown>>;

/** One loader per card, keyed by the card's registry id; `settings-parts.spec.ts` holds the rows to the registry. */
export type SettingsCardViewMap = Readonly<Record<string, SettingsCardViewLoader>>;

export const SETTINGS_CARD_VIEW_MAP = new InjectionToken<SettingsCardViewMap>('qt settings card views');
export const PROVIDERS_CARD_PARTS_MAP = new InjectionToken<ProvidersCardParts>('qt providers card parts');

/** Provide the maps, unless something above the page already has. */
export function provideSettingsCardMaps(views: SettingsCardViewMap, parts: ProvidersCardParts): Provider[] {
  return [
    { provide: SETTINGS_CARD_VIEW_MAP, useFactory: () => inject(SETTINGS_CARD_VIEW_MAP, { optional: true, skipSelf: true }) ?? views },
    { provide: PROVIDERS_CARD_PARTS_MAP, useFactory: () => inject(PROVIDERS_CARD_PARTS_MAP, { optional: true, skipSelf: true }) ?? parts },
  ];
}
