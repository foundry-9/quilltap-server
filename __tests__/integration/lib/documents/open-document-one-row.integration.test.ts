/**
 * A chat has one row for one document, whichever way its path was written when it
 * was opened (refactor 5.1, S10.P4, L188). `Notes/plan.md`, `notes/plan.md` and
 * `./Notes/plan.md` name one file, and each opened a pane of its own: an edit in
 * one met a save conflict in the other. A real instance, both kinds of store, and
 * the three doors a document is opened through.
 */

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { STANDALONE_CHAT_ID } from '@/lib/chat-documents/constants';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { startupState } from '@/lib/startup/startup-state';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { handleOpenDocument, handleRenameDocument } from '@/server/routes/v1/chats/[id]/actions/documents';
import { POST as DOCUMENTS_POST } from '@/server/routes/v1/documents/route';

let instance: RealInstance;
let root: string;
/** Whether two spellings in other letter case are one file on this machine's disk. */
let diskFoldsCase: boolean;
let counter = 0;
let store: string;
let folder: string;
let chatId: string;

const repos = () => getRepositories();
const rows = async (chat = chatId) => (await repos().chatDocuments.findByChatId(chat))
  .filter((row) => (row.mountPoint ?? null) === null || row.mountPoint === store);
const pathsOpen = async (chat = chatId) => (await rows(chat)).filter((row) => row.isActive).map((row) => row.filePath);
const post = (body: unknown, url = 'http://localhost/') => new Request(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const routeContext = () => ({ repos: repos(), user: { id: SINGLE_USER_ID } }) as never;

/** A row as an earlier version left it: under the path as it was typed. */
const leaveRow = async (filePath: string, isActive = true, chat = chatId): Promise<string> => {
  const { id } = await repos().chatDocuments.openDocument(chat, {
    filePath, scope: 'document_store', mountPoint: store, displayTitle: path.posix.basename(filePath),
  });
  if (!isActive) await repos().chatDocuments.closeDocumentById(chat, id);
  return id;
};

const tool = async (name: string, input: Record<string, unknown>) =>
  await executeDocEditTool(name, { scope: 'document_store', mount_point: store, ...input } as never, {
    userId: SINGLE_USER_ID, chatId, operatorOverride: true,
  } as never) as { success: boolean; error?: string; result?: Record<string, unknown> };

/** Each opens a document by a path and answers with the path it was told. */
const openWithTool = async (filePath: string) => {
  const done = await tool('doc_open_document', { path: filePath });
  expect(done).toMatchObject({ success: true });
  return done.result!.filePath as string;
};
const openInChat = async (filePath: string) => {
  const response = await handleOpenDocument(post({ filePath, scope: 'document_store', mountPoint: store }), chatId, routeContext());
  expect(response.status).toBe(200);
  return (await response.json()).document.filePath as string;
};
const openWithoutChat = async (filePath: string) => {
  const response = await DOCUMENTS_POST(
    post({ filePath, scope: 'document_store', mountPoint: store }, 'http://localhost/api/v1/documents?action=open-document'));
  expect(response.status).toBe(200);
  return (await response.json()).document.filePath as string;
};
const DOORS: Array<[string, (filePath: string) => Promise<string>, () => string]> = [
  ['doc_open_document', openWithTool, () => chatId],
  ['Document Mode in a chat', openInChat, () => chatId],
  ['Document Mode with no chat', openWithoutChat, () => STANDALONE_CHAT_ID],
];

/** Run `turn` as a job in the job child; then `meanwhile` in the server, before it applies what the job buffered. */
async function inJobChild(turn: () => Promise<unknown>, meanwhile?: () => Promise<unknown>): Promise<void> {
  const inChild = (yes: boolean) => {
    if (yes) process.env.QUILLTAP_JOB_CHILD = '1';
    else delete process.env.QUILLTAP_JOB_CHILD;
    _resetRepositoriesForTesting();
  };
  inChild(true);
  __resetProxyCacheForTesting();
  let writes: ReturnType<typeof flushPendingWrites> = [];
  try {
    await runWithJobScope('job-open', async () => {
      await turn();
      writes = flushPendingWrites();
    });
  } finally {
    inChild(false);
  }
  await meanwhile?.();
  await applyWritesUnsafe('job-open', writes);
}

async function newStore(mountType: 'database' | 'filesystem'): Promise<void> {
  counter += 1;
  folder = mountType === 'filesystem' ? await fs.mkdtemp(path.join(root, 'store-')) : '';
  store = (await repos().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: folder, mountType, storeType: 'documents', includePatterns: [], excludePatterns: [],
    enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  chatId = (await repos().chats.create({
    title: 'The harbor office', participants: [], tags: [], contextSummary: null, documentMode: 'normal',
  } as never)).id;
}

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('open-document-one-row');
  Object.assign(startupState, { areMigrationsComplete: () => true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'open-document-one-row-')));
  await fs.writeFile(path.join(root, 'probe'), '');
  diskFoldsCase = await fs.stat(path.join(root, 'PROBE')).then(() => true, () => false);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

describe('in a database store', () => {
  beforeEach(async () => {
    await newStore('database');
    await writeDatabaseDocument(store, 'Notes/plan.md', 'the plan');
  });

  it.each(DOORS)('%s opens one document once, under the store\'s spelling', async (_door, open, chat) => {
    const answered = [await open('notes/plan.md'), await open('./Notes/plan.md'), await open('Notes//PLAN.md')];
    expect(await pathsOpen(chat())).toEqual(['Notes/plan.md']);
    expect(answered).toEqual(['Notes/plan.md', 'Notes/plan.md', 'Notes/plan.md']);
  });

  it('the doors agree with each other, and the address in the tool\'s answer with them', async () => {
    await openInChat('Notes/plan.md');
    const done = await tool('doc_open_document', { path: 'notes/plan.md' });
    expect(done.result).toMatchObject({ filePath: 'Notes/plan.md', displayTitle: 'plan.md' });
    expect(done.result!.uri).toMatch(/\/Notes\/plan\.md$/);
    expect(await rows()).toHaveLength(1);
  });

  it.each(DOORS)('%s moves an old row, and does not make a second', async (_door, open, chat) => {
    const old = await leaveRow('./notes/plan.md', true, chat());
    await open('Notes/plan.md');
    expect(await rows(chat())).toEqual([expect.objectContaining({ id: old, filePath: 'Notes/plan.md', isActive: true })]);
  });

  it('several old rows become one, and the open one keeps its id', async () => {
    await leaveRow('Notes/plan.md', false);
    const open = await leaveRow('notes/plan.md');
    await leaveRow('./Notes/plan.md', false);
    await openInChat('NOTES/plan.md');
    expect(await rows()).toEqual([expect.objectContaining({ id: open, filePath: 'Notes/plan.md', isActive: true })]);
  });

  it('opens a document that was closed under another spelling by its old row', async () => {
    const closed = await leaveRow('notes/plan.md', false);
    await openInChat('Notes/plan.md');
    expect(await rows()).toEqual([expect.objectContaining({ id: closed, filePath: 'Notes/plan.md', isActive: true })]);
  });

  it('leaves the rows of other chats, other stores and other documents', async () => {
    const [here, hereChat] = [store, chatId];
    await newStore('database');
    await writeDatabaseDocument(store, 'Notes/plan.md', 'another plan');
    const elsewhere = await leaveRow('notes/plan.md', true, hereChat);
    const otherStore = store;
    store = here;
    const otherChat = await leaveRow('notes/plan.md');
    chatId = hereChat;
    await writeDatabaseDocument(store, 'Notes/plan.md.md', 'a longer name');
    const other = await leaveRow('notes/plan.md.md');
    await openInChat('Notes/plan.md');
    const at = async (id: string) => (await repos().chatDocuments.findById(id))?.filePath;
    expect([await at(elsewhere), await at(otherChat), await at(other)]).toEqual(['notes/plan.md', 'notes/plan.md', 'notes/plan.md.md']);
    expect(otherStore).not.toBe(store);
  });

  it('two documents that differ in an accented capital stay two', async () => {
    await writeDatabaseDocument(store, 'Café.md', 'one');
    await writeDatabaseDocument(store, 'CAFÉ.md', 'two');
    await openInChat('Café.md');
    expect(await tool('doc_focus', { path: 'CAFÉ.md', line: 1 })).toMatchObject({ success: false, error: 'No open document matches "CAFÉ.md".' });
    await openInChat('CAFÉ.md');
    expect((await pathsOpen()).sort()).toEqual(['CAFÉ.md', 'Café.md']);
    const focused = await tool('doc_focus', { path: 'CAFÉ.md', line: 1 });
    expect(focused.result).toMatchObject({ filePath: 'CAFÉ.md' });
  });

  it('an uploaded file too has one row, under its own name', async () => {
    await storeMountFile({
      mountPointId: store, relativePath: 'Maps/Harbor.txt', data: Buffer.from('soundings'), originalMimeType: 'text/plain', enqueueEmbedding: false,
    });
    expect([await openWithTool('maps/harbor.txt'), await openInChat('Maps/Harbor.txt')]).toEqual(['Maps/Harbor.txt', 'Maps/Harbor.txt']);
    expect(await pathsOpen()).toEqual(['Maps/Harbor.txt']);
  });

  it('a new document is recorded by the path it was made at', async () => {
    const made = await tool('doc_open_document', { path: './Notes//tides.md', create: true });
    expect(made.result).toMatchObject({ filePath: 'Notes/tides.md', isNew: true });
    expect(await pathsOpen()).toEqual(['Notes/tides.md']);
    const response = await handleOpenDocument(post({ scope: 'document_store', mountPoint: store, targetFolder: 'Notes/' }), chatId, routeContext());
    expect((await response.json()).document.filePath).toBe('Notes/Untitled Document.md');
  });

  it.each(['Notes/plan.md', 'notes/plan.md', './Notes/PLAN.md'])('doc_focus finds it by %s', async (typed) => {
    const old = await leaveRow('./notes/plan.md');
    expect((await tool('doc_focus', { path: typed, line: 2 })).result).toMatchObject({ chatDocumentId: old });
    await openInChat('Notes/plan.md');
    expect((await tool('doc_focus', { path: typed, line: 2 })).result).toMatchObject({ chatDocumentId: old, filePath: 'Notes/plan.md' });
  });

  it.each(['Notes/other.md', '../Notes/plan.md', '/Notes/plan.md'])('doc_focus answers as before for %s', async (typed) => {
    await openInChat('Notes/plan.md');
    expect(await tool('doc_focus', { path: typed, line: 2 }))
      .toMatchObject({ success: false, error: `No open document matches "${typed}".` });
  });

  it('doc_focus tells a character nothing of a closed document, by any spelling', async () => {
    await writeDatabaseDocument(store, 'Notes/secret.md', '---\ncharacter_read: false\n---\nhidden');
    await leaveRow('notes/secret.md');
    for (const typed of ['notes/secret.md', './Notes/SECRET.md']) {
      expect(await executeDocEditTool('doc_focus', { path: typed, line: 1 } as never, {
        userId: SINGLE_USER_ID, chatId, characterId: 'char-mirela',
      } as never)).toMatchObject({ success: false, error: `No open document matches "${typed}".` });
    }
  });

  it('a damaged row of another document does not keep this one from being opened', async () => {
    const [old, damaged] = [await leaveRow('notes/plan.md'), await leaveRow('elsewhere.md')];
    getRawDatabase()!.prepare(`UPDATE chat_documents SET createdAt = 'never' WHERE id = ?`).run(damaged);
    expect(await openInChat('Notes/plan.md')).toBe('Notes/plan.md');
    expect(await rows()).toEqual([expect.objectContaining({ id: old, filePath: 'Notes/plan.md' })]);
  });

  it('a rename follows it, whichever way it was opened', async () => {
    const old = await leaveRow('./notes/plan.md');
    await openWithTool('notes/plan.md');
    expect(await tool('doc_move_file', { path: 'Notes/plan.md', new_path: 'Notes/course.md' })).toMatchObject({ success: true });
    expect(await rows()).toEqual([expect.objectContaining({ id: old, filePath: 'Notes/course.md' })]);
    expect((await handleRenameDocument(post({ chatDocumentId: old, newTitle: 'heading' }), chatId, routeContext())).status).toBe(200);
    expect(await pathsOpen()).toEqual(['Notes/heading.md']);
  });

  it('two opens at once make one row', async () => {
    await leaveRow('./notes/plan.md');
    await leaveRow('NOTES/plan.md');
    await Promise.all([openInChat('notes/plan.md'), openInChat('Notes/plan.md'), openWithTool('Notes/PLAN.md')]);
    expect(await rows()).toEqual([expect.objectContaining({ filePath: 'Notes/plan.md', isActive: true })]);
  });

  it('when the open documents cannot be read, the open fails and the old row stays', async () => {
    const before = await leaveRow('notes/plan.md');
    const { hits, result } = await whileReadsFail(getRawDatabase()!, (sql) => /FROM\s+"?chat_documents/i.test(sql),
      () => tool('doc_open_document', { path: 'Notes/plan.md' }), 1);
    expect(hits).toBeGreaterThan(0);
    expect(result).toMatchObject({ success: false });
    expect(await rows()).toEqual([expect.objectContaining({ id: before, filePath: 'notes/plan.md' })]);
  });

  it('in the job child, the parent makes one row of it', async () => {
    const old = await leaveRow('./notes/plan.md', false);
    await inJobChild(async () => {
      expect(await openWithTool('notes/plan.md')).toBe('Notes/plan.md');
      expect(await openWithTool('Notes/plan.md')).toBe('Notes/plan.md');
      // The job's own reads have the one document.
      expect(await pathsOpen()).toEqual(['Notes/plan.md']);
    });
    expect(await rows()).toEqual([expect.objectContaining({ id: old, filePath: 'Notes/plan.md', isActive: true })]);
  });

  const renameInChat = async (chatDocumentId: string, newTitle: string) =>
    expect((await handleRenameDocument(post({ chatDocumentId, newTitle }), chatId, routeContext())).status).toBe(200);

  it('a rename made while a job runs is not undone when the job\'s open is applied', async () => {
    const old = await leaveRow('notes/plan.md');
    await inJobChild(() => openWithTool('Notes/plan.md'), () => renameInChat(old, 'course'));
    // In the folder as the row spelled it.
    expect(await repos().chatDocuments.findById(old)).toMatchObject({ filePath: 'notes/course.md', isActive: true });
  });

  it('nor is the tab closed that such a rename left, when the job had taken it for a second one', async () => {
    const other = await leaveRow('notes/plan.md');
    const one = await leaveRow('Notes/plan.md');
    await inJobChild(async () => {
      await openWithTool('Notes/plan.md');
      expect(await rows()).toHaveLength(1);
    }, () => renameInChat(other, 'course'));
    const renamed = (await rows()).filter((row) => row.filePath.toLowerCase() === 'notes/course.md');
    expect(renamed).toEqual([expect.objectContaining({ isActive: true })]);
    expect([one, other]).toContain(renamed[0].id);
  });

  it('a row that the person\'s own open has corrected while a job runs is the one the job opens', async () => {
    const old = await leaveRow('notes/plan.md');
    await inJobChild(() => openWithTool('Notes/plan.md'), () => openInChat('NOTES/plan.md'));
    expect(await rows()).toEqual([expect.objectContaining({ id: old, filePath: 'Notes/plan.md' })]);
  });

  it.each(['notes/plan.md', 'Notes/plan.md'])('a row at %s that still has its store by name is given the id', async (filePath) => {
    const { name } = (await repos().docMountPoints.findById(store))!;
    const { id } = await repos().chatDocuments.openDocument(chatId, { filePath, scope: 'document_store', mountPoint: name });
    await openInChat('Notes/plan.md');
    expect(await repos().chatDocuments.findByChatId(chatId))
      .toEqual([expect.objectContaining({ id, filePath: 'Notes/plan.md', mountPoint: store })]);
  });

  /** A blank by Document Mode in a folder. */
  const blankIn = async (targetFolder: string) => {
    const response = await handleOpenDocument(post({ scope: 'document_store', mountPoint: store, targetFolder }), chatId, routeContext());
    return (await response.json()).document.filePath as string;
  };
  const entries = async () => (await repos().docMountFileLinks.findByMountPointId(store)).map((link) => link.relativePath).sort();

  it('a new document in a folder spelled otherwise is recorded and answered as the store has it', async () => {
    const made = await tool('doc_open_document', { path: 'notes/new.md', create: true });
    expect(made.result).toMatchObject({ filePath: 'Notes/new.md', uri: expect.stringMatching(/\/Notes\/new\.md$/) });
    const deeper = await tool('doc_open_document', { path: 'NOTES/Tides/low.md', create: true });
    expect(deeper.result).toMatchObject({ filePath: 'Notes/Tides/low.md' });
    expect(await blankIn('notes/tides')).toBe('Notes/Tides/Untitled Document.md');
    expect((await pathsOpen()).sort()).toEqual((await entries()).filter((entry) => entry !== 'Notes/plan.md'));
  });

  it('and so it is in the job child, in a folder the job has just made too', async () => {
    await inJobChild(async () => {
      for (const [asked, recorded] of [['notes/new.md', 'Notes/new.md'], ['Charts/a.md', 'Charts/a.md'], ['charts/b.md', 'Charts/b.md']]) {
        expect((await tool('doc_open_document', { path: asked, create: true })).result).toMatchObject({ filePath: recorded });
      }
    });
    expect(await entries()).toEqual(['Charts/a.md', 'Charts/b.md', 'Notes/new.md', 'Notes/plan.md']);
    expect((await pathsOpen()).sort()).toEqual(['Charts/a.md', 'Charts/b.md', 'Notes/new.md']);
  });

  it.each(['doc_mount_file_links', 'doc_mount_folders'])('a new document is not made when its path cannot be looked up in %s', async (table) => {
    const reads = new RegExp(`FROM\\s+"?${table}\\b`, 'i');
    const { hits, result } = await whileReadsFail(getRawMountIndexDatabase()!, (sql) => reads.test(sql),
      () => tool('doc_open_document', { path: 'notes/new.md', create: true }));
    expect(hits).toBeGreaterThan(0);
    expect(result).toMatchObject({ success: false });
    expect(await entries()).toEqual(['Notes/plan.md']);
    expect(await rows()).toEqual([]);
  });
});

it('in a project\'s own store, by project scope', async () => {
  await newStore('database');
  const project = await repos().projects.create({ name: `The harbor ${counter}`, allowAnyCharacter: true, characterRoster: [] } as never);
  await writeDatabaseDocument((await repos().projects.findByIdRaw(project.id))!.officialMountPointId!, 'Notes/plan.md', 'the plan');
  await repos().chats.update(chatId, { projectId: project.id } as never);
  const { id: old } = await repos().chatDocuments.openDocument(chatId, { filePath: './notes/plan.md', scope: 'project', mountPoint: null });
  const response = await handleOpenDocument(post({ filePath: 'NOTES/plan.md', scope: 'project' }), chatId, routeContext());
  expect((await response.json()).document).toMatchObject({ id: old, filePath: 'Notes/plan.md' });
  expect(await rows()).toHaveLength(1);
});

describe('in a folder store', () => {
  beforeEach(async () => {
    await newStore('filesystem');
    await fs.mkdir(path.join(folder, 'Notes'));
    await fs.writeFile(path.join(folder, 'Notes/Café.md'), 'the plan');
  });

  it.each(DOORS)('%s opens one document once, by the path in its plain form', async (_door, open, chat) => {
    expect([await open('./Notes/Café.md'), await open('Notes//Café.md')]).toEqual(['Notes/Café.md', 'Notes/Café.md']);
    expect(await pathsOpen(chat())).toEqual(['Notes/Café.md']);
  });

  it('a disk that ignores letter case has one document, and one that does not has two', async () => {
    if (!diskFoldsCase) {
      await fs.mkdir(path.join(folder, 'notes'));
      await fs.writeFile(path.join(folder, 'notes/CAFÉ.md'), 'another plan');
    }
    const old = await leaveRow('notes/CAFÉ.md');
    await openInChat('notes/CAFÉ.md');
    await openWithTool('Notes/Café.md');
    expect((await pathsOpen()).sort()).toEqual(diskFoldsCase ? ['Notes/Café.md'] : ['Notes/Café.md', 'notes/CAFÉ.md']);
    expect((await tool('doc_focus', { path: 'notes/CAFÉ.md', line: 1 })).result).toMatchObject({ chatDocumentId: old });
  });

  (process.platform === 'win32' ? it.skip : it)('a path through a symbolic link stays the path that was opened', async () => {
    await fs.symlink('Notes', path.join(folder, 'alias'));
    await fs.symlink('Notes/Café.md', path.join(folder, 'short.md'));
    expect([await openInChat('alias/Café.md'), await openInChat('short.md')]).toEqual(['alias/Café.md', 'short.md']);
    expect((await pathsOpen()).sort()).toEqual(['alias/Café.md', 'short.md']);
  });

  it('an upload the store keeps in the database has one row, under its own name', async () => {
    await storeMountFile({
      mountPointId: store, relativePath: 'Maps/Harbor.webp', data: Buffer.from('soundings'), originalMimeType: 'application/octet-stream',
      assetStorage: 'database', enqueueEmbedding: false,
    } as never);
    expect(await fs.stat(path.join(folder, 'Maps/Harbor.webp')).then(() => 'on disk', () => 'in the database')).toBe('in the database');
    await leaveRow('maps/harbor.webp');
    expect(await openInChat('MAPS/harbor.webp')).toBe('Maps/Harbor.webp');
    expect(await pathsOpen()).toEqual(['Maps/Harbor.webp']);
  });
});
