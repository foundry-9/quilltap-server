/**
 * SillyTavern Chat Import/Export
 */

import { liveSwipeVariantIds } from '@/lib/chat/swipe-variants'
import { logger } from '@/lib/logger'

export interface STMessage {
  name: string
  is_user: boolean
  is_name: boolean
  is_group?: boolean
  is_system?: boolean
  send_date: number | string
  mes: string
  swipes?: string[]
  swipe_id?: number
  swipe_info?: Array<{
    send_date: number | string
    gen_started: number
    gen_finished: number
    extra?: Record<string, any>
  }>
  extra?: Record<string, any>
  force_avatar?: string
}

export interface STChat {
  messages: STMessage[]
  chat_metadata?: {
    note_prompt?: string
    note_interval?: number
    note_depth?: number
    note_position?: number
    [key: string]: any
  }
  character_name?: string
  user_name?: string
  create_date?: number | string
}

/** SillyTavern's own compact form: `2023-11-16@07h45m32s`, `2023-5-12 @14h 23m 45s 123ms`. */
const COMPACT_DATE =
  /^(\d{4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\s*@\s*(\d{1,2})\s*h\s*(\d{1,2})\s*m\s*(\d{1,2})\s*s(?:\s*(\d{1,3})\s*ms)?$/i

/**
 * The moment a date in the compact form names, in local time: it carries no
 * zone. Null when a part is out of range (month 13, 31 February, hour 25),
 * which `Date` would roll over into another day. The parts are checked in UTC,
 * so an hour that the clocks skipped here, but not where the file was written,
 * is still a time.
 */
function compactDate([, ...parts]: RegExpExecArray): Date | null {
  const [year, month, day, hour, minute, second, ms] = parts.map((part) => Number(part ?? 0))
  const asWritten = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms))
  const inRange =
    asWritten.getUTCFullYear() === year && asWritten.getUTCMonth() === month - 1 && asWritten.getUTCDate() === day &&
    asWritten.getUTCHours() === hour && asWritten.getUTCMinutes() === minute && asWritten.getUTCSeconds() === second
  return inRange ? new Date(year, month - 1, day, hour, minute, second, ms) : null
}

/** No chat is older than this, so a count that names an earlier moment counts something else. */
const OLDEST_PLAUSIBLE = Date.UTC(2000, 0, 1)

/**
 * The milliseconds a count names: it is one of milliseconds, or, with ten digits
 * before the point, of seconds, which as milliseconds would be in 1970. NaN when
 * neither is a moment a chat can have: a day written as `20231116`, a 0 for "no
 * date".
 */
function countedMoment(count: number): number {
  if (count >= OLDEST_PLAUSIBLE) return count
  return count >= 1e9 && count < 1e10 ? count * 1000 : Number.NaN
}

/**
 * The moment a SillyTavern date names (`send_date`, `create_date`): a count of
 * milliseconds or seconds ({@link countedMoment}), by one rule whether it is a
 * number or digits in text, or a date as text, the compact form
 * ({@link COMPACT_DATE}) included. Null when it cannot tell, a missing date
 * included: the caller knows what stands beside the line, and "now" is never
 * when an old line was said ({@link stChatDates}).
 */
export function parseSendDate(value: unknown): Date | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  let sendDate = typeof value === 'string' ? value.trim() : countedMoment(value)

  if (typeof sendDate === 'string') {
    const compact = COMPACT_DATE.exec(sendDate)
    if (compact) return compactDate(compact)
    // Four digits are a year, as `Date` reads them. `Date` would find a year or a month in others too.
    if (/^-?\d+$/.test(sendDate) && !/^\d{4}$/.test(sendDate)) sendDate = countedMoment(Number(sendDate))
  }

  let parsed = new Date(sendDate)

  // If standard parsing failed, try a format like "November 16, 2025 7:45am"
  if (typeof sendDate === 'string' && Number.isNaN(parsed.getTime())) {
    // Replace ordinal indicators and normalize the string
    const normalized = sendDate
      .replace(/(\d+)(?:st|nd|rd|th)/, '$1')
      .replace(/(\d{1,2}):(\d{2})(am|pm)/i, (match, hours, mins, ampm) => {
        let h = Number.parseInt(hours)
        if (ampm.toLowerCase() === 'pm' && h !== 12) h += 12
        if (ampm.toLowerCase() === 'am' && h === 12) h = 0
        return `${h.toString().padStart(2, '0')}:${mins}`
      })

    parsed = new Date(normalized)
  }

  // A year of more than four digits is a number in the wrong unit, and no row takes it.
  const year = parsed.getUTCFullYear()
  return year >= 0 && year <= 9999 ? parsed : null
}

