/**
 * @jest-environment node
 *
 * The stored files a `files` export carries (refactor 4.17 file identity
 * §5.9, Phase 10): every live link with meta, wherever it sits, as a
 * `library_file` record keyed by link id. Nothing here needs a `files` row:
 * a row is read only for the caption of a link that has none, while rows are
 * still written.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/instance-settings', () => ({
  getUserUploadsMountPointId: jest.fn(async () => 'mp-uploads'),
  getLanternBackgroundsMountPointId: jest.fn(async () => 'mp-lantern'),
  getGeneralMountPointId: jest.fn(async () => 'mp-general'),
}));

jest.mock('@/lib/projects/project-file-stats', () => ({
  projectOwnStoreId: jest.fn(async (projectId: string) => (projectId === 'proj-1' ? 'mp-project' : null)),
}));

import {
  libraryFileRecord,
  listExportableLibraryFiles,
  loadLibraryFileContext,
} from '@/lib/export/library-files';

const NOW = '2026-12-12T10:00:00.000Z';

const link = (id: string, mountPointId: string, relativePath: string, description = '') => ({
  id,
  fileId: `content-${id}`,
  mountPointId,
  relativePath,
  fileName: relativePath.split('/').pop() as string,
  originalFileName: null,
  originalMimeType: 'image/png',
  description,
  sha256: 'a'.repeat(64),
  fileSizeBytes: 3,
  fileType: 'blob',
  source: 'database',
  createdAt: NOW,
  updatedAt: NOW,
});

const meta = (linkId: string, createdAt = NOW, category = 'IMAGE') => ({
  linkId, category, source: 'GENERATED', width: 1, height: 2, generationKey: 'k', tags: ['tag-1'], createdAt, updatedAt: createdAt,
});

const LINKS = [
  link('link-upload', 'mp-uploads', 'chat/plate.webp'),
  link('link-project', 'mp-project', 'docs/drafts/notes.webp', 'Draft notes'),
  link('link-vault', 'mp-vault', 'images/ada.webp'),
  link('link-lantern', 'mp-lantern', 'backdrop.webp'),
  link('link-archived', 'mp-uploads', 'archives/old.webp'),
];

function makeRepos() {
  return {
    docMountPoints: {
      findAllOrThrow: jest.fn(async () => ['mp-uploads', 'mp-project', 'mp-vault', 'mp-lantern'].map((id) => ({ id }))),
      findById: jest.fn(async (id: string) => ({ id, storeType: id === 'mp-vault' ? 'character' : 'documents' })),
    },
    docMountLinkMeta: {
      findInMountPointsOrThrow: jest.fn(async () => [
        { mountPointId: 'mp-uploads', meta: meta('link-upload', '2026-12-12T10:03:00.000Z') },
        { mountPointId: 'mp-project', meta: meta('link-project', '2026-12-12T10:01:00.000Z', 'DOCUMENT') },
        { mountPointId: 'mp-vault', meta: meta('link-vault', '2026-12-12T10:02:00.000Z', 'AVATAR') },
        { mountPointId: 'mp-lantern', meta: meta('link-lantern', '2026-12-12T10:04:00.000Z') },
        { mountPointId: 'mp-uploads', meta: meta('link-archived', '2026-12-12T10:05:00.000Z', 'EXPORT') },
      ]),
      findSubjectsByLinkIdsOrThrow: jest.fn(async () => new Map([['link-upload', ['chat-1', 'msg-1']]])),
    },
    docMountFileLinks: {
      findByIdsWithContentOrThrow: jest.fn(async (ids: string[]) => LINKS.filter((l) => ids.includes(l.id))),
    },
    // The row behind the uncaptioned upload still carries the auto-description.
    files: {
      findByIdsOrMountLinkIds: jest.fn(async () => [{ id: 'row-upload', mountLinkId: 'link-upload', description: 'A plate of oysters' }]),
    },
    docMountLinkAliases: { findLegacyFileIdsByLinkId: jest.fn(async () => []) },
    projects: { findAll: jest.fn(async () => [{ id: 'proj-1' }, { id: 'proj-2' }]) },
    characters: {},
    groups: {},
  };
}

describe('listExportableLibraryFiles', () => {
  it('lists every live link with meta, oldest first, a user folder named archives/ included', async () => {
    const entries = await listExportableLibraryFiles(makeRepos() as never);
    expect(entries.map((e) => e.link.id)).toEqual(['link-project', 'link-vault', 'link-upload', 'link-lantern', 'link-archived']);
  });

  it('narrows to the ids asked for', async () => {
    const entries = await listExportableLibraryFiles(makeRepos() as never, ['link-vault', 'link-archived', 'link-missing']);
    expect(entries.map((e) => e.link.id)).toEqual(['link-vault', 'link-archived']);
  });

  it('leaves out a BACKUP or ARCHIVE category, wherever it sits', async () => {
    const repos = makeRepos();
    repos.docMountLinkMeta.findInMountPointsOrThrow.mockResolvedValue([
      { mountPointId: 'mp-uploads', meta: meta('link-upload', NOW, 'BACKUP') },
      { mountPointId: 'mp-project', meta: meta('link-project', NOW, 'ARCHIVE') },
      { mountPointId: 'mp-vault', meta: meta('link-vault', NOW, 'AVATAR') },
    ] as never);
    const entries = await listExportableLibraryFiles(repos as never);
    expect(entries.map((e) => e.link.id)).toEqual(['link-vault']);
  });

  it('fails rather than listing nothing when the stores, meta or links cannot be read', async () => {
    for (const fail of [
      (r: ReturnType<typeof makeRepos>) => r.docMountPoints.findAllOrThrow.mockRejectedValue(new Error('stores unreadable')),
      (r: ReturnType<typeof makeRepos>) => r.docMountLinkMeta.findInMountPointsOrThrow.mockRejectedValue(new Error('meta unreadable')),
      (r: ReturnType<typeof makeRepos>) => r.docMountFileLinks.findByIdsWithContentOrThrow.mockRejectedValue(new Error('links unreadable')),
    ]) {
      const repos = makeRepos();
      fail(repos);
      await expect(listExportableLibraryFiles(repos as never)).rejects.toThrow('unreadable');
    }
  });

  it('fails rather than dropping subjects when they cannot be read', async () => {
    const repos = makeRepos();
    const entries = await listExportableLibraryFiles(repos as never);
    repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow.mockRejectedValue(new Error('subjects unreadable'));
    await expect(loadLibraryFileContext(entries, repos as never)).rejects.toThrow('subjects unreadable');
  });
});

describe('library_file records', () => {
  it('say which store and project each file sat in, carry its meta and subjects, and fall back to the row caption', async () => {
    const repos = makeRepos();
    const entries = await listExportableLibraryFiles(repos as never);
    const context = await loadLibraryFileContext(entries, repos as never);
    const records = new Map(entries.map((entry) => [entry.link.id, libraryFileRecord(entry, context, 'image/webp')]));

    expect(records.get('link-upload')).toEqual({
      id: 'link-upload',
      fileName: 'plate.webp',
      originalFileName: null,
      mimeType: 'image/webp',
      originalMimeType: 'image/png',
      fileType: 'blob',
      sha256: 'a'.repeat(64),
      size: 3,
      description: 'A plate of oysters',
      folder: 'chat',
      storeKind: 'uploads',
      projectId: null,
      meta: {
        category: 'IMAGE', source: 'GENERATED', width: 1, height: 2, generationPrompt: null, generationModel: null,
        generationRevisedPrompt: null, generationKey: 'k', generationModeration: null, tags: ['tag-1'],
        createdAt: '2026-12-12T10:03:00.000Z', updatedAt: '2026-12-12T10:03:00.000Z',
      },
      subjects: ['chat-1', 'msg-1'],
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(records.get('link-project')).toMatchObject({
      storeKind: 'project', projectId: 'proj-1', folder: 'docs/drafts', description: 'Draft notes', subjects: [],
    });
    expect(records.get('link-vault')).toMatchObject({ storeKind: 'character-vault', projectId: null });
    expect(records.get('link-lantern')).toMatchObject({ storeKind: 'lantern-backgrounds', folder: '' });
    // Only the uncaptioned link's row was asked for its caption.
    expect(repos.files.findByIdsOrMountLinkIds).toHaveBeenCalledWith(['link-vault', 'link-upload', 'link-lantern', 'link-archived']);
  });

  it('says so when the bytes could not be read', async () => {
    const repos = makeRepos();
    const [entry] = await listExportableLibraryFiles(repos as never, ['link-vault']);
    const record = libraryFileRecord(entry, await loadLibraryFileContext([entry], repos as never), null);
    expect(record).toMatchObject({ _bytesMissing: true, mimeType: 'image/png' });
  });
});
