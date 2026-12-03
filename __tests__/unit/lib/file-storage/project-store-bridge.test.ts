/**
 * The project half of the store bridges (`lib/file-storage/project-store-bridge.ts`).
 *
 *   - a failed lookup of the project's store is logged, not swallowed: callers
 *     then report "no linked database-backed document store", which the log
 *     has to be able to explain;
 *   - the folder a file goes into is a store path (`normaliseRelativePath`),
 *     with each of its names made safe as a leaf name is.
 */

import { getProjectDocumentStore, writeProjectFileToMountStore } from '@/lib/file-storage/project-store-bridge';
import { getRepositories } from '@/lib/repositories/factory';
import { writeStoreBlob } from '@/lib/file-storage/store-blob';
import { logger } from '@/lib/logger';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/file-storage/store-blob', () => ({ writeStoreBlob: jest.fn() }));

const STORE = { id: 'mp-project', name: 'Project Files: Atlas', mountType: 'database', storeType: 'documents' };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getRepositories).mockReturnValue({
    projectDocMountLinks: { findByProjectId: jest.fn(async () => [{ mountPointId: STORE.id }]) },
    docMountPoints: { findById: jest.fn(async () => STORE) },
    projects: { findByIdRaw: jest.fn(async () => ({ id: 'p-1', officialMountPointId: STORE.id })) },
  } as never);
  jest.mocked(writeStoreBlob).mockResolvedValue({ storageKey: 'mount-blob:mp-project:b-1' } as never);
});

describe('getProjectDocumentStore', () => {
  it('finds the store the project names', async () => {
    await expect(getProjectDocumentStore('p-1')).resolves.toEqual({ mountPointId: STORE.id, mountPointName: STORE.name });
  });

  it('logs a failed lookup before answering null', async () => {
    jest.mocked(getRepositories).mockReturnValue({
      projectDocMountLinks: { findByProjectId: jest.fn(async () => { throw new Error('mount index offline'); }) },
    } as never);

    await expect(getProjectDocumentStore('p-1')).resolves.toBeNull();

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('project'),
      expect.objectContaining({ projectId: 'p-1', error: 'mount index offline' }),
    );
  });
});

describe('writeProjectFileToMountStore', () => {
  const write = (folderPath?: string) =>
    writeProjectFileToMountStore({
      projectId: 'p-1',
      filename: 'notes.pdf',
      content: Buffer.from('x'),
      contentType: 'application/pdf',
      folderPath,
    });

  it.each([
    [undefined, 'notes.pdf'],
    ['', 'notes.pdf'],
    ['/', 'notes.pdf'],
    ['/research//drafts/', 'research/drafts/notes.pdf'],
    ['research\\drafts', 'research/drafts/notes.pdf'],
    ['./research/./drafts', 'research/drafts/notes.pdf'],
    ['what?/now:', 'what_/now_/notes.pdf'],
  ])('files %p as %p', async (folderPath, expected) => {
    await write(folderPath);
    expect(writeStoreBlob).toHaveBeenCalledWith(expect.objectContaining({ mountPointId: STORE.id, relativePath: expected }));
  });

  it('refuses a folder that climbs out of the store', async () => {
    await expect(write('../elsewhere')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    expect(writeStoreBlob).not.toHaveBeenCalled();
  });
});