/** When a file's conversation began, and when each of its lines was said. */
export interface STChatDates {
  /**
   * The date of the chat and of every seat in it. No line is older, so
   * `historyCutFor` hides nothing of the file from a seat with this date.
   */
  startedAt: Date
  /** By file position; `swipes` is empty for a line without alternatives. */
  lines: Array<{ said: Date; swipes: Date[] }>
}

/**
 * The dates of a SillyTavern file. Both importers read them here.
 *
 * A line whose date cannot be read takes the date of the line before it (the
 * latest of its swipes), so the transcript, which is read by date, keeps the
 * order of the file. The first line takes the date of the next one that has
 * one. A swipe with no date of its own takes its line's.
 *
 * The chat began at the file's `create_date` when that can be read and no line
 * is older, else at its oldest line, and never later than now: what is said
 * after the import must not be older than the seats either.
 */
export function stChatDates(stChat: Pick<STChat, 'messages' | 'create_date'>): STChatDates {
  const now = new Date()
  const earlier = (a: Date, b: Date) => (b < a ? b : a)
  const later = (a: Date, b: Date) => (b > a ? b : a)
  const created = parseSendDate(stChat.create_date)

  const read = stChat.messages.map((msg) => {
    const swipeDate = (position: number) => parseSendDate(msg.swipe_info?.[position]?.send_date)
    return {
      said: parseSendDate(msg.send_date) ?? swipeDate(chosenSwipeIndex(msg)),
      swipes: msg.swipes && msg.swipes.length > 1 ? msg.swipes.map((_, position) => swipeDate(position)) : [],
    }
  })

  const nextDated = read
    .map(({ said, swipes }) => [said, ...swipes].filter((date) => date !== null))
    .find((dates) => dates.length > 0)
  let previous = nextDated?.reduce(earlier) ?? earlier(created ?? now, now)
  let oldest = now
  const lines = read.map((line) => {
    const said = line.said ?? previous
    const swipes = line.swipes.map((date) => date ?? said)
    oldest = swipes.reduce(earlier, earlier(oldest, said))
    previous = swipes.reduce(later, said)
    return { said, swipes }
  })
  const startedAt = earlier(created ?? oldest, oldest)

  logger.debug('Dated a SillyTavern chat', {
    context: 'sillytavern-chat',
    lineCount: lines.length,
    undatedLines: read.filter((line) => line.said === null).length,
    createDateRead: created !== null,
    startedAt: startedAt.toISOString(),
  })
  return { startedAt, lines }
}

/**
 * The file position of the swipe SillyTavern was showing: `swipe_id` when it
 * names a swipe that is there, else the swipe whose text is the line's `mes`,
 * else the last one.
 */
export function chosenSwipeIndex(msg: Pick<STMessage, 'mes' | 'swipes' | 'swipe_id'>): number {
  const swipes = msg.swipes ?? []
  if (typeof msg.swipe_id === 'number' && typeof swipes[msg.swipe_id] === 'string') return msg.swipe_id
  const shown = swipes.lastIndexOf(msg.mes)
  return shown >= 0 ? shown : Math.max(swipes.length - 1, 0)
}

/**
 * The `swipeIndex` each swipe of a line is stored under, by file position. In
 * Quilltap the highest index is the variant that stands
 * (`lib/chat/swipe-variants.ts`), so the chosen swipe gets it; the others keep
 * their order below.
 */
