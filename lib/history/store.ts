/**
 * Where a history lives, and the one way `lib/history/` reads and writes its
 * folder.
 *
 * A history's documents are `Knowledge/History/` in its owner's store: the
 * project's or the group's official store, or Quilltap General. Every read
 * and write goes through the documents core (`ensureDocument`,
 * `writeDocument` with `expectedMtime`, `readDocument`, `deleteDocument`), so
 * the store's write guard applies: a store that is disabled or being
 * converted refuses, and the refusal names the store.
 *
 * @module history/store
 */

import { getRepositories } from '@/lib/repositories/factory'
import { resolveOwnerStore } from '@/lib/mount-index/reach'
import { assertStoreWritable } from '@/lib/mount-index/capabilities'
import { PathResolutionError, resolveDocEditPath, type ResolvedPath } from '@/lib/doc-edit/path-resolver'
import {
  ensureDocument,
  writeDocument,
  readDocument,
  assertMissingNotUnreachable,
  deleteClosingDocuments,
  deleteDocument,
  pathTaken,
  DocumentConflictError,
} from '@/lib/documents/core'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { loggedUnreadable } from '@/lib/database/log-unreadable'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { isReadFailure, isUnreadableError, UnreadableError } from '@/lib/database/repository-errors'
import { classifyDatabaseError } from '@/lib/database/sqlite-errors'
import type { History, HistoryOwnerKind } from '@/lib/schemas/history.types'
import { HISTORY_FOLDER } from './entry'

const moduleLogger = logger.child({ module: 'history.store' })

/** The store a history writes to, and its owner's name. */
export interface HistoryStore {
  mountPointId: string
  ownerName: string
}

/**
 * Resolve an owner's store. `ensure` provisions a project's or group's
 * official store and the History folder (the parent only: starting a
 * history, filing a close). Without it, the store the owner already names.
 *
 * Null means that there is no such owner or that it names no store. Without
 * `ensure`, an owner whose own row cannot be read throws: a caller takes null
 * for a history that is still empty, and would draft from nothing. With
 * `ensure` it is null too, and every such caller refuses.
 */
export async function resolveHistoryOwnerStore(
  ownerKind: HistoryOwnerKind,
  ownerId: string | null,
  opts: { ensure?: boolean } = {},
): Promise<HistoryStore | null> {
  const find = () => resolveOwnerStore(ownerKind, ownerId, getRepositories(), {
    archived: 'allow',
    context: 'history',
    ...(opts.ensure ? { ensure: { folder: HISTORY_FOLDER, onFolderFailure: 'throw' as const } } : {}),
  })
  const store = await (opts.ensure ? find() : withStrictRepositoryFailures(find))
  if (!store) {
    moduleLogger.debug('No store for history owner', { ownerKind, ownerId })
    return null
  }
  return { mountPointId: store.mountPointId, ownerName: store.owner.name }
}

/** The store of an existing history. */
export function resolveHistoryStore(history: Pick<History, 'ownerKind' | 'ownerId'>, opts: { ensure?: boolean } = {}) {
  return resolveHistoryOwnerStore(history.ownerKind, history.ownerId, opts)
}

/**
 * Why a store cannot take a history write, or null when it can. Read-only:
 * safe in the job child and in a dialog's scope list. A failed read throws.
 */
export async function historyStoreRefusal(mountPointId: string): Promise<string | null> {
  try {
    const row = await getRepositories().docMountPoints.findById(mountPointId)
    if (!row) return 'The store is missing.'
    assertStoreWritable(row, 'write')
    return null
  } catch (error) {
    // The database did not answer, so the store refuses nothing.
    if (isReadFailure(error)) throw error
    return getErrorMessage(error)
  }
}

/** A path in a history's store, resolved as Quilltap's own write (not a character's). */
export async function resolveHistoryPath(mountPointId: string, relativePath: string): Promise<ResolvedPath> {
  return resolveDocEditPath('document_store', relativePath, { mountPoint: mountPointId, operatorOverride: true })
}

/** A history's file is there, or may be, and could not be read. Never "there is none". */
export class HistoryDocumentUnreadableError extends UnreadableError {
  readonly code = 'READ_FAILED' as const

  constructor(readonly relativePath: string, options: { cause: unknown }) {
    super(`The history's file ${relativePath} could not be read`, options)
    this.name = 'HistoryDocumentUnreadableError'
  }
}

/**
 * Whether a failed look says that there is nothing to read: no file at the
 * path, or a store that is gone or out of sight (a frozen store is read like any other). A store that may be one whose
 * row could not be read (`storeUnread`) says nothing of the kind.
 */
