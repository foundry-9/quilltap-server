/**
 * A Markdown file that says `character_read: false` is closed under every name it
 * has, and stays closed when it loses the Markdown one:
 *
 *  - a hard link of it is closed though the store's patterns leave the Markdown
 *    name, or the other one, out of the index;
 *  - a hard link taken away from its Markdown name (converted, moved, copied) stays
 *    closed over saves until its text no longer asks for it;
 *  - `Disguises/letter.md` that leaves the folder as `letter.txt` is closed by its
 *    own text, whatever the folder closed.
 */

// An imported library file goes through it.
jest.unmock('@/lib/file-storage/user-uploads-bridge');

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

// Counted, not replaced.
jest.mock('@/lib/files/walk', () => {
  const real = jest.requireActual('@/lib/files/walk');
  return { ...real, walkTree: jest.fn(real.walkTree) };
});

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { letStrayRefreshLand, until } from '../../helpers/background-work';
import { getRepositories } from '@/lib/repositories/factory';
import { keepRenamedFilesClosed, processMountFile, removeMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
import { copyFile, deleteFile, moveFile } from '@/lib/mount-index/file-ops';
import { moveFolder } from '@/lib/mount-index/folder-ops';
import { convertStoreToDatabase } from '@/lib/mount-index/store-admin';
import { adoptDiskAsSource, writeStoreToDirectory } from '@/lib/mount-index/conversion';
import { syncMountPoint } from '@/lib/mount-index/sync';
import { markdownNameOnDisk } from '@/lib/mount-index/names-on-disk';
import { fileWithOneName, forgetFreedFile } from '@/lib/mount-index/hard-link-names';
import { changeFolderStoreIndex } from '@/lib/mount-index/folder-store-index';
import { policyOfFileChangedSince, policyOfUnindexedFile } from '@/lib/mount-index/unindexed-file-policy';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { walkTree } from '@/lib/files/walk';
import { createCache } from '@/lib/utils/cache';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';

let instance: RealInstance;
let store: string;
let root: string;
const made: Array<{ id: string; root: string }> = [];

const OPEN = { read: true, write: true, embed: true };
const CLOSED = { read: false, write: false, embed: false };
const text = (flags: string, body = 'The harbormaster lied.') => `---\n${flags}\n---\n# Keeper\n\n${body}`;
const closing = text('character_read: false');
const calm = text('mood: calm');

const links = () => getRepositories().docMountFileLinks;
const entryAt = async (relativePath: string) => (await links().findByMountPointAndPath(store, relativePath))!;
const mount = async (id = store) => (await getRepositories().docMountPoints.findById(id))!;
const scan = async (id = store) => scanMountPoint(await mount(id));
const at = (relativePath: string) => path.join(root, relativePath);
const flagsAt = async (relativePath: string, id = store) => {
  const link = await links().findByMountPointAndPath(id, relativePath);
  return link && { read: link.allowCharacterRead, write: link.allowCharacterWrite, embed: link.allowEmbed };
};
const isOpenAt = async (relativePath: string, id = store) => {
  const flags = await flagsAt(relativePath, id);
  return !!flags && flags.read && flags.write && flags.embed;
};
const put = async (relativePath: string, content: string) => {
  await fs.mkdir(path.dirname(at(relativePath)), { recursive: true });
  await fs.writeFile(at(relativePath), content);
};

async function openStore(mountType: 'database' | 'filesystem', patterns: { includePatterns?: string[]; excludePatterns?: string[] } = {}) {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hard-link-closure-')));
  const { id } = await getRepositories().docMountPoints.create({
    name: `Chart Room ${made.length + 1}`, basePath: mountType === 'database' ? '' : folder, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...patterns,
  } as never);
  made.push({ id, root: folder });
  return { id, root: folder };
}

const useTool = async (name: string, input: object, operator = false) => await executeDocEditTool(
  name as never,
  { mount_point: store, ...input } as never,
  (operator ? { userId: 'user-1', operatorOverride: true } : {
    userId: 'user-1', characterId: 'char-odalys',
    mountPool: {
      characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [],
      projectMountPointIds: made.map((one) => one.id), globalMountPointId: null,
    },
  }) as never,
) as { success: boolean; error?: string; result?: { files?: Array<{ path: string }>; matches?: Array<{ path: string }> } };
const listed = async () => (await useTool('doc_list_files', {})).result!.files!.map((file) => file.path).sort();
const found = async (query: string) => (await useTool('doc_grep', { query })).result!.matches!.map((match) => match.path).sort();
const save = (relativePath: string, content: string, id = store) =>
  useTool('doc_write_file', { mount_point: id, path: relativePath, content }, true);

beforeAll(async () => {
  instance = await startRealInstance('hard-link-closure');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

afterEach(async () => {
  jest.mocked(enqueueEmbeddingJobsForMountPoint).mockClear();
  for (const { id, root: folder } of made.splice(0)) {
    for (const link of await links().findByMountPointId(id)) await links().deleteWithGC(link.id);
    await getRepositories().docMountPoints.delete(id);
    await fs.rm(folder, { recursive: true, force: true });
  }
});

(process.platform === 'win32' ? describe.skip : describe)('a hard link of a closed Markdown file', () => {
  it.each([
    ['its Markdown name', { excludePatterns: ['*.md'] }],
    ['the folder of its Markdown name', { excludePatterns: ['Private'] }],
    ['the link itself', { includePatterns: ['*.md'] }],
    ['both names', { includePatterns: ['*.json'] }],
  ])('is closed to every tool where the store leaves %s out of the index', async (_what, patterns) => {
    ({ id: store, root } = await openStore('filesystem', patterns));
    await put('Private/notes.md', closing);
    await fs.link(at('Private/notes.md'), at('notes.txt'));
    await put('same.txt', closing); // the same text, and no other name
    for (const _when of ['before a scan', 'after it']) {
      expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: false, error: 'File not found: notes.txt' });
      expect(await useTool('doc_read_file', { path: 'same.txt' })).toMatchObject({ success: true });
      expect(await listed()).not.toContain('notes.txt');
      expect(await found('lied')).toEqual(['same.txt']);
      await scan();
    }
    expect([null, CLOSED]).toContainEqual(await flagsAt('notes.txt'));
  });

  it('is closed as soon as the link is made, though no byte of the indexed file changed, and by the next scan', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['*.md'] }));
    await put('notes.txt', closing);
    await scan();
    expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: true });
    await fs.link(at('notes.txt'), at('notes.md'));
    expect(await flagsAt('notes.txt')).toEqual(OPEN);
    expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: false, error: 'File not found: notes.txt' });
    expect(await listed()).not.toContain('notes.txt');
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
  });

  it('stays as open as its own name leaves it when its other names are not Markdown, or are outside the stores', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    const { root: outside } = await openStore('filesystem');
    await getRepositories().docMountPoints.delete(made[1].id); // a folder that is no store
    await put('backed-up.txt', closing);
    await fs.link(at('backed-up.txt'), path.join(outside, 'backed-up.md'));
    await put('twin.txt', closing);
    await fs.link(at('twin.txt'), at('twin2.txt'));
    await scan();
    expect(await listed()).toEqual(['backed-up.txt', 'twin.txt', 'twin2.txt']);
    expect(await useTool('doc_read_file', { path: 'backed-up.txt' })).toMatchObject({ success: true });
  });

  it('is looked for by one walk of the store, kept until a name of the file is made or removed', async () => {
    const { root: folder } = await openStore('filesystem');
    for (const name of ['a.txt', 'b.txt']) {
      await fs.writeFile(path.join(folder, name), closing);
      await fs.link(path.join(folder, name), path.join(folder, `${name}.bak`));
    }
    const walked = jest.mocked(walkTree);
    walked.mockClear();
    const ask = (name: string) => markdownNameOnDisk(path.join(folder, name), [folder]);
    for (let i = 0; i < 5; i += 1) expect(await ask('a.txt')).toBe('no');
    expect(walked).toHaveBeenCalledTimes(1);
    // Two asked at once join or follow each other, and both are answered.
    expect(await Promise.all([ask('a.txt'), ask('b.txt'), ask('b.txt')])).toEqual(['no', 'no', 'no']);
    const before = walked.mock.calls.length;
    await fs.rename(path.join(folder, 'a.txt.bak'), path.join(folder, 'a.md'));
    expect(await ask('a.txt')).toBe('yes');
    expect(walked.mock.calls.length).toBe(before + 1);
    await fs.rm(path.join(folder, 'a.md'));
    expect(await ask('a.txt')).toBe('no');
    expect(await ask('gone.txt')).toBe('no');
  });

  it('is closed where a folder that may hold its Markdown name cannot be read, or the file itself cannot', async () => {
    if (process.getuid?.() === 0) return; // root reads everything
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['Private'] }));
    await put('Private/notes.md', closing);
    await fs.link(at('Private/notes.md'), at('notes.txt'));
    await put('locked.txt', closing);
    await fs.link(at('locked.txt'), at('locked2.txt'));
    await fs.chmod(at('Private'), 0o000);
    await fs.chmod(at('locked.txt'), 0o000);
    try {
      expect(await policyOfUnindexedFile(await mount(), 'notes.txt')).toMatchObject({ characterRead: false });
      expect(await policyOfUnindexedFile(await mount(), 'locked.txt')).toMatchObject({ characterRead: false });
      expect(await policyOfFileChangedSince(await mount(), {
        relativePath: 'locked.txt', source: 'filesystem', lastModified: (await fs.stat(at('locked.txt'))).mtime.toISOString(), linkGroupId: null,
      })).toMatchObject({ characterRead: false });
    } finally {
      await fs.chmod(at('Private'), 0o700);
      await fs.chmod(at('locked.txt'), 0o600);
    }
  });

  it('is found in a third store when two of the stores have one folder between them', async () => {
    const outer = await openStore('filesystem');
    const elsewhere = await openStore('filesystem');
    await fs.mkdir(path.join(outer.root, 'sub'));
    await fs.writeFile(path.join(elsewhere.root, 'notes.md'), closing);
    await fs.link(path.join(elsewhere.root, 'notes.md'), path.join(outer.root, 'sub/notes.txt'));
    const file = path.join(outer.root, 'sub/notes.txt');
    // Nested either way round, and the same folder twice.
    for (const stores of [[outer.root, path.join(outer.root, 'sub')], [path.join(outer.root, 'sub'), outer.root], [outer.root, outer.root]]) {
      expect(await markdownNameOnDisk(file, [...stores, elsewhere.root])).toBe('yes');
    }
  });

  it('is found when the folder of its Markdown name is moved into the store, or renamed there, after a walk', async () => {
    const { root: folder } = await openStore('filesystem');
    const { root: outside } = await openStore('filesystem');
    await fs.mkdir(path.join(outside, 'deep/Drafts'), { recursive: true });
    await fs.mkdir(path.join(folder, 'Shelf/Lower'), { recursive: true });
    await fs.writeFile(path.join(outside, 'deep/Drafts/notes.md'), closing);
    await fs.link(path.join(outside, 'deep/Drafts/notes.md'), path.join(folder, 'notes.txt'));
    const ask = () => markdownNameOnDisk(path.join(folder, 'notes.txt'), [folder]);
    const aSecondLater = () => new Promise((done) => setTimeout(done, 1_100));
    expect(await ask()).toBe('no');
    // Files that come and go in the store's folders do not send it round again.
    await aSecondLater();
    const walked = jest.mocked(walkTree);
    walked.mockClear();
    await fs.writeFile(path.join(folder, 'Shelf/other.md'), calm);
    expect(await ask()).toBe('no');
    expect(walked).not.toHaveBeenCalled();
    const { ctimeNs } = await fs.stat(path.join(folder, 'notes.txt'), { bigint: true });
    await fs.rename(path.join(outside, 'deep'), path.join(folder, 'Shelf/Lower/deep'));
    expect((await fs.stat(path.join(folder, 'notes.txt'), { bigint: true })).ctimeNs).toBe(ctimeNs);
    await aSecondLater();
    expect(await ask()).toBe('yes');
  });

  it('is not closed for good by a folder that could not be read for a while, and is not indexed open meanwhile', async () => {
    if (process.getuid?.() === 0) return;
    ({ id: store, root } = await openStore('filesystem'));
    const { root: outside } = await openStore('filesystem');
    await getRepositories().docMountPoints.delete(made[1].id);
    for (const name of ['known.txt', 'new.txt']) {
      if (name === 'new.txt') await scan();
      await put(name, closing);
      await fs.link(at(name), path.join(outside, name));
    }
    await put('Sealed/plain.txt', 'Nothing here.');
    await fs.chmod(at('Sealed'), 0o000);
    createCache('mount-index.names-on-disk').clear();
    try {
      expect((await scan()).errors.join()).toContain('new.txt');
      // For whoever asks now the two are closed; nothing says so for good.
      expect(await flagsAt('known.txt')).toEqual(OPEN);
      expect(await flagsAt('new.txt')).toBeNull();
      for (const name of ['known.txt', 'new.txt']) expect(await useTool('doc_read_file', { path: name })).toMatchObject({ success: false });
    } finally {
      await fs.chmod(at('Sealed'), 0o700);
    }
    createCache('mount-index.names-on-disk').clear(); // its minute is over
    await scan();
    for (const name of ['known.txt', 'new.txt']) {
      expect(await flagsAt(name)).toEqual(OPEN);
      expect(await useTool('doc_read_file', { path: name })).toMatchObject({ success: true });
    }
  });

  it('stays closed when it is moved to another disk before the scan that would have met its new link', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['*.md'] }));
    const inbox = await openStore('filesystem');
    await put('notes.txt', closing);
    await scan();
    await fs.link(at('notes.txt'), at('notes.md'));
    const link = jest.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('another device'), { code: 'EXDEV' }));
    try {
      await moveFile({ sourceMountPointId: store, sourcePath: 'notes.txt', destMountPointId: inbox.id, destPath: 'notes.txt' });
      expect(link).toHaveBeenCalled();
    } finally {
      link.mockRestore();
    }
    expect((await fs.stat(path.join(inbox.root, 'notes.txt'))).nlink).toBe(1);
    expect(await flagsAt('notes.txt', inbox.id)).toEqual(CLOSED);
  });

  it.each(['filesystem', 'database'] as const)('is closed before its text can be queued for embedding, copied or moved into a %s store', async (into) => {
    ({ id: store, root } = await openStore('filesystem'));
    const inbox = await openStore(into);
    const other = await openStore('database');
    for (const name of ['copied', 'moved', 'over']) await put(`${name}.md`, closing);
    await scan();
    const queued: unknown[] = [];
    jest.mocked(enqueueEmbeddingJobsForMountPoint).mockImplementation(async (id) => {
      for (const link of await links().findByMountPointId(id)) {
        if (id === inbox.id) queued.push({ path: link.relativePath, embed: link.allowEmbed });
      }
      return 0;
    });
    try {
      const to = (name: string, from = store) => ({ sourceMountPointId: from, sourcePath: `${name}.md`, destMountPointId: inbox.id, destPath: `${name}.txt` });
      await copyFile(to('copied'));
      await copyFile({ ...to('copied'), force: true });
      await moveFile(to('moved'));
      await moveFile({ ...to('over'), destMountPointId: other.id, destPath: 'over.md' });
      await moveFile(to('over', other.id));
    } finally {
      jest.mocked(enqueueEmbeddingJobsForMountPoint).mockImplementation(async () => 0);
    }
    expect(queued.length).toBeGreaterThan(0);
    expect(queued).not.toContainEqual(expect.objectContaining({ embed: true }));
    expect(await Promise.all(['copied.txt', 'moved.txt', 'over.txt'].map((name) => flagsAt(name, inbox.id)))).toEqual([CLOSED, CLOSED, CLOSED]);
  });

  it.each(['the scan', 'the folder watcher'])('stays closed when it, or its folder, is renamed by another program and %s finds it', async (finder) => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('a/notes.md', closing);
    await put('letter.md', closing);
    await scan();
    await copyFile({ sourceMountPointId: store, sourcePath: 'a/notes.md', destMountPointId: store, destPath: 'a/notes.txt' });
    await fs.rename(at('a'), at('b'));
    await fs.rename(at('letter.md'), at('letter.txt'));
    if (finder === 'the scan') await scan();
    else {
      // The old names are reported gone before the new ones are met.
      for (const gone of ['a/notes.md', 'a/notes.txt', 'letter.md']) await removeMountFile(store, await entryAt(gone));
      for (const met of ['b/notes.txt', 'letter.txt']) await processMountFile(await mount(), at(met), met);
    }
    expect([await flagsAt('b/notes.txt'), await flagsAt('letter.txt')]).toEqual([CLOSED, CLOSED]);
    expect(await useTool('doc_read_file', { path: 'b/notes.txt' })).toMatchObject({ success: false });
    // A second file with the same text is a file of its own.
    createCache('mount-index.closed-entries-gone').clear();
    await put('same.txt', closing);
    await scan();
    expect(await flagsAt('same.txt')).toEqual(OPEN);
  });

  it('stays closed under a name its store does not index, over scans, until its text opens it', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['Private'] }));
    for (const name of ['copied', 'moved', 'calm']) await put(`${name}.md`, name === 'calm' ? calm : closing);
    await scan();
    const within = (sourcePath: string, destPath: string) => ({ sourceMountPointId: store, sourcePath, destMountPointId: store, destPath });
    await copyFile(within('copied.md', 'Private/copied.txt'));
    await moveFile(within('moved.md', 'Private/moved.txt'));
    await copyFile(within('calm.md', 'Private/calm.txt'));
    for (const _when of ['before a scan', 'after it']) {
      for (const name of ['copied', 'moved']) {
        expect(await flagsAt(`Private/${name}.txt`)).toEqual(CLOSED);
        expect(await useTool('doc_read_file', { path: `Private/${name}.txt` })).toMatchObject({ success: false });
      }
      expect(await useTool('doc_read_file', { path: 'Private/calm.txt' })).toMatchObject({ success: true });
      await scan();
    }
    const link = (await links().findByMountPointAndPath(store, 'Private/copied.txt'))!;
    expect(link.chunkCount).toBe(0);
    await put('Private/copied.txt', calm);
    await fs.rm(at('Private/moved.txt'));
    await scan();
    expect([await flagsAt('Private/copied.txt'), await flagsAt('Private/moved.txt')]).toEqual([null, null]);
    expect(await useTool('doc_read_file', { path: 'Private/copied.txt' })).toMatchObject({ success: true });
  });

  it.each([
    ['in another store', async () => {
      const elsewhere = await openStore('filesystem');
      await fs.writeFile(path.join(elsewhere.root, 'notes.md'), closing);
      await fs.link(path.join(elsewhere.root, 'notes.md'), at('notes.txt'));
    }, {}],
    ['left behind, out of the index', async () => {
      await put('notes.md', closing);
      await fs.link(at('notes.md'), at('notes.txt'));
    }, { excludePatterns: ['*.md'] }],
  ])('stays closed over saves after a conversion with its Markdown name %s, until its text opens it', async (_where, make, patterns) => {
    ({ id: store, root } = await openStore('filesystem', patterns));
    await make();
    await put('plain.txt', closing);
    await scan();
    await convertStoreToDatabase(store);
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
    expect(await save('notes.txt', text('character_read: false', 'The harbormaster lied again.'))).toMatchObject({ success: true });
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
    expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: false, error: 'File not found: notes.txt' });
    // Uploaded over, too.
    await storeMountFile({
      mountPointId: store, relativePath: 'notes.txt', data: Buffer.from(closing), originalMimeType: 'text/plain',
      transcodeImages: false, enqueueEmbedding: false, treatNativeTextAsDocument: false, collisionStrategy: 'overwrite',
    });
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
    // Text that never had a Markdown name has no frontmatter.
    await save('plain.txt', `${closing} Again.`);
    expect(await flagsAt('plain.txt')).toEqual(OPEN);
    // The person opens it as they open a Markdown file.
    await save('notes.txt', text('character_write: false'));
    expect(await flagsAt('notes.txt')).toEqual({ read: true, write: false, embed: true });
    await save('notes.txt', calm);
    expect(await flagsAt('notes.txt')).toEqual(OPEN);
    // And then it is a text file like any other.
    await save('notes.txt', closing);
    expect(await flagsAt('notes.txt')).toEqual(OPEN);
  });

  it('stays closed over saves on disk after its Markdown name is deleted, and after the store goes back to a folder', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('notes.md', closing);
    await fs.link(at('notes.md'), at('notes.txt'));
    await scan();
    await fs.rm(at('notes.md'));
    await fs.writeFile(at('notes.txt'), `${closing} Again.`);
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);

    await convertStoreToDatabase(store);
    const target = path.join(root, 'out');
    await writeStoreToDirectory(await mount(), target);
    await getRepositories().docMountPoints.update(store, { mountType: 'filesystem', basePath: target });
    await adoptDiskAsSource(await mount());
    await fs.writeFile(path.join(target, 'notes.txt'), `${closing} Once more.`);
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
    await fs.writeFile(path.join(target, 'notes.txt'), calm);
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(OPEN);
  });

  it.each(['filesystem', 'database'] as const)('stays closed when it is copied or moved from a %s store into a folder', async (from) => {
    ({ id: store, root } = await openStore('filesystem'));
    const inbox = await openStore('filesystem');
    for (const name of ['copied', 'moved']) {
      await put(`${name}.md`, closing);
      await fs.link(at(`${name}.md`), at(`${name}.txt`));
    }
    await put('calm.md', calm);
    await scan();
    if (from === 'database') await convertStoreToDatabase(store);
    const to = (sourcePath: string, destPath: string) => ({ sourceMountPointId: store, sourcePath, destMountPointId: inbox.id, destPath });
    await copyFile(to('copied.txt', 'copied.txt'));
    await copyFile(to('copied.md', 'renamed.txt'));
    await copyFile(to('calm.md', 'calm.txt'));
    await moveFile(to('moved.txt', 'moved.txt'));
    await moveFile(to('moved.md', 'moved-too.txt'));
    const names = ['copied.txt', 'renamed.txt', 'moved.txt', 'moved-too.txt', 'calm.txt'];
    expect(await Promise.all(names.map((name) => flagsAt(name, inbox.id)))).toEqual([CLOSED, CLOSED, CLOSED, CLOSED, OPEN]);
  });

  it('stays closed when a Markdown file closed since the last scan, or not indexed at all, is moved to another name on disk', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    const inbox = await openStore('filesystem');
    await put('late.md', calm);
    await scan();
    await put('late.md', closing);
    await put('new.md', closing);
    for (const name of ['late', 'new']) {
      await moveFile({ sourceMountPointId: store, sourcePath: `${name}.md`, destMountPointId: inbox.id, destPath: `${name}.txt` });
    }
    expect([await flagsAt('late.txt', inbox.id), await flagsAt('new.txt', inbox.id)]).toEqual([CLOSED, CLOSED]);
  });

  it('is closed when a sync takes it into a database-backed store', async () => {
    ({ id: store } = await openStore('database'));
    ({ root } = await openStore('filesystem'));
    await put('notes.md', closing);
    await fs.link(at('notes.md'), at('notes.txt'));
    await fs.link(at('notes.md'), at('notes.md.bak'));
    await put('same.txt', closing);
    await syncMountPoint(await mount(), { targetPath: root, direction: 'both', dryRun: false, deletions: false } as never);
    expect([await flagsAt('notes.md'), await flagsAt('notes.txt'), await flagsAt('same.txt')]).toEqual([CLOSED, CLOSED, OPEN]);
    expect(await flagsAt('notes.md.bak')).toEqual(CLOSED); // a blob, whose bytes doc_read_blob gives
  });
});

