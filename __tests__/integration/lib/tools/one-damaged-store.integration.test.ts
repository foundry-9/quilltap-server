/**
 * One document store whose row does not validate costs itself and no more: a
 * search or a listing answers from the other stores in reach and says that one
 * could not be read. These tools read in the strict scope, where the row
 * throws, and one such row failed every call for every store.
 */

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getAccessibleMountPoints, resolveDocEditPath } from '@/lib/doc-edit/path-resolver';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { resolveSearchableStores } from '@/lib/mount-index/searchable-stores';
import { getRepositories } from '@/lib/repositories/factory';
import { buildLoreBrief } from '@/lib/research/brief';
import { storeDocumentsHandler } from '@/lib/search-replace/global/store-documents';
import type { ReplaceTargetId } from '@/lib/search-replace/targets';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { executeSearchScriptoriumTool } from '@/lib/tools/handlers/search-scriptorium-handler';
import { executeSelfInventoryTool, formatSelfInventoryResults } from '@/lib/tools/handlers/self-inventory-handler';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { writeStoreBlob } from '@/lib/file-storage/store-blob';
import { listChatGallery } from '@/lib/photos/chat-gallery';
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { RESEARCH_DOCUMENT_HANDLERS, RESEARCH_RECORD_HANDLERS } from '@/lib/tools/handlers/research-kit-handler';
import { resolveToolFormChoices } from '@/lib/tools/operator-form/resolve';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { sqliteError } from '../../../helpers/sqlite-fault';

// `search` embeds its query, and a throwaway instance has no embedding profile.
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(async () => ({ embedding: new Float32Array([0.6, 0.8]) })),
}));

let instance: RealInstance;
let root: string;
/** `sound` is kept in the database and `shelf` in a folder. */
let sound: string;
let shelf: string;
let damaged: string;

async function makeStore(name: string, basePath = ''): Promise<string> {
  return (await getRepositories().docMountPoints.create({
    name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

/** Leaves the row in the table with a value that its schema refuses. */
const damage = (id: string) =>
  getRawMountIndexDatabase()!.prepare(`UPDATE doc_mount_points SET mountType = 'gaslight' WHERE id = ?`).run(id);

beforeAll(async () => {
  instance = await startRealInstance('one-damaged-store');
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'one-damaged-store-')));
  await fs.writeFile(path.join(root, 'quay.md'), 'The lantern by the quay.');
  sound = await makeStore('Lantern Papers');
  shelf = await makeStore('Harbour Shelf', root);
  damaged = await makeStore('Broken Ledger');
  await writeDatabaseDocument(sound, 'Maps/harbor.md', 'The harbor lantern is lit at dusk.');
  await scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);
  damage(damaged);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  await fs.rm(root, { recursive: true, force: true });
});

const pool = (ids: string[]) => ({
  characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [],
  projectMountPointIds: ids, globalMountPointId: null, unread: [],
});
const reaching = (...ids: string[]) => ({ userId: 'user-1', chatId: '', characterId: 'char-mirela', mountPool: pool(ids) });

interface Answer { success: boolean; error?: string; formattedText?: string }
const useTool = async (name: string, input: object, context: object) =>
  await executeDocEditTool(name as never, input as never, context as never) as Answer;

const UNREAD = /1 document store could not be read/;

