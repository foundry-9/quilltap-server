/**
 * The bytes under one id can change: an overwrite upload replaces a file in
 * place. The file byte routes used to send `public, max-age=31536000,
 * immutable`, so a browser kept the old picture for a year. They now send
 * `private, no-cache` with an `ETag` built from the content's sha256 and size
 * and answer a matching `If-None-Match` with 304. (The by-storage-key proxy,
 * `/api/v1/files/proxy/[...key]`, went with the `files` table in refactor
 * 4.17 Phase 11.)
 */


jest.mock('@/lib/logger', () => {
  const noop: Record<string, unknown> = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  noop.child = jest.fn(() => noop);
  return { logger: noop };
});

/** The stored bytes a read answers. */
const mockDownloadFile = jest.fn()

// The `[id]` routes serve a link (refactor 4.17 Phase 11: no `files` row).
const mockResolveStoredFile = jest.fn()
const mockReadStoredFileBytes = jest.fn()
// Whether the store may be read is `stores-out-of-sight.integration.test.ts`'s to ask.
jest.mock('@/lib/mount-index/read-file', () => ({ assertLinkMayBeViewed: jest.fn(async () => undefined) }));

jest.mock('@/lib/files/stored-file-ref', () => ({
  ...jest.requireActual('@/lib/files/stored-file-ref'),
  resolveStoredFile: (...args: unknown[]) => mockResolveStoredFile(...args),
  readStoredFileBytes: (...args: unknown[]) => mockReadStoredFileBytes(...args),
}));

const mockGenerateThumbnail = jest.fn()
jest.mock('@/lib/files/thumbnail-utils', () => ({
  DEFAULT_THUMBNAIL_SIZE: 150,
  MAX_THUMBNAIL_SIZE: 800,
  canGenerateThumbnail: () => true,
  generateThumbnail: (...args: unknown[]) => mockGenerateThumbnail(...args),
}));

import { handleDownloadFile } from '@/server/routes/v1/files/[id]/actions/download';
import { handleGetThumbnail } from '@/server/routes/v1/files/[id]/actions/thumbnail';
import type { RequestContext } from '@/lib/api/middleware';
import { ifNoneMatchHits, storedBytesETag } from '@/lib/api/serve-stored-bytes';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

function row(sha256: string, size: number) {
  return {
    id: 'file-1',
    userId: 'user-1',
    originalFilename: 'portrait.webp',
    mimeType: 'image/webp',
    storageKey: 'uploads/portrait.webp',
    sha256,
    size,
  };
}

/** A context whose id names a link holding `entry`'s content. */
function ctxFor(entry: ReturnType<typeof row>): RequestContext {
  const link = {
    id: entry.id,
    mountPointId: 'mp-1',
    relativePath: entry.storageKey,
    fileName: entry.originalFilename,
    originalMimeType: entry.mimeType,
    sha256: entry.sha256,
    fileSizeBytes: entry.size,
  };
  mockResolveStoredFile.mockResolvedValue({ linkId: link.id, via: 'link', link });
  mockReadStoredFileBytes.mockImplementation(async () => {
    const bytes: Buffer = await mockDownloadFile();
    return { bytes, mimeType: entry.mimeType, sha256: entry.sha256, sizeBytes: bytes.length };
  });
  return { user: { id: 'user-1' }, repos: {} } as unknown as RequestContext;
}

function req(url: string, ifNoneMatch?: string): Request {
  return new Request(url, ifNoneMatch ? { headers: { 'If-None-Match': ifNoneMatch } } : undefined);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockDownloadFile.mockResolvedValue(Buffer.from([1, 2, 3]));
  mockGenerateThumbnail.mockResolvedValue({ buffer: Buffer.from([9, 9]), fromCache: false });
});

