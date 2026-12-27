/**
 * Document Mode's rename and delete on a file closed to characters on disk since
 * the last scan: `character_read: false` was added in another program, so the
 * index still says the file is open.
 *
 * The routes are the person's, and the flags never limit the person: both work.
 * What they must not do is tell the chat, whose characters may not know of the
 * file. A character asking for the same through a tool is told that no file is
 * there.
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

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { POST as DOCUMENTS_POST } from '@/server/routes/v1/documents/route';
import { handleDeleteDocument, handleRenameDocument } from '@/server/routes/v1/chats/[id]/actions/documents';

const API = 'http://localhost:3000/api/v1';
const CALM = '---\nmood: calm\n---\nThe lantern is lit.';
const CLOSED = '---\ncharacter_read: false\n---\nThe lantern keeper lied.';

let instance: RealInstance;
let root: string;
let store: string;

const at = (relativePath: string) => path.join(root, relativePath);
const textAt = (relativePath: string) => fs.readFile(at(relativePath), 'utf-8').catch(() => null);
const linkAt = (relativePath: string) => getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath);
const scan = async () => scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
const post = (url: string, body: object) => new Request(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const useTool = (tool: string, input: object) => executeDocEditTool(tool as never, { mount_point: store, ...input } as never, {
  userId: SINGLE_USER_ID,
  characterId: 'char-mirela',
  mountPool: {
    characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [], projectMountPointIds: [store], globalMountPointId: null,
  },
} as never);

beforeAll(async () => {
  instance = await startRealInstance('closed-file-in-document-mode');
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
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'closed-in-document-mode-')));
  ({ id: store } = await getRepositories().docMountPoints.create({
    name: `Shelf ${path.basename(root)}`, basePath: root, mountType: 'filesystem', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never));
  await fs.mkdir(at('Letters'));
  await fs.symlink(at('Letters'), at('Post'));
  for (const name of ['Letters/keeper.md', 'Letters/quay.md']) {
    await fs.writeFile(at(name), CALM);
    await fs.utimes(at(name), new Date('2026-01-01'), new Date('2026-01-01'));
  }
  await scan();
  await fs.writeFile(at('Letters/keeper.md'), CLOSED);
  expect(await linkAt('Letters/keeper.md')).toMatchObject({ allowCharacterRead: true });
});

afterEach(async () => {
  const { docMountFileLinks, docMountPoints } = getRepositories();
  for (const link of await docMountFileLinks.findByMountPointId(store)) await docMountFileLinks.deleteWithGC(link.id);
  await docMountPoints.delete(store);
  await fs.rm(root, { recursive: true, force: true });
});

/** Rename or delete a document the chat has open; what the route answered, and what the chat was told. */
async function inChat(action: 'rename' | 'delete', filePath: string) {
  const repos = getRepositories();
  const chat = await repos.chats.create({ userId: SINGLE_USER_ID, title: 'The harbor', participants: [] } as never);
  const { id: chatDocumentId } = await repos.chatDocuments.openDocument(chat.id, {
    filePath, scope: 'document_store', mountPoint: store, displayTitle: path.posix.basename(filePath),
  });
  const handle = action === 'rename' ? handleRenameDocument : handleDeleteDocument;
  const res = await handle(
    post(`${API}/chats/${chat.id}?action=${action}-document`, { chatDocumentId, ...(action === 'rename' ? { newTitle: 'moved.md' } : {}) }),
    chat.id,
    { user: { id: SINGLE_USER_ID }, repos } as never,
  );
  return {
    status: res.status,
    answer: await res.json() as { librarianMessage: unknown },
    told: JSON.stringify(await repos.chats.getMessages(chat.id)),
    open: (await repos.chatDocuments.findOpenForChat(chat.id)).map((doc) => doc.filePath),
  };
}

const standalone = (action: 'rename' | 'delete', filePath: string) => DOCUMENTS_POST(
  post(`${API}/documents?action=${action}-document`, {
    filePath, scope: 'document_store', mountPoint: store, ...(action === 'rename' ? { newTitle: 'moved.md' } : {}),
  }),
);

