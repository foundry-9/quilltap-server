/**
 * Take out what a SillyTavern import had made when a later step of it failed
 * (refactor 5.1, S14.P4). The import is not one transaction, because a long
 * chat would hold the server until it ended, so what landed is removed by the
 * doors a person's own deletes go through.
 *
 * @module import/undo-failed-import
 */

import { executeCascadeDelete } from '@/lib/cascade-delete'
import { CreateNotUndoneError } from '@/lib/database/repositories/store-backed.repository'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { getErrorMessage } from '@/lib/error-utils'
import { logger } from '@/lib/logger'
import { deleteStore } from '@/lib/mount-index/store-admin'
import { publicErrorMessage } from '@/lib/public-error-text'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import { forEachRow } from '@/lib/utils/for-each-row'

const moduleLogger = logger.child({ module: 'import:undo-failed-import' })

/** The files of a store: each path, and the hash of what it holds. */
export type StoreFiles = ReadonlyMap<string, string>

/** One new character, noted before its create is called: a create can fail after its row is in. */
interface ImportedCharacter {
  id: string
  name: string
  /** What its vault held once it was made; unset while it is being made. */
  startedWith?: StoreFiles
}

/** What an import has set out to make, each under an id chosen beforehand. */
export interface ImportedSoFar {
  chat: { id: string; title: string } | null
  characters: ImportedCharacter[]
}

/** @throws when they cannot be read: "no files" would let a person's file go */
export async function filesOfStore(mountPointId: string, repos: RepositoryContainer): Promise<StoreFiles> {
  const links = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointId(mountPointId))
  return new Map(links.map(({ relativePath, sha256 }) => [relativePath, sha256]))
}

/** Whether a store holds a file that is not as it was. */
async function holdsMoreThan(startedWith: StoreFiles, mountPointId: string, repos: RepositoryContainer): Promise<boolean> {
  return [...(await filesOfStore(mountPointId, repos))].some(([path, sha256]) => startedWith.get(path) !== sha256)
}

/**
 * Delete one new character. Answers the id of its vault when that is now
 * nobody's, which an ordinary delete leaves for the person to keep.
 *
 * @throws when it cannot be deleted, and when somebody has used it: the server
 *   answers other requests between two batches of lines
 */
async function removeCharacter({ id, startedWith }: ImportedCharacter, repos: RepositoryContainer): Promise<string | null> {
  const made = await repos.characters.findForDelete(id)
  if (!made) return null
  // Its place may also be in the import's own chat, when that could not be deleted.
  if ((await repos.chats.countByCharacterIds([id])).has(id)) throw new Error('it has a place in a chat')
  if (startedWith && made.vaultMountPointId && (await holdsMoreThan(startedWith, made.vaultMountPointId, repos))) {
    throw new Error('a file was put into its vault or changed there')
  }
  const { success } = await executeCascadeDelete(id, { deleteExclusiveChats: false, deleteExclusiveImages: false })
  // One that somebody else deleted meanwhile leaves its vault, as their delete does.
  return success ? made.vaultMountPointId : null
}

/**
 * Remove the chat with the lines that had landed, and then the new characters
 * with their vaults. A character that has a place in a chat, or whose vault
 * holds a file that it did not start with, is kept with its vault. What the
 * create of a character could not take back is tried again here. Never throws.
 *
 * @returns the error the import fails with: the failure itself when nothing is
 *   left, else one that says the same and names the chat, each character and
 *   each store that is still here
 */
export async function undoFailedImport(made: ImportedSoFar, failure: unknown, repos: RepositoryContainer): Promise<unknown> {
  const notUndone = failure instanceof CreateNotUndoneError ? failure : null
  const cause = notUndone ? notUndone.cause : failure
  const left: string[] = []
  const remove = async (what: string, id: string, work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (error) {
      left.push(what)
      moduleLogger.error('Something a failed import had made could not be removed', { what, id, error: getErrorMessage(error) })
    }
  }

  const { chat } = made
  if (chat) await remove(`the chat "${chat.title}"`, chat.id, () => repos.chats.delete(chat.id))
  await forEachRow(made.characters, async (character) => {
    const { id, name } = character
    let vaultId: string | null = null
    await remove(`the character "${name}"`, id, async () => { vaultId = await removeCharacter(character, repos) })
    const vault: string | null = vaultId
    if (vault) await remove(`the document store of "${name}"`, vault, () => deleteStore(vault))
  })

  const stray = notUndone?.store
  if (stray) await remove(`the document store "${stray.name}"`, stray.id, () => deleteStore(stray.id))

  moduleLogger.info('Removed what a failed import had made', {
    chatId: chat?.id ?? null,
    characters: made.characters.length,
    left: left.length,
    cause: getErrorMessage(cause),
  })
  if (left.length === 0) return cause
  return new Error(
    `${publicErrorMessage(cause).replace(/[.\s]+$/, '')}. Not everything this import had made could be removed. Still here: ${left.join(', ')}. ` +
      'Look at them before you import the file again, or you may have them twice.',
    { cause },
  )
}
