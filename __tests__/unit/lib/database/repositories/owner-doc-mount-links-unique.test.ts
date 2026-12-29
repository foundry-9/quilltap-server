/**
 * One link per (owner, store) in the owner-link tables
 * (`project_doc_mount_links`, `group_doc_mount_links`).
 *
 * `link()` is `upsertByKey` on the pair, and the unique index that backs it
 * used to exist only where a migration had created it: a fresh install's
 * project table had none. The shared base now ensures the index on first table
 * access (removing exact duplicate pairs first, oldest kept) and
 * `link()` resolves a constraint violation to the row that won.
 *
 * Real SQLite. The tables are minted by the repositories from their Zod
 * schemas, as on a fresh install.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { ProjectDocMountLinksRepository } from '@/lib/database/repositories/project-doc-mount-links.repository';
import { GroupDocMountLinksRepository } from '@/lib/database/repositories/group-doc-mount-links.repository';

// ── Load the real native SQLite driver (not the jest mock alias) ──────────────
function loadDriver() {
  const repoRoot = process.cwd();
  const candidates = [
    () => require(path.join(repoRoot, 'node_modules', 'better-sqlite3')),
    () => require(path.join(repoRoot, 'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers')),
    () => require('better-sqlite3-multiple-ciphers'),
  ];
  for (const candidate of candidates) {
    try {
      const Driver = candidate();
      const probe = new Driver(':memory:');
      const isReal = probe.prepare('SELECT 1').readonly === true;
      probe.close();
      if (isReal) return Driver;
    } catch {
      // try the next candidate
    }
  }
  throw new Error('owner-doc-mount-links-unique.test: no real SQLite binding available');
}
const Database = loadDriver();

type AnyRepo = ProjectDocMountLinksRepository | GroupDocMountLinksRepository;

interface Binding {
  table: string;
  ownerKey: string;
  /** The name the table's migration gave the unique pair index. */
  uniqueIndex: string;
  make: () => AnyRepo;
}

const BINDINGS: Binding[] = [
  {
    table: 'project_doc_mount_links',
    ownerKey: 'projectId',
    uniqueIndex: 'idx_project_doc_mount_links_proj_mp',
    make: () => new ProjectDocMountLinksRepository(),
  },
  {
    table: 'group_doc_mount_links',
    ownerKey: 'groupId',
    uniqueIndex: 'idx_group_doc_mount_links_group_mount',
    make: () => new GroupDocMountLinksRepository(),
  },
];

let db: any;

function openOn(database: any) {
  db = database;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;
}

/** The table as `generateDDL` mints it, before any repository has touched it. */
function createBareTable(database: any, b: Binding) {
  database.exec(`
    CREATE TABLE "${b.table}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "${b.ownerKey}" TEXT NOT NULL,
      "mountPointId" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    )
  `);
}

function insertRow(database: any, b: Binding, ownerId: string, mountPointId: string, createdAt: string): string {
  const id = randomUUID();
  database.prepare(
    `INSERT INTO "${b.table}" (id, "${b.ownerKey}", mountPointId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`
  ).run(id, ownerId, mountPointId, createdAt, createdAt);
  return id;
}

/** Column lists of every UNIQUE index on the table. */
function uniqueIndexColumns(database: any, table: string): string[][] {
  const indexes = database.prepare(`PRAGMA index_list("${table}")`).all() as Array<{ name: string; unique: number; origin: string }>;
  return indexes
    .filter(i => i.unique === 1 && i.origin === 'c')
    .map(i => (database.prepare(`PRAGMA index_info("${i.name}")`).all() as Array<{ name: string }>).map(c => c.name));
}

const indexNames = (database: any, table: string): string[] =>
  (database.prepare(`PRAGMA index_list("${table}")`).all() as Array<{ name: string }>).map(i => i.name);

const rowCount = (database: any, table: string): number =>
  (database.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c: number }).c;

/** First table access: the generated DDL, then the repository's own. */
const touch = (repo: AnyRepo) => repo.findByMountPointId(randomUUID());

const link = (repo: AnyRepo, ownerId: string, mountPointId: string) =>
  (repo as unknown as { link(o: string, m: string): Promise<{ id: string }> }).link(ownerId, mountPointId);

beforeEach(() => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});
  openOn(new Database(':memory:'));
});

afterEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe.each(BINDINGS)('$table', (b) => {
  const OWNER = randomUUID();
  const STORE = randomUUID();
  const OTHER_STORE = randomUUID();

  describe('on a fresh install', () => {
    it('has a unique index on the owner and the store, and an index on the store', async () => {
      await touch(b.make());

      expect(uniqueIndexColumns(db, b.table)).toEqual([[b.ownerKey, 'mountPointId']]);
      expect(indexNames(db, b.table)).toEqual(expect.arrayContaining([b.uniqueIndex, `idx_${b.table}_mountPointId`]));
    });

    it('refuses a second row for the same owner and store', async () => {
      await touch(b.make());
      insertRow(db, b, OWNER, STORE, '2026-01-01T00:00:00.000Z');

      expect(() => insertRow(db, b, OWNER, STORE, '2026-01-02T00:00:00.000Z')).toThrow(/UNIQUE/i);
      // The same owner may link other stores, and other owners the same store.
      insertRow(db, b, OWNER, OTHER_STORE, '2026-01-02T00:00:00.000Z');
      insertRow(db, b, randomUUID(), STORE, '2026-01-02T00:00:00.000Z');
    });
  });

  describe('link()', () => {
    it('made twice returns the one row', async () => {
      const repo = b.make();

      const first = await link(repo, OWNER, STORE);
      const second = await link(repo, OWNER, STORE);

      expect(second.id).toBe(first.id);
      expect(rowCount(db, b.table)).toBe(1);
    });

    it('that loses a race resolves to the row that won', async () => {
      const repo = b.make();
      await touch(repo);
      const winner = insertRow(db, b, OWNER, STORE, '2026-01-01T00:00:00.000Z');
      // This caller read before the winner committed, so its read finds nothing.
      const read = jest.spyOn(repo as unknown as { findOneByFilterOrThrow: () => Promise<unknown> }, 'findOneByFilterOrThrow')
        .mockResolvedValueOnce(null);

      const linked = await link(repo, OWNER, STORE);

      expect(linked.id).toBe(winner);
      expect(read).toHaveBeenCalledTimes(2);
      expect(rowCount(db, b.table)).toBe(1);
    });

    it('made twice at once makes one row, and neither insert is refused', async () => {
      const repo = b.make();
      await touch(repo);
      const create = jest.spyOn(repo as unknown as { _create: () => Promise<unknown> }, '_create');

      const [one, other] = await Promise.all([link(repo, OWNER, STORE), link(repo, OWNER, STORE)]);

      expect(other.id).toBe(one.id);
      expect(create).toHaveBeenCalledTimes(1);
      expect(rowCount(db, b.table)).toBe(1);
    });
  });

  describe('a table that already holds duplicate pairs', () => {
    it('keeps the oldest of each pair and then takes the index', async () => {
      createBareTable(db, b);
      const oldest = insertRow(db, b, OWNER, STORE, '2026-01-01T00:00:00.000Z');
      insertRow(db, b, OWNER, STORE, '2026-03-01T00:00:00.000Z');
      insertRow(db, b, OWNER, STORE, '2026-02-01T00:00:00.000Z');
      const unrelated = insertRow(db, b, OWNER, OTHER_STORE, '2026-02-01T00:00:00.000Z');

      await touch(b.make());

      const ids = (db.prepare(`SELECT id FROM "${b.table}" ORDER BY createdAt, id`).all() as { id: string }[]).map(r => r.id);
      expect(ids.sort()).toEqual([oldest, unrelated].sort());
      expect(uniqueIndexColumns(db, b.table)).toEqual([[b.ownerKey, 'mountPointId']]);
    });

    it('breaks a tie on the creation time by id, the same way every time', async () => {
      createBareTable(db, b);
      const a = insertRow(db, b, OWNER, STORE, '2026-01-01T00:00:00.000Z');
      const c = insertRow(db, b, OWNER, STORE, '2026-01-01T00:00:00.000Z');

      await touch(b.make());

      expect((db.prepare(`SELECT id FROM "${b.table}"`).all() as { id: string }[]).map(r => r.id))
        .toEqual([[a, c].sort()[0]]);
    });
  });

  describe('a database a migration already indexed', () => {
    it('makes no second unique index', async () => {
      createBareTable(db, b);
      db.exec(`CREATE UNIQUE INDEX "${b.uniqueIndex}" ON "${b.table}" ("${b.ownerKey}", "mountPointId")`);

      await touch(b.make());

      expect(uniqueIndexColumns(db, b.table)).toEqual([[b.ownerKey, 'mountPointId']]);
    });
  });

  describe('on a handle that must not be written', () => {
    function seedDuplicates(database: any) {
      createBareTable(database, b);
      insertRow(database, b, OWNER, STORE, '2026-01-01T00:00:00.000Z');
      insertRow(database, b, OWNER, STORE, '2026-02-01T00:00:00.000Z');
    }

    it('the job child removes nothing and indexes nothing', async () => {
      seedDuplicates(db);
      process.env.QUILLTAP_JOB_CHILD = '1';

      await touch(b.make());

      expect(rowCount(db, b.table)).toBe(2);
      expect(uniqueIndexColumns(db, b.table)).toEqual([]);
    });

    it('a read-only connection still reads', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-owner-links-'));
      try {
        const file = path.join(dir, 'index.db');
        const writable = new Database(file);
        seedDuplicates(writable);
        // The generated createdAt index exists wherever the parent has been.
        writable.exec(`CREATE INDEX "idx_${b.table}_createdAt" ON "${b.table}" ("createdAt" DESC)`);
        writable.close();
        db.close();
        openOn(new Database(file, { readonly: true }));

        const rows = await b.make().findByMountPointId(STORE);

        expect(rows).toHaveLength(2);
        expect(uniqueIndexColumns(db, b.table)).toEqual([]);
      } finally {
        try { db.close(); } catch { /* ignore */ }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
