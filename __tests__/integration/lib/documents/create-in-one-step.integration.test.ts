/**
 * A new document is made in one step (refactor 5.1, S10.P3, L197): with its text,
 * and only where nothing is. Three writers made a blank and then wrote into it, or
 * wrote without looking: a save of the Writing Assistant, a history's documents,
 * and what a custom tool files. A write that failed left the blank behind, and a
 * file that took the name meanwhile was written over.
 *
 * A real instance and both kinds of store. The writes really fail: the database is
 * full, or the disk is.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/manager');
// An ES module Jest cannot load; the Console reaches it through the theme tools.
jest.mock('fontkit', () => ({}));
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/background-jobs/processor', () => ({
  ...jest.requireActual('@/lib/background-jobs/processor'), ensureProcessorRunning: jest.fn(),
}));
// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'), enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import crypto from 'node:crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { fillDiskAt } from '../../../helpers/failing-writes';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { WRITING_OUTPUT_KIND } from '@/lib/brahma-console/writing-output';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { createEntryDocument, createHistoryDocument } from '@/lib/history/store';
import { createFolder } from '@/lib/mount-index/folder-ops';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { applyFileEffects } from '@/lib/pascal/file-effects';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { POST } from '@/server/routes/v1/brahma-console/[id]/route';

jest.setTimeout(60_000);

/** Too long for what is left of a full database, while a blank still fits. */
const longText = () => `# The Tides of ${crypto.randomUUID()}\n\n${'High water at noon. '.repeat(40_000)}\n`;
const RIVAL = 'The harbor master wrote this.\n';

let instance: RealInstance;
let root: string;
let undo: Array<() => void> = [];
let counter = 0;
/** Another one for every test: a text the database has already needs no room. */
let LONG: string;
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

