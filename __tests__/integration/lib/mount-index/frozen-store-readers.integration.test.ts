/**
 * A document store that is frozen (`enabled` is off) is still read (refactor 5.1,
 * S9.P33, #1512): by a person, by a character's tools, by search, and by what
 * Quilltap puts before a model. One table of the readers that once asked for a
 * store that is switched on; each finds the same thing before and after. What is
 * not a frozen store stays out of sight: a store that an import is still
 * building, a folder that no scan has finished here, and the
 * vault of an archived character.
 */

// `search` embeds its query, and a throwaway instance has no embedding profile.
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(async () => ({ embedding: new Float32Array([0.6, 0.8]) })),
}));
jest.unmock('@/lib/auth/session');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
// ESM only, and reached through the routes' imports.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
// The watcher queues a store's chunks two seconds after a write, and would outlast the suite.
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { looksUnder } from '../../../helpers/disk-looks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getBuiltInStoreIdOrThrow, getInstanceSettings } from '@/lib/instance-settings';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveOperatorDocPathInStore, listAllReadableStores, resolveGeneralLibrary } from '@/lib/documents/operator-doc-actions';
import { loadDisguisePool } from '@/lib/disguises/pool';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { storeTakesVectors } from '@/lib/mount-index/chunks-to-embed';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { searchDocumentFiles } from '@/lib/mount-index/document-file-search';
import { searchDocumentText } from '@/lib/mount-index/document-text-search';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { scanStore } from '@/lib/mount-index/store-admin';
import { beginStoreBuild, dropStoreBuild } from '@/lib/mount-index/store-builds';
import { listAllCustomTools, resolveCustomToolRoster } from '@/lib/pascal/custom-tools';
import { collectToolGateKeys } from '@/lib/pascal/tool-gate-keys';
import { resolveToolPresetPool } from '@/lib/pascal/tool-preset-pool';
import { listCustomToolDestinations } from '@/lib/pascal/workbench';
import { listAllPhotoAlbumOptions, takesPictures } from '@/lib/photos/photo-album-options';
import { listUserGallery } from '@/lib/photos/user-gallery-service';
import { RESEARCH_DOCUMENT_HANDLERS } from '@/lib/tools/handlers/research-kit-handler';
import { storeDocumentsHandler } from '@/lib/search-replace/global/store-documents';
import type { ReplaceTargetId } from '@/lib/search-replace/targets';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import {
  loadProsperoCharacterVaultStore, loadProsperoGeneralContext, loadProsperoGroupStores, loadProsperoProjectContext,
  buildCombinedContextOpaqueContent,
} from '@/lib/services/prospero-notifications/writer';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { executeSearchScriptoriumTool } from '@/lib/tools/handlers/search-scriptorium-handler';
import * as chat from '@/server/routes/v1/chats/[id]/route';
import * as filesRoute from '@/server/routes/v1/chats/[id]/files/route';
import * as documents from '@/server/routes/v1/documents/route';

let instance: RealInstance;
let root: string;
const repos = () => getRepositories();

let characterId: string, vault: string, projectId: string, projectStore: string, groupId: string, groupStore: string;
let shelf: string, folder: string, general: string, uploads: string, chatId: string;

const setStore = (id: string, patch: object) => repos().docMountPoints.update(id, patch as never);
const freeze = (id: string) => setStore(id, { enabled: false });

const makeStore = async (name: string, over: object = {}) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...over,
} as never)).id;

/** Gives every chunk of a store a vector that the query of `search` matches. */
async function embed(store: string) {
  // The shelf's are the best match, so that an answer cut to its best has them.
  for (const { id } of (await repos().docMountChunks.findByMountPointId(store))) {
    await repos().docMountChunks.updateEmbedding(id, new Float32Array(store === shelf ? [0.6, 0.8] : [0.8, 0.6]));
  }
  invalidateMountPoint(store);
}

