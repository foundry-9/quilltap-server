/**
 * The order connection profiles stand in on the Settings page: by sort index,
 * then by name for ties. One rule, shared by the connection-profile list
 * route and every server-side "first profile that…" pick, so a pick the
 * server makes is the first one the user sees in that list (#623).
 *
 * @module profiles/settings-order
 */

import { compareTitles } from '@/lib/utils/title-sort'

/** The fields the Settings order reads. */
export interface SettingsOrderedProfile {
  sortIndex?: number | null
  name: string
}

/** Compare two connection profiles in Settings order. */
export function compareProfilesInSettingsOrder(
  a: SettingsOrderedProfile,
  b: SettingsOrderedProfile,
): number {
  const aIndex = a.sortIndex ?? 0
  const bIndex = b.sortIndex ?? 0
  if (aIndex !== bIndex) {
    return aIndex - bIndex
  }
  return compareTitles(a.name, b.name)
}

/** A copy of `profiles` in Settings order. */
export function inSettingsOrder<T extends SettingsOrderedProfile>(profiles: readonly T[]): T[] {
  return [...profiles].sort(compareProfilesInSettingsOrder)
}
