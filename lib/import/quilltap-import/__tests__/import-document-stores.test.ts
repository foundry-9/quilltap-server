/**
 * Bug 11 — `.qtap` import overwrite must handle store identity correctly:
 *  1. an overwrite replaces the folders too (in the integration suite),
 *  2. the target store is matched by *id*, not name (a renamed store is not
 *     silently redirected onto an unrelated store that inherited the old name),
 *  3. a create preserves the archive's store id (so a re-import is recognised).
 *
 * The mount-point identity logic is exercised directly with mocked repos.
 */

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

const globalRepos = {
  docMountPoints: {
    findAll: jest.fn(),
    updateSettingsUnlessConverting: jest.fn(),
    create: jest.fn(),
    findById: jest.fn(),
    refreshStats: jest.fn(),
  },
  docMountBlobs: {
    create: jest.fn(),
    updateExtractedText: jest.fn(),
  },
  docMountFolders: { create: jest.fn(), findByMountPointId: jest.fn(async () => []) },
  docMountFileLinks: { linkDocumentContent: jest.fn(), bindLinkGroup: jest.fn(), findByMountPointId: jest.fn(async () => []) },
};

// How an overwritten store is built and swapped in is in
// `store-overwrite-failed.integration.test.ts`.
const mockBegin = jest.fn(async (_forName: string) => 'built-store');
const mockSwap = jest.fn();
jest.mock('@/lib/mount-index/store-builds', () => ({
  beginStoreBuild: (forName: string) => mockBegin(forName), dropStoreBuild: jest.fn(), forgetStoreBuild: jest.fn(),
}));
jest.mock('@/lib/mount-index/swap-store', () => ({
  readStoreToOverwrite: () => 'as-read', swapStoreContents: (...args: unknown[]) => mockSwap(...args), 
  StoreSwapRefusedError: class extends Error { constructor(readonly mountPointId: string, readonly refusal: string) { super(refusal); } },
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => globalRepos),
}));

const mockConvertWritten = jest.fn();
jest.mock('@/lib/mount-index/svg-blob-conversion', () => ({
  ...jest.requireActual('@/lib/mount-index/svg-blob-conversion'),
  convertWrittenSvgBlobs: (...args: unknown[]) => mockConvertWritten(...args),
}));

import { importDocumentStores } from '../import-document-stores';
import type { ExportedDocumentStore } from '@/lib/export/types';
import type { ImportOptions, IdMappingState } from '../types';

function makeIdMaps(): IdMappingState {
  return {
    tags: new Map(), characters: new Map(), chats: new Map(),
    connectionProfiles: new Map(), imageProfiles: new Map(), embeddingProfiles: new Map(),
    roleplayTemplates: new Map(), projects: new Map(), groups: new Map(),
    mountPoints: new Map(), storedFiles: new Map(),
    characterVaultMounts: new Map(), skippedCharacterVaults: new Set(),
    preserveIdsSkips: new Set(),
    wardrobeItems: new Map(),
    messages: new Map(),
    writtenChats: new Set(),
    sceneCloses: new Map(),
    writtenRows: new Set(),
  };
}

function store(overrides: Partial<ExportedDocumentStore> = {}): ExportedDocumentStore {
  return {
    id: 'store-X',
    name: 'Lore',
    basePath: '',
    mountType: 'database',
    storeType: 'documents',
    includePatterns: [],
    excludePatterns: [],
    enabled: true,
    ...overrides,
  };
}

const opts = (conflictStrategy: 'skip' | 'overwrite' | 'duplicate'): ImportOptions =>
  ({ conflictStrategy } as ImportOptions);

const run = (mountPoints: ExportedDocumentStore[], options: ImportOptions, idMaps: IdMappingState) =>
  importDocumentStores(mountPoints, [], [], [], [], options, {} as never, idMaps, []);

