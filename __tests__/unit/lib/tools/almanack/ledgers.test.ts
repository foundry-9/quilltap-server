/**
 * The Almanack's phase-3 ledger collectors, run against a real in-memory SQLite
 * database so the SQL itself is exercised — the three defects here (bugs 19, 20,
 * 21) all live in the query text, not the TypeScript around it.
 *
 * - Bug 19: the embedding census filtered `status = 'PERMANENTLY_FAILED'`, a
 *   value `EmbeddingStatusEnum` (PENDING/EMBEDDED/FAILED) can never hold, so the
 *   cell was structurally always 0.
 * - Bug 20: the cast-size histogram grouped by the bare `participants` alias,
 *   which SQLite binds to the raw JSON column, so every distinct cast string was
 *   its own row instead of rolling up by cast size.
 * - Bug 21: the wardrobe-permission counts tested `= 1` where the runtime
 *   permission is null-safe (`!== false`) — NULL means allowed — so every
 *   default-state character went uncounted.
 */

// NOTE: no `@jest/globals` import — it breaks jest.mock hoisting in this repo;
// use the global jest/describe/it/expect (see project jest-mock conventions).

let db: import('better-sqlite3').Database;

jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

// Route the Almanack's `mainRows`/`mainRow` helpers (via `db.ts`) at the real
// in-memory database so the actual SQL runs.
jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(async (sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...(params as never[])),
  ),
}));

const mockFindDefault = jest.fn().mockResolvedValue(null);
const mockLastPlayed = jest.fn();
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    embeddingProfiles: { findDefault: mockFindDefault },
    chats: { getLastPlayedMessageAt: mockLastPlayed },
  }),
}));

// Root package.json aliases better-sqlite3-multiple-ciphers as better-sqlite3,
// and the jest moduleNameMapper replaces both names with a no-op mock. Require
// the real binding by absolute path so this suite exercises actual SQL.
const path = require('path');
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

import {
  collectChatBreakdown,
  collectCharacterBreakdown,
  collectEmbeddingPipeline,
  collectHistoryRecords,
  collectInstanceSettings,
  defaultInstanceSettings,
  emptyHistoryRecords,
} from '@/lib/tools/almanack/phase3-ledgers';
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures';

const USER = 'user-1';

beforeEach(() => {
  jest.clearAllMocks();
  mockFindDefault.mockResolvedValue(null);
  db = new Database(':memory:');
});

afterEach(() => {
  db.close();
});

// --- Bug 20 -----------------------------------------------------------------

describe('collectChatBreakdown — participant histogram (Bug 20)', () => {
  beforeEach(() => {
    db.exec(`CREATE TABLE "chats" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT,
      "chatType" TEXT,
      "participants" TEXT,
      "isPaused" INTEGER,
      "documentEditingMode" INTEGER,
      "equippedOutfit" TEXT,
      "pendingOutfitNotifications" TEXT,
      "timelineMode" TEXT,
      "state" TEXT
    )`);
    const insert = db.prepare(
      `INSERT INTO "chats" ("id", "userId", "participants") VALUES (?, ?, ?)`,
    );
    // Three chats share a cast size of 2 but list different casts.
    insert.run('c1', USER, JSON.stringify(['alice', 'bob']));
    insert.run('c2', USER, JSON.stringify(['carol', 'dave']));
    insert.run('c3', USER, JSON.stringify(['erin', 'frank']));
    // Two solo chats.
    insert.run('c4', USER, JSON.stringify(['gina']));
    insert.run('c5', USER, JSON.stringify(['hank']));
  });

  it('participant_histogram_rolls_up_by_cast_size', async () => {
    const result = await collectChatBreakdown(USER);

    // Rolled up by cast size, not per distinct cast: one row per size.
    expect(result.participantHistogram).toEqual([
      { participants: 1, chats: 2 },
      { participants: 2, chats: 3 },
    ]);
  });
});

// --- Bug 21 -----------------------------------------------------------------

