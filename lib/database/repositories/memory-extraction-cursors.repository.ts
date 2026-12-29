/**
 * Database Abstraction Layer - Memory Extraction Cursors Repository
 *
 * One row per (chat, extraction pass that keeps a cursor): the last message
 * that pass has read (memory refactor §3.7). The passes read and advance cursors only
 * through `lib/memory/extraction/cursors.ts`; bundles carry them through
 * `lib/memory/extraction/cursor-bundle.ts`.
 *
 * Reads throw on failure rather than answering "no cursor": a pass that took a
 * failed read for an empty cursor would re-read history it has covered, and the
 * catch-up sweep would enqueue a job for every idle chat (review of PR 94).
 * They go through the base's strict finders (`findByFilterOrThrow`,
 * `findOneByFilterOrThrow`): the ordinary ones swallow a failed read and
 * answer empty, so a wrapper around them could never throw (#413).
 *
 * Method names follow the job child's proxy rules: reads start with `find`,
 * writes with `set` / `clear` (see
 * `lib/background-jobs/child/child-repositories-proxy.ts`), so a cursor written
 * here inside a job is buffered and committed with the job's other writes. A
 * fold pass's advance must not wait for that, and goes to the parent instead
 * (`advanceFoldCursor` in `cursors.ts`, #1119).
 *
 * A cursor names a message, so it has to follow that message: a cursor naming
 * one the passes no longer see counts as none, and what it covered can be read
 * again, for a catch-up the whole chat (#1122). When its message is deleted,
 * {@link moveCursorsOffDoomedMessages} steps the cursor back or clears it; a
 * regenerated reply hands its cursor to the new version
 * ({@link MemoryExtractionCursorsRepository.updateForSwipeGroup}). A `turn`
 * advance is applied when its job completes, so its place is worked out then
 * ({@link placeOfAdvance}, #1127).
 */