describe('a file that leaves Disguises/ under a name that is not Markdown', () => {
  const fill = async () => {
    await put('Disguises/letter.md', closing);
    await put('Disguises/second.md', closing);
    await put('Disguises/note.txt', closing);
    await put('Disguises/calm.md', calm);
    await scan();
    expect(await flagsAt('Disguises/calm.md')).toEqual(CLOSED);
  };

  it.each(['filesystem', 'database'] as const)('is closed by its own text in a %s store', async (mountType) => {
    ({ id: store, root } = await openStore('filesystem'));
    await fill();
    if (mountType === 'database') await convertStoreToDatabase(store);
    const within = (sourcePath: string, destPath: string) => ({ sourceMountPointId: store, sourcePath, destMountPointId: store, destPath });
    await moveFile(within('Disguises/letter.md', 'letter.txt'));
    await copyFile(within('Disguises/second.md', 'second.txt'));
    await moveFile(within('Disguises/note.txt', 'note.txt'));
    await moveFile(within('Disguises/calm.md', 'calm.txt'));
    expect(await Promise.all(['letter.txt', 'second.txt', 'note.txt', 'calm.txt'].map((name) => flagsAt(name))))
      .toEqual([CLOSED, CLOSED, CLOSED, OPEN]);
    // A save on disk does not wait for its indexing; a pass of our own does.
    const saved = async (content: string) => {
      expect(await save('letter.txt', content)).toMatchObject({ success: true });
      if (mountType === 'filesystem') await processMountFile(await mount(), at('letter.txt'), 'letter.txt');
    };
    await saved(`${closing} Again.`);
    expect(await flagsAt('letter.txt')).toEqual(CLOSED);
    await saved(calm);
    expect(await flagsAt('letter.txt')).toEqual(OPEN);
  });

  it('is closed by its own text when it is moved or copied into a database-backed store', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    const { id: archive } = await openStore('database');
    await fill();
    const to = (sourcePath: string, destPath: string) => ({ sourceMountPointId: store, sourcePath, destMountPointId: archive, destPath });
    await moveFile(to('Disguises/letter.md', 'letter.txt'));
    await copyFile(to('Disguises/second.md', 'second.txt'));
    await moveFile(to('Disguises/calm.md', 'calm.txt'));
    expect(await Promise.all(['letter.txt', 'second.txt', 'calm.txt'].map((name) => flagsAt(name, archive)))).toEqual([CLOSED, CLOSED, OPEN]);
  });

  it('is closed by its own text when its folder is moved out, and one that could not be read stays closed', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('Disguises/Trunk/note.txt', closing);
    await put('Disguises/Trunk/calm.txt', calm);
    await scan();
    await moveFolder({ mountPointId: store, fromPath: 'Disguises/Trunk', toPath: 'Trunk' });
    expect([await flagsAt('Trunk/note.txt'), await flagsAt('Trunk/calm.txt')]).toEqual([CLOSED, OPEN]);

    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    await put('Disguises/sealed.txt', closing);
    await processMountFile(await mount(), at('Disguises/sealed.txt'), 'Disguises/sealed.txt');
    const link = (await links().findByMountPointAndPath(store, 'Disguises/sealed.txt'))!;
    await fs.rename(at('Disguises/sealed.txt'), at('sealed.txt'));
    await fs.chmod(at('sealed.txt'), 0o000);
    const { changeFolderStoreIndex } = await import('@/lib/mount-index/folder-store-index');
    await changeFolderStoreIndex({
      kind: 'file-moved', linkId: link.id,
      from: { mountPointId: store, relativePath: 'Disguises/sealed.txt' }, to: { mountPointId: store, relativePath: 'sealed.txt' },
    });
    await fs.chmod(at('sealed.txt'), 0o600);
    expect(await flagsAt('sealed.txt')).toEqual(CLOSED);
    // Closed for want of an answer, and only until it can be read.
    await fs.writeFile(at('sealed.txt'), closing);
    await scan();
    expect(await flagsAt('sealed.txt')).toEqual(CLOSED);
  });

  it.each(['Private/letter.md', 'Private/letter.txt'])('is closed by its own text as %s, which its store does not index', async (destPath) => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['Private'] }));
    await fill();
    const within = (sourcePath: string, to: string) => ({ sourceMountPointId: store, sourcePath, destMountPointId: store, destPath: to });
    await moveFile(within('Disguises/letter.md', destPath));
    await moveFile(within('Disguises/calm.md', destPath.replace('letter', 'calm')));
    for (const _when of ['before a scan', 'after it']) {
      expect(await useTool('doc_read_file', { path: destPath })).toMatchObject({ success: false });
      expect(await useTool('doc_read_file', { path: destPath.replace('letter', 'calm') })).toMatchObject({ success: true });
      await scan();
    }
  });

  it.each(['sealed.md', 'sealed.txt'])('is closed as %s while it cannot be read, and as its text asks once it can', async (name) => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    ({ id: store, root } = await openStore('filesystem'));
    await put('Disguises/sealed.md', calm);
    await scan();
    const link = (await links().findByMountPointAndPath(store, 'Disguises/sealed.md'))!;
    await fs.rename(at('Disguises/sealed.md'), at(name));
    await fs.chmod(at(name), 0o000);
    const { changeFolderStoreIndex } = await import('@/lib/mount-index/folder-store-index');
    await changeFolderStoreIndex({
      kind: 'file-moved', linkId: link.id,
      from: { mountPointId: store, relativePath: 'Disguises/sealed.md' }, to: { mountPointId: store, relativePath: name },
    });
    expect(await flagsAt(name)).toEqual(CLOSED);
    await fs.chmod(at(name), 0o600);
    await scan();
    expect(await flagsAt(name)).toEqual(OPEN);
    expect((await links().findByMountPointAndPath(store, name))!.id).toBe(link.id);
  });
});

