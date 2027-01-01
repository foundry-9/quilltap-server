/**
 * The Run Tool form never says that a character has none of something, or
 * leaves nothing to pick, when it could not look (refactor 5.1, S1.P21). A list
 * that cannot be read leaves its field a text box, or says so. The resolver, the
 * repositories and the stores are real, on a throwaway instance.
 */

jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { deliverLetter } from '@/lib/post-office/mailbox';
import { resolveToolFormChoices } from '@/lib/tools/operator-form/resolve';
import type { ToolFieldChoices } from '@/lib/tools/operator-form/types';

type Db = { prepare: (sql: string) => any };
const main = () => getRawDatabase()! as unknown as Db;
const mounts = () => getRawMountIndexDatabase()! as unknown as Db;

let instance: RealInstance;
let characterId: string;
let chatId: string;
let vaultId: string;
const repos = () => getRepositories();

/** Makes every query of `table` fail in the database itself; answers whether one was asked. */
function failTable(db: Db, table: string): () => boolean {
  const prepare = db.prepare.bind(db);
  const reads = new RegExp(`\\b(FROM|JOIN)\\s+["\`]?${table}\\b`, 'i');
  let failed = false;
  jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    if (!reads.test(sql)) return statement;
    for (const method of ['all', 'get', 'iterate'] as const) {
      statement[method] = () => {
        failed = true;
        throw sqliteError('SQLITE_IOERR_READ');
      };
    }
    return statement;
  }) as never);
  return () => failed;
}

async function form(toolName: string, args: Record<string, unknown> = {}): Promise<Record<string, ToolFieldChoices | undefined>> {
  const chat = (await repos().chats.findById(chatId))!;
  return askWith(chat, toolName, args);
}
const askWith = (chat: Parameters<typeof resolveToolFormChoices>[1], toolName: string, args: Record<string, unknown> = {}) =>
  resolveToolFormChoices(repos(), chat, { chatId, userId: 'user-1', toolName, characterId, args });

