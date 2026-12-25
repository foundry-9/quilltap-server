/**
 * #907: a memory edited while its EMBEDDING_GENERATE job waits on the provider
 * keeps the vector of its new text, on the row and in the loaded index. The
 * repository, the memory index and its cache are the real ones, over a real
 * in-memory SQLite table; only the embedding call is a stand-in.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.unmock('@/lib/embedding/vector-store');

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;
const mockSchemas = new Map<string, z.ZodType>();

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
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, ['embedding'], []);
      },
    })),
  };
});

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));

jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueEmbeddingGenerate: jest.fn() }));

import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate';
import { MemoriesRepository } from '@/lib/database/repositories/memories.repository';
import { getRepositories } from '@/lib/repositories/factory';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { memoryIndex } from '@/lib/memory/index-store';
import type { BackgroundJob } from '@/lib/schemas/types';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const HOLDER = '55555555-5555-4555-8555-555555555555';
const OLD_VECTOR = new Float32Array([1, 0]);
const NEW_VECTOR = new Float32Array([0, 1]);

const mockGenerate = generateEmbeddingForUser as jest.MockedFunction<typeof generateEmbeddingForUser>;
let memories: MemoriesRepository;

beforeEach(() => {
  jest.clearAllMocks();
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  memoryIndex.reloadAll();
  memories = new MemoriesRepository();
  jest.mocked(getRepositories).mockReturnValue({
    memories,
    embeddingProfiles: { findById: jest.fn().mockResolvedValue({ id: 'p-1', provider: 'OPENAI', apiKeyId: 'key-1' }) },
    connections: { findApiKeyById: jest.fn().mockResolvedValue({ id: 'key-1', key_value: 'sk-test' }) },
    embeddingStatus: { markAsEmbedded: jest.fn(), markAsFailed: jest.fn(), deleteByEntity: jest.fn() },
  } as never);
});

afterEach(() => mockDb.close());

async function seedMemory() {
  return memories.create({
    characterId: HOLDER,
    summary: 'The ferry timetable',
    content: 'The last ferry leaves at nine.',
    keywords: [],
    tags: [],
    importance: 0.5,
    source: 'AUTO',
  } as unknown as Parameters<MemoriesRepository['create']>[0]);
}

const embedJob = (memoryId: string) =>
  ({
    id: 'job-1',
    type: 'EMBEDDING_GENERATE',
    status: 'PROCESSING',
    payload: { entityType: 'MEMORY', entityId: memoryId, profileId: 'p-1' },
  }) as unknown as BackgroundJob;

it('writes the vector of a memory nobody touched', async () => {
  const memory = await seedMemory();
  mockGenerate.mockResolvedValue({ embedding: OLD_VECTOR, dimensions: 2 } as never);

  await handleEmbeddingGenerate(embedJob(memory.id));

  expect(Array.from((await memories.findById(memory.id))!.embedding!)).toEqual([1, 0]);
});

it('does not write the old vector over a memory edited during the embedding call (#907)', async () => {
  const memory = await seedMemory();
  await memoryIndex.entries(HOLDER); // the index is loaded, as in a running server
  mockGenerate.mockImplementation(async () => {
    // The edit lands with the vector of its own text while the job waits.
    await memoryIndex.upsert(HOLDER, [
      { id: memory.id, embedding: NEW_VECTOR, alongside: { content: 'The last ferry leaves at ten.' } },
    ]);
    return { embedding: OLD_VECTOR, dimensions: 2 } as never;
  });

  await handleEmbeddingGenerate(embedJob(memory.id));

  const stored = (await memories.findById(memory.id))!;
  expect(stored.content).toBe('The last ferry leaves at ten.');
  expect(Array.from(stored.embedding!)).toEqual([0, 1]);
  const [cached] = await memoryIndex.entries(HOLDER);
  expect(Array.from(cached.embedding)).toEqual([0, 1]);
});