describe('collectCharacterBreakdown — wardrobe permissions (Bug 21)', () => {
  beforeEach(() => {
    db.exec(`CREATE TABLE "characters" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT,
      "characterDocumentMountPointId" TEXT,
      "npc" INTEGER,
      "controlledBy" TEXT,
      "canBeCarina" INTEGER,
      "systemTransparency" INTEGER,
      "canDressThemselves" INTEGER DEFAULT NULL,
      "canCreateOutfits" INTEGER DEFAULT NULL,
      "canManageInventory" INTEGER DEFAULT NULL,
      "canEditMemories" INTEGER DEFAULT NULL,
      "coreWhisperEnabled" INTEGER DEFAULT NULL
    )`);
    const insert = db.prepare(
      `INSERT INTO "characters" ("id", "userId", "canDressThemselves", "canCreateOutfits")
       VALUES (?, ?, ?, ?)`,
    );
    // Default state (NULL) — allowed at runtime, previously uncounted.
    insert.run('ch1', USER, null, null);
    insert.run('ch2', USER, null, null);
    // Explicit opt-in.
    insert.run('ch3', USER, 1, 1);
    // Explicit opt-out — the only genuinely denied state.
    insert.run('ch4', USER, 0, 0);
  });

  it('dress_outfit_counts_are_effective_permission', async () => {
    const result = await collectCharacterBreakdown(USER);

    // Effective permission: NULL (default) + 1 (explicit) count; only 0 denies.
    expect(result.canDressThemselves).toBe(3);
    expect(result.canCreateOutfits).toBe(3);
    // canManageInventory: all NULL here, so every row counts.
    expect(result.canManageInventory).toBe(result.total);
    // canEditMemories: granted only by an explicit 1, and none are here.
    expect(result.canEditMemories).toBe(0);
  });
});

// --- Bug 19 -----------------------------------------------------------------

describe('collectEmbeddingPipeline — failed census (Bug 19)', () => {
  beforeEach(() => {
    db.exec(`CREATE TABLE "embedding_status" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT,
      "entityType" TEXT,
      "status" TEXT
    )`);
    db.exec(`CREATE TABLE "conversation_chunks" ("id" TEXT PRIMARY KEY, "embedding" BLOB)`);
    db.exec(`CREATE TABLE "help_docs" ("id" TEXT PRIMARY KEY, "embedding" BLOB)`);
    db.exec(`CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "embedding" BLOB)`);
    const insert = db.prepare(
      `INSERT INTO "embedding_status" ("id", "userId", "entityType", "status") VALUES (?, ?, ?, ?)`,
    );
    insert.run('e1', USER, 'memory', 'EMBEDDED');
    insert.run('e2', USER, 'memory', 'FAILED');
    insert.run('e3', USER, 'memory', 'FAILED');
    insert.run('e4', USER, 'memory', 'PENDING');
  });

  it('counts rows in the FAILED terminal state, not the never-stored PERMANENTLY_FAILED', async () => {
    const result = await collectEmbeddingPipeline(USER);

    // FAILED is a real enum value; the old filter matched nothing → always 0.
    expect(result.failed).toBe(2);
  });
});

// --- Stored vector widths ----------------------------------------------------

