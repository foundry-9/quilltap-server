/**
 * A Markdown file uploaded into a store is kept as bytes, and its index row was
 * written without reading them: one that said `character_read: false` had an
 * open row, so every doc tool that asks the row alone opened it. The row's flags
 * come from the file's own text now, whenever its bytes are stored, replaced or
 * moved, and every doc tool asks the one gate in
 * `lib/tools/handlers/doc-edit/shared.ts`.
 *
 * Also here: the gate looks under the path a linked folder leads to as well as
 * the one typed, for `Disguises/` and the core of a guarded own vault too, and a
 * path that is a link going round in a circle does not end a search of the
 * other stores.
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
import { createCache } from '@/lib/utils/cache';
import { getRepositories } from '@/lib/repositories/factory';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';
import { processMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
import { copyFile, linkFile, moveFile } from '@/lib/mount-index/file-ops';
import { reindexLinks } from '@/lib/mount-index/reindex';
import { convertStoreToDatabase } from '@/lib/mount-index/store-admin';
import { resolveDocEditPath } from '@/lib/doc-edit';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { closeHeldMarkdownByFrontmatter, hasOpenHeldMarkdown } from '@/migrations/lib/held-markdown-policy';
import { closeHeldMarkdownByFrontmatterMigration } from '@/migrations/scripts/close-held-markdown-by-frontmatter-v1';
import { sha256OfString } from '@/lib/utils/sha256';
import { buildTurnDocReferences } from '@/lib/chat/context/doc-references-section';
import { findDocuments, listDocuments } from '@/lib/research/documents';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

let instance: RealInstance;
let root: string;
let store: string;
let other: string;
const made: Array<{ id: string; root: string }> = [];

const links = () => getRepositories().docMountFileLinks;
const linkAt = async (relativePath: string, mountPointId = store) => links().findByMountPointAndPath(mountPointId, relativePath);
const flagsAt = async (relativePath: string, mountPointId = store) => {
  const link = (await linkAt(relativePath, mountPointId))!;
  return { read: link.allowCharacterRead, write: link.allowCharacterWrite, embed: link.allowEmbed };
};
const OPEN = { read: true, write: true, embed: true };
const CLOSED = { read: false, write: false, embed: false };
const READ_ONLY = { read: true, write: false, embed: true };

/** Store bytes as every chat upload is stored: whole, and kept in the database. Nothing indexes them behind the test. */
async function upload(relativePath: string, bytes: string, mountPointId = store) {
  await storeMountFile({
    mountPointId, relativePath, data: Buffer.from(bytes),
    originalMimeType: relativePath.endsWith('.md') ? 'text/markdown' : 'application/octet-stream',
    transcodeImages: false, enqueueEmbedding: false, treatNativeTextAsDocument: false, assetStorage: 'database', collisionStrategy: 'overwrite',
  });
  expect(await linkAt(relativePath, mountPointId)).toMatchObject({ source: 'database', fileType: 'blob' });
}

async function openStore(mountType: 'database' | 'filesystem') {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'closed-uploads-')));
  const { id } = await getRepositories().docMountPoints.create({
    name: `Cabinet ${made.length + 1}`, basePath: mountType === 'database' ? '' : folder, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  made.push({ id, root: folder });
  return { id, root: folder };
}

const OPERATOR = { userId: 'user-1', operatorOverride: true };
const character = () => ({
  userId: 'user-1',
  characterId: 'char-mirela',
  mountPool: {
    characterMountPointId: null as string | null, participantMountPointIds: [], groupMountPointIds: [],
    projectMountPointIds: [store, other], globalMountPointId: null,
  },
});

interface ToolAnswer {
  success: boolean;
  error?: string;
  formattedText?: string;
  result?: { files?: Array<{ path: string }>; matches?: Array<{ path: string }>; blobs?: Array<{ relative_path: string }> };
}

async function useTool(name: string, input: object, context: object = character()): Promise<ToolAnswer> {
  return await executeDocEditTool(name as never, { mount_point: store, ...input } as never, context as never) as ToolAnswer;
}

/** Every doc tool that names one file, as calls on it that would work on an open one. */
const readsOf = (at: string): Array<[string, object]> => [
  ['doc_read_file', { path: at }],
  ['doc_read_frontmatter', { path: at }],
  ['doc_read_heading', { path: at, heading: 'Keeper' }],
  ['doc_open_document', { path: at }],
  ['doc_read_blob', { path: at, include_bytes: true }],
  ['doc_copy_file', { source_mount_point: store, source_path: at, dest_mount_point: other, dest_path: 'taken.md' }],
];
const writesOf = (at: string): Array<[string, object]> => [
  ['doc_write_file', { path: at, content: 'Mine now.' }],
  ['doc_str_replace', { path: at, find: 'lied', replace: 'slept' }],
  ['doc_insert_text', { path: at, position: { at: 'end' }, content: 'More.' }],
  ['doc_update_frontmatter', { path: at, updates: { character_read: true, character_write: true } }],
  ['doc_update_heading', { path: at, heading: 'Keeper', content: 'He slept.' }],
  ['doc_open_document', { path: at, create: true }],
  ['doc_move_file', { path: at, new_path: 'moved.md' }],
  ['doc_move_file', { path: 'Letters/open.md', new_path: at }],
  ['doc_copy_file', { source_mount_point: other, source_path: 'source.md', dest_mount_point: store, dest_path: at }],
  ['doc_write_blob', { path: at, data_base64: Buffer.from('Mine now.').toString('base64'), mime_type: 'text/markdown' }],
  ['doc_delete_blob', { path: at }],
  ['doc_delete_file', { path: at }],
];
/**
 * What a call is told of a path characters may not write at. One that would make
 * something there succeeds where nothing is, so it cannot be told that the file is
 * missing: it gets the one answer for every such path.
 */
const refusalAt = (input: object, at: string, ordinary = /not found/i): RegExp => {
  const call = input as { path?: string; content?: string; heading?: string; position?: object; data_base64?: string; create?: boolean; new_path?: string; dest_path?: string };
  const writesWhole = call.content !== undefined && call.heading === undefined && call.position === undefined;
  return writesWhole || call.data_base64 !== undefined || call.create || call.new_path === at || call.dest_path === at
    ? /^That path cannot be written: / : ordinary;
};
const text = (flags: string) => `---\n${flags}\n---\n# Keeper\n\nThe lantern keeper lied.`;

/** The bytes a store keeps at a path, to show that a refused call changed nothing. */
const bytesAt = async (relativePath: string) => {
  const link = await linkAt(relativePath);
  return link ? (await getRepositories().docMountBlobs.readDataByFileId(link.fileId))?.toString('utf-8') : null;
};

beforeAll(async () => {
  instance = await startRealInstance('uploads-closed-to-characters');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const { id, root: folder } of made.splice(0)) {
    for (const link of await links().findByMountPointId(id)) await links().deleteWithGC(link.id);
    await getRepositories().docMountPoints.delete(id);
    await fs.rm(folder, { recursive: true, force: true });
  }
});

