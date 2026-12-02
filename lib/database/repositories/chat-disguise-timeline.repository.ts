/**
 * Database Abstraction Layer - Chat Disguise Timeline Repository
 *
 * Backs `chat_disguise_timeline`, the disguise ledger: per (chat × seat) the
 * dated rows that put a disguise on, take it off, refresh it or let more
 * seats in on it. The current state of a seat is its latest row.
 *
 * ## The chokepoint
 *
 * {@link ChatDisguiseTimelineRepository.record} is the one runtime writer,
 * and only `lib/disguises/wear.ts` and the arrival step call it (a grep-test
 * holds it). One transaction assigns the row's `entryIndex`; the call
 * publishes `chats` and never throws. From the job child it is buffered whole
 * and replayed in the parent (`METHOD_OVERRIDES`), so a caller there must hand
 * the row on in memory and never read the ledger back.
 *
 * `upsertRows` is for restore, import and a continuation's copy.
 *
 * Design of record: docs/developer/features/disguises.md ("The ledger").
 */

import { randomUUID } from 'node:crypto';
import { rawQuery } from '../manager';
import { runAtomicallyOnMainDb } from './main-db';
import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';
import {
  CHAT_DISGUISE_TIMELINE_COLUMNS,
  CHAT_DISGUISE_TIMELINE_INSERT_SQL,
  CHAT_DISGUISE_TIMELINE_TABLE,
} from '../backends/sqlite/chat-disguise-timeline-ddl';
import {
  ChatDisguiseTimelineRowSchema,
  type ChatDisguiseTimelineRow,
  type DisguiseLedgerEntryInput,
} from '@/lib/schemas/chat-disguise-timeline.types';
import { DisguiseSnapshotSchema } from '@/lib/schemas/disguise.types';

/** Module-tagged logging (a plain wrapper, so a test's logger mock needs no `child`). */
const log = {
  debug: (message: string, meta: Record<string, unknown> = {}) => logger.debug(message, { module: 'disguise-timeline', ...meta }),
  warn: (message: string, meta: Record<string, unknown> = {}) => logger.warn(message, { module: 'disguise-timeline', ...meta }),
};

type RawRow = Record<(typeof CHAT_DISGUISE_TIMELINE_COLUMNS)[number], unknown>;

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string' || text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A stored row, or null when it no longer validates (logged; the ledger reads past it). */
function normalizeRow(row: RawRow): ChatDisguiseTimelineRow | null {
  const snapshotRaw = parseJson(row.snapshot);
  const snapshot = snapshotRaw ? DisguiseSnapshotSchema.safeParse(snapshotRaw) : null;
  const candidate = {
    ...row,
    entryIndex: Number(row.entryIndex),
    outfitEntryBefore: row.outfitEntryBefore === null || row.outfitEntryBefore === undefined ? null : Number(row.outfitEntryBefore),
    snapshot: snapshot && snapshot.success ? snapshot.data : null,
    knownTo: parseJson(row.knownTo) ?? 'everyone',
  };
  const parsed = ChatDisguiseTimelineRowSchema.safeParse(candidate);
  if (!parsed.success) {
    log.warn('Skipped a disguise ledger row that does not validate', {
      id: row.id,
      chatId: row.chatId,
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    });
    return null;
  }
  return parsed.data;
}

function insertParams(row: ChatDisguiseTimelineRow): unknown[] {
  return [
    row.id, row.chatId, row.participantId, row.characterId, row.entryIndex, row.effectiveAt, row.kind,
    row.disguiseId, row.disguiseName, row.snapshot ? JSON.stringify(row.snapshot) : null, row.announcement,
    JSON.stringify(row.knownTo), row.outfitEntryBefore, row.sourceMountPointId, row.sourcePath, row.hostMessageId,
    row.source, row.createdAt,
  ];
}

const ORDER = `ORDER BY "participantId", "entryIndex" ASC`;

export class ChatDisguiseTimelineRepository {
  /** The job applier's write partition: these rows live in the main database. */
  readonly dbTarget = 'main' as const;