(process.platform === 'win32' ? describe.skip : describe)('a hard link that its store leaves out of the index', () => {
  const pathsIn = (from: string, sourcePath: string, dest: string, destPath: string) =>
    ({ sourceMountPointId: from, sourcePath, destMountPointId: dest, destPath });
  const viaTool = async (name: string, input: object) => {
    expect(await useTool(name, input, true)).toMatchObject({ success: true });
  };
  const ways: Array<[string, () => Promise<unknown>]> = [
    ['deleted in the Library', () => deleteFile({ mountPointId: store, relativePath: 'notes.md' })],
    ['deleted with doc_delete_file', () => viaTool('doc_delete_file', { path: 'notes.md' })],
    ['renamed with doc_move_file', () => viaTool('doc_move_file', { path: 'notes.md', new_path: 'other.txt' })],
    ['moved to a store in the database', async () => moveFile(pathsIn(store, 'notes.md', (await openStore('database')).id, 'notes.md'))],
    ['moved to a text name in another folder', async () => moveFile(pathsIn(store, 'notes.md', (await openStore('filesystem')).id, 'plain.txt'))],
  ];
  const outside: typeof ways = [
    ['deleted by another program', () => fs.rm(at('notes.md'))],
    ['replaced by an editor that saves a new file', async () => {
      await put('notes.tmp', calm);
      await fs.rename(at('notes.tmp'), at('notes.md'));
    }],
  ];
  const expectClosed = async () => {
    for (let pass = 0; pass < 2; pass++) {
      createCache('mount-index.closed-entries-gone').clear(); // its hour is over
      expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: false, error: 'File not found: notes.txt' });
      expect(await listed()).not.toContain('notes.txt');
      expect(await found('lied')).not.toContain('notes.txt');
      await scan();
    }
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
  };

  it.each([...ways, ...outside])('stays closed when the Markdown name is %s', async (_how, change) => {
    ({ id: store, root } = await openStore('filesystem', { includePatterns: ['*.md'] }));
    await put('notes.md', closing);
    await fs.link(at('notes.md'), at('notes.txt'));
    await scan();
    await change();
    await expectClosed();
  });

  it.each(ways)('stays closed when neither name is indexed, and the Markdown one is %s', async (_how, change) => {
    ({ id: store, root } = await openStore('filesystem', { includePatterns: ['*.json'] }));
    await put('notes.md', closing);
    await fs.link(at('notes.md'), at('notes.txt'));
    await change();
    await expectClosed();
  });

  it.each([['*.md'], ['*.json']])('has the text of an upload that replaces the Markdown name, and is as open as that says (indexed: %s)', async (pattern) => {
    ({ id: store, root } = await openStore('filesystem', { includePatterns: [pattern] }));
    await put('notes.md', closing);
    await fs.link(at('notes.md'), at('notes.txt'));
    await scan();
    const replaceBy = (content: string) => storeMountFile({
      mountPointId: store, relativePath: 'notes.md', data: Buffer.from(content), collisionStrategy: 'error-if-exists', force: true,
    });
    await replaceBy(`${closing} Twice.`);
    expect(await fs.readFile(at('notes.txt'), 'utf-8')).toBe(`${closing} Twice.`);
    expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: false });
    expect(await listed()).not.toContain('notes.txt');
    expect(await found('lied')).toEqual([]);
    await replaceBy(calm);
    expect(await fs.readFile(at('notes.txt'), 'utf-8')).toBe(calm);
    expect((await fs.stat(at('notes.txt'))).nlink).toBe(2);
    expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: true });
    await scan();
    expect(await flagsAt('notes.txt')).toBeNull();
  });

  it('stays closed when it was linked since the last scan', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('notes.txt', closing);
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(OPEN);
    await fs.link(at('notes.txt'), at('notes.md'));
    await deleteFile({ mountPointId: store, relativePath: 'notes.md' });
    await expectClosed();
  });

  it('gets no entry when the file closes nothing', async () => {
    ({ id: store, root } = await openStore('filesystem', { includePatterns: ['*.md'] }));
    await put('notes.md', calm);
    await fs.link(at('notes.md'), at('notes.txt'));
    await scan();
    await deleteFile({ mountPointId: store, relativePath: 'notes.md' });
    expect(await flagsAt('notes.txt')).toBeNull();
    expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: true });
  });
});

