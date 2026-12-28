/**
 * What a character is told of a store in passing: `self_inventory` lists the files
 * of its vault and its groups' stores and the documents open in the chat, and
 * `project_info` counts the files of the project's store. None of them may name or
 * count a file that is closed to characters, which the document tools say is not
 * there, also when it was closed on disk since the last scan.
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
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { executeSelfInventoryTool, formatSelfInventoryResults } from '@/lib/tools/handlers/self-inventory-handler';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { rowsOpenToCharacter } from '@/lib/tools/handlers/doc-edit/shared';
import { createCache } from '@/lib/utils/cache';
import { assembleCorePacket } from '@/lib/services/aurora-notifications/core-whisper';
import { loadAtlasPool } from '@/lib/atlas/pool';
import { projectMountAtlas, readMountAtlas } from '@/lib/atlas/vault-writes';
import { executeProjectInfoTool, formatProjectInfoResults } from '@/lib/tools/handlers/project-info-handler';

const OPEN = 'The lantern is lit.';
const CLOSED = '---\ncharacter_read: false\n---\nThe lantern keeper lied.';

let instance: RealInstance;
let root: string;
/** A store kept in a folder, linked to the group. */
let store: string;
let vault: string;
let projectStore: string;
let mirela: string;
let projectId: string;
let chatId: string;

const repos = () => getRepositories();
const put = (relativePath: string, text: string) => fs.writeFile(path.join(root, relativePath), text);
const scan = async () => scanMountPoint((await repos().docMountPoints.findById(store))!);
const keep = (mountPointId: string, relativePath: string, text: string) => storeMountFile({
  mountPointId, relativePath, data: Buffer.from(text), originalMimeType: 'text/markdown',
  transcodeImages: false, enqueueEmbedding: false, collisionStrategy: 'overwrite',
});

async function inventory(section: string) {
  const answer = await executeSelfInventoryTool({ sections: [section] }, { userId: 'user-1', chatId, characterId: mirela, projectId });
  expect(answer.success).toBe(true);
  return { answer, said: formatSelfInventoryResults(answer) + JSON.stringify(answer) };
}

beforeAll(async () => {
  instance = await startRealInstance('closed-files-in-character-reports');
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'closed-reports-')));
  ({ id: store } = await repos().docMountPoints.create({
    name: 'Harbor Papers', basePath: root, mountType: 'filesystem', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never));
  mirela = (await repos().characters.create({ name: 'Mirela' } as never)).id;
  vault = (await repos().characters.findById(mirela))!.characterDocumentMountPointId!;
  const group = await repos().groups.create({ name: 'The Harbor Company', state: {} } as never);
  await repos().groupCharacterMembers.addMember(group.id, mirela);
  await repos().groupDocMountLinks.link(group.id, store);
  projectId = (await repos().projects.create({ name: 'The Harbor', userId: 'user-1' } as never)).id;
  projectStore = (await repos().projects.findById(projectId))!.officialMountPointId!;
  await keep(projectStore, 'sealed.md', CLOSED);
  chatId = (await repos().chats.create({ userId: 'user-1', title: 'The quay', participants: [], projectId } as never)).id;
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  await fs.rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const name of await fs.readdir(root)) await fs.rm(path.join(root, name), { recursive: true, force: true });
  await fs.mkdir(path.join(root, 'Disguises'));
  for (const name of ['open.md', 'later.md', 'Disguises/mask.txt']) await put(name, OPEN);
  await put('sealed.md', CLOSED);
  await scan();
  // Closed outside Quilltap, and not scanned since.
  await put('later.md', CLOSED);
});

it('names and counts in a group store only the files its members may read', async () => {
  const { answer, said } = await inventory('vault.groups');
  const groups = answer.vault!.groups!;
  if (!groups.available) throw new Error(groups.message);
  const papers = groups.groups.find((group) => group.mountPointId === store)!;
  expect(papers.files.map((file) => file.relativePath)).toEqual(['open.md']);
  expect(papers.fileCount).toBe(1);
  expect(said).not.toMatch(/sealed|later|mask/);
});

