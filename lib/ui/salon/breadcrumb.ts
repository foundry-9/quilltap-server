/**
 * How a chat's header fits its names: whole, abbreviated, or faces alone.
 *
 * @module lib/ui/salon/breadcrumb
 */

export type BreadcrumbDensity = 'full' | 'abbrev' | 'avatar'

export const DENSITIES: BreadcrumbDensity[] = ['full', 'abbrev', 'avatar']

/** Widest the title may be counted as when choosing a density; past this it truncates */
export const TITLE_MEASURE_MAX_PX = 256

/** Words that carry no weight in an initialism ("Voyages of the Covenant" → "VC") */
const MINOR_WORDS = new Set(['a', 'an', 'and', 'the', 'of', 'in', 'on', 'at', 'to', 'for'])

/**
 * Short form of a name for the compact header. One word keeps its first three
 * letters ("Abigail" → "Abi"); several words become their initials, minor words
 * dropped ("Baraka Ilunga" → "BI"), at most four letters.
 */
export function abbreviateName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return ''
  if (words.length === 1) {
    const chars = Array.from(words[0])
    return chars.length <= 4 ? words[0] : chars.slice(0, 3).join('')
  }
  const significant = words.filter(w => !MINOR_WORDS.has(w.toLowerCase()))
  const source = significant.length > 0 ? significant : words
  return source
    .slice(0, 4)
    .map(w => Array.from(w)[0].toUpperCase())
    .join('')
}

/** First density whose natural width fits, or the most compact one */
export function chooseDensity(
  available: number,
  widths: Record<BreadcrumbDensity, number>,
): BreadcrumbDensity {
  return DENSITIES.find(d => widths[d] <= available) ?? 'avatar'
}
