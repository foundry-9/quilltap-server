/**
 * A character whose payload the entity schema refuses is refused before
 * anything is written: no hollow row, and an overwriting import leaves the
 * character that was there. A file Quilltap itself wrote with an over-long
 * image prompt or prompt name comes in whole.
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
import { applyCharacterRewrite, planCharacterRewrite } from '@/lib/search-replace/character-plan';

let instance: RealInstance;
const repos = () => getRepositories();
const now = () => new Date().toISOString();
const options = { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as any;

const exportOf = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'characters', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);
const rowsNamed = async (name: string) => (await repos().characters.findAllRaw()).filter((r) => r.name === name);
const blankPrompt = () => ({
  id: crypto.randomUUID(), name: 'Standing', content: '', isDefault: true, createdAt: now(), updatedAt: now(),
});

beforeAll(async () => { instance = await startRealInstance('character-create-refused'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('writes no row for a payload the entity schema refuses', async () => {
  await expect(
    repos().characters.create({ name: 'Hollow', systemPrompts: [blankPrompt()] } as any),
  ).rejects.toThrow();
  expect(await rowsNamed('Hollow')).toHaveLength(0);
});

it.each(['with its vault', 'without a vault'])('an overwrite with a malformed character, %s, keeps the original', async (how) => {
  const name = `Olden ${how}`;
  const original = await repos().characters.create({ name, description: 'Tall and grave.' } as any);
  const file = await exportOf(original.id);
  file.data.characters[0].systemPrompts = [blankPrompt()];
  if (how === 'without a vault') {
    for (const key of ['mountPoints', 'folders', 'documents', 'blobs', 'linkMeta']) delete file.data[key];
    delete file.data.characters[0].characterDocumentMountPointId;
  }

  await repos().characters.update(original.id, { description: 'Edited since the export.' } as any);
  const result = await executeImport(SINGLE_USER_ID, file, options);

  expect(result.imported.characters).toBe(0);
  expect(result.warnings.join('\n')).toContain(name);
  const after = await repos().characters.findById(original.id);
  expect(after).toMatchObject({
    description: 'Edited since the export.',
    characterDocumentMountPointId: original.characterDocumentMountPointId,
  });
});

it.each(['overwrite', 'new'])('imports a file Quilltap wrote after a rename lengthened an image prompt (%s)', async (mode) => {
  const name = `Bo${mode}`;
  const long = `Bartholomew${mode}`;
  const made = await repos().characters.create({
    name,
    description: 'Tall and grave.',
    physicalDescription: { id: crypto.randomUUID(), shortPrompt: `${name} `.padEnd(345, 'x'), createdAt: now(), updatedAt: now() },
  } as any);
  const rename: any = {
    replace: (text: string) => ({ text: text.split(name).join(long), count: text.split(name).length - 1 }),
  };
  await applyCharacterRewrite(repos() as any, made.id, planCharacterRewrite((await repos().characters.findById(made.id))!, [rename]));
  const file = await exportOf(made.id);
  const exported = file.data.characters[0].physicalDescription.shortPrompt;
  expect(exported.length).toBeGreaterThan(350);
  if (mode === 'new') await repos().characters.delete(made.id);

  const result = await executeImport(SINGLE_USER_ID, file, options);

  expect(result.imported.characters).toBe(1);
  const [row, ...rest] = await rowsNamed(long);
  expect(rest).toHaveLength(0);
  const after = await repos().characters.findById(row.id);
  expect(after?.description).toBe('Tall and grave.');
  // The bundle's own vault replaced the scaffold, so nothing was shortened.
  expect(after?.physicalDescription?.shortPrompt).toBe(exported);
});

it('Summon From Lore: a prompt name over the cap is shortened, not fatal', async () => {
  const { assembleQtapExport } = await import('@/lib/services/ai-import.service');
  const file = assembleQtapExport({
    character_basics: { name: 'Lorelei', description: 'A lamplighter.' },
    system_prompts: [{ name: 'n'.repeat(120), content: 'Keep the lamps lit.', isDefault: true }],
  } as any, false, false, '5.0.0');
  const result = await executeImport(SINGLE_USER_ID, file, { ...options, conflictStrategy: 'duplicate' });
  expect(result.imported.characters).toBe(1);
  const [row] = await rowsNamed('Lorelei');
  const after = await repos().characters.findById(row.id);
  expect(after?.systemPrompts).toEqual([expect.objectContaining({ name: 'n'.repeat(100), content: 'Keep the lamps lit.' })]);
});
