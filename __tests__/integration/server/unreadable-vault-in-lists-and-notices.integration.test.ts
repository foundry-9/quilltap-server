/**
 * A character whose vault cannot be read costs the detail that is in the vault,
 * and nothing beside it; so with a project's store (refactor 5.1, S1.P23). On a real instance.
 */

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
// An ES module Jest cannot load.
jest.mock('fontkit', () => ({}));

import '../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { CharacterVaultUnavailableError } from '@/lib/characters/vault/layout';
import { withStrictRepositoryFailures as asAfterTheFlip } from '@/lib/database/repositories/strict-failures';
import { loadAtlasPool } from '@/lib/atlas/pool';
import { notifyInventoryChanged } from '@/lib/inventory/equip-effects';
import { createInventoryItem } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation, type InventoryLocation } from '@/lib/inventory/location';
import { loadInventoryPool } from '@/lib/inventory/pool';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import type { InventoryCreateBody } from '@/lib/schemas/inventory.types';
import { resolveOperatorProjectTier } from '@/lib/wardrobe/pool';
import { GET as embeddingProfilesGet } from '@/server/routes/v1/embedding-profiles/route';
import { GET as imageProfilesGet } from '@/server/routes/v1/image-profiles/route';

jest.setTimeout(60_000);

const AT = '2026-01-05T10:00:00.000Z';
let instance: RealInstance;
let mend: (() => void) | undefined;
let broken: any;
let tagId: string;
const repos = () => getRepositories();
const get = (path: string) => new Request(`http://localhost/api/v1/${path}`);

beforeAll(async () => {
  instance = await startRealInstance('unreadable-vault-in-lists', { template: true });
  tagId = (await repos().tags.create({ name: 'Harbour', nameLower: 'harbour' } as never)).id;
  broken = await repos().characters.create({ name: 'Broken', controlledBy: 'llm', tags: [tagId] } as never);
  await writeDatabaseDocument(broken.characterDocumentMountPointId, 'properties.json', '{ "title": oops');
  await expect(repos().characters.findById(broken.id)).rejects.toThrow(CharacterVaultUnavailableError);
}, 240_000);
afterEach(() => { mend?.(); mend = undefined; });
afterAll(async () => { await instance?.stop(); });

it('Pascal still says what the character takes up', async () => {
  const chat = await repos().chats.create({
    title: 'Kettle', contextSummary: null, tags: [],
    participants: [{
      id: crypto.randomUUID(), type: 'CHARACTER', characterId: broken.id, controlledBy: 'llm', displayOrder: 0,
      isActive: true, status: 'active', createdAt: AT, updatedAt: AT,
    }],
  } as never);
  await notifyInventoryChanged(
    repos(), { id: chat.id }, broken.id,
    { equipped: [{ id: crypto.randomUUID(), name: 'signet ring', title: null } as never], unequipped: [] },
    { userId: 'operator', provenance: 'operator', announce: true },
  );
  const lines = (await repos().chats.getMessages(chat.id)).filter((m: any) => m.systemSender === 'pascal');
  expect(lines.map((m: any) => m.content)).toEqual(['*Broken takes up a signet ring.*']);
});

it('the image profiles are still listed for the character, the ones with its tags first', async () => {
  const make = (name: string, tags: string[]) =>
    repos().imageProfiles.create({ name, provider: 'OPENAI', modelName: 'gpt-image-1', parameters: {}, tags } as never);
  await make('Plain', []);
  await make('Seaside', [tagId]);
  const res = await imageProfilesGet(get(`image-profiles?sortByCharacter=${broken.id}`));
  expect(res.status).toBe(200);
  const { profiles } = (await res.json()) as any;
  expect(profiles.map((p: any) => p.name)).toEqual(['Seaside', 'Plain']);
});

it('the embedding profiles are listed without the figures of a vocabulary that cannot be read', async () => {
  await repos().embeddingProfiles.create({ name: 'Built in', provider: 'BUILTIN', modelName: 'tfidf', parameters: {}, tags: [] } as never);
  mend = instance.breakTable('tfidf_vocabularies');
  const res = await asAfterTheFlip(() => embeddingProfilesGet(get('embedding-profiles')) as Promise<Response>);
  expect(res.status).toBe(200);
  const listed = ((await res.json()) as any).profiles.find((p: any) => p.name === 'Built in');
  expect(listed).toMatchObject({ vocabularyStats: null });
});

it('the shelves of a project whose own settings cannot be read still carry its name', async () => {
  const project = await repos().projects.create({ name: 'Harbour Works' } as never);
  const store = project.officialMountPointId as string;
  const shelf = (await resolveInventoryLocation('project', project.id, repos(), { ensure: true })) as InventoryLocation;
  await createInventoryItem(repos(), shelf, {
    kind: 'item', name: 'lantern', equippedByDefault: false, showInAvatar: false, maxEquipped: 1, canCopy: false,
    isArchetype: false, parentId: null, itemIds: [], metadata: {},
  } as InventoryCreateBody);
  await writeDatabaseDocument(
    store, 'Atlas/Lighthouse.md', '---\nid: 0a000000-0000-4000-8000-000000000001\nname: Lighthouse\n---\n\nA tall one.\n',
  );
  await writeDatabaseDocument(store, 'properties.json', '{ "color": oops');
  await expect(repos().projects.findById(project.id)).rejects.toThrow();

  const origin = { scope: 'project', id: project.id, name: 'Harbour Works' };
  const of = { characterId: broken.id, projectId: project.id };
  expect((await resolveOperatorProjectTier(repos(), { projectId: project.id })).origin).toEqual(origin);
  const objects = Array.from((await loadInventoryPool(repos(), of)).byId.values());
  expect(objects.map((o: any) => [o.name, o.origin])).toEqual([['lantern', origin]]);
  const { entries } = await loadAtlasPool(repos(), of);
  expect(entries.map((e: any) => [e.name, e.origin])).toEqual([['Lighthouse', origin]]);
});
