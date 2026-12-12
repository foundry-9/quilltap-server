'use client'

/**
 * The Disguises browser's row actions and the overlays they open: the
 * editor, the folder picker, the cross-shelf transfer and a row's portrait
 * full screen (the shared `useItemOverlays`), the *Copy from a Character…*
 * dialog, plus archive, duplicate and delete. Every confirmation goes through
 * `requestConfirmation` so the dialog that hosts the browser can keep itself
 * open while one is up.
 *
 * Deleting a disguise deletes the letters waiting for it, so the confirmation
 * counts them first.
 *
 * @module components/disguises/hooks/useDisguiseActions
 */

import { useCallback, useMemo, useState } from 'react'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import { GENERAL_DISGUISE_CONTAINER, containerOfDisguiseOrigin, type DisguiseContainer } from '@/lib/disguises/container'
import { DisguiseRequestError, fetchHeldMail, useDisguiseMutations } from '@/lib/hooks/use-disguises'
import { useItemOverlays } from '@/components/item-browser/useItemOverlays'
import { describeItemRefusal } from '@/components/item-browser/item-tier'
import type { ConfirmFn } from '@/lib/alert'

export type DisguiseEditorState =
  | { kind: 'create'; folder: string }
  | { kind: 'edit'; disguise: DisguiseWithOrigin }

export interface DisguiseActionsOptions {
  /** The shelf being browsed. */
  container: DisguiseContainer | null
  requestConfirmation: ConfirmFn
  requestAlert: (message: string, buttons?: string[]) => Promise<string | undefined>
}

/** The words for a refusal the server answered with a code. */
export function describeDisguiseRefusal(error: unknown, fallback: string): string {
  return describeItemRefusal(error, fallback, {
    RequestError: DisguiseRequestError,
    nameTaken: (name) => `A disguise called "${name}" already hangs on this shelf. Choose another name for the newcomer.`,
  })
}

/** The delete confirmation, with the letters that would go with it. */
export function deleteDisguiseMessage(name: string, waiting: number | null): string {
  const base = `Burn "${name}" for good? Its portraits go with it, and the face can never be worn again.`
  if (waiting === null) return `${base} Any letters waiting for it would be destroyed unread.`
  if (waiting === 0) return `${base} No letters are waiting for it.`
  return `${base} ${waiting === 1 ? 'One letter is' : `${waiting} letters are`} waiting for it, and will be destroyed unread.`
}

export function useDisguiseActions({ container, requestConfirmation, requestAlert }: DisguiseActionsOptions) {
  const mutations = useDisguiseMutations()
  /** *Copy from a Character…*, open on the folder the copy will be filed in. */
  const [copyFromCharacter, setCopyFromCharacter] = useState<{ folder: string } | null>(null)
  const overlays = useItemOverlays<DisguiseWithOrigin, DisguiseEditorState>(copyFromCharacter !== null)
  const { openEditorWith, openImageView } = overlays

  /** The shelf a disguise lives on. */
  const addressOf = useCallback(
    (disguise: DisguiseWithOrigin): DisguiseContainer =>
      containerOfDisguiseOrigin(disguise.origin, container ?? GENERAL_DISGUISE_CONTAINER),
    [container],
  )

  /** Open a row's current portrait full screen. */
  const openImage = useCallback(
    (disguise: DisguiseWithOrigin) => {
      if (disguise.imageFileId) openImageView({ item: disguise, container: addressOf(disguise) })
    },
    [addressOf, openImageView],
  )

  const remove = useCallback(
    async (disguise: DisguiseWithOrigin) => {
      const shelf = addressOf(disguise)
      try {
        // Count the waiting letters; a failed count still lets the operator decide.
        const waiting = await fetchHeldMail(shelf, disguise.id).then(
          (letters) => letters.length,
          () => null,
        )
        const confirmed = await requestConfirmation({
          body: deleteDisguiseMessage(disguise.name, waiting),
          confirmLabel: 'Delete disguise',
          tone: 'danger',
        })
        if (!confirmed) return
        await mutations.remove(shelf, disguise.id)
        showSuccessToast(`"${disguise.name}" has gone up the chimney`)
      } catch (error) {
        showErrorToast(describeDisguiseRefusal(error, 'The disguise would not be deleted'))
      }
    },
    [requestConfirmation, mutations, addressOf],
  )

  const toggleArchived = useCallback(
    async (disguise: DisguiseWithOrigin) => {
      try {
        await mutations.update(addressOf(disguise), disguise.id, { archived: !disguise.archivedAt })
        showSuccessToast(disguise.archivedAt ? `"${disguise.name}" is back on the shelf` : `"${disguise.name}" is packed away`)
      } catch (error) {
        showErrorToast(describeDisguiseRefusal(error, 'The disguise would not change'))
      }
    },
    [mutations, addressOf],
  )

  const duplicate = useCallback(
    async (disguise: DisguiseWithOrigin) => {
      try {
        const copy = await mutations.duplicate(addressOf(disguise), disguise.id)
        showSuccessToast(`"${copy.name}" hangs beside the original`)
      } catch (error) {
        showErrorToast(describeDisguiseRefusal(error, 'The disguise would not be duplicated'))
      }
    },
    [mutations, addressOf],
  )

  return useMemo(
    () => ({
      ...overlays,
      openImage,
      mutations,
      addressOf,
      requestConfirmation,
      requestAlert,
      openCreate: (folder = '') => openEditorWith({ kind: 'create', folder }),
      openEditor: (disguise: DisguiseWithOrigin) => openEditorWith({ kind: 'edit', disguise }),
      copyFromCharacter,
      openCopyFromCharacter: (folder = '') => setCopyFromCharacter({ folder }),
      closeCopyFromCharacter: () => setCopyFromCharacter(null),
      /** A copy was made: close the picker and open the new disguise in the editor. */
      openCopied: (disguise: DisguiseWithOrigin) => {
        setCopyFromCharacter(null)
        openEditorWith({ kind: 'edit', disguise })
      },
      remove,
      toggleArchived,
      duplicate,
    }),
    [overlays, copyFromCharacter, openImage, openEditorWith, mutations, addressOf, requestConfirmation, requestAlert, remove, toggleArchived, duplicate],
  )
}

export type DisguiseActions = ReturnType<typeof useDisguiseActions>
