/**
 * A backup names every row it could not carry and every part it could not
 * read (L265): a row that no longer validates, a read that fails, and what
 * hangs on a chat or a character that is damaged itself. A Replace restore is
 * then refused until the loss is accepted. Search data is only told of: it is
 * made again. A real instance; the damage is in the rows and the tables.
 */

import '../../../helpers/real-instance-mocks';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { archiveBundlePath, archiveSidecarPath, writeArchiveBundleBytes, writeArchiveSidecar } from '@/lib/characters/archive-bundles';
import { createBackup } from '@/lib/backup/backup-service';
import { previewRestore } from '@/lib/backup/restore/preview';
import { restore } from '@/lib/backup/restore/restore';
import { IncompleteBackupError } from '@/lib/backup/unread-parts';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { LLM_LOGS_DATABASE, setSiblingDegraded } from '@/lib/database/backends/sqlite/sibling-database';
import { getNpmPluginsDir, getThemesDir } from '@/lib/paths';
import type { BackupManifest, BackupUnreadPart } from '@/lib/backup/types';

const NOW = '2026-11-01T09:00:00.000Z';

let instance: RealInstance;
let harbour: string;
let regatta: string;
let keeper: string;
let clerk: string;
const zips: string[] = [];
const db = () => requireMainDb('unread-rows-backup test');

async function backUp(options?: { compact?: boolean }): Promise<{ zipPath: string; manifest: BackupManifest }> {
  const made = await createBackup(SINGLE_USER_ID, options);
  zips.push(made.zipPath);
  return made;
}

/** One of the backup's data files. */
function carried<T = { id: string }>(zipPath: string, name: string): T[] {
  const entry = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).split('\n').find((e) => e.endsWith(`/data/${name}.json`))!;
  return JSON.parse(execFileSync('unzip', ['-p', zipPath, entry], { encoding: 'utf8', maxBuffer: 1 << 28 })) as T[];
}

const part = (manifest: BackupManifest, name: string): BackupUnreadPart[] => (manifest.unread ?? []).filter((unread) => unread.name === name);

/** Give a stored row a creation date that is none. Answers what mends it. */
function damage(table: string, where: string, ...args: unknown[]): () => void {
  const rows = db().prepare(`SELECT rowid AS row, createdAt FROM "${table}" WHERE ${where}`).all(...args) as Array<{ row: number; createdAt: string }>;
  expect(rows.length).toBeGreaterThan(0);
  db().prepare(`UPDATE "${table}" SET createdAt = 'the day before' WHERE ${where}`).run(...args);
  return () => rows.forEach(({ row, createdAt }) => db().prepare(`UPDATE "${table}" SET createdAt = ? WHERE rowid = ?`).run(createdAt, row));
}

async function addChat(title: string, lines: number): Promise<string> {
  const seat = { id: crypto.randomUUID(), type: 'CHARACTER', characterId: keeper, controlledBy: 'llm', status: 'active', isActive: true, displayOrder: 0, createdAt: NOW, updatedAt: NOW };
  const { chats, conversationChunks, conversationAnnotations } = getRepositories();
  const { id } = await chats.create({ title, participants: [seat] } as never);
  for (let n = 0; n < lines; n++) {
    await chats.addMessage(id, {
      id: crypto.randomUUID(), type: 'message', role: 'ASSISTANT', content: `Line ${n}`, participantId: seat.id, attachments: [], createdAt: NOW,
    } as never);
  }
  await conversationChunks.create({ chatId: id, interchangeIndex: 0, content: 'Line 0', participantNames: [], messageIds: [], embedding: null } as never);
  await conversationAnnotations.create({ chatId: id, messageIndex: 0, characterName: 'Hester', content: 'A note.' } as never);
  return id;
}

