'use client'

/**
 * Named Item Row — one entry in a browser of named things with aliases and a
 * picture: the Atlas's entries and the Disguises' false faces.
 *
 * The current picture as a thumbnail (the family's icon when there is none) —
 * a button that opens it full screen in `ItemImageViewer`, as a Wardrobe row's
 * does — the name, its aliases, one truncated line of detail, and chips for
 * the tier an item is borrowed from, *archived* and whatever the family adds.
 * The ⋮ menu holds Edit, Duplicate, Move / Copy to folder…, Move / Copy to
 * another tier…, Archive / Restore and Delete — through the shared
 * `ItemActionMenu`.
 *
 * @module components/item-browser/NamedItemRow
 */

import type { ReactNode } from 'react'
import type { IconName } from '@/components/ui/icon'
import { ItemActionMenu } from '@/components/item-browser/ItemActionMenu'
import { WardrobeItemThumbnail } from '@/components/wardrobe/wardrobe-item-thumbnail'

/** What a row needs of its item. */
export interface NamedItem {
  name: string
  aliases?: string[] | null
  imageFileId: string | null
  archivedAt?: string | null
}

export interface NamedItemRowActions<T> {
  onEdit: (item: T) => void
  onDuplicate: (item: T) => void
  onMoveToFolder: (item: T) => void
  onCopyToFolder: (item: T) => void
  onTransfer: (item: T, mode: 'move' | 'copy') => void
  onToggleArchived: (item: T) => void
  onDelete: (item: T) => void
  /** Open the item's current picture full screen. */
  onOpenImage?: (item: T) => void
}

/** How one family words and marks its rows. */
export interface NamedItemRowFamily {
  /** The row's test id. */
  rowTestId: string
  /** The folder crumb's test id. */
  folderCrumbTestId: string
  /** The open-picture button's test id. */
  openTestId: string
  /** What the picture is called: "picture", "portrait". */
  pictureNoun: string
  /** Drawn when there is no picture. */
  placeholderIcon: IconName
  /** The tier, in "Move to another …": "atlas", "shelf". */
  tierNoun: string
}

export interface NamedItemRowProps<T extends NamedItem> {
  item: T
  family: NamedItemRowFamily
  /** The item lives in the tier being browsed. */
  manageable: boolean
  actions: NamedItemRowActions<T>
  selection?: { selected: boolean; onToggle: (item: T) => void }
  /** A search hit's folder. */
  folderCrumb?: string | null
  /** The one truncated line under the name. */
  detail?: string | null
  /** The tier it is borrowed from, when it is. */
  borrowedLabel?: string | null
  /** The family's own chips, after *archived*; null for none. */
  extraChips?: ReactNode
  /** With no picture, the item's glyph in the placeholder, in place of the family's icon. */
  placeholderGlyph?: ReactNode
}

export function NamedItemRow<T extends NamedItem>({
  item,
  family,
  manageable,
  actions,
  selection,
  folderCrumb,
  detail,
  borrowedLabel = null,
  extraChips = null,
  placeholderGlyph = null,
}: Readonly<NamedItemRowProps<T>>) {
  const run = (fn: (i: T) => void) => () => fn(item)
  const aliases = item.aliases ?? []
  const line = detail?.trim() ?? ''
  const onOpen = actions.onOpenImage ? () => actions.onOpenImage?.(item) : undefined
  const noun = family.pictureNoun
  const Noun = noun.charAt(0).toUpperCase() + noun.slice(1)

  return (
    <div
      className={`qt-card qt-item-row${item.archivedAt ? ' qt-item-row-archived' : ''}`}
      data-testid={family.rowTestId}
    >
      {selection && manageable && (
        <input
          type="checkbox"
          className="qt-checkbox"
          checked={selection.selected}
          onChange={() => selection.onToggle(item)}
          aria-label={`Select ${item.name}`}
        />
      )}
      <WardrobeItemThumbnail
        fileId={item.imageFileId}
        size={40}
        alt={onOpen ? '' : `${Noun} of ${item.name}`}
        onOpen={onOpen}
        openLabel={`View the ${noun} of ${item.name} full size`}
        openTestId={family.openTestId}
        placeholderIcon={family.placeholderIcon}
        placeholderGlyph={placeholderGlyph}
      />
      <div className="flex-1 min-w-0">
        <div className="text-sm qt-text truncate" title={item.name}>
          {item.name}
          {aliases.length > 0 && (
            <span className="qt-text-xs qt-text-secondary ml-1">also {aliases.join(', ')}</span>
          )}
        </div>
        {line && (
          <div className="qt-text-xs qt-text-secondary truncate" title={line}>
            {line}
          </div>
        )}
        {(borrowedLabel || item.archivedAt || extraChips || folderCrumb) && (
          <div className="flex flex-wrap items-center gap-1 mt-0.5">
            {borrowedLabel && <span className="qt-badge qt-badge-wardrobe-shared">{borrowedLabel}</span>}
            {item.archivedAt && <span className="qt-badge qt-badge-secondary">archived</span>}
            {extraChips}
            {folderCrumb && (
              <span className="qt-text-xs qt-text-secondary" data-testid={family.folderCrumbTestId}>
                {folderCrumb}
              </span>
            )}
          </div>
        )}
      </div>

      <ItemActionMenu
        disabled={!!selection}
        entries={[
          manageable && { key: 'edit', label: 'Edit', onSelect: run(actions.onEdit) },
          manageable && { key: 'duplicate', label: 'Duplicate', onSelect: run(actions.onDuplicate) },
          manageable && { key: 'move-to-folder', label: 'Move to folder…', onSelect: run(actions.onMoveToFolder) },
          manageable && { key: 'copy-to-folder', label: 'Copy to folder…', onSelect: run(actions.onCopyToFolder) },
          manageable && { key: 'transfer-move', label: `Move to another ${family.tierNoun}…`, onSelect: () => actions.onTransfer(item, 'move') },
          { key: 'transfer-copy', label: `Copy to another ${family.tierNoun}…`, onSelect: () => actions.onTransfer(item, 'copy') },
          manageable && { key: 'archive', label: item.archivedAt ? 'Restore' : 'Archive', onSelect: run(actions.onToggleArchived) },
          manageable && { key: 'delete', label: 'Delete', destructive: true, onSelect: run(actions.onDelete) },
        ]}
      />
    </div>
  )
}
