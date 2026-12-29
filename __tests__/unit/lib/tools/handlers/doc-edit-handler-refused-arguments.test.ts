/**
 * A document tool call whose arguments do not fit its schema does not run.
 *
 * The dispatcher used to hand a handler the RAW arguments when the parse
 * failed. `doc_update_heading` without `content` then wrote the word
 * "undefined" over a section, `doc_update_frontmatter` with `updates` as a
 * string wrote one property per character, and `doc_read_file` with quoted
 * numbers beside a `null` read far past the lines it was asked for.
 *
 * The schemas, the markdown parser and the JSON serializer are real here; only
 * the disk, the database and the announcer are not.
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

// The real matcher, the mocked everything-else: these tests are about the
// bytes that come out of a match, so stubbing findUniqueMatch would test the
// stub. `diacritics` pulls in nothing but the fold table and a logger.
jest.mock('@/lib/doc-edit', () => {
  const matching = jest.requireActual('@/lib/doc-edit/diacritics');
  const markdown = jest.requireActual('@/lib/doc-edit/markdown-parser');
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
    findUniqueMatch: matching.findUniqueMatch,
    findAllMatches: matching.findAllMatches,
    reindexSingleFile: jest.fn().mockResolvedValue(undefined),
    parseFrontmatter: markdown.parseFrontmatter,
    updateFrontmatterInContent: markdown.updateFrontmatterInContent,
    findHeadingSection: markdown.findHeadingSection,
    readHeadingContent: markdown.readHeadingContent,
    replaceHeadingContent: markdown.replaceHeadingContent,
    parseQtapUri: jest.fn(),
    generateUnifiedDiff: jest.fn().mockReturnValue('DIFF-SENTINEL'),
  };
});

jest.mock('@/lib/doc-edit/uri-producers', () => ({
  uriForResolvedPath: jest.fn(async (resolved: { relativePath: string }) => `qtap://test/${resolved.relativePath}`),
  docStoreUriFor: jest.fn(async ({ relativePath }: { relativePath: string }) => `qtap://test/${relativePath}`),
  buildDocStoreUriResolver: jest.fn(),
}));

jest.mock('@/lib/mount-index/database-store', () => ({
  databaseDocumentExists: jest.fn(),
  databaseFolderExists: jest.fn().mockResolvedValue(false),
  deleteDatabaseDocument: jest.fn(),
  createDatabaseFolder: jest.fn(),
  deleteDatabaseFolder: jest.fn(),
  moveDatabaseDocument: jest.fn().mockResolvedValue(undefined),
  moveDatabaseFolder: jest.fn().mockResolvedValue(undefined),
  listDatabaseFiles: jest.fn(),
}));

jest.mock('@/lib/mount-index/blob-transcode', () => ({
  transcodeToWebP: jest.fn(),
  normaliseBlobRelativePath: jest.fn((p: string) => p),
}));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/repositories/factory', () => {
  const characters = { findById: jest.fn(), findByStorePointerRaw: jest.fn().mockResolvedValue(null) };
  const chats = { findById: jest.fn() };
  const docMountBlobs = { create: jest.fn(), findByMountPointAndPath: jest.fn() };
  const docMountPoints = { findById: jest.fn(async (id: string) => ({ id, name: 'Lore', mountType: 'database', enabled: true, scanStatus: 'idle', conversionStatus: 'idle' })), refreshStats: jest.fn().mockResolvedValue(undefined) };
  const docMountFileLinks = {
    findByMountPointAndPath: jest.fn().mockResolvedValue(null),
    findByMountPointId: jest.fn().mockResolvedValue([]),
  };
  return { getRepositories: () => ({ characters, chats, docMountBlobs, docMountPoints, docMountFileLinks }) };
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
import { resolveDocEditPath, readFileWithMtime, writeFileWithMtimeCheck } from '@/lib/doc-edit';
import { getRepositories } from '@/lib/repositories/factory';

const mockResolve = resolveDocEditPath as jest.Mock;
const mockRead = readFileWithMtime as jest.Mock;
const mockWrite = writeFileWithMtimeCheck as jest.Mock;
const repos = getRepositories();
const charsFindById = repos.characters.findById as jest.Mock;
const chatsFindById = repos.chats.findById as jest.Mock;

const context = { chatId: 'chat-1', userId: 'user-1', projectId: 'project-1', characterId: 'char-1' };

function dbResolved(relativePath: string) {
  return {
    absolutePath: '',
    scope: 'document_store',
    mountPointId: 'mp-1',
    mountPointName: 'The Estate',
    mountType: 'database',
    basePath: '',
    relativePath,
  };
}

const AT = { scope: 'document_store', mount_point: 'The Estate' };

describe('a document tool call that does not fit its schema', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    charsFindById.mockResolvedValue({ id: 'char-1', name: 'Odalys', systemTransparency: true });
    chatsFindById.mockResolvedValue({ id: 'chat-1', allowCrossCharacterVaultReads: false, participants: [] });
    mockResolve.mockResolvedValue(dbResolved('Notes.md'));
    mockWrite.mockResolvedValue({ mtime: 1700000000000 });
  });

  function fileHolds(content: string, relativePath = 'Notes.md') {
    mockResolve.mockResolvedValue(dbResolved(relativePath));
    mockRead.mockResolvedValue({ content, mtime: 1, size: content.length });
  }

  function expectRefused(res: { success: boolean; error?: string }, tool: string, field: string) {
    expect(mockWrite).not.toHaveBeenCalled();
    expect(res.success).toBe(false);
    expect(res.error).toContain(`Invalid arguments for ${tool}`);
    expect(res.error).toContain(`"${field}"`);
    expect(res.error).toContain('Nothing was run.');
  }

  it('doc_update_heading without `content` leaves the section alone', async () => {
    fileHolds('## One\nold\n## Two\nkeep\n');
    const res = await executeDocEditTool('doc_update_heading', { ...AT, path: 'Notes.md', heading: 'One' }, context);
    expectRefused(res, 'doc_update_heading', 'content');
    expect(res.error).toContain('"content" is required');
  });

  it('doc_update_frontmatter with `updates` as a string writes no properties', async () => {
    fileHolds('---\nstatus: draft\n---\nBody.\n');
    const res = await executeDocEditTool(
      'doc_update_frontmatter', { ...AT, path: 'Notes.md', updates: 'status: done' }, context);
    expectRefused(res, 'doc_update_frontmatter', 'updates');
  });

  it('doc_write_file to a .json path without `content` writes nothing', async () => {
    fileHolds('{"a":1}', 'data.json');
    const res = await executeDocEditTool('doc_write_file', { ...AT, path: 'data.json' }, context);
    expectRefused(res, 'doc_write_file', 'content');
  });

  it('doc_read_file reads the lines asked for when numbers are quoted and a blank field is null', async () => {
    fileHolds(Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n'));
    const res = await executeDocEditTool(
      'doc_read_file', { scope: 'project', path: 'Notes.md', offset: '10', limit: '20', mount_point: null }, context);
    expect(res.success).toBe(true);
    const lines = (res.result as { content: string }).content.split('\n');
    expect(lines[0]).toBe('line 10');
    expect(lines).toHaveLength(20);
    expect(lines[19]).toBe('line 29');
    expect(res.formattedText).toContain('[L10] line 10');
    expect(res.formattedText).toContain('[L29] line 29');
  });

  it('never opens the file for a call it refuses', async () => {
    fileHolds('text');
    await executeDocEditTool('doc_read_file', { ...AT, path: 'Notes.md', limit: 'many' }, context);
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockRead).not.toHaveBeenCalled();
  });

  // What a refusal must not catch: calls that ran, and were right, before.

  it('keeps a null inside `updates`, which deletes the key', async () => {
    fileHolds('---\nstatus: draft\ntitle: Tea\n---\nBody.\n');
    const res = await executeDocEditTool(
      'doc_update_frontmatter', { ...AT, path: 'Notes.md', updates: { status: null }, replace_all: null }, context);
    expect(res.success).toBe(true);
    const written = mockWrite.mock.calls[0][1] as string;
    expect(written).toContain('title: Tea');
    expect(written).not.toContain('status');
  });

  it('writes a JSON null that was given as the content', async () => {
    fileHolds('{"a":1}', 'data.json');
    const res = await executeDocEditTool('doc_write_file', { ...AT, path: 'data.json', content: null }, context);
    expect(res.success).toBe(true);
    expect(mockWrite.mock.calls[0][1]).toBe('null\n');
  });

  it('inserts at one place when the other two are given blank', async () => {
    fileHolds('First.\n');
    for (const blank of [null, '']) {
      mockWrite.mockClear();
      const res = await executeDocEditTool(
        'doc_insert_text',
        { ...AT, path: 'Notes.md', position: { at: 'end', before: blank, after: blank }, content: 'Last.\n' },
        context);
      expect(res.success).toBe(true);
      expect(mockWrite.mock.calls[0][1]).toBe('First.\nLast.\n');
    }
  });

  it('refuses two places at once', async () => {
    fileHolds('First.\n');
    const res = await executeDocEditTool(
      'doc_insert_text', { ...AT, path: 'Notes.md', position: { at: 'end', after: 'First.' }, content: 'x' }, context);
    expectRefused(res, 'doc_insert_text', 'position');
  });

  it('reads from the first line for an offset of 0, and with blank options', async () => {
    fileHolds('one\ntwo');
    for (const offset of [0, '0', '']) {
      const res = await executeDocEditTool(
        'doc_read_file', { ...AT, scope: '', path: 'Notes.md', offset, limit: 1 }, context);
      expect(res.success).toBe(true);
      expect((res.result as { content: string }).content).toBe('one');
      expect(res.formattedText).toContain('[L1] one');
    }
  });

  // A model that fills in the numbers it does not use writes 0 (L323).
  it.each([0, '0'])('reads the whole file for a limit of %p, and refuses a negative one', async (limit) => {
    fileHolds('one\ntwo\nthree');
    const res = await executeDocEditTool('doc_read_file', { ...AT, path: 'Notes.md', offset: 0, limit }, context);
    expect(res.error).toBeUndefined();
    expect((res.result as { content: string }).content).toBe('one\ntwo\nthree');
    expectRefused(
      await executeDocEditTool('doc_read_file', { ...AT, path: 'Notes.md', limit: -1 }, context), 'doc_read_file', 'limit');
  });

  it.each(['doc_read_heading', 'doc_update_heading'])('%s takes a level of 0 for no level given', async (tool) => {
    fileHolds('## One\nold\n## Two\nkeep\n');
    const res = await executeDocEditTool(
      tool, { ...AT, path: 'Notes.md', heading: 'One', level: 0, content: 'new\n' }, context);
    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);
  });
});
