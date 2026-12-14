'use client'

/**
 * Atlas Entry Row — one entry in the Atlas browser: the shared
 * `NamedItemRow`, bound to an entry. The detail line is the graphic prompt,
 * led by "Always on" for an entry told every turn;
 * the picture's placeholder is the entry's glyph, else the `atlas` icon (the
 * picture leads; the glyph stands in when there is none); the tier is
 * "another atlas".
 *
 * @module components/atlas/atlas-entry-row
 */

import { NamedItemRow, type NamedItemRowActions, type NamedItemRowFamily } from '@/components/item-browser/NamedItemRow'
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types'
import { atlasOriginLabel } from '@/lib/atlas/container'
import { Glyph } from '@/components/ui/glyph'

export type AtlasRowActions = NamedItemRowActions<AtlasEntryWithOrigin>

interface AtlasEntryRowProps {
  entry: AtlasEntryWithOrigin
  /** The entry lives in the tier being browsed. */
  manageable: boolean
  actions: AtlasRowActions
  selection?: { selected: boolean; onToggle: (entry: AtlasEntryWithOrigin) => void }
  /** A search hit's folder. */
  folderCrumb?: string | null
}

const ATLAS_ROW: NamedItemRowFamily = {
  rowTestId: 'atlas-entry-row',
  folderCrumbTestId: 'atlas-folder-crumb',
  openTestId: 'atlas-entry-picture-open',
  pictureNoun: 'picture',
  placeholderIcon: 'atlas',
  tierNoun: 'atlas',
}

export function AtlasEntryRow({ entry, manageable, actions, selection, folderCrumb }: AtlasEntryRowProps) {
  return (
    <NamedItemRow
      item={entry}
      family={ATLAS_ROW}
      manageable={manageable}
      actions={actions}
      selection={selection}
      folderCrumb={folderCrumb}
      detail={entry.alwaysOn ? `Always on${entry.graphicPrompt ? ` · ${entry.graphicPrompt}` : ''}` : entry.graphicPrompt}
      borrowedLabel={manageable ? null : atlasOriginLabel(entry.origin)}
      placeholderGlyph={entry.emoji || entry.svg ? <Glyph svg={entry.svg} emoji={entry.emoji} size="sm" /> : null}
    />
  )
}
