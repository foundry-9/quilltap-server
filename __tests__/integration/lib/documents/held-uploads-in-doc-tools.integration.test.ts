/**
 * An upload whose bytes a folder-backed store keeps in the database has an index
 * row and nothing on disk. `doc_list_files` and `doc_grep` walked only the disk
 * and never met it, and `doc_read_file` would not give a PDF's extracted text
 * (#1140). They answer as in a database-backed store now, and hide from a
 * character what the walk hides.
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

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { sha256OfString } from '@/lib/utils/sha256';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

let instance: RealInstance;
let root: string;
let store: string;
let counter = 0;

const linkAt = async (relativePath: string) =>
  (await getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath))!;

/** Put a file in the store as an upload the database keeps, with the text read out of it. */
async function upload(relativePath: string, text: string, bytes = `the bytes of ${relativePath}`) {
  await storeMountFile({
    mountPointId: store,
    relativePath,
    data: Buffer.from(bytes),
    originalMimeType: relativePath.endsWith('.pdf') ? 'application/pdf' : 'text/markdown',
    transcodeImages: false,
    extractText: false,
    treatNativeTextAsDocument: false,
    assetStorage: 'database',
  });
  const { docMountBlobs } = getRepositories();
  const blob = (await docMountBlobs.findByMountPointAndPath(store, relativePath))!;
  await docMountBlobs.updateExtractedText(blob.id, {
    extractedText: text, extractedTextSha256: sha256OfString(text), extractionStatus: 'converted',
  }, (await linkAt(relativePath)).id);
  expect(await linkAt(relativePath)).toMatchObject({ source: 'database' });
}

async function onDisk(relativePath: string, text: string) {
  await fs.mkdir(path.join(root, path.dirname(relativePath)), { recursive: true });
  await fs.writeFile(path.join(root, relativePath), text);
}

const OPERATOR = { userId: 'user-1', operatorOverride: true };
/** A character whose reach is this store, as a member of its project would have it. */
const character = (id = 'char-mirela') => ({
  userId: 'user-1',
  characterId: id,
  mountPool: {
    characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [],
    projectMountPointIds: [store], globalMountPointId: null,
  },
});

interface ToolAnswer {
  success: boolean;
  error?: string;
  formattedText?: string;
  result?: { files?: Array<{ path: string; kind?: string; size: number; uri?: string }>; matches?: Array<{ path: string; match: string }>; content?: string };
}

async function useTool(name: string, input: object, context: object = OPERATOR): Promise<ToolAnswer> {
  return await executeDocEditTool(
    name as never,
    { scope: 'document_store', mount_point: store, ...input } as never,
    context as never,
  ) as ToolAnswer;
}

/** What a listing names: folders with a slash after them. */
async function listed(input: object = {}, context: object = OPERATOR) {
  const answer = await useTool('doc_list_files', input, context);
  expect(answer.success).toBe(true);
  return answer.result!.files!.map((f) => (f.kind === 'folder' ? `${f.path}/` : f.path)).sort();
}

async function found(query: string, input: object = {}, context: object = OPERATOR) {
  const answer = await useTool('doc_grep', { query, ...input }, context);
  expect(answer.success).toBe(true);
  return answer.result!.matches!.map((m) => m.path).sort();
}