describe.each([
  ['doc_grep', { query: 'lantern' }],
  ['doc_list_files', {}],
])('%s', (tool, input) => {
  it('answers from the stores it could read, and names the other', async () => {
    const answer = await useTool(tool, input, reaching(damaged, sound, shelf));
    expect(answer.error).toBeUndefined();
    expect(answer.formattedText).toContain('Maps/harbor.md');
    expect(answer.formattedText).toContain('quay.md');
    expect(answer.formattedText).toMatch(UNREAD);
    expect(answer.formattedText).toContain(damaged);
  });

  it('says nothing of it when a sound store was asked for by name', async () => {
    const answer = await useTool(tool, { ...input, mount_point: 'Lantern Papers' }, reaching(damaged, sound));
    expect(answer.formattedText).toContain('Maps/harbor.md');
    expect(answer.formattedText).not.toMatch(UNREAD);
  });

  it('says so when the store asked for is in no store it could read', async () => {
    const answer = await useTool(tool, { ...input, mount_point: 'Broken Ledger' }, reaching(damaged, sound));
    expect(answer.formattedText).toMatch(UNREAD);
  });

  it('fails when none of the stores could be read', async () => {
    expect(await useTool(tool, input, reaching(damaged))).toMatchObject({ success: false, error: expect.any(String) });
  });

  it('answers a project whose own store is the damaged one', async () => {
    const { projects, projectDocMountLinks } = getRepositories();
    const project = await projects.create({ name: `The Harbour (${tool})`, allowAnyCharacter: true } as never);
    const own = (await projects.findByIdRaw(project.id))!.officialMountPointId!;
    expect(own).toEqual(expect.any(String));
    damage(own);
    await projectDocMountLinks.link(project.id, sound);
    const answer = await useTool(tool, input, { userId: 'user-1', chatId: '', projectId: project.id });
    expect(answer.error).toBeUndefined();
    expect(answer.formattedText).toContain('Maps/harbor.md');
    expect(answer.formattedText).toMatch(UNREAD);
    expect(answer.formattedText).toContain(own);
  });
});

it('doc_list_files lists a sound store that is named, whatever is wrong with the project\'s own', async () => {
  const { projects, projectDocMountLinks } = getRepositories();
  const project = await projects.create({ name: 'The Harbour (named)', allowAnyCharacter: true } as never);
  damage((await projects.findByIdRaw(project.id))!.officialMountPointId!);
  await projectDocMountLinks.link(project.id, sound);
  const answer = await useTool('doc_list_files', { mount_point: 'Lantern Papers' }, { userId: 'user-1', chatId: '', projectId: project.id });
  expect(answer.error).toBeUndefined();
  expect(answer.formattedText).toContain('Maps/harbor.md');
  expect(answer.formattedText).not.toMatch(/could not be/);
});

it.each(['doc_grep', 'doc_list_files'])('%s says so when the roster of the project cannot be read', async (tool) => {
  const { characters, projects } = getRepositories();
  const mirela = await characters.create({ name: `Mirela (${tool})` } as never);
  const project = await projects.create({ name: `The Closed Harbour (${tool})`, allowAnyCharacter: true } as never);
  await writeDatabaseDocument((await projects.findByIdRaw(project.id))!.officialMountPointId!, 'properties.json', '{ broken');
  const answer = await useTool(tool, tool === 'doc_grep' ? { query: 'zeppelin' } : {}, {
    userId: 'user-1', chatId: '', characterId: mirela.id, projectId: project.id,
  });
  expect(answer.error).toBeUndefined();
  expect(answer.formattedText).toContain("project's own document store could not be looked up");
});

describe('the research kit over a pool', () => {
  const ask = async (tool: string, input: object, ...ids: string[]) =>
    await RESEARCH_DOCUMENT_HANDLERS[tool](input, { userId: 'user-1', mountPool: pool(ids) }) as { success: boolean; text?: string; error?: string };

  it('find_documents searches the others, a file on disk among them, and names the store', async () => {
    const answer = await ask('find_documents', { text: 'lantern' }, damaged, sound, shelf);
    expect(answer.error).toBeUndefined();
    expect(answer.text).toContain('Maps/harbor.md');
    expect(answer.text).toContain('quay.md');
    expect(answer.text).toMatch(UNREAD);
  });

  it('find_documents says it beside "No file" too', async () => {
    expect((await ask('find_documents', { text: 'zeppelin' }, damaged, sound)).text).toMatch(UNREAD);
  });

  it('list_documents lists the others and names the store', async () => {
    const answer = await ask('list_documents', {}, damaged, sound);
    expect(answer.text).toContain('Lantern Papers');
    expect(answer.text).toMatch(UNREAD);
  });

  it('a store that cannot be found is told apart from one that could not be read', async () => {
    expect((await ask('list_documents', { store: 'Broken Ledger' }, damaged, sound)).error).toMatch(UNREAD);
  });
});

it('a path in a sound store resolves beside a damaged one, whoever asks', async () => {
  await expect(resolveDocEditPath('document_store', 'Maps/harbor.md', { mountPoint: 'Lantern Papers', mountPool: pool([damaged, sound]) }))
    .resolves.toMatchObject({ mountPointId: sound });
  await expect(resolveDocEditPath('document_store', 'a.md', { mountPoint: 'Broken Ledger', mountPool: pool([damaged, sound]) }))
    .rejects.toThrow(UNREAD);
});

