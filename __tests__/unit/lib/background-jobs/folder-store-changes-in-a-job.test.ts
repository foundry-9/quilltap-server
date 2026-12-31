/**
 * A character in an autonomous room writes, moves and deletes files in a
 * folder-backed store (#1116, #1121), end to end over a real mount index and a
 * real folder: the job child's repository proxy, the host-RPC joined to the
 * real dispatcher, and the parent applying the batch. The store's watcher is
 * stood in for by its own two calls, `processMountFile` and `removeMountFile`.
 *
 * Before the fix the index half of a move waited for the job to end, by which
 * time the watcher had given the link to a newer file at the old path. The
 * replayed move failed and took every other document change of the turn along.
 * An edited file's chunks waited too, and replaced the ones the watcher had
 * made of the disk, with their embeddings.
 */

import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createHash, randomUUID } from 'crypto';

// Which process a piece of work runs in follows the work: the child waits
// while the parent answers an RPC.
jest.mock('@/lib/process/runtime', () => {
  const { AsyncLocalStorage } = require('node:async_hooks');
  const side = new AsyncLocalStorage();
  return { ...jest.requireActual('@/lib/process/runtime'), side, isJobChild: () => side.getStore() === 'child' };
});
let mockRepos: any;
const mockContainer = () => (require('@/lib/process/runtime').isJobChild()
  ? require('@/lib/background-jobs/child/child-repositories-proxy').getChildRepositoriesProxy()
  : mockRepos);
jest.mock('@/lib/database/repositories', () => ({ getRepositories: () => mockRepos }));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => mockContainer() }));
jest.mock('@/lib/repositories/locator', () => ({
  ...jest.requireActual('@/lib/repositories/locator'),
  getRepositories: () => mockContainer(),
}));
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn(() => ({ exec: jest.fn() })) }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn(), isLLMLogsDegraded: () => false }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianChangesLostAnnouncement: jest.fn(async () => null),
  postLibrarianEditRefusedAnnouncement: jest.fn(async () => null),
  contentHiddenFromCharacters: () => false,
}));