beforeAll(async () => {
  instance = await startRealInstance('backup-unread-rows', { template: true });
  const repos = getRepositories();
  const person = async (name: string) => (await repos.characters.create({ userId: SINGLE_USER_ID, name, description: 'Of the coast.' } as never)).id;
  keeper = await person('Hester Lamplighter');
  clerk = await person('Tobias Inkwell');
  for (const [characterId, content] of [[keeper, 'The lamp was lit.'], [keeper, 'The tide was out.'], [clerk, 'The ink ran dry.']]) {
    await repos.memories.create({ characterId, content, summary: content, keywords: [], tags: [], importance: 0.5, source: 'MANUAL' } as never);
  }
  harbour = await addChat('Harbour Lights', 3);
  regatta = await addChat('The Regatta', 2);
  for (const name of ['Small', 'Large']) {
    await repos.connections.create({ name, provider: 'TEST', modelName: name.toLowerCase(), parameters: {}, tags: [] } as never);
  }
}, 240_000);

afterEach(() => { zips.splice(0).forEach((zip) => fs.rmSync(path.dirname(zip), { recursive: true, force: true })); });
afterAll(async () => { await instance?.stop(); });

it('has nothing to say of a sound instance', async () => {
  const { manifest } = await backUp();
  expect(manifest.warnings).toBeUndefined();
  expect(manifest).not.toHaveProperty('unread');
  expect(manifest.counts).toMatchObject({ chats: 2, messages: 5, memories: 3, characters: 2, connectionProfiles: 2, conversationChunks: 2 });
}, 240_000);

it('names each damaged row with a count, and a Replace is refused with nothing deleted', async () => {
  const mend = [
    damage('chats', 'id = ?', regatta),
    damage('chat_messages', "chatId = ? AND content = 'Line 1'", harbour),
    damage('memories', "content = 'The tide was out.'"),
    damage('connection_profiles', "name = 'Large'"),
  ];
  try {
    const { zipPath, manifest } = await backUp();
    expect(manifest.counts).toMatchObject({ chats: 1, messages: 2, memories: 2, connectionProfiles: 1 });
    expect(part(manifest, 'chats')).toEqual([{ kind: 'rows', name: 'chats', count: 1, contents: `1 chat (${regatta})` }]);
    expect(part(manifest, 'chat_messages')).toEqual([
      { kind: 'rows', name: 'chat_messages', count: 1, contents: '1 message of the chat “Harbour Lights”' },
      { kind: 'rows', name: 'chat_messages', count: 2, contents: `2 messages of the damaged chat ${regatta}` },
    ]);
    expect(part(manifest, 'conversation_annotations')).toEqual([
      { kind: 'rows', name: 'conversation_annotations', count: 1, contents: `1 conversation note of the damaged chat ${regatta}` },
    ]);
    expect(part(manifest, 'memories')).toEqual([{ kind: 'rows', name: 'memories', count: 1, contents: '1 memory of the character “Hester Lamplighter”' }]);
    expect(part(manifest, 'connection_profiles')).toEqual([{ kind: 'rows', name: 'connection_profiles', count: 1, contents: '1 connection profile' }]);
    expect((await previewRestore(zipPath)).unread).toEqual(manifest.unread);

    const held = () => ['chats', 'chat_messages', 'memories', 'connection_profiles'].map((table) => db().prepare(`SELECT COUNT(*) FROM "${table}"`).pluck().get());
    const before = held();
    await expect(restore(zipPath, { mode: 'replace' })).rejects.toThrow(IncompleteBackupError);
    expect(held()).toEqual(before);
  } finally { mend.forEach((put) => put()); }
}, 240_000);

it('names the memories of a damaged character, which nothing in the backup can hold', async () => {
  const mend = damage('characters', 'id = ?', keeper);
  try {
    const { manifest } = await backUp();
    expect(manifest.counts).toMatchObject({ characters: 1, memories: 1 });
    expect(part(manifest, 'characters')).toEqual([{ kind: 'rows', name: 'characters', count: 1, contents: `1 character (${keeper})` }]);
    expect(part(manifest, 'memories')).toEqual([
      { kind: 'rows', name: 'memories', count: 2, contents: `2 memories of the damaged character ${keeper}` },
    ]);
  } finally { mend(); }
}, 240_000);