it('a caller outside the strict scope is told of the store as well', async () => {
  const unread: string[] = [];
  expect((await getAccessibleMountPoints({ mountPool: pool([damaged, sound]) }, unread)).map((store) => store.id)).toEqual([sound]);
  expect(unread).toEqual([damaged]);
});

describe('a document that is open in a chat, for a character', () => {
  let chatId: string;
  let ledger: string;
  const focus = (input: object, characterId = 'char-mirela') =>
    executeDocEditTool('doc_focus' as never, { line: 1, ...input } as never, { userId: 'user-1', chatId, characterId } as never) as Promise<Answer & { result?: { filePath?: string } }>;
  const open = (filePath: string, mountPoint: string) =>
    getRepositories().chatDocuments.openDocument(chatId, { filePath, scope: 'document_store', mountPoint, displayTitle: filePath } as never);
  const UNCHECKED = /could not be checked just now/;

  beforeEach(async () => {
    chatId = (await getRepositories().chats.create({ title: 'The quay', participants: [] } as never)).id;
    ledger = await makeStore(`Open Ledger ${chatId}`);
    await writeDatabaseDocument(ledger, 'Tolls/dues.md', 'Two florins.');
    await open('Tolls/dues.md', ledger);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it('doc_focus does not say that nothing is open when its store cannot be read, and does not name it', async () => {
    expect(await focus({})).toMatchObject({ success: true, result: { filePath: 'Tolls/dues.md' } });
    damage(ledger);
    const answer = await focus({});
    expect(answer).toMatchObject({ success: false, error: expect.stringMatching(UNCHECKED) });
    expect(JSON.stringify(answer)).not.toMatch(/dues|Ledger/);
  });

  it('doc_focus says the same when the policy of the file cannot be read', async () => {
    const db = getRawMountIndexDatabase()! as unknown as { prepare: (sql: string) => Record<'all' | 'get', (...given: unknown[]) => unknown> };
    const prepare = db.prepare.bind(db);
    jest.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (/doc_mount_file_links/i.test(sql)) for (const method of ['all', 'get'] as const) statement[method] = () => { throw sqliteError('SQLITE_IOERR_READ'); };
      return statement;
    });
    expect(await focus({})).toMatchObject({ success: false, error: expect.stringMatching(UNCHECKED) });
  });

  it('a path gets the same answer whether or not it is the one that could not be checked', async () => {
    damage(ledger);
    const [its, another] = [await focus({ path: 'Tolls/dues.md' }), await focus({ path: 'Tolls/none.md' })];
    expect(its.error).toMatch(UNCHECKED);
    expect(its.error!.replace('dues', 'none')).toBe(another.error);
  });

  it('doc_focus takes another open document that it could check', async () => {
    await open('Maps/harbor.md', sound);
    damage(ledger);
    expect(await focus({})).toMatchObject({ success: true, result: { filePath: 'Maps/harbor.md' } });
    expect(await focus({ path: 'Maps/harbor.md' })).toMatchObject({ success: true });
  });

  it('a document that is closed to characters is still answered as not open', async () => {
    await writeDatabaseDocument(ledger, 'Tolls/dues.md', '---\ncharacter_read: false\n---\nTwo florins.');
    expect((await focus({})).error).toBe('No document is open in Document Mode.');
    expect((await focus({ path: 'Tolls/dues.md' })).error).toBe('No open document matches "Tolls/dues.md".');
  });

  it('self_inventory says that an open document could not be checked, and does not name it', async () => {
    const mirela = await getRepositories().characters.create({ name: `Mirela ${chatId}` } as never);
    const files = async () => {
      const answer = await executeSelfInventoryTool({ sections: ['context.files'] } as never, { userId: 'user-1', chatId, characterId: mirela.id } as never);
      return formatSelfInventoryResults(answer);
    };
    expect(await files()).toContain('Tolls/dues.md');
    damage(ledger);
    const said = await files();
    expect(said).toContain('1 open document could not be checked');
    expect(said).not.toContain('no files are attached');
    expect(said).not.toContain('dues');
  });
});