describe('the text of a closed file, put under a name that is not Markdown', () => {
  it.each([['copied', copyFile], ['moved', moveFile]] as const)('is closed when it is %s into a database store under a name that is no text file\'s', async (_how, put_) => {
    ({ id: store, root } = await openStore('filesystem'));
    const archive = await openStore('database');
    for (const name of ['notes.md.bak', 'notes.old', 'notes']) {
      await put('notes.md', closing);
      await scan();
      await put_({ sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: archive.id, destPath: name });
      expect([name, await flagsAt(name, archive.id)]).toEqual([name, CLOSED]);
      expect(await useTool('doc_read_blob', { mount_point: archive.id, path: name, include_bytes: true })).toMatchObject({ success: false });
    }
    expect(JSON.stringify(await useTool('doc_list_blobs', { mount_point: archive.id }))).not.toContain('notes');
  });

  it.each(['filesystem', 'database'] as const)('is closed when the person copies it into a %s store with doc_copy_file', async (into) => {
    const from = await openStore('filesystem', { excludePatterns: ['Private'] });
    ({ id: store, root } = from);
    await put('notes.md', closing);
    await put('Private/unindexed.md', closing);
    await put('calm.md', calm);
    await scan();
    const dest = await openStore(into);
    for (const [source, target] of [['notes.md', 'notes.txt'], ['Private/unindexed.md', 'unindexed.txt'], ['calm.md', 'calm.txt']]) {
      expect(await useTool('doc_copy_file', {
        source_mount_point: from.id, source_path: source, dest_mount_point: dest.id, dest_path: target,
      }, true)).toMatchObject({ success: true });
      if (target !== 'calm.txt') expect(await flagsAt(target, dest.id)).toEqual(CLOSED);
    }
    // A copy that closes nothing is indexed after the answer.
    await until(() => isOpenAt('calm.txt', dest.id));
    await letStrayRefreshLand();
    expect(await flagsAt('calm.txt', dest.id)).toEqual(OPEN);
    expect(await useTool('doc_read_file', { mount_point: dest.id, path: 'notes.txt' })).toMatchObject({ success: false, error: 'File not found: notes.txt' });
  });

  it('is closed when the person renames it with doc_move_file, indexed or not, or closed since the last scan', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['Private'] }));
    await put('notes.md', closing);
    await put('late.md', calm);
    await put('calm.md', calm);
    await put('Private/unindexed.md', closing);
    await scan();
    await put('late.md', closing);
    for (const [from, to] of [['notes.md', 'notes.txt'], ['late.md', 'late.txt'], ['Private/unindexed.md', 'unindexed.txt'], ['calm.md', 'calm.txt']]) {
      expect(await useTool('doc_move_file', { path: from, new_path: to }, true)).toMatchObject({ success: true });
    }
    await until(() => isOpenAt('calm.txt'));
    // None of the closed ones is opened by the refresh.
    await letStrayRefreshLand();
    for (const _when of ['before a scan', 'after it']) {
      for (const name of ['notes.txt', 'late.txt', 'unindexed.txt']) expect([name, await flagsAt(name)]).toEqual([name, CLOSED]);
      expect(await flagsAt('calm.txt')).toEqual(OPEN);
      await scan();
    }
  });

  /** What a bundle of an export says, imported: as an instance that never saw the first one would have it. */
  const carry = async (options: object) => {
    const { streamExportRecords } = await import('@/lib/export/ndjson-writer');
    const { assembleExportFromStream } = await import('@/lib/import/quilltap-import-stream');
    const { executeImport } = await import('@/lib/import/quilltap-import-service');
    const bundle = await assembleExportFromStream((async function* () {
      for await (const record of streamExportRecords({ scope: 'selected', includeMemories: false, ...options } as never)) {
        yield JSON.parse(JSON.stringify(record));
      }
    })() as never);
    const result = await executeImport('user-1', bundle as never, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as never);
    expect(result.warnings).toEqual([]);
  };
  const held = (relativePath: string, content: string, closedAs?: object) => storeMountFile({
    mountPointId: store, relativePath, data: Buffer.from(content), collisionStrategy: 'error-if-exists',
    treatNativeTextAsDocument: false, enqueueEmbedding: false, ...(closedAs ? { closedAs } : {}),
  } as never);
  const everythingClosed = { embed: false, characterRead: false, characterWrite: false };

  it('is closed after an export and an import when the store holds it as uploaded bytes', async () => {
    ({ id: store, root } = await openStore('database'));
    expect(await held('notes.txt', closing, everythingClosed)).toMatchObject({ kind: 'blob' });
    await held('calm.txt', closing);
    expect([await flagsAt('notes.txt'), await flagsAt('calm.txt')]).toEqual([CLOSED, OPEN]);
    const before = new Set((await getRepositories().docMountPoints.findAll()).map((one) => one.id));
    await carry({ type: 'document-stores', selectedIds: [store] });
    const copy = (await getRepositories().docMountPoints.findAll()).find((one) => !before.has(one.id))!;
    made.push({ id: copy.id, root: path.join(root, 'none') });
    expect([await flagsAt('notes.txt', copy.id), await flagsAt('calm.txt', copy.id)]).toEqual([CLOSED, OPEN]);
  });

  it('is closed after an export and an import as a library file', async () => {
    ({ id: store, root } = await openStore('database'));
    const { linkId } = await held('notes.txt', closing, everythingClosed) as { linkId: string };
    const { linkId: open } = await held('calm.txt', `${closing} And a word more.`) as { linkId: string };
    for (const id of [linkId, open]) {
      await getRepositories().docMountLinkMeta.upsertLinkMeta(id, { meta: { category: 'DOCUMENT', source: 'UPLOADED', tags: [] } } as never);
    }
    const known = new Set((await links().findBySha256((await links().findByIdWithContent(linkId))!.sha256)).map((link) => link.id));
    await carry({ type: 'files', selectedIds: [linkId, open] });
    const imported = async (id: string) => (await links().findBySha256((await links().findByIdWithContent(id))!.sha256))
      .filter((link) => !known.has(link.id) && link.id !== id)
      .map((link) => ({ read: link.allowCharacterRead, write: link.allowCharacterWrite, embed: link.allowEmbed }));
    expect([await imported(linkId), await imported(open)]).toEqual([[CLOSED], [OPEN]]);
  });

  it('is closed after an export and an import, and an open one stays open', async () => {
    ({ id: store, root } = await openStore('database'));
    await save('notes.md', closing);
    await save('calm.txt', closing); // the same words, and never a name for them
    const bytes = { mountPointId: store, collisionStrategy: 'error-if-exists' as const, closedAs: { embed: false, characterRead: false, characterWrite: false } };
    await storeMountFile({ ...bytes, relativePath: 'notes.txt', data: Buffer.from(closing) });
    expect([await flagsAt('notes.txt'), await flagsAt('calm.txt')]).toEqual([CLOSED, OPEN]);
    const { streamExportRecords } = await import('@/lib/export/ndjson-writer');
    const { assembleExportFromStream } = await import('@/lib/import/quilltap-import-stream');
    const { executeImport } = await import('@/lib/import/quilltap-import-service');
    const bundle = await assembleExportFromStream((async function* () {
      for await (const record of streamExportRecords({ type: 'document-stores', scope: 'selected', selectedIds: [store], includeMemories: false } as never)) {
        yield JSON.parse(JSON.stringify(record));
      }
    })() as never);
    const documents = (bundle.data as never as { documents: Array<Record<string, unknown>> }).documents;
    expect(documents.filter((one) => 'allowCharacterRead' in one).map((one) => one.relativePath)).toEqual(['notes.txt']);
    const before = new Set((await getRepositories().docMountPoints.findAll()).map((one) => one.id));
    const result = await executeImport('user-1', bundle as never, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as never);
    expect(result.warnings).toEqual([]);
    const copy = (await getRepositories().docMountPoints.findAll()).find((one) => !before.has(one.id))!;
    made.push({ id: copy.id, root: path.join(root, 'none') });
    expect(await flagsAt('notes.txt', copy.id)).toEqual(CLOSED);
    expect(await flagsAt('notes.md', copy.id)).toEqual(CLOSED);
    expect(await flagsAt('calm.txt', copy.id)).toEqual(OPEN);
  });
});

