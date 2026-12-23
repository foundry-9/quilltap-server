'use client'

/**
 * "Move to folder…" / "Copy to folder…" for a tiered item browser — the
 * wardrobe's and the Inventory's: pick where in the items' own tier to file
 * them (or copies of them), file them, and say where they went.
 *
 * The picker is the shared `DestinationPickerDialog`; the kind's folders hook
 * and folder creator come in as a port and the filing call as `file`, so this file
 * holds what both kinds do the same — the subject line, the folder every item
 * already shares (disabled for a move), the busy state, the toast — and the
 * kind supplies its wording. A kind with one more question (the wardrobe's
 * outfit components) passes it as a `choice`: the picker keeps its value and
 * hands it to `file` alongside the folder. Filing never changes what anyone
 * can wear or carry.
 *
 * @module components/item-browser/ItemFolderPickerDialog
 */

import { useState, type ReactNode } from 'react'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import {
  filedMessage,
  filingFailure,
  filingSubject,
  sharedFolder,
  type FileableItem,
  type ItemFolderPickerWording,
} from '@/lib/folder-browser/item-filing'
import { DestinationPickerDialog } from './DestinationPickerDialog'
import type { ItemContainer } from './ItemControlDialogShell'

export type { FileableItem, ItemFolderPickerWording } from '@/lib/folder-browser/item-filing'

/** One more question the kind asks (the wardrobe's outfit components). */
export interface ItemFolderPickerChoice<C> {
  initial: C
  render: (value: C, onChange: (next: C) => void, working: boolean) => ReactNode
}

/** A kind's folder reads and folder creation, against a tier named per call. */
export interface ItemFolderPort {
  /** The kind's folders hook (stable: a module-level hook, never inline). */
  useFolders: (container: ItemContainer | null) => { folders: ReadonlyArray<{ path: string }>; loading: boolean }
  createFolder: (container: ItemContainer, path: string) => Promise<{ path: string }>
  creating: boolean
}

export interface ItemFolderPickerDialogProps<T extends FileableItem, C> {
  mode: 'move' | 'copy'
  items: readonly T[]
  /** The tier the items live in — the only one whose folders are offered. */
  container: ItemContainer
  port: ItemFolderPort
  /** File the items; answers the filed rows (their folder names the toast). */
  file: (folder: string, choice: C | undefined) => Promise<ReadonlyArray<{ folder?: string | null }>>
  wording: ItemFolderPickerWording
  choice?: ItemFolderPickerChoice<C>
  onClose: () => void
  /** After a successful filing, before the picker closes (leave select mode). */
  onFiled?: () => void
}


export function ItemFolderPickerDialog<T extends FileableItem, C = never>({
  mode,
  items,
  container,
  port,
  file,
  wording,
  choice,
  onClose,
  onFiled,
}: ItemFolderPickerDialogProps<T, C>) {
  const { folders, loading } = port.useFolders(container)
  const [working, setWorking] = useState(false)
  const [choiceValue, setChoiceValue] = useState<C | undefined>(choice?.initial)

  const currentFolder = sharedFolder(items)
  const subject = filingSubject(items, wording.noun)

  const submit = async (folder: string): Promise<void> => {
    setWorking(true)
    try {
      const filed = await file(folder, choice ? choiceValue : undefined)
      showSuccessToast(filedMessage(mode, items, folder, filed, wording))
      onFiled?.()
      onClose()
    } catch (error) {
      showErrorToast(wording.describeError(error, filingFailure(mode, wording)))
    } finally {
      setWorking(false)
    }
  }

  return (
    <DestinationPickerDialog
      isOpen
      mode={mode}
      subject={subject}
      folders={folders}
      loading={loading}
      rootLabel={wording.rootLabel}
      onCreateFolder={(path) => port.createFolder(container, path)}
      creating={port.creating}
      currentFolder={currentFolder}
      working={working}
      note={mode === 'copy' ? wording.copyNote : wording.moveNote}
      onClose={onClose}
      onSubmit={submit}
    >
      {choice && choiceValue !== undefined && (
        <div className="mt-3">{choice.render(choiceValue, setChoiceValue, working)}</div>
      )}
    </DestinationPickerDialog>
  )
}
