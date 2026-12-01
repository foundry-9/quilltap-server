'use client'

/**
 * Inventory Item Row — one object in the Inventory browser.
 *
 * The glyph (SVG → emoji → default, never the picture), the title with the
 * name beside it when both differ, and chips: *Archetype*, *Instance of X*,
 * *Kit · all/some/none* (in a chat), *Equipped*, *Default*, the tier an object
 * is borrowed from, and *archived*. In a chat an Equip / Unequip button sits
 * on the row (never on an archetype), and the ⋮ menu gains *Give to…* — a
 * submenu of the other characters seated there — for a character's own
 * objects (never a kit, an archetype or an archived one). The ⋮ menu holds Edit, Instantiate
 * (archetypes), Detach (instances), Duplicate (only when copyable), Move to
 * folder…, Copy to folder… (only when copyable), Move / Copy to another
 * tier…, Archive / Restore and Delete — through the shared
 * `ItemActionMenu`. A row borrowed from another tier keeps only the
 * cross-tier Copy (it is filed by whoever manages its own tier).
 *
 * @module components/inventory/inventory-item-row
 */

import { ItemActionMenu } from '@/components/item-browser/ItemActionMenu'
import type { KitState, ResolvedInventoryItem } from '@/lib/schemas/inventory.types'
import { inventoryOriginLabel } from '@/lib/inventory/container'
import { InventoryGlyph } from './inventory-glyph'

export interface InventoryRowActions {
  onEdit: (item: ResolvedInventoryItem) => void
  onInstantiate: (item: ResolvedInventoryItem) => void
  onDetach: (item: ResolvedInventoryItem) => void
  onDuplicate: (item: ResolvedInventoryItem) => void
  onMoveToFolder: (item: ResolvedInventoryItem) => void
  /** Copy into another folder of the same tier (copyable objects only). */
  onCopyToFolder: (item: ResolvedInventoryItem) => void
  onTransfer: (item: ResolvedInventoryItem, mode: 'move' | 'copy') => void
  onToggleArchived: (item: ResolvedInventoryItem) => void
  onDelete: (item: ResolvedInventoryItem) => void
}

export interface InventoryRowEquip {
  equipped: boolean
  onEquip: (item: ResolvedInventoryItem) => void
  onUnequip: (item: ResolvedInventoryItem) => void
  /** A kit's state in the chat. */
  kitState?: KitState
}

/** Handing an object to another character seated in the chat. */
export interface InventoryRowGive {
  /** The other seated characters. */
  recipients: ReadonlyArray<{ id: string; name: string }>
  onGive: (item: ResolvedInventoryItem, recipient: { id: string; name: string }) => void
}

interface InventoryItemRowProps {
  item: ResolvedInventoryItem
  /** The object lives in the tier being browsed. */
  manageable: boolean
  actions: InventoryRowActions
  /** Present only when the browser is opened from a chat with a character. */
  equip?: InventoryRowEquip
  /** Present only when the browser is opened from a chat with a character and someone else is seated. */
  give?: InventoryRowGive
  selection?: { selected: boolean; onToggle: (item: ResolvedInventoryItem) => void }
  /** A search hit's folder. */
  folderCrumb?: string | null
}

