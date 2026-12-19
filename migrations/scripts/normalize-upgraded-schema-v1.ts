/**
 * Migration: Bring an upgraded instance's tables to the statements a new instance has
 *
 * A new instance is created from the schema snapshot (#712); an old one was
 * built by whatever its releases ran, and some of its tables were created by
 * hand-written migration DDL that the repositories' generated DDL later
 * superseded. #767 closed the differences an instance born on 4.8 showed;
 * instances born on 2.9 still held about twenty more (`compare-instance-schema`):
 *
 *   - tables whose columns differ in declared type, NOT NULL or the spelling
 *     of a default: `memories`, `conversation_chunks`, `terminal_sessions` in
 *     the main database; `doc_mount_points`, `doc_mount_folders`,
 *     `doc_mount_files`, `doc_mount_file_links`, `doc_mount_documents`,
 *     `doc_mount_chunks`, `project_doc_mount_links` in the mount index;
 *     `llm_logs` in the LLM logs;
 *   - index statements that differ only in spacing or quoting;
 *   - the Mongo-era `quilltap_meta` table, which nothing has read or written
 *     since 2.8 (SQLite became the only backend, and the migration ledger
 *     records what ran), and the mount-index index `idx_doc_mount_folders_mp`,
 *     which the unique `idx_doc_mount_folders_mp_path` index (on
 *     `mountPointId`, `path`) makes redundant and no new instance has.
 *
 * Each listed table whose columns differ from the new instance's (type, NOT
 * NULL, default, primary key; column order left out) is rebuilt to the
 * frozen statement in its own transaction (`migrations/lib/table-rebuild.ts`),
 * which can loosen a column as well as tighten one: a new instance is the
 * target either way. A NULL where the new statement adds NOT NULL with a
 * default takes the default; a table holding a NULL the new statement cannot
 * take, rows that break a constraint it adds, or a column set other than the
 * new instance's is left as it is and logged. A table already at the target
 * is not touched.
 *
 * The statements are frozen here as the 4.20 schema snapshot holds them (a
 * unit test compares them with the snapshot), so this migration means the
 * same thing in every later release: a later change to a table is a later
 * migration's.
 *
 * Migration ID: normalize-upgraded-schema-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  openMountIndexDbIfPresent,
  openLlmLogsDbIfPresent,
} from '../lib/database-utils';
import {
  type FrozenTable,
  judgeTable,
  rebuildTable,
  indexNameOf,
  indexStatement,
  differsOnlyInSpelling,
  tableExistsOn,
} from '../lib/table-rebuild';

const MIGRATION_ID = 'normalize-upgraded-schema-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

type DatabaseKey = 'main' | 'mountIndex' | 'llmLogs';

/**
 * Frozen: each table as the 4.20 schema snapshot holds it, with exactly the
 * snapshot's indexes on it. Exported for its test, which compares them with the snapshot.
 */