beforeEach(() => {
  jest.clearAllMocks();
  globalRepos.docMountPoints.findById.mockImplementation(
    async (id: string) => (await globalRepos.docMountPoints.findAll()).find((mp: { id: string }) => mp.id === id) ?? null,
  );
  globalRepos.docMountPoints.updateSettingsUnlessConverting.mockResolvedValue(true);
  globalRepos.docMountPoints.create.mockImplementation(async (data, options) => ({
    id: options?.id ?? 'freshly-minted-id',
    ...data,
  }));
  mockConvertWritten.mockResolvedValue({ converted: 0, failed: 0 });
  let folderSeq = 0;
  globalRepos.docMountFolders.create.mockImplementation(async (data: any, options?: { id?: string }) => ({
    id: options?.id ?? `fresh-folder-${++folderSeq}`,
    ...data,
  }));
  globalRepos.docMountFileLinks.linkDocumentContent.mockImplementation(async (input: any) => ({
    link: { id: input.linkId ?? 'fresh-link-id' },
    file: { id: input.fileId ?? 'fresh-file-id' },
    documentId: input.documentId ?? 'fresh-document-id',
    groupSiblings: [],
  }));
  globalRepos.docMountFileLinks.bindLinkGroup.mockResolvedValue(undefined);
  globalRepos.docMountBlobs.create.mockImplementation(async (input: any) => ({
    id: input.blobId ?? 'fresh-blob-id',
    linkId: input.linkId ?? 'fresh-blob-link-id',
    fileId: input.fileId ?? 'fresh-blob-file-id',
  }));
  globalRepos.docMountBlobs.updateExtractedText.mockResolvedValue(undefined);
});

it('preserves the archive store id on create (fix 3)', async () => {
  globalRepos.docMountPoints.findAll.mockResolvedValue([]);
  const idMaps = makeIdMaps();

  const counts = await run([store({ id: 'store-X', name: 'Lore' })], opts('overwrite'), idMaps);

  expect(globalRepos.docMountPoints.create).toHaveBeenCalledTimes(1);
  const [, createOptions] = globalRepos.docMountPoints.create.mock.calls[0];
  expect(createOptions).toEqual({ id: 'store-X' });
  expect(idMaps.mountPoints.get('store-X')).toBe('store-X');
  expect(counts.mountPoints).toBe(1);
});

it('overwrites the store matched by id — even after an in-app rename — under that id (fix 2)', async () => {
  // The store was renamed in-app: same id, different name than the archive.
  globalRepos.docMountPoints.findAll.mockResolvedValue([
    { id: 'store-X', name: 'NewName', mountType: 'database', storeType: 'documents', enabled: true },
  ]);
  const idMaps = makeIdMaps();

  await run([store({ id: 'store-X', name: 'Lore' })], opts('overwrite'), idMaps);

  // Matched by id → the renamed store takes what was built, not a stranger.
  expect(mockBegin).toHaveBeenCalledWith('NewName');
  expect(mockSwap).toHaveBeenCalledWith('store-X', 'built-store', expect.objectContaining({ name: 'Lore' }), 'as-read');
  expect(globalRepos.docMountPoints.create).not.toHaveBeenCalled();
  expect(idMaps.mountPoints.get('store-X')).toBe('store-X');
});

it('does NOT redirect an overwrite onto an unrelated store that inherited the old name (fix 2)', async () => {
  // A different store (id Y) now holds the name the archive's store (id X) once had.
  globalRepos.docMountPoints.findAll.mockResolvedValue([
    { id: 'store-Y', name: 'Lore', mountType: 'database', storeType: 'documents' },
  ]);
  const idMaps = makeIdMaps();

  await run([store({ id: 'store-X', name: 'Lore' })], opts('overwrite'), idMaps);

  // Store Y is untouched; the archive's store is created fresh (id preserved).
  expect(globalRepos.docMountPoints.updateSettingsUnlessConverting).not.toHaveBeenCalled();
  expect(globalRepos.docMountPoints.create).toHaveBeenCalledTimes(1);
  const [createData, createOptions] = globalRepos.docMountPoints.create.mock.calls[0];
  expect(createOptions).toEqual({ id: 'store-X' });
  // Name is unique-ified against the taken 'Lore'.
  expect(createData.name).not.toBe('Lore');
});

