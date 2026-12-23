/**
 * The Concierge's settings as the Settings page reads and writes them, and
 * what the uncensored desk's pickers show: shared by React's Moderation cards
 * (`components/settings/concierge-settings/`) and the Angular app's
 * (`web/src/app/surfaces/settings-cards/`).
 *
 * Client-safe.
 *
 * @module lib/ui/settings/concierge-settings
 */

import {
  DEFAULT_CONCIERGE_SETTINGS,
  type ConciergeSettings,
  type ConciergeSettingsUpdate,
} from '@/lib/ui/settings/chat-settings-options'

/**
 * The stored Concierge settings with every default filled in: the one place
 * the Settings page merges them.
 */
export function mergeConciergeSettings(stored: Partial<ConciergeSettings> | undefined | null): ConciergeSettings {
  return {
    ...DEFAULT_CONCIERGE_SETTINGS,
    ...stored,
    display: { ...DEFAULT_CONCIERGE_SETTINGS.display, ...stored?.display },
    preScreen: { ...DEFAULT_CONCIERGE_SETTINGS.preScreen, ...stored?.preScreen },
  }
}

/**
 * The settings a partial update makes, to be sent whole. Two nested objects
 * inside; each is merged with its defaults.
 */
export function mergeConciergeUpdate(
  stored: ConciergeSettings | undefined,
  updates: ConciergeSettingsUpdate,
): ConciergeSettings {
  const current = stored ?? DEFAULT_CONCIERGE_SETTINGS
  const { display, preScreen, ...topLevel } = updates
  return {
    ...DEFAULT_CONCIERGE_SETTINGS,
    ...current,
    ...topLevel,
    display: { ...DEFAULT_CONCIERGE_SETTINGS.display, ...current.display, ...(display ?? {}) },
    preScreen: { ...DEFAULT_CONCIERGE_SETTINGS.preScreen, ...current.preScreen, ...(preScreen ?? {}) },
  }
}

/** The profile fields the desk's pickers read. */
export type ProfileLike = { id: string; name: string; provider: string; modelName?: string; apiKey?: unknown }

/**
 * A stored choice that is no longer on the compatible list (its tick was
 * removed, or it arrived from an older setting that allowed any profile)
 * is still shown, so the select never silently misreports what is saved.
 */
export function withSelected<T extends ProfileLike>(list: T[], all: T[], selectedId: string | null | undefined): T[] {
  if (!selectedId || list.some((p) => p.id === selectedId)) return list
  const selected = all.find((p) => p.id === selectedId)
  return selected ? [...list, selected] : list
}

/** One profile's line in the desk's pickers. */
export function profileLabel(profile: ProfileLike): string {
  const model = profile.modelName ? ` • ${profile.modelName}` : ''
  return `${profile.name} (${profile.provider}${model})`
}
