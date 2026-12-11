/**
 * @jest-environment node
 *
 * One name rule for every profile kind (refactor 4.17 profile kernel, §5.3,
 * Phase 8): an image or embedding profile name is unique within its kind,
 * ignoring capitals and surrounding spaces, as a connection profile's already
 * was. "Flux" then "flux" is a 409 with the one sentence for all kinds, on
 * create and on rename; a profile may keep its own name in another case. And
 * one default: saving a profile as the default leaves it the only one.
 *
 * The routes run against the real repositories over an in-memory SQLite
 * database, so the check, the write and `makeDefault`'s statement are the
 * real ones.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

import { POST as postImage } from '@/app/api/v1/image-profiles/route';
import { PUT as putImage } from '@/app/api/v1/image-profiles/[id]/route';
import { POST as postEmbedding } from '@/app/api/v1/embedding-profiles/route';
import { PUT as putEmbedding } from '@/app/api/v1/embedding-profiles/[id]/route';
import { POST as postConnection } from '@/app/api/v1/connection-profiles/route';
import { ImageProfilesRepository } from '@/lib/database/repositories/image-profiles.repository';
import { EmbeddingProfilesRepository } from '@/lib/database/repositories/embedding-profiles.repository';
import { embeddingProviderRefusal } from '@/lib/plugins/provider-validation';
import { getServerSession } from '@/lib/auth/session';
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
import { createMockRepositoryContainer, setupAuthMocks } from '../../../lib/fixtures/mock-repositories';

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
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
      },
    })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

jest.mock('@/lib/plugins/provider-validation', () => ({
  embeddingProviderRefusal: jest.fn(),
  getEmbeddingProviders: jest.fn(),
  requiresBaseUrl: jest.fn(),
  validateProviderConfig: jest.fn(),
  acceptsApiKey: jest.fn(),
  requiresApiKey: jest.fn(),
  getDefaultBaseUrl: jest.fn(),
  acceptsSamplingParameters: jest.fn(),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueEmbeddingRefit: jest.fn(),
  enqueueEmbeddingReindexAll: jest.fn(),
  enqueueEmbeddingReapplyProfile: jest.fn(),
}));

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const mockRepos = createMockRepositoryContainer() as any;

function req(url: string, method: string, body: unknown) {
  return { url, nextUrl: new URL(url), method, headers: new Headers(), json: async () => body } as any;
}

const create = (kind: 'image' | 'embedding', body: Record<string, unknown>) => {
  const url = `http://localhost/api/v1/${kind}-profiles`;
  const handler = kind === 'image' ? postImage : postEmbedding;
  return (handler as any)(req(url, 'POST', { provider: 'OPENAI', modelName: 'm', ...body }), { params: Promise.resolve({}) });
};

const rename = (kind: 'image' | 'embedding', id: string, body: Record<string, unknown>) => {
  const url = `http://localhost/api/v1/${kind}-profiles/${id}`;
  const handler = kind === 'image' ? putImage : putEmbedding;
  return (handler as any)(req(url, 'PUT', body), { params: Promise.resolve({ id }) });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  mockRepos.imageProfiles = new ImageProfilesRepository();
  mockRepos.embeddingProfiles = new EmbeddingProfilesRepository();
  jest.mocked(getRepositories).mockReturnValue(mockRepos);
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos);
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos);
  jest.mocked(embeddingProviderRefusal).mockReturnValue(null);
});

afterEach(() => mockDb.close());

describe.each([
  ['image', 'An image profile named "flux" already exists'],
  ['embedding', 'An embedding profile named "flux" already exists'],
] as const)('%s profiles: one name rule', (kind, sentence) => {
  it('"Flux" then "flux" is refused with 409 and the one sentence', async () => {
    expect((await create(kind, { name: 'Flux' })).status).toBe(201);

    const refused = await create(kind, { name: 'flux' });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe(sentence);

    // Surrounding spaces count for nothing either.
    expect((await create(kind, { name: '  FLUX  ' })).status).toBe(409);
  });

  it('a rename onto another profile\'s name is refused; keeping its own name in another case is not', async () => {
    const first = await (await create(kind, { name: 'Flux' })).json();
    const second = await (await create(kind, { name: 'Daguerre' })).json();

    const refused = await rename(kind, second.id, { name: 'flux' });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe(sentence);

    expect((await rename(kind, first.id, { name: 'FLUX' })).status).toBe(200);
  });
});

describe('connection profiles', () => {
  it('answer a taken name with the same sentence', async () => {
    mockRepos.connections.isNameTaken = jest.fn(async () => true);
    const url = 'http://localhost/api/v1/connection-profiles';
    const res = await (postConnection as any)(
      req(url, 'POST', { name: 'Flux', provider: 'OPENAI', modelName: 'm' }),
      { params: Promise.resolve({}) },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('A connection profile named "Flux" already exists');
  });
});

describe('one default per kind', () => {
  const defaults = (table: string) =>
    (mockDb.prepare(`SELECT name FROM "${table}" WHERE "isDefault" = 1 ORDER BY name`).all() as Array<{ name: string }>).map(
      (r) => r.name,
    );

  it('a new default stands alone (create)', async () => {
    await create('image', { name: 'Old', isDefault: true });
    await create('image', { name: 'New', isDefault: true });
    expect(defaults('image_profiles')).toEqual(['New']);
  });

  it('a profile saved as the default stands alone (update), and saving the default again changes nothing', async () => {
    await create('image', { name: 'Old', isDefault: true });
    const other = await (await create('image', { name: 'Other' })).json();

    expect((await rename('image', other.id, { isDefault: true })).status).toBe(200);
    expect(defaults('image_profiles')).toEqual(['Other']);

    const before = mockDb.prepare(`SELECT id, isDefault, updatedAt FROM "image_profiles" ORDER BY id`).all();
    expect(await mockRepos.imageProfiles.makeDefault(other.id)).toBe(0);
    expect(mockDb.prepare(`SELECT id, isDefault, updatedAt FROM "image_profiles" ORDER BY id`).all()).toEqual(before);
  });

  it('an embedding default stands alone too, and an id with no row changes nothing', async () => {
    await create('embedding', { name: 'Old', isDefault: true });
    await create('embedding', { name: 'New', isDefault: true });
    expect(defaults('embedding_profiles')).toEqual(['New']);
    expect(await mockRepos.embeddingProfiles.makeDefault('no-such-profile')).toBe(0);
    expect(defaults('embedding_profiles')).toEqual(['New']);
  });
});
