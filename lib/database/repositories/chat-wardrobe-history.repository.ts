/**
 * Database Abstraction Layer - Chat Wardrobe History Repository
 *
 * Backs `chat_wardrobe_history`: per (chat × character) a numbered timeline of
 * the outfits worn there, `0` being what they arrived in, and a cursor
 * (`isCurrent`) on the entry they are wearing now.
 *
 * ## The chokepoint
 *
 * {@link ChatWardrobeHistoryRepository.settle} is the one runtime writer. It
 * is reached from `lib/wardrobe/outfit-change-effects.ts` at the moment Aurora's
 * announcement is scheduled (one entry per announcement, never per slot
 * gesture), and from `applyOutfitSelections` for entry `0`. It always reads the
 * chat's *live* slots itself — never a snapshot the caller passes — and, from
 * the job child, is buffered whole and replayed in the parent after the turn's
 * `commitEquippedOutfit` (`METHOD_OVERRIDES` in
 * `lib/background-jobs/child/child-repositories-proxy.ts`), so the entry
 * records what the chat really holds.
 *
 * `upsertRows` is for restore and import only. Nothing renumbers or prunes.
 *
 * Method names follow the child proxy's prefixes: reads start with `find`,
 * writes with `upsert` / `delete`; `settle` carries an explicit override.
 *
 * Design of record: docs/developer/features/complete/wardrobe-outfit-history.md
 */

import { randomUUID } from 'node:crypto';
import { rawQuery } from '../manager';
import { unitOfWork } from '../unit-of-work';
import { publishRealtime } from '@/lib/realtime/bus';
import { hashEquippedSlots } from '@/lib/wardrobe/outfit-hash';
import {
  CHAT_WARDROBE_HISTORY_COLUMNS,
  CHAT_WARDROBE_HISTORY_INSERT_SQL,
  CHAT_WARDROBE_HISTORY_TABLE,
} from '../backends/sqlite/chat-wardrobe-history-ddl';
import { upsertLedgerRows, type LedgerUpsertOptions } from './ledger-upsert';
import { ledgerLog } from './ledger-rows';
import { safeQuery } from './safe-query';
import type { EveryRow } from './every-row';
import {
  WardrobeHistorySourceSchema,
  type ChatWardrobeHistoryRow,
  type WardrobeHistoryIntent,
  type WardrobeHistorySource,
} from '@/lib/schemas/chat-wardrobe-history.types';
import {
  cloneEquippedSlots,
  makeEmptyEquippedSlots,
  normalizeEquippedSlots,
  type EquippedSlots,
} from '@/lib/schemas/wardrobe.types';
import { getErrorMessage } from '@/lib/error-utils';

const log = ledgerLog('wardrobe-history');

/** How this repository names itself to the main-database guard. */
const MAIN_DB_CALLER = 'Wardrobe history';

/** The slice of the chats repository `settle` reads the live slots through. */
export interface LiveOutfitReader {
  getEquippedOutfitForCharacter(chatId: string, characterId: string): Promise<EquippedSlots | null>;
}

/**
 * Sources whose first entry is the outfit itself: the paths that dress a
 * character for the first time in a chat. Any other source finding no rows is
 * a seat that predates the history, so its prior state is recorded as an
 * empty, seeded `0` before the change.
 */
const ARRIVAL_SOURCES: ReadonlySet<WardrobeHistorySource> = new Set(['chat-start', 'participant-added', 'merge']);

const EMPTY_SLOTS_HASH = hashEquippedSlots(makeEmptyEquippedSlots());

interface RawRow {
  id: string;
  chatId: string;
  characterId: string;
  entryIndex: number | bigint;
  slots: string;
  slotsHash: string;
  source: string;
  actorCharacterId: string | null;
  actorToolName?: string | null;
  isCurrent: number | bigint;
  createdAt: string;
}

function parseSlots(raw: string): EquippedSlots {
  try {
    return normalizeEquippedSlots(JSON.parse(raw));
  } catch {
    return makeEmptyEquippedSlots();
  }
}

