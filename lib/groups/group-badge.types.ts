/**
 * The badge a group membership is drawn as — on the Aurora character header
 * and the home page's portrait card — and the excerpt of the group's
 * description its tooltip carries.
 *
 * Lives in `lib/` because the home payload is built here and `lib/` may not
 * import from `components/`; `components/characters/types.ts` re-exports it.
 * Pure and client-safe.
 *
 * @module lib/groups/group-badge.types
 */

/** Lightweight group descriptor for a membership badge (color + glyph). */
export interface GroupBadge {
  id: string
  name: string
  /** An excerpt of the group's description (`groupDescriptionExcerpt`), for the tooltip. */
  description?: string | null
  color?: string | null
  icon?: string | null
  /** The group's SVG glyph, drawn in place of `icon` (`<Glyph>`). */
  iconSvg?: string | null
}

/** Longest description excerpt sent with a badge, in characters (the ellipsis included). */
export const GROUP_DESCRIPTION_EXCERPT_MAX = 240

/**
 * A group's description, whitespace collapsed, cut at a word boundary to at
 * most {@link GROUP_DESCRIPTION_EXCERPT_MAX} characters with "…" when it runs
 * past. `null` for an empty description.
 */
export function groupDescriptionExcerpt(
  description: string | null | undefined,
  max: number = GROUP_DESCRIPTION_EXCERPT_MAX,
): string | null {
  if (!description) return null
  const text = description.replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (text.length <= max) return text

  const cut = text.slice(0, max - 1)
  const lastSpace = cut.lastIndexOf(' ')
  const body = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut
  return `${body.replace(/[\s.,;:—–-]+$/, '')}…`
}

/** A hydrated group record as `repos.groups.findByIds` returns it. */
interface GroupLike {
  id: string
  name: string
  description?: string | null
  color?: string | null
  icon?: string | null
  iconSvg?: string | null
}

/** One group as a badge, its description cut to the excerpt. */
export function toGroupBadge(group: GroupLike): GroupBadge {
  return {
    id: group.id,
    name: group.name,
    description: groupDescriptionExcerpt(group.description),
    color: group.color ?? null,
    icon: group.icon ?? null,
    iconSvg: group.iconSvg ?? null,
  }
}
