/**
 * The Library's reads and writes, without a UI: the entry a browser lists, the
 * requests behind a view (a store's record and listing, the My Photos roll-up,
 * Avatar Rolls), and the file and folder writes on a store. The Library
 * (`web/src/app/surfaces/library/library-source.ts`) binds these to the query
 * cache.
 *
 * @module lib/library/source
 */

import { apiFetch } from '@/lib/query/fetcher'
import { buildMountFileItemUrl } from '@/lib/files/mount-file-url'
import { folderName, isUnderFolder, joinFolder, parentFolder, rebaseFolder } from '@/lib/mount-index/item-folders'
import type { BrowserStore, StoreCapabilities } from '@/lib/folder-browser/document-actions'
import type { DocMountBrowserEntry, LinkMetaSummary } from '@/lib/schemas/mount-index.types'
import type { GenerationModeration } from '@/lib/schemas/mount-index.types'
import { PHOTOS_FOLDER, type LibrarySource, type StoreRef } from '@/lib/library/views'

/** A store's record as `GET /api/v1/mount-points/[id]` answers it. */
export interface DocumentStoreRecord extends BrowserStore {
  name: string
  basePath: string
  storeType: 'documents' | 'character'
  enabled: boolean
  capabilities: StoreCapabilities & { canConvert: boolean }
  includePatterns: string[]
  excludePatterns: string[]
  lastScannedAt: string | null
  scanStatus: 'idle' | 'scanning' | 'error'
  lastScanError: string | null
  conversionStatus: 'idle' | 'converting' | 'deconverting' | 'error'
  conversionError: string | null
  fileCount: number
  chunkCount: number
  totalSizeBytes: number
  embeddedChunkCount: number
  /** As `DocumentStore.mayDeconvert`. */
  mayDeconvert?: boolean
  /** As `DocumentStore.builtIn`. */
  builtIn?: boolean
  /** As `DocumentStore.ownerArchived`. */
  ownerArchived?: boolean
  createdAt: string
  updatedAt: string
}

/** An Avatar Rolls entry's state: kept in the album, the portrait, shown in chats. */
export interface RollState {
  inAlbum: boolean
  isPortrait: boolean
  usedInChatCount: number
}

/** A listed file, with the folder the browser files it under and its meta. */
export type LibraryEntry = DocMountBrowserEntry & {
  /** The folder holding it, relative to the view's root (`''` at the top). */
  folder: string
  /** The link's meta (refactor 4.17 Phase 8), or null for a link with none. */
  meta: LinkMetaSummary | null
  /** Set when an uncensored profile drew it: the Uncensored badge. */
  moderation: GenerationModeration | null
  /** An Avatar Rolls entry's state; absent elsewhere. */
  roll?: RollState
  /** What the My Photos roll-up says of a picture (its detail card); absent elsewhere. */
  photo?: PhotoDetail
}

/** One place a picture's content is linked, as `GET /api/v1/photos` lists it. */
export interface PhotoLinker {
  linkId: string
  mountPointId: string
  mountPointName: string
  mountStoreType: 'character' | 'documents'
  relativePath: string
  linkedBy: string | null
}

/**
 * The roll-up's account of a picture, read by the server from the link, its
 * meta and the content's other links (never a `files` row): what My Photos'
 * detail card shows.
 */
export interface PhotoDetail {
  keptAt: string
  caption: string | null
  tags: string[]
  generationPromptExcerpt: string
  linkSummary: { count: number; linkers: PhotoLinker[] }
}

export interface ListingResponse {
  files: DocMountBrowserEntry[]
  folders: string[]
  /** Where the store's album is filed when its `photos` folder is a symbolic link to another folder in it, else null. */
  albumFolder?: string | null
}

/** One My Photos entry as `GET /api/v1/photos` answers it. */
interface PhotoRollupEntry {
  linkId: string
  mountPointId: string
  relativePath: string
  fileName: string
  mimeType: string | null
  sha256: string
  fileSizeBytes: number
  keptAt: string
  caption: string | null
  tags?: string[]
  generationPromptExcerpt?: string
  linkSummary?: { count: number; linkers?: PhotoLinker[] }
  generationModeration?: GenerationModeration | null
}

export interface PhotoRollupPage {
  entries: PhotoRollupEntry[]
  total: number
  hasMore: boolean
}

/** One Avatar Rolls entry as `GET /api/v1/characters/[id]/avatar-rolls` answers it. */
interface AvatarRollListEntry {
  linkId: string
  albumLinkId: string | null
  mountPointId: string
  relativePath: string
  fileName: string
  mimeType: string | null
  fileSizeBytes: number
  createdAt: string
  sha256: string
  isPortrait: boolean
  usedInChatCount: number
  generationModeration?: GenerationModeration | null
}

export interface AvatarRollListResponse {
  entries: AvatarRollListEntry[]
  total: number
  hasMore: boolean
}

/** The roll-up's page size, as `/photos` always read it. */
export const PHOTO_PAGE_SIZE = 60

