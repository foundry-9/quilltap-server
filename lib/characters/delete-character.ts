/**
 * Deleting a character: the one client request (`DELETE /api/v1/characters/[id]`
 * with the cascade choices from the delete dialog), the preview the dialog reads
 * first, the red button's words and the toast text that reports what went with
 * it. Shared by the Aurora shelf and the character page, in both UIs.
 *
 * Moved from `components/characters/delete-character.ts` and
 * `components/character-delete-dialog.tsx` (5.0 port, L10). Browser-safe.
 *
 * @module lib/characters/delete-character
 */

export interface CharacterDeleteOptions {
  cascadeChats: boolean
  cascadeImages: boolean
}

/** What the DELETE reports it removed alongside the character. */
export interface CharacterDeleteResult {
  deletedChats?: number
  deletedImages?: number
  deletedMemories?: number
}

/**
 * Send the delete. Throws `Error(failureMessage)` on a non-2xx answer; an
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
  if (!res.ok) throw new Error(failureMessage)
  return (await res.json().catch(() => ({}))) as CharacterDeleteResult
}

/** "Name deleted. 2 chats deleted. 1 memory deleted" — only the counts above zero. */
export function deletionSummary(result: CharacterDeleteResult, name: string): string {
  const parts = [`${name} deleted`]
  const chats = result.deletedChats ?? 0
  const images = result.deletedImages ?? 0
  const memories = result.deletedMemories ?? 0
  if (chats > 0) parts.push(`${chats} chat${chats === 1 ? '' : 's'} deleted`)
  if (images > 0) parts.push(`${images} image${images === 1 ? '' : 's'} deleted`)
  if (memories > 0) parts.push(`${memories} memor${memories === 1 ? 'y' : 'ies'} deleted`)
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
  exclusiveCharacterImageCount: number
  exclusiveChatImageCount: number
  totalExclusiveImageCount: number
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
