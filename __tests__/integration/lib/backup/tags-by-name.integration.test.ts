/**
 * A tag is the same tag as one here when its id is here or when its name is
 * (refactor 5.1, S14.P7). Import as New Data, and every `.qtap` import, map it
 * to the one here: nothing loses its tags, and no tag is made twice.
 */

jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/auth/session');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}));

import '../../../helpers/real-instance-mocks';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';

import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport, previewImport } from '@/lib/import/quilltap-import-service';
import { getRepositories } from '@/lib/repositories/factory';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { GET as listTagsRoute, POST as createTagRoute } from '@/server/routes/v1/tags/route';
import { PUT as updateTagRoute } from '@/server/routes/v1/tags/[id]/route';

type Strategy = 'skip' | 'overwrite' | 'duplicate';
type Tagged = { id: string; name?: string; title?: string; tags: string[]; _tags?: unknown; _tagNames?: unknown };
type File = Awaited<ReturnType<typeof exportOf>>;

const STRATEGIES: Strategy[] = ['skip', 'overwrite', 'duplicate'];
const UNREAD = /tags that are here could not be read/;
// One name to a reader, two to a byte comparison.
const CAFE = 'Caf\u00e9';
const CAFE_IN_PIECES = 'Cafe\u0301';

let instance: RealInstance;
const db = () => getRawDatabase()!;
const repos = () => getRepositories();

const readsEveryTag = (sql: string) => /^\s*SELECT\b[\s\S]*\bFROM\s+"?tags"?(?:\s|$)/i.test(sql);

beforeEach(async () => { instance = await startRealInstance('tags-by-name', { template: true }); }, 240_000);
afterEach(async () => { await instance.stop(); });

async function exportOf(type: string, id?: string) {
  return assembleExportFromStream((async function* () {
    const selection = id
      ? { type, scope: 'selected', selectedIds: [id], includeMemories: true }
      : { type, scope: 'all', includeMemories: true };
    for await (const record of streamExportRecords(selection as never)) yield JSON.parse(JSON.stringify(record));
  })() as never);
}

const rowsOf = (file: File, field: string) => (file.data as unknown as Record<string, Tagged[]>)[field];
const copyOf = (file: File): File => JSON.parse(JSON.stringify(file));
/** The same file as another instance would have written it: every id is another. */
function fromElsewhere(file: File): File {
  const ids = new Map<string, string>();
  return JSON.parse(JSON.stringify(file).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => {
    if (!ids.has(id)) ids.set(id, randomUUID());
    return ids.get(id)!;
  }));
}

const bringIn = (file: File, conflictStrategy: Strategy = 'skip', more: Record<string, unknown> = {}) =>
  executeImport(SINGLE_USER_ID, copyOf(file), {
    conflictStrategy, includeMemories: true, includeRelatedEntities: false, dates: 'kept', ...more,
  } as never);

const makeTag = (name: string, more: Record<string, unknown> = {}, id?: string) =>
  repos().tags.create({ name, nameLower: name.toLowerCase(), quickHide: false, ...more } as never, id ? { id } : undefined);
/** Put a name straight into the table, as an older version or a rename elsewhere would leave it. */
const rename = (id: string, name: string) =>
  db().prepare('UPDATE tags SET name = ?, nameLower = ? WHERE id = ?').run(name, name.toLowerCase(), id);
const removeTag = (id: string) => db().prepare('DELETE FROM tags WHERE id = ?').run(id);
const tagRows = () => db().prepare('SELECT id, name, nameLower FROM tags ORDER BY name').all() as Array<{ id: string; name: string; nameLower: string }>;
const tagNames = () => tagRows().map((tag) => tag.name);

/** The names of the tags of every row of a table whose label starts so; an id that names no tag shows as `?`. */
function tagsIn(table: string, label = 'name', like = '%'): string[][] {
  const names = new Map(tagRows().map((tag) => [tag.id, tag.name]));
  const rows = db().prepare(`SELECT tags FROM ${table} WHERE "${label}" LIKE ?`).all(like) as Array<{ tags: string }>;
  return rows.map((row) => (JSON.parse(row.tags) as string[]).map((id) => names.get(id) ?? '?'));
}

const makeTemplate = (name: string, tags: string[]) => repos().roleplayTemplates.create({
  name, description: null, systemPrompt: 'Speak as they do on the quay.', isBuiltIn: false, tags, delimiters: [], renderingPatterns: [],
} as never);
const makeCharacter = (name: string, tags: string[]) => repos().characters.create({ name, tags } as never);