/** Be the parent (the real repositories) or the job child (its proxy). */
function be(role: 'parent' | 'child') {
  if (role === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  _resetRepositoriesForTesting();
}

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('create-in-one-step', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'create-in-one-step-'));
}, 240_000);
const mend = () => {
  for (const step of undo.splice(0).reverse()) step();
  jest.restoreAllMocks();
};
afterEach(() => { mend(); be('parent'); });
afterAll(async () => {
  delete process.env.QUILLTAP_JOB_CHILD;
  await instance?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

/** Run `work` in the job child, and answer with what it buffered for the parent. */
async function inJobChild<T>(work: () => Promise<T>) {
  be('child');
  __resetProxyCacheForTesting();
  return runWithJobScope('job-turn', async () => ({ answer: await work(), writes: flushPendingWrites() })).finally(() => be('parent'));
}

const KINDS = ['database', 'filesystem'] as const;
let store: string;
let folder: string;

async function newStore(mountType: (typeof KINDS)[number]): Promise<void> {
  counter += 1;
  LONG = longText();
  folder = mountType === 'filesystem' ? await fs.mkdtemp(path.join(root, 'store-')) : '';
  store = (await repos().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: folder, mountType, storeType: 'documents', includePatterns: [], excludePatterns: [],
    enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

/** The text at a path as the store has it, or null where nothing is. Read beneath the code under test. */
async function textAt(rel: string): Promise<string | null> {
  if (folder) return fs.readFile(path.join(folder, rel), 'utf-8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
  const row = index().prepare(
    `SELECT d.content AS content FROM doc_mount_file_links l JOIN doc_mount_documents d ON d.fileId = l.fileId
     WHERE l.mountPointId = ? AND l.relativePath = ?`,
  ).get(store, rel) as { content: string } | undefined;
  return row ? row.content : null;
}

/** Every file under a folder of the store. */
async function filesIn(dir: string): Promise<string[]> {
  if (folder) return (await fs.readdir(path.join(folder, dir)).catch(() => [] as string[])).map((name) => `${dir}/${name}`).sort();
  return (index().prepare('SELECT relativePath AS p FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath LIKE ? ORDER BY p')
    .all(store, `${dir}/%`) as Array<{ p: string }>).map(({ p }) => p);
}

/** Somebody else's file, past the code under test. On disk it is given a time of its own. */
async function put(rel: string, text: string): Promise<void> {
  if (folder) {
    const abs = path.join(folder, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
    await fs.utimes(abs, new Date(), new Date(Date.now() - 60_000 + Math.random() * 30_000));
    return;
  }
  await storeMountFile({
    mountPointId: store, relativePath: rel, data: Buffer.from(text), originalMimeType: 'text/markdown',
    originalFileName: path.posix.basename(rel), collisionStrategy: 'overwrite',
  } as never);
}

/** From now on no text of any length can be written: the disk, or the database, is full. */
async function fill(text: string): Promise<void> {
  if (folder) return fillDiskAt(text);
  const pages = index().pragma('page_count', { simple: true }) as number;
  index().pragma(`max_page_count = ${pages + 40}`);
  undo.push(() => { index().pragma('max_page_count = 4294967294'); });
}

/** Do `act` once, at the last moment before the store writes `text` into a file, or anything at all. */
function justBefore(text: string | null, act: () => Promise<void>): { done: () => boolean } {
  let done = false;
  const once = async () => { if (!done) { done = true; await act(); } };
  if (folder) {
    // The writer makes the parent folder after every check of the caller's, and before its own.
    const real = fs.mkdir.bind(fs) as (...args: unknown[]) => Promise<never>;
    jest.spyOn(fs, 'mkdir').mockImplementation((async (...args: unknown[]) => { const made = await real(...args); await once(); return made; }) as never);
  } else {
    const links = repos().docMountFileLinks;
    const real = links.linkDocumentContent.bind(links) as (input: { content: string }) => Promise<never>;
    jest.spyOn(links, 'linkDocumentContent').mockImplementation((async (input: { content: string }) => {
      if (text === null || input.content === text) await once();
      return real(input);
    }) as never);
  }
  return { done: () => done };
}

describe.each(KINDS)('in a %s store', (mountType) => {
  beforeEach(() => newStore(mountType));
  const onlyInDatabase = (name: string, test: () => Promise<void>) => { if (mountType === 'database') it(name, test); };

  describe('a save of the Writing Assistant', () => {
    const PIECE = 'Drafts/tides.md';
    let chatId: string;
    let messageId: string;

    const write = async (content: string) => {
      const at = new Date().toISOString();
      chatId = (await repos().chats.create({ userId: SINGLE_USER_ID, title: 'A piece', participants: [], chatType: 'brahma', consoleMode: 'writing' } as never)).id;
      messageId = crypto.randomUUID();
      await repos().chats.addMessage(chatId, {
        id: messageId, type: 'message', role: 'ASSISTANT', content, systemKind: WRITING_OUTPUT_KIND, attachments: [], createdAt: at,
      } as never);
    };
    const save = async (over: object = {}) => {
      const answer = await POST(
        new Request(`http://localhost:3000/api/v1/brahma-console/${chatId}?action=save-output`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ messageId, mountPointId: store, folderPath: 'Drafts', filename: 'tides', ...over }),
        }),
        { params: Promise.resolve({ id: chatId }) },
      );
      return { status: answer.status, body: await answer.json() as { error?: string; path?: string } };
    };

    it('that fails leaves nothing, and the next one works', async () => {
      await write(LONG);
      await fill(LONG);
      expect((await save()).status).toBe(500);
      mend();
      expect(await textAt(PIECE)).toBeNull();
      expect(await filesIn('Drafts')).toEqual([]);
      expect(await save()).toMatchObject({ status: 200, body: { path: PIECE } });
      expect(await textAt(PIECE)).toBe(LONG);
    });

    it('keeps a file that takes the name between the look and the write', async () => {
      await write('The piece.');
      const rival = justBefore('The piece.', () => put(PIECE, RIVAL));
      expect((await save()).status).toBe(409);
      expect(rival.done()).toBe(true);
      expect(await textAt(PIECE)).toBe(RIVAL);
    });

    it('over a file that is changed while it is written over keeps the change, and can be asked for again', async () => {
      await write('The piece.');
      await put(PIECE, 'An older draft.');
      const taken = await save();
      expect([taken.status, 'code' in taken.body]).toEqual([409, false]);
      const rival = justBefore('The piece.', () => put(PIECE, RIVAL));
      const answer = await save({ onConflict: 'overwrite' });
      expect(rival.done()).toBe(true);
      expect(answer).toMatchObject({ status: 409, body: { code: 'CHANGED_ELSEWHERE', error: expect.stringContaining('changed') } });
      expect(await textAt(PIECE)).toBe(RIVAL);
      mend();
      expect((await save({ onConflict: 'overwrite' })).status).toBe(200);
      expect(await textAt(PIECE)).toBe('The piece.');
    });

    onlyInDatabase('over a file that cannot be read writes nothing', async () => {
      await write('The piece.');
      await put(PIECE, RIVAL);
      const { hits, result } = await whileReadsFail(
        index(), (sql) => /FROM "?doc_mount_documents/i.test(sql), () => save({ onConflict: 'overwrite' }));
      expect(hits).toBeGreaterThan(0);
      expect(result?.status).toBe(500);
      expect(await textAt(PIECE)).toBe(RIVAL);
    });

    it('of a blank file there asks first: an empty document is a document', async () => {
      await write('The piece.');
      await put(PIECE, '');
      expect((await save()).status).toBe(409);
      expect(await textAt(PIECE)).toBe('');
      expect((await save({ onConflict: 'overwrite' })).status).toBe(200);
      expect(await textAt(PIECE)).toBe('The piece.');
    });

    it('goes over an uploaded file when asked, and never over a folder', async () => {
      await write('The piece.');
      await storeMountFile({
        mountPointId: store, relativePath: PIECE, data: Buffer.from(RIVAL), originalMimeType: 'text/markdown', originalFileName: 'tides.md',
        collisionStrategy: 'overwrite', treatNativeTextAsDocument: false, assetStorage: 'database', enqueueEmbedding: false,
      } as never);
      expect((await save()).status).toBe(409);
      expect((await save({ onConflict: 'overwrite' })).status).toBe(200);
      expect(await textAt(PIECE)).toBe('The piece.');

      await createFolder({ mountPointId: store, relativePath: 'Drafts/log.md' });
      expect((await save({ filename: 'log' })).status).toBe(409);
      const refused = await save({ filename: 'log', onConflict: 'overwrite' });
      expect(refused.status).toBe(folder ? 500 : 400);
    });

    it('of two at once makes one file, and the other is asked about it', async () => {
      await write('The piece.');
      const answers = await Promise.all([save(), save()]);
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
      expect(await filesIn('Drafts')).toEqual([PIECE]);
      expect(await textAt(PIECE)).toBe('The piece.');
    });
  });

  describe('a history', () => {
    const ENTRY = 'Knowledge/History/2026-12-01.md';

    onlyInDatabase('whose text cannot be written keeps no blank, though nothing can be taken back', async () => {
      await fill(LONG);
      index().exec("CREATE TEMP TRIGGER stuck BEFORE DELETE ON doc_mount_file_links BEGIN SELECT RAISE(ABORT, 'the disk is failing'); END");
      undo.push(() => { index().exec('DROP TRIGGER stuck'); });
      await expect(createHistoryDocument(store, ENTRY, LONG)).rejects.toThrow();
      mend();
      expect(await textAt(ENTRY)).toBeNull();
      expect(await createHistoryDocument(store, ENTRY, LONG)).toBe(true);
      expect(await textAt(ENTRY)).toBe(LONG);
    });

    it('whose store is frozen while a document is being made has the whole of it', async () => {
      const frozen = justBefore(null, async () => { await repos().docMountPoints.update(store, { enabled: false } as never); });
      await createHistoryDocument(store, ENTRY, LONG).catch(() => undefined);
      expect(frozen.done()).toBe(true);
      // Never a blank, which a frozen store does not give up again.
      expect(await textAt(ENTRY)).toBe(LONG);
    });

    it('whose text cannot be written once leaves nothing either', async () => {
      await fill(LONG);
      await expect(createHistoryDocument(store, ENTRY, LONG)).rejects.toThrow();
      mend();
      expect(await filesIn('Knowledge/History')).toEqual([]);
      expect(await createHistoryDocument(store, ENTRY, LONG)).toBe(true);
    });

    it('keeps a file that takes the name, and files the entry under the next', async () => {
      const rival = justBefore('The entry.', () => put(ENTRY, RIVAL));
      expect(await createEntryDocument(store, '2026-12-01', 'The entry.')).toBe('Knowledge/History/2026-12-01-2.md');
      expect(rival.done()).toBe(true);
      expect(await textAt(ENTRY)).toBe(RIVAL);
      expect(await textAt('Knowledge/History/2026-12-01-2.md')).toBe('The entry.');
    });

    onlyInDatabase('made in the job child leaves a file that came before the job was saved', async () => {
      const { answer, writes } = await inJobChild(() => createEntryDocument(store, '2026-12-01', 'The entry.'));
      expect(answer).toBe(ENTRY);
      await put(ENTRY, RIVAL);
      await applyWritesUnsafe('job-sweep', writes, 'HISTORY_SWEEP');
      expect(await filesIn('Knowledge/History')).toEqual([ENTRY]);
      expect(await textAt(ENTRY)).toBe(RIVAL);
    });

    it('gives two entries of one day, filed at once, a name each', async () => {
      const paths = await Promise.all(['One.', 'Two.'].map((text) => createEntryDocument(store, '2026-12-01', text)));
      expect([...paths].sort()).toEqual(['Knowledge/History/2026-12-01-2.md', ENTRY]);
      expect(await Promise.all(paths.map(textAt))).toEqual(['One.', 'Two.']);
    });
  });

  describe('a document that a custom tool files', () => {
    const TAKEN = 'Findings/2026-12-01 Tides 0101.md';
    const FREE = 'Findings/2026-12-01 Tides 0202.md';
    const nowMs = Date.parse('2026-12-01T18:00:00.000Z');
    let projectId: string;

    beforeEach(async () => {
      projectId = (await repos().projects.create({ name: `Survey ${counter}` } as never)).id;
      const own = (await repos().projects.findByIdRaw(projectId))!.officialMountPointId!;
      if (folder) await repos().docMountPoints.update(own, { mountType: 'filesystem', basePath: folder } as never);
      store = own;
    });
    /** The suffixes the engine draws, in order; then the last one for ever. */
    const draws = (...bytes: number[]) => {
      const real = crypto.randomBytes.bind(crypto) as (size: number) => Buffer;
      let n = 0;
      jest.spyOn(crypto, 'randomBytes').mockImplementation(((size: number) =>
        (size === 2 ? Buffer.alloc(2, bytes[Math.min(n++, bytes.length - 1)]) : real(size))) as never);
    };
    const file = (filings = 1) => applyFileEffects({
      userId: SINGLE_USER_ID, chatId: crypto.randomUUID(), toolName: 'tide_table', toolTitle: 'Tide table', projectId, chatTitle: null,
      characterId: null, characterName: null, nowMs,
      filings: Array.from({ length: filings }, (_, i) => ({ index: i, file: { store: 'project', folder: 'Findings', title: 'Tides', content: `High ${i}.` } })),
    } as never);

    it('leaves a file that has its name alone, and draws another', async () => {
      await put(TAKEN, RIVAL);
      draws(1, 2);
      expect(await file()).toHaveLength(1);
      expect(await textAt(TAKEN)).toBe(RIVAL);
      expect(await textAt(FREE)).toContain('High 0.');
    });

    it('stops drawing when every name is taken, and files nothing', async () => {
      await put(TAKEN, RIVAL);
      draws(1);
      expect(await file()).toEqual([]);
      expect(await filesIn('Findings')).toEqual([TAKEN]);
      expect(await textAt(TAKEN)).toBe(RIVAL);
    });

    it('filed twice in one turn of the job child, under one drawn name, lands twice', async () => {
      draws(1, 1, 2);
      const { answer: applied, writes } = await inJobChild(() => file(2));
      await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN');
      expect(applied).toHaveLength(2);
      expect(await textAt(TAKEN)).toContain('High 0.');
      expect(await textAt(FREE)).toContain('High 1.');
    });

    onlyInDatabase('in the job child, whose name is taken before the turn is saved, is refused and that file kept', async () => {
      draws(1);
      const { writes } = await inJobChild(() => file());
      await put(TAKEN, RIVAL);
      await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN');
      expect(await filesIn('Findings')).toEqual([TAKEN]);
      expect(await textAt(TAKEN)).toBe(RIVAL);
    });
  });
});
