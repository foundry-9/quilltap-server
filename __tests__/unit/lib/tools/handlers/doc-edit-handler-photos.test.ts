/**
 * Unit tests for keep_image / list_images / show_image / describe_image handlers.
 *
 * The pure-function builders (buildKeptImageMarkdown, parseKeptImageFrontmatter,
 * buildSlugAndFilename) are exercised under __tests__/unit/lib/photos/.
 * Here we drive the handlers end-to-end against heavily mocked repos and
 * file-storage helpers.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

// ---------------------------------------------------------------------------
// Module mocks — must be declared before importing the module under test.
// ---------------------------------------------------------------------------

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('@/lib/doc-edit', () => {
  class PathResolutionError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'PathResolutionError';
      this.code = code;
    }
  }
  return {
    resolveDocEditPath: jest.fn(),
    readFileWithMtime: jest.fn(),
    writeFileWithMtimeCheck: jest.fn(),
    getAccessibleMountPoints: jest.fn().mockResolvedValue([]),
    isTextFile: jest.fn(),
    PathResolutionError,
    findUniqueMatch: jest.fn(),
    findAllMatches: jest.fn(),
    reindexSingleFile: jest.fn().mockResolvedValue(undefined),
    parseFrontmatter: jest.requireActual('@/lib/doc-edit/markdown-parser').parseFrontmatter,
    updateFrontmatterInContent: jest.fn(),
    findHeadingSection: jest.fn(),
    readHeadingContent: jest.fn(),
    replaceHeadingContent: jest.fn(),
  };
});

jest.mock('@/lib/doc-edit/mime-registry', () => ({
  detectMimeFromExtension: jest.fn(),
  isJsonFamily: jest.fn(),
  isJsonMime: jest.fn(),
  isJsonlMime: jest.fn(),
  parseContent: jest.fn(),
  serializeContent: jest.fn(),
  validateJson: jest.fn(),
}));

jest.mock('@/lib/mount-index/database-store', () => ({
  databaseDocumentExists: jest.fn(),
  databaseFolderExists: jest.fn(),
  deleteDatabaseDocument: jest.fn(),
  moveDatabaseDocument: jest.fn(),
  createDatabaseFolder: jest.fn(),
  deleteDatabaseFolder: jest.fn(),
  moveDatabaseFolder: jest.fn(),
  listDatabaseFiles: jest.fn(),
}));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(0),
}));

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
}));

jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentWritten: jest.fn(),
}));

jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: jest.fn().mockResolvedValue('folder-photos-id'),
  assertRoomInStore: jest.fn(),
}));

jest.mock('@/lib/mount-index/blob-transcode', () => ({
  // These bytes are no picture sharp can read, so the store keeps them as given.
  transcodeToWebP: jest.fn(async (data: Buffer, mimeType: string) => ({
    data,
    storedMimeType: mimeType,
    sizeBytes: data.length,
    sha256: jest.requireActual('@/lib/utils/sha256').sha256OfBuffer(data),
  })),
  normaliseBlobRelativePath: jest.fn((relativePath: string) => relativePath),
}));

jest.mock('@/lib/file-storage/bridge-path-helpers', () => ({
  resolveUniqueRelativePath: jest.fn(async (_mountPointId: string, desired: string) => desired),
}));

jest.mock('@/lib/file-storage/character-vault-bridge', () => ({
  getCharacterVaultStore: jest.fn(),
}));

jest.mock('@/lib/photos/auto-describe-attachment', () => ({
  autoDescribeChatImageAttachment: jest.fn(),
}));

// The picture a test names (`mockGetImageById`): what a `files` row held
// becomes a link outside any album (`link-of-<id>`) and its meta (refactor
// 4.17 Phase 8 part 2: the tools read the link and its meta, never a row).
const mockGetImageById = jest.fn();

// The stored-file door, over this file's fixtures: a link by its id, else (a
// tool's uuid is text) a retired picture id through its alias to its link.
jest.mock('@/lib/files/stored-file-ref', () => ({
  resolveStoredFile: jest.fn(),
  readStoredFileBytes: jest.fn(),
}));

jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }));

jest.mock('@/lib/photos/chunk-extracted-text', () => ({
  chunkAndInsertExtractedText: jest.fn().mockResolvedValue({ chunksCreated: 2, plainTextLength: 1000 }),
}));

jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn().mockResolvedValue({
    embedding: new Float32Array([0.1, 0.2, 0.3]),
    model: 'test-model',
    dimensions: 3,
    provider: 'test',
  }),
}));

jest.mock('@/lib/mount-index/document-search', () => ({
  searchDocumentChunks: jest.fn().mockResolvedValue([]),
}));

jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianOpenAnnouncement: jest.fn(),
  postLibrarianDeleteAnnouncement: jest.fn(),
  postLibrarianFolderCreatedAnnouncement: jest.fn(),
  postLibrarianFolderDeletedAnnouncement: jest.fn(),
  postLibrarianWriteAnnouncement: jest.fn(),
  postLibrarianMoveAnnouncement: jest.fn(),
  postLibrarianCopyAnnouncement: jest.fn(),
  postLibrarianBlobWriteAnnouncement: jest.fn(),
  contentHiddenFromCharacters: jest.fn(() => false),
  documentHiddenFromCharacters: jest.fn(async () => false),
}));

/** The link a picture row's bytes are held by, outside any album. */
function heldLinkOf(row: Record<string, unknown>) {
  return buildLink({
    id: `link-of-${row.id}`,
    mountPointId: 'mp-lantern',
    relativePath: `tool/${row.originalFilename ?? 'generated.webp'}`,
    fileName: row.originalFilename ?? 'generated.webp',
    originalFileName: row.originalFilename ?? 'generated.webp',
    originalMimeType: row.mimeType ?? 'image/webp',
    description: row.description ?? null,
    extractedText: null,
    sha256: row.sha256 ?? 'a'.repeat(64),
  });
}

/** The meta a picture row's link carries (what the row held). */
function metaOf(row: Record<string, unknown>) {
  return {
    linkId: `link-of-${row.id}`,
    category: row.category ?? 'IMAGE',
    source: row.source ?? 'GENERATED',
    width: row.width ?? null,
    height: row.height ?? null,
    generationPrompt: row.generationPrompt ?? null,
    generationRevisedPrompt: row.generationRevisedPrompt ?? null,
    generationModel: row.generationModel ?? null,
    tags: [],
  };
}

/** Meta for links a test names directly (an album link), beside the picture's. */
const mockExtraMeta = new Map<string, Record<string, unknown>>();

