/**
 * @jest-environment node
 *
 * Tests for file overwrite utilities (refactor 4.17 Phase 8 part 2).
 *
 * `findAndPrepareOverwrite` finds a stored file Quilltap filed with meta under
 * the same name in the store and folder an upload lands in (a project's own
 * store at the chosen folder; Quilltap Uploads `uploads/` or `images/`
 * without a project), reads its subjects, and removes it where it is so the
 * upload takes its place. Rows written before part 2 gave their links meta,
 * so an older file is found the same way.
 */

import { findAndPrepareOverwrite } from '@/lib/files/overwrite-utils';
import { cleanupThumbnails } from '@/lib/files/thumbnail-utils';
import { deleteFile } from '@/lib/mount-index/file-ops';
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge';

jest.mock('@/lib/files/thumbnail-utils', () => ({
  canGenerateThumbnail: jest.fn((mimeType: string) => mimeType.startsWith('image/')),
  cleanupThumbnails: jest.fn(async () => undefined),
}));
jest.mock('@/lib/mount-index/file-ops', () => ({
  deleteFile: jest.fn(async () => ({ deleted: true })),
}));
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

/** `filed` links carry meta in their store; `subjects` by link id; `rows` are older `files` rows recording a link. */
function makeRepos(
  filed: ReturnType<typeof link>[],
  subjects: Record<string, string[]> = {},
  rows: Array<{ id: string; mountLinkId: string }> = [],
) {
  return {
    files: {
      findByMountLinkId: jest.fn(async (linkId: string) => rows.find((row) => row.mountLinkId === linkId) ?? null),
      findById: jest.fn(async () => null),
      delete: jest.fn(async () => true),
    },
    docMountLinkAliases: {
      findLegacyFileIdsByLinkId: jest.fn(async () => []),
    },
    docMountLinkMeta: {
      findInMountPoints: jest.fn(async (ids: string[]) =>
        filed.filter((l) => ids.includes(l.mountPointId)).map((l) => ({ mountPointId: l.mountPointId, meta: { linkId: l.id, category: 'DOCUMENT', source: 'UPLOADED', tags: [] } }))),
      findByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.map((id) => [id, { linkId: id, category: 'DOCUMENT', source: 'UPLOADED', tags: [] }]))),
      findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter((id) => subjects[id]).map((id) => [id, subjects[id]]))),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) => filed.filter((l) => ids.includes(l.id))),
    },
  } as never;
}

