/**
 * #414 — the find-then-create upserts behind provider models, chat documents,
 * plugin configs, character plugin data, conversation annotations, TF-IDF
 * vocabularies and group memberships, all now on the base `upsertByKey`,
 * against a real in-memory SQLite database:
 *
 *   - provider models keep the base URL in the key: an upsert without one
 *     never matches (or wipes the URL from) a row stored with one;
 *   - a fetched model list removes the saved rows it no longer names, for the
 *     same provider, model type and base URL only (#1086);
 *   - concurrent upserts of one key leave one row, whether or not the table
 *     carries its unique index (tables minted from the Zod schema do not);
 *   - a lost race on the unique index resolves to the winning row;
 *   - a failed read throws instead of reading as "no row" and inserting;
 *   - two concurrent opens of a general-scope document leave one
 *     `chat_documents` row, and a rename onto a path the chat once had open
 *     takes that older row's place instead of tripping the index.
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
const mockSchemas = new Map<string, z.ZodType>();
/** When set, every collection's `find` / `findOne` throws. */
let mockFailFinds = false;

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    registerBlobColumns: jest.fn(),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        const collection = new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
        const find = collection.find.bind(collection);
        const findOne = collection.findOne.bind(collection);
        collection.find = async (...args: unknown[]) => {
          if (mockFailFinds) throw new Error('database is locked');
          return find(...args);
        };
        collection.findOne = async (...args: unknown[]) => {
          if (mockFailFinds) throw new Error('database is locked');
          return findOne(...args);
        };
        return collection;
      },
    })),
  };
});

import { ProviderModelsRepository } from '@/lib/database/repositories/provider-models.repository';
import { ChatDocumentsRepository } from '@/lib/database/repositories/chat-documents.repository';
import { PluginConfigRepository } from '@/lib/database/repositories/plugin-config.repository';
import { CharacterPluginDataRepository } from '@/lib/database/repositories/character-plugin-data.repository';
import { ConversationAnnotationsRepository } from '@/lib/database/repositories/conversation-annotations.repository';
import { TfidfVocabularyRepository } from '@/lib/database/repositories/tfidf-vocabulary.repository';
import { GroupCharacterMembersRepository } from '@/lib/database/repositories/group-character-members.repository';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const CHAT = '22222222-2222-4222-8222-222222222222';
const CHARACTER = '33333333-3333-4333-8333-333333333333';
const PROFILE = '44444444-4444-4444-8444-444444444444';
const GROUP = '55555555-5555-4555-8555-555555555555';
const OLLAMA_URL = 'http://localhost:11434';

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  mockFailFinds = false;
});

afterEach(() => {
  jest.restoreAllMocks();
  mockDb.close();
});

const rowCount = (table: string, db: DatabaseType = mockDb) =>
  (db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c: number }).c;

/** The read the upsert makes misses the row another writer committed a moment ago. */
function missOneRead(repo: object, reader: string) {
  return jest.spyOn(repo as Record<string, () => Promise<unknown>>, reader as never).mockResolvedValueOnce(null as never);
}

// ============================================================================
// Provider models
// ============================================================================

