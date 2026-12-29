/**
 * The three routes that read an image-aesthetic file for its editor answer an
 * error when the read fails, never 200 with empty content (#1059): the editor
 * would open empty and save over the text that is still stored.
 *
 * Runs each route's exported GET through the real middleware, over the real
 * documents repository and a real in-memory mount index. A failure is made
 * where it happens in life: the query throws, or the database does not open.
 * Image generation's reads of the same files throw as well (S1.P16).
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';

jest.mock('@/lib/auth/session');
jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    getPhase: () => 'ready',
    isPepperResolved: () => true,
    getPepperState: () => 'resolved',
    isLockedMode: () => false,
    getStartupStop: () => null,
  },
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-guard', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-guard'),
  requireMountIndexDb: jest.fn(),
}));

import { GET as getDefault, PUT as putDefault } from '@/server/routes/v1/system/image-aesthetics/route';
import { GET as getProject } from '@/server/routes/v1/projects/[id]/route';
import { GET as getCharacter } from '@/server/routes/v1/characters/[id]/route';
import { getServerSession } from '@/lib/auth/session';
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
import { rawQuery } from '@/lib/database/manager';
import { requireMountIndexDb } from '@/lib/database/backends/sqlite/mount-index-guard';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { generateDDL } from '@/lib/database/schema-translator';
import { DocMountFileLinkSchema, DocMountFileSchema } from '@/lib/schemas/mount-index.types';
import {
  AURORA_AESTHETICS_FILENAME,
  DEPICTION_GUIDELINES_FILENAME,
  LANTERN_AESTHETICS_FILENAME,
  resolveAesthetic,
  resolveDepictionGuidelines,
} from '@/lib/image-gen/aesthetic';
import { databaseUnavailableError, sqliteError } from '../../../../helpers/sqlite-fault';

// The bare name is mapped to a no-op mock; the absolute path is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const BASE = 'http://localhost/api/v1';
const STORED = 'Watercolour, soft light.';
const NOW = '2026-01-01T00:00:00.000Z';
const user = { id: 'user-1' };

const routes = [
  {
    name: 'the default aesthetic',
    file: LANTERN_AESTHETICS_FILENAME,
    send: () => getDefault(new Request(`${BASE}/system/image-aesthetics?kind=lantern`)),
  },
  {
    name: 'a project aesthetic',
    file: AURORA_AESTHETICS_FILENAME,
    send: () =>
      getProject(new Request(`${BASE}/projects/project-1?action=aesthetic&kind=aurora`), {
        params: Promise.resolve({ id: 'project-1' }),
      }),
  },
  {
    name: "a character's depiction guidelines",
    file: DEPICTION_GUIDELINES_FILENAME,
    send: () =>
      getCharacter(new Request(`${BASE}/characters/character-1?action=depiction-guidelines`), {
        params: Promise.resolve({ id: 'character-1' }),
      }),
  },
];

let db: DatabaseType;
/** What reading the General store's id does: `instance_settings.generalMountPointId`. */
let readGeneralId: () => Array<{ value: string }>;

/** Insert a row, filling only the columns the read needs. */
function insert(table: string, row: Record<string, unknown>): void {
  const columns = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  ).run(...Object.values(row));
}

function storeDocument(relativePath: string, content: string): void {
  const stamps = { createdAt: NOW, updatedAt: NOW };
  insert('doc_mount_files', {
    id: 'file-1', sha256: 'sha', fileSizeBytes: content.length, fileType: 'markdown', source: 'database', ...stamps,
  });
  insert('doc_mount_file_links', {
    id: 'link-1', fileId: 'file-1', mountPointId: 'mount-1', relativePath, fileName: relativePath, lastModified: NOW, ...stamps,
  });
  insert('doc_mount_documents', {
    id: 'doc-1', fileId: 'file-1', content, contentSha256: 'sha', plainTextLength: content.length, ...stamps,
  });
}

/** The two ways a read fails in life. */
const failures = [
  {
    failure: 'the query fails',
    breakRead: () => {
      const prepare = db.prepare.bind(db);
      jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
        if (sql.includes('FROM doc_mount_file_links')) throw sqliteError('SQLITE_IOERR');
        return prepare(sql);
      }) as never);
    },
  },
  {
    failure: 'the database cannot be opened',
    breakRead: () => {
      jest.mocked(requireMountIndexDb).mockImplementation(() => {
        throw databaseUnavailableError();
      });
    },
  },
];

