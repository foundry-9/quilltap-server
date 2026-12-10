/**
 * The stored-file door (`lib/files/stored-file-ref.ts`; refactor 4.17, file
 * identity spec §5.1). An id names a stored file — a document-store link —
 * directly, or, while references still hold them, through a `files` row whose
 * bytes a link holds: the row's recorded link (`mountLinkId`) when that still
 * holds the key's content, else the key's store's links to the content by
 * name and time, a `photos/` link only when the store has no other.
 */

import {
  assertLinkId,
  findLinkByContentId,
  findUnstoredLegacyRow,
  legacyRowUrl,
  readUnstoredLegacyRowBytes,
  resolveStoredFileImages,
  linkIdForFileRow,
  resolveStoredFile,
  resolveStoredFileImage,
  resolveStoredFiles,
  StoredFileRefError,
  storedFileUrl,
} from '@/lib/files/stored-file-ref';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/mount-index/read-file', () => ({ readMountFileBytes: jest.fn() }));
jest.mock('@/lib/file-storage/manager', () => ({ fileStorageManager: { downloadFile: jest.fn() } }));

interface Link {
  id: string;
  fileId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  originalFileName?: string | null;
  originalMimeType?: string | null;
  sha256: string;
  createdAt: string;
}

interface Row {
  id: string;
  storageKey: string | null;
  category?: string;
  mimeType?: string;
  sha256?: string;
  mountLinkId?: string | null;
  originalFilename?: string;
  createdAt?: string;
}

const STORE = 'mp-uploads';
const KEY = `mount-blob:${STORE}:blob-1`;

