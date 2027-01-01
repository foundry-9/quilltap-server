/**
 * Database Abstraction Layer - Chat Disguise Timeline Repository
 *
 * Backs `chat_disguise_timeline`, the disguise ledger: per (chat × seat) the
 * dated rows that put a disguise on, take it off, refresh it or let more
 * seats in on it. The current state of a seat is its latest row.
 *
 * ## The chokepoint
 *
 * {@link ChatDisguiseTimelineRepository.record} is the writer for a seat that
 * is in the room already, and only `lib/disguises/wear.ts` calls it. A seat
 * that arrives in a disguise is saved with its row, and a chat with the rows of
 * its seats: `ChatsRepository` writes those through {@link appendDisguiseRow}
 * and {@link insertDisguiseRows}, inside its own transaction (a fence holds
 * both). One transaction assigns the row's `entryIndex` and drops the stored
 * prompts built from it; `record`
 * publishes `chats` and never throws. From the job child it is buffered whole
 * and replayed in the parent (`METHOD_OVERRIDES`), so a caller there must hand
 * the row on in memory and never read the ledger back.
 *
 * `upsertRows` is for restore and import.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("The ledger").
 */

import { randomUUID } from 'node:crypto';
import { rawQuery } from '../manager';
import { unitOfWork, type UnitOfWork } from '../unit-of-work';
import { chats } from '../tables/chats';
import { publishRealtime } from '@/lib/realtime/bus';
import {
  CHAT_DISGUISE_TIMELINE_COLUMNS,
  CHAT_DISGUISE_TIMELINE_INSERT_SQL,
  CHAT_DISGUISE_TIMELINE_TABLE,
} from '../backends/sqlite/chat-disguise-timeline-ddl';
import { sqlInList } from '../backends/sqlite/in-list';
import { upsertLedgerRows, type LedgerUpsertOptions } from './ledger-upsert';
import { ledgerLog } from './ledger-rows';
import { promptsChanged } from './stored-prompts';
import { safeQuery } from './safe-query';
import { keepSound } from './stored-row';
import type { EveryRow } from './every-row';
import {
  ChatDisguiseTimelineRowSchema,
  type ChatDisguiseTimelineRow,
  type DisguiseLedgerEntryInput,
} from '@/lib/schemas/chat-disguise-timeline.types';
import { StoredDisguiseSnapshotSchema } from '@/lib/schemas/disguise.types';
import { getErrorMessage } from '@/lib/error-utils';

const log = ledgerLog('disguise-timeline');

type RawRow = Record<(typeof CHAT_DISGUISE_TIMELINE_COLUMNS)[number], unknown>;

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string' || text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A stored row, or the schema's `ZodError` when it no longer validates. */
function parseRow(row: RawRow): ChatDisguiseTimelineRow {
  const snapshotRaw = parseJson(row.snapshot);
  const snapshot = snapshotRaw ? StoredDisguiseSnapshotSchema.safeParse(snapshotRaw) : null;
  if (snapshot && !snapshot.success) {
    log.warn('A disguise ledger row\'s snapshot does not validate; the row reads without one', {
      id: row.id,
      chatId: row.chatId,
      issues: snapshot.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    });
  }
  return ChatDisguiseTimelineRowSchema.parse({
    ...row,
    entryIndex: Number(row.entryIndex),
    outfitEntryBefore: row.outfitEntryBefore === null || row.outfitEntryBefore === undefined ? null : Number(row.outfitEntryBefore),
    snapshot: snapshot && snapshot.success ? snapshot.data : null,
    // Every write stores JSON here, so a value that does not parse is damage:
    // read it as nobody in on the secret, never as everybody.
    knownTo: parseJson(row.knownTo) ?? [],
  });
}

/** The rows that validate, and the ones left out: the ledger reads past them. */
const rowsOf = (raw: readonly RawRow[]): EveryRow<ChatDisguiseTimelineRow> =>
  keepSound(CHAT_DISGUISE_TIMELINE_TABLE, raw, (row) => parseRow(row as RawRow));

function insertParams(row: ChatDisguiseTimelineRow): unknown[] {
  return [
    row.id, row.chatId, row.participantId, row.characterId, row.entryIndex, row.effectiveAt, row.kind,
    row.disguiseId, row.disguiseName, row.snapshot ? JSON.stringify(row.snapshot) : null, row.announcement,
    JSON.stringify(row.knownTo), row.outfitEntryBefore, row.sourceMountPointId, row.sourcePath, row.hostMessageId,
    row.source, row.createdAt,
  ];
}

