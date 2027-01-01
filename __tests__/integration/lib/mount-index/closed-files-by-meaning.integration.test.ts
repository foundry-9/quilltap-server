/**
 * What a search by meaning answers with: the chunks of files that are open to
 * embedding, whatever vectors the index holds. A real instance; the provider is a
 * stub that gives every text the same vector.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// Nothing here may claim a job.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(async () => ({ embedding: new Float32Array([1, 0, 0, 0]), model: 'm', dimensions: 4, provider: 'OLLAMA' })),
}));
// The describer: never called for real.
jest.mock('@/lib/chat/file-attachment-fallback', () => ({
  ...jest.requireActual('@/lib/chat/file-attachment-fallback'),
  generateImageDescription: jest.fn(async () => ({ type: 'image_description', imageDescription: 'A lamp on a quay.' })),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback';
import { retrieveKnowledgeForTurn } from '@/lib/chat/context/knowledge-injector';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getGeneralMountPointId, setBuiltInStorePointer } from '@/lib/instance-settings';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { searchDocumentChunks, type DocumentSearchOptions } from '@/lib/mount-index/document-search';
import { moveFile } from '@/lib/mount-index/file-ops';
import { invalidateAll } from '@/lib/mount-index/mount-chunk-cache';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { searchAlbums } from '@/lib/photos/album-places';
import { autoDescribeChatImageAttachment } from '@/lib/photos/auto-describe-attachment';
import { getRepositories } from '@/lib/repositories/factory';
import { startupState } from '@/lib/startup/startup-state';
import { executeSearchScriptoriumTool } from '@/lib/tools/handlers/search-scriptorium-handler';
import { POST } from '@/server/routes/v1/mount-points/route';

const QUERY = new Float32Array([1, 0, 0, 0]);
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

let instance: RealInstance;
let store: string;
const folders: string[] = [];

const makeStore = async (patch: object = {}): Promise<string> => (await repos().docMountPoints.create({
  name: `Shelf ${randomUUID()}`, basePath: '', mountType: 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...patch,
} as never)).id;
/** Give every chunk of a store a vector, closest to the query first in the order of the names. */
async function embed(id: string): Promise<void> {
  const chunks = index().prepare(
    'SELECT c.id FROM doc_mount_chunks c JOIN doc_mount_file_links l ON l.id = c.linkId WHERE c.mountPointId = ? ORDER BY l.relativePath',
  ).pluck().all(id) as string[];
  for (const [i, chunk] of chunks.entries()) {
    const x = 1 - i / 100;
    await repos().docMountChunks.updateEmbedding(chunk, new Float32Array([x, Math.sqrt(1 - x * x), 0, 0]));
  }
}
const vectorsIn = (id: string) =>
  index().prepare('SELECT COUNT(*) FROM doc_mount_chunks WHERE mountPointId = ? AND embedding IS NOT NULL').pluck().get(id);
/** Change what a file's index entry says, and nothing else: no cache hears of it. */
const setFlag = (name: string, column: 'allowEmbed' | 'allowCharacterRead', value: unknown) =>
  index().prepare(`UPDATE doc_mount_file_links SET ${column} = ? WHERE mountPointId = ? AND relativePath = ?`).run(value, store, name);
const find = async (options: DocumentSearchOptions = {}, id = store) =>
  (await searchDocumentChunks(QUERY, { mountPointIds: [id], ...options })).map((hit) => hit.relativePath).sort();