// ============================================================================
// F4 — preserveIds reaches vault internals (folders, documents, blobs)
// ============================================================================

const folderRec = (over: Record<string, unknown> = {}) => ({
  id: 'folder-mail',
  mountPointId: 'store-X',
  parentId: null,
  name: 'Mail',
  path: 'Mail',
  ...over,
});

const docRec = (over: Record<string, unknown> = {}) => ({
  mountPointId: 'store-X',
  relativePath: 'Mail/letter.md',
  fileName: 'letter.md',
  fileType: 'markdown' as const,
  content: 'Dear reader,',
  contentSha256: 'sha-doc-1',
  plainTextLength: 12,
  lastModified: '2026-08-10T00:00:00.000Z',
  folderId: 'folder-mail',
  fileId: 'file-1',
  linkId: 'link-1',
  ...over,
});

const blobRec = (over: Record<string, unknown> = {}) => ({
  mountPointId: 'store-X',
  relativePath: 'photos/portrait.webp',
  originalFileName: 'portrait.webp',
  originalMimeType: 'image/webp',
  storedMimeType: 'image/webp',
  sizeBytes: 3,
  sha256: 'sha-blob-1',
  description: '',
  fileId: 'file-2',
  linkId: 'link-2',
  blobId: 'blob-1',
  dataBase64: Buffer.from('abc').toString('base64'),
  ...over,
});

const runFull = (
  payload: { folders?: any[]; documents?: any[]; blobs?: any[] },
  options: ImportOptions,
  idMaps: IdMappingState
) =>
  importDocumentStores(
    [store()],
    payload.folders ?? [],
    payload.documents ?? [],
    payload.blobs ?? [],
    [],
    options,
    {} as never,
    idMaps,
    []
  );

