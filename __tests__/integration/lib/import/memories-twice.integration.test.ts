/**
 * Importing a file twice adds no memory twice (refactor 5.1, S14.P8).
 *
 * Under Skip and Overwrite a memory that its character already holds is left
 * exactly as it is: known by its id or, when an older version brought it in
 * under another id, by its text. Duplicate gives the copy all of them.
 */

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { getRepositories } from '@/lib/repositories/factory';

type Strategy = 'skip' | 'overwrite' | 'duplicate';
type FileMemory = Record<string, unknown> & { id: string; content: string };
type File = Awaited<ReturnType<typeof exportOf>>;
type Row = Record<string, unknown> & { id: string; content: string };

const SAID = '2025-03-04T05:06:07.000Z';
const LINE = '5d0c9a52-7c1e-4b57-9a43-1f2e3d4c5b6a';
const UNCHECKED = /could not check which of them are already here/;

let instance: RealInstance | undefined;
const db = () => getRawDatabase()!;
const repos = () => getRepositories();

async function exportOf(id: string) {
  return assembleExportFromStream((async function* () {
    const selection = { type: 'characters', scope: 'selected', selectedIds: [id], includeMemories: true } as const;
    for await (const record of streamExportRecords(selection as never)) yield JSON.parse(JSON.stringify(record));
  })() as never);
}

const memoriesIn = (file: File) => (file.data as unknown as { memories: FileMemory[] }).memories;
const named = (file: File, content: string) => memoriesIn(file).find((memory) => memory.content === content)!;
const copyOf = (file: File): File => JSON.parse(JSON.stringify(file));

/** A file from another instance: a character with these memories, none of whose ids is here. */
async function fileFromElsewhere(name: string, contents: readonly string[]): Promise<File> {
  const source = await repos().characters.create({ name: `${name} at home` } as never);
  for (const content of contents) {
    await repos().memories.create({
      characterId: source.id, content, summary: `In short: ${content}`, keywords: [], tags: [], importance: 0.5,
      source: 'AUTO', relatedMemoryIds: [], occurredAt: SAID, sourceMessageId: LINE,
    } as never, { createdAt: SAID, updatedAt: SAID });
  }
  const ids = new Map<string, string>([[LINE, LINE]]);
  const elsewhere = JSON.stringify(await exportOf(source.id))
    .replaceAll(`${name} at home`, name)
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => {
      if (!ids.has(id)) ids.set(id, randomUUID());
      return ids.get(id)!;
    });
  return JSON.parse(elsewhere);
}

const bringIn = (file: File, conflictStrategy: Strategy, more: Record<string, unknown> = {}) =>
  executeImport(SINGLE_USER_ID, copyOf(file), {
    conflictStrategy, includeMemories: true, includeRelatedEntities: false, dates: 'kept', ...more,
  } as never);

/** Import a file for the first time; answers the character it made. */
async function firstImport(file: File): Promise<string> {
  const result = await bringIn(file, 'skip');
  expect(result.success).toBe(true);
  expect(result.imported.memories).toBe(memoriesIn(file).length);
  return result.importedCharacterIds[0];
}

/** Every column of every memory of a character. */
const heldBy = (characterId: string) =>
  db().prepare('SELECT * FROM memories WHERE characterId = ? ORDER BY content, id').all(characterId) as Row[];
const contentsOf = (characterId: string) => heldBy(characterId).map((row) => row.content);

/** What a version before 5.1 left: every memory under an id that is not the file's. */
function giveOtherIds(characterId: string): void {
  for (const { id } of heldBy(characterId)) db().prepare('UPDATE memories SET id = ? WHERE id = ?').run(randomUUID(), id);
}

