/**
 * Unit tests for `lib/database/repositories/store-path-sql.ts`: the one
 * spelling of store-path equality and folder membership in SQL, shared with
 * the CLI through its core bundle.
 */

import path from 'path';
import type BetterSqlite3 from 'better-sqlite3';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3')) as typeof BetterSqlite3;

import {
  pathDirectlyIn,
  pathDirectlyInArgs,
  pathEquals,
  pathInside,
  pathInsideArg,
} from '@/lib/database/repositories/store-path-sql';

describe('store-path-sql', () => {
  describe('SQL fragments and bound arguments', () => {
    it('formats exact SQL fragments', () => {
      expect(pathEquals('l.relativePath')).toBe('l.relativePath = ? COLLATE NOCASE');
      expect(pathEquals('path')).toBe('path = ? COLLATE NOCASE');
      expect(pathInside('l.relativePath')).toBe("l.relativePath LIKE ? ESCAPE '\\'");
      expect(pathDirectlyIn('l.relativePath')).toBe(
        "l.relativePath LIKE ? ESCAPE '\\' AND l.relativePath NOT LIKE ? ESCAPE '\\'",
      );
    });

    it('escapes _, % and \\ in folder arguments', () => {
      expect(pathInsideArg('Act_1')).toBe('Act\\_1/%');
      expect(pathInsideArg('50% done')).toBe('50\\% done/%');
      expect(pathInsideArg('a\\b')).toBe('a\\\\b/%');

      expect(pathDirectlyInArgs('Act_1')).toEqual(['Act\\_1/%', 'Act\\_1/%/%']);
      expect(pathDirectlyInArgs('50% done')).toEqual(['50\\% done/%', '50\\% done/%/%']);
      expect(pathDirectlyInArgs('a\\b')).toEqual(['a\\\\b/%', 'a\\\\b/%/%']);
    });
  });

  describe('matching against a plain TEXT column in SQLite', () => {
    let db: BetterSqlite3.Database;

    beforeEach(() => {
      db = new Database(':memory:');
      db.exec('CREATE TABLE items (p TEXT NOT NULL)');
      const ins = db.prepare('INSERT INTO items (p) VALUES (?)');
      for (const p of ['Notes.md', 'Act_1/a.md', 'Act_1/sub/b.md', 'ActX1/c.md', 'act_1/d.md']) {
        ins.run(p);
      }
    });

    afterEach(() => {
      db.close();
    });

    const query = (where: string, ...args: unknown[]): string[] =>
      (db.prepare(`SELECT p FROM items WHERE ${where} ORDER BY rowid`).all(...args) as Array<{ p: string }>)
        .map((r) => r.p);

    it('pathEquals matches ASCII case-insensitively on a plain TEXT column', () => {
      expect(query(pathEquals('p'), 'notes.md')).toEqual(['Notes.md']);
    });

    it('pathInside matches at any depth, case-insensitively, treating _ literally', () => {
      expect(query(pathInside('p'), pathInsideArg('Act_1'))).toEqual([
        'Act_1/a.md',
        'Act_1/sub/b.md',
        'act_1/d.md',
      ]);
    });

    it('pathDirectlyIn matches only direct children, case-insensitively, treating _ literally', () => {
      expect(query(pathDirectlyIn('p'), ...pathDirectlyInArgs('Act_1'))).toEqual([
        'Act_1/a.md',
        'act_1/d.md',
      ]);
    });
  });
});