export const FROZEN_TABLES: Readonly<Record<DatabaseKey, readonly FrozenTable[]>> = {
  main: [
    {
      table: 'memories',
      createTable:
        'CREATE TABLE "memories" (\n' +
        '      "id" TEXT PRIMARY KEY,\n' +
        '      "characterId" TEXT NOT NULL,\n' +
        '      "aboutCharacterId" TEXT,\n' +
        '      "chatId" TEXT,\n' +
        '      "projectId" TEXT,\n' +
        '      "content" TEXT NOT NULL,\n' +
        '      "summary" TEXT NOT NULL,\n' +
        '      "keywords" TEXT DEFAULT \'[]\',\n' +
        '      "tags" TEXT DEFAULT \'[]\',\n' +
        '      "importance" REAL DEFAULT 0.5,\n' +
        '      "embedding" BLOB,\n' +
        '      "source" TEXT DEFAULT \'MANUAL\',\n' +
        '      "sourceMessageId" TEXT,\n' +
        '      "lastAccessedAt" TEXT,\n' +
        '      "createdAt" TEXT NOT NULL,\n' +
        '      "updatedAt" TEXT NOT NULL\n' +
        '    , "reinforcementCount" INTEGER DEFAULT 1, "lastReinforcedAt" TEXT DEFAULT NULL, "relatedMemoryIds" TEXT DEFAULT \'[]\', "reinforcedImportance" REAL DEFAULT 0.5, "witnessedContext" TEXT, "occurredAt" TEXT DEFAULT NULL, "narrativeTime" TEXT DEFAULT NULL, "entities" TEXT DEFAULT \'[]\', "kind" TEXT DEFAULT \'semantic\', "tier" TEXT DEFAULT \'hot\', "supersededById" TEXT DEFAULT NULL, "consolidatedFrom" TEXT DEFAULT \'[]\', "consolidatedAt" TEXT DEFAULT NULL, "supersededAt" TEXT DEFAULT NULL, "keystone" INTEGER NOT NULL DEFAULT 0, "sceneCloseId" TEXT)',
      indexes: [
        'CREATE INDEX "idx_memories_characterId" ON "memories" ("characterId")',
        'CREATE INDEX "idx_memories_chatId" ON "memories" ("chatId")',
        'CREATE INDEX "idx_memories_projectId" ON "memories" ("projectId")',
        'CREATE INDEX "idx_memories_reinforcedImportance" ON "memories" ("reinforcedImportance" DESC)',
        'CREATE INDEX "idx_memories_occurredAt" ON "memories" ("occurredAt" DESC)',
        'CREATE INDEX "idx_memories_character_tier" ON "memories" ("characterId", "tier")',
        'CREATE INDEX "idx_memories_supersededById" ON "memories" ("supersededById") WHERE "supersededById" IS NOT NULL',
        'CREATE INDEX "idx_memories_keystone" ON "memories" ("characterId", "aboutCharacterId") WHERE "keystone" = 1',
        'CREATE INDEX "idx_memories_sceneCloseId" ON "memories" ("sceneCloseId")',
        'CREATE INDEX "idx_memories_createdAt" ON "memories" ("createdAt" DESC)',
      ],
    },
    {
      table: 'conversation_chunks',
      createTable:
        'CREATE TABLE "conversation_chunks" (\n' +
        '      "id" TEXT PRIMARY KEY,\n' +
        '      "chatId" TEXT NOT NULL,\n' +
        '      "interchangeIndex" INTEGER NOT NULL,\n' +
        '      "content" TEXT NOT NULL,\n' +
        '      "participantNames" TEXT DEFAULT \'[]\',\n' +
        '      "messageIds" TEXT DEFAULT \'[]\',\n' +
        '      "embedding" BLOB,\n' +
        '      "createdAt" TEXT NOT NULL,\n' +
        '      "updatedAt" TEXT NOT NULL,\n' +
        '      UNIQUE("chatId", "interchangeIndex"),\n' +
        '      FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE\n' +
        '    )',
      indexes: [
        'CREATE INDEX "idx_conversation_chunks_chatId" ON "conversation_chunks"("chatId")',
        'CREATE INDEX "idx_conversation_chunks_createdAt" ON "conversation_chunks" ("createdAt" DESC)',
      ],
    },
    {
      table: 'terminal_sessions',
      createTable:
        'CREATE TABLE "terminal_sessions" (\n' +
        '      "id" TEXT PRIMARY KEY,\n' +
        '      "chatId" TEXT NOT NULL,\n' +
        '      "label" TEXT,\n' +
        '      "shell" TEXT NOT NULL,\n' +
        '      "cwd" TEXT NOT NULL,\n' +
        '      "startedAt" TEXT NOT NULL,\n' +
        '      "exitedAt" TEXT,\n' +
        '      "exitCode" INTEGER,\n' +
        '      "transcriptPath" TEXT,\n' +
        '      "createdAt" TEXT NOT NULL,\n' +
        '      "updatedAt" TEXT NOT NULL, "cols" INTEGER DEFAULT NULL, "rows" INTEGER DEFAULT NULL,\n' +
        '      FOREIGN KEY ("chatId") REFERENCES "chats" ("id") ON DELETE CASCADE\n' +
        '    )',
      indexes: [
        'CREATE INDEX "idx_terminal_sessions_chatId" ON "terminal_sessions" ("chatId")',
        'CREATE INDEX "idx_terminal_sessions_startedAt" ON "terminal_sessions" ("startedAt" DESC)',
        'CREATE INDEX "idx_terminal_sessions_createdAt" ON "terminal_sessions" ("createdAt" DESC)',
      ],
    },
  ],
  mountIndex: [
    {
      table: 'doc_mount_points',
      createTable:
        'CREATE TABLE "doc_mount_points" (\n' +
        '    "id" TEXT PRIMARY KEY,\n' +
        '    "name" TEXT NOT NULL,\n' +
        '    "basePath" TEXT NOT NULL DEFAULT \'\',\n' +
        '    "mountType" TEXT NOT NULL DEFAULT \'filesystem\',\n' +
        '    "storeType" TEXT NOT NULL DEFAULT \'documents\',\n' +
        '    "includePatterns" TEXT NOT NULL DEFAULT \'[]\',\n' +
        '    "excludePatterns" TEXT NOT NULL DEFAULT \'[]\',\n' +
        '    "enabled" INTEGER NOT NULL DEFAULT 1,\n' +
        '    "lastScannedAt" TEXT,\n' +
        '    "scanStatus" TEXT NOT NULL DEFAULT \'idle\',\n' +
        '    "lastScanError" TEXT,\n' +
        '    "conversionStatus" TEXT NOT NULL DEFAULT \'idle\',\n' +
        '    "conversionError" TEXT,\n' +
        '    "fileCount" INTEGER NOT NULL DEFAULT 0,\n' +
        '    "chunkCount" INTEGER NOT NULL DEFAULT 0,\n' +
        '    "totalSizeBytes" INTEGER NOT NULL DEFAULT 0,\n' +
        '    "createdAt" TEXT NOT NULL,\n' +
        '    "updatedAt" TEXT NOT NULL\n' +
        '  , "formerNames" TEXT NOT NULL DEFAULT \'[]\')',
      indexes: [
        'CREATE INDEX "idx_doc_mount_points_createdAt" ON "doc_mount_points" ("createdAt" DESC)',
        'CREATE UNIQUE INDEX "idx_doc_mount_points_name_nocase" ON "doc_mount_points" ("name" COLLATE NOCASE)',
      ],
    },
    {
      table: 'doc_mount_folders',
      createTable:
        'CREATE TABLE "doc_mount_folders" (\n' +
        '    "id" TEXT PRIMARY KEY,\n' +
        '    "mountPointId" TEXT NOT NULL,\n' +
        '    "parentId" TEXT,\n' +
        '    "name" TEXT NOT NULL,\n' +
        '    "path" TEXT NOT NULL,\n' +
        '    "createdAt" TEXT NOT NULL,\n' +
        '    "updatedAt" TEXT NOT NULL\n' +
        '  )',
      indexes: [
        'CREATE UNIQUE INDEX "idx_doc_mount_folders_mp_path" ON "doc_mount_folders" ("mountPointId", "path")',
        'CREATE INDEX "idx_doc_mount_folders_createdAt" ON "doc_mount_folders" ("createdAt" DESC)',
        'CREATE UNIQUE INDEX "idx_doc_mount_folders_mp_parent_name_nocase" ON "doc_mount_folders" ("mountPointId", COALESCE("parentId", \'\'), "name" COLLATE NOCASE)',
      ],
    },
    {
      table: 'doc_mount_files',
      createTable:
        'CREATE TABLE "doc_mount_files" (\n' +
        '  "id" TEXT PRIMARY KEY NOT NULL,\n' +
        '  "sha256" TEXT NOT NULL,\n' +
        '  "fileSizeBytes" REAL NOT NULL,\n' +
        '  "fileType" TEXT NOT NULL,\n' +
        '  "source" TEXT DEFAULT \'filesystem\',\n' +
        '  "createdAt" TEXT NOT NULL,\n' +
        '  "updatedAt" TEXT NOT NULL\n' +
        ')',
      indexes: [
        'CREATE INDEX "idx_doc_mount_files_createdAt" ON "doc_mount_files" ("createdAt" DESC)',
        'CREATE INDEX idx_doc_mount_files_sha256 ON doc_mount_files (sha256)',
      ],
    },
    {
      table: 'doc_mount_file_links',
      createTable:
        'CREATE TABLE "doc_mount_file_links" (\n' +
        '  "id" TEXT PRIMARY KEY NOT NULL,\n' +
        '  "fileId" TEXT NOT NULL,\n' +
        '  "linkGroupId" TEXT,\n' +
        '  "mountPointId" TEXT NOT NULL,\n' +
        '  "relativePath" TEXT NOT NULL,\n' +
        '  "fileName" TEXT NOT NULL,\n' +
        '  "folderId" TEXT,\n' +
        '  "originalFileName" TEXT,\n' +
        '  "originalMimeType" TEXT,\n' +
        '  "description" TEXT DEFAULT \'\',\n' +
        '  "descriptionUpdatedAt" TEXT,\n' +
        '  "conversionStatus" TEXT DEFAULT \'pending\',\n' +
        '  "conversionError" TEXT,\n' +
        '  "plainTextLength" REAL,\n' +
        '  "extractedText" TEXT,\n' +
        '  "extractedTextSha256" TEXT,\n' +
        '  "extractionStatus" TEXT DEFAULT \'none\',\n' +
        '  "extractionError" TEXT,\n' +
        '  "chunkCount" REAL DEFAULT 0,\n' +
        '  "allowEmbed" INTEGER DEFAULT 1,\n' +
        '  "allowCharacterRead" INTEGER DEFAULT 1,\n' +
        '  "allowCharacterWrite" INTEGER DEFAULT 1,\n' +
        '  "lastModified" TEXT NOT NULL,\n' +
        '  "createdAt" TEXT NOT NULL,\n' +
        '  "updatedAt" TEXT NOT NULL\n' +
        ')',
      indexes: [
        'CREATE INDEX "idx_doc_mount_file_links_createdAt" ON "doc_mount_file_links" ("createdAt" DESC)',
        'CREATE INDEX "idx_doc_mount_file_links_linkGroupId" ON "doc_mount_file_links" ("linkGroupId") WHERE "linkGroupId" IS NOT NULL',
        'CREATE UNIQUE INDEX "idx_doc_mount_file_links_mp_path_nocase" ON "doc_mount_file_links" ("mountPointId", "relativePath" COLLATE NOCASE)',
        'CREATE INDEX "idx_doc_mount_file_links_fileId" ON "doc_mount_file_links" ("fileId")',
        'CREATE INDEX "idx_doc_mount_file_links_mountPointId" ON "doc_mount_file_links" ("mountPointId")',
      ],
    },
    {
      table: 'doc_mount_documents',
      createTable:
        'CREATE TABLE "doc_mount_documents" (\n' +
        '  "id" TEXT PRIMARY KEY NOT NULL,\n' +
        '  "fileId" TEXT NOT NULL,\n' +
        '  "content" TEXT NOT NULL,\n' +
        '  "contentSha256" TEXT NOT NULL,\n' +
        '  "plainTextLength" REAL NOT NULL,\n' +
        '  "createdAt" TEXT NOT NULL,\n' +
        '  "updatedAt" TEXT NOT NULL\n' +
        ')',
      indexes: [
        'CREATE INDEX "idx_doc_mount_documents_createdAt" ON "doc_mount_documents" ("createdAt" DESC)',
        'CREATE UNIQUE INDEX "idx_doc_mount_documents_fileId" ON "doc_mount_documents" ("fileId")',
      ],
    },
    {
      table: 'doc_mount_chunks',
      createTable:
        'CREATE TABLE "doc_mount_chunks" (\n' +
        '  "id" TEXT PRIMARY KEY NOT NULL,\n' +
        '  "linkId" TEXT NOT NULL,\n' +
        '  "mountPointId" TEXT NOT NULL,\n' +
        '  "chunkIndex" REAL NOT NULL,\n' +
        '  "content" TEXT NOT NULL,\n' +
        '  "tokenCount" REAL NOT NULL,\n' +
        '  "headingContext" TEXT,\n' +
        '  "embedding" TEXT,\n' +
        '  "createdAt" TEXT NOT NULL,\n' +
        '  "updatedAt" TEXT NOT NULL\n' +
        ')',
      indexes: [
        'CREATE INDEX "idx_doc_mount_chunks_createdAt" ON "doc_mount_chunks" ("createdAt" DESC)',
        'CREATE INDEX "idx_doc_mount_chunks_linkId" ON "doc_mount_chunks" ("linkId")',
        'CREATE INDEX "idx_doc_mount_chunks_mp" ON "doc_mount_chunks" ("mountPointId")',
      ],
    },
    {
      table: 'project_doc_mount_links',
      createTable:
        'CREATE TABLE "project_doc_mount_links" (\n' +
        '  "id" TEXT PRIMARY KEY NOT NULL,\n' +
        '  "projectId" TEXT NOT NULL,\n' +
        '  "mountPointId" TEXT NOT NULL,\n' +
        '  "createdAt" TEXT NOT NULL,\n' +
        '  "updatedAt" TEXT NOT NULL\n' +
        ')',
      indexes: [
        'CREATE INDEX "idx_project_doc_mount_links_createdAt" ON "project_doc_mount_links" ("createdAt" DESC)',
        'CREATE UNIQUE INDEX "idx_project_doc_mount_links_proj_mp" ON "project_doc_mount_links" ("projectId", "mountPointId")',
        'CREATE INDEX "idx_project_doc_mount_links_mountPointId" ON "project_doc_mount_links" ("mountPointId")',
      ],
    },
  ],
  llmLogs: [
    {
      table: 'llm_logs',
      createTable:
        'CREATE TABLE "llm_logs" (\n' +
        '  "id" TEXT PRIMARY KEY,\n' +
        '  "userId" TEXT NOT NULL,\n' +
        '  "type" TEXT NOT NULL,\n' +
        '  "messageId" TEXT,\n' +
        '  "chatId" TEXT,\n' +
        '  "characterId" TEXT,\n' +
        '  "provider" TEXT NOT NULL,\n' +
        '  "modelName" TEXT NOT NULL,\n' +
        '  "request" TEXT NOT NULL,\n' +
        '  "response" TEXT NOT NULL,\n' +
        '  "usage" TEXT,\n' +
        '  "cacheUsage" TEXT,\n' +
        '  "requestHashes" TEXT,\n' +
        '  "durationMs" INTEGER,\n' +
        '  "createdAt" TEXT NOT NULL,\n' +
        '  "updatedAt" TEXT NOT NULL\n' +
        ', "rawProviderUsage" TEXT DEFAULT NULL, "autonomousRunId" TEXT DEFAULT NULL, "connectionProfileId" TEXT DEFAULT NULL, "imageProfileId" TEXT DEFAULT NULL, "storytellerRoundId" TEXT DEFAULT NULL)',
      indexes: [
        'CREATE INDEX "idx_llm_logs_userId" ON "llm_logs" ("userId")',
        'CREATE INDEX "idx_llm_logs_chatId" ON "llm_logs" ("chatId")',
        'CREATE INDEX "idx_llm_logs_createdAt" ON "llm_logs" ("createdAt" DESC)',
        'CREATE INDEX "idx_llm_logs_type" ON "llm_logs" ("type")',
        'CREATE INDEX "idx_llm_logs_autonomousRunId" ON "llm_logs" ("autonomousRunId")',
        'CREATE INDEX "idx_llm_logs_connectionProfileId" ON "llm_logs" ("connectionProfileId")',
        'CREATE INDEX "idx_llm_logs_imageProfileId" ON "llm_logs" ("imageProfileId")',
        'CREATE INDEX "idx_llm_logs_storytellerRoundId" ON "llm_logs" ("storytellerRoundId")',
      ],
    },
  ],
};

