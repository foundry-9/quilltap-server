/**
 * #1020: an overwriting import replaces a character whole. The new one is
 * built, vault included, before the old one is touched, so a failure at any
 * step leaves the old character, its plugin data and its vault as they were.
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

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { characterVaultBinding } from '@/lib/characters/vault/binding';

let instance: RealInstance;
const repos = () => getRepositories();
const options = { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as any;

const exportOf = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'characters', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);

const rowsNamed = (name: string) =>
  getRawDatabase()!.prepare('SELECT * FROM characters WHERE name = ?').all(name) as Array<Record<string, unknown>>;
const pluginDataOf = (id: string) =>
  getRawDatabase()!.prepare('SELECT * FROM character_plugin_data WHERE characterId = ?').all(id);

/** A character exported as "exported", then changed here, with plugin data. */
async function characterWithBundle(name: string) {
  const made = await repos().characters.create({ name, description: 'As exported.' } as any);
  await repos().characterPluginData.upsert(made.id, 'tea-leaves', { cups: 1 });
  const file = await exportOf(made.id);
  await repos().characters.update(made.id, { description: 'Changed since the export.' });
  await repos().characterPluginData.upsert(made.id, 'tea-leaves', { cups: 2 });
  const vaultId = (await repos().characters.findByIdRaw(made.id))!.characterDocumentMountPointId!;
  return { id: made.id, file, vaultId, row: rowsNamed(name), pluginData: pluginDataOf(made.id) };
}

async function expectKept(name: string, made: Awaited<ReturnType<typeof characterWithBundle>>) {
  const result = await executeImport(SINGLE_USER_ID, made.file, options);

  expect(result.imported.characters).toBe(0);
  expect(result.warnings.filter((w) => w.includes(`Failed to import character "${name}"`))).toHaveLength(1);
  // The same row, pointer included, and no half-built one beside it.
  expect(rowsNamed(name)).toEqual(made.row);
  expect(pluginDataOf(made.id)).toEqual(made.pluginData);
  expect((await repos().characters.findById(made.id))?.description).toBe('Changed since the export.');
  // The vault is still under its own name.
  expect((await repos().docMountPoints.findById(made.vaultId))?.name).toBe(`${name} Character Vault`);
}

beforeAll(async () => { instance = await startRealInstance('character-overwrite-failed'); }, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

it('keeps the character when the new vault cannot be provisioned', async () => {
  const made = await characterWithBundle('Philomena Quince');
  jest.spyOn(characterVaultBinding, 'writeManagedFields').mockRejectedValue(new Error('disk I/O error'));
  await expectKept('Philomena Quince', made);
});

it('keeps the character when the swap fails, and takes the new one out', async () => {
  const made = await characterWithBundle('Barnaby Thistlewick');
  getRawDatabase()!.exec(`CREATE TEMP TRIGGER refuse_swap BEFORE UPDATE OF id ON main.characters
    BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
  try {
    await expectKept('Barnaby Thistlewick', made);
  } finally {
    getRawDatabase()!.exec('DROP TRIGGER refuse_swap');
  }
});

it('takes the file\'s copy whole, under the same id, when nothing fails', async () => {
  const made = await characterWithBundle('Cordelia Finch');

  const result = await executeImport(SINGLE_USER_ID, made.file, options);

  expect(result.warnings).toEqual([]);
  expect(result.imported.characters).toBe(1);
  expect(result.importedCharacterIds).toEqual([made.id]);
  const rows = rowsNamed('Cordelia Finch');
  expect(rows.map((row) => row.id)).toEqual([made.id]);
  expect((await repos().characters.findById(made.id))?.description).toBe('As exported.');
  expect((pluginDataOf(made.id) as Array<{ data: string }>).map((row) => JSON.parse(row.data))).toEqual([{ cups: 1 }]);
  const vault = await repos().docMountPoints.findById(rows[0].characterDocumentMountPointId as string);
  expect(vault?.name).toBe('Cordelia Finch Character Vault');
});

it('refuses to replace a character that is not there, leaving nothing behind', async () => {
  await expect(repos().characters.replaceWith(crypto.randomUUID(), { name: 'Nobody Atall' } as any)).rejects.toThrow('could not be replaced');
  expect(rowsNamed('Nobody Atall')).toEqual([]);
});
