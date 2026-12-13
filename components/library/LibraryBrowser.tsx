'use client'

/**
 * The Library browser: every screen that browses stored files is this
 * component handed a view (`lib/library/views.ts`) — Files, a project's
 * store (the project page's Files card and its Browse All), the Scriptorium's
 * store page, My Photos, a character's Photo Album and Avatar Rolls, and the
 * pickers (Document Mode's, the attachment picker's, `LibraryPickerModal`).
 * The view says where the files come from (`useLibrarySource` reads them),
 * the layout before the user picks one and the key that choice is remembered
 * under, whether it shows pictures only, and which actions it offers.
 *
 * Files are browsed the way the wardrobe and the Inventory are: the shared
 * `FolderBrowserShell` (breadcrumb, folder rows, select mode, New folder),
 * with a `DocumentRow` per file and a ⋮ menu on every file and folder. A
 * *Pictures* layout lays the same folder out as large tiles instead
 * (`DocumentTile`). A view rooted at a folder (a character's album at
 * `photos/`) never shows what is above it. A flat source (My Photos'
 * roll-up, Avatar Rolls) lists files from several stores with no folders;
 * each file's menu is gated by its own store's capabilities.
 *
 * Files open read-only in `DocumentViewerModal`, or, in a picture view, a
 * picture opens in `ImageDetailModal`; Move / Copy / Hard link go through
 * `DocumentDestinationDialog`. What each row offers comes from
 * `documentFileActions` / `documentFolderActions`, gated by the store's
 * capabilities and then by the view's `actions`, plus the picture views' own
 * (Set as avatar, Keep in the photo album). A delete asks first, then goes
 * through the source's delete door, every one of which is `deleteStoredFile`
 * on the server: a file still in use comes back with its uses, which a
 * second confirmation lists before the file is taken out of them and
 * deleted. Deleting a folder deletes what is inside it, after a confirmation
 * that says so.
 *
 * @module components/library/LibraryBrowser
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { FolderBrowserShell } from '@/components/item-browser/FolderBrowserShell'
import { pluralize, useFolderBrowserState, useItemFolderHandlers, type ItemFolderOps } from '@/components/item-browser/useFolderBrowserState'
import { useWorkspaceOptional } from '@/components/providers/workspace-provider'
import ImageDetailModal from '@/components/images/ImageDetailModal'
import { PhotoDetailModal } from './PhotoDetailModal'
import { OWN_TIER, type FolderRowView } from '@/lib/folder-browser/view'
import {
  canLinkBetween,
  capabilitiesOf,
  documentFileActions,
  documentFolderActions,
  documentPreviewKind,
  type BrowserAction,
  type BrowserStore,
} from '@/lib/folder-browser/document-actions'
import {
  isPictureView,
  storeRefKind,
  viewAllows,
  type LibraryActionId,
  type LibraryItemAction,
  type LibraryView,
} from '@/lib/library/views'
import { folderName, isUnderFolder, joinFolder, parentFolder, rebaseFolder } from '@/lib/mount-index/item-folders'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { showConfirmation } from '@/lib/alert'
import { showErrorToast, showInfoToast, showSuccessToast } from '@/lib/toast'
import { findStoredCopies } from '@/lib/library/stored-copies'
import { useShare } from '@/hooks/useShare'
import { formatBytes } from '@/lib/utils/format-bytes'
import type { DocMountLinkLocation } from '@/lib/schemas/mount-index.types'
import type { DestinationMode } from '@/components/item-browser/DestinationPickerDialog'
import { buildMountFileRawUrl } from '@/components/files/mountBlobUrl'
import { useLibrarySource, type LibraryEntry, type LibrarySourceState } from './useLibrarySource'
import { useRememberedLayout } from './layout-memory'
import { DocumentRow } from './DocumentRow'
import { DocumentTile } from './DocumentTile'
import { DocumentViewerModal, documentShareRequest, downloadDocument } from './DocumentViewer'
import { DocumentDestinationDialog, useStoreCatalogue, type DocumentDestination } from './DocumentDestinationDialog'
import { DocumentDescriptionDialog, DocumentLinksDialog } from './DocumentFileDialogs'
import { deleteStoredFileRequest } from './stored-file-delete'

export interface LibraryBrowserProps {
  view: LibraryView
  /** Open another store (a "where else" location there). Absent, those locations are named only. */
  onOpenStore?: (mountPointId: string) => void
  /** Cap the list's height (a dialog) instead of letting it grow with the page. */
  scrollList?: boolean
  /**
   * Pick mode (the pickers): opening a file hands it here instead of showing
   * it in the viewer. The ⋮ menus stay, so housekeeping can be done without
   * leaving the picker.
   */
  onPickFile?: (entry: LibraryEntry) => void
  /** More footer buttons, given the folder being browsed (the picker's New document here). */
  footerActions?: (currentFolder: string) => ReactNode
  /** Told when a picture here became the character's avatar (the page re-reads the character). */
  onAvatarChange?: () => void
}

