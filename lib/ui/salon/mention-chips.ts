/**
 * The name chips of a message: absent characters and Atlas things at their
 * first mention. The shapes the Salon draws.
 *
 * @module lib/ui/salon/mention-chips
 */

import type { AtlasCard, AtlasOrigin } from '@/lib/schemas/atlas.types'

/** One chip, as `?action=absent-mentions` returns it (less the message id). */
export interface AbsentMentionChip {
  kind?: 'person'
  characterId: string
  /** The name or alias exactly as written in the message. */
  text: string
  /** Longer names that hold `text` inside them; the chip passes over an occurrence within one. */
  longer?: string[]
  /** The name they go by here, when they are in the room in disguise (the operator's sidebar row only). */
  disguisedAs?: string
  card: {
    name: string
    aliases: string[]
    pronouns: string | null
    /** Age and public progressions, one line each. */
    facts: string[]
    body: string
  }
}

/** One thing's chip, as `?action=atlas-mentions` returns it (less the message id). */
export interface AtlasMentionChip {
  kind: 'thing'
  entryId: string
  /** The term exactly as written in the message. */
  text: string
  card: AtlasCard
}

/** Any chip: a person's or a thing's. */
export type MentionChipData = AbsentMentionChip | AtlasMentionChip

/** Where an entry is filed, for the popup. */
export function atlasTierLabel(origin: AtlasOrigin): string {
  switch (origin.scope) {
    case 'general':
      return 'Quilltap General'
    case 'project':
      return `Project · ${origin.name}`
    case 'group':
      return `Group · ${origin.name}`
    case 'character':
      return `${origin.name}'s vault`
  }
}
