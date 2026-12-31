/**
 * A save into a hard-linked file that was not undone leaves the old text in a
 * safety copy beside it (`lib/mount-index/disk-write.ts`, S8.P12). The error
 * names the copy, and that sentence has to reach whoever saved, through every way
 * a save comes in: it is all that says where the old text is.
 *
 * A save of any kind, forced or not, is refused when the file is hard-linked into a
 * store that takes no writes, and the refusal names that store.
 */

jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/files/tag-inheritance');
// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { afterSync, fillDiskAt } from '../../../helpers/failing-writes';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { POST as DOCUMENTS_POST } from '@/server/routes/v1/documents/route';
import { handleWriteDocument } from '@/server/routes/v1/chats/[id]/actions/documents';
import { PUT as FILES_PUT } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import { POST as CHAT_FILES_POST } from '@/server/routes/v1/chats/[id]/files/route';

const API = 'http://localhost:3000/api/v1';
const OLD = 'The old table of tides, which nobody has a copy of.';
const NEW = 'The new table of tides, a good deal longer than the old one was, so that half of it covers most of that.';
const THEIRS = 'What the other program saved.';

let instance: RealInstance;
let root: string;
let store: string;

const at = (name: string) => path.join(root, name);
const jsonRequest = (method: string, url: string, body: object) => new Request(url, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const answerOf = async (res: Response) => ({ status: res.status, said: (await res.json() as { error?: string }).error ?? '' });
const makeChat = async (projectId: string | null = null) =>
  (await getRepositories().chats.create({ userId: SINGLE_USER_ID, title: 'The harbor', participants: [], tags: [], projectId } as never)).id;
const target = () => ({ filePath: 'tides.txt', scope: 'document_store', mountPoint: store, content: NEW });

const doors: Record<string, () => Promise<{ status: number | null; said: string }>> = {
  'the standalone editor': async () => answerOf(await DOCUMENTS_POST(jsonRequest('POST', `${API}/documents?action=write-document`, target()))),
  'the editor of a chat': async () => {
    const chatId = await makeChat();
    return answerOf(await handleWriteDocument(
      jsonRequest('POST', `${API}/chats/${chatId}?action=write-document`, target()), chatId, { user: { id: SINGLE_USER_ID }, repos: getRepositories() } as never,
    ));
  },
  'a PUT of the file': async () => answerOf(await FILES_PUT(
    jsonRequest('PUT', `${API}/mount-points/${store}/files/tides.txt`, { content: NEW, encoding: 'utf-8', force: true }),
    { params: Promise.resolve({ id: store, path: ['tides.txt'] }) } as never,
  )),
  'an upload that replaces it': async () => {
    const chatId = await makeChat((await getRepositories().projects.create({ name: `Harbour Survey ${path.basename(root)}` } as never)).id);
    const form = new FormData();
    form.append('file', new File([NEW], 'tides.txt', { type: 'text/plain' }));
    form.append('resolution', 'replace');
    form.append('conflictingFileId', (await getRepositories().docMountFileLinks.findByMountPointAndPath(store, 'tides.txt'))!.id);
    return answerOf(await CHAT_FILES_POST(new Request(`${API}/chats/${chatId}/files`, { method: 'POST', body: form }), { params: Promise.resolve({ id: chatId }) } as never));
  },
  'doc_write_file': async () => {
    const answer = await executeDocEditTool('doc_write_file' as never, { mount_point: store, path: 'tides.txt', content: NEW } as never, {
      userId: SINGLE_USER_ID,
      characterId: 'char-mirela',
      mountPool: {
        characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [], projectMountPointIds: [store], globalMountPointId: null,
      },
    } as never);
    if (!answer.success) expect(answer.formattedText).toContain(answer.error);
    return { status: null, said: answer.error ?? '' };
  },
};

const makeStore = (name: string, basePath: string) => getRepositories().docMountPoints.create({
  name, basePath, mountType: 'filesystem', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never);
const removeStore = async (id: string) => {
  const { docMountFileLinks, docMountPoints } = getRepositories();
  for (const link of await docMountFileLinks.findByMountPointId(id)) await docMountFileLinks.deleteWithGC(link.id);
  await docMountPoints.delete(id);
};

beforeAll(async () => {
  instance = await startRealInstance('a-failed-save-says-why');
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
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'a-failed-save-')));
  const mount = await makeStore(`Shelf ${path.basename(root)}`, root);
  store = mount.id;
  await fs.writeFile(at('tides.txt'), OLD);
  await fs.link(at('tides.txt'), at('twin.txt'));
  await scanMountPoint(mount);
  // As a file of a chat has it, for the upload that replaces one.
  const { docMountFileLinks, docMountLinkMeta } = getRepositories();
  const { id } = (await docMountFileLinks.findByMountPointAndPath(store, 'tides.txt'))!;
  await docMountLinkMeta.addLinkMeta(id, { meta: { category: 'DOCUMENT', source: 'IMPORTED', tags: [] } as never, subjects: [] });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await removeStore(store);
  await fs.rm(root, { recursive: true, force: true });
});

