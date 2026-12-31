/**
 * Console attachments — the rules every console persona shares (Calliope
 * Live, Spec J Stage 1).
 *
 * Files and images attached to (or pasted into) a console message are ordinary
 * documents in Quilltap General, kept flat under the persona's own folder
 * (`Brahma/`, `Calliope/`; `ConsolePersona.attachmentFolder`). Every function
 * here takes that folder; a persona binds it once (`lib/brahma-console/attachments.ts`).
 * The mount-file
 * **link id** is the attachment's id everywhere — the message's
 * `attachments[]`, the composer's chips, the API — and `loadChatFilesForLLM`
 * already falls through from the legacy `files` table to `doc_mount_files` by
 * that id, so no `files` row is ever made.
 *
 * Attachments leave with their conversation (`deleteConsoleAttachments`),
 * but only while they still sit directly under the persona's folder in General:
 * a file the operator moved elsewhere has been claimed and is kept.
 *
 * A stored upload is also marked in the console upload ledger
 * (`recordConsoleUpload`), so the daily maintenance can tell one that was never
 * sent from a file the operator put in the folder
 * (`lib/background-jobs/maintenance/sweep-unsent-console-uploads.ts`, #1055).
 *
 * Server only; every writer here runs in the parent process (the Console's
 * routes), like every caller of `storeMountFile`.
 *
 * @module lib/console-engine/attachments
 */

import path from 'path'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { getRepositories } from '@/lib/repositories/factory'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { resolveOwnerStore } from '@/lib/mount-index/reach'
import { storeMountFile } from '@/lib/mount-index/store-file'
import { diskPathOf } from '@/lib/mount-index/indexed-place'
import { convertWrittenSvgBlobs } from '@/lib/mount-index/svg-blob-conversion'
import { nativeTextAttachmentMime } from '@/lib/mount-index/path-utils'
import { isSvgFilePath } from '@/lib/mount-index/text-file-types'
import { resolveInsideSync } from '@/lib/paths/resolve-inside'
import { sanitizeLeafName } from '@/lib/file-storage/bridge-path-helpers'
import { getGeneralMountPointId, recordConsoleUpload } from '@/lib/instance-settings'
import { deleteDocument } from '@/lib/documents/core'
import { resolveOperatorDocPath, STANDALONE_ACCESS_CONTEXT } from '@/lib/documents/operator-doc-actions'
import { docStoreUriFor } from '@/lib/doc-edit/uri-producers'
import { getMemoryTimeZone } from '@/lib/memory/time/calendar'
import { getErrorMessage } from '@/lib/error-utils'
import type { getRepositories as GetRepositories } from '@/lib/repositories/factory'

import type { ConsoleAttachmentView } from './attachment-view.types'

export type { ConsoleAttachmentView }

const logger = createServiceLogger('ConsoleAttachments')

/**
 * The attachment folder of each console chat type: what a conversation of
 * that type takes with it when it is deleted. One entry per persona
 * (`ConsolePersona.attachmentFolder` names the same folder).
 */
export const CONSOLE_ATTACHMENT_FOLDERS: Readonly<Record<string, string>> = Object.freeze({
  brahma: 'Brahma',
  calliope: 'Calliope',
})

/** The attachment folder of a console chat type, or null for any other chat. */
export function consoleAttachmentFolderFor(chatType: string | null | undefined): string | null {
  return chatType ? CONSOLE_ATTACHMENT_FOLDERS[chatType] ?? null : null
}

type Repos = ReturnType<typeof GetRepositories>

/** An attachment as the Console's routes and composer see it. */
export interface ConsoleAttachment {
  /** The mount-file link id. */
  id: string
  filename: string
  /** What a model is sent: `text/plain` for an SVG kept as a document, which goes as its code. */
  mimeType: string
  size: number
  /** Path inside Quilltap General, e.g. `Brahma/photo.webp`. */
  path: string
  isImage: boolean
}

// ============================================================================
// Pure naming helpers (exported for tests)
// ============================================================================