const TOOL = {
  name: 'ring_bell', description: 'Rings the bell.', availableWhen: { inventory: { 'the brass key': { eq: 'equipped' } } },
  outcomes: [{ when: true, message: 'It rings.', state: 'info' }],
};

beforeAll(async () => {
  instance = await startRealInstance('frozen-store-readers', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await getInstanceSettings();
  await ensureBuiltInStores();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frozen-store-')));

  const character = await repos().characters.create({ userId: SINGLE_USER_ID, name: 'Ottoline Marsh', description: 'Keeps the lamp.', systemTransparency: true } as never);
  const project = await repos().projects.create({ name: 'Harbour Survey', allowAnyCharacter: true } as never);
  const group = await repos().groups.create({ name: 'The Guild' } as never);
  await repos().groupCharacterMembers.addMember(group.id, character.id);
  characterId = character.id;
  projectId = project.id;
  groupId = group.id;
  vault = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
  projectStore = (await repos().projects.findByIdRaw(projectId))!.officialMountPointId!;
  groupStore = (await repos().groups.findByIdRaw(groupId))!.officialMountPointId!;
  general = (await getBuiltInStoreIdOrThrow('generalMountPointId'))!;
  uploads = (await getBuiltInStoreIdOrThrow('userUploadsMountPointId'))!;
  shelf = await makeStore('Tide Shelf');
  await fs.writeFile(path.join(root, 'quay.md'), 'The zephyrine lantern hangs by the quay.');
  await fs.mkdir(path.join(root, 'Knowledge'));
  await fs.writeFile(path.join(root, 'Knowledge/zephyrine.md'), 'A stone, warm at dusk.');
  folder = await makeStore('Quay Folder', { basePath: root, mountType: 'filesystem' });
  await scanMountPoint((await repos().docMountPoints.findById(folder))!);
  await repos().projectDocMountLinks.link(projectId, shelf);
  await repos().projectDocMountLinks.link(projectId, folder);

  for (const store of [vault, projectStore, groupStore, shelf, general]) {
    await writeDatabaseDocument(store, 'Knowledge/zephyrine.md', `The zephyrine lamp is lit at dusk in ${store}.`);
    await writeDatabaseDocument(store, 'Tools/ring_bell.tool.json', JSON.stringify(TOOL));
    await writeDatabaseDocument(store, 'Tools/ring_bell.softly.settings.json', '{}');
  }
  for (const store of [vault, projectStore, groupStore, shelf, general, folder]) await embed(store);
  const data = Buffer.from('a picture of the quay');
  await repos().docMountFileLinks.linkBlobContent({
    mountPointId: uploads, relativePath: 'photos/quay.png', fileName: 'quay.png', folderId: null, originalFileName: 'quay.png', normalizeImages: false,
    originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: createHash('sha256').update(data).digest('hex'), description: '', data,
    linkMeta: { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [] }, subjects: [] },
  } as never);
  chatId = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The harbour', tags: [], projectId,
    participants: [{
      id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'user', status: 'active', displayOrder: 0, isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }],
  } as never)).id;
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

const context = () => ({ userId: SINGLE_USER_ID, chatId: '', characterId, projectId });
const useTool = async (name: string, input: object, over: object = {}) => {
  const { success, error, formattedText } = await executeDocEditTool(name as never, input as never, { ...context(), ...over } as never) as
    { success: boolean; error?: string; formattedText?: string };
  return { success, error, formattedText };
};
const get = async (handler: unknown, at: string, id?: string) => {
  const res = await (handler as (request: Request, context?: unknown) => Promise<Response>)(
    new Request(`http://localhost:3000/api/v1/${at}`), id ? { params: Promise.resolve({ id }) } : undefined);
  return await res.json() as Record<string, unknown>;
};

interface Reader {
  store: () => string;
  /** What it answers, whatever the store's switch says; it holds `finds`. */
  read: () => Promise<unknown>;
  finds: string | (() => string);
}