it('names in the vault only the files the character may read, and a closed core file as missing', async () => {
  await keep(vault, 'lore/quay.md', OPEN);
  await keep(vault, 'lore/sealed.md', CLOSED);
  await keep(vault, 'Disguises/mask.md', OPEN);
  await keep(vault, 'manifesto.md', CLOSED);
  const { answer, said } = await inventory('vault.character');
  const character = answer.vault!.character!;
  if (!character.available) throw new Error(character.message);
  const paths = character.files.map((file) => file.relativePath);
  expect(paths).toContain('lore/quay.md');
  expect(character.fileCount).toBe(paths.length);
  expect(said).not.toMatch(/sealed|mask|manifesto/);

  const core = (await inventory('vault.coreFiles')).answer.vault!.coreFiles!;
  if (!core.available) throw new Error(core.message);
  expect(core.files.find((file) => file.path === 'manifesto.md')).toMatchObject({ exists: false, fileSizeBytes: null });
  expect(core.files.some((file) => file.exists)).toBe(true);
});

it('names a document the operator has open only when characters may read it', async () => {
  for (const [filePath, mountPoint] of [
    ['open.md', store], ['sealed.md', store], ['later.md', store], ['Disguises/mask.txt', store],
    // A store that is not there cannot say that its file is open.
    ['adrift.md', '00000000-0000-4000-8000-000000000000'],
  ]) await repos().chatDocuments.create({ chatId, filePath, scope: 'document_store', mountPoint, isActive: true } as never);
  await repos().chatDocuments.create({ chatId, filePath: 'sealed.md', scope: 'project', mountPoint: null, isActive: true } as never);
  const { answer, said } = await inventory('context.files');
  const files = answer.context!.files!;
  if (!files.available) throw new Error('no files section');
  expect(files.files.map((file) => file.filePath)).toEqual(['open.md']);
  expect(said).not.toMatch(/sealed|later|mask|adrift/);
});

it('counts in the project\'s store only the files characters may read', async () => {
  const info = async () => {
    const answer = await executeProjectInfoTool({ action: 'get_info' }, { userId: 'user-1', projectId });
    const { fileCount, blobCount } = (answer.data as { documentStore: { fileCount: number; blobCount: number } }).documentStore;
    return { fileCount, blobCount, said: formatProjectInfoResults(answer) };
  };
  const before = await info();
  expect(before.said).toContain(`(${before.fileCount} files, ${before.blobCount} blobs`);
  // Nothing in the answer changes when files closed to characters are added.
  await keep(projectStore, 'another.md', CLOSED);
  await keep(projectStore, 'Disguises/cloak.md', OPEN);
  await storeMountFile({
    mountPointId: projectStore, relativePath: 'upload.md', data: Buffer.from(CLOSED), originalMimeType: 'text/markdown',
    transcodeImages: false, enqueueEmbedding: false, treatNativeTextAsDocument: false, assetStorage: 'database', collisionStrategy: 'overwrite',
  });
  expect(await info()).toEqual(before);
  await keep(projectStore, 'quay.md', OPEN);
  expect(await info()).toMatchObject({ fileCount: before.fileCount + 1, blobCount: before.blobCount });
});

it('asks each file of a folder on disk once a minute at most for a summary that only counts, and its row every time', async () => {
  createCache('doc-edit.counted-on-disk').clear();
  const caller = { chatId: '', userId: 'user-1', characterId: mirela };
  const rows = async () => repos().docMountFiles.findByMountPointId(store);
  const open = async (options?: { onlyCounted: boolean }) =>
    (await rowsOpenToCharacter(store, await rows(), caller, options)).map((row) => row.relativePath).sort();
  const stat = jest.spyOn(fs, 'stat');
  try {
    expect(await open({ onlyCounted: true })).toEqual(['open.md']);
    expect(stat).toHaveBeenCalled();
    stat.mockClear();
    expect(await open({ onlyCounted: true })).toEqual(['open.md']);
    expect(stat).not.toHaveBeenCalled();
    // A listing that names files asks each time.
    await put('open.md', CLOSED);
    expect(await open()).toEqual([]);
    // So does the count, of a file indexed since.
    await scan();
    expect(await open({ onlyCounted: true })).toEqual([]);
  } finally {
    stat.mockRestore();
  }
});

