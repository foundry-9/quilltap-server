'use client'

/**
 * Disguise Row — one disguise in the Disguises browser: the shared
 * `NamedItemRow`, bound to a disguise. The detail line is the identity; the
 * portrait's placeholder is the mask; the tier is "another shelf"; and a
 * disguise with no body to draw says so in a chip.
 *
 * @module components/disguises/disguise-row
 */

import { NamedItemRow, type NamedItemRowActions, type NamedItemRowFamily } from '@/components/item-browser/NamedItemRow'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import { disguiseOriginLabel } from '@/lib/disguises/container'

export type DisguiseRowActions = NamedItemRowActions<DisguiseWithOrigin>

interface DisguiseRowProps {
  disguise: DisguiseWithOrigin
  /** The disguise lives on the shelf being browsed. */
  manageable: boolean
  actions: DisguiseRowActions
  selection?: { selected: boolean; onToggle: (disguise: DisguiseWithOrigin) => void }
  /** A search hit's folder. */
  folderCrumb?: string | null
}

const DISGUISE_ROW: NamedItemRowFamily = {
  rowTestId: 'disguise-row',
  folderCrumbTestId: 'disguise-folder-crumb',
  openTestId: 'disguise-portrait-open',
  pictureNoun: 'portrait',
  placeholderIcon: 'mask',
  tierNoun: 'shelf',
}

export function DisguiseRow({ disguise, manageable, actions, selection, folderCrumb }: DisguiseRowProps) {
  return (
    <NamedItemRow
      item={disguise}
      family={DISGUISE_ROW}
      manageable={manageable}
      actions={actions}
      selection={selection}
      folderCrumb={folderCrumb}
      detail={disguise.identity}
      borrowedLabel={manageable ? null : disguiseOriginLabel(disguise.origin)}
      extraChips={disguise.humanoid ? null : <span className="qt-badge qt-badge-secondary">no body to draw</span>}
    />
  )
}