const ORDER = `ORDER BY "participantId", "entryIndex" ASC`;

/** Put rows in as they are given, inside the caller's transaction: a chat's, as it is made. */
export function insertDisguiseRows(tx: UnitOfWork<'main'>, rows: readonly ChatDisguiseTimelineRow[]): void {
  const insert = tx.db.prepare(CHAT_DISGUISE_TIMELINE_INSERT_SQL);
  for (const row of rows) insert.run(...insertParams(row));
  tx.afterCommit(() => {
    for (const chatId of new Set(rows.map((row) => row.chatId))) publishRealtime('chats', chatId);
  });
}

/**
 * Append one row to a seat's ledger, inside the caller's transaction. A row of
 * a seat the operator plays drops every stored prompt of the chat: each was
 * built from it, and is compiled again.
 */
export function appendDisguiseRow(tx: UnitOfWork<'main'>, entry: DisguiseLedgerEntryInput): ChatDisguiseTimelineRow {
  const latest = tx.db
    .prepare(
      `SELECT MAX("entryIndex") AS "max" FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "chatId" = ? AND "participantId" = ?`,
    )
    .get(entry.chatId, entry.participantId) as { max: number | null } | undefined;
  const row: ChatDisguiseTimelineRow = {
    ...entry,
    id: entry.id ?? randomUUID(),
    entryIndex: latest?.max === null || latest?.max === undefined ? 0 : Number(latest.max) + 1,
    createdAt: new Date().toISOString(),
  };
  tx.db.prepare(CHAT_DISGUISE_TIMELINE_INSERT_SQL).run(...insertParams(row));
  if (row.kind !== 'audience') {
    const [chat] = tx.table(chats).select({ id: row.chatId }, { columns: ['participants'] });
    const played = chat?.participants.find((p) => p.id === row.participantId)?.controlledBy === 'user';
    if (played) {
      tx.table(chats).updateById(row.chatId, { compiledIdentityStacks: null });
      promptsChanged(row.chatId);
    }
    log.debug('Appended a disguise ledger row', { chatId: row.chatId, participantId: row.participantId, kind: row.kind, promptsDropped: played });
  }
  tx.afterCommit(() => publishRealtime('chats', row.chatId));
  return row;
}

export class ChatDisguiseTimelineRepository {
  /** The job applier's write partition: these rows live in the main database. */
  readonly dbTarget = 'main' as const;

  /**
   * Append one row to the ledger of a seat in the room; see the module
   * doc. Returns the row written, or null when it could not be (logged at
   * `warn`). From the job child the call is buffered and returns nothing
   * useful — callers there keep the row they built.
   */
  async record(entry: DisguiseLedgerEntryInput): Promise<ChatDisguiseTimelineRow | null> {
    try {
      const row = unitOfWork('main', 'Disguise ledger', (tx) => appendDisguiseRow(tx, entry));
      log.debug('Recorded disguise ledger row', {
        chatId: entry.chatId,
        participantId: entry.participantId,
        kind: entry.kind,
        disguiseId: entry.disguiseId,
        announcement: entry.announcement,
        entryIndex: row.entryIndex,
        source: entry.source,
      });
      return row;
    } catch (error) {
      log.warn('Disguise ledger record failed', {
        chatId: entry.chatId,
        participantId: entry.participantId,
        kind: entry.kind,
        error: getErrorMessage(error),
      });
      return null;
    }
  }

  /** Restore and import: write rows as given, ids preserved. A failing row is logged and skipped. */
  async upsertRows(rows: ChatDisguiseTimelineRow[], options?: LedgerUpsertOptions): Promise<number> {
    const written = await upsertLedgerRows({
      insertSql: CHAT_DISGUISE_TIMELINE_INSERT_SQL,
      columns: CHAT_DISGUISE_TIMELINE_COLUMNS,
      params: insertParams,
      module: 'disguise-timeline',
      skippedMessage: 'Skipped a disguise ledger row that could not be written',
      upsertedMessage: 'Upserted disguise ledger rows',
      describe: (row) => ({ chatId: row.chatId, participantId: row.participantId }),
    }, rows, options);
    if (written > 0) {
      for (const chatId of new Set(rows.map((r) => r.chatId))) publishRealtime('chats', chatId);
    }
    return written;
  }