beforeAll(async () => {
  instance = await startRealInstance('held-uploads-in-doc-tools');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

async function openStore(mountType: 'database' | 'filesystem') {
  counter += 1;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'held-uploads-')));
  store = (await getRepositories().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: mountType === 'database' ? '' : root, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

afterEach(async () => {
  jest.restoreAllMocks();
  await getRepositories().docMountPoints.update(store, { enabled: false });
  await fs.rm(root, { recursive: true, force: true });
});

describe.each(['database', 'filesystem'] as const)('an upload kept in the database, in a %s store', (mountType) => {
  beforeEach(async () => {
    await openStore(mountType);
    await upload('Maps/harbor.md', 'The harbor lantern is lit at dusk.');
    await upload('Maps/pier.pdf', 'Notes on the pier.\nThe pier lantern was sold.');
  });

  it.each([['the operator', () => OPERATOR], ['a character', () => character()]])('is listed, searched and read by %s', async (_who, context) => {
    expect(await listed({}, context())).toEqual(['Maps/', 'Maps/harbor.md', 'Maps/pier.pdf']);
    expect(await found('lantern', {}, context())).toEqual(['Maps/harbor.md', 'Maps/pier.pdf']);
    expect(await useTool('doc_read_file', { path: 'Maps/pier.pdf' }, context())).toMatchObject({
      success: true,
      result: { content: 'Notes on the pier.\nThe pier lantern was sold.', derivedFromBlob: true },
    });
  });

  it('follows the folder and the pattern asked for', async () => {
    await upload('Letters/quay.md', 'A lantern by the quay.');
    expect(await listed({ folder: 'Maps' })).toEqual(['Maps/harbor.md', 'Maps/pier.pdf']);
    expect((await listed({ pattern: '*.pdf' })).filter((p) => !p.endsWith('/'))).toEqual(['Maps/pier.pdf']);
    expect(await found('lantern', { path: 'Letters' })).toEqual(['Letters/quay.md']);
    expect(await found('LANTERN', { case_sensitive: true })).toEqual([]);
    expect(await found('lantern', { max_results: 1 })).toHaveLength(1);
  });

  it('is not named to a character it is closed to', async () => {
    await getRepositories().docMountFileLinks.updatePolicyFlags((await linkAt('Maps/pier.pdf')).id, {
      allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false,
    });
    expect(await listed({}, character())).toEqual(['Maps/', 'Maps/harbor.md']);
    expect(await found('lantern', {}, character())).toEqual(['Maps/harbor.md']);
    expect(await useTool('doc_read_file', { path: 'Maps/pier.pdf' }, character()))
      .toMatchObject({ success: false, error: expect.stringContaining('File not found: Maps/pier.pdf') });
    expect(await listed()).toContain('Maps/pier.pdf');
    expect(await found('lantern')).toContain('Maps/pier.pdf');
  });

  it('is closed to characters where its own frontmatter closes it', async () => {
    const text = '---\ncharacter_read: false\n---\nThe lantern keeper lied.';
    await upload('Secrets/keeper.md', text, text);
    expect((await listed({}, character())).filter((p) => p.endsWith('.md'))).toEqual(['Maps/harbor.md']);
    expect(await found('keeper', {}, character())).toEqual([]);
    const calls: Array<[string, object]> = [
      ['doc_read_file', {}],
      ['doc_str_replace', { find: 'lied', replace: 'slept' }],
      ['doc_insert_text', { position: { at: 'end' }, content: 'More.' }],
    ];
    for (const [tool, input] of calls) {
      expect(await useTool(tool, { path: 'Secrets/keeper.md', ...input }, character()))
        .toMatchObject({ success: false, error: expect.stringContaining('File not found: Secrets/keeper.md') });
    }
    // A write would make a file where nothing is, so it is told what it is of any path it may not write at.
    expect(await useTool('doc_write_file', { path: 'Secrets/keeper.md', content: 'Mine now.' }, character()))
      .toMatchObject({ success: false, error: expect.stringContaining('That path cannot be written: Secrets/keeper.md') });
    expect(await listed()).toContain('Secrets/keeper.md');
    expect(await found('keeper')).toEqual(['Secrets/keeper.md']);
    expect(await useTool('doc_read_file', { path: 'Secrets/keeper.md' })).toMatchObject({ success: true, result: { content: text } });
  });

  it('is read and not changed by characters where its own frontmatter says so', async () => {
    const text = '---\ncharacter_write: false\n---\nThe lantern hours.';
    await upload('Maps/hours.md', text, text);
    expect(await useTool('doc_read_file', { path: 'Maps/hours.md' }, character())).toMatchObject({ success: true });
    expect(await useTool('doc_str_replace', { path: 'Maps/hours.md', find: 'hours', replace: 'days' }, character()))
      .toMatchObject({ success: false, error: expect.stringContaining('read-only to characters') });
    expect(await useTool('doc_str_replace', { path: 'Maps/hours.md', find: 'hours', replace: 'days' })).toMatchObject({ success: true });
  });

  it('is not named to a character under Disguises/', async () => {
    await upload('Disguises/mask.pdf', 'The lantern bearer wears a mask.');
    expect((await listed({}, character())).filter((p) => p.startsWith('Disguises'))).toEqual([]);
    expect(await found('mask', {}, character())).toEqual([]);
    expect(await useTool('doc_read_file', { path: 'Disguises/mask.pdf' }, character())).toMatchObject({ success: false });
    expect(await listed()).toContain('Disguises/mask.pdf');
  });
});

describe('an upload kept in the database, beside the files of a folder-backed store', () => {
  beforeEach(async () => {
    await openStore('filesystem');
    await upload('Maps/harbor.md', 'The harbor lantern is lit at dusk.');
    await upload('Maps/Old/pier.pdf', 'The pier lantern was sold.');
  });

  it('is listed at the depth asked for, with the folders only it has', async () => {
    await onDisk('Maps/tides.md', 'No lantern at low tide.');
    expect(await listed()).toEqual(['Maps/', 'Maps/Old/', 'Maps/Old/pier.pdf', 'Maps/harbor.md', 'Maps/tides.md']);
    expect(await listed({ recursive: false })).toEqual(['Maps/']);
    expect(await listed({ folder: 'Maps', recursive: false })).toEqual(['Maps/Old/', 'Maps/harbor.md', 'Maps/tides.md']);
    expect(await found('lantern')).toEqual(['Maps/Old/pier.pdf', 'Maps/harbor.md', 'Maps/tides.md']);
    expect(await found('lantern', { path: 'Maps/Old' })).toEqual(['Maps/Old/pier.pdf']);
  });

  it('is left out where a file on disk has its path', async () => {
    await onDisk('Maps/harbor.md', 'A file of the same name.');
    expect((await listed()).filter((p) => p === 'Maps/harbor.md')).toHaveLength(1);
    expect(await found('lantern')).toEqual(['Maps/Old/pier.pdf']);
    expect(await found('same name')).toEqual(['Maps/harbor.md']);
  });

  it('leaves a PDF on disk refused, though an upload has its path', async () => {
    await onDisk('Maps/Old/pier.pdf', '%PDF-1.4');
    const read = jest.spyOn(fs, 'readFile');
    expect(await useTool('doc_read_file', { path: 'Maps/Old/pier.pdf' }))
      .toMatchObject({ success: false, error: 'File is not a supported text format: Maps/Old/pier.pdf' });
    expect(read.mock.calls.map(([file]) => String(file)).filter((file) => file.endsWith('pier.pdf'))).toEqual([]);
  });

  it('is not shown in a hidden folder, as a file on disk is not', async () => {
    await upload('Maps/.drafts/quay.md', 'A lantern by the quay.');
    await onDisk('Maps/.drafts/reef.md', 'A lantern on the reef.');
    expect((await listed()).filter((p) => p.includes('.drafts'))).toEqual([]);
    expect((await found('lantern')).filter((p) => p.includes('.drafts'))).toEqual([]);
    expect(await listed({ folder: 'Maps/.drafts' })).toEqual(['Maps/.drafts/quay.md', 'Maps/.drafts/reef.md']);
  });

  it('does not lose the other files of the answer when its folder is a link that goes round in a circle', async () => {
    await onDisk('tides.md', 'No lantern at low tide.');
    await upload('Loop/quay.pdf', 'A lantern by the quay.');
    await fs.symlink(path.join(root, 'Loop'), path.join(root, 'Loop'));
    for (const context of [OPERATOR, character()]) {
      expect(await listed({}, context)).toEqual(['Maps/', 'Maps/Old/', 'Maps/Old/pier.pdf', 'Maps/harbor.md', 'tides.md']);
      expect(await found('lantern', {}, context)).toEqual(['Maps/Old/pier.pdf', 'Maps/harbor.md', 'tides.md']);
    }
  });

  it('is searched by its own code where it is an SVG', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>lantern</text></svg>';
    await storeMountFile({
      mountPointId: store, relativePath: 'Maps/chart.svg', data: Buffer.from(svg), originalMimeType: 'image/svg+xml',
      transcodeImages: false, extractText: false, treatNativeTextAsDocument: false, assetStorage: 'database',
    });
    expect(await useTool('doc_read_file', { path: 'Maps/chart.svg' })).toMatchObject({ success: true, result: { content: svg } });
    expect(await found('lantern', { path: 'Maps/chart' }, character())).toEqual(['Maps/chart.svg']);
  });

  it('is found through a linked folder, and hidden there by the rules of its own place', async () => {
    await onDisk('Maps/Old/reef.md', 'A lantern on the reef.');
    await fs.symlink(path.join(root, 'Maps/Old'), path.join(root, 'Shortcut'));
    expect(await listed({ folder: 'Shortcut' }, character())).toEqual(['Shortcut/pier.pdf', 'Shortcut/reef.md']);
    expect(await found('pier', { path: 'Shortcut' }, character())).toEqual(['Maps/Old/pier.pdf']);
    expect(await useTool('doc_read_file', { path: 'Shortcut/pier.pdf' }, character()))
      .toMatchObject({ success: true, result: { content: 'The pier lantern was sold.' } });

    await upload('Disguises/mask.pdf', 'The mask.');
    await fs.mkdir(path.join(root, 'Disguises'));
    await fs.symlink(path.join(root, 'Disguises'), path.join(root, 'Masks'));
    expect(await listed({ folder: 'Masks' }, character())).toEqual([]);
    expect(await useTool('doc_read_file', { path: 'Masks/mask.pdf' }, character())).toMatchObject({ success: false });
  });

  it('is not read through a linked folder when it is closed, though an old open entry has the path typed', async () => {
    await fs.mkdir(path.join(root, 'Maps/Old'), { recursive: true });
    await fs.symlink(path.join(root, 'Maps/Old'), path.join(root, 'Shortcut'));
    const { docMountFileLinks } = getRepositories();
    await docMountFileLinks.updatePolicyFlags((await linkAt('Maps/Old/pier.pdf')).id, {
      allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false,
    });
    await docMountFileLinks.linkFilesystemFile({
      mountPointId: store, relativePath: 'Shortcut/pier.pdf', fileName: 'pier.pdf', fileType: 'pdf',
      sha256: 'a'.repeat(64), fileSizeBytes: 1, lastModified: new Date().toISOString(),
    });

    expect(await useTool('doc_read_file', { path: 'Shortcut/pier.pdf' }, character()))
      .toMatchObject({ success: false, error: expect.stringContaining('File not found: Shortcut/pier.pdf') });
    expect(await listed({ folder: 'Shortcut' }, character())).toEqual([]);
    expect(await useTool('doc_read_file', { path: 'Shortcut/pier.pdf' })).toMatchObject({ success: true });
  });

  it('does not let an old open entry under a linked folder open a closed file on disk', async () => {
    const text = '---\ncharacter_read: false\n---\nThe reef secret.';
    await onDisk('Maps/Old/reef.md', text);
    await fs.symlink(path.join(root, 'Maps/Old'), path.join(root, 'Shortcut'));
    const { docMountFileLinks } = getRepositories();
    for (const [folder, open] of [['Maps/Old', false], ['Shortcut', true]] as const) {
      await docMountFileLinks.linkFilesystemFile({
        mountPointId: store, relativePath: `${folder}/reef.md`, fileName: 'reef.md', fileType: 'markdown',
        sha256: sha256OfString(text), fileSizeBytes: text.length, lastModified: new Date().toISOString(),
      });
      await docMountFileLinks.updatePolicyFlags((await linkAt(`${folder}/reef.md`)).id, {
        allowEmbed: open, allowCharacterRead: open, allowCharacterWrite: open,
      });
    }
    for (const [tool, input] of [['doc_read_file', {}], ['doc_str_replace', { find: 'secret', replace: 'rumor' }]] as const) {
      expect(await useTool(tool, { path: 'Shortcut/reef.md', ...input }, character()))
        .toMatchObject({ success: false, error: expect.stringContaining('File not found: Shortcut/reef.md') });
    }
    expect(await fs.readFile(path.join(root, 'Maps/Old/reef.md'), 'utf-8')).toBe(text);
    expect(await useTool('doc_read_file', { path: 'Shortcut/reef.md' })).toMatchObject({ success: true });
  });

  it('is left out of a guarded own vault where it is part of the core', async () => {
    await upload('identity.md', 'I keep the lantern.');
    await upload('Prompts/voice.md', 'Speak of the lantern.');
    const { characters } = getRepositories();
    jest.spyOn(characters, 'findById').mockResolvedValue({ id: 'char-mirela', name: 'Mirela', systemTransparency: false, characterDocumentMountPointId: store } as never);
    jest.spyOn(characters, 'findByIdRaw').mockResolvedValue({ id: 'char-mirela', name: 'Mirela', characterDocumentMountPointId: store } as never);
    const pool = character();
    const own = { ...pool, mountPool: { ...pool.mountPool, projectMountPointIds: [], characterMountPointId: store } };
    expect(await listed({}, own)).toEqual(['Maps/', 'Maps/Old/', 'Maps/Old/pier.pdf', 'Maps/harbor.md']);
    expect(await listed({ folder: 'Prompts' }, own)).toEqual([]);
    expect(await found('lantern', {}, own)).toEqual(['Maps/Old/pier.pdf', 'Maps/harbor.md']);
  });

  it('is listed under the scope that means the store', async () => {
    const { docMountPoints } = getRepositories();
    store = (await getGeneralMountPointId())!;
    await docMountPoints.update(store, { mountType: 'filesystem', basePath: root });
    await upload('Maps/harbor.md', 'The harbor lantern is lit at dusk.');
    const answer = await useTool('doc_list_files', { scope: 'general', mount_point: undefined }, character());
    expect(answer.result!.files!.find((f) => f.path === 'Maps/harbor.md')).toMatchObject({
      kind: 'file', size: 'the bytes of Maps/harbor.md'.length, uri: 'qtap://general/Maps/harbor.md',
    });
  });

  it('is still shown while the folder of the store cannot be reached', async () => {
    await fs.rm(root, { recursive: true });
    expect(await listed()).toEqual(['Maps/', 'Maps/Old/', 'Maps/Old/pier.pdf', 'Maps/harbor.md']);
    expect(await found('pier')).toEqual(['Maps/Old/pier.pdf']);
  });
});