beforeEach(async () => {
  jest.clearAllMocks();
  readGeneralId = () => [{ value: 'mount-1' }];
  jest.mocked(rawQuery).mockImplementation((async (_sql: string, params: unknown[] = []) =>
    params[0] === 'generalMountPointId' ? readGeneralId() : []) as never);
  db = new Database(':memory:');
  jest.mocked(requireMountIndexDb).mockImplementation(() => db);
  for (const sql of [
    ...generateDDL('doc_mount_files', DocMountFileSchema),
    ...generateDDL('doc_mount_file_links', DocMountFileLinkSchema),
  ]) {
    db.exec(sql);
  }

  const docMountDocuments = new DocMountDocumentsRepository();
  await docMountDocuments.verifyStructure();

  const project = { id: 'project-1', officialMountPointId: 'mount-1' };
  const character = { id: 'character-1', name: 'Sample Sitter', characterDocumentMountPointId: 'mount-1' };
  const repos = {
    users: { findById: async () => user },
    projects: { findById: async () => project },
    characters: { findByIdRaw: async () => character, findById: async () => character },
    docMountDocuments,
  };
  jest.mocked(getServerSession).mockResolvedValue({ user } as never);
  jest.mocked(getRepositoriesSafe).mockResolvedValue(repos as never);
  jest.mocked(getRepositories).mockReturnValue(repos as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  db.close();
});

describe.each(routes)('GET $name', ({ send, file }) => {
  it('answers the stored text', async () => {
    storeDocument(file, STORED);
    const res = await send();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ content: STORED });
  });

  it('answers 200 with empty content when the file does not exist', async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ content: '' });
  });

  it.each(failures)('answers an error when $failure', async ({ breakRead }) => {
    storeDocument(file, STORED);
    breakRead();
    const res = await send();
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty('content');
  });
});

describe("the default aesthetic when the General store's id cannot be read", () => {
  beforeEach(() => {
    storeDocument(LANTERN_AESTHETICS_FILENAME, STORED);
    readGeneralId = () => { throw sqliteError('SQLITE_BUSY'); };
  });

  it('GET answers an error, not an empty editor', async () => {
    const res = await getDefault(new Request(`${BASE}/system/image-aesthetics?kind=lantern`));
    expect(await res.json()).toMatchObject({ code: 'READ_FAILED', error: expect.any(String) });
    expect(res.status).toBe(503);
  });

  it('PUT answers an error and does not say that there is no store', async () => {
    const res = await putDefault(new Request(`${BASE}/system/image-aesthetics?kind=lantern`, {
      method: 'PUT', body: JSON.stringify({ content: '' }),
    }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).not.toContain('not available');
    expect(db.prepare('SELECT content FROM doc_mount_documents').all()).toEqual([{ content: STORED }]);
  });
});

it('GET the default aesthetic answers empty content while there is no General store', async () => {
  readGeneralId = () => [];
  const res = await getDefault(new Request(`${BASE}/system/image-aesthetics?kind=lantern`));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ content: '' });
});

describe.each(failures)('image generation when $failure', ({ breakRead }) => {
  it('never takes an aesthetic for absent', async () => {
    storeDocument(LANTERN_AESTHETICS_FILENAME, STORED);
    expect(await resolveAesthetic({ kind: 'lantern' })).toBe(STORED);
    breakRead();
    await expect(resolveAesthetic({ kind: 'lantern', projectOfficialMountPointId: 'mount-1' }))
      .rejects.toMatchObject({ name: 'ImageGuidanceUnreadableError' });
  });

  it('never leaves out the depiction guidelines', async () => {
    storeDocument(DEPICTION_GUIDELINES_FILENAME, STORED);
    const subject = {
      character: { id: 'character-1', name: 'Sample Sitter', characterDocumentMountPointId: 'mount-1' },
      outward: { knownCharacterId: 'character-1', name: 'Sample Sitter' },
    };
    expect(await resolveDepictionGuidelines([subject])).toHaveLength(1);
    breakRead();
    await expect(resolveDepictionGuidelines([subject])).rejects.toMatchObject({ name: 'ImageGuidanceUnreadableError' });
  });
});