describe('F4 — preserveIds reaches folders, documents and blobs', () => {
  beforeEach(() => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([]);
  });

  it('creates folders at their carried ids with verbatim parentId, and claims document/blob row ids', async () => {
    const idMaps = makeIdMaps();
    const counts = await runFull(
      {
        folders: [
          folderRec(),
          folderRec({ id: 'folder-inbox', parentId: 'folder-mail', name: 'Inbox', path: 'Mail/Inbox' }),
        ],
        documents: [docRec({ relativePath: 'Mail/Inbox/letter.md', folderId: 'folder-inbox' })],
        blobs: [blobRec()],
      },
      { conflictStrategy: 'skip', preserveIds: true } as ImportOptions,
      idMaps
    );

    // Folders land at the bundle's ids, parentId verbatim — with original
    // folder ids the source parentId is simply correct.
    expect(globalRepos.docMountFolders.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ parentId: null, path: 'Mail' }),
      { id: 'folder-mail' }
    );
    expect(globalRepos.docMountFolders.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ parentId: 'folder-mail', path: 'Mail/Inbox' }),
      { id: 'folder-inbox' }
    );

    // Documents claim their carried file/link ids and resolve their folder.
    expect(globalRepos.docMountFileLinks.linkDocumentContent).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'file-1', linkId: 'link-1', folderId: 'folder-inbox' })
    );

    // Blobs claim file/link/blob ids.
    expect(globalRepos.docMountBlobs.create).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'file-2', linkId: 'link-2', blobId: 'blob-1' })
    );

    expect(idMaps.storedFiles.get('link-1')).toBe('link-1');
    expect(idMaps.storedFiles.get('link-2')).toBe('link-2');
    expect(counts.folders).toBe(2);
    expect(counts.documents).toBe(1);
    expect(counts.blobs).toBe(1);
  });

  it('does NOT claim carried row ids without preserveIds', async () => {
    const idMaps = makeIdMaps();
    await runFull(
      { documents: [docRec()], blobs: [blobRec()] },
      opts('skip'),
      idMaps
    );

    const docInput = globalRepos.docMountFileLinks.linkDocumentContent.mock.calls[0][0] as any;
    expect(docInput.fileId).toBeUndefined();
    expect(docInput.linkId).toBeUndefined();
    const blobInput = globalRepos.docMountBlobs.create.mock.calls[0][0] as any;
    expect(blobInput.fileId).toBeUndefined();
    expect(blobInput.linkId).toBeUndefined();
    expect(blobInput.blobId).toBeUndefined();
    // Old→new link mapping still recorded for reconciliation.
    expect(idMaps.storedFiles.get('link-1')).toBe('fresh-link-id');
  });

  it('remaps folder parents and document folderIds onto the created folders without preserveIds (F4.7)', async () => {
    const idMaps = makeIdMaps();
    await runFull(
      {
        folders: [
          folderRec(),
          folderRec({ id: 'folder-inbox', parentId: 'folder-mail', name: 'Inbox', path: 'Mail/Inbox' }),
        ],
        documents: [
          docRec({ relativePath: 'Mail/Inbox/letter.md', folderId: 'folder-inbox' }),
          // A bundle that predates carried folder ids: no folderId at all —
          // the containing directory of relativePath resolves it instead.
          docRec({ relativePath: 'Mail/note.md', fileName: 'note.md', folderId: null, fileId: null, linkId: null }),
        ],
      },
      opts('skip'),
      idMaps
    );

    // Freshly-minted folder ids, parent resolved by path (not the source id).
    const [firstData, firstOptions] = globalRepos.docMountFolders.create.mock.calls[0];
    expect(firstOptions).toBeUndefined();
    expect((firstData as any).parentId).toBeNull();
    const [secondData, secondOptions] = globalRepos.docMountFolders.create.mock.calls[1];
    expect(secondOptions).toBeUndefined();
    expect((secondData as any).parentId).toBe('fresh-folder-1');

    // Document folderIds resolve to the *created* folders, not the source ids.
    const inputs = globalRepos.docMountFileLinks.linkDocumentContent.mock.calls.map((c) => c[0] as any);
    expect(inputs[0].folderId).toBe('fresh-folder-2');
    expect(inputs[1].folderId).toBe('fresh-folder-1');
  });

  it('skip-if-present: skips every record the preflight sanctioned, mapping ids to themselves', async () => {
    const idMaps = makeIdMaps();
    for (const id of ['store-X', 'folder-mail', 'link-1', 'link-2']) {
      idMaps.preserveIdsSkips.add(id);
    }

    const counts = await runFull(
      { folders: [folderRec()], documents: [docRec()], blobs: [blobRec()] },
      { conflictStrategy: 'skip', preserveIds: true } as ImportOptions,
      idMaps
    );

    // Nothing re-created: the surviving rows win.
    expect(globalRepos.docMountPoints.create).not.toHaveBeenCalled();
    expect(globalRepos.docMountFolders.create).not.toHaveBeenCalled();
    expect(globalRepos.docMountFileLinks.linkDocumentContent).not.toHaveBeenCalled();
    expect(globalRepos.docMountBlobs.create).not.toHaveBeenCalled();

    // Source → target maps resolve as identity so later phases still work.
    expect(idMaps.mountPoints.get('store-X')).toBe('store-X');
    expect(idMaps.storedFiles.get('link-1')).toBe('link-1');
    expect(idMaps.storedFiles.get('link-2')).toBe('link-2');
    expect(counts.mountPoints).toBe(0);
    expect(counts.documents).toBe(0);
    expect(counts.blobs).toBe(0);
  });

  it('skip-if-present: still imports the records that were pruned (a partial keep-set)', async () => {
    const idMaps = makeIdMaps();
    // The mount and the kept folder collide; the pruned document does not.
    idMaps.preserveIdsSkips.add('store-X');
    idMaps.preserveIdsSkips.add('folder-mail');

    await runFull(
      { folders: [folderRec()], documents: [docRec()] },
      { conflictStrategy: 'skip', preserveIds: true } as ImportOptions,
      idMaps
    );

    expect(globalRepos.docMountFolders.create).not.toHaveBeenCalled();
    // The pruned document is restored at its original ids, resolving its
    // folder to the surviving row's id.
    expect(globalRepos.docMountFileLinks.linkDocumentContent).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'file-1', linkId: 'link-1', folderId: 'folder-mail' })
    );
  });
});