const mockRepos = {
  docMountLinkMeta: {
    findByLinkIds: jest.fn(async (ids: string[]) => {
      const out = new Map<string, unknown>();
      for (const id of ids) {
        if (mockExtraMeta.has(id)) out.set(id, mockExtraMeta.get(id));
        else if (id.startsWith('link-of-')) {
          const row = await mockGetImageById(id.slice('link-of-'.length));
          if (row) out.set(id, metaOf(row));
        }
      }
      return out;
    }),
  },
  chats: { findById: jest.fn().mockResolvedValue(null) },
  disguiseTimeline: { findByChatId: jest.fn(async () => []) },
  characters: { findById: jest.fn(), findHoldersOfStores: async () => [] },
  docMountPoints: { findById: jest.fn(), refreshStats: jest.fn().mockResolvedValue(undefined) },
  docMountFileLinks: {
    linkBlobContent: jest.fn(),
    deleteWithGC: jest.fn(),
    findByMountPointId: jest.fn().mockResolvedValue([]),
    findByMountPointAndPath: jest.fn(),
    findByIdWithContent: jest.fn(),
    findByIdsWithContent: jest.fn(async (ids: string[]) => {
      const out: unknown[] = [];
      for (const id of ids) {
        const direct = await mockRepos.docMountFileLinks.findByIdWithContent(id);
        if (direct) { out.push(direct); continue; }
        if (id.startsWith('link-of-')) {
          const row = await mockGetImageById(id.slice('link-of-'.length));
          if (row) out.push(heldLinkOf(row));
        }
      }
      return out;
    }),
    // Every link to some bytes: the picture's held link, and any album link a test sets.
    findBySha256: jest.fn(async (): Promise<unknown[]> => []),
  },
  docMountChunks: { deleteByLinkId: jest.fn(), bulkInsert: jest.fn() },
  projectDocMountLinks: { findByProjectId: jest.fn().mockResolvedValue([]) },
};

jest.mock('@/lib/database/repositories', () => ({
  getRepositories: jest.fn(() => mockRepos),
}));

// The handler imports `getRepositories` from the factory, not the raw module.
// Mock the factory directly so the proxy-routing branch can't sneak past the
// raw-module mock and hit a real repository.
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => mockRepos),
}));

import { executeDocEditTool, DOC_EDIT_TOOL_NAMES } from '@/lib/tools/handlers/doc-edit-handler';
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge';
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import { offeredTools } from '@/lib/tools/effects';
import { getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { autoDescribeChatImageAttachment } from '@/lib/photos/auto-describe-attachment';
import { readSourceFiles, stripComments } from '../../../../helpers/source-tree';
import { chunkAndInsertExtractedText } from '@/lib/photos/chunk-extracted-text';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { searchDocumentChunks } from '@/lib/mount-index/document-search';
import { failedRead } from '../../../../helpers/failed-read';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { readStoredFileBytes, resolveStoredFile } from '@/lib/files/stored-file-ref';

// The stored image bytes saveImageToAlbum reads back. Their real hash differs
// from the FileEntry's upload-time input sha ('a'.repeat(64)) — dedup and the
// recorded sha key off the bytes hash, not the input hash.
const IMAGE_BYTES = Buffer.from('imagebytes');
const IMAGE_BYTES_SHA = sha256OfBuffer(IMAGE_BYTES);

const mockGetCharacterVaultStore = getCharacterVaultStore as jest.MockedFunction<typeof getCharacterVaultStore>;
const mockAutoDescribe = autoDescribeChatImageAttachment as jest.MockedFunction<typeof autoDescribeChatImageAttachment>;
const mockReadBytes = readStoredFileBytes as jest.Mock;
const mockChunkAndInsert = chunkAndInsertExtractedText as jest.MockedFunction<typeof chunkAndInsertExtractedText>;
const mockEnqueueEmbedding = enqueueEmbeddingJobsForMountPoint as jest.MockedFunction<typeof enqueueEmbeddingJobsForMountPoint>;
const mockSearchDocChunks = searchDocumentChunks as jest.MockedFunction<typeof searchDocumentChunks>;

const baseContext = { userId: 'user-1', chatId: 'chat-1', characterId: 'char-friday', offer: offeredTools(['show_image', 'keep_image', 'describe_image']) };

const fridayCharacter = {
  id: 'char-friday',
  name: 'Friday',
  characterDocumentMountPointId: 'mp-friday',
  systemTransparency: true,
};

const fridayVault = { mountPointId: 'mp-friday', mountPointName: "Friday's Vault" };

function buildFileEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'img-uuid-1',
    userId: 'user-1',
    sha256: 'a'.repeat(64),
    originalFilename: 'generated.webp',
    mimeType: 'image/webp',
    size: 1234,
    width: 1024,
    height: 1024,
    linkedTo: [],
    source: 'GENERATED' as const,
    category: 'IMAGE' as const,
    generationPrompt: 'A glass-roofed sunroom at dusk',
    generationRevisedPrompt: null,
    generationModel: 'grok-image-v2',
    description: null,
    tags: [],
    storageKey: 'local:image/img-uuid-1.webp',
    fileStatus: 'ok' as const,
    createdAt: '2026-05-14T07:21:00.000Z',
    updatedAt: '2026-05-14T07:21:00.000Z',
    ...overrides,
  };
}

function buildLink(overrides: Record<string, unknown> = {}) {
  return {
    id: 'link-1',
    fileId: 'file-row-1',
    mountPointId: 'mp-friday',
    relativePath: 'photos/2026-05-14T07-22-33.000Z-the-night-we-built-the-sunroom.webp',
    fileName: '2026-05-14T07-22-33.000Z-the-night-we-built-the-sunroom.webp',
    folderId: 'folder-photos-id',
    originalFileName: 'generated.webp',
    originalMimeType: 'image/webp',
    description: 'the night we built the sunroom',
    descriptionUpdatedAt: '2026-05-14T07:22:33.000Z',
    conversionStatus: 'skipped' as const,
    conversionError: null,
    plainTextLength: 1000,
    extractedText:
      '---\ntags:\n  - covenant\n  - sunroom\nlinkedBy: Friday\nlinkedById: char-friday\ngenerationModel: grok-image-v2\n---\n\n## Original prompt\n\nA glass-roofed sunroom at dusk\n\nFriday saved this image at 2026-05-14T07:22:33.000Z with this caption: the night we built the sunroom\n',
    extractedTextSha256: 'b'.repeat(64),
    extractionStatus: 'converted' as const,
    extractionError: null,
    chunkCount: 2,
    lastModified: '2026-05-14T07:22:33.000Z',
    createdAt: '2026-05-14T07:22:33.000Z',
    updatedAt: '2026-05-14T07:22:33.000Z',
    sha256: 'a'.repeat(64),
    fileSizeBytes: 1234,
    fileType: 'blob' as const,
    source: 'database' as const,
    ...overrides,
  };
}