/** What goes wrong, and the words that say which it was. The editor shows a sentence of its own for a 409, so its routes do not answer one. */
const failures: Array<[string, () => Promise<void>, RegExp, { editor: number; other: number }]> = [
  ['the old text could not be put back', async () => {
    const probe = await fs.open(at('tides.txt'), 'r');
    const handles = Object.getPrototypeOf(probe);
    await probe.close();
    await fillDiskAt(NEW, async () => {
      jest.spyOn(handles, 'write').mockRejectedValue(Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' }));
    });
  }, /could not be put back/, { editor: 500, other: 500 }],
  ['another program saved the file', () => fillDiskAt(NEW, () => fs.writeFile(at('tides.txt'), THEIRS)), /another program wrote to it/, { editor: 423, other: 409 }],
  ['another program replaced the file', () => afterSync(
    async () => (await fs.readFile(at('tides.txt'), 'utf-8')) === NEW,
    async () => {
      await fs.writeFile(at('theirs.tmp'), THEIRS);
      await fs.rename(at('theirs.tmp'), at('tides.txt'));
    },
  ), /another program moved, deleted or replaced it/, { editor: 423, other: 409 }],
];

(process.platform === 'win32' ? describe.skip : describe).each(Object.keys(doors))('through %s', (door) => {
  it.each(failures)('says that %s, and names the copy', async (_what, arrange, words, status) => {
    await arrange();
    const answer = await doors[door]();
    jest.restoreAllMocks();
    const [kept] = (await fs.readdir(root)).filter((name) => name.endsWith('.qtkeep'));
    expect(await fs.readFile(at(kept), 'utf-8')).toBe(OLD);
    expect(answer.said).toMatch(words);
    expect(answer.said).toContain(kept);
    expect(answer.said).not.toContain(root);
    if (door !== 'doc_write_file') expect(answer.status).toBe(door.includes('editor') ? status.editor : status.other);
  });

  // The tool goes by the time of the text it read, so it finds that the file has changed before the third try.
  if (door !== 'doc_write_file') it('says that another program keeps changing the file, and that nothing was written', async () => {
    const probe = await fs.open(at('tides.txt'), 'r');
    const handles = Object.getPrototypeOf(probe);
    await probe.close();
    const realSync = handles.sync;
    let saves = 0;
    jest.spyOn(handles, 'sync').mockImplementation(async function (this: unknown) {
      await realSync.call(this);
      if ((await fs.readdir(root)).some((name) => name.endsWith('.qtkeep'))) await fs.writeFile(at('twin.txt'), `${THEIRS} ${saves++}`);
    });
    const answer = await doors[door]();
    expect(answer.said).toMatch(/^tides\.txt is being changed by another program\. Nothing was written/);
    expect(await fs.readFile(at('tides.txt'), 'utf-8')).toContain(THEIRS);
    expect(answer.status).toBe(door.includes('editor') ? 423 : 409);
  });

  describe('to a file that is also in another store', () => {
    let other: { id: string; name: string; root: string };
    const both = async () => [await fs.readFile(at('tides.txt'), 'utf-8'), await fs.readFile(path.join(other.root, 'kept.md'), 'utf-8')];
    const change = (state: object) => getRepositories().docMountPoints.update(other.id, state as never);

    beforeEach(async () => {
      const outer = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'a-failed-save-other-')));
      const folder = path.join(outer, 'Inner');
      await fs.mkdir(folder);
      const mount = await makeStore(`Cellar ${path.basename(outer)}`, folder);
      other = { id: mount.id, name: mount.name, root: folder };
      await fs.link(at('tides.txt'), path.join(folder, 'kept.md'));
      await scanMountPoint(mount);
    });

    // The owner is told which store; a character's tool is not, nor a path in it.
    const names = (said: string) => (door === 'doc_write_file'
      ? expect(said).not.toMatch(new RegExp(`${other.name}|kept\\.md|Inner`))
      : expect(said).toContain(other.name));

    afterEach(async () => {
      await fs.chmod(path.dirname(other.root), 0o700);
      await removeStore(other.id);
      await fs.rm(path.dirname(other.root), { recursive: true, force: true });
    });

    it.each([
      ['switched off', { enabled: false }],
      ['being converted', { conversionStatus: 'converting' }],
    ])('is refused by the name of that store while it is %s, and is made when it is not', async (_state, state) => {
      await change(state);
      const refused = await doors[door]();
      names(refused.said);
      if (door === 'doc_write_file') expect(refused.said).toMatch(/also filed in another place .* nothing was written/);
      if (refused.status !== null) expect(refused.status).toBe(door.includes('editor') ? 423 : 409);
      expect(await both()).toEqual([OLD, OLD]);
      expect((await fs.readdir(root)).sort()).toEqual(['tides.txt', 'twin.txt']);

      await change({ enabled: true, conversionStatus: 'idle' });
      expect((await doors[door]()).said).toBe('');
      expect(await both()).toEqual([NEW, NEW]);
    });

    it('is refused when that store cannot be reached, so that nobody can tell', async () => {
      if (process.getuid?.() === 0) return;
      await fs.chmod(path.dirname(other.root), 0);
      const { said } = await doors[door]();
      await fs.chmod(path.dirname(other.root), 0o700);
      names(said);
      expect(said).not.toContain(path.dirname(other.root));
      expect(await both()).toEqual([OLD, OLD]);
    });
  });
});
