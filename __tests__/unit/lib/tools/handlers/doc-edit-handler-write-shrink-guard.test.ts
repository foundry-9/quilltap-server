/**
 * Regression tests for #655: doc_write_file refuses an overwrite that would
 * silently truncate an existing file — one that loses more than half its bytes
 * AND more than 20 lines — unless the call passes `allow_shrink: true`. A new
 * file, a small edit, or a shrink under either threshold goes through.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

// ---------------------------------------------------------------------------
// Module mocks — must precede the handler import.
// ---------------------------------------------------------------------------

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

jest.mock('@/lib/logger', () => ({
  logger: { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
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
    writeFileWithMtimeCheck: jest.fn().mockResolvedValue({ mtime: 1700000000000 }),
    getAccessibleMountPoints: jest.fn().mockResolvedValue([]),
    resolveMountPointRef: jest.fn(),
    isTextFile: jest.fn().mockReturnValue(true),
    PathResolutionError,
    findUniqueMatch: jest.fn(),
    findAllMatches: jest.fn(),
    reindexSingleFile: jest.fn().mockResolvedValue(undefined),
    parseFrontmatter: jest.fn(),
    updateFrontmatterInContent: jest.fn(),
    findHeadingSection: jest.fn(),
    readHeadingContent: jest.fn(),
    replaceHeadingContent: jest.fn(),
    parseQtapUri: jest.fn(),
    generateUnifiedDiff: jest.fn().mockReturnValue('DIFF-SENTINEL'),
  };
});

jest.mock('@/lib/doc-edit/uri-producers', () => ({
  uriForResolvedPath: jest.fn(async (resolved: { relativePath: string }) => `qtap://test/${resolved.relativePath}`),
  docStoreUriFor: jest.fn(async ({ relativePath }: { relativePath: string }) => `qtap://test/${relativePath}`),
  buildDocStoreUriResolver: jest.fn(),
}));

jest.mock('@/lib/doc-edit/mime-registry', () => ({
  detectMimeFromExtension: jest.fn().mockReturnValue('text/markdown'),
  isJsonFamily: jest.fn().mockReturnValue(false),
  isJsonMime: jest.fn().mockReturnValue(false),
  isJsonlMime: jest.fn().mockReturnValue(false),
  parseContent: jest.fn(),
  serializeContent: jest.fn(),
  validateJson: jest.fn(),
}));

jest.mock('@/lib/mount-index/database-store', () => ({
  readDatabaseBlobForDocument: jest.fn(async () => null),
  databaseDocumentExists: jest.fn(),
  databaseFolderExists: jest.fn().mockResolvedValue(false),
  deleteDatabaseDocument: jest.fn(),
  moveDatabaseDocument: jest.fn().mockResolvedValue(undefined),
  createDatabaseFolder: jest.fn(),
  deleteDatabaseFolder: jest.fn(),
  moveDatabaseFolder: jest.fn().mockResolvedValue(undefined),
  listDatabaseFiles: jest.fn(),
}));

jest.mock('@/lib/mount-index/blob-transcode', () => ({
  transcodeToWebP: jest.fn().mockResolvedValue({ storedMimeType: 'image/webp', sha256: 'abc', data: Buffer.from([1, 2, 3]) }),
  normaliseBlobRelativePath: jest.fn((p: string) => p),
  possibleStoredBlobPaths: jest.fn((p: string) => [p]),
}));

// doc_write_blob's write: the byte pipeline behind this bridge (#427).
jest.mock('@/lib/file-storage/doc-tool-blob-bridge', () => ({
  writeDocToolBlob: jest.fn(),
}));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/repositories/factory', () => {
  const characters = { findById: jest.fn(), findHoldersOfStores: jest.fn().mockResolvedValue([]) };
  const chats = { findById: jest.fn() };
  // doc_delete_blob deletes only a file that carries blob bytes and no document.
  const docMountBlobs = {
    create: jest.fn(),
    findByMountPointAndPath: jest.fn(async (_mp: string, relativePath: string) => ({ fileId: 'f-blob', relativePath })),
  };
  const docMountDocuments = { findByFileId: jest.fn().mockResolvedValue(null) };
  const docMountPoints = { findById: jest.fn(async (id: string) => ({ id, name: 'Lore', mountType: 'database', enabled: true, scanStatus: 'idle', conversionStatus: 'idle' })), refreshStats: jest.fn().mockResolvedValue(undefined) };
  const docMountFileLinks = { findByMountPointAndPath: jest.fn().mockResolvedValue(null), findByMountPointId: jest.fn().mockResolvedValue([]) };
  return { getRepositories: () => ({ characters, chats, docMountBlobs, docMountDocuments, docMountPoints, docMountFileLinks }) };
});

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

jest.mock('fs/promises', () => ({
  stat: jest.fn(),
  mkdir: jest.fn(),
  rename: jest.fn(),
  unlink: jest.fn(),
  readFile: jest.fn(),
  writeFile: jest.fn(),
  access: jest.fn(),
  readdir: jest.fn(),
  rmdir: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Module under test
// ---------------------------------------------------------------------------

import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { offeredTools } from '@/lib/tools/effects';
import { resolveDocEditPath, readFileWithMtime, writeFileWithMtimeCheck } from '@/lib/doc-edit';
import { getRepositories } from '@/lib/repositories/factory';

const mockResolve = resolveDocEditPath as jest.Mock;
const mockRead = readFileWithMtime as jest.Mock;
const mockWrite = writeFileWithMtimeCheck as jest.Mock;
const repos = getRepositories();
const charsFindById = repos.characters.findById as jest.Mock;
const chatsFindById = repos.chats.findById as jest.Mock;

const context = { chatId: 'chat-1', userId: 'user-1', projectId: 'project-1', characterId: 'char-1', offer: offeredTools(['doc_str_replace', 'doc_insert_text']) };

const resolved = {
  absolutePath: '',
  scope: 'document_store',
  mountPointId: 'mp-1',
  mountPointName: 'Shelf',
  mountType: 'database',
  basePath: '',
  relativePath: 'notes.md',
};

/** `count` numbered lines of ordinary prose, each ending in a newline. */
function lines(count: number, from = 1): string {
  let out = '';
  for (let i = from; i < from + count; i++) out += `Line ${i}: the lighthouse keeper logs the weather again.\n`;
  return out;
}

