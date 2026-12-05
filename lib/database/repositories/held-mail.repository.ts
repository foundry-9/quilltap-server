/**
 * Database Abstraction Layer - Held Mail Repository
 *
 * Backs `held_mail`: letters addressed to a disguise nobody is wearing,
 * waiting for someone to put it on. At runtime only `lib/post-office/`
 * reads or writes it; export, import, backup and restore copy it whole
 * (`__tests__/unit/lib/disguises/chokepoints.test.ts` holds both). A release is serialised per
 * disguise in the parent; in the job child its deliveries and deletes are
 * buffered together and a letter is never read back.
 *
 * Design of record: docs/developer/features/disguises.md ("The post").
 */

import { rawQuery } from '../manager';
import { logger } from '@/lib/logger';
import { HELD_MAIL_COLUMNS, HELD_MAIL_INSERT_SQL, HELD_MAIL_TABLE } from '../backends/sqlite/held-mail-ddl';
import { sqlInList } from '../backends/sqlite/in-list';
import { upsertLedgerRows } from './ledger-upsert';
import { HeldMailRowSchema, type HeldMailRow } from '@/lib/schemas/held-mail.types';

/** Module-tagged logging (a plain wrapper, so a test's logger mock needs no `child`). */
const log = {
  debug: (message: string, meta: Record<string, unknown> = {}) => logger.debug(message, { module: 'held-mail', ...meta }),
  warn: (message: string, meta: Record<string, unknown> = {}) => logger.warn(message, { module: 'held-mail', ...meta }),
};

function insertParams(row: HeldMailRow): unknown[] {
  return [row.id, row.disguiseId, row.disguiseName, row.fromName, row.fromPostalId, row.sentAt, row.body, row.inReplyTo, row.createdAt];
}

function normalize(rows: unknown[]): HeldMailRow[] {
  const out: HeldMailRow[] = [];
  for (const raw of rows) {
    const parsed = HeldMailRowSchema.safeParse(raw);
    if (parsed.success) out.push(parsed.data);
    else log.warn('Skipped a held letter that does not validate', { id: (raw as { id?: unknown })?.id });
  }
  return out;
}

export class HeldMailRepository {
  /** The job applier's write partition: these rows live in the main database. */
  readonly dbTarget = 'main' as const;

  /** Hold one letter for a disguise. */
  async addHeld(row: HeldMailRow): Promise<HeldMailRow> {
    await rawQuery(HELD_MAIL_INSERT_SQL, insertParams(row));
    log.debug('Held a letter for a disguise', { id: row.id, disguiseId: row.disguiseId, fromPostalId: row.fromPostalId });
    return row;
  }

  /** The letters waiting for a disguise, oldest first. */
  async findByDisguise(disguiseId: string): Promise<HeldMailRow[]> {
    const rows = await rawQuery<unknown[]>(
      `SELECT * FROM "${HELD_MAIL_TABLE}" WHERE "disguiseId" = ? ORDER BY "sentAt" ASC, "createdAt" ASC`,
      [disguiseId],
    );
    return normalize(rows);
  }

  /** Remove delivered or discarded letters. */
  async deleteByIds(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const list = sqlInList(ids);
    await rawQuery(`DELETE FROM "${HELD_MAIL_TABLE}" WHERE "id" IN ${list.sql}`, list.params);
    log.debug('Removed held letters', { count: ids.length });
  }

  /** A disguise was deleted: its waiting letters go with it. */
  async deleteByDisguise(disguiseId: string): Promise<void> {
    await rawQuery(`DELETE FROM "${HELD_MAIL_TABLE}" WHERE "disguiseId" = ?`, [disguiseId]);
    log.debug('Removed the letters held for a deleted disguise', { disguiseId });
  }

  /** Every held letter (backup, export). */
  async findAll(opts: { onSkipped?: (skipped: number) => void } = {}): Promise<HeldMailRow[]> {
    const raw = await rawQuery<unknown[]>(`SELECT * FROM "${HELD_MAIL_TABLE}" ORDER BY "disguiseId", "sentAt" ASC`);
    const rows = normalize(raw);
    log.debug('Read every held letter', { rows: rows.length, skipped: raw.length - rows.length });
    // Backup: a letter it cannot carry is named in the manifest, not dropped unsaid.
    opts.onSkipped?.(raw.length - rows.length);
    return rows;
  }

  /** Restore and import: rows as given, ids preserved. A failing row is logged and skipped. */
  async upsertRows(rows: HeldMailRow[]): Promise<number> {
    return upsertLedgerRows({
      insertSql: HELD_MAIL_INSERT_SQL,
      columns: HELD_MAIL_COLUMNS,
      params: insertParams,
      module: 'held-mail',
      skippedMessage: 'Skipped a held letter that could not be written',
      upsertedMessage: 'Upserted held letters',
    }, rows);
  }
}