describe('ifNoneMatchHits', () => {
  const etag = storedBytesETag(SHA_A, 3)!;
  const withHeader = (value: string) => ({ headers: { get: () => value } });

  it('matches the exact tag, a list containing it, a weak form and *', () => {
    expect(ifNoneMatchHits(withHeader(etag), etag)).toBe(true);
    expect(ifNoneMatchHits(withHeader(`"x", ${etag}`), etag)).toBe(true);
    expect(ifNoneMatchHits(withHeader(`W/${etag}`), etag)).toBe(true);
    expect(ifNoneMatchHits(withHeader('*'), etag)).toBe(true);
  });

  it('does not match another tag, a missing header or a missing etag', () => {
    expect(ifNoneMatchHits(withHeader(storedBytesETag(SHA_B, 3)!), etag)).toBe(false);
    expect(ifNoneMatchHits({ headers: { get: () => null } }, etag)).toBe(false);
    expect(ifNoneMatchHits(withHeader('*'), undefined)).toBe(false);
  });
});

describe('GET /api/v1/files/[id]', () => {
  const url = 'http://localhost:3000/api/v1/files/file-1';

  it('is never immutable and carries an ETag of the sha256 and size', async () => {
    const response = await handleDownloadFile(ctxFor(row(SHA_A, 3)), 'file-1', req(url));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(response.headers.get('ETag')).toBe(storedBytesETag(SHA_A, 3));
  });

  it('answers 304 without reading the bytes when the tag still matches', async () => {
    const response = await handleDownloadFile(
      ctxFor(row(SHA_A, 3)),
      'file-1',
      req(url, storedBytesETag(SHA_A, 3)),
    );
    expect(response.status).toBe(304);
    expect(response.headers.get('ETag')).toBe(storedBytesETag(SHA_A, 3));
    expect(mockDownloadFile).not.toHaveBeenCalled();
  });

  it('serves the new bytes after an overwrite under the same fileId', async () => {
    mockDownloadFile.mockResolvedValue(Buffer.from([4, 5, 6, 7]));
    const response = await handleDownloadFile(
      ctxFor(row(SHA_B, 4)),
      'file-1',
      req(url, storedBytesETag(SHA_A, 3)),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('ETag')).toBe(storedBytesETag(SHA_B, 4));
    expect(response.headers.get('Content-Length')).toBe('4');
  });
});

describe('GET /api/v1/files/[id]?action=thumbnail', () => {
  const url = 'http://localhost:3000/api/v1/files/file-1?action=thumbnail&size=200';

  it('is never immutable and keys the ETag by the size too', async () => {
    const response = await handleGetThumbnail(req(url), ctxFor(row(SHA_A, 3)), 'file-1');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(response.headers.get('ETag')).toBe(storedBytesETag(SHA_A, 3, 't200v2'));
  });

  it('answers 304 without generating when the tag still matches', async () => {
    const response = await handleGetThumbnail(
      req(url, storedBytesETag(SHA_A, 3, 't200v2')),
      ctxFor(row(SHA_A, 3)),
      'file-1',
    );
    expect(response.status).toBe(304);
    expect(mockGenerateThumbnail).not.toHaveBeenCalled();
  });

  it('does not answer 304 to a tag from before 5.0.1, which may have come with the old picture (#902)', async () => {
    const response = await handleGetThumbnail(
      req(url, storedBytesETag(SHA_A, 3, 't200')),
      ctxFor(row(SHA_A, 3)),
      'file-1',
    );
    expect(response.status).toBe(200);
    expect(mockGenerateThumbnail).toHaveBeenCalled();
  });

  it('regenerates after the file changed', async () => {
    const response = await handleGetThumbnail(
      req(url, storedBytesETag(SHA_A, 3, 't200v2')),
      ctxFor(row(SHA_B, 4)),
      'file-1',
    );
    expect(response.status).toBe(200);
    // The server's own cache is keyed by the content too, or it would answer with the old picture.
    expect(mockGenerateThumbnail).toHaveBeenCalledWith(expect.objectContaining({ id: 'file-1', sha256: SHA_B }), 200);
  });
});
