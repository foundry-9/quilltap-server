/**
 * @jest-environment node
 *
 * The two #414 migrations against a real in-memory SQLite database:
 *
 *   - `collapse-duplicate-provider-models-v1` clears blank base URLs and NULL
 *     model types, keeps the most recently refreshed row of each
 *     (provider, modelType, modelId, baseUrl) — filling a missing context
 *     window or output limit from a duplicate — and adds the unique index;
 *   - `collapse-duplicate-chat-documents-v1` keeps one row per document per
 *     chat (the open one, else the most recently touched), replaces the old
 *     index on the bare `mountPoint` with one through COALESCE;
 *   - a fresh instance's tables (`sqlite-initial-schema`) already carry both
 *     indexes, so neither migration has anything to do there.
 */

import path from 'path';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
  sqliteTableExists: jest.fn((name: string) => {
    const db = (global as Record<string, any>).__testDb;
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  }),
  getSQLiteDatabase: jest.fn(() => (global as Record<string, unknown>).__testDb),
}));

import { collapseDuplicateProviderModelsMigration } from '../../../migrations/scripts/collapse-duplicate-provider-models-v1';
import { collapseDuplicateChatDocumentsMigration } from '../../../migrations/scripts/collapse-duplicate-chat-documents-v1';
import { SQLITE_TABLES } from '../../../migrations/scripts/sqlite-initial-schema';
import { migrations } from '../../../migrations/scripts';
import { reportProgress } from '../../../migrations/lib/progress';
import { prettify, humanize } from '@/lib/startup/prettify';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const CHAT = '22222222-2222-4222-8222-222222222222';
const OTHER_CHAT = '33333333-3333-4333-8333-333333333333';
const URL = 'http://localhost:11434';

let db: any;

function open(): void {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testDb = db;
}

const indexNames = (table: string): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name").all(table) as Array<{ name: string }>)
    .map((row) => row.name);

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testDb;
  jest.clearAllMocks();
});

it('both are registered and carry a loading-screen label', () => {
  for (const migration of [collapseDuplicateProviderModelsMigration, collapseDuplicateChatDocumentsMigration]) {
    expect(migrations).toContain(migration);
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  }
});

// ============================================================================
// provider_models
// ============================================================================

interface SeedModel {
  id: string;
  modelId?: string;
  modelType?: string | null;
  baseUrl?: string | null;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  updatedAt: string;
}

/** The table as an instance from before the index has it. */
function seedModels(rows: SeedModel[]): void {
  open();
  db.exec(`
    CREATE TABLE "provider_models" (
      "id" TEXT PRIMARY KEY,
      "provider" TEXT NOT NULL,
      "modelId" TEXT NOT NULL,
      "modelType" TEXT DEFAULT 'chat',
      "displayName" TEXT NOT NULL,
      "baseUrl" TEXT,
      "contextWindow" INTEGER,
      "maxOutputTokens" INTEGER,
      "deprecated" INTEGER DEFAULT 0,
      "experimental" INTEGER DEFAULT 0,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
  `);
  const insert = db.prepare(
    `INSERT INTO provider_models (id, provider, modelId, modelType, displayName, baseUrl, contextWindow, maxOutputTokens, createdAt, updatedAt)
     VALUES (?, 'OLLAMA', ?, ?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z', ?)`,
  );
  for (const row of rows) {
    insert.run(
      row.id,
      row.modelId ?? 'llama3',
      row.modelType === undefined ? 'chat' : row.modelType,
      row.modelId ?? 'llama3',
      row.baseUrl ?? null,
      row.contextWindow ?? null,
      row.maxOutputTokens ?? null,
      row.updatedAt,
    );
  }
}

const models = () =>
  db.prepare('SELECT id, modelType, baseUrl, contextWindow, maxOutputTokens FROM provider_models ORDER BY id').all();