/** True when a mime type is an image the store will transcode to WebP. */
function willTranscodeToWebp(mimeType: string): boolean {
  const m = mimeType.toLowerCase()
  return m.startsWith('image/') && m !== 'image/svg+xml' && m !== 'image/gif' && m !== 'image/webp'
}

/**
 * A filename reduced to one safe path segment: no separators, no leading
 * dots, no control or reserved characters.
 */
export function sanitizeAttachmentName(filename: string): string {
  return sanitizeLeafName(filename)
}

/**
 * The name a pasted image with no name of its own is given:
 * `pasted-YYYYMMDD-HHMMSS.<ext>` on the instance calendar.
 */
export function pastedAttachmentName(nowMs: number, timeZone: string, ext: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(nowMs))
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '00'
  // Some engines render midnight as "24" under hour12: false.
  const hour = get('hour') === '24' ? '00' : get('hour')
  const cleanExt = ext.replace(/^\.+/, '') || 'png'
  return `pasted-${get('year')}${get('month')}${get('day')}-${hour}${get('minute')}${get('second')}.${cleanExt}`
}

/** Split `name.ext` into `{ stem, ext }` (ext includes the dot, or ''). */
function splitName(name: string): { stem: string; ext: string } {
  const ext = path.extname(name)
  return ext && ext !== name ? { stem: name.slice(0, -ext.length), ext } : { stem: name, ext: '' }
}

/**
 * The first free name in a flat folder: `name`, then `<stem>-2<ext>`,
 * `<stem>-3<ext>`, … compared case-insensitively against `taken`. When
 * `alsoExt` is given (the extension a transcode will give the stored file),
 * a candidate is taken if either spelling is.
 */
export function freeAttachmentName(name: string, taken: ReadonlySet<string>, alsoExt?: string): string {
  const lowered = new Set([...taken].map(t => t.toLowerCase()))
  const { stem, ext } = splitName(name)
  const isTaken = (candidateStem: string) =>
    lowered.has(`${candidateStem}${ext}`.toLowerCase()) ||
    (alsoExt !== undefined && lowered.has(`${candidateStem}${alsoExt}`.toLowerCase()))
  if (!isTaken(stem)) return `${stem}${ext}`
  for (let n = 2; n < 10_000; n++) {
    if (!isTaken(`${stem}-${n}`)) return `${stem}-${n}${ext}`
  }
  return `${stem}-${Date.now()}${ext}`
}

/** True when a General-relative path sits directly under `folder/` (`''` is the root of the store). */
export function isDirectlyUnderFolder(folder: string, relativePath: string): boolean {
  const normalised = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const prefix = folder === '' ? '' : `${folder}/`
  if (!normalised.toLowerCase().startsWith(prefix.toLowerCase())) return false
  const rest = normalised.slice(prefix.length)
  return rest.length > 0 && !rest.includes('/')
}

/**
 * The attachment folder as typed and, when a folder-backed General store has a
 * symbolic link there, the folder it leads to: an upload is filed under that one
 * (#1145). One stored before the folder became a link, or by an earlier version,
 * is under the first.
 */
async function attachmentFolderPlaces(folder: string, mountPointId: string, repos: Repos): Promise<string[]> {
  const store = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId))
  if (!store || store.mountType === 'database' || !store.basePath) return [folder]
  try {
    const real = await diskPathOf(store, folder)
    if (real === folder) return [folder]
    logger.debug('The attachment folder is elsewhere on disk', { mountPointId, folder, real })
    return [folder, real]
  } catch (error) {
    logger.debug('The attachment folder cannot be followed on disk; looking under it as typed', {
      mountPointId,
      folder,
      error: getErrorMessage(error),
    })
    return [folder]
  }
}

/** Whether a file of the General store is directly under the attachment folder, wherever that really is. */
async function isInAttachmentFolder(
  folder: string,
  link: { mountPointId: string; relativePath: string },
  repos: Repos,
): Promise<boolean> {
  if (isDirectlyUnderFolder(folder, link.relativePath)) return true
  const places = await attachmentFolderPlaces(folder, link.mountPointId, repos)
  return places.some(place => isDirectlyUnderFolder(place, link.relativePath))
}

// ============================================================================
// Store
// ============================================================================

