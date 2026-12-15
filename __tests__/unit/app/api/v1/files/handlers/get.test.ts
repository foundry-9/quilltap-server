/**
 * `GET /api/v1/files` (refactor 4.17 Phase 8 part 2, Phase 11): the stored
 * files are the live links with meta, in any store, by link id; archive
 * bundles are listed from their `bundle.json` sidecars by their id; nothing
 * is a backup. Filters: category (meta's; ARCHIVE lists the bundles, BACKUP
 * nothing), projectId (the project's own store), filter=general (no project's
 * own store), folderPath (the folder in its store; `/archives` for a bundle).
 */

import { NextRequest } from 'next/server';

import { handleGet } from '@/app/api/v1/files/handlers/get';
import { listExportableLibraryFiles, loadLibraryFileContext } from '@/lib/export/library-files';
import { listArchiveBundles } from '@/lib/characters/archive-bundles';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});
jest.mock('@/lib/characters/archive-bundles', () => ({
  listArchiveBundles: jest.fn(),
}));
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

const ARCHIVE_ID = '00000000-0000-4000-8000-0000000000a1';
const ARCHIVE_SIDECAR = {
  id: ARCHIVE_ID,
  sha256: 'b'.repeat(64),
  size: 99,
  originalFilename: '2024-01-05T00-00-00-000Z-character-archive.qtap',
  mimeType: 'application/octet-stream',
  createdAt: '2024-01-05T00:00:00.000Z',
  updatedAt: '2024-01-06T00:00:00.000Z',
};

const request = (query: string) => ({ nextUrl: new URL(`https://localhost:3000/api/v1/files${query}`) }) as unknown as NextRequest;

describe('files collection GET handler', () => {
  let ctx: any;

  beforeEach(() => {
    jest.clearAllMocks();
    ctx = { user: { id: 'user-1' }, repos: {} };
    jest.mocked(listArchiveBundles).mockResolvedValue([ARCHIVE_SIDECAR]);
    jest.mocked(listExportableLibraryFiles).mockResolvedValue([
      entry('link-older', 'uploads-store', 'uploads/older.txt', '2024-01-01T00:00:00.000Z'),
      entry('link-project', 'project-store', 'project.txt', '2024-01-03T00:00:00.000Z'),
      entry('link-newer', 'uploads-store', 'notes/newer.txt', '2024-01-02T00:00:00.000Z', { description: 'my notes' }),
      entry('link-pic', 'lantern-store', 'tool/pic.webp', '2024-01-04T00:00:00.000Z', { category: 'IMAGE' }),
    ] as never);
    jest.mocked(loadLibraryFileContext).mockResolvedValue({
      subjects: new Map(),
      storeKinds: new Map(),
      projectByStore: new Map([['project-store', 'project-1']]),
    } as never);
  });

  it('lists links with meta and archive bundles, newest first, links by their link ids', async () => {
    const response = await handleGet(request(''), ctx);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.files.map((f: { id: string }) => f.id)).toEqual([ARCHIVE_ID, 'link-pic', 'link-project', 'link-newer', 'link-older']);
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
    // The caption is the link's alone (an older row's was moved onto its link
    // in refactor 4.17 Phase 11); an uncaptioned link has none.
    expect(body.files.find((f: { id: string }) => f.id === 'link-older').description).toBeNull();
  });

  it('filter=general leaves out files in a project\'s own store', async () => {
    const body = await (await handleGet(request('?filter=general'), ctx)).json();
    expect(body.files.map((f: { id: string }) => f.id)).toEqual([ARCHIVE_ID, 'link-pic', 'link-newer', 'link-older']);
  });

  it('projectId lists the files in that project\'s own store, with its id', async () => {
    const body = await (await handleGet(request('?projectId=project-1'), ctx)).json();
    expect(body.files).toHaveLength(1);
    expect(body.files[0]).toMatchObject({ id: 'link-project', projectId: 'project-1' });
    expect(listArchiveBundles).not.toHaveBeenCalled();
  });

  it('filters by normalized folder path', async () => {
    const body = await (await handleGet(request('?folderPath=notes'), ctx)).json();
    expect(body.files.map((f: { id: string }) => f.id)).toEqual(['link-newer']);
  });

  it('folderPath=/archives lists the bundles', async () => {
    const body = await (await handleGet(request('?folderPath=/archives'), ctx)).json();
    expect(body.files.map((f: { id: string }) => f.id)).toEqual([ARCHIVE_ID]);
  });

  it('category filters by the meta\'s category', async () => {
    const body = await (await handleGet(request('?category=IMAGE'), ctx)).json();
    expect(body.files.map((f: { id: string }) => f.id)).toEqual(['link-pic']);
    expect(listArchiveBundles).not.toHaveBeenCalled();
  });

  it('category=ARCHIVE lists the archive bundles from their sidecars in the old row shape, and reads no links', async () => {
    const body = await (await handleGet(request('?category=ARCHIVE'), ctx)).json();

    expect(listExportableLibraryFiles).not.toHaveBeenCalled();
    expect(body.files).toEqual([
      {
        id: ARCHIVE_ID,
        fileId: ARCHIVE_ID,
        originalFilename: ARCHIVE_SIDECAR.originalFilename,
        filename: ARCHIVE_SIDECAR.originalFilename,
        filepath: `/api/v1/files/${ARCHIVE_ID}`,
        mimeType: 'application/octet-stream',
        size: 99,
        category: 'ARCHIVE',
        description: null,
        projectId: null,
        folderPath: '/archives/',
        width: null,
        height: null,
        fileStatus: 'ok',
        createdAt: ARCHIVE_SIDECAR.createdAt,
        updatedAt: ARCHIVE_SIDECAR.updatedAt,
      },
    ]);
  });

  it('category=BACKUP is accepted and lists nothing', async () => {
    const response = await handleGet(request('?category=BACKUP'), ctx);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.files).toEqual([]);
    expect(listExportableLibraryFiles).not.toHaveBeenCalled();
    expect(listArchiveBundles).not.toHaveBeenCalled();
  });

  it('answers 500 when the stored files cannot be read', async () => {
    jest.mocked(listExportableLibraryFiles).mockRejectedValueOnce(new Error('mount index unreadable'));
    const response = await handleGet(request(''), ctx);
    expect(response.status).toBe(500);
  });
});