function link(id: string, overrides: Partial<Link> = {}): Link {
  return {
    id,
    fileId: 'content-1',
    mountPointId: STORE,
    relativePath: `chat/${id}.webp`,
    fileName: `${id}.webp`,
    originalFileName: `${id}.webp`,
    originalMimeType: 'image/webp',
    sha256: 'sha-1',
    createdAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRepos(options: {
  links?: Link[];
  rows?: Row[];
  blob?: { id: string; fileId: string } | null;
  /** Retired files.id → link id (`doc_mount_link_aliases`). */
  aliases?: Record<string, string>;
}) {
  const links = options.links ?? [];
  const rows = options.rows ?? [];
  const aliases = options.aliases ?? {};
  return {
    docMountLinkAliases: {
      findLinkIdByLegacyFileId: jest.fn(async (id: string) => aliases[id] ?? null),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => links.find((l) => l.id === id) ?? null),
      findByIdsWithContent: jest.fn(async (ids: string[]) => links.filter((l) => ids.includes(l.id))),
      findByFileId: jest.fn(async (fileId: string) => links.filter((l) => l.fileId === fileId)),
    },
    docMountBlobs: {
      findById: jest.fn(async () => (options.blob === undefined ? { id: 'blob-1', fileId: 'content-1' } : options.blob)),
    },
    files: {
      findById: jest.fn(async (id: string) => rows.find((r) => r.id === id) ?? null),
      findByIds: jest.fn(async (ids: string[]) => rows.filter((r) => ids.includes(r.id))),
    },
  };
}

describe('resolveStoredFile', () => {
  it('a link id resolves to that link', async () => {
    const repos = makeRepos({ links: [link('link-a')] });
    const resolved = await resolveStoredFile('link-a', repos as never);
    expect(resolved).toMatchObject({ linkId: 'link-a', via: 'link' });
    expect(resolved?.link.id).toBe('link-a');
    // A link answers first; the files table is never asked.
    expect(repos.files.findById).not.toHaveBeenCalled();
  });

  it('a legacy row with a recorded link resolves to that link', async () => {
    const repos = makeRepos({
      // The recorded link was created later than the row and is named
      // otherwise: it still wins, because the row recorded it.
      links: [link('link-near', { createdAt: '2026-06-01T00:00:00.000Z' }), link('link-recorded', { createdAt: '2026-09-01T00:00:00.000Z' })],
      rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: 'link-recorded', originalFilename: 'link-near.webp', createdAt: '2026-06-01T00:00:00.000Z' }],
    });
    const resolved = await resolveStoredFile('file-1', repos as never);
    expect(resolved).toMatchObject({ linkId: 'link-recorded', via: 'legacy-row' });
  });

  it('a legacy row whose recorded link is gone falls back to the inferred link', async () => {
    const repos = makeRepos({
      links: [link('link-b')],
      rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: 'link-deleted', originalFilename: 'link-b.webp' }],
    });
    expect(await resolveStoredFile('file-1', repos as never)).toMatchObject({ linkId: 'link-b', via: 'legacy-row' });
  });

  it('a legacy row with no recorded link resolves by store, name and nearest creation time', async () => {
    const repos = makeRepos({
      links: [
        // Same bytes in another store: never the row's.
        link('link-other-store', { mountPointId: 'mp-lantern', originalFileName: 'portrait.webp', fileName: 'portrait.webp' }),
        // Same name, further off in time.
        link('link-far', { originalFileName: 'portrait.webp', fileName: 'portrait.webp', createdAt: '2026-01-01T00:00:00.000Z' }),
        // Same name, nearest the row.
        link('link-near', { originalFileName: 'portrait.webp', fileName: 'portrait.webp', createdAt: '2026-06-01T00:00:05.000Z' }),
        // Nearest in time but another name.
        link('link-renamed', { originalFileName: 'other.webp', fileName: 'other.webp', createdAt: '2026-06-01T00:00:00.000Z' }),
      ],
      rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: null, originalFilename: 'portrait.webp', createdAt: '2026-06-01T00:00:00.000Z' }],
    });
    expect(await resolveStoredFile('file-1', repos as never)).toMatchObject({ linkId: 'link-near', via: 'legacy-row' });
  });

  it('a `photos/` link is used only when the key\'s store holds no other', async () => {
    const kept = link('link-kept', { relativePath: 'photos/portrait.webp', originalFileName: 'portrait.webp' });
    const plain = link('link-plain', { originalFileName: 'something-else.webp' });
    const row: Row = { id: 'file-1', storageKey: KEY, mountLinkId: null, originalFilename: 'portrait.webp' };

    const withPlain = makeRepos({ links: [kept, plain], rows: [row] });
    expect((await resolveStoredFile('file-1', withPlain as never))?.linkId).toBe('link-plain');

    const onlyKept = makeRepos({ links: [kept], rows: [row] });
    expect((await resolveStoredFile('file-1', onlyKept as never))?.linkId).toBe('link-kept');
  });

  it('resolves to nothing: an unknown id, a row whose bytes are gone, a disk-keyed row', async () => {
    const unknown = makeRepos({});
    expect(await resolveStoredFile('nope', unknown as never)).toBeNull();

    const blobGone = makeRepos({ rows: [{ id: 'file-1', storageKey: KEY }], blob: null });
    expect(await resolveStoredFile('file-1', blobGone as never)).toBeNull();

    const noLinkLeft = makeRepos({ links: [], rows: [{ id: 'file-1', storageKey: KEY }] });
    expect(await resolveStoredFile('file-1', noLinkLeft as never)).toBeNull();

    const diskKeyed = makeRepos({ rows: [{ id: 'file-1', storageKey: 'file-1/upload.png' }] });
    expect(await resolveStoredFile('file-1', diskKeyed as never)).toBeNull();

    expect(await resolveStoredFile(null, unknown as never)).toBeNull();
    expect(await resolveStoredFile('', unknown as never)).toBeNull();
  });

  it('an id from text resolves through its alias, between the link and legacy-row steps', async () => {
    // The row would infer link-near; the alias (the Phase 4 migration's
    // one-to-one match) names link-aliased, and for an id from text it wins.
    const repos = makeRepos({
      links: [link('link-near', { originalFileName: 'a.webp' }), link('link-aliased', { originalFileName: 'b.webp' })],
      rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: null, originalFilename: 'a.webp' }],
      aliases: { 'file-1': 'link-aliased' },
    });
    expect(await resolveStoredFile('file-1', repos as never, { fromText: true })).toMatchObject({ linkId: 'link-aliased', via: 'alias' });
    // A link id never reaches the alias table.
    expect(await resolveStoredFile('link-near', repos as never, { fromText: true })).toMatchObject({ linkId: 'link-near', via: 'link' });
    expect(repos.docMountLinkAliases.findLinkIdByLegacyFileId).toHaveBeenCalledTimes(1);
  });

  it('an id not from text never reads an alias', async () => {
    const repos = makeRepos({
      links: [link('link-near', { originalFileName: 'a.webp' }), link('link-aliased', { originalFileName: 'b.webp' })],
      rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: null, originalFilename: 'a.webp' }],
      aliases: { 'file-1': 'link-aliased' },
    });
    expect(await resolveStoredFile('file-1', repos as never)).toMatchObject({ linkId: 'link-near', via: 'legacy-row' });
    expect(repos.docMountLinkAliases.findLinkIdByLegacyFileId).not.toHaveBeenCalled();
  });

  it('an alias whose link is gone falls through to the legacy row, then to nothing', async () => {
    const withRow = makeRepos({
      links: [link('link-a')],
      rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: 'link-a' }],
      aliases: { 'file-1': 'link-deleted' },
    });
    expect(await resolveStoredFile('file-1', withRow as never, { fromText: true })).toMatchObject({ linkId: 'link-a', via: 'legacy-row' });

    // A retired id whose row is gone too (Step B) and whose aliased link was deleted names nothing.
    const neither = makeRepos({ aliases: { 'file-9': 'link-deleted' } });
    expect(await resolveStoredFile('file-9', neither as never, { fromText: true })).toBeNull();
  });

  it('an alias answers for a retired id whose files row is gone', async () => {
    const repos = makeRepos({ links: [link('link-a')], aliases: { 'file-9': 'link-a' } });
    expect(await resolveStoredFile('file-9', repos as never, { fromText: true })).toMatchObject({ linkId: 'link-a', via: 'alias' });
    expect(repos.files.findById).not.toHaveBeenCalled();
  });
});

