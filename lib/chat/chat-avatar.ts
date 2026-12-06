/**
 * A chat's per-character avatar — the one door for binding or clearing it by
 * hand.
 *
 * The chat's `?action=set-avatar` / `remove-avatar` and the disguise wear
 * operations (`lib/disguises/wear.ts`) both call these, so a hand-set face, a
 * disguise's portrait and the face that comes back when a disguise comes off
 * all reach the avatar timeline the same way: the timeline row first (from
 * now on), then the character's `avatarOverrides` entry for the chat.
 *
 * The avatar job's own binding (`bindAvatarToChat`) is separate: it is a
 * generation, not a hand-set face.
 *
 * @module chat/chat-avatar
 */

import { logger } from '@/lib/logger'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { AvatarTimelineSource } from '@/lib/schemas/chat-avatar-timeline.types'

/** Module-tagged logging (a plain wrapper, so a test's logger mock needs no `child`). */
const log = {
  debug: (message: string, meta: Record<string, unknown> = {}) => logger.debug(message, { module: 'chat-avatar', ...meta }),
  warn: (message: string, meta: Record<string, unknown> = {}) => logger.warn(message, { module: 'chat-avatar', ...meta }),
}

export type ChatAvatarOutcome =
  | { ok: true; previousImageId: string | null }
  | { ok: false; reason: 'character-not-found' }

/**
 * Bind `imageId` as a character's face in a chat from now on. `imageId` null
 * with source `disguise` binds the mask placeholder (a disguise with no
 * portrait yet); with any other source it means the character's own avatar.
 */
export async function setChatAvatar(
  repos: Pick<RepositoryContainer, 'characters' | 'avatarTimeline'>,
  input: { chatId: string; characterId: string; imageId: string | null; source: Exclude<AvatarTimelineSource, 'baseline'> },
): Promise<ChatAvatarOutcome> {
  const { chatId, characterId, imageId, source } = input
  const character = await repos.characters.findById(characterId)
  if (!character) return { ok: false, reason: 'character-not-found' }

  const existing = character.avatarOverrides || []
  const prior = existing.find(o => o.chatId === chatId)

  // From now on this chat's bubbles for the character carry this face;
  // earlier bubbles keep theirs.
  await repos.avatarTimeline.record({
    chatId,
    characterId,
    imageId,
    source,
    priorImageId: prior?.imageId ?? null,
  })

  const others = existing.filter(o => o.chatId !== chatId)
  const updated = imageId ? [...others, { chatId, imageId }] : others
  if (updated.length !== existing.length || prior?.imageId !== (imageId ?? undefined)) {
    await repos.characters.update(characterId, { avatarOverrides: updated })
  }
  log.debug('Chat avatar bound', { chatId, characterId, imageId, source, previousImageId: prior?.imageId ?? null })
  return { ok: true, previousImageId: prior?.imageId ?? null }
}

/**
 * Remove a character's per-chat face by hand: their own avatar from here on.
 * Nothing is recorded when the chat had none to remove. (A disguise coming off
 * binds the face from before it through `setChatAvatar`, source
 * `disguise-removed`.)
 */
export async function clearChatAvatar(
  repos: Pick<RepositoryContainer, 'characters' | 'avatarTimeline'>,
  input: { chatId: string; characterId: string; source: 'operator-removed' },
): Promise<ChatAvatarOutcome> {
  const { chatId, characterId, source } = input
  const character = await repos.characters.findById(characterId)
  if (!character) return { ok: false, reason: 'character-not-found' }

  const existing = character.avatarOverrides || []
  const removed = existing.find(o => o.chatId === chatId)
  if (removed) {
    await repos.avatarTimeline.record({
      chatId,
      characterId,
      imageId: null,
      source,
      priorImageId: removed.imageId ?? null,
    })
    await repos.characters.update(characterId, { avatarOverrides: existing.filter(o => o.chatId !== chatId) })
  }
  log.debug('Chat avatar cleared', { chatId, characterId, source, removedImageId: removed?.imageId ?? null })
  return { ok: true, previousImageId: removed?.imageId ?? null }
}