const READERS: Record<string, Reader> = {
  // ── search ──
  'the search bar': { store: () => shelf, finds: 'Tide Shelf', read: () => searchDocumentText('zephyrine', { limit: 50 }) },
  'the # menu': { store: () => shelf, finds: 'Tide Shelf', read: () => searchDocumentFiles('zephyrine', { limit: 50 }) },
  'search by meaning, over everything': {
    store: () => shelf, finds: 'Tide Shelf',
    read: () => executeSearchScriptoriumTool({ query: 'lamps', sources: ['documents'], limit: 20 }, { userId: SINGLE_USER_ID, operatorSurface: true }),
  },
  'search by meaning, for a character': {
    store: () => vault, finds: 'Ottoline Marsh Character Vault',
    read: () => executeSearchScriptoriumTool({ query: 'lamps', sources: ['documents'], scope: 'character', limit: 20 }, context()),
  },
  'knowledge, for a character': {
    store: () => groupStore, finds: 'zephyrine',
    read: () => executeSearchScriptoriumTool({ query: 'lamps', sources: ['knowledge'], scope: 'group', limit: 20 }, context()),
  },
  // ── a character's document tools ──
  'doc_read_file': { store: () => shelf, finds: 'lit at dusk', read: () => useTool('doc_read_file', { mount_point: 'Tide Shelf', path: 'Knowledge/zephyrine.md' }) },
  'doc_read_file, by address': { store: () => vault, finds: 'lit at dusk', read: () => useTool('doc_read_file', { uri: 'qtap://self/Knowledge/zephyrine.md' }) },
  'doc_read_file, a folder on disk': { store: () => folder, finds: 'by the quay', read: () => useTool('doc_read_file', { mount_point: 'Quay Folder', path: 'quay.md' }) },
  'doc_read_file, scope project': { store: () => projectStore, finds: 'lit at dusk', read: () => useTool('doc_read_file', { scope: 'project', path: 'Knowledge/zephyrine.md' }) },
  'doc_read_file, scope general': { store: () => general, finds: 'lit at dusk', read: () => useTool('doc_read_file', { scope: 'general', path: 'Knowledge/zephyrine.md' }) },
  'doc_list_files': { store: () => shelf, finds: 'zephyrine.md', read: () => useTool('doc_list_files', { mount_point: 'Tide Shelf' }) },
  'doc_list_files, scope project': { store: () => projectStore, finds: 'zephyrine.md', read: () => useTool('doc_list_files', { scope: 'project' }) },
  'doc_list_files, scope general': { store: () => general, finds: 'zephyrine.md', read: () => useTool('doc_list_files', { scope: 'general' }) },
  'doc_grep': { store: () => shelf, finds: 'Tide Shelf', read: () => useTool('doc_grep', { query: 'zephyrine' }) },
  'the research kit': {
    store: () => shelf, finds: 'Tide Shelf',
    read: () => RESEARCH_DOCUMENT_HANDLERS.find_documents({ text: 'zephyrine' }, { userId: SINGLE_USER_ID, operatorSurface: true } as never) as Promise<unknown>,
  },
  // ── what a model is told ──
  'the note on General': { store: () => general, finds: () => general, read: () => loadProsperoGeneralContext() },
  // ── items and tools ──
  'the roster of custom tools': { store: () => vault, finds: () => vault, read: () => listAllCustomTools() },
  'the keys that gates ask for': { store: () => shelf, finds: 'Tide Shelf', read: () => collectToolGateKeys() },
  // ── pictures ──
  'My Photos': { store: () => uploads, finds: 'quay.png', read: () => listUserGallery({ userId: SINGLE_USER_ID, repos: repos() } as never) },
  'one album': { store: () => uploads, finds: 'quay.png', read: () => listUserGallery({ mountPointId: uploads, userId: SINGLE_USER_ID, repos: repos() } as never) },
  // ── the pickers ──
  'the picker, everywhere': { store: () => shelf, finds: 'Tide Shelf', read: () => listAllReadableStores(repos()) },
  'the picker of a chat, everywhere': { store: () => shelf, finds: 'Tide Shelf', read: () => get(chat.GET, `chats/${chatId}?action=accessible-stores&all=true`, chatId) },
  'the picker of a chat, its groups': { store: () => groupStore, finds: () => groupStore, read: () => get(chat.GET, `chats/${chatId}?action=accessible-stores`, chatId) },
  'the picker of a chat, its project': { store: () => projectStore, finds: () => projectStore, read: () => get(chat.GET, `chats/${chatId}?action=accessible-stores`, chatId) },
  'the picker with no chat': { store: () => shelf, finds: 'Tide Shelf', read: () => get(documents.GET, 'documents?action=accessible-stores') },
  'the General library': { store: () => general, finds: () => general, read: () => resolveGeneralLibrary(repos()) },
  'a file sent to a chat from the library': {
    store: () => shelf, finds: '"announcement"',
    read: async () => Object.keys(await (await filesRoute.POST(
      new Request(`http://localhost:3000/api/v1/chats/${chatId}/files?action=attach-mount-file`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mountPointId: shelf, relativePath: 'Knowledge/zephyrine.md' }),
      }), { params: Promise.resolve({ id: chatId }) } as never)).json() as object),
  },
  'Document Mode': { store: () => shelf, finds: 'zephyrine.md', read: () => resolveOperatorDocPathInStore(shelf, 'Knowledge/zephyrine.md') },
};

