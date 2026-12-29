/**
 * What a plugin saves for a character is what comes back (refactor 5.1, S3.P25):
 * any JSON value, through every read of the repository, a backup and a restore,
 * and an export and an import. Rows and archives written before hold the text
 * the column had, and still read as the value that was saved.
 */

import '../../../helpers/real-instance-mocks';

// The archive as an older build wrote it: the real parse, with its data changed.
let mockAge: ((data: any) => void) | null = null;
jest.mock('@/lib/backup/restore/archive', () => {
  const actual = jest.requireActual('@/lib/backup/restore/archive');
  return {
    ...actual,
    parseBackupZip: async (...args: unknown[]) => {
      const parsed = await actual.parseBackupZip(...args);
      mockAge?.(parsed.data);
      return parsed;
    },
  };
});
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';

/** One of each kind of JSON value. The last two are strings that read as JSON. */
const VALUES: Array<[string, unknown]> = [
  ['an object', { berths: 3, pilots: ['Odile'], tide: null }],
  ['a list', ['ebb', 2, false]],
  ['a string', 'high tide'],
  ['a number', 3],
  ['true', true],
  ['false', false],
  ['null', null],
  ['an empty string', ''],
  ['a string of digits', '42'],
  ['a string that holds an object', '{"berths":3}'],
];
/** Without null, which the column refused before the change, so that a round trip is tested by itself. */
const SAVED = Object.fromEntries(VALUES.filter(([, value]) => value !== null));

/** What a read gave before the change, and so what an older archive holds for these values. */
const AS_TEXT = { 'an object': '{"berths":3}', 'a list': '["ebb",2]', 'a number': '3.0', 'a string': 'high tide' };
const MEANT = { 'an object': { berths: 3 }, 'a list': ['ebb', 2], 'a number': 3, 'a string': 'high tide' };

let instance: RealInstance;
const repos = () => getRepositories();
const plugins = () => repos().characterPluginData;
const db = () => getRawDatabase()!;

const characterNamed = async (name: string) => (await repos().characters.create({ name } as any)).id;
const idOf = (name: string, not = '') =>
  (db().prepare('SELECT "id" FROM "characters" WHERE "name" LIKE ? AND "id" <> ?').get(`${name}%`, not) as { id: string }).id;
async function characterWithValues(name: string, values: Record<string, unknown> = SAVED) {
  const id = await characterNamed(name);
  for (const [label, value] of Object.entries(values)) await plugins().upsert(id, label, value);
  return id;
}
/** A row as a build before the change stored it: the text itself. */
function storeText(characterId: string, pluginName: string, text: string) {
  const at = '2026-01-01T00:00:00.000Z';
  db().prepare('INSERT INTO "character_plugin_data" ("id", "characterId", "pluginName", "data", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), characterId, pluginName, text, at, at);
}

const exportOf = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'characters', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);
const importIt = (file: any, conflictStrategy = 'duplicate') =>
  executeImport(SINGLE_USER_ID, file, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as any);

beforeAll(async () => { instance = await startRealInstance('plugin-data-values', { template: true }); }, 240_000);
afterEach(() => { mockAge = null; });
afterAll(async () => { await instance?.stop(); });

describe('a value a plugin saves', () => {
  it.each(VALUES)('%s comes back equal from every read, created and updated', async (label, value) => {
    const id = await characterNamed(`Harbor Master, ${label}`);

    for (const step of ['create', 'update'] as const) {
      if (step === 'update') await plugins().upsert(id, 'harbor', { before: 'the update' });
      const { id: entryId } = await plugins().upsert(id, 'harbor', value);

      const strict = plugins() as any;
      const reads = {
        byPlugin: (await plugins().findByCharacterAndPlugin(id, 'harbor'))?.data,
        byCharacter: (await plugins().findByCharacterId(id))[0].data,
        map: (await plugins().getPluginDataMap(id)).harbor,
        byId: (await plugins().findById(entryId))?.data,
        all: (await plugins().findAll()).find((entry) => entry.id === entryId)?.data,
        strictOne: (await strict.findOneByFilterOrThrow({ id: entryId })).data,
        strictMany: (await strict.findByFilterOrThrow({ id: entryId }))[0].data,
      };
      expect([step, reads]).toEqual([step, {
        byPlugin: value, byCharacter: value, map: value, byId: value, all: value, strictOne: value, strictMany: value,
      }]);
      await plugins().deleteByCharacterAndPlugin(id, step === 'create' ? 'harbor' : 'none');
    }
  });

  it.each(VALUES)('%s is still there after a change to another field', async (_label, value) => {
    const id = await characterNamed('Lamplighter');
    const { id: entryId } = await plugins().upsert(id, 'harbor', value);

    const changed = await plugins().update(entryId, { pluginName: 'quay' });

    expect(changed?.data).toEqual(value);
    expect(await plugins().getPluginDataMap(id)).toEqual({ quay: value });
  });

  it('with nothing in it is refused, and the one there is kept', async () => {
    const id = await characterNamed('Bosun');
    await expect(plugins().upsert(id, 'harbor', undefined)).rejects.toThrow();
    await plugins().upsert(id, 'harbor', { berths: 3 });
    await expect(plugins().upsert(id, 'harbor', undefined)).rejects.toThrow();
    expect(await plugins().getPluginDataMap(id)).toEqual({ harbor: { berths: 3 } });
  });
});