export function importedSwipeIndexes(msg: Pick<STMessage, 'mes' | 'swipes' | 'swipe_id'>): number[] {
  const swipes = msg.swipes ?? []
  const chosen = chosenSwipeIndex(msg)
  return swipes.map((_, position) => {
    if (position === chosen) return swipes.length - 1
    return position < chosen ? position : position - 1
  })
}

function recordedExtra(extra: unknown): Record<string, any> | undefined {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return undefined
  return Object.keys(extra).length > 0 ? (extra as Record<string, any>) : undefined
}

/**
 * The `extra` that belongs to one swipe of a line, by file position: what
 * `swipe_info` records for it. The line's own `extra` describes the swipe being
 * shown, so only the chosen swipe takes it, under anything `swipe_info` says.
 * An empty object counts as nothing recorded. Both importers read a swipe's
 * `extra` here.
 */
export function swipeExtra(
  msg: Pick<STMessage, 'mes' | 'swipes' | 'swipe_id' | 'swipe_info' | 'extra'>,
  position: number
): Record<string, any> | undefined {
  const own = recordedExtra(msg.swipe_info?.[position]?.extra)
  if (position !== chosenSwipeIndex(msg)) return own
  const line = recordedExtra(msg.extra)
  return own && line ? { ...line, ...own } : own ?? line
}

/**
 * Import SillyTavern chat to internal format
 */
export function importSTChat(
  stChat: STChat,
  characterId: string
) {
  // If there are swipes, we need to create additional message records
  const allMessages: any[] = []
  const dates = stChatDates(stChat)

  stChat.messages.forEach((msg, index) => {
    const baseMessage = {
      role: msg.is_user ? 'USER' : 'ASSISTANT',
      swipeGroupId: msg.swipes && msg.swipes.length > 1 ? `swipe-${index}` : null,
      createdAt: dates.lines[index].said,
      rawResponse: msg.extra || null,
    }

    if (msg.swipes && msg.swipes.length > 1) {
      // Create a message for each swipe
      const swipeIndexes = importedSwipeIndexes(msg)
      let swipesWithExtra = 0
      msg.swipes.forEach((swipe, swipeIdx) => {
        if (typeof swipe !== 'string') return
        const extra = swipeExtra(msg, swipeIdx)
        if (extra) swipesWithExtra++
        allMessages.push({
          ...baseMessage,
          content: swipe,
          swipeIndex: swipeIndexes[swipeIdx],
          createdAt: dates.lines[index].swipes[swipeIdx],
          rawResponse: extra ?? null,
        })
      })
      logger.debug('Read a SillyTavern line with swipes', {
        context: 'sillytavern-chat',
        characterId,
        line: index,
        swipeCount: msg.swipes.length,
        swipesWithExtra,
      })
    } else {
      // Single message
      allMessages.push({
        ...baseMessage,
        content: msg.mes,
        swipeIndex: 0,
      })
    }
  })

  return {
    messages: allMessages,
    startedAt: dates.startedAt,
    metadata: stChat.chat_metadata,
  }
}

/**
 * A message's `extra` for SillyTavern: whatever came in with it (an imported
 * message keeps SillyTavern's own `extra` in `rawResponse`), plus the
 * reasoning and model Quilltap recorded, under the keys SillyTavern reads.
 */
function exportExtra(msg: any): Record<string, any> | undefined {
  const base: Record<string, any> =
    msg.rawResponse && typeof msg.rawResponse === 'object' && !Array.isArray(msg.rawResponse)
      ? { ...msg.rawResponse }
      : {}
  // Quilltap's own bookkeeping on imported messages, not SillyTavern's.
  delete base.speakerName
  delete base.swipe_info
  if (typeof msg.reasoningContent === 'string' && msg.reasoningContent) {
    base.reasoning = msg.reasoningContent
  }
  if (typeof msg.modelName === 'string' && msg.modelName) {
    base.model = msg.modelName
  }
  return Object.keys(base).length > 0 ? base : undefined
}

