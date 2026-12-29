/**
 * An export is whole or it fails (refactor 5.1, S14.P14). A real instance, with
 * real failures: a damaged table, a row its schema refuses, a vault whose
 * properties do not parse.
 *
 * - A read that fails, fails the export, wherever in the file it comes.
 * - A row that is there and damaged is left out, and the file and the import
 *   say how many of what.
 * - Export All leaves out an owner whose store cannot be read and counts it. An
 *   owner that was asked for by name fails the export.
 */

// A chat that is imported is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/user-uploads-bridge');

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { requireMountIndexDb } from '@/lib/database/backends/sqlite/mount-index-guard';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import type { ExportEntityType, ExportOptions, QtapRecord } from '@/lib/export/types';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { createDatabaseFolder, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { getRepositories } from '@/lib/repositories/factory';

jest.setTimeout(60_000);

const AT = '2026-05-10T20:00:00.000Z';
const DISGUISE = '5b0c7a52-1111-4000-8000-00000000d15c';
let instance: RealInstance;
let mends: Array<() => void> = [];
const repos = () => getRepositories();
const damage = (table: string) => { mends.push(instance.breakTable(table)); };
const main = () => requireMainDb('export-unreadable test');

let wren: any;
let chat: any;
let group: any;
let project: any;
let profile: any;
let store: string;
let tag: any;
let uploadLink: string;

const line = (content: string, second: number) => ({
  type: 'message', id: crypto.randomUUID(), role: 'USER', content, attachments: [], createdAt: `2026-05-10T20:00:0${second}.000Z`,
});

/** Every record of an export; `onRecord` runs between one record and the next. */
async function exported(options: Partial<ExportOptions> & { type: ExportEntityType }, onRecord?: (record: QtapRecord) => void) {
  const records: QtapRecord[] = [];
  for await (const record of streamExportRecords({ scope: 'selected', includeMemories: true, ...options } as ExportOptions)) {
    records.push(record);
    onRecord?.(record);
  }
  return records;
}
const selected = (type: ExportEntityType, id: string, onRecord?: (record: QtapRecord) => void) =>
  exported({ type, selectedIds: [id] }, onRecord);
const kindsIn = (records: QtapRecord[]) => records.map((record) => record.kind);
/** What became of an export: `failed: …`, or the kinds of the records it finished with. */
const outcomeOf = (run: Promise<QtapRecord[]>): Promise<string> =>
  run.then((records) => `finished with ${kindsIn(records).join(' ')}`, (error: Error) => `failed: ${error.message}`);
const omittedIn = (records: QtapRecord[]) => (records.at(-1) as { omitted?: unknown }).omitted;

beforeAll(async () => {
  instance = await startRealInstance('export-unreadable', { template: true });
  tag = await repos().tags.create({ name: 'Lighthouse', nameLower: 'lighthouse' } as never);
  wren = await repos().characters.create({ name: 'Wren Hollis', description: 'Keeps the lamps.', tags: [tag.id] } as never);
  const vault = wren.characterDocumentMountPointId;
  await writeDatabaseDocument(vault, 'Disguises/The Stranger.md', `---\nid: ${DISGUISE}\nname: The Stranger\n---\n\nA long coat.\n`);
  const garment = await repos().wardrobe.create({ characterId: wren.id, title: 'Oilskin', types: ['top'] } as never);
  expect(garment.id).toBeTruthy();
  for (const text of ['The wick was trimmed', 'The oil ran out']) {
    await repos().memories.create({
      characterId: wren.id, content: `${text}.`, summary: text, keywords: [], tags: [], importance: 0.5, source: 'MANUAL',
    } as never);
  }

  const seat = {
    id: crypto.randomUUID(), type: 'CHARACTER', characterId: wren.id, controlledBy: 'llm', status: 'active', isActive: true, displayOrder: 0, createdAt: AT, updatedAt: AT,
  };
  chat = await repos().chats.create({ title: 'Harbour Lights', participants: [seat] } as never);
  for (const [i, text] of ['The lamp is lit.', 'The fog came in.', 'All is well.'].entries()) await repos().chats.addMessage(chat.id, line(text, i) as never);
  await repos().memories.create({
    characterId: wren.id, chatId: chat.id, content: 'Fog.', summary: 'Fog', keywords: [], tags: [], importance: 0.5, source: 'MANUAL',
  } as never);
  await repos().chatInforms.create({ chatId: chat.id, batchId: crypto.randomUUID(), participantId: seat.id, contentMarkdown: 'Mind the step.' } as never);
  await repos().conversationAnnotations.create({ chatId: chat.id, messageIndex: 0, characterName: 'Wren', content: 'Lit late.' } as never);
  await repos().chatDocuments.create({ chatId: chat.id, filePath: 'log.md', scope: 'project', isActive: true } as never);

  project = await repos().projects.create({ name: 'The Tide Tables', characterRoster: [], state: {} } as never);
  group = await repos().groups.create({ name: 'The Night Watch', state: {} } as never);
  await repos().groupCharacterMembers.addMember(group.id, wren.id);

  profile = await repos().connections.create({ name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {}, apiKeyId: crypto.randomUUID() } as never);

  store = (await repos().docMountPoints.create({
    name: 'Chart Room', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
  } as never)).id;
  await createDatabaseFolder(store, 'charts');
  await writeDatabaseDocument(store, 'charts/north.md', 'Rocks to the north.');
  uploadLink = (await storeMountFile({ mountPointId: store, relativePath: 'charts/bell.bin', data: Buffer.from('ding'), enqueueEmbedding: false } as never) as any).linkId
    ?? (await repos().docMountBlobs.listByMountPoint(store))[0].linkId;
  await repos().docMountLinkMeta.upsertLinkMeta(uploadLink, { meta: { category: 'DOCUMENT', source: 'UPLOADED' } as never, subjects: [] });
}, 240_000);

afterEach(() => { for (const mend of mends.splice(0)) mend(); });
afterAll(async () => { await instance?.stop(); });

it('exports everything, and says nothing of anything left out, while all is sound', async () => {
  const store_ = await selected('document-stores', store);
  expect(kindsIn(store_)).toEqual(expect.arrayContaining(['doc_mount_folder', 'doc_mount_document', 'doc_mount_blob', 'doc_mount_link_meta']));
  const chat_ = await selected('chats', chat.id);
  expect(kindsIn(chat_)).toEqual(expect.arrayContaining(['chat_message', 'chat_inform', 'conversation_annotation', 'chat_document', 'memory']));
  const character = await selected('characters', wren.id);
  expect(kindsIn(character)).toEqual(expect.arrayContaining(['wardrobe_item', 'doc_mount_document', 'memory']));
  for (const records of [store_, chat_, character]) expect(records.at(-1)).not.toHaveProperty('omitted');
});

describe('a read that fails, fails the export of a document store', () => {
  it.each(['doc_mount_documents', 'doc_mount_folders', 'doc_mount_blobs', 'doc_mount_link_meta', 'project_doc_mount_links'])('%s', async (table) => {
    damage(table);
    expect(await outcomeOf(selected('document-stores', store))).toMatch(/^failed: /);
  });

  it('the bytes of an upload', async () => {
    let broken = false;
    const outcome = await outcomeOf(selected('document-stores', store, (record) => {
      // The list of the uploads has been read by now, and their bytes have not.
      if (record.kind === 'doc_mount_document' && !broken) { broken = true; damage('doc_mount_blobs'); }
    }));
    expect(broken).toBe(true);
    expect(outcome).toMatch(/^failed: /);
  });

  it('and one row that has gone since the list was read is only left out', async () => {
    const extra = await storeMountFile({ mountPointId: store, relativePath: 'charts/zz.bin', data: Buffer.from('dong'), enqueueEmbedding: false } as never);
    expect(extra).toBeTruthy();
    const gone = (await repos().docMountBlobs.listByMountPoint(store)).find((blob) => blob.relativePath === 'charts/zz.bin')!;
    const records = await selected('document-stores', store, (record) => {
      if (record.kind === 'doc_mount_document') requireMountIndexDb().prepare('DELETE FROM "doc_mount_file_links" WHERE "id" = ?').run(gone.linkId);
      if (record.kind === 'doc_mount_document') requireMountIndexDb().prepare('DELETE FROM "doc_mount_blobs" WHERE "id" = ?').run(gone.id);
    });
    expect(records.flatMap((r) => (r.kind === 'doc_mount_blob' ? [r.data.relativePath] : []))).toEqual(['charts/bell.bin']);
  });
});

describe('a read that fails, fails the export of a chat', () => {
  it.each([
    'chat_messages', 'chat_informs', 'chat_scene_closes', 'chat_wardrobe_history', 'chat_avatar_timeline', 'chat_disguise_timeline',
    'conversation_annotations', 'chat_documents', 'memories', 'memory_extraction_cursors', 'characters', 'tags',
  ])('%s', async (table) => {
    if (table === 'tags') await repos().chats.update(chat.id, { tags: [tag.id] } as never);
    damage(table);
    expect(await outcomeOf(selected('chats', chat.id))).toMatch(/^failed: /);
  });
});

describe('a read that fails, fails the export of a character', () => {
  it.each(['memories', 'character_plugin_data', 'wardrobe_wear_stats', 'held_mail', 'tags'])('%s', async (table) => {
    damage(table);
    expect(await outcomeOf(selected('characters', wren.id))).toMatch(/^failed: /);
  });

  it.each(['doc_mount_documents', 'doc_mount_folders', 'doc_mount_points', 'doc_mount_link_meta'])('its vault: %s', async (table) => {
    expect(await outcomeOf(selected('characters', wren.id, (record) => {
      if (record.kind === 'character') damage(table);
    }))).toMatch(/^failed: /);
  });
});

describe('a read that fails, fails the export of a group, and every list of Export All', () => {
  it.each(['group_character_members', 'group_doc_mount_links', 'characters'])('a group: %s', async (table) => {
    damage(table);
    expect(await outcomeOf(selected('groups', group.id))).toMatch(/^failed: /);
  });

  it.each<[ExportEntityType, string]>([
    ['characters', 'characters'], ['chats', 'chats'], ['tags', 'tags'], ['projects', 'projects'], ['groups', 'groups'],
    ['connection-profiles', 'connection_profiles'], ['image-profiles', 'image_profiles'], ['embedding-profiles', 'embedding_profiles'],
    ['roleplay-templates', 'roleplay_templates'], ['prompt-templates', 'prompt_templates'], ['provider-models', 'provider_models'],
    ['plugin-configs', 'plugin_configs'], ['document-stores', 'doc_mount_points'], ['files', 'doc_mount_points'],
  ])('all %s', async (type, table) => {
    damage(table);
    expect(await outcomeOf(exported({ type, scope: 'all' }))).toMatch(/^failed: /);
  });
});

describe('a read that fails, fails the export of the stored files', () => {
  it('the bytes of a file', async () => {
    damage('doc_mount_blobs');
    expect(await outcomeOf(exported({ type: 'files', scope: 'all' }))).toMatch(/^failed: /);
  });

  it('and a file whose bytes are not there travels as its record, which says so', async () => {
    const [blob] = await repos().docMountBlobs.listByMountPoint(store);
    const db = requireMountIndexDb();
    db.pragma('foreign_keys = OFF');
    db.prepare('UPDATE "doc_mount_blobs" SET "fileId" = ? WHERE "id" = ?').run(crypto.randomUUID(), blob.id);
    try {
      const records = await exported({ type: 'files', scope: 'all' });
      expect(records.find((record) => record.kind === 'library_file')).toMatchObject({ data: { id: uploadLink, _bytesMissing: true } });
      expect(kindsIn(records)).not.toContain('file_blob');
    } finally {
      db.prepare('UPDATE "doc_mount_blobs" SET "fileId" = ? WHERE "id" = ?').run(blob.fileId, blob.id);
      db.pragma('foreign_keys = ON');
    }
  });

  it('the project a file belongs to', async () => {
    damage('projects');
    expect(await outcomeOf(exported({ type: 'files', scope: 'all' }))).toMatch(/^failed: /);
  });
});

describe('what may be left off', () => {
  it('the label of an API key, and nothing else of the profile', async () => {
    damage('api_keys');
    const records = await selected('connection-profiles', profile.id);
    expect(records.find((record) => record.kind === 'connection_profile')).toMatchObject({ data: { name: 'A Quiet Profile' } });
  });

  it('the count of a project\'s files', async () => {
    damage('doc_mount_link_subjects');
    const records = await selected('projects', project.id);
    expect(records.find((record) => record.kind === 'project')).toMatchObject({ data: { name: 'The Tide Tables', _fileCount: 0 } });
  });
});

describe('a row that is damaged is left out and counted', () => {
  /** Put a value into a row that its schema refuses, for one test. */
  function spoil(db: ReturnType<typeof main>, table: string, column: string, value: unknown, where: string, param: unknown) {
    const row = db.prepare(`SELECT rowid AS r, "${column}" AS v FROM "${table}" WHERE ${where} LIMIT 1`).get(param) as { r: number; v: unknown };
    const write = db.prepare(`UPDATE "${table}" SET "${column}" = ? WHERE rowid = ?`);
    write.run(value, row.r);
    mends.push(() => { write.run(row.v, row.r); });
  }

  it('a message, and the import names it', async () => {
    spoil(main(), 'chat_messages', 'role', 'NOBODY', '"chatId" = ? AND "content" = \'The fog came in.\'', chat.id);

    const records = await selected('chats', chat.id);

    expect(records.flatMap((r) => (r.kind === 'chat_message' ? [(r.data as { content: string }).content] : []))).toEqual(['The lamp is lit.', 'All is well.']);
    expect(omittedIn(records)).toEqual([{ kind: 'chat_message', count: 1, of: 'Harbour Lights' }]);

    const file = await assembleExportFromStream((async function* () { yield* records; })());
    expect(file.manifest.omitted).toEqual([{ kind: 'chat_message', count: 1, of: 'Harbour Lights' }]);
    const result = await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as never);
    expect(result.success).toBe(true);
    expect(result.warnings).toEqual([expect.stringMatching(/"Harbour Lights": 1 message .*damaged/)]);
  });

  it.each([
    ['memory', 'memories', 'source', 'NOBODY'],
    ['chat_inform', 'chat_informs', 'batchId', 'not-an-id'],
    ['conversation_annotation', 'conversation_annotations', 'messageIndex', -4],
    ['chat_document', 'chat_documents', 'scope', 'nowhere'],
  ])('a %s of a chat', async (kind, table, column, value) => {
    spoil(main(), table, column, value, '"chatId" = ?', chat.id);
    const records = await selected('chats', chat.id);
    expect(kindsIn(records)).not.toContain(kind);
    expect(omittedIn(records)).toEqual([{ kind, count: 1, of: 'Harbour Lights' }]);
  });

  it('a memory of a character', async () => {
    spoil(main(), 'memories', 'source', 'NOBODY', '"characterId" = ? AND "chatId" IS NULL', wren.id);
    const records = await selected('characters', wren.id);
    expect(kindsIn(records).filter((kind) => kind === 'memory')).toHaveLength(2);
    expect(omittedIn(records)).toEqual([{ kind: 'memory', count: 1, of: 'Wren Hollis' }]);
  });

  it('a folder and the details of a file in a store, and a member of a group', async () => {
    const db = requireMountIndexDb();
    spoil(db, 'doc_mount_folders', 'createdAt', 'once upon a time', '"mountPointId" = ?', store);
    spoil(db, 'doc_mount_link_meta', 'category', 'NOTHING', '"linkId" = ?', uploadLink);
    expect(omittedIn(await selected('document-stores', store))).toEqual(expect.arrayContaining([
      { kind: 'doc_mount_folder', count: 1, of: 'Chart Room' }, { kind: 'doc_mount_link_meta', count: 1, of: 'Chart Room' },
    ]));
    // Without its details a file is no stored file to the picker, so the file itself is what is missing.
    expect(omittedIn(await exported({ type: 'files', scope: 'all' }))).toEqual([{ kind: 'library_file', count: 1 }]);

    spoil(db, 'group_character_members', 'createdAt', 'once upon a time', '"groupId" = ?', group.id);
    expect(omittedIn(await selected('groups', group.id))).toEqual([{ kind: 'group_member', count: 1, of: 'The Night Watch' }]);
  });

  it('a name beside an id is only left off: the id still travels', async () => {
    spoil(main(), 'tags', 'createdAt', 'once upon a time', '"id" = ?', tag.id);
    const records = await selected('characters', wren.id);
    expect(records.find((record) => record.kind === 'character')).toMatchObject({ data: { tags: [tag.id] } });
    expect(omittedIn(records)).toBeUndefined();
  });

  it('a whole chat, when all are exported; the one asked for fails the export', async () => {
    const other = await repos().chats.create({ title: 'The Other Shore', participants: [] } as never);
    spoil(main(), 'chats', 'createdAt', 'once upon a time', '"id" = ?', other.id);
    const records = await exported({ type: 'chats', scope: 'all' });
    expect(records.flatMap((r) => (r.kind === 'chat' ? [r.data.title] : []))).toContain('Harbour Lights');
    expect(omittedIn(records)).toEqual([{ kind: 'chat', count: 1 }]);
    expect(await outcomeOf(selected('chats', other.id))).toMatch(/^failed: /);
  });
});