it('is made when the messages of one chat cannot be read, and names the chat', async () => {
  const { result, hits } = await whileReadsFail(db(), (sql, args) => /"?chat_messages"?/.test(sql) && args.flat().includes(harbour), () => backUp());
  expect(hits).toBeGreaterThan(0);
  expect(result!.manifest.counts).toMatchObject({ chats: 2, messages: 2 });
  expect(result!.manifest.unread).toEqual([{ kind: 'rows', name: 'chat_messages', contents: 'the messages of the chat “Harbour Lights”' }]);
  expect(result!.manifest.warnings).toEqual([expect.stringContaining('could not be read: the messages of the chat “Harbour Lights”')]);
}, 240_000);

it('names many chats in one part when none of their messages can be read', async () => {
  const mend = instance.breakTable('chat_messages');
  try {
    expect((await backUp()).manifest.unread).toEqual([
      { kind: 'rows', name: 'chat_messages', contents: 'the messages of 2 chats (“Harbour Lights”, “The Regatta”)' },
    ]);
  } finally { mend(); }
}, 240_000);

it('leaves out and names the ledgers and cursors of a damaged chat, and carries those of the others', async () => {
  const repos = getRepositories();
  const seat = crypto.randomUUID();
  for (const chatId of [harbour, regatta]) {
    const row = () => ({ id: crypto.randomUUID(), chatId, characterId: keeper, createdAt: NOW });
    await repos.wardrobeHistory.upsertRows([{ ...row(), entryIndex: 0, slots: { top: [], bottom: [], footwear: [], accessories: [] }, slotsHash: 'none', source: 'seeded', actorCharacterId: null, isCurrent: true }] as never);
    await repos.avatarTimeline.upsertRows([{ ...row(), imageId: null, effectiveAt: NOW, source: 'baseline' }]);
    await repos.disguiseTimeline.upsertRows([{
      ...row(), participantId: seat, entryIndex: 0, effectiveAt: NOW, kind: 'off', disguiseId: null, disguiseName: null, snapshot: null,
      announcement: 'none', knownTo: [], outfitEntryBefore: null, sourceMountPointId: null, sourcePath: null, hostMessageId: null, source: 'operator',
    }] as never);
    await repos.chatSceneCloses.create({ chatId, seq: 1, kind: 'dismissed', throughMessageId: crypto.randomUUID(), throughAt: NOW, title: '', record: [] });
    await repos.historySweepCursors.setCursor(crypto.randomUUID(), chatId, crypto.randomUUID(), NOW);
    await repos.memoryExtractionCursors.setCursor(chatId, 'other-fold', (await repos.chats.getMessages(chatId))[0].id);
  }
  const files = { chat_wardrobe_history: 'wardrobe-history', chat_avatar_timeline: 'avatar-timeline', chat_disguise_timeline: 'disguise-timeline', chat_scene_closes: 'chat-scene-closes', history_sweep_cursors: 'history-sweep-cursors' };

  const whole = await backUp();
  expect(whole.manifest).not.toHaveProperty('unread');
  for (const file of Object.values(files)) expect(carried(whole.zipPath, file)).toHaveLength(2);

  const mend = damage('chats', 'id = ?', regatta);
  try {
    const { zipPath, manifest } = await backUp();
    for (const [table, file] of Object.entries(files)) {
      expect(part(manifest, table)).toEqual([{ kind: 'rows', name: table, count: 1, contents: expect.stringMatching(new RegExp(`^1 .* of the damaged chat ${regatta}$`)) }]);
      expect(carried<{ chatId: string }>(zipPath, file).map(({ chatId }) => chatId)).toEqual([harbour]);
    }
    expect(part(manifest, 'memory_extraction_cursors')).toEqual([expect.objectContaining({ count: 1, contents: expect.stringContaining(regatta) })]);
  } finally { mend(); }
}, 240_000);