beforeAll(async () => {
  instance = await startRealInstance('closed-files-by-meaning', { template: true });
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);
afterAll(async () => {
  await instance?.stop();
  await Promise.all(folders.map((folder) => fs.rm(folder, { recursive: true, force: true })));
});
beforeEach(async () => {
  // The search tool goes through every store.
  index().exec('DELETE FROM doc_mount_chunks');
  invalidateAll();
  store = await makeStore();
  jest.mocked(generateImageDescription).mockClear();
});

describe('a file that its index entry closes', () => {
  beforeEach(async () => {
    for (const name of ['Knowledge/a.md', 'Knowledge/b.md']) await writeDatabaseDocument(store, name, `The lamp of ${name} is lit.`);
    await embed(store);
  });

  it('is left out as soon as the entry says so, with the chunks already in memory, and its vector stays', async () => {
    expect(await find()).toEqual(['Knowledge/a.md', 'Knowledge/b.md']);
    setFlag('Knowledge/a.md', 'allowEmbed', 0);
    for (const options of [{}, { includeBlocked: true }, { pathPrefix: 'Knowledge/' }, { limit: 1 }]) {
      expect(await find(options)).toEqual(['Knowledge/b.md']);
    }
    expect(vectorsIn(store)).toBe(2);

    setFlag('Knowledge/a.md', 'allowEmbed', 1);
    expect(await find()).toEqual(['Knowledge/a.md', 'Knowledge/b.md']);
  });

  it('nothing is found, and no error raised, when every file is closed', async () => {
    setFlag('Knowledge/a.md', 'allowEmbed', 0);
    setFlag('Knowledge/b.md', 'allowEmbed', 0);
    expect(await find()).toEqual([]);
    expect(await find({ includeBlocked: true })).toEqual([]);
  });

  it('a file whose entry is damaged is left out, and the rest is found', async () => {
    setFlag('Knowledge/a.md', 'allowEmbed', 'maybe');
    expect(await find()).toEqual(['Knowledge/b.md']);
  });

  it.each([{ enabled: false }, { conversionStatus: 'converting' }])('a store that is %j is searched all the same, without it', async (state) => {
    await repos().docMountPoints.update(store, state as never);
    expect(await find()).toEqual(['Knowledge/a.md', 'Knowledge/b.md']);
    setFlag('Knowledge/a.md', 'allowEmbed', 0);
    expect(await find()).toEqual(['Knowledge/b.md']);
  });

  it('the operator still finds what is hidden from characters only', async () => {
    setFlag('Knowledge/a.md', 'allowCharacterRead', 0);
    expect(await find()).toEqual(['Knowledge/b.md']);
    expect(await find({ includeBlocked: true })).toEqual(['Knowledge/a.md', 'Knowledge/b.md']);
  });

  it('is found by no reader: the search route, the search tool, the knowledge of a turn', async () => {
    const readers: Record<string, () => Promise<unknown>> = {
      route: async () => (await POST(new Request('http://localhost:3000/api/v1/mount-points?action=semantic-search', {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({ query: 'lamp', mountPointIds: [store] }),
      }))).json(),
      tool: () => executeSearchScriptoriumTool({ query: 'lamp', sources: ['documents'], limit: 20 }, { userId: SINGLE_USER_ID, operatorSurface: true }),
      turn: () => retrieveKnowledgeForTurn(turn()),
    };
    const turn = () => ({
      userId: SINGLE_USER_ID, characterId: randomUUID(), query: 'lamp', budgetTokens: 2000, projectMountPointIds: [store], provider: 'OLLAMA',
    }) as never;
    for (const [name, read] of Object.entries(readers)) {
      expect([name, JSON.stringify(await read())]).toEqual([name, expect.stringContaining('a.md')]);
    }
    setFlag('Knowledge/a.md', 'allowEmbed', 0);
    for (const [name, read] of Object.entries(readers)) {
      const answer = JSON.stringify(await read());
      expect([name, answer.includes('a.md'), answer.includes('b.md')]).toEqual([name, false, true]);
    }
  });
});

it('a picture is found by its description until it is closed', async () => {
  await writeDatabaseDocument(store, 'photos/quay.md', 'A lamp on a quay.');
  await embed(store);
  const albums = async () => (await searchAlbums(QUERY, { mountPointIds: [store] })).map((hit) => hit.relativePath);
  expect(await albums()).toEqual(['photos/quay.md']);
  setFlag('photos/quay.md', 'allowEmbed', 0);
  expect(await albums()).toEqual([]);
});

it('the file of a theme draft is not found', async () => {
  const general = await getGeneralMountPointId();
  // Made while the store is an ordinary one: in Quilltap General the chunker makes none.
  await writeDatabaseDocument(store, 'Themes/harbour/notes.md', 'The lamp is green.');
  await writeDatabaseDocument(store, 'notes.md', 'The lamp is lit.');
  await embed(store);
  await setBuiltInStorePointer('generalMountPointId' as never, store);
  try {
    expect(await find()).toEqual(['notes.md']);
  } finally {
    if (general) await setBuiltInStorePointer('generalMountPointId' as never, general);
  }
});

describe('a file on disk', () => {
  let folder: string;
  const write = async (name: string, text: string, ahead = 0) => {
    await fs.writeFile(path.join(folder, name), text);
    const at = new Date(Date.now() + ahead);
    await fs.utimes(path.join(folder, name), at, at);
  };

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'by-meaning-'));
    folders.push(folder, `${folder}-away`);
    await write('a.md', 'The lamp is lit.');
    await write('b.md', 'The lamp is out.');
    store = await makeStore({ basePath: folder, mountType: 'filesystem' });
    await scanMountPoint((await repos().docMountPoints.findById(store))!);
    await embed(store);
    expect(await find()).toEqual(['a.md', 'b.md']);
  });

  it.each([['embed: false'], ['character_read: false']])('is left out before the next scan once it says %s, and the next hit takes its place', async (line) => {
    await write('a.md', `---\n${line}\n---\nThe lamp is lit.`, 5_000);
    expect(await find({ limit: 1 })).toEqual(['b.md']);
    expect(await find({ includeBlocked: true })).toEqual(['b.md']);
    expect(vectorsIn(store)).toBe(2);
  });

  it('is left out of a frozen store too, where no scan will read it', async () => {
    await repos().docMountPoints.update(store, { enabled: false });
    await write('a.md', '---\nembed: false\n---\nThe lamp is lit.', 5_000);
    expect(await find()).toEqual(['b.md']);
  });

  it('is found by its old text when it was changed or deleted and not closed, also in a frozen store', async () => {
    await repos().docMountPoints.update(store, { enabled: false });
    await write('a.md', 'The lamp is broken.', 5_000);
    await fs.rm(path.join(folder, 'b.md'));
    expect(await find()).toEqual(['a.md', 'b.md']);
    expect(await find({ includeBlocked: true })).toEqual(['a.md', 'b.md']);
  });

  it('is found while the folder of its store is away', async () => {
    await fs.rename(folder, `${folder}-away`);
    expect(await find()).toEqual(['a.md', 'b.md']);
  });
});