describe('resolveStoredFiles', () => {
  it('resolves links and legacy rows in a batch, keyed by the id asked for', async () => {
    const repos = makeRepos({
      links: [link('link-a'), link('link-b')],
      rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: 'link-b' }],
    });
    const map = await resolveStoredFiles(['link-a', 'file-1', 'nope', 'link-a'], repos as never);
    expect(map.get('link-a')).toMatchObject({ linkId: 'link-a', via: 'link' });
    expect(map.get('file-1')).toMatchObject({ linkId: 'link-b', via: 'legacy-row' });
    expect(map.has('nope')).toBe(false);
    expect(repos.docMountFileLinks.findByIdsWithContent).toHaveBeenCalledTimes(1);
  });
});

describe('resolveStoredFileImage', () => {
  it('keeps the id the reference held and serves the link by its location', async () => {
    const repos = makeRepos({
      links: [link('link-a', { relativePath: 'images/history/a b.webp' })],
      rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: 'link-a' }],
    });
    const image = await resolveStoredFileImage('file-1', repos as never);
    expect(image).toMatchObject({
      id: 'file-1',
      linkId: 'link-a',
      via: 'legacy-row',
      url: `/api/v1/mount-points/${STORE}/blobs/images/history/a%20b.webp`,
      mimeType: 'image/webp',
      sha256: 'sha-1',
    });
  });
});