describe('the text of a closed file under a name that is no text file\'s', () => {
  it.each([
    ['at once', false],
    ['after a scan', true],
  ])('stays closed when it is copied to such a name in a folder and moved on to a database-backed store %s', async (_when, scanned) => {
    ({ id: store, root } = await openStore('filesystem'));
    const vault = await openStore('database');
    await put('sealed.md', closing);
    await put('calm.md', calm);
    await scan();
    const inStore = (sourcePath: string, destPath: string) => ({ sourceMountPointId: store, sourcePath, destMountPointId: store, destPath });
    await copyFile(inStore('sealed.md', 'sealed.md.bak'));
    await copyFile(inStore('calm.md', 'calm.md.bak'));
    expect(await flagsAt('sealed.md.bak')).toEqual(CLOSED);
    if (scanned) {
      await scan();
      await scan();
    }
    expect(await flagsAt('sealed.md.bak')).toEqual(CLOSED);
    const out = (sourcePath: string) => ({ sourceMountPointId: store, sourcePath, destMountPointId: vault.id, destPath: sourcePath });
    await moveFile(out('sealed.md.bak'));
    await moveFile(out('calm.md.bak'));
    expect(await flagsAt('sealed.md.bak', vault.id)).toEqual(CLOSED);
    expect(await flagsAt('calm.md.bak', vault.id)).toEqual(OPEN);
  });
});

