/**
 * What the theme browser reads from the theme registries, and how it narrows
 * the list as you type.
 *
 * @module lib/ui/theme/registry-browser
 */

export interface RegistryTheme {
  id: string
  name: string
  description?: string
  author?: string
  version?: string
  tags?: string[]
  registryUrl: string
  verified: boolean
  compatible: boolean
  installed: boolean
  previewColors?: {
    light?: { background: string; primary: string; secondary: string; accent: string }
    dark?: { background: string; primary: string; secondary: string; accent: string }
  }
}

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

/** The themes whose name, description, tags or author hold the search; all of them for an empty one. */
export function filterRegistryThemes(themes: RegistryTheme[], searchQuery: string): RegistryTheme[] {
  const query = searchQuery.trim().toLowerCase()
  if (!query) return themes
  return themes.filter(
    (theme) =>
      theme.name.toLowerCase().includes(query) ||
      (theme.description?.toLowerCase().includes(query) ?? false) ||
      (theme.tags?.some((tag) => tag.toLowerCase().includes(query)) ?? false) ||
      (theme.author?.toLowerCase().includes(query) ?? false)
  )
}