describe.each(['database', 'filesystem'] as const)('an uploaded Markdown file in a %s store', (mountType) => {
  beforeEach(async () => {
    ({ id: store, root } = await openStore(mountType));
    ({ id: other } = await openStore('database'));
    await upload('Letters/open.md', '# Keeper\n\nThe lantern is lit.');
    await upload('source.md', '# Keeper\n\nAnother lantern.', other);
  });

  it('is closed to every doc tool a character has where its frontmatter closes it', async () => {
    const at = 'Letters/keeper.md';
    const secret = text('character_read: false');
    await upload(at, secret);
    expect(await flagsAt(at)).toEqual(CLOSED);

    for (const [tool, input] of [...readsOf(at), ...writesOf(at)]) {
      const answer = await useTool(tool, input);
      expect({ tool, input, ...answer }).toMatchObject({ success: false, error: expect.stringMatching(refusalAt(input, at)) });
      expect(JSON.stringify(answer)).not.toContain('lied');
    }
    expect(await bytesAt(at)).toBe(secret);
    expect(await bytesAt('Letters/open.md')).toBe('# Keeper\n\nThe lantern is lit.');
    expect(await linkAt('taken.md', other)).toBeNull();

    expect((await useTool('doc_list_files', {})).result!.files!.map((f) => f.path)).not.toContain(at);
    expect((await useTool('doc_list_blobs', {})).result!.blobs!.map((b) => b.relative_path)).toEqual(['Letters/open.md']);
    expect((await useTool('doc_grep', { query: 'lantern', mount_point: undefined })).result!.matches!.map((m) => m.path).sort())
      .toEqual(['Letters/open.md', 'source.md']);
    for (const [tool, input, refusal] of [
      ['doc_move_folder', { path: 'Letters', new_path: 'Post' }, 'This folder cannot be moved: Letters.'],
      ['doc_delete_folder', { path: 'Letters' }, 'Folder is not empty: Letters.'],
    ] as const) {
      expect(await useTool(tool, input)).toMatchObject({ success: false, error: expect.stringContaining(refusal) });
    }
  });

  it('is no different to the folder tools from a path where nothing is', async () => {
    await upload('Letters/k.md', text('character_read: false'));
    if (mountType === 'filesystem') await fs.writeFile(path.join(root, 'disk.md'), text('character_read: false'));
    const answers = async (at: string) => {
      const said = [];
      for (const [tool, input] of [
        ['doc_delete_folder', { path: at }],
        ['doc_move_folder', { path: at, new_path: 'zz' }],
      ] as const) {
        const answer = await useTool(tool, input);
        expect({ tool, at, ...answer }).toMatchObject({ tool, success: false });
        said.push(answer.error!.replaceAll(at, '<path>'));
      }
      return said;
    };
    const missing = await answers('Letters/nothing.md');
    await upload('Drafts/page.md', 'A page.');
    for (const at of mountType === 'filesystem' ? ['Letters/k.md', 'disk.md'] : ['Letters/k.md']) {
      expect(await answers(at)).toEqual(missing);
      expect(await useTool('doc_create_folder', { path: at })).toMatchObject({ success: false, error: expect.stringMatching(/^That path cannot be written: /) });
      if (mountType !== 'filesystem') continue;
      for (const [tool, input] of [
        ['doc_write_file', { path: `${at}/x.md`, content: 'x' }],
        ['doc_create_folder', { path: `${at}/deep` }],
        ['doc_move_folder', { path: 'Drafts', new_path: `${at}/deep` }],
      ] as const) {
        expect({ tool, ...(await useTool(tool, input)) }).toMatchObject({ tool, success: false, error: expect.stringMatching(/^That path cannot be written: /) });
      }
    }
    expect(await linkAt('Letters/k.md')).not.toBeNull();
  });

  it('is answered by every tool as a path where nothing is', async () => {
    const closed = text('character_read: false');
    await upload('Letters/k.md', closed);
    await upload('Letters/locked.md', text('character_write: false'));
    const paths = ['Letters/k.md'];
    if (mountType === 'filesystem') {
      await fs.mkdir(path.join(root, 'Letters'), { recursive: true });
      await fs.writeFile(path.join(root, 'Letters/disk.md'), closed);
      paths.push('Letters/disk.md');
    }
    /** What each tool says of a path, in the words shown to the model, with the path taken out. */
    const answers = async (at: string) => {
      const said: Record<string, string> = {};
      // Also below the file, and by another spelling of the path.
      for (const typed of [at, `./${at}`, `${at}/x.md`]) {
        const calls: Array<[string, object]> = [
          ...readsOf(typed),
          ...writesOf(typed).filter(([, input]) => !('create' in input) && !('content' in input && !('position' in input || 'heading' in input))
            && !('data_base64' in input) && !('dest_path' in input) && (input as { path: string }).path === typed),
          ['doc_insert_text', { path: typed }],
          // What else is wrong with the call must not come first for one of them only.
          ['doc_move_file', { path: typed, new_path: 'Letters/locked.md' }],
          ['doc_move_file', { path: typed, new_path: 'Letters/open.md' }],
          ['doc_copy_file', { source_mount_point: store, source_path: typed, dest_mount_point: store, dest_path: 'taken.md' }],
          ['doc_copy_file', { source_mount_point: store, source_path: typed, dest_mount_point: other, dest_path: 'source.md' }],
          ['doc_move_folder', { path: typed, new_path: 'zz' }],
          ['doc_move_folder', { path: typed, new_path: 'Letters' }],
          ['doc_move_folder', { path: typed, new_path: 'Letters/open.md' }],
          ['doc_delete_folder', { path: typed }],
          ['doc_list_files', { folder: typed }],
          ['doc_list_blobs', { folder: typed }],
          ['doc_grep', { query: 'lied', path: typed }],
        ];
        for (const [index, [tool, input]] of calls.entries()) {
          const { success, error, formattedText } = await useTool(tool, input);
          said[`${typed.replace(at, '<path>')} ${index} ${tool}`] =
            JSON.stringify([success, error, success ? formattedText : '']).replaceAll(at, '<path>');
        }
      }
      return said;
    };
    const missing = await answers('Letters/nothing.md');
    expect(missing['<path> 0 doc_read_file']).toBe('[false,"File not found: <path>",""]');
    for (const at of paths) expect(await answers(at)).toEqual(missing);
    expect(await bytesAt('Letters/k.md')).toBe(closed);
  });

  it('gets from every tool that makes something the answer of any path characters may not write at', async () => {
    const closed = text('character_read: false');
    await upload('Letters/k.md', closed);
    await upload('Letters/hours.md', text('character_write: false'));
    const paths = ['Letters/k.md', 'Letters/hours.md', 'Disguises/none.md'];
    if (mountType === 'filesystem') {
      await fs.mkdir(path.join(root, 'Letters'), { recursive: true });
      await fs.writeFile(path.join(root, 'Letters/disk.md'), closed);
      paths.push('Letters/disk.md', 'Letters/disk.md/x.md', 'Letters/k.md/x.md', 'Letters/hours.md/x.md');
    }
    await upload('Drafts/page.md', 'A page.');
    const bytes = Buffer.from('Mine.').toString('base64');
    for (const at of paths) {
      const calls: Array<[string, object]> = [
        ['doc_write_file', { path: at, content: 'Mine.' }],
        ['doc_write_blob', { path: at, data_base64: bytes, mime_type: 'text/markdown' }],
        ['doc_open_document', { path: at, create: true }],
        ['doc_create_folder', { path: at }],
        ['doc_move_file', { path: 'Letters/open.md', new_path: at }],
        ['doc_copy_file', { source_mount_point: other, source_path: 'source.md', dest_mount_point: store, dest_path: at }],
        ['doc_move_folder', { path: 'Drafts', new_path: at }],
      ];
      for (const [tool, input] of calls) {
        const { success, error } = await useTool(tool, input);
        expect({ tool, at, success, error }).toEqual({
          tool, at, success: false,
          error: `That path cannot be written: ${at}. Characters may not put anything there; nothing was changed. Choose another path.`,
        });
      }
    }
    expect(await bytesAt('Letters/k.md')).toBe(closed);
    expect(await bytesAt('Letters/open.md')).toBe('# Keeper\n\nThe lantern is lit.');
    expect(await bytesAt('Drafts/page.md')).toBe('A page.');
  });

  it('is not told from a missing one by a call that could make nothing anywhere', async () => {
    await upload('Letters/k.md', text('character_read: false'));
    await fs.mkdir(path.join(root, 'Shelf'), { recursive: true });
    await useTool('doc_create_folder', { path: 'Shelf' }, OPERATOR);
    await upload('Shelf.md/page.md', 'A page.', other);
    await useTool('doc_create_folder', { mount_point: other, path: 'Shelf.md' }, OPERATOR);
    const said = async (at: string) => {
      const answers = [];
      for (const [tool, input] of [
        ['doc_write_file', { path: at, content: { not: 'text' } }],
        ['doc_write_blob', { path: at, data_base64: '', mime_type: 'text/markdown' }],
        ['doc_move_file', { path: 'Shelf', new_path: at }],
        ['doc_move_file', { path: 'nowhere.md', new_path: at }],
        ['doc_copy_file', { source_mount_point: other, source_path: 'Shelf.md', dest_mount_point: store, dest_path: at }],
      ] as Array<[string, object]>) {
        const answer = await useTool(tool, input);
        expect({ tool, ...answer }).toMatchObject({ tool, success: false });
        answers.push(answer.error!.replaceAll(at, '<path>'));
      }
      return answers;
    };
    expect(await said('Letters/k.md')).toEqual(await said('Letters/nothing.md'));
  });

  it('is told by no folder tool from a read-only one in the folder', async () => {
    await upload('Closed/k.md', text('character_read: false'));
    await upload('Fixed/k.md', text('character_write: false'));
    if (mountType === 'database') await upload('Full/k.md', 'An open page.');
    if (mountType === 'filesystem') for (const folder of ['Closed', 'Fixed', 'Full']) {
      await fs.mkdir(path.join(root, folder), { recursive: true });
      await fs.writeFile(path.join(root, folder, 'open.md'), 'An open page.');
    }
    const said = async (tool: string, folder: string, input: object = {}) => {
      const { success, error, formattedText } = await useTool(tool, { path: folder, ...input });
      return JSON.stringify([success, error, formattedText]).replaceAll(folder, '<folder>');
    };
    const moved = await said('doc_move_folder', 'Closed', { new_path: 'Mine' });
    expect(moved).toContain('This folder cannot be moved: <folder>.');
    expect(await said('doc_move_folder', 'Fixed', { new_path: 'Mine' })).toBe(moved);
    // Nor, when it is to be deleted, from any folder that is not empty.
    const full = await said('doc_delete_folder', 'Full');
    expect(full).toContain('Folder is not empty: <folder>.');
    for (const folder of ['Closed', 'Fixed']) expect(await said('doc_delete_folder', folder)).toBe(full);
    expect(await linkAt('Closed/k.md')).not.toBeNull();
  });

  it('is not told from a missing one by a new document asked for at its other name', async () => {
    await upload('Letters/k.md', text('character_read: false'));
    const { docMountFileLinks } = getRepositories();
    const first = (await linkAt('Letters/k.md'))!.id;
    const second = (await docMountFileLinks.addLinkAt(first, { mountPointId: store, relativePath: 'k.bin', fileName: 'k.bin', folderId: null }))!;
    await docMountFileLinks.bindLinkGroup(first, second);
    expect(await flagsAt('k.bin')).toEqual(CLOSED);
    const said = async (at: string) => (await useTool('doc_open_document', { path: at, create: true })).error!.replace(at, '<path>');
    expect(await said('k.bin')).toBe(await said('m.bin'));
  });

  it('is not told of to the chat, whichever tool puts it there', async () => {
    const { chats } = getRepositories();
    const { id: chatId } = await chats.create({ userId: 'user-1', title: 'The harbor', participants: [] } as never);
    const told = async () => (await chats.getMessages(chatId)).length;
    const inChat = { ...OPERATOR, chatId };
    const encoded = (body: string) => Buffer.from(body).toString('base64');
    const closing = text('character_read: false');
    const quiet: Array<[string, object]> = [
      ['doc_write_blob', { path: 'sec.md', data_base64: encoded(closing), mime_type: 'text/markdown', description: 'He lied' }],
      ['doc_delete_blob', { path: 'sec.md' }],
      ['doc_write_blob', { path: 'Disguises/mask.bin', data_base64: encoded('mask'), mime_type: 'application/octet-stream' }],
      ['doc_delete_blob', { path: 'Disguises/mask.bin' }],
      ['doc_move_file', { path: 'n.txt', new_path: 'n2.md' }],
      ['doc_copy_file', { source_mount_point: other, source_path: 'n.txt', dest_mount_point: store, dest_path: 'n3.md' }],
    ];
    if (mountType === 'filesystem') await fs.writeFile(path.join(root, 'n.txt'), closing);
    else await upload('n.txt', closing);
    await upload('n.txt', closing, other);
    for (const [tool, input] of quiet) {
      expect({ tool, ...(await useTool(tool, input, inChat)) }).toMatchObject({ tool, success: true });
      expect({ tool, input, told: await told() }).toEqual({ tool, input, told: 0 });
    }
    // An open file is told of.
    await useTool('doc_write_blob', { path: 'open.bin', data_base64: encoded('open'), mime_type: 'application/octet-stream' }, inChat);
    expect(await told()).toBe(1);
  });

  it('is all there for the operator', async () => {
    await upload('Letters/keeper.md', text('character_read: false'));
    for (const [tool, input] of readsOf('Letters/keeper.md').filter(([name]) => name !== 'doc_open_document')) {
      expect({ tool, ...(await useTool(tool, input, OPERATOR)) }).toMatchObject({ tool, success: true });
    }
    expect((await useTool('doc_list_blobs', {}, OPERATOR)).result!.blobs!.map((b) => b.relative_path)).toContain('Letters/keeper.md');
  });

  it('is read and changed by no doc tool where its frontmatter makes it read-only', async () => {
    const at = 'Letters/hours.md';
    const hours = text('character_write: false');
    await upload(at, hours);
    expect(await flagsAt(at)).toEqual(READ_ONLY);
    for (const [tool, input] of readsOf(at).filter(([name]) => name !== 'doc_open_document')) {
      expect({ tool, ...(await useTool(tool, input)) }).toMatchObject({ tool, success: true });
    }
    for (const [tool, input] of writesOf(at)) {
      expect({ tool, ...(await useTool(tool, input)) }).toMatchObject({
        tool, success: false, error: expect.stringMatching(refusalAt(input, at, /read-only to characters/)),
      });
    }
    expect(await bytesAt(at)).toBe(hours);
  });

  it('is closed by frontmatter saved on Windows', async () => {
    await upload('Letters/crlf.md', `\uFEFF${text('character_read: false').replace(/\n/g, '\r\n')}`);
    expect(await flagsAt('Letters/crlf.md')).toEqual(CLOSED);
  });

  it('takes the flags of the bytes that replace it', async () => {
    const at = 'Letters/keeper.md';
    await upload(at, text('mood: calm'));
    expect(await flagsAt(at)).toEqual(OPEN);
    const replace = async (bytes: string) => links().linkBlobContent({
      mountPointId: store, relativePath: at, fileName: 'keeper.md', folderId: null,
      originalFileName: 'keeper.md', originalMimeType: 'text/markdown', storedMimeType: 'text/markdown',
      sha256: sha256OfString(bytes), data: Buffer.from(bytes),
    });
    await replace(text('character_read: "no"'));
    expect(await flagsAt(at)).toEqual(CLOSED);
    await replace(text('embed: false'));
    expect(await flagsAt(at)).toEqual({ read: true, write: true, embed: false });
  });

  it('takes the flags of its text when it moves out of Disguises/, or to a Markdown name', async () => {
    await upload('Disguises/keeper.md', text('character_write: false'));
    await upload('keeper.txt', text('character_read: false'));
    expect(await flagsAt('Disguises/keeper.md')).toEqual(CLOSED);
    expect(await flagsAt('keeper.txt')).toEqual(OPEN);
    const move = async (from: string, to: string) => links().moveLink((await linkAt(from))!.id, {
      mountPointId: store, relativePath: to, fileName: path.posix.basename(to), folderId: null,
    });
    await move('Disguises/keeper.md', 'hours.md');
    expect(await flagsAt('hours.md')).toEqual(READ_ONLY);
    await move('keeper.txt', 'keeper.md');
    expect(await flagsAt('keeper.md')).toEqual(CLOSED);
    await links().addLinkAt((await linkAt('hours.md'))!.id, {
      mountPointId: store, relativePath: 'copy.md', fileName: 'copy.md', folderId: null,
    });
    expect(await flagsAt('copy.md')).toEqual(READ_ONLY);
  });

  it('stays closed when it is indexed again by a derived text without the frontmatter', async () => {
    const at = 'Letters/keeper.md';
    await upload(at, text('character_read: false'));
    const link = (await linkAt(at))!;
    const { docMountBlobs } = getRepositories();
    const blob = (await docMountBlobs.findByMountPointAndPath(store, at))!;
    await docMountBlobs.updateExtractedText(blob.id, {
      extractedText: 'The lantern keeper lied.', extractedTextSha256: null, extractionStatus: 'converted',
    } as never, link.id);
    await reindexSingleFile(store, at, mountType === 'database' ? '' : path.join(root, at));
    expect(await flagsAt(at)).toEqual(CLOSED);
  });

  it('is closed once where a row from an earlier version left it open', async () => {
    await upload('Letters/keeper.md', text('character_read: false'));
    await upload('Letters/hours.md', text('character_write: false'));
    const db = getRawMountIndexDatabase()!;
    db.prepare(`UPDATE doc_mount_file_links SET allowEmbed = 1, allowCharacterRead = 1, allowCharacterWrite = 1, updatedAt = '2026-01-01'
      WHERE mountPointId = ?`).run(store);
    // One the text does not close stays closed.
    db.prepare('UPDATE doc_mount_file_links SET allowCharacterWrite = 0 WHERE id = ?').run((await linkAt('Letters/open.md'))!.id);
    expect(hasOpenHeldMarkdown(db)).toBe(true);

    const progress: number[] = [];
    expect(closeHeldMarkdownByFrontmatter(db, { stampUpdatedAt: false, onProgress: (done) => progress.push(done) }))
      .toMatchObject({ closed: 2, skipped: 0 });
    expect(progress.length).toBeGreaterThanOrEqual(3);
    expect(await flagsAt('Letters/keeper.md')).toEqual(CLOSED);
    expect(await flagsAt('Letters/hours.md')).toEqual(READ_ONLY);
    expect(await flagsAt('Letters/open.md')).toEqual(READ_ONLY);
    expect(db.prepare('SELECT updatedAt FROM doc_mount_file_links WHERE id = ?').get((await linkAt('Letters/keeper.md'))!.id))
      .toEqual({ updatedAt: '2026-01-01' });
    expect(closeHeldMarkdownByFrontmatter(db, { stampUpdatedAt: true })).toMatchObject({ closed: 0 });

    // The migration does the same over a connection of its own.
    db.prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 1 WHERE id = ?').run((await linkAt('Letters/keeper.md'))!.id);
    expect(await closeHeldMarkdownByFrontmatterMigration.shouldRun()).toBe(true);
    expect(await closeHeldMarkdownByFrontmatterMigration.run()).toMatchObject({ success: true, itemsAffected: 1 });
    expect(await flagsAt('Letters/keeper.md')).toEqual(CLOSED);
  });
});