/** The tag ids of every row of a table whose label starts so, exactly as stored. */
const tagIdsIn = (table: string, label = 'name', like = '%'): string[][] =>
  (db().prepare(`SELECT tags FROM ${table} WHERE "${label}" LIKE ? ORDER BY rowid`).all(like) as Array<{ tags: string }>)
    .map((row) => JSON.parse(row.tags) as string[]);

/** A picture with these tags, in a character's vault. */
async function makePicture(mountPointId: string, name: string, tags: string[]): Promise<string> {
  const { linkId } = await storeMountFile({
    mountPointId, relativePath: `photos/${name}`, data: Buffer.from(`the bytes of ${name}`),
    originalMimeType: 'application/octet-stream', enqueueEmbedding: false,
  });
  await repos().docMountLinkMeta.upsertLinkMeta(linkId!, { meta: { category: 'IMAGE', source: 'UPLOADED', tags } } as never);
  return linkId!;
}
const pictureTags = (): string[][] =>
  (getRawMountIndexDatabase()!.prepare('SELECT tags FROM doc_mount_link_meta ORDER BY rowid').all() as Array<{ tags: string }>)
    .map((row) => JSON.parse(row.tags) as string[]);
const vaultOf = async (name: string) =>
  (await repos().characters.findAllRaw()).find((one) => one.name === name)!.characterDocumentMountPointId!;

/** One thing of every kind that carries tags, all with these. */
async function furnish(tags: string[]): Promise<void> {
  const character = await makeCharacter('Ansel Wray', tags);
  const chat = await repos().chats.create({ title: 'On the Quay', participants: [], tags } as never);
  await repos().connections.create({ name: 'Slow press', provider: 'OPENAI', modelName: 'm', parameters: {}, isDefault: false, isCheap: false, tags } as never);
  await repos().imageProfiles.create({ name: 'Etching', provider: 'OPENAI', modelName: 'i', parameters: {}, isDefault: false, tags } as never);
  await repos().embeddingProfiles.create({ name: 'Index', provider: 'OPENAI', modelName: 'e', isDefault: false, tags } as never);
  await makeTemplate('Dockside', tags);
  await repos().memories.create({
    characterId: character.id, chatId: chat.id, content: 'The tide clock runs slow.', summary: 'A slow clock.',
    keywords: [], tags, importance: 0.5, source: 'AUTO', relatedMemoryIds: [],
  } as never);
}
const KINDS: Array<[table: string, label: string, like: string]> = [
  ['characters', 'name', 'Ansel Wray%'], ['chats', 'title', 'On the Quay%'], ['connection_profiles', 'name', 'Slow press%'],
  ['image_profiles', 'name', 'Etching%'], ['embedding_profiles', 'name', 'Index%'], ['roleplay_templates', 'name', 'Dockside%'],
  ['memories', 'content', 'The tide clock%'],
];
const everyKind = () => Object.fromEntries(KINDS.map(([table, label, like]) => [table, tagsIn(table, label, like)]));
const allTagged = (...names: string[]) => Object.fromEntries(KINDS.map(([table]) => [table, [names, names]]));

