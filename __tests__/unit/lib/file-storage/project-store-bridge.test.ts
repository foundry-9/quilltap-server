/**
 * The project half of the store bridges (`lib/file-storage/project-store-bridge.ts`).
 *
 *   - a failed lookup of the project's store is not "it has none";
 *   - the folder a file goes into is a store path (`normaliseRelativePath`),
 *     with each of its names made safe as a leaf name is.
 */

import { getProjectDocumentStore, getProjectDocumentStoreToRead, resolveProjectUploadTarget, writeProjectFileToMountStore } from '@/lib/file-storage/project-store-bridge';
import { getRepositories } from '@/lib/repositories/factory';
import { writeStoreBlob } from '@/lib/file-storage/store-blob';
import { fakeRepositories } from '../../../helpers/fake-repositories';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/file-storage/store-blob', () => ({ writeStoreBlob: jest.fn() }));

const STORE = { id: 'mp-project', name: 'Project Files: Atlas', mountType: 'database', storeType: 'documents', enabled: true };
const SIBLING = { id: 'mp-sibling', name: 'Project Files: Reference', mountType: 'database', storeType: 'documents', enabled: true };

/** One arrangement: what the project names, and the stores that exist. */
function mockWorld(opts: { official: string | null; stores: Array<Record<string, unknown>>; linked?: string[] }) {
  const linked = opts.linked ?? opts.stores.map((s) => s.id as string);
  jest.mocked(getRepositories).mockReturnValue({
    projectDocMountLinks: { findByProjectId: jest.fn(async () => linked.map((mountPointId) => ({ mountPointId }))) },
    docMountPoints: { findById: jest.fn(async (id: string) => opts.stores.find((s) => s.id === id) ?? null) },
    projects: { findByIdRaw: jest.fn(async () => ({ id: 'p-1', name: 'Atlas', officialMountPointId: opts.official })) },
  } as never);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWorld({ official: STORE.id, stores: [STORE] });
  jest.mocked(writeStoreBlob).mockResolvedValue({ storageKey: 'mount-blob:mp-project:b-1' } as never);
});

describe('getProjectDocumentStore', () => {
  it('finds the store the project names', async () => {
    await expect(getProjectDocumentStore('p-1')).resolves.toEqual({ mountPointId: STORE.id, mountPointName: STORE.name });
  });
  it('rejects when the project cannot be read: that is not "it has no store"', async () => {
    const repos = fakeRepositories();
    repos.failReads('projects', 'findByIdRaw');
    jest.mocked(getRepositories).mockReturnValue(repos.container);

    await expect(getProjectDocumentStore('p-1')).rejects.toMatchObject({ code: 'READ_FAILED' });
  });
});

// #425: the bridge and the doc tools' `project` scope ask one resolver, so an
// upload never goes to a sibling of the store the project names.
describe('resolveProjectUploadTarget', () => {
  const upload = () =>
    writeProjectFileToMountStore({ projectId: 'p-1', filename: 'notes.pdf', content: Buffer.from('x'), contentType: 'application/pdf' });

  it('sends an upload to the official store, not a sibling with the heal name', async () => {
    const renamed = { ...STORE, name: 'Novel Bible' };
    mockWorld({ official: renamed.id, stores: [SIBLING, renamed] });

    await upload();

    expect(writeStoreBlob).toHaveBeenCalledWith(expect.objectContaining({ mountPointId: renamed.id }));
  });

  it('refuses, naming the store, when the official store is folder-backed, though a database store is linked', async () => {
    const folder = { ...STORE, name: 'Novel Folder', mountType: 'filesystem' };
    mockWorld({ official: folder.id, stores: [folder, SIBLING] });

    await expect(resolveProjectUploadTarget('p-1')).resolves.toEqual({
      ok: false,
      reason: expect.stringContaining('"Novel Folder" is a folder on disk'),
    });
    await expect(upload()).rejects.toThrow('"Novel Folder"');
    await expect(getProjectDocumentStore('p-1')).resolves.toBeNull();
    expect(writeStoreBlob).not.toHaveBeenCalled();
  });

  it('refuses, naming the store, when the official store is frozen; what only reads it finds it', async () => {
    mockWorld({ official: STORE.id, stores: [{ ...STORE, enabled: false }, SIBLING] });

    await expect(upload()).rejects.toThrow('"Project Files: Atlas" is frozen');
    expect(writeStoreBlob).not.toHaveBeenCalled();
    await expect(getProjectDocumentStore('p-1')).resolves.toBeNull();
    await expect(getProjectDocumentStoreToRead('p-1')).resolves.toEqual({ mountPointId: STORE.id, mountPointName: STORE.name });
  });

  it('refuses when the official store row is gone', async () => {
    mockWorld({ official: 'mp-gone', stores: [SIBLING] });

    await expect(upload()).rejects.toThrow('mp-gone');
    expect(writeStoreBlob).not.toHaveBeenCalled();
  });

  it('picks among the links only for a project that names no official store', async () => {
    mockWorld({ official: null, stores: [{ ...SIBLING, id: 'mp-off', enabled: false }, SIBLING] });

    await expect(resolveProjectUploadTarget('p-1')).resolves.toEqual({
      ok: true,
      target: { mountPointId: SIBLING.id, mountPointName: SIBLING.name },
    });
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

  it('asks for a plain SVG to be kept as a document (#1014)', async () => {
    await write();
    expect(writeStoreBlob).toHaveBeenCalledWith(expect.objectContaining({ svgAsDocument: true }));
  });

  it('refuses a folder that climbs out of the store', async () => {
    await expect(write('../elsewhere')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    expect(writeStoreBlob).not.toHaveBeenCalled();
  });
});
