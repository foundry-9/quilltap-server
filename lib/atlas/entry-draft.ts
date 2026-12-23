/**
 * The Atlas entry editor's draft: the fields as they are typed, the body a
 * save sends, and which overlap notices are still about them. Shared by the
 * React and the Angular editors. Client-safe: pure.
 *
 * @module lib/atlas/entry-draft
 */

import type { AtlasLoreDraft } from '@/lib/atlas/lore-draft/request-schema'
import { normalizeAtlasAliases, type AtlasEntryWithOrigin, type AtlasOverlap } from '@/lib/schemas/atlas.types'
import { foldName as fold } from '@/lib/utils/fold-name'

/** The body the editor sends for a create or an edit. */
export type AtlasEntryBody = Partial<
  Pick<AtlasEntryWithOrigin, 'name' | 'aliases' | 'alwaysOn' | 'graphicPrompt' | 'knowledge' | 'emoji' | 'svg' | 'metadata' | 'folder' | 'imageFileId'>
> & { archived?: boolean }

export interface AtlasEntryDraft {
  name: string
  aliases: string[]
  graphicPrompt: string
  knowledge: string
  alwaysOn: boolean
  folder: string
  emoji: string
  svg: string
}

/** The draft of `entry`, or of a new one filed in `folder` (prefilled from the lore wizard's draft, when given). */
export function atlasDraftOf(entry: AtlasEntryWithOrigin | null, folder: string, prefill?: AtlasLoreDraft): AtlasEntryDraft {
  const source = entry ?? prefill
  return {
    name: source?.name ?? '',
    aliases: source?.aliases ?? [],
    graphicPrompt: source?.graphicPrompt ?? '',
    knowledge: source?.knowledge ?? '',
    alwaysOn: entry?.alwaysOn ?? false,
    folder: entry?.folder ?? folder,
    emoji: entry?.emoji ?? '',
    svg: entry?.svg ?? '',
  }
}

const orNull = (value: string): string | null => (value.trim() ? value : null)

/** What a save of `draft` under `name` (trimmed, not empty) sends. */
export function atlasEntryBody(draft: AtlasEntryDraft, name: string): AtlasEntryBody {
  return {
    name,
    // An alias that has since become the name is dropped (the server would too).
    aliases: normalizeAtlasAliases(name, draft.aliases),
    graphicPrompt: orNull(draft.graphicPrompt),
    knowledge: orNull(draft.knowledge),
    alwaysOn: draft.alwaysOn,
    folder: draft.folder,
    emoji: draft.emoji.trim() || null,
    svg: draft.svg.trim() || null,
  }
}

/** The notices for this entry, kept to the terms still on the page. */
export function overlapsOnPage(
  overlaps: readonly AtlasOverlap[],
  entryId: string,
  draft: Pick<AtlasEntryDraft, 'name' | 'aliases'>,
): AtlasOverlap[] {
  const terms = new Set([draft.name, ...draft.aliases].map(fold))
  return overlaps.filter((o) => o.entryId === entryId && terms.has(fold(o.term)))
}
