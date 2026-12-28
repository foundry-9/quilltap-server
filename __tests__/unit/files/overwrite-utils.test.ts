/**
 * Tests for file overwrite utilities (refactor 4.17 Phase 8 part 2).
 *
 * `findOverwritten` finds a stored file Quilltap filed with meta under the same
 * name in the store and folder an upload lands in (a project's own store at the
 * chosen folder; Quilltap Uploads `uploads/` or `images/` without a project).
 * It only looks: the upload is written onto the file (S8.P4,
 * `__tests__/integration/lib/files/replace-by-upload.integration.test.ts`). Rows written before part 2 gave their links meta,
 * so an older file is found the same way.
 */

import { findOverwritten } from '@/lib/files/overwrite-utils';
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge';

jest.mock('@/lib/file-storage/project-store-bridge', () => ({
  getProjectDocumentStore: jest.fn(async () => ({ mountPointId: 'project-store', mountPointName: 'Project' })),
}));
jest.mock('@/lib/logging/create-logger', () => ({
  createLogger: () => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

function link(id: string, mountPointId: string, relativePath: string, originalFileName?: string) {
  return {
    id,
    mountPointId,
    relativePath,
    fileName: relativePath.split('/').pop()!,
    originalFileName: originalFileName ?? relativePath.split('/').pop()!,
    originalMimeType: 'text/plain',
    sha256: 'abc',
    fileSizeBytes: 100,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

/** `filed` links carry meta in their store. */
function makeRepos(filed: ReturnType<typeof link>[]) {
  return {
    docMountLinkMeta: {
      findInMountPoints: jest.fn(async (ids: string[]) =>
        filed.filter((l) => ids.includes(l.mountPointId)).map((l) => ({ mountPointId: l.mountPointId, meta: { linkId: l.id, category: 'DOCUMENT', source: 'UPLOADED', tags: [] } }))),
      findByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.map((id) => [id, { linkId: id, category: 'DOCUMENT', source: 'UPLOADED', tags: [] }]))),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) => filed.filter((l) => ids.includes(l.id))),
    },
  } as never;
}

describe('findOverwritten', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns null when nothing of that name is filed there', async () => {
    const result = await findOverwritten(makeRepos([link('l1', 'project-store', 'docs/other.txt')]), {
      projectId: 'proj-001', folderPath: '/docs/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result).toBeNull();
  });

  it('finds a same-named file in the project store\'s folder', async () => {
    const existing = link('l1', 'project-store', 'docs/notes.txt');
    const result = await findOverwritten(makeRepos([existing]), {
      projectId: 'proj-001', folderPath: '/docs/', filename: 'notes.txt', category: 'DOCUMENT',
    });

    expect(result?.linkId).toBe('l1');
  });

  it('a same-named file in another folder of the store is not replaced', async () => {
    const result = await findOverwritten(makeRepos([link('l1', 'project-store', 'notes.txt')]), {
      projectId: 'proj-001', folderPath: '/docs/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result).toBeNull();
  });

  it('matches by the name it was uploaded under (a transcoded picture keeps its original name)', async () => {
    const picture = link('l2', 'project-store', 'photo.webp', 'photo.png');
    const result = await findOverwritten(makeRepos([picture]), {
      projectId: 'proj-001', folderPath: '/', filename: 'photo.png', category: 'IMAGE',
    });
    expect(result?.linkId).toBe('l2');
  });

  it('a project-less upload looks in Quilltap Uploads uploads/ (images/ for a picture)', async () => {
    const doc = link('l3', 'mock-uploads-mount', 'uploads/notes.txt');
    const pic = link('l4', 'mock-uploads-mount', 'images/notes.txt');
    const repos = makeRepos([doc, pic]);

    const asDocument = await findOverwritten(repos, { projectId: null, folderPath: '/', filename: 'notes.txt', category: 'DOCUMENT' });
    expect(asDocument?.linkId).toBe('l3');
    const asImage = await findOverwritten(repos, { projectId: null, folderPath: '/', filename: 'notes.txt', category: 'IMAGE' });
    expect(asImage?.linkId).toBe('l4');
  });

  it('a project-less upload with a folder matches only a same-named file in that folder of Quilltap Uploads', async () => {
    const letters = link('l6', 'mock-uploads-mount', 'Letters/notes.txt');
    const drafts = link('l7', 'mock-uploads-mount', 'Drafts/notes.txt');
    const atRoot = link('l8', 'mock-uploads-mount', 'uploads/notes.txt');
    const repos = makeRepos([letters, drafts, atRoot]);

    // Same name, same folder: replaced, and only that one.
    const same = await findOverwritten(repos, { projectId: null, folderPath: '/Letters/', filename: 'notes.txt', category: 'DOCUMENT' });
    expect(same?.linkId).toBe('l6');

    // Same name, another folder: nothing replaced, both kept.
    const other = await findOverwritten(repos, { projectId: null, folderPath: '/Archive/', filename: 'notes.txt', category: 'DOCUMENT' });
    expect(other).toBeNull();
  });

  it('a project upload matches the folder the store bridge files it under (its names made safe)', async () => {
    const existing = link('l9', 'project-store', 'Odd_Name/notes.txt');
    const result = await findOverwritten(makeRepos([existing]), {
      projectId: 'proj-001', folderPath: '/Odd:Name/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result?.linkId).toBe('l9');
  });

  it('returns null when the project has no store to upload into', async () => {
    jest.mocked(getProjectDocumentStore).mockResolvedValueOnce(null);
    const result = await findOverwritten(makeRepos([link('l1', 'project-store', 'notes.txt')]), {
      projectId: 'proj-001', folderPath: '/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result).toBeNull();
  });
});