  /**
   * Append one row to a seat's ledger. The one runtime writer; see the module
   * doc. Returns the row written, or null when it could not be (logged at
   * `warn`). From the job child the call is buffered and returns nothing
   * useful — callers there keep the row they built.
   */
  async record(entry: DisguiseLedgerEntryInput): Promise<ChatDisguiseTimelineRow | null> {
    try {
      const createdAt = new Date().toISOString();
      const row = runAtomicallyOnMainDb('Disguise ledger', (db): ChatDisguiseTimelineRow => {
        const latest = db
          .prepare(
            `SELECT MAX("entryIndex") AS "max" FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "chatId" = ? AND "participantId" = ?`,
          )
          .get(entry.chatId, entry.participantId) as { max: number | null } | undefined;
        const next: ChatDisguiseTimelineRow = {
          ...entry,
          id: entry.id ?? randomUUID(),
          entryIndex: latest?.max === null || latest?.max === undefined ? 0 : Number(latest.max) + 1,
          createdAt,
        };
        db.prepare(CHAT_DISGUISE_TIMELINE_INSERT_SQL).run(...insertParams(next));
        return next;
      });
      publishRealtime('chats', entry.chatId);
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
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** Restore, import and a continuation's copy: write rows as given, ids preserved. A failing row is logged and skipped. */
  async upsertRows(rows: ChatDisguiseTimelineRow[]): Promise<number> {
    let written = 0;
    for (const row of rows) {
      try {
        await rawQuery(
          `${CHAT_DISGUISE_TIMELINE_INSERT_SQL}
           ON CONFLICT ("id") DO UPDATE SET
             ${CHAT_DISGUISE_TIMELINE_COLUMNS.filter((c) => c !== 'id').map((c) => `"${c}" = excluded."${c}"`).join(',\n             ')}`,
          insertParams(row),
        );
        written += 1;
      } catch (error) {
        log.warn('Skipped a disguise ledger row that could not be written', {
          id: row.id,
          chatId: row.chatId,
          participantId: row.participantId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (written > 0) {
      for (const chatId of new Set(rows.map((r) => r.chatId))) publishRealtime('chats', chatId);
    }
    log.debug('Upserted disguise ledger rows', { requested: rows.length, written });
    return written;
  }

  /** Character deleted: their wearings have no reader. */
  async deleteByCharacter(characterId: string): Promise<void> {
    await rawQuery(`DELETE FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "characterId" = ?`, [characterId]);
    log.debug('Dropped disguise ledger rows for a deleted character', { characterId });
  }

  /** Every row for a chat, by seat then entry. The one read a turn, a job or a request makes (`loadDisguiseLedger`). */
  async findByChatId(chatId: string): Promise<ChatDisguiseTimelineRow[]> {
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "chatId" = ? ${ORDER}`,
      [chatId],
    );
    return rows.map(normalizeRow).filter((r): r is ChatDisguiseTimelineRow => r !== null);
  }

  /** Every row that names a disguise (the post: who has worn it, and where). */
  async findByDisguiseId(disguiseId: string): Promise<ChatDisguiseTimelineRow[]> {
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "disguiseId" = ? ORDER BY "effectiveAt" ASC, "createdAt" ASC`,
      [disguiseId],
    );
    return rows.map(normalizeRow).filter((r): r is ChatDisguiseTimelineRow => r !== null);
  }

  /** Every row in chats where these seats sit (the post: disguises a sender has met). */
  async findByChatIds(chatIds: readonly string[]): Promise<ChatDisguiseTimelineRow[]> {
    if (chatIds.length === 0) return [];
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "chatId" IN (${chatIds.map(() => '?').join(', ')})
        ORDER BY "effectiveAt" ASC, "createdAt" ASC`,
      [...chatIds],
    );
    return rows.map(normalizeRow).filter((r): r is ChatDisguiseTimelineRow => r !== null);
  }

  /** The disguises a character has worn anywhere (the avatar rolls leave their pictures out). */
  async findDisguiseIdsWornBy(characterId: string): Promise<string[]> {
    const rows = await rawQuery<Array<{ disguiseId: string }>>(
      `SELECT DISTINCT "disguiseId" FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" WHERE "characterId" = ? AND "disguiseId" IS NOT NULL`,
      [characterId],
    );
    return rows.map((r) => r.disguiseId);
  }

  /** Every row (backup). */
  async findAll(): Promise<ChatDisguiseTimelineRow[]> {
    const rows = await rawQuery<RawRow[]>(
      `SELECT * FROM "${CHAT_DISGUISE_TIMELINE_TABLE}" ORDER BY "chatId", "participantId", "entryIndex" ASC`,
    );
    return rows.map(normalizeRow).filter((r): r is ChatDisguiseTimelineRow => r !== null);
  }
}