describe('an owner whose store cannot be read', () => {
  it('still says that a stored file is its own', async () => {
    const drifting = await repos().projects.create({ name: 'Drifting', characterRoster: [], state: {} } as never) as any;
    await storeMountFile({ mountPointId: drifting.officialMountPointId, relativePath: 'buoy.bin', data: Buffer.from('bob'), enqueueEmbedding: false } as never);
    const [blob] = await repos().docMountBlobs.listByMountPoint(drifting.officialMountPointId);
    await repos().docMountLinkMeta.upsertLinkMeta(blob.linkId, { meta: { category: 'DOCUMENT', source: 'UPLOADED' } as never, subjects: [] });
    await writeDatabaseDocument(drifting.officialMountPointId, 'properties.json', '{ "title": oops');

    const records = await selected('files', blob.linkId);

    expect(records.find((record) => record.kind === 'library_file')).toMatchObject({ data: { projectId: drifting.id, storeKind: 'project' } });
    await repos().projects.delete(drifting.id);
  });

  it.each([
    ['characters', 'character', 'characterDocumentMountPointId'],
    ['projects', 'project', 'officialMountPointId'],
    ['groups', 'group', 'officialMountPointId'],
  ] as const)('%s: Export All leaves it out and counts it, and the one asked for fails the export', async (type, kind, pointer) => {
    const broken = await (repos()[type] as any).create({ name: 'Broken', state: {}, characterRoster: [] });
    await writeDatabaseDocument(broken[pointer], 'properties.json', '{ "title": oops');

    const records = await exported({ type, scope: 'all' });

    const names = records.flatMap((record) => (record.kind === kind ? [(record as any).data.name] : []));
    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain('Broken');
    expect(omittedIn(records)).toEqual([{ kind, count: 1 }]);
    expect(await outcomeOf(selected(type, broken.id))).toMatch(/^failed: /);
  });
});