describe('a backup imported as new data', () => {
  let zip: string | undefined;
  const backUp = async () => { zip = (await createBackup(SINGLE_USER_ID)).zipPath; return zip; };
  afterEach(() => { if (zip) fs.rmSync(zip, { force: true }); zip = undefined; });

  it('beside the instance it came from: everything stays tagged, with one tag of each name and no warning', async () => {
    const tags = [await makeTag('Harbor'), await makeTag('Night watch')].map((tag) => tag.id);
    await furnish(tags);
    const before = tagRows();

    const summary = await restore(await backUp(), { mode: 'new-account' });

    expect(tagRows()).toEqual(before);
    expect(everyKind()).toEqual(allTagged('Harbor', 'Night watch'));
    expect(summary.warnings.filter((warning) => /tag/i.test(warning))).toEqual([]);
    expect(summary.tags).toBe(0);
  }, 240_000);

  it('maps a tag to the one of its name here, whatever its case or form, and adds the others', async () => {
    const [harbor, cafe, lone] = [await makeTag('Harbor'), await makeTag(CAFE), await makeTag('Lanterns')];
    await furnish([harbor.id, cafe.id, lone.id]);
    const file = await backUp();
    for (const { id } of [harbor, cafe, lone]) removeTag(id);
    await makeTag('HARBOR');
    await makeTag(CAFE_IN_PIECES);

    const summary = await restore(file, { mode: 'new-account' });

    expect(tagNames()).toEqual([CAFE_IN_PIECES, 'HARBOR', 'Lanterns']);
    for (const [table, label, like] of KINDS) expect({ table, tags: tagsIn(table, label, like)[1] }).toEqual({ table, tags: ['HARBOR', CAFE_IN_PIECES, 'Lanterns'] });
    expect(summary.tags).toBe(1);
    expect(summary.warnings.filter((warning) => /tag/i.test(warning))).toEqual([]);
  }, 240_000);

  it('a tag that was renamed here is still the same tag, and keeps its new name', async () => {
    const tag = await makeTag('Harbor');
    await furnish([tag.id]);
    const file = await backUp();
    await repos().tags.update(tag.id, { name: 'Haven' });

    await restore(file, { mode: 'new-account' });

    expect(tagNames()).toEqual(['Haven']);
    expect(everyKind()).toEqual(allTagged('Haven'));
  }, 240_000);

  it('two tags that are one here leave it once on every row, in the place of the first', async () => {
    const [harbor, other, port] = [await makeTag('Harbor'), await makeTag('Night watch'), await makeTag('Port')];
    await furnish([harbor.id, other.id, port.id]);
    await makePicture(await vaultOf('Ansel Wray'), 'quay.bin', [harbor.id, other.id, port.id]);
    const file = await backUp();
    removeTag(port.id);
    await repos().tags.update(harbor.id, { name: 'Port' });

    await restore(file, { mode: 'new-account' });

    for (const [table, label, like] of KINDS) {
      expect({ table, tags: tagIdsIn(table, label, like)[1] }).toEqual({ table, tags: [harbor.id, other.id] });
    }
    expect(pictureTags()[1]).toEqual([harbor.id, other.id]);
  }, 240_000);

  it('two tags of one name in the backup become one', async () => {
    const [first, second] = [await makeTag(CAFE), await makeTag('Spare')];
    rename(second.id, CAFE_IN_PIECES);
    await furnish([first.id, second.id]);
    const file = await backUp();
    removeTag(first.id);
    removeTag(second.id);

    const summary = await restore(file, { mode: 'new-account' });

    expect(tagRows()).toHaveLength(1);
    const [{ id }] = tagRows();
    for (const [table, label, like] of KINDS) expect({ table, tags: tagIdsIn(table, label, like)[1] }).toEqual({ table, tags: [id] });
    expect(summary.warnings.filter((warning) => /tag/i.test(warning))).toEqual([]);
  }, 240_000);

  it('when the tags here cannot be read, it stops before anything is written, and says so', async () => {
    const tag = await makeTag('Harbor');
    await furnish([tag.id]);
    const file = await backUp();
    const everyTable = () => [db(), getRawMountIndexDatabase()!].map((one) => Object.fromEntries(
      (one.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>)
        .map(({ name }) => [name, one.prepare(`SELECT * FROM "${name}"`).all()]),
    ));
    const before = everyTable();

    const { error } = await whileReadsFail(db(), readsEveryTag, () => restore(file, { mode: 'new-account' }));

    expect(error).toMatchObject({ refusal: { status: 503, code: 'TAGS_UNREADABLE' }, message: expect.stringMatching(/tags that are here could not be read.*nothing was imported/i) });
    expect(everyTable()).toEqual(before);
    // The same file goes in when the tags can be read again.
    await restore(file, { mode: 'new-account' });
    expect(everyKind()).toEqual(allTagged('Harbor'));
  }, 240_000);

  it('guard: a restore in place does not ask which tags are here', async () => {
    const tag = await makeTag('Harbor');
    await furnish([tag.id]);
    const file = await backUp();
    const asked = jest.spyOn(repos().tags, 'readEvery');
    try {
      await restore(file, { mode: 'replace' });
      expect(asked).not.toHaveBeenCalled();
      expect(tagIdsIn('characters', 'name', 'Ansel Wray')).toEqual([[tag.id]]);
    } finally {
      asked.mockRestore();
    }
  }, 240_000);

  it('reads the tags here once, however many arrive', async () => {
    db().transaction(() => {
      const add = db().prepare('INSERT INTO tags (id, userId, name, nameLower, quickHide, createdAt, updatedAt) VALUES (?, ?, ?, ?, 0, ?, ?)');
      const now = new Date().toISOString();
      for (let i = 0; i < 3000; i++) add.run(randomUUID(), SINGLE_USER_ID, `Shelf ${i}`, `shelf ${i}`, now, now);
    })();
    const file = await backUp();

    const { hits, result } = await whileReadsFail(db(), readsEveryTag, () => restore(file, { mode: 'new-account' }), -1);

    expect(result!.warnings.filter((warning) => /tag/i.test(warning))).toEqual([]);
    expect(tagRows()).toHaveLength(3000);
    expect(hits).toBe(1);
  }, 240_000);

  it('guard: a restore in place keeps every tag as it was, twins included', async () => {
    const [first, second] = [await makeTag(CAFE), await makeTag('Spare')];
    rename(second.id, CAFE_IN_PIECES);
    await furnish([first.id, second.id]);
    const before = tagRows();
    const file = await backUp();
    removeTag(first.id);

    const summary = await restore(file, { mode: 'replace' });

    expect(tagRows()).toEqual(before);
    expect(everyKind()).toEqual(Object.fromEntries(KINDS.map(([table]) => [table, [[CAFE, CAFE_IN_PIECES]]])));
    expect(summary.tags).toBe(2);
  }, 240_000);
});

