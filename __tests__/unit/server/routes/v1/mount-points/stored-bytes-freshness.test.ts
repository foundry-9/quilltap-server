/**
 * The bytes at a store path can change under the same address: an upload with
 * `force`, an edit in the document editor, a save on disk. The files and blobs
 * routes used to send `private, max-age=3600` and no `ETag`, so the browser
 * kept the old picture, and downloaded it, for up to an hour. They now have
 * every use checked: `private, no-cache`, an `ETag` made from the bytes sent,
 * and a 304 while those bytes are the same.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/api/middleware', () => {
  const repos = {
    docMountPoints: { findById: jest.fn(async () => null) },
    docMountBlobs: { findByMountPointAndPath: jest.fn(), readData: jest.fn() },
    docMountDocuments: { findByMountPointAndPath: jest.fn() },
  };
  return {
    __repos: repos,
    createContextParamsHandler:
      (handler: (req: unknown, ctx: unknown, params: unknown) => Promise<Response>) =>
      async (req: unknown, { params }: { params: Promise<unknown> }) =>
        handler(req, { user: { id: 'user-1' }, repos }, await params),
  };
});

jest.mock('@/lib/mount-index/read-file', () => ({ readMountFile: jest.fn(), readMountFileBytes: jest.fn() }));
jest.mock('@/lib/services/librarian-notifications/deleted-open-documents', () => ({ closingOpenDocuments: jest.fn() }));

import { GET as FILES_GET } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import { GET as BLOBS_GET } from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route';
import { readMountFileBytes } from '@/lib/mount-index/read-file';

const repos = (jest.requireMock('@/lib/api/middleware') as { __repos: Record<string, Record<string, jest.Mock>> }).__repos;

type Handler = (req: Request, ctx: { params: Promise<{ id: string; path: string[] }> }) => Promise<Response>;

const get = (handler: unknown, address: string, name: string, ifNoneMatch?: string) =>
  (handler as Handler)(
    new Request(`http://localhost/api/v1/mount-points/store-1/${address}`, ifNoneMatch ? { headers: { 'If-None-Match': ifNoneMatch } } : undefined),
    { params: Promise.resolve({ id: 'store-1', path: ['maps', name] }) },
  );

const OLD = Buffer.from('the harbor at dusk');
/** As long as OLD, so a check of the size alone would miss the change. */
const NEW = Buffer.from('the harbor at noon');

const SOURCES: Array<[string, unknown, string, string, (bytes: Buffer) => void]> = [
  // The hash and the size beside the bytes stay as they were: the tag must follow the bytes themselves.
  ['the files route', FILES_GET, 'files/maps/quay.webp?raw=1', 'quay.webp', (bytes) => {
    jest.mocked(readMountFileBytes).mockResolvedValue({ bytes, mimeType: 'image/webp', sha256: 'row-hash', sizeBytes: OLD.length } as never);
  }],
  ['the blobs route, for a blob', BLOBS_GET, 'blobs/maps/quay.webp', 'quay.webp', (bytes) => {
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue({ id: 'blob-1', storedMimeType: 'image/webp', sha256: 'row-hash', originalFileName: 'quay.png' });
    repos.docMountBlobs.readData.mockResolvedValue(bytes);
  }],
  ['the blobs route, for a text document', BLOBS_GET, 'blobs/maps/quay.md', 'quay.md', (bytes) => {
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue(null);
    repos.docMountDocuments.findByMountPointAndPath.mockResolvedValue({ content: bytes.toString('utf-8'), contentSha256: 'row-hash' });
  }],
];

describe.each(SOURCES)('GET through %s', (_label, handler, address, name, hold) => {
  it('has the browser check each use', async () => {
    hold(OLD);
    const res = await get(handler, address, name);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(res.headers.get('ETag')).toMatch(/^"[^"]+"$/);
  });

  it('answers 304 with no body while the bytes are the same', async () => {
    hold(OLD);
    const first = await get(handler, address, name);
    const again = await get(handler, address, name, first.headers.get('ETag') ?? 'no tag was sent');
    expect(again.status).toBe(304);
    expect(again.headers.get('ETag')).toBe(first.headers.get('ETag'));
    expect(again.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(await again.text()).toBe('');
  });

  it('sends the new bytes, as an inline view and as a download, once they have changed', async () => {
    hold(OLD);
    const tag = (await get(handler, address, name)).headers.get('ETag') ?? 'no tag was sent';
    hold(NEW);
    for (const at of [address, `${address}${address.includes('?') ? '&' : '?'}download=1`]) {
      const res = await get(handler, at, name, tag);
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer())).toEqual(NEW);
      expect(res.headers.get('ETag')).toMatch(/^"[^"]+"$/);
      expect(res.headers.get('ETag')).not.toBe(tag);
    }
  });
});

it('sends the length of the bytes it sends, not the one stored beside them', async () => {
  jest.mocked(readMountFileBytes).mockResolvedValue({ bytes: Buffer.from('a longer file, saved since'), mimeType: 'text/plain', sha256: 'x', sizeBytes: 3 } as never);
  const res = await get(FILES_GET, 'files/maps/quay.txt?raw=1', 'quay.txt');
  expect(res.headers.get('Content-Length')).toBe('26');
});

it('gives an empty file a tag of its own', async () => {
  SOURCES[1][4](Buffer.alloc(0));
  const res = await get(BLOBS_GET, 'blobs/maps/quay.webp', 'quay.webp');
  expect(res.status).toBe(200);
  const again = await get(BLOBS_GET, 'blobs/maps/quay.webp', 'quay.webp', res.headers.get('ETag') ?? 'no tag was sent');
  expect(again.status).toBe(304);
});