function normalizeRow(row: RawRow): ChatWardrobeHistoryRow {
  const source = WardrobeHistorySourceSchema.safeParse(row.source);
  return {
    id: row.id,
    chatId: row.chatId,
    characterId: row.characterId,
    entryIndex: Number(row.entryIndex),
    slots: parseSlots(row.slots),
    slotsHash: row.slotsHash,
    source: source.success ? source.data : 'seeded',
    actorCharacterId: row.actorCharacterId ?? null,
    actorToolName: row.actorToolName ?? null,
    isCurrent: Number(row.isCurrent) === 1,
    createdAt: row.createdAt,
  };
}

/** Positional parameters for {@link CHAT_WARDROBE_HISTORY_INSERT_SQL}. */
function insertParams(row: ChatWardrobeHistoryRow): unknown[] {
  return [
    row.id,
    row.chatId,
    row.characterId,
    row.entryIndex,
    JSON.stringify(row.slots),
    row.slotsHash,
    row.source,
    row.actorCharacterId ?? null,
    row.actorToolName ?? null,
    row.isCurrent ? 1 : 0,
    row.createdAt,
  ];
}

function buildRow(input: {
  chatId: string;
  characterId: string;
  entryIndex: number;
  slots: EquippedSlots;
  source: WardrobeHistorySource;
  actorCharacterId: string | null;
  actorToolName?: string | null;
  at: string;
}): ChatWardrobeHistoryRow {
  const slots = cloneEquippedSlots(input.slots);
  return {
    id: randomUUID(),
    chatId: input.chatId,
    characterId: input.characterId,
    entryIndex: input.entryIndex,
    slots,
    slotsHash: hashEquippedSlots(slots),
    source: input.source,
    actorCharacterId: input.actorCharacterId,
    actorToolName: input.actorToolName ?? null,
    isCurrent: true,
    createdAt: input.at,
  };
}

/** What a `settle` call did, for logs and tests. */
export type SettleOutcome =
  | { kind: 'appended'; entryIndex: number; seeded: boolean }
  | { kind: 'unchanged'; entryIndex: number }
  | { kind: 'cursor-moved'; entryIndex: number }
  | { kind: 'skipped'; reason: string };

export class ChatWardrobeHistoryRepository {
  /** The job applier's write partition: these rows live in the main database. */
  readonly dbTarget = 'main' as const;

  /**
   * @param chats The live-slot reader `settle` consults — the container's own
   *   `ChatsRepository`.
   */
  constructor(private readonly chats?: LiveOutfitReader) {}

  // ============================================================================
  // The chokepoint
  // ============================================================================

  /**
   * Record what an outfit change leaves behind, or move the cursor. The one
   * runtime writer; see the module doc. Never throws: a failure is logged at
   * `warn` and the outfit change it follows stands. From the job child the
   * call is buffered and its return value synthetic — callers discard it.
   */
  async settle(chatId: string, characterId: string, intent: WardrobeHistoryIntent): Promise<SettleOutcome> {
    try {
      const outcome = intent.kind === 'append'
        ? await this.settleAppend(chatId, characterId, intent)
        : this.settleCursor(chatId, characterId, intent.index);
      if (outcome.kind === 'appended' || outcome.kind === 'cursor-moved') {
        publishRealtime('chats', chatId);
      }
      return outcome;
    } catch (error) {
      log.warn('Wardrobe history settle failed; the outfit change stands unrecorded', {
        chatId,
        characterId,
        intent,
        error: getErrorMessage(error),
      });
      return { kind: 'skipped', reason: 'error' };
    }
  }