/**
 * Store uploaded bytes at `<folder>/<free name>` in Quilltap General and return
 * the attachment (its id is the mount-file link id). Images are normalised by
 * the store-file chokepoint; the stored name follows the stored bytes (a
 * transcode may change the extension) and the link keeps `originalFileName`.
 * A plain `.svg` is then made a document, as every other upload is (#1014).
 * The upload is marked in the ledger; a mark that cannot be written leaves the
 * file to be kept, and never fails the upload.
 */
export async function storeConsoleAttachment(input: {
  /** The persona's folder at the root of Quilltap General. */
  folder: string
  bytes: Buffer
  filename: string | null | undefined
  mimeType: string
  userId: string
  repos?: Repos
}): Promise<ConsoleAttachment> {
  const repos = input.repos ?? getRepositories()
  const { folder } = input
  const general = await resolveOwnerStore('general', null, repos, {
    ensure: { folder, onFolderFailure: 'swallow' },
    archived: 'allow',
    context: `${folder.toLowerCase()}-attachments`,
  })
  if (!general) {
    throw new Error('Quilltap General is not available to hold the attachment')
  }

  const mimeType = input.mimeType || 'application/octet-stream'
  const rawName = input.filename?.trim()
  let baseName: string
  if (!rawName || rawName === 'image.png' || rawName === 'blob') {
    // A clipboard paste arrives nameless (or with the browser's stock name).
    const ext = mimeType.startsWith('image/') ? mimeType.slice('image/'.length).replace('jpeg', 'jpg').replace(/\+.*$/, '') : 'bin'
    baseName = pastedAttachmentName(Date.now(), getMemoryTimeZone(), ext)
  } else {
    baseName = sanitizeAttachmentName(rawName)
  }

  const taken = await listFolderNames(folder, general.mountPointId)
  const transcodeExt = willTranscodeToWebp(mimeType) ? '.webp' : undefined
  const name = freeAttachmentName(baseName, taken, transcodeExt)

  // One segment, resolved inside the folder — never a string check.
  const relativePath = path.posix.join(
    folder,
    path.basename(resolveInsideSync(`/${folder}`, name, { allowBase: false })),
  )

  logger.debug('Storing Console attachment', {
    mountPointId: general.mountPointId,
    relativePath,
    mimeType,
    bytes: input.bytes.length,
  })

  const result = await storeMountFile({
    mountPointId: general.mountPointId,
    relativePath,
    data: input.bytes,
    originalMimeType: mimeType,
    originalFileName: rawName || name,
    // A concurrent upload aiming at the same free name gets a bumped one.
    collisionStrategy: 'unique-suffix',
    treatNativeTextAsDocument: false,
    extractText: true,
    enqueueEmbedding: true,
    assetStorage: 'database',
    // As a chat attachment in the Uploads store: kept whatever the store's
    // `enabled` flag says, refused only mid-conversion (#424).
    allowDisabledStore: true,
  })

  if (!result.linkId) {
    throw new Error('The attachment was stored without a link')
  }

  // An SVG is stored as a blob first, for its free name, and converted here. The
  // link's id, path and hash stay. An SVG that cannot be a document stays a picture.
  let sentMimeType = result.storedMimeType
  if (isSvgFilePath(result.relativePath)) {
    const { converted, failed } = await convertWrittenSvgBlobs([result.linkId])
    if (converted > 0) sentMimeType = nativeTextAttachmentMime(result.relativePath) ?? sentMimeType
    logger.debug('Asked for a Console SVG to be kept as a document', {
      linkId: result.linkId,
      converted: converted > 0,
      failed: failed > 0,
    })
  }

  const attachment: ConsoleAttachment = {
    id: result.linkId,
    filename: path.posix.basename(result.relativePath),
    mimeType: sentMimeType,
    size: result.sizeBytes,
    path: result.relativePath,
    isImage: sentMimeType.startsWith('image/'),
  }
  logger.info('Console attachment stored', { linkId: attachment.id, path: attachment.path })

  try {
    await recordConsoleUpload(attachment.id, {
      folder,
      path: result.relativePath,
      sha256: result.sha256,
      uploadedAt: new Date().toISOString(),
    })
  } catch (error) {
    logger.warn('Could not mark a Console upload; if it is never sent it will have to be deleted by hand', {
      linkId: attachment.id,
      path: attachment.path,
      error: getErrorMessage(error),
    })
  }
  return attachment
}

