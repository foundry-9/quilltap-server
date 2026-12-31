/**
 * A restore and a `.qtap` import run no migrations, so what an older version
 * wrote comes back from an older file after this instance has put its own rows
 * right. Each repair a file lacks runs on the file's rows (refactor 5.1,
 * S14.P15): a file that lists the repairs its instance has had gets the others,
 * and one with no list gets those newer than the version that made it.
 * A real instance and real archives, whose manifest is rewritten.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import fs from 'fs';

import { madeBy, readBackupEntry, rewriteBackupManifest, type ManifestFields } from '../../../helpers/backup-manifest';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { recordedRowRepairs } from '@/lib/backup/row-repairs';
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { setCachedInstanceTimeZone } from '@/lib/memory/time/calendar';
import { ROW_REPAIRS } from '@/migrations/lib/row-repairs';

const SAID = '2026-02-03T04:05:06.000Z';
const WRITTEN = '2026-03-04T05:06:07.000Z';
const CHANGED = '2026-04-05T06:07:08.000Z';

let instance: RealInstance;
const repos = () => getRepositories();
const db = () => getRawDatabase()!;

/** A backup of what is here now, with its manifest changed. */
async function backupOf(change: (manifest: ManifestFields) => void): Promise<string> {
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  rewriteBackupManifest(zipPath, change);
  return zipPath;
}

async function restored(change: (manifest: ManifestFields) => void, mode: 'replace' | 'new-account' = 'replace') {
  const zipPath = await backupOf(change);
  try {
    return await restore(zipPath, { mode });
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}

async function exportOf(type: string, id: string, change: (manifest: ManifestFields) => void) {
  const file = await assembleExportFromStream((async function* () {
    const selection = { type, scope: 'selected', selectedIds: [id], includeMemories: true };
    for await (const record of streamExportRecords(selection as never)) yield JSON.parse(JSON.stringify(record));
  })() as never);
  change(file.manifest as unknown as ManifestFields);
  return file;
}
const importIt = (file: Awaited<ReturnType<typeof exportOf>>) =>
  executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'duplicate', includeMemories: true, includeRelatedEntities: false } as never);

const makeCharacter = async (name: string) => (await repos().characters.create({ name } as never)).id;
const makeMemory = async (characterId: string, content: string, fields: Record<string, unknown> = {}) =>
  (await repos().memories.create({
    characterId, content, summary: content, keywords: [], tags: [], importance: 0.5, source: 'AUTO', relatedMemoryIds: [], ...fields,
  } as never, { createdAt: WRITTEN, updatedAt: CHANGED })).id;
const memoryRow = (content: string, characterId?: string) =>
  db().prepare('SELECT id, occurredAt, createdAt, updatedAt, relatedMemoryIds FROM memories WHERE content = ? AND characterId = COALESCE(?, characterId)')
    .get(content, characterId ?? null) as { id: string; occurredAt: string; createdAt: string; updatedAt: string; relatedMemoryIds: string };

async function makeProfile(name: string, multiCharacterPrefill: boolean | null) {
  return (await repos().connections.create({
    name, provider: 'OPENAI', apiKeyId: null, baseUrl: null, modelName: 'gpt-4o-mini', parameters: {}, isDefault: false, isCheap: false,
    allowWebSearch: false, tags: [], multiCharacterPrefill,
  } as never, { createdAt: WRITTEN, updatedAt: CHANGED })).id;
}
const prefillOf = (name: string) =>
  db().prepare('SELECT multiCharacterPrefill AS prefill, updatedAt FROM connection_profiles WHERE name = ?').get(name) as { prefill: number | null; updatedAt: string };

/** The zone the instance keeps, as its settings row and as what a turn has read of it. */
function setTimeZone(zone: string) {
  db().prepare(`INSERT INTO instance_settings ("key", "value") VALUES ('timezone', ?) ON CONFLICT("key") DO UPDATE SET "value" = excluded."value"`)
    .run(JSON.stringify(zone));
  setCachedInstanceTimeZone(zone);
}

beforeAll(async () => { instance = await startRealInstance('row-repairs'); }, 240_000);
beforeEach(async () => {
  for (const profile of await repos().connections.findAll()) await repos().connections.delete(profile.id);
  db().prepare('DELETE FROM memories').run();
});
afterAll(async () => { await instance?.stop(); });

