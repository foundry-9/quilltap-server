/**
 * The stored-file door (`lib/files/stored-file-ref.ts`; refactor 4.17, file
 * identity spec §5.1). An id names a stored file — a document-store link —
 * directly, or, for an id from text only, through its alias. From Phase 5 a
 * `files.id` read from a stored reference names nothing: the `legacy-row`
 * step and the unstored-row fallback are gone. From Phase 11 the `files`
 * table is gone too, and nothing here reads a row: a retired id reaches its
 * link only through its alias, from text.
 */

import {
  assertLinkId,
  findLinkByContentId,
  resolveStoredFileImages,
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

const STORE = 'mp-uploads';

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
  /** Retired files.id → link id (`doc_mount_link_aliases`). */
  aliases?: Record<string, string>;
}) {
  const links = options.links ?? [];
  const aliases = options.aliases ?? {};
  return {
    docMountLinkAliases: {
      findLinkIdByLegacyFileId: jest.fn(async (id: string) => aliases[id] ?? null),
      findLinkIdsByLegacyFileIds: jest.fn(async (ids: string[]) =>
        new Map(ids.filter((id) => aliases[id] && links.some((l) => l.id === aliases[id])).map((id) => [id, aliases[id]] as [string, string]))),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => links.find((l) => l.id === id) ?? null),
      findByIdsWithContent: jest.fn(async (ids: string[]) => links.filter((l) => ids.includes(l.id))),
      findByFileId: jest.fn(async (fileId: string) => links.filter((l) => l.fileId === fileId)),
    },
  };
}

describe('resolveStoredFile', () => {
  it('a link id resolves to that link', async () => {
    const repos = makeRepos({ links: [link('link-a')] });
    const resolved = await resolveStoredFile('link-a', repos as never);
    expect(resolved).toMatchObject({ linkId: 'link-a', via: 'link' });
    expect(resolved?.link.id).toBe('link-a');
  });

  it('a files.id held by a stored reference names nothing, even when a link holds its bytes (Phase 5)', async () => {
    const repos = makeRepos({
      links: [link('link-recorded')],
      aliases: { 'file-1': 'link-recorded' },
    });
    expect(await resolveStoredFile('file-1', repos as never)).toBeNull();
    // The alias table is never asked for a stored reference.
    expect(repos.docMountLinkAliases.findLinkIdByLegacyFileId).not.toHaveBeenCalled();
  });

  it('resolves to nothing: an unknown id, an empty id', async () => {
    const unknown = makeRepos({});
    expect(await resolveStoredFile('nope', unknown as never)).toBeNull();
    expect(await resolveStoredFile(null, unknown as never)).toBeNull();
    expect(await resolveStoredFile('', unknown as never)).toBeNull();
  });

  it('an id from text resolves through its alias', async () => {
    const repos = makeRepos({
      links: [link('link-near', { originalFileName: 'a.webp' }), link('link-aliased', { originalFileName: 'b.webp' })],
      aliases: { 'file-1': 'link-aliased' },
    });
    expect(await resolveStoredFile('file-1', repos as never, { fromText: true })).toMatchObject({ linkId: 'link-aliased', via: 'alias' });
    // A link id never reaches the alias table.
    expect(await resolveStoredFile('link-near', repos as never, { fromText: true })).toMatchObject({ linkId: 'link-near', via: 'link' });
    expect(repos.docMountLinkAliases.findLinkIdByLegacyFileId).toHaveBeenCalledTimes(1);
  });

  it('an alias whose link is gone names nothing', async () => {
    const withOther = makeRepos({
      links: [link('link-a')],
      aliases: { 'file-1': 'link-deleted' },
    });
    expect(await resolveStoredFile('file-1', withOther as never, { fromText: true })).toBeNull();

    const neither = makeRepos({ aliases: { 'file-9': 'link-deleted' } });
    expect(await resolveStoredFile('file-9', neither as never, { fromText: true })).toBeNull();
  });
});

describe('resolveStoredFiles', () => {
  it('resolves links in one batch, keyed by the id asked for; a files.id is absent', async () => {
    const repos = makeRepos({
      links: [link('link-a'), link('link-b')],
    });
    const map = await resolveStoredFiles(['link-a', 'file-1', 'nope', 'link-a'], repos as never);
    expect(map.get('link-a')).toMatchObject({ linkId: 'link-a', via: 'link' });
    expect(map.has('file-1')).toBe(false);
    expect(map.has('nope')).toBe(false);
    expect(repos.docMountFileLinks.findByIdsWithContent).toHaveBeenCalledTimes(1);
  });
});

describe('resolveStoredFileImage', () => {
  it('keeps the id the reference held and serves the link by its location', async () => {
    const repos = makeRepos({ links: [link('link-a', { relativePath: 'images/history/a b.webp' })] });
    const image = await resolveStoredFileImage('link-a', repos as never);
    expect(image).toEqual({
      id: 'link-a',
      linkId: 'link-a',
      via: 'link',
      url: `/api/v1/mount-points/${STORE}/blobs/images/history/a%20b.webp`,
      fileUrl: '/api/v1/files/link-a',
      mimeType: 'image/webp',
      sha256: 'sha-1',
      mountPointId: STORE,
      relativePath: 'images/history/a b.webp',
    });
  });

  it('a retired files.id is not shown: the fallback is gone (Phase 5)', async () => {
    const repos = makeRepos({});
    expect(await resolveStoredFileImage('disk-1', repos as never)).toBeNull();
    const map = await resolveStoredFileImages(['disk-1'], repos as never);
    expect(map.size).toBe(0);
  });

  it('resolveStoredFileImages answers links in a batch', async () => {
    const repos = makeRepos({ links: [link('link-a')] });
    const map = await resolveStoredFileImages(['link-a', 'nope'], repos as never);
    expect(map.get('link-a')).toMatchObject({ linkId: 'link-a', via: 'link', fileUrl: '/api/v1/files/link-a' });
    expect(map.has('nope')).toBe(false);
  });
});

describe('assertLinkId', () => {
  it('answers the link for a link id and refuses anything else with NOT_A_LINK, naming the field', async () => {
    const repos = makeRepos({ links: [link('link-a')] });
    await expect(assertLinkId('link-a', repos as never)).resolves.toMatchObject({ id: 'link-a' });
    const refusal = await assertLinkId('file-1', repos as never, 'imageId').catch((e) => e);
    expect(refusal).toBeInstanceOf(StoredFileRefError);
    expect(refusal.code).toBe('NOT_A_LINK');
    expect(refusal.field).toBe('imageId');
    expect(refusal.message).toBe("imageId must be a stored file's link id; file-1 is not one");
    await expect(assertLinkId('', repos as never)).rejects.toBeInstanceOf(StoredFileRefError);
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