describe.each(['database', 'filesystem'] as const)('a hard link of an upload in a %s store', (mountType) => {
  const closing = text('character_read: false');
  const addLink = async (from: string, to: string) => {
    const first = (await linkAt(from))!.id;
    const second = (await links().addLinkAt(first, {
      mountPointId: store, relativePath: to, fileName: path.posix.basename(to), folderId: null,
    }))!;
    await links().bindLinkGroup(first, second);
  };
  const reopen = (...paths: string[]) => {
    for (const at of paths) {
      getRawMountIndexDatabase()!.prepare(`UPDATE doc_mount_file_links SET allowEmbed = 1, allowCharacterRead = 1, allowCharacterWrite = 1
        WHERE mountPointId = ? AND relativePath = ?`).run(store, at);
    }
  };
  const openTo = async (at: string) => (await useTool('doc_read_file', { path: at })).success;

  it('is closed with its Markdown name where an earlier version left both open', async () => {
    ({ id: store, root } = await openStore(mountType));
    await upload('m.md', closing);
    await addLink('m.md', 'm.txt');
    await upload('calm.txt', closing);
    const db = getRawMountIndexDatabase()!;
    // Both open; and only the other name open, its Markdown name being closed already.
    for (const open of [['m.md', 'm.txt'], ['m.txt']]) {
      reopen(...open);
      expect(await openTo('m.txt')).toBe(true);
      expect(hasOpenHeldMarkdown(db)).toBe(true);
      expect(closeHeldMarkdownByFrontmatter(db, { stampUpdatedAt: false })).toMatchObject({ closed: open.length, skipped: 0 });
      expect([await flagsAt('m.md'), await flagsAt('m.txt')]).toEqual([CLOSED, CLOSED]);
      expect(await openTo('m.txt')).toBe(false);
    }
    // A text file with no Markdown name has no frontmatter.
    expect(await flagsAt('calm.txt')).toEqual(OPEN);
  });

  it('is closed as soon as one of its names is Markdown, whichever came first', async () => {
    ({ id: store, root } = await openStore(mountType));
    await upload('n.txt', closing);
    await addLink('n.txt', 'n2.txt');
    expect([await flagsAt('n.txt'), await flagsAt('n2.txt')]).toEqual([OPEN, OPEN]);
    await addLink('n.txt', 'n.md');
    expect(await Promise.all(['n.txt', 'n2.txt', 'n.md'].map((at) => flagsAt(at)))).toEqual([CLOSED, CLOSED, CLOSED]);

    await upload('q.txt', closing);
    await addLink('q.txt', 'q2.txt');
    await links().moveLink((await linkAt('q2.txt'))!.id, { mountPointId: store, relativePath: 'q2.md', fileName: 'q2.md', folderId: null });
    expect([await flagsAt('q.txt'), await flagsAt('q2.md')]).toEqual([CLOSED, CLOSED]);
  });
});

it('a closed Markdown file in a database-backed store is closed though its content row still says it came from disk', async () => {
  ({ id: store, root } = await openStore('database'));
  await upload('Letters/keeper.md', text('character_read: false'));
  const db = getRawMountIndexDatabase()!;
  const link = (await linkAt('Letters/keeper.md'))!;
  db.prepare("UPDATE doc_mount_files SET source = 'filesystem' WHERE id = ?").run(link.fileId);
  db.prepare('UPDATE doc_mount_file_links SET allowEmbed = 1, allowCharacterRead = 1, allowCharacterWrite = 1 WHERE id = ?').run(link.id);
  expect(await useTool('doc_read_file', { path: 'Letters/keeper.md' })).toMatchObject({ success: true });
  expect(hasOpenHeldMarkdown(db)).toBe(true);
  expect(closeHeldMarkdownByFrontmatter(db, { stampUpdatedAt: false })).toMatchObject({ closed: 1, skipped: 0 });
  expect(await flagsAt('Letters/keeper.md')).toEqual(CLOSED);
});