type Transfer =
  | { kind: 'files'; mode: DestinationMode; entries: LibraryEntry[] }
  | { kind: 'folder'; mode: Exclude<DestinationMode, 'link'>; path: string }

const tierOf = () => OWN_TIER

/** How long a typed search waits before the roll-up asks the server. */
const SEARCH_DEBOUNCE_MS = 350

/** What a view whose store must be looked up says while it is, and when it cannot be found. */
const STORE_NOTICES: Record<'uploads' | 'project' | 'character', { resolving: string; unreachable: string; missing: string }> = {
  uploads: {
    resolving: 'Fetching Quilltap Uploads…',
    unreachable: 'Quilltap Uploads could not be reached just now.',
    missing: 'Quilltap Uploads has not been built yet. A restart of Quilltap ought to raise it.',
  },
  project: {
    resolving: 'Finding the project\'s shelves…',
    unreachable: 'The project’s document store could not be reached just now.',
    missing: 'This project has no document store of its own.',
  },
  character: {
    resolving: 'Finding the character’s vault…',
    unreachable: 'The character’s vault could not be reached just now.',
    missing: 'This character has no vault yet, so there is no album to show. Save any of their particulars once to provision one.',
  },
}

/** The line shown in the browser's place while its store is looked up or missing; null once there is something to browse. */
function storeNotice(view: LibraryView, source: LibrarySourceState): string | null {
  if (view.source.kind !== 'store') return null
  const kind = storeRefKind(view.source.store)
  if (kind === 'id') return null
  const notices = STORE_NOTICES[kind]
  if (source.resolving) return notices.resolving
  if (source.unreachable) return notices.unreachable
  if (!source.storeId) return notices.missing
  return null
}

/** The words a view uses where the store browser's are not right. */
function viewWording(view: LibraryView): { root: string | null; search: string; empty: string } {
  const rollup = view.source.kind === 'photo-albums' && !view.source.album
  switch (view.id) {
    case 'photos':
      return {
        root: rollup ? 'My Photos' : null,
        search: rollup ? 'Search by prompt, caption, scene, or tag…' : 'Search this album…',
        empty: rollup
          ? 'Nothing pinned to the wall yet. Save an image from any chat with Save image and it appears here.'
          : 'Nothing filed in this album yet.',
      }
    case 'character-album':
      return { root: 'Photo Album', search: 'Search this album…', empty: 'No photos in the album yet.' }
    case 'avatar-rolls':
      return { root: 'Avatar Rolls', search: 'Search the avatar rolls…', empty: 'No avatar rolls yet.' }
    default:
      return { root: null, search: 'Search this store…', empty: '' }
  }
}