describe('a closed Markdown file that another program renames', () => {
  const read = (relativePath: string) => useTool('doc_read_file', { path: relativePath });
  const isClosed = async (relativePath: string) => {
    expect(await read(relativePath)).toMatchObject({ success: false, error: `File not found: ${relativePath}` });
    expect(await listed()).not.toContain(relativePath);
    expect(await found('lied')).not.toContain(relativePath);
  };

  it('stays closed before the scan that meets its new name', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('sealed.md', closing);
    await put('copy.txt', closing); // the same text, and never a closed file
    await scan();
    expect(await read('copy.txt')).toMatchObject({ success: true });
    await fs.rename(at('sealed.md'), at('sealed.txt'));
    await isClosed('sealed.txt');
    await scan();
    expect(await flagsAt('sealed.txt')).toEqual(CLOSED);
    expect(await read('copy.txt')).toMatchObject({ success: true });
  });

  it('stays closed when it takes the place of an open file the index knows', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('sealed.md', closing);
    await put('notes.txt', 'Nothing to hide.');
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(OPEN);
    await fs.utimes(at('sealed.md'), new Date('2026-02-02'), new Date('2026-02-02'));
    await fs.rename(at('sealed.md'), at('notes.txt'));
    await isClosed('notes.txt');
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
    await put('notes.txt', calm);
    await scan();
    expect(await flagsAt('notes.txt')).toEqual(OPEN);
  });

  // Where the bytes go next, nothing can ask the disk again.
  it.each([
    ['copied', copyFile],
    ['moved', moveFile],
  ])('arrives closed when it is %s into a database-backed store before a scan meets its new name', async (_how, place) => {
    ({ id: store, root } = await openStore('filesystem'));
    const vault = await openStore('database');
    await put('sealed.md', closing);
    await put('plain.txt', closing); // the same text, and never a closed file
    await scan();
    await fs.rename(at('sealed.md'), at('sealed.txt'));
    const to = (sourcePath: string) => ({ sourceMountPointId: store, sourcePath, destMountPointId: vault.id, destPath: sourcePath });
    await place(to('sealed.txt'));
    await place(to('plain.txt'));
    expect(await flagsAt('sealed.txt', vault.id)).toEqual(CLOSED);
    expect(await flagsAt('plain.txt', vault.id)).toEqual(OPEN);
  });

  it('arrives closed when it took the place of an open file the index knows, and is copied on before a scan', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    const vault = await openStore('database');
    await put('sealed.md', closing);
    await put('notes.txt', 'Nothing to hide.');
    await scan();
    await fs.rename(at('sealed.md'), at('notes.txt'));
    await copyFile({ sourceMountPointId: store, sourcePath: 'notes.txt', destMountPointId: vault.id, destPath: 'notes.txt' });
    expect(await flagsAt('notes.txt', vault.id)).toEqual(CLOSED);
  });

  it.each([
    ['z-sealed.md', 'the open file is met first'],
    ['a-sealed.md', 'its old entry is dropped first'],
  ])('stays closed when its store is converted to the database before a scan, where %s took the place of an open file (%s)', async (sealed) => {
    ({ id: store, root } = await openStore('filesystem'));
    await put(sealed, closing);
    await put('notes.txt', 'Nothing to hide.');
    await put('plain.txt', closing); // the same text, there all along
    await scan();
    await fs.rename(at(sealed), at('notes.txt'));
    await convertStoreToDatabase(store);
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
    expect(await flagsAt('plain.txt')).toEqual(OPEN);
    expect(await flagsAt(sealed)).toBeNull();
  });

  it.each([
    ['a name', { includePatterns: ['*.md'] }, 'sealed.txt'],
    ['a folder', { excludePatterns: ['Private'] }, 'Private/sealed.txt'],
  ])('stays closed under %s its store leaves out, over scans', async (_what, patterns, target) => {
    ({ id: store, root } = await openStore('filesystem', patterns));
    await put('sealed.md', closing);
    await put('Private/other.txt', calm);
    await scan();
    await fs.rename(at('sealed.md'), at(target));
    for (let pass = 0; pass < 3; pass++) {
      await isClosed(target);
      await scan();
      createCache('mount-index.closed-entries-gone').clear();
    }
    expect(await flagsAt('sealed.md')).toBeNull();
    expect(await flagsAt(target)).toEqual(CLOSED);
    expect(await flagsAt('Private/other.txt')).toBeNull();
  });
});

