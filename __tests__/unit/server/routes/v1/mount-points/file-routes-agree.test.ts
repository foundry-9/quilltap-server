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
 *   - `DELETE .../blobs/<path>` is `DELETE .../files/<path>`'s delete
 *     (`deleteFile`), with the same 404 for an empty path;
 *   - a path that leaves the store is a 400 on `/blobs`, as on `/files`, a `%`
 *     the router left in a decoded path is part of the name, and both normalise a path once (`a//b.webp`, `./x`) before looking it up;
 *   - `PATCH .../files/<path>` with `rename` and a `description` the file
 *     cannot carry refuses before it renames anything;
 *   - `POST ?action=delete-file` on a missing path is the item DELETE's 404, and
 *     it refuses a file in use as that route does, unless `dissociate` (#1030),
 *     and `?action=unlink-file` normalises its path and maps its refusals.
 *
 * The real action dispatch runs.
 *
 * Guards:
 *   - server/routes/v1/mount-points/[id]/files/[...path]/route.ts
 *   - server/routes/v1/mount-points/[id]/blobs/route.ts, blobs/[...path]/route.ts
 *   - server/routes/v1/mount-points/[id]/folders/route.ts, [id]/route.ts
 *   - lib/api/mount-file-route.ts
 */

// What closes the documents open on a deleted file; the integration suite covers it.
jest.mock('@/lib/services/librarian-notifications/deleted-open-documents', () => ({
  closingOpenDocuments: () => async () => async () => undefined,
}));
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
    docMountBlobs: { findByMountPointAndPath: jest.fn(), updateDescription: jest.fn(), readData: jest.fn() },
    docMountDocuments: { findByMountPointAndPath: jest.fn() },
    // No index row at these paths: a delete takes the store's own delete
    // (`deleteStoreFileAtPath`'s unindexed branch); an indexed file's trip
    // through `deleteStoredFile` is that door's own suite.
    docMountFileLinks: { findByMountPointAndPath: jest.fn(async () => null) },
  };
  return {
    __repos: repos,
    // The real wrapper refuses an undeclared `?action=` before the handler and tags the body's parsers; the stand-in keeps both.
    createContextParamsHandler:
      (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
      async (req: any, params: any) => {
        jest.requireActual('@/lib/api/request-body').guardRequestBodyParsers(req);
        return jest.requireActual('@/lib/api/middleware/actions').refuseUndeclaredAction(req) ??
          handler(req, { user: { id: 'user-1' }, repos }, await params);
      },
  };
});

// The caption's own question about its store; the routes ask theirs of the row they hold.
jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn());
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

import { PUT, DELETE as FILES_DELETE, PATCH as FILES_PATCH } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import { PATCH as BLOBS_PATCH, DELETE as BLOBS_DELETE, GET as BLOBS_GET } from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route';
import { POST as BLOBS_POST } from '@/server/routes/v1/mount-points/[id]/blobs/route';
import { POST as FOLDERS_POST } from '@/server/routes/v1/mount-points/[id]/folders/route';
import { POST as ACTION_POST } from '@/server/routes/v1/mount-points/[id]/route';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { deleteFile, moveFile } from '@/lib/mount-index/file-ops';
import { deleteDocument } from '@/lib/documents/core';
import { getRepositories } from '@/lib/repositories/factory';
import { readMountFile } from '@/lib/mount-index/read-file';
import { createDatabaseFolder } from '@/lib/mount-index/database-store';
import { FileOpError } from '@/lib/mount-index/file-op-error';

const repos = (jest.requireMock('@/lib/api/middleware') as { __repos: any }).__repos;
const storeMock = storeMountFile as jest.Mock;
const deleteFileMock = deleteFile as jest.Mock;
const deleteDocMock = deleteDocument as jest.Mock;
const moveFileMock = moveFile as jest.Mock;
const folderMock = createDatabaseFolder as jest.Mock;

const BASE = 'http://localhost/api/v1/mount-points/store-1';