(process.platform === 'win32' ? describe.skip : describe)('a file on disk in a folder-backed store', () => {
  const closing = text('character_read: false');
  const at = (relativePath: string) => path.join(root, relativePath);
  const mount = async () => (await getRepositories().docMountPoints.findById(store))!;
  const scan = async () => scanMountPoint(await mount());
  const flags = async (...paths: string[]) => Promise.all(paths.map((one) => flagsAt(one)));

  beforeEach(async () => {
    ({ id: store, root } = await openStore('filesystem'));
  });

  it('is closed under every name it is hard-linked to, when one is Markdown', async () => {
    await fs.writeFile(at('notes.md'), closing);
    await fs.writeFile(at('plain.txt'), closing);
    await scan();
    const link = (from: string, to: string) => linkFile({
      sourceMountPointId: store, sourcePath: from, destMountPointId: store, destPath: to,
    });
    await link('notes.md', 'notes.txt');
    expect(await flags('notes.md', 'notes.txt', 'plain.txt')).toEqual([CLOSED, CLOSED, OPEN]);
    expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: false, error: 'File not found: notes.txt' });
    // The Markdown name comes last.
    await link('plain.txt', 'plain2.txt');
    expect(await flags('plain2.txt')).toEqual([OPEN]);
    await link('plain.txt', 'plain.md');
    expect(await flags('plain.txt', 'plain2.txt', 'plain.md')).toEqual([CLOSED, CLOSED, CLOSED]);
    // An entry an earlier version left open is closed by the next scan, though
    // the Markdown name was since saved as a file of its own.
    await fs.rm(at('notes.md'));
    await fs.writeFile(at('notes.md'), closing);
    await links().updatePolicyFlags((await linkAt('notes.txt'))!.id, { allowEmbed: true, allowCharacterRead: true, allowCharacterWrite: true });
    await scan();
    expect(await flags('notes.txt')).toEqual([CLOSED]);
    await fs.rm(at('notes.txt'));
    await fs.link(at('notes.md'), at('notes.txt'));
    // Opened again by its own text, under every name.
    await fs.writeFile(at('notes.md'), text('mood: calm'));
    await scan();
    expect(await flags('notes.md', 'notes.txt')).toEqual([OPEN, OPEN]);
  });

  it.each([['notes.md', 'notes.txt'], ['notes.txt', 'notes.md']])(
    'is closed under a hard link made outside Quilltap, %s being indexed first', async (first, second) => {
      await fs.writeFile(at('notes.md'), closing);
      await fs.link(at('notes.md'), at('notes.txt'));
      await fs.writeFile(at('same.txt'), closing); // the same bytes, and another file
      for (const name of [first, second, 'same.txt']) await processMountFile(await mount(), at(name), name);
      expect(await flags('notes.md', 'notes.txt', 'same.txt')).toEqual([CLOSED, CLOSED, OPEN]);
    });

  it('is closed as soon as it says so, before the next scan', async () => {
    const calm = text('mood: calm');
    for (const name of ['Letters/a.md', 'Letters/hours.md', 'quay.md']) {
      await fs.mkdir(path.dirname(at(name)), { recursive: true });
      await fs.writeFile(at(name), calm);
      await fs.utimes(at(name), new Date('2026-01-01'), new Date('2026-01-01'));
    }
    await scan();
    expect(await useTool('doc_read_file', { path: 'Letters/a.md' })).toMatchObject({ success: true });

    await fs.writeFile(at('Letters/a.md'), closing);
    await fs.writeFile(at('Letters/hours.md'), text('character_write: false'));
    expect(await flags('Letters/a.md', 'Letters/hours.md')).toEqual([OPEN, OPEN]);
    ({ id: other } = await openStore('database'));
    for (const [tool, input] of readsOf('Letters/a.md')) {
      const answer = await useTool(tool, input);
      expect({ tool, ...answer }).toMatchObject({ tool, success: false, error: expect.stringMatching(/not found/i) });
    }
    expect(await useTool('doc_write_file', { path: 'Letters/hours.md', content: 'x' }))
      .toMatchObject({ success: false, error: expect.stringContaining('That path cannot be written') });
    expect((await useTool('doc_list_files', {})).result!.files!.map((f) => f.path).sort()).toEqual(['Letters', 'Letters/hours.md', 'quay.md']);
    expect((await useTool('doc_grep', { query: 'lied' })).result!.matches!.map((m) => m.path).sort()).toEqual(['Letters/hours.md', 'quay.md']);
    const refused = await useTool('doc_move_folder', { path: 'Letters', new_path: 'Mine' });
    expect(refused).toMatchObject({ success: false, error: expect.stringContaining('This folder cannot be moved') });
    expect(refused.error).not.toContain('a.md');
  });

  it.each<[string, (closed: string) => Promise<unknown>]>([
    ['through Quilltap', (closed) => useTool('doc_write_file', { path: 'notes.md', content: closed }, OPERATOR)],
    ['in another program', (closed) => fs.writeFile(at('notes.md'), closed)],
  ])('is closed under a hard link made outside Quilltap by a save %s, both being open', async (_how, save) => {
    await fs.writeFile(at('notes.md'), text('mood: calm'));
    await fs.link(at('notes.md'), at('notes.txt'));
    await scan();
    // Saved twice, so the entry of notes.txt is two texts behind.
    await useTool('doc_write_file', { path: 'notes.md', content: text('mood: merry') }, OPERATOR);
    await processMountFile(await mount(), at('notes.md'), 'notes.md');
    expect(await flags('notes.md', 'notes.txt')).toEqual([OPEN, OPEN]);

    await save(closing);
    ({ id: other } = await openStore('database'));
    for (const name of ['notes.md', 'notes.txt']) {
      expect(await useTool('doc_read_file', { path: name })).toMatchObject({ success: false, error: `File not found: ${name}` });
    }
    expect((await useTool('doc_list_files', {})).result!.files).toEqual([]);
    expect((await useTool('doc_grep', { query: 'lied' })).result!.matches).toEqual([]);

    await processMountFile(await mount(), at('notes.md'), 'notes.md');
    expect(await flags('notes.md', 'notes.txt')).toEqual([CLOSED, CLOSED]);
  });

  it('is closed under a hard link the index has not met yet, and the same text in a file of its own is not', async () => {
    await fs.writeFile(at('notes.md'), closing);
    await scan();
    await fs.link(at('notes.md'), at('late.txt'));
    await fs.writeFile(at('same.txt'), closing);
    await fs.link(at('same.txt'), at('same2.txt'));
    expect(await useTool('doc_read_file', { path: 'late.txt' })).toMatchObject({ success: false, error: 'File not found: late.txt' });
    expect((await useTool('doc_list_files', {})).result!.files!.map((f) => f.path).sort()).toEqual(['same.txt', 'same2.txt']);
  });

  it('is not closed by a former hard link once it is a file of its own', async () => {
    await fs.writeFile(at('tide.md'), text('mood: calm'));
    await scan();
    await linkFile({ sourceMountPointId: store, sourcePath: 'tide.md', destMountPointId: store, destPath: 'tide.txt' });
    // An editor that saves by replacing the file.
    await fs.writeFile(at('tide.tmp'), 'The ebb is at nine.');
    await fs.rename(at('tide.tmp'), at('tide.txt'));
    await scan();
    expect((await linkAt('tide.txt'))!.linkGroupId).toBe((await linkAt('tide.md'))!.linkGroupId);
    await fs.writeFile(at('tide.md'), closing);
    expect(await useTool('doc_read_file', { path: 'tide.txt' })).toMatchObject({ success: true });
    await scan();
    expect(await flags('tide.md', 'tide.txt')).toEqual([CLOSED, OPEN]);
  });

  it('is closed at the path of an open upload', async () => {
    await upload('x.md', text('mood: calm'));
    expect(await useTool('doc_read_file', { path: 'x.md' })).toMatchObject({ success: true });
    await fs.writeFile(at('x.md'), closing);
    expect(await flags('x.md')).toEqual([OPEN]);
    expect(await useTool('doc_read_file', { path: 'x.md' })).toMatchObject({ success: false, error: 'File not found: x.md' });
    expect((await useTool('doc_list_files', {})).result!.files).toEqual([]);
    expect((await useTool('doc_grep', { query: 'lied' })).result!.matches).toEqual([]);
    expect(await useTool('doc_read_blob', { path: 'x.md' })).toMatchObject({ success: false, error: 'Blob not found: x.md' });
    expect((await useTool('doc_list_blobs', {})).result!.blobs).toEqual([]);
    expect((await useTool('doc_list_blobs', {}, OPERATOR)).result!.blobs).toHaveLength(1);
  });

  it('is not found, quoted or named by the research tools once it is closed, before the next scan', async () => {
    for (const name of ['keeper.md', 'quay.md']) await fs.writeFile(at(name), text('mood: calm'));
    await fs.link(at('keeper.md'), at('keeper.txt'));
    await fs.utimes(at('keeper.md'), new Date('2026-05-05T12:00:00Z'), new Date('2026-05-05T12:00:00Z'));
    await fs.utimes(at('quay.md'), new Date('2026-03-03T12:00:00Z'), new Date('2026-03-03T12:00:00Z'));
    await scan();
    const scope = { kind: 'pool', pool: character().mountPool } as never;
    const ctx = { userId: 'user-1' };
    const found = async (query: object, inScope = scope) => {
      const answer = await findDocuments(inScope, query, ctx);
      if (!answer.ok) throw new Error(answer.error);
      return { paths: answer.data.hits.map((hit) => hit.path).sort(), said: answer.text };
    };
    const listed = async () => {
      const answer = await listDocuments(scope, { store }, ctx);
      return answer.ok ? answer.text : answer.error;
    };
    /** The line of a listing of every store in reach. */
    const storeLine = async (inScope = scope) => {
      const answer = await listDocuments(inScope, {}, ctx);
      const { name } = (await getRepositories().docMountPoints.findById(store))!;
      return answer.ok ? answer.text.split('\n').find((line) => line.startsWith(`- ${name} `)) : answer.error;
    };
    expect((await found({ name: 'keeper' })).paths).toEqual(['keeper.md']);
    expect(await listed()).toContain('keeper.md');
    expect(await storeLine()).toMatch(/3 files, last modified 2026-05-05/);

    await fs.writeFile(at('keeper.md'), closing.replace('lied', 'robbed him'));
    expect((await found({ text: 'robbed' })).said).not.toContain('keeper.');
    expect((await found({ name: 'keeper' })).said).not.toContain('keeper.');
    expect((await found({ text: 'lied' })).paths).toEqual(['quay.md']);
    expect(await listed()).not.toContain('keeper.');
    // Neither counted nor dated in the list of stores, before the scan and after it.
    createCache('doc-edit.counted-on-disk').clear(); // the disk is asked once a minute for this
    expect(await storeLine()).toMatch(/1 file, last modified 2026-03-03/);
    expect(await storeLine({ kind: 'everything' } as never)).toMatch(/3 files/);
    await scan();
    expect(await storeLine()).toMatch(/1 file, last modified 2026-03-03/);
    expect((await found({ text: 'robbed' }, { kind: 'everything' } as never)).paths).toHaveLength(1);
  });

  it('is not told of to the chat once it is closed, before the next scan', async () => {
    const { chats } = getRepositories();
    const { id: chatId } = await chats.create({ userId: 'user-1', title: 'The harbor', participants: [] } as never);
    const told = async () => (await chats.getMessages(chatId)).length;
    for (const name of ['a.md', 'c.md', 'calm.md']) await fs.writeFile(at(name), text('mood: calm'));
    await scan();
    for (const name of ['a.md', 'c.md']) await fs.writeFile(at(name), closing);
    expect(await useTool('doc_open_document', { path: 'a.md' }, { ...OPERATOR, chatId })).toMatchObject({ success: true });
    expect(await useTool('doc_delete_file', { path: 'c.md' }, { ...OPERATOR, chatId })).toMatchObject({ success: true });
    expect(await told()).toBe(0);
    await useTool('doc_delete_file', { path: 'calm.md' }, { ...OPERATOR, chatId });
    expect(await told()).toBe(1);
  });

  it('is not handed to a character the operator points at it once it is closed, before the next scan', async () => {
    for (const name of ['keeper.md', 'quay.md']) await fs.writeFile(at(name), text('mood: calm'));
    await scan();
    const reference = (name: string) => ({ uri: `qtap://${store}/${name}`, displayName: name });
    const handedOver = async () => (await buildTurnDocReferences({
      sources: [{ messageId: null, references: [reference('keeper.md'), reference('quay.md')] }],
      docReadOffered: false, operatorName: 'Odile', repos: getRepositories(), chatId: 'chat-1',
    })).toAttach.map((entry) => entry.reference.relativePath);
    expect(await handedOver()).toEqual(['keeper.md', 'quay.md']);

    await fs.writeFile(at('keeper.md'), closing);
    expect(await flags('keeper.md')).toEqual([OPEN]); // its entry is not told yet
    expect(await handedOver()).toEqual(['quay.md']);
  });

  describe('taken into the database', () => {
    const bodyAt = async (relativePath: string) =>
      (await useTool('doc_read_file', { path: relativePath }, OPERATOR) as unknown as { result: { content: string } }).result.content;

    it('keeps a hard link made outside Quilltap closed, and one file, when its store is converted', async () => {
      await fs.writeFile(at('notes.md'), closing);
      await fs.link(at('notes.md'), at('notes.txt'));
      await fs.writeFile(at('same.txt'), closing);
      await scan();
      await convertStoreToDatabase(store);
      expect(await flags('notes.md', 'notes.txt', 'same.txt')).toEqual([CLOSED, CLOSED, OPEN]);
      expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: false, error: 'File not found: notes.txt' });
      // A later save under the name without frontmatter does not open it.
      await useTool('doc_write_file', { path: 'notes.txt', content: `${closing} Again.` }, OPERATOR);
      expect(await flags('notes.md', 'notes.txt')).toEqual([CLOSED, CLOSED]);
      expect(await bodyAt('notes.md')).toContain('Again.');
    });

    it('keeps it closed when its Markdown name is in another store', async () => {
      const { id: elsewhere, root: folder } = await openStore('filesystem');
      await fs.writeFile(path.join(folder, 'notes.md'), closing);
      await fs.link(path.join(folder, 'notes.md'), at('notes.txt'));
      await scanMountPoint((await getRepositories().docMountPoints.findById(elsewhere))!);
      await scan();
      expect(await flags('notes.txt')).toEqual([CLOSED]);
      await convertStoreToDatabase(store);
      expect(await flags('notes.txt')).toEqual([CLOSED]);
      expect(await flagsAt('notes.md', elsewhere)).toEqual(CLOSED);
    });

    it('keeps the text of a former hard link that is a file of its own', async () => {
      await fs.writeFile(at('tide.md'), 'The tide is out.');
      await scan();
      await linkFile({ sourceMountPointId: store, sourcePath: 'tide.md', destMountPointId: store, destPath: 'tide.txt' });
      await fs.writeFile(at('tide.tmp'), 'The ebb is at nine.');
      await fs.rename(at('tide.tmp'), at('tide.txt'));
      await scan();
      await convertStoreToDatabase(store);
      expect([await bodyAt('tide.md'), await bodyAt('tide.txt')]).toEqual(['The tide is out.', 'The ebb is at nine.']);
    });

    it('keeps it closed when it is moved to a database-backed store', async () => {
      ({ id: other } = await openStore('database'));
      await fs.writeFile(at('notes.md'), closing);
      await fs.link(at('notes.md'), at('notes.txt'));
      await scan();
      await moveFile({ sourceMountPointId: store, sourcePath: 'notes.txt', destMountPointId: other, destPath: 'notes.txt' });
      expect(await flagsAt('notes.txt', other)).toEqual(CLOSED);
    });

    it.each([['indexed', []], ['left out of the index', ['*.txt']]])(
      'keeps it closed when it is moved, %s, after its Markdown name was closed and before the next scan', async (_what, excludePatterns) => {
        ({ id: other } = await openStore('database'));
        await getRepositories().docMountPoints.update(store, { excludePatterns });
        await fs.writeFile(at('notes.md'), text('mood: calm'));
        await fs.link(at('notes.md'), at('notes.txt'));
        await fs.writeFile(at('plain.txt'), closing); // no Markdown name
        await scan();
        await fs.writeFile(at('notes.md'), closing);
        for (const name of ['notes.txt', 'plain.txt']) {
          await moveFile({ sourceMountPointId: store, sourcePath: name, destMountPointId: other, destPath: name });
        }
        expect(await flagsAt('notes.txt', other)).toEqual(CLOSED);
        expect(await flagsAt('plain.txt', other)).toEqual(OPEN);
        expect(await useTool('doc_read_file', { mount_point: other, path: 'notes.txt' }))
          .toMatchObject({ success: false, error: 'File not found: notes.txt' });
      });

    it.each([['to a free path', false], ['over a file', true]])('keeps a hard link closed when it is copied to a database-backed store, %s', async (_how, force) => {
      ({ id: other } = await openStore('database'));
      await fs.writeFile(at('notes.md'), closing);
      await fs.link(at('notes.md'), at('notes.txt'));
      await fs.writeFile(at('plain.txt'), closing); // no Markdown name
      await scan();
      for (const name of ['notes.txt', 'plain.txt']) {
        if (force) await upload(name, 'An older text.', other);
        await copyFile({ sourceMountPointId: store, sourcePath: name, destMountPointId: other, destPath: name, force });
      }
      expect(await flagsAt('notes.txt', other)).toEqual(CLOSED);
      expect(await flagsAt('plain.txt', other)).toEqual(OPEN);
      expect(await useTool('doc_read_file', { mount_point: other, path: 'notes.txt' }))
        .toMatchObject({ success: false, error: 'File not found: notes.txt' });
    });

    it.each([['before', true], ['after', false]])(
      'keeps a Markdown file closed %s the last scan closed under a name that is not Markdown', async (_when, closedAtScan) => {
        ({ id: other } = await openStore('database'));
        for (const name of ['two.md', 'three.md', 'open.md']) await fs.writeFile(at(name), closedAtScan ? closing : text('mood: calm'));
        await fs.writeFile(at('open.md'), text('mood: calm'));
        await scan();
        for (const name of ['two.md', 'three.md']) await fs.writeFile(at(name), closing);
        await moveFile({ sourceMountPointId: store, sourcePath: 'two.md', destMountPointId: other, destPath: 'two.txt' });
        await copyFile({ sourceMountPointId: store, sourcePath: 'three.md', destMountPointId: other, destPath: 'three.txt' });
        await moveFile({ sourceMountPointId: store, sourcePath: 'open.md', destMountPointId: other, destPath: 'open.txt' });
        expect([await flagsAt('two.txt', other), await flagsAt('three.txt', other), await flagsAt('open.txt', other)])
          .toEqual([CLOSED, CLOSED, OPEN]);
      });

    /** Save a file as an editor does that writes a new one in its place. */
    const replace = async (file: string, content: string) => {
      await fs.writeFile(`${file}.tmp`, content);
      await fs.rename(`${file}.tmp`, file);
    };
    const hardLink = (from: string, to: string, destMountPointId = store) =>
      linkFile({ sourceMountPointId: store, sourcePath: from, destMountPointId, destPath: to });
    const save = (relativePath: string, content: string) => useTool('doc_write_file', { path: relativePath, content }, OPERATOR);

    it.each(['a.md', 'b.md', 'c.md'])('keeps two names one file when the third, %s, became a file of its own', async (own) => {
      await fs.writeFile(at('a.md'), 'The tide is out.');
      await scan();
      await hardLink('a.md', 'b.md');
      await hardLink('a.md', 'c.md');
      await replace(at(own), 'The ebb is at nine.');
      await scan();
      await convertStoreToDatabase(store);
      const [first, second] = ['a.md', 'b.md', 'c.md'].filter((name) => name !== own);
      expect([await bodyAt(first), await bodyAt(second), await bodyAt(own)])
        .toEqual(['The tide is out.', 'The tide is out.', 'The ebb is at nine.']);
      expect(await save(first, 'The tide is in.')).toMatchObject({ success: true });
      expect([await bodyAt(second), await bodyAt(own)]).toEqual(['The tide is in.', 'The ebb is at nine.']);
    });

    describe('with a hard link in another store', () => {
      let elsewhere: { id: string; root: string };
      const bodyElsewhere = async (relativePath: string) => (await useTool(
        'doc_read_file', { mount_point: elsewhere.id, path: relativePath }, OPERATOR) as unknown as { result: { content: string } }).result.content;
      const scanBoth = async () => {
        await scan();
        await scanMountPoint((await getRepositories().docMountPoints.findById(elsewhere.id))!);
      };

      beforeEach(async () => {
        elsewhere = await openStore('filesystem');
        await fs.writeFile(at('a.md'), 'Text of a.');
        await scan();
        await hardLink('a.md', 'b.md', elsewhere.id);
      });

      it.each([['and scanned', true], ['and not scanned yet', false]])('keeps the text of one that became a file of its own %s', async (_what, scanned) => {
        await replace(path.join(elsewhere.root, 'b.md'), 'Own text of b.');
        if (scanned) await scanBoth();
        await convertStoreToDatabase(store);
        await convertStoreToDatabase(elsewhere.id);
        expect([await bodyAt('a.md'), await bodyElsewhere('b.md')]).toEqual(['Text of a.', 'Own text of b.']);
      });

      it('keeps the text of one saved between the two conversions', async () => {
        await convertStoreToDatabase(store);
        await fs.writeFile(path.join(elsewhere.root, 'b.md'), 'A later text of b.');
        await convertStoreToDatabase(elsewhere.id);
        expect([await bodyAt('a.md'), await bodyElsewhere('b.md')]).toEqual(['Text of a.', 'A later text of b.']);
      });

      it('indexes the file on disk of one saved since, when the operator reindexes its store', async () => {
        await convertStoreToDatabase(store);
        expect(await linkAt('b.md', elsewhere.id)).toMatchObject({ source: 'database' });
        await fs.writeFile(path.join(elsewhere.root, 'b.md'), 'A later text of b.');
        expect(await reindexLinks((await getRepositories().docMountPoints.findById(elsewhere.id))!, { force: true }))
          .toMatchObject({ succeeded: 1, failed: 0 });
        const link = (await linkAt('b.md', elsewhere.id))!;
        expect(link.source).toBe('filesystem');
        expect((await getRepositories().docMountChunks.findByLinkId(link.id)).map((chunk) => chunk.content)).toEqual(['A later text of b.']);
      });

      it('leaves one that is still the same file a hard link', async () => {
        await convertStoreToDatabase(store);
        await convertStoreToDatabase(elsewhere.id);
        await save('a.md', 'The new text.');
        expect(await bodyElsewhere('b.md')).toBe('The new text.');
      });
    });
  });

  it('is closed by the move that gives it a Markdown name', async () => {
    await fs.writeFile(at('notes.txt'), closing);
    await scan();
    expect(await flags('notes.txt')).toEqual([OPEN]);
    expect(await useTool('doc_move_file', { path: 'notes.txt', new_path: 'notes.md' }, OPERATOR)).toMatchObject({ success: true });
    expect(await flags('notes.md')).toEqual([CLOSED]);
    expect((await useTool('doc_grep', { query: 'lied' })).result!.matches).toEqual([]);
  });
});

