/**
 * Saving an item never writes over a file its family does not own: a note kept
 * beside the items, a file whose JSON is broken, or an upload kept whole as a
 * blob because it is not UTF-8. The item takes the next free name instead (a
 * store-tier scenario, whose name the user types, is refused). Real stores and
 * the real save doors of the item families, prompts, subprompts and scenarios.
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
import { addFolderItem, listFolderItems, rewriteFolderItem } from '@/lib/characters/vault/items';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { ScenarioConflictError, resolveScenarioLocation } from '@/lib/scenarios/location';
import { createCharacterSubprompt } from '@/lib/subprompts/subprompts';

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

describe('an upload kept as a blob', () => {
  // Latin-1 text: 0xE9 alone is not UTF-8, so the store keeps the bytes whole.
  const bytes = Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x67, 0x6c, 0x6f, 0x76, 0x65, 0x73, 0x0a]);
  const ctx = { mountPointId: '', characterId: 'c' };
  const prompts = CHARACTER_VAULT_LAYOUT.prompts as never as Parameters<typeof addFolderItem>[0];
  const linkAt = (relativePath: string) =>
    getRepositories().docMountFileLinks.findByMountPointAndPath(general, relativePath);

  /** Upload the bytes and return a check that nothing has touched them since. */
  async function upload(relativePath: string): Promise<() => Promise<void>> {
    const stored = await storeMountFile({
      mountPointId: general, relativePath, data: bytes, originalMimeType: 'text/markdown',
    });
    expect(stored).toMatchObject({ kind: 'blob', relativePath });
    const before = await linkAt(relativePath);
    expect(before).toBeTruthy();
    expect(await getRepositories().docMountDocuments.findByMountPointAndPath(general, relativePath)).toBeNull();
    return async () => {
      const after = await linkAt(relativePath);
      expect(after?.id).toBe(before!.id);
      expect(after?.fileId).toBe(before!.fileId);
      const kept = await getRepositories().docMountBlobs.readDataByFileId(after!.fileId);
      expect(kept?.equals(bytes)).toBe(true);
    };
  }

  const prompt = (id: string, name: string, content: string) =>
    ({ id, name, content, isDefault: false }) as never;

  beforeAll(() => { ctx.mountPointId = general; });

  it('Wardrobe: keeps its bytes, and the item stays at its suffixed file', async () => {
    const expectUntouched = await upload('Wardrobe/Gloves.md');
    const location = (await resolveWardrobeLocation('general', null, getRepositories(), { ensure: true } as never))!;

    await createItem(location, { title: 'gloves', types: ['accessories'], description: 'Kid leather.' } as never);
    await createItem(location, { title: 'Scarf', types: ['accessories'], description: 'Blue silk.' } as never);

    await expectUntouched();
    expect(await text('Wardrobe/gloves-1.md')).toContain('Kid leather.');
    expect((await paths('Wardrobe')).filter((p) => /gloves/i.test(p))).toEqual(['Wardrobe/Gloves.md', 'Wardrobe/gloves-1.md']);
  });

  it('Prompts: keeps its bytes when a prompt of that name is projected, added or renamed onto it', async () => {
    const expectUntouched = await upload('Prompts/Harbor.md');

    // Added.
    const id = '0f0e0d0c-0b0a-4908-8706-050403020102';
    expect(await addFolderItem(prompts, ctx as never, prompt(id, 'Harbor', 'You keep the harbor.'))).toBe('Prompts/Harbor-1.md');
    await expectUntouched();

    // Renamed onto it.
    const other = '0f0e0d0c-0b0a-4908-8706-050403020103';
    expect(await addFolderItem(prompts, ctx as never, prompt(other, 'Quay', 'You keep the quay.'))).toBe('Prompts/Quay.md');
    const located = (await listFolderItems(prompts, ctx as never)).find((l) => l.item.id === other)!;
    expect(await rewriteFolderItem(prompts, ctx as never, located, prompt(other, 'Harbor', 'You keep the quay.')))
      .toBe('Prompts/Harbor-2.md');
    await expectUntouched();

    // A case-only rename is not blocked by the item's own file.
    const own = (await listFolderItems(prompts, ctx as never)).find((l) => l.item.id === id)!;
    const lantern = await rewriteFolderItem(prompts, ctx as never, own, prompt(id, 'Lantern', 'You keep the light.'));
    expect(lantern).toBe('Prompts/Lantern.md');
    const again = (await listFolderItems(prompts, ctx as never)).find((l) => l.item.id === id)!;
    expect(await rewriteFolderItem(prompts, ctx as never, again, prompt(id, 'LANTERN', 'You keep the light.')))
      .toBe('Prompts/LANTERN.md');

    // Projected as a whole folder.
    const save = () => projectFolderEntry(prompts as never, general, [prompt(id, 'Harbor', 'You keep the harbor.')], 'c');
    await save();
    await save();
    await expectUntouched();
    expect((await paths('Prompts')).filter((p) => p.includes('Harbor'))).toEqual(['Prompts/Harbor-1.md', 'Prompts/Harbor.md']);
  });

  it('General scenarios: a new or renamed scenario is refused the name', async () => {
    const expectUntouched = await upload('Scenarios/Pier.md');
    const location = (await resolveScenarioLocation('general', null, getRepositories(), { ensure: true }))!;

    await expect(location.create({ filename: 'pier', body: 'Fog on the pier.' })).rejects.toBeInstanceOf(ScenarioConflictError);
    await location.create({ filename: 'Jetty', body: 'Fog on the jetty.' });
    await expect(location.rename('Scenarios/Jetty.md', 'Pier')).rejects.toBeInstanceOf(ScenarioConflictError);

    await expectUntouched();
    expect(await text('Scenarios/Jetty.md')).toContain('Fog on the jetty.');
  });

  it('Subprompts: a new subprompt takes the next free name', async () => {
    const expectUntouched = await upload('Subprompts/be-brief.md');
    const findByIdRaw = jest.spyOn(getRepositories().characters, 'findByIdRaw')
      .mockResolvedValue({ id: 'c', characterDocumentMountPointId: general } as never);
    try {
      const created = await createCharacterSubprompt('c', { title: 'Be brief', content: 'You answer in one line.' });
      expect(created).toMatchObject({ id: 'be-brief-2', path: 'Subprompts/be-brief-2.md' });
    } finally {
      findByIdRaw.mockRestore();
    }
    await expectUntouched();
    expect(await text('Subprompts/be-brief-2.md')).toContain('You answer in one line.');
  });
});