import * as runtime from '@/lib/process/runtime';
import { provideParentCaller } from '@/lib/process/parent-call';
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import {
  runWithJobScope,
  flushPendingWrites,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { changeFolderStoreIndex } from '@/lib/mount-index/folder-store-index';
import { publishMountChange } from '@/lib/mount-index/realtime';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { copyFile, linkFile, moveFile } from '@/lib/mount-index/file-ops';
import { chunkAndInsertExtractedText } from '@/lib/photos/chunk-extracted-text';
import { processMountFile, removeMountFile } from '@/lib/mount-index/scanner';
import { policyOfUnindexedFile } from '@/lib/mount-index/unindexed-file-policy';
import { createDocument, deleteDocument, renameDocument, writeDocument } from '@/lib/documents/core';
import { reindexSingleFile } from '@/lib/doc-edit';
import {
  postLibrarianChangesLostAnnouncement,
  postLibrarianEditRefusedAnnouncement,
} from '@/lib/services/librarian-notifications/writer';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

// The real binding, by absolute path (the bare name is a stand-in in Jest).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const side = (runtime as unknown as { side: { run<T>(where: 'parent' | 'child', work: () => T): T } }).side;

const FOLDER = randomUUID();
const VAULT = randomUUID();
const OLD_TEXT = 'The harbor log of the first voyage.\n';
const NEW_TEXT = 'A fresh log for the second voyage.\n';
const CAPTION = 'Kept by the harbormaster';

let db: any;
let dir: string;
let original: string;

const store = (id: string) => ({
  id, name: id === FOLDER ? 'Papers' : 'Vault', mountType: id === FOLDER ? 'filesystem' : 'database',
  basePath: id === FOLDER ? dir : '', enabled: true, conversionStatus: 'idle', storeType: 'documents',
  includePatterns: [], excludePatterns: [],
}) as any;
const at = (relativePath: string) => ({
  absolutePath: path.join(dir, relativePath), scope: 'document_store', mountPointId: FOLDER, mountPointName: 'Papers',
  mountType: 'filesystem', basePath: dir, relativePath,
}) as never;

const settle = () => new Promise(resolve => setTimeout(resolve, 40));
const move = async (from: string, to: string) => expect(await renameDocument(at(from), at(to))).toEqual({ ok: true });
const write = async (rel: string, text: string) => expect(await createDocument(at(rel), text)).toMatchObject({ created: true });
const remove = async (rel: string) => expect(await deleteDocument(at(rel))).toBe('deleted');
const editVault = async () => {
  const { content, mtime } = await readDatabaseDocument(VAULT, 'Plan.md');
  await writeDatabaseDocument(VAULT, 'Plan.md', `${content}Bring the lamp.\n`, mtime, { mergeBase: content });
};

/** The watcher's pass over some paths: each indexed if it is on disk, dropped if not. */
async function watcher(...paths: string[]) {
  for (const rel of paths) {
    const there = await fs.stat(path.join(dir, rel)).then(() => true, () => false);
    if (there) await processMountFile(store(FOLDER), path.join(dir, rel), rel);
    else {
      const entry = rows().find(row => row.relativePath === rel);
      if (entry) await removeMountFile(FOLDER, entry);
    }
  }
}

/** A turn in the child, whose edit of a vault document must always be kept; then `meanwhile` in the parent; then the commit. */
async function turn(work: () => Promise<void>, meanwhile?: () => Promise<unknown>): Promise<string[]> {
  const writes = await side.run('child', () => runWithJobScope(`job-${randomUUID()}`, async () => {
    await editVault();
    await work();
    // The background indexing of what was written.
    await settle();
    return flushPendingWrites();
  }));
  await meanwhile?.();
  await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', 'chat-1');
  return writes.map(w => w.method);
}

const rows = () => db.prepare(
  'SELECT id, relativePath, description FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY relativePath',
).all(FOLDER) as Array<{ id: string; relativePath: string; description: string }>;
const paths = () => rows().map(r => r.relativePath);
const textOf = (rel: string) => {
  const link = rows().find(r => r.relativePath === rel);
  return (db.prepare('SELECT content FROM doc_mount_chunks WHERE linkId = ? ORDER BY chunkIndex').all(link?.id) as Array<{ content: string }>)
    .map(c => c.content).join('\n').trim();
};
const folderRows = () => (db.prepare('SELECT path FROM doc_mount_folders WHERE mountPointId = ? ORDER BY path').all(FOLDER) as Array<{ path: string }>)
  .map(f => f.path);
/** The file the turn began with is at this path, with its caption and chunks. */
const expectOriginalAt = (rel: string) => {
  expect(rows().find(r => r.relativePath === rel)).toEqual({ id: original, relativePath: rel, description: CAPTION });
  expect(textOf(rel)).toBe(OLD_TEXT.trim());
};

beforeEach(async () => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  provideParentCaller((method, ...args) => side.run('parent', async () => {
    const answer = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r', method: method as never, args: structuredClone(args) });
    if (!answer.ok) throw new Error(answer.error?.message);
    return answer.result;
  }));
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qt-folder-store-job-')));
  db = new Database(':memory:');
  (globalThis as any).__quilltapMountIndexDatabase = db;
  (globalThis as any).__quilltapMountIndexDegraded = false;
  mockRepos = {
    docMountFileLinks: new DocMountFileLinksRepository(),
    docMountFiles: new DocMountFilesRepository(),
    docMountFolders: new DocMountFoldersRepository(),
    docMountDocuments: new DocMountDocumentsRepository(),
    docMountChunks: new DocMountChunksRepository(),
    docMountBlobs: new DocMountBlobsRepository(),
    docMountLinkMeta: { findByLinkIds: async () => new Map() },
    chats: { findById: async () => null },
    chatDocuments: { findByFilePath: async () => [], findUnderFolder: async () => [], findAll: async () => [] },
    characters: { findByStorePointerRaw: async () => null, findById: async () => null, findByIdRaw: async () => null },
    docMountPoints: { findById: async (id: string) => store(id), findAll: async () => [], refreshStats: jest.fn(async () => undefined) },
  };
  // The tables are made on first use.
  await mockRepos.docMountFiles.findBySha256('seed');
  await mockRepos.docMountFolders.findByMountPointId('seed');
  await mockRepos.docMountDocuments.findByFileId('seed');
  await mockRepos.docMountChunks.findByLinkId('seed');
  await mockRepos.docMountBlobs.findByFileId('seed');
  await mockRepos.docMountFileLinks.findByMountPointId('seed');

  await writeDatabaseDocument(VAULT, 'Plan.md', 'Meet at the pier.\n');
  await fs.writeFile(path.join(dir, 'a.md'), OLD_TEXT);
  await watcher('a.md');
  original = rows()[0].id;
  db.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run(CAPTION, original);
});