describe('collapse-duplicate-provider-models-v1', () => {
  it('keeps the most recently refreshed row of each key and fills its gaps from a duplicate', async () => {
    seedModels([
      { id: 'url-old', baseUrl: URL, contextWindow: 8192, maxOutputTokens: 2048, updatedAt: '2026-02-01T00:00:00.000Z' },
      { id: 'url-new', baseUrl: URL, contextWindow: null, maxOutputTokens: 4096, updatedAt: '2026-03-01T00:00:00.000Z' },
      // No base URL is its own key, and a blank one is the same as none.
      { id: 'bare-blank', baseUrl: '', updatedAt: '2026-02-15T00:00:00.000Z' },
      { id: 'bare-null', baseUrl: null, contextWindow: 4096, updatedAt: '2026-01-15T00:00:00.000Z' },
      // A NULL model type is a chat model.
      { id: 'qwen-untyped', modelId: 'qwen3', modelType: null, updatedAt: '2026-02-01T00:00:00.000Z' },
      { id: 'qwen-chat', modelId: 'qwen3', modelType: 'chat', updatedAt: '2026-01-01T00:00:00.000Z' },
      // Another model type is another key.
      { id: 'qwen-embed', modelId: 'qwen3', modelType: 'embedding', updatedAt: '2026-01-01T00:00:00.000Z' },
    ]);
    expect(await collapseDuplicateProviderModelsMigration.shouldRun()).toBe(true);

    const result = await collapseDuplicateProviderModelsMigration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(3);
    expect(models()).toEqual([
      { id: 'bare-blank', modelType: 'chat', baseUrl: null, contextWindow: 4096, maxOutputTokens: null },
      { id: 'qwen-embed', modelType: 'embedding', baseUrl: null, contextWindow: null, maxOutputTokens: null },
      { id: 'qwen-untyped', modelType: 'chat', baseUrl: null, contextWindow: null, maxOutputTokens: null },
      { id: 'url-new', modelType: 'chat', baseUrl: URL, contextWindow: 8192, maxOutputTokens: 4096 },
    ]);
    expect(reportProgress).toHaveBeenCalled();
  });

  it('adds the unique index, which then rejects a second row for a key', async () => {
    seedModels([
      { id: 'url', baseUrl: URL, updatedAt: '2026-02-01T00:00:00.000Z' },
      { id: 'bare', baseUrl: null, updatedAt: '2026-02-01T00:00:00.000Z' },
    ]);

    await collapseDuplicateProviderModelsMigration.run();

    expect(await collapseDuplicateProviderModelsMigration.shouldRun()).toBe(false);
    const insert = db.prepare(
      `INSERT INTO provider_models (id, provider, modelId, modelType, displayName, baseUrl, createdAt, updatedAt)
       VALUES (?, 'OLLAMA', 'llama3', 'chat', 'Llama 3', ?, 'x', 'x')`,
    );
    expect(() => insert.run('url-2', URL)).toThrow(/UNIQUE constraint failed/);
    expect(() => insert.run('bare-2', null)).toThrow(/UNIQUE constraint failed/);
    expect(() => insert.run('other-url', 'http://localhost:1234')).not.toThrow();
  });

  it('a fresh instance already has the index', async () => {
    open();
    const table = SQLITE_TABLES.find((t) => t.name === 'provider_models')!;
    db.exec(table.sql);
    for (const sql of table.indexes) db.exec(sql);

    expect(indexNames('provider_models')).toContain('idx_provider_models_identity');
    expect(await collapseDuplicateProviderModelsMigration.shouldRun()).toBe(false);
  });
});

// ============================================================================
// chat_documents
// ============================================================================

interface SeedDocument {
  id: string;
  chatId?: string;
  filePath?: string;
  scope?: string;
  mountPoint?: string | null;
  displayTitle?: string | null;
  isActive?: number;
  updatedAt: string;
}