export function LibraryBrowser({ view, ...props }: LibraryBrowserProps) {
  const [query, setQuery] = useState('')
  const [serverQuery, setServerQuery] = useState('')
  useEffect(() => {
    const handle = setTimeout(() => setServerQuery(query.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(handle)
  }, [query])
  const source = useLibrarySource(view, { search: serverQuery })
  const notice = storeNotice(view, source)
  if (notice !== null) {
    return <p className="qt-text-small qt-text-muted p-4">{notice}</p>
  }
  return (
    <LibraryListing
      key={source.storeId ?? view.id}
      view={view}
      source={source}
      query={query}
      setQuery={setQuery}
      {...props}
    />
  )
}

interface LibraryListingProps extends Omit<LibraryBrowserProps, 'view'> {
  view: LibraryView
  source: LibrarySourceState
  query: string
  setQuery: (query: string) => void
}

/** One resolved source, browsed through the view. */
function LibraryListing({
  view,
  source,
  query,
  setQuery,
  onOpenStore,
  scrollList = false,
  onPickFile,
  footerActions,
  onAvatarChange,
}: LibraryListingProps) {
  const router = useRouter()
  const workspace = useWorkspaceOptional()
  const { store, storeLoading, tree, listingLoading, ops, opsFor, root } = source
  const storeId = source.storeId ?? ''
  const flat = source.kind === 'flat'
  const serverSearch = view.source.kind === 'photo-albums' && !view.source.album
  const pictures = isPictureView(view)
  const wording = viewWording(view)
  const catalogue = useStoreCatalogue(true)
  const caps = capabilitiesOf(store)
  const allows = (action: LibraryActionId): boolean => viewAllows(view, action)

  const [layout, setLayout] = useRememberedLayout(view.layoutKey, view.layout)
  const [viewing, setViewing] = useState<LibraryEntry | null>(null)
  const [viewingPicture, setViewingPicture] = useState<LibraryEntry | null>(null)
  const [linksOf, setLinksOf] = useState<{ storeId: string; path: string } | null>(null)
  const [describing, setDescribing] = useState<LibraryEntry | null>(null)
  const [transfer, setTransfer] = useState<Transfer | null>(null)
  const [working, setWorking] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  /** A path relative to the view's root, as the store knows it. */
  const toStorePath = useCallback((path: string) => joinFolder(root, path), [root])

  const entries = useMemo(
    () => (view.imagesOnly ? source.entries.filter((e) => documentPreviewKind(e) === 'image') : source.entries),
    [source.entries, view.imagesOnly],
  )
  const searching = query.trim() !== ''
  const sorted = useMemo(
    // A flat source keeps the order it was read in (newest first, or the search's relevance).
    () =>
      flat ? entries : [...entries].sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' })),
    [entries, flat],
  )
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q || serverSearch) return sorted
    return sorted.filter((e) => e.relativePath.toLowerCase().includes(q))
  }, [sorted, query, serverSearch])

  const state = useFolderBrowserState({
    containerKey: storeId || view.id,
    items: sorted,
    filtered,
    tree,
    tierOf,
    characterView: false,
    showShared: false,
    searching,
  })
  const { currentFolder, navigate, selectedItems, setSelectMode } = state

  const folderOps = useMemo<ItemFolderOps>(
    () => ({
      create: async (path) => {
        const made = await ops.createFolder(toStorePath(path))
        return { ...made, path }
      },
      rename: async (path, name) => {
        const moved = await ops.renameFolder(toStorePath(path), name)
        return { ...moved, path: joinFolder(parentFolder(path), name) }
      },
      remove: async (path) => {
        await ops.deleteFolder(toStorePath(path))
        return { movedItems: 0 }
      },
    }),
    [ops, toStorePath],
  )
  const folderHandlers = useItemFolderHandlers({
    state,
    ops: store && !flat ? folderOps : null,
    wording: {
      noun: 'file',
      rootPhrase: 'the top of the store',
      created: (name) => `Folder "${name}" made`,
      movedUp: (count) => `${count} removed`,
      deleteMessage: ({ name, count }) =>
        count > 0
          ? `Delete the folder "${name}" and the ${pluralize(count, 'file')} inside it? They go for good.`
          : `Remove the folder "${name}"?`,
    },
    confirm: showConfirmation,
    describeError: apiErrorMessage,
  })

  const share = useShare()
  const catalogueStores = catalogue.data
  /** The store a file is in: the browsed store, or (a flat source) the file's own. */
  const storeOf = useCallback(
    (entry: LibraryEntry): BrowserStore | null =>
      flat ? (catalogueStores ?? []).find((s) => s.id === entry.mountPointId) ?? null : store,
    [flat, catalogueStores, store],
  )
  const linkTargetsFrom = useCallback(
    (from: BrowserStore | null) => Boolean(from) && (catalogueStores ?? []).some((s) => canLinkBetween(from!, s)),
    [catalogueStores],
  )

  const openInWorkbench = useCallback(
    (mountPointId: string, relativePath: string) => {
      if (workspace) {
        workspace.openTab('custom-tools', { mountPointId, path: relativePath })
        return
      }
      const search = new URLSearchParams({ mount: mountPointId, path: relativePath })
      router.push(`/custom-tools?${search.toString()}`)
    },
    [workspace, router],
  )

  const renameFile = async (entry: LibraryEntry, name: string): Promise<boolean> => {
    try {
      await opsFor(entry.mountPointId).renameFile(entry.relativePath, joinFolder(parentFolder(entry.relativePath), name))
      showSuccessToast(`Renamed to "${name}"`)
      return true
    } catch (error) {
      showErrorToast(apiErrorMessage(error, 'The file would not be renamed'))
      return false
    }
  }

  const deleteFiles = async (targets: LibraryEntry[]): Promise<void> => {
    const shownIn = targets.length === 1 ? (targets[0].roll?.usedInChatCount ?? 0) : 0
    const message =
      targets.length === 1
        ? `Delete "${targets[0].fileName}"? It goes for good, and links to it elsewhere will find nothing.${
            shownIn > 0 ? ` It is the avatar shown in ${pluralize(shownIn, 'conversation')}; the next sitting there is drawn afresh.` : ''
          }${targets[0].roll?.inAlbum ? ' The copy kept in the photo album stays.' : ''}`
        : `Delete ${pluralize(targets.length, 'file')}? They go for good.`
    const confirmed = await showConfirmation({
      body: message,
      confirmLabel: targets.length === 1 ? 'Delete file' : `Delete ${pluralize(targets.length, 'file')}`,
      tone: 'danger',
    })
    if (!confirmed) return
    let done = 0
    const touched = new Set<string>()
    for (const entry of targets) {
      try {
        // A file still in use comes back with its uses; this asks again, listing them.
        if ((await deleteStoredFileRequest(source.deleteUrl(entry), entry.fileName)) === 'deleted') {
          done++
          touched.add(entry.mountPointId)
        }
      } catch (error) {
        showErrorToast(`${entry.fileName}: ${apiErrorMessage(error, 'would not be deleted')}`)
      }
    }
    await source.settle(...Array.from(touched))
    if (done > 0) {
      showSuccessToast(`${pluralize(done, 'file')} deleted`)
      if (targets.some((t) => t.id === viewingPicture?.id)) setViewingPicture(null)
    }
    setSelectMode(false)
  }

  const setAsAvatar = async (entry: LibraryEntry): Promise<void> => {
    try {
      await source.setAvatar(entry)
      showSuccessToast('Avatar updated!')
      onAvatarChange?.()
    } catch (error) {
      showErrorToast(apiErrorMessage(error, 'The avatar could not be set'))
    }
  }

  const keepInAlbum = async (entry: LibraryEntry): Promise<void> => {
    try {
      const { alreadyInAlbum } = await source.keepInAlbum(entry)
      showSuccessToast(alreadyInAlbum ? 'Already in the album' : 'Kept in the photo album')
    } catch (error) {
      showErrorToast(apiErrorMessage(error, 'The picture could not be kept in the album'))
    }
  }

  /**
   * What a file's ⋮ menu offers: what its store allows (before the store's
   * record arrives, only what needs no capability), the picture views' own
   * actions, narrowed to what the view offers.
   */
  const fileActions = (entry: LibraryEntry): LibraryItemAction[] => {
    const canShare = share.canShareFile(entry.fileName, entry.originalMimeType)
    const from = storeOf(entry)
    // A flat source does not know how its file is kept; its store does.
    const file = flat && from ? { ...entry, source: from.mountType === 'database' ? ('database' as const) : ('filesystem' as const) } : entry
    const offered: BrowserAction[] = from
      ? documentFileActions(from, file, { linkTargets: linkTargetsFrom(from), share: canShare })
      : canShare
        ? ['open', 'download', 'share']
        : ['open', 'download']
    const extra: LibraryItemAction[] = []
    if (source.characterId && documentPreviewKind(entry) === 'image') extra.push('set-avatar')
    if (entry.roll && !entry.roll.inAlbum) extra.push('keep-in-album')
    const [open, ...rest] = offered
    return [open, ...extra, ...rest].filter(allows)
  }

  const onAction = (action: LibraryItemAction, entry: LibraryEntry): void => {
    switch (action) {
      case 'open':
        if (onPickFile) onPickFile(entry)
        else if (pictures && documentPreviewKind(entry) === 'image') setViewingPicture(entry)
        else setViewing(entry)
        return
      case 'set-avatar':
        void setAsAvatar(entry)
        return
      case 'keep-in-album':
        void keepInAlbum(entry)
        return
      case 'move':
      case 'copy':
      case 'link':
        setTransfer({ kind: 'files', mode: action, entries: [entry] })
        return
      case 'show-links':
        setLinksOf({ storeId: entry.mountPointId, path: entry.relativePath })
        return
      case 'unlink':
        void opsFor(entry.mountPointId)
          .unlinkFile(entry.relativePath)
          .then(() => showSuccessToast(`"${entry.fileName}" goes its own way now`))
          .catch((error) => showErrorToast(apiErrorMessage(error, 'The file would not be unlinked')))
        return
      case 'describe':
        setDescribing(entry)
        return
      case 'workbench':
        openInWorkbench(entry.mountPointId, entry.relativePath)
        return
      case 'download':
        void downloadDocument(entry)
        return
      case 'share':
        // No source element: the ⋮ menu has closed, so the sheet opens at the pointer.
        void share.shareFile(documentShareRequest(entry))
        return
      case 'delete':
        void deleteFiles([entry])
        return
      default:
        return
    }
  }

  const submitTransfer = async (dest: DocumentDestination): Promise<void> => {
    if (!transfer) return
    setWorking(true)
    try {
      if (transfer.kind === 'folder') {
        const target = { mountPointId: dest.mountPointId, path: joinFolder(dest.folder, folderName(transfer.path)) }
        try {
          await (transfer.mode === 'move' ? ops.moveFolder : ops.copyFolder)(toStorePath(transfer.path), target)
          showSuccessToast(`Folder "${folderName(transfer.path)}" ${transfer.mode === 'move' ? 'moved' : 'copied'}`)
          setTransfer(null)
        } catch (error) {
          showErrorToast(apiErrorMessage(error, `The folder would not be ${transfer.mode === 'move' ? 'moved' : 'copied'}`))
        }
        return
      }
      const past = transfer.mode === 'move' ? 'moved' : transfer.mode === 'copy' ? 'copied' : 'linked'
      let done = 0
      for (const entry of transfer.entries) {
        const entryOps = opsFor(entry.mountPointId)
        const run = transfer.mode === 'move' ? entryOps.moveFile : transfer.mode === 'copy' ? entryOps.copyFile : entryOps.linkFile
        try {
          await run(entry.relativePath, { mountPointId: dest.mountPointId, path: joinFolder(dest.folder, entry.fileName) })
          done++
        } catch (error) {
          showErrorToast(`${entry.fileName}: ${apiErrorMessage(error, `would not be ${past}`)}`)
        }
      }
      if (done > 0) {
        showSuccessToast(`${pluralize(done, 'file')} ${past}`)
        setTransfer(null)
        setSelectMode(false)
      }
    } finally {
      setWorking(false)
    }
  }

  const upload = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return
    setUploading(true)
    let done = 0
    try {
      for (const file of Array.from(files)) {
        try {
          // The same bytes already in this store are not filed twice (#659):
          // say where they are instead. A copy in another store does not stop
          // the upload; the two share the stored bytes.
          const here = storeId ? (await findStoredCopies(file)).find((copy) => copy.mountPointId === storeId) : undefined
          if (here) {
            showInfoToast(`${file.name} is already in this store, at ${here.relativePath}`)
            continue
          }
          await ops.uploadFile(toStorePath(joinFolder(currentFolder, file.name)), file)
          done++
        } catch (error) {
          showErrorToast(`${file.name}: ${apiErrorMessage(error, 'would not upload')}`)
        }
      }
      if (done > 0) showSuccessToast(`${pluralize(done, 'file')} filed`)
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const revealLocation = (loc: DocMountLinkLocation): void => {
    const folder = parentFolder(loc.relativePath)
    if (!flat && loc.mountPointId === storeId && isUnderFolder(folder, root)) {
      navigate(OWN_TIER, rebaseFolder(folder, root, ''))
    } else if (onOpenStore) {
      onOpenStore(loc.mountPointId)
    } else {
      showSuccessToast(`It lives in ${loc.mountPointName}, at ${loc.relativePath}`)
    }
  }

  const folderEntries = (row: FolderRowView) => {
    if (!store || flat) return []
    const allowed = documentFolderActions(store).filter(allows)
    return [
      allowed.includes('move') && {
        key: 'move',
        label: 'Move to…',
        onSelect: () => setTransfer({ kind: 'folder', mode: 'move', path: row.path }),
      },
      allowed.includes('copy') && {
        key: 'copy',
        label: 'Copy to…',
        onSelect: () => setTransfer({ kind: 'folder', mode: 'copy', path: row.path }),
      },
    ]
  }

  const totalSize = useMemo(() => entries.reduce((sum, e) => sum + e.fileSizeBytes, 0), [entries])
  const selectedCount = selectedItems.length
  // A flat source's selection may span stores: what every selected file's store allows.
  const selectedStores = flat ? selectedItems.map((e) => storeOf(e)) : [store]
  const selectionCaps = (pick: (c: ReturnType<typeof capabilitiesOf>) => boolean) =>
    selectedStores.length === 0 ? pick(caps) || flat : selectedStores.every((s) => pick(capabilitiesOf(s)))

  const transferSource =
    transfer?.kind === 'folder' ? store : transfer ? storeOf(transfer.entries[0]) : null
  const transferSubject =
    transfer?.kind === 'folder'
      ? `folder "${folderName(transfer.path)}"`
      : transfer && transfer.entries.length === 1
        ? `"${transfer.entries[0].fileName}"`
        : transfer
          ? pluralize(transfer.entries.length, 'file')
          : ''
  const transferFolder =
    transfer?.kind === 'folder'
      ? parentFolder(toStorePath(transfer.path))
      : transfer &&
          transfer.entries.every(
            (e) => e.mountPointId === transfer.entries[0].mountPointId && parentFolder(e.relativePath) === parentFolder(transfer.entries[0].relativePath),
          )
        ? parentFolder(transfer.entries[0]?.relativePath ?? '')
        : null

  // The picture viewer pages through the pictures listed with the one opened.
  const pictureList = useMemo(
    () => (viewingPicture ? filtered.filter((e) => documentPreviewKind(e) === 'image' && (searching || flat || e.folder === viewingPicture.folder)) : []),
    [filtered, viewingPicture, searching, flat],
  )
  const pictureIndex = viewingPicture ? pictureList.findIndex((e) => e.id === viewingPicture.id) : -1
  const pictureUrl = viewingPicture ? buildMountFileRawUrl(viewingPicture.mountPointId, viewingPicture.relativePath) : ''

  const more = source.more
  const countLine = serverSearch
    ? `${pluralize(source.total, 'picture')}${searching ? ` for “${query.trim()}”` : ''}`
    : `${pluralize(entries.length, 'file')} · ${formatBytes(totalSize)}`

  return (
    <FolderBrowserShell
      state={state}
      hasContainer
      loading={(!flat && storeLoading) || listingLoading}
      testIdPrefix="documents"
      rootLabel={wording.root ?? store?.name ?? 'Store'}
      countNoun="file"
      text={{
        noContainer: '',
        folderEmpty:
          wording.empty ||
          (caps.canWrite ? 'Nothing filed here yet. Upload something, or make a folder.' : 'Nothing filed here yet.'),
        noMatch: 'Nothing by that name.',
      }}
      filters={
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            aria-label={wording.search.replace(/…$/, '')}
            placeholder={wording.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="qt-input qt-input-sm flex-1 min-w-[12rem]"
          />
          <div role="group" aria-label="View" className="flex items-center gap-1">
            {(
              [
                ['list', 'List'],
                ['grid', 'Pictures'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={layout === value}
                className={`${layout === value ? 'qt-button-primary' : 'qt-button-secondary'} qt-button-sm`}
                onClick={() => setLayout(value)}
                data-testid={`documents-layout-${value}`}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="qt-text-xs qt-text-secondary">{countLine}</span>
        </div>
      }
      layout={layout}
      renderItem={(entry) => {
        const Item = layout === 'grid' ? DocumentTile : DocumentRow
        return (
          <Item
            key={entry.id}
            entry={entry}
            actions={fileActions(entry)}
            onAction={onAction}
            onRename={renameFile}
            selectMode={state.selectMode}
            selected={state.selectedIds.has(entry.id)}
            onToggle={() => state.toggleSelected(entry)}
            showFolder={searching || flat}
          />
        )
      }}
      selectActions={
        <>
          {selectionCaps((c) => c.canWrite && c.canMoveOut) && allows('move') && (
            <button
              type="button"
              className="qt-button-secondary qt-button-sm"
              disabled={selectedCount === 0}
              onClick={() => setTransfer({ kind: 'files', mode: 'move', entries: selectedItems })}
            >
              Move…
            </button>
          )}
          {selectionCaps((c) => c.canMoveOut) && allows('copy') && (
            <button
              type="button"
              className="qt-button-secondary qt-button-sm"
              disabled={selectedCount === 0}
              onClick={() => setTransfer({ kind: 'files', mode: 'copy', entries: selectedItems })}
            >
              Copy…
            </button>
          )}
          {selectionCaps((c) => c.canDelete) && allows('delete') && (
            <button
              type="button"
              className="qt-button-secondary qt-button-sm hover:qt-text-destructive"
              disabled={selectedCount === 0}
              onClick={() => void deleteFiles(selectedItems)}
            >
              Delete
            </button>
          )}
        </>
      }
      footer={
        <>
          {footerActions?.(currentFolder)}
          {more?.hasMore && (
            <button
              type="button"
              className="qt-button-secondary qt-button-sm"
              disabled={more.loading}
              onClick={more.load}
            >
              {more.loading ? 'Loading more…' : more.failed ? 'Try again' : 'Load more'}
            </button>
          )}
          {!flat && caps.canWrite && allows('upload') && (
            <label className={`qt-button-primary qt-button-sm cursor-pointer ${uploading ? 'opacity-50' : ''}`}>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={view.imagesOnly ? 'image/*' : undefined}
                className="sr-only"
                aria-label="Upload files into this folder"
                disabled={uploading}
                onChange={(e) => void upload(e.target.files)}
              />
              {uploading ? 'Uploading…' : 'Upload here'}
            </label>
          )}
        </>
      }
      folderHandlers={folderHandlers}
      folderEntries={folderEntries}
      manageFolders={!flat && caps.canWrite}
      scrollList={scrollList}
    >
      <DocumentViewerModal entry={viewing} onClose={() => setViewing(null)} />
      {viewingPicture?.photo && (
        // My Photos' roll-up keeps its own detail card (owner decision, 2026-12-12).
        <PhotoDetailModal
          entry={{ ...viewingPicture, photo: viewingPicture.photo }}
          onClose={() => setViewingPicture(null)}
          onDelete={fileActions(viewingPicture).includes('delete') ? () => void deleteFiles([viewingPicture]) : undefined}
          onPrev={pictureIndex > 0 ? () => setViewingPicture(pictureList[pictureIndex - 1]) : undefined}
          onNext={
            pictureIndex >= 0 && pictureIndex < pictureList.length - 1
              ? () => setViewingPicture(pictureList[pictureIndex + 1])
              : undefined
          }
        />
      )}
      {viewingPicture && !viewingPicture.photo && (
        <ImageDetailModal
          isOpen
          onClose={() => setViewingPicture(null)}
          image={{
            id: viewingPicture.id,
            linkId: viewingPicture.id,
            filename: viewingPicture.fileName,
            filepath: pictureUrl,
            url: pictureUrl,
            mimeType: viewingPicture.originalMimeType ?? 'image/webp',
            size: viewingPicture.fileSizeBytes,
            createdAt: viewingPicture.createdAt,
            tags: [],
            generationModeration: viewingPicture.moderation,
          }}
          onPrev={pictureIndex > 0 ? () => setViewingPicture(pictureList[pictureIndex - 1]) : undefined}
          onNext={
            pictureIndex >= 0 && pictureIndex < pictureList.length - 1
              ? () => setViewingPicture(pictureList[pictureIndex + 1])
              : undefined
          }
          onAvatarSet={() => {
            void source.settle(viewingPicture.mountPointId)
            onAvatarChange?.()
          }}
        />
      )}
      <DocumentLinksDialog
        storeId={linksOf?.storeId ?? storeId}
        path={linksOf?.path ?? null}
        onClose={() => setLinksOf(null)}
        onReveal={revealLocation}
      />
      <DocumentDescriptionDialog
        file={describing}
        onClose={() => setDescribing(null)}
        onSave={async (description) => {
          if (!describing) return false
          try {
            await opsFor(describing.mountPointId).describeFile(describing.relativePath, description)
            showSuccessToast('Description saved')
            return true
          } catch (error) {
            showErrorToast(apiErrorMessage(error, 'The description would not be saved'))
            return false
          }
        }}
      />
      {transferSource && transfer && (
        <DocumentDestinationDialog
          isOpen
          mode={transfer.mode}
          source={transferSource}
          subject={transferSubject}
          currentFolder={transferFolder}
          working={working}
          onClose={() => !working && setTransfer(null)}
          onSubmit={submitTransfer}
        />
      )}
    </FolderBrowserShell>
  )
}
