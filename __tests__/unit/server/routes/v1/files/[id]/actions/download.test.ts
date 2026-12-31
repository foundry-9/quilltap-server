/**
 * `GET /api/v1/files/[id]`: a stored file by its link (or an old `files.id`
 * through its alias), else an archive bundle by its id, read from
 * `files/<id>/` with its `bundle.json` sidecar (refactor 4.17 Phase 11).
 *
 * Bug 55 — bytes that are gone answer 404, not 500: a dangling avatar is
 * permanent, and a 500 invites a retry that can never succeed.
 */
import { FileContentMissingError } from '@/lib/file-storage/errors';

jest.mock('@/lib/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    child: jest.fn(function () {
      return this;
    }),
  },
}));

// Whether the store may be read is `stores-out-of-sight.integration.test.ts`'s to ask.
jest.mock('@/lib/mount-index/read-file', () => ({ assertLinkMayBeViewed: jest.fn(async () => undefined) }));

jest.mock('@/lib/files/stored-file-ref', () => ({
  resolveStoredFile: jest.fn(async () => null),
  readStoredFileBytes: jest.fn(),
}));

jest.mock('@/lib/characters/archive-bundles', () => ({
  ...jest.requireActual('@/lib/characters/archive-bundles'),
  readArchiveSidecar: jest.fn(async () => null),
  readArchiveBundleBytes: jest.fn(async () => null),
}));

const ARCHIVE_ID = '00000000-0000-4000-8000-0000000000a1';
const SIDECAR = {
  id: ARCHIVE_ID,
  sha256: 'b'.repeat(64),
  size: 10,
  originalFilename: '2026-08-10T00-00-00-000Z-character-archive.qtap',
  mimeType: 'application/octet-stream',
  createdAt: '2026-08-10T00:00:00.000Z',
  updatedAt: '2026-08-11T00:00:00.000Z',
};

const LINK = { id: 'link-1', mountPointId: 'mp', relativePath: 'chat/picture.webp', fileName: 'picture.webp', sha256: 'abc', fileSizeBytes: 10 };

describe('files item download action', () => {
  let handleDownloadFile: typeof import('@/server/routes/v1/files/[id]/actions/download').handleDownloadFile;
  let refs: { resolveStoredFile: jest.Mock; readStoredFileBytes: jest.Mock };
  let bundles: { readArchiveSidecar: jest.Mock; readArchiveBundleBytes: jest.Mock };
  let ctx: any;

  beforeEach(() => {
    jest.clearAllMocks();
    ({ handleDownloadFile } = require('@/server/routes/v1/files/[id]/actions/download'));
    refs = require('@/lib/files/stored-file-ref');
    bundles = require('@/lib/characters/archive-bundles');
    ctx = { repos: {} };
  });

  it('serves a stored file by its link', async () => {
    refs.resolveStoredFile.mockResolvedValueOnce({ linkId: 'link-1', via: 'link', link: LINK });
    refs.readStoredFileBytes.mockResolvedValueOnce({ bytes: Buffer.from('webp-bytes'), mimeType: 'image/webp', sha256: 'abc', sizeBytes: 10 });

    const response = await handleDownloadFile(ctx, 'link-1');

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/webp');
    expect(refs.resolveStoredFile).toHaveBeenCalledWith('link-1', ctx.repos, { fromText: true });
    expect(bundles.readArchiveBundleBytes).not.toHaveBeenCalled();
  });

  it('returns 404 when the link has no readable bytes', async () => {
    refs.resolveStoredFile.mockResolvedValueOnce({ linkId: 'link-1', via: 'link', link: LINK });
    refs.readStoredFileBytes.mockResolvedValueOnce(null);

    const response = await handleDownloadFile(ctx, 'link-1');

    expect(response.status).toBe(404);
  });

  it('returns 404 when the link\'s content is missing', async () => {
    refs.resolveStoredFile.mockResolvedValueOnce({ linkId: 'link-1', via: 'link', link: LINK });
    refs.readStoredFileBytes.mockRejectedValueOnce(new FileContentMissingError('mount-blob:mount-gone:blob-gone'));

    const response = await handleDownloadFile(ctx, 'link-1');

    expect(response.status).toBe(404);
  });

  it('still returns 500 when the read fails for any other reason', async () => {
    refs.resolveStoredFile.mockResolvedValueOnce({ linkId: 'link-1', via: 'link', link: LINK });
    refs.readStoredFileBytes.mockRejectedValueOnce(new Error('EACCES: permission denied'));

    const response = await handleDownloadFile(ctx, 'link-1');

    expect(response.status).toBe(500);
  });

  it('serves an archive bundle by its id, named and validated by its sidecar', async () => {
    bundles.readArchiveSidecar.mockResolvedValueOnce(SIDECAR);
    bundles.readArchiveBundleBytes.mockResolvedValueOnce(Buffer.from('ENC!bundle'));

    const response = await handleDownloadFile(ctx, ARCHIVE_ID);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(response.headers.get('Content-Disposition')).toContain(SIDECAR.originalFilename);
    // The validator moves with `updatedAt`: a re-encryption keeps the
    // plaintext digest but rewrites the bytes.
    expect(response.headers.get('ETag')).toContain('2026-08-11');
    expect(response.headers.get('Content-Length')).toBe(String('ENC!bundle'.length));
  });

  it('returns 404 for an archive id whose bytes are gone', async () => {
    bundles.readArchiveSidecar.mockResolvedValueOnce(SIDECAR);

    const response = await handleDownloadFile(ctx, ARCHIVE_ID);

    expect(response.status).toBe(404);
  });

  it('returns 404 for an id that is neither a link nor a bundle, without reading the disk', async () => {
    const response = await handleDownloadFile(ctx, 'not-a-uuid');

    expect(response.status).toBe(404);
    expect(bundles.readArchiveSidecar).not.toHaveBeenCalled();
    expect(bundles.readArchiveBundleBytes).not.toHaveBeenCalled();
  });
});