it('mints a fresh id under the duplicate strategy when the archive id already exists', async () => {
  globalRepos.docMountPoints.findAll.mockResolvedValue([
    { id: 'store-X', name: 'Lore', mountType: 'database', storeType: 'documents' },
  ]);
  const idMaps = makeIdMaps();

  await run([store({ id: 'store-X', name: 'Lore' })], opts('duplicate'), idMaps);

  expect(globalRepos.docMountPoints.updateSettingsUnlessConverting).not.toHaveBeenCalled();
  const [, createOptions] = globalRepos.docMountPoints.create.mock.calls[0];
  // The archive id is taken, so create must NOT preserve it.
  expect(createOptions).toBeUndefined();
  expect(idMaps.mountPoints.get('store-X')).toBe('freshly-minted-id');
});

describe('paths a bundle carries', () => {
  beforeEach(() => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([]);
  });

  it('skips a document, a blob and a folder whose path climbs out of the store, and says so', async () => {
    const warnings: string[] = [];
    const counts = await importDocumentStores(
      [store()],
      [folderRec({ id: 'folder-bad', name: 'etc', path: '../etc' }), folderRec()],
      [docRec({ relativePath: '../../outside.md', fileName: 'outside.md' }), docRec()],
      [blobRec({ relativePath: 'photos/../../loose.webp' }), blobRec()],
      [],
      opts('skip'),
      {} as never,
      makeIdMaps(),
      warnings
    );

    expect(globalRepos.docMountFolders.create).toHaveBeenCalledTimes(1);
    expect(globalRepos.docMountFolders.create.mock.calls[0][0]).toMatchObject({ path: 'Mail' });
    expect(globalRepos.docMountFileLinks.linkDocumentContent).toHaveBeenCalledTimes(1);
    expect(globalRepos.docMountFileLinks.linkDocumentContent.mock.calls[0][0]).toMatchObject({
      relativePath: 'Mail/letter.md',
    });
    expect(globalRepos.docMountBlobs.create).toHaveBeenCalledTimes(1);
    expect(globalRepos.docMountBlobs.create.mock.calls[0][0]).toMatchObject({
      relativePath: 'photos/portrait.webp',
    });

    expect(counts.folders).toBe(1);
    expect(counts.documents).toBe(1);
    expect(counts.blobs).toBe(1);
    expect(warnings).toHaveLength(3);
    expect(warnings.join('\n')).toContain('../etc');
  });

  it('skips a record that carries no path at all', async () => {
    const warnings: string[] = [];
    const counts = await importDocumentStores(
      [store()],
      [folderRec({ path: undefined })],
      [docRec({ relativePath: null })],
      [blobRec({ relativePath: 42 })],
      [],
      opts('skip'),
      {} as never,
      makeIdMaps(),
      warnings
    );

    expect(globalRepos.docMountFolders.create).not.toHaveBeenCalled();
    expect(globalRepos.docMountFileLinks.linkDocumentContent).not.toHaveBeenCalled();
    expect(globalRepos.docMountBlobs.create).not.toHaveBeenCalled();
    expect(counts).toMatchObject({ folders: 0, documents: 0, blobs: 0 });
    expect(warnings).toHaveLength(3);
  });

  it('files every record under the store-relative form of its path', async () => {
    await runFull(
      {
        folders: [folderRec({ path: '/Mail/' })],
        documents: [docRec({ relativePath: '.\\Mail\\\\letter.md' })],
        blobs: [blobRec({ relativePath: '/photos//portrait.webp' })],
      },
      opts('skip'),
      makeIdMaps()
    );

    expect(globalRepos.docMountFolders.create.mock.calls[0][0]).toMatchObject({ path: 'Mail', name: 'Mail' });
    const docInput = globalRepos.docMountFileLinks.linkDocumentContent.mock.calls[0][0] as any;
    expect(docInput.relativePath).toBe('Mail/letter.md');
    // The folder is resolved from the normalised path, so the document lands in it.
    expect(docInput.folderId).toBe('fresh-folder-1');
    expect((globalRepos.docMountBlobs.create.mock.calls[0][0] as any).relativePath).toBe('photos/portrait.webp');
  });

  it('takes the name from the path when the bundle\'s name is missing or is itself a path', async () => {
    await runFull(
      {
        folders: [
          folderRec({ name: '../../elsewhere' }),
          folderRec({ id: 'folder-inbox', name: undefined, path: 'Mail/Inbox' }),
        ],
        documents: [
          docRec({ fileName: '..\\..\\elsewhere.md' }),
          docRec({ relativePath: 'Mail/note.md', fileName: '', fileId: null, linkId: null }),
          docRec({ relativePath: 'Mail/kept.md', fileName: 'A display name.md', fileId: null, linkId: null }),
        ],
      },
      opts('skip'),
      makeIdMaps()
    );

    const folderNames = globalRepos.docMountFolders.create.mock.calls.map((c) => (c[0] as any).name);
    expect(folderNames).toEqual(['Mail', 'Inbox']);
    const fileNames = globalRepos.docMountFileLinks.linkDocumentContent.mock.calls.map((c) => (c[0] as any).fileName);
    expect(fileNames).toEqual(['letter.md', 'note.md', 'A display name.md']);
  });
});