function saysNothingThere(error: unknown): boolean {
  if (error instanceof PathResolutionError) {
    return (error.code === 'NOT_FOUND' || error.code === 'ACCESS_DENIED') && !error.storeUnread
  }
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * A document's text and mtime, or null when there is nothing to read: no file
 * at the path, or its store is gone or out of sight (a frozen store is read like any other).
 *
 * @throws when the file is there, or may be, and could not be read: the disk or
 *   the database failed, or the folder of its store is away. What a caller
 *   would write or draft from an empty text would stand in for the real one.
 */
export async function readHistoryDocument(
  mountPointId: string,
  relativePath: string,
): Promise<{ content: string; mtime: number } | null> {
  try {
    // Strictly: a finder that answers empty for a failed read would say that no file is there.
    return await withStrictRepositoryFailures(async () => {
      const resolved = await resolveHistoryPath(mountPointId, relativePath)
      try {
        const read = await readDocument(resolved)
        return { content: read.content, mtime: read.mtime }
      } catch (error) {
        if (!saysNothingThere(error)) throw error
        await assertMissingNotUnreachable(resolved)
        return null
      }
    })
  } catch (error) {
    if (saysNothingThere(error)) {
      moduleLogger.debug('No history document to read', { mountPointId, relativePath, error: getErrorMessage(error) })
      return null
    }
    // A failed read that has its name already, or a mistake in our own code.
    if (isUnreadableError(error) || classifyDatabaseError(error) === 'programming') throw error
    throw loggedUnreadable(
      new HistoryDocumentUnreadableError(relativePath, { cause: error }),
      'A history document could not be read; it is not taken for a missing one',
      { mountPointId, relativePath, causeCode: (error as { code?: unknown } | null)?.code ?? null, cause: getErrorMessage(error) },
    )
  }
}

/** Whether a document exists at the path. */
export async function historyPathTaken(mountPointId: string, relativePath: string): Promise<boolean> {
  return pathTaken(await resolveHistoryPath(mountPointId, relativePath))
}

/**
 * Take away a document that was made a moment ago and cannot be finished, or
 * cannot be recorded. A failure is logged and not thrown: the caller has an
 * error of its own to tell.
 */
export async function takeBackHistoryDocument(mountPointId: string, relativePath: string): Promise<void> {
  try {
    const outcome = await deleteHistoryDocument(mountPointId, relativePath)
    moduleLogger.debug('A history document was taken back', { mountPointId, relativePath, outcome })
  } catch (error) {
    moduleLogger.error('A history document that could not be finished could not be taken back either', {
      mountPointId,
      relativePath,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Create a document with `content`, never replacing one: a blank is made
 * create-only, then written under its own mtime. False when the path was
 * taken. When the text cannot be written the blank goes again, unless somebody
 * has written in it meanwhile.
 */
export async function createHistoryDocument(
  mountPointId: string,
  relativePath: string,
  content: string,
): Promise<boolean> {
  const resolved = await resolveHistoryPath(mountPointId, relativePath)
  const ensured = await ensureDocument(resolved)
  if (!ensured.created) return false
  try {
    await writeDocument(resolved, content, ensured.mtime)
  } catch (error) {
    if (!(error instanceof DocumentConflictError)) await takeBackHistoryDocument(mountPointId, relativePath)
    throw error
  }
  moduleLogger.debug('History document created', { mountPointId, relativePath, length: content.length })
  return true
}

/**
 * Write a new entry under the first free name for its day (`<day>.md`,
 * `<day>-2.md`, …). Returns the path written.
 */
export async function createEntryDocument(mountPointId: string, day: string, content: string): Promise<string> {
  const base = `${HISTORY_FOLDER}/${day}`
  for (let n = 1; n < 200; n++) {
    const path = n === 1 ? `${base}.md` : `${base}-${n}.md`
    if (await historyPathTaken(mountPointId, path)) continue
    if (await createHistoryDocument(mountPointId, path, content)) return path
  }
  throw new Error(`No free entry name for ${day} in ${HISTORY_FOLDER}`)
}

/**
 * Replace a document's text, checked against the mtime it was read at (a
 * `DocumentConflictError` when it changed meanwhile). With `expectedMtime`
 * null the document must not exist yet, and is created.
 */
export async function replaceHistoryDocument(
  mountPointId: string,
  relativePath: string,
  content: string,
  expectedMtime: number | null,
): Promise<void> {
  if (expectedMtime === null) {
    const created = await createHistoryDocument(mountPointId, relativePath, content)
    if (!created) throw new DocumentConflictError(relativePath)
    return
  }
  const resolved = await resolveHistoryPath(mountPointId, relativePath)
  await writeDocument(resolved, content, expectedMtime)
}

/** Delete a document, and close it where it is open in Document Mode. */
export async function deleteHistoryDocument(mountPointId: string, relativePath: string): Promise<'deleted' | 'not-found' | 'not-a-file'> {
  const resolved = await resolveHistoryPath(mountPointId, relativePath)
  let outcome: Awaited<ReturnType<typeof deleteDocument>> = 'not-found'
  await deleteClosingDocuments({ mountPointId, relativePath: resolved.relativePath }, async () => {
    outcome = await deleteDocument(resolved)
    return outcome === 'deleted'
  })
  return outcome
}