/** Frozen: indexes on tables this migration does not rebuild whose old statements differ only in spelling. */
export const RESPELLED_INDEXES: Readonly<Record<DatabaseKey, readonly string[]>> = {
  main: [
    'CREATE INDEX "idx_conversation_annotations_chatId" ON "conversation_annotations"("chatId")',
    'CREATE INDEX "idx_help_docs_path" ON "help_docs"("path")',
    'CREATE INDEX "idx_help_docs_url" ON "help_docs"("url")',
  ],
  mountIndex: [],
  llmLogs: [],
};

/** Leftovers no new instance has: dropped when present. */
const LEFTOVER_INDEXES: Readonly<Record<DatabaseKey, ReadonlyArray<{ name: string; table: string }>>> = {
  main: [],
  mountIndex: [{ name: 'idx_doc_mount_folders_mp', table: 'doc_mount_folders' }],
  llmLogs: [],
};

/** The Mongo-era preferred-backend store, dropped only when it has exactly these columns. */
const META_TABLE = 'quilltap_meta';
const META_COLUMNS = ['key', 'value', 'updated_at'];

interface Plan {
  rebuild: FrozenTable[];
  otherColumns: Array<{ table: string; extra: string[]; missing: string[] }>;
  respell: Array<{ name: string; statement: string }>;
  dropIndexes: string[];
  dropMeta: boolean;
}