import type { Database as DatabaseType } from 'better-sqlite3'
import { runAtomicallyOnMainDb } from './main-db'
import { hasUnfinishedTurnExtraction, noteTurnJoined } from './background-jobs.repository'
import { sqlInList } from '../backends/sqlite/in-list'
import { tableExists } from '../backends/sqlite/introspection'
import { liveSwipeVariantIds, withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import {
  MemoryExtractionCursorSchema,
  extractionCursorId,
  type ExtractionCursorMap,
  type ExtractionCursorPass,
  type MemoryExtractionCursor,
} from '@/lib/schemas/memory-extraction-cursor.types'
import { AbstractBaseRepository } from './base.repository'
import { logger } from '@/lib/logger'
import type { TypedQueryFilter } from '../interfaces'

/** A message as far as a cursor's place in the chat needs it. */
interface MessagePlace {
  id: string
  swipeGroupId: string | null
  swipeIndex: number | null
  role: string | null
  systemSender: string | null
}

/**
 * The messages the extraction passes order a chat by (`type: 'message'`, in
 * `getMessages` order), swipe variants included; of one swipe group when given.
 */
function messagePlaces(db: DatabaseType, chatId: string, swipeGroupId?: string): MessagePlace[] {
  return db.prepare(
    `SELECT "id", "swipeGroupId", "swipeIndex", "role", "systemSender" FROM "chat_messages"
      WHERE "chatId" = ? AND "type" = 'message'${swipeGroupId === undefined ? '' : ' AND "swipeGroupId" = ?'}
      ORDER BY "createdAt", rowid`,
  ).all(...(swipeGroupId === undefined ? [chatId] : [chatId, swipeGroupId])) as MessagePlace[]
}

/**
 * The message the passes see in place of `messageId`: itself, or the version
 * that replaced it when the reply was regenerated. Null when the chat has no
 * such message.
 */
function standingMessageId(db: DatabaseType, chatId: string, messageId: string): string | null {
  if (!tableExists(db, 'chat_messages')) return null
  const row = db.prepare('SELECT "swipeGroupId" FROM "chat_messages" WHERE "id" = ? AND "chatId" = ?')
    .get(messageId, chatId) as { swipeGroupId: string | null } | undefined
  if (!row) return null
  if (!row.swipeGroupId) return messageId
  return liveSwipeVariantIds(messagePlaces(db, chatId, row.swipeGroupId)).get(row.swipeGroupId) ?? messageId
}

/** The place of the user message that opens the turn holding the message at `index`; -1 for the greeting, or a chat with none. */
function turnOpenerAt(places: readonly MessagePlace[], index: number): number {
  return places.slice(0, index + 1).findLastIndex(m => m.role === 'USER' && !m.systemSender)
}

/**
 * The openers of the turns that the turn opened at `openerAt` joins when it
 * loses its opener: the nearest one before it that stays (null: the greeting),
 * and any after that one that go too.
 */
function openersJoined(places: readonly MessagePlace[], openerAt: number, doomed: ReadonlySet<string>): Array<string | null> {
  const before = places.slice(0, openerAt).filter(m => m.role === 'USER' && !m.systemSender)
  const stays = before.findLastIndex(m => !doomed.has(m.id))
  const ids = before.slice(Math.max(stays, 0)).map(m => m.id)
  return stays === -1 ? [null, ...ids] : ids
}

/** What a turn's extraction read, for {@link MemoryExtractionCursorsRepository.setCursor} to place its cursor by. */
export interface CursorAdvance {
  /** The turn's messages up to the one named, its opener included. */
  readMessageIds: readonly string[]
  /** The user message that opened the turn; null for a turn without one. */
  turnOpenerMessageId?: string | null
}

/**
 * Where an advance to `messageId` puts a cursor as the chat stands now (#1127):
 * on that message, or the version that replaced it; when it is gone, on the
 * furthest message read that is still in the chat. Null leaves the cursor
 * alone: nothing read is left, the cursor already stands as far on, or the
 * turn's opener was deleted meanwhile and the turn has joined one a job has
 * still to read, for which the cursor must not vouch (#1125).
 */
function placeOfAdvance(db: DatabaseType, chatId: string, cursorId: string, messageId: string, advance: CursorAdvance): string | null {
  const log = (outcome: string, more: object = {}) =>
    logger.debug(`[ExtractionCursors] ${outcome}`, { chatId, cursorId, messageId, ...more })
  const places = tableExists(db, 'chat_messages') ? messagePlaces(db, chatId) : []
  const order = new Map(places.map((m, i) => [m.id, i]))
  const live = liveSwipeVariantIds(places)
  /** Where the version of a message that stands is; -1 when the message is gone. */
  const standingAt = (id: string): number => {
    const group = places[order.get(id) ?? -1]?.swipeGroupId
    return order.get((group && live.get(group)) || id) ?? -1
  }
  const named = standingAt(messageId)
  const target = named !== -1 ? named : Math.max(-1, ...advance.readMessageIds.map(standingAt))
  if (target === -1) {
    log('None of the messages read is in the chat any more; cursor left')
    return null
  }
  const current = db.prepare('SELECT "messageId" FROM "memory_extraction_cursors" WHERE "id" = ?')
    .get(cursorId) as Pick<MemoryExtractionCursor, 'messageId'> | undefined
  if (current && (order.get(current.messageId) ?? -1) >= target) {
    log('Cursor already as far on; left', { current: current.messageId })
    return null
  }
  const opener = advance.turnOpenerMessageId
  // A job of the turn read is no reason to hold back: it is this one, or it
  // reads what comes after (#1130).
  if (opener && !order.has(opener)
    && hasUnfinishedTurnExtraction(db, chatId, places[turnOpenerAt(places, target)]?.id ?? null, opener)) {
    log('The turn read has joined one still to be read; cursor left', { turnOpenerMessageId: opener })
    return null
  }
  if (named === -1) log('The message was deleted; advancing to the furthest one read that is left', { setTo: places[target].id })
  return places[target].id
}

/**
 * Step every cursor of a chat that names one of `doomedIds` back to the nearest
 * earlier message that stays, or clear it when none does (#1122). A fold pass
 * read every message up to there, so nothing is read twice or passed over.
 *
 * The `turn` cursor says that only of the turn it stands in: turns do not wait
 * for each other, so an earlier one may still be unread, its job waiting for a
 * retry. It never steps back past its turn's opener into the turn before; it
 * is cleared instead, and a job then goes by what its own turn's jobs noted
 * (`liveTurnTranscript`, `lib/memory/extraction/turn.ts`). It is cleared too
 * when its turn's opener is deleted, so that the turn joins the one before,
 * while a job has still to read that one (#1125); the cursor need not name a
 * deleted message for that. With no such job it stays: the turn before was
 * read, and clearing the cursor would have the joined lines read again.
 *
 * Call it before the rows go, in the transaction that deletes them: afterwards
 * the cursor's place in the chat is no longer known. Synchronous, so an advance
 * lands wholly before it or wholly after. Returns how many cursors were moved
 * or cleared. A cursor whose message was already missing is left, as its place
 * is unknown.
 */
export function moveCursorsOffDoomedMessages(db: DatabaseType, chatId: string, doomedIds: readonly string[]): number {
  if (doomedIds.length === 0 || !tableExists(db, 'memory_extraction_cursors')) return 0
  const list = sqlInList(doomedIds)
  const cursors = db.prepare(
    `SELECT "id", "pass", "messageId" FROM "memory_extraction_cursors"
      WHERE "chatId" = ? AND ("messageId" IN ${list.sql} OR "pass" = 'turn')`,
  ).all(chatId, ...list.params) as Array<Pick<MemoryExtractionCursor, 'id' | 'pass' | 'messageId'>>
  if (cursors.length === 0) return 0

  const places = messagePlaces(db, chatId)
  const order = new Map(places.map((m, i) => [m.id, i]))
  const doomed = new Set(doomedIds)
  const staying = withoutSupersededSwipes(places.filter(m => !doomed.has(m.id)))
  let moved = 0
  for (const cursor of cursors) {
    const from = order.get(cursor.messageId)
    if (from === undefined) continue
    const nearest = doomed.has(cursor.messageId)
      ? staying.findLast(m => order.get(m.id)! < from)?.id ?? null
      : cursor.messageId
    const openerAt = cursor.pass === 'turn' ? turnOpenerAt(places, from) : -1
    const leavesTurn = nearest !== null && order.get(nearest)! < openerAt
    const joinsUnreadTurn = nearest !== null && !leavesTurn && openerAt !== -1 && doomed.has(places[openerAt].id)
      && openersJoined(places, openerAt, doomed).some(opener => hasUnfinishedTurnExtraction(db, chatId, opener))
    const target = leavesTurn || joinsUnreadTurn ? null : nearest
    if (target === cursor.messageId) continue
    if (target) {
      db.prepare('UPDATE "memory_extraction_cursors" SET "messageId" = ?, "updatedAt" = ? WHERE "id" = ?')
        .run(target, new Date().toISOString(), cursor.id)
    } else {
      db.prepare('DELETE FROM "memory_extraction_cursors" WHERE "id" = ?').run(cursor.id)
    }
    moved++
    logger.debug('[ExtractionCursors] Cursor moved for messages being deleted', {
      chatId, pass: cursor.pass, from: cursor.messageId, messageId: target, leavesTurn, joinsUnreadTurn,
    })
  }
  return moved
}

/**
 * When the user message that opened a turn is deleted and lines of the turn
 * stay, they join the turn before. A job still to read them looks for its turn
 * by the deleted message, so note on it where they went (#1130,
 * {@link noteTurnJoined}).
 *
 * Call it in the transaction that deletes the rows, before they go and after
 * {@link moveCursorsOffDoomedMessages}, which judges by where each job's turn
 * stood until now.
 */
export function noteTurnsJoinedByDeletion(db: DatabaseType, chatId: string, doomedIds: readonly string[]): void {
  if (doomedIds.length === 0 || !tableExists(db, 'background_jobs')) return
  const list = sqlInList(doomedIds)
  const opensTurn = db.prepare(
    `SELECT 1 FROM "chat_messages"
      WHERE "chatId" = ? AND "type" = 'message' AND "role" = 'USER' AND "systemSender" IS NULL AND "id" IN ${list.sql} LIMIT 1`,
  ).get(chatId, ...list.params)
  if (!opensTurn) return

  const doomed = new Set(doomedIds)
  let openerId: string | null = null
  let joinedOpenerId: string | null = null
  let lineIds: string[] = []
  const closeTurn = () => {
    if (openerId && doomed.has(openerId) && lineIds.length > 0) {
      noteTurnJoined(db, chatId, openerId, { turnOpenerMessageId: joinedOpenerId, lineIds })
    }
  }
  for (const m of messagePlaces(db, chatId)) {
    if (m.role === 'USER' && !m.systemSender) {
      closeTurn()
      if (openerId && !doomed.has(openerId)) joinedOpenerId = openerId
      openerId = m.id
      lineIds = []
    } else if (m.role === 'ASSISTANT' && !m.systemSender && !doomed.has(m.id)) {
      lineIds.push(m.id)
    }
  }
  closeTurn()
}

export class MemoryExtractionCursorsRepository extends AbstractBaseRepository<MemoryExtractionCursor> {
  constructor() {
    super('memory_extraction_cursors', MemoryExtractionCursorSchema)
  }

  async create(
    data: Omit<MemoryExtractionCursor, 'id' | 'createdAt' | 'updatedAt'>,
    options?: import('./base.repository').CreateOptions,
  ): Promise<MemoryExtractionCursor> {
    return this._create(data, { ...options, id: options?.id ?? extractionCursorId(data.chatId, data.pass) })
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** A chat's cursors, keyed by pass. Empty when no pass has read the chat; a failed read throws. */
  async findByChatId(chatId: string): Promise<ExtractionCursorMap> {
    const map = toMap(await this.findByFilterOrThrow({ chatId } as TypedQueryFilter<MemoryExtractionCursor>))
    logger.debug('[ExtractionCursors] Read a chat\'s cursors', { chatId, passes: Object.keys(map).length })
    return map
  }

  /** One pass's cursor for a chat, or null when the pass has not read it; a failed read throws. */
  async findCursor(chatId: string, pass: ExtractionCursorPass): Promise<string | null> {
    const row = await this.findOneByFilterOrThrow({ id: extractionCursorId(chatId, pass) } as TypedQueryFilter<MemoryExtractionCursor>)
    logger.debug('[ExtractionCursors] Read a cursor', { chatId, pass, found: row !== null })
    return row?.messageId ?? null
  }

  /** Every chat's cursors (the daily catch-up sweep reads them in one pass); a failed read throws. */
  async findAllByChat(): Promise<Map<string, ExtractionCursorMap>> {
    const byChat = new Map<string, ExtractionCursorMap>()
    for (const row of await this.findByFilterOrThrow({} as TypedQueryFilter<MemoryExtractionCursor>)) {
      const map = byChat.get(row.chatId) ?? {}
      map[row.pass] = row.messageId
      byChat.set(row.chatId, map)
    }
    logger.debug('[ExtractionCursors] Read every chat\'s cursors', { chats: byChat.size })
    return byChat
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Move a chat's cursor for one pass to `messageId` (insert or replace). An
   * upsert in one statement, so two jobs advancing the same cursor cannot
   * collide on the primary key.
   *
   * A reply regenerated since it was read is stored as the version that
   * replaced it. With `onlyIfInChat`, a message the chat no longer has moves
   * nothing. With `advance`, the write is an advance past what a turn's job
   * read: it only moves the cursor forward, and is placed by the chat as it is
   * when the write is applied ({@link placeOfAdvance}, #1127). Answers the
   * message the cursor was set to, or null when it was not.
   */
  async setCursor(
    chatId: string,
    pass: ExtractionCursorPass,
    messageId: string,
    options: { onlyIfInChat?: boolean; advance?: CursorAdvance } = {},
  ): Promise<string | null> {
    return this.safeWrite(
      async () => {
        // Ensures the table exists (and validates the shape) before the raw write.
        await this.getCollection()
        const now = this.getCurrentTimestamp()
        const setTo = runAtomicallyOnMainDb('Extraction cursor', (db) => {
          const standing = options.advance
            ? placeOfAdvance(db, chatId, extractionCursorId(chatId, pass), messageId, options.advance)
            : standingMessageId(db, chatId, messageId)
          if (!standing && (options.onlyIfInChat || options.advance)) return null
          const target = standing ?? messageId
          db.prepare(
            `INSERT INTO "memory_extraction_cursors" ("id", "chatId", "pass", "messageId", "createdAt", "updatedAt")
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT("id") DO UPDATE SET "messageId" = excluded."messageId", "updatedAt" = excluded."updatedAt"`,
          ).run(extractionCursorId(chatId, pass), chatId, pass, target, now, now)
          return target
        })
        logger.debug('[ExtractionCursors] Cursor set', { chatId, pass, messageId, setTo })
        return setTo
      },
      'Error setting extraction cursor',
      { chatId, pass },
    )
  }

  /**
   * Hand every cursor of a chat that names a version of a swipe group to the
   * version that stands (`lib/chat/swipe-variants.ts`). The passes read no
   * other, so a cursor left on a replaced one would be lost (#1122). Call it
   * once a regenerated reply is filed. Answers how many cursors moved.
   */
  async updateForSwipeGroup(chatId: string, swipeGroupId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        await this.getCollection()
        const now = this.getCurrentTimestamp()
        const moved = runAtomicallyOnMainDb('Extraction cursor', (db) => {
          const variants = messagePlaces(db, chatId, swipeGroupId)
          const standing = liveSwipeVariantIds(variants).get(swipeGroupId)
          const replaced = variants.map(m => m.id).filter(id => id !== standing)
          if (!standing || replaced.length === 0) return 0
          const list = sqlInList(replaced)
          return db.prepare(
            `UPDATE "memory_extraction_cursors" SET "messageId" = ?, "updatedAt" = ?
              WHERE "chatId" = ? AND "messageId" IN ${list.sql}`,
          ).run(standing, now, chatId, ...list.params).changes
        })
        logger.debug('[ExtractionCursors] Cursors on a regenerated reply handed to its new version', { chatId, swipeGroupId, moved })
        return moved
      },
      'Error moving extraction cursors to a regenerated reply',
      { chatId, swipeGroupId },
      0,
    )
  }

  /** Forget one pass's cursor for a chat: the pass reads the chat from the start again. */
  async clearCursor(chatId: string, pass: ExtractionCursorPass): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const removed = await this.deleteMany({ id: extractionCursorId(chatId, pass) } as TypedQueryFilter<MemoryExtractionCursor>)
        logger.debug('[ExtractionCursors] Cursor cleared', { chatId, pass, removed })
        return removed > 0
      },
      'Error clearing extraction cursor',
      { chatId, pass },
      false,
    )
  }

  /** Forget every cursor of a chat. */
  async clearForChat(chatId: string): Promise<number> {
    return this.safeQuery(
      async () => this.deleteMany({ chatId } as TypedQueryFilter<MemoryExtractionCursor>),
      'Error clearing extraction cursors for chat',
      { chatId },
      0,
    )
  }
}

function toMap(rows: MemoryExtractionCursor[]): ExtractionCursorMap {
  const map: ExtractionCursorMap = {}
  for (const row of rows) map[row.pass] = row.messageId
  return map
}
