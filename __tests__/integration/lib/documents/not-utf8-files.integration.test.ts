/**
 * A text file that is not valid UTF-8 can be shown and is never edited: what
 * was read from it has replacement characters in it, and writing that back
 * would put them in the file. Document Mode opens it read-only, the character
 * tools and a save are refused in words, and Search & Replace leaves it alone
 * and says so. The store's own file route flags the text it gives, and takes no
 * text with replacement characters over such a file (L195). A real instance, a
 * real folder and the real doors.
 */

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRepositories } from '@/lib/repositories/factory';
import { startupState } from '@/lib/startup/startup-state';
import { GET, PUT } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import { DocumentEncodingError, readDocument, readDocumentForEdit, writeDocument } from '@/lib/documents/core';
import { openDocumentFile, resolveOperatorDocPathInStore, writeDocumentFile, STANDALONE_ACCESS_CONTEXT } from '@/lib/documents/operator-doc-actions';
import { readMountFileBytes } from '@/lib/mount-index/read-file';
import { processMountFile } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { storeDocumentsHandler } from '@/lib/search-replace/global/store-documents';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import type { ReplaceTargetId } from '@/lib/search-replace/targets';

const LATIN = Buffer.from('cr\xe8me br\xfbl\xe9e, two eggs\n', 'latin1');

let instance: RealInstance;
let workDir: string;
let folderStore: string;
let databaseStore: string;

