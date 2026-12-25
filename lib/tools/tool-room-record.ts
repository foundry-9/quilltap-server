/**
 * Tool-room record — which tools each character's last turn left out for
 * room, per chat (#777).
 *
 * The Tools dialog shows a chat's switches, not what a model was offered. When
 * `buildTools` cuts a slate to the model's tool budget (`tool-budget.ts`), a
 * tool that is ticked and never used looks like a model that will not
 * co-operate. The Salon turn notes its cut here, and the tool list route
 * (`GET /api/v1/tools?chatId=`) marks each tool the last turn had no room for,
 * with the character and the model.
 *
 * The cut depends on the profile that answers, so the record is kept per
 * character. It is what the last turn did, held in this process: a chat that
 * has had no turn since the server started has no marks. A turn whose slate
 * fit whole clears its character's entry.
 *
 * @module tools/tool-room-record
 */

import { createCache } from '@/lib/utils/cache'

/** One character's last slate cut in a chat. */
export interface ToolRoomRecord {
  characterId: string
  characterName: string
  /** The model that answered, whose tool budget the slate was cut to. */
  modelName: string
  /** Names of the tools left out for room. Never empty in a stored record. */
  withheld: readonly string[]
}

/** The most chats remembered; the one untouched longest is forgotten first. */
export const MAX_TOOL_ROOM_CHATS = 500

const records = createCache<Map<string, ToolRoomRecord>>('tools.toolRoomRecords', {
  maxEntries: MAX_TOOL_ROOM_CHATS,
})

/** Note a character's slate for its turn: the cut, or (with nothing withheld) that there was none. */
export function recordToolRoom(chatId: string, record: ToolRoomRecord): void {
  const forChat = records.peek(chatId) ?? new Map<string, ToolRoomRecord>()
  if (record.withheld.length > 0) {
    forChat.set(record.characterId, { ...record, withheld: [...record.withheld] })
  } else {
    forChat.delete(record.characterId)
  }
  if (forChat.size === 0) {
    records.delete(chatId)
    return
  }
  // Set again so the chat counts as the most recently touched.
  records.set(chatId, forChat)
}

/** The standing cuts in a chat, one per character whose last turn lost tools. */
export function toolRoomRecordsFor(chatId: string): ToolRoomRecord[] {
  return [...(records.peek(chatId)?.values() ?? [])]
}

/** Forget everything (tests). */
export function clearToolRoomRecords(): void {
  records.clear()
}