// `Post` is a link to the folder: the file has its entry under its own path.
describe.each(['Letters', 'Post'])('a file closed on disk since the last scan, opened in Document Mode as %s/keeper.md', (folder) => {
  it('is renamed for the person, stays closed, and the chat is not told', async () => {
    const done = await inChat('rename', `${folder}/keeper.md`);
    expect(done).toMatchObject({ status: 200, answer: { librarianMessage: null }, told: '[]', open: [`${folder}/moved.md`] });
    expect([await textAt('Letters/keeper.md'), await textAt('Letters/moved.md')]).toEqual([null, CLOSED]);
    // Before the next scan, and after it.
    for (const settle of [async () => undefined, scan]) {
      await settle();
      expect(await useTool('doc_read_file', { path: 'Letters/moved.md' })).toMatchObject({ success: false, error: 'File not found: Letters/moved.md' });
    }
    expect(await linkAt('Letters/keeper.md')).toBeNull();
    expect(await linkAt('Letters/moved.md')).toMatchObject({ allowCharacterRead: false, allowCharacterWrite: false, allowEmbed: false });
  });

  it('is deleted for the person, and the chat is not told', async () => {
    const done = await inChat('delete', `${folder}/keeper.md`);
    expect(done).toMatchObject({ status: 200, answer: { success: true, librarianMessage: null }, told: '[]', open: [] });
    expect(await textAt('Letters/keeper.md')).toBeNull();
    expect(await linkAt('Letters/keeper.md')).toBeNull();
    expect(await textAt('Letters/quay.md')).toBe(CALM);
  });

  it('is renamed and deleted from the Document Mode tab that has no chat', async () => {
    expect((await standalone('rename', `${folder}/keeper.md`)).status).toBe(200);
    expect(await textAt('Letters/moved.md')).toBe(CLOSED);
    expect(await useTool('doc_read_file', { path: 'Letters/moved.md' })).toMatchObject({ success: false, error: 'File not found: Letters/moved.md' });
    expect((await standalone('delete', `${folder}/moved.md`)).status).toBe(200);
    expect(await textAt('Letters/moved.md')).toBeNull();
    expect(await linkAt('Letters/moved.md')).toBeNull();
  });

  it('is not there for a character who asks for the same', async () => {
    const file = `${folder}/keeper.md`;
    for (const [tool, input] of [['doc_move_file', { path: file, new_path: 'mine.md' }], ['doc_delete_file', { path: file }]] as const) {
      expect({ tool, ...(await useTool(tool, input)) }).toMatchObject({ tool, success: false, error: `File not found: ${file}` });
    }
    expect(await textAt('Letters/keeper.md')).toBe(CLOSED);
  });
});

it('the chat is told of a file that is still open', async () => {
  const renamed = await inChat('rename', 'Letters/quay.md');
  expect(renamed).toMatchObject({ status: 200, open: ['Letters/moved.md'] });
  expect(renamed.answer.librarianMessage).not.toBeNull();
  expect(renamed.told).toContain('moved.md');
  expect((await inChat('delete', 'Letters/moved.md')).told).toContain('moved.md');
});

it('the chat is not told of a folder in Disguises/, and is told of any other', async () => {
  const repos = getRepositories();
  const chat = await repos.chats.create({ userId: SINGLE_USER_ID, title: 'The harbor', participants: [] } as never);
  await fs.mkdir(at('Disguises'));
  await fs.symlink(at('Disguises'), at('Masks'));
  const run = async (tool: string, input: object) => expect({ tool, ...(await executeDocEditTool(
    tool as never, { mount_point: store, ...input } as never, { userId: SINGLE_USER_ID, chatId: chat.id, operatorOverride: true } as never,
  )) }).toMatchObject({ tool, success: true });
  // By its own path, through a link that does not say so, and at either end of a move.
  await run('doc_create_folder', { path: 'Disguises/Lord Ashcombe' });
  await run('doc_delete_folder', { path: 'Disguises/Lord Ashcombe' });
  await run('doc_create_folder', { path: 'Masks/Lady Verrin' });
  await run('doc_move_folder', { path: 'Disguises/Lady Verrin', new_path: 'Unmasked' });
  await run('doc_move_folder', { path: 'Unmasked', new_path: 'Disguises/Again' });
  expect(await repos.chats.getMessages(chat.id)).toEqual([]);
  await run('doc_create_folder', { path: 'Maps' });
  await run('doc_move_folder', { path: 'Maps', new_path: 'Charts' });
  await run('doc_delete_folder', { path: 'Charts' });
  expect((await repos.chats.getMessages(chat.id)).map((m) => 'systemKind' in m && m.systemKind))
    .toEqual(['folder-created-by-user', 'moved-by-user', 'folder-deleted-by-user']);
});