describe('L281: the retired multi-character prefill', () => {
  it.each(['4.15.2', '4.9.0', '4.16.0-dev.7', 'unknown', undefined])('a backup made by %s restores it as never chosen', async (version) => {
    await makeProfile('Night Telegraph', true);
    await makeProfile('Day Telegraph', false);
    await restored(madeBy(version));
    expect(prefillOf('Night Telegraph')).toEqual({ prefill: null, updatedAt: CHANGED });
    expect(prefillOf('Day Telegraph')).toEqual({ prefill: 0, updatedAt: CHANGED });
  }, 120_000);

  it.each([
    ['a version that had cleared it', madeBy('4.16.0')],
    ['a version with no list since', madeBy('5.0.7')],
    ['an old version whose list has the repair', (manifest: ManifestFields) => { manifest.appVersion = '4.15.2'; }],
  ])('a backup made by %s keeps the choice', async (_what, change) => {
    await makeProfile('Night Telegraph', true);
    await restored(change);
    expect(prefillOf('Night Telegraph')).toEqual({ prefill: 1, updatedAt: CHANGED });
  }, 120_000);

  it('a list that lacks the repair outweighs the version', async () => {
    await makeProfile('Night Telegraph', true);
    await restored((manifest) => { manifest.rowRepairs = []; });
    expect(prefillOf('Night Telegraph').prefill).toBeNull();
  }, 120_000);

  it('beside what is here, only the profiles of the file are changed', async () => {
    await makeProfile('Night Telegraph', true);
    await restored(madeBy('4.15.2'), 'new-account');
    const all = db().prepare('SELECT multiCharacterPrefill AS prefill FROM connection_profiles ORDER BY prefill').all();
    expect(all).toEqual([{ prefill: null }, { prefill: 1 }]);
  }, 120_000);

  it('a .qtap file made by 4.15 imports it as never chosen', async () => {
    const id = await makeProfile('Night Telegraph', true);
    const file = await exportOf('connection-profiles', id, madeBy('4.15.2'));
    await importIt(file);
    const copies = db().prepare('SELECT multiCharacterPrefill AS prefill FROM connection_profiles WHERE id <> ?').all(id);
    expect(copies).toEqual([{ prefill: null }]);
    await importIt(await exportOf('connection-profiles', id, madeBy('4.16.0')));
    expect(db().prepare('SELECT multiCharacterPrefill AS prefill FROM connection_profiles WHERE id <> ? ORDER BY prefill').all(id))
      .toEqual([{ prefill: null }, { prefill: 1 }]);
    // The caller's own copy of the file is as it was.
    expect((file.data as { connectionProfiles: Array<{ multiCharacterPrefill: unknown }> }).connectionProfiles[0].multiCharacterPrefill).toBe(true);
  });
});

/** Run something as on an instance whose start-up has not made a repair yet. */
async function beforeRepair<T>(id: string, run: () => Promise<T>): Promise<T> {
  const row = db().prepare('SELECT * FROM migrations_state WHERE id = ?').get(id) as Record<string, unknown>;
  db().prepare('DELETE FROM migrations_state WHERE id = ?').run(id);
  try {
    return await run();
  } finally {
    db().prepare('INSERT INTO migrations_state (id, completedAt, quilltapVersion, itemsAffected, message) VALUES (@id, @completedAt, @quilltapVersion, @itemsAffected, @message)').run(row);
  }
}