describe('a file of tags', () => {
  const fileOfTags = async (...names: string[]) => {
    const made = [];
    for (const name of names) made.push(await makeTag(name, { visualStyle: { emoji: '🔥' }, quickHide: true }));
    const file = fromElsewhere(await exportOf('tags'));
    for (const tag of made) removeTag(tag.id);
    return file;
  };

  it.each(STRATEGIES)('from another instance maps to the tags here (%s)', async (strategy) => {
    const file = await fileOfTags('Harbor', 'Lanterns');
    const here = await makeTag('harbor');

    const result = await bringIn(file, strategy);

    expect(tagNames()).toEqual(['Lanterns', 'harbor']);
    expect(result.warnings).toEqual([]);
    const counts = strategy === 'overwrite' ? { imported: 2, skipped: 0 } : { imported: 1, skipped: 1 };
    expect({ imported: result.imported.tags, skipped: result.skipped.tags }).toEqual(counts);
    // Its look and its quick-hide are the file's only when it is to be overwritten; its name never is.
    const kept = await repos().tags.findById(here.id);
    expect([kept!.name, kept!.visualStyle?.emoji ?? null, kept!.quickHide])
      .toEqual(strategy === 'overwrite' ? ['harbor', '🔥', true] : ['harbor', null, false]);
  }, 240_000);

  it.each(STRATEGIES)('brought back to where it came from: no second tag, and a tag renamed here keeps its name (%s)', async (strategy) => {
    const [tag, gone] = [await makeTag('Harbor'), await makeTag('Lanterns')];
    const file = await exportOf('tags');
    await repos().tags.update(tag.id, { name: 'Haven' });
    removeTag(gone.id);

    const result = await bringIn(file, strategy);

    // A tag that was deleted here is not here: a file of tags brings it back.
    expect(tagNames()).toEqual(['Haven', 'Lanterns']);
    expect(result.warnings).toEqual([]);
  }, 240_000);

  it.each([
    ['case', 'HARBOR', 'Harbor'],
    ['the form of a letter', CAFE, CAFE_IN_PIECES],
    ['spaces around it', ' Harbor ', 'Harbor'],
  ])('a name that differs only in %s is the same name', async (_what, there, here) => {
    const file = await fileOfTags(there);
    await makeTag(here);

    const result = await bringIn(file);

    expect(tagNames()).toEqual([here]);
    expect([result.imported.tags, result.skipped.tags, result.warnings]).toEqual([0, 1, []]);
  }, 240_000);

  it('of two tags here with one name, the one spelled as in the file is taken', async () => {
    const file = await fileOfTags(CAFE_IN_PIECES);
    const [first, second] = [await makeTag(CAFE), await makeTag('Spare')];
    rename(second.id, CAFE_IN_PIECES);

    await bringIn(file, 'overwrite');

    expect((await repos().tags.findById(first.id))!.visualStyle ?? null).toBeNull();
    expect((await repos().tags.findById(second.id))!.visualStyle?.emoji).toBe('🔥');
  }, 240_000);

  it('one name twice in a file makes one tag', async () => {
    const file = await fileOfTags('Harbor', 'Lanterns');
    rowsOf(file, 'tags').find((tag) => tag.name === 'Lanterns')!.name = 'HARBOR';

    const result = await bringIn(file);

    expect(tagRows()).toHaveLength(1);
    expect([result.imported.tags, result.skipped.tags, result.warnings]).toEqual([1, 1, []]);
  }, 240_000);

  it('two tags with an empty name are one tag, and match no other', async () => {
    const file = await fileOfTags('Harbor', 'Lanterns');
    const [first, second] = rowsOf(file, 'tags');
    first.name = '';
    second.name = '   ';
    await makeTag('Harbor');

    const result = await bringIn(file);

    expect(tagNames()).toEqual(['', 'Harbor']);
    expect([result.imported.tags, result.skipped.tags, result.warnings]).toEqual([1, 1, []]);
  }, 240_000);

  it('when the tags here cannot be read, no tag is made and one warning says so', async () => {
    const file = await fileOfTags('Harbor', 'Lanterns');
    await makeTag('Harbor');

    const { result } = await whileReadsFail(db(), readsEveryTag, () => bringIn(file));

    expect(tagNames()).toEqual(['Harbor']);
    expect(result!.warnings).toEqual([expect.stringMatching(UNREAD)]);
    expect(result!.imported.tags).toBe(0);
  }, 240_000);

  it('reads the tags here once, however many arrive', async () => {
    const file = await fileOfTags('Harbor');
    const [sample] = rowsOf(file, 'tags');
    (file.data as unknown as Record<string, unknown>).tags = Array.from({ length: 2000 }, (_, i) => (
      { ...sample, id: randomUUID(), name: `Shelf ${i}`, nameLower: `shelf ${i}` }
    ));
    await makeTag('SHELF 7');

    const { hits, result } = await whileReadsFail(db(), readsEveryTag, () => bringIn(file), -1);

    expect(result!.warnings).toEqual([]);
    expect(tagRows()).toHaveLength(2000);
    expect(hits).toBe(1);
  }, 240_000);

  it('a tag added here while the import runs is used, and not refused', async () => {
    const file = await fileOfTags('Harbor');
    const create = repos().tags.create.bind(repos().tags);
    let added: string | undefined;
    const spy = jest.spyOn(repos().tags, 'create').mockImplementationOnce(async (data, options) => {
      added = (await create({ name: 'harbor', nameLower: 'harbor', quickHide: false } as never)).id;
      return create(data, options);
    });
    try {
      const result = await bringIn(file);
      expect(tagRows().map((tag) => tag.id)).toEqual([added]);
      expect([result.imported.tags, result.skipped.tags, result.warnings]).toEqual([0, 1, []]);
    } finally {
      spy.mockRestore();
    }
  }, 240_000);

  it('the preview says that a tag of that name is here', async () => {
    const file = await fileOfTags('Harbor', 'Lanterns');
    const here = await makeTag('harbor');

    const preview = await previewImport(file);

    const shown = Object.fromEntries(preview.entities.tags!.map((tag) => [tag.name, [tag.exists, tag.matchedExistingId]]));
    expect(shown).toEqual({ Harbor: [true, here.id], Lanterns: [false, undefined] });
    expect(preview.conflictCounts.tags).toBe(1);
  }, 240_000);
});

