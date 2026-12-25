/**
 * Saving an item never writes over a file its family does not own: a note kept
 * beside the items, or a file whose JSON is broken. The projection
 * takes the next free name instead. Real stores and the real save doors of an
 * item family, the Atlas and a character's prompts.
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
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { createInventoryItem } from '@/lib/inventory/item-mutations';
import { resolveWardrobeLocation } from '@/lib/wardrobe/location';
import { createItem } from '@/lib/wardrobe/item-mutations';
import { CHARACTER_VAULT_LAYOUT } from '@/lib/characters/vault/layout';
import { projectFolderEntry } from '@/lib/characters/vault/write';

let instance: RealInstance;
let general: string;

const text = async (relativePath: string) => (await readDatabaseDocument(general, relativePath)).content;
const paths = async (folder: string) =>
  (await getRepositories().docMountFileLinks.findByMountPointId(general))
    .map((l) => l.relativePath).filter((p) => p.startsWith(`${folder}/`)).sort();

beforeAll(async () => {
  instance = await startRealInstance('projection-foreign');
  general = (await getGeneralMountPointId())!;
  expect(general).toBeTruthy();
}, 240_000);

afterAll(async () => { await instance?.stop(); });

it('Inventory: an item gets a free name beside a file with broken JSON', async () => {
  const broken = '{ "id": "0f0e0d0c-0b0a-4908-8706-050403020100", "name": "Sword", "description": "Notched at the hilt.", }';
  await writeDatabaseDocument(general, 'Inventory/Sword.json', broken);
  const location = (await resolveInventoryLocation('general', null, getRepositories(), { ensure: true } as never))!;

  const item = (name: string) => ({
    kind: 'item', name, equippedByDefault: false, maxEquipped: 1, canCopy: false, isArchetype: false,
    parentId: null, itemIds: [], metadata: {},
  });
  await createInventoryItem(getRepositories(), location, item('Sword') as never);
  await createInventoryItem(getRepositories(), location, item('Shield') as never); // a later save moves nothing

  expect(await text('Inventory/Sword.json')).toBe(broken);
  expect(await paths('Inventory')).toEqual(['Inventory/Shield.json', 'Inventory/Sword-1.json', 'Inventory/Sword.json']);
});

it('Wardrobe: an item gets a free name beside a plain note', async () => {
  const note = 'Remember to ask the tailor about the lining.';
  await writeDatabaseDocument(general, 'Wardrobe/Coat.md', note);
  const location = (await resolveWardrobeLocation('general', null, getRepositories(), { ensure: true } as never))!;

  await createItem(location, { title: 'Coat', types: ['top'], description: 'Grey wool.' } as never);

  expect(await text('Wardrobe/Coat.md')).toBe(note);
  expect(await text('Wardrobe/Coat-1.md')).toContain('Grey wool.');
});

it('Prompts: a draft with no front matter keeps its name', async () => {
  const draft = 'An idea for how she might open a letter.';
  await writeDatabaseDocument(general, 'Prompts/Default.md', draft);
  const prompt = { id: '0f0e0d0c-0b0a-4908-8706-050403020101', name: 'Default', content: 'You are a lighthouse keeper.', isDefault: true };
  const save = () => projectFolderEntry(CHARACTER_VAULT_LAYOUT.prompts as never, general, [prompt as never], 'c');
  await save();
  await save();

  expect(await text('Prompts/Default.md')).toBe(draft);
  expect(await paths('Prompts')).toEqual(['Prompts/Default-1.md', 'Prompts/Default.md']);
});