describe('a closed Markdown file that Quilltap itself takes off the disk', () => {
  const remembered = () => createCache<unknown[]>('mount-index.closed-entries-gone');

  it('is not taken for a new file of the same text, in its store or in another (#1169)', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    const annex = await openStore('filesystem');
    await put('sealed.md', closing);
    await scan();
    await deleteFile({ mountPointId: store, relativePath: 'sealed.md' });
    expect(remembered().size).toBe(0);
    // Whatever number the disk gives them, the closed file's own included.
    await put('fresh.txt', closing);
    await fs.writeFile(path.join(annex.root, 'fresh.txt'), closing);
    await scan();
    await scan(annex.id);
    expect([await flagsAt('fresh.txt'), await flagsAt('fresh.txt', annex.id)]).toEqual([OPEN, OPEN]);
  });

  it('is not taken for a new file in the store it was moved out of, into the database', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    // A database-backed store: the move is a copy and a delete here, where one between two folders on a disk is a rename.
    const annex = await openStore('database');
    await put('sealed.md', closing);
    await scan();
    await moveFile({ sourceMountPointId: store, sourcePath: 'sealed.md', destMountPointId: annex.id, destPath: 'sealed.md' });
    expect(remembered().size).toBe(0);
    await put('fresh.txt', closing);
    await scan();
    expect([await flagsAt('fresh.txt'), await flagsAt('sealed.md', annex.id)]).toEqual([OPEN, CLOSED]);
  });

  it('is forgotten when the folder watcher removed its entry first', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('sealed.md', closing);
    await scan();
    const { id: linkId } = await entryAt('sealed.md');
    const freed = await fileWithOneName(at('sealed.md'));
    await fs.rm(at('sealed.md'));
    await removeMountFile(store, await entryAt('sealed.md'));
    expect(remembered().size).toBe(1);
    await changeFolderStoreIndex({ kind: 'file-removed', linkId, file: { mountPointId: store, relativePath: 'sealed.md' }, freed: freed! });
    expect(remembered().size).toBe(0);
  });

  it('is forgotten when it was moved by a copy to another disk and the folder watcher removed its entry first', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('sealed.md', closing);
    await scan();
    const linkId = (await links().findByMountPointAndPath(store, 'sealed.md'))!.id;
    const freed = await fileWithOneName(at('sealed.md'));
    await fs.rm(at('sealed.md'));
    await removeMountFile(store, await entryAt('sealed.md'));
    expect(remembered().size).toBe(1);
    const place = (relativePath: string) => ({ mountPointId: store, relativePath });
    await changeFolderStoreIndex({ kind: 'file-moved', linkId, from: place('sealed.md'), to: place('moved.md'), freed: freed! });
    expect(remembered().size).toBe(0);
  });

  it('is still known when another program deleted it, or when it lives on under another name', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('sealed.md', closing);
    await put('kept.md', text('character_read: false', 'Under two names.'));
    await scan();
    await fs.rm(at('sealed.md'));
    await scan();
    expect(remembered().size).toBe(1);
    forgetFreedFile('0:0');
    expect(remembered().size).toBe(1);

    if (process.platform === 'win32') return;
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hard-link-closure-outside-')));
    try {
      await fs.link(at('kept.md'), path.join(outside, 'kept.txt'));
      expect(await fileWithOneName(at('kept.md'))).toBeNull();
      await fs.symlink(path.join(outside, 'kept.txt'), at('pointer.txt'));
      expect(await fileWithOneName(at('pointer.txt'))).toBeNull();
      expect(await fileWithOneName(at('nothing.txt'))).toBeNull();
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

describe('the look for the new name of a closed file', () => {
  const twoSecondsLater = () => new Promise((done) => setTimeout(done, 2_200));
  const read = (relativePath: string) => useTool('doc_read_file', { path: relativePath });

  it.each(['filesystem without patterns', 'one that leaves it out'])('leaves a copy that was there all along open, in a %s store', async (kind) => {
    ({ id: store, root } = await openStore('filesystem', kind.startsWith('one') ? { includePatterns: ['*.md'] } : {}));
    await put('plan.md', closing);
    await put('copy.txt', closing);
    await twoSecondsLater();
    await scan();
    expect(await read('copy.txt')).toMatchObject({ success: true });
    await fs.rm(at('plan.md'));
    for (let pass = 0; pass < 2; pass++) {
      await scan();
      expect(await read('copy.txt')).toMatchObject({ success: true });
      expect(await listed()).toContain('copy.txt');
    }
    // The closed file itself is known by its place on disk, whatever its dates say.
    await put('sealed.md', text('character_read: false', 'Another matter.'));
    await scan();
    await fs.rename(at('sealed.md'), at('sealed.txt'));
    await scan();
    expect(await flagsAt('sealed.txt')).toEqual(CLOSED);
  });

  it('keeps the entry while a file that may be the closed one cannot be read', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    for (const patterns of [{}, { includePatterns: ['*.md'] }]) {
      ({ id: store, root } = await openStore('filesystem', patterns));
      await put('sealed.md', closing);
      await put('gone.md', text('character_read: false', 'Of another length altogether.'));
      await scan();
      await fs.rename(at('sealed.md'), at('sealed.txt'));
      await fs.rm(at('gone.md'));
      await fs.chmod(at('sealed.txt'), 0o000);
      const { errors } = await scan();
      expect(errors.join()).toContain('sealed.md');
      expect([await flagsAt('sealed.md'), await flagsAt('gone.md')]).toEqual([CLOSED, null]);
      createCache('mount-index.closed-entries-gone').clear();
      await fs.chmod(at('sealed.txt'), 0o600);
      expect(await read('sealed.txt')).toMatchObject({ success: false });
      await scan();
      expect([await flagsAt('sealed.md'), await flagsAt('sealed.txt')]).toEqual([null, CLOSED]);
    }
  });

  it('knows a closed file that was moved to another store, when the store it left is scanned first', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('sealed.md', closing);
    await scan();
    const annex = await openStore('filesystem');
    await fs.rename(at('sealed.md'), path.join(annex.root, 'sealed.txt'));
    await scan();
    await scan(annex.id);
    expect(await flagsAt('sealed.txt', annex.id)).toEqual(CLOSED);
  });

  it('is one walk for all the files that go together, and one more for those that came meanwhile', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['Private'] }));
    const names = Array.from({ length: 40 }, (_, i) => `note-${i}`);
    for (const name of names) await put(`${name}.md`, text('character_read: false', `The secret of ${name}.`));
    await put('Private/other.txt', calm);
    await scan();
    const entries = await Promise.all(names.map(async (name) => (await links().findByMountPointAndPath(store, `${name}.md`))!));
    for (const name of names.slice(1)) await fs.rm(at(`${name}.md`));
    await fs.rename(at('note-0.md'), at('Private/note-0.txt'));
    const walked = jest.mocked(walkTree);
    walked.mockClear();
    const mountPoint = await mount();
    await Promise.all(entries.map((entry) => keepRenamedFilesClosed(mountPoint, [entry])));
    // The first look and the one that takes in all who came while it went on; each may ask for names on disk besides.
    expect(walked.mock.calls.filter(([folder]) => folder === root).length).toBeLessThanOrEqual(3);
    expect(await flagsAt('Private/note-0.txt')).toEqual(CLOSED);
  });
});

