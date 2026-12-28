/**
 * Unit tests for lib/mount-index/general-state.ts
 *
 * Strategy: mock getGeneralMountPointId, getRepositories, and the database
 * store read/write helpers. The real DatabaseStoreError is kept so the
 * NOT_FOUND branch's instanceof check exercises production code.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

// The two readers of the store's id as they are: one read, whose failure the
// strict one throws and the plain one answers as null.
jest.mock('@/lib/instance-settings', () => {
  const getGeneralMountPointIdOrThrow = jest.fn();
  return {
    getGeneralMountPointIdOrThrow,
    getGeneralMountPointId: async () => {
      try {
        return await getGeneralMountPointIdOrThrow();
      } catch {
        return null;
      }
    },
  };
});

jest.mock('@/lib/repositories/factory');

jest.mock('@/lib/mount-index/database-store', () => {
  // Define the error class inline so both production code (general-state.ts)
  // and this test import the SAME class from the mocked module — keeping the
  // `instanceof DatabaseStoreError` NOT_FOUND check meaningful.
  class DatabaseStoreError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'DatabaseStoreError';
      this.code = code;
    }
  }
  return {
    __esModule: true,
    DatabaseStoreError,
    readDatabaseDocumentIfExists: jest.fn(),
    writeDatabaseDocument: jest.fn(),
  };
});

import {
  ensureGeneralStateFile,
  readGeneralState,
  readGeneralStateTier,
  readGeneralStateUnreadable,
  writeGeneralState,
} from '@/lib/mount-index/general-state';
import { getGeneralMountPointIdOrThrow } from '@/lib/instance-settings';
import {
  readDatabaseDocumentIfExists,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { sqliteError } from '../../../helpers/sqlite-fault';

const getGeneralMountPointIdMock = jest.mocked(getGeneralMountPointIdOrThrow);
const readDatabaseDocumentMock =
  readDatabaseDocumentIfExists as jest.MockedFunction<typeof readDatabaseDocumentIfExists>;
const writeDatabaseDocumentMock = writeDatabaseDocument as jest.MockedFunction<typeof writeDatabaseDocument>;
const getRepositoriesMock = jest.requireMock('@/lib/repositories/factory').getRepositories as jest.Mock;

const MOUNT_ID = 'general-mount-1';

/** What sits at `state.json`: nothing, a document, or an upload kept as a blob. */
function repos(held: 'nothing' | 'document' | 'upload') {
  return {
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(async () => (held === 'nothing' ? null : { id: 'link-state' })),
    },
    docMountDocuments: {
      findByMountPointAndPath: jest.fn(async () => (held === 'document' ? { id: 'doc-state' } : null)),
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  writeDatabaseDocumentMock.mockResolvedValue({ mtime: 0 });
});

describe('ensureGeneralStateFile', () => {
  it('no-ops (returns false) when the mount is not provisioned', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(null);
    expect(await ensureGeneralStateFile()).toBe(false);
    expect(writeDatabaseDocumentMock).not.toHaveBeenCalled();
  });

  it('seeds {} when state.json is absent', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    getRepositoriesMock.mockReturnValue(repos('nothing'));
    expect(await ensureGeneralStateFile()).toBe(true);
    expect(writeDatabaseDocumentMock).toHaveBeenCalledWith(MOUNT_ID, 'state.json', '{}');
  });

  it('never heals existing content', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    getRepositoriesMock.mockReturnValue(repos('document'));
    expect(await ensureGeneralStateFile()).toBe(false);
    expect(writeDatabaseDocumentMock).not.toHaveBeenCalled();
  });

  it('leaves an upload that is not a document where it is (#1033)', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    getRepositoriesMock.mockReturnValue(repos('upload'));
    expect(await ensureGeneralStateFile()).toBe(false);
    expect(writeDatabaseDocumentMock).not.toHaveBeenCalled();
  });
});

describe('readGeneralState', () => {
  it('returns {} when unprovisioned', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(null);
    expect(await readGeneralState()).toEqual({});
    expect(readDatabaseDocumentMock).not.toHaveBeenCalled();
  });

  it('returns {} when state.json is absent', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValue(null);
    expect(await readGeneralState()).toEqual({});
  });

  it('returns {} and warns when the read itself fails', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockRejectedValue(new Error('index locked'));
    expect(await readGeneralState()).toEqual({});
  });

  it('returns {} and warns on corrupt JSON', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValue('{ not json');
    expect(await readGeneralState()).toEqual({});
  });

  it('returns {} when the body is a non-object (array)', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValue('[1,2,3]');
    expect(await readGeneralState()).toEqual({});
  });

  it('parses a valid object body', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValue('{"weather":"foggy"}');
    expect(await readGeneralState()).toEqual({ weather: 'foggy' });
  });
});