describe('legacy rows no store holds (served from the row until Phase 4)', () => {
  const diskRow: Row = {
    id: 'disk-1',
    storageKey: 'disk-1/portrait.png',
    category: 'IMAGE',
    mimeType: 'image/png',
    sha256: 'sha-disk',
    originalFilename: 'portrait.png',
  };

  it('findUnstoredLegacyRow answers a disk-keyed row, never an ARCHIVE bundle or a row without a key', async () => {
    const repos = makeRepos({
      rows: [
        diskRow,
        { id: 'archive-1', storageKey: 'archives/ada.qtap', category: 'ARCHIVE' },
        { id: 'keyless-1', storageKey: null, category: 'IMAGE' },
      ],
    });
    expect((await findUnstoredLegacyRow('disk-1', repos as never))?.id).toBe('disk-1');
    expect(await findUnstoredLegacyRow('archive-1', repos as never)).toBeNull();
    expect(await findUnstoredLegacyRow('keyless-1', repos as never)).toBeNull();
    expect(await findUnstoredLegacyRow('nope', repos as never)).toBeNull();
  });

  it('resolveStoredFileImage shows a disk-keyed row from its own byte route', async () => {
    const repos = makeRepos({ rows: [diskRow] });
    const image = await resolveStoredFileImage('disk-1', repos as never);
    expect(image).toEqual({
      id: 'disk-1',
      linkId: null,
      via: 'unstored-row',
      url: '/api/v1/files/disk-1',
      fileUrl: '/api/v1/files/disk-1',
      mimeType: 'image/png',
      sha256: 'sha-disk',
      mountPointId: null,
      relativePath: null,
    });
    expect(legacyRowUrl('disk-1')).toBe('/api/v1/files/disk-1');
  });

  it('resolveStoredFileImages carries disk-keyed rows beside links in a batch', async () => {
    const repos = makeRepos({ links: [link('link-a')], rows: [diskRow] });
    const map = await resolveStoredFileImages(['link-a', 'disk-1', 'nope'], repos as never);
    expect(map.get('link-a')).toMatchObject({ linkId: 'link-a', via: 'link', fileUrl: '/api/v1/files/link-a' });
    expect(map.get('disk-1')).toMatchObject({ linkId: null, via: 'unstored-row', url: '/api/v1/files/disk-1' });
    expect(map.has('nope')).toBe(false);
  });

  it('readUnstoredLegacyRowBytes reads through the file storage manager, null on failure', async () => {
    const { fileStorageManager } = jest.requireMock('@/lib/file-storage/manager') as {
      fileStorageManager: { downloadFile: jest.Mock };
    };
    fileStorageManager.downloadFile.mockResolvedValueOnce(Buffer.from('png-bytes'));
    expect((await readUnstoredLegacyRowBytes(diskRow as never))?.toString()).toBe('png-bytes');
    fileStorageManager.downloadFile.mockRejectedValueOnce(new Error('ENOENT'));
    expect(await readUnstoredLegacyRowBytes(diskRow as never)).toBeNull();
  });
});

describe('linkIdForFileRow', () => {
  it('names the row\'s link, recorded or inferred', async () => {
    const repos = makeRepos({ links: [link('link-a')] });
    expect(await linkIdForFileRow({ id: 'file-1', storageKey: KEY, mountLinkId: 'link-a' }, repos as never)).toBe('link-a');
    expect(await linkIdForFileRow({ id: 'file-1', storageKey: KEY, mountLinkId: null }, repos as never)).toBe('link-a');
    expect(await linkIdForFileRow({ id: 'file-1', storageKey: 'disk/key.png' }, repos as never)).toBeNull();
  });
});

describe('assertLinkId', () => {
  it('passes a link id and refuses anything else with NOT_A_LINK', async () => {
    const repos = makeRepos({ links: [link('link-a')], rows: [{ id: 'file-1', storageKey: KEY, mountLinkId: 'link-a' }] });
    await expect(assertLinkId('link-a', repos as never)).resolves.toBeUndefined();
    const refusal = await assertLinkId('file-1', repos as never).catch((e) => e);
    expect(refusal).toBeInstanceOf(StoredFileRefError);
    expect(refusal.code).toBe('NOT_A_LINK');
  });
});

describe('findLinkByContentId', () => {
  it('answers the content\'s oldest link, or null', async () => {
    const repos = makeRepos({
      links: [link('link-new', { createdAt: '2026-08-01T00:00:00.000Z' }), link('link-old', { createdAt: '2026-02-01T00:00:00.000Z' })],
    });
    expect((await findLinkByContentId('content-1', repos as never))?.id).toBe('link-old');
    expect(await findLinkByContentId('content-2', repos as never)).toBeNull();
  });
});

describe('storedFileUrl', () => {
  it('is the files route under the link id', () => {
    expect(storedFileUrl('link-a')).toBe('/api/v1/files/link-a');
  });
});
