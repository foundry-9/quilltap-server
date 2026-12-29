/**
 * Diagram files are documents (#768). `doc_write_file`, `doc_str_replace`,
 * `doc_insert_text` and `doc_read_file` round-trip an `.svg`, a `.mmd` and a
 * `.dot` file in a database-backed store and a folder-backed one; before, all
 * four refused them as "not a supported text format". `doc_grep` finds text
 * inside a diagram document in a database store, which keeps no chunks of it.
 * The heading and front matter tools refuse a diagram file.
 *
 * The text-file door and the matcher are real; the store beneath the document
 * core is an in-memory map.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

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
    // Nothing is on disk at a new file's path.
    statResolvedFile: jest.fn(async () => null),
    writeFileWithMtimeCheck: jest.fn().mockResolvedValue({ mtime: 1700000000000 }),
    getAccessibleMountPoints: jest.fn().mockResolvedValue([]),
    resolveMountPointRef: jest.fn(),
    // The real door: what these tests prove is that the tools accept diagram files.
    isTextFile: (p: string) => jest.requireActual('@/lib/mount-index/text-file-types').isTextFilePath(p),
    PathResolutionError,
    findUniqueMatch: matching.findUniqueMatch,
    findAllMatches: matching.findAllMatches,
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
  buildDocStoreUriResolver: jest.fn(async () => ({
    uriForMount: (name: string, _id: string, relativePath: string) => `qtap://${name}/${relativePath}`,
  })),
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
  listDatabaseBlobTexts: jest.fn().mockResolvedValue([]),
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
  const docMountDocuments = { findByMountPointId: jest.fn().mockResolvedValue([]) };
  const projects = { findById: jest.fn().mockResolvedValue(null), findByIdRaw: jest.fn().mockResolvedValue(null), canCharacterParticipate: jest.fn().mockResolvedValue(true) };
  return { getRepositories: () => ({ characters, chats, docMountBlobs, docMountPoints, docMountFileLinks, docMountDocuments, projects }) };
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
import { resolveDocEditPath, readFileWithMtime, writeFileWithMtimeCheck, getAccessibleMountPoints } from '@/lib/doc-edit';
import { getRepositories } from '@/lib/repositories/factory';

const mockResolve = resolveDocEditPath as jest.Mock;
const mockRead = readFileWithMtime as jest.Mock;
const mockWrite = writeFileWithMtimeCheck as jest.Mock;
const repos = getRepositories();

const context = { chatId: 'chat-1', userId: 'user-1', projectId: 'project-1', characterId: 'char-1' };

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">\n  <rect width="10" height="10" fill="red"/>\n</svg>\n';
const MERMAID = 'flowchart TD\n  A[Kettle] --> B[Boil]\n';
const DOT = 'graph house {\n  hall -- kitchen;\n}\n';

const STORES = {
  database: (relativePath: string) => ({
    absolutePath: '',
    scope: 'document_store',
    mountPointId: 'mp-db',
    mountPointName: 'Notes',
    mountType: 'database',
    basePath: '',
    relativePath,
  }),
  filesystem: (relativePath: string) => ({
    absolutePath: `/stores/notes/${relativePath}`,
    scope: 'document_store',
    mountPointId: 'mp-fs',
    mountPointName: 'Notes',
    mountType: 'filesystem',
    basePath: '/stores/notes',
    relativePath,
  }),
} as const;

/** The bytes the store holds, by path. */
let files: Map<string, string>;

