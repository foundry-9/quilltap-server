/**
 * The per-file store routes answer the same questions the same way (#396, #397).
 *
 *   - `PUT .../files/<path>` refuses an existing destination (`DEST_EXISTS`)
 *     unless `force` is true, and never reaches `storeMountFile` with the
 *     blanket `overwrite` strategy otherwise;
 *   - `PUT`/`PATCH .../files`, `POST .../blobs` and `POST .../folders` take no
 *     actions: `?action=typo` is a 400 and nothing is written;
 *   - `PATCH .../blobs/<path>` needs a string `description` (capped at 10,000)
 *     and never erases a caption on a bad body;
 *   - `DELETE .../blobs/<path>` loads the store and passes its real kind;
 *   - a malformed percent-encoded path is a 400 on `/blobs`, as on `/files`;
 *   - `POST ?action=delete-file` on a missing path is the item DELETE's 404.
 *
 * The real action dispatch runs.
 *
 * Guards:
 *   - app/api/v1/mount-points/[id]/files/[...path]/route.ts
 *   - app/api/v1/mount-points/[id]/blobs/route.ts, blobs/[...path]/route.ts
 *   - app/api/v1/mount-points/[id]/folders/route.ts, [id]/route.ts
 *   - lib/api/mount-file-route.ts
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/api/middleware', () => {
  const repos = {
    docMountPoints: { findById: jest.fn() },
    docMountBlobs: { findByMountPointAndPath: jest.fn(), updateDescription: jest.fn() },
  };
  return {
    __repos: repos,
    createContextParamsHandler:
      (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
      async (req: any, params: any) =>
        handler(req, { user: { id: 'user-1' }, repos }, await params),
  };
});

jest.mock('@/lib/mount-index/store-file', () => ({ storeMountFile: jest.fn() }));
jest.mock('@/lib/mount-index/read-file', () => ({ readMountFile: jest.fn(), readMountFileBytes: jest.fn() }));
jest.mock('@/lib/mount-index/file-ops', () => ({
  moveFile: jest.fn(),
  deleteFile: jest.fn(),
  resolveFsAbsolute: jest.fn((mp: { basePath: string }, rel: string) => `${mp.basePath}/${rel}`),
}));
jest.mock('@/lib/mount-index/converters/docx-html', () => ({ renderDocxToHtml: jest.fn() }));
jest.mock('@/lib/documents/core', () => ({ deleteDocument: jest.fn() }));
jest.mock('@/lib/mount-index/database-store', () => ({
  createDatabaseFolder: jest.fn(),
  DatabaseStoreError: class DatabaseStoreError extends Error { code = 'X'; },
}));
jest.mock('@/lib/mount-index/scanner', () => ({ createFilesystemFolder: jest.fn() }));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));
// The [id] route reaches the watcher and sync engine on the way in.
jest.mock('@/lib/mount-index/watcher', () => ({
  detachMountPoint: jest.fn(),
  refreshMountPoint: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/lib/mount-index/sync', () => ({
  syncMountPoint: jest.fn(),
  SyncRefusedError: class SyncRefusedError extends Error {},
}));

import { NextRequest } from 'next/server';
import { PUT, PATCH as FILES_PATCH } from '@/app/api/v1/mount-points/[id]/files/[...path]/route';
import { PATCH as BLOBS_PATCH, DELETE as BLOBS_DELETE, GET as BLOBS_GET } from '@/app/api/v1/mount-points/[id]/blobs/[...path]/route';
import { POST as BLOBS_POST } from '@/app/api/v1/mount-points/[id]/blobs/route';
import { POST as FOLDERS_POST } from '@/app/api/v1/mount-points/[id]/folders/route';
import { POST as ACTION_POST } from '@/app/api/v1/mount-points/[id]/route';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { deleteFile } from '@/lib/mount-index/file-ops';
import { deleteDocument } from '@/lib/documents/core';
import { createDatabaseFolder } from '@/lib/mount-index/database-store';
import { FileOpError } from '@/lib/mount-index/file-op-error';

const repos = (jest.requireMock('@/lib/api/middleware') as { __repos: any }).__repos;
const storeMock = storeMountFile as jest.Mock;
const deleteFileMock = deleteFile as jest.Mock;
const deleteDocMock = deleteDocument as jest.Mock;
const folderMock = createDatabaseFolder as jest.Mock;

const BASE = 'http://localhost/api/v1/mount-points/store-1';

function jsonReq(url: string, method: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const filesParams = (...path: string[]) => Promise.resolve({ id: 'store-1', path });
const idParams = () => Promise.resolve({ id: 'store-1' });

const STORED = {
  mountPointId: 'store-1', relativePath: 'notes/a.md', kind: 'document', fileType: 'markdown',
  sha256: 'abc', sizeBytes: 3, storedMimeType: 'text/markdown', mtime: 1,
};

beforeEach(() => {
  jest.clearAllMocks();
  storeMock.mockResolvedValue(STORED);
  repos.docMountPoints.findById.mockResolvedValue({ id: 'store-1', name: 'Lore', mountType: 'database', basePath: '', enabled: true });
});

describe('PUT .../files/<path> (#396)', () => {
  it('refuses an existing destination without force: 409 DEST_EXISTS', async () => {
    storeMock.mockRejectedValue(new FileOpError('Destination already exists: notes/a.md. Use force to overwrite.', 'DEST_EXISTS'));
    const res = await PUT(jsonReq(`${BASE}/files/notes/a.md`, 'PUT', { content: 'x', force: false }), filesParams('notes', 'a.md') as any);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('DEST_EXISTS');
    expect(storeMock).toHaveBeenCalledWith(expect.objectContaining({ collisionStrategy: 'error-if-exists', force: false }));
  });

  it('asks storeMountFile to refuse when force is absent, and to overwrite only when force is true', async () => {
    await PUT(jsonReq(`${BASE}/files/notes/a.md`, 'PUT', { content: 'x' }), filesParams('notes', 'a.md') as any);
    expect(storeMock).toHaveBeenLastCalledWith(expect.objectContaining({ collisionStrategy: 'error-if-exists' }));

    const res = await PUT(jsonReq(`${BASE}/files/notes/a.md`, 'PUT', { content: 'x', force: true }), filesParams('notes', 'a.md') as any);
    expect(res.status).toBe(200);
    expect(storeMock).toHaveBeenLastCalledWith(expect.objectContaining({ collisionStrategy: 'overwrite', force: true }));
  });

  it('reports the stored path and sha, which a transcode changes', async () => {
    storeMock.mockResolvedValue({ ...STORED, relativePath: 'pic.webp', sha256: 'webp-sha', kind: 'blob', fileType: 'image' });
    const res = await PUT(jsonReq(`${BASE}/files/pic.png`, 'PUT', { content: 'eA==', encoding: 'base64' }), filesParams('pic.png') as any);
    const body = await res.json();
    expect(body.relativePath).toBe('pic.webp');
    expect(body.sha256).toBe('webp-sha');
  });

  it('?action=typo is a 400 and writes nothing', async () => {
    const res = await PUT(jsonReq(`${BASE}/files/x?action=typo`, 'PUT', { content: 'x', force: true }), filesParams('x') as any);
    expect(res.status).toBe(400);
    expect(storeMock).not.toHaveBeenCalled();
  });
});

describe('action dispatch on the other write routes (#397)', () => {
  it('PATCH .../files?action=typo is a 400', async () => {
    const res = await FILES_PATCH(jsonReq(`${BASE}/files/x?action=typo`, 'PATCH', { description: 'd' }), filesParams('x') as any);
    expect(res.status).toBe(400);
    expect(repos.docMountBlobs.updateDescription).not.toHaveBeenCalled();
  });

  it('POST .../blobs?action=typo is a 400 and uploads nothing', async () => {
    const res = await BLOBS_POST(new NextRequest(`${BASE}/blobs?action=typo`, { method: 'POST' }), idParams() as any);
    expect(res.status).toBe(400);
    expect(storeMock).not.toHaveBeenCalled();
  });

  it('POST .../folders?action=typo is a 400 and creates nothing', async () => {
    const res = await FOLDERS_POST(jsonReq(`${BASE}/folders?action=typo`, 'POST', { path: 'a' }), idParams() as any);
    expect(res.status).toBe(400);
    expect(folderMock).not.toHaveBeenCalled();
  });

  it('POST .../folders without an action still creates the folder', async () => {
    folderMock.mockResolvedValue({ path: 'a' });
    const res = await FOLDERS_POST(jsonReq(`${BASE}/folders`, 'POST', { path: 'a' }), idParams() as any);
    expect(res.status).toBe(200);
  });
});

describe('PATCH .../blobs/<path> (#397)', () => {
  beforeEach(() => {
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue({ id: 'blob-1', linkId: 'link-1' });
    repos.docMountBlobs.updateDescription.mockResolvedValue({ id: 'blob-1' });
  });

  it.each([
    ['an empty object', {}],
    ['a non-string description', { description: 5 }],
    ['a null description', { description: null }],
    ['a description over 10,000 characters', { description: 'x'.repeat(10_001) }],
    ['malformed JSON', '{not json'],
  ])('answers 400 and keeps the caption for %s', async (_label, body) => {
    const res = await BLOBS_PATCH(jsonReq(`${BASE}/blobs/pic.webp`, 'PATCH', body), filesParams('pic.webp') as any);
    expect(res.status).toBe(400);
    expect(repos.docMountBlobs.updateDescription).not.toHaveBeenCalled();
  });

  it('sets a real caption, an empty string included', async () => {
    for (const description of ['A portrait', '']) {
      const res = await BLOBS_PATCH(jsonReq(`${BASE}/blobs/pic.webp`, 'PATCH', { description }), filesParams('pic.webp') as any);
      expect(res.status).toBe(200);
      expect(repos.docMountBlobs.updateDescription).toHaveBeenLastCalledWith('blob-1', description, 'link-1');
    }
  });

  it('answers 404 for a path with no blob', async () => {
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue(null);
    const res = await BLOBS_PATCH(jsonReq(`${BASE}/blobs/nope.webp`, 'PATCH', { description: 'd' }), filesParams('nope.webp') as any);
    expect(res.status).toBe(404);
  });
});

describe('DELETE .../blobs/<path> (#397)', () => {
  it('uses the store\'s real kind, with the on-disk path for a folder-backed store', async () => {
    repos.docMountPoints.findById.mockResolvedValue({ id: 'store-1', name: 'Disk', mountType: 'filesystem', basePath: '/vault' });
    deleteDocMock.mockResolvedValue('deleted');
    const res = await BLOBS_DELETE(new NextRequest(`${BASE}/blobs/a/b.png`, { method: 'DELETE' }), filesParams('a', 'b.png') as any);
    expect(res.status).toBe(200);
    expect(deleteDocMock).toHaveBeenCalledWith(expect.objectContaining({
      mountType: 'filesystem', absolutePath: '/vault/a/b.png', relativePath: 'a/b.png',
    }));
  });

  it('keeps treating a database store as database-held bytes', async () => {
    deleteDocMock.mockResolvedValue('deleted');
    await BLOBS_DELETE(new NextRequest(`${BASE}/blobs/b.png`, { method: 'DELETE' }), filesParams('b.png') as any);
    expect(deleteDocMock).toHaveBeenCalledWith(expect.objectContaining({ mountType: 'database', absolutePath: '' }));
  });

  it('answers 404 for an unknown store and deletes nothing', async () => {
    repos.docMountPoints.findById.mockResolvedValue(null);
    const res = await BLOBS_DELETE(new NextRequest(`${BASE}/blobs/b.png`, { method: 'DELETE' }), filesParams('b.png') as any);
    expect(res.status).toBe(404);
    expect(deleteDocMock).not.toHaveBeenCalled();
  });
});

describe('malformed percent-encoding on /blobs (#397)', () => {
  it('GET, PATCH and DELETE answer 400, not 500', async () => {
    const params = filesParams('100%') as any;
    expect((await BLOBS_GET(new NextRequest(`${BASE}/blobs/100%25`), params)).status).toBe(400);
    expect((await BLOBS_PATCH(jsonReq(`${BASE}/blobs/100%25`, 'PATCH', { description: 'd' }), params)).status).toBe(400);
    expect((await BLOBS_DELETE(new NextRequest(`${BASE}/blobs/100%25`, { method: 'DELETE' }), params)).status).toBe(400);
  });
});

describe('POST ?action=delete-file (#397)', () => {
  it('answers 404 when nothing is at the path, like DELETE .../files', async () => {
    deleteFileMock.mockResolvedValue({ deleted: false, mountPointId: 'store-1', path: 'gone.md' });
    const res = await ACTION_POST(jsonReq(`${BASE}?action=delete-file`, 'POST', { path: 'gone.md' }), idParams() as any);
    expect(res.status).toBe(404);
  });

  it('answers 200 with the result when it deleted something', async () => {
    deleteFileMock.mockResolvedValue({ deleted: true, mountPointId: 'store-1', path: 'a.md' });
    const res = await ACTION_POST(jsonReq(`${BASE}?action=delete-file`, 'POST', { path: 'a.md' }), idParams() as any);
    expect(res.status).toBe(200);
    expect((await res.json()).deleted).toBe(true);
  });
});