beforeAll(async () => { instance = await startRealInstance('memories-twice', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

describe.each(['skip', 'overwrite'] as const)('a characters file imported again under %s', (strategy) => {
  it('adds nothing, and counts what is already here as skipped', async () => {
    const file = await fileFromElsewhere(`Linnet Corrigan ${strategy}`, ['a. Keeps the ferry bell.', 'b. Dislikes oysters.']);
    const linnet = await firstImport(file);
    const before = heldBy(linnet);
    expect(before.map((row) => row.id).sort()).toEqual(memoriesIn(file).map((memory) => memory.id).sort());

    const again = await bringIn(file, strategy);
    expect(again).toMatchObject({ success: true, imported: { memories: 0 }, skipped: { memories: 2 } });
    expect(heldBy(linnet)).toEqual(before);
  });

  it('leaves an edited memory as it was edited, its vector and dates too', async () => {
    const file = await fileFromElsewhere(`Hester Quay ${strategy}`, ['a. Paints at dawn.', 'b. Owes Tobias a hat.']);
    const hester = await firstImport(file);
    db().prepare(`UPDATE memories SET content = ?, summary = ?, importance = ?, keywords = ?, chatId = NULL, tier = 'cold',
      occurredAt = NULL, embedding = ?, updatedAt = ? WHERE id = ?`)
      .run('b. Gave Tobias the hat.', 'The hat is paid.', 0.9, '["hat"]', Buffer.from(new Float32Array([0.6, 0.8]).buffer),
        '2026-05-06T07:08:09.000Z', named(file, 'b. Owes Tobias a hat.').id);
    const before = heldBy(hester);

    const again = await bringIn(file, strategy);
    expect(again.imported.memories).toBe(0);
    expect(heldBy(hester)).toEqual(before);
  });

  it('adds the one memory that is new in the file, and points its links at what is here', async () => {
    const older = await fileFromElsewhere(`Jory Pascoe ${strategy}`, ['a. Mends clocks.', 'b. Sings flat.']);
    const jory = await firstImport(older);
    giveOtherIds(jory);
    const before = heldBy(jory);
    const newer = copyOf(older);
    const fresh: FileMemory = { ...named(newer, 'a. Mends clocks.'), id: randomUUID(), content: 'c. Mended the town clock.' };
    fresh.relatedMemoryIds = [named(newer, 'a. Mends clocks.').id];
    memoriesIn(newer).push(fresh);

    const again = await bringIn(newer, strategy);
    expect(again).toMatchObject({ imported: { memories: 1 }, skipped: { memories: 2 } });
    const after = heldBy(jory);
    expect(after.slice(0, 2)).toEqual(before);
    expect(after).toHaveLength(3);
    expect(after[2]).toMatchObject({ id: fresh.id, content: 'c. Mended the town clock.', relatedMemoryIds: JSON.stringify([before[0].id]) });
  });

  it('knows by its text a memory that is here under another id', async () => {
    const file = await fileFromElsewhere(`Merrin Oake ${strategy}`, ['a. Fears geese.', 'b. Reads the tide.']);
    const merrin = await firstImport(file);
    giveOtherIds(merrin);
    const before = heldBy(merrin);
    // The same moment, written in another way.
    named(file, 'b. Reads the tide.').occurredAt = '2025-03-04T05:06:07Z';

    const again = await bringIn(file, strategy);
    expect(again).toMatchObject({ imported: { memories: 0 }, skipped: { memories: 2 } });
    expect(heldBy(merrin)).toEqual(before);
  });
});

it.each([
  ['content', 'a. Fears swans.'],
  ['content', 'a.  Fears geese.'],
  ['content', 'A. fears geese.'],
  ['summary', 'In short: geese.'],
  ['sourceMessageId', '6e1dab63-8d2f-4c68-8b54-2a3f4e5d6c7b'],
  ['occurredAt', '2025-03-05T05:06:07.000Z'],
])('a memory under another id whose %s is not the same is another memory (%s)', async (field, value) => {
  const file = await fileFromElsewhere(`Petroc Lunn ${randomUUID()}`, ['a. Fears geese.', 'b. Reads the tide.']);
  const petroc = await firstImport(file);
  giveOtherIds(petroc);
  named(file, 'a. Fears geese.')[field] = value;

  const again = await bringIn(file, 'skip');
  expect(again).toMatchObject({ imported: { memories: 1 }, skipped: { memories: 1 } });
  expect(heldBy(petroc)).toHaveLength(3);
});

it('two equal memories in one file both arrive, once', async () => {
  const file = await fileFromElsewhere('Isolde Farthing', ['a. Counts the gulls.', 'a. Counts the gulls.']);
  const isolde = await firstImport(file);
  expect(heldBy(isolde)).toHaveLength(2);

  expect((await bringIn(file, 'skip')).imported.memories).toBe(0);
  giveOtherIds(isolde);
  expect((await bringIn(file, 'skip')).imported.memories).toBe(0);
  expect(heldBy(isolde)).toHaveLength(2);
});

it('under Duplicate the copy gets all of them, under new ids, and the original keeps its own', async () => {
  const file = await fileFromElsewhere('Cador Wick', ['a. Trusts nobody.', 'b. Trusts the dog.']);
  const cador = await firstImport(file);
  const before = heldBy(cador);

  const result = await bringIn(file, 'duplicate');
  expect(result).toMatchObject({ imported: { memories: 2 }, skipped: { memories: 0 } });
  const [copy] = result.importedCharacterIds;
  expect(copy).not.toBe(cador);
  expect(contentsOf(copy)).toEqual(['a. Trusts nobody.', 'b. Trusts the dog.']);
  const fileIds = memoriesIn(file).map((memory) => memory.id);
  expect(heldBy(copy).filter((row) => fileIds.includes(row.id))).toEqual([]);
  expect(heldBy(cador)).toEqual(before);
});

it('a memory whose id another character holds arrives under a new one, and is known the next time', async () => {
  const file = await fileFromElsewhere('Ysella Brand', ['a. Hides the key.', 'b. Forgets where.']);
  const taken = named(file, 'a. Hides the key.').id;
  const other = await repos().characters.create({ name: 'Denzil Roe' } as never);
  await repos().memories.create({
    characterId: other.id, content: 'a. Hides the key.', summary: 'In short: a. Hides the key.', keywords: [], tags: [],
    importance: 0.5, source: 'AUTO', relatedMemoryIds: [], occurredAt: SAID, sourceMessageId: LINE,
  } as never, { id: taken });

  const ysella = await firstImport(file);
  expect(contentsOf(ysella)).toEqual(['a. Hides the key.', 'b. Forgets where.']);
  expect(heldBy(ysella)[0].id).not.toBe(taken);
  expect(heldBy(other.id).map((row) => row.id)).toEqual([taken]);

  expect((await bringIn(file, 'skip')).imported.memories).toBe(0);
  expect(heldBy(ysella)).toHaveLength(2);
});

it('a memory whose id in the file is no id arrives all the same, and is known the next time', async () => {
  const file = await fileFromElsewhere('Wilmot Teague', ['a. Bakes on Fridays.']);
  memoriesIn(file)[0].id = 'memory-1';
  const wilmot = await firstImport(file);

  expect((await bringIn(file, 'skip')).imported.memories).toBe(0);
  expect(contentsOf(wilmot)).toEqual(['a. Bakes on Fridays.']);
});

it.each(['the same ids', 'other ids'])('memories that are about to be retired do not count as here (held under %s)', async (ids) => {
  const file = await fileFromElsewhere(`Morwenna Hale, ${ids}`, ['a. Guards the well.', 'b. Names the stars.', 'c. Lost a boot.']);
  const morwenna = await firstImport(file);
  if (ids === 'other ids') giveOtherIds(morwenna);
  const old = heldBy(morwenna);
  const retiring = new Set(old.slice(0, 2).map((row) => row.id));

  const result = await bringIn(file, 'skip', { retiring });
  expect(result).toMatchObject({ imported: { memories: 2 }, skipped: { memories: 1 } });
  const after = heldBy(morwenna);
  for (const row of old) expect(after).toContainEqual(row);
  const arrived = after.filter((row) => !old.some(({ id }) => id === row.id));
  expect(arrived.map((row) => row.content)).toEqual(['a. Guards the well.', 'b. Names the stars.']);
});

it.each([
  ['whose ids are here', /\bFROM\s+"?memories"?/i, false],
  ['what the character holds', /(?=[\s\S]*\bcontent\b)[\s\S]*\bFROM\s+"?memories"?/i, true],
])('adds no memory when it cannot read %s, and says so once', async (_what, reads, otherIds) => {
  const file = await fileFromElsewhere(`Austell Pym ${otherIds}`, ['a. Waters the ferns.', 'b. Sleeps badly.']);
  const austell = await firstImport(file);
  if (otherIds) giveOtherIds(austell);
  const before = heldBy(austell);

  const { result, error, hits } = await whileReadsFail(db(), (sql) => reads.test(sql), () => bringIn(file, 'skip'));
  expect(error).toBeUndefined();
  expect(heldBy(austell)).toEqual(before);
  expect(hits).toBeGreaterThan(0);
  expect(result).toMatchObject({ success: true, imported: { memories: 0 }, skipped: { memories: 2 } });
  expect(result!.warnings.filter((warning) => UNCHECKED.test(warning))).toHaveLength(1);
});

it('asks for many memories together, not one by one', async () => {
  const file = await fileFromElsewhere('Tamblyn Rusk', Array.from({ length: 60 }, (_, n) => `Shelf ${n} holds jars.`));
  const tamblyn = await firstImport(file);
  const isRead = (sql: string) => /\bFROM\s+"?memories"?/i.test(sql);
  const count = async () => {
    let reads = 0;
    const { result } = await whileReadsFail(db(), (sql) => { if (isRead(sql)) reads += 1; return false; }, () => bringIn(file, 'skip'));
    expect(result!.imported.memories).toBe(0);
    return reads;
  };

  expect(await count()).toBeLessThanOrEqual(3);
  giveOtherIds(tamblyn);
  expect(await count()).toBeLessThanOrEqual(5);
});

describe.each(['skip', 'overwrite'] as const)('an archived character imported again under %s', (strategy) => {
  async function archivedWithEdit(name: string) {
    const character = await repos().characters.create({ name } as never);
    const first = await repos().memories.create({
      characterId: character.id, content: 'a. Keeps the tide table.', summary: 'In short: a. Keeps the tide table.',
      keywords: [], tags: [], importance: 0.5, source: 'AUTO', relatedMemoryIds: [], occurredAt: SAID, sourceMessageId: LINE,
    } as never, { createdAt: SAID, updatedAt: SAID });
    const second = await repos().memories.create({
      characterId: character.id, content: 'b. Owes Gareth a lantern.', summary: 'In short: b. Owes Gareth a lantern.',
      keywords: [], tags: [], importance: 0.5, source: 'AUTO', relatedMemoryIds: [], occurredAt: SAID, sourceMessageId: LINE,
    } as never, { createdAt: SAID, updatedAt: SAID });
    const file = await exportOf(character.id);
    db().prepare('UPDATE memories SET content = ? WHERE id = ?').run('b. Returned Gareth the lantern.', second.id);
    const archived = await archiveCharacter(SINGLE_USER_ID, character.id);
    expect(archived.pruneComplete).toBe(true);
    return { characterId: character.id, name, ids: [first.id, second.id], file };
  }

  it('leaves the memories of an archived character alone, and says so', async () => {
    const { characterId, name, file } = await archivedWithEdit(`Bramwell Cove ${strategy}`);

    const result = await bringIn(file, strategy);
    expect(result).toMatchObject({ success: true, imported: { memories: 0 }, skipped: { memories: 2 } });
    expect(heldBy(characterId)).toEqual([]);
    const archivedWarnings = result.warnings.filter(
      (warning) => warning.includes(name) && /memories/i.test(warning) && /archived/i.test(warning)
    );
    expect(archivedWarnings).toHaveLength(1);
  });

  it('an archived character wakes with the memory as it was edited', async () => {
    const { characterId, ids, file } = await archivedWithEdit(`Tamsin Perran ${strategy}`);

    await bringIn(file, strategy);
    const woke = await rehydrateCharacter(SINGLE_USER_ID, characterId);
    expect(woke.rehydrated).toBe(true);
    expect(
      woke.warnings.filter((warning) => /memor/i.test(warning) && !/no default embedding profile/i.test(warning))
    ).toEqual([]);
    const after = heldBy(characterId);
    expect(after).toHaveLength(2);
    expect(after.map((row) => row.id)).toEqual(ids);
    expect(after.map((row) => row.content)).toEqual(['a. Keeps the tide table.', 'b. Returned Gareth the lantern.']);
  });
});
