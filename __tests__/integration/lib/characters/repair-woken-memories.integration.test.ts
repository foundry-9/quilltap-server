/**
 * Memories that a wake stripped before 5.1 get their chat, project, subject and
 * dates back from the archive bundle, which stays on disk (refactor 5.1,
 * S14.P28, L316). A real instance and real bundles.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// A memory that is restored is queued for its vector: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

jest.mock('@/lib/realtime/bus', () => ({ ...jest.requireActual('@/lib/realtime/bus'), publishRealtime: jest.fn() }));

// Real, but a test can make one write fail, or one round of files never end.
jest.mock('@/lib/mount-index/database-store', () => {
  const real = jest.requireActual('@/lib/mount-index/database-store');
  return { ...real, writeDatabaseDocument: jest.fn(real.writeDatabaseDocument) };
});
jest.mock('@/lib/file-storage/commonplace-digest-vault-bridge', () => {
  const real = jest.requireActual('@/lib/file-storage/commonplace-digest-vault-bridge');
  return { ...real, writeCommonplaceDigestsToVault: jest.fn(real.writeCommonplaceDigestsToVault) };
});

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { archiveBundlePath, archiveSidecarPath, deleteArchiveBundle } from '@/lib/characters/archive-bundles';
import { archiveCharacter, rehydrateCharacter, repairWokenMemories } from '@/lib/characters/archive-service';
import { runWokenMemoryRepair } from '@/lib/characters/woken-memory-marker';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { deleteInstanceSettingSync, readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { embeddedMemoryHash } from '@/lib/database/embedded-text-hash';
import { memoryIndex } from '@/lib/memory/index-store';
import { owedCommonplaceFiles } from '@/lib/memory/commonplace-owed';
import { getOrComputeFrozenArchive } from '@/lib/memory/recall/archive';
import { writeCommonplaceDigestsToVault } from '@/lib/file-storage/commonplace-digest-vault-bridge';
import { readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { publishRealtime } from '@/lib/realtime/bus';
import { repairWokenMemoriesOnce } from '@/lib/startup/repair-woken-memories';
import { rewriteCommonplaceMirrorsOnce } from '@/lib/startup/rewrite-commonplace-mirrors';

const FLAG = 'woken_memories_repaired_v1';
const MIRRORS = 'commonplace_mirrors_rewritten_v2';
const CREATED = '2025-03-04T05:06:07.000Z';
const UPDATED = '2025-08-09T10:11:12.000Z';
const WOKEN = '2026-02-03T04:05:06.000Z';
const EDITED = '2026-03-04T05:06:07.000Z';

let instance: RealInstance | undefined;
const repos = () => getRepositories();
const db = () => getRawDatabase()!;

const makeCharacter = async (name: string) =>
  (await repos().characters.create({ name, description: 'Keeps the lamps.' } as never)).id;

async function makePlace(characterId: string) {
  const project = await repos().projects.create({ name: `The Lighthouse ${characterId.slice(0, 8)}` } as never);
  const chat = await repos().chats.create({
    title: 'The long watch',
    projectId: project.id,
    participants: [{
      id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 0,
      isActive: true, status: 'active', createdAt: CREATED, updatedAt: CREATED,
    }],
  } as never);
  return { chatId: chat.id, projectId: project.id };
}

const makeMemory = async (characterId: string, content: string, fields: Record<string, unknown> = {}) =>
  (await repos().memories.create(
    { characterId, content, summary: content, keywords: [], tags: [], importance: 0.5, source: 'AUTO', relatedMemoryIds: [], ...fields } as never,
    { createdAt: CREATED, updatedAt: UPDATED },
  )).id;

const rowsOf = (characterId: string) =>
  db().prepare('SELECT * FROM memories WHERE characterId = ? ORDER BY content').all(characterId) as Array<Record<string, unknown>>;

/** What a wake did to every memory before 5.1. */
const stripAsBefore = (characterId: string, at: string = WOKEN) =>
  db().prepare('UPDATE memories SET chatId = NULL, projectId = NULL, aboutCharacterId = NULL, createdAt = ?, updatedAt = ? WHERE characterId = ?')
    .run(at, at, characterId);

/** Waits for the repair that a wake leaves running behind its answer. */
const wakesRepairEnded = () => runWokenMemoryRepair(async () => null);

