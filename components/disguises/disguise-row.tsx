'use client'

/**
 * Disguise Row — one disguise in the Disguises browser.
 *
 * The current portrait as a thumbnail (an icon when there is none) — a
 * button that opens it full screen in `ItemImageViewer` — the name, its
 * aliases, and the identity truncated to one line, with chips for the shelf a
 * disguise is borrowed from, *archived* and *no body to draw*. The ⋮ menu
 * holds Edit, Duplicate, Move / Copy to folder…, Move / Copy to another
 * shelf…, Archive / Restore and Delete — through the shared `ItemActionMenu`.
 *
 * @module components/disguises/disguise-row
 */

import { ItemActionMenu } from '@/components/item-browser/ItemActionMenu'
import { Icon } from '@/components/ui/icon'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import { disguiseOriginLabel } from '@/lib/disguises/container'

export interface DisguiseRowActions {
  onEdit: (disguise: DisguiseWithOrigin) => void
  onDuplicate: (disguise: DisguiseWithOrigin) => void
  onMoveToFolder: (disguise: DisguiseWithOrigin) => void
  onCopyToFolder: (disguise: DisguiseWithOrigin) => void
  onTransfer: (disguise: DisguiseWithOrigin, mode: 'move' | 'copy') => void
  onToggleArchived: (disguise: DisguiseWithOrigin) => void
  onDelete: (disguise: DisguiseWithOrigin) => void
  /** Open the disguise's current portrait full screen. */
  onOpenImage?: (disguise: DisguiseWithOrigin) => void
}

interface DisguiseRowProps {
  disguise: DisguiseWithOrigin
  /** The disguise lives on the shelf being browsed. */
  manageable: boolean
  actions: DisguiseRowActions
  selection?: { selected: boolean; onToggle: (disguise: DisguiseWithOrigin) => void }
  /** A search hit's folder. */
  folderCrumb?: string | null
}

/**
 * A disguise's current portrait, or a placeholder. With `onOpen` a portrait is
 * its own button (open it full screen); the placeholder never is.
 */
export function DisguisePortrait({
  disguise,
  size = 40,
  onOpen,
}: {
  disguise: Pick<DisguiseWithOrigin, 'name' | 'imageFileId'>
  size?: number
  onOpen?: () => void
}) {
  if (disguise.imageFileId) {
    const img = (
      <img
        src={`/api/v1/files/${disguise.imageFileId}?action=thumbnail`}
        alt={onOpen ? '' : `Portrait of ${disguise.name}`}
        width={size}
        height={size}
        className="rounded object-cover border qt-border-default shrink-0"
        style={{ width: size, height: size }}
      />
    )
    if (!onOpen) return img
    const label = `View the portrait of ${disguise.name} full size`
    return (
      <button
        type="button"
        onClick={onOpen}
        className="shrink-0 rounded cursor-zoom-in hover:opacity-80 transition-opacity"
        title={label}
        aria-label={label}
        data-testid="disguise-portrait-open"
      >
        {img}
      </button>
    )
  }
  return (
    <span
      className="inline-flex items-center justify-center rounded border qt-border-default qt-bg-muted shrink-0"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Icon name="mask" className="w-5 h-5 qt-text-secondary" />
    </span>
  )
}

export function DisguiseRow({ disguise, manageable, actions, selection, folderCrumb }: DisguiseRowProps) {
  const borrowed = manageable ? null : disguiseOriginLabel(disguise.origin)
  const run = (fn: (d: DisguiseWithOrigin) => void) => () => fn(disguise)
  const aliases = disguise.aliases ?? []
  const identity = disguise.identity?.trim() ?? ''

  return (
    <div
      className={`qt-card py-2 px-3 flex items-center gap-2 ${disguise.archivedAt ? 'opacity-60' : ''}`}
      data-testid="disguise-row"
    >
      {selection && manageable && (
        <input
          type="checkbox"
          className="qt-checkbox"
          checked={selection.selected}
          onChange={() => selection.onToggle(disguise)}
          aria-label={`Select ${disguise.name}`}
        />
      )}
      <DisguisePortrait
        disguise={disguise}
        onOpen={actions.onOpenImage ? () => actions.onOpenImage?.(disguise) : undefined}
      />
      <div className="flex-1 min-w-0">
        <div className="text-sm qt-text truncate" title={disguise.name}>
          {disguise.name}
          {aliases.length > 0 && (
            <span className="qt-text-xs qt-text-secondary ml-1">also {aliases.join(', ')}</span>
          )}
        </div>
        {identity && (
          <div className="qt-text-xs qt-text-secondary truncate" title={identity}>
            {identity}
          </div>
        )}
        {(borrowed || disguise.archivedAt || !disguise.humanoid || folderCrumb) && (
          <div className="flex flex-wrap items-center gap-1 mt-0.5">
            {borrowed && <span className="qt-badge qt-badge-wardrobe-shared">{borrowed}</span>}
            {disguise.archivedAt && <span className="qt-badge qt-badge-secondary">archived</span>}
            {!disguise.humanoid && <span className="qt-badge qt-badge-secondary">no body to draw</span>}
            {folderCrumb && (
              <span className="qt-text-xs qt-text-secondary" data-testid="disguise-folder-crumb">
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
          manageable && { key: 'transfer-move', label: 'Move to another shelf…', onSelect: () => actions.onTransfer(disguise, 'move') },
          { key: 'transfer-copy', label: 'Copy to another shelf…', onSelect: () => actions.onTransfer(disguise, 'copy') },
          manageable && { key: 'archive', label: disguise.archivedAt ? 'Restore' : 'Archive', onSelect: run(actions.onToggleArchived) },
          manageable && { key: 'delete', label: 'Delete', destructive: true, onSelect: run(actions.onDelete) },
        ]}
      />
    </div>
  )
}
