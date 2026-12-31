/**
 * An upload keeps the two preconditions a write can carry (S8.P3), as a document
 * does: "only if the file is still the one I read" (`expected_mtime`), and "only
 * if nothing is there" (a write without `force`). The first was not asked of an
 * upload at all. The second was asked before the write and not with it, so in a
 * database store a file that arrived in between was replaced.
 *
 * A real instance, a real folder and the real `PUT` route. `whileStoring` acts
 * in the gap: `ensureFolderPath` is the wait between the check for a free path
 * and the write, for text and for bytes.
 */

// The wait between a write's check of the path and the write itself.
const mockGap = { hook: null as null | (() => Promise<unknown>) };
jest.mock('@/lib/mount-index/folder-paths', () => {
  const actual = jest.requireActual('@/lib/mount-index/folder-paths');
  return {
    ...actual,
    ensureFolderPath: async (...args: unknown[]) => {
      const folderId = await actual.ensureFolderPath(...args);
      const hook = mockGap.hook;
      mockGap.hook = null;
      await hook?.();
      return folderId;
    },
  };
});

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { copyFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { readMountFile, readMountFileBytes } from '@/lib/mount-index/read-file';
import { storeMountFile, type StoreFileInput } from '@/lib/mount-index/store-file';
import { PATCH, PUT } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';

const DEST_EXISTS = { name: 'FileOpError', code: 'DEST_EXISTS' };

let instance: RealInstance;
let root: string;
let shelf: string;
let cellar: string;
let counter = 0;

const makeStore = async (name: string, basePath: string) => (await getRepositories().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

const linkAt = (store: string, relativePath: string) =>
  getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath);
const bytesAt = async (store: string, relativePath: string) =>
  (await readMountFileBytes(store, relativePath)).bytes.toString('latin1');
const pathsIn = async (store: string) =>
  (await getRepositories().docMountFileLinks.findByMountPointId(store)).map((link) => link.relativePath).sort();

/** Store a file whose bytes nothing converts, so that they can be compared. */
const store = (mountPointId: string, relativePath: string, content: string, opts: Partial<StoreFileInput> = {}) =>
  storeMountFile({ mountPointId, relativePath, data: Buffer.from(content, 'latin1'), transcodeImages: false, enqueueEmbedding: false, ...opts });
/** An upload a folder store keeps in the database, with nothing on disk. */
const hold = (relativePath: string, content: string) =>
  store(shelf, relativePath, content, { assetStorage: 'database', collisionStrategy: 'overwrite', extractText: false });

const put = async (mountPointId: string, relativePath: string, content: string, opts: { expected_mtime?: number; force?: boolean } = {}) => {
  const res = await PUT(
    new Request(`http://localhost:3000/api/v1/mount-points/${mountPointId}/files/${relativePath}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: Buffer.from(content, 'latin1').toString('base64'), encoding: 'base64', ...opts }),
    }),
    { params: Promise.resolve({ id: mountPointId, path: relativePath.split('/') }) } as never,
  );
  return { status: res.status, body: await res.json() };
};

/** Do `act` once, between the next write's check of its path and the write. */
const whileStoring = (act: () => Promise<unknown>) => { mockGap.hook = act; };
/** The clock tells two writes apart by the millisecond. */
const aMomentLater = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeAll(async () => {
  instance = await startRealInstance('upload-preconditions');
  const { users } = getRepositories();
  if (!(await users.findById(SINGLE_USER_ID))) {
    await users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  // The routes ask the start-up stand-in one thing jest.setup.ts leaves out.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  mockGap.hook = null;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'upload-preconditions-')));
  shelf = await makeStore(`Shelf ${counter}`, root);
  cellar = await makeStore(`Cellar ${counter}`, '');
});

afterEach(async () => {
  jest.restoreAllMocks();
  expect(mockGap.hook).toBeNull();
  await getRepositories().docMountPoints.update(shelf, { enabled: false });
  await fs.rm(root, { recursive: true, force: true });
});

describe('L163: expected_mtime over an upload', () => {
  it.each(['maps/quay.webp', 'maps/quay.pdf'])('refuses a PUT over %s when it was replaced since, in a database store', async (file) => {
    await store(cellar, file, 'the first survey');
    const read = await readMountFile(cellar, file, { encoding: 'base64' });
    await aMomentLater();
    await store(cellar, file, 'the second survey', { collisionStrategy: 'overwrite' });

    const answer = await put(cellar, file, 'a late answer to the first', { expected_mtime: read.mtime, force: true });

    expect(answer).toMatchObject({ status: 409, body: { code: 'CONFLICT' } });
    expect(await bytesAt(cellar, file)).toBe('the second survey');
  });

  it('refuses it when the upload is replaced while the PUT is being stored', async () => {
    const { linkId } = await store(cellar, 'maps/quay.webp', 'the first survey');
    const read = await readMountFile(cellar, 'maps/quay.webp', { encoding: 'base64' });
    await aMomentLater();
    whileStoring(() => store(cellar, 'maps/quay.webp', 'the second survey', { collisionStrategy: 'overwrite' }));

    const answer = await put(cellar, 'maps/quay.webp', 'a late answer', { expected_mtime: read.mtime, force: true });

    expect(answer).toMatchObject({ status: 409, body: { code: 'CONFLICT' } });
    expect(await bytesAt(cellar, 'maps/quay.webp')).toBe('the second survey');
    expect((await linkAt(cellar, 'maps/quay.webp'))?.id).toBe(linkId);
  });

  it('refuses it over an upload that a folder store keeps in the database, and writes nothing to disk', async () => {
    await hold('quay.webp', 'the first survey');
    const read = await readMountFile(shelf, 'quay.webp', { encoding: 'base64' });
    await aMomentLater();
    await hold('quay.webp', 'the second survey');

    const answer = await put(shelf, 'quay.webp', 'a late answer', { expected_mtime: read.mtime, force: true });

    expect(answer).toMatchObject({ status: 409, body: { code: 'CONFLICT' } });
    expect(await bytesAt(shelf, 'quay.webp')).toBe('the second survey');
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('refuses the write when it cannot be told whether the folder store holds an upload', async () => {
    const { mtime } = await hold('quay.webp', 'the first survey');
    const { docMountFileLinks } = getRepositories();
    // As the repository fails: null to an ordinary caller, an error to a strict one.
    const { strictRepositoryFailuresActive } = jest.requireActual('@/lib/database/repositories/strict-failures');
    jest.spyOn(docMountFileLinks, 'findByMountPointAndPath').mockImplementation(async () => {
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
      return null;
    });

    const answer = await put(shelf, 'quay.webp', 'a blind write', { expected_mtime: mtime, force: true });

    expect(answer.status).toBe(500);
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('takes the write in both kinds of store when the upload is the one that was read', async () => {
    const { linkId } = await store(cellar, 'maps/quay.webp', 'the first survey', { description: 'The quay' });
    const read = await readMountFile(cellar, 'maps/quay.webp', { encoding: 'base64' });
    expect((await put(cellar, 'maps/quay.webp', 'the next survey', { expected_mtime: read.mtime, force: true })).status).toBe(200);
    expect(await bytesAt(cellar, 'maps/quay.webp')).toBe('the next survey');
    expect(await linkAt(cellar, 'maps/quay.webp')).toMatchObject({ id: linkId, description: 'The quay' });

    await hold('quay.webp', 'the first survey');
    const held = await readMountFile(shelf, 'quay.webp', { encoding: 'base64' });
    expect((await put(shelf, 'quay.webp', 'the next survey', { expected_mtime: held.mtime, force: true })).status).toBe(200);
    expect(await bytesAt(shelf, 'quay.webp')).toBe('the next survey');
  });

  it.each([
    ['a picture', 'maps/quay.webp', 'the survey'],
    // Not UTF-8, so kept as bytes; its text is extracted after it is stored.
    ['a text file kept as bytes', 'maps/quay.txt', 'caf\xe9 by the quay'],
    ['a document', 'maps/quay.md', 'the survey'],
  ])('answers an mtime for %s that can be sent back at once', async (_what, file, content) => {
    const first = await put(cellar, file, content);
    expect(first.status).toBe(200);
    expect(first.body.mtime).toBe((await readMountFile(cellar, file, { encoding: 'base64' })).mtime);
    await aMomentLater();

    const second = await put(cellar, file, `${content}, again`, { expected_mtime: first.body.mtime, force: true });
    expect(second.status).toBe(200);
    await aMomentLater();
    const third = await put(cellar, file, `${content}, and again`, { expected_mtime: second.body.mtime, force: true });
    expect(third.status).toBe(200);
    // The one before last is old by now.
    expect((await put(cellar, file, 'late', { expected_mtime: first.body.mtime, force: true })).status).toBe(409);
  });
});

describe('a rename and a description in one PATCH, for an upload in a folder store (S9.P2)', () => {
  const patch = async (relativePath: string, body: object) => {
    const res = await PATCH(
      new Request(`http://localhost:3000/api/v1/mount-points/${shelf}/files/${relativePath}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: shelf, path: relativePath.split('/') }) } as never,
    );
    return res.status;
  };

  it.each(['quay.webp', 'quay.pdf'])('is refused before anything is renamed when another file on disk has the path too: %s', async (name) => {
    await hold(name, 'the first survey');
    await fs.writeFile(path.join(root, name), 'another survey');

    expect(await patch(name, { rename: `harbor${path.extname(name)}`, description: 'The harbor' })).toBe(400);

    expect(await fs.readdir(root)).toEqual([name]);
    expect(await linkAt(shelf, name)).toMatchObject({ source: 'database', description: '' });
    // Each by itself is allowed: the caption is the upload's, and the rename the file's.
    expect(await patch(name, { description: 'The quay' })).toBe(200);
    expect(await patch(name, { rename: `harbor${path.extname(name)}` })).toBe(200);
    expect(await fs.readdir(root)).toEqual([`harbor${path.extname(name)}`]);
    expect(await linkAt(shelf, name)).toMatchObject({ source: 'database', description: 'The quay' });
  });

  it('changes nothing when the store or the index cannot be read before the rename, whichever read it is', async () => {
    await hold('quay.pdf', 'the first survey');
    await fs.writeFile(path.join(root, 'quay.pdf'), 'another survey');
    const { docMountFileLinks, docMountPoints } = getRepositories();
    const answers: number[] = [];
    for (let nth = 1, isLast = false; !isLast; nth++) {
      let reads = 0;
      // Beneath the repositories' own fallback, which answers "nothing there" unless it was asked strictly.
      const spies = ([[docMountFileLinks, 'queryJoined'], [docMountPoints, 'getCollection']] as Array<[object, string]>).map(([repository, method]) => {
        const target = repository as Record<string, (...args: unknown[]) => Promise<unknown>>;
        const read = target[method].bind(repository);
        return jest.spyOn(target, method).mockImplementation(async (...args) => {
          reads += 1;
          if (reads === nth) throw sqliteError('SQLITE_IOERR');
          return read(...args);
        });
      });
      answers.push(await patch('quay.pdf', { rename: 'harbor.pdf', description: 'The harbor' }));
      spies.forEach((spy) => spy.mockRestore());
      isLast = reads < nth;
      expect(await fs.readdir(root)).toEqual(['quay.pdf']);
      expect(await linkAt(shelf, 'quay.pdf')).toMatchObject({ source: 'database', description: '' });
    }
    // The last request met no failure, and was refused for the two files.
    expect(answers.pop()).toBe(400);
    expect(new Set(answers)).toEqual(new Set([500]));
  });

  it.each([['quay.webp', true], ['quay.pdf', true], ['quay.webp', false], ['quay.pdf', false]])(
    'does both for %s when no other file has the path (a file with the same bytes on disk: %s)', async (name, isOnDisk) => {
      await hold(name, 'the first survey');
      const { id } = (await linkAt(shelf, name))!;
      if (isOnDisk) await fs.writeFile(path.join(root, name), 'the first survey');
      const rename = `harbor${path.extname(name)}`;

      expect(await patch(name, { rename, description: 'The harbor' })).toBe(200);

      expect(await linkAt(shelf, name)).toBeNull();
      expect(await linkAt(shelf, rename)).toMatchObject({ id, description: 'The harbor' });
    });

  it('sets the description on the renamed file though it cannot be looked for again', async () => {
    await hold('quay.pdf', 'the first survey');
    const { docMountFileLinks } = getRepositories();
    const { id } = (await linkAt(shelf, 'quay.pdf'))!;
    const target = docMountFileLinks as unknown as Record<'queryJoined', (...args: unknown[]) => Promise<unknown>>;
    const read = target.queryJoined.bind(docMountFileLinks);
    const blobs = getRepositories().docMountBlobs;
    const findBlob = blobs.findByMountPointAndPath.bind(blobs);
    // The blob is looked for by its new path once the rename is made, and then the link.
    jest.spyOn(blobs, 'findByMountPointAndPath').mockImplementation(async (mountPointId: string, relativePath: string) => {
      if (relativePath !== 'harbor.pdf') return findBlob(mountPointId, relativePath);
      let isFirst = true;
      jest.spyOn(target, 'queryJoined').mockImplementation(async (...args) => {
        if (!isFirst) return read(...args);
        isFirst = false;
        throw sqliteError('SQLITE_IOERR');
      });
      return null;
    });

    expect(await patch('quay.pdf', { rename: 'harbor.pdf', description: 'The harbor' })).toBe(200);
    jest.restoreAllMocks();

    expect(await linkAt(shelf, 'harbor.pdf')).toMatchObject({ id, description: 'The harbor' });
  });
});