describe('a picture that Quilltap describes of its own accord', () => {
  const describePicture = (linkId: string, askedFor?: boolean) =>
    autoDescribeChatImageAttachment({ linkId, userId: SINGLE_USER_ID, repos: repos(), askedFor });
  async function picture(relativePath: string): Promise<string> {
    const data = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: Math.floor(Math.random() * 255), g: 90, b: 40 } } }).png().toBuffer();
    return (await storeMountFile({
      mountPointId: store, relativePath, data, originalMimeType: 'image/png', originalFileName: path.basename(relativePath), enqueueEmbedding: false,
    })).linkId!;
  }

  it('is not sent from a folder that closes it, unless somebody asks', async () => {
    const closed = await picture('Disguises/images/lamp.png');
    expect(await describePicture(closed)).toMatchObject({ skipReason: 'closed', description: null });
    expect(generateImageDescription).not.toHaveBeenCalled();

    expect((await describePicture(closed, true)).description).toBe('A lamp on a quay.');
    expect(generateImageDescription).toHaveBeenCalledTimes(1);
  });

  it('is sent from anywhere else, until it is moved into one', async () => {
    const open = await picture('lamp.png');
    const [{ relativePath }] = await repos().docMountFileLinks.findByIdsWithContent([open]);
    await moveFile({ sourceMountPointId: store, sourcePath: relativePath, destMountPointId: store, destPath: `Disguises/${relativePath}` });
    expect(await describePicture(open)).toMatchObject({ skipReason: 'closed' });

    expect((await describePicture(await picture('pier.png'))).linksUpdated).toBe(1);
  });
});