function jsonReq(url: string, method: string, body: unknown): Request {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const filesParams = (...path: string[]) => Promise.resolve({ id: 'store-1', path });
const idParams = () => Promise.resolve({ id: 'store-1' });

const STORED = {
  mountPointId: 'store-1', relativePath: 'notes/a.md', kind: 'document', fileType: 'markdown',
  sha256: 'abc', converted: false, sizeBytes: 3, storedMimeType: 'text/markdown', mtime: 1,
};

beforeEach(() => {
  jest.clearAllMocks();
  storeMock.mockResolvedValue(STORED);
  repos.docMountPoints.findById.mockResolvedValue({ id: 'store-1', name: 'Lore', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle' });
  // The caption routes ask the writers' guard, which reads the store through the factory (#424).
  jest.mocked(getRepositories).mockReturnValue({ docMountPoints: repos.docMountPoints } as never);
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

  it.each([true, false])('says whether the store converted the bytes: %s (#1097)', async (converted) => {
    storeMock.mockResolvedValue({ ...STORED, relativePath: 'map.webp', kind: 'blob', fileType: 'blob', converted });
    const res = await PUT(jsonReq(`${BASE}/files/map.webp`, 'PUT', { content: 'eA==', encoding: 'base64' }), filesParams('map.webp') as any);
    expect((await res.json()).converted).toBe(converted);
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
    const res = await BLOBS_POST(new Request(`${BASE}/blobs?action=typo`, { method: 'POST' }), idParams() as any);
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
      expect(repos.docMountBlobs.updateDescription).toHaveBeenLastCalledWith('blob-1', description, 'link-1', expect.any(Function));
    }
  });

  it('answers 404 for a path with no blob', async () => {
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue(null);
    const res = await BLOBS_PATCH(jsonReq(`${BASE}/blobs/nope.webp`, 'PATCH', { description: 'd' }), filesParams('nope.webp') as any);
    expect(res.status).toBe(404);
  });
});

describe('a delete at the path of a file on disk and of an upload (S9.P2)', () => {
  it('says that the upload is still there', async () => {
    deleteFileMock.mockResolvedValue({ deleted: true, mountPointId: 'store-1', path: 'a/b.png', uploadKept: true });
    const res = await FILES_DELETE(new Request(`${BASE}/files/a/b.png`, { method: 'DELETE' }), filesParams('a', 'b.png') as any);
    expect(await res.json()).toMatchObject({ deleted: true, path: 'a/b.png', uploadKept: true });
  });
});

describe('DELETE .../blobs/<path> (#397)', () => {
  it('deletes through the files route\'s delete, with the path normalised', async () => {
    deleteFileMock.mockResolvedValue({ deleted: true, mountPointId: 'store-1', path: 'a/b.png' });
    const res = await BLOBS_DELETE(new Request(`${BASE}/blobs/a//b.png`, { method: 'DELETE' }), filesParams('a', '', 'b.png') as any);
    expect(res.status).toBe(200);
    expect(deleteFileMock).toHaveBeenCalledWith({ mountPointId: 'store-1', relativePath: 'a/b.png' });
    expect(deleteDocMock).not.toHaveBeenCalled();
  });

  it('answers 404 when nothing is at the path', async () => {
    deleteFileMock.mockResolvedValue({ deleted: false, mountPointId: 'store-1', path: 'b.png' });
    const res = await BLOBS_DELETE(new Request(`${BASE}/blobs/b.png`, { method: 'DELETE' }), filesParams('b.png') as any);
    expect(res.status).toBe(404);
  });

  it('answers 404 for an unknown store', async () => {
    deleteFileMock.mockRejectedValue(new FileOpError('Mount point not found: store-1', 'MOUNT_NOT_FOUND'));
    const res = await BLOBS_DELETE(new Request(`${BASE}/blobs/b.png`, { method: 'DELETE' }), filesParams('b.png') as any);
    expect(res.status).toBe(404);
  });
});

describe('GET .../blobs/<path>', () => {
  it('looks up the normalised path, as the files route does', async () => {
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue(null);
    repos.docMountDocuments.findByMountPointAndPath.mockResolvedValue({ content: '# Hi', contentSha256: 'sha' });
    const res = await BLOBS_GET(new Request(`${BASE}/blobs/./notes//a.md`), filesParams('.', 'notes', '', 'a.md') as any);
    expect(res.status).toBe(200);
    expect(repos.docMountBlobs.findByMountPointAndPath).toHaveBeenCalledWith('store-1', 'notes/a.md');
    expect(repos.docMountDocuments.findByMountPointAndPath).toHaveBeenCalledWith('store-1', 'notes/a.md');
    expect(res.headers.get('content-type')).toContain('text/markdown');
  });
});

describe('PATCH .../files/<path> with rename and description', () => {
  it('refuses a caption on a file that holds no blob before renaming anything', async () => {
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue(null);
    const res = await FILES_PATCH(
      jsonReq(`${BASE}/files/notes/a.md`, 'PATCH', { rename: 'notes/b.md', description: 'A caption' }),
      filesParams('notes', 'a.md') as any,
    );
    expect(res.status).toBe(400);
    expect(moveFileMock).not.toHaveBeenCalled();
    expect(repos.docMountBlobs.updateDescription).not.toHaveBeenCalled();
  });

  it('renames a blob and sets its caption at the new path', async () => {
    repos.docMountBlobs.findByMountPointAndPath.mockImplementation(async (_id: string, p: string) =>
      ({ id: 'blob-1', linkId: p === 'pic-2.webp' ? 'link-new' : 'link-old' }));
    moveFileMock.mockResolvedValue({ destPath: 'pic-2.webp' });
    jest.mocked(readMountFile).mockResolvedValue({ fileType: 'blob' } as never);
    const res = await FILES_PATCH(
      jsonReq(`${BASE}/files/pic.webp`, 'PATCH', { rename: 'pic-2.webp', description: 'A portrait' }),
      filesParams('pic.webp') as any,
    );
    expect(res.status).toBe(200);
    expect(moveFileMock).toHaveBeenCalledTimes(1);
    expect(repos.docMountBlobs.updateDescription).toHaveBeenCalledWith('blob-1', 'A portrait', 'link-new', expect.any(Function));
  });
});

describe('a path the store cannot hold, on /blobs (#397)', () => {
  // The router decodes the path, and answers 400 to one that does not decode
  // (`__tests__/integration/server/percent-in-names.integration.test.ts`).
  it('GET, PATCH and DELETE answer 400 to a traversing path, not 500', async () => {
    const params = filesParams('..', 'a.webp') as any;
    expect((await BLOBS_GET(new Request(`${BASE}/blobs/a.webp`), params)).status).toBe(400);
    expect((await BLOBS_PATCH(jsonReq(`${BASE}/blobs/a.webp`, 'PATCH', { description: 'd' }), params)).status).toBe(400);
    expect((await BLOBS_DELETE(new Request(`${BASE}/blobs/a.webp`, { method: 'DELETE' }), params)).status).toBe(400);
  });

  it('takes a decoded "%" as part of the name', async () => {
    deleteFileMock.mockResolvedValue({ deleted: true, mountPointId: 'store-1', path: '100%' });
    const res = await BLOBS_DELETE(new Request(`${BASE}/blobs/100%25`, { method: 'DELETE' }), filesParams('100%') as any);
    expect(res.status).toBe(200);
    expect(deleteFileMock).toHaveBeenCalledWith({ mountPointId: 'store-1', relativePath: '100%' });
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
    expect(await res.json()).toEqual({ deleted: true, mountPointId: 'store-1', path: 'a.md' });
  });

  describe('a file in use (#1030)', () => {
    const LINK = {
      id: 'link-1', fileId: 'file-1', mountPointId: 'store-1', relativePath: 'images/portrait.webp', fileName: 'portrait.webp',
      originalFileName: null, originalMimeType: 'text/plain', sha256: 'abc', fileSizeBytes: 3,
    };
    let ottoline: { id: string; name: string; defaultImageId: string | null; avatarOverrides: never[] };

    beforeEach(() => {
      ottoline = { id: 'char-1', name: 'Ottoline', defaultImageId: 'link-1', avatarOverrides: [] };
      const characters = {
        findPictureUsers: jest.fn(async (ids: string[]) => ids.filter((id) => id === ottoline.defaultImageId)
          .map((linkId) => ({ linkId, characterId: ottoline.id, name: ottoline.name, usage: 'default' }))),
        update: jest.fn(async (_id: string, patch: object) => Object.assign(ottoline, patch)),
      };
      jest.mocked(getRepositories).mockReturnValue({ characters } as never);
      Object.assign(repos, { characters, users: { findImages: async () => [] }, chats: { findAttachmentUses: jest.fn(async () => []) } });
      Object.assign(repos.docMountFileLinks, {
        findByIdWithContent: jest.fn(async () => LINK),
        findByIdsWithContentOrThrow: jest.fn(async () => [LINK]),
        removeSubjects: jest.fn(async () => 0),
      });
      repos.docMountFileLinks.findByMountPointAndPath.mockImplementation(async (_id: string, p: string) => (p === LINK.relativePath ? LINK : null));
      deleteFileMock.mockResolvedValue({ deleted: true, mountPointId: 'store-1', path: LINK.relativePath });
    });

    afterEach(() => {
      repos.docMountFileLinks.findByMountPointAndPath.mockImplementation(async () => null);
    });

    it.each(['images/portrait.webp', './images/portrait.webp'])('is refused, naming the uses, and stays (%s)', async (path) => {
      const res = await ACTION_POST(jsonReq(`${BASE}?action=delete-file`, 'POST', { path }), idParams() as any);
      expect(res.status).toBe(400);
      expect((await res.json()).details).toEqual({
        code: 'FILE_HAS_ASSOCIATIONS',
        associations: { characters: [{ id: 'char-1', name: 'Ottoline', usage: 'default' }], messages: [] },
      });
      expect(deleteFileMock).not.toHaveBeenCalled();
      expect(ottoline.defaultImageId).toBe('link-1');
    });

    it('goes with dissociate, and its uses are cleared', async () => {
      const res = await ACTION_POST(jsonReq(`${BASE}?action=delete-file`, 'POST', { path: LINK.relativePath, dissociate: true }), idParams() as any);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ deleted: true, mountPointId: 'store-1', path: LINK.relativePath });
      expect(ottoline.defaultImageId).toBeNull();
      expect(deleteFileMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe('POST ?action=unlink-file', () => {
  const links = { findByMountPointAndPath: jest.fn(), clearLinkGroup: jest.fn(), findByFileId: jest.fn() };
  beforeEach(() => {
    jest.mocked(getRepositories).mockReturnValue({
      docMountFileLinks: links,
      // The writers' guard reads the store before the group is changed (#424).
      docMountPoints: { findById: jest.fn(async (id: string) => ({ id, name: 'Store', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle' })) },
    } as never);
    links.findByMountPointAndPath.mockImplementation(async (_id: string, p: string) =>
      (p === 'notes/a.md' ? { id: 'link-1', fileId: 'file-1', relativePath: 'notes/a.md' } : null));
    links.clearLinkGroup.mockResolvedValue({ groupId: 'g-1', dissolved: false });
  });

  it('finds a file by its normalised path, as delete-file does', async () => {
    const res = await ACTION_POST(jsonReq(`${BASE}?action=unlink-file`, 'POST', { path: '/notes/a.md' }), idParams() as any);
    expect(res.status).toBe(200);
    expect((await res.json()).path).toBe('notes/a.md');
  });

  it('answers 404 when nothing is at the path', async () => {
    const res = await ACTION_POST(jsonReq(`${BASE}?action=unlink-file`, 'POST', { path: 'gone.md' }), idParams() as any);
    expect(res.status).toBe(404);
  });

  it('maps a refused path to its status instead of failing with a 500', async () => {
    const res = await ACTION_POST(jsonReq(`${BASE}?action=unlink-file`, 'POST', { path: '../a.md' }), idParams() as any);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_PATH');
  });
});

/**
 * A store that is being converted, or is disabled, takes no write (#424): the
 * routes answer 409 with the store's own sentence and change nothing.
 */
describe.each([
  ['being converted', { conversionStatus: 'converting' }, /being converted to a database-backed store/],
  ['being written back to a folder', { conversionStatus: 'deconverting' }, /being written back to a folder/],
  ['disabled', { enabled: false }, /the store is disabled/],
] as const)('a store that is %s (#424)', (_label, state, reason) => {
  const links = { findByMountPointAndPath: jest.fn(), clearLinkGroup: jest.fn(), findByFileId: jest.fn() };
  beforeEach(() => {
    repos.docMountPoints.findById.mockResolvedValue({
      id: 'store-1', name: 'Lore', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle', ...state,
    });
    jest.mocked(getRepositories).mockReturnValue({ docMountPoints: repos.docMountPoints, docMountFileLinks: links } as never);
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue({ id: 'blob-1', linkId: 'link-1' });
    links.findByMountPointAndPath.mockResolvedValue({ id: 'link-1', fileId: 'file-1', relativePath: 'notes/a.md' });
  });

  async function expectRefusal(res: Response): Promise<void> {
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('CONFLICT');
    expect(body.error).toContain('"Lore"');
    expect(body.error).toMatch(reason);
  }

  it('POST .../folders answers 409 and makes no folder', async () => {
    const res = await FOLDERS_POST(jsonReq(`${BASE}/folders`, 'POST', { path: 'fresh' }), idParams() as any);
    await expectRefusal(res);
    expect(folderMock).not.toHaveBeenCalled();
  });

  it('PATCH .../blobs/<path> answers 409 and leaves the caption', async () => {
    const res = await BLOBS_PATCH(jsonReq(`${BASE}/blobs/pic.webp`, 'PATCH', { description: 'A portrait' }), filesParams('pic.webp') as any);
    await expectRefusal(res);
    expect(repos.docMountBlobs.updateDescription).not.toHaveBeenCalled();
  });

  it('PATCH .../files/<path> answers 409 for a caption, before any rename', async () => {
    const res = await FILES_PATCH(
      jsonReq(`${BASE}/files/pic.webp`, 'PATCH', { rename: 'pic-2.webp', description: 'A portrait' }),
      filesParams('pic.webp') as any,
    );
    await expectRefusal(res);
    expect(moveFileMock).not.toHaveBeenCalled();
    expect(repos.docMountBlobs.updateDescription).not.toHaveBeenCalled();
  });

  it('POST ?action=unlink-file answers 409 and leaves the group', async () => {
    const res = await ACTION_POST(jsonReq(`${BASE}?action=unlink-file`, 'POST', { path: 'notes/a.md' }), idParams() as any);
    await expectRefusal(res);
    expect(links.clearLinkGroup).not.toHaveBeenCalled();
  });
});

describe('a refusal from the writers beneath the routes (#424)', () => {
  const refusal = () => new FileOpError(
    'Cannot write to the document store "Lore": it is being converted to a database-backed store. Try again once the conversion has finished.',
    'CONFLICT',
  );

  it('PUT .../files/<path> answers 409', async () => {
    storeMock.mockRejectedValue(refusal());
    const res = await PUT(jsonReq(`${BASE}/files/notes/a.md`, 'PUT', { content: 'x' }), filesParams('notes', 'a.md') as any);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('CONFLICT');
  });

  it('PATCH .../files/<path> answers 409 for a rename', async () => {
    moveFileMock.mockRejectedValue(refusal());
    const res = await FILES_PATCH(jsonReq(`${BASE}/files/notes/a.md`, 'PATCH', { rename: 'notes/b.md' }), filesParams('notes', 'a.md') as any);
    expect(res.status).toBe(409);
  });

  it('DELETE .../blobs/<path> and ?action=delete-file answer 409', async () => {
    deleteFileMock.mockRejectedValue(refusal());
    expect((await BLOBS_DELETE(new Request(`${BASE}/blobs/pic.webp`, { method: 'DELETE' }), filesParams('pic.webp') as any)).status).toBe(409);
    expect((await ACTION_POST(jsonReq(`${BASE}?action=delete-file`, 'POST', { path: 'a.md' }), idParams() as any)).status).toBe(409);
  });

  it('POST .../folders answers 409 when the database store refuses the folder', async () => {
    folderMock.mockRejectedValue(refusal());
    const res = await FOLDERS_POST(jsonReq(`${BASE}/folders`, 'POST', { path: 'fresh' }), idParams() as any);
    expect(res.status).toBe(409);
  });
});
