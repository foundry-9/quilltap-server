/**
 * What a file does to a frozen store, and which stores cannot be frozen (refactor
 * 5.1, S9.P33, #1512). An export reads a frozen store like any other. An import
 * that is told to overwrite one is refused, by name, and an import freezes no
 * store that is here already. Quilltap General, Quilltap Uploads and Lantern
 * Backgrounds refuse to be frozen, by the route and an import; one that is found
 * frozen, or that a backup has frozen, stays so until a person opens it.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
// ESM only, and reached through the routes' imports.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({ renderMarkdownHtml: async (text: string) => text }));
jest.mock('@/lib/background-jobs/processor', () => ({ ...jest.requireActual('@/lib/background-jobs/processor'), ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
// The watcher queues a store's chunks two seconds after a write, and would outlast the suite.
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { withJobsHeld } from '../../../helpers/jobs-held';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { deleteUserData } from '@/lib/backup/restore/delete-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { beginStoreBuild, dropStoreBuild } from '@/lib/mount-index/store-builds';
import { settleInterruptedStoreWork } from '@/lib/mount-index/store-admin';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service';
import * as storeRoute from '@/server/routes/v1/mount-points/[id]/route';
import * as storesRoute from '@/server/routes/v1/mount-points/route';

/** The logger of `built-in-stores.ts`, made when that module was loaded. */
const storesLog = jest.mocked(logger.child).mock.results
  .find((_made, at) => (jest.mocked(logger.child).mock.calls[at][0] as { service?: string }).service === 'MountIndex:BuiltInStores')!.value as { warn: jest.Mock };

const POINTERS = ['generalMountPointId', 'userUploadsMountPointId', 'lanternBackgroundsMountPointId'] as const;

let instance: RealInstance;
let shelf: string;
let counter = 0;
const repos = () => getRepositories();
const row = async (id: string) => (await repos().docMountPoints.findById(id))!;
const setStore = (id: string, patch: object) => repos().docMountPoints.update(id, patch as never);
const contentsOf = (store: string) => JSON.stringify(
  ['doc_mount_file_links', 'doc_mount_folders', 'doc_mount_chunks'].map((table) =>
    getRawMountIndexDatabase()!.prepare(`SELECT * FROM ${table} WHERE mountPointId = ? ORDER BY id`).all(store)),
);

const makeStore = async (name: string, over: object = {}) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...over,
} as never)).id;

beforeAll(async () => {
  instance = await startRealInstance('frozen-store-files', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await ensureBuiltInStores();
}, 240_000);

afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  shelf = await makeStore(`Shelf ${++counter}`);
  await writeDatabaseDocument(shelf, 'tides.md', `The tide is in ${counter}.`);
});