describe('a row stored before', () => {
  it('that holds plain text still reads as that text', async () => {
    const id = await characterNamed('Tide Watcher');
    storeText(id, 'harbor', 'high tide');
    storeText(id, 'quay', '');

    expect(await plugins().getPluginDataMap(id)).toEqual({ harbor: 'high tide', quay: '' });
  });

  it('that holds an object, a list or a number as text reads as the value', async () => {
    const id = await characterNamed('Old Pilot');
    for (const [name, text] of Object.entries(AS_TEXT)) storeText(id, name, text);

    expect(await plugins().getPluginDataMap(id)).toEqual(MEANT);
  });
});

describe('an export and an import', () => {
  it('keep every value as it was', async () => {
    const id = await characterWithValues('Exported Pilot');

    const result = await importIt(await exportOf(id));

    expect(result.warnings).toEqual([]);
    expect(await plugins().getPluginDataMap(idOf('Exported Pilot', id))).toEqual(SAVED);
  }, 120_000);

  it('keep a null', async () => {
    const id = await characterWithValues('Exported Stoker', { harbor: null });

    const result = await importIt(await exportOf(id));

    expect(result.warnings).toEqual([]);
    expect(await plugins().getPluginDataMap(idOf('Exported Stoker', id))).toEqual({ harbor: null });
  }, 120_000);

  it('read the text in a file from an older build as the value', async () => {
    const id = await characterWithValues('Older Pilot', { harbor: 'high tide' });
    const file = await exportOf(id);
    delete file.manifest.characterPluginDataDecoded;
    file.data.characters[0].pluginData = { ...AS_TEXT };

    const result = await importIt(file);

    expect(result.warnings).toEqual([]);
    expect(await plugins().getPluginDataMap(idOf('Older Pilot', id))).toEqual(MEANT);
  }, 120_000);
});

describe('a backup and a restore', () => {
  it('keep every value as it was, in both modes', async () => {
    const id = await characterWithValues('Backed-up Pilot');
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      await restore(zipPath, { mode: 'new-account' });
      const copy = idOf('Backed-up Pilot', id);
      expect(await plugins().getPluginDataMap(copy)).toEqual(SAVED);

      await restore(zipPath, { mode: 'replace' });
      expect(await plugins().getPluginDataMap(id)).toEqual(SAVED);
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  }, 240_000);

  it('keep a null', async () => {
    const id = await characterWithValues('Backed-up Stoker', { harbor: null });
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      await restore(zipPath, { mode: 'replace' });
      expect(await plugins().getPluginDataMap(id)).toEqual({ harbor: null });
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  }, 240_000);

  it('read the text in a backup from an older build as the value', async () => {
    const id = await characterNamed('Retired Pilot');
    for (const name of Object.keys(AS_TEXT)) await plugins().upsert(id, name, { from: 'the present' });
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    mockAge = (data) => {
      delete data.manifest.characterPluginDataDecoded;
      for (const entry of data.characterPluginData) {
        if (entry.characterId === id) entry.data = AS_TEXT[entry.pluginName as keyof typeof AS_TEXT];
      }
    };
    try {
      await restore(zipPath, { mode: 'replace' });
      expect(await plugins().getPluginDataMap(id)).toEqual(MEANT);
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  }, 240_000);
});
