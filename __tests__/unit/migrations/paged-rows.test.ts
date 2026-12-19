/**
 * forEachPageByRowid (#747): a table is read a page at a time, and a row the
 * caller leaves matching is not read twice.
 *
 * Guards: migrations/lib/paged-rows.ts
 */

import path from 'path';
import { forEachPageByRowid } from '../../../migrations/lib/paged-rows';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

describe('forEachPageByRowid', () => {
  let db: any;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec('CREATE TABLE "things" ("id" TEXT PRIMARY KEY, "kind" TEXT)');
    const insert = db.prepare('INSERT INTO things (id, kind) VALUES (?, ?)');
    for (let i = 0; i < 25; i++) insert.run(`t${String(i).padStart(2, '0')}`, i % 5 === 0 ? 'skip' : 'take');
  });

  afterEach(() => db.close());

  it('hands over every matching row once, in pages no larger than asked', () => {
    const pages: string[][] = [];
    const seen = forEachPageByRowid<{ id: string }>(db, { table: 'things', columns: 'id', where: `kind = 'take'`, pageSize: 6 }, (rows) => {
      pages.push(rows.map((r) => r.id));
    });

    expect(seen).toBe(20);
    expect(pages.map((p) => p.length)).toEqual([6, 6, 6, 2]);
    expect(new Set(pages.flat()).size).toBe(20);
  });

  it('ends when the caller leaves rows matching, or changes them so they stop matching', () => {
    let calls = 0;
    const seen = forEachPageByRowid<{ id: string }>(db, { table: 'things', columns: 'id', where: `kind = 'take'`, pageSize: 4 }, (rows) => {
      calls++;
      // Convert half of each page; leave the rest as it was.
      db.prepare(`UPDATE things SET kind = 'done' WHERE id = ?`).run(rows[0].id);
    });

    expect(seen).toBe(20);
    expect(calls).toBe(5);
  });

  it('reads every row when no condition is given, and nothing from an empty table', () => {
    expect(forEachPageByRowid(db, { table: 'things', columns: 'id', pageSize: 10 }, () => undefined)).toBe(25);
    db.exec('DELETE FROM things');
    const onPage = jest.fn();
    expect(forEachPageByRowid(db, { table: 'things', columns: 'id', pageSize: 10 }, onPage)).toBe(0);
    expect(onPage).not.toHaveBeenCalled();
  });
});