/** The same ones, whose answer says that the store is frozen, or lists where one may save. */
const READERS_THAT_SAY_SO: Record<string, Reader> = {
  'the note on a project\'s stores': { store: () => shelf, finds: () => shelf, read: () => loadProsperoProjectContext(projectId) },
  'the note on a character\'s group stores': { store: () => groupStore, finds: () => groupStore, read: () => loadProsperoGroupStores(characterId) },
  'the note on a character\'s vault': { store: () => vault, finds: () => vault, read: () => loadProsperoCharacterVaultStore(characterId) },
  'the group stores of the file picker': { store: () => groupStore, finds: () => groupStore, read: () => get(chat.GET, `chats/${chatId}?action=group-stores`, chatId) },
  'the presets of a tool': {
    store: () => vault, finds: 'softly',
    read: async () => (await resolveToolPresetPool({ userId: SINGLE_USER_ID, characterId, projectId, toolName: 'ring_bell' })).presets.filter((preset) => preset.mountPointId === vault),
  },
};

describe('a frozen store is read as it was before it was frozen', () => {
  const found = async ({ read, finds }: Reader) => {
    const answer = JSON.stringify(await read());
    expect(answer).toContain(typeof finds === 'string' ? finds : finds());
    return answer;
  };

  it.each(Object.entries(READERS))('%s', async (_name, reader) => {
    const before = await found(reader);
    await freeze(reader.store());
    try {
      const after = await found(reader);
      if (before.length === after.length) expect(after).toBe(before);
    } finally {
      await setStore(reader.store(), { enabled: true });
    }
  });

  it.each(Object.entries(READERS_THAT_SAY_SO))('%s', async (_name, reader) => {
    await found(reader);
    await freeze(reader.store());
    try {
      await found(reader);
    } finally {
      await setStore(reader.store(), { enabled: true });
    }
  });

  it('a frozen store in the note on a project is said to be frozen', async () => {
    await freeze(shelf);
    try {
      const said = buildCombinedContextOpaqueContent(await loadProsperoProjectContext(projectId), null);
      expect(said).toMatch(/Tide Shelf\*\*[^\n]*frozen[^\n]*read/i);
      expect(said).not.toMatch(/disabled/);
    } finally {
      await setStore(shelf, { enabled: true });
    }
  });

  it('the disguises and custom tools a character is dealt', async () => {
    const roster = () => resolveCustomToolRoster({ userId: SINGLE_USER_ID, characterId, projectId } as never);
    await writeDatabaseDocument(vault, 'Tools/wave.tool.json', JSON.stringify({ ...TOOL, name: 'wave', availableWhen: undefined }));
    const pool = async () => (await loadDisguisePool(characterId, { projectId })).unread;
    expect([...(await roster()).tools.keys()]).toContain('wave');
    await freeze(vault);
    try {
      expect([...(await roster()).tools.keys()]).toContain('wave');
      expect(await pool()).toEqual([]);
    } finally {
      await setStore(vault, { enabled: true });
    }
  });

  it('a file in a frozen folder is read as it is on disk now, and search has the text it had', async () => {
    await freeze(folder);
    try {
      await fs.writeFile(path.join(root, 'quay.md'), 'The petrichor bell rings.');
      expect((await useTool('doc_read_file', { mount_point: 'Quay Folder', path: 'quay.md' })).formattedText).toContain('petrichor');
      expect(JSON.stringify(await searchDocumentText('zephyrine', { limit: 50 }))).toContain('Quay Folder');
      expect(JSON.stringify(await searchDocumentText('petrichor', { limit: 50 }))).not.toContain('Quay Folder');
      // Closed by hand while the store is frozen: the index does not know it, and it is closed all the same.
      await fs.writeFile(path.join(root, 'quay.md'), '---\ncharacter_read: false\n---\nThe zephyrine secret.');
      expect((await useTool('doc_read_file', { mount_point: 'Quay Folder', path: 'quay.md' })).success).toBe(false);
      const found = await executeSearchScriptoriumTool({ query: 'lamps', sources: ['documents'], scope: 'project', limit: 20 }, context());
      expect(JSON.stringify(found)).toContain('Quay Folder');
      expect(JSON.stringify(found)).not.toContain('quay.md');
    } finally {
      await fs.writeFile(path.join(root, 'quay.md'), 'The zephyrine lantern hangs by the quay.');
      await setStore(folder, { enabled: true });
    }
  });
});

