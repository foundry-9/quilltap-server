'use client'

/**
 * The Disguises browser — one shelf's disguises as a small file manager, laid
 * out like the Atlas's (and built from the same `components/item-browser`
 * pieces): a search box over names, aliases and identities, *Show archived*,
 * the breadcrumb and folder rows, select mode with *Move / Copy to folder…*,
 * and the rows themselves. The view state and layout are the shared
 * `useFolderBrowserState` / `FolderBrowserShell`; this file adds the
 * Disguises' rows and wording.
 *
 * Folders are the operator's filing (a disguise's folder is its path under
 * `Disguises/`); they never change who may wear what.
 *
 * @module components/disguises/DisguisesBrowser
 */

import { useCallback, useMemo, useState } from 'react'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import { encodeDisguiseContainer, type DisguiseContainer } from '@/lib/disguises/container'
import { folderCrumb } from '@/lib/disguises/folders'
import { OWN_TIER } from '@/lib/folder-browser/view'
import { compareTitles } from '@/lib/utils/title-sort'
import { useDisguiseFolders } from '@/lib/hooks/use-disguises'
import { ItemFolderPickerDialog, type ItemFolderPickerWording } from '@/components/item-browser/ItemFolderPickerDialog'
import { FolderBrowserShell } from '@/components/item-browser/FolderBrowserShell'
import { useFolderBrowserState, useItemFolderHandlers } from '@/components/item-browser/useFolderBrowserState'
import type { DisguiseListData } from './hooks/useDisguiseListData'
import type { DisguiseActions } from './hooks/useDisguiseActions'
import { describeDisguiseRefusal } from './hooks/useDisguiseActions'
import { DisguiseRow } from './disguise-row'

export interface DisguisesBrowserProps {
  container: DisguiseContainer | null
  data: DisguiseListData
  actions: DisguiseActions
  showArchived: boolean
  onShowArchivedChange: (next: boolean) => void
  /** Cap the list's height (the dialog) instead of letting it grow (a card). */
  scrollList?: boolean
}

const DISGUISE_PICKER_WORDING: ItemFolderPickerWording = {
  rootLabel: 'Disguises (top level)',
  noun: 'disguise',
  rootPhrase: 'the front of the shelf',
  rests: ['hangs', 'hang'],
  moveNote: 'Folders are for your browsing; who may wear a disguise stays exactly as it was.',
  copyNote: 'Each copy is a new disguise of its own, under a fresh name.',
  describeError: describeDisguiseRefusal,
}

/** Every term a disguise answers to, and who it claims to be, for the search box. */
function haystackOf(disguise: DisguiseWithOrigin): string {
  return [disguise.name, ...(disguise.aliases ?? []), disguise.identity ?? ''].join(' ').toLowerCase()
}

export function DisguisesBrowser({
  container,
  data,
  actions,
  showArchived,
  onShowArchivedChange,
  scrollList = true,
}: DisguisesBrowserProps) {
  const { disguises, loading, canManage } = data
  const [search, setSearch] = useState('')
  const searching = search.trim().length > 0

  const { folders: tree } = useDisguiseFolders(container)
  const tierOf = useCallback(() => OWN_TIER, [])

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return disguises
      .filter((disguise) => !term || haystackOf(disguise).includes(term))
      .sort((a, b) => compareTitles(a.name, b.name))
  }, [disguises, search])

  const state = useFolderBrowserState({
    containerKey: container ? encodeDisguiseContainer(container) : '',
    items: disguises,
    filtered,
    tree,
    tierOf,
    characterView: false,
    showShared: false,
    searching,
  })
  const { inOwnTier, currentFolder, selectMode, selectedIds, setSelectMode } = state
  const picker = actions.folderPicker

  const folderHandlers = useItemFolderHandlers({
    state,
    ops: container
      ? {
          create: (path) => actions.mutations.createFolder(container, path),
          rename: (path, name) => actions.mutations.renameFolder(container, path, name),
          remove: (path) => actions.mutations.deleteFolder(container, path),
        }
      : null,
    wording: {
      noun: 'disguise',
      rootPhrase: 'the front of the shelf',
      created: (name) => `The folder "${name}" is hung on the shelf`,
      movedUp: (count) => `Folder removed; ${count} moved up`,
    },
    confirm: actions.requestConfirmation,
    describeError: describeDisguiseRefusal,
  })

  const rowActions = {
    onEdit: actions.openEditor,
    onDuplicate: (disguise: DisguiseWithOrigin) => void actions.duplicate(disguise),
    onMoveToFolder: (disguise: DisguiseWithOrigin) => actions.openFolderPicker([disguise], 'move'),
    onCopyToFolder: (disguise: DisguiseWithOrigin) => actions.openFolderPicker([disguise], 'copy'),
    onTransfer: actions.openTransfer,
    onToggleArchived: (disguise: DisguiseWithOrigin) => void actions.toggleArchived(disguise),
    onDelete: (disguise: DisguiseWithOrigin) => void actions.remove(disguise),
    onOpenImage: actions.openImage,
  }

  const createFolder = inOwnTier ? currentFolder : ''

  return (
    <FolderBrowserShell
      state={state}
      hasContainer={container !== null}
      loading={loading}
      testIdPrefix="disguises"
      rootLabel="Disguises"
      countNoun="disguise"
      scrollList={scrollList}
      folderHandlers={folderHandlers}
      text={{
        noContainer: 'Select a shelf to browse.',
        folderEmpty: 'Not so much as a false moustache on this shelf yet.',
        noMatch: 'No disguise answers to that.',
      }}
      filters={(
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search the disguises…"
          className="qt-input qt-input-sm"
          aria-label="Search the disguises by name, alias or identity"
        />
      )}
      toggles={{
        archived: { checked: showArchived, onChange: onShowArchivedChange },
      }}
      renderItem={(disguise) => (
        <DisguiseRow
          key={disguise.id}
          disguise={disguise}
          manageable={canManage(disguise)}
          actions={rowActions}
          selection={selectMode ? { selected: selectedIds.has(disguise.id), onToggle: state.toggleSelected } : undefined}
          folderCrumb={searching && disguise.folder ? folderCrumb(disguise.folder) : null}
        />
      )}
      folderFiling={{ open: actions.openFolderPicker }}
      footer={(
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="qt-button-primary qt-button-sm" disabled={!container} onClick={() => actions.openCreate(createFolder)}>
            + New Disguise
          </button>
          <button
            type="button"
            className="qt-button-secondary qt-button-sm"
            disabled={!container}
            onClick={() => actions.openCopyFromCharacter(createFolder)}
          >
            Copy from a Character…
          </button>
        </div>
      )}
    >
      {picker && (
        <ItemFolderPickerDialog
          mode={picker.mode}
          items={picker.items}
          container={actions.addressOf(picker.items[0])}
          port={{ useFolders: useDisguiseFolders, createFolder: actions.mutations.createFolder, creating: actions.mutations.pending }}
          wording={DISGUISE_PICKER_WORDING}
          file={(folder) =>
            actions.mutations.fileItems(picker.mode, actions.addressOf(picker.items[0]), picker.items.map((i) => i.id), folder)
          }
          onFiled={() => setSelectMode(false)}
          onClose={actions.closeFolderPicker}
        />
      )}
    </FolderBrowserShell>
  )
}