export function InventoryItemRow({ item, manageable, actions, equip, give, selection, folderCrumb }: InventoryItemRowProps) {
  const label = item.title || item.name
  const showName = !!item.title && item.title.trim().toLowerCase() !== item.name.trim().toLowerCase()
  const borrowed = manageable ? null : inventoryOriginLabel(item.origin)
  const isInstance = !!item.parentId
  const run = (fn: (i: ResolvedInventoryItem) => void) => () => fn(item)
  // Only a character's own single object changes hands: the same rule `inventory_give` keeps.
  const givable = !!give && give.recipients.length > 0 && manageable && item.kind !== 'kit' && !item.isArchetype && !item.archivedAt

  return (
    <div
      className={`qt-card py-2 px-3 flex items-center gap-2 ${item.archivedAt ? 'opacity-60' : ''}`}
      data-testid="inventory-item-row"
    >
      {selection && manageable && (
        <input
          type="checkbox"
          className="qt-checkbox"
          checked={selection.selected}
          onChange={() => selection.onToggle(item)}
          aria-label={`Select ${label}`}
        />
      )}
      <InventoryGlyph item={item} />
      <div className="flex-1 min-w-0">
        <div className="text-sm qt-text truncate" title={label}>
          {label}
          {showName && <span className="qt-text-xs qt-text-secondary ml-1">({item.name})</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1 mt-0.5">
          {item.isArchetype && <span className="qt-badge qt-badge-primary">Archetype</span>}
          {isInstance && (
            <span className="qt-badge qt-badge-outline" title={item.parentMissing ? 'Its archetype could not be found' : undefined}>
              {item.parentMissing ? 'Instance (archetype missing)' : `Instance of ${item.parentName ?? 'an archetype'}`}
            </span>
          )}
          {item.kind === 'kit' && (
            <span className="qt-badge qt-badge-info">
              Kit{equip?.kitState ? ` · ${equip.kitState}` : ` · ${item.itemIds.length}`}
            </span>
          )}
          {equip?.equipped && <span className="qt-badge qt-badge-success">Equipped</span>}
          {item.equippedByDefault && !item.isArchetype && <span className="qt-badge qt-badge-secondary">Default</span>}
          {borrowed && <span className="qt-badge qt-badge-wardrobe-shared">{borrowed}</span>}
          {item.archivedAt && <span className="qt-badge qt-badge-secondary">archived</span>}
          {folderCrumb && (
            <span className="qt-text-xs qt-text-secondary" data-testid="inventory-folder-crumb">
              {folderCrumb}
            </span>
          )}
        </div>
      </div>

      {equip && !item.isArchetype && !item.archivedAt && (
        item.kind === 'kit' || !equip.equipped ? (
          <button type="button" className="qt-button-secondary qt-button-sm" disabled={!!selection} onClick={() => equip.onEquip(item)}>
            Equip
          </button>
        ) : (
          <button type="button" className="qt-button-ghost qt-button-sm" disabled={!!selection} onClick={() => equip.onUnequip(item)}>
            Unequip
          </button>
        )
      )}

      <ItemActionMenu
        disabled={!!selection}
        entries={[
          manageable && { key: 'edit', label: 'Edit', onSelect: run(actions.onEdit) },
          equip && item.kind === 'kit' && equip.kitState && equip.kitState !== 'none' && {
            key: 'unequip-kit',
            label: 'Unequip the kit',
            onSelect: run(equip.onUnequip),
          },
          givable && {
            key: 'give',
            label: 'Give to…',
            children: give.recipients.map((recipient) => ({
              key: `give-${recipient.id}`,
              label: recipient.name,
              onSelect: () => give.onGive(item, recipient),
            })),
          },
          item.isArchetype && !item.archivedAt && { key: 'instantiate', label: 'Instantiate…', onSelect: run(actions.onInstantiate) },
          manageable && isInstance && { key: 'detach', label: 'Detach from archetype…', onSelect: run(actions.onDetach) },
          manageable && item.canCopy && { key: 'duplicate', label: 'Duplicate', onSelect: run(actions.onDuplicate) },
          manageable && { key: 'move-to-folder', label: 'Move to folder…', onSelect: run(actions.onMoveToFolder) },
          manageable && item.canCopy && { key: 'copy-to-folder', label: 'Copy to folder…', onSelect: run(actions.onCopyToFolder) },
          manageable && { key: 'transfer-move', label: 'Move to another inventory…', onSelect: () => actions.onTransfer(item, 'move') },
          item.canCopy && { key: 'transfer-copy', label: 'Copy to another inventory…', onSelect: () => actions.onTransfer(item, 'copy') },
          manageable && { key: 'archive', label: item.archivedAt ? 'Restore' : 'Archive', onSelect: run(actions.onToggleArchived) },
          manageable && { key: 'delete', label: 'Delete', destructive: true, onSelect: run(actions.onDelete) },
        ]}
      />
    </div>
  )
}
