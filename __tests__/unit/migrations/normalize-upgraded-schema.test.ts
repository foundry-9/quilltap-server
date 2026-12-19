/**
 * normalize-upgraded-schema-v1: an instance born on an old release holds
 * tables, indexes and leftovers whose statements differ from a new
 * instance's. Each listed table whose columns differ is rebuilt to the
 * snapshot's statement with its indexes, keeping every row and every stored
 * byte; spelling-only index differences are respelled; `quilltap_meta` and
 * `idx_doc_mount_folders_mp` are dropped. A table the new statement cannot
 * take the rows of is left alone, and a table already at the target is not
 * touched.
 *
 * The "old" statements below are the CREATE statements of instances born on
 * 2.9.0-dev, as their releases wrote them (schema text, no instance content).
 *
 * Guards: migrations/scripts/normalize-upgraded-schema-v1.ts,
 *         migrations/lib/table-rebuild.ts
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const mockReportProgress = jest.fn();
jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: (...args: unknown[]) => mockReportProgress(...args),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const BetterSqlite = require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'));
  const fsMod = require('fs');
  const g = global as Record<string, any>;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => g.__testMainDb),
    openMountIndexDbIfPresent: jest.fn(() =>
      fsMod.existsSync(g.__testMountPath) ? new BetterSqlite(g.__testMountPath) : null,
    ),
    openLlmLogsDbIfPresent: jest.fn(() =>
      fsMod.existsSync(g.__testLogsPath) ? new BetterSqlite(g.__testLogsPath) : null,
    ),
  };
});

import { logger } from '../../../migrations/lib/logger';
import {
  normalizeUpgradedSchemaMigration as migration,
  FROZEN_TABLES,
  RESPELLED_INDEXES,
} from '../../../migrations/scripts/normalize-upgraded-schema-v1';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const SNAPSHOT = require('../../../migrations/bootstrap/current-schema.generated.json');

type Key = 'main' | 'mountIndex' | 'llmLogs';
type SnapshotObject = { type: string; name: string; table: string; sql: string };

let dir: string;
let mainPath: string;
let mountPath: string;
let logsPath: string;
let mainDb: any;

// ---------------------------------------------------------------------------
// Old shapes
// ---------------------------------------------------------------------------

const OLD_MAIN = [
  `CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "title" TEXT)`,
  `CREATE TABLE "memories" (
      "id" TEXT PRIMARY KEY,
      "characterId" TEXT NOT NULL,
      "aboutCharacterId" TEXT,
      "chatId" TEXT,
      "projectId" TEXT,
      "content" TEXT NOT NULL,
      "summary" TEXT NOT NULL,
      "keywords" TEXT DEFAULT '[]',
      "tags" TEXT DEFAULT '[]',
      "importance" REAL DEFAULT 0.5,
      "embedding" TEXT,
      "source" TEXT DEFAULT 'MANUAL',
      "sourceMessageId" TEXT,
      "lastAccessedAt" TEXT,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    , "reinforcementCount" INTEGER DEFAULT 1, "lastReinforcedAt" TEXT DEFAULT NULL, "relatedMemoryIds" TEXT DEFAULT '[]', "reinforcedImportance" REAL DEFAULT 0.5, "witnessedContext" TEXT, "occurredAt" TEXT DEFAULT NULL, "narrativeTime" TEXT DEFAULT NULL, "entities" TEXT DEFAULT '[]', "kind" TEXT DEFAULT 'semantic', "tier" TEXT DEFAULT 'hot', "supersededById" TEXT DEFAULT NULL, "consolidatedFrom" TEXT DEFAULT '[]', "consolidatedAt" TEXT DEFAULT NULL, "supersededAt" TEXT DEFAULT NULL, "keystone" INTEGER NOT NULL DEFAULT 0, "sceneCloseId" TEXT)`,
  `CREATE INDEX "idx_memories_characterId" ON "memories" ("characterId")`,
  `CREATE INDEX "idx_memories_character_tier" ON "memories" ("characterId", "tier")`,
  `CREATE INDEX "idx_memories_chatId" ON "memories" ("chatId")`,
  `CREATE INDEX "idx_memories_createdAt" ON "memories" ("createdAt" DESC)`,
  `CREATE INDEX "idx_memories_keystone" ON "memories" ("characterId", "aboutCharacterId") WHERE "keystone" = 1`,
  `CREATE INDEX "idx_memories_occurredAt" ON "memories" ("occurredAt" DESC)`,
  `CREATE INDEX "idx_memories_projectId" ON "memories" ("projectId")`,
  `CREATE INDEX "idx_memories_reinforcedImportance" ON "memories" ("reinforcedImportance" DESC)`,
  `CREATE INDEX "idx_memories_sceneCloseId" ON "memories" ("sceneCloseId")`,
  `CREATE INDEX "idx_memories_supersededById" ON "memories" ("supersededById") WHERE "supersededById" IS NOT NULL`,
  `CREATE TABLE "conversation_chunks" (
            "id" TEXT PRIMARY KEY,
            "chatId" TEXT NOT NULL,
            "interchangeIndex" INTEGER NOT NULL,
            "content" TEXT NOT NULL,
            "participantNames" TEXT DEFAULT '[]',
            "messageIds" TEXT DEFAULT '[]',
            "embedding" BLOB DEFAULT NULL,
            "createdAt" TEXT NOT NULL,
            "updatedAt" TEXT NOT NULL,
            UNIQUE("chatId", "interchangeIndex")
          )`,
  `CREATE INDEX "idx_conversation_chunks_chatId" ON "conversation_chunks" ("chatId")`,
  `CREATE INDEX "idx_conversation_chunks_createdAt" ON "conversation_chunks" ("createdAt" DESC)`,
  `CREATE TABLE "terminal_sessions" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "chatId" TEXT NOT NULL,
  "label" TEXT,
  "shell" TEXT NOT NULL,
  "cwd" TEXT NOT NULL,
  "startedAt" TEXT NOT NULL,
  "exitedAt" TEXT,
  "exitCode" REAL,
  "transcriptPath" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
, "cols" INTEGER DEFAULT NULL, "rows" INTEGER DEFAULT NULL)`,
  `CREATE INDEX "idx_terminal_sessions_createdAt" ON "terminal_sessions" ("createdAt" DESC)`,
  `CREATE TABLE "conversation_annotations" (
            "id" TEXT PRIMARY KEY,
            "chatId" TEXT NOT NULL,
            "messageIndex" INTEGER NOT NULL,
            "sourceMessageId" TEXT,
            "characterName" TEXT NOT NULL,
            "content" TEXT NOT NULL,
            "createdAt" TEXT NOT NULL,
            "updatedAt" TEXT NOT NULL,
            UNIQUE("chatId", "messageIndex", "characterName")
          )`,
  `CREATE INDEX "idx_conversation_annotations_chatId" ON "conversation_annotations" ("chatId")`,
  `CREATE TABLE "help_docs" (
            "id" TEXT PRIMARY KEY,
            "title" TEXT NOT NULL,
            "path" TEXT NOT NULL UNIQUE,
            "url" TEXT NOT NULL DEFAULT '',
            "content" TEXT NOT NULL,
            "contentHash" TEXT NOT NULL,
            "embedding" BLOB,
            "createdAt" TEXT NOT NULL,
            "updatedAt" TEXT NOT NULL
          )`,
  `CREATE INDEX "idx_help_docs_path" ON "help_docs" ("path")`,
  `CREATE INDEX "idx_help_docs_url" ON "help_docs" ("url")`,
  `CREATE TABLE quilltap_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT,
        updated_at TEXT DEFAULT (datetime('now'))
      )`,
];

const OLD_MOUNT = [
  `CREATE TABLE "doc_mount_points" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "basePath" TEXT NOT NULL,
  "mountType" TEXT DEFAULT 'filesystem',
  "includePatterns" TEXT DEFAULT '["*.md","*.txt","*.pdf","*.docx"]',
  "excludePatterns" TEXT DEFAULT '[".git","node_modules",".obsidian",".trash"]',
  "enabled" INTEGER DEFAULT 1,
  "lastScannedAt" TEXT,
  "scanStatus" TEXT DEFAULT 'idle',
  "lastScanError" TEXT,
  "fileCount" REAL DEFAULT 0,
  "chunkCount" REAL DEFAULT 0,
  "totalSizeBytes" REAL DEFAULT 0,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
, "conversionStatus" TEXT NOT NULL DEFAULT 'idle', "conversionError" TEXT DEFAULT NULL, "storeType" TEXT NOT NULL DEFAULT 'documents', "formerNames" TEXT NOT NULL DEFAULT '[]')`,
  `CREATE INDEX "idx_doc_mount_points_createdAt" ON "doc_mount_points" ("createdAt" DESC)`,
  `CREATE UNIQUE INDEX "idx_doc_mount_points_name_nocase" ON "doc_mount_points" ("name" COLLATE NOCASE)`,
  `CREATE TABLE "doc_mount_folders" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "mountPointId" TEXT NOT NULL,
  "parentId" TEXT,
  "name" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
)`,
  `CREATE INDEX "idx_doc_mount_folders_createdAt" ON "doc_mount_folders" ("createdAt" DESC)`,
  `CREATE INDEX "idx_doc_mount_folders_mp" ON "doc_mount_folders" ("mountPointId")`,
  `CREATE UNIQUE INDEX "idx_doc_mount_folders_mp_parent_name_nocase" ON "doc_mount_folders" ("mountPointId", COALESCE("parentId", ''), "name" COLLATE NOCASE)`,
  `CREATE INDEX "idx_doc_mount_folders_mp_path" ON "doc_mount_folders" ("mountPointId", "path")`,
  `CREATE TABLE "doc_mount_files" (
            "id" TEXT PRIMARY KEY,
            "sha256" TEXT NOT NULL,
            "fileSizeBytes" INTEGER NOT NULL,
            "fileType" TEXT NOT NULL,
            "source" TEXT NOT NULL DEFAULT 'filesystem',
            "createdAt" TEXT NOT NULL,
            "updatedAt" TEXT NOT NULL
          )`,
  `CREATE INDEX "idx_doc_mount_files_createdAt" ON "doc_mount_files" ("createdAt" DESC)`,
  `CREATE INDEX "idx_doc_mount_files_sha256" ON "doc_mount_files" ("sha256")`,
  `CREATE TABLE "doc_mount_blobs" (
              "id" TEXT PRIMARY KEY,
              "fileId" TEXT NOT NULL,
              "sha256" TEXT NOT NULL,
              "sizeBytes" INTEGER NOT NULL,
              "storedMimeType" TEXT NOT NULL,
              "data" BLOB NOT NULL,
              "createdAt" TEXT NOT NULL,
              "updatedAt" TEXT NOT NULL,
              FOREIGN KEY ("fileId") REFERENCES "doc_mount_files" ("id") ON DELETE CASCADE
            )`,
  `CREATE UNIQUE INDEX "idx_doc_mount_blobs_fileId" ON "doc_mount_blobs" ("fileId")`,
  `CREATE TABLE "doc_mount_file_links" (
          "id" TEXT PRIMARY KEY,
          "fileId" TEXT NOT NULL,
          "mountPointId" TEXT NOT NULL,
          "relativePath" TEXT NOT NULL,
          "fileName" TEXT NOT NULL,
          "folderId" TEXT,
          "originalFileName" TEXT,
          "originalMimeType" TEXT,
          "description" TEXT NOT NULL DEFAULT '',
          "descriptionUpdatedAt" TEXT,
          "conversionStatus" TEXT NOT NULL DEFAULT 'pending',
          "conversionError" TEXT,
          "plainTextLength" INTEGER,
          "extractedText" TEXT,
          "extractedTextSha256" TEXT,
          "extractionStatus" TEXT NOT NULL DEFAULT 'none',
          "extractionError" TEXT,
          "chunkCount" INTEGER NOT NULL DEFAULT 0,
          "lastModified" TEXT NOT NULL,
          "createdAt" TEXT NOT NULL,
          "updatedAt" TEXT NOT NULL, "allowEmbed" INTEGER NOT NULL DEFAULT 1, "allowCharacterRead" INTEGER NOT NULL DEFAULT 1, "allowCharacterWrite" INTEGER NOT NULL DEFAULT 1, "linkGroupId" TEXT DEFAULT NULL,
          FOREIGN KEY ("fileId") REFERENCES "doc_mount_files" ("id") ON DELETE CASCADE,
          FOREIGN KEY ("mountPointId") REFERENCES "doc_mount_points" ("id") ON DELETE CASCADE
        )`,
  `CREATE INDEX "idx_doc_mount_file_links_createdAt" ON "doc_mount_file_links" ("createdAt" DESC)`,
  `CREATE INDEX "idx_doc_mount_file_links_fileId" ON "doc_mount_file_links" ("fileId")`,
  `CREATE INDEX "idx_doc_mount_file_links_linkGroupId" ON "doc_mount_file_links" ("linkGroupId") WHERE "linkGroupId" IS NOT NULL`,
  `CREATE INDEX "idx_doc_mount_file_links_mountPointId" ON "doc_mount_file_links" ("mountPointId")`,
  `CREATE UNIQUE INDEX "idx_doc_mount_file_links_mp_path_nocase" ON "doc_mount_file_links" ("mountPointId", "relativePath" COLLATE NOCASE)`,
  `CREATE TABLE "doc_mount_documents" (
              "id" TEXT PRIMARY KEY,
              "fileId" TEXT NOT NULL,
              "content" TEXT NOT NULL,
              "contentSha256" TEXT NOT NULL,
              "plainTextLength" INTEGER NOT NULL,
              "createdAt" TEXT NOT NULL,
              "updatedAt" TEXT NOT NULL,
              FOREIGN KEY ("fileId") REFERENCES "doc_mount_files" ("id") ON DELETE CASCADE
            )`,
  `CREATE INDEX "idx_doc_mount_documents_createdAt" ON "doc_mount_documents" ("createdAt" DESC)`,
  `CREATE UNIQUE INDEX "idx_doc_mount_documents_fileId" ON "doc_mount_documents" ("fileId")`,
  `CREATE TABLE "doc_mount_chunks" (
              "id" TEXT PRIMARY KEY,
              "linkId" TEXT NOT NULL,
              "mountPointId" TEXT NOT NULL,
              "chunkIndex" INTEGER NOT NULL,
              "content" TEXT NOT NULL,
              "tokenCount" INTEGER NOT NULL,
              "headingContext" TEXT,
              "embedding" BLOB,
              "createdAt" TEXT NOT NULL,
              "updatedAt" TEXT NOT NULL,
              FOREIGN KEY ("linkId") REFERENCES "doc_mount_file_links" ("id") ON DELETE CASCADE
            )`,
  `CREATE INDEX "idx_doc_mount_chunks_createdAt" ON "doc_mount_chunks" ("createdAt" DESC)`,
  `CREATE INDEX "idx_doc_mount_chunks_linkId" ON "doc_mount_chunks" ("linkId")`,
  `CREATE INDEX "idx_doc_mount_chunks_mp" ON "doc_mount_chunks" ("mountPointId")`,
  `CREATE TABLE "project_doc_mount_links" (
    "id" TEXT PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "mountPointId" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE INDEX "idx_project_doc_mount_links_createdAt" ON "project_doc_mount_links" ("createdAt" DESC)`,
  `CREATE INDEX "idx_project_doc_mount_links_mountPointId" ON "project_doc_mount_links" ("mountPointId")`,
  `CREATE UNIQUE INDEX "idx_project_doc_mount_links_proj_mp" ON "project_doc_mount_links" ("projectId", "mountPointId")`,
];

/** `requestHashes` as its add-column migration declared it: `TEXT DEFAULT NULL`. */
const OLD_LOGS = [
  `CREATE TABLE "llm_logs" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "messageId" TEXT,
  "chatId" TEXT,
  "characterId" TEXT,
  "provider" TEXT NOT NULL,
  "modelName" TEXT NOT NULL,
  "request" TEXT NOT NULL,
  "response" TEXT NOT NULL,
  "usage" TEXT,
  "cacheUsage" TEXT,
  "durationMs" INTEGER,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
, "requestHashes" TEXT DEFAULT NULL, "rawProviderUsage" TEXT DEFAULT NULL, "autonomousRunId" TEXT DEFAULT NULL, "connectionProfileId" TEXT DEFAULT NULL, "imageProfileId" TEXT DEFAULT NULL, "storytellerRoundId" TEXT DEFAULT NULL)`,
  `CREATE INDEX "idx_llm_logs_userId" ON "llm_logs" ("userId")`,
  `CREATE INDEX "idx_llm_logs_chatId" ON "llm_logs" ("chatId")`,
  `CREATE INDEX "idx_llm_logs_createdAt" ON "llm_logs" ("createdAt" DESC)`,
  `CREATE INDEX "idx_llm_logs_type" ON "llm_logs" ("type")`,
  `CREATE INDEX "idx_llm_logs_autonomousRunId" ON "llm_logs" ("autonomousRunId")`,
  `CREATE INDEX "idx_llm_logs_connectionProfileId" ON "llm_logs" ("connectionProfileId")`,
  `CREATE INDEX "idx_llm_logs_imageProfileId" ON "llm_logs" ("imageProfileId")`,
  `CREATE INDEX "idx_llm_logs_storytellerRoundId" ON "llm_logs" ("storytellerRoundId")`,
];