describe('what stays off in a frozen store', () => {
  beforeEach(() => freeze(shelf));
  afterEach(() => setStore(shelf, { enabled: true }));

  it('no scan, and no text sent to be embedded', async () => {
    await expect(scanStore(shelf)).rejects.toThrow(/frozen/);
    expect(await storeTakesVectors((await repos().docMountPoints.findById(shelf))!)).toBe(false);
  });

  const WRITES: Array<[string, object]> = [
    ['doc_write_file', { path: 'Knowledge/new.md', content: 'New.' }],
    ['doc_write_file', { path: 'Knowledge/zephyrine.md', content: 'Changed.' }],
    ['doc_str_replace', { path: 'Knowledge/zephyrine.md', find: 'dusk', replace: 'dawn' }],
    ['doc_insert_text', { path: 'Knowledge/zephyrine.md', content: 'More.', position: { at: 'end' } }],
    ['doc_update_frontmatter', { path: 'Knowledge/zephyrine.md', updates: { mood: 'calm' } }],
    ['doc_move_file', { path: 'Knowledge/zephyrine.md', new_path: 'Knowledge/moved.md' }],
    ['doc_copy_file', { source_mount_point: 'Quilltap General', source_path: 'Knowledge/zephyrine.md', dest_path: 'copy.md' }],
    ['doc_delete_file', { path: 'Knowledge/zephyrine.md' }],
    ['doc_create_folder', { path: 'Attic' }],
    ['doc_delete_folder', { path: 'Attic' }],
    ['doc_move_folder', { path: 'Knowledge', new_path: 'Lore' }],
    ['doc_write_blob', { path: 'a.png', original_filename: 'a.png', mime_type: 'image/png', data_base64: Buffer.from('a').toString('base64') }],
    ['doc_open_document', { path: 'Knowledge/opened.md', create: true }],
  ];
  it.each([['Tide Shelf', () => shelf], ['Quay Folder', () => folder]].flatMap(([name, id]) => WRITES.map(([tool, input]) => [name, tool, input, id] as const)))(
    '%s: %s is refused, in words that name no store', async (name, tool, input, idOf) => {
      const id = (idOf as () => string)();
      const contents = async () => JSON.stringify([
        await repos().docMountFileLinks.findByMountPointId(id), await repos().docMountFolders.findByMountPointId(id),
        await repos().docMountDocuments.findByMountPointId(id),
        (await fs.readdir(root, { recursive: true })).sort(), await fs.readFile(path.join(root, 'Knowledge/zephyrine.md'), 'utf-8'),
      ]);
      const before = await contents();
      await freeze(id);
      try {
        const answer = await useTool(tool, { [tool === 'doc_copy_file' ? 'dest_mount_point' : 'mount_point']: name, ...input }, { chatId });
        expect(answer.success).toBe(false);
        expect(answer.error).toMatch(tool === 'doc_delete_folder' ? /cannot be changed right now|not found|does not exist/ : /cannot be changed right now/);
        expect(answer.error).not.toContain(name);
        expect(await contents()).toBe(before);
      } finally {
        await setStore(id, { enabled: true });
      }
    });

  it('it is no place to save to: not an album, and not a home for a tool or a preset', async () => {
    expect((await listAllPhotoAlbumOptions(repos())).filter(takesPictures).map((album) => album.mountPointId)).not.toContain(shelf);
    expect(JSON.stringify(await listCustomToolDestinations())).not.toContain(shelf);
    const pool = await resolveToolPresetPool({ userId: SINGLE_USER_ID, characterId, projectId, toolName: 'ring_bell' });
    expect(pool.stores.map((store) => store.mountPointId)).not.toContain(shelf);
    expect(pool.stores.map((store) => store.mountPointId)).toContain(vault);
  });

  it('search and replace leaves it alone, and says that it is frozen', async () => {
    const run = { matcher: createTextMatcher('zephyrine', 'amber', { caseSensitive: false, wholeWord: false } as never), stopRequested: () => false } as never;
    const [outcome] = await storeDocumentsHandler.scan(run, new Set(['documents'] as ReplaceTargetId[]));
    expect(JSON.stringify(outcome)).toMatch(/\\"Tide Shelf\\" was left alone: it is frozen/);
  });
});