describe('a file whose rows carry tags', () => {
  const MAKE: Array<[type: string, field: string, table: string, label: string, name: string, make: (tags: string[]) => Promise<{ id: string }>]> = [
    ['characters', 'characters', 'characters', 'name', 'Ansel Wray', (tags) => makeCharacter('Ansel Wray', tags)],
    ['chats', 'chats', 'chats', 'title', 'On the Quay', (tags) => repos().chats.create({ title: 'On the Quay', participants: [], tags } as never)],
    ['roleplay-templates', 'roleplayTemplates', 'roleplay_templates', 'name', 'Dockside', (tags) => makeTemplate('Dockside', tags)],
  ];
  const clear = (table: string, label: string, name: string) => db().prepare(`DELETE FROM ${table} WHERE "${label}" = ?`).run(name);

  describe.each(MAKE)('%s', (type, field, table, label, name, make) => {
    /** A file of one row with the tags Harbor and Lanterns, written by another instance. */
    async function foreignFile(): Promise<File> {
      const tags = [await makeTag('Harbor'), await makeTag('Lanterns')];
      const row = await make(tags.map((tag) => tag.id));
      const file = fromElsewhere(await exportOf(type, row.id));
      clear(table, label, name);
      for (const tag of tags) removeTag(tag.id);
      return file;
    }

    it('from another instance brings its tags by name', async () => {
      const file = await foreignFile();
      await makeTag('HARBOR');

      const result = await bringIn(file);

      expect(tagNames()).toEqual(['HARBOR', 'Lanterns']);
      expect(tagsIn(table, label, name)).toEqual([['HARBOR', 'Lanterns']]);
      expect(result.warnings).toEqual([]);
      expect(result.imported.tags).toBe(1);
    }, 240_000);

    it('written before `_tags`, it brings them when every tag has its name', async () => {
      const file = await foreignFile();
      const [row] = rowsOf(file, field);
      delete row._tags;
      expect(row._tagNames).toEqual(['Harbor', 'Lanterns']);

      await bringIn(file);

      expect(tagsIn(table, label, name)).toEqual([['Harbor', 'Lanterns']]);
    }, 240_000);

    it('written before `_tags` and with a name missing, it adds no tag and says nothing', async () => {
      const file = await foreignFile();
      const [row] = rowsOf(file, field);
      delete row._tags;
      row._tagNames = ['Lanterns'];

      const result = await bringIn(file);

      expect(tagNames()).toEqual([]);
      expect(tagsIn(table, label, name)).toHaveLength(1);
      expect(result.warnings).toEqual([]);
      expect(result.success).toBe(true);
    }, 240_000);

    it('two tags that are one here leave it once, in the place of the first', async () => {
      const [harbor, other, port] = [await makeTag('Harbor'), await makeTag('Night watch'), await makeTag('Port')];
      const row = await make([harbor.id, other.id, port.id]);
      const file = await exportOf(type, row.id);
      removeTag(port.id);
      await repos().tags.update(harbor.id, { name: 'Port' });

      await bringIn(file, 'duplicate');

      expect(tagIdsIn(table, label, `${name}%`)[1]).toEqual([harbor.id, other.id]);
    }, 240_000);

    it('when the tags here cannot be read, a row that is overwritten keeps the tags it has', async () => {
      const [harbor, other] = [await makeTag('Harbor'), await makeTag('Lanterns')];
      const row = await make([harbor.id, other.id]);
      const file = await exportOf(type, row.id);
      db().prepare(`UPDATE ${table} SET tags = ? WHERE id = ?`).run(JSON.stringify([other.id]), row.id);

      const { result } = await whileReadsFail(db(), readsEveryTag, () => bringIn(file, 'overwrite'));

      expect(result!.imported[field as 'chats']).toBe(1);
      expect(tagIdsIn(table, label, name)).toEqual([[other.id]]);
      expect(result!.warnings).toEqual([expect.stringMatching(UNREAD)]);
    }, 240_000);

    it('what is no name, or is no tag of the row, makes no tag', async () => {
      const file = await foreignFile();
      const [row] = rowsOf(file, field);
      row._tags = [{ id: row.tags[0], name: '  ' }, { id: row.tags[1] }, null, 'Harbor', { id: randomUUID(), name: 'Stray' }];

      const result = await bringIn(file);

      expect(tagNames()).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.imported[field as 'chats']).toBe(1);
    }, 240_000);

    it('when the tags here cannot be read, the row comes in, no tag is made and one warning says so', async () => {
      const file = await foreignFile();
      await makeTag('Harbor');

      const { result } = await whileReadsFail(db(), readsEveryTag, () => bringIn(file));

      expect(tagNames()).toEqual(['Harbor']);
      expect(tagIdsIn(table, label, name)).toEqual([[]]);
      expect(result!.warnings[0]).toMatch(/without their tags/);
      expect(result!.warnings).toEqual([expect.stringMatching(UNREAD)]);
    }, 240_000);

    it('a tag deleted here comes back with a row that is written, and not for one that Skip keeps', async () => {
      const [tag, other] = [await makeTag('Harbor'), await makeTag('Lanterns')];
      const row = await make([tag.id, other.id]);
      const file = await exportOf(type, row.id);
      removeTag(tag.id);
      db().prepare(`UPDATE ${table} SET tags = ? WHERE id = ?`).run(JSON.stringify([other.id]), row.id);

      await bringIn(file, 'skip');
      expect(tagNames()).toEqual(['Lanterns']);
      expect(tagsIn(table, label, name)).toEqual([['Lanterns']]);

      await bringIn(file, 'overwrite');
      expect(tagNames()).toEqual(['Harbor', 'Lanterns']);
      expect(tagsIn(table, label, name)).toEqual([['Harbor', 'Lanterns']]);

      await bringIn(file, 'duplicate');
      expect(tagNames()).toEqual(['Harbor', 'Lanterns']);
      expect(tagsIn(table, label, `${name}%`)).toEqual([['Harbor', 'Lanterns'], ['Harbor', 'Lanterns']]);
    }, 240_000);

    it('is as the published schema says, and so is a file without `_tags`', async () => {
      const file = await foreignFile();
      const schema = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public/schemas/qtap-export.schema.json'), 'utf8'));
      const ajv = new Ajv2020({ strict: false, allErrors: true });
      addFormats(ajv);
      const [row] = rowsOf(file, field);
      expect(row._tags).toEqual([{ id: row.tags[0], name: 'Harbor' }, { id: row.tags[1], name: 'Lanterns' }]);
      const validate = ajv.compile(schema);
      const without = copyOf(file);
      delete rowsOf(without, field)[0]._tags;
      const misshapen = copyOf(file);
      rowsOf(misshapen, field)[0]._tags = [{ id: row.tags[0] }];

      // The schema has its own quarrels with rows as small as these; what is asked here is the tags.
      const refusedForTags = (said: File) => {
        validate(said);
        return (validate.errors ?? []).filter((error) => /tag/i.test(`${error.instancePath} ${JSON.stringify(error.params)}`)).length;
      };
      expect([refusedForTags(file), refusedForTags(without)]).toEqual([0, 0]);
      expect(refusedForTags(misshapen)).toBeGreaterThan(0);
    }, 240_000);
  });

  it("a character's memories follow its tags", async () => {
    const tag = await makeTag('Harbor');
    await furnish([tag.id]);
    const { id } = (await repos().characters.findAllRaw()).find((one) => one.name === 'Ansel Wray')!;
    const file = fromElsewhere(await exportOf('characters', id));
    removeTag(tag.id);

    await bringIn(file, 'duplicate');

    expect(tagsIn('memories', 'content', 'The tide clock%')).toEqual([['?'], ['Harbor']]);
  }, 240_000);

  it("a character's memories and pictures have a tag once, and none when the tags here cannot be read", async () => {
    const [harbor, port] = [await makeTag('Harbor'), await makeTag('Port')];
    await furnish([harbor.id, port.id]);
    const vault = await vaultOf('Ansel Wray');
    await makePicture(vault, 'quay.bin', [harbor.id, port.id]);
    const { id } = (await repos().characters.findAllRaw()).find((one) => one.name === 'Ansel Wray')!;
    const file = await exportOf('characters', id);
    removeTag(port.id);
    await repos().tags.update(harbor.id, { name: 'Port' });

    await bringIn(file, 'duplicate');
    expect(tagIdsIn('memories', 'content', 'The tide clock%')[1]).toEqual([harbor.id]);
    expect(pictureTags()[1]).toEqual([harbor.id]);

    await whileReadsFail(db(), readsEveryTag, () => bringIn(file, 'duplicate'));
    expect(tagIdsIn('memories', 'content', 'The tide clock%')[2]).toEqual([]);
    expect(pictureTags()[2]).toEqual([]);
  }, 240_000);

  it('a file of pictures, in both its shapes, has a tag once', async () => {
    const [harbor, port] = [await makeTag('Harbor'), await makeTag('Port')];
    const tags = [harbor.id, port.id];
    const file = await exportOf('tags');
    const picture = { dataBase64: Buffer.from('a quay').toString('base64'), mimeType: 'application/octet-stream', size: 6, createdAt: harbor.createdAt, updatedAt: harbor.createdAt };
    Object.assign(file.data, {
      libraryFiles: [{ ...picture, id: randomUUID(), fileName: 'quay.bin', originalFileName: 'quay.bin', originalMimeType: null, fileType: 'blob', sha256: '', description: '', folder: '', storeKind: 'uploads', projectId: null, meta: { category: 'IMAGE', source: 'UPLOADED', tags }, subjects: [] }],
      files: [{ ...picture, dataBase64: Buffer.from('a pier').toString('base64'), id: randomUUID(), originalFilename: 'pier.bin', category: 'IMAGE', source: 'UPLOADED', tags, linkedTo: [] }],
    });
    removeTag(port.id);
    await repos().tags.update(harbor.id, { name: 'Port' });

    const result = await bringIn(file);

    expect(result.warnings).toEqual([]);
    expect(pictureTags()).toEqual([[harbor.id], [harbor.id]]);
  }, 240_000);

  it('profiles in one file with the tags have a tag once', async () => {
    const [harbor, port] = [await makeTag('Harbor'), await makeTag('Port')];
    await furnish([harbor.id, port.id]);
    const file = await exportOf('tags');
    for (const type of ['connection-profiles', 'image-profiles', 'embedding-profiles']) Object.assign(file.data, (await exportOf(type)).data);
    removeTag(port.id);
    await repos().tags.update(harbor.id, { name: 'Port' });

    await bringIn(file, 'duplicate');

    for (const [table, label, like] of KINDS.slice(2, 5)) {
      expect({ table, tags: tagIdsIn(table, label, like)[1] }).toEqual({ table, tags: [harbor.id] });
    }
  }, 240_000);

  it('guard: a woken character has the tags it had, and a tag deleted meanwhile stays away', async () => {
    const [tag, gone] = [await makeTag('Harbor'), await makeTag('Lanterns')];
    const { id } = await makeCharacter('Ansel Wray', [tag.id, gone.id]);
    await archiveCharacter(SINGLE_USER_ID, id);
    await repos().characters.removeTagFromAll(gone.id);
    removeTag(gone.id);

    const { rehydrated, warnings } = await rehydrateCharacter(SINGLE_USER_ID, id);

    expect([rehydrated, warnings]).toEqual([true, []]);
    expect(tagsIn('characters', 'name', 'Ansel Wray')).toEqual([['Harbor']]);
    expect(tagNames()).toEqual(['Harbor']);
  }, 240_000);

  it('when the tags here cannot be read, a prompt template that is overwritten keeps the tags it has', async () => {
    const [harbor, other] = [await makeTag('Harbor'), await makeTag('Lanterns')];
    const template = await repos().promptTemplates.create({
      name: 'Quay Notes', content: 'Write of the quay.', description: null, category: null, modelHint: null, isBuiltIn: false, tags: [harbor.id, other.id],
    } as never);
    const file = await exportOf('prompt-templates', template.id);
    db().prepare('UPDATE prompt_templates SET tags = ?, content = ? WHERE id = ?').run(JSON.stringify([other.id]), 'Changed here.', template.id);

    const { result } = await whileReadsFail(db(), readsEveryTag, () => bringIn(file, 'overwrite'));

    expect(result!.imported.promptTemplates).toBe(1);
    expect(tagIdsIn('prompt_templates', 'name', 'Quay Notes')).toEqual([[other.id]]);
    // The rest of the file is still taken: only the tags are left as they were.
    expect((db().prepare('SELECT content FROM prompt_templates WHERE id = ?').get(template.id) as { content: string }).content).toBe('Write of the quay.');
    expect(result!.warnings).toEqual([expect.stringMatching(UNREAD)]);
  }, 240_000);
});