it('scrolls with doc_focus only to an open document characters may read, and names no other', async () => {
  const focus = async (input: object, extra: object = {}) => {
    const answer = await executeDocEditTool('doc_focus', input as never, { userId: 'user-1', chatId: here, characterId: mirela, projectId, ...extra } as never);
    return { answer, said: JSON.stringify(answer) };
  };
  const here = (await repos().chats.create({ userId: 'user-1', title: 'The pier', participants: [], projectId } as never)).id;
  const open = (filePath: string) => repos().chatDocuments.openDocument(here, { filePath, scope: 'document_store', mountPoint: store });
  const nothing = (await focus({ line: 1 })).answer;
  const guess = (await focus({ path: 'never.md', line: 1 })).answer;
  for (const filePath of ['sealed.md', 'later.md', 'Disguises/mask.txt']) await open(filePath);
  // Only closed documents are open: the answers are those of a chat with none.
  expect((await focus({ line: 1 })).answer).toEqual(nothing);
  expect((await focus({ clear_focus: true })).said).not.toMatch(/sealed|later|mask|chatDocumentId/);
  for (const path of ['sealed.md', 'later.md', 'Disguises/mask.txt']) {
    expect((await focus({ path, line: 1 })).answer).toMatchObject({ success: false, error: String(guess.error).replace('never.md', path) });
  }
  // The person's own run of the tool goes to the newest.
  expect((await focus({ line: 1 }, { operatorOverride: true })).said).toContain('Disguises/mask.txt');
  await open('open.md');
  await repos().chatDocuments.closeDocumentById(here, (await open('sealed.md')).id);
  await open('sealed.md');
  expect((await focus({ line: 1 })).answer).toMatchObject({ success: true, result: { filePath: 'open.md' } });
});