beforeEach(() => {
  jest.clearAllMocks();
  files = new Map();
  (repos.characters.findById as jest.Mock).mockResolvedValue({ id: 'char-1', name: 'Mabel', systemTransparency: true });
  (repos.chats.findById as jest.Mock).mockResolvedValue({ id: 'chat-1', allowCrossCharacterVaultReads: false, participants: [] });
  mockRead.mockImplementation(async (resolved: { relativePath: string }) => {
    const content = files.get(resolved.relativePath);
    if (content === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return { content, mtime: 1, size: content.length };
  });
  mockWrite.mockImplementation(async (resolved: { relativePath: string }, content: string) => {
    files.set(resolved.relativePath, content);
    return { mtime: 2 };
  });
});

describe.each(Object.keys(STORES) as Array<keyof typeof STORES>)('diagram files in a %s store', (kind) => {
  it.each([
    ['logo.svg', SVG, 'fill="red"', 'fill="navy"'],
    ['diagrams/flow.mmd', MERMAID, 'B[Boil]', 'B[Boil the water]'],
    ['diagrams/house.dot', DOT, 'hall -- kitchen;', 'hall -- kitchen;\n  hall -- study;'],
  ])('%s is written, edited in place and read back', async (relativePath, source, find, replace) => {
    mockResolve.mockResolvedValue(STORES[kind](relativePath));
    const args = { scope: 'document_store', mount_point: 'Notes', path: relativePath };

    const written = await executeDocEditTool('doc_write_file', { ...args, content: source }, context);
    expect(written.error).toBeUndefined();
    expect(written.success).toBe(true);
    expect(files.get(relativePath)).toBe(source);

    const edited = await executeDocEditTool('doc_str_replace', { ...args, find, replace }, context);
    expect(edited.error).toBeUndefined();
    expect(edited.success).toBe(true);
    expect(files.get(relativePath)).toBe(source.replace(find, replace));

    const inserted = await executeDocEditTool('doc_insert_text', { ...args, content: '\n', position: { at: 'end' } }, context);
    expect(inserted.success).toBe(true);

    const read = await executeDocEditTool('doc_read_file', args, context);
    expect(read.error).toBeUndefined();
    expect(inserted.error).toBeUndefined();
    expect(read.success).toBe(true);
    expect(JSON.stringify(read.result)).toContain(JSON.stringify(replace).slice(1, -1));
  });

  it('refuses the heading and front matter tools on a diagram file', async () => {
    mockResolve.mockResolvedValue(STORES[kind]('flow.mmd'));
    files.set('flow.mmd', MERMAID);
    for (const tool of ['doc_read_frontmatter', 'doc_read_heading']) {
      const res = await executeDocEditTool(tool, { scope: 'document_store', mount_point: 'Notes', path: 'flow.mmd', heading: 'x' }, context);
      expect(res.success).toBe(false);
      expect(res.error).toContain('diagram file');
    }
  });
});

describe('doc_grep over a diagram document', () => {
  it('finds text inside a .mmd file of a database store, which keeps no chunks of it', async () => {
    (getAccessibleMountPoints as jest.Mock).mockResolvedValue([
      { id: 'mp-db', name: 'Notes', formerNames: [], basePath: '', mountType: 'database' },
    ]);
    ((repos as unknown as { docMountDocuments: { findByMountPointId: jest.Mock } }).docMountDocuments.findByMountPointId).mockResolvedValue([
      { relativePath: 'diagrams/flow.mmd', content: MERMAID },
      { relativePath: 'notes.md', content: '# Notes\nNothing here.\n' },
    ]);
    const { listDatabaseBlobTexts } = jest.requireMock('@/lib/mount-index/database-store') as { listDatabaseBlobTexts: jest.Mock };
    listDatabaseBlobTexts.mockResolvedValue([]);

    const res = await executeDocEditTool('doc_grep', { query: 'Kettle', scope: 'document_store' }, context);
    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);
    const text = JSON.stringify(res.result);
    expect(text).toContain('diagrams/flow.mmd');
    expect(text).not.toContain('notes.md');
  });

  it.each([0, '0'])('takes max_results %p for the option left out, and refuses a negative one', async (max_results) => {
    (getAccessibleMountPoints as jest.Mock).mockResolvedValue([
      { id: 'mp-db', name: 'Notes', formerNames: [], basePath: '', mountType: 'database' },
    ]);
    ((repos as unknown as { docMountDocuments: { findByMountPointId: jest.Mock } }).docMountDocuments.findByMountPointId).mockResolvedValue([
      { relativePath: 'kettles.md', content: 'Kettle\n'.repeat(150) },
    ]);
    const { listDatabaseBlobTexts } = jest.requireMock('@/lib/mount-index/database-store') as { listDatabaseBlobTexts: jest.Mock };
    listDatabaseBlobTexts.mockResolvedValue([]);

    const res = await executeDocEditTool('doc_grep', { query: 'Kettle', max_results }, context);
    expect(res.error).toBeUndefined();
    expect((res.result as { matches: unknown[] }).matches).toHaveLength(100);

    const refused = await executeDocEditTool('doc_grep', { query: 'Kettle', max_results: -1 }, context);
    expect(refused.error).toContain('"max_results"');
  });
});