describe('the name of a tag is compared in one way', () => {
  it.each([['HARBOR', 'Harbor'], [' Harbor ', 'Harbor'], [CAFE_IN_PIECES, CAFE], [CAFE, CAFE_IN_PIECES]])('%j finds %j', async (asked, here) => {
    const tag = await makeTag(here);
    expect((await repos().tags.findByName(asked))?.id).toBe(tag.id);
    expect((await repos().tags.findOrCreateByName(asked)).id).toBe(tag.id);

    const answer = await createTagRoute(new Request('http://localhost:3000/api/v1/tags', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: asked }),
    }));

    expect([answer.status, (await answer.json()).tag.id]).toEqual([200, tag.id]);
    expect(tagNames()).toEqual([here]);
  }, 240_000);

  it('a tag is not made when it could not be asked whether the name is here', async () => {
    await makeTag('Harbor');
    const { error } = await whileReadsFail(db(), readsEveryTag, () => repos().tags.findOrCreateByName('Lanterns'));
    expect(error).toMatchObject({ code: 'READ_FAILED' });
    expect(tagNames()).toEqual(['Harbor']);
  }, 240_000);

  describe('two tags from before the rule whose names are now one', () => {
    const put = async (id: string, body: unknown) => {
      const answer = await updateTagRoute(new Request(`http://localhost:3000/api/v1/tags/${id}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ id }) });
      return { status: answer.status, body: await answer.json() };
    };

    it.each([
      ['the form of a letter', CAFE, CAFE_IN_PIECES, 'CAFE\u0301'],
      ['a space', 'Harbor', 'Harbor ', 'HARBOR '],
    ])('%s apart: each can be edited, and neither takes the name of the other', async (_what, one, other, louder) => {
      const first = await makeTag(one);
      const second = await makeTag('Spare');
      rename(second.id, other);

      expect((await put(second.id, { name: other })).status).toBe(200);
      expect(await put(second.id, { visualStyle: { emoji: '🔥' } })).toMatchObject({ status: 200, body: { tag: { name: other } } });
      expect(await put(second.id, { name: louder })).toMatchObject({ status: 200, body: { tag: { name: louder } } });
      expect(await put(second.id, { name: one })).toMatchObject({ status: 400, body: { error: 'A tag with this name already exists' } });
      expect((await repos().tags.findById(first.id))!.name).toBe(one);
      expect((await repos().tags.findById(second.id))!.name).toBe(louder);
    }, 240_000);

    it('a name that is taken while the change is made is refused the same way', async () => {
      const [first, second] = [await makeTag('Harbor'), await makeTag('Spare')];
      const spy = jest.spyOn(repos().tags, 'findByName').mockResolvedValueOnce(null);
      try {
        expect(await put(second.id, { name: 'harbor' })).toMatchObject({ status: 400, body: { error: 'A tag with this name already exists' } });
      } finally {
        spy.mockRestore();
      }
      expect([first.name, (await repos().tags.findById(second.id))!.name]).toEqual(['Harbor', 'Spare']);
    }, 240_000);
  });

  it('the search of the tags compares in the same way', async () => {
    await makeTag(`${CAFE_IN_PIECES} society`);
    const answer = await listTagsRoute(new Request(`http://localhost:3000/api/v1/tags?search=${encodeURIComponent(' CAF\u00c9 ')}`));
    expect((await answer.json()).tags).toHaveLength(1);
  }, 240_000);
});
