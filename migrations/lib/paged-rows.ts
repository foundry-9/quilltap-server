/**
 * Read a table a page at a time, by `rowid`, instead of in one `.all()`.
 *
 * Several data passes selected every row they might touch before doing any
 * work, and only batched the writes. With an embedding in every row that is
 * the whole table in memory at once; on a large instance the process ran out
 * of memory, and the same read happened at the next start (#747).
 *
 * Paging is by `rowid`, not by "the rows that still match": a pass may leave
 * a row matching (one it cannot convert and skips), and a page that asked for
 * the first N matching rows would then read the same rows for ever.
 *
 * @module migrations/lib/paged-rows
 */

import type { Database as DatabaseType } from 'better-sqlite3';

export interface PagedRead {
  /** The table to read. It must have a rowid (any table not made WITHOUT ROWID). */
  table: string;
  /** The select list, as SQL. */
  columns: string;
  /** A condition on the table's own columns, as SQL; omit to read every row. */
  where?: string;
  /** Rows per page. */
  pageSize: number;
}

/**
 * Call `onPage` with each page of rows, in `rowid` order, until the table is
 * exhausted. `onPage` may write to the table: the next page starts after the
 * last rowid read, whatever became of those rows. Returns the rows read.
 */
export function forEachPageByRowid<T>(
  db: DatabaseType,
  read: PagedRead,
  onPage: (rows: T[]) => void,
): number {
  const select = db.prepare(
    `SELECT "${read.table}".rowid AS "__rowid", ${read.columns}
       FROM "${read.table}"
      WHERE "${read.table}".rowid > ?${read.where ? ` AND (${read.where})` : ''}
      ORDER BY "${read.table}".rowid
      LIMIT ?`,
  );
  let after = 0;
  let seen = 0;
  for (;;) {
    const page = select.all(after, read.pageSize) as Array<T & { __rowid: number }>;
    if (page.length === 0) break;
    after = page[page.length - 1].__rowid;
    seen += page.length;
    onPage(page);
    if (page.length < read.pageSize) break;
  }
  return seen;
}