describe('a memory dated by the moment it was written', () => {
  /** A memory made from a line said a month before, dated as the 4.9 upgrade could leave it. */
  async function misdated(content: string) {
    const characterId = await makeCharacter('Hester Vane');
    const chat = await repos().chats.create({
      title: 'The slow post',
      participants: [{ id: randomUUID(), type: 'CHARACTER', characterId, displayOrder: 0, isActive: true, createdAt: SAID, updatedAt: SAID }],
    } as never);
    const messageId = randomUUID();
    await repos().chats.addMessage(chat.id, { id: messageId, type: 'message', role: 'USER', content: 'The post is late.', attachments: [], createdAt: SAID } as never);
    await makeMemory(characterId, content, { chatId: chat.id, sourceMessageId: messageId, occurredAt: WRITTEN });
    return { characterId, chatId: chat.id };
  }

  it('takes the date of the line it came from, from a backup made by 4.19', async () => {
    await misdated('The post was late.');
    await restored(madeBy('4.19.4'));
    expect(memoryRow('The post was late.')).toMatchObject({ occurredAt: SAID, createdAt: WRITTEN, updatedAt: CHANGED });
  }, 120_000);

  it('takes it from a .qtap file that carries the line', async () => {
    const { characterId, chatId } = await misdated('The post was later.');
    const file = await exportOf('chats', chatId, madeBy('4.19.4'));
    expect((file.data as { memories?: unknown[] }).memories).toHaveLength(1);
    db().prepare('DELETE FROM memories').run();
    await importIt(file);
    expect(memoryRow('The post was later.', characterId)).toMatchObject({ occurredAt: SAID });
  }, 120_000);

  // A characters file, an archive bundle too, carries no chats. The line is here.
  it('takes it from the line that is here, when a character archived before 4.20 is woken', async () => {
    const { characterId } = await misdated('The post never came.');
    await makeMemory(characterId, 'The postman left.', { sourceMessageId: randomUUID(), occurredAt: WRITTEN });
    await beforeRepair('repair-memory-occurred-at-from-source-v1', async () => {
      expect((await archiveCharacter(SINGLE_USER_ID, characterId)).pruneComplete).toBe(true);
    });
    expect(memoryRow('The post never came.')).toBeUndefined();
    await rehydrateCharacter(SINGLE_USER_ID, characterId);
    expect(memoryRow('The post never came.')).toMatchObject({ occurredAt: SAID, createdAt: WRITTEN, updatedAt: CHANGED });
    expect(memoryRow('The postman left.')).toMatchObject({ occurredAt: WRITTEN });
  }, 120_000);

  it('takes it from the line that is here, from a characters file made by 4.19', async () => {
    const { characterId } = await misdated('The post came twice.');
    const file = await exportOf('characters', characterId, madeBy('4.19.4'));
    const { importedCharacterIds } = await importIt(file);
    const copy = importedCharacterIds.find((id) => id !== characterId)!;
    expect(memoryRow('The post came twice.', copy)).toMatchObject({ occurredAt: SAID });
  }, 120_000);

  it('when the lines here cannot be read, the memory comes in as the file has it and the person is told', async () => {
    const { characterId } = await misdated('The post was lost.');
    const file = await exportOf('characters', characterId, madeBy('4.19.4'));
    db().exec('ALTER TABLE chat_messages RENAME COLUMN "createdAt" TO spoiled');
    let result: Awaited<ReturnType<typeof importIt>>;
    try {
      result = await importIt(file);
    } finally {
      db().exec('ALTER TABLE chat_messages RENAME COLUMN spoiled TO "createdAt"');
    }
    const copy = result.importedCharacterIds.find((id) => id !== characterId)!;
    expect(memoryRow('The post was lost.', copy)).toMatchObject({ occurredAt: WRITTEN });
    expect(result.warnings).toContainEqual(expect.stringContaining('Failed to date memories by the messages they came from'));
  }, 120_000);
});

it('a memory dated to a day at UTC midnight keeps its day, from a backup made by 4.9', async () => {
  setTimeZone('America/New_York');
  const characterId = await makeCharacter('Hester Vane');
  await makeMemory(characterId, 'The fair opened.', { occurredAt: '2026-07-14T00:00:00.000Z' });
  await makeMemory(characterId, 'The fair closed.', { occurredAt: '2026-07-15T21:30:00.000Z' });
  await restored(madeBy('4.9.3'));
  expect(memoryRow('The fair opened.')).toMatchObject({ occurredAt: '2026-07-14T04:00:00.000Z', updatedAt: CHANGED });
  expect(memoryRow('The fair closed.')).toMatchObject({ occurredAt: '2026-07-15T21:30:00.000Z' });
}, 120_000);

