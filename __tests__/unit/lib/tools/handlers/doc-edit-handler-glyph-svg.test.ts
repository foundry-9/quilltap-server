/**
 * The document tools never show a model an Atlas entry's or Inventory
 * object's glyph SVG: `doc_read_file` reads a placeholder in its place, line
 * for line, and a whole-file `doc_write_file` or a `doc_update_frontmatter`
 * that carries the placeholder back writes the original SVG. The Librarian's
 * edit announcement diff never carries the SVG either.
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
  const characters = { findById: jest.fn(), findByStorePointerRaw: jest.fn().mockResolvedValue(null) };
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
import { resolveDocEditPath, readFileWithMtime, writeFileWithMtimeCheck, updateFrontmatterInContent } from '@/lib/doc-edit';
import { postLibrarianWriteAnnouncement } from '@/lib/services/librarian-notifications/writer';
import { getRepositories } from '@/lib/repositories/factory';
import { HIDDEN_GLYPH_SVG } from '@/lib/doc-edit/glyph-redaction';

const mockResolve = resolveDocEditPath as jest.Mock;
const mockRead = readFileWithMtime as jest.Mock;
const mockWrite = writeFileWithMtimeCheck as jest.Mock;
const repos = getRepositories();

const context = { chatId: 'chat-1', userId: 'user-1', projectId: 'project-1', characterId: 'char-1' };

const ENTRY = [
  '---',
  'id: a1111111-1111-4111-8111-111111111111',
  'name: Lighthouse',
  'emoji: 🗼',
  'svg: |-',
  '  <svg viewBox="0 0 24 24">',
  '    <path d="M12 2l3 7h-6z" fill="currentColor"/>',
  '  </svg>',
  'createdAt: 2026-12-01T00:00:00.000Z',
  '---',
  '',
  'Tall and white.',
  '',
].join('\n');

describe('glyph SVGs in the document tools', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResolve.mockResolvedValue({
      absolutePath: '', scope: 'document_store', mountPointId: 'mp-1', mountPointName: 'Shelf',
      mountType: 'database', basePath: '', relativePath: 'Atlas/Lighthouse.md',
    });
    (repos.characters.findById as jest.Mock).mockResolvedValue({ id: 'char-1', name: 'Hollis', systemTransparency: true });
    (repos.chats.findById as jest.Mock).mockResolvedValue({ id: 'chat-1', allowCrossCharacterVaultReads: false, participants: [] });
    mockRead.mockResolvedValue({ content: ENTRY, mtime: 1, size: Buffer.byteLength(ENTRY) });
  });

  it('doc_read_file shows a placeholder for the SVG, keeping every line and the emoji', async () => {
    const res = await executeDocEditTool('doc_read_file', { mount_point: 'Shelf', path: 'Atlas/Lighthouse.md' }, context);
    expect(res.success).toBe(true);
    const text = JSON.stringify(res);
    expect(text).not.toContain('<svg');
    expect(text).not.toContain('M12 2l3');
    expect(text).toContain(HIDDEN_GLYPH_SVG);
    expect(text).toContain('🗼');
    // The body is still on line 12, as in the file.
    expect(text).toContain('[L12] Tall and white.');
  });

  it('doc_write_file of what was read writes the original SVG back', async () => {
    const shown = ENTRY.replace(/svg: \|-\n(  .*\n)+/, `svg: "${HIDDEN_GLYPH_SVG}"\n\n\n\n`);
    const edited = shown.replace('Tall and white.', 'Tall, white, and freshly painted.');
    const res = await executeDocEditTool('doc_write_file', { mount_point: 'Shelf', path: 'Atlas/Lighthouse.md', content: edited }, context);
    expect(res.success).toBe(true);
    const written = mockWrite.mock.calls[0][1] as string;
    expect(written).toContain('    <path d="M12 2l3 7h-6z" fill="currentColor"/>');
    expect(written).not.toContain(HIDDEN_GLYPH_SVG);
    expect(written).toContain('freshly painted');
  });

  describe('doc_update_frontmatter', () => {
    beforeEach(() => {
      const actual = jest.requireActual('@/lib/doc-edit/markdown-parser') as typeof import('@/lib/doc-edit/markdown-parser');
      (updateFrontmatterInContent as jest.Mock).mockImplementation(actual.updateFrontmatterInContent as never);
    });

    it('replace_all with the frontmatter as read writes the original SVG, not the placeholder', async () => {
      const updates = {
        id: 'a1111111-1111-4111-8111-111111111111',
        name: 'Old Lighthouse',
        emoji: '🗼',
        svg: HIDDEN_GLYPH_SVG,
        createdAt: '2026-12-01T00:00:00.000Z',
      };
      const res = await executeDocEditTool('doc_update_frontmatter', {
        mount_point: 'Shelf', path: 'Atlas/Lighthouse.md', updates, replace_all: true,
      }, context);
      expect(res.success).toBe(true);
      const written = mockWrite.mock.calls[0][1] as string;
      expect(written).toContain('    <path d="M12 2l3 7h-6z" fill="currentColor"/>');
      expect(written).not.toContain(HIDDEN_GLYPH_SVG);
      expect(written).toContain('name: Old Lighthouse');
    });

    it('a merge edit of another key announces a diff without the SVG', async () => {
      const res = await executeDocEditTool('doc_update_frontmatter', {
        mount_point: 'Shelf', path: 'Atlas/Lighthouse.md', updates: { name: 'Old Lighthouse' },
      }, context);
      expect(res.success).toBe(true);
      const written = mockWrite.mock.calls[0][1] as string;
      expect(written).toContain('M12 2l3');
      const announced = (postLibrarianWriteAnnouncement as jest.Mock).mock.calls[0][0] as { change: { diff: string } };
      expect(announced.change.diff).toContain('Old Lighthouse');
      expect(announced.change.diff).not.toContain('<svg');
      expect(announced.change.diff).not.toContain('M12 2l3');
    });
  });
});