async function makeStore(name: string, mountType: 'database' | 'filesystem', basePath = ''): Promise<string> {
  return (await getRepositories().docMountPoints.create({
    name, basePath, mountType, storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

async function put(relativePath: string, content: Buffer | string): Promise<string> {
  const absolute = path.join(workDir, relativePath);
  await fs.writeFile(absolute, content);
  const mountPoint = (await getRepositories().docMountPoints.findById(folderStore))!;
  await processMountFile(mountPoint, absolute, relativePath);
  return absolute;
}

const at = (storeId: string, relativePath: string) => resolveOperatorDocPathInStore(storeId, relativePath);
const blobBytes = async (relativePath: string) => {
  const blobs = getRepositories().docMountBlobs;
  const blob = await blobs.findByMountPointAndPath(databaseStore, relativePath);
  return blob && blobs.readData(blob.id);
};

/** The store's file route, as the Library and a script call it. */
const fileRoute = async (method: 'GET' | 'PUT', storeId: string, relativePath: string, { query = '', body }: { query?: string; body?: object | FormData } = {}) => {
  const res = await (method === 'GET' ? GET : PUT)(
    new Request(`http://localhost:3000/api/v1/mount-points/${storeId}/files/${relativePath}${query}`, {
      method,
      ...(body instanceof FormData ? { body } : body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    }),
    { params: Promise.resolve({ id: storeId, path: relativePath.split('/') }) } as never,
  );
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  instance = await startRealInstance('not-utf8');
  const { users } = getRepositories();
  if (!(await users.findById(SINGLE_USER_ID))) {
    await users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  // The routes ask the start-up stand-in one thing jest.setup.ts leaves out.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'not-utf8-work-'));
  folderStore = await makeStore('Kitchen', 'filesystem', workDir);
  databaseStore = await makeStore('Pantry', 'database');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  if (workDir) await fs.rm(workDir, { recursive: true, force: true });
});

describe('a file on disk that is not valid UTF-8', () => {
  it('is read for showing, refused for editing, and keeps every byte', async () => {
    const absolute = await put('recipes.txt', LATIN);
    const resolved = await at(folderStore, 'recipes.txt');

    const read = await readDocument(resolved);
    expect(read).toMatchObject({ notUtf8: true, content: expect.stringContaining('two eggs') });
    await expect(readDocumentForEdit(resolved)).rejects.toBeInstanceOf(DocumentEncodingError);
    await expect(writeDocument(resolved, read.content.replace('two', 'three'), read.mtime)).rejects.toThrow(/not saved as UTF-8/);

    expect(await fs.readFile(absolute)).toEqual(LATIN);
  });

  it('opens read-only in Document Mode, and a save to it is refused', async () => {
    const absolute = await put('recipes.txt', LATIN);
    const target = { scope: 'document_store' as const, filePath: 'recipes.txt', mountPoint: 'Kitchen' };

    const opened = await openDocumentFile(STANDALONE_ACCESS_CONTEXT, target);
    expect(opened).toMatchObject({ content: '', viewer: { relativePath: 'recipes.txt' } });
    await expect(writeDocumentFile(STANDALONE_ACCESS_CONTEXT, { ...target, content: 'x' })).rejects.toThrow(/read-only/);

    expect(await fs.readFile(absolute)).toEqual(LATIN);
  });

  it('is left alone by Search & Replace, which counts it and still changes the rest', async () => {
    const absolute = await put('recipes.txt', LATIN);
    const plain = await put('list.txt', 'crème, two eggs\n');
    const run = { matcher: createTextMatcher('two eggs', 'three eggs'), userId: 'u', stopRequested: () => false };
    const wanted = new Set<ReplaceTargetId>(['documents']);

    const [preview] = await storeDocumentsHandler.scan(run as never, wanted);
    expect(preview.records).toBe(1);
    expect(preview.notes).toEqual([expect.stringMatching(/^1 file is not saved as UTF-8 text and was left alone/)]);

    const [outcome] = await storeDocumentsHandler.apply(run as never, wanted, () => undefined);
    expect(outcome.notes).toEqual([expect.stringMatching(/^1 file is not saved as UTF-8 text and was left alone/)]);
    expect(await fs.readFile(absolute)).toEqual(LATIN);
    expect(await fs.readFile(plain, 'utf-8')).toBe('crème, three eggs\n');
  });
});

describe('an upload that is not valid UTF-8, in a database store', () => {
  it('stays the file it was', async () => {
    await storeMountFile({ mountPointId: databaseStore, relativePath: 'recipes.csv', data: LATIN, enqueueEmbedding: false });
    const resolved = await at(databaseStore, 'recipes.csv');

    const read = await readDocument(resolved);
    expect(read).toMatchObject({ source: 'blob-bytes', notUtf8: true });
    await expect(writeDocument(resolved, read.content.replace('two', 'three'), read.mtime)).rejects.toBeInstanceOf(DocumentEncodingError);
    const opened = await openDocumentFile(STANDALONE_ACCESS_CONTEXT, { scope: 'document_store', filePath: 'recipes.csv', mountPoint: 'Pantry' });
    expect(opened.viewer).toBeDefined();

    expect(await blobBytes('recipes.csv')).toEqual(LATIN);
  });
});

describe('an uploaded text file kept as a blob, in a database store (#940)', () => {
  it('is not replaced by a text write without force, and is with it', async () => {
    const attached = Buffer.from('# Shopping\n\nas attached\n');
    const typed = Buffer.from('# Shopping\n\nas typed\n');
    const upload = await storeMountFile({
      mountPointId: databaseStore, relativePath: 'notes.md', data: attached, treatNativeTextAsDocument: false, enqueueEmbedding: false,
    });
    expect(upload.kind).toBe('blob');
    const write = (relativePath: string, force?: boolean) =>
      storeMountFile({ mountPointId: databaseStore, relativePath, data: typed, force, enqueueEmbedding: false });

    await expect(write('notes.md')).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    await expect(write('Notes.md')).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    expect(await blobBytes('notes.md')).toEqual(attached);
    const link = await getRepositories().docMountFileLinks.findByMountPointAndPath(databaseStore, 'notes.md');
    expect(link).toMatchObject({ id: upload.linkId, sha256: upload.sha256 });

    expect(await write('notes.md', true)).toMatchObject({ kind: 'document' });
    expect((await readDocument(await at(databaseStore, 'notes.md'))).content).toBe(typed.toString());
  });
});

it('a UTF-8 file with accents, and one with a byte-order mark, are edited as before', async () => {
  for (const [name, content] of [['menu.txt', 'crème brûlée\n'], ['bom.txt', '\uFEFFcrème\n']]) {
    const absolute = await put(name, content);
    const resolved = await at(folderStore, name);
    const read = await readDocumentForEdit(resolved);
    await writeDocument(resolved, `${read.content}more\n`, read.mtime);
    expect(await fs.readFile(absolute, 'utf-8')).toBe(`${content}more\n`);
  }
});

describe("the store's file route (L195)", () => {
  let held = 0;
  /** A file that is not UTF-8 in either kind of store, and how to see its bytes. */
  const places = [
    ['on disk', async () => {
      const absolute = await put('menus.txt', LATIN);
      return { storeId: folderStore, file: 'menus.txt', bytes: () => fs.readFile(absolute) };
    }],
    ['an upload in a database store', async () => {
      await storeMountFile({ mountPointId: databaseStore, relativePath: 'menus.txt', data: LATIN, force: true, enqueueEmbedding: false });
      return { storeId: databaseStore, file: 'menus.txt', bytes: () => blobBytes('menus.txt') };
    }],
    ['an upload that a folder store keeps in the database', async () => {
      // A write over such an upload makes a file on disk beside it, so each has a name of its own.
      const file = `held-${(held += 1)}.txt`;
      await storeMountFile({ mountPointId: folderStore, relativePath: file, data: LATIN, assetStorage: 'database', enqueueEmbedding: false });
      return { storeId: folderStore, file, bytes: async () => (await readMountFileBytes(folderStore, file)).bytes };
    }],
  ] as const;

  it.each(places)('flags the text it gives: %s', async (_where, make) => {
    const { storeId, file } = await make();
    expect(await fileRoute('GET', storeId, file, { query: '?encoding=utf-8' }))
      .toMatchObject({ status: 200, body: { encoding: 'utf-8', notUtf8: true, content: expect.stringContaining('two eggs') } });
  });

  it.each(places)('changes nothing when that text is put back with force: %s', async (_where, make) => {
    const { storeId, file, bytes } = await make();
    const read = await fileRoute('GET', storeId, file, { query: '?encoding=utf-8' });
    for (const more of [{}, { expected_mtime: read.body.mtime }]) {
      const answer = await fileRoute('PUT', storeId, file, { body: { content: read.body.content, force: true, ...more } });
      expect(answer).toMatchObject({ status: 400, body: { code: 'NOT_UTF8', error: expect.stringMatching(/not saved as UTF-8.*Nothing was written/) } });
      expect(await bytes()).toEqual(LATIN);
    }
  });

  it.each(places)('takes text without one, and bytes in either form: %s', async (_where, make) => {
    const clean = 'crème brûlée, three eggs\n';
    const damaged = Buffer.from('cr\uFFFDme, three eggs\n');

    const typed = await make();
    expect((await fileRoute('PUT', typed.storeId, typed.file, { body: { content: clean, force: true } })).status).toBe(200);
    expect((await readMountFileBytes(typed.storeId, typed.file)).bytes.toString()).toBe(clean);

    const encoded = await make();
    expect((await fileRoute('PUT', encoded.storeId, encoded.file, { body: { content: damaged.toString('base64'), encoding: 'base64', force: true } })).status).toBe(200);
    expect((await readMountFileBytes(encoded.storeId, encoded.file)).bytes).toEqual(damaged);

    const uploaded = await make();
    const form = new FormData();
    form.append('file', new File([damaged], uploaded.file, { type: 'text/plain' }));
    form.append('force', 'true');
    expect((await fileRoute('PUT', uploaded.storeId, uploaded.file, { body: form })).status).toBe(200);
    expect((await readMountFileBytes(uploaded.storeId, uploaded.file)).bytes).toEqual(damaged);
  });

  it('says nothing of a file that is UTF-8, or that is given as base64', async () => {
    await put('soup.txt', 'crème, and a real \uFFFD\n');
    await put('menus.txt', LATIN);
    expect((await fileRoute('GET', folderStore, 'soup.txt')).body).not.toHaveProperty('notUtf8');
    expect((await fileRoute('GET', folderStore, 'menus.txt', { query: '?encoding=base64' })).body).not.toHaveProperty('notUtf8');
  });

  it('flags a window of lines that holds none of the damage: the flag is of the file', async () => {
    await put('long.txt', Buffer.concat([Buffer.from('plain\n'), LATIN]));
    expect((await fileRoute('GET', folderStore, 'long.txt', { query: '?offset=0&limit=1' })).body).toMatchObject({ content: 'plain', notUtf8: true });
  });

  it('takes a replacement character over a UTF-8 file, and into a new one', async () => {
    for (const storeId of [folderStore, databaseStore]) {
      const note = 'the mark \uFFFD, explained\n';
      expect((await fileRoute('PUT', storeId, 'mark.txt', { body: { content: note } })).status).toBe(200);
      expect((await fileRoute('PUT', storeId, 'mark.txt', { body: { content: `${note}more\n`, force: true } })).status).toBe(200);
      expect((await readMountFileBytes(storeId, 'mark.txt')).bytes.toString()).toBe(`${note}more\n`);
    }
  });

  it('answers as before where no write could land: a file there without force, and a folder', async () => {
    const absolute = await put('menus.txt', LATIN);
    await fs.mkdir(path.join(workDir, 'courses.txt'), { recursive: true });
    const content = 'cr\uFFFDme\n';
    expect(await fileRoute('PUT', folderStore, 'menus.txt', { body: { content } })).toMatchObject({ status: 409, body: { code: 'DEST_EXISTS' } });
    expect(await fs.readFile(absolute)).toEqual(LATIN);
    const plain = await fileRoute('PUT', folderStore, 'courses.txt', { body: { content: 'plain', force: true } });
    expect(await fileRoute('PUT', folderStore, 'courses.txt', { body: { content, force: true } })).toEqual(plain);
  });

  it('writes nothing when the file there cannot be read', async () => {
    const absolute = await put('menus.txt', LATIN);
    const readFile = fs.readFile;
    const failing = jest.spyOn(fs, 'readFile').mockImplementation((async (file: never, ...rest: never[]) => {
      if (String(file).endsWith('menus.txt')) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO', errno: -5, syscall: 'read' });
      return readFile(file, ...rest);
    }) as never);
    const answer = await fileRoute('PUT', folderStore, 'menus.txt', { body: { content: 'cr\uFFFDme\n', force: true } });
    failing.mockRestore();
    expect(answer.status).toBe(500);
    expect(await fs.readFile(absolute)).toEqual(LATIN);
  });
});