describe('collectEmbeddingPipeline — stored vector widths', () => {
  beforeEach(() => {
    db.exec(`CREATE TABLE "embedding_status" (
      "id" TEXT PRIMARY KEY, "userId" TEXT, "entityType" TEXT, "status" TEXT
    )`);
    db.exec(`CREATE TABLE "conversation_chunks" ("id" TEXT PRIMARY KEY, "embedding" BLOB)`);
    db.exec(`CREATE TABLE "help_docs" ("id" TEXT PRIMARY KEY, "embedding" BLOB)`);
    db.exec(`CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "embedding" BLOB)`);
  });

  it('reads a raw float32 vector that happens to begin with the magic byte as float32', async () => {
    const { float32ToBlob } = jest.requireActual('@/lib/embedding/float32-conversion');
    const insert = db.prepare(`INSERT INTO "memories" ("id", "embedding") VALUES (?, ?)`);

    // A quantized 16-wide vector, as every write since 4.8 stores it.
    insert.run('quantized', float32ToBlob(new Float32Array(16).fill(0.25)));
    // A legacy raw float32 buffer of the same width.
    insert.run('legacy', Buffer.from(new Float32Array(16).fill(0.25).buffer));
    // The same, but its first byte is 0xEB by chance — about one legacy vector
    // in 256. Testing the magic byte alone read this as a 53-wide int8 blob.
    const unlucky = Buffer.from(new Float32Array(16).fill(0.25).buffer);
    unlucky[0] = 0xeb;
    insert.run('unlucky', unlucky);

    const result = await collectEmbeddingPipeline(USER);

    expect(result.storedDimensions).toEqual([{ table: 'memories', dimensions: 16, vectors: 3 }]);
  });
});

// --- Running histories and scene closes (4.19) -------------------------------

describe('collectHistoryRecords', () => {
  function createHistoryTables(): void {
    db.exec(`
      CREATE TABLE "histories" (
        "id" TEXT PRIMARY KEY, "ownerKind" TEXT NOT NULL, "ownerId" TEXT,
        "sweepEnabled" INTEGER NOT NULL DEFAULT 0, "lastSweptAt" TEXT
      );
      CREATE TABLE "history_filings" (
        "id" TEXT PRIMARY KEY, "historyId" TEXT NOT NULL, "kind" TEXT NOT NULL,
        "origin" TEXT NOT NULL, "status" TEXT NOT NULL
      );
      CREATE TABLE "history_sweep_cursors" ("id" TEXT PRIMARY KEY);
      CREATE TABLE "chat_scene_closes" (
        "id" TEXT PRIMARY KEY, "chatId" TEXT NOT NULL, "kind" TEXT NOT NULL
      );
      CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "sceneCloseId" TEXT);
    `);
  }

  it('counts histories, their filings by kind and status, and scene closes', async () => {
    createHistoryTables();
    db.exec(`
      INSERT INTO "histories" VALUES
        ('h1', 'project', 'p1', 1, '2026-08-01T04:00:00.000Z'),
        ('h2', 'project', 'p2', 0, NULL),
        ('h3', 'group', 'g1', 1, '2026-08-03T04:00:00.000Z'),
        ('h4', 'general', NULL, 0, NULL);
      INSERT INTO "history_filings" VALUES
        ('f1', 'h1', 'entry', 'sweep', 'unreviewed'),
        ('f2', 'h1', 'entry', 'sweep', 'reviewed'),
        ('f3', 'h1', 'entry', 'sweep', 'discarded'),
        ('f4', 'h3', 'entry', 'close', 'reviewed'),
        ('f5', 'h1', 'standing-proposal', 'sweep', 'pending'),
        ('f6', 'h3', 'standing-proposal', 'close', 'accepted');
      INSERT INTO "history_sweep_cursors" VALUES ('h1:c1'), ('h1:c2'), ('h3:c1');
      INSERT INTO "chat_scene_closes" VALUES
        ('s1', 'c1', 'filed'), ('s2', 'c1', 'filed'), ('s3', 'c2', 'dismissed');
      INSERT INTO "memories" VALUES ('m1', 's1'), ('m2', 's1'), ('m3', NULL);
    `);

    const records = await collectHistoryRecords();

    expect(records.histories).toEqual({
      total: 4,
      byOwnerKind: [
        { ownerKind: 'project', count: 2 },
        { ownerKind: 'general', count: 1 },
        { ownerKind: 'group', count: 1 },
      ],
      sweepEnabled: 2,
      lastSweptAt: '2026-08-03T04:00:00.000Z',
    });
    // A standing-facts proposal is not an entry, whatever its status.
    expect(records.entries).toEqual({
      total: 4,
      fromSweeps: 3,
      fromCloses: 1,
      unreviewed: 1,
      discarded: 1,
    });
    expect(records.standingProposals).toEqual({ total: 2, pending: 1 });
    expect(records.sweepCursors).toBe(3);
    expect(records.sceneCloses).toEqual({ filed: 2, dismissed: 1, chats: 2 });
    expect(records.memoriesFromSceneCloses).toBe(2);
  });

  it('reads as empty, not as a failure, on a database from before the tables existed', async () => {
    await expect(collectHistoryRecords()).resolves.toEqual(emptyHistoryRecords());
  });

  it('reads as empty when the tables exist and nothing has been filed', async () => {
    createHistoryTables();
    await expect(collectHistoryRecords()).resolves.toEqual(emptyHistoryRecords());
  });
});

