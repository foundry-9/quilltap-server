/**
 * What the theme browser reads from the theme registries, and how it narrows
 * the list as you type.
 *
 * @module lib/ui/theme/registry-browser
 */

import type { ListedRegistryTheme } from '@/lib/themes/registry-client'

/** One theme offered by `GET /api/v1/themes?action=registry`. */
export type RegistryTheme = ListedRegistryTheme

export interface RegistrySource {
  name: string
  url: string
  enabled: boolean
  publicKey?: string
}

/** Per-registry outcome reported by browse and refresh answers. */
export interface RegistryReach {
  name: string
  url: string
  ok: boolean
  themeCount: number | null
  error: string | null
}

/** Sanitized summary of an unusable entry in `sources.json`. */
export interface UnusableRegistrySource {
  name: string | null
  enabled: boolean
}

/** Display name for a registry theme's `author` (a string or `{ name }`). */
export function registryAuthorName(author: RegistryTheme['author']): string {
  if (!author) return ''
  return typeof author === 'string' ? author : author.name ?? ''
}

/** The themes whose name, description, tags or author hold the search; all of them for an empty one. */
export function filterRegistryThemes(themes: RegistryTheme[], searchQuery: string): RegistryTheme[] {
  const query = searchQuery.trim().toLowerCase()
  if (!query) return themes
  return themes.filter(
    (theme) =>
      theme.name.toLowerCase().includes(query) ||
      (theme.description?.toLowerCase().includes(query) ?? false) ||
      (theme.tags?.some((tag) => tag.toLowerCase().includes(query)) ?? false) ||
      registryAuthorName(theme.author).toLowerCase().includes(query)
  )
}
