/**
 * The `unique-suffix` path reservations in `store-file.ts` are process-wide
 * (docs/developer/features/complete/refactor-4-17-layering.md §5.4, §7).
 *
 * Next evaluates `store-file.ts` once per bundle: the blob upload route, the
 * item route and each file-storage bridge may hold their own copy. Two writes
 * aiming at one free path must not both take it whichever copy each goes
 * through; with a plain module-level set, each copy saw only its own
 * reservations. These tests load the module twice, as two bundles would.
 */

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});

const mockLinkBlobContent = jest.fn();
const mockResolveUniqueRelativePath = jest.fn();
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    docMountPoints: {
      findById: async (id: string) => ({ id, name: 'Store', enabled: true, conversionStatus: 'idle', mountType: 'database', basePath: '' }),
      refreshStats: async () => undefined,
    },
    docMountFileLinks: {
      findByMountPointAndPath: async () => null,
      linkBlobContent: (args: unknown) => mockLinkBlobContent(args),
      update: async () => undefined,
    },
    docMountBlobs: { updateExtractedText: async () => true },
  }),
}));
jest.mock('@/lib/file-storage/bridge-path-helpers', () => ({
  resolveUniqueRelativePath: (...args: unknown[]) => mockResolveUniqueRelativePath(...args),
}));
jest.mock('@/lib/mount-index/converters', () => ({ convertBufferToPlainText: jest.fn() }));
jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: async () => 'folder-1', assertRoomInStore: async () => undefined, assertRoomToSave: async () => undefined,
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({ emitDocumentWritten: jest.fn() }));
jest.mock('@/lib/mount-index/database-store', () => ({
  writeDatabaseDocument: jest.fn(),
  databaseDocumentExists: async () => false,
}));
jest.mock('@/lib/doc-edit/reindex-file', () => ({ reindexSingleFile: async () => undefined }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: async () => 0 }));
jest.mock('@/lib/mount-index/file-ops', () => ({
  destExists: async () => false,
  writeFsFileBytes: jest.fn(),
  resolveFsAbsolute: jest.fn(),
}));

type StoreFileModule = typeof import('@/lib/mount-index/store-file');

/** A fresh copy of the module, as a second bundle would evaluate it. */
function freshCopy(): StoreFileModule {
  let loaded: StoreFileModule | undefined;
  jest.isolateModules(() => {
    loaded = require('@/lib/mount-index/store-file') as StoreFileModule;
  });
  return loaded as StoreFileModule;
}

describe('unique-suffix reservations across bundle copies', () => {
  beforeEach(() => {
    mockLinkBlobContent.mockReset();
    mockResolveUniqueRelativePath.mockReset();
    // The database knows of no file at either path: only a reservation can
    // keep the second write off the first one's path.
    mockResolveUniqueRelativePath.mockImplementation(
      async (_mount: string, desired: string, isReserved: (p: string) => boolean) =>
        isReserved(desired) ? desired.replace(/\.webp$/, ' (2).webp') : desired,
    );
  });

  it('keeps a write through one copy off the path a write through the other copy reserved', async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const linked = { link: { id: 'link-1', fileId: 'file-1' }, file: { id: 'file-1' }, blobId: 'blob-1' };
    mockLinkBlobContent.mockImplementationOnce(async () => {
      await firstHeld;
      return linked;
    });
    mockLinkBlobContent.mockImplementation(async () => linked);

    const routeCopy = freshCopy();
    const bridgeCopy = freshCopy();
    const write = (copy: StoreFileModule) =>
      copy.storeMountFile({
        mountPointId: 'store-1',
        relativePath: 'images/portrait.webp',
        data: Buffer.from('b'),
        originalMimeType: 'image/webp',
        collisionStrategy: 'unique-suffix',
        transcodeImages: false,
        extractText: false,
        enqueueEmbedding: false,
      });

    const first = write(routeCopy);
    // Let the first write reach its (held) link call before the second starts.
    await new Promise((resolve) => setImmediate(resolve));
    const second = write(bridgeCopy);
    await new Promise((resolve) => setImmediate(resolve));
    releaseFirst();

    const [a, b] = await Promise.all([first, second]);
    expect(a.relativePath).toBe('images/portrait.webp');
    expect(b.relativePath).toBe('images/portrait (2).webp');

    // Released once linked, through either copy.
    const third = await write(bridgeCopy);
    expect(third.relativePath).toBe('images/portrait.webp');
  });
});