beforeAll(async () => {
  instance = await startRealInstance('form-failed-reads');
  const ottoline = await repos().characters.create({ name: 'Ottoline' } as never);
  const peregrine = await repos().characters.create({ name: 'Peregrine' } as never);
  characterId = ottoline.id;
  await ensureCharacterVault((await repos().characters.findById(characterId))!);
  vaultId = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
  const seat = (id: string, order: number) => ({
    id: `00000000-0000-4000-8000-00000000000${order}`, type: 'CHARACTER', characterId: id, controlledBy: 'llm', displayOrder: order,
    status: 'active', isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  const project = await repos().projects.create({ name: 'The Harbour', allowAnyCharacter: true } as never);
  chatId = (await repos().chats.create({
    title: 'The toll', projectId: project.id, participants: [seat(ottoline.id, 1), seat(peregrine.id, 2)],
  } as never)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });
afterEach(() => { jest.restoreAllMocks(); });

/** Tool, field, the database and table that fail, and what the form says when there truly is nothing. */
const LISTS: Array<[string, string, () => Db, string, RegExp | null]> = [
  ['read_memory', 'id', main, 'memories', /no memories yet/],
  ['read_mail', 'letter', mounts, 'doc_mount_file_links', /postbox is empty/],
  ['whisper', 'target', main, 'characters', null],
  ['edit_memory', 'about_character_id', main, 'characters', null],
  ['ask_carina', 'character', main, 'characters', /set up to answer Carina/],
  ['read_conversation', 'conversationId', main, 'chats', null],
  ['terminal_read', 'sessionId', main, 'terminal_sessions', /no terminal sessions/],
  ['doc_focus', 'path', main, 'chat_documents', /No document is open/],
  ['doc_focus', 'mount_point', mounts, 'doc_mount_points', null],
  ['doc_read_file', 'uri', mounts, 'doc_mount_file_links', null],
  ['show_image', 'uuid', mounts, 'doc_mount_file_links', /album is empty/],
  ['keep_image', 'uuid', main, 'chat_messages', /no pictures here yet/],
  ['describe_image', 'uuid', main, 'chat_messages', /no pictures here yet/],
  ['run_custom', 'tool', mounts, 'doc_mount_file_links', /can see no custom tools/],
  ['inventory_read', 'ref', mounts, 'doc_mount_documents', /Nothing is in this character/],
  ['inventory_list', 'folder', mounts, 'doc_mount_documents', /Nothing is filed/],
  ['wardrobe_read', 'item_id', mounts, 'doc_mount_documents', /wardrobe is empty/],
  ['wardrobe_rollback', 'index', main, 'chat_wardrobe_history', /No outfits have been recorded/],
];

it.each(LISTS)('%s: %s is not called empty when its read fails', async (tool, field, db, table, none) => {
  if (none) expect((await form(tool))[field]).toMatchObject({ options: [], emptyNote: expect.stringMatching(none) });

  const chat = (await repos().chats.findById(chatId))!;
  const failed = failTable(db(), table);
  const choices = (await askWith(chat, tool))[field];
  jest.restoreAllMocks();

  expect(failed()).toBe(true);
  if (choices) {
    // Not left out: then what is wanted can be typed, and an empty list says why it is empty.
    expect(choices.allowCustom).toBe(true);
    if (choices.options.length === 0) expect(choices.emptyNote).toMatch(/could be read/);
  }
});

it('offers what is there when the reads are good', async () => {
  await deliverLetter({
    recipientVaultId: vaultId, fromName: 'Peregrine', fromCharacterId: characterId,
    sentAt: '2026-10-01T10:00:00.000Z', body: 'The toll has gone up.', inReplyTo: null,
  });
  expect((await form('read_mail')).letter!.options).toHaveLength(1);
  expect((await form('doc_read_file')).mount_point!.unreadNote).toBeUndefined();
  expect((await form('whisper')).target).toMatchObject({ allowCustom: false, options: [{ value: 'Peregrine' }] });
  expect((await form('edit_memory')).about_character_id!.options).toHaveLength(2);
});

describe('a store in a folder that cannot be read', () => {
  const NAME = 'Lamp Shelf';
  let root: string;
  let unlink: () => Promise<unknown>;
  beforeAll(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'operator-form-shelf-')));
    const shelf = await repos().docMountPoints.create({
      name: NAME, basePath: path.join(root, 'shelf'), mountType: 'filesystem', storeType: 'documents',
      includePatterns: [], excludePatterns: [], enabled: true,
      lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
      fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never);
    const projectId = (await repos().chats.findById(chatId))!.projectId!;
    await repos().projectDocMountLinks.link(projectId, shelf.id);
    unlink = () => repos().projectDocMountLinks.unlink(projectId, shelf.id);
  });
  afterAll(async () => {
    await unlink();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('is not said to hold nothing when it is the one chosen', async () => {
    const choose = async () => (await form('doc_read_file', { scope: 'document_store', mount_point: NAME })).path;
    expect(await choose()).toMatchObject({ options: [], emptyNote: expect.stringMatching(/could be read/) });
    await fs.mkdir(path.join(root, 'shelf'));
    expect(await choose()).toMatchObject({ options: [], emptyNote: expect.stringMatching(/holds no files yet/) });
  });
});

describe('one store of several that is damaged', () => {
  let damaged: string;
  beforeAll(async () => {
    const group = await repos().groups.create({ name: 'Lamplighters' } as never);
    await repos().groupCharacterMembers.addMember(group.id, characterId);
    damaged = (await repos().groups.findByIdRaw(group.id))!.officialMountPointId!;
    getRawMountIndexDatabase()!.prepare(`UPDATE doc_mount_points SET mountType = 'gaslight' WHERE id = ?`).run(damaged);
  });

  it('costs itself: the other stores are offered, with their files', async () => {
    const { mount_point, uri } = await form('doc_read_file');
    expect(mount_point!.options.length).toBeGreaterThan(0);
    expect(uri!.options.length).toBeGreaterThan(0);
    // Beside a list that is not empty, the form has to be told as well.
    expect(mount_point!.unreadNote).toMatch(/could be read/);
    expect(uri!.unreadNote).toMatch(/could be read/);
  });

  it('is not said to hold nothing when it is the one chosen', async () => {
    const { path } = await form('doc_read_file', { scope: 'document_store', mount_point: 'Project Files: Nowhere' });
    expect(path).toMatchObject({ options: [], allowCustom: true, emptyNote: expect.stringMatching(/could be read/) });
  });

  it('leaves the custom tool to be typed, for it may be in that store', async () => {
    expect((await form('run_custom')).tool).toMatchObject({ options: [], allowCustom: true, emptyNote: expect.stringMatching(/could be read/) });
  });
});
