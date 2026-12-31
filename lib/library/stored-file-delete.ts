/**
 * The client half of the one delete door (`deleteStoredFile`, refactor 4.17
 * file identity spec §5.8). Every route that deletes a stored file checks
 * what uses it first and refuses a file in use with `FILE_HAS_ASSOCIATIONS`
 * and the list. `requestStoredFileDelete` sends the delete; when it is
 * refused so, it shows the list in a destructive confirmation and, on a yes,
 * sends it again with `dissociate=true`, which takes the file out of those
 * uses before it goes. Deletes stay permanent (owner decision 16): only the
 * confirmation says more.
 *
 * The caller asks its own first question ("Delete this file?"); this one is
 * the second, asked only when there is something to say.
 *
 * `requestStoredFolderDelete` is the same exchange for a folder deleted with
 * everything in it, which the server refuses as one.
 *
 * Used by the app: each hands in its own confirmation dialog.
 *
 * @module lib/library/stored-file-delete
 */

import { ApiFetchError, apiFetch } from '@/lib/query/fetcher'
import type { ConfirmFn } from '@/lib/ui/confirm'

/** What a refused delete says uses the file (`getFileAssociations`). */
export interface StoredFileUses {
  characters: Array<{ id: string; name: string; usage: string }>
  messages: Array<{ chatId: string; chatName: string; messageId: string }>
  /** It is the operator's profile picture. */
  profile?: true
  /** The chats the file was uploaded to or made in; only a delete through a chat's file says so. */
  filedForChats?: string[]
}

/** The uses a delete was refused for, or null when the error is anything else. */
export function storedFileUsesOf(error: unknown): StoredFileUses | null {
  if (!(error instanceof ApiFetchError) || error.status !== 400) return null
  const details = (error.info as { details?: { code?: string; associations?: StoredFileUses; filedForChats?: string[] } } | undefined)?.details
  if (details?.code !== 'FILE_HAS_ASSOCIATIONS' || !details.associations) return null
  return { ...details.associations, ...(details.filedForChats && { filedForChats: details.filedForChats }) }
}

/** Each use on a line of its own. */
function useLines(uses: StoredFileUses): string[] {
  const lines: string[] = []
  for (const character of uses.characters) {
    lines.push(character.usage === 'default' ? `• ${character.name}’s portrait` : `• ${character.name}’s avatar in a chat`)
  }
  if (uses.profile) lines.push('• your own portrait, on your profile')
  const byChat = new Map<string, { name: string; count: number }>()
  for (const message of uses.messages) {
    const entry = byChat.get(message.chatId) ?? { name: message.chatName, count: 0 }
    entry.count++
    byChat.set(message.chatId, entry)
  }
  for (const { name, count } of byChat.values()) {
    lines.push(count === 1 ? `• attached to a message in “${name}”` : `• attached to ${count} messages in “${name}”`)
  }
  return lines
}

/**
 * The confirmation's text: the file, each use on its own line, and what a yes
 * does. Asked from a chat (`chatId`) that the file was not uploaded to or made
 * in, it says that the original goes too.
 */
export function describeStoredFileUses(fileName: string, uses: StoredFileUses, chatId?: string): string {
  return [
    `“${fileName}” is still in use:`,
    ...useLines(uses),
    ...(chatId && !isChatsOwn(uses, chatId)
      ? ['', 'It was not uploaded to this chat or made in it. This deletes the original from where it is kept, such as a document store or a photo album.']
      : []),
    '',
    'Delete it anyway? Each of these loses it, and a message that carried it gets a note that its attachment was deleted.',
  ].join('\n')
}

/** The file was uploaded to this chat or made in it, as far as the refusal says. */
function isChatsOwn(uses: StoredFileUses, chatId: string): boolean {
  return uses.filedForChats?.includes(chatId) === true
}

/** The same for a folder: what uses the files inside it. */
export function describeStoredFolderUses(name: string, uses: StoredFileUses): string {
  return [
    `Files in the folder “${name}” are still in use:`,
    ...useLines(uses),
    '',
    'Delete them anyway? Each of these loses its file, and a message that carried one gets a note that its attachment was deleted.',
  ].join('\n')
}

/** `url` with `dissociate=true` added to whatever query it has. */
export function withDissociate(url: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}dissociate=true`
}

export interface DeleteStoredFileRequestOptions {
  /**
   * Uses the caller's own confirmation already covered (a chat's delete of a
   * picture attached in that chat): when every use is one of these, the
   * delete goes ahead with `dissociate=true` without a second question.
   */
  expectedUses?: (uses: StoredFileUses) => boolean
  /** The chat the delete is asked from, so that the second question can say when the file is not that chat's own. */
  chatId?: string
}

/**
 * The file is this chat's own and every use is a message in it: what a chat's
 * own delete of its picture expects. A file attached from a store is not the
 * chat's own, and its original never goes on the chat's question alone.
 */
export function onlyInChat(chatId: string | null | undefined): (uses: StoredFileUses) => boolean {
  return (uses) => !!chatId && isChatsOwn(uses, chatId) && uses.characters.length === 0 && !uses.profile && uses.messages.every((m) => m.chatId === chatId)
}

/**
 * Send a stored file's delete; if it is refused for what uses the file, show
 * the uses and, on a yes, send it again with `dissociate=true`. Answers
 * `'deleted'`, or `'kept'` when the user said no to the second question.
 * Any other failure is thrown.
 */
export async function requestStoredFileDelete(
  confirm: ConfirmFn,
  url: string,
  fileName: string,
  opts: DeleteStoredFileRequestOptions = {},
): Promise<'deleted' | 'kept'> {
  try {
    await apiFetch(url, { method: 'DELETE' })
    return 'deleted'
  } catch (error) {
    const uses = storedFileUsesOf(error)
    if (!uses) throw error
    if (opts.expectedUses?.(uses)) {
      await apiFetch(withDissociate(url), { method: 'DELETE' })
      return 'deleted'
    }
    const confirmed = await confirm({
      body: describeStoredFileUses(fileName, uses, opts.chatId),
      confirmLabel: 'Delete file',
      tone: 'danger',
    })
    if (!confirmed) return 'kept'
    await apiFetch(withDissociate(url), { method: 'DELETE' })
    return 'deleted'
  }
}

/**
 * Delete a folder with everything in it through `send`; if it is refused for
 * what uses the files inside, show the uses and, on a yes, send it again with
 * `dissociate`. Answers as {@link requestStoredFileDelete} does.
 */
export async function requestStoredFolderDelete(
  confirm: ConfirmFn,
  send: (opts: { dissociate: boolean }) => Promise<unknown>,
  name: string,
): Promise<'deleted' | 'kept'> {
  try {
    await send({ dissociate: false })
    return 'deleted'
  } catch (error) {
    const uses = storedFileUsesOf(error)
    if (!uses) throw error
    const confirmed = await confirm({
      body: describeStoredFolderUses(name, uses),
      confirmLabel: 'Delete folder',
      tone: 'danger',
    })
    if (!confirmed) return 'kept'
    await send({ dissociate: true })
    return 'deleted'
  }
}