// --- The stale-chat window (refactor 5.1, S1.P5) -----------------------------

describe('collectInstanceSettings', () => {
  beforeEach(() => {
    db.exec(`CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT);
             CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "userId" TEXT, "updatedAt" TEXT)`);
    db.prepare('INSERT INTO "instance_settings" VALUES (?, ?)').run('maxConcurrentJobs', '7');
  });

  it('gives the default window when nothing was saved', async () => {
    expect(await collectInstanceSettings(USER)).toMatchObject({
      staleChatDays: 30, chatsEligibleForNextSweep: 0, maxConcurrentJobs: 7,
    });
  });

  it('says that a damaged window could not be read, and still gives the settings beside it', async () => {
    db.prepare('INSERT INTO "instance_settings" VALUES (?, ?)').run('dataRetention', '{"staleChatDays":0}');
    expect(await collectInstanceSettings(USER)).toMatchObject({
      staleChatDays: null, chatsEligibleForNextSweep: null, maxConcurrentJobs: 7,
    });
  });

  it('names each setting that could not be read, and still gives the others (S1.P14)', async () => {
    const store = db.prepare('INSERT INTO "instance_settings" VALUES (?, ?)');
    store.run('history', '{"recentEntries":"all"}');
    store.run('taboo', '{"phrases":');
    store.run('brahmaConsole', '{"maxAgentTurns":44}');
    const info = await collectInstanceSettings(USER);
    expect(info.unreadSettings.sort()).toEqual(['history', 'taboo']);
    expect(info).toMatchObject({ staleChatDays: 30, maxConcurrentJobs: 7, brahmaConsole: { maxAgentTurns: 44 } });
  });

  it('L347: says that the chats could not be counted when their query fails, and does not say 0', async () => {
    db.exec('DROP TABLE "chats"');
    expect(await collectInstanceSettings(USER)).toMatchObject({
      staleChatDays: 30, chatsEligibleForNextSweep: null, maxConcurrentJobs: 7,
    });
  });

  it('L347: says the same when the last line of one of them cannot be read', async () => {
    db.prepare('INSERT INTO "chats" VALUES (?, ?, ?)').run('chat-1', USER, '2020-01-01T00:00:00.000Z');
    // As the real method: a failed read throws in the strict scope, and answers null outside it.
    mockLastPlayed.mockImplementation(async () => {
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
      return null;
    });
    expect(await collectInstanceSettings(USER)).toMatchObject({ chatsEligibleForNextSweep: null });
  });

  it('counts the chats no one has spoken in since the window', async () => {
    const add = db.prepare('INSERT INTO "chats" VALUES (?, ?, ?)');
    for (const id of ['chat-1', 'chat-2']) add.run(id, USER, '2020-01-01T00:00:00.000Z');
    mockLastPlayed.mockResolvedValue(null);
    expect(await collectInstanceSettings(USER)).toMatchObject({ chatsEligibleForNextSweep: 2 });
  });

  it('L347: claims no count in the section that stands in when all of this fails', () => {
    expect(defaultInstanceSettings().chatsEligibleForNextSweep).toBeNull();
  });
});
