/**
 * `GET /api/v1/files` (refactor 4.17 Phase 8 part 2): the stored files are
 * the live links with meta, in any store, by link id; archive bundles and
 * backups are still their `files` rows. Filters: category (meta's, or the
 * row's for ARCHIVE / BACKUP), projectId (the project's own store),
 * filter=general (no project's own store), folderPath (the folder in its store).
 */

import { NextRequest } from 'next/server';

import { handleGet } from '@/app/api/v1/files/handlers/get';
import { listExportableLibraryFiles, loadLibraryFileContext } from '@/lib/export/library-files';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});
jest.mock('@/lib/export/library-files', () => ({
  listExportableLibraryFiles: jest.fn(),
  loadLibraryFileContext: jest.fn(),
}));

function entry(id: string, mountPointId: string, relativePath: string, createdAt: string, extra: { category?: string; description?: string } = {}) {
  return {
    link: {
      id,
      mountPointId,
      relativePath,
      fileName: relativePath.split('/').pop(),
      originalFileName: relativePath.split('/').pop(),
      originalMimeType: 'text/plain',
      description: extra.description ?? '',
      sha256: 'a'.repeat(64),
      fileSizeBytes: 10,
      createdAt,
      updatedAt: createdAt,
    },
    meta: { linkId: id, category: extra.category ?? 'DOCUMENT', source: 'UPLOADED', width: null, height: null, tags: [] },
  };
}

const ARCHIVE_ROW = {
  id: 'archive-row',
  originalFilename: 'character-archive.qtap',
  mimeType: 'application/octet-stream',
  size: 99,
  category: 'ARCHIVE',
  description: null,
  projectId: null,
  folderPath: '/archives/',
  storageKey: 'archive-row/character-archive.qtap',
  mountLinkId: null,
  width: null,
  height: null,
  fileStatus: 'ok',
  createdAt: '2024-01-05T00:00:00.000Z',
  updatedAt: '2024-01-05T00:00:00.000Z',
};

const request = (query: string) => ({ nextUrl: new URL(`https://localhost:3000/api/v1/files${query}`) }) as unknown as NextRequest;

describe('files collection GET handler', () => {
  let ctx: any;

  beforeEach(() => {
    jest.clearAllMocks();
    ctx = {
      user: { id: 'user-1' },
      repos: {
        files: {
          findByCategory: jest.fn(async (category: string) => (category === 'ARCHIVE' ? [ARCHIVE_ROW] : [])),
          findAll: jest.fn(),
        },
      },
    };
    jest.mocked(listExportableLibraryFiles).mockResolvedValue([
      entry('link-older', 'uploads-store', 'uploads/older.txt', '2024-01-01T00:00:00.000Z'),
      entry('link-project', 'project-store', 'project.txt', '2024-01-03T00:00:00.000Z'),
      entry('link-newer', 'uploads-store', 'notes/newer.txt', '2024-01-02T00:00:00.000Z', { description: 'my notes' }),
      entry('link-pic', 'lantern-store', 'tool/pic.webp', '2024-01-04T00:00:00.000Z', { category: 'IMAGE' }),
    ] as never);
    jest.mocked(loadLibraryFileContext).mockResolvedValue({
      subjects: new Map(),
      rowDescriptions: new Map([['link-older', 'a caption only the old row held']]),
      storeKinds: new Map(),
      projectByStore: new Map([['project-store', 'project-1']]),
    } as never);
  });

  it('lists links with meta and archive rows, newest first, links by their link ids', async () => {
    const response = await handleGet(request(''), ctx);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.files.map((f: { id: string }) => f.id)).toEqual(['archive-row', 'link-pic', 'link-project', 'link-newer', 'link-older']);
    const newer = body.files.find((f: { id: string }) => f.id === 'link-newer');
    expect(newer).toMatchObject({
      fileId: 'link-newer',
      filepath: '/api/v1/files/link-newer',
      originalFilename: 'newer.txt',
      category: 'DOCUMENT',
      projectId: null,
      folderPath: '/notes/',
      description: 'my notes',
    });
    // A caption held only by an older row is read through its link.
    expect(body.files.find((f: { id: string }) => f.id === 'link-older').description).toBe('a caption only the old row held');
    expect(ctx.repos.files.findAll).not.toHaveBeenCalled();
  });

  it('filter=general leaves out files in a project\'s own store', async () => {
    const body = await (await handleGet(request('?filter=general'), ctx)).json();
    expect(body.files.map((f: { id: string }) => f.id)).toEqual(['archive-row', 'link-pic', 'link-newer', 'link-older']);
  });

  it('projectId lists the files in that project\'s own store, with its id', async () => {
    const body = await (await handleGet(request('?projectId=project-1'), ctx)).json();
    expect(body.files).toHaveLength(1);
    expect(body.files[0]).toMatchObject({ id: 'link-project', projectId: 'project-1' });
  });

  it('filters by normalized folder path', async () => {
    const body = await (await handleGet(request('?folderPath=notes'), ctx)).json();
    expect(body.files.map((f: { id: string }) => f.id)).toEqual(['link-newer']);
  });

  it('category filters by the meta\'s category', async () => {
    const body = await (await handleGet(request('?category=IMAGE'), ctx)).json();
    expect(body.files.map((f: { id: string }) => f.id)).toEqual(['link-pic']);
    expect(ctx.repos.files.findByCategory).not.toHaveBeenCalled();
  });

  it('category=ARCHIVE lists the archive bundles\' rows exactly as before, and reads no links', async () => {
    const body = await (await handleGet(request('?category=ARCHIVE'), ctx)).json();

    expect(listExportableLibraryFiles).not.toHaveBeenCalled();
    expect(body.files).toHaveLength(1);
    expect(body.files[0]).toMatchObject({
      id: 'archive-row',
      fileId: 'archive-row',
      originalFilename: 'character-archive.qtap',
      category: 'ARCHIVE',
      size: 99,
    });
  });

  it('answers 500 when the stored files cannot be read', async () => {
    jest.mocked(listExportableLibraryFiles).mockRejectedValueOnce(new Error('mount index unreadable'));
    const response = await handleGet(request(''), ctx);
    expect(response.status).toBe(500);
  });
});