it('leaves a closed file out of the Core whisper, the character\'s own and a group\'s', async () => {
  const groupStore = (await repos().docMountPoints.create({
    name: 'Company Core', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  const group = await repos().groups.create({ name: 'The Lamp Guild', state: {} } as never);
  await repos().groupCharacterMembers.addMember(group.id, mirela);
  await repos().groupDocMountLinks.link(group.id, groupStore);
  await keep(groupStore, 'Core/charter.md', OPEN);
  await keep(groupStore, 'Core/keeper-notes.md', CLOSED);
  await keep(vault, 'Core/creed.md', OPEN);
  await keep(vault, 'Core/warden-notes.md', CLOSED);
  const packet = await assembleCorePacket(mirela, 4096);
  expect(packet!.files.map((file) => file.path).sort()).toEqual(['Core/charter.md', 'Core/creed.md']);
  expect(JSON.stringify(packet)).not.toMatch(/lied|notes/);
});

it('tells a character no lore of an Atlas entry whose file is closed, nor lets it hide an open one', async () => {
  const entry = (id: string, name: string, line = '') => `---\nid: ${id}\nname: ${name}\n${line}---\n\nWhat is known of ${name}.\n`;
  await keep(projectStore, 'Atlas/Lighthouse.md', entry('0a000000-0000-4000-8000-000000000001', 'Lighthouse'));
  await keep(vault, 'Atlas/Lighthouse.md', entry('0a000000-0000-4000-8000-000000000002', 'Lighthouse', 'character_read: false\n'));
  await keep(vault, 'Atlas/Vault Door.md', entry('0a000000-0000-4000-8000-000000000003', 'Vault Door', 'alwaysOn: true\ncharacter_read: false\n'));
  const { entries } = await loadAtlasPool(repos(), { characterId: mirela, projectId });
  expect(entries.map(({ name, origin }) => [name, origin.scope])).toEqual([['Lighthouse', 'project']]);
});

it('keeps an Atlas entry closed when its shelf is saved, also under a new name, and closes no new entry by an old file', async () => {
  const entry = (id: string, name: string, line = '') => `---\nid: ${id}\nname: ${name}\n${line}---\n\nWhat is known of ${name}.\n`;
  const SEALED = '0a000000-0000-4000-8000-000000000011';
  const READ_ONLY = '0a000000-0000-4000-8000-000000000012';
  await keep(vault, 'Atlas/Sealed Cove.md', entry(SEALED, 'Sealed Cove', 'character_read: false\n'));
  await keep(vault, 'Atlas/Tide Table.md', entry(READ_ONLY, 'Tide Table', 'character_write: false\nembed: false\n'));
  await keep(vault, 'Atlas/Quay.md', entry('0a000000-0000-4000-8000-000000000013', 'Quay'));
  const mount = { mountPointId: vault, scope: 'character' as const, characterId: mirela };
  const flagsAt = async (relativePath: string) => {
    const link = await repos().docMountFileLinks.findByMountPointAndPath(vault, relativePath);
    return link && [link.allowCharacterRead, link.allowCharacterWrite, link.allowEmbed];
  };
  const told = async () => (await loadAtlasPool(repos(), { characterId: mirela, projectId })).entries
    .filter(({ origin }) => origin.scope !== 'project').map(({ name }) => name).sort();

  // Any save of the shelf renders every entry from its fields.
  await projectMountAtlas(mount, await readMountAtlas(mount));
  expect(await flagsAt('Atlas/Sealed Cove.md')).toEqual([false, false, false]);
  expect(await flagsAt('Atlas/Tide Table.md')).toEqual([true, false, false]);
  expect(await flagsAt('Atlas/Quay.md')).toEqual([true, true, true]);
  expect(await told()).toEqual(['Quay', 'Tide Table']);

  // Renamed, the entry takes its line to the new file; a new entry at the old name is a file of its own.
  const records = (await readMountAtlas(mount)).map((record) => (record.id === SEALED ? { ...record, name: 'Smugglers Cove' } : record));
  const [quay] = records.filter((record) => record.name === 'Quay');
  await projectMountAtlas(mount, [...records, { ...quay, id: '0a000000-0000-4000-8000-000000000014', name: 'Sealed Cove' }]);
  expect(await flagsAt('Atlas/Smugglers Cove.md')).toEqual([false, false, false]);
  expect(await flagsAt('Atlas/Sealed Cove.md')).toEqual([true, true, true]);
  expect(await told()).toEqual(['Quay', 'Sealed Cove', 'Tide Table']);
});

it('files an imported library file of a project closed when it was closed where it came from', async () => {
  const { writeProjectFileToMountStore } = await import('@/lib/file-storage/project-store-bridge');
  const file = (filename: string) => ({ projectId, filename, content: Buffer.from(CLOSED), contentType: 'text/plain' });
  const flagsOfLink = async (linkId: string | undefined) => {
    const link = await repos().docMountFileLinks.findByIdWithContent(linkId!);
    return link && [link.allowCharacterRead, link.allowCharacterWrite, link.allowEmbed];
  };
  const sealed = await writeProjectFileToMountStore({
    ...file('imported-sealed.txt'), closedAs: { embed: false, characterRead: false, characterWrite: false },
  });
  const plain = await writeProjectFileToMountStore(file('imported-plain.txt'));
  expect(await flagsOfLink(sealed.linkId)).toEqual([false, false, false]);
  expect(await flagsOfLink(plain.linkId)).toEqual([true, true, true]);
});