/** Names already in `folder/` (flat), for de-duplication. */
async function listFolderNames(folder: string, mountPointId: string): Promise<Set<string>> {
  const repos = getRepositories()
  const names = new Set<string>()
  try {
    const places = await attachmentFolderPlaces(folder, mountPointId, repos)
    const entries = await repos.docMountFileLinks.listForBrowser(mountPointId)
    for (const entry of entries) {
      if (places.some(place => isDirectlyUnderFolder(place, entry.relativePath))) {
        names.add(path.posix.basename(entry.relativePath))
      }
    }
  } catch (error) {
    logger.warn('Could not list the attachment folder for de-duplication; relying on the store', {
      folder,
      mountPointId,
      error: getErrorMessage(error),
    })
  }
  return names
}

// ============================================================================
// Lookup
// ============================================================================

/**
 * The link for an attachment id, when it still lives directly under
 * `folder/` in Quilltap General; null otherwise.
 */
export async function findConsoleAttachmentLink(folder: string, linkId: string, repos: Repos = getRepositories()) {
  const generalId = await getGeneralMountPointId()
  if (!generalId) return null
  const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByIdWithContent(linkId))
  if (!link) return null
  if (link.mountPointId !== generalId || !(await isInAttachmentFolder(folder, link, repos))) return null
  return link
}

/** The `qtap://` address of an attachment, naming the store (never `self`). */
export async function consoleAttachmentUri(link: { mountPointId: string; relativePath: string }): Promise<string> {
  const repos = getRepositories()
  const mp = await repos.docMountPoints.findById(link.mountPointId)
  return docStoreUriFor({
    mountPointId: link.mountPointId,
    mountPointName: mp?.name ?? '',
    relativePath: link.relativePath,
  })
}

/** Resolve message attachment ids for rendering (missing ones flagged). */
export async function describeConsoleAttachments(
  ids: readonly string[],
  repos: Repos = getRepositories(),
): Promise<Map<string, ConsoleAttachmentView>> {
  const out = new Map<string, ConsoleAttachmentView>()
  if (ids.length === 0) return out
  const unique = [...new Set(ids)]
  const links = await repos.docMountFileLinks.findByIdsWithContent(unique)
  const byId = new Map(links.map(l => [l.id, l]))
  for (const id of unique) {
    const link = byId.get(id)
    if (!link) {
      out.set(id, { id, filename: 'Missing file', mimeType: 'application/octet-stream', isImage: false, path: null, mountPointId: null, missing: true })
      continue
    }
    const mimeType = link.originalMimeType && !link.fileName.toLowerCase().endsWith('.webp')
      ? link.originalMimeType
      : mimeFromName(link.fileName, link.originalMimeType)
    out.set(id, {
      id,
      filename: link.fileName,
      mimeType,
      isImage: mimeType.startsWith('image/'),
      path: link.relativePath,
      mountPointId: link.mountPointId,
      missing: false,
    })
  }
  return out
}

function mimeFromName(name: string, fallback: string | null | undefined): string {
  const ext = path.extname(name).toLowerCase()
  const table: Record<string, string> = {
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
  }
  return table[ext] ?? fallback ?? 'application/octet-stream'
}

// ============================================================================
// Delete
// ============================================================================

/**
 * Delete one attachment if its link still lives directly under `folder/` in
 * Quilltap General. A file the operator moved is theirs and is kept.
 */
