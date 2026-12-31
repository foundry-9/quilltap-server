/**
 * A document store that is switched off takes no write of any kind (refactor 5.1,
 * S9.P32, #1507), when the work is not a person's click: a turn in the job child,
 * whose writes the parent makes later, a background job, a start-up pass, an
 * import, a restore's scope. The writers that a person or a tool calls are in
 * `switched-off-store-writers.integration.test.ts`.
 */

jest.unmock('@/lib/file-storage/lantern-store-bridge');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleCharacterAvatarGeneration } from '@/lib/background-jobs/handlers/character-avatar';
import { handleWardrobeItemImageGeneration } from '@/lib/background-jobs/handlers/wardrobe-item-image';
import { handleStoryBackgroundGeneration } from '@/lib/background-jobs/handlers/story-background';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { linkFile } from '@/lib/mount-index/file-ops';
import { autoDescribeChatImageAttachment } from '@/lib/photos/auto-describe-attachment';
import { provideParentCaller } from '@/lib/process/parent-call';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { writeConversationSummaryToVaults } from '@/lib/file-storage/conversation-summary-vault-bridge';
import { syncConversationSummaryTitles } from '@/lib/startup/sync-conversation-summary-titles';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { executeStateTool } from '@/lib/tools/handlers/state-handler';
import { sha256OfBuffer } from '@/lib/utils/sha256';

let instance: RealInstance;
let shelf: string;
let annex: string;
let chatId: string;
let projectId: string;
let counter = 0;

const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

/** Be the parent (the real repositories) or the job child (its proxy). */
function be(role: 'parent' | 'child') {
  if (role === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  _resetRepositoriesForTesting();
}

const makeStore = async (name: string) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;
const switchOff = (store: string) => repos().docMountPoints.update(store, { enabled: false } as never);
const switchOn = (store: string) => repos().docMountPoints.update(store, { enabled: true } as never);

const contentsOf = (store: string) => {
  const all = (sql: string) => index().prepare(sql).all(store);
  return JSON.stringify({
    links: all('SELECT * FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY id'),
    folders: all('SELECT * FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id'),
    texts: all('SELECT * FROM doc_mount_documents WHERE fileId IN (SELECT fileId FROM doc_mount_file_links WHERE mountPointId = ?) ORDER BY id'),
    chunks: all('SELECT id, content FROM doc_mount_chunks WHERE mountPointId = ? ORDER BY id'),
  });
};

const tool = (name: string, input: Record<string, unknown>) =>
  executeDocEditTool(name, { scope: 'document_store', mount_point: shelf, ...input }, { userId: SINGLE_USER_ID, chatId, operatorOverride: true } as never);

/** Run a turn in the child, do `between` once its tools have answered, then make its writes in the parent. */
async function turn(work: () => Promise<void>, between: () => Promise<unknown> = async () => undefined) {
  be('child');
  let writes;
  try {
    writes = await runWithJobScope('job-turn', async () => { await work(); return flushPendingWrites(); });
  } finally {
    be('parent');
  }
  await between();
  await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', chatId);
  return writes;
}

/** What the Librarian told the room was not done. */
const refusalsTold = async () => (await repos().chats.getMessages(chatId))
  .flatMap((m) => ('systemKind' in m && m.systemKind === 'edit-refused' ? [m as { content: string }] : []));

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  provideParentCaller(async () => { throw new Error('no call to the parent in these turns'); });
  instance = await startRealInstance('switched-off-store-own-work', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await ensureBuiltInStores();
}, 240_000);

afterAll(async () => {
  delete process.env.QUILLTAP_JOB_CHILD;
  provideParentCaller(null);
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  __resetProxyCacheForTesting();
  be('parent');
  shelf = await makeStore(`Shelf ${counter}`);
  annex = await makeStore(`Annex ${counter}`);
  await writeDatabaseDocument(shelf, 'tides.md', `The tide is in ${counter}.`);
  await writeDatabaseDocument(shelf, 'notes/moon.md', `The moon is up ${counter}.`);
  projectId = (await repos().projects.create({ name: `Survey ${counter}`, state: { tide: 1 } } as never)).id;
  chatId = (await repos().chats.create({ title: 'The harbour office', participants: [], projectId } as never)).id;
});