it('beside what is here, the day is the one of this instance\'s own time zone', async () => {
  setTimeZone('America/New_York');
  const characterId = await makeCharacter('Hester Vane');
  await makeMemory(characterId, 'The fair opened.', { occurredAt: '2026-07-14T00:00:00.000Z' });
  const zipPath = await backupOf(madeBy('4.9.3'));
  try {
    setTimeZone('Asia/Tokyo');
    await restore(zipPath, { mode: 'new-account' });
    const dates = db().prepare('SELECT occurredAt FROM memories ORDER BY occurredAt').all();
    expect(dates).toEqual([{ occurredAt: '2026-07-13T15:00:00.000Z' }, { occurredAt: '2026-07-14T00:00:00.000Z' }]);
    // A replace brings the zone with it.
    await restore(zipPath, { mode: 'replace' });
    expect(memoryRow('The fair opened.').occurredAt).toBe('2026-07-14T04:00:00.000Z');
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}, 120_000);

describe('beside what is here, on an instance whose memory calendar has another zone', () => {
  const systemZone = process.env.QUILLTAP_TIMEZONE;
  let zipPath: string;
  const zoneRow = () => (db().prepare(`SELECT value FROM instance_settings WHERE "key" = 'timezone'`).get() as { value: string } | undefined)?.value;
  const datesHere = () => (db().prepare('SELECT occurredAt FROM memories').all() as Array<{ occurredAt: string }>).map((row) => row.occurredAt);

  beforeEach(async () => {
    setTimeZone('America/New_York');
    await makeMemory(await makeCharacter('Hester Vane'), 'The fair opened.', { occurredAt: '2026-07-14T00:00:00.000Z' });
    zipPath = await backupOf(madeBy('4.9.3'));
    db().prepare('DELETE FROM memories').run();
    process.env.QUILLTAP_TIMEZONE = 'Asia/Tokyo';
    setCachedInstanceTimeZone(null);
  }, 120_000);
  afterEach(() => {
    if (systemZone === undefined) delete process.env.QUILLTAP_TIMEZONE;
    else process.env.QUILLTAP_TIMEZONE = systemZone;
    setTimeZone('America/New_York');
    fs.rmSync(zipPath, { force: true });
  });

  it('with no setting of its own the day is the one of the backup\'s zone, which the restore brings with it', async () => {
    db().prepare(`DELETE FROM instance_settings WHERE "key" = 'timezone'`).run();
    await restore(zipPath, { mode: 'new-account' });
    expect(zoneRow()).toBe(JSON.stringify('America/New_York'));
    expect(datesHere()).toEqual(['2026-07-14T04:00:00.000Z']);
  }, 120_000);

  it('a setting that names no zone is kept, and the day is the one of the zone it falls back to', async () => {
    db().prepare(`UPDATE instance_settings SET "value" = 'null' WHERE "key" = 'timezone'`).run();
    await restore(zipPath, { mode: 'new-account' });
    expect(zoneRow()).toBe('null');
    expect(datesHere()).toEqual(['2026-07-13T15:00:00.000Z']);
  }, 120_000);

  it('when the setting cannot be read, no date is written and the person is told', async () => {
    db().exec('ALTER TABLE instance_settings RENAME COLUMN "value" TO spoiled');
    let warnings: string[];
    try {
      ({ warnings } = await restore(zipPath, { mode: 'new-account' }));
    } finally {
      db().exec('ALTER TABLE instance_settings RENAME COLUMN spoiled TO "value"');
    }
    expect(datesHere()).toEqual(['2026-07-14T00:00:00.000Z']);
    expect(warnings).toContainEqual(expect.stringContaining("Failed to put the dates of memories in this instance's time zone"));
  }, 120_000);
});

it('a link between two memories that only one names is two-way, from a backup made by 4.12', async () => {
  const characterId = await makeCharacter('Hester Vane');
  const first = await makeMemory(characterId, 'first');
  const second = await makeMemory(characterId, 'second', { relatedMemoryIds: [first] });
  await restored(madeBy('4.12.1'));
  expect(memoryRow('first')).toMatchObject({ relatedMemoryIds: JSON.stringify([second]), updatedAt: CHANGED });
  expect(memoryRow('second')).toMatchObject({ relatedMemoryIds: JSON.stringify([first]), updatedAt: CHANGED });
}, 120_000);

describe('a chat that an import before 5.1 dated by its own clock', () => {
  const SEATED = '2026-05-01T10:00:00.000Z';
  const IMPORTED = '2026-05-01T10:00:02.000Z';
  const LAST = '2026-02-03T05:00:00.000Z';

  /** A conversation of February, brought in from SillyTavern in May: every seat is dated after every line. */
  async function broughtIn(title: string, sillyTavernMetadata: object | null = {}): Promise<string> {
    const seats = [];
    for (const [displayOrder, name] of ['Hester Vane', 'Tobias Wren'].entries()) {
      seats.push({ id: randomUUID(), type: 'CHARACTER', characterId: await makeCharacter(name), displayOrder, isActive: true, createdAt: SEATED, updatedAt: SEATED });
    }
    const { id } = await repos().chats.create({ title, participants: seats, sillyTavernMetadata } as never, { createdAt: IMPORTED });
    for (const [index, createdAt] of [SAID, LAST].entries()) {
      await repos().chats.addMessage(id, {
        id: randomUUID(), type: 'message', role: 'ASSISTANT', content: 'The post is late.', attachments: [], participantId: seats[index].id, createdAt,
      } as never);
    }
    db().prepare('UPDATE chats SET lastMessageAt = ?, updatedAt = ? WHERE id = ?').run(CHANGED, CHANGED, id);
    return id;
  }
  const datesOf = (title: string) => (db().prepare('SELECT participants, lastMessageAt, createdAt, updatedAt FROM chats WHERE title = ? ORDER BY id').all(title) as
    Array<{ participants: string; lastMessageAt: string; createdAt: string; updatedAt: string }>)
    .map(({ participants, ...chat }) => ({ ...chat, seats: (JSON.parse(participants) as Array<{ createdAt: string }>).map((seat) => seat.createdAt) }));
  const MENDED = { seats: [SAID, SAID], lastMessageAt: LAST, createdAt: IMPORTED, updatedAt: CHANGED };

  it.each(['5.0.7', '5.1.0-dev.500'])('comes back from a backup made by %s with the dates of its lines', async (version) => {
    await broughtIn(`A backup by ${version}`);
    await restored(madeBy(version));
    expect(datesOf(`A backup by ${version}`)).toEqual([MENDED]);
  }, 120_000);

  it('without its SillyTavern record only its last activity is, since its seats may have joined late', async () => {
    await broughtIn('No record', null);
    await restored(madeBy('5.0.7'));
    expect(datesOf('No record')).toEqual([{ ...MENDED, seats: [SEATED, SEATED] }]);
  }, 120_000);

  it('beside what is here, only the chat of the file is mended', async () => {
    await broughtIn('Beside');
    await restored(madeBy('5.0.7'), 'new-account');
    expect(datesOf('Beside').map((chat) => chat.seats)).toEqual(expect.arrayContaining([[SAID, SAID], [SEATED, SEATED]]));
    expect(datesOf('Beside')).toHaveLength(2);
  }, 120_000);

  it('comes in from a .qtap file with them, and as the file has it when the file lists the repair', async () => {
    const id = await broughtIn('Carried');
    await importIt(await exportOf('chats', id, madeBy('5.0.7')));
    expect(datesOf('Carried (imported)')).toEqual([MENDED]);
    db().prepare(`DELETE FROM chats WHERE title = 'Carried (imported)'`).run();
    await importIt(await exportOf('chats', id, () => undefined));
    expect(datesOf('Carried (imported)')).toEqual([{ ...MENDED, seats: [SEATED, SEATED] }]);
  }, 120_000);
});

it('a backup and an export list the repairs this instance has had', async () => {
  const recorded = ROW_REPAIRS.map((repair) => repair.id);
  const { zipPath, manifest } = await createBackup(SINGLE_USER_ID);
  fs.rmSync(zipPath, { force: true });
  expect(manifest.rowRepairs).toEqual(recorded);
  const id = await makeProfile('Night Telegraph', null);
  expect((await exportOf('connection-profiles', id, () => undefined)).manifest.rowRepairs).toEqual(recorded);

  // A repair that has not run here yet is not claimed, and a ledger that cannot be read claims nothing.
  await beforeRepair(recorded[0], async () => { expect(recordedRowRepairs()).toEqual(recorded.slice(1)); });
  db().exec('ALTER TABLE migrations_state RENAME COLUMN id TO spoiled');
  try {
    expect(recordedRowRepairs()).toBeUndefined();
  } finally {
    db().exec('ALTER TABLE migrations_state RENAME COLUMN spoiled TO id');
  }
}, 120_000);

it('no backup and no export holds a built-in roleplay template, so no file can say which one an old id named', async () => {
  // As 4.12 and earlier seeded one: under an id of this instance alone.
  const fixed = (await repos().roleplayTemplates.findAll()).find((template) => template.isBuiltIn);
  const oldId = randomUUID();
  db().prepare(`INSERT INTO roleplay_templates (id, name, systemPrompt, isBuiltIn, tags, delimiters, renderingPatterns, createdAt, updatedAt)
    VALUES (?, ?, 'Speak plainly.', 1, '[]', '[]', '[]', ?, ?)`).run(oldId, fixed ? `${fixed.name} (old)` : 'Standard', WRITTEN, CHANGED);
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  try {
    expect(readBackupEntry(zipPath, '/data/roleplay-templates.json').text).not.toContain(oldId);
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
  expect((await exportOf('roleplay-templates', oldId, () => undefined)).data).toMatchObject({ roleplayTemplates: [] });
  db().prepare('DELETE FROM roleplay_templates WHERE id = ?').run(oldId);
});