/** Whether the index the statement names exists under a statement that differs from it only in spelling. */
function needsRespelling(db: DatabaseType, statement: string): boolean {
  const found = indexStatement(db, indexNameOf(statement));
  return found !== null && differsOnlyInSpelling(found, statement);
}

function planFor(db: DatabaseType, key: DatabaseKey): Plan {
  const plan: Plan = { rebuild: [], otherColumns: [], respell: [], dropIndexes: [], dropMeta: false };
  for (const spec of FROZEN_TABLES[key]) {
    const judgement = judgeTable(db, spec);
    if (judgement.verdict === 'differs') {
      plan.rebuild.push(spec);
    } else if (judgement.verdict === 'other-columns') {
      plan.otherColumns.push({ table: spec.table, extra: judgement.extra, missing: judgement.missing });
    }
  }
  // A rebuilt table gets its indexes from the frozen list, so `run` asks again
  // after the rebuilds; one on a table left alone is respelled in place.
  for (const statement of [...FROZEN_TABLES[key].flatMap((spec) => spec.indexes), ...RESPELLED_INDEXES[key]]) {
    if (needsRespelling(db, statement)) plan.respell.push({ name: indexNameOf(statement), statement });
  }
  for (const { name, table } of LEFTOVER_INDEXES[key]) {
    const row = db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ? AND tbl_name = ?`)
      .get(name, table);
    if (row !== undefined) plan.dropIndexes.push(name);
  }
  if (key === 'main' && tableExistsOn(db, META_TABLE)) {
    const columns = (db.prepare(`PRAGMA table_info("${META_TABLE}")`).all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    if (columns.length === META_COLUMNS.length && META_COLUMNS.every((c) => columns.includes(c))) {
      plan.dropMeta = true;
    } else {
      logger.warn('Left a quilltap_meta table whose columns are not the Mongo-era store\'s', {
        context: LOG_CONTEXT,
        columns,
      });
    }
  }
  return plan;
}

function hasWork(plan: Plan): boolean {
  return plan.rebuild.length > 0 || plan.respell.length > 0 || plan.dropIndexes.length > 0 || plan.dropMeta;
}

interface OpenDatabase {
  key: DatabaseKey;
  db: DatabaseType;
  /** The main connection is the migrations' shared one and stays open. */
  close: boolean;
}

function openDatabases(): OpenDatabase[] {
  const open: OpenDatabase[] = [{ key: 'main', db: getSQLiteDatabase(), close: false }];
  try {
    const mountIndex = openMountIndexDbIfPresent();
    if (mountIndex) open.push({ key: 'mountIndex', db: mountIndex, close: true });
    const llmLogs = openLlmLogsDbIfPresent();
    if (llmLogs) open.push({ key: 'llmLogs', db: llmLogs, close: true });
    return open;
  } catch (error) {
    // Close what did open before the failure goes on.
    closeDatabases(open);
    throw error;
  }
}

function closeDatabases(open: OpenDatabase[]): void {
  for (const { db, close } of open) {
    if (!close) continue;
    try {
      db.close();
    } catch {
      /* ignore close errors */
    }
  }
}

function result(
  startTime: number,
  fields: Pick<MigrationResult, 'success' | 'itemsAffected' | 'message'> & { error?: string },
): MigrationResult {
  return {
    id: MIGRATION_ID,
    ...fields,
    durationMs: Date.now() - startTime,
    timestamp: new Date().toISOString(),
  };
}

/** Let the loading screen draw between tables: each table's copy is one synchronous statement. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export const normalizeUpgradedSchemaMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Rebuild tables whose columns differ from a new instance\'s, respell indexes, and drop quilltap_meta and idx_doc_mount_folders_mp',
  introducedInVersion: '4.20.0',
  // Every migration that adds a column to one of these tables, so none is
  // rebuilt while a column is still to come, and this cycle's other schema
  // repairs (#767).
  dependsOn: [
    'add-memory-gate-fields-v1',
    'add-episodic-memory-fields-v1',
    'add-memory-tiers-v1',
    'add-memory-superseded-at-v1',
    'add-memory-keystone-v1',
    'add-history-and-scene-close-tables-v1',
    'add-terminal-session-geometry-v1',
    'add-doc-mount-file-policy-flags-v1',
    'add-doc-mount-link-groups-v1',
    'add-llm-logs-request-hashes-column-v1',
    'add-llm-logs-raw-provider-usage-column-v1',
    'add-llm-logs-autonomous-run-id-column-v1',
    'add-llm-logs-profile-columns-v1',
    'add-llm-logs-storyteller-round-id-column-v1',
    'drop-resurrected-wardrobe-items-table-v1',
    'drop-resurrected-columns-v1',
    'rebuild-group-join-tables-not-null-id-v1',
  ],
  // Safe as resumable: each table's rebuild, each index and each drop is one
  // transaction, so a failure leaves the old, working table, and `shouldRun`
  // still answers true for the next start.
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    const open = openDatabases();
    try {
      const pending: Record<string, unknown> = {};
      for (const { key, db } of open) {
        const plan = planFor(db, key);
        if (plan.otherColumns.length > 0) {
          logger.debug('Tables whose columns are not a new instance\'s are left to another change', {
            context: LOG_CONTEXT,
            database: key,
            otherColumns: plan.otherColumns,
          });
        }
        if (hasWork(plan)) {
          pending[key] = {
            rebuild: plan.rebuild.map((t) => t.table),
            respell: plan.respell.map((i) => i.name),
            dropIndexes: plan.dropIndexes,
            dropMeta: plan.dropMeta,
          };
        }
      }
      logger.debug('Checking for tables and indexes that differ from a new instance\'s', {
        context: LOG_CONTEXT,
        pending,
      });
      return Object.keys(pending).length > 0;
    } finally {
      closeDatabases(open);
    }
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let open: OpenDatabase[] = [];
    try {
      open = openDatabases();
      const plans = open.map(({ key, db }) => ({ key, db, plan: planFor(db, key) }));
      const totalTables = plans.reduce((n, p) => n + p.plan.rebuild.length, 0);
      logger.info('Bringing tables and indexes to a new instance\'s statements', {
        context: LOG_CONTEXT,
        plans: plans.map(({ key, plan }) => ({
          database: key,
          rebuild: plan.rebuild.map((t) => t.table),
          respell: plan.respell.map((i) => i.name),
          dropIndexes: plan.dropIndexes,
          dropMeta: plan.dropMeta,
        })),
      });

      const rebuilt: Array<{ database: DatabaseKey; table: string; rows: number; ms: number }> = [];
      const left: Array<{ database: DatabaseKey; table: string; reason: string }> = [];
      const noRoom: Array<{ database: DatabaseKey; table: string; reason: string }> = [];
      const failed: Array<{ database: DatabaseKey; table: string; error: string }> = [];
      let respelled = 0;
      let dropped = 0;
      let done = 0;

      for (const { key, db, plan } of plans) {
        for (const other of plan.otherColumns) {
          left.push({
            database: key,
            table: other.table,
            reason: `other columns than a new instance's (extra: ${other.extra.join(', ') || 'none'}; missing: ${other.missing.join(', ') || 'none'})`,
          });
        }

        for (const spec of plan.rebuild) {
          const tableStart = Date.now();
          logger.debug('Rebuilding a table to a new instance\'s statement', {
            context: LOG_CONTEXT,
            database: key,
            table: spec.table,
          });
          try {
            const outcome = rebuildTable(db, spec, MIGRATION_ID);
            if (outcome.outcome === 'rebuilt') {
              rebuilt.push({ database: key, table: spec.table, rows: outcome.rows, ms: Date.now() - tableStart });
              logger.debug('Rebuilt a table', {
                context: LOG_CONTEXT,
                database: key,
                table: spec.table,
                rows: outcome.rows,
                filledWithDefault: outcome.filled,
                rowsWithoutParent: outcome.orphanRows,
                durationMs: Date.now() - tableStart,
              });
              if (outcome.orphanRows > 0) {
                logger.info('A rebuilt table gained a foreign key that some kept rows do not meet', {
                  context: LOG_CONTEXT,
                  database: key,
                  table: spec.table,
                  rowsWithoutParent: outcome.orphanRows,
                });
              }
            } else if (outcome.outcome === 'left') {
              left.push({ database: key, table: spec.table, reason: outcome.reason });
            } else {
              noRoom.push({ database: key, table: spec.table, reason: outcome.reason });
            }
          } catch (error) {
            failed.push({
              database: key,
              table: spec.table,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          done++;
          reportProgress(done, totalTables, 'tables');
          await yieldToEventLoop();
        }

        for (const { name, statement } of plan.respell) {
          if (!needsRespelling(db, statement)) continue;
          db.transaction(() => {
            db.exec(`DROP INDEX "${name}"`);
            db.exec(statement);
          })();
          respelled++;
        }
        for (const name of plan.dropIndexes) {
          // A rebuilt table's leftover index went with the old table.
          if (indexStatement(db, name) === null) continue;
          db.exec(`DROP INDEX "${name}"`);
          dropped++;
        }
        if (plan.dropMeta) {
          const keys = (db.prepare(`SELECT key FROM "${META_TABLE}"`).all() as Array<{ key: string }>).map(
            (r) => r.key,
          );
          db.exec(`DROP TABLE "${META_TABLE}"`);
          dropped++;
          logger.debug('Dropped the Mongo-era quilltap_meta table', { context: LOG_CONTEXT, keys });
        }
      }

      if (left.length > 0) {
        logger.warn('Left a table that differs from a new instance\'s as it is', { context: LOG_CONTEXT, left });
      }
      if (noRoom.length > 0) {
        logger.warn('Not enough free disk to rebuild a table; it will be tried again at the next start', {
          context: LOG_CONTEXT,
          noRoom,
        });
      }
      const itemsAffected = rebuilt.length + respelled + dropped;
      const summary =
        `Rebuilt ${rebuilt.length} table(s)` +
        (rebuilt.length > 0 ? ` (${rebuilt.map((r) => `${r.table}: ${r.rows} rows`).join(', ')})` : '') +
        `, respelled ${respelled} index(es), dropped ${dropped} leftover(s)` +
        (left.length > 0 ? `; left ${left.map((l) => `${l.table} (${l.reason})`).join(', ')}` : '');

      if (failed.length > 0 || noRoom.length > 0) {
        const error = [
          ...failed.map((f) => `${f.database} ${f.table}: ${f.error}`),
          ...noRoom.map((n) => `${n.database} ${n.table}: ${n.reason}`),
        ].join('; ');
        logger.error('Could not bring every table to a new instance\'s statement', {
          context: LOG_CONTEXT,
          failed,
          noRoom,
          rebuilt,
        });
        return result(startTime, {
          success: false,
          itemsAffected,
          message: `${summary}; not finished, tried again at the next start`,
          error,
        });
      }

      logger.info('Brought tables and indexes to a new instance\'s statements', {
        context: LOG_CONTEXT,
        rebuilt,
        respelled,
        dropped,
        left,
      });
      return result(startTime, { success: true, itemsAffected, message: summary });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to bring the tables to a new instance\'s statements', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return result(startTime, {
        success: false,
        itemsAffected: 0,
        message: 'Failed to bring the tables to a new instance\'s statements',
        error: errorMessage,
      });
    } finally {
      closeDatabases(open);
    }
  },
};