  private async settleAppend(
    chatId: string,
    characterId: string,
    intent: Extract<WardrobeHistoryIntent, { kind: 'append' }>,
  ): Promise<SettleOutcome> {
    if (!this.chats) {
      throw new Error('ChatWardrobeHistoryRepository.settle needs a chats store');
    }
    const live = (await this.chats.getEquippedOutfitForCharacter(chatId, characterId)) ?? makeEmptyEquippedSlots();
    const liveHash = hashEquippedSlots(live);
    const { source, actorCharacterId, toolName } = intent.provenance;
    const actorToolName = source === 'pascal' ? toolName ?? null : null;
    const at = new Date().toISOString();

    // Read, compare and write in one synchronous transaction, so two settles
    // for the same character cannot both claim max + 1.
    const outcome = unitOfWork('main', MAIN_DB_CALLER, ({ db }): SettleOutcome => {
      const rows = (db
        .prepare(`SELECT * FROM "${CHAT_WARDROBE_HISTORY_TABLE}" WHERE "chatId" = ? AND "characterId" = ? ORDER BY "entryIndex" ASC`)
        .all(chatId, characterId) as RawRow[]).map(normalizeRow);
      const insert = db.prepare(CHAT_WARDROBE_HISTORY_INSERT_SQL);

      if (rows.length === 0) {
        const arrival = ARRIVAL_SOURCES.has(source);
        if (arrival || liveHash === EMPTY_SLOTS_HASH) {
          // The arrival outfit (or, for a seat that predates the history, an
          // empty outfit that is already the truth) is entry 0.
          const row = buildRow({
            chatId,
            characterId,
            entryIndex: 0,
            slots: live,
            source: arrival ? source : 'seeded',
            actorCharacterId: null,
            at,
          });
          insert.run(...insertParams(row));
          return { kind: 'appended', entryIndex: 0, seeded: !arrival };
        }
        // A seat that predates the history and was never dressed: its prior
        // state was, by construction, nothing recorded. Seed an empty 0 and
        // record the change as 1.
        const seed = buildRow({
          chatId,
          characterId,
          entryIndex: 0,
          slots: makeEmptyEquippedSlots(),
          source: 'seeded',
          actorCharacterId: null,
          at,
        });
        seed.isCurrent = false;
        insert.run(...insertParams(seed));
        const next = buildRow({ chatId, characterId, entryIndex: 1, slots: live, source, actorCharacterId: actorCharacterId ?? null, actorToolName, at });
        insert.run(...insertParams(next));
        return { kind: 'appended', entryIndex: 1, seeded: true };
      }

      const current = rows.find((row) => row.isCurrent) ?? rows[rows.length - 1];
      if (current.slotsHash === liveHash) {
        return { kind: 'unchanged', entryIndex: current.entryIndex };
      }

      const nextIndex = rows[rows.length - 1].entryIndex + 1;
      db.prepare(`UPDATE "${CHAT_WARDROBE_HISTORY_TABLE}" SET "isCurrent" = 0 WHERE "chatId" = ? AND "characterId" = ? AND "isCurrent" = 1`)
        .run(chatId, characterId);
      const next = buildRow({ chatId, characterId, entryIndex: nextIndex, slots: live, source, actorCharacterId: actorCharacterId ?? null, actorToolName, at });
      insert.run(...insertParams(next));
      return { kind: 'appended', entryIndex: nextIndex, seeded: false };
    });

    if (outcome.kind === 'unchanged') {
      log.debug('Outfit unchanged since the current entry; nothing recorded', {
        chatId,
        characterId,
        source,
        entryIndex: outcome.entryIndex,
      });
    } else {
      log.debug('Recorded wardrobe history entry', {
        chatId,
        characterId,
        source,
        actorCharacterId: actorCharacterId ?? null,
        actorToolName,
        outcome,
        slotsHash: liveHash,
      });
    }
    return outcome;
  }

  private settleCursor(chatId: string, characterId: string, index: number): SettleOutcome {
    const outcome = unitOfWork('main', MAIN_DB_CALLER, ({ db }): SettleOutcome => {
      const target = db
        .prepare(`SELECT * FROM "${CHAT_WARDROBE_HISTORY_TABLE}" WHERE "chatId" = ? AND "characterId" = ? AND "entryIndex" = ?`)
        .get(chatId, characterId, index) as RawRow | undefined;
      if (!target) return { kind: 'skipped', reason: 'missing-index' };
      db.prepare(`UPDATE "${CHAT_WARDROBE_HISTORY_TABLE}" SET "isCurrent" = 0 WHERE "chatId" = ? AND "characterId" = ? AND "isCurrent" = 1`)
        .run(chatId, characterId);
      db.prepare(`UPDATE "${CHAT_WARDROBE_HISTORY_TABLE}" SET "isCurrent" = 1 WHERE "id" = ?`).run(target.id);
      return { kind: 'cursor-moved', entryIndex: index };
    });

    if (outcome.kind === 'skipped') {
      log.warn('Wardrobe history cursor target missing; cursor left where it was', { chatId, characterId, index });
    } else {
      log.debug('Moved wardrobe history cursor', { chatId, characterId, index });
    }
    return outcome;
  }