  /** Character deleted: their wearings have no reader. */
  async deleteByCharacter(characterId: string): Promise<void> {
    await rawQuery(`DELETE FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "characterId" = ?`, [characterId]);
    log.debug('Dropped disguise ledger rows for a deleted character', { characterId });
  }

  /**
   * Every row for a chat, by seat then entry. The one read a turn, a job or a
   * request makes (`loadDisguiseLedger`).
   *
   * @throws RepositoryReadError
   */
  async findByChatId(chatId: string): Promise<ChatDisguiseTimelineRow[]> {
    return safeQuery(async () => {
      const rows = await rawQuery<RawRow[]>(
        `SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "chatId" = ? ${ORDER}`,
        [chatId],
      );
      return rowsOf(rows).rows;
    }, 'Error finding a chat\'s disguise ledger rows', { collection: CHAT_DISGUISE_TIMELINE_TABLE, chatId });
  }

  /** Every row that names a disguise (the post: who has worn it, and where). */
  async findByDisguiseId(disguiseId: string): Promise<ChatDisguiseTimelineRow[]> {
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "disguiseId" = ? ORDER BY "effectiveAt" ASC, "createdAt" ASC`,
      [disguiseId],
    );
    return rowsOf(rows).rows;
  }

  /** Every row in chats where these seats sit (the post: disguises a sender has met). */
  async findByChatIds(chatIds: readonly string[]): Promise<ChatDisguiseTimelineRow[]> {
    if (chatIds.length === 0) return [];
    const list = sqlInList(chatIds);
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "chatId" IN ${list.sql}
        ORDER BY "effectiveAt" ASC, "createdAt" ASC`,
      list.params,
    );
    return rowsOf(rows).rows;
  }

  /** The disguises a character has worn anywhere (the avatar rolls leave their pictures out). */
  async findDisguiseIdsWornBy(characterId: string): Promise<string[]> {
    const rows = await rawQuery<Array<{ disguiseId: string }>>(
      `SELECT DISTINCT "disguiseId" FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "characterId" = ? AND "disguiseId" IS NOT NULL`,
      [characterId],
    );
    return rows.map((r) => r.disguiseId);
  }

  /**
   * The portrait ids in the snapshots of every row this character wore, or
   * whose disguise came from this store (the archive prune keeps these: a
   * chat's disguised bubbles still draw with them).
   */
  async findPortraitImageIdsFor(characterId: string, sourceMountPointId: string): Promise<string[]> {
    const rows = await rawQuery<Array<{ snapshot: unknown }>>(
      `SELECT "snapshot" FROM "${CHAT_DISGUISE_TIMELINE_TABLE}"
        WHERE ("characterId" = ? OR "sourceMountPointId" = ?) AND "snapshot" IS NOT NULL`,
      [characterId, sourceMountPointId],
    );
    const ids = new Set<string>();
    for (const row of rows) {
      const snapshot = parseJson(row.snapshot) as { portraitImageId?: unknown } | null;
      if (typeof snapshot?.portraitImageId === 'string') ids.add(snapshot.portraitImageId);
    }
    return Array.from(ids);
  }

  /**
   * Every seat's ledger in one chat, each seat's in order, and the rows that had
   * to be left out (export).
   *
   * @throws RepositoryReadError
   */
  async readEveryOfChat(chatId: string): Promise<EveryRow<ChatDisguiseTimelineRow>> {
    return safeQuery(async () => {
      const every = rowsOf(await rawQuery<RawRow[]>(`SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "chatId" = ? ${ORDER}`, [chatId]));
      log.debug('Read every disguise ledger row of a chat', { chatId, rows: every.rows.length, skipped: every.skipped.length });
      return every;
    }, 'Error reading a chat\'s disguise ledger rows', { collection: CHAT_DISGUISE_TIMELINE_TABLE, chatId });
  }

  /**
   * Every row, and the ones that had to be left out (backup).
   *
   * @throws RepositoryReadError
   */
  async readEvery(): Promise<EveryRow<ChatDisguiseTimelineRow>> {
    return safeQuery(async () => {
      const every = rowsOf(await rawQuery<RawRow[]>(
        `SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" ORDER BY "chatId", "participantId", "entryIndex" ASC`,
      ));
      log.debug('Read every disguise ledger row', { rows: every.rows.length, skipped: every.skipped.length });
      return every;
    }, 'Error reading every disguise ledger row', { collection: CHAT_DISGUISE_TIMELINE_TABLE });
  }
}
