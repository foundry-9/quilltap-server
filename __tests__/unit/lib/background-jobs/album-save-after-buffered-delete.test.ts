/**
 * A kept picture deleted and kept again in one autonomous turn (#1100), end to
 * end over a real mount index: the job child's repository proxy buffers the
 * delete, the parent makes the save at once, and the job's writes are applied
 * after it.
 *
 * Before the fix the parent still found the deleted copy and refused the save,
 * and the replayed delete then left the album without the picture.
 *
 * The tools that list a store in that turn leave out what it has deleted
 * (#1106), and answer what the parent answers once the writes are applied.
 */

import path from 'path';
import { randomUUID } from 'crypto';
import sharp from 'sharp';

jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/locator', () => ({
  ...jest.requireActual('@/lib/repositories/locator'),
  getRepositories: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn(), isLLMLogsDegraded: () => false }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }));
// jest.setup.ts stands in for it; the listing resolves the album through the real one.
jest.mock('@/lib/file-storage/character-vault-bridge', () => jest.requireActual('@/lib/file-storage/character-vault-bridge'));

import { getRepositories as realRepositories } from '@/lib/database/repositories';
import { getRepositories } from '@/lib/repositories/factory';
import { getRepositories as locatedRepositories } from '@/lib/repositories/locator';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { saveImageToAlbumInParent } from '@/lib/background-jobs/album-save-bridge';
import {
  createDatabaseFolder,
  deleteDatabaseDocument, moveDatabaseFile,
  deleteDatabaseFolder,
  readDatabaseDocument,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { readMountFileBytes } from '@/lib/mount-index/read-file';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

// The real binding, by absolute path (the bare name is a stand-in in Jest).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const ALBUM = randomUUID();
const ELSEWHERE = randomUUID();
const OLD_PATH = 'photos/lighthouse.webp';
const OLIVE = { id: 'c1', name: 'Olive', characterDocumentMountPointId: ALBUM, systemTransparency: false };

let db: any;
let repos: any;
let picture: Buffer;

/** Be the parent (the real repositories) or the job child (its proxy). */
function be(process_: 'parent' | 'child') {
  if (process_ === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  const container = process_ === 'child' ? getChildRepositoriesProxy() : repos;
  jest.mocked(getRepositories).mockReturnValue(container as never);
  jest.mocked(locatedRepositories).mockReturnValue(container as never);
}

async function putPicture(mountPointId: string, relativePath: string): Promise<string> {
  const { link } = await repos.docMountFileLinks.linkBlobContent({
    mountPointId, relativePath, fileName: path.basename(relativePath), folderId: null,
    originalFileName: 'lighthouse.webp', originalMimeType: 'image/webp', storedMimeType: 'image/webp',
    sha256: sha256OfBuffer(picture), data: picture, description: 'first caption',
  });
  return link.id;
}

const keep = (fileId: string, caption: string) =>
  saveImageToAlbumInParent({
    mountPointId: ALBUM, fileId, idFromText: true, caption,
    attribution: { name: 'Olive', id: 'c1', role: 'character' },
  });

/** Run a turn in the child, then apply what it buffered in the parent. */
async function turn(work: () => Promise<void>) {
  be('child');
  let writes;
  try {
    writes = await runWithJobScope('job-turn', async () => {
      await work();
      return flushPendingWrites();
    });
  } finally {
    be('parent');
  }
  await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', 'chat-1');
}

const album = (): Array<{ id: string; relativePath: string; description: string }> =>
  db.prepare('SELECT id, relativePath, description FROM doc_mount_file_links WHERE mountPointId = ?').all(ALBUM);

beforeEach(async () => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  picture = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 20, b: 90 } } })
    .webp().toBuffer();
  db = new Database(':memory:');
  (globalThis as any).__quilltapMountIndexDatabase = db;
  (globalThis as any).__quilltapMountIndexDegraded = false;
  repos = {
    docMountFileLinks: new DocMountFileLinksRepository(),
    docMountFiles: new DocMountFilesRepository(),
    docMountFolders: new DocMountFoldersRepository(),
    docMountDocuments: new DocMountDocumentsRepository(),
    docMountChunks: new DocMountChunksRepository(),
    docMountBlobs: new DocMountBlobsRepository(),
    docMountLinkMeta: { findByLinkIds: async () => new Map() },
    characters: {
      findHoldersOfStores: async (ids: readonly string[]) => ids.map((mountPointId) => ({ ...OLIVE, mountPointId })),
      findById: async () => OLIVE,
      findByIdRaw: async () => OLIVE,
    },
    chats: { findById: async () => null },
    docMountPoints: {
      findById: async (id: string) => ({
        id, name: 'Album', mountType: 'database', storeType: 'character', enabled: true, conversionStatus: 'idle',
        includePatterns: [], excludePatterns: [],
      }),
      findEnabled: async () => [],
      refreshStats: async () => undefined,
    },
  };
  jest.mocked(realRepositories).mockReturnValue(repos);
  jest.mocked(getRawDatabase).mockReturnValue({ exec: jest.fn() } as never);
  be('parent');
  // The tables are made on first use.
  await repos.docMountFiles.findBySha256('seed');
  await repos.docMountFolders.findByMountPointId('seed');
  await repos.docMountDocuments.findByFileId('seed');
  await repos.docMountChunks.findByLinkId('seed');
  await repos.docMountBlobs.findByFileId('seed');
  await repos.docMountFileLinks.findByMountPointId('seed');

  jest.mocked(callHost).mockImplementation(async (method, ...args) => {
    be('parent');
    try {
      const res = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r', method, args: structuredClone(args) });
      if (!res.ok) throw new Error(res.error?.message);
      return structuredClone(res.result) as never;
    } finally {
      be('child');
    }
  });
});

afterEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
  db.close();
  delete (globalThis as any).__quilltapMountIndexDatabase;
  delete (globalThis as any).__quilltapMountIndexDegraded;
});

it.each([
  { name: 'by the original\'s id', copyElsewhere: true },
  { name: 'when the album holds the only link to the bytes', copyElsewhere: false },
])('keeps the picture once, with the new caption, $name', async ({ copyElsewhere }) => {
  const oldId = await putPicture(ALBUM, OLD_PATH);
  const sourceId = copyElsewhere ? await putPicture(ELSEWHERE, 'lighthouse.webp') : oldId;

  let savedId = '';
  await turn(async () => {
    await expect(deleteDatabaseDocument(ALBUM, OLD_PATH)).resolves.toBe(true);
    const saved = await keep(sourceId, 'second caption');
    savedId = saved.linkId;
    // Only the deleted copy is passed over: the new one counts.
    await expect(keep(sourceId, 'third caption')).rejects.toMatchObject({
      code: 'ALREADY_SAVED', existingRelativePath: saved.relativePath,
    });
  });

  const rows = album();
  expect(rows).toEqual([{ id: savedId, relativePath: expect.stringMatching(/^photos\//), description: 'second caption' }]);
  expect(savedId).not.toBe(oldId);
  const stored = await readMountFileBytes(ALBUM, rows[0].relativePath);
  expect(stored.bytes.equals(picture)).toBe(true);
});

it('still refuses a picture the album holds when nothing was deleted', async () => {
  const oldId = await putPicture(ALBUM, OLD_PATH);

  await turn(async () => {
    await expect(keep(oldId, 'second caption')).rejects.toMatchObject({
      code: 'ALREADY_SAVED', existingRelativePath: OLD_PATH,
    });
  });

  expect(album()).toEqual([{ id: oldId, relativePath: OLD_PATH, description: 'first caption' }]);
});

it('keeps a picture the job moved out of the album, and refuses one it only renamed there', async () => {
  const oldId = await putPicture(ALBUM, OLD_PATH);

  await turn(async () => {
    await moveDatabaseFile({ mountPointId: ALBUM, relativePath: OLD_PATH }, { mountPointId: ALBUM, relativePath: 'photos/tower.webp' });
    await expect(keep(oldId, 'second caption')).rejects.toMatchObject({ code: 'ALREADY_SAVED' });
    await moveDatabaseFile({ mountPointId: ALBUM, relativePath: OLD_PATH }, { mountPointId: ALBUM, relativePath: 'sketches/tower.webp' });
    await keep(oldId, 'second caption');
  });

  expect(album()).toEqual(expect.arrayContaining([
    { id: oldId, relativePath: 'sketches/tower.webp', description: 'first caption' },
    { id: expect.not.stringMatching(oldId), relativePath: expect.stringMatching(/^photos\//), description: 'second caption' },
  ]));
  expect(album()).toHaveLength(2);
});

it('still refuses it when the job deleted some other file', async () => {
  const oldId = await putPicture(ALBUM, OLD_PATH);
  await putPicture(ALBUM, 'sketches/lighthouse.webp');

  await turn(async () => {
    await deleteDatabaseDocument(ALBUM, 'sketches/lighthouse.webp');
    await expect(keep(oldId, 'second caption')).rejects.toMatchObject({ code: 'ALREADY_SAVED' });
  });

  expect(album().map((r) => r.id)).toEqual([oldId]);
});

describe('listing a store after a delete in the same turn (#1106)', () => {
  const NOTE = 'Notes/Harbor.md';
  const OTHER = 'Notes/Pier.md';
  const pool = {
    characterMountPointId: ALBUM, participantMountPointIds: [], groupMountPointIds: [], projectMountPointIds: [], globalMountPointId: null,
  };

  /** Run a tool and give back its answer, which must be a success. */
  const run = async (tool: string, input: Record<string, unknown>, context: object) => {
    const answer = await executeDocEditTool(tool, input, { userId: 'user-1', chatId: 'chat-1', ...context } as never);
    expect(answer).toMatchObject({ success: true });
    return answer.result as any;
  };
  const listImages = async () => {
    const { images, total } = await run('list_images', {}, { characterId: 'c1' });
    return { total, images: images.map((i: any) => [i.uuid, i.relative_path, i.caption]) };
  };
  const listFiles = async () =>
    (await run('doc_list_files', { includeAutomaticImages: true }, { mountPool: pool })).files
      .filter((f: any) => f.kind === 'file').map((f: any) => f.path).sort();
  const listBlobs = async () =>
    (await run('doc_list_blobs', { mount_point: 'Album' }, { mountPool: pool })).blobs.map((b: any) => b.relative_path);
  const grep = async (query: string) =>
    (await run('doc_grep', { query }, { mountPool: pool })).matches.map((m: any) => m.path);
  const everything = async () => ({
    images: await listImages(), files: await listFiles(), blobs: await listBlobs(), text: await grep('lantern'),
  });

  /** A turn that ends by listing everything; the parent must then list the same. */
  const turnThenList = async (work: () => Promise<void>) => {
    let seen: Awaited<ReturnType<typeof everything>> | undefined;
    await turn(async () => {
      await work();
      seen = await everything();
    });
    expect(await everything()).toEqual(seen);
    return seen!;
  };

  it('leaves the deleted picture out of every listing', async () => {
    await putPicture(ALBUM, OLD_PATH);
    expect(await listImages()).toMatchObject({ total: 1 });

    const seen = await turnThenList(async () => {
      expect(await listBlobs()).toEqual([OLD_PATH]);
      await deleteDatabaseDocument(ALBUM, OLD_PATH);
    });
    expect(seen).toEqual({ images: { total: 0, images: [] }, files: [], blobs: [], text: [] });
  });

  it('lists a picture kept again once, by its new id and caption', async () => {
    const oldId = await putPicture(ALBUM, OLD_PATH);
    let saved!: Awaited<ReturnType<typeof keep>>;

    const seen = await turnThenList(async () => {
      await deleteDatabaseDocument(ALBUM, OLD_PATH);
      saved = await keep(oldId, 'second caption');
    });
    expect(seen.images).toEqual({ total: 1, images: [[saved.linkId, saved.relativePath, 'second caption']] });
    expect(seen.files).toEqual([saved.relativePath]);
    expect(seen.blobs).toEqual([saved.relativePath]);
  });

  it('leaves a deleted document out of doc_list_files and doc_grep, and keeps the rest', async () => {
    const pictureId = await putPicture(ALBUM, OLD_PATH);
    await writeDatabaseDocument(ALBUM, NOTE, 'The lantern is lit.\n');
    await writeDatabaseDocument(ALBUM, OTHER, 'A second lantern.\n');

    const seen = await turnThenList(() => deleteDatabaseDocument(ALBUM, NOTE).then(() => undefined));
    expect(seen.files).toEqual([OTHER, OLD_PATH]);
    expect(seen.text).toEqual([OTHER]);
    expect(seen.images).toEqual({ total: 1, images: [[pictureId, OLD_PATH, null]] });
  });

  it('still lists a document deleted and written again, with its new text', async () => {
    await writeDatabaseDocument(ALBUM, NOTE, 'The lamp is lit.\n');

    const seen = await turnThenList(async () => {
      await deleteDatabaseDocument(ALBUM, NOTE);
      await writeDatabaseDocument(ALBUM, NOTE, 'The lantern is lit.\n');
    });
    expect(seen.files).toEqual([NOTE]);
    expect(seen.text).toEqual([NOTE]);
    expect((await readDatabaseDocument(ALBUM, NOTE)).content).toBe('The lantern is lit.\n');
  });

  it('lets the folder go once its last file is deleted, and not before', async () => {
    await createDatabaseFolder(ALBUM, 'Notes');
    await writeDatabaseDocument(ALBUM, NOTE, 'The lantern is lit.\n');

    await turn(async () => {
      await expect(deleteDatabaseFolder(ALBUM, 'Notes')).rejects.toMatchObject({ code: 'NOT_EMPTY' });
      await deleteDatabaseDocument(ALBUM, NOTE);
      await expect(deleteDatabaseFolder(ALBUM, 'Notes')).resolves.toEqual({ deleted: true });
    });
    expect(await repos.docMountFolders.findByMountPointId(ALBUM)).toEqual([]);
    expect(await listFiles()).toEqual([]);
  });

  it.each([OTHER, 'Notes/Jetty/Pier.md'])('keeps the folder when %s was written there after its last file was deleted', async (added) => {
    await createDatabaseFolder(ALBUM, 'Notes');
    await writeDatabaseDocument(ALBUM, NOTE, 'The lantern is lit.\n');

    await turn(async () => {
      await deleteDatabaseDocument(ALBUM, NOTE);
      await writeDatabaseDocument(ALBUM, added, 'A second lantern.\n');
      await expect(deleteDatabaseFolder(ALBUM, 'Notes')).rejects.toMatchObject({ code: 'NOT_EMPTY' });
    });
    const folders = await repos.docMountFolders.findByMountPointId(ALBUM);
    const [link, ...rest] = await repos.docMountFileLinks.findByMountPointId(ALBUM);
    expect(rest).toEqual([]);
    expect(link.relativePath).toBe(added);
    expect(folders.find((f: any) => f.id === link.folderId)?.path).toBe(path.posix.dirname(added));
  });

  it('lets the folder go when its last file was edited before it was deleted', async () => {
    await createDatabaseFolder(ALBUM, 'Notes');
    await writeDatabaseDocument(ALBUM, NOTE, 'The lantern is lit.\n');

    await turn(async () => {
      await writeDatabaseDocument(ALBUM, NOTE, 'The lantern is out.\n');
      await deleteDatabaseDocument(ALBUM, NOTE);
      await expect(deleteDatabaseFolder(ALBUM, 'Notes')).resolves.toEqual({ deleted: true });
    });
    expect(await repos.docMountFolders.findByMountPointId(ALBUM)).toEqual([]);
    expect(await listFiles()).toEqual([]);
  });
});