/**
 * Export internal chat to SillyTavern format
 *
 * `participantNames` maps a message's `participantId` to the speaker's name and
 * is how multi-character chats attribute each line to its real author. When a
 * message has no `participantId` (single-character / legacy chats) or it isn't
 * in the map, we fall back to the role-based `characterName` / `userName`.
 * User-controlled characters are included in the map, so their lines export
 * under the character's name — not the human operator's.
 */
export function exportSTChat(
  chat: any,
  messages: any[],
  characterName: string,
  userName: string = 'User',
  participantNames?: Map<string, string>
): STChat {
  // Resolve the displayed speaker for a single message.
  const resolveName = (msg: any): string => {
    if (msg.participantId) {
      const name = participantNames?.get(msg.participantId)
      if (name) return name
    }
    return msg.role === 'USER' ? userName : characterName
  }

  const exported = messages.filter((m) => m.role !== 'SYSTEM')

  // Group messages by swipeGroupId
  const messageGroups = new Map<string, any[]>()
  for (const msg of exported) {
    if (!msg.swipeGroupId) continue
    const group = messageGroups.get(msg.swipeGroupId)
    if (group) group.push(msg)
    else messageGroups.set(msg.swipeGroupId, [msg])
  }
  const standingIds = liveSwipeVariantIds(exported)

  // Convert to ST format
  const stMessages: STMessage[] = []
  const writtenGroups = new Set<string>()

  exported.forEach((msg) => {
    if (msg.swipeGroupId) {
      // One line per group, where its first stored variant sits
      if (writtenGroups.has(msg.swipeGroupId)) return
      writtenGroups.add(msg.swipeGroupId)

      const variants = [...messageGroups.get(msg.swipeGroupId)!].sort(
        (a, b) => (a.swipeIndex ?? 0) - (b.swipeIndex ?? 0)
      )
      const standingId = standingIds.get(msg.swipeGroupId)
      const swipeId = variants.findIndex((m) => m.id === standingId)
      const standing = variants[swipeId]

      stMessages.push({
        name: resolveName(standing),
        is_user: standing.role === 'USER',
        is_name: true,
        send_date: standing.createdAt.getTime(),
        mes: standing.content,
        swipes: variants.map((m) => m.content),
        swipe_id: swipeId,
        swipe_info: variants.map((m) => ({
          send_date: m.createdAt.getTime(),
          gen_started: m.createdAt.getTime(),
          gen_finished: m.createdAt.getTime(),
          extra: exportExtra(m) ?? {},
        })),
        extra: exportExtra(standing),
      })
    } else {
      // Regular message without swipes
      stMessages.push({
        name: resolveName(msg),
        is_user: msg.role === 'USER',
        is_name: true,
        send_date: msg.createdAt.getTime(),
        mes: msg.content,
        extra: exportExtra(msg),
      })
    }
  })

  logger.debug('Built a SillyTavern chat export', {
    context: 'sillytavern-chat',
    chatId: chat.id,
    messageCount: stMessages.length,
    swipeGroupCount: writtenGroups.size,
  })

  return {
    messages: stMessages,
    chat_metadata: chat.sillyTavernMetadata || {},
    character_name: characterName,
    user_name: userName,
    create_date: chat.createdAt.getTime(),
  }
}

/**
 * Export internal chat to SillyTavern JSONL format
 *
 * SillyTavern uses JSONL (JSON Lines) format where:
 * - First line: Header with user_name, character_name, create_date, chat_metadata
 * - Subsequent lines: Individual message objects
 *
 * Each line is a complete JSON object, allowing streaming reads/writes.
 */
export function exportSTChatAsJSONL(
  chat: any,
  messages: any[],
  characterName: string,
  userName: string = 'User',
  participantNames?: Map<string, string>
): string {
  const stChat = exportSTChat(chat, messages, characterName, userName, participantNames)

  const lines: string[] = []

  // First line: Header with metadata
  const header = {
    user_name: stChat.user_name,
    character_name: stChat.character_name,
    create_date: stChat.create_date,
    chat_metadata: stChat.chat_metadata || {},
  }
  lines.push(JSON.stringify(header))

  // Subsequent lines: Individual messages
  for (const message of stChat.messages) {
    lines.push(JSON.stringify(message))
  }

  return lines.join('\n')
}