/** Archive and wake, as a version before 5.1 did. Answers the bundle's id. */
async function archiveAndWake(characterId: string, at?: string): Promise<string> {
  const { archiveFileId } = await archiveCharacter(SINGLE_USER_ID, characterId);
  await rehydrateCharacter(SINGLE_USER_ID, characterId);
  await wakesRepairEnded();
  stripAsBefore(characterId, at);
  return archiveFileId!;
}

async function waitFor(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
}

beforeAll(async () => { instance = await startRealInstance('repair-woken-memories'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('L316: gives a stripped memory its chat, project, subject and dates back, and changes nothing the second time', async () => {
  const wren = await makeCharacter('Wren Talloway');
  const away = await makeCharacter('Osric Pennyfeather');
  const place = await makePlace(wren);
  await makeMemory(wren, 'a. The lamp went out at two.', { ...place, aboutCharacterId: away });
  await makeMemory(wren, 'b. Likes the fog.');
  const before = rowsOf(wren);
  await archiveAndWake(wren);
  expect(rowsOf(wren)).not.toEqual(before);

  expect(await repairWokenMemories()).toMatchObject({ repaired: 2, unreadable: 0, failed: 0 });
  expect(rowsOf(wren)).toEqual(before);
  expect(await repairWokenMemories()).toMatchObject({ repaired: 0, failed: 0 });
  expect(rowsOf(wren)).toEqual(before);
});

it('L316: leaves an edited text its date, a filled field its value, a vector and a memory made since', async () => {
  const sable = await makeCharacter('Sable Fenwick');
  const other = await makeCharacter('Dorcas Finch');
  const place = await makePlace(sable);
  const elsewhere = await makePlace(other);
  const edited = await makeMemory(sable, 'a. Salts the steps.', { ...place, aboutCharacterId: other });
  const vectored = await makeMemory(sable, 'b. Hums.', place);
  await archiveAndWake(sable);
  db().prepare('UPDATE memories SET content = ?, updatedAt = ?, chatId = ? WHERE id = ?').run('a. Salts the steps at dusk.', EDITED, elsewhere.chatId, edited);
  await memoryIndex.upsert(sable, [{ id: vectored, embedding: new Float32Array([0.1, 0.2, 0.3]), tier: 'hot', madeFrom: embeddedMemoryHash((await repos().memories.findById(vectored))!) }]);
  const vector = rowsOf(sable)[1].embedding;
  const since = (await repos().memories.create(
    { characterId: sable, content: 'c. Bought a bell.', summary: 'c', keywords: [], tags: [], importance: 0.5, source: 'AUTO', relatedMemoryIds: [] } as never,
    { createdAt: EDITED, updatedAt: EDITED },
  )).id;

  expect(await repairWokenMemories()).toMatchObject({ repaired: 2, failed: 0 });
  const [first, second, third] = rowsOf(sable);
  expect(first).toMatchObject({
    content: 'a. Salts the steps at dusk.', createdAt: CREATED, updatedAt: EDITED,
    chatId: elsewhere.chatId, projectId: place.projectId, aboutCharacterId: other,
  });
  expect(second).toMatchObject({ ...place, createdAt: CREATED, updatedAt: UPDATED, embedding: vector });
  expect(third).toMatchObject({ id: since, createdAt: EDITED, updatedAt: EDITED, chatId: null });
});

it('L316: fills in only what is still here', async () => {
  const ines = await makeCharacter('Ines Marlowe');
  const place = await makePlace(ines);
  await makeMemory(ines, 'Waxes the floor.', { ...place, aboutCharacterId: randomUUID() });
  await archiveAndWake(ines);
  db().prepare('DELETE FROM chats WHERE id = ?').run(place.chatId);

  await repairWokenMemories();
  expect(rowsOf(ines)).toMatchObject([{ chatId: null, projectId: place.projectId, aboutCharacterId: null, createdAt: CREATED }]);
});

it('leaves a memory alone that no wake has dated anew: a subject cleared by hand stays cleared', async () => {
  const pell = await makeCharacter('Pell Harrowgate');
  const id = await makeMemory(pell, 'Oils the hinges.', { aboutCharacterId: await makeCharacter('Una Briar') });
  await archiveCharacter(SINGLE_USER_ID, pell);
  await rehydrateCharacter(SINGLE_USER_ID, pell);
  db().prepare('UPDATE memories SET aboutCharacterId = NULL, updatedAt = ? WHERE id = ?').run(EDITED, id);

  expect(await repairWokenMemories()).toMatchObject({ repaired: 0, failed: 0 });
  expect(rowsOf(pell)).toMatchObject([{ aboutCharacterId: null, updatedAt: EDITED }]);
});

it('passes over a bundle that is gone or cannot be read, and repairs the rest', async () => {
  const [gone, damaged, noRecord, whole] = [await makeCharacter('Ivo Larkspur'), await makeCharacter('Hal Quillon'), await makeCharacter('Tamsin Orrery'), await makeCharacter('Corin Vale')];
  for (const id of [gone, damaged, noRecord, whole]) await makeMemory(id, 'Mends nets.', await makePlace(id));
  const spoiled = [await archiveAndWake(gone), await archiveAndWake(damaged), await archiveAndWake(noRecord)];
  fs.rmSync(archiveBundlePath(spoiled[0]));
  fs.writeFileSync(archiveBundlePath(spoiled[1]), 'not a bundle');
  fs.writeFileSync(archiveSidecarPath(spoiled[2]), '{');
  await archiveAndWake(whole);

  expect(await repairWokenMemories()).toMatchObject({ repaired: 1, unreadable: 2, failed: 0 });
  for (const id of [gone, damaged, noRecord]) expect(rowsOf(id)).toMatchObject([{ chatId: null, createdAt: WOKEN }]);
  expect(rowsOf(whole)).toMatchObject([{ createdAt: CREATED, updatedAt: UPDATED }]);
  for (const id of spoiled) await deleteArchiveBundle(id);
});

it('L316: a character archived again after such a wake is repaired from the older bundle when it wakes', async () => {
  const maud = await makeCharacter('Maud Thistlewood');
  const place = await makePlace(maud);
  await makeMemory(maud, 'Counts the stairs.', place);
  await archiveAndWake(maud);
  await archiveCharacter(SINGLE_USER_ID, maud);

  // Asleep: there is nothing to repair yet, and the next pass will not come.
  await repairWokenMemories();
  await rehydrateCharacter(SINGLE_USER_ID, maud);
  await waitFor(() => rowsOf(maud)[0].createdAt === CREATED);
  expect(rowsOf(maud)).toMatchObject([{ ...place, createdAt: CREATED, updatedAt: UPDATED }]);
});

it('L316: gives a digest its subject back in the frozen archive, the open lists and the vault file too', async () => {
  const odile = await makeCharacter('Odile Ransome');
  const about = await makeCharacter('Barnaby Tull');
  const { chatId } = await makePlace(odile);
  const digest = await makeMemory(odile, 'Barnaby mends clocks.', { source: 'CONSOLIDATED', aboutCharacterId: about, importance: 0.3, reinforcedImportance: 0.3 });
  const louder = await makeMemory(odile, 'The bell rang.', { importance: 0.9, reinforcedImportance: 0.9 });
  await archiveAndWake(odile);
  const picks = async () => {
    const { anchors, circle } = await getOrComputeFrozenArchive(odile, chatId, 0, { size: 1, presentCharacterIds: [about] });
    return [...anchors.map((memory) => memory.id), ...circle.map((entry) => entry.memory.id)];
  };
  const mount = (await repos().characters.findByIdRaw(odile))!.characterDocumentMountPointId!;
  const file = () => readDatabaseDocumentIfExists(mount, 'Commonplace/Barnaby Tull.md');
  const announced = () => (publishRealtime as jest.Mock).mock.calls.filter(([topic]) => topic === 'memories').length;
  expect(await picks()).toEqual([louder]);
  expect(await file()).toBeNull();
  (publishRealtime as jest.Mock).mockClear();

  expect(await repairWokenMemories({ characterId: odile })).toMatchObject({ repaired: 2, failed: 0 });
  expect(await picks()).toEqual([digest]);
  expect(await file()).toContain('Barnaby mends clocks.');
  expect(announced()).toBe(1);

  expect(await repairWokenMemories({ characterId: odile })).toMatchObject({ repaired: 0, failed: 0 });
  expect(announced()).toBe(1);
});

it.each([['older', 'newer'], ['newer', 'older']])('L316: reads two bundles of one character newest first (%s listed before %s)', async (first) => {
  const nell = await makeCharacter(`Nell Ashdown ${first}`);
  const place = await makePlace(nell);
  const later = await makePlace(nell);
  const id = await makeMemory(nell, 'Paints the hull.', place);
  const older = await archiveAndWake(nell);
  db().prepare('UPDATE memories SET content = ?, summary = ?, chatId = ?, updatedAt = ? WHERE id = ?')
    .run('Paints the hull blue.', 'Paints the hull blue.', later.chatId, EDITED, id);
  const newer = await archiveAndWake(nell, '2026-04-05T06:07:08.000Z');
  const order = first === 'older' ? [older, newer] : [newer, older];
  const readdir = jest.spyOn(fs.promises, 'readdir').mockImplementationOnce((async () =>
    order.map((name) => ({ name, isDirectory: () => true }))) as never);
  try {
    expect(await repairWokenMemories({ characterId: nell })).toMatchObject({ bundles: 2, failed: 0 });
  } finally {
    readdir.mockRestore();
  }
  expect(rowsOf(nell)).toMatchObject([{
    content: 'Paints the hull blue.', chatId: later.chatId, projectId: place.projectId, createdAt: CREATED, updatedAt: EDITED,
  }]);
});

describe('once for each instance', () => {
  it('L316: a repair that fails after a wake is tried again at the next start, and one that succeeds is recorded', async () => {
    const tobias = await makeCharacter('Tobias Wrenfield');
    await makeMemory(tobias, 'Winds the clock.', await makePlace(tobias));
    const older = await archiveAndWake(tobias);
    await archiveCharacter(SINGLE_USER_ID, tobias);
    // The older bundle cannot be read for now: a folder is in its place.
    const bytes = archiveBundlePath(older);
    fs.renameSync(bytes, `${bytes}.away`);
    fs.mkdirSync(bytes);
    writeInstanceSettingTextSync(FLAG, 'true');
    try {
      await rehydrateCharacter(SINGLE_USER_ID, tobias);
      expect(readInstanceSettingTextSync(FLAG)).not.toBe('true');
      await wakesRepairEnded();
      expect(rowsOf(tobias)).toMatchObject([{ createdAt: WOKEN }]);
      expect(readInstanceSettingTextSync(FLAG)).not.toBe('true');
    } finally {
      fs.rmdirSync(bytes);
      fs.renameSync(`${bytes}.away`, bytes);
    }
    await repairWokenMemoriesOnce();
    expect(rowsOf(tobias)).toMatchObject([{ createdAt: CREATED }]);
    expect(readInstanceSettingTextSync(FLAG)).toBe('true');

    await archiveCharacter(SINGLE_USER_ID, tobias);
    await rehydrateCharacter(SINGLE_USER_ID, tobias);
    await wakesRepairEnded();
    expect(readInstanceSettingTextSync(FLAG)).toBe('true');
  });

  it('L316: runs until it is recorded, and a Replace restore of an older backup runs it again', async () => {
    const enid = await makeCharacter('Enid Copperwheat');
    const place = await makePlace(enid);
    await makeMemory(enid, 'Trims the wick.', place);
    await archiveAndWake(enid);
    deleteInstanceSettingSync(FLAG);
    const { zipPath } = await createBackup(SINGLE_USER_ID);

    await repairWokenMemoriesOnce();
    expect(rowsOf(enid)).toMatchObject([{ ...place, createdAt: CREATED, updatedAt: UPDATED }]);
    expect(readInstanceSettingTextSync(FLAG)).toBe('true');
    expect(await repairWokenMemoriesOnce()).toBeNull();

    await restore(zipPath, { mode: 'replace' });
    fs.rmSync(zipPath, { force: true });
    await waitFor(() => rowsOf(enid)[0]?.createdAt === CREATED && readInstanceSettingTextSync(FLAG) === 'true');
    expect(rowsOf(enid)).toMatchObject([{ ...place, createdAt: CREATED, updatedAt: UPDATED }]);
    expect(readInstanceSettingTextSync(FLAG)).toBe('true');
  }, 240_000);

  it('is not recorded when the memories could not be read', async () => {
    writeInstanceSettingTextSync(FLAG, 'false');
    const mend = instance!.breakTable('memories');
    try {
      expect(await repairWokenMemoriesOnce()).toMatchObject({ repaired: 0 });
      expect(readInstanceSettingTextSync(FLAG)).not.toBe('true');
    } finally {
      mend();
    }
    expect(await repairWokenMemoriesOnce()).toMatchObject({ failed: 0 });
    expect(readInstanceSettingTextSync(FLAG)).toBe('true');
  });
});

describe('the vault file of a digest that got its subject back', () => {
  const owed = (holder: string) => owedCommonplaceFiles().has(holder);
  const nextStart = async () => {
    await rewriteCommonplaceMirrorsOnce();
    await repairWokenMemoriesOnce();
  };

  /** A woken character whose one digest lost its subject; the instance's files were all written once. */
  async function strippedDigest(name: string, aboutName: string) {
    const holder = await makeCharacter(name);
    const about = await makeCharacter(aboutName);
    await makeMemory(holder, `${aboutName} mends clocks.`, { source: 'CONSOLIDATED', aboutCharacterId: about });
    await archiveAndWake(holder);
    writeInstanceSettingTextSync(MIRRORS, 'true');
    const mount = (await repos().characters.findByIdRaw(holder))!.characterDocumentMountPointId!;
    return { holder, about, file: () => readDatabaseDocumentIfExists(mount, `Commonplace/${aboutName}.md`) };
  }

  it('L419: is written by the next start when it could not be written', async () => {
    const { holder, file } = await strippedDigest('Lorna Pike', 'Edwin Marsh');
    jest.mocked(writeDatabaseDocument).mockRejectedValueOnce(new Error('disk I/O error'));

    expect(await repairWokenMemories({ characterId: holder })).toMatchObject({ repaired: 1, failed: 0 });
    expect(await file()).toBeNull();
    await nextStart();
    expect(await file()).toContain('Edwin Marsh mends clocks.');
    expect(owed(holder)).toBe(false);
  });

  it('L419: is written by the next start when the server stopped between the rows and the file', async () => {
    const { holder, file } = await strippedDigest('Agnes Holloway', 'Rufus Dell');
    const round = jest.mocked(writeCommonplaceDigestsToVault);
    round.mockClear();
    let stop = (_: Error) => {};
    round.mockImplementationOnce(() => new Promise((_, reject) => { stop = reject; }));

    const stopped = repairWokenMemories({ characterId: holder });
    await waitFor(() => round.mock.calls.length > 0);
    expect(rowsOf(holder)).toMatchObject([{ createdAt: CREATED }]);
    // What the next start finds is there by now. A round in a process that is gone holds up nobody, so it ends here.
    expect(owed(holder)).toBe(true);
    stop(new Error('the server stopped'));
    await stopped;
    await nextStart();
    expect(await file()).toContain('Rufus Dell mends clocks.');
  });

  it.each(['holder', 'subject'] as const)('L419: is written by the next start when the row of its %s could not be read', async (whose) => {
    const { holder, about, file } = await strippedDigest(`Clement Ayre ${whose}`, `Sybil Nore ${whose}`);
    const { characters } = repos();
    const [method, target] = whose === 'holder' ? ['findByIdRaw', holder] as const : ['findById', about] as const;
    const read = characters[method].bind(characters) as (id: string) => Promise<never>;
    let mend: (() => void) | undefined;
    // The table fails once the rows are right, so the repair itself is not stopped.
    const spy = jest.spyOn(characters, method).mockImplementation(async (id: string) => {
      if (id === target && rowsOf(holder)[0].createdAt === CREATED) mend ??= instance!.breakTable('characters');
      return read(id);
    });
    try {
      await repairWokenMemories({ characterId: holder });
    } finally {
      spy.mockRestore();
      mend?.();
    }
    expect(mend).toBeDefined();
    expect(await file()).toBeNull();
    await nextStart();
    expect(await file()).toContain(`Sybil Nore ${whose} mends clocks.`);
  });

  /** The files are written with one table failing from the moment the bridge is entered. */
  const bridge = jest.requireActual('@/lib/file-storage/commonplace-digest-vault-bridge') as
    typeof import('@/lib/file-storage/commonplace-digest-vault-bridge');
  async function whileFailing<T>(table: string, work: () => Promise<T>): Promise<T> {
    const round = jest.mocked(writeCommonplaceDigestsToVault);
    round.mockClear();
    round.mockImplementation(async (input) => {
      const mend = instance!.breakTable(table);
      try {
        return await bridge.writeCommonplaceDigestsToVault(input);
      } finally {
        mend();
      }
    });
    try {
      return await work();
    } finally {
      expect(round).toHaveBeenCalled();
      round.mockImplementation(bridge.writeCommonplaceDigestsToVault);
    }
  }

  it.each(['characters', 'doc_mount_points'])('L419: is written by the first start that can look up the vault (%s could not be read)', async (table) => {
    const { holder, file } = await strippedDigest(`Hester Vane ${table}`, `Amos Reed ${table}`);

    await whileFailing(table, () => repairWokenMemories({ characterId: holder }));
    expect(owed(holder)).toBe(true);
    await whileFailing(table, nextStart);
    expect(owed(holder)).toBe(true);
    expect(await file()).toBeNull();

    await nextStart();
    expect(await file()).toContain(`Amos Reed ${table} mends clocks.`);
    expect(owed(holder)).toBe(false);
  });

  it('L419: counts as failed when it is no longer wanted and could not be read', async () => {
    const { holder, about, file } = await strippedDigest('Lettice Orme', 'Giles Tarn');
    await repairWokenMemories({ characterId: holder });
    const emptied = {
      holderCharacterId: holder, updatedAt: EDITED,
      files: [{ subjectCharacterId: about, subjectName: 'Giles Tarn', isSelf: false, digests: [] }],
    };
    expect(await whileFailing('doc_mount_documents', () => writeCommonplaceDigestsToVault(emptied))).toMatchObject({ failed: 1 });
    expect(await file()).toContain('mends clocks.');
    expect(await writeCommonplaceDigestsToVault(emptied)).toMatchObject({ removed: 1 });
    expect(await file()).toBeNull();
  });

  it('L419: does not take the place of the file of another of the same name that could not be read', async () => {
    const { holder, file } = await strippedDigest('Perpetua Lisle', 'Alban Rook');
    await repairWokenMemories({ characterId: holder });
    const before = await file();
    const namesake = await makeCharacter('Alban Rook');
    const { docMountDocuments } = repos();
    const read = docMountDocuments.findByMountPointAndPath.bind(docMountDocuments);
    const spy = jest.spyOn(docMountDocuments, 'findByMountPointAndPath').mockImplementationOnce(async (...args) => {
      const mend = instance!.breakTable('doc_mount_documents');
      try {
        return await read(...args);
      } finally {
        mend();
      }
    });
    try {
      expect(await writeCommonplaceDigestsToVault({
        holderCharacterId: holder, updatedAt: EDITED,
        files: [{
          subjectCharacterId: namesake, subjectName: 'Alban Rook', isSelf: false,
          digests: [{ content: 'Keeps bees.', kind: 'semantic', occurredAt: null, reinforcedImportance: 0.5 }],
        }],
      })).toMatchObject({ written: 0, failed: 1 });
    } finally {
      spy.mockRestore();
    }
    expect(await file()).toBe(before);
  });

  it('is owed no more when it was written, and the pass over every file is not due', async () => {
    const { holder, file } = await strippedDigest('Posy Garrick', 'Jonas Weir');
    await repairWokenMemories({ characterId: holder });
    expect(await file()).toContain('mends clocks.');
    expect(owed(holder)).toBe(false);
    expect(await rewriteCommonplaceMirrorsOnce()).toMatchObject({ alreadyDone: true });
  });

  it('is not owed when no digest got a subject back', async () => {
    const { holder } = await strippedDigest('Mabel Crane', 'Otto Lind');
    await repairWokenMemories({ characterId: holder });
    const cleared = jest.mocked(writeCommonplaceDigestsToVault);
    cleared.mockClear();
    expect(await repairWokenMemories({ characterId: holder })).toMatchObject({ repaired: 0 });
    expect(cleared).not.toHaveBeenCalled();
    expect(owed(holder)).toBe(false);
  });
});