describe('a turn in the job child', () => {
  it('is told at the tool that the store takes no change, and hands the parent no write of it', async () => {
    await switchOff(shelf);
    const before = contentsOf(shelf);
    const answers: Awaited<ReturnType<typeof tool>>[] = [];
    const writes = await turn(async () => {
      answers.push(await tool('doc_write_file', { path: 'tides.md', content: 'The tide is out.' }));
      answers.push(await tool('doc_write_file', { path: 'new.md', content: 'A new page.' }));
      answers.push(await tool('doc_delete_file', { path: 'tides.md' }));
      answers.push(await tool('doc_create_folder', { path: 'Charts' }));
    });
    expect(answers.map((answer) => answer.success)).toEqual([false, false, false, false]);
    expect(writes.filter((w) => w.method.startsWith('docMount'))).toEqual([]);
    expect(contentsOf(shelf)).toBe(before);
    expect(await refusalsTold()).toEqual([]);
  });

  it('is told at the tool that the store of a hard link takes no change', async () => {
    await linkFile({ sourceMountPointId: shelf, sourcePath: 'tides.md', destMountPointId: annex, destPath: 'tides.md' });
    await switchOff(annex);
    const before = [contentsOf(shelf), contentsOf(annex)];
    let answer!: Awaited<ReturnType<typeof tool>>;
    await turn(async () => { answer = await tool('doc_write_file', { path: 'tides.md', content: 'The tide is out.' }); });
    expect(answer.success).toBe(false);
    expect([contentsOf(shelf), contentsOf(annex)]).toEqual(before);
  });

  it.each([
    ['an edit', () => tool('doc_write_file', { path: 'tides.md', content: 'The tide is out.' })],
    ['a new file', () => tool('doc_write_file', { path: 'new.md', content: 'A new page.' })],
    ['a delete', () => tool('doc_delete_file', { path: 'tides.md' })],
    ['a move', () => tool('doc_move_file', { path: 'tides.md', new_path: 'moved.md' })],
    ['a folder move', () => tool('doc_move_folder', { path: 'notes', new_path: 'papers' })],
  ])('%s, let make by a store that is then switched off, is not made; the rest of the turn is, and the room is told', async (_what, work) => {
    const before = contentsOf(shelf);
    let answer!: Awaited<ReturnType<typeof tool>>;
    await turn(async () => {
      answer = await work();
      expect((await tool('doc_write_file', { mount_point: annex, path: 'log.md', content: 'All is well.' })).success).toBe(true);
    }, () => switchOff(shelf));
    expect(answer).toMatchObject({ success: true });
    expect(contentsOf(shelf)).toBe(before);
    expect((await readDatabaseDocument(annex, 'log.md')).content).toBe('All is well.');
    const told = await refusalsTold();
    expect(told).toHaveLength(1);
    expect(told[0].content).toMatch(/that wing of the library was closed/i);
  });

  it('an edit whose hard link reaches a store switched off meanwhile is not made in either', async () => {
    await linkFile({ sourceMountPointId: shelf, sourcePath: 'tides.md', destMountPointId: annex, destPath: 'tides.md' });
    const before = contentsOf(annex);
    await turn(async () => {
      expect((await tool('doc_write_file', { path: 'tides.md', content: 'The tide is out.' })).success).toBe(true);
    }, () => switchOff(annex));
    expect(contentsOf(annex)).toEqual(before);
    expect((await readDatabaseDocument(shelf, 'tides.md')).content).toBe(`The tide is in ${counter}.`);
    expect(await refusalsTold()).toHaveLength(1);
  });

  it('a project\'s state is refused at the tool, and left as it was when the store goes meanwhile', async () => {
    const store = (await repos().projects.findByIdRaw(projectId))!.officialMountPointId!;
    const set = () => executeStateTool({ operation: 'set', context: 'project', path: 'tide', value: 2 } as never, { userId: SINGLE_USER_ID, chatId, projectId } as never);
    await switchOff(store);
    let answer!: Awaited<ReturnType<typeof set>>;
    expect(await turn(async () => { answer = await set(); })).toEqual([]);
    expect(answer).toMatchObject({ success: false, error: expect.stringMatching(/cannot be changed right now/) });

    await switchOn(store);
    await turn(async () => {
      expect((await set()).success).toBe(true);
      await repos().chats.update(chatId, { title: 'Renamed in the same turn' } as never);
    }, () => switchOff(store));
    expect((await repos().projects.findById(projectId))!.state).toEqual({ tide: 1 });
    expect((await repos().chats.findById(chatId))!.title).toBe('Renamed in the same turn');
  });
});