// ---------------------------------------------------------------------------
// Rows (invented)
// ---------------------------------------------------------------------------

const T = '2026-03-04T05:06:07.000Z';
/** An embedding as the server stores one: Float32 bytes, never decoded here. */
const EMBEDDING = Buffer.from(new Float32Array([0.125, -0.5, 0.75, 1e-7, -3.25]).buffer);
/** A compressed text column's bytes (any bytes do: the copy must not touch them). */
const COMPRESSED = Buffer.from([0x1b, 0x9f, 0x00, 0xff, 0x41, 0x00, 0x7e, 0x80, 0x01]);
const CHUNK_EMBEDDING = Buffer.from(new Float32Array([2, 4, 8, 16]).buffer);

function seedMain(db: any): void {
  for (const sql of OLD_MAIN) db.exec(sql);
  db.prepare(`INSERT INTO chats VALUES ('chat-1', 'Rain over the orchard')`).run();
  const mem = db.prepare(
    `INSERT INTO memories ("id", "characterId", "content", "summary", "embedding", "createdAt", "updatedAt", "importance")
     VALUES (?, 'char-1', ?, ?, ?, ?, ?, ?)`,
  );
  mem.run('mem-blob', 'Wren keeps the lighthouse log in green ink.', 'Green ink', EMBEDDING, T, T, 0.7);
  mem.run('mem-text', 'Older memory with a text embedding.', 'Old text', '[0.1,0.2]', T, T, 0.5);
  mem.run('mem-none', 'Never embedded.', 'None', null, T, T, 1);
  const chunk = db.prepare(
    `INSERT INTO conversation_chunks ("id", "chatId", "interchangeIndex", "content", "embedding", "createdAt", "updatedAt")
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  chunk.run('ch-1', 'chat-1', 0, COMPRESSED, EMBEDDING, T, T);
  chunk.run('ch-2', 'chat-1', 1, 'plain text', null, T, T);
  // A chunk whose chat is gone: the old table had no foreign key.
  chunk.run('ch-orphan', 'chat-gone', 0, 'stray', null, T, T);
  const term = db.prepare(
    `INSERT INTO terminal_sessions ("id", "chatId", "shell", "cwd", "startedAt", "exitCode", "createdAt", "updatedAt")
     VALUES (?, 'chat-1', '/bin/zsh', '/tmp', ?, ?, ?, ?)`,
  );
  term.run('term-1', T, 0.0, T, T);
  term.run('term-2', T, 1.5, T, T);
  term.run('term-3', T, null, T, T);
  db.prepare(
    `INSERT INTO conversation_annotations VALUES ('ann-1', 'chat-1', 0, NULL, 'Wren', 'aside', ?, ?)`,
  ).run(T, T);
  db.prepare(`INSERT INTO help_docs VALUES ('hd-1', 'Start', 'help/start.md', '/salon', 'x', 'h', NULL, ?, ?)`).run(T, T);
  const meta = db.prepare(`INSERT INTO quilltap_meta (key, value) VALUES (?, ?)`);
  meta.run('preferred_backend', 'sqlite');
  meta.run('last_migration', 'mongo-to-sqlite');
  meta.run('migration_timestamp', T);
}

function seedMount(db: any, statements: string[] = OLD_MOUNT): void {
  for (const sql of statements) db.exec(sql);
  db.prepare(
    `INSERT INTO doc_mount_points ("id", "name", "basePath", "fileCount", "chunkCount", "totalSizeBytes", "createdAt", "updatedAt")
     VALUES ('mp-1', 'Orchard Notes', '', 3.0, 2.5, 4096.0, ?, ?)`,
  ).run(T, T);
  // A row an old release wrote with NULLs where the new statement says NOT NULL with a default.
  db.prepare(
    `INSERT INTO doc_mount_points ("id", "name", "basePath", "mountType", "includePatterns", "excludePatterns", "enabled",
       "scanStatus", "fileCount", "chunkCount", "totalSizeBytes", "createdAt", "updatedAt")
     VALUES ('mp-2', 'Lighthouse Papers', '/srv/papers', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
  ).run(T, T);
  db.prepare(`INSERT INTO doc_mount_folders VALUES ('fo-1', 'mp-1', NULL, 'Drafts', 'Drafts', ?, ?)`).run(T, T);
  db.prepare(`INSERT INTO doc_mount_files VALUES ('fi-1', 'abc123', 2048, 'markdown', 'database', ?, ?)`).run(T, T);
  db.prepare(`INSERT INTO doc_mount_blobs VALUES ('bl-1', 'fi-1', 'abc123', 9, 'text/markdown', ?, ?, ?)`).run(
    COMPRESSED,
    T,
    T,
  );
  db.prepare(
    `INSERT INTO doc_mount_file_links ("id", "fileId", "mountPointId", "relativePath", "fileName", "plainTextLength",
       "extractedText", "chunkCount", "lastModified", "createdAt", "updatedAt")
     VALUES ('li-1', 'fi-1', 'mp-1', 'Drafts/one.md', 'one.md', 1200, ?, 3, ?, ?, ?)`,
  ).run(COMPRESSED, T, T, T);
  db.prepare(`INSERT INTO doc_mount_documents VALUES ('dc-1', 'fi-1', 'Body text', 'def456', 9, ?, ?)`).run(T, T);
  db.prepare(`INSERT INTO doc_mount_chunks VALUES ('ck-1', 'li-1', 'mp-1', 3, 'Chunk text', 42, '# One', ?, ?, ?)`).run(
    CHUNK_EMBEDDING,
    T,
    T,
  );
  db.prepare(`INSERT INTO project_doc_mount_links VALUES ('pl-1', 'proj-1', 'mp-1', ?, ?)`).run(T, T);
}

function seedLogs(db: any): void {
  for (const sql of OLD_LOGS) db.exec(sql);
  db.prepare(
    `INSERT INTO llm_logs ("id", "userId", "type", "provider", "modelName", "request", "response", "durationMs", "createdAt", "updatedAt")
     VALUES ('log-1', 'u-1', 'CHAT_MESSAGE', 'ANTHROPIC', 'a-model', ?, ?, 812, ?, ?)`,
  ).run(COMPRESSED, Buffer.concat([COMPRESSED, COMPRESSED]), T, T);
}

function withDb<T>(file: string, fn: (db: any) => T): T {
  const db = new Database(file);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function buildOldInstance(): void {
  seedMain(mainDb);
  withDb(mountPath, (db) => seedMount(db));
  withDb(logsPath, (db) => seedLogs(db));
}

/** Every schema object in a database, `type name` → statement (autoindexes left out). */
function objectsOf(db: any): Record<string, string> {
  return Object.fromEntries(
    (db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name`).all() as Array<{
      type: string;
      name: string;
      sql: string;
    }>).map((o) => [`${o.type} ${o.name}`, o.sql]),
  );
}

function allObjects(): Record<Key, Record<string, string>> {
  return {
    main: objectsOf(mainDb),
    mountIndex: withDb(mountPath, objectsOf),
    llmLogs: withDb(logsPath, objectsOf),
  };
}

function snapshotObjectsFor(key: Key, table: string): Record<string, string> {
  return Object.fromEntries(
    (SNAPSHOT.databases[key].objects as SnapshotObject[])
      .filter((o) => o.table === table)
      .map((o) => [`${o.type} ${o.name}`, o.sql]),
  );
}

function objectsFor(objects: Record<string, string>, db: any, table: string): Record<string, string> {
  const names = new Set(
    (db.prepare(`SELECT type, name FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL`).all(table) as Array<{
      type: string;
      name: string;
    }>).map((o) => `${o.type} ${o.name}`),
  );
  return Object.fromEntries(Object.entries(objects).filter(([k]) => names.has(k)));
}

function onDb<T>(key: Key, fn: (db: any) => T): T {
  if (key === 'main') return fn(mainDb);
  return withDb(key === 'mountIndex' ? mountPath : logsPath, fn);
}

function rootpage(key: Key, table: string): number {
  return onDb(key, (db) => db.prepare(`SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table).rootpage);
}

/** The new instance's statements for every listed table and its indexes. */
function buildNewInstance(): void {
  mainDb.exec(`CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "title" TEXT)`);
  for (const key of ['main', 'mountIndex', 'llmLogs'] as Key[]) {
    onDb(key, (db) => {
      for (const spec of FROZEN_TABLES[key]) {
        db.exec(spec.createTable);
        for (const index of spec.indexes) db.exec(index);
      }
    });
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'normalize-upgraded-schema-'));
  mainPath = path.join(dir, 'quilltap.db');
  mountPath = path.join(dir, 'quilltap-mount-index.db');
  logsPath = path.join(dir, 'quilltap-llm-logs.db');
  mainDb = new Database(mainPath);
  mainDb.pragma('foreign_keys = ON');
  const g = global as Record<string, unknown>;
  g.__testMainDb = mainDb;
  g.__testMountPath = mountPath;
  g.__testLogsPath = logsPath;
  mockReportProgress.mockClear();
  jest.mocked(logger.warn).mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
  mainDb.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('normalize-upgraded-schema-v1', () => {
  describe('the frozen statements', () => {
    it('are the 4.20 snapshot statements for each table and exactly its indexes', () => {
      for (const key of ['main', 'mountIndex', 'llmLogs'] as Key[]) {
        for (const spec of FROZEN_TABLES[key]) {
          const snapshot = (SNAPSHOT.databases[key].objects as SnapshotObject[]).filter((o) => o.table === spec.table);
          expect(spec.createTable).toBe(snapshot.find((o) => o.type === 'table')!.sql);
          expect([...spec.indexes].sort()).toEqual(
            snapshot
              .filter((o) => o.type === 'index')
              .map((o) => o.sql)
              .sort(),
          );
          // Nothing else (no trigger, no view) hangs off a listed table.
          expect(snapshot.every((o) => o.type === 'table' || o.type === 'index')).toBe(true);
        }
      }
      for (const statement of RESPELLED_INDEXES.main) {
        expect((SNAPSHOT.databases.main.objects as SnapshotObject[]).map((o) => o.sql)).toContain(statement);
      }
    });

    it('drop only leftovers a new instance does not have', () => {
      const names = (key: Key) => (SNAPSHOT.databases[key].objects as SnapshotObject[]).map((o) => o.name);
      expect(names('main')).not.toContain('quilltap_meta');
      expect(names('mountIndex')).not.toContain('idx_doc_mount_folders_mp');
    });
  });

  it('runs after this cycle\'s other schema repairs and is resumable', () => {
    expect(migration.dependsOn).toEqual(
      expect.arrayContaining([
        'drop-resurrected-columns-v1',
        'drop-resurrected-wardrobe-items-table-v1',
        'rebuild-group-join-tables-not-null-id-v1',
      ]),
    );
    expect(migration.resumable).toBe(true);
    expect(migration.introducedInVersion).toBe('4.20.0');
  });

  it('rebuilds every old table to a new instance\'s statements and indexes, keeping every row and byte', async () => {
    buildOldInstance();
    const countsBefore = {
      memories: 3,
      conversation_chunks: 3,
      terminal_sessions: 3,
      doc_mount_points: 2,
      doc_mount_blobs: 1,
    };
    const blobsTableBefore = withDb(mountPath, (db) => objectsOf(db)['table doc_mount_blobs']);
    await expect(migration.shouldRun()).resolves.toBe(true);

    const result = await migration.run();

    expect(result.success).toBe(true);
    // 11 tables rebuilt, 3 indexes respelled, quilltap_meta dropped (the
    // leftover folder index went with its rebuilt table).
    expect(result.itemsAffected).toBe(15);
    expect(mockReportProgress).toHaveBeenLastCalledWith(11, 11, 'tables');

    // Each listed table, and every index on it, is now the snapshot's.
    for (const key of ['main', 'mountIndex', 'llmLogs'] as Key[]) {
      const objects = onDb(key, objectsOf);
      for (const spec of FROZEN_TABLES[key]) {
        expect(onDb(key, (db) => objectsFor(objects, db, spec.table))).toEqual(snapshotObjectsFor(key, spec.table));
      }
    }
    // Respelled indexes on the tables left in place.
    for (const statement of RESPELLED_INDEXES.main) {
      const name = /"([^"]+)"/.exec(statement)![1];
      expect(objectsOf(mainDb)[`index ${name}`]).toBe(statement);
    }
    // Leftovers gone; nothing left over from the rebuilds.
    expect(objectsOf(mainDb)['table quilltap_meta']).toBeUndefined();
    expect(withDb(mountPath, objectsOf)['index idx_doc_mount_folders_mp']).toBeUndefined();
    for (const objects of Object.values(allObjects())) {
      expect(Object.keys(objects).filter((k) => k.includes('__rebuild_'))).toEqual([]);
      expect(Object.values(objects).filter((sql) => sql.includes('__rebuild_'))).toEqual([]);
    }
    await expect(migration.shouldRun()).resolves.toBe(false);

    // Rows: counts, and stored bytes compared byte for byte.
    const count = (db: any, table: string) => db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n;
    expect(count(mainDb, 'memories')).toBe(countsBefore.memories);
    expect(count(mainDb, 'conversation_chunks')).toBe(countsBefore.conversation_chunks);
    expect(count(mainDb, 'terminal_sessions')).toBe(countsBefore.terminal_sessions);
    const memories = mainDb
      .prepare(`SELECT id, embedding, typeof(embedding) AS t, importance FROM memories ORDER BY id`)
      .all();
    expect(memories).toEqual([
      { id: 'mem-blob', embedding: EMBEDDING, t: 'blob', importance: 0.7 },
      { id: 'mem-none', embedding: null, t: 'null', importance: 1 },
      { id: 'mem-text', embedding: '[0.1,0.2]', t: 'text', importance: 0.5 },
    ]);
    const chunks = mainDb
      .prepare(`SELECT id, content, typeof(content) AS t, embedding FROM conversation_chunks ORDER BY id`)
      .all();
    expect(chunks[0]).toEqual({ id: 'ch-1', content: COMPRESSED, t: 'blob', embedding: EMBEDDING });
    expect(chunks.map((c: { id: string }) => c.id)).toEqual(['ch-1', 'ch-2', 'ch-orphan']);
    // REAL → INTEGER affinity: a whole number becomes an integer, a fraction stays real.
    expect(
      mainDb.prepare(`SELECT id, exitCode, typeof(exitCode) AS t FROM terminal_sessions ORDER BY id`).all(),
    ).toEqual([
      { id: 'term-1', exitCode: 0, t: 'integer' },
      { id: 'term-2', exitCode: 1.5, t: 'real' },
      { id: 'term-3', exitCode: null, t: 'null' },
    ]);
    // The main connection's foreign keys are back on.
    expect(mainDb.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(mainDb.pragma('legacy_alter_table', { simple: true })).toBe(0);

    withDb(mountPath, (db) => {
      expect(count(db, 'doc_mount_points')).toBe(countsBefore.doc_mount_points);
      expect(
        db
          .prepare(
            `SELECT id, mountType, includePatterns, excludePatterns, enabled, scanStatus, fileCount, typeof(fileCount) AS ft,
               chunkCount, typeof(chunkCount) AS ct, totalSizeBytes, typeof(totalSizeBytes) AS st
             FROM doc_mount_points ORDER BY id`,
          )
          .all(),
      ).toEqual([
        {
          id: 'mp-1',
          mountType: 'filesystem',
          includePatterns: '["*.md","*.txt","*.pdf","*.docx"]',
          excludePatterns: '[".git","node_modules",".obsidian",".trash"]',
          enabled: 1,
          scanStatus: 'idle',
          fileCount: 3,
          ft: 'integer',
          chunkCount: 2.5,
          ct: 'real',
          totalSizeBytes: 4096,
          st: 'integer',
        },
        // NULLs take the new statement's defaults.
        {
          id: 'mp-2',
          mountType: 'filesystem',
          includePatterns: '[]',
          excludePatterns: '[]',
          enabled: 1,
          scanStatus: 'idle',
          fileCount: 0,
          ft: 'integer',
          chunkCount: 0,
          ct: 'integer',
          totalSizeBytes: 0,
          st: 'integer',
        },
      ]);
      // INTEGER → REAL affinity, and BLOBs under a TEXT column, unchanged.
      expect(
        db.prepare(`SELECT plainTextLength AS p, typeof(plainTextLength) AS t, extractedText AS x FROM doc_mount_file_links`).get(),
      ).toEqual({ p: 1200, t: 'real', x: COMPRESSED });
      expect(
        db
          .prepare(
            `SELECT chunkIndex, typeof(chunkIndex) AS ci, tokenCount, embedding, typeof(embedding) AS et FROM doc_mount_chunks`,
          )
          .get(),
      ).toEqual({ chunkIndex: 3, ci: 'real', tokenCount: 42, embedding: CHUNK_EMBEDDING, et: 'blob' });
      expect(db.prepare(`SELECT fileSizeBytes AS s, typeof(fileSizeBytes) AS t FROM doc_mount_files`).get()).toEqual({
        s: 2048,
        t: 'real',
      });
      // The blob table's foreign key still names doc_mount_files, and its row is kept.
      expect(objectsOf(db)['table doc_mount_blobs']).toBe(blobsTableBefore);
      expect(count(db, 'doc_mount_blobs')).toBe(countsBefore.doc_mount_blobs);
      expect(db.prepare(`SELECT data FROM doc_mount_blobs`).get().data).toEqual(COMPRESSED);
      expect(db.prepare(`PRAGMA foreign_key_check`).all()).toEqual([]);
    });

    withDb(logsPath, (db) => {
      expect(db.prepare(`SELECT request, response, typeof(request) AS t, durationMs FROM llm_logs`).get()).toEqual({
        request: COMPRESSED,
        response: Buffer.concat([COMPRESSED, COMPRESSED]),
        t: 'blob',
        durationMs: 812,
      });
    });
  });

  it('changes nothing when run a second time', async () => {
    buildOldInstance();
    await migration.run();
    const before = allObjects();

    const second = await migration.run();

    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(0);
    expect(allObjects()).toEqual(before);
  });

  it('does nothing on a new instance', async () => {
    buildNewInstance();
    const roots = FROZEN_TABLES.main.map((t) => rootpage('main', t.table));
    const before = allObjects();

    await expect(migration.shouldRun()).resolves.toBe(false);
    const result = await migration.run();

    expect(result.itemsAffected).toBe(0);
    expect(allObjects()).toEqual(before);
    expect(FROZEN_TABLES.main.map((t) => rootpage('main', t.table))).toEqual(roots);
  });

  it('leaves a table already at the new statement untouched beside ones it rebuilds', async () => {
    buildOldInstance();
    // llm_logs at the new statement already, the rest old.
    fs.rmSync(logsPath);
    withDb(logsPath, (db) => {
      for (const sql of [FROZEN_TABLES.llmLogs[0].createTable, ...FROZEN_TABLES.llmLogs[0].indexes]) db.exec(sql);
    });
    const logsRoot = rootpage('llmLogs', 'llm_logs');
    const memoriesRoot = rootpage('main', 'memories');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(rootpage('llmLogs', 'llm_logs')).toBe(logsRoot);
    expect(rootpage('main', 'memories')).not.toBe(memoriesRoot);
  });

  it('leaves a table holding a NULL the new statement refuses, and still records success', async () => {
    buildOldInstance();
    withDb(mountPath, (db) =>
      db.prepare(`INSERT INTO project_doc_mount_links VALUES (NULL, 'proj-2', 'mp-1', ?, ?)`).run(T, T),
    );
    const tableBefore = withDb(mountPath, (db) => objectsOf(db)['table project_doc_mount_links']);

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('left project_doc_mount_links');
    withDb(mountPath, (db) => {
      expect(objectsOf(db)['table project_doc_mount_links']).toBe(tableBefore);
      expect(db.prepare(`SELECT COUNT(*) AS n FROM project_doc_mount_links`).get().n).toBe(2);
      // Its neighbours were rebuilt.
      expect(objectsOf(db)['table doc_mount_files']).toBe(snapshotObjectsFor('mountIndex', 'doc_mount_files')['table doc_mount_files']);
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Left a table'),
      expect.objectContaining({ left: [expect.objectContaining({ table: 'project_doc_mount_links' })] }),
    );
  });

  it('leaves a table whose rows break a unique index the new statement adds, rolled back whole', async () => {
    buildOldInstance();
    // Two folder rows with one path, which the old non-unique index allowed.
    withDb(mountPath, (db) =>
      db.prepare(`INSERT INTO doc_mount_folders VALUES ('fo-2', 'mp-1', 'fo-x', 'Drafts', 'Drafts', ?, ?)`).run(T, T),
    );
    const before = withDb(mountPath, (db) => objectsFor(objectsOf(db), db, 'doc_mount_folders'));

    const result = await migration.run();

    expect(result.success).toBe(true);
    // The leftover index is dropped all the same; the rest of the table is as it was.
    delete before['index idx_doc_mount_folders_mp'];
    withDb(mountPath, (db) => {
      expect(objectsFor(objectsOf(db), db, 'doc_mount_folders')).toEqual(before);
      expect(db.prepare(`SELECT COUNT(*) AS n FROM doc_mount_folders`).get().n).toBe(2);
      expect(Object.keys(objectsOf(db)).filter((k) => k.includes('__rebuild_'))).toEqual([]);
    });
  });

  it('leaves a table with other columns than a new instance\'s, and has nothing to do for it alone', async () => {
    buildNewInstance();
    mainDb.exec(`DROP TABLE "memories"`);
    mainDb.exec(OLD_MAIN[1].replace('"sceneCloseId" TEXT)', '"sceneCloseId" TEXT, "mood" TEXT)'));

    await expect(migration.shouldRun()).resolves.toBe(false);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('left memories (other columns');
    expect(objectsOf(mainDb)['table memories']).toContain('"mood" TEXT');
  });

  it('defers, leaving the table as it was, when the disk cannot hold a second copy', async () => {
    buildOldInstance();
    const tableBefore = objectsOf(mainDb)['table memories'];
    jest.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 0, bsize: 4096 } as fs.StatsFs);

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(result.error).toContain('memories');
    expect(objectsOf(mainDb)['table memories']).toBe(tableBefore);
    jest.mocked(fs.statfsSync).mockRestore();
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('has nothing to do and never throws without the tables or the sibling databases', async () => {
    await expect(migration.shouldRun()).resolves.toBe(false);
    const result = await migration.run();
    expect(result).toEqual(expect.objectContaining({ success: true, itemsAffected: 0 }));
    expect(fs.existsSync(mountPath)).toBe(false);
    expect(fs.existsSync(logsPath)).toBe(false);
  });
});