describe('host-path stores', () => {
  it('imports a filesystem store frozen, keeping its basePath for the operator to review', async () => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([]);
    const warnings: string[] = [];
    await importDocumentStores(
      [store({ id: 'fs-1', name: 'Notes', mountType: 'filesystem', basePath: '/home/someone', enabled: true })],
      [], [], [], [], opts('overwrite'), {} as never, makeIdMaps(), warnings
    );
    const [data] = globalRepos.docMountPoints.create.mock.calls[0];
    expect(data).toEqual(expect.objectContaining({ mountType: 'filesystem', basePath: '/home/someone', enabled: false }));
    expect(warnings.some((w) => w.includes('/home/someone') && w.includes('imported frozen'))).toBe(true);
  });

  it('imports an obsidian store frozen', async () => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([]);
    await run([store({ id: 'ob-1', mountType: 'obsidian', basePath: '/vault', enabled: true })], opts('skip'), makeIdMaps());
    const [data] = globalRepos.docMountPoints.create.mock.calls[0];
    expect(data.enabled).toBe(false);
  });

  it('keeps a database store enabled as archived', async () => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([]);
    await run([store({ id: 'db-1', mountType: 'database', basePath: '/ignored', enabled: true })], opts('skip'), makeIdMaps());
    const [data] = globalRepos.docMountPoints.create.mock.calls[0];
    expect(data).toEqual(expect.objectContaining({ basePath: '', enabled: true }));
  });

  it('never replaces an existing store\'s basePath or mountType on overwrite', async () => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([
      { id: 'store-X', name: 'Lore', mountType: 'database', basePath: '', storeType: 'documents', enabled: true },
    ]);
    await run([store({ id: 'store-X', mountType: 'filesystem', basePath: '/etc', enabled: true })], opts('overwrite'), makeIdMaps());
    const [, patch] = globalRepos.docMountPoints.updateSettingsUnlessConverting.mock.calls[0];
    expect(patch).not.toHaveProperty('basePath');
    expect(patch).not.toHaveProperty('mountType');
  });

  it('writes nothing of an existing host-path store that is frozen, and says so', async () => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([
      { id: 'fs-1', name: 'Notes', mountType: 'filesystem', basePath: '/mine', storeType: 'documents', enabled: false },
    ]);
    const warnings: string[] = [];
    await importDocumentStores([store({ id: 'fs-1', name: 'Notes', mountType: 'filesystem', basePath: '/theirs', enabled: true })],
      [], [], [], [], opts('overwrite'), {} as never, makeIdMaps(), warnings);
    expect(globalRepos.docMountPoints.updateSettingsUnlessConverting).not.toHaveBeenCalled();
    expect(warnings.join(' ')).toContain('"Notes" is frozen');
  });

  it('keeps an existing host-path store\'s switch on overwrite', async () => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([
      { id: 'fs-1', name: 'Notes', mountType: 'filesystem', basePath: '/mine', storeType: 'documents', enabled: true },
    ]);
    await run([store({ id: 'fs-1', name: 'Notes', mountType: 'filesystem', basePath: '/theirs', enabled: false })], opts('overwrite'), makeIdMaps());
    const [, patch] = globalRepos.docMountPoints.updateSettingsUnlessConverting.mock.calls[0];
    // Not named, so not written.
    expect(patch).not.toHaveProperty('enabled');
    expect(patch).not.toHaveProperty('basePath');
  });
});