function existing(content: string) {
  mockRead.mockResolvedValue({ content, mtime: 1, size: Buffer.byteLength(content) });
}

async function write(content: string, extra: Record<string, unknown> = {}) {
  return executeDocEditTool('doc_write_file', { mount_point: 'Shelf', path: 'notes.md', content, ...extra }, context);
}

describe('doc_write_file shrink guard (#655)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResolve.mockResolvedValue(resolved);
    charsFindById.mockResolvedValue({ id: 'char-1', name: 'Hollis', systemTransparency: true });
    chatsFindById.mockResolvedValue({ id: 'chat-1', allowCrossCharacterVaultReads: false, participants: [] });
  });

  it('refuses to cut a 429-line file to its first 36 lines and writes nothing', async () => {
    existing(lines(429));

    const res = await write(lines(36));

    expect(res.success).toBe(false);
    expect(mockWrite).not.toHaveBeenCalled();
    expect(res.error).toContain('429 lines');
    expect(res.error).toContain('36 lines');
    expect(res.error).toContain('doc_str_replace');
    expect(res.error).toContain('doc_insert_text');
    expect(res.error).toContain('allow_shrink: true');
  });

  it('allows the same shrink when allow_shrink is true', async () => {
    existing(lines(429));

    const res = await write(lines(36), { allow_shrink: true });

    expect(res.success).toBe(true);
    expect(mockWrite).toHaveBeenCalledWith(resolved, lines(36), 1, { mergeBase: null });
  });

  it('allows a small edit to an existing file', async () => {
    existing(lines(429));
    const edited = lines(429).replace('Line 200: the lighthouse keeper', 'Line 200: the new keeper');

    const res = await write(edited);

    expect(res.success).toBe(true);
    expect(mockWrite).toHaveBeenCalledTimes(1);
  });

  it('allows writing a new file', async () => {
    mockRead.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    const res = await write('');

    expect(res.success).toBe(true);
    expect(mockWrite).toHaveBeenCalledTimes(1);
  });

  it('allows a shrink that loses more than half the bytes but no more than 20 lines', async () => {
    existing(lines(30));

    const res = await write(lines(10));

    expect(res.success).toBe(true);
    expect(mockWrite).toHaveBeenCalledTimes(1);
  });

  it('allows a shrink that loses more than 20 lines but no more than half the bytes', async () => {
    existing(lines(100));

    const res = await write(lines(60));

    expect(res.success).toBe(true);
    expect(mockWrite).toHaveBeenCalledTimes(1);
  });

  it('refuses a whole-file write that empties a long file', async () => {
    existing(lines(50));

    const res = await write('');

    expect(res.success).toBe(false);
    expect(mockWrite).not.toHaveBeenCalled();
  });
});