export async function discardConsoleAttachment(
  folder: string,
  linkId: string,
  repos: Repos = getRepositories(),
): Promise<'deleted' | 'kept-moved' | 'missing'> {
  const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByIdWithContent(linkId))
  if (!link) {
    logger.debug('discardConsoleAttachment: link already gone', { linkId })
    return 'missing'
  }
  const generalId = await getGeneralMountPointId()
  if (!generalId || link.mountPointId !== generalId || !(await isInAttachmentFolder(folder, link, repos))) {
    logger.debug('discardConsoleAttachment: kept (moved out of its folder)', {
      folder,
      linkId,
      mountPointId: link.mountPointId,
      relativePath: link.relativePath,
    })
    return 'kept-moved'
  }
  // Resolve by the store's id (never its name, which the operator may
  // change): the link names the store it is in, and that is the one deleted
  // from, whatever the `general` scope would resolve to at this moment.
  const store = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(link.mountPointId))
  if (!store) {
    logger.warn('discardConsoleAttachment: Quilltap General store row missing', { linkId, mountPointId: link.mountPointId })
    return 'missing'
  }
  const resolved = await resolveOperatorDocPath(STANDALONE_ACCESS_CONTEXT, {
    scope: 'document_store',
    mountPoint: store.id,
    filePath: link.relativePath,
  })
  const outcome = await deleteDocument(resolved, { linkId: link.id })
  logger.debug('discardConsoleAttachment: delete attempted', { linkId, relativePath: link.relativePath, outcome })
  if (outcome !== 'deleted') {
    logger.warn('discardConsoleAttachment: nothing deleted at the attachment path', { linkId, relativePath: link.relativePath, outcome })
  }
  return outcome === 'deleted' ? 'deleted' : 'missing'
}

/** Every attachment id named by a chat's messages, in order, de-duplicated. */
export function collectAttachmentIds(
  messages: ReadonlyArray<{ type?: string; attachments?: string[] | null }>,
): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const m of messages) {
    if (m.type !== undefined && m.type !== 'message') continue
    for (const id of m.attachments ?? []) {
      if (typeof id === 'string' && !seen.has(id)) {
        seen.add(id)
        ids.push(id)
      }
    }
  }
  return ids
}

/** What a conversation takes with it when it is deleted ({@link readConsoleAttachmentIds}). */
export interface ConsoleChatAttachments {
  /** The files its messages name. */
  ids: string[]
  /** How many messages have a damaged list, whose files stay; null when the messages could not be read at all, and every file stays. */
  unreadableLists: number | null
}

/**
 * The attachments a chat's messages name, from that column alone. Read before
 * the chat is deleted, for {@link deleteConsoleAttachments} after it. What
 * cannot be read is logged and counted, and never blocks the chat's own
 * deletion or that of the files the other messages name.
 */
export async function readConsoleAttachmentIds(repos: Repos, chatId: string): Promise<ConsoleChatAttachments> {
  try {
    const { ids, unreadable } = await repos.chats.findAttachmentIdsInChats([chatId])
    const unreadableLists = unreadable.length
    if (unreadableLists > 0) {
      logger.warn('readConsoleAttachmentIds: some messages have a damaged list of attachments; the files only they name are kept', { chatId, unreadableLists })
    }
    logger.debug('readConsoleAttachmentIds: done', { chatId, attachments: ids.length, unreadableLists })
    return { ids, unreadableLists }
  } catch (error) {
    logger.warn('readConsoleAttachmentIds: could not read which files the messages name; keeping them all', {
      chatId,
      error: getErrorMessage(error),
    })
    return { ids: [], unreadableLists: null }
  }
}

/**
 * Delete those of a deleted chat's attachments that still live directly under
 * `folder/` in Quilltap General. Called once the chat is gone, so that a chat
 * whose delete failed keeps its files. Failures are logged and counted as kept.
 */
export async function deleteConsoleAttachments(
  folder: string,
  repos: Repos,
  chatId: string,
  ids: readonly string[],
): Promise<{ deleted: number; kept: number }> {
  let deleted = 0
  let kept = 0
  for (const id of ids) {
    try {
      const outcome = await discardConsoleAttachment(folder, id, repos)
      if (outcome === 'deleted') deleted++
      else if (outcome === 'kept-moved') kept++
    } catch (error) {
      kept++
      logger.warn('deleteConsoleAttachments: could not delete an attachment', {
        chatId,
        linkId: id,
        error: getErrorMessage(error),
      })
    }
  }
  logger.debug('deleteConsoleAttachments: done', { folder, chatId, attachments: ids.length, deleted, kept })
  return { deleted, kept }
}
