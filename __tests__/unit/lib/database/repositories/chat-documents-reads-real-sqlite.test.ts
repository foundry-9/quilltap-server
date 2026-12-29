/**
 * The reads of the open documents over every chat, on real SQLite: the picker's
 * recent list and the two lookups of the sweep after a move. SQL limits and
 * filters them, so a lookup does not read the whole table. SQLite folds the
 * letters A to Z only and the two lookups fold every letter, so their SQL has to
 * find more than it should, and never less.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;

jest.mock('@/lib/database/manager', () => {
  const { generateDDL } = jest.requireActual('@/lib/database/schema-translator');
  const { collectionOf } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  const { rowTable } = jest.requireActual('@/lib/database/tables');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({ getCollection: (name: string) => collectionOf(mockDb, rowTable('main', name)) })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

import { ChatDocumentsRepository, rowsAtPath, rowsUnderFolder } from '@/lib/database/repositories/chat-documents.repository';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const CHAT = '44444444-4444-4444-8444-444444444444';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

let repo: ChatDocumentsRepository;
/** How many rows each select of `chat_documents` read. */
let rowsRead: number[];

beforeEach(async () => {
  mockDb = new Database(':memory:');
  repo = new ChatDocumentsRepository();
  await repo.findAll();
  rowsRead = [];
});
afterEach(() => {
  jest.restoreAllMocks();
  mockDb.close();
});

function add(...paths: string[]): void {
  const insert = mockDb.prepare(
    `INSERT INTO chat_documents (id, chatId, filePath, scope, isActive, createdAt, updatedAt) VALUES (?, ?, ?, 'general', 1, ?, ?)`,
  );
  const { n } = mockDb.prepare('SELECT COUNT(*) AS n FROM chat_documents').get() as { n: number };
  paths.forEach((filePath, i) => insert.run(uuid(n + i + 1), CHAT, filePath, at(n + i + 1), at(n + i + 1)));
}

function watch(): void {
  const prepare = mockDb.prepare.bind(mockDb);
  jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    if (/SELECT[\s\S]*"chat_documents"/.test(sql)) {
      const all = statement.all.bind(statement);
      statement.all = ((...params: unknown[]) => {
        const rows = all(...params);
        rowsRead.push(rows.length);
        return rows;
      }) as never;
    }
    return statement;
  }) as never);
}

const crowd = Array.from({ length: 50 }, (_, i) => `Crowd/file-${i}.md`);
const pathsOf = (rows: ReadonlyArray<{ filePath: string }>) => rows.map((row) => row.filePath).sort();

describe('the whole table is not read', () => {
  it('for the recent list, which is newest first', async () => {
    add(...crowd);
    watch();
    const found = await repo.findRecentAcrossChats(3);
    expect(found.map((row) => row.filePath)).toEqual(['Crowd/file-49.md', 'Crowd/file-48.md', 'Crowd/file-47.md']);
    expect(rowsRead).toEqual([3]);
  });

  it('for a path', async () => {
    add(...crowd, 'Notes/Draft.md');
    watch();
    expect(pathsOf(await repo.findByFilePath('notes/draft.MD'))).toEqual(['Notes/Draft.md']);
    expect(rowsRead).toEqual([1]);
  });

  it('for a folder', async () => {
    add(...crowd, 'Notes/a.md', 'Notes/sub/b.md', 'Notesbook/c.md');
    watch();
    expect(pathsOf(await repo.findUnderFolder('notes'))).toEqual(['Notes/a.md', 'Notes/sub/b.md']);
    expect(rowsRead).toEqual([2]);
  });
});

describe('the SQL finds every row that the fold does', () => {
  const recorded = [
    'Café.md', 'CAFÉ.md', 'cafe\u0301.md', 'Cafe.md', 'Lore/Über.md', 'lore/über.md', 'LORE/ÜBER.md',
    // Three letters whose lower case has another length, or is an ASCII letter: K (Kelvin), İ, ẞ.
    '\u212Aeep/a.md', 'Keep/a.md', '\u0130stanbul.md', 'i\u0307stanbul.md', 'istanbul.md', 'STRASSE/\u1E9E.md', 'strasse/ß.md',
    '100%/a_b.md', '100x/axb.md', 'back\\slash.md', '日本/語.md', '😀/a.md', 'ΟΔΟΣ/ς.md', 'οδοσ/σ.md',
  ];

  it.each(recorded)('at %s', async (filePath) => {
    add(...recorded);
    const all = await repo.findAll();
    for (const asked of [filePath, filePath.toLowerCase(), filePath.toUpperCase()]) {
      expect(pathsOf(await repo.findByFilePath(asked))).toEqual(pathsOf(rowsAtPath(all, asked)));
      const folder = asked.split('/')[0];
      expect(pathsOf(await repo.findUnderFolder(folder))).toEqual(pathsOf(rowsUnderFolder(all, folder)));
    }
    expect(pathsOf(await repo.findByFilePath(filePath))).toContain(filePath);
  });

  it('for every letter that has a lower case', async () => {
    const letters: string[] = [];
    for (let code = 0x80; code <= 0x1ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const letter = String.fromCodePoint(code);
      if (letter.toLowerCase() !== letter) letters.push(letter);
    }
    expect(letters.length).toBeGreaterThan(1000);
    // Two lookups for all of them would hide a miss, so each letter has a path of its own.
    add(...letters.map((letter, i) => `${i}/x${letter}y.md`));
    const missed: string[] = [];
    for (const [i, letter] of letters.entries()) {
      const found = await repo.findByFilePath(`${i}/x${letter}y.md`.toLowerCase());
      if (found.length !== 1) missed.push(letter);
    }
    expect(missed).toEqual([]);
  });
});

describe('a read that fails', () => {
  it('answers none outside a strict scope, as before, and throws in one', async () => {
    mockDb.exec('ALTER TABLE chat_documents RENAME TO elsewhere');
    const broken = new Set([() => repo.findRecentAcrossChats(3), () => repo.findByFilePath('a.md'), () => repo.findUnderFolder('a')]);
    jest.spyOn(mockDb, 'exec').mockImplementation((() => mockDb) as never);
    for (const read of broken) {
      expect(await read()).toEqual([]);
      await expect(withStrictRepositoryFailures(read)).rejects.toMatchObject({ code: 'READ_FAILED' });
    }
  });
});