describe('the operator, who reaches every store', () => {
  const operator = { userId: 'user-1', chatId: '', operatorOverride: true };
  const ask = async (tool: string, input: object) =>
    await RESEARCH_DOCUMENT_HANDLERS[tool](input, { userId: 'user-1', operatorSurface: true }) as { success: boolean; text?: string; error?: string };
  /** Said of the store by its id: other tests here damage stores of their own. */
  const SAID = /document stores? could not be read/;

  beforeAll(() => {
    // The stores the tests above damaged are mended from here on, so that this one is named.
    getRawMountIndexDatabase()!.prepare(`UPDATE doc_mount_points SET mountType = 'database' WHERE mountType = 'gaslight' AND id != ?`).run(damaged);
  });

  it.each([
    ['doc_grep', { query: 'lantern' }],
    ['doc_list_files', {}],
  ])('%s answers from the others and names the store', async (tool, input) => {
    const answer = await useTool(tool, input, operator);
    expect(answer.error).toBeUndefined();
    expect(answer.formattedText).toContain('Maps/harbor.md');
    expect(answer.formattedText).toMatch(SAID);
    expect(answer.formattedText).toContain(damaged);
  });

  it('doc_grep says it beside "No matches found"', async () => {
    const answer = await useTool('doc_grep', { query: 'zeppelin' }, operator);
    expect(answer.formattedText).toContain('No matches found');
    expect(answer.formattedText).toContain(damaged);
  });

  it('list_documents and find_documents name the store', async () => {
    expect((await ask('list_documents', {})).text).toContain(damaged);
    const found = (await ask('find_documents', { text: 'zeppelin' })).text;
    expect(found).toContain(damaged);
    expect(found).not.toContain('it is not in the stores;');
  });

  it('a store argument that finds nothing says that one could not be read', async () => {
    expect((await ask('list_documents', { store: 'Broken Ledger' })).error).toContain(damaged);
  });

  it('a lore brief does not tell the builder to stop looking', async () => {
    const brief = await buildLoreBrief('zeppelin', { userId: 'user-1' });
    expect(brief).toContain(damaged);
    expect(brief).not.toContain('do not search the stores for it again');
  });

  it('a path in a sound store still resolves, and one in the damaged store says why not', async () => {
    await expect(resolveDocEditPath('document_store', 'Maps/harbor.md', { mountPoint: 'Lantern Papers', operatorOverride: true }))
      .resolves.toMatchObject({ mountPointId: sound });
    await expect(resolveDocEditPath('document_store', 'a.md', { mountPoint: 'Broken Ledger', operatorOverride: true }))
      .rejects.toThrow(SAID);
  });

  it('Search & Replace names the store in its notes, and finds what the others hold', async () => {
    const run = { matcher: createTextMatcher('lantern', 'lamp'), userId: 'user-1', stopRequested: () => false };
    const [preview] = await storeDocumentsHandler.scan(run, new Set<ReplaceTargetId>(['documents']));
    expect(preview.records).toBeGreaterThan(0);
    expect(preview.notes).toEqual([expect.stringContaining(damaged)]);
  });

  it('search names the documents as not searched in full', async () => {
    const answer = await executeSearchScriptoriumTool({ query: 'zeppelin', sources: ['documents', 'knowledge'] }, { userId: 'user-1', operatorSurface: true });
    expect(answer).toMatchObject({ success: true, unread: ['documents', 'knowledge'] });
  });

  it('the vault of an archived character is left out without a word, damaged or not', async () => {
    const { characters } = getRepositories();
    const { id } = await characters.create({ name: 'Peregrine' } as never);
    const vault = (await characters.findByIdRaw(id))!.characterDocumentMountPointId!;
    await characters.update(id, { archivedAt: new Date().toISOString() } as never);
    damage(vault);
    expect((await resolveSearchableStores()).unread).toEqual([damaged]);
    expect((await resolveSearchableStores({ only: [sound] })).unread).toBeUndefined();
  });
});