/** Avatar Rolls are read whole (the route's largest page). */
export const ROLLS_LIMIT = 200

/** Fetch one store's record (shared by the browser, the detail page and the picker). */
export function fetchDocumentStore(id: string, signal?: AbortSignal): Promise<DocumentStoreRecord> {
  return apiFetch<{ mountPoint: DocumentStoreRecord }>(`/api/v1/mount-points/${encodeURIComponent(id)}`, {
    signal,
  }).then((r) => r.mountPoint)
}

/** Fetch one store's listing. */
export function fetchDocumentListing(id: string, signal?: AbortSignal): Promise<ListingResponse> {
  return apiFetch<ListingResponse>(`/api/v1/mount-points/${encodeURIComponent(id)}/files`, { signal })
}

/** The store's folders with their direct file counts, for the view math. */
export function folderTreeOf(
  folders: readonly string[],
  entries: readonly LibraryEntry[],
): Array<{ path: string; itemCount: number }> {
  const counts = new Map<string, number>()
  for (const e of entries) counts.set(e.folder.toLowerCase(), (counts.get(e.folder.toLowerCase()) ?? 0) + 1)
  return folders.map((path) => ({ path, itemCount: counts.get(path.toLowerCase()) ?? 0 }))
}

/**
 * A file from a flat source (the roll-up, the rolls) as a browser entry: the
 * link's place and what the source says of it; what only a store listing
 * knows (its content row, its conversion) takes the value a stored picture has.
 */
function flatEntry(e: {
  id: string
  mountPointId: string
  relativePath: string
  fileName: string
  mimeType: string | null
  sha256: string
  fileSizeBytes: number
  createdAt: string
  description: string
  linkCount: number
  moderation: GenerationModeration | null
  roll?: RollState
  photo?: PhotoDetail
}): LibraryEntry {
  return {
    id: e.id,
    fileId: '',
    linkGroupId: null,
    mountPointId: e.mountPointId,
    relativePath: e.relativePath,
    fileName: e.fileName,
    folderId: null,
    originalFileName: null,
    originalMimeType: e.mimeType,
    description: e.description,
    descriptionUpdatedAt: null,
    conversionStatus: 'skipped',
    conversionError: null,
    plainTextLength: null,
    extractedTextSha256: null,
    extractionStatus: 'none',
    extractionError: null,
    chunkCount: 0,
    allowEmbed: true,
    allowCharacterRead: true,
    allowCharacterWrite: true,
    lastModified: e.createdAt,
    createdAt: e.createdAt,
    updatedAt: e.createdAt,
    sha256: e.sha256,
    fileSizeBytes: e.fileSizeBytes,
    fileType: 'blob',
    source: 'database',
    linkCount: e.linkCount,
    folder: '',
    meta: null,
    moderation: e.moderation,
    ...(e.roll ? { roll: e.roll } : {}),
    ...(e.photo ? { photo: e.photo } : {}),
  }
}

export function photoEntry(e: PhotoRollupEntry): LibraryEntry {
  return flatEntry({
    id: e.linkId,
    mountPointId: e.mountPointId,
    relativePath: e.relativePath,
    fileName: e.fileName,
    mimeType: e.mimeType,
    sha256: e.sha256,
    fileSizeBytes: e.fileSizeBytes,
    createdAt: e.keptAt,
    description: e.caption ?? '',
    linkCount: e.linkSummary?.count ?? 1,
    moderation: e.generationModeration ?? null,
    photo: {
      keptAt: e.keptAt,
      caption: e.caption,
      tags: e.tags ?? [],
      generationPromptExcerpt: e.generationPromptExcerpt ?? '',
      linkSummary: { count: e.linkSummary?.count ?? 1, linkers: e.linkSummary?.linkers ?? [] },
    },
  })
}

export function rollEntry(e: AvatarRollListEntry): LibraryEntry {
  return flatEntry({
    id: e.linkId,
    mountPointId: e.mountPointId,
    relativePath: e.relativePath,
    fileName: e.fileName,
    mimeType: e.mimeType,
    sha256: e.sha256,
    fileSizeBytes: e.fileSizeBytes,
    createdAt: e.createdAt,
    description: '',
    linkCount: 1,
    moderation: e.generationModeration ?? null,
    roll: { inAlbum: !!e.albumLinkId, isPortrait: e.isPortrait, usedInChatCount: e.usedInChatCount },
  })
}