  // ============================================================================
  // Writes (restore / import / cleanup)
  // ============================================================================

  /**
   * Restore and import: write rows as given, ids and indices preserved, the
   * slots normalised and re-hashed. A row that would break an invariant (a
   * second current row, a duplicate index) is logged and skipped rather than
   * failing the whole restore.
   */
  async upsertRows(rows: ChatWardrobeHistoryRow[], options?: LedgerUpsertOptions): Promise<number> {
    return upsertLedgerRows({
      insertSql: CHAT_WARDROBE_HISTORY_INSERT_SQL,
      columns: CHAT_WARDROBE_HISTORY_COLUMNS,
      // A row's (chat, character) pair is its identity in the timeline.
      keepOnConflict: ['chatId', 'characterId'],
      params: (row) => {
        const slots = normalizeEquippedSlots(row.slots);
        return insertParams({ ...row, slots, slotsHash: hashEquippedSlots(slots) });
      },
      module: 'wardrobe-history',
      skippedMessage: 'Skipped a wardrobe history row that would break the timeline',
      upsertedMessage: 'Upserted wardrobe history rows',
      describe: (row) => ({ chatId: row.chatId, characterId: row.characterId, entryIndex: row.entryIndex }),
    }, rows, options);
  }

  /** Character deleted: their timelines have no reader. */
  async deleteByCharacter(characterId: string): Promise<void> {
    await rawQuery(`DELETE FROM "${CHAT_WARDROBE_HISTORY_TABLE}" WHERE "characterId" = ?`, [characterId]);
    log.debug('Dropped wardrobe history for a deleted character', { characterId });
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** One character's timeline in a chat, ascending by index. */
  async findEntries(chatId: string, characterId: string): Promise<ChatWardrobeHistoryRow[]> {
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_WARDROBE_HISTORY_TABLE}" WHERE "chatId" = ? AND "characterId" = ? ORDER BY "entryIndex" ASC`,
      [chatId, characterId],
    );
    return rows.map(normalizeRow);
  }

  /**
   * What a character arrived in across their most recent chats, newest first:
   * each timeline's entry `0`, from a real arrival (`chat-start` or
   * `participant-added` — never the backfill's `seeded` rows, which record
   * whatever was worn at migration time, not an opening). The green room
   * reads this so a character stops opening every chat in the same outfit.
   *
   * A full scan of a small table (thousands of rows); no index is needed.
   */
  async findRecentOpenings(
    characterId: string,
    limit: number,
    excludeChatId?: string,
  ): Promise<ChatWardrobeHistoryRow[]> {
    if (limit <= 0) return [];
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_WARDROBE_HISTORY_TABLE}"
        WHERE "characterId" = ? AND "entryIndex" = 0
          AND "source" IN ('chat-start', 'participant-added')
          AND "chatId" != ?
        ORDER BY "createdAt" DESC
        LIMIT ?`,
      [characterId, excludeChatId ?? '', limit],
    );
    log.debug('Read recent opening outfits', { characterId, limit, found: rows.length });
    return rows.map(normalizeRow);
  }

  /** Every row for a chat (export, backup), by character then index. */
  async findByChatId(chatId: string): Promise<ChatWardrobeHistoryRow[]> {
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_WARDROBE_HISTORY_TABLE}" WHERE "chatId" = ? ORDER BY "characterId", "entryIndex" ASC`,
      [chatId],
    );
    return rows.map(normalizeRow);
  }

  /**
   * Every row (backup). None is ever left out: `normalizeRow` takes any.
   *
   * @throws RepositoryReadError
   */
  async readEvery(): Promise<EveryRow<ChatWardrobeHistoryRow>> {
    return safeQuery(async () => {
      const rows = await rawQuery<RawRow[]>(
        `SELECT * FROM "${CHAT_WARDROBE_HISTORY_TABLE}" ORDER BY "chatId", "characterId", "entryIndex" ASC`,
      );
      log.debug('Read every outfit history row', { rows: rows.length });
      return { rows: rows.map(normalizeRow), skipped: [] };
    }, 'Error reading every outfit history row', { collection: CHAT_WARDROBE_HISTORY_TABLE });
  }
}