describe('provider models (#414)', () => {
  const model = (baseUrl: string | null | undefined, extra: Record<string, unknown> = {}) => ({
    provider: 'OLLAMA',
    modelId: 'llama3',
    modelType: 'chat' as const,
    displayName: 'Llama 3',
    baseUrl,
    contextWindow: 8192,
    maxOutputTokens: null,
    deprecated: false,
    experimental: false,
    ...extra,
  });
  const rows = () =>
    mockDb.prepare('SELECT id, baseUrl, displayName FROM provider_models ORDER BY baseUrl').all() as Array<{
      id: string;
      baseUrl: string | null;
      displayName: string;
    }>;
  const indexKey = () =>
    mockDb.exec(
      `CREATE UNIQUE INDEX "idx_provider_models_identity" ON "provider_models" ` +
        `("provider", "modelType", "modelId", COALESCE("baseUrl", ''))`,
    );

  it('an upsert without a base URL leaves the row with one alone', async () => {
    const repo = new ProviderModelsRepository();
    await repo.upsertModel(model(OLLAMA_URL));
    indexKey();

    await repo.upsertModel(model(undefined, { displayName: 'Llama 3 (no URL)' }));
    await repo.upsertModel(model(OLLAMA_URL, { displayName: 'Llama 3 (refreshed)' }));
    await repo.upsertModel(model(null, { displayName: 'Llama 3 (no URL, refreshed)' }));

    expect(rows()).toEqual([
      expect.objectContaining({ baseUrl: null, displayName: 'Llama 3 (no URL, refreshed)' }),
      expect.objectContaining({ baseUrl: OLLAMA_URL, displayName: 'Llama 3 (refreshed)' }),
    ]);
    expect((await repo.findByProviderAndModelId('OLLAMA', 'llama3', 'chat'))?.baseUrl ?? null).toBeNull();
    expect((await repo.findByProviderAndModelId('OLLAMA', 'llama3', 'chat', OLLAMA_URL))?.baseUrl).toBe(OLLAMA_URL);
  });

  it('a model fetch counts what it created and what it refreshed, per base URL', async () => {
    const repo = new ProviderModelsRepository();
    const fetched = [{ modelId: 'llama3' }, { modelId: 'qwen3', contextWindow: 32768 }];

    expect(await repo.upsertModelsForProvider('OLLAMA', fetched, 'chat', OLLAMA_URL)).toEqual({ created: 2, updated: 0, removed: 0 });
    expect(await repo.upsertModelsForProvider('OLLAMA', fetched, 'chat', OLLAMA_URL)).toEqual({ created: 0, updated: 2, removed: 0 });
    expect(await repo.upsertModelsForProvider('OLLAMA', fetched, 'chat')).toEqual({ created: 2, updated: 0, removed: 0 });

    expect(rowCount('provider_models')).toBe(4);
    const withUrl = mockDb.prepare('SELECT COUNT(*) AS c FROM provider_models WHERE baseUrl = ?').get(OLLAMA_URL) as { c: number };
    expect(withUrl.c).toBe(2);
  });

  describe('a fetched list replaces the saved one (#1086)', () => {
    const A = { modelId: 'llama3' };
    const B = { modelId: 'nomic-embed-text' };
    const saved = () =>
      (
        mockDb
          .prepare('SELECT provider, modelType, baseUrl, modelId FROM provider_models')
          .all() as Array<Record<string, string | null>>
      )
        .map((r) => [r.provider, r.modelType, r.baseUrl ?? 'none', r.modelId].join(' '))
        .sort();

    /** A and B saved under every combination the prune must tell apart. */
    async function seed() {
      const repo = new ProviderModelsRepository();
      await repo.upsertModelsForProvider('OLLAMA', [A, B], 'chat', OLLAMA_URL);
      await repo.upsertModelsForProvider('OLLAMA', [A, B], 'chat', 'http://attic.example:11434');
      await repo.upsertModelsForProvider('OLLAMA', [A, B], 'chat');
      await repo.upsertModelsForProvider('OLLAMA', [A, B], 'embedding', OLLAMA_URL);
      await repo.upsertModelsForProvider('OLLAMA', [A, B], 'embedding');
      await repo.upsertModelsForProvider('LLAMACPP', [A, B], 'chat', OLLAMA_URL);
      await repo.upsertModelsForProvider('LLAMACPP', [A, B], 'chat');
      return repo;
    }

    it.each([
      ['with a base URL', OLLAMA_URL, `OLLAMA chat ${OLLAMA_URL} nomic-embed-text`],
      ['without one', undefined, 'OLLAMA chat none nomic-embed-text'],
      ['with an empty one', '', 'OLLAMA chat none nomic-embed-text'],
    ])('%s: only the unlisted row of that provider, type and address goes', async (_name, baseUrl, gone) => {
      const repo = await seed();
      const before = saved();
      expect(before).toHaveLength(14);

      expect(await repo.upsertModelsForProvider('OLLAMA', [A], 'chat', baseUrl)).toEqual({
        created: 0,
        updated: 1,
        removed: 1,
      });

      expect(saved()).toEqual(before.filter((row) => row !== gone));
    });

    it('an empty list changes nothing', async () => {
      const repo = await seed();
      const before = saved();

      expect(await repo.upsertModelsForProvider('OLLAMA', [], 'chat', OLLAMA_URL)).toEqual({
        created: 0,
        updated: 0,
        removed: 0,
      });

      expect(saved()).toEqual(before);
    });

    it('a listed model whose upsert failed keeps its row', async () => {
      const repo = await seed();
      const before = saved();
      mockFailFinds = true;

      const result = await repo.upsertModelsForProvider('OLLAMA', [A, B], 'chat', OLLAMA_URL);

      expect(result).toEqual({ created: 0, updated: 0, removed: 0 });
      expect(saved()).toEqual(before);
    });

    it('a failed delete still counts the refreshed rows', async () => {
      const repo = await seed();
      const before = saved();
      mockDb.exec(
        `CREATE TRIGGER refuse_delete BEFORE DELETE ON provider_models BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );

      expect(await repo.upsertModelsForProvider('OLLAMA', [A], 'chat', OLLAMA_URL)).toEqual({
        created: 0,
        updated: 1,
        removed: 0,
      });

      expect(saved()).toEqual(before);
    });
  });

  it('an empty base URL is stored as none and is the same key as none', async () => {
    const repo = new ProviderModelsRepository();
    await repo.upsertModel(model(''));
    await repo.upsertModel(model(null, { displayName: 'Again' }));

    expect(rows()).toEqual([expect.objectContaining({ baseUrl: null, displayName: 'Again' })]);
  });

  it('concurrent upserts of one model leave one row (no index)', async () => {
    const repo = new ProviderModelsRepository();
    await Promise.all([repo.upsertModel(model(OLLAMA_URL)), repo.upsertModel(model(OLLAMA_URL)), repo.upsertModel(model(OLLAMA_URL))]);

    expect(rowCount('provider_models')).toBe(1);
  });

  it('a lost race on the unique index resolves to the winning row', async () => {
    const repo = new ProviderModelsRepository();
    const winner = await repo.upsertModel(model(OLLAMA_URL));
    indexKey();
    missOneRead(repo, 'findOneByFilterOrThrow');

    const result = await repo.upsertModel(model(OLLAMA_URL, { displayName: 'Llama 3 (late)' }));

    expect(result.id).toBe(winner.id);
    expect(result.displayName).toBe('Llama 3 (late)');
    expect(rowCount('provider_models')).toBe(1);
  });

  it('a failed read rejects instead of inserting', async () => {
    const repo = new ProviderModelsRepository();
    await repo.upsertModel(model(OLLAMA_URL));
    mockFailFinds = true;

    await expect(repo.upsertModel(model(OLLAMA_URL))).rejects.toThrow(/database is locked/);

    mockFailFinds = false;
    expect(rowCount('provider_models')).toBe(1);
  });
});

// ============================================================================
// Chat documents
// ============================================================================

describe('chat documents (#414)', () => {
  const indexIdentity = () =>
    mockDb.exec(
      `CREATE UNIQUE INDEX "idx_chat_documents_identity" ON "chat_documents" ` +
        `("chatId", "filePath", "scope", COALESCE("mountPoint", ''))`,
    );
  const general = { filePath: 'notes/plan.md', scope: 'general' };

  it('two concurrent opens of a general-scope document leave one row (no index)', async () => {
    const repo = new ChatDocumentsRepository();
    const [a, b] = await Promise.all([repo.openDocument(CHAT, general), repo.openDocument(CHAT, general)]);

    expect(a.id).toBe(b.id);
    expect(rowCount('chat_documents')).toBe(1);
  });

  it('a lost race on the COALESCE index resolves to the winning row', async () => {
    const repo = new ChatDocumentsRepository();
    const first = await repo.openDocument(CHAT, general);
    await repo.closeDocumentById(CHAT, first.id);
    indexIdentity();
    missOneRead(repo, 'findByIdentityStrict');

    const reopened = await repo.openDocument(CHAT, { ...general, displayTitle: 'The Plan' });

    expect(reopened.id).toBe(first.id);
    expect(reopened.isActive).toBe(true);
    expect(reopened.displayTitle).toBe('The Plan');
    expect(rowCount('chat_documents')).toBe(1);
  });

  it('the index rejects a second row for a document with no store', async () => {
    const repo = new ChatDocumentsRepository();
    const first = await repo.openDocument(CHAT, general);
    indexIdentity();

    expect(() =>
      mockDb
        .prepare(
          `INSERT INTO chat_documents (id, chatId, filePath, scope, mountPoint, isActive, createdAt, updatedAt)
           VALUES ('66666666-6666-4666-8666-666666666666', ?, ?, 'general', NULL, 1, ?, ?)`,
        )
        .run(CHAT, general.filePath, first.createdAt, first.createdAt),
    ).toThrow(/UNIQUE constraint failed/);
  });

  it('a NULL store and an empty one are the same document', async () => {
    const repo = new ChatDocumentsRepository();
    const first = await repo.openDocument(CHAT, { ...general, mountPoint: '' });
    expect(first.mountPoint ?? null).toBeNull();
    mockDb.prepare(`UPDATE chat_documents SET mountPoint = '', isActive = 0 WHERE id = ?`).run(first.id);

    const again = await repo.openDocument(CHAT, { ...general, mountPoint: null });

    expect(again.id).toBe(first.id);
    expect(again.isActive).toBe(true);
    expect(rowCount('chat_documents')).toBe(1);
  });

  it('documents in different stores stay separate rows', async () => {
    const repo = new ChatDocumentsRepository();
    await repo.findByChatId(CHAT); // mints the table
    indexIdentity();
    const project = await repo.openDocument(CHAT, { filePath: 'plan.md', scope: 'project' });
    const store = await repo.openDocument(CHAT, { filePath: 'plan.md', scope: 'document_store', mountPoint: 'store-1' });

    expect(project.id).not.toBe(store.id);
    expect(rowCount('chat_documents')).toBe(2);
  });

  it('a rename onto a path the chat once had open takes the older row\'s place', async () => {
    const repo = new ChatDocumentsRepository();
    const old = await repo.openDocument(CHAT, { filePath: 'a.md', scope: 'project' });
    await repo.closeDocumentById(CHAT, old.id);
    const live = await repo.openDocument(CHAT, { filePath: 'b.md', scope: 'project' });
    indexIdentity();

    const moved = await repo.update(live.id, { filePath: 'a.md', displayTitle: 'a.md' });

    expect(moved?.id).toBe(live.id);
    expect(moved?.filePath).toBe('a.md');
    expect(moved?.isActive).toBe(true);
    expect(await repo.findById(old.id)).toBeNull();
    expect(rowCount('chat_documents')).toBe(1);
  });

  it('a failed read rejects instead of opening a second row', async () => {
    const repo = new ChatDocumentsRepository();
    await repo.openDocument(CHAT, general);
    mockFailFinds = true;

    await expect(repo.openDocument(CHAT, general)).rejects.toThrow(/database is locked/);

    mockFailFinds = false;
    expect(rowCount('chat_documents')).toBe(1);
  });
});

// ============================================================================
// The upserts that had the index but no resolve-to-winner
// ============================================================================

describe('plugin configs (#414)', () => {
  // The real index is ("userId", "pluginName"); every row's legacy owner is the
  // single user's, and this table, built from the schema, has no owner column.
  const indexKey = () =>
    mockDb.exec('CREATE UNIQUE INDEX "ux_plugin_configs" ON "plugin_configs" ("pluginName")');

  it('concurrent saves leave one row with every key merged', async () => {
    const repo = new PluginConfigRepository();
    await Promise.all([
      repo.upsertForPlugin('qtap-plugin-curl', { a: 1 }),
      repo.upsertForPlugin('qtap-plugin-curl', { b: 2 }),
    ]);

    expect(rowCount('plugin_configs')).toBe(1);
    expect((await repo.findByPlugin('qtap-plugin-curl'))?.config).toEqual({ a: 1, b: 2 });
  });

  it('a lost race resolves to the winning row and merges into it', async () => {
    const repo = new PluginConfigRepository();
    const winner = await repo.upsertForPlugin('qtap-plugin-curl', { a: 1 });
    indexKey();
    missOneRead(repo, 'findOneByFilterOrThrow');

    const result = await repo.upsertForPlugin('qtap-plugin-curl', { b: 2 }, false);

    expect(result.id).toBe(winner.id);
    expect(result.config).toEqual({ a: 1, b: 2 });
    expect(result.enabled).toBe(false);
    expect(rowCount('plugin_configs')).toBe(1);
  });
});

describe('character plugin data (#414)', () => {
  it('concurrent saves leave one row; a lost race resolves to the winner', async () => {
    const repo = new CharacterPluginDataRepository();
    await Promise.all([
      repo.upsert(CHARACTER, 'qtap-plugin-dice', { rolls: 1 }),
      repo.upsert(CHARACTER, 'qtap-plugin-dice', { rolls: 2 }),
    ]);
    expect(rowCount('character_plugin_data')).toBe(1);

    mockDb.exec('CREATE UNIQUE INDEX "ux_cpd" ON "character_plugin_data" ("characterId", "pluginName")');
    missOneRead(repo, 'findOneByFilterOrThrow');
    const result = await repo.upsert(CHARACTER, 'qtap-plugin-dice', { rolls: 3 });

    expect(result.data).toEqual({ rolls: 3 });
    expect(rowCount('character_plugin_data')).toBe(1);
  });
});

describe('conversation annotations (#414)', () => {
  it('a lost race resolves to the winning row and updates its content', async () => {
    const repo = new ConversationAnnotationsRepository();
    const input = { chatId: CHAT, messageIndex: 4, characterName: 'Mira', content: 'first' };
    const winner = await repo.upsert(input);
    mockDb.exec(
      'CREATE UNIQUE INDEX "ux_annotations" ON "conversation_annotations" ("chatId", "messageIndex", "characterName") WHERE "participantId" IS NULL',
    );
    missOneRead(repo, 'findOneByFilterOrThrow');

    const result = await repo.upsert({ ...input, content: 'second' });

    expect(result.id).toBe(winner.id);
    expect(result.content).toBe('second');
    expect(rowCount('conversation_annotations')).toBe(1);
  });

  it('keeps one note per seat, and one per name among those with no seat (#1017)', async () => {
    const repo = new ConversationAnnotationsRepository();
    const [SEAT_A, SEAT_B] = ['66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777'];
    const note = (participantId: string | null, content: string, characterName = 'Mira') =>
      repo.upsert({ chatId: CHAT, messageIndex: 4, characterName, content, participantId });

    await note(null, 'no seat');
    await Promise.all([note(SEAT_A, 'a'), note(SEAT_A, 'a, again'), note(SEAT_B, 'b')]);
    // A seat's note is found under any name, and keeps the one it was signed with.
    const renamed = await note(SEAT_A, 'a, revised', 'Mirabel');
    expect(renamed).toMatchObject({ participantId: SEAT_A, characterName: 'Mira', content: 'a, revised' });
    await note(null, 'no seat, revised');

    expect(rowCount('conversation_annotations')).toBe(3);
    expect(await repo.findBySeat(CHAT, 4, SEAT_B)).toMatchObject({ content: 'b' });
    expect(await repo.findUnseatedByName(CHAT, 4, 'Mira')).toMatchObject({ content: 'no seat, revised' });
    expect(await repo.findUnseatedByName(CHAT, 4, 'Mirabel')).toBeNull();
  });
});

describe('TF-IDF vocabularies (#414)', () => {
  const vocabulary = (size: number) => ({
    profileId: PROFILE,
    vocabulary: '[]',
    idf: '[]',
    avgDocLength: 12,
    vocabularySize: size,
    includeBigrams: true,
    fittedAt: new Date().toISOString(),
    textShapeVersion: 1,
  });

  it('concurrent refits leave one row; a lost race resolves to the winner', async () => {
    const repo = new TfidfVocabularyRepository();
    await Promise.all([repo.upsertByProfileId(PROFILE, vocabulary(10)), repo.upsertByProfileId(PROFILE, vocabulary(20))]);
    expect(rowCount('tfidf_vocabularies')).toBe(1);

    mockDb.exec('CREATE UNIQUE INDEX "ux_tfidf_profile" ON "tfidf_vocabularies" ("profileId")');
    missOneRead(repo, 'findByProfileIdStrict');
    const result = await repo.upsertByProfileId(PROFILE, vocabulary(30));

    expect(result.vocabularySize).toBe(30);
    expect(rowCount('tfidf_vocabularies')).toBe(1);
  });

  it('a failed read rejects instead of inserting', async () => {
    const repo = new TfidfVocabularyRepository();
    await repo.upsertByProfileId(PROFILE, vocabulary(10));
    mockFailFinds = true;

    await expect(repo.upsertByProfileId(PROFILE, vocabulary(20))).rejects.toThrow(/database is locked/);

    mockFailFinds = false;
    expect(rowCount('tfidf_vocabularies')).toBe(1);
  });
});

describe('group memberships (#414)', () => {
  let mountDb: DatabaseType;

  beforeEach(() => {
    mountDb = new Database(':memory:');
    (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = mountDb;
    (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;
  });

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase;
    delete (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded;
    mountDb.close();
  });

  it('concurrent adds leave one membership; a lost race resolves to the winner', async () => {
    const repo = new GroupCharacterMembersRepository();
    const [a, b] = await Promise.all([repo.addMember(GROUP, CHARACTER), repo.addMember(GROUP, CHARACTER)]);
    expect(a.id).toBe(b.id);
    expect(rowCount('group_character_members', mountDb)).toBe(1);

    // The repository creates the unique pair index on first table access;
    // it used to exist only where create-group-join-tables-v1 had made it.
    expect(
      mountDb
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_group_character_members_group_char'`)
        .get(),
    ).toBeDefined();
    missOneRead(repo, 'findOneByFilterOrThrow');
    const again = await repo.addMember(GROUP, CHARACTER);

    expect(again.id).toBe(a.id);
    expect(rowCount('group_character_members', mountDb)).toBe(1);
  });
});