const exported = async (selection: object): Promise<any> => assembleExportFromStream((async function* () {
  for await (const record of streamExportRecords({ scope: 'selected', includeMemories: false, ...selection } as never)) yield JSON.parse(JSON.stringify(record));
})() as never);
const shelfFile = () => exported({ type: 'document-stores', selectedIds: [shelf] });
const importOver = (file: unknown) =>
  executeImport(SINGLE_USER_ID, file as never, { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as never);

describe('an export', () => {
  it('has a frozen store with everything in it', async () => {
    const open = await shelfFile();
    await setStore(shelf, { enabled: false });
    const before = contentsOf(shelf);
    const frozen = await shelfFile();
    expect(frozen.data.documents).toEqual(open.data.documents);
    expect(frozen.data.documents).toHaveLength(1);
    expect(frozen.data.mountPoints[0].enabled).toBe(false);
    expect(contentsOf(shelf)).toBe(before);
  });
});

describe('an import that overwrites', () => {
  it('is refused for a frozen store, which keeps its contents, its settings and its switch, and is named', async () => {
    const file = await shelfFile();
    await writeDatabaseDocument(shelf, 'tides.md', 'The tide is out.');
    file.data.mountPoints[0].includePatterns = ['*.md'];
    await setStore(shelf, { enabled: false });
    const before = [contentsOf(shelf), JSON.stringify(await row(shelf))];

    const result = await importOver(file);

    expect([contentsOf(shelf), JSON.stringify(await row(shelf))]).toEqual(before);
    expect(result.warnings).toContainEqual(expect.stringMatching(new RegExp(`"Shelf ${counter}" is frozen, so it was left as it is`)));
    expect(result.imported.documentStores).toBe(0);
  });

  it('is refused for a frozen folder store too, whose settings are all that it would change', async () => {
    const id = await makeStore(`Attic ${counter}`, { basePath: instance.baseDir, mountType: 'filesystem', enabled: false, lastScannedAt: '2026-01-01T00:00:00.000Z' });
    const file = await shelfFile();
    Object.assign(file.data.mountPoints[0], { id, name: 'Renamed attic' });
    file.data.documents = [];
    const before = JSON.stringify(await row(id));
    expect((await importOver(file)).warnings.join(' ')).toMatch(/"Attic \d+" \("Renamed attic" in the file\) is frozen/);
    expect(JSON.stringify(await row(id))).toBe(before);
  });

  it('is refused for a character\'s frozen vault, however it is asked for', async () => {
    const character = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}`, description: 'Keeps the lamp.' } as never);
    const vault = (await repos().characters.findByIdRaw(character.id))!.characterDocumentMountPointId!;
    const file = await exported({ type: 'characters', selectedIds: [character.id] });
    await repos().characters.update(character.id, { description: 'Keeps two lamps.' } as never);
    await setStore(vault, { enabled: false });
    const before = contentsOf(vault);

    const result = await importOver(file);

    expect(contentsOf(vault)).toBe(before);
    expect((await row(vault)).enabled).toBe(false);
    expect((await repos().characters.findById(character.id))!.description).toBe('Keeps two lamps.');
    expect(result.warnings.join(' ')).toMatch(/is frozen/);
  });

  it('leaves a store that is frozen while the import runs', async () => {
    const file = await shelfFile();
    await writeDatabaseDocument(shelf, 'tides.md', 'The tide is out.');
    const create = repos().docMountPoints.create.bind(repos().docMountPoints);
    const spy = jest.spyOn(repos().docMountPoints, 'create').mockImplementation(async (...args) => {
      const made = await create(...args);
      await setStore(shelf, { enabled: false });
      return made;
    });
    const before = contentsOf(shelf);
    let result;
    try { result = await importOver(file); } finally { spy.mockRestore(); }
    expect(contentsOf(shelf)).toBe(before);
    expect(result.warnings.join(' ')).toMatch(/is frozen, so it was left as it is/);
    expect(await repos().docMountPoints.findAll()).not.toContainEqual(expect.objectContaining({ name: expect.stringContaining('being imported') }));
  });

  it('replaces an open store from a file that says it is frozen, and leaves it open, with a warning', async () => {
    const file = await shelfFile();
    await writeDatabaseDocument(shelf, 'tides.md', 'The tide is out.');
    file.data.mountPoints[0].enabled = false;
    const result = await importOver(file);
    expect((await readDatabaseDocument(shelf, 'tides.md')).content).toBe(`The tide is in ${counter}.`);
    expect((await row(shelf)).enabled).toBe(true);
    expect(result.warnings.join(' ')).toMatch(/"Shelf \d+" was frozen where it was exported.*does not freeze/);
  });
});

describe('a folder that an import names', () => {
  it('arrives frozen, and says that its folder has not been opened', async () => {
    const elsewhere = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'named-by-a-file-')));
    try {
      const file = await shelfFile();
      Object.assign(file.data.mountPoints[0], { id: crypto.randomUUID(), name: `Cellar ${counter}`, mountType: 'filesystem', basePath: elsewhere });
      file.data.documents = [];
      const result = await importOver(file);
      const made = (await repos().docMountPoints.findAll()).find((store) => store.name === `Cellar ${counter}`)!;
      expect(made).toMatchObject({ enabled: false });
      expect(made.lastScannedAt ?? null).toBeNull();
      expect((await repos().docMountPoints.findReadable()).map((store) => store.id)).not.toContain(made.id);
      expect(result.warnings.join(' ')).toMatch(/Nothing in the folder can be read yet/);
    } finally {
      await fs.rm(elsewhere, { recursive: true, force: true });
    }
  });
});

describe('a store that an import was building when the server stopped', () => {
  it('keeps the mark that hides it when it cannot be removed at once', async () => {
    const id = await beginStoreBuild(`Shelf ${counter}`);
    try {
      await settleInterruptedStoreWork();
      expect((await row(id)).conversionStatus).toBe('converting');
      expect((await repos().docMountPoints.findReadable()).map((store) => store.id)).not.toContain(id);
    } finally {
      dropStoreBuild(id);
    }
  });
});

describe('the built-in stores', () => {
  const patch = async (id: string, body: object) => {
    const answer = await storeRoute.PATCH(
      new Request(`http://localhost:3000/api/v1/mount-points/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ id }) } as never,
    );
    return { status: answer.status, body: await answer.json() as { error?: string } };
  };
  const listed = async (id: string) => {
    const answer = await storesRoute.GET(new Request('http://localhost:3000/api/v1/mount-points'));
    return ((await answer.json()) as { mountPoints: Array<{ id: string; builtIn?: boolean; enabled: boolean }> }).mountPoints.find((store) => store.id === id);
  };

  it.each(POINTERS)('%s: refuses to be frozen, under any name; found frozen it can be opened, once', async (pointer) => {
    const id = (await getBuiltInStoreIdOrThrow(pointer))!;
    const { name } = await row(id);
    expect((await patch(id, { name: `The Parlour ${pointer}` })).status).toBe(200);
    try {
      const refused = await patch(id, { enabled: false });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toMatch(/"The Parlour \w+" cannot be frozen/);
      expect((await row(id)).enabled).toBe(true);
      expect(await listed(id)).toMatchObject({ builtIn: true, enabled: true });

      // As an older version could leave it.
      await setStore(id, { enabled: false });
      await ensureBuiltInStores();
      expect((await row(id)).enabled).toBe(false);
      expect((await patch(id, { name: `The Parlour ${pointer}`, enabled: false })).status).toBe(200);
      expect((await patch(id, { enabled: true })).status).toBe(200);
      expect((await patch(id, { enabled: false })).status).toBe(409);
    } finally {
      await setStore(id, { enabled: true, name });
    }
  });

  it('any other store can be frozen, one with a built-in store\'s name too', async () => {
    expect((await patch(shelf, { enabled: false })).status).toBe(200);
    expect(await listed(shelf)).toMatchObject({ builtIn: false, enabled: false });
    const namesake = await makeStore('quilltap general (mine)');
    expect((await patch(namesake, { enabled: false })).status).toBe(200);
  });

  /** A chat opens and its first composed turn gets as far as the provider, which this suite does not have. */
  const aTurnRuns = async () => {
    const key = await repos().connections.createApiKey({ label: 'Bench key', provider: 'OPENAI', key_value: 'not-a-key', isActive: true, lastUsed: null } as never);
    const connectionProfileId = (await repos().connections.create({
      name: `Bench ${counter}`, provider: 'OPENAI', modelName: 'bench', isDefault: true, apiKeyId: key.id, parameters: {}, tags: [],
    } as never)).id;
    const { id: characterId } = await repos().characters.create({ name: `Perpetua ${counter}`, firstMessage: 'The kettle is on.' } as never);
    const at = new Date().toISOString();
    const chat = await repos().chats.create({
      title: 'The Kettle', tags: [], contextSummary: null,
      participants: [{ id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 0, isActive: true, status: 'active', connectionProfileId, hasHistoryAccess: true, createdAt: at, updatedAt: at }],
    } as never);
    await repos().chats.setOpeningState(chat.id, 'done');
    const frames = await new Response(await handleSendMessage(repos(), chat.id, SINGLE_USER_ID, { continueMode: true, purpose: 'opening' } as never)).text();
    expect(frames).not.toContain('"kind":"error"');
    expect(frames).toContain('"stage":"sending"');
    expect(JSON.stringify(await repos().chats.getMessages(chat.id))).toContain('The kettle is on.');
  };

  it.each(['replace', 'new-account'] as const)('come back frozen from a backup (%s) that has them frozen, and the report, the start and the card say so; each can be opened, once', async (mode) => {
    await setStore(shelf, { enabled: false });
    const ids = await Promise.all(POINTERS.map(async (pointer) => (await getBuiltInStoreIdOrThrow(pointer))!));
    for (const id of ids) await setStore(id, { enabled: false });
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    for (const id of ids) await setStore(id, { enabled: true });
    try {
      if (mode === 'replace') await withJobsHeld(() => deleteUserData());
      const summary = await restore(zipPath, { mode });
      const back = await Promise.all(POINTERS.map(async (pointer) => (await getBuiltInStoreIdOrThrow(pointer))!));
      for (const id of back) {
        const { name, enabled } = await row(id);
        expect(enabled).toBe(false);
        expect(summary.warnings.filter((warning) => warning.includes(`"${name}" was frozen when the backup was made`))).toHaveLength(1);
        expect(await listed(id)).toMatchObject({ builtIn: true, enabled: false });
      }
      // A start leaves them so, and says so.
      storesLog.warn.mockClear();
      expect((await ensureBuiltInStores()).map(({ how }) => how)).toEqual(['kept', 'kept', 'kept']);
      expect(storesLog.warn.mock.calls.filter(([said]) => /^A built-in store is frozen/.test(String(said)))).toHaveLength(3);
      const before = back.map(contentsOf);
      await aTurnRuns();
      expect(back.map(contentsOf)).toEqual(before);
      for (const id of back) {
        expect((await row(id)).enabled).toBe(false);
        await expect(writeDatabaseDocument(id, 'note.md', 'Nothing.')).rejects.toThrow(/the store is frozen/);
        expect((await patch(id, { enabled: true })).status).toBe(200);
        await writeDatabaseDocument(id, 'note.md', 'Something.');
        expect((await patch(id, { enabled: false })).status).toBe(409);
      }
      const shelves = (await repos().docMountPoints.findAll()).filter((store) => store.name.startsWith(`Shelf ${counter}`));
      expect(shelves.map((store) => store.enabled)).not.toContain(true);
    } finally {
      for (const pointer of POINTERS) await setStore((await getBuiltInStoreIdOrThrow(pointer))!, { enabled: true });
      await fs.rm(zipPath, { force: true });
    }
  }, 240_000);

  it('one that an import makes again under its own id is made open, with a warning', async () => {
    const id = (await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId'))!;
    const file = await exported({ type: 'document-stores', selectedIds: [id] });
    file.data.mountPoints[0].enabled = false;
    const { deleteStoreCascade } = await import('@/lib/mount-index/delete-store-cascade');
    deleteStoreCascade(id);
    const result = await importOver(file);
    expect(await row(id)).toMatchObject({ enabled: true });
    expect(result.warnings.join(' ')).toMatch(/was brought in unfrozen/);
  });
});