describe('a store in a folder that no scan has finished here', () => {
  /** The folder as every reader's store has it, and as one that has nothing of it. */
  const FOLDERS: Record<string, (at: string) => Promise<void>> = {
    'empty': async () => undefined,
    'with the files of the index': async (at) => {
      for (const dir of ['Knowledge', 'Tools', 'photos', 'Disguises']) await fs.mkdir(path.join(at, dir));
      await fs.writeFile(path.join(at, 'quay.md'), 'The zephyrine lantern hangs by the quay.');
      await fs.writeFile(path.join(at, 'Knowledge/zephyrine.md'), 'The zephyrine lamp is lit at dusk.');
      await fs.writeFile(path.join(at, 'Tools/ring_bell.tool.json'), JSON.stringify(TOOL));
      await fs.writeFile(path.join(at, 'Tools/ring_bell.softly.settings.json'), '{}');
      await fs.writeFile(path.join(at, 'photos/quay.png'), 'a picture of the quay');
      await fs.link(path.join(at, 'Knowledge/zephyrine.md'), path.join(at, 'twin.txt'));
    },
    'whose files are closed to characters': async (at) => {
      for (const dir of ['Knowledge', 'Elsewhere']) await fs.mkdir(path.join(at, dir));
      await fs.symlink('Elsewhere', path.join(at, 'photos'));
      for (const file of ['quay.md', 'Knowledge/zephyrine.md', 'Elsewhere/quay.png']) {
        await fs.writeFile(path.join(at, file), '---\ncharacter_read: false\n---\nThe zephyrine secret.');
      }
    },
  };

  it.each(Object.entries({ ...READERS, ...READERS_THAT_SAY_SO }))('%s: nothing under it is looked at, and the answer is one whatever it holds', async (_name, { store, read }) => {
    const id = store();
    const { basePath, mountType, enabled, lastScannedAt } = (await repos().docMountPoints.findById(id))!;
    const answers: Record<string, string> = {};
    const looked: string[] = [];
    try {
      for (const [holds, fill] of Object.entries(FOLDERS)) {
        const at = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hushed-')));
        try {
          await fill(at);
          await setStore(id, { basePath: at, mountType: 'filesystem', enabled: false, lastScannedAt: null });
          invalidateMountPoint(id);
          const { answer, looks } = await looksUnder(at, () => read().catch((error: Error) => `refused: ${error.message}`));
          answers[holds] = JSON.stringify(answer ?? null).replaceAll(at, '<folder>');
          looked.push(...looks);
        } finally {
          await fs.rm(at, { recursive: true, force: true });
        }
      }
    } finally {
      await setStore(id, { basePath, mountType, enabled, lastScannedAt });
      invalidateMountPoint(id);
    }
    expect([...new Set(looked)]).toEqual([]);
    for (const answer of Object.values(answers)) {
      expect(answer).toBe(answers.empty);
      expect(answer).not.toMatch(/zephyrine secret|<folder>/);
      expect(answer).not.toContain(`lit at dusk in ${id}`);
      if (id === folder) expect(answer).not.toContain('by the quay');
    }
  });
});

