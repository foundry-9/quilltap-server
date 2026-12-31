/**
 * Deleting a character: the one client request (`DELETE /api/v1/characters/[id]`
 * with the cascade choices from the delete dialog), the preview the dialog reads
 * first, the red button's words and the toast text that reports what went with
 * it. Shared by the Aurora shelf and the character page.
 *
 * Browser-safe.
 *
 * @module lib/characters/delete-character
 */

import { errorSentence } from '@/lib/api/contract/errors'

export interface CharacterDeleteOptions {
  cascadeChats: boolean
  cascadeImages: boolean
}

/** What the DELETE reports it removed alongside the character. */
export interface CharacterDeleteResult {
  deletedChats?: number
  deletedImages?: number
  deletedMemories?: number
  /** Images that were to go and are still there. */
  keptImages?: number
  /** Why, when what uses them could not be read once the character was gone. */
  imagesUnchecked?: string | null
}

/**
 * Send the delete. Throws `Error(failureMessage)` on a non-2xx answer, except a
 * 409: that is a refusal, and its own sentence says why and what can be done. An
 * unreadable success body reads as nothing else removed.
 */
export async function deleteCharacter(
  characterId: string,
  options: CharacterDeleteOptions,
  failureMessage: string,
): Promise<CharacterDeleteResult> {
  const params = new URLSearchParams()
  if (options.cascadeChats) params.set('cascadeChats', 'true')
  if (options.cascadeImages) params.set('cascadeImages', 'true')
  const qs = params.toString()
  const res = await fetch(`/api/v1/characters/${characterId}${qs ? `?${qs}` : ''}`, { method: 'DELETE' })
  if (res.status === 409) throw new Error(errorSentence(await res.json().catch(() => null)) ?? failureMessage)
  if (!res.ok) throw new Error(failureMessage)
  return (await res.json().catch(() => ({}))) as CharacterDeleteResult
}

/**
 * "Name deleted. 2 chats deleted. 1 memory deleted" — only the counts above
 * zero, and the images that were to go and did not.
 */
export function deletionSummary(result: CharacterDeleteResult, name: string): string {
  const parts = [`${name} deleted`]
  const chats = result.deletedChats ?? 0
  const images = result.deletedImages ?? 0
  const memories = result.deletedMemories ?? 0
  if (chats > 0) parts.push(`${chats} chat${chats === 1 ? '' : 's'} deleted`)
  if (images > 0) parts.push(`${images} image${images === 1 ? '' : 's'} deleted`)
  if (memories > 0) parts.push(`${memories} memor${memories === 1 ? 'y' : 'ies'} deleted`)
  const kept = result.keptImages ?? 0
  if (kept > 0) {
    parts.push(result.imagesUnchecked
      ? `${counted(kept, 'image')} kept, for it could not be told who else has need of ${kept === 1 ? 'it' : 'them'}: ${result.imagesUnchecked}`
      : `${counted(kept, 'image')} kept, being wanted elsewhere or unwilling to go`)
  }
  return parts.join('. ')
}

/** A chat held only with this character. */
export interface ExclusiveChat {
  id: string
  title: string
  messageCount: number
  lastMessageAt: string | null
}

/** `GET /api/v1/characters/[id]?action=cascade-preview`: what a delete would take. */
export interface CascadePreview {
  characterId: string
  characterName: string
  exclusiveChats: ExclusiveChat[]
  /** The character's own portraits, which go whether or not the chats do. */
  exclusiveCharacterImageCount: number
  /** What goes as well when the exclusive chats do. */
  exclusiveChatImageCount: number
  totalExclusiveImageCount: number
  /** Why it cannot be told which images may go, or null. None is counted or offered then. */
  imagesUnchecked: string | null
  memoryCount: number
}

function counted(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

/**
 * The red button names everything the click takes: "Delete character",
 * "Delete character and 3 chats", "Delete character and 12 images",
 * "Delete character, 3 chats and 12 images". Memories always go with the
 * character; the body says so, the button does not.
 */
export function characterDeleteLabel(chats: number, images: number): string {
  const extras = [
    chats > 0 ? counted(chats, 'chat') : null,
    images > 0 ? counted(images, 'image') : null,
  ].filter((part): part is string => part !== null)
  if (extras.length === 0) return 'Delete character'
  if (extras.length === 1) return `Delete character and ${extras[0]}`
  return `Delete character, ${extras[0]} and ${extras[1]}`
}