describe('photo album handlers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetImageById.mockReset();
    mockExtraMeta.clear();
    mockRepos.docMountFileLinks.findBySha256.mockResolvedValue([]);
    // No link by id unless a test sets one (clearAllMocks keeps implementations).
    mockRepos.docMountFileLinks.findByIdWithContent.mockReset();
    mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(null);
    (resolveStoredFile as jest.Mock).mockImplementation(async (id: string) => {
      const link = await mockRepos.docMountFileLinks.findByIdWithContent(id);
      if (link) return { linkId: link.id, link, via: 'link' };
      const row = await mockGetImageById(id);
      if (!row) return null;
      const held = heldLinkOf(row);
      return { linkId: held.id, link: held, via: 'alias' };
    });
    mockGetCharacterVaultStore.mockResolvedValue(fridayVault);
    mockRepos.characters.findById.mockImplementation(async (id: string) =>
      id === 'char-friday' ? fridayCharacter : null
    );
    // saveImageToAlbum reads the mount point row to label the result; return
    // Friday's vault for its mount-point id.
    mockRepos.docMountPoints.findById.mockImplementation(async (id: string) =>
      id === 'mp-friday'
        ? { id: 'mp-friday', name: "Friday's Vault", mountType: 'database', storeType: 'character', enabled: true }
        : null
    );
    mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([]);
    mockRepos.docMountFileLinks.linkBlobContent.mockImplementation(async (input: { relativePath: string; sha256: string }) => ({
      link: buildLink({ relativePath: input.relativePath, sha256: input.sha256 }),
      file: { id: 'file-row-1', sha256: 'a'.repeat(64), fileSizeBytes: 1234, fileType: 'blob', source: 'database' },
      blobId: 'blob-1',
    }));
    mockReadBytes.mockResolvedValue({ bytes: IMAGE_BYTES });
  });

  it('registers keep_image, list_images, show_image in DOC_EDIT_TOOL_NAMES', () => {
    expect(DOC_EDIT_TOOL_NAMES.has('keep_image')).toBe(true);
    expect(DOC_EDIT_TOOL_NAMES.has('list_images')).toBe(true);
    expect(DOC_EDIT_TOOL_NAMES.has('show_image')).toBe(true);
  });

  describe('keep_image', () => {
    it('happy path: links blob, chunks extractedText, returns SavedImage', async () => {
      mockGetImageById.mockResolvedValue(buildFileEntry());

      const result = await executeDocEditTool(
        'keep_image',
        { uuid: 'img-uuid-1', caption: 'the night we built the sunroom', tags: ['covenant', 'sunroom'] },
        baseContext
      );

      expect(result.success).toBe(true);
      expect(mockRepos.docMountFileLinks.linkBlobContent).toHaveBeenCalledTimes(1);
      const linkArgs = mockRepos.docMountFileLinks.linkBlobContent.mock.calls[0][0];
      expect(linkArgs.mountPointId).toBe('mp-friday');
      expect(linkArgs.relativePath).toMatch(/^photos\//);
      expect(linkArgs.sha256).toBe(IMAGE_BYTES_SHA);
      expect(linkArgs.extractedText).toContain('## Original prompt');
      expect(linkArgs.extractedText).toContain('Friday saved this image at');
      expect(linkArgs.extractedText).toContain('the night we built the sunroom');
      expect(linkArgs.extractionStatus).toBe('converted');
      expect(mockChunkAndInsert).toHaveBeenCalledTimes(1);
      expect(mockChunkAndInsert).toHaveBeenCalledWith(expect.objectContaining({
        mountPointId: 'mp-friday',
        relativePath: linkArgs.relativePath,
      }));
      expect(mockEnqueueEmbedding).toHaveBeenCalledWith('mp-friday');
      const out = (result.result ?? {}) as Record<string, unknown>;
      expect(out.success).toBe(true);
      expect(out.file_id).toBe('img-uuid-1');
      expect(out.relative_path).toMatch(/^photos\//);
      // The provenance came from the link's meta; no files row read or written.
      expect(linkArgs.extractedText).toContain('A glass-roofed sunroom at dusk');
    });

    describe('in the job child (an autonomous room, #1072)', () => {
      beforeEach(() => {
        process.env.QUILLTAP_JOB_CHILD = '1';
        mockGetImageById.mockResolvedValue(buildFileEntry());
      });
      afterEach(() => {
        delete process.env.QUILLTAP_JOB_CHILD;
        expect(mockRepos.docMountFileLinks.linkBlobContent).not.toHaveBeenCalled();
      });

      it('reports the link the parent made', async () => {
        jest.mocked(callHost).mockResolvedValueOnce({
          ok: true,
          saved: {
            mountPointName: "Friday's Vault", relativePath: 'photos/sunroom.webp', linkId: 'real-link',
            keptAt: '2026-03-04T05:06:07.008Z', fileId: 'img-uuid-1', sha256: IMAGE_BYTES_SHA,
          },
        });
        const result = await executeDocEditTool('keep_image', { uuid: 'img-uuid-1' }, baseContext);
        expect(callHost).toHaveBeenCalledWith('saveImageToAlbum', expect.objectContaining({ mountPointId: 'mp-friday', fileId: 'img-uuid-1' }));
        expect(result).toMatchObject({ success: true, result: { link_id: 'real-link', relative_path: 'photos/sunroom.webp' } });
      });

      it('says the picture is already kept when the parent answers so', async () => {
        jest.mocked(callHost).mockResolvedValueOnce({
          ok: false, code: 'ALREADY_SAVED', message: 'Image already saved',
          existingRelativePath: 'photos/old.webp', existingCreatedAt: '2026-03-01T00:00:00.000Z',
        });
        const result = await executeDocEditTool('keep_image', { uuid: 'img-uuid-1' }, baseContext);
        expect(result).toMatchObject({
          success: false,
          error: 'Image already kept by Friday on 2026-03-01T00:00:00.000Z as photos/old.webp',
        });
      });
    });

    it('rejects when image is not found', async () => {
      mockGetImageById.mockResolvedValue(null);
      const result = await executeDocEditTool('keep_image', { uuid: 'missing' }, baseContext);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Image not found/);
    });

    it('rejects non-image files', async () => {
      mockGetImageById.mockResolvedValue(buildFileEntry({ category: 'DOCUMENT' }));
      const result = await executeDocEditTool('keep_image', { uuid: 'img-uuid-1' }, baseContext);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not an image/);
    });

    it('rejects when the character has no vault', async () => {
      mockGetImageById.mockResolvedValue(buildFileEntry());
      mockGetCharacterVaultStore.mockResolvedValue(null);
      const result = await executeDocEditTool('keep_image', { uuid: 'img-uuid-1' }, baseContext);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/no database-backed character vault/i);
    });

    it('rejects re-keep when an existing photos/ link shares the sha', async () => {
      mockGetImageById.mockResolvedValue(buildFileEntry());
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([
        buildLink({
          relativePath: 'photos/old.webp',
          sha256: IMAGE_BYTES_SHA,
          createdAt: '2026-05-13T00:00:00.000Z',
        }),
      ]);
      const result = await executeDocEditTool('keep_image', { uuid: 'img-uuid-1' }, baseContext);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/already kept by Friday/);
      expect(mockRepos.docMountFileLinks.linkBlobContent).not.toHaveBeenCalled();
    });

    it('rejects when context has no characterId', async () => {
      mockGetImageById.mockResolvedValue(buildFileEntry());
      const result = await executeDocEditTool(
        'keep_image',
        { uuid: 'img-uuid-1' },
        { userId: 'user-1', chatId: 'chat-1' }
      );
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/requires a character context/);
    });

    it('does not duplicate the Revised prompt when it matches the original', async () => {
      mockGetImageById.mockResolvedValue(
        buildFileEntry({ generationRevisedPrompt: 'A glass-roofed sunroom at dusk' })
      );
      await executeDocEditTool('keep_image', { uuid: 'img-uuid-1' }, baseContext);
      const md = mockRepos.docMountFileLinks.linkBlobContent.mock.calls[0][0].extractedText as string;
      expect(md.match(/## Revised prompt/g)).toBeNull();
    });
  });

  describe('list_images across shared vaults', () => {
    // Whose albums a character sees is the doc tools' rule (see
    // help/character-system-transparency.md): the READING character needs
    // system transparency on, and the chat needs Shared Vaults on. The other
    // character's own transparency plays no part.
    const amyVault = { mountPointId: 'mp-amy', mountPointName: "Amy's Vault" };
    const amyPhoto = () => buildLink({
      id: 'link-amy',
      mountPointId: 'mp-amy',
      relativePath: 'photos/2026-06-01T10-00-00.000Z-the-harbour.webp',
    });

    function arrange(opts: { reader: boolean; peer: boolean; sharedVaults: boolean }) {
      mockRepos.characters.findById.mockImplementation(async (id: string) => {
        if (id === 'char-friday') return { ...fridayCharacter, systemTransparency: opts.reader };
        if (id === 'char-amy') {
          return { id: 'char-amy', name: 'Amy', characterDocumentMountPointId: 'mp-amy', systemTransparency: opts.peer };
        }
        return null;
      });
      mockGetCharacterVaultStore.mockImplementation(async (id: string | null | undefined) =>
        (id === 'char-amy' ? amyVault : fridayVault) as never);
      mockRepos.chats.findById.mockResolvedValue({
        id: 'chat-1',
        allowCrossCharacterVaultReads: opts.sharedVaults,
        participants: [
          { characterId: 'char-friday', status: 'active' },
          { characterId: 'char-amy', status: 'active' },
        ],
      });
      mockRepos.docMountFileLinks.findByMountPointId.mockImplementation(async (mountPointId: string) =>
        mountPointId === 'mp-amy' ? [amyPhoto()] : [buildLink()]);
    }

    async function listedStores(): Promise<string[]> {
      const result = await executeDocEditTool('list_images', {}, baseContext);
      expect(result.success).toBe(true);
      return (result.result as { images: Array<{ mount_point: string }> }).images.map((i) => i.mount_point).sort();
    }

    afterEach(() => {
      mockRepos.chats.findById.mockResolvedValue(null);
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([]);
    });

    it('a transparent reader sees a present peer\'s album, whatever the peer\'s own setting', async () => {
      arrange({ reader: true, peer: false, sharedVaults: true });
      await expect(listedStores()).resolves.toEqual(["Amy's Vault", "Friday's Vault"]);
    });

    it('a reader without system transparency sees only their own album, whatever the peer\'s setting', async () => {
      arrange({ reader: false, peer: true, sharedVaults: true });
      await expect(listedStores()).resolves.toEqual(["Friday's Vault"]);
    });

    it('two transparent characters see each other\'s albums with Shared Vaults on', async () => {
      arrange({ reader: true, peer: true, sharedVaults: true });
      await expect(listedStores()).resolves.toEqual(["Amy's Vault", "Friday's Vault"]);
    });

    it('a peer whose row is damaged costs only their album, and the answer says so', async () => {
      arrange({ reader: true, peer: true, sharedVaults: true });
      const whole = mockRepos.characters.findById.getMockImplementation()!;
      mockRepos.characters.findById.mockImplementation(async (id: string) => (id === 'char-amy' ? failedRead(null) : whole(id)));

      const result = await executeDocEditTool('list_images', {}, baseContext);

      expect((result.result as { images: Array<{ mount_point: string }> }).images.map((i) => i.mount_point)).toEqual(["Friday's Vault"]);
      expect(result.formattedText).toContain('1 other album could not be read');
    });

    it('says that a query was not searched when it lists every image instead', async () => {
      arrange({ reader: true, peer: true, sharedVaults: false });
      mockSearchDocChunks.mockImplementation(() => failedRead([]));
      const result = await executeDocEditTool('list_images', { query: 'harbour' }, baseContext);
      expect(result.formattedText).toContain('The images could not be searched for "harbour"; this is every image');
    });

    it('nobody sees a peer\'s album with Shared Vaults off', async () => {
      arrange({ reader: true, peer: true, sharedVaults: false });
      await expect(listedStores()).resolves.toEqual(["Friday's Vault"]);
    });

    it('the semantic search is given the same set of vaults', async () => {
      arrange({ reader: false, peer: true, sharedVaults: true });
      mockSearchDocChunks.mockResolvedValue([]);
      await executeDocEditTool('list_images', { query: 'harbour' }, baseContext);
      expect(mockSearchDocChunks).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ mountPointIds: ['mp-friday'] }),
      );
    });
  });

  describe('list_images', () => {
    it('lists photos/ links when no query is given', async () => {
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([
        buildLink(),
        buildLink({
          id: 'link-other',
          relativePath: 'Wardrobe/outfit.md',
        }),
      ]);

      const result = await executeDocEditTool('list_images', {}, baseContext);
      expect(result.success).toBe(true);
      const payload = result.result as { images: unknown[]; total: number; has_more: boolean };
      expect(payload.images).toHaveLength(1);
      expect(payload.total).toBe(1);
      expect(payload.has_more).toBe(false);
    });

    it('filters by tag', async () => {
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([buildLink()]);
      const result = await executeDocEditTool('list_images', { tags: ['none-such'] }, baseContext);
      const payload = result.result as { images: unknown[] };
      expect(payload.images).toHaveLength(0);
    });

    it('filters by saved_by (character name)', async () => {
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([buildLink()]);
      const result = await executeDocEditTool('list_images', { saved_by: 'Amy' }, baseContext);
      const payload = result.result as { images: unknown[] };
      expect(payload.images).toHaveLength(0);
    });

    it('runs semantic search when query is set, then dedupes by album path', async () => {
      mockSearchDocChunks.mockResolvedValue([
        {
          chunkId: 'c1',
          mountPointId: 'mp-friday',
          mountPointName: "Friday's Vault",
          fileId: 'file-row-1',
          fileName: 'pic.webp',
          relativePath: 'photos/pic.webp',
          chunkIndex: 0,
          headingContext: 'Original prompt',
          content: 'sunroom...',
          score: 0.82,
        },
        {
          chunkId: 'c2',
          mountPointId: 'mp-friday',
          mountPointName: "Friday's Vault",
          fileId: 'file-row-1',
          fileName: 'pic.webp',
          relativePath: 'photos/pic.webp',
          chunkIndex: 1,
          headingContext: null,
          content: 'sunroom continued...',
          score: 0.75,
        },
      ]);
      mockRepos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(buildLink({ relativePath: 'photos/pic.webp' }));

      const result = await executeDocEditTool('list_images', { query: 'sunroom dusk' }, baseContext);
      expect(result.success).toBe(true);
      const payload = result.result as { images: Array<Record<string, unknown>>; total: number };
      expect(payload.total).toBe(1);
      expect(payload.images[0].relevance_score).toBeCloseTo(0.82, 2);
    });

    it('a deleted copy does not hide the kept copy of the same stored file from a search (#1106)', async () => {
      const hit = (relativePath: string, score: number) => ({
        chunkId: relativePath, mountPointId: 'mp-friday', mountPointName: "Friday's Vault", fileId: 'file-row-1',
        fileName: 'pic.webp', relativePath, chunkIndex: 0, headingContext: null, content: 'sunroom...', score,
      });
      mockSearchDocChunks.mockResolvedValue([hit('photos/old.webp', 0.9), hit('photos/new.webp', 0.7)]);
      mockRepos.docMountFileLinks.findByMountPointAndPath.mockImplementation(async (_store: string, relativePath: string) =>
        relativePath === 'photos/new.webp' ? buildLink({ id: 'link-new', relativePath }) : null);

      const result = await executeDocEditTool('list_images', { query: 'sunroom dusk' }, baseContext);
      const payload = result.result as { images: Array<Record<string, unknown>>; total: number };
      expect(payload.images.map((image) => image.uuid)).toEqual(['link-new']);
      expect(payload.total).toBe(1);
    });
  });

  describe.each(['show_image', 'describe_image'])('%s, when the picture cannot be looked up', (tool) => {
    it('answers an error, and not that there is no such picture', async () => {
      (resolveStoredFile as jest.Mock).mockImplementationOnce(() => failedRead(null));
      const result = await executeDocEditTool(tool, { uuid: 'link-1' }, baseContext);
      expect(result).toMatchObject({ success: false, error: expect.any(String) });
      expect(result.error).not.toMatch(/No (kept )?image found/);
    });
  });

  describe.each([['list_images', {}], ['show_image', { uuid: 'link-1' }]])('the caption in the text %s answers', (tool, input) => {
    const said = async (caption: string) => {
      const kept = buildLink({ extractedText: `---\nlinkedBy: Friday\n---\n\nFriday saved this image at 2026-05-14T07:22:33.000Z with this caption: ${caption}\n` });
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([kept]);
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(kept);
      const result = await executeDocEditTool(tool, input, baseContext);
      expect(result.success).toBe(true);
      return result.formattedText!;
    };

    it('is one line, however many it has', async () => {
      const text = await said('First light\n\n- brass\n- copper');
      expect(text).toContain('First light - brass - copper');
      expect(text).not.toContain('\n');
    });

    it('is cut at 400 characters', async () => {
      const text = await said('word '.repeat(400));
      expect(text).toContain('word word');
      expect(text.match(/word/g)!.length).toBeLessThanOrEqual(80);
    });
  });

  describe('show_image', () => {
    it('attaches by link id when the link lives in the caller vault', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(buildLink());
      const result = await executeDocEditTool('show_image', { uuid: 'link-1' }, baseContext);
      expect(result.success).toBe(true);
      expect(Array.isArray(result.result)).toBe(true);
      const descriptors = result.result as Array<Record<string, unknown>>;
      expect(descriptors).toHaveLength(1);
      expect(descriptors[0].id).toBe('link-1');
      expect(descriptors[0].filepath).toMatch(/\/api\/v1\/mount-points\/mp-friday\/blobs\/photos\//);
      expect(descriptors[0].sha256).toBe('a'.repeat(64));
    });

    it('reads the kept picture\'s dimensions from link meta, not a files row', async () => {
      const kept = buildLink();
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(kept);
      mockRepos.docMountFileLinks.findBySha256.mockResolvedValue([kept]);
      mockExtraMeta.set('link-1', { linkId: 'link-1', category: 'IMAGE', source: 'GENERATED', width: 832, height: 1216, tags: [] });
      const result = await executeDocEditTool('show_image', { uuid: 'link-1' }, baseContext);
      const descriptors = result.result as Array<Record<string, unknown>>;
      expect(descriptors[0]).toMatchObject({ width: 832, height: 1216 });
    });

    it('falls back to image-v2 uuid when no link by that id exists', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(null);
      mockGetImageById.mockResolvedValue(buildFileEntry());
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([buildLink()]);
      // The second findByIdWithContent inside the fallback resolves to the link.
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValueOnce(null);
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValueOnce(buildLink());

      const result = await executeDocEditTool('show_image', { uuid: 'img-uuid-1' }, baseContext);
      expect(result.success).toBe(true);
      const descriptors = result.result as Array<Record<string, unknown>>;
      expect(descriptors[0].id).toBe('link-1');
    });

    it('refuses when the image-v2 uuid has no matching photos/ link in the caller vault', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(null);
      mockGetImageById.mockResolvedValue(buildFileEntry());
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([]);

      const result = await executeDocEditTool('show_image', { uuid: 'img-uuid-1' }, baseContext);
      expect(result.success).toBe(false);
      // Bug 92: the error must redirect a model that wanted to LOOK at the
      // image, not just repeat the filing instruction it already misread.
      expect(result.error).toMatch(/keep_image/);
      expect(result.error).toMatch(/describe_image/);
    });

    it('finds nothing for a legacy files row no store holds (Phase 5: no row fallback)', async () => {
      (resolveStoredFile as jest.Mock).mockResolvedValueOnce(null);

      const result = await executeDocEditTool('show_image', { uuid: 'disk-file-1' }, baseContext);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/No kept image found for uuid disk-file-1/);
    });

    it('refuses cross-vault link ids', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(
        buildLink({ mountPointId: 'mp-someone-else' })
      );
      const result = await executeDocEditTool('show_image', { uuid: 'link-1' }, baseContext);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/another character/);
    });

    it('shows a picture outside the album through its kept copy, found by its bytes', async () => {
      // A generate_image result is a link id from 4.17, outside any album.
      mockRepos.docMountFileLinks.findByIdWithContent
        .mockResolvedValueOnce(buildLink({ id: 'link-tool', mountPointId: 'mp-lantern', relativePath: 'tool/generated.webp' }))
        .mockResolvedValueOnce(buildLink());
      mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([buildLink()]);

      const result = await executeDocEditTool('show_image', { uuid: 'link-tool' }, baseContext);
      expect(result.success).toBe(true);
      expect((result.result as Array<Record<string, unknown>>)[0].id).toBe('link-1');
    });

    describe('after the copy was deleted earlier in an autonomous turn (#1100)', () => {
      const deleted = buildLink({ id: 'link-old', relativePath: 'photos/old.webp' });
      const keptAgain = buildLink({ id: 'link-new', relativePath: 'photos/new.webp' });
      const outside = buildLink({ id: 'link-tool', mountPointId: 'mp-lantern', relativePath: 'tool/generated.webp' });

      beforeEach(() => {
        process.env.QUILLTAP_JOB_CHILD = '1';
        // The deleted copy's row is still there, and is found first.
        mockRepos.docMountFileLinks.findByIdWithContent.mockImplementation(async (id: string) =>
          [deleted, keptAgain, outside].find((l) => l.id === id) ?? null);
      });
      afterEach(() => {
        delete process.env.QUILLTAP_JOB_CHILD;
      });

      const showAfterDelete = (uuid: string) =>
        runWithJobScope('job-1', async () => {
          await getChildRepositoriesProxy().docMountFileLinks.deleteWithGC('link-old');
          return executeDocEditTool('show_image', { uuid }, baseContext);
        });

      it.each(['link-tool', 'link-old'])('shows the new copy when asked for %s', async (uuid) => {
        mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([deleted, keptAgain]);
        const result = await showAfterDelete(uuid);
        expect(result).toMatchObject({ success: true, result: [{ id: 'link-new', filename: 'new.webp' }] });
      });

      it('finds no kept picture when it was not kept again', async () => {
        mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([deleted]);
        const result = await showAfterDelete('link-old');
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/No kept image found for uuid link-old/);
      });
    });

    it('refuses a picture outside the album with no kept copy, pointing at keep_image', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(
        buildLink({ relativePath: 'images/avatar.webp' })
      );
      const result = await executeDocEditTool('show_image', { uuid: 'link-1' }, baseContext);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/keep_image/);
    });
  });

  // -------------------------------------------------------------------------
  // describe_image — the looking verb (bug 92)
  // -------------------------------------------------------------------------
  describe('describe_image', () => {
    const imageEntry = {
      id: 'file-1',
      category: 'IMAGE',
      mimeType: 'image/webp',
      originalFilename: 'generated_1787445517192.webp',
      width: 1024,
      height: 1024,
      description: null as string | null,
      generationPrompt: null as string | null,
      generationRevisedPrompt: null as string | null,
    };

    it('serves the description auto-describe stored at upload, with no vision call', async () => {
      mockGetImageById.mockResolvedValue({
        ...imageEntry,
        description: 'Two women beside a pool; one has emerald hair, one has dragonfly wings.',
      } as never);

      const result = await executeDocEditTool('describe_image', { uuid: 'file-1' }, baseContext);

      expect(result.success).toBe(true);
      expect((result.result as { source: string }).source).toBe('stored-description');
      expect(result.formattedText).toContain('emerald hair');
      // The whole point: this costs nothing. The description was already there.
      expect(mockAutoDescribe).not.toHaveBeenCalled();
    });

    it('falls back to the prompt that generated the image', async () => {
      mockGetImageById.mockResolvedValue({
        ...imageEntry,
        generationRevisedPrompt: 'A dim, amber-lit bedroom in an Art Deco lodge.',
      } as never);

      const result = await executeDocEditTool('describe_image', { uuid: 'file-1' }, baseContext);

      expect(result.success).toBe(true);
      expect((result.result as { source: string }).source).toBe('generation-prompt');
      expect(mockAutoDescribe).not.toHaveBeenCalled();
    });

    it('prefers the generation prompt over a stored description, and keeps the description in view (bug 132)', async () => {
      // The story-background and wardrobe jobs used to stamp a label into
      // `description`; served first, it told a character the chat title
      // instead of what the backdrop showed. The prompt is the account of
      // record for a generated image. Whatever is on file still rides along,
      // so a human-written or vision-written description is never hidden.
      mockGetImageById.mockResolvedValue({
        ...imageEntry,
        description: 'Story background for: Bite Order and Kisses',
        generationPrompt: 'A candlelit dining room, two figures at a long table.',
      } as never);

      const result = await executeDocEditTool('describe_image', { uuid: 'file-1' }, baseContext);

      expect(result.success).toBe(true);
      const out = result.result as { source: string; description: string; stored_description?: string };
      expect(out.source).toBe('generation-prompt');
      expect(out.description).toBe('A candlelit dining room, two figures at a long table.');
      expect(out.stored_description).toBe('Story background for: Bite Order and Kisses');
      expect(result.formattedText).toMatch(/candlelit dining room[\s\S]*On file: Story background for/);
      expect(mockAutoDescribe).not.toHaveBeenCalled();
    });

    it('spends a vision call only when nothing is on file', async () => {
      mockGetImageById.mockResolvedValue({ ...imageEntry } as never);
      mockAutoDescribe.mockResolvedValue({
        describedFileEntry: true,
        linksUpdated: 1,
        description: 'A freshly described picture.',
      } as never);

      const result = await executeDocEditTool('describe_image', { uuid: 'file-1' }, baseContext);

      expect(mockAutoDescribe).toHaveBeenCalled();
      expect(result.success).toBe(true);
      expect((result.result as { source: string }).source).toBe('vision-call');
    });

    it('does NOT require the image to be in the caller`s album', async () => {
      // The album requirement is exactly what made show_image a dead end for
      // a model that only wanted to look. Reproducing it here would rebuild
      // the trap.
      mockGetImageById.mockResolvedValue({ ...imageEntry, description: 'A picture.' } as never);
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(null);

      const result = await executeDocEditTool('describe_image', { uuid: 'file-1' }, baseContext);

      expect(result.success).toBe(true);
    });

    it('resolves an album link uuid via its sha256', async () => {
      // The album copy carries no meta; another link to the same bytes does,
      // with its caption (no files row anywhere).
      mockGetImageById.mockResolvedValue(null as never);
      const album = buildLink({ sha256: 'abc123' });
      const generated = buildLink({ id: 'gen-link', mountPointId: 'mp-lantern', relativePath: 'tool/x.webp', description: 'From the album.', extractedText: null, sha256: 'abc123' });
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(album);
      mockRepos.docMountFileLinks.findBySha256.mockResolvedValue([album, generated]);
      mockExtraMeta.set('gen-link', { ...metaOf(imageEntry), linkId: 'gen-link' });

      const result = await executeDocEditTool('describe_image', { uuid: 'link-1' }, baseContext);

      expect(result.success).toBe(true);
      expect(result.formattedText).toContain('From the album.');
      expect((result.result as { file_id: string }).file_id).toBe('link-1');
    });

    it('reads a picture with no files row from its link and meta, with its dimensions', async () => {
      mockGetImageById.mockResolvedValue({ ...imageEntry, generationPrompt: 'A lighthouse in fog.' } as never);

      const result = await executeDocEditTool('describe_image', { uuid: 'file-1' }, baseContext);

      const out = result.result as { file_id: string; width?: number; height?: number; filename: string };
      expect(out.file_id).toBe('link-of-file-1');
      expect(out.width).toBe(1024);
      expect(out.filename).toBe('generated_1787445517192.webp');
    });

    it('asks auto-describe by link id and re-reads the caption another writer set', async () => {
      mockGetImageById.mockResolvedValueOnce({ ...imageEntry } as never);
      mockAutoDescribe.mockResolvedValue({ linksUpdated: 0, description: null, skipReason: 'already-described' } as never);
      // After the race, the link carries a caption.
      mockGetImageById.mockResolvedValue({ ...imageEntry, description: 'Set by the other writer.' } as never);

      const result = await executeDocEditTool('describe_image', { uuid: 'file-1' }, baseContext);

      expect(mockAutoDescribe).toHaveBeenCalledWith(expect.objectContaining({ linkId: 'link-of-file-1' }));
      expect(result.success).toBe(true);
      expect(result.formattedText).toContain('Set by the other writer.');
    });

    // -----------------------------------------------------------------------
    // look: true — what the picture actually shows (#661)
    // -----------------------------------------------------------------------
    describe('look: true', () => {
      it('looks at a generated picture and keeps what was seen apart from what was requested', async () => {
        mockGetImageById.mockResolvedValue({ ...imageEntry, generationPrompt: 'A woman with a plain gold band.' } as never);
        mockAutoDescribe.mockResolvedValue({ linksUpdated: 1, description: 'A woman wearing a ring set with a green stone.' } as never);

        const result = await executeDocEditTool('describe_image', { uuid: 'file-1', look: true }, baseContext);

        expect(mockAutoDescribe).toHaveBeenCalledTimes(1);
        expect(mockAutoDescribe).toHaveBeenCalledWith(expect.objectContaining({
          linkId: 'link-of-file-1',
          freshLook: true,
          save: true,
        }));
        expect(result.success).toBe(true);
        const out = result.result as { source: string; description: string; generation_prompt?: string };
        expect(out.source).toBe('vision-call');
        expect(out.description).toBe('A woman wearing a ring set with a green stone.');
        expect(out.generation_prompt).toBe('A woman with a plain gold band.');
        expect(result.formattedText).toMatch(/Seen: A woman wearing a ring[\s\S]*Requested[^\n]*: A woman with a plain gold band\./);
      });

      it('without look, a generated picture still answers with its prompt and no vision call', async () => {
        mockGetImageById.mockResolvedValue({ ...imageEntry, generationPrompt: 'A woman with a plain gold band.' } as never);

        const result = await executeDocEditTool('describe_image', { uuid: 'file-1' }, baseContext);

        expect(mockAutoDescribe).not.toHaveBeenCalled();
        const out = result.result as { source: string; generation_prompt?: string };
        expect(out.source).toBe('generation-prompt');
        expect(out.generation_prompt).toBeUndefined();
      });

      it('on a picture with no prompt and nothing on file, behaves like the plain vision path', async () => {
        mockGetImageById.mockResolvedValue({ ...imageEntry } as never);
        mockAutoDescribe.mockResolvedValue({ linksUpdated: 1, description: 'A kettle on a windowsill.' } as never);

        const result = await executeDocEditTool('describe_image', { uuid: 'file-1', look: true }, baseContext);

        expect(mockAutoDescribe).toHaveBeenCalledWith(expect.objectContaining({ save: true }));
        const out = result.result as { source: string; generation_prompt?: string };
        expect(out.source).toBe('vision-call');
        expect(out.generation_prompt).toBeUndefined();
        expect(result.formattedText).toBe('generated_1787445517192.webp:\n\nA kettle on a windowsill.');
      });

      it('saves the first look, so a second look makes no vision call', async () => {
        mockGetImageById.mockResolvedValue({ ...imageEntry, generationPrompt: 'A red umbrella.' } as never);
        mockAutoDescribe.mockImplementation(async () => {
          // The save: the link now carries the description.
          mockGetImageById.mockResolvedValue({
            ...imageEntry,
            generationPrompt: 'A red umbrella.',
            description: 'A blue umbrella in the rain.',
          } as never);
          return { linksUpdated: 1, description: 'A blue umbrella in the rain.' };
        });

        const first = await executeDocEditTool('describe_image', { uuid: 'file-1', look: true }, baseContext);
        const second = await executeDocEditTool('describe_image', { uuid: 'file-1', look: true }, baseContext);

        expect(mockAutoDescribe).toHaveBeenCalledTimes(1);
        expect((first.result as { source: string }).source).toBe('vision-call');
        const out = second.result as { source: string; description: string; generation_prompt?: string };
        expect(out.source).toBe('stored-description');
        expect(out.description).toBe('A blue umbrella in the rain.');
        expect(out.generation_prompt).toBe('A red umbrella.');
      });

      it('reuses an operator caption or upload description with no vision call', async () => {
        mockGetImageById.mockResolvedValue({
          ...imageEntry,
          generationPrompt: 'A garden at dusk.',
          description: 'Mabel Thorncastle by the sundial, holding a lantern.',
        } as never);

        const result = await executeDocEditTool('describe_image', { uuid: 'file-1', look: true }, baseContext);

        expect(mockAutoDescribe).not.toHaveBeenCalled();
        const out = result.result as { source: string; description: string; generation_prompt?: string };
        expect(out.source).toBe('stored-description');
        expect(out.description).toBe('Mabel Thorncastle by the sundial, holding a lantern.');
        expect(out.generation_prompt).toBe('A garden at dusk.');
      });

      it('looks past a label, returns what was seen, and leaves the label in place', async () => {
        mockGetImageById.mockResolvedValue({
          ...imageEntry,
          generationPrompt: 'A candlelit dining room.',
          description: 'Story background for: Supper at the Lodge',
        } as never);
        mockAutoDescribe.mockResolvedValue({ linksUpdated: 0, description: 'A dim dining room with three candles.' } as never);

        const result = await executeDocEditTool('describe_image', { uuid: 'file-1', look: true }, baseContext);

        expect(mockAutoDescribe).toHaveBeenCalledTimes(1);
        // Never overwrite an existing description: the look is not saved.
        expect(mockAutoDescribe).toHaveBeenCalledWith(expect.objectContaining({ freshLook: true, save: false }));
        const out = result.result as { source: string; description: string; generation_prompt?: string };
        expect(out.source).toBe('vision-call');
        expect(out.description).toBe('A dim dining room with three candles.');
        expect(out.generation_prompt).toBe('A candlelit dining room.');
      });

      it('reports a describer that produced nothing', async () => {
        mockGetImageById.mockResolvedValue({ ...imageEntry, generationPrompt: 'A lighthouse.' } as never);
        mockAutoDescribe.mockResolvedValue({ linksUpdated: 0, description: null, skipReason: 'describe-failed' } as never);

        const result = await executeDocEditTool('describe_image', { uuid: 'file-1', look: true }, baseContext);

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/describe-failed/);
      });
    });

    it('makes no provider call of its own: the vision call goes through the shared describer', () => {
      const [handlers] = readSourceFiles({ roots: ['lib/tools/handlers/doc-edit/photo-handlers.ts'] });
      const code = stripComments(handlers.text);
      expect(code).not.toMatch(/generateImageDescription|describeImageWithProfile|createLLMProvider|getProvider\(/);
      expect(code).toMatch(/autoDescribeChatImageAttachment/);
    });

    it('describes nothing for a legacy files row no store holds (Phase 5: no row fallback)', async () => {
      (resolveStoredFile as jest.Mock).mockResolvedValueOnce(null);

      const result = await executeDocEditTool('describe_image', { uuid: 'disk-file-1' }, baseContext);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/No image found/);
    });

    it('reports an unresolvable uuid without pretending', async () => {
      mockGetImageById.mockResolvedValue(null as never);
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(null);

      const result = await executeDocEditTool('describe_image', { uuid: 'nope' }, baseContext);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/No image found/);
    });
  });
  describe('pictures closed to characters', () => {
    const closedLink = (overrides: Record<string, unknown>) => buildLink({
      id: 'closed-1',
      mountPointId: 'mp-friday',
      relativePath: 'Disguises/the-masked-guest.webp',
      fileName: 'the-masked-guest.webp',
      originalFileName: 'the-masked-guest.webp',
      description: 'A guest in a feathered mask.',
      allowCharacterRead: true,
      ...overrides,
    });

    beforeEach(() => {
      mockExtraMeta.set('closed-1', { linkId: 'closed-1', category: 'IMAGE', source: 'GENERATED', width: 512, height: 512, tags: [] });
    });

    it('keep_image answers a picture under Disguises/ as not found and keeps nothing', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(closedLink({}));

      const result = await executeDocEditTool('keep_image', { uuid: 'closed-1' }, baseContext);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Image not found: closed-1');
      expect(mockRepos.docMountFileLinks.linkBlobContent).not.toHaveBeenCalled();
    });

    it('keep_image answers a picture characters may not read as not found', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(
        closedLink({ relativePath: 'images/private-sketch.webp', allowCharacterRead: false })
      );

      const result = await executeDocEditTool('keep_image', { uuid: 'closed-1' }, baseContext);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Image not found: closed-1');
      expect(mockRepos.docMountFileLinks.linkBlobContent).not.toHaveBeenCalled();
    });

    it('describe_image answers a picture under Disguises/ as not found, with no vision call', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(closedLink({}));

      const result = await executeDocEditTool('describe_image', { uuid: 'closed-1' }, baseContext);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/No image found for uuid closed-1/);
      expect(result.formattedText ?? '').not.toContain('feathered mask');
      expect(mockAutoDescribe).not.toHaveBeenCalled();
    });

    it('describe_image answers a picture characters may not read as not found', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(
        closedLink({ relativePath: 'images/private-sketch.webp', allowCharacterRead: false })
      );

      const result = await executeDocEditTool('describe_image', { uuid: 'closed-1' }, baseContext);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/No image found/);
    });

    it('describe_image still serves the operator a Disguises/ picture', async () => {
      mockRepos.docMountFileLinks.findByIdWithContent.mockResolvedValue(closedLink({}));

      const result = await executeDocEditTool(
        'describe_image',
        { uuid: 'closed-1' },
        { ...baseContext, operatorOverride: true }
      );

      expect(result.success).toBe(true);
    });
  });
});

