/**
 * What the theme browser reads from the theme registries, and how it narrows
 * the list as you type. Shared by React's `ThemeBrowser`
 * (`components/settings/appearance/components/ThemeBrowser.tsx`) and the
 * Angular app's (5.0 port).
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

/** The themes whose name, description, tags or author hold the search; all of them for an empty one. */
export function filterRegistryThemes(themes: RegistryTheme[], searchQuery: string): RegistryTheme[] {
  return searchQuery.trim()
    ? themes.filter((theme) => {
        const query = searchQuery.toLowerCase()
        return (
          theme.name.toLowerCase().includes(query) ||
          (theme.description?.toLowerCase().includes(query) ?? false) ||
          (theme.tags?.some((tag) => tag.toLowerCase().includes(query)) ?? false) ||
          (theme.author?.toLowerCase().includes(query) ?? false)
        )
      })
    : themes
}