describe('a hard link', () => {
  const closing = text('character_read: false');
  const addLink = async (from: string, to: string) => {
    const { docMountFileLinks } = getRepositories();
    const first = (await linkAt(from))!.id;
    const second = (await docMountFileLinks.addLinkAt(first, {
      mountPointId: store, relativePath: to, fileName: path.posix.basename(to), folderId: null,
    }))!;
    await docMountFileLinks.bindLinkGroup(first, second);
  };

  it('of an upload gets the policy of its own path from the bytes that replace the upload', async () => {
    ({ id: store, root } = await openStore('database'));
    await upload('a.md', text('mood: calm'));
    for (const to of ['b.md', 'Disguises/c.md', 'd.txt']) await addLink('a.md', to);
    const all = async () => Promise.all(['a.md', 'b.md', 'Disguises/c.md', 'd.txt'].map((at) => flagsAt(at)));
    expect(await all()).toEqual([OPEN, OPEN, CLOSED, OPEN]);

    await upload('a.md', closing);
    expect(await all()).toEqual([CLOSED, CLOSED, CLOSED, CLOSED]);
    await upload('a.md', text('mood: merry'));
    expect(await all()).toEqual([OPEN, OPEN, CLOSED, OPEN]);
    await upload('d.txt', text('character_write: false'));
    expect(await all()).toEqual([READ_ONLY, READ_ONLY, CLOSED, READ_ONLY]);
  });

  it('with a name that is not Markdown is no way round what its Markdown name closes', async () => {
    ({ id: store, root } = await openStore('database'));
    const write = (relativePath: string, content: string) => getRepositories().docMountFileLinks.linkDocumentContent({
      mountPointId: store, relativePath, fileName: relativePath, folderId: null,
      fileType: relativePath.endsWith('.md') ? 'markdown' : 'txt',
      content, contentSha256: sha256OfString(content), plainTextLength: content.length, fileSizeBytes: Buffer.byteLength(content),
    });
    await write('notes.md', closing);
    await addLink('notes.md', 'notes.txt');
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);

    for (const [through, body] of [['notes.md', 'More.'], ['notes.txt', 'Yet more.']]) {
      await write(through, `${closing}\n${body}`);
      expect([through, await flagsAt('notes.md'), await flagsAt('notes.txt')]).toEqual([through, CLOSED, CLOSED]);
      expect(await useTool('doc_read_file', { path: 'notes.txt' })).toMatchObject({ success: false, error: 'File not found: notes.txt' });
    }
    await write('notes.md', text('mood: calm'));
    expect(await flagsAt('notes.txt')).toEqual(OPEN);
    // One that was open when its Markdown name was closed.
    await write('notes.md', closing);
    expect(await flagsAt('notes.txt')).toEqual(CLOSED);
  });

  it('keeps the policy of its own path when the file is written through another', async () => {
    ({ id: store, root } = await openStore('database'));
    const { docMountFileLinks } = getRepositories();
    const write = (relativePath: string, content: string) => docMountFileLinks.linkDocumentContent({
      mountPointId: store, relativePath, fileName: path.posix.basename(relativePath), folderId: null, fileType: 'markdown',
      content, contentSha256: sha256OfString(content), plainTextLength: content.length, fileSizeBytes: Buffer.byteLength(content),
    });
    await write('notes.md', 'The first text.');
    const first = (await linkAt('notes.md'))!.id;
    const masked = (await docMountFileLinks.addLinkAt(first, {
      mountPointId: store, relativePath: 'Disguises/notes.md', fileName: 'notes.md', folderId: null,
    }))!;
    await docMountFileLinks.bindLinkGroup(first, masked);

    await write('notes.md', 'The second text.');
    expect(await flagsAt('Disguises/notes.md')).toEqual(CLOSED);
    await write('Disguises/notes.md', 'The third text.');
    expect(await flagsAt('notes.md')).toEqual(OPEN);
    await write('Disguises/notes.md', text('character_write: false'));
    expect(await flagsAt('notes.md')).toEqual(READ_ONLY);
  });
});