// Whatever became of the files, the turn's other work is kept and nothing is told as lost.
afterEach(async () => {
  try {
    expect((await readDatabaseDocument(VAULT, 'Plan.md')).content).toBe('Meet at the pier.\nBring the lamp.\n');
    expect(postLibrarianChangesLostAnnouncement).not.toHaveBeenCalled();
    expect(postLibrarianEditRefusedAnnouncement).not.toHaveBeenCalled();
  } finally {
    db.close();
    provideParentCaller(null);
    delete (globalThis as any).__quilltapMountIndexDatabase;
    delete (globalThis as any).__quilltapMountIndexDegraded;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('a file moved by a turn in a folder-backed store', () => {
  it('keeps its entry when a new file is written at its old path and the watcher passes before the commit', async () => {
    const buffered = await turn(async () => {
      await move('a.md', 'b.md');
      await write('a.md', NEW_TEXT);
    }, () => watcher('a.md', 'b.md'));

    expect(buffered).not.toContain('docMountFileLinks.moveLink');
    expect(paths()).toEqual(['a.md', 'b.md']);
    expectOriginalAt('b.md');
    expect(textOf('a.md')).toBe(NEW_TEXT.trim());
  });

  it('is back at its first path after a move there and back', async () => {
    await turn(async () => {
      await move('a.md', 'b.md');
      await move('b.md', 'a.md');
    }, () => watcher('b.md', 'a.md'));
    expect(paths()).toEqual(['a.md']);
    expectOriginalAt('a.md');
  });

  it('keeps its entry when a new file at its old path is deleted, with no watcher', async () => {
    await turn(async () => {
      await move('a.md', 'b.md');
      await write('a.md', NEW_TEXT);
      await remove('a.md');
    });
    expect(paths()).toEqual(['b.md']);
    expectOriginalAt('b.md');
  });

  it('keeps its entry when a new file at its old path is moved elsewhere, with no watcher', async () => {
    await turn(async () => {
      await move('a.md', 'b.md');
      await write('a.md', NEW_TEXT);
      await move('a.md', 'c.md');
    });
    // The parent indexed the new file as it was written, so it has an entry of its own.
    expect(paths()).toEqual(['b.md', 'c.md']);
    expectOriginalAt('b.md');
    expect(textOf('c.md')).toBe(NEW_TEXT.trim());
    expect(rows().find(r => r.relativePath === 'c.md')?.description).not.toBe(CAPTION);
  });

  it('keeps its caption through a plain move, the watcher passing before the commit, and open browsers are told', async () => {
    await turn(() => move('a.md', 'Drafts/b.md'), () => watcher('a.md', 'Drafts/b.md'));
    expect(paths()).toEqual(['Drafts/b.md']);
    expectOriginalAt('Drafts/b.md');
    expect(folderRows()).toEqual(['Drafts']);
    expect(publishMountChange).toHaveBeenCalledWith(FOLDER);
    expect(mockRepos.docMountPoints.refreshStats).toHaveBeenCalledWith(FOLDER);
  });

  // Saving the same text under another casing moves the link to that spelling.
  // The file is re-cased on disk first, so that a case-sensitive
  // disk (CI) holds one file here too.
  const saveRecased = async () => {
    await fs.rename(path.join(dir, 'a.md'), path.join(dir, 'A.md'));
    await writeDocument(at('A.md'), OLD_TEXT);
    await settle();
  };

  it('is not taken back to its old path by an unchanged save under another letter case before the move', async () => {
    const buffered = await turn(async () => {
      await saveRecased();
      await move('A.md', 'b.md');
    }, () => watcher('a.md', 'A.md', 'b.md'));
    expect(buffered).not.toContain('docMountFileLinks.moveLink');
    expect(paths()).toEqual(['b.md']);
    expectOriginalAt('b.md');
  });

  it('takes the spelling of an unchanged save under another letter case when it stays put', async () => {
    const buffered = await turn(async () => {
      await saveRecased();
      expect(paths()).toEqual(['A.md']);
    });
    expect(buffered).not.toContain('docMountFileLinks.moveLink');
    expectOriginalAt('A.md');
  });

  it('stays moved when the job fails and its batch is dropped', async () => {
    await side.run('child', () => runWithJobScope('job-dropped', () => move('a.md', 'b.md')));
    expectOriginalAt('b.md');
    await turn(async () => undefined);
  });
});

describe('a file written by a turn in a folder-backed store', () => {
  const EDITED = 'The harbor log, corrected by the pilot.\n';
  const LATER = 'The harbor log, rewritten ashore.\n';
  const CHUNKS_REPLACE = 'docMountChunks.replaceForLink';
  const chunksOf = (rel: string) => db.prepare(
    `SELECT c.id, c.content, c.embedding FROM doc_mount_chunks c JOIN doc_mount_file_links l ON l.id = c.linkId
      WHERE l.mountPointId = ? AND l.relativePath = ? ORDER BY c.chunkIndex`,
  ).all(FOLDER, rel) as Array<{ id: string; content: string; embedding: Buffer | null }>;
  const edit = async (rel: string, text: string) => { await writeDocument(at(rel), text); };
  /** What the index says of a file is what is on disk: its text, and the checksum recorded with it. */
  const expectIndexed = async (rel: string, text: string) => {
    expect(textOf(rel)).toBe(text.trim());
    expect(await fs.readFile(path.join(dir, rel), 'utf8')).toBe(text);
    const link = await mockRepos.docMountFileLinks.findByMountPointAndPath(FOLDER, rel);
    expect(link.sha256).toBe(createHash('sha256').update(text).digest('hex'));
    expect(link.chunkCount).toBe(chunksOf(rel).length);
  };

  it('keeps the embedding its new text was given before the commit', async () => {
    let embedded: string[] = [];
    const buffered = await turn(() => edit('a.md', EDITED), async () => {
      await watcher('a.md');
      for (const chunk of chunksOf('a.md')) await mockRepos.docMountChunks.updateEmbedding(chunk.id, new Float32Array([0.6, 0.8]));
      embedded = chunksOf('a.md').map(c => c.id);
    });
    expect(buffered).not.toContain(CHUNKS_REPLACE);
    await expectIndexed('a.md', EDITED);
    expect(embedded).toHaveLength(1);
    expect(chunksOf('a.md').map(c => c.id)).toEqual(embedded);
    expect(chunksOf('a.md').every(c => c.embedding !== null)).toBe(true);
    expect(rows()).toEqual([{ id: original, relativePath: 'a.md', description: CAPTION }]);
  });

  const itWithLinks = process.platform === 'win32' ? it.skip : it;
  itWithLinks('is indexed where it really is when written through a symbolic link or a linked folder (#1135)', async () => {
    await fs.mkdir(path.join(dir, 'Drafts'));
    await fs.symlink('../a.md', path.join(dir, 'Drafts/link.md'));
    await fs.mkdir(path.join(dir, 'Kept'));
    await fs.symlink('Kept', path.join(dir, 'Alias'));
    await turn(async () => {
      await edit('Drafts/link.md', EDITED);
      await write('Alias/new.md', NEW_TEXT);
      await copyFile({ sourceMountPointId: FOLDER, sourcePath: 'a.md', destMountPointId: FOLDER, destPath: 'Alias/copy.md' });
    });

    expect(paths()).toEqual(['Kept/copy.md', 'Kept/new.md', 'a.md']);
    await expectIndexed('a.md', EDITED);
    await expectIndexed('Kept/new.md', NEW_TEXT);
    expect(rows().find(r => r.relativePath === 'a.md')).toEqual({ id: original, relativePath: 'a.md', description: CAPTION });
  });

  it('keeps the text saved outside the room after the edit', async () => {
    await turn(() => edit('a.md', EDITED), async () => {
      await fs.writeFile(path.join(dir, 'a.md'), LATER);
      await watcher('a.md');
    });
    await expectIndexed('a.md', LATER);
  });

  it('is indexed as it is written, edited or new, with no watcher', async () => {
    const buffered = await turn(async () => {
      await edit('a.md', EDITED);
      await expectIndexed('a.md', EDITED);
      // Its embeddings are asked for in the parent, once the chunks are there.
      expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith(FOLDER);
      await write('Drafts/new.md', NEW_TEXT);
      await expectIndexed('Drafts/new.md', NEW_TEXT);
    });
    expect(buffered).not.toContain(CHUNKS_REPLACE);
    expect(buffered.filter(m => m.startsWith('docMountFileLinks.') && m !== 'docMountFileLinks.linkDocumentContent')).toEqual([]);
    await expectIndexed('a.md', EDITED);
    await expectIndexed('Drafts/new.md', NEW_TEXT);
    expect(publishMountChange).toHaveBeenCalledWith(FOLDER);
    expect(mockRepos.docMountPoints.refreshStats).toHaveBeenCalledWith(FOLDER);
  });

  it('asks for embeddings after the last chunk write', async () => {
    const replace = jest.spyOn(mockRepos.docMountChunks, 'replaceForLink');
    // The vault document of every turn is chunked and queued after the commit; only this store is asked about.
    await turn(() => edit('a.md', EDITED));
    const wrote = replace.mock.calls.flatMap((call, i) => (call[1] === FOLDER ? [replace.mock.invocationCallOrder[i]] : []));
    const asked = jest.mocked(enqueueEmbeddingJobsForMountPoint).mock;
    const queued = asked.calls.flatMap((call, i) => (call[0] === FOLDER ? [asked.invocationCallOrder[i]] : []));
    expect(wrote).toHaveLength(1);
    expect(Math.max(...queued)).toBeGreaterThan(wrote[0]);
  });

  it('loses the chunks of its old text when it is emptied', async () => {
    await turn(async () => { await edit('a.md', ''); }, () => watcher('a.md'));
    expect(chunksOf('a.md')).toEqual([]);
    await expectIndexed('a.md', '');
  });

  it('brings the file\'s hard-linked names along', async () => {
    await linkFile({ sourceMountPointId: FOLDER, sourcePath: 'a.md', destMountPointId: FOLDER, destPath: 'twin.md' });
    await turn(() => edit('a.md', EDITED));
    await expectIndexed('a.md', EDITED);
    await expectIndexed('twin.md', EDITED);
  });

  it('is left to the next scan when the parent cannot be asked, and the write stands', async () => {
    const buffered = await turn(async () => {
      provideParentCaller(async () => { throw new Error('the line is down'); });
      await edit('a.md', EDITED);
    });
    expect(buffered).not.toContain(CHUNKS_REPLACE);
    expect(textOf('a.md')).toBe(OLD_TEXT.trim());
    await watcher('a.md');
    await expectIndexed('a.md', EDITED);
  });

  it('is indexed at once when it is placed by a copy or a move', async () => {
    const inStore = (sourcePath: string, destPath: string) => ({ sourceMountPointId: FOLDER, sourcePath, destMountPointId: FOLDER, destPath });
    await fs.writeFile(path.join(dir, 'b.md'), NEW_TEXT);
    await watcher('b.md');
    const twin = rows().find(r => r.relativePath === 'b.md')!.id;
    const buffered = await turn(async () => {
      await copyFile({ ...inStore('a.md', 'b.md'), force: true });
      await expectIndexed('b.md', OLD_TEXT);
      await copyFile(inStore('a.md', 'copy.md'));
      await moveFile(inStore('copy.md', 'moved.md'));
      await expectIndexed('moved.md', OLD_TEXT);
    }, () => watcher('a.md', 'b.md', 'copy.md', 'moved.md'));
    expect(buffered).not.toContain(CHUNKS_REPLACE);
    expect(paths()).toEqual(['a.md', 'b.md', 'moved.md']);
    expect(rows().find(r => r.relativePath === 'b.md')?.id).toBe(twin);
    await expectIndexed('b.md', OLD_TEXT);
    await expectIndexed('moved.md', OLD_TEXT);
  });

  describe('when it is closed to characters', () => {
    const inStore = (sourcePath: string, destPath: string) => ({ sourceMountPointId: FOLDER, sourcePath, destMountPointId: FOLDER, destPath });
    const flags = () => Object.fromEntries((db.prepare(
      'SELECT relativePath, allowCharacterRead AS open FROM doc_mount_file_links WHERE mountPointId = ?',
    ).all(FOLDER) as Array<{ relativePath: string; open: number }>).map(r => [r.relativePath, r.open === 1]));
    beforeEach(async () => {
      await fs.writeFile(path.join(dir, 'sealed.md'), '---\ncharacter_read: false\n---\nThe harbormaster lied.\n');
      await watcher('sealed.md');
    });

    it('is closed under the text name it is copied to', async () => {
      await turn(async () => { await copyFile(inStore('sealed.md', 'copy.txt')); });
      expect(flags()).toEqual({ 'a.md': true, 'sealed.md': false, 'copy.txt': false });
    });

    it('stays closed under a hard link the store leaves out, when it is deleted', async () => {
      const patterns = { includePatterns: ['*.md'] };
      mockRepos.docMountPoints.findById = async (id: string) => ({ ...store(id), ...patterns });
      mockRepos.docMountPoints.findAll = async () => [{ ...store(FOLDER), ...patterns }];
      await fs.link(path.join(dir, 'sealed.md'), path.join(dir, 'link.txt'));
      await turn(() => remove('sealed.md'));
      expect(flags()).toEqual({ 'a.md': true, 'link.txt': false });
    });

    // Only the parent has seen the file under its old name.
    it('stays closed to a turn after another program renamed it and the watcher dropped its entry, or when the parent cannot say', async () => {
      mockRepos.docMountPoints.findAll = async () => [store(FOLDER)];
      const asked = jest.fn(async (method: string, ...args: unknown[]): Promise<unknown> => side.run('parent', async () => {
        const answer = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r', method: method as never, args: structuredClone(args) });
        return answer.ok ? answer.result : Promise.reject(new Error(answer.error?.message));
      }));
      provideParentCaller(asked);
      await fs.rename(path.join(dir, 'sealed.md'), path.join(dir, 'sealed.txt'));
      await removeMountFile(FOLDER, rows().find(row => row.relativePath === 'sealed.md')!);
      // A text of its own, which no closed file ever had.
      await fs.writeFile(path.join(dir, 'open.txt'), '---\ncharacter_read: false\n---\nNobody lied.\n');
      const policies = () => side.run('child', () => Promise.all(['sealed.txt', 'open.txt'].map(rel => policyOfUnindexedFile(store(FOLDER), rel))));
      expect(await policies()).toEqual([expect.objectContaining({ characterRead: false }), null]);
      expect(asked.mock.calls.map(([method]) => method)).toEqual(['isClosedFileRenamed', 'isClosedFileRenamed']);
      asked.mockRejectedValue(new Error('the channel is closed'));
      expect(await policies()).toEqual([expect.objectContaining({ characterRead: false }), expect.objectContaining({ characterRead: false })]);
      await turn(async () => undefined);
    });
  });

  it('has its recorded checksum refreshed when it is a picture with an entry, and gets no entry when it has none', async () => {
    const inStore = (sourcePath: string, destPath: string) => ({ sourceMountPointId: FOLDER, sourcePath, destMountPointId: FOLDER, destPath });
    const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const old = Buffer.from('the old picture');
    const next = Buffer.from('another picture altogether');
    await fs.writeFile(path.join(dir, 'map.webp'), old);
    await fs.writeFile(path.join(dir, 'chart.webp'), next);
    // The entry a deconversion leaves behind.
    const before = await mockRepos.docMountFileLinks.linkFilesystemFile({
      mountPointId: FOLDER, relativePath: 'map.webp', fileName: 'map.webp', fileType: 'blob',
      sha256: sha(old), fileSizeBytes: old.length, lastModified: new Date().toISOString(), conversionStatus: 'skipped',
    });

    // No watcher passes.
    await turn(async () => {
      await copyFile({ ...inStore('chart.webp', 'map.webp'), force: true });
      await copyFile(inStore('chart.webp', 'spare.webp'));
    });

    expect(await mockRepos.docMountFileLinks.findByMountPointAndPath(FOLDER, 'map.webp')).toMatchObject({
      id: before.id, sha256: sha(next), fileSizeBytes: next.length, conversionStatus: 'skipped',
    });
    expect(paths()).toEqual(['a.md', 'map.webp']);
    expect(chunksOf('map.webp')).toEqual([]);
  });

  it('is never indexed by the job child itself', async () => {
    const buffered = await turn(async () => {
      await fs.writeFile(path.join(dir, 'a.md'), EDITED);
      await expect(processMountFile(store(FOLDER), path.join(dir, 'a.md'), 'a.md')).rejects.toThrow('runs in the parent');
      await reindexSingleFile(FOLDER, 'a.md', path.join(dir, 'a.md'));
    });
    expect(buffered).not.toContain(CHUNKS_REPLACE);
    expect(textOf('a.md')).toBe(OLD_TEXT.trim());
  });
});

describe('a file the turn deleted in a folder-backed store', () => {
  // A store upgraded from an old version holds chunks to their link by a foreign key.
  const bindChunksToLinks = () => {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'doc_mount_chunks'").get();
    db.exec('DROP TABLE doc_mount_chunks');
    db.exec(sql.replace(/\)\s*$/, ', FOREIGN KEY ("linkId") REFERENCES "doc_mount_file_links" ("id") ON DELETE CASCADE)'));
  };

  it('takes the text the job recorded for a picture with it', async () => {
    bindChunksToLinks();
    const buffered = await turn(async () => {
      await chunkAndInsertExtractedText({
        linkId: original, mountPointId: FOLDER, relativePath: 'a.md', extractedText: 'A lighthouse at dusk.', repos: mockContainer(),
      });
      await remove('a.md');
    });
    expect(buffered).toContain('docMountChunks.replaceForLink');
    expect(paths()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_chunks WHERE mountPointId = ?').get(FOLDER).n).toBe(0);
  });

  it('leaves the index at once, and an edit made before it costs the turn nothing', async () => {
    bindChunksToLinks();
    const buffered = await turn(async () => {
      await writeDocument(at('a.md'), 'Edited before it went.\n');
      await remove('a.md');
      expect(paths()).toEqual([]);
    });
    expect(buffered).not.toContain('docMountChunks.replaceForLink');
    expect(paths()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_chunks WHERE mountPointId = ?').get(FOLDER).n).toBe(0);
  });
});

describe('an upload the turn deleted, whose bytes the folder-backed store keeps in the database', () => {
  let upload: string;
  beforeEach(async () => {
    const data = Buffer.from('The chart as it was uploaded.\n');
    ({ link: { id: upload } } = await mockRepos.docMountFileLinks.linkBlobContent({
      mountPointId: FOLDER, relativePath: 'u.md', fileName: 'u.md', folderId: null, description: 'Uploaded',
      originalFileName: 'u.md', originalMimeType: 'text/markdown', storedMimeType: 'text/markdown',
      data, sha256: createHash('sha256').update(data).digest('hex'),
    }));
  });

  it.each([['before the commit', true], ['never', false]])('leaves its path to a new file, the watcher passing %s (#1131)', async (_when, passes) => {
    const buffered = await turn(async () => {
      await remove('u.md');
      expect(paths()).toEqual(['a.md']);
      await write('u.md', NEW_TEXT);
    }, async () => { if (passes) await watcher('a.md', 'u.md'); });

    expect(buffered).not.toContain('docMountFileLinks.deleteWithGC');
    expect(paths()).toEqual(['a.md', 'u.md']);
    expect(textOf('u.md')).toBe(NEW_TEXT.trim());
    expect(rows().find(r => r.relativePath === 'u.md')?.id).not.toBe(upload);
  });

  it('stays, and the turn is told, when it is not what a move had read, or has gone (S8.P2)', async () => {
    const { fileId, descriptionUpdatedAt } = await mockRepos.docMountFileLinks.findByIdWithContent(upload);
    const removal = {
      kind: 'upload-removed' as const, linkId: upload, file: { mountPointId: FOLDER, relativePath: 'u.md' }, onlyIf: { fileId, descriptionUpdatedAt },
    };
    const answers: unknown[] = [];
    await turn(async () => {
      answers.push(await changeFolderStoreIndex({ ...removal, onlyIf: { fileId: randomUUID(), descriptionUpdatedAt } }));
      expect(paths()).toContain('u.md');
      answers.push(await changeFolderStoreIndex(removal));
      answers.push(await changeFolderStoreIndex(removal));
    });
    expect(answers).toEqual(['changed', undefined, 'changed']);
    expect(paths()).toEqual(['a.md']);
  });

  it('leaves its path to a moved file, which keeps its entry and caption (#1131)', async () => {
    await turn(async () => {
      await remove('u.md');
      await move('a.md', 'u.md');
    }, () => watcher('a.md', 'u.md'));
    expect(paths()).toEqual(['u.md']);
    expectOriginalAt('u.md');
  });
});

describe('the watcher indexing a moved file before the move reaches the index', () => {
  const moved = { kind: 'file-moved' as const, from: { mountPointId: '', relativePath: 'a.md' }, to: { mountPointId: '', relativePath: 'b.md' } };
  const follow = () => changeFolderStoreIndex({
    ...moved, linkId: original, from: { ...moved.from, mountPointId: FOLDER }, to: { ...moved.to, mountPointId: FOLDER },
  });
  const onDisk = () => fs.rename(path.join(dir, 'a.md'), path.join(dir, 'b.md'));
  beforeEach(() => turn(async () => undefined));

  it('gives way to the entry with the history', async () => {
    await onDisk();
    await watcher('b.md');
    await follow();
    expect(paths()).toEqual(['b.md']);
    expectOriginalAt('b.md');
  });

  it('is left as it is when the old entry has gone', async () => {
    await onDisk();
    await watcher('b.md', 'a.md');
    await follow();
    expect(paths()).toEqual(['b.md']);
    expect(textOf('b.md')).toBe(OLD_TEXT.trim());
  });
});

describe('a folder the turn moved or deleted in a folder-backed store', () => {
  beforeEach(async () => {
    await fs.mkdir(path.join(dir, 'Notes/Deep'), { recursive: true });
    await fs.writeFile(path.join(dir, 'Notes/Deep/x.md'), 'The deep one.\n');
    await fs.rename(path.join(dir, 'a.md'), path.join(dir, 'Notes/a.md'));
    await changeFolderStoreIndex({
      kind: 'file-moved', linkId: original,
      from: { mountPointId: FOLDER, relativePath: 'a.md' }, to: { mountPointId: FOLDER, relativePath: 'Notes/a.md' },
    });
    await watcher('Notes/Deep/x.md');
  });

  const moveNotes = () => moveFolder({ mountPointId: FOLDER, fromPath: 'Notes', toPath: 'Archive' });

  it('takes its files along at once, a new file at an old path being another', async () => {
    const buffered = await turn(async () => {
      await moveNotes();
      await write('Notes/a.md', NEW_TEXT);
    }, () => watcher('Notes/a.md', 'Archive/a.md', 'Archive/Deep/x.md'));

    expect(buffered).not.toContain('docMountFolders.update');
    expect(paths()).toEqual(['Archive/Deep/x.md', 'Archive/a.md', 'Notes/a.md']);
    expectOriginalAt('Archive/a.md');
    expect(textOf('Notes/a.md')).toBe(NEW_TEXT.trim());
    expect(folderRows()).toEqual(['Archive', 'Archive/Deep', 'Notes']);
  });

  it('joins a row already at its new path', async () => {
    await mockRepos.docMountFolders.create({ mountPointId: FOLDER, parentId: null, name: 'Archive', path: 'Archive' });
    await turn(async () => { await moveNotes(); });
    expect(paths()).toEqual(['Archive/Deep/x.md', 'Archive/a.md']);
    expectOriginalAt('Archive/a.md');
    expect(folderRows()).toEqual(['Archive', 'Archive/Deep']);
  });

  it('is filed under a row of its own when a file is written in it again after it was deleted', async () => {
    await turn(async () => {
      await remove('Notes/Deep/x.md');
      await deleteFolder({ mountPointId: FOLDER, relativePath: 'Notes/Deep' });
      expect(folderRows()).toEqual(['Notes']);
      await write('Notes/Deep/x.md', NEW_TEXT);
    }, () => watcher('Notes/Deep/x.md'));
    expect(folderRows()).toEqual(['Notes', 'Notes/Deep']);
    expect(db.prepare(
      'SELECT COUNT(*) AS n FROM doc_mount_file_links l LEFT JOIN doc_mount_folders f ON f.id = l.folderId WHERE l.folderId IS NOT NULL AND f.id IS NULL',
    ).get().n).toBe(0);
  });
});