function postAction<T>(storeId: string, action: string, body: unknown): Promise<T> {
  return apiFetch<T>(`/api/v1/mount-points/${encodeURIComponent(storeId)}?action=${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Where a file op sends something: a store and a full path in it. */
export interface FileDestination {
  mountPointId: string
  path: string
}

/** The file and folder writes on one store, each settling what it touched. Paths are full store paths. */
export function buildStoreOps(id: string, settle: (...others: Array<string | undefined>) => Promise<void>) {
  const withSettle =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>, touched?: (...args: A) => string | undefined) =>
    async (...args: A): Promise<R> => {
      try {
        return await fn(...args)
      } finally {
        await settle(touched?.(...args))
      }
    }

  return {
    createFolder: withSettle(async (path: string) => {
      await apiFetch(`/api/v1/mount-points/${encodeURIComponent(id)}/folders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      })
      return { name: folderName(path), path }
    }),
    renameFolder: withSettle(async (path: string, name: string) => {
      const toPath = joinFolder(parentFolder(path), name)
      await postAction(id, 'move-folder', { fromPath: path, toPath })
      return { name: folderName(toPath), path: toPath }
    }),
    /** Refused while a file inside is in use, unless `dissociate` (see `requestStoredFolderDelete`). */
    deleteFolder: withSettle((path: string, opts: { dissociate?: boolean } = {}) =>
      postAction<{ deletedFiles?: number }>(id, 'delete-folder', {
        path,
        recursive: true,
        ...(opts.dissociate ? { dissociate: true } : {}),
      }),
    ),
    moveFolder: withSettle(
      (fromPath: string, dest: FileDestination) =>
        postAction(id, 'move-folder', { fromPath, toPath: dest.path, destMountPointId: dest.mountPointId }),
      (_from, dest) => dest.mountPointId,
    ),
    /** `leftOut` names the files and links the copy left behind. */
    copyFolder: withSettle(
      (fromPath: string, dest: FileDestination) =>
        postAction<{ leftOut?: string[] }>(id, 'copy-folder', { fromPath, toPath: dest.path, destMountPointId: dest.mountPointId }),
      (_from, dest) => dest.mountPointId,
    ),
    moveFile: withSettle(
      (sourcePath: string, dest: FileDestination) =>
        postAction(id, 'move-file', { sourcePath, destMountPointId: dest.mountPointId, destPath: dest.path }),
      (_from, dest) => dest.mountPointId,
    ),
    copyFile: withSettle(
      (sourcePath: string, dest: FileDestination) =>
        postAction(id, 'copy-file', { sourcePath, destMountPointId: dest.mountPointId, destPath: dest.path }),
      (_from, dest) => dest.mountPointId,
    ),
    linkFile: withSettle(
      (sourcePath: string, dest: FileDestination) =>
        postAction(id, 'link-file', { sourcePath, destMountPointId: dest.mountPointId, destPath: dest.path }),
      (_from, dest) => dest.mountPointId,
    ),
    unlinkFile: withSettle((path: string) => postAction(id, 'unlink-file', { path })),
    renameFile: withSettle((path: string, newPath: string) =>
      apiFetch(buildMountFileItemUrl(id, path), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rename: newPath }),
      }),
    ),
    describeFile: withSettle((path: string, description: string) =>
      apiFetch(buildMountFileItemUrl(id, path), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description }),
      }),
    ),
    uploadFile: withSettle((path: string, file: File) => {
      const form = new FormData()
      form.set('file', file)
      // Uploading over an existing file replaces it; the item route only
      // does that when told to.
      form.set('force', 'true')
      return apiFetch(buildMountFileItemUrl(id, path), { method: 'PUT', body: form })
    }),
  }
}

export type LibraryStoreOps = ReturnType<typeof buildStoreOps>

/** The store a source browses, when it browses one: its ref and the folder it is rooted at. */
export function storeSourceOf(source: LibrarySource): { ref: StoreRef; root: string } | null {
  if (source.kind === 'store') return { ref: source.store, root: source.folder ?? '' }
  if (source.kind === 'photo-albums' && source.album) return { ref: { id: source.album }, root: PHOTOS_FOLDER }
  return null
}

/** The photo-albums roll-up's list parameters. */
export function photoListParams(query: string, offset: number): string {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  params.set('limit', String(PHOTO_PAGE_SIZE))
  params.set('offset', String(offset))
  return params.toString()
}

/** A store's listing as entries and folders under `root`, both relative to it. */
export function storeListing(
  data: ListingResponse | undefined,
  root: string,
): { entries: LibraryEntry[]; folders: string[] } {
  const inRoot = (path: string) => root === '' || isUnderFolder(path, root)
  const files = (data?.files ?? []).filter((f) => inRoot(parentFolder(f.relativePath)))
  return {
    entries: files.map<LibraryEntry>((f) => ({
      ...f,
      folder: rebaseFolder(parentFolder(f.relativePath), root, ''),
      meta: f.meta ?? null,
      moderation: f.meta?.generationModeration ?? null,
    })),
    folders: (data?.folders ?? [])
      .filter((folder) => root === '' || (isUnderFolder(folder, root) && folder.length > root.length))
      .map((folder) => rebaseFolder(folder, root, '')),
  }
}

/** The roll-up's pages appended in order, each link once: a save mid-scroll can shift one onto two pages. */
export function rollupEntries(pages: readonly PhotoRollupPage[] | undefined): LibraryEntry[] {
  const seen = new Set<string>()
  const out: LibraryEntry[] = []
  for (const page of pages ?? []) {
    for (const e of page.entries ?? []) {
      if (seen.has(e.linkId)) continue
      seen.add(e.linkId)
      out.push(photoEntry(e))
    }
  }
  return out
}
