/**
 * A text file that is not valid UTF-8 can be shown and is never edited: what
 * was read from it has replacement characters in it, and writing that back
 * would put them in the file. Document Mode opens it read-only, the character
 * tools and a save are refused in words, and Search & Replace leaves it alone
 * and says so. A real instance, a real folder and the real doors.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { DocumentEncodingError, readDocument, readDocumentForEdit, writeDocument } from '@/lib/documents/core';
import { openDocumentFile, resolveOperatorDocPathInStore, writeDocumentFile, STANDALONE_ACCESS_CONTEXT } from '@/lib/documents/operator-doc-actions';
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

beforeAll(async () => {
  instance = await startRealInstance('not-utf8');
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