describe('findAndPrepareOverwrite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns null when nothing of that name is filed there', async () => {
    const result = await findAndPrepareOverwrite(makeRepos([link('l1', 'project-store', 'docs/other.txt')]), {
      projectId: 'proj-001', folderPath: '/docs/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result).toBeNull();
    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('finds a same-named file in the project store\'s folder, reads its subjects and removes it where it is', async () => {
    const existing = link('l1', 'project-store', 'docs/notes.txt');
    const result = await findAndPrepareOverwrite(makeRepos([existing], { l1: ['chat-1'] }), {
      projectId: 'proj-001', folderPath: '/docs/', filename: 'notes.txt', category: 'DOCUMENT',
    });

    expect(result?.replaced.linkId).toBe('l1');
    expect(result?.replacedSubjects).toEqual(['chat-1']);
    expect(deleteFile).toHaveBeenCalledWith({ mountPointId: 'project-store', relativePath: 'docs/notes.txt' });
    expect(cleanupThumbnails).not.toHaveBeenCalled();
  });

  it('a same-named file in another folder of the store is not replaced', async () => {
    const result = await findAndPrepareOverwrite(makeRepos([link('l1', 'project-store', 'notes.txt')]), {
      projectId: 'proj-001', folderPath: '/docs/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result).toBeNull();
  });

  it('matches by the name it was uploaded under (a transcoded picture keeps its original name)', async () => {
    const picture = link('l2', 'project-store', 'photo.webp', 'photo.png');
    const result = await findAndPrepareOverwrite(makeRepos([picture]), {
      projectId: 'proj-001', folderPath: '/', filename: 'photo.png', category: 'IMAGE',
    });
    expect(result?.replaced.linkId).toBe('l2');
    // A picture's cached thumbnails go with it.
    expect(cleanupThumbnails).toHaveBeenCalledWith('l2');
  });

  it('takes an older file\'s files row with its link (a file stored before 4.18)', async () => {
    const repos = makeRepos([link('l5', 'project-store', 'docs/old.txt')], {}, [{ id: 'row-5', mountLinkId: 'l5' }]) as unknown as {
      files: { delete: jest.Mock }
    };
    const result = await findAndPrepareOverwrite(repos as never, {
      projectId: 'proj-001', folderPath: '/docs/', filename: 'old.txt', category: 'DOCUMENT',
    });
    expect(result?.replaced.linkId).toBe('l5');
    expect(deleteFile).toHaveBeenCalledWith({ mountPointId: 'project-store', relativePath: 'docs/old.txt' });
    expect(repos.files.delete).toHaveBeenCalledWith('row-5');
  });

  it('a project-less upload looks in Quilltap Uploads uploads/ (images/ for a picture)', async () => {
    const doc = link('l3', 'mock-uploads-mount', 'uploads/notes.txt');
    const pic = link('l4', 'mock-uploads-mount', 'images/notes.txt');
    const repos = makeRepos([doc, pic]);

    const asDocument = await findAndPrepareOverwrite(repos, { projectId: null, folderPath: '/', filename: 'notes.txt', category: 'DOCUMENT' });
    expect(asDocument?.replaced.linkId).toBe('l3');
    const asImage = await findAndPrepareOverwrite(repos, { projectId: null, folderPath: '/', filename: 'notes.txt', category: 'IMAGE' });
    expect(asImage?.replaced.linkId).toBe('l4');
  });

  it('a project-less upload with a folder matches only a same-named file in that folder of Quilltap Uploads', async () => {
    const letters = link('l6', 'mock-uploads-mount', 'Letters/notes.txt');
    const drafts = link('l7', 'mock-uploads-mount', 'Drafts/notes.txt');
    const atRoot = link('l8', 'mock-uploads-mount', 'uploads/notes.txt');
    const repos = makeRepos([letters, drafts, atRoot]);

    // Same name, same folder: replaced, and only that one.
    const same = await findAndPrepareOverwrite(repos, { projectId: null, folderPath: '/Letters/', filename: 'notes.txt', category: 'DOCUMENT' });
    expect(same?.replaced.linkId).toBe('l6');
    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith({ mountPointId: 'mock-uploads-mount', relativePath: 'Letters/notes.txt' });

    // Same name, another folder: nothing replaced, both kept.
    jest.mocked(deleteFile).mockClear();
    const other = await findAndPrepareOverwrite(repos, { projectId: null, folderPath: '/Archive/', filename: 'notes.txt', category: 'DOCUMENT' });
    expect(other).toBeNull();
    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('a project upload matches the folder the store bridge files it under (its names made safe)', async () => {
    const existing = link('l9', 'project-store', 'Odd_Name/notes.txt');
    const result = await findAndPrepareOverwrite(makeRepos([existing]), {
      projectId: 'proj-001', folderPath: '/Odd:Name/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result?.replaced.linkId).toBe('l9');
  });

  it('returns null when the project has no store to upload into', async () => {
    jest.mocked(getProjectDocumentStore).mockResolvedValueOnce(null);
    const result = await findAndPrepareOverwrite(makeRepos([link('l1', 'project-store', 'notes.txt')]), {
      projectId: 'proj-001', folderPath: '/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result).toBeNull();
  });

  it('continues when the store refuses the removal, and keeps an older file\'s row', async () => {
    jest.mocked(deleteFile).mockRejectedValueOnce(new Error('store disabled'));
    const repos = makeRepos([link('l1', 'project-store', 'notes.txt')], {}, [{ id: 'row-1', mountLinkId: 'l1' }]) as unknown as {
      files: { delete: jest.Mock }
    };
    const result = await findAndPrepareOverwrite(repos as never, {
      projectId: 'proj-001', folderPath: '/', filename: 'notes.txt', category: 'DOCUMENT',
    });
    expect(result?.replaced.linkId).toBe('l1');
    expect(repos.files.delete).not.toHaveBeenCalled();
  });
});
