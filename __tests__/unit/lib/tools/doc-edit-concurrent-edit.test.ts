/**
 * The document tools that change part of a file say which revision they
 * changed (#869): the mtime they read, and the text they read, for a write the
 * job child only buffers. A document that changed between the read and the
 * write is a failed call the model is told to read again, not an overwrite.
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
  const characters = { findById: jest.fn(), findHoldersOfStores: jest.fn().mockResolvedValue([]) };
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
import { offeredTools } from '@/lib/tools/effects';
import { resolveDocEditPath, readFileWithMtime, writeFileWithMtimeCheck } from '@/lib/doc-edit';
import { postLibrarianWriteAnnouncement } from '@/lib/services/librarian-notifications/writer';
import { getRepositories } from '@/lib/repositories/factory';

const mockResolve = resolveDocEditPath as jest.Mock;
const mockRead = readFileWithMtime as jest.Mock;
const mockWrite = writeFileWithMtimeCheck as jest.Mock;
const repos = getRepositories();
const charsFindById = repos.characters.findById as jest.Mock;
const chatsFindById = repos.chats.findById as jest.Mock;

const context = { chatId: 'chat-1', userId: 'user-1', projectId: 'project-1', characterId: 'char-1', offer: offeredTools(['doc_read_file']) };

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

const TEXT = '---\nstatus: draft\n---\n\n# Plan\n\nMeet at the pier.\n';
const target = { mount_point: 'The Estate', path: 'Plan.md', scope: 'document_store' };
const EDITS: Array<[string, Record<string, unknown>, string]> = [
  ['doc_str_replace', { find: 'the pier', replace: 'the lighthouse' }, 'the lighthouse'],
  ['doc_insert_text', { position: { at: 'end' }, content: 'Bring the lamp.\n' }, 'Bring the lamp.'],
  ['doc_update_frontmatter', { updates: { status: 'final' } }, 'status: final'],
  ['doc_update_heading', { heading: 'Plan', content: 'Stay home.' }, 'Stay home.'],
];

beforeEach(() => {
  jest.clearAllMocks();
  charsFindById.mockResolvedValue({ id: 'char-1', name: 'Rosalind', systemTransparency: true });
  chatsFindById.mockResolvedValue({ id: 'chat-1', allowCrossCharacterVaultReads: false, participants: [] });
  mockResolve.mockResolvedValue(dbResolved('Plan.md'));
  mockRead.mockResolvedValue({ content: TEXT, mtime: 1234, size: TEXT.length });
  mockWrite.mockResolvedValue({ mtime: 5678 });
  (repos.docMountFileLinks.findByMountPointAndPath as jest.Mock).mockResolvedValue(null);
});

it.each(EDITS)('%s writes against the revision it read', async (tool, args, expected) => {
  const res = await executeDocEditTool(tool, { ...target, ...args }, context);

  expect(res.success).toBe(true);
  expect(mockWrite.mock.calls).toEqual([
    [expect.objectContaining({ relativePath: 'Plan.md' }), expect.stringContaining(expected), 1234, { mergeBase: TEXT }],
  ]);
});

it.each(EDITS)('%s fails, and announces nothing, when the document changed after it was read', async (tool, args) => {
  mockWrite.mockRejectedValue(new Error('Document was modified by another process (mtime mismatch). Please reload and try again.'));

  const res = await executeDocEditTool(tool, { ...target, ...args }, context);

  expect(res.success).toBe(false);
  expect(res.error).toContain('modified by another process');
  expect(postLibrarianWriteAnnouncement).not.toHaveBeenCalled();
});

it('doc_write_file with expected_mtime asks for its refusal to be told, and never for a merge', async () => {
  await executeDocEditTool('doc_write_file', { ...target, content: `${TEXT}More.\n`, expected_mtime: 1234 }, context);
  expect(mockWrite.mock.calls).toEqual([[expect.anything(), `${TEXT}More.\n`, 1234, { mergeBase: null }]]);
});

describe('doc_write_file with no expected_mtime (#1005)', () => {
  const rewrite = (extra: Record<string, unknown> = {}) =>
    executeDocEditTool('doc_write_file', { ...target, content: `${TEXT}More.\n`, ...extra }, context);
  const nothingThere = () => mockRead.mockRejectedValue(Object.assign(new Error('no such file'), { code: 'ENOENT' }));

  it('writes over an existing file against the revision it read itself', async () => {
    expect((await rewrite()).success).toBe(true);
    expect(mockWrite.mock.calls).toEqual([[expect.anything(), `${TEXT}More.\n`, 1234, { mergeBase: null }]]);
  });

  it('fails, and announces nothing, when the file changed after that read', async () => {
    mockWrite.mockRejectedValue(new Error('Document was modified by another process (mtime mismatch). Please reload and try again.'));
    expect(await rewrite()).toMatchObject({ success: false, error: expect.stringContaining('modified by another process') });
    expect(postLibrarianWriteAnnouncement).not.toHaveBeenCalled();
  });

  it('creates a new file only while its path is free, and never says a file was there (#1090)', async () => {
    nothingThere();
    expect((await rewrite()).success).toBe(true);
    expect((await rewrite({ expected_mtime: 99 })).success).toBe(true);
    const create = [expect.anything(), `${TEXT}More.\n`, undefined, { createOnly: true, announced: true }];
    expect(mockWrite.mock.calls).toEqual([create, create]);
  });

  it('refuses, and announces nothing, when a file takes the path before the new one is written (#1090)', async () => {
    nothingThere();
    mockWrite.mockRejectedValue(Object.assign(new Error('Something is already at Plan.md; nothing was written.'), { code: 'PATH_TAKEN' }));
    const res = await rewrite();
    expect(res).toMatchObject({ success: false, error: expect.stringMatching(/something is there now.*Read it with doc_read_file/) });
    expect(postLibrarianWriteAnnouncement).not.toHaveBeenCalled();
  });

  it('refuses to write where something it could not read already is (#1090)', async () => {
    nothingThere();
    (repos.docMountFileLinks.findByMountPointAndPath as jest.Mock).mockResolvedValue({ id: 'link-1', fileType: 'blob' });
    expect((await rewrite()).success).toBe(false);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('asks for its refusal to be told when a file it cannot read as text is there', async () => {
    nothingThere();
    (repos.docMountFileLinks.findByMountPointAndPath as jest.Mock).mockResolvedValue({ id: 'link-1', fileType: 'blob' });
    await rewrite({ expected_mtime: 99 });
    expect(mockWrite.mock.calls).toEqual([[expect.anything(), `${TEXT}More.\n`, 99, { mergeBase: null }]]);
  });
});
