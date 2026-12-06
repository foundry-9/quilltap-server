'use client'

/**
 * Move or copy one disguise to another shelf — a character's vault, a group's
 * or project's store, or Quilltap General. A move keeps the disguise's id; a
 * copy is a new disguise. The folder path and the portraits come along. The
 * dialog's chrome is the shared `ItemTransferDialog`.
 *
 * @module components/disguises/DisguiseTransferDialog
 */

import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import { GENERAL_DISGUISE_NAME, type DisguiseContainer } from '@/lib/disguises/container'
import type { ContainerCatalogue } from '@/lib/hooks/use-container-catalogue'
import { ItemTransferDialog } from '@/components/item-browser/ItemTransferDialog'
import type { DisguiseActions } from './hooks/useDisguiseActions'
import { describeDisguiseRefusal } from './hooks/useDisguiseActions'

interface DisguiseTransferDialogProps {
  disguise: DisguiseWithOrigin
  mode: 'move' | 'copy'
  from: DisguiseContainer
  catalogue: Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>
  actions: Pick<DisguiseActions, 'mutations'>
  onClose: () => void
}

export function DisguiseTransferDialog({ disguise, mode, from, catalogue, actions, onClose }: DisguiseTransferDialogProps) {
  return (
    <ItemTransferDialog
      mode={mode}
      from={from}
      catalogue={catalogue}
      wording={{
        title: (verb) => `${verb} "${disguise.name}" to another shelf`,
        selectId: 'disguise-transfer-target',
        generalName: GENERAL_DISGUISE_NAME,
        placeholder: 'Choose a shelf',
        done: (m) => (m === 'move' ? `"${disguise.name}" has changed lodgings` : `A second "${disguise.name}" is being run up`),
        describeError: describeDisguiseRefusal,
        failed: (m) => `The disguise would not ${m}`,
      }}
      note={
        mode === 'move'
          ? 'The disguise keeps its identity, its portraits and any letters waiting for it; its folder comes along. Only characters who can reach the new shelf may be given it from now on.'
          : 'The copy is a new disguise with its own identity and copies of the portraits, filed in the same folder at the destination. Letters waiting for the original stay with the original.'
      }
      transfer={(to) => actions.mutations.transfer({ action: mode, disguiseId: disguise.id, from, to })}
      onClose={onClose}
    />
  )
}