it('names the files in the folder of a damaged project, which nothing in the backup can hold', async () => {
  const { projects } = getRepositories();
  const { id } = await projects.create({ name: 'The Lighthouse Book' } as never);
  db().prepare('UPDATE projects SET officialMountPointId = NULL WHERE id = ?').run(id);
  const dir = path.join(instance.baseDir, 'files', id);
  fs.mkdirSync(path.join(dir, 'drafts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'notes.md'), 'the tide tables');
  fs.writeFileSync(path.join(dir, 'drafts', 'one.md'), 'It was a dark night');
  try {
    expect((await backUp()).manifest.counts.legacyProjectFiles).toBe(2);
    const mend = damage('projects', 'id = ?', id);
    try {
      const { manifest } = await backUp();
      expect(manifest.counts.legacyProjectFiles).toBe(0);
      expect(manifest.unread).toEqual([
        { kind: 'rows', name: 'projects', count: 1, contents: `1 project (${id})` },
        { kind: 'project-files', count: 2, contents: `2 files in the folder of the damaged project ${id}` },
      ]);
    } finally { mend(); }
    const put = instance.breakTable('projects');
    try {
      expect((await backUp()).manifest.unread).toEqual([
        { kind: 'table', name: 'projects', contents: 'the projects, with the files in their own folders' },
      ]);
    } finally { put(); }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    db().prepare('DELETE FROM projects WHERE id = ?').run(id);
  }
}, 240_000);

it('tells of what a Replace leaves alone, and asks nothing', async () => {
  const { pluginConfigs, providerModels } = getRepositories();
  await pluginConfigs.upsertForPlugin('qtap-plugin-tide', { harbour: 'north' });
  await providerModels.upsertModel({ provider: 'TEST', modelId: 'lamp-1', displayName: 'Lamp One', modelType: 'chat' } as never);
  const mend = [damage('plugin_configs', "pluginName = 'qtap-plugin-tide'"), damage('provider_models', "modelId = 'lamp-1'")];
  try {
    const { zipPath, manifest } = await backUp();
    expect(manifest).not.toHaveProperty('unread');
    expect([...manifest.warnings!].sort()).toEqual([
      expect.stringMatching(/^1 plugin configuration did not validate .* does not remove what is here/),
      expect.stringMatching(/^1 saved model of a provider did not validate .* does not remove what is here/),
    ]);
    await restore(zipPath, { mode: 'replace' });
    for (const table of ['plugin_configs', 'provider_models']) {
      expect(db().prepare(`SELECT COUNT(*) FROM "${table}" WHERE createdAt = 'the day before'`).pluck().get()).toBe(1);
    }
  } finally { mend.forEach((put) => put()); }

  const broken = [instance.breakTable('plugin_configs'), instance.breakTable('provider_models')];
  try {
    const { manifest } = await backUp();
    expect(manifest).not.toHaveProperty('unread');
    expect(manifest.warnings).toHaveLength(2);
  } finally { broken.forEach((put) => put()); }
}, 240_000);

it.each([
  'characters', 'chats', 'memories', 'tags', 'connection_profiles', 'image_profiles', 'embedding_profiles', 'prompt_templates',
  'roleplay_templates', 'projects', 'groups', 'character_plugin_data', 'conversation_annotations',
  'chat_documents', 'chat_informs', 'histories', 'history_sweep_cursors', 'history_filings', 'chat_scene_closes',
  'memory_extraction_cursors', 'text_replacement_rules', 'wardrobe_wear_stats', 'chat_wardrobe_history', 'chat_avatar_timeline',
  'chat_disguise_timeline', 'held_mail',
])('is made when %s cannot be read, and names it', async (table) => {
  const mend = instance.breakTable(table);
  try {
    const { manifest } = await backUp();
    expect(part(manifest, table)).toHaveLength(1);
    expect(manifest.unread).toHaveLength(1);
  } finally { mend(); }
}, 240_000);

it.each([
  ['llm_logs', 'the LLM logs'],
  ['log_entries', 'the lines of The Log'],
])('names only %s when that table of the logs cannot be read', async (table, contents) => {
  const { result } = await whileReadsFail(getRawLLMLogsDatabase()!, (sql) => sql.includes(`FROM "${table}"`), () => backUp());
  expect(result!.manifest.unread).toEqual([{ kind: 'table', name: table, contents }]);
}, 240_000);

it('carries the bare rows of the characters when no vault can be read', async () => {
  const mend = instance.breakTable('doc_mount_documents');
  try {
    const { zipPath, manifest } = await backUp();
    expect(carried(zipPath, 'characters').map(({ id }) => id).sort()).toEqual([keeper, clerk].sort());
    expect(manifest.counts.memories).toBe(3);
    expect(manifest.unread).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'owner-store', name: 'character', count: 2 }),
      expect.objectContaining({ kind: 'table', name: 'doc_mount_documents' }),
    ]));
  } finally { mend(); }
}, 240_000);

