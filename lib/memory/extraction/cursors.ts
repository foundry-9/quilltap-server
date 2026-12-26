/**
 * Extraction cursors (memory refactor §3.7): where a fold-grain pass has read
 * a chat to.
 *
 * A pass reads through a {@link CursorStore}. The live store reads and writes
 * `memory_extraction_cursors`; the dry run's store holds them in memory,
 * starting where a regenerate would (no cursors), so a preview reads the whole
 * history and never moves a real cursor.
 *
 * A fold-grain advance commits in the parent at once, as the memories of the
 * slice it covers did ({@link advanceFoldCursor}). Held back with the job's
 * other writes, a second fold in the job would not see it and a failed job
 * would drop it, and the slice would be read, and remembered, twice (#1119).
 * The `turn` cursor stays with its job's buffered writes: the next job of the
 * turn waits for that job to finish and relies on the two landing together
 * (#956). A message can be deleted before then, so the repository places the
 * cursor as the write is applied (`setCursor`'s `advance`, #1127).
 *
 * @module memory/extraction/cursors
 */

import { getRepositories } from '@/lib/repositories/factory'
import type { ExtractionCursorMap, ExtractionCursorPass, FoldCursorPass } from '@/lib/schemas/memory-extraction-cursor.types'
import { logger } from '@/lib/logger'
import { isJobChild } from '@/lib/process/runtime'
import { askMemoryHost } from '../admission'
import { createKeyedLock } from '@/lib/utils/keyed-lock'

/** Where one pass has read one chat to; `afterMessageId: null` means from the start. */
export interface ExtractionCursor {
  chatId: string
  pass: ExtractionCursorPass
  afterMessageId: string | null
}

export interface CursorStore {
  read(pass: ExtractionCursorPass): Promise<ExtractionCursor>
  /**
   * Move the cursor to `messageId` — only ever past messages the pass's window
   * covered. `readMessageIds` are the messages just read: should `messageId`
   * have been deleted meanwhile, a live cursor goes to the furthest of them
   * still in the chat, and never backwards. `turnOpenerMessageId` is the
   * opener of the turn read, for the `turn` cursor.
   *
   * Answers where the live fold cursor stands afterwards: normally
   * `messageId`, the version that replaced it when it was regenerated
   * meanwhile, an earlier message when it is gone, or a later one when another
   * job had already read further. Null when none of the messages read is left
   * in the chat, so the cursor was not touched. The `turn` cursor, whose write
   * is applied later, and the in-memory store answer `messageId` as given.
   */
  advance(
    pass: ExtractionCursorPass,
    messageId: string,
    readMessageIds?: readonly string[],
    turnOpenerMessageId?: string | null,
  ): Promise<string | null>
  clear(pass: ExtractionCursorPass): Promise<void>
}

/** A fold-grain cursor's move. Plain data: it may cross the host-RPC wire. */
export interface FoldCursorAdvance {
  chatId: string
  pass: FoldCursorPass
  messageId: string
  /** The messages the slice read (see {@link CursorStore.advance}). */
  readMessageIds: string[]
}

/** One move at a time per cursor, so two folds of a chat compare against what the other left. */
const foldCursorLock = createKeyedLock('memory.extraction.foldCursors')

/**
 * The parent's half of {@link advanceFoldCursor} (the host-RPC entry point).
 * An advance only moves the cursor forward in the chat's message order, so a
 * fold over early turns cannot take back what another job has read. A cursor
 * naming a message the chat no longer has counts as absent, as the passes treat
 * it; one whose message is deleted or regenerated is moved, or cleared, as that
 * happens (#1122).
 * Answers where the cursor stands afterwards (see {@link CursorStore.advance}).
 */
export function advanceFoldCursorOnHost(move: FoldCursorAdvance): Promise<string | null> {
  return foldCursorLock(`${move.chatId}:${move.pass}`, () => advanceUnderLock(move))
}

async function advanceUnderLock(move: FoldCursorAdvance): Promise<string | null> {
  const { chatId, pass, messageId, readMessageIds } = move
  const repos = getRepositories()
  for (;;) {
    const order = new Map((await repos.chats.getMessages(chatId)).map((m, i) => [m.id, i]))
    const at = (id: string | null) => (id ? order.get(id) ?? -1 : -1)
    const target = [messageId, ...readMessageIds].reduce((furthest, id) => (at(id) > at(furthest) ? id : furthest))
    if (at(target) === -1) {
      logger.debug('[ExtractionCursors] None of the messages read is in the chat any more; cursor left', { chatId, pass, messageId })
      return null
    }
    // Read last, so nothing but the write itself follows it.
    const current = await repos.memoryExtractionCursors.findCursor(chatId, pass)
    if (at(current) >= at(target)) {
      logger.debug('[ExtractionCursors] Cursor already as far on; left', { chatId, pass, current, messageId: target })
      return current
    }
    const standsAt = await repos.memoryExtractionCursors.setCursor(chatId, pass, target, { onlyIfInChat: true })
    if (standsAt) {
      logger.debug('[ExtractionCursors] Advanced', { chatId, pass, from: current, messageId: standsAt })
      return standsAt
    }
    logger.debug('[ExtractionCursors] The message was deleted at that moment; placing the cursor again', { chatId, pass, messageId: target })
  }
}

/** Move a chat's fold-grain cursor forward, committed at once from either process: over host-RPC from the job child. */
async function advanceFoldCursor(move: FoldCursorAdvance): Promise<string | null> {
  if (!isJobChild()) return advanceFoldCursorOnHost(move)
  logger.debug('[ExtractionCursors] Job child: asking the parent to advance', {
    chatId: move.chatId, pass: move.pass, messageId: move.messageId,
  })
  const standsAt = await askMemoryHost<string | null>('advanceFoldCursor', move)
  logger.debug('[ExtractionCursors] Job child: the parent answered', { chatId: move.chatId, pass: move.pass, standsAt })
  return standsAt
}

/** The chat's real cursors. */
export function liveCursorStore(chatId: string): CursorStore {
  const repo = () => getRepositories().memoryExtractionCursors
  return {
    async read(pass) {
      return { chatId, pass, afterMessageId: await repo().findCursor(chatId, pass) }
    },
    async advance(pass, messageId, readMessageIds = [], turnOpenerMessageId = null) {
      if (pass !== 'turn') {
        return advanceFoldCursor({ chatId, pass, messageId, readMessageIds: [...readMessageIds] })
      }
      await repo().setCursor(chatId, pass, messageId, {
        advance: { readMessageIds: [...readMessageIds], turnOpenerMessageId },
      })
      logger.debug('[ExtractionCursors] Turn cursor advance written', { chatId, pass, messageId, read: readMessageIds.length })
      return messageId
    },
    async clear(pass) {
      await repo().clearCursor(chatId, pass)
    },
  }
}

/** Cursors held in memory (the dry run). Starts at `initial`, empty by default. */
export function memoryCursorStore(chatId: string, initial: ExtractionCursorMap = {}): CursorStore & {
  snapshot(): ExtractionCursorMap
} {
  const cursors: ExtractionCursorMap = { ...initial }
  return {
    async read(pass) {
      return { chatId, pass, afterMessageId: cursors[pass] ?? null }
    },
    async advance(pass, messageId) {
      cursors[pass] = messageId
      return messageId
    },
    async clear(pass) {
      delete cursors[pass]
    },
    snapshot: () => ({ ...cursors }),
  }
}