describe('SVG blobs from before 5.0 (#1002)', () => {
  const drawing = (n: number, over: Record<string, unknown> = {}) =>
    blobRec({ relativePath: `art/map-${n}.SVG`, linkId: `link-svg-${n}`, fileId: `file-svg-${n}`, blobId: `blob-svg-${n}`, ...over });

  it('hands over the .svg links it wrote, once their records are in, and no link that was here', async () => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([]);
    const idMaps = makeIdMaps();
    idMaps.preserveIdsSkips.add('link-svg-2');

    const counts = await runFull(
      { blobs: [drawing(1, { extractedText: 'A kept picture' }), drawing(2), blobRec()] },
      { conflictStrategy: 'skip', preserveIds: true } as ImportOptions,
      idMaps,
    );

    expect(mockConvertWritten.mock.calls).toEqual([[['link-svg-1']]]);
    expect(globalRepos.docMountBlobs.updateExtractedText.mock.invocationCallOrder[0])
      .toBeLessThan(mockConvertWritten.mock.invocationCallOrder[0]);
    expect(counts.blobs).toBe(2);
  });

  it('says so when some could not be converted', async () => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([]);
    mockConvertWritten.mockResolvedValue({ converted: 0, failed: 2 });
    const warnings: string[] = [];
    await importDocumentStores([store()], [], [], [drawing(1), drawing(3)] as never, [], opts('skip'), {} as never, makeIdMaps(), warnings);
    expect(warnings).toEqual([expect.stringMatching(/^2 SVG files from an older version could not be made editable/)]);
  });
});

describe('a hard link that cannot be made again (5.1, S8.P10)', () => {
  const doc = (name: string) => ({
    mountPointId: 'store-X', relativePath: name, fileName: name, fileType: 'markdown', content: 'x', contentSha256: 'sha-x', plainTextLength: 1,
    lastModified: '2026-08-10T00:00:00.000Z', folderId: null, fileId: 'file-shared', linkId: `link-${name}`, linkGroupId: 'group-1',
  });

  it.each([
    ['a file of it has gone', () => globalRepos.docMountFileLinks.bindLinkGroup.mockResolvedValueOnce(null), /no longer in its store/],
    ['the group cannot be written', () => globalRepos.docMountFileLinks.bindLinkGroup.mockRejectedValueOnce(new Error('locked')), /separate files/],
  ])('is named, and the files are said to be separate, when %s', async (_why, arrange, reason) => {
    globalRepos.docMountPoints.findAll.mockResolvedValue([]);
    arrange();
    const warnings: string[] = [];
    const idMaps = makeIdMaps();
    const counts = await importDocumentStores(
      [store()], [], [doc('a.md'), doc('b.md')] as never, [], [], { ...opts('skip'), preserveIds: true }, {} as never, idMaps, warnings);

    expect(counts.documents).toBe(2);
    expect(warnings).toEqual([expect.stringMatching(/"b\.md" was a hard link of "a\.md".*separate files/)]);
    expect(warnings[0]).toMatch(reason);
  });
});
