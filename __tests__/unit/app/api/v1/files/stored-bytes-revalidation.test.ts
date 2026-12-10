/**
 * The bytes under one fileId (and one storage key) can change: an overwrite
 * upload reuses the fileId (`findAndPrepareOverwrite`) and an edit on disk
 * keeps the storage key (the file watcher updates the row's sha256 and size).
 * The three file byte routes used to send `public, max-age=31536000,
 * immutable`, so a browser kept the old picture for a year. They now send
 * `private, no-cache` with an `ETag` built from the row's sha256 and size and
 * answer a matching `If-None-Match` with 304.
 */

import { NextRequest } from 'next/server';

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

const mockDownloadFile = jest.fn()
jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { downloadFile: (...args: unknown[]) => mockDownloadFile(...args) },
}));

const mockGenerateThumbnail = jest.fn()
jest.mock('@/lib/files/thumbnail-utils', () => ({
  DEFAULT_THUMBNAIL_SIZE: 150,
  MAX_THUMBNAIL_SIZE: 800,
  canGenerateThumbnail: () => true,
  generateThumbnail: (...args: unknown[]) => mockGenerateThumbnail(...args),
}));

import { handleDownloadFile } from '@/app/api/v1/files/[id]/actions/download';
import { handleGetThumbnail } from '@/app/api/v1/files/[id]/actions/thumbnail';
import { GET as proxyGet } from '@/app/api/v1/files/proxy/[...key]/route';
import { getServerSession } from '@/lib/auth/session';
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
import {
  createMockRepositoryContainer,
  setupAuthMocks,
} from '@/__tests__/unit/lib/fixtures/mock-repositories';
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

function ctxFor(entry: ReturnType<typeof row>): RequestContext {
  return {
    user: { id: 'user-1' },
    repos: {
      files: { findById: jest.fn().mockResolvedValue(entry), findByIdOrMountLinkId: jest.fn().mockResolvedValue(entry) },
      // No link holds these bytes: the row is disk-keyed, served from its key.
      docMountFileLinks: { findByIdWithContent: jest.fn().mockResolvedValue(null) },
      // The byte route resolves ids from text, so it asks for an alias first; none here.
      docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn().mockResolvedValue(null) },
    },
  } as unknown as RequestContext;
}

function req(url: string, ifNoneMatch?: string): NextRequest {
  return new NextRequest(url, ifNoneMatch ? { headers: { 'If-None-Match': ifNoneMatch } } : undefined);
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
    expect(response.headers.get('ETag')).toBe(storedBytesETag(SHA_A, 3, 't200'));
  });

  it('answers 304 without generating when the tag still matches', async () => {
    const response = await handleGetThumbnail(
      req(url, storedBytesETag(SHA_A, 3, 't200')),
      ctxFor(row(SHA_A, 3)),
      'file-1',
    );
    expect(response.status).toBe(304);
    expect(mockGenerateThumbnail).not.toHaveBeenCalled();
  });

  it('regenerates after the file changed', async () => {
    const response = await handleGetThumbnail(
      req(url, storedBytesETag(SHA_A, 3, 't200')),
      ctxFor(row(SHA_B, 4)),
      'file-1',
    );
    expect(response.status).toBe(200);
    expect(mockGenerateThumbnail).toHaveBeenCalled();
  });
});

describe('GET /api/v1/files/proxy/[...key]', () => {
  const url = 'http://localhost:3000/api/v1/files/proxy/uploads/portrait.webp';
  const params = { params: Promise.resolve({ key: ['uploads', 'portrait.webp'] }) };

  function wireRepos(entry: ReturnType<typeof row>) {
    const repos = createMockRepositoryContainer();
    (repos.files as unknown as Record<string, unknown>).findByStorageKey = jest.fn().mockResolvedValue(entry);
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    jest.mocked(getRepositoriesSafe).mockResolvedValue(repos as never);
    setupAuthMocks(jest.mocked(getServerSession) as jest.Mock, repos);
  }

  it('is never immutable and answers 304 for an unchanged file', async () => {
    wireRepos(row(SHA_A, 3));
    const first = await proxyGet(req(url), params);
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(first.headers.get('ETag')).toBe(storedBytesETag(SHA_A, 3));

    mockDownloadFile.mockClear();
    const second = await proxyGet(req(url, storedBytesETag(SHA_A, 3)), params);
    expect(second.status).toBe(304);
    expect(mockDownloadFile).not.toHaveBeenCalled();
  });

  it('serves the new bytes after an edit on disk', async () => {
    wireRepos(row(SHA_B, 4));
    const response = await proxyGet(req(url, storedBytesETag(SHA_A, 3)), params);
    expect(response.status).toBe(200);
    expect(response.headers.get('ETag')).toBe(storedBytesETag(SHA_B, 4));
  });
});