/** The table and the old index, as an instance from before 4.16 has them. */
function seedDocuments(rows: SeedDocument[]): void {
  open();
  db.exec(`
    CREATE TABLE "chat_documents" (
      "id" TEXT PRIMARY KEY,
      "chatId" TEXT NOT NULL,
      "filePath" TEXT NOT NULL,
      "scope" TEXT NOT NULL DEFAULT 'project',
      "mountPoint" TEXT,
      "displayTitle" TEXT,
      "isActive" INTEGER DEFAULT 1,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
    CREATE INDEX "idx_chat_documents_chatId" ON "chat_documents" ("chatId");
    CREATE UNIQUE INDEX "idx_chat_documents_unique" ON "chat_documents" ("chatId", "filePath", "scope", "mountPoint");
  `);
  const insert = db.prepare(
    `INSERT INTO chat_documents (id, chatId, filePath, scope, mountPoint, displayTitle, isActive, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z', ?)`,
  );
  for (const row of rows) {
    insert.run(
      row.id,
      row.chatId ?? CHAT,
      row.filePath ?? 'notes/plan.md',
      row.scope ?? 'general',
      row.mountPoint ?? null,
      row.displayTitle ?? null,
      row.isActive ?? 0,
      row.updatedAt,
    );
  }
}

const documents = () =>
  db.prepare('SELECT id, displayTitle, isActive FROM chat_documents ORDER BY id').all();

describe('collapse-duplicate-chat-documents-v1', () => {
  it('keeps the open row of each document, else the most recently touched', async () => {
    seedDocuments([
      // Open beats more recent.
      { id: 'gen-open', isActive: 1, updatedAt: '2026-02-01T00:00:00.000Z' },
      { id: 'gen-closed', isActive: 0, displayTitle: 'The Plan', updatedAt: '2026-03-01T00:00:00.000Z' },
      // Neither open: the most recently touched; a blank store is no store.
      { id: 'proj-old', scope: 'project', filePath: 'a.md', updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'proj-new', scope: 'project', filePath: 'a.md', mountPoint: '', updatedAt: '2026-02-01T00:00:00.000Z' },
      // A different chat, a different scope and a store document are their own rows.
      { id: 'other-chat', chatId: OTHER_CHAT, updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'proj-same-path', scope: 'project', updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'store', scope: 'document_store', mountPoint: 'store-1', updatedAt: '2026-01-01T00:00:00.000Z' },
    ]);
    expect(await collapseDuplicateChatDocumentsMigration.shouldRun()).toBe(true);

    const result = await collapseDuplicateChatDocumentsMigration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(2);
    expect(documents()).toEqual([
      { id: 'gen-open', displayTitle: 'The Plan', isActive: 1 },
      { id: 'other-chat', displayTitle: null, isActive: 0 },
      { id: 'proj-new', displayTitle: null, isActive: 0 },
      { id: 'proj-same-path', displayTitle: null, isActive: 0 },
      { id: 'store', displayTitle: null, isActive: 0 },
    ]);
    expect(reportProgress).toHaveBeenCalled();
  });

  it('replaces the old index with one that compares the store through COALESCE', async () => {
    seedDocuments([{ id: 'gen', updatedAt: '2026-02-01T00:00:00.000Z' }]);

    await collapseDuplicateChatDocumentsMigration.run();

    expect(await collapseDuplicateChatDocumentsMigration.shouldRun()).toBe(false);
    expect(indexNames('chat_documents')).toEqual(['idx_chat_documents_chatId', 'idx_chat_documents_identity']);
    const insert = db.prepare(
      `INSERT INTO chat_documents (id, chatId, filePath, scope, mountPoint, isActive, createdAt, updatedAt)
       VALUES (?, ?, 'notes/plan.md', 'general', ?, 1, 'x', 'x')`,
    );
    expect(() => insert.run('gen-2', CHAT, null)).toThrow(/UNIQUE constraint failed/);
    expect(() => insert.run('gen-3', CHAT, '')).toThrow(/UNIQUE constraint failed/);
    expect(() => insert.run('gen-other', OTHER_CHAT, null)).not.toThrow();
  });

  it('a fresh instance already has the new index and not the old one', async () => {
    open();
    const table = SQLITE_TABLES.find((t) => t.name === 'chat_documents')!;
    db.exec(table.sql);
    for (const sql of table.indexes) db.exec(sql);

    expect(indexNames('chat_documents')).toEqual(['idx_chat_documents_chatId', 'idx_chat_documents_identity']);
    expect(await collapseDuplicateChatDocumentsMigration.shouldRun()).toBe(false);
  });
});