describe('the pictures attached in a chat', () => {
  let chatId: string;
  let characterId: string;
  let faulty: string;
  /** The link ids: two in a sound store, one in the store that is damaged below. */
  const pictures: string[] = [];
  let notes: string;

  const picture = async (store: string, relativePath: string, red: number) => (await writeStoreBlob({
    mountPointId: store, relativePath, originalFileName: path.basename(relativePath), contentType: 'image/png',
    content: await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: red, g: 20, b: 90 } } }).png().toBuffer(),
  } as never)).linkId;

  beforeAll(async () => {
    const { characters, chats, docMountFileLinks } = getRepositories();
    const holder = await makeStore('Harbour Prints');
    faulty = await makeStore('Faulty Prints');
    pictures.push(await picture(holder, 'quay.png', 10), await picture(holder, 'crane.png', 80), await picture(faulty, 'ferry.png', 160));
    // The quay hangs in the faulty store as well.
    await picture(faulty, 'quay-again.png', 10);
    await writeDatabaseDocument(holder, 'dues.md', 'Two florins.');
    notes = (await docMountFileLinks.findByMountPointAndPath(holder, 'dues.md'))!.id;
    characterId = (await characters.create({ name: 'Leocadia' } as never)).id;
    const now = new Date().toISOString();
    chatId = (await chats.create({ title: 'The printseller', participants: [{
      id: '00000000-0000-4000-8000-000000000001', type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 1,
      status: 'active', isActive: true, createdAt: now, updatedAt: now,
    }] } as never)).id;
    await chats.addMessage(chatId, { type: 'message', id: '00000000-0000-4000-8000-000000000002', role: 'USER', content: 'See these.', attachments: [notes, ...pictures], createdAt: now } as never);
    expect(await offered()).toEqual([...pictures].sort());
    damage(faulty);
  });

  const offered = async () => (await withStrictRepositoryFailures(() => listChatGallery(chatId, getRepositories(), { strict: true }))).map((entry) => entry.id).sort();
  const everyTool = async () => {
    const answer = await RESEARCH_RECORD_HANDLERS.lookup_pictures({ conversation: chatId }, { userId: 'user-1', operatorSurface: true }) as { text?: string };
    const chat = (await getRepositories().chats.findById(chatId))!;
    const form = async (toolName: string) => (await resolveToolFormChoices(getRepositories(), chat, { chatId, userId: 'user-1', toolName, characterId, args: {} })).uuid;
    return { answer, keep: await form('keep_image'), describe: await form('describe_image') };
  };
  const expectAll = async () => {
    const { answer, keep, describe: look } = await everyTool();
    expect(answer.text).toContain('3 of 3 pictures');
    expect(answer.text).not.toContain('could not be read');
    for (const field of [keep, look]) {
      expect(field?.options.map((option) => option.value).sort()).toEqual([...pictures].sort());
      expect(field?.unreadNote).toBeUndefined();
    }
  };

  it('are all listed when one of their stores is damaged', expectAll);

  it('keep what the sound stores say of where else a picture lives', async () => {
    const { sha256 } = (await getRepositories().docMountFileLinks.findByIdWithContent(pictures[0]))!;
    const { linkers } = await withStrictRepositoryFailures(() => getPhotoLinkSummaryBySha256(sha256));
    expect(linkers.map((linker) => linker.linkId)).toEqual([pictures[0]]);
  });

  it('are all listed beside an attached document whose row is damaged', async () => {
    getRawMountIndexDatabase()!.prepare(`UPDATE doc_mount_documents SET contentSha256 = 'gaslight' WHERE fileId = (SELECT fileId FROM doc_mount_file_links WHERE id = ?)`).run(notes);
    await expectAll();
  });

  it('are all listed when the vault of someone in the chat is broken', async () => {
    await writeDatabaseDocument((await getRepositories().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!, 'properties.json', '{ broken');
    expect(await offered()).toEqual([...pictures].sort());
  });

  it('are an error, and not "none", when the database cannot be read', async () => {
    const db = getRawMountIndexDatabase()! as unknown as { prepare: (sql: string) => Record<'all' | 'get', (...given: unknown[]) => unknown> };
    const prepare = db.prepare.bind(db);
    jest.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (/doc_mount_blobs/i.test(sql)) for (const method of ['all', 'get'] as const) statement[method] = () => { throw sqliteError('SQLITE_IOERR_READ'); };
      return statement;
    });
    await expect(offered()).rejects.toThrow();
    jest.restoreAllMocks();
  });

  it('lookup_pictures says of My Photos that a store could not be read', async () => {
    const answer = await RESEARCH_RECORD_HANDLERS.lookup_pictures({ place: 'my-photos' }, { userId: 'user-1', operatorSurface: true }) as { text?: string };
    expect(answer.text).toContain(faulty);
  });
});