describe('L164: a create never replaces a file made in the meantime', () => {
  const kinds: Array<[string, string]> = [['text', 'maps/quay.md'], ['bytes', 'maps/quay.webp'], ['text kept as bytes', 'maps/quay.txt']];
  const contentOf = (file: string, which: string) => (file.endsWith('.txt') ? `caf\xe9 ${which}` : `the ${which} survey`);

  it.each(kinds)('of two creates started together, keeps one and refuses the other: %s', async (_kind, file) => {
    const answers = await Promise.all(['first', 'second'].map(async (which) => ({ which, ...(await put(cellar, file, contentOf(file, which))) })));

    const [kept] = answers.filter((a) => a.status === 200);
    const [refused] = answers.filter((a) => a.status === 409);
    expect(refused?.body).toMatchObject({ code: 'DEST_EXISTS' });
    expect(await bytesAt(cellar, file)).toBe(contentOf(file, kept.which));
  });

  it.each(kinds)('keeps a file that arrives while the new one is being stored: %s', async (_kind, file) => {
    whileStoring(() => store(cellar, file, contentOf(file, 'first'), { collisionStrategy: 'overwrite' }));

    expect(await put(cellar, file, contentOf(file, 'second'))).toMatchObject({ status: 409, body: { code: 'DEST_EXISTS' } });

    expect(await bytesAt(cellar, file)).toBe(contentOf(file, 'first'));
  });

  it.each(['quay.md', 'quay.webp'])('a write, a copy and a move from a folder do the same: %s', async (name) => {
    await fs.writeFile(path.join(root, name), 'from the shelf');
    const dest = `maps/${name}`;
    const across = { sourceMountPointId: shelf, sourcePath: name, destMountPointId: cellar, destPath: dest };
    for (const act of [
      () => writeFile({ mountPointId: cellar, relativePath: dest, data: Buffer.from('from the shelf') }),
      () => copyFile(across),
      () => moveFile(across),
    ]) {
      const before = await linkAt(cellar, dest);
      if (before) await getRepositories().docMountFileLinks.deleteWithGC(before.id);
      whileStoring(() => store(cellar, dest, 'already here', { collisionStrategy: 'overwrite' }));

      await expect(act()).rejects.toMatchObject(DEST_EXISTS);

      expect(await bytesAt(cellar, dest)).toBe('already here');
      expect(await fs.readFile(path.join(root, name), 'utf-8')).toBe('from the shelf');
    }
  });

  it('a write under a free name takes the next one when a document takes the first', async () => {
    whileStoring(() => store(cellar, 'maps/quay.txt', 'a document'));

    const stored = await store(cellar, 'maps/quay.txt', 'an attachment', { collisionStrategy: 'unique-suffix', treatNativeTextAsDocument: false });

    expect(stored.relativePath).toBe('maps/quay (2).txt');
    expect(await bytesAt(cellar, 'maps/quay.txt')).toBe('a document');
    expect(await bytesAt(cellar, 'maps/quay (2).txt')).toBe('an attachment');
  });

  it('a document under a free name takes one too, and does not write over the document there', async () => {
    await store(cellar, 'maps/quay.md', 'the first');
    whileStoring(() => store(cellar, 'maps/quay (2).md', 'the second'));

    const stored = await store(cellar, 'maps/quay.md', 'the third', { collisionStrategy: 'unique-suffix' });

    expect(stored).toMatchObject({ relativePath: 'maps/quay (3).md', kind: 'document' });
    expect(await pathsIn(cellar)).toEqual(['maps/quay (2).md', 'maps/quay (3).md', 'maps/quay.md']);
    expect(await bytesAt(cellar, 'maps/quay.md')).toBe('the first');
    expect(await bytesAt(cellar, 'maps/quay (2).md')).toBe('the second');
  });

  it('with force, still replaces what is there and keeps its id and caption', async () => {
    const { linkId } = await store(cellar, 'maps/quay.webp', 'the first survey', { description: 'The quay' });
    expect((await put(cellar, 'maps/quay.webp', 'the second survey', { force: true })).status).toBe(200);
    expect(await linkAt(cellar, 'maps/quay.webp')).toMatchObject({ id: linkId, description: 'The quay' });
    expect(await bytesAt(cellar, 'maps/quay.webp')).toBe('the second survey');
  });

  it('leaves no content behind for a create that was refused', async () => {
    const { docMountFiles, docMountFileLinks } = getRepositories();
    await store(cellar, 'maps/quay.webp', 'the first survey');
    const common = {
      mountPointId: cellar, fileName: 'quay.webp', folderId: null, originalFileName: 'quay.webp',
      originalMimeType: 'image/webp', storedMimeType: 'image/webp', normalizeImages: false,
    };
    const { sha256OfBuffer } = jest.requireActual('@/lib/utils/sha256');
    const data = Buffer.from('bytes nobody keeps');
    const sha256 = sha256OfBuffer(data);

    expect(await docMountFileLinks.linkBlobContent({ ...common, relativePath: 'MAPS/Quay.webp', data, sha256, createOnly: true })).toEqual({ pathTaken: true });

    expect(await docMountFiles.findBySha256(sha256)).toBeNull();
    expect(await bytesAt(cellar, 'maps/quay.webp')).toBe('the first survey');
  });
});
