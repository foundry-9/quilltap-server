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
 * Design of record: docs/developer/features/complete/disguises.md ("The post").
 */

import { rawQuery } from '../manager';
import { HELD_MAIL_COLUMNS, HELD_MAIL_INSERT_SQL, HELD_MAIL_TABLE } from '../backends/sqlite/held-mail-ddl';
import { sqlInList } from '../backends/sqlite/in-list';
import { upsertLedgerRows } from './ledger-upsert';
import { ledgerLog } from './ledger-rows';
import { safeQuery } from './safe-query';
import { keepSound } from './stored-row';
import type { EveryRow } from './every-row';
import { HeldMailRowSchema, type HeldMailRow } from '@/lib/schemas/held-mail.types';

const log = ledgerLog('held-mail');

function insertParams(row: HeldMailRow): unknown[] {
  return [row.id, row.disguiseId, row.disguiseName, row.fromName, row.fromPostalId, row.sentAt, row.body, row.inReplyTo, row.createdAt];
}

/** The letters that validate, and the ones left out. */
const lettersOf = (raw: readonly unknown[]): EveryRow<HeldMailRow> =>
  keepSound(HELD_MAIL_TABLE, raw, (row) => HeldMailRowSchema.parse(row));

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
    return lettersOf(rows).rows;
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

  /**
   * Every held letter, and the ones that had to be left out (backup).
   *
   * @throws RepositoryReadError
   */
  async readEvery(): Promise<EveryRow<HeldMailRow>> {
    return safeQuery(async () => {
      const every = lettersOf(await rawQuery<unknown[]>(`SELECT * FROM "${HELD_MAIL_TABLE}" ORDER BY "disguiseId", "sentAt" ASC`));
      log.debug('Read every held letter', { rows: every.rows.length, skipped: every.skipped.length });
      return every;
    }, 'Error reading every held letter', { collection: HELD_MAIL_TABLE });
  }

  /**
   * The letters waiting for any of these disguises, and the ones that had to be
   * left out (export). A damaged letter for another disguise is not counted.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfDisguises(disguiseIds: readonly string[]): Promise<EveryRow<HeldMailRow>> {
    if (disguiseIds.length === 0) return { rows: [], skipped: [] };
    return safeQuery(async () => {
      const list = sqlInList(disguiseIds);
      const every = lettersOf(await rawQuery<unknown[]>(
        `SELECT * FROM "${HELD_MAIL_TABLE}" WHERE "disguiseId" IN ${list.sql} ORDER BY "disguiseId", "sentAt" ASC`, list.params,
      ));
      log.debug('Read every letter held for some disguises', { disguises: disguiseIds.length, rows: every.rows.length, skipped: every.skipped.length });
      return every;
    }, 'Error reading the letters held for some disguises', { collection: HELD_MAIL_TABLE });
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
