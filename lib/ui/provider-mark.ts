/**
 * The provider badge's data: what `GET /api/v1/providers` sends about a
 * provider's mark, and whether a plugin's icon can be drawn. Shared by the
 * React badge (`components/providers/ProviderIcon.tsx`, `hooks/useProviders.ts`)
 * and the Angular one (`web/src/app/ui/provider-icon.ts`). Pure and client-safe.
 */

/**
 * Icon data structure that can be provided by plugins
 */
export interface PluginIconData {
  /** Raw SVG string (complete <svg> element) */
  svg?: string
  /** SVG viewBox attribute */
  viewBox?: string
  /** SVG path elements */
  paths?: Array<{
    d: string
    fill?: string
    stroke?: string
    strokeWidth?: string
    opacity?: string
    fillRule?: 'nonzero' | 'evenodd'
  }>
  /** SVG circle elements */
  circles?: Array<{
    cx: string | number
    cy: string | number
    r: string | number
    fill?: string
    stroke?: string
    strokeWidth?: string
    opacity?: string
  }>
  /** SVG text element */
  text?: {
    content: string
    x?: string
    y?: string
    fontSize?: string
    fontWeight?: string
    fill?: string
  }
}

/** What the badge draws for one provider name, resolved from the catalogue. */
export interface ProviderMark {
  /** The plugin's display name, or the raw name for a provider no plugin serves */
  label: string
  /** The plugin's abbreviation, or one made from the raw name */
  abbreviation: string
  /** The plugin's icon, when it has one that can be drawn */
  icon: PluginIconData | null
}

/** True when the plugin's icon data holds something the badge can draw. */
export function isDrawable(icon: PluginIconData | null | undefined): icon is PluginIconData {
  if (!icon) return false
  if (icon.svg) return true
  return !!icon.viewBox && !!(icon.paths?.length || icon.circles?.length || icon.text)
}

export interface ProviderInfo {
  id: string
  name: string
  displayName: string
  abbreviation: string
  icon: PluginIconData | null
  type: string
  /** Older names stored rows may still carry for this provider (the catalogue's `legacyNames`). */
  legacyNames: string[]
}

export function mapProviders(rows: Array<Record<string, unknown>>): ProviderInfo[] {
  return rows.map((p) => ({
    id: p.id as string,
    name: p.name as string,
    displayName: (p.displayName as string) || (p.name as string),
    abbreviation: (p.abbreviation as string) || '',
    icon: (p.icon as PluginIconData) || null,
    type: (p.type as string) || 'llm',
    legacyNames: Array.isArray(p.legacyNames) ? (p.legacyNames as string[]) : [],
  }))
}

export const EMPTY_PROVIDERS: ProviderInfo[] = []