describe('readGeneralStateTier (#1046)', () => {
  it('is readable, and empty, when unprovisioned or absent', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(null);
    expect(await readGeneralStateTier()).toEqual({ state: {}, readable: true });
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValue(null);
    expect(await readGeneralStateTier()).toEqual({ state: {}, readable: true });
  });

  it('answers a usable body', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValue('{"weather":"foggy"}');
    expect(await readGeneralStateTier()).toEqual({ state: { weather: 'foggy' }, readable: true });
  });

  it('is unreadable for a failed read, invalid JSON and a body that is not an object', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockRejectedValueOnce(new Error('index locked'));
    expect(await readGeneralStateTier()).toEqual({ state: {}, readable: false });
    readDatabaseDocumentMock.mockResolvedValueOnce('{ weather: "foggy" }');
    expect(await readGeneralStateTier()).toEqual({ state: {}, readable: false });
    readDatabaseDocumentMock.mockResolvedValueOnce('[1,2,3]');
    expect(await readGeneralStateTier()).toEqual({ state: {}, readable: false });
  });

  it("is unreadable when the store's id cannot be read", async () => {
    getGeneralMountPointIdMock.mockRejectedValue(sqliteError('SQLITE_BUSY'));
    expect(await readGeneralStateTier()).toEqual({ state: {}, readable: false });
  });
});

describe('readGeneralStateUnreadable (#700)', () => {
  it('is null when unprovisioned, without reading', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(null);
    expect(await readGeneralStateUnreadable()).toBeNull();
    expect(readDatabaseDocumentMock).not.toHaveBeenCalled();
  });

  it('is null when state.json is absent or a usable object', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValueOnce(null);
    expect(await readGeneralStateUnreadable()).toBeNull();
    readDatabaseDocumentMock.mockResolvedValueOnce('{"weather":"foggy"}');
    expect(await readGeneralStateUnreadable()).toBeNull();
  });

  it('reports unparseable JSON with its raw text, though readGeneralState reads it as {}', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValue('{ weather: "foggy", }');
    expect(await readGeneralState()).toEqual({});
    const unreadable = await readGeneralStateUnreadable();
    expect(unreadable?.raw).toBe('{ weather: "foggy", }');
    expect(unreadable?.error).toEqual(expect.any(String));
  });

  it('reports a valid non-object body as unreadable', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockResolvedValue('[1,2,3]');
    expect(await readGeneralStateUnreadable()).toEqual({
      raw: '[1,2,3]',
      error: 'state.json is valid JSON but not an object',
    });
  });

  it('throws when the file cannot be read at all, never answering "fine"', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    readDatabaseDocumentMock.mockRejectedValue(new Error('index locked'));
    await expect(readGeneralStateUnreadable()).rejects.toThrow('index locked');
  });

  it("throws when the store's id cannot be read", async () => {
    getGeneralMountPointIdMock.mockRejectedValue(sqliteError('SQLITE_BUSY'));
    await expect(readGeneralStateUnreadable()).rejects.toThrow('database is locked');
  });
});

describe('writeGeneralState', () => {
  it('throws when unprovisioned', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(null);
    await expect(writeGeneralState({ a: 1 })).rejects.toThrow('not been provisioned');
  });

  it("says that the store's id could not be read, not that there is no store", async () => {
    getGeneralMountPointIdMock.mockRejectedValue(sqliteError('SQLITE_BUSY'));
    await expect(writeGeneralState({ a: 1 })).rejects.toThrow('database is locked');
    expect(writeDatabaseDocumentMock).not.toHaveBeenCalled();
  });

  it('writes pretty-printed JSON when provisioned', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    getRepositoriesMock.mockReturnValue(repos('document'));
    await writeGeneralState({ a: 1 });
    expect(writeDatabaseDocumentMock).toHaveBeenCalledWith(
      MOUNT_ID,
      'state.json',
      JSON.stringify({ a: 1 }, null, 2),
    );
  });

  it('refuses to write over an upload that is not a document (#1033)', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(MOUNT_ID);
    getRepositoriesMock.mockReturnValue(repos('upload'));
    await expect(writeGeneralState({ a: 1 })).rejects.toMatchObject({
      name: 'FixedPathOccupiedError',
      relativePath: 'state.json',
    });
    expect(writeDatabaseDocumentMock).not.toHaveBeenCalled();
  });
});