describe('a folder-backed store with linked folders', () => {
  beforeEach(async () => {
    ({ id: store, root } = await openStore('filesystem'));
    ({ id: other } = await openStore('database'));
    await upload('Letters/open.md', '# Keeper\n\nThe lantern is lit.');
    await upload('source.md', '# Keeper\n\nAnother lantern.', other);
    await fs.mkdir(path.join(root, 'Real'));
    await fs.symlink(path.join(root, 'Real'), path.join(root, 'Linked'));
  });

  /** An open entry under the path typed, as versions before 5.0.3 made (#1135). */
  const leaveStaleEntry = (relativePath: string, content: string) => links().linkFilesystemFile({
    mountPointId: store, relativePath, fileName: path.posix.basename(relativePath), fileType: 'markdown',
    sha256: sha256OfString(content), fileSizeBytes: content.length, lastModified: new Date().toISOString(),
  });

  it.each([
    ['closed', 'character_read: false', /not found/i],
    ['read-only', 'character_write: false', /read-only to characters/],
  ])('keeps a %s file on disk so, though an old open entry has the path typed', async (_what, flags, refusal) => {
    const content = text(flags);
    await fs.writeFile(path.join(root, 'Real/keeper.md'), content);
    await leaveStaleEntry('Real/keeper.md', content);
    const characterRead = !flags.startsWith('character_read');
    await links().updatePolicyFlags((await linkAt('Real/keeper.md'))!.id, {
      allowEmbed: characterRead, allowCharacterRead: characterRead, allowCharacterWrite: false,
    });
    await leaveStaleEntry('Linked/keeper.md', content);
    expect(await flagsAt('Linked/keeper.md')).toEqual(OPEN);

    const at = 'Linked/keeper.md';
    for (const [tool, input] of characterRead ? writesOf(at) : [...readsOf(at), ...writesOf(at)]) {
      expect({ tool, ...(await useTool(tool, input)) }).toMatchObject({ tool, success: false, error: expect.stringMatching(refusalAt(input, at, refusal)) });
    }
    expect(await fs.readFile(path.join(root, 'Real/keeper.md'), 'utf-8')).toBe(content);
  });

  it('closes Disguises/ to every doc tool of a character through a link to it', async () => {
    await upload('Disguises/mask.md', '# Keeper\n\nThe mask lied.');
    await upload('Disguises/portrait.webp', 'picture');
    await fs.mkdir(path.join(root, 'Disguises'), { recursive: true });
    await fs.symlink(path.join(root, 'Disguises'), path.join(root, 'pub'));
    const before = (await links().findByMountPointId(store)).map((l) => l.relativePath).sort();

    for (const at of ['pub/mask.md', 'pub/new.md']) {
      for (const [tool, input] of [...readsOf(at), ...writesOf(at)]) {
        const answer = await useTool(tool, input);
        expect({ tool, input, ...answer }).toMatchObject({ success: false, error: expect.stringMatching(refusalAt(input, at)) });
      }
    }
    const picture = { data_base64: Buffer.from('new').toString('base64'), mime_type: 'application/octet-stream' };
    for (const [tool, input, refusal] of [
      ['doc_read_blob', { path: 'pub/portrait.webp' }, 'not found'],
      ['doc_write_blob', { path: 'pub/portrait.webp', ...picture }, 'cannot be written'],
      ['doc_write_blob', { path: 'pub/another.bin', ...picture }, 'cannot be written'],
      ['doc_delete_blob', { path: 'pub/portrait.webp' }, 'not found'],
      ['doc_create_folder', { path: 'pub/Inner' }, 'cannot be written'],
      ['doc_delete_folder', { path: 'pub' }, 'not found'],
      ['doc_move_folder', { path: 'pub', new_path: 'mine' }, 'not found'],
      ['doc_move_folder', { path: 'Letters', new_path: 'pub/Letters' }, 'cannot be written'],
    ] as const) {
      expect({ tool, ...(await useTool(tool, input)) }).toMatchObject({ tool, success: false, error: expect.stringContaining(refusal) });
    }
    expect((await useTool('doc_list_blobs', { folder: 'pub' })).result!.blobs).toEqual([]);
    expect((await useTool('doc_list_files', { folder: 'pub' })).result!.files).toEqual([]);
    expect((await useTool('doc_grep', { query: 'mask', path: 'pub' })).result!.matches).toEqual([]);
    expect((await links().findByMountPointId(store)).map((l) => l.relativePath).sort()).toEqual(before);
    expect(await bytesAt('Disguises/portrait.webp')).toBe('picture');
  });

  it('leaves out of a blob listing one an earlier version filed under a link to Disguises/', async () => {
    await upload('pub/portrait.bin', 'picture');
    await fs.mkdir(path.join(root, 'Disguises'));
    await fs.symlink(path.join(root, 'Disguises'), path.join(root, 'pub'));
    expect((await useTool('doc_list_blobs', {})).result!.blobs!.map((b) => b.relative_path)).toEqual(['Letters/open.md']);
    expect(await useTool('doc_read_blob', { path: 'pub/portrait.bin' })).toMatchObject({ success: false, error: 'Blob not found: pub/portrait.bin' });
    const uuid = (await linkAt('pub/portrait.bin'))!.id;
    await getRepositories().docMountLinkMeta.upsertLinkMeta(uuid, { meta: { category: 'IMAGE', source: 'UPLOADED' } });
    expect(await useTool('describe_image', { uuid })).toMatchObject({ success: false, error: expect.stringContaining('No image found') });
    expect((await useTool('describe_image', { uuid }, OPERATOR)).error).toContain('is not an image');

    // Nor can she keep it: she is told what she would be of a picture that is not there.
    const album = await openStore('database');
    const { characters } = getRepositories();
    const herself = { id: 'char-mirela', name: 'Mirela', characterDocumentMountPointId: album.id };
    jest.spyOn(characters, 'findById').mockResolvedValue(herself as never);
    jest.spyOn(characters, 'findByIdRaw').mockResolvedValue(herself as never);
    expect(await useTool('keep_image', { uuid })).toMatchObject({ success: false, error: `Image not found: ${uuid}` });
    expect(await links().findByMountPointId(album.id)).toEqual([]);
    expect((await useTool('doc_list_blobs', {}, OPERATOR)).result!.blobs).toHaveLength(2);
    expect(await useTool('doc_read_blob', { path: 'pub/portrait.bin' }, OPERATOR)).toMatchObject({ success: true });
  });

  it.each([
    ['leads nowhere', '../gone/x.md'],
    ['leaves the store', path.join(os.tmpdir(), 'somewhere-else', 'x.md')],
  ])('closes an upload by its own path when a link there on disk %s', async (_how, target) => {
    await upload('Disguises/mask.md', '# Keeper\n\nThe mask lied.');
    await upload('Real/k.md', text('character_read: false'));
    await fs.mkdir(path.join(root, 'Disguises'), { recursive: true });
    await fs.symlink(path.join(root, 'Disguises'), path.join(root, 'pub'));
    await fs.symlink(target, path.join(root, 'Disguises/mask.md'));
    await fs.symlink(target, path.join(root, 'Real/k.md'));
    const before = (await links().findByMountPointId(store)).map((l) => l.relativePath).sort();

    for (const at of ['pub/mask.md', 'Linked/k.md']) {
      for (const [tool, input] of [...readsOf(at), ...writesOf(at)]) {
        const answer = await useTool(tool, input);
        expect({ tool, at, ...answer }).toMatchObject({ tool, success: false });
        if (tool.endsWith('_blob') || target.startsWith('..')) expect({ tool, at, error: answer.error }).toMatchObject({ error: expect.stringMatching(refusalAt(input, at)) });
        expect(JSON.stringify(answer)).not.toContain('lied');
      }
    }
    expect((await links().findByMountPointId(store)).map((l) => l.relativePath).sort()).toEqual(before);
    expect(await linkAt('taken.md', other)).toBeNull();
    expect(await bytesAt('Disguises/mask.md')).toContain('lied');
  });

  it('moves and deletes no link that is itself in Disguises/, though it leads to an open file', async () => {
    await fs.mkdir(path.join(root, 'Disguises'));
    await fs.symlink(path.join(root, 'Disguises'), path.join(root, 'pub'));
    await fs.writeFile(path.join(root, 'open.md'), 'An open page.');
    await fs.symlink('../open.md', path.join(root, 'Disguises/alias.md'));
    for (const [tool, input] of [
      ['doc_move_file', { path: 'pub/alias.md', new_path: 'mine.md' }],
      ['doc_delete_file', { path: 'pub/alias.md' }],
      ['doc_read_file', { path: 'pub/alias.md' }],
      ['doc_move_file', { path: 'open.md', new_path: 'pub/alias.md' }],
    ] as const) {
      expect({ tool, ...(await useTool(tool, input)) }).toMatchObject({ tool, success: false, error: expect.stringMatching(refusalAt(input, 'pub/alias.md')) });
    }
    expect(await fs.readdir(path.join(root, 'Disguises'))).toEqual(['alias.md']);
    expect(await useTool('doc_delete_file', { path: 'pub/alias.md' }, OPERATOR)).toMatchObject({ success: true });
    expect(await fs.readFile(path.join(root, 'open.md'), 'utf-8')).toBe('An open page.');
  });

  it.each([
    ['closed', 'character_read: false'],
    ['read-only', 'character_write: false'],
  ])('neither moves nor names a %s upload through a folder link under a linked parent', async (_what, flags) => {
    const sealed = text(flags);
    await upload('Real/sub/k.md', sealed);
    await fs.mkdir(path.join(root, 'Elsewhere'));
    // The upload's own folder has since become a link.
    await fs.rm(path.join(root, 'Real/sub'), { recursive: true, force: true });
    await fs.symlink(path.join(root, 'Elsewhere'), path.join(root, 'Real/sub'));

    for (const folder of ['Real/sub', 'Linked/sub']) {
      for (const [tool, input] of [['doc_delete_folder', { path: folder }], ['doc_move_folder', { path: folder, new_path: 'Mine' }]] as const) {
        const answer = await useTool(tool, input);
        expect({ tool, folder, ...answer }).toMatchObject({ tool, folder, success: false, error: expect.stringMatching(/^(This folder cannot be moved|Folder is not empty): /) });
        // Whichever it is: naming the one and not the other would tell them apart.
        expect(JSON.stringify(answer)).not.toContain('k.md');
      }
    }
    expect(await bytesAt('Real/sub/k.md')).toBe(sealed);
    expect(await linkAt('Mine/k.md')).toBeNull();
  });

  it('moves and deletes a link to a folder that holds a protected file as a link to any folder', async () => {
    for (const [folder, flags] of [['Plain', 'mood: calm'], ['Closed', 'character_read: false'], ['Fixed', 'character_write: false']]) {
      await fs.mkdir(path.join(root, folder));
      await fs.writeFile(path.join(root, folder, 'open.md'), 'An open page.');
      await fs.writeFile(path.join(root, folder, 'k.md'), text(flags));
      await fs.symlink(path.join(root, folder), path.join(root, `To${folder}`));
    }
    await scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
    // Neither one the index does not know yet makes a difference.
    await fs.writeFile(path.join(root, 'Closed/new.md'), text('character_read: false'));
    const said = async (tool: string, folder: string, input: object = {}) => {
      const { success, error, formattedText } = await useTool(tool, input);
      return JSON.stringify([success, error, formattedText]).replaceAll(folder, '<folder>');
    };
    for (const [tool, input] of [
      ['doc_move_folder', (folder: string) => ({ path: `To${folder}`, new_path: `Via${folder}` })],
      ['doc_delete_folder', (folder: string) => ({ path: `Via${folder}` })],
    ] as const) {
      const plain = await said(tool, 'Plain', input('Plain'));
      expect({ tool, plain }).toEqual({ tool, plain: expect.stringContaining('[true') });
      for (const folder of ['Closed', 'Fixed']) expect({ tool, folder, said: await said(tool, folder, input(folder)) }).toEqual({ tool, folder, said: plain });
    }
    // The files stay where they are, and as closed; the folder itself is still kept.
    expect((await fs.readdir(path.join(root, 'Closed'))).sort()).toEqual(['k.md', 'new.md', 'open.md']);
    expect((await linkAt('Closed/k.md'))!.allowCharacterRead).toBe(false);
    expect(await useTool('doc_delete_folder', { path: 'Closed' })).toMatchObject({ success: false, error: expect.stringContaining('Folder is not empty') });
  });

  it('answers for Disguises/, and for what leads there, as for a path where nothing is', async () => {
    await fs.mkdir(path.join(root, 'Disguises/sub'), { recursive: true });
    await fs.symlink(path.join(root, 'Disguises'), path.join(root, 'masks'));
    const answers = async (at: string) => {
      const said = [];
      for (const [tool, input] of [
        ['doc_delete_folder', { path: at }],
        ['doc_move_folder', { path: at, new_path: 'zz' }],
        ['doc_move_folder', { path: at, new_path: 'Disguises/zz' }],
        ['doc_read_file', { path: at }],
        ['doc_move_file', { path: at, new_path: 'zz.md' }],
        ['doc_delete_file', { path: at }],
      ] as Array<[string, object]>) {
        const { success, error } = await useTool(tool, input);
        said.push(JSON.stringify([tool, success, error]).replaceAll(at, '<path>'));
      }
      return said;
    };
    const missing = await answers('nothing');
    expect(missing[0]).toBe('["doc_delete_folder",false,"Folder not found: <path>"]');
    for (const at of ['Disguises', 'Disguises/sub', 'masks', 'masks/sub', 'masks/none']) expect({ at, said: await answers(at) }).toEqual({ at, said: missing });
    expect(await fs.readdir(path.join(root, 'Disguises'))).toEqual(['sub']);
  });

  it('closes a Markdown file the store does not index by its own frontmatter', async () => {
    await getRepositories().docMountPoints.update(store, { excludePatterns: ['Private', 'Private/**'] });
    const sealed = text('character_read: false');
    const readOnly = text('character_write: false');
    await fs.mkdir(path.join(root, 'Private'));
    await fs.writeFile(path.join(root, 'Private/s.md'), sealed);
    await fs.writeFile(path.join(root, 'Private/hours.md'), readOnly);
    await fs.writeFile(path.join(root, 'Private/open.md'), '# Keeper\n\nThe lantern is lit.');
    await scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
    await fs.writeFile(path.join(root, 'Real/new.md'), sealed); // after the scan
    expect(await linkAt('Private/s.md')).toBeNull();

    for (const at of ['Private/s.md', 'Real/new.md', 'Linked/new.md']) {
      for (const [tool, input] of [...readsOf(at), ...writesOf(at)]) {
        const answer = await useTool(tool, input);
        expect({ tool, at, ...answer }).toMatchObject({ tool, success: false, error: expect.stringMatching(refusalAt(input, at)) });
        expect(JSON.stringify(answer)).not.toContain('lied');
      }
    }
    expect(await useTool('doc_write_file', { path: 'Private/hours.md', content: 'x' })).toMatchObject({ success: false, error: expect.stringContaining('That path cannot be written') });
    expect((await useTool('doc_list_files', {})).result!.files!.map((f) => f.path).sort())
      .toEqual(['Letters', 'Letters/open.md', 'Private', 'Private/hours.md', 'Private/open.md', 'Real']);
    expect((await useTool('doc_list_files', { folder: 'Linked' })).result!.files).toEqual([]);
    expect((await useTool('doc_grep', { query: 'lied' })).result!.matches!.map((m) => m.path)).toEqual(['Private/hours.md']);
    const refused = await useTool('doc_move_folder', { path: 'Private', new_path: 'Mine' });
    expect(refused).toMatchObject({ success: false, error: expect.stringContaining('This folder cannot be moved') });
    expect(refused.error).not.toMatch(/s\.md|hours\.md/);

    expect((await useTool('doc_grep', { query: 'lied' }, OPERATOR)).result!.matches).toHaveLength(3);
    expect(await useTool('doc_read_file', { path: 'Private/s.md' }, OPERATOR)).toMatchObject({ success: true });
    expect(await fs.readFile(path.join(root, 'Private/s.md'), 'utf-8')).toBe(sealed);
  });

  it('refuses a write at another spelling of a closed upload\'s accented name, and keeps the upload', async () => {
    const sealed = text('character_read: false');
    await upload('maps/Caf\u00e9.md', sealed);
    await fs.writeFile(path.join(root, 'mine.md'), 'Mine.');
    for (const typed of ['maps/CAF\u00c9.md', 'maps/Cafe\u0301.md']) {
      for (const [tool, input] of [...writesOf(typed), ['doc_move_file', { path: 'mine.md', new_path: typed }], ['doc_write_file', { path: `${typed}/x.md`, content: 'x' }]] as Array<[string, object]>) {
        const answer = await useTool(tool, input);
        expect({ tool, typed, ...answer }).toMatchObject({ tool, success: false, error: expect.stringMatching(refusalAt(input, typed)) });
        expect(JSON.stringify(answer)).not.toContain('Caf\u00e9');
      }
    }
    expect(await fs.readdir(path.join(root, 'maps')).catch(() => [])).toEqual([]);
    expect(await bytesAt('maps/Caf\u00e9.md')).toBe(sealed);
  });

  it('closes the core of a guarded own vault to every doc tool through a link to it', async () => {
    await upload('Prompts/voice.md', '# Keeper\n\nHe lied.');
    await fs.mkdir(path.join(root, 'Prompts'), { recursive: true });
    await fs.mkdir(path.join(root, 'Attic'));
    await fs.symlink(path.join(root, 'Prompts'), path.join(root, 'Attic/notes'));
    await fs.symlink(root, path.join(root, 'Attic/all'));
    await upload('identity.md', '# Keeper\n\nHe lied.');
    const { characters } = getRepositories();
    const herself = { id: 'char-mirela', name: 'Mirela', systemTransparency: false, characterDocumentMountPointId: store };
    jest.spyOn(characters, 'findById').mockResolvedValue(herself as never);
    jest.spyOn(characters, 'findByIdRaw').mockResolvedValue(herself as never);
    const pool = character();
    const own = { ...pool, mountPool: { ...pool.mountPool, projectMountPointIds: [other], characterMountPointId: store } };
    const before = (await links().findByMountPointId(store)).map((l) => l.relativePath).sort();

    for (const at of ['Attic/notes/voice.md', 'Attic/all/identity.md', 'Attic/notes/new.md']) {
      for (const [tool, input] of [...readsOf(at), ...writesOf(at)]) {
        const answer = await useTool(tool, input, own);
        expect({ tool, at, ...answer }).toMatchObject({ success: false });
        expect(JSON.stringify(answer)).not.toContain('lied');
      }
    }
    expect((await useTool('doc_list_blobs', {}, own)).result!.blobs!.map((b) => b.relative_path)).toEqual(['Letters/open.md']);
    expect((await useTool('doc_list_files', { folder: 'Attic/notes' }, own)).result!.files).toEqual([]);
    expect((await useTool('doc_grep', { query: 'lied' }, own)).result!.matches).toEqual([]);
    expect((await links().findByMountPointId(store)).map((l) => l.relativePath).sort()).toEqual(before);
  });

  it('closes a link that is itself in the core of a guarded own vault, though it leads to an open file', async () => {
    await fs.mkdir(path.join(root, 'Prompts'));
    await fs.mkdir(path.join(root, 'Letters'), { recursive: true });
    await fs.writeFile(path.join(root, 'Letters/page.md'), 'An open page.');
    await fs.symlink('../Letters/page.md', path.join(root, 'Prompts/alias.md'));
    await fs.symlink('Prompts', path.join(root, 'pub'));
    const { characters } = getRepositories();
    const herself = { id: 'char-mirela', name: 'Mirela', systemTransparency: false, characterDocumentMountPointId: store };
    jest.spyOn(characters, 'findById').mockResolvedValue(herself as never);
    jest.spyOn(characters, 'findByIdRaw').mockResolvedValue(herself as never);
    const pool = character();
    const own = { ...pool, mountPool: { ...pool.mountPool, projectMountPointIds: [other], characterMountPointId: store } };

    await expect(resolveDocEditPath('document_store', 'pub/alias.md', { ...own, mountPoint: store, guardOwnVault: true } as never))
      .rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    for (const [tool, input] of [['doc_move_file', { path: 'pub/alias.md', new_path: 'Letters/mine.md' }], ['doc_delete_file', { path: 'pub/alias.md' }]] as const) {
      expect({ tool, ...(await useTool(tool, input, own)) }).toMatchObject({ tool, success: false });
    }
    expect(await fs.readdir(path.join(root, 'Prompts'))).toEqual(['alias.md']);
    expect(await useTool('doc_read_file', { path: 'Letters/page.md' }, own)).toMatchObject({ success: true });
  });

  it('searches and lists the other stores when the path is a link that goes round in a circle here', async () => {
    await fs.symlink(path.join(root, 'loop'), path.join(root, 'loop'));
    await upload('loop/quay.md', 'A lantern by the quay.', other);
    for (const context of [character(), OPERATOR]) {
      const found = await useTool('doc_grep', { mount_point: undefined, query: 'by the quay', path: 'loop' }, context);
      expect(found).toMatchObject({ success: true, result: { matches: [{ path: 'loop/quay.md' }] } });
      const listed = await useTool('doc_list_files', { mount_point: undefined, folder: 'loop' }, context);
      expect(listed).toMatchObject({ success: true, result: { files: [{ path: 'loop/quay.md' }] } });
    }
    expect(await useTool('doc_grep', { query: 'lantern', path: 'loop' }))
      .toMatchObject({ success: false, error: expect.stringContaining('goes round in a circle; nothing was searched') });
    expect(await useTool('doc_list_files', { folder: 'loop' }))
      .toMatchObject({ success: false, error: expect.stringContaining('goes round in a circle; nothing was listed') });
  });
});