describe('what is off and is not a frozen store stays out of sight', () => {
  const seenBy = async (id: string, name: string) => JSON.stringify([
    (await listAllReadableStores(repos())).filter((store) => store.mountPointId === id),
    (await searchDocumentFiles('hush', { limit: 50 })).results.filter((hit) => hit.mountPointId === id),
    [await useTool('doc_list_files', { mount_point: name })].filter((answer) => answer.formattedText?.includes('hush.md')),
    [await useTool('doc_read_file', { mount_point: name, path: 'hush.md' })].filter((answer) => answer.success),
  ]);

  it('a store that an import is building', async () => {
    const id = await beginStoreBuild('Tide Shelf');
    try {
      const { name } = (await repos().docMountPoints.findById(id))!;
      await repos().projectDocMountLinks.link(projectId, id);
      await repos().docMountFileLinks.linkDocumentContent({
        mountPointId: id, relativePath: 'hush.md', fileName: 'hush.md', folderId: null, fileType: 'markdown', content: 'Hush.',
        contentSha256: createHash('sha256').update('Hush.').digest('hex'), plainTextLength: 5, fileSizeBytes: 5,
      } as never);
      expect(await seenBy(id, name)).toBe('[[],[],[],[]]');
    } finally {
      await repos().projectDocMountLinks.unlink(projectId, id);
      dropStoreBuild(id);
    }
  });

  it('a folder that no scan has finished here', async () => {
    const elsewhere = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'not-opened-')));
    await fs.writeFile(path.join(elsewhere, 'hush.md'), 'Hush.');
    const id = await makeStore('Unopened Folder', { basePath: elsewhere, mountType: 'filesystem', enabled: false });
    await repos().projectDocMountLinks.link(projectId, id);
    try {
      expect(await seenBy(id, 'Unopened Folder')).toBe('[[],[],[],[]]');
      // Switched on it is scanned, and from then on it is a store like any other, frozen or not.
      await setStore(id, { enabled: true });
      await scanMountPoint((await repos().docMountPoints.findById(id))!);
      await freeze(id);
      expect(await useTool('doc_read_file', { mount_point: 'Unopened Folder', path: 'hush.md' })).toMatchObject({ success: true });
    } finally {
      await fs.rm(elsewhere, { recursive: true, force: true });
      await repos().docMountPoints.delete(id);
    }
  });
});