describe('Quilltap\'s own work', () => {
  it('paints no story background that its store could not keep, and does not fail the job', async () => {
    const lantern = (await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId'))!;
    const job = (project: string | null) => ({ id: 'job-1', payload: { chatId, imageProfileId: randomUUID(), characterIds: [], projectId: project } }) as never;
    await expect(handleStoryBackgroundGeneration(job(null))).rejects.toThrow('Image profile not found');
    await switchOff(lantern);
    try {
      // Every turn may ask for a backdrop: the operator, and no character, is told once.
      for (let i = 0; i < 2; i++) await expect(handleStoryBackgroundGeneration(job(null))).resolves.toBeUndefined();
      const told = (await repos().chats.getMessages(chatId)).filter((m) => (m as { systemSender?: string }).systemSender === 'lantern');
      expect(told).toEqual([expect.objectContaining({
        systemKind: 'edit-refused', targetParticipantIds: [SINGLE_USER_ID], content: expect.stringMatching(/backdrop.*"Lantern Backgrounds": the store is frozen/),
      })]);
    } finally {
      await switchOn(lantern);
    }
    const own = (await repos().projects.findByIdRaw(projectId))!.officialMountPointId!;
    await switchOff(own);
    await expect(handleStoryBackgroundGeneration(job(projectId))).resolves.toBeUndefined();
  });

  it('draws no portrait and no picture of a garment that the vault could not keep, and tells the operator alone, once for each', async () => {
    const { id: characterId } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
    const vault = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
    const cape = await repos().wardrobe.create({ characterId, title: 'The Oilskin Cape', description: 'Yellow.', types: ['top'], componentItemIds: [], isDefault: false } as never);
    const imageProfileId = (await repos().imageProfiles.create({
      userId: SINGLE_USER_ID, name: `Easel ${counter}`, provider: 'OPENAI', modelName: 'easel-1', isDefault: true, parameters: {}, tags: [],
      apiKeyId: (await repos().connections.createApiKey({ label: 'Easel', provider: 'OPENAI', key_value: 'sk-test', isActive: true } as never)).id,
    } as never)).id;
    const at = '2026-01-01T00:00:00.000Z';
    await repos().chats.addParticipant(chatId, { type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: at, updatedAt: at } as never);
    await repos().chats.setEquippedOutfit(chatId, characterId, { top: [cape.id], bottom: [], footwear: [], accessories: [] } as never);
    await switchOff(vault);
    for (let i = 0; i < 2; i++) {
      await handleCharacterAvatarGeneration({ id: 'job-2', payload: { chatId, characterId, imageProfileId } } as never);
      await handleWardrobeItemImageGeneration({ id: 'job-3', payload: { chatId, characterId, itemId: cape.id } } as never);
    }
    const told = (await repos().chats.getMessages(chatId)).filter((m) => (m as { systemSender?: string }).systemSender === 'lantern');
    expect(told).toEqual([`the portrait of Ottoline Marsh ${counter}`, 'the picture of "The Oilskin Cape"'].map((what) => expect.objectContaining({
      systemKind: 'edit-refused', targetParticipantIds: [SINGLE_USER_ID], content: expect.stringMatching(new RegExp(`${what}.*the store is frozen`)),
    })));
  });

  it('a caption is written on every link to the same bytes, but for the one in the store that is switched off', async () => {
    const data = Buffer.from(`a picture ${counter}`);
    const linkIn = async (store: string) => (await repos().docMountFileLinks.linkBlobContent({
      mountPointId: store, relativePath: 'lamp.png', fileName: 'lamp.png', folderId: null, originalFileName: 'lamp.png', normalizeImages: false,
      originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: sha256OfBuffer(data), description: '', data,
      linkMeta: { meta: { category: 'IMAGE', source: 'GENERATED', tags: [], generationPrompt: 'A brass lamp in fog.' }, subjects: [] },
    } as never)).link.id;
    const [here, there] = [await linkIn(shelf), await linkIn(annex)];
    await switchOff(annex);
    const before = contentsOf(annex);
    const result = await autoDescribeChatImageAttachment({ linkId: here, userId: SINGLE_USER_ID, repos: repos() });
    expect(result.linksUpdated).toBe(1);
    expect((await repos().docMountFileLinks.findByIdWithContent(here))!.description).toContain('brass lamp');
    expect(contentsOf(annex)).toBe(before);
    expect((await repos().docMountFileLinks.findByIdWithContent(there))!.description).toBe('');
  });

  it('the start-up pass over summary names leaves a vault that is switched off for a later start', async () => {
    const character = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
    const vault = (await repos().characters.findByIdRaw(character.id))!.characterDocumentMountPointId!;
    await writeConversationSummaryToVaults({
      chatId, chatTitle: 'The harbour office', participantCharacterIds: [character.id], summary: 'They spoke of tides.',
      messageCount: 4, updatedAt: '2026-01-02T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
    } as never);
    getRawDatabase()!.prepare('UPDATE chats SET title = ? WHERE id = ?').run('The lighthouse', chatId);
    await switchOff(vault);
    const before = contentsOf(vault);
    expect((await syncConversationSummaryTitles()).errors).toBe(0);
    expect(contentsOf(vault)).toBe(before);
    await switchOn(vault);
    await syncConversationSummaryTitles();
    expect(contentsOf(vault)).toContain('The lighthouse');
  });
});

describe('an import', () => {
  const exported = async (): Promise<any> => assembleExportFromStream((async function* () {
    const selection = { type: 'document-stores', scope: 'selected', selectedIds: [shelf], includeMemories: false } as never;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as never);

  it('fills a store that it makes, though the file says it is switched off', async () => {
    const file = await exported();
    Object.assign(file.data.mountPoints[0], { enabled: false });
    const result = await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as never);
    expect(result.imported).toMatchObject({ documentStores: 1, documentStoreDocuments: 2 });
    const made = (await repos().docMountPoints.findAll()).find((store) => store.id !== shelf && store.name.startsWith(`Shelf ${counter}`))!;
    expect(made.enabled).toBe(false);
    expect((await readDatabaseDocument(made.id, 'tides.md')).content).toContain('The tide is in');
  });

  it('puts nothing into a store that was here and is switched off, and says so', async () => {
    const file = await exported();
    file.data.documents.push({ ...file.data.documents[0], relativePath: 'extra.md', fileName: 'extra.md', linkId: randomUUID(), fileId: randomUUID() });
    await switchOff(shelf);
    const before = contentsOf(shelf);
    const result = await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'skip', includeMemories: false, includeRelatedEntities: false } as never);
    expect(contentsOf(shelf)).toBe(before);
    expect(result.warnings.join(' ')).toMatch(/because it is frozen or being converted/);
  });
});