describe('a file closed only to writing, kept while its store left it out', () => {
  const readOnly = text('character_write: false');
  const settled = { conversionStatus: 'converted', allowCharacterRead: true, allowCharacterWrite: false, allowEmbed: true };

  it('is indexed when it is moved back to where the store looks', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['Private'] }));
    await put('ledger.md', readOnly);
    await scan();
    const move = (sourcePath: string, destPath: string) => moveFile({ sourceMountPointId: store, sourcePath, destMountPointId: store, destPath });
    await move('ledger.md', 'Private/ledger.txt');
    expect(await links().findByMountPointAndPath(store, 'Private/ledger.txt')).toMatchObject({ chunkCount: 0 });
    await move('Private/ledger.txt', 'ledger.txt');
    await scan();
    const link = (await links().findByMountPointAndPath(store, 'ledger.txt'))!;
    expect(link).toMatchObject(settled);
    expect(link.chunkCount).toBeGreaterThan(0);
  });

  it('is indexed when the store no longer leaves it out', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['Private'] }));
    await put('ledger.md', readOnly);
    await scan();
    await moveFile({ sourceMountPointId: store, sourcePath: 'ledger.md', destMountPointId: store, destPath: 'Private/ledger.txt' });
    await getRepositories().docMountPoints.update(store, { excludePatterns: [] } as never);
    expect(await scan()).toMatchObject({ filesModified: 1 });
    const link = (await links().findByMountPointAndPath(store, 'Private/ledger.txt'))!;
    expect(link).toMatchObject(settled);
    expect(link.chunkCount).toBeGreaterThan(0);
    expect(await scan()).toMatchObject({ filesModified: 0 });
  });
});

(process.platform === 'win32' || process.getuid?.() === 0 ? describe.skip : describe)('a lookup that fails', () => {
  it('counts a file that cannot be read as closed at its new Markdown name, so that no note names it', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await put('ledger.txt', calm);
    await scan();
    const { fileHiddenAtNewPath } = await import('@/lib/services/librarian-notifications/hidden-at-new-path');
    const source = {
      scope: 'document_store' as const, mountPointId: store, mountType: 'filesystem' as const, basePath: root,
      absolutePath: at('ledger.txt'), relativePath: 'ledger.txt',
    };
    expect(await fileHiddenAtNewPath(source, { relativePath: 'ledger.md' })).toBe(false);
    await fs.chmod(at('ledger.txt'), 0o000);
    try {
      expect(await fileHiddenAtNewPath(source, { relativePath: 'ledger.md' })).toBe(true);
      expect(await fileHiddenAtNewPath(source, { relativePath: 'book.txt' })).toBe(false);
    } finally {
      await fs.chmod(at('ledger.txt'), 0o600);
    }
  });

  it('counts a folder that cannot be listed as one that holds a closed file', async () => {
    ({ id: store, root } = await openStore('filesystem', { excludePatterns: ['private'] }));
    await put('Notes/private/sealed.md', closing);
    await put('Notes/open.md', calm);
    await scan();
    const { protectedUnindexedFilesUnder } = await import('@/lib/mount-index/unindexed-file-policy');
    const none = () => false;
    expect(await protectedUnindexedFilesUnder(await mount(), 'Notes', none)).toEqual(['Notes/private/sealed.md']);
    await fs.chmod(at('Notes/private'), 0o000);
    try {
      expect(await protectedUnindexedFilesUnder(await mount(), 'Notes', none)).toEqual(['Notes/private']);
      expect(await protectedUnindexedFilesUnder(await mount(), 'Gone', none)).toEqual([]);
      expect(await useTool('doc_move_folder', { path: 'Notes', new_path: 'Moved' })).toMatchObject({ success: false });
      expect((await fs.stat(at('Notes'))).isDirectory()).toBe(true);
    } finally {
      await fs.chmod(at('Notes/private'), 0o700);
    }
  });

  it('counts a document as hidden, so that no note names it', async () => {
    ({ id: store, root } = await openStore('database'));
    await save('calm.md', calm);
    const { documentHiddenFromCharacters } = await import('@/lib/services/librarian-notifications/writer');
    expect(await documentHiddenFromCharacters(store, 'calm.md')).toBe(false);
    const find = jest.spyOn(links(), 'findByMountPointAndPath').mockRejectedValueOnce(new Error('disk I/O error'));
    try {
      expect(await documentHiddenFromCharacters(store, 'calm.md')).toBe(true);
    } finally {
      find.mockRestore();
    }
  });
});