it('says once that both logs are missing when their database could not be opened', async () => {
  setSiblingDegraded(LLM_LOGS_DATABASE, true);
  try {
    const { manifest } = await backUp();
    expect(manifest.unread).toEqual([{ kind: 'llm-logs', contents: 'the LLM logs and The Log' }]);
    expect(manifest.warnings).toHaveLength(1);
  } finally { setSiblingDegraded(LLM_LOGS_DATABASE, false); }
}, 240_000);

it('stops for a mistake in our own code, which is no gap', async () => {
  db().exec('ALTER TABLE conversation_annotations RENAME COLUMN chatId TO chatRef');
  try {
    await expect(createBackup(SINGLE_USER_ID)).rejects.toThrow(/no such column/);
  } finally { db().exec('ALTER TABLE conversation_annotations RENAME COLUMN chatRef TO chatId'); }
}, 240_000);

describe('folders on the disk', () => {
  const themes = () => ['Gaslight', 'Marquee'].map((name) => path.join(getThemesDir(), name));
  const plugin = () => path.join(getNpmPluginsDir(), 'qtap-plugin-tide');

  beforeAll(() => {
    for (const dir of [...themes(), plugin()]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    }
  });
  afterAll(() => [...themes(), plugin()].forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

  it('names a theme and a plugin that could not be copied, carries the others, and asks nothing: a Replace leaves both where they are', async () => {
    const cp = fs.promises.cp.bind(fs.promises);
    const spy = jest.spyOn(fs.promises, 'cp').mockImplementation(async (from, to, options) => {
      if (/Gaslight$|qtap-plugin-tide$/.test(String(from))) {
        fs.mkdirSync(String(to), { recursive: true });
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      }
      return cp(from, to, options);
    });
    let made: Awaited<ReturnType<typeof backUp>>;
    try { made = await backUp(); } finally { spy.mockRestore(); }
    const { zipPath, manifest } = made;

    expect(manifest.unread).toEqual([
      { kind: 'files-on-disk', name: 'plugins', count: 1, contents: '1 installed plugin (“qtap-plugin-tide”)' },
      { kind: 'files-on-disk', name: 'themes', count: 1, contents: '1 installed theme (“Gaslight”)' },
    ]);
    expect(manifest.counts).toMatchObject({ npmPlugins: 0, userInstalledThemes: 1 });
    const entries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
    expect(entries).toContain('/themes/Marquee/package.json');
    expect(entries).not.toContain('/themes/Gaslight');

    const preview = await previewRestore(zipPath);
    expect(preview.warnings).toHaveLength(2);
    expect(preview.unread).toEqual([]);
    await restore(zipPath, { mode: 'replace' });
    expect(fs.existsSync(path.join(themes()[0], 'package.json'))).toBe(true);
    expect(fs.existsSync(path.join(plugin(), 'package.json'))).toBe(true);
  }, 240_000);
});

it('only tells of an archived character\'s bundle whose description is not one, and a Replace leaves it there', async () => {
  const id = '0f0f0f0f-1111-4222-8333-444444444444';
  const dir = path.join(instance.baseDir, 'files', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'character-archive.qtap'), 'sealed');
  fs.writeFileSync(path.join(dir, 'bundle.json'), 'not a description');
  try {
    const { zipPath, manifest } = await backUp();
    expect(manifest.warnings).toEqual([expect.stringMatching(/^1 archived character bundle is not in this backup/)]);
    expect(manifest).not.toHaveProperty('unread');
    await restore(zipPath, { mode: 'replace', keepArchivedCharacterBundles: false });
    expect(fs.existsSync(path.join(dir, 'character-archive.qtap'))).toBe(true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}, 240_000);

it.each([
  ['only its description', false],
  ['the whole folder', true],
])('names an archived character\'s bundle when %s cannot be read, and a Replace is refused', async (_what, wholeFolder) => {
  const id = '0f0f0f0f-1111-4222-8333-555555555555';
  await writeArchiveBundleBytes(id, Buffer.from('sealed'));
  await writeArchiveSidecar({
    id, sha256: 'a'.repeat(64), size: 6, originalFilename: 'keeper.qtap', mimeType: 'application/octet-stream', createdAt: NOW, updatedAt: NOW,
  });
  const [bundle, sidecar] = [archiveBundlePath(id), archiveSidecarPath(id)];
  const refuse = (target: unknown) => {
    if (target === sidecar || (wholeFolder && target === bundle)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  };
  const { readFile } = fs.promises;
  const { statSync } = fs;
  const spies = [
    jest.spyOn(fs.promises, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => { refuse(args[0]); return readFile(...args); }) as never),
    jest.spyOn(fs, 'statSync').mockImplementation(((...args: Parameters<typeof statSync>) => { refuse(args[0]); return statSync(...args); }) as never),
  ];
  try {
    let made: Awaited<ReturnType<typeof backUp>>;
    try { made = await backUp(); } finally { spies.forEach((spy) => spy.mockRestore()); }
    expect(made.manifest.unread).toEqual([{ kind: 'archive-bundles', count: 1, contents: '1 archived character bundle' }]);
    expect(made.manifest.warnings).toEqual(['1 archived character bundle could not be read and is not in this backup']);
    await expect(restore(made.zipPath, { mode: 'replace', keepArchivedCharacterBundles: false })).rejects.toThrow(IncompleteBackupError);
    expect(fs.existsSync(bundle)).toBe(true);
  } finally { fs.rmSync(path.dirname(bundle), { recursive: true, force: true }); }
}, 240_000);

// Last: this one replaces the instance.
it('only tells of search data it could not carry, and replaces unasked', async () => {
  const mend = damage('conversation_chunks', 'chatId = ?', regatta);
  let made: Awaited<ReturnType<typeof backUp>>;
  try { made = await backUp(); } finally { mend(); }
  expect(made.manifest.counts.conversationChunks).toBe(1);
  expect(made.manifest.warnings).toEqual([expect.stringMatching(/^1 search entry of the chat “The Regatta” .*made again/)]);
  expect(made.manifest).not.toHaveProperty('unread');

  const broken = [instance.breakTable('conversation_chunks'), instance.breakTable('embedding_status'), instance.breakTable('tfidf_vocabularies'), instance.breakTable('doc_mount_chunks')];
  let unreadable: Awaited<ReturnType<typeof backUp>>;
  try { unreadable = await backUp(); } finally { broken.forEach((put) => put()); }
  expect(unreadable.manifest.warnings).toHaveLength(4);
  expect(unreadable.manifest).not.toHaveProperty('unread');
  const summary = await restore(unreadable.zipPath, { mode: 'replace' });
  expect(summary).toMatchObject({ chats: 2, messages: 5 });
}, 240_000);
