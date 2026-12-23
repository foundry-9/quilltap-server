/**
 * What the Settings page works out from the registry as it is searched,
 * narrowed and opened: which cards pass, how many stand in each group, and
 * which cards are open. Shared by React's page (`app/settings/SettingsView.tsx`)
 * and the Angular app's (5.0 port). Pure and client-safe.
 *
 * @module lib/settings/page-state
 */

import {
  SETTINGS_CARDS,
  getSettingsCard,
  searchSettingsCards,
  searchTerms,
  type SettingsCard,
  type SettingsGroupId,
  type SettingsPersona,
} from '@/lib/settings/registry'

/** Cards that pass the search and the persona lens; null when neither is on. */
export function filterSettingsCards(
  query: string,
  lens: SettingsPersona | null,
  personaName: (persona: SettingsPersona) => string,
): SettingsCard[] | null {
  const searching = searchTerms(query).length > 0
  if (!searching && !lens) return null
  let cards: SettingsCard[] = searching ? searchSettingsCards(query, personaName) : [...SETTINGS_CARDS]
  if (lens) cards = cards.filter((c) => c.persona === lens)
  return cards
}

/** Cards that pass the active filters, flattened: a hosted card stands alone unless its host also passes. */
export function visibleCardsFor(filtered: SettingsCard[] | null): SettingsCard[] | null {
  if (!filtered) return null
  const ids = new Set(filtered.map((c) => c.id))
  return filtered.filter((c) => !c.hostedBy || !ids.has(c.hostedBy))
}

/** How many visible cards stand in each group. */
export function countCardsByGroup(visible: readonly SettingsCard[] | null): Map<SettingsGroupId, number> {
  const counts = new Map<SettingsGroupId, number>()
  for (const c of visible ?? []) counts.set(c.group, (counts.get(c.group) ?? 0) + 1)
  return counts
}

/** `set` with `id` in it or out of it; the same set when nothing changes. */
export function toggled(set: Set<string>, id: string, include: boolean): Set<string> {
  if (set.has(id) === include) return set
  const next = new Set(set)
  if (include) next.add(id)
  else next.delete(id)
  return next
}

/** The cards open when the page is: those the registry opens, and the one addressed. */
export function initialOpenCards(focus: string | null): Set<string> {
  const open = new Set(SETTINGS_CARDS.filter((c) => c.defaultOpen).map((c) => c.id))
  return withFocus(open, focus)
}

/** Open the focused card, or its host when it lives inside another card. */
export function withFocus(set: Set<string>, focus: string | null): Set<string> {
  if (!focus) return set
  const card = getSettingsCard(focus)
  if (!card) return set
  return toggled(set, card.hostedBy ?? card.id, true)
}
