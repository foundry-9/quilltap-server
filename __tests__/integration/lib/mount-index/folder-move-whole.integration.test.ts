/**
 * A folder that is moved inside a database store moves whole or not at all
 * (S8.P11, L166): its row, the folders and files below it, and the folders made
 * for its new place. It was one write for each, so a write that failed left the
 * folder at its new path and the files after it at their old ones.
 *
 * A real instance. A trigger makes one chosen write fail.
 */

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

// Runs after a move has been looked at and before it is made, for a folder of
// the Inventory: the moment for another window to write.
let mockMeanwhile: (() => Promise<unknown>) | null = null;
jest.mock('@/lib/inventory/title-lint-documents', () => {
  const actual = jest.requireActual('@/lib/inventory/title-lint-documents');
  return {
    ...actual,
    lintInventoryDocumentChange: jest.fn(async (change: { kind: string }) => {
      const after = await actual.lintInventoryDocumentChange(change);
      const meanwhile = change.kind === 'move-folder' ? mockMeanwhile : null;
      mockMeanwhile = null;
      await meanwhile?.();
      return after;
    }),
  };
});

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRepositories } from '@/lib/repositories/factory';
import { moveDatabaseFolder, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { onDocumentMoved } from '@/lib/mount-index/db-store-events';
import { copyFile, linkFile } from '@/lib/mount-index/file-ops';
import { createFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { renameFolderInMount } from '@/lib/wardrobe/vault-writes';

jest.setTimeout(60_000);

let instance: RealInstance;
let store: string;
let counter = 0;

const index = () => getRawMountIndexDatabase()!;
const put = (relativePath: string, text = relativePath) =>
  storeMountFile({ mountPointId: store, relativePath, data: Buffer.from(text), enqueueEmbedding: false, extractText: false });
const rows = <T>(sql: string): T[] => index().prepare(sql).all(store) as T[];
const files = () => rows<{ relativePath: string }>('SELECT relativePath FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY relativePath').map((l) => l.relativePath);
const folders = () => rows<{ path: string }>('SELECT path FROM doc_mount_folders WHERE mountPointId = ? ORDER BY path').map((f) => f.path);
const linkAt = async (relativePath: string) => (await getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath))!;
/** Everything the databases hold of the stores, and the documents that are open. */
const everything = (): Record<string, unknown[]> => ({
  ...Object.fromEntries([
    'doc_mount_folders', 'doc_mount_file_links', 'doc_mount_files', 'doc_mount_documents', 'doc_mount_blobs', 'doc_mount_chunks', 'doc_mount_link_meta',
  ].map((table) => [table, index().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()])),
  open: getRawDatabase()!.prepare('SELECT * FROM chat_documents ORDER BY id').all(),
});
/** Each file is filed in the folder that its path names, and each folder in the one above it. */
const expectSound = () => {
  const at = new Map(rows<{ id: string; path: string; parentId: string | null; name: string }>('SELECT * FROM doc_mount_folders WHERE mountPointId = ?').map((f) => [f.id, f]));
  const above = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')).toLowerCase() : undefined);
  for (const folder of at.values()) {
    expect(folder.path.endsWith(folder.name)).toBe(true);
    expect(at.get(folder.parentId ?? '')?.path.toLowerCase()).toBe(above(folder.path));
  }
  for (const link of rows<{ relativePath: string; folderId: string | null; fileName: string }>('SELECT * FROM doc_mount_file_links WHERE mountPointId = ?')) {
    expect(at.get(link.folderId ?? '')?.path.toLowerCase()).toBe(above(link.relativePath));
    expect(link.relativePath.endsWith(link.fileName)).toBe(true);
  }
};
/** Run `work` while the write that gives a file this path fails. */
async function whileItCannotMoveTo(relativePath: string, work: () => Promise<unknown>): Promise<unknown> {
  index().exec(`CREATE TRIGGER refuse_move BEFORE UPDATE OF relativePath ON doc_mount_file_links
    WHEN NEW.relativePath = '${relativePath}' BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`);
  try {
    return await work();
  } finally {
    index().exec('DROP TRIGGER refuse_move');
  }
}
/** The refusal, and nothing has changed. */
async function refused(work: () => Promise<unknown>, error: object) {
  const before = everything();
  await expect(work()).rejects.toMatchObject(error);
  expect(everything()).toEqual(before);
}

beforeAll(async () => {
  instance = await startRealInstance('folder-move-whole', { template: true });
  const { users } = getRepositories();
  if (!(await users.findById(SINGLE_USER_ID))) await users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  store = (await getRepositories().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
});

describe('when the third file cannot be moved', () => {
  const DISK_FULL = { message: 'the disk is full' };
  beforeEach(async () => {
    for (const name of ['a.md', 'b.md', 'c.md', 'Deep/d.md']) await writeDatabaseDocument(store, `Lore/${name}`, `Text of ${name}.\n`);
    await put('Lore/map.pdf');
    const { docMountFileLinks, chatDocuments } = getRepositories();
    await docMountFileLinks.update((await linkAt('Lore/map.pdf')).id, { description: 'The coast', extractedText: 'North is up.' } as never);
    await copyFile({ sourceMountPointId: store, sourcePath: 'Lore/a.md', destMountPointId: store, destPath: 'Lore/copy.md' });
    await linkFile({ sourceMountPointId: store, sourcePath: 'Lore/b.md', destMountPointId: store, destPath: 'elsewhere.md' });
    await chatDocuments.openDocument(randomUUID(), { filePath: 'Lore/a.md', scope: 'document_store', mountPoint: `Shelf ${counter}`, displayTitle: 'a.md' });
    expect(everything().doc_mount_chunks).not.toEqual([]);
    expectSound();
  });

  it('the folder and all that is below it stay as they were, and no folder is made', async () => {
    await refused(() => whileItCannotMoveTo('Old/Lore/c.md', () => moveDatabaseFolder(store, 'Lore', 'Old/Lore')), DISK_FULL);
    // Tried again, it moves.
    await moveDatabaseFolder(store, 'Lore', 'Old/Lore');
    expect(folders()).toEqual(['Old', 'Old/Lore', 'Old/Lore/Deep']);
    expect(files()).toEqual(['Old/Lore/Deep/d.md', 'Old/Lore/a.md', 'Old/Lore/b.md', 'Old/Lore/c.md', 'Old/Lore/copy.md', 'Old/Lore/map.pdf', 'elsewhere.md']);
    expect(await linkAt('Old/Lore/map.pdf')).toMatchObject({ description: 'The coast', extractedText: 'North is up.' });
    expectSound();
  });

  it('nobody is told that anything moved', async () => {
    const told = jest.fn();
    const stop = onDocumentMoved(told);
    try {
      await expect(whileItCannotMoveTo('Canon/c.md', () => moveDatabaseFolder(store, 'Lore', 'Canon'))).rejects.toMatchObject(DISK_FULL);
      expect(told).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('by the store browser', async () => {
    await refused(() => whileItCannotMoveTo('Canon/c.md', () => moveFolder({ mountPointId: store, fromPath: 'Lore', toPath: 'Canon' })), DISK_FULL);
  });

  it("by a character's tool, which answers a failure", async () => {
    const before = everything();
    const context = { userId: SINGLE_USER_ID, chatId: '', operatorOverride: true } as unknown as Parameters<typeof executeDocEditTool>[2];
    const input = { scope: 'document_store', mount_point: `Shelf ${counter}`, path: 'Lore', new_path: 'Canon' };
    expect(await whileItCannotMoveTo('Canon/c.md', () => executeDocEditTool('doc_move_folder', input, context))).toMatchObject({ success: false });
    expect(everything()).toEqual(before);
  });

  it('by the rename of an item folder', async () => {
    await put('Wardrobe/Formal/coat.png');
    await put('Wardrobe/Formal/hat.png');
    const mount = { mountPointId: store, scope: 'shared', characterId: null } as unknown as Parameters<typeof renameFolderInMount>[0];
    await refused(() => whileItCannotMoveTo('Wardrobe/Evening/hat.png', () => renameFolderInMount(mount, 'Formal', 'Evening')), DISK_FULL);
  });
});

it('a listing that cannot be read throws, and nothing moves', async () => {
  await writeDatabaseDocument(store, 'Lore/Deep/tide.md', 'High at six.');
  // Every read of the store's files and folders, but for the one that finds or makes the new parent.
  const listing = (sql: string, args: unknown[]) =>
    /FROM "?doc_mount_(?:file_links|folders)"?/.test(sql) && args.flat().includes(store) && !/ORDER BY \(path = \?\)/.test(sql);
  const { hits } = await whileReadsFail(index(), listing, () => moveDatabaseFolder(store, 'Lore', 'Old/Lore'), Number.POSITIVE_INFINITY);
  await moveDatabaseFolder(store, 'Old/Lore', 'Lore');
  expect(hits).toBeGreaterThan(1);
  for (let nth = 1; nth <= hits; nth++) {
    index().prepare("DELETE FROM doc_mount_folders WHERE mountPointId = ? AND path = 'Old'").run(store);
    const before = everything();
    const outcome = await whileReadsFail(index(), listing, () => moveDatabaseFolder(store, 'Lore', 'Old/Lore'), nth);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    expect(everything()).toEqual(before);
  }
});

it('5,000 files move with one listing, and nothing is read for each of them', async () => {
  const COUNT = 5_000;
  await writeDatabaseDocument(store, 'Lore/Deep/Deeper/first.md', '# First\n');
  const { id, folderId } = await linkAt('Lore/Deep/Deeper/first.md');
  const columns = (index().prepare('PRAGMA table_info(doc_mount_file_links)').all() as Array<{ name: string }>).map((c) => c.name);
  const own: Record<string, string> = { id: "id || '-' || n", relativePath: "'Lore/Deep/Deeper/' || n || '.md'", fileName: "n || '.md'" };
  index().prepare(`WITH RECURSIVE k(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM k WHERE n < ${COUNT - 1})
    INSERT INTO doc_mount_file_links (${columns.map((c) => `"${c}"`).join(', ')})
    SELECT ${columns.map((c) => own[c] ?? `"${c}"`).join(', ')} FROM k, doc_mount_file_links WHERE id = ?`).run(id);
  expect(files()).toHaveLength(COUNT);

  const reads: string[] = [];
  const db = index();
  const real = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = real(sql) as unknown as Record<string, unknown>;
    for (const method of ['get', 'all'] as const) {
      const run = (statement[method] as (...args: unknown[]) => unknown).bind(statement);
      statement[method] = (...args: unknown[]) => { reads.push(sql); return run(...args); };
    }
    return statement;
  }) as unknown as typeof db.prepare;
  try {
    await moveDatabaseFolder(store, 'Lore', 'Old/Lore');
  } finally {
    delete (db as { prepare?: unknown }).prepare;
  }

  expect(files().every((at) => at.startsWith('Old/Lore/Deep/Deeper/'))).toBe(true);
  expect(files()).toHaveLength(COUNT);
  expect((await linkAt('Old/Lore/Deep/Deeper/4999.md')).folderId).toBe(folderId);
  expect(reads.length).toBeLessThan(40);
  // The others ask for the one link at a path.
  const lists = reads.filter((sql) => /FROM doc_mount_file_links/.test(sql) && !/l\.relativePath = \? COLLATE NOCASE\s*$/.test(sql));
  expect(lists).toHaveLength(1);
});

describe('what may move, and where', () => {
  it('folders several levels deep keep their ids, and a file whose folder has no row gets one', async () => {
    await put('Lore/One/Two/Three/a.pdf');
    await createFolder({ mountPointId: store, relativePath: 'Lore/One/Empty' });
    await put('Lore/Lost/b.pdf');
    const ids = new Map(rows<{ id: string; path: string }>('SELECT id, path FROM doc_mount_folders WHERE mountPointId = ?').map((f) => [f.path, f.id]));
    index().prepare("DELETE FROM doc_mount_folders WHERE mountPointId = ? AND path = 'Lore/Lost'").run(store);

    await moveDatabaseFolder(store, 'Lore', 'Old/Books/Canon');

    expect(folders()).toEqual(['Old', 'Old/Books', 'Old/Books/Canon', 'Old/Books/Canon/Lost', 'Old/Books/Canon/One', 'Old/Books/Canon/One/Empty', 'Old/Books/Canon/One/Two', 'Old/Books/Canon/One/Two/Three']);
    expect(files()).toEqual(['Old/Books/Canon/Lost/b.pdf', 'Old/Books/Canon/One/Two/Three/a.pdf']);
    expect((await linkAt('Old/Books/Canon/One/Two/Three/a.pdf')).folderId).toBe(ids.get('Lore/One/Two/Three'));
    expectSound();
  });

  it('an empty folder', async () => {
    await createFolder({ mountPointId: store, relativePath: 'Lore' });
    await moveDatabaseFolder(store, 'Lore', 'Old/Lore');
    expect(folders()).toEqual(['Old', 'Old/Lore']);
    expectSound();
  });

  it('a change of the letter case alone, also of what is filed in another case', async () => {
    await put('Lore/Deep/a.pdf');
    index().prepare("UPDATE doc_mount_file_links SET relativePath = 'LORE/Deep/a.pdf' WHERE mountPointId = ?").run(store);
    await moveDatabaseFolder(store, 'Lore', 'lore');
    expect(folders()).toEqual(['lore', 'lore/Deep']);
    expect(files()).toEqual(['lore/Deep/a.pdf']);
    expectSound();
  });

  it('to a name that begins with its own, and what else begins so stays', async () => {
    for (const at of ['Lore/a.pdf', 'Lore/Deep/b.pdf', 'Lore2/c.pdf', 'Lore.md']) await put(at);
    await moveDatabaseFolder(store, 'Lore', 'Lore-old');
    expect(files()).toEqual(['Lore-old/Deep/b.pdf', 'Lore-old/a.pdf', 'Lore.md', 'Lore2/c.pdf']);
    expect(folders()).toEqual(['Lore-old', 'Lore-old/Deep', 'Lore2']);
    expectSound();
  });

  it('a folder whose name merely starts the same, or has a wildcard in it, takes nothing along', async () => {
    for (const at of ['Lo_e/a.pdf', 'Lore/b.pdf', 'Lo_e 2/c.pdf', 'Lo%/d.pdf']) await put(at);
    await moveDatabaseFolder(store, 'Lo_e', 'Old');
    await moveDatabaseFolder(store, 'Lo%', 'Older');
    expect(files()).toEqual(['Lo_e 2/c.pdf', 'Lore/b.pdf', 'Old/a.pdf', 'Older/d.pdf']);
    expectSound();
  });

  it('to the path of the folder above it, which has no row, also where a name repeats', async () => {
    for (const at of ['A/B/x.pdf', 'A/B/B/x.pdf', 'A/B/B/B/x.pdf']) await put(at);
    index().prepare("DELETE FROM doc_mount_folders WHERE mountPointId = ? AND path = 'A'").run(store);
    await moveDatabaseFolder(store, 'A/B', 'A');
    expect(files()).toEqual(['A/B/B/x.pdf', 'A/B/x.pdf', 'A/x.pdf']);
    expect(folders()).toEqual(['A', 'A/B', 'A/B/B']);
    expectSound();
  });

  it.each([
    ['a folder that is not there', 'Missing', 'New', { code: 'NOT_FOUND' }],
    ['the root of the store', 'Lore', '/', { code: 'INVALID' }],
    ['itself', 'Lore', 'lore/archive/deeper', { code: 'INVALID' }],
    ['another folder', 'Lore', 'songs', { code: 'CONFLICT' }],
  ])('nothing, to or from %s', async (_what, from, to, error) => {
    await put('Lore/a.pdf');
    await put('Songs/b.pdf');
    await refused(() => moveDatabaseFolder(store, from, to), { name: 'DatabaseStoreError', ...error });
  });

  it('to a folder that has files and no row, and the two are one', async () => {
    await put('Lore/a.pdf');
    await put('Canon/b.pdf');
    index().prepare("DELETE FROM doc_mount_folders WHERE mountPointId = ? AND path = 'Canon'").run(store);
    await moveDatabaseFolder(store, 'Lore', 'Canon');
    expect(files()).toEqual(['Canon/a.pdf', 'Canon/b.pdf']);
  });
});

describe('a destination that holds one of the names already, in a folder with no row', () => {
  /** Files there, and no row for the folder itself. */
  const arrange = async (...there: string[]) => {
    for (const at of there) await put(at, `there: ${at}`);
    index().prepare("DELETE FROM doc_mount_folders WHERE mountPointId = ? AND path = 'Canon'").run(store);
  };
  beforeEach(async () => {
    await put('Lore/a.pdf');
    await put('Lore/z.pdf');
    await put('Lore/Deep/b.pdf');
  });

  it.each([
    ['a file at the path of a file', 'Canon/Z.PDF', { code: 'CONFLICT' }],
    ['a folder at the path of a folder', 'Canon/deep/c.pdf', { code: 'CONFLICT' }],
    ['a file at the path of a folder', 'Canon/deep', { code: 'PATH_TAKEN', noRoom: 'file-there' }],
    ['a folder at the path of a file', 'Canon/z.pdf/c.pdf', { code: 'PATH_TAKEN', noRoom: 'folder-there' }],
  ])('%s is refused, and nothing moves', async (_what, there, error) => {
    await arrange(there);
    await refused(() => moveDatabaseFolder(store, 'Lore', 'Canon'), { name: 'DatabaseStoreError', ...error });
  });
});

describe('what comes to the destination between the look and the move', () => {
  beforeEach(async () => {
    await put('Inventory/Trunk/a.pdf');
    await put('Inventory/Trunk/b.pdf');
  });
  /** The move, with `arrives` in between; what arrived is all that has changed. */
  const race = async (arrives: () => Promise<unknown>, error: object) => {
    let after: ReturnType<typeof everything> | null = null;
    mockMeanwhile = async () => { await arrives(); after = everything(); };
    await expect(moveDatabaseFolder(store, 'Inventory/Trunk', 'Inventory/Chest')).rejects.toMatchObject({ name: 'DatabaseStoreError', ...error });
    expect(after).not.toBeNull();
    expect(everything()).toEqual(after);
  };

  it('a file at its path', async () => {
    await race(() => put('Inventory/Chest'), { code: 'PATH_TAKEN', noRoom: 'file-there' });
  });

  it('a folder at its path', async () => {
    await race(() => ensureFolderPath(store, 'Inventory/chest'), { code: 'CONFLICT' });
  });

  it('and the folder itself has gone', async () => {
    await race(() => moveDatabaseFolder(store, 'Inventory/Trunk', 'Attic'), { code: 'NOT_FOUND' });
  });
});

it('a step after the move that fails does not report the move as failed, and the others are told', async () => {
  await writeDatabaseDocument(store, 'Lore/a.md', 'a');
  await writeDatabaseDocument(store, 'Lore/b.md', 'b');
  await put('Lore/map.zip');
  const told: string[] = [];
  const stop = onDocumentMoved((event) => {
    told.push(`${event.fromRelativePath} > ${event.toRelativePath}`);
    throw new Error('the listener is broken');
  });
  try {
    await moveDatabaseFolder(store, 'Lore', 'Canon');
  } finally {
    stop();
  }
  expect(files()).toEqual(['Canon/a.md', 'Canon/b.md', 'Canon/map.zip']);
  expect(told.sort()).toEqual(['Lore/a.md > Canon/a.md', 'Lore/b.md > Canon/b.md']);
});
