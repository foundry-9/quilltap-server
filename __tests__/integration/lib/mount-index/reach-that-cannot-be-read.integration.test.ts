/**
 * A tier whose stores could not be listed is an unread tier, and never an empty
 * one (refactor 5.1, S1.P17). On a throwaway instance, one read on the way to a
 * tier fails with the driver's disk error: a membership, a pointer, the links,
 * the chat, the roster. Every item pool says which tier is unread, and what
 * rests on the pool keeps what it cannot judge or refuses.
 */

jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('@/lib/wardrobe/outfit-change-effects', () => ({ notifyWardrobeChanged: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import { whileReadsFail, type Matches } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import type { Database } from 'better-sqlite3';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { createAtlasEntry } from '@/lib/atlas/item-mutations';
import { resolveAtlasLocation } from '@/lib/atlas/location';
import { loadAtlasPool, loadAtlasViewFor } from '@/lib/atlas/pool';
import { createDisguise } from '@/lib/disguises/item-mutations';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { loadDisguisePool } from '@/lib/disguises/pool';
import { resetInventoryToDefaults } from '@/lib/inventory/apply-defaults';
import { heldForUnreadTiers } from '@/lib/inventory/equipped-set';
import { createInventoryItem } from '@/lib/inventory/item-mutations';
import { groupLocationsForCharacter, resolveInventoryLocation } from '@/lib/inventory/location';
import { loadInventoryPool } from '@/lib/inventory/pool';
import { resolveCastPool } from '@/lib/mount-index/reach';
import { resolveTieredMountPool } from '@/lib/mount-index/tiered-mount-pool';
import { makeEmptyEquippedSlots, type WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { executeSelfInventoryTool } from '@/lib/tools/handlers/self-inventory-handler';
import { rollbackWardrobe } from '@/lib/wardrobe/history/rollback';
import { componentLookupFor, createItem, updateItem } from '@/lib/wardrobe/item-mutations';
import { resolveWardrobeLocation, type WardrobeLocation } from '@/lib/wardrobe/location';
import { loadWearablePool } from '@/lib/wardrobe/pool';
import { transferWardrobeItem } from '@/lib/wardrobe/transfers';
import { resolveScenarioLocation } from '@/lib/scenarios/location';
import { handleGetGroupStores } from '@/server/routes/v1/chats/[id]/actions/group-stores';
import { handleGroupScenarios } from '@/server/routes/v1/groups/actions/scenarios';

type Tier = 'character' | 'group' | 'project' | 'general';
const TIERS: readonly Tier[] = ['character', 'group', 'project', 'general'];

let instance: RealInstance;
const repos = () => getRepositories();
let wearer: string;
let groupId: string;
let projectId: string;
let chatId: string;
const garments = {} as Record<Tier, WardrobeItem>;
const objects = {} as Record<Tier, string>;

/** The owner's id for a location at each tier. */
const ownerOf = (tier: Tier) => ({ character: wearer, group: groupId, project: projectId, general: null })[tier];

beforeAll(async () => {
  instance = await startRealInstance('unread-reach', { template: true });
  wearer = (await repos().characters.create({ name: 'Winifred' } as never)).id;
  groupId = (await repos().groups.create({ name: 'The Rowers' } as never)).id;
  await repos().groupCharacterMembers.addMember(groupId, wearer);
  projectId = (await repos().projects.create({ name: 'Regatta', characterRoster: [wearer] } as never)).id;
  chatId = (await repos().chats.create({ title: 'The boathouse', participants: [], tags: [], contextSummary: null, projectId } as never)).id;
  for (const tier of TIERS) {
    const id = ownerOf(tier);
    const wardrobe = (await resolveWardrobeLocation(tier, id, repos(), { ensure: true }))!;
    garments[tier] = await createItem(wardrobe, { title: `${tier} cap`, types: ['accessories'] } as never);
    const inventory = (await resolveInventoryLocation(tier, id, repos(), { ensure: true }))!;
    objects[tier] = (await createInventoryItem(repos(), inventory, {
      kind: 'item', name: `${tier} oar`, equippedByDefault: false, maxEquipped: 1, canCopy: false, isArchetype: false, parentId: null, itemIds: [], metadata: {},
    } as never)).id;
    await createAtlasEntry((await resolveAtlasLocation(tier, id, repos(), { ensure: true }))!, { name: `${tier} skiff`, aliases: [] } as never);
    await createDisguise((await resolveDisguiseLocation(tier, id, repos(), { ensure: true }))!, { name: `${tier} mask` } as never);
  }
}, 240_000);
afterAll(async () => { await instance?.stop(); });

// ─── The reads on the way to a tier ──────────────────────────────────────────

const main = () => getRawDatabase()!;
const mountIndex = () => getRawMountIndexDatabase()!;
/** A read of `table` whose arguments name `id`. */
const readOf = (table: string, id: () => string): Matches => (sql, args) =>
  new RegExp(`FROM\\s+"?${table}"?\\b`, 'i').test(sql) && args.includes(id());

interface Fault { what: string; tier: Tier; db: () => Database; matches: Matches }
const membership: Fault = { what: 'the memberships', tier: 'group', db: mountIndex, matches: readOf('group_character_members', () => wearer) };
const groupPointer: Fault = { what: 'the group', tier: 'group', db: main, matches: readOf('groups', () => groupId) };
const groupLinks: Fault = { what: 'the links of the group', tier: 'group', db: mountIndex, matches: readOf('group_doc_mount_links', () => groupId) };
const projectPointer: Fault = { what: 'the project', tier: 'project', db: main, matches: readOf('projects', () => projectId) };
const projectLinks: Fault = { what: 'the links of the project', tier: 'project', db: mountIndex, matches: readOf('project_doc_mount_links', () => projectId) };
const chatRow: Fault = { what: 'the chat that names the project', tier: 'project', db: main, matches: readOf('chats', () => chatId) };
const vaultPointer: Fault = { what: 'the character', tier: 'character', db: main, matches: readOf('characters', () => wearer) };
const generalPointer: Fault = { what: 'which store is General', tier: 'general', db: main, matches: (sql) => /instance_settings/.test(sql) };
const SHARED = [membership, groupPointer, groupLinks, projectPointer, projectLinks, generalPointer];

/** What a loader answers while the fault lasts; the fault must have been met. */
async function during<T>(fault: Fault, load: () => Promise<T>): Promise<T> {
  const outcome = await whileReadsFail(fault.db(), fault.matches, load);
  expect(outcome.error).toBeUndefined();
  expect(outcome.hits).toBeGreaterThan(0);
  return outcome.result as T;
}
const tiersOf = (unread: unknown) => [...new Set((unread as Array<{ tier?: string }>).map((source) => source.tier))];

const loaders: Array<{ pool: string; load: () => Promise<unknown>; faults: Fault[] }> = [
  { pool: 'the Wardrobe', load: async () => (await loadWearablePool(repos(), wearer, undefined, { chatId })).unread, faults: [...SHARED, chatRow, vaultPointer] },
  { pool: 'the Inventory', load: async () => (await loadInventoryPool(repos(), { characterId: wearer, chatId })).unreadMounts, faults: [...SHARED, chatRow, vaultPointer] },
  { pool: 'the Atlas', load: async () => (await loadAtlasPool(repos(), { characterId: wearer, projectId })).unread, faults: [...SHARED, vaultPointer] },
  { pool: 'the Atlas of a cast', load: async () => (await loadAtlasViewFor(repos(), { characterIds: [wearer], projectId })).unread, faults: [...SHARED, vaultPointer] },
  { pool: 'the disguises', load: async () => (await loadDisguisePool(wearer, { projectId })).unread, faults: [...SHARED, vaultPointer] },
  {
    pool: 'the stores of a character',
    load: async () => (await resolveTieredMountPool({ characterId: wearer, projectId }, { roster: 'gated', outOfSight: 'drop' }) as { unread?: unknown }).unread ?? [],
    faults: [...SHARED, vaultPointer],
  },
  {
    pool: 'the stores of a cast',
    load: async () => (await resolveCastPool({ userId: 'user-1', characterIds: [wearer], projectId }) as { unread?: unknown }).unread ?? [],
    faults: SHARED,
  },
];

describe.each(loaders)('$pool', ({ load, faults }) => {
  it('has no unread tier on a sound instance', async () => {
    expect(await load()).toEqual([]);
  });

  it.each(faults)('says that the $tier tier is unread when $what cannot be read', async (fault) => {
    expect(tiersOf(await during(fault, load))).toEqual([fault.tier]);
  });
});

it('a disabled-store check that fails leaves the store out as unread, not as disabled', async () => {
  const store = (await repos().projects.findByIdRaw(projectId))!.officialMountPointId!;
  const pool = await during(
    { what: '', tier: 'project', db: mountIndex, matches: readOf('doc_mount_points', () => store) },
    () => resolveTieredMountPool({ characterId: wearer, projectId }, { roster: 'open', outOfSight: 'drop' }),
  );
  expect(pool.projectMountPointIds).toEqual([]);
  expect(tiersOf((pool as { unread?: unknown }).unread ?? [])).toEqual(['project']);
});

// ─── What rests on a pool ────────────────────────────────────────────────────

describe('going back to an earlier outfit (L021)', () => {
  const wearing = (...ids: string[]) => ({ ...makeEmptyEquippedSlots(), accessories: ids });
  const everything = () => TIERS.map((tier) => garments[tier].id);

  beforeEach(async () => {
    const at = '2026-01-01T00:00:00.000Z';
    await repos().chats.setEquippedOutfit(chatId, wearer, makeEmptyEquippedSlots());
    await repos().wardrobeHistory.upsertRows([wearing(...everything()), wearing()].map((slots, entryIndex) => ({
      id: `00000000-0000-4000-8000-00000000000${entryIndex}`, chatId, characterId: wearer, entryIndex, slots, slotsHash: `${entryIndex}`.repeat(16),
      source: 'operator' as const, actorCharacterId: null, actorToolName: null, isCurrent: entryIndex === 1, createdAt: at,
    })) as never);
  });
  const rollBack = async () => rollbackWardrobe(repos(), {
    chatId, index: 0, source: 'ui',
    pool: await loadWearablePool(repos(), wearer, undefined, { chatId }),
    context: { userId: 'user-1', chatId, characterId: wearer, provenance: { source: 'operator' } } as never,
  });
  const worn = async () => (await repos().chats.getEquippedOutfitForCharacter(chatId, wearer))!.accessories;

  // The faults after which the tier's store is not found at all: one of the
  // pointer and the links is enough to find it, but the roster is on the project.
  it.each([membership, projectPointer, generalPointer, vaultPointer])(
    'keeps the garments of a tier when $what cannot be read, and does not call them gone', async (fault) => {
      const outcome = await during(fault, rollBack);
      expect(await worn()).toEqual(everything());
      expect(outcome).toMatchObject({ ok: true, skipped: [], unverified: [garments[fault.tier].id] });
    },
  );

  it('still leaves off a garment that is gone when every tier was read', async () => {
    const gone = '11111111-1111-4111-8111-111111111111';
    await repos().wardrobeHistory.upsertRows([{
      ...(await repos().wardrobeHistory.findEntries(chatId, wearer))[0], slots: wearing(garments.group.id, gone),
    }]);
    expect(await rollBack()).toMatchObject({ ok: true, skipped: [{ itemId: gone, reason: 'missing' }] });
    expect(await worn()).toEqual([garments.group.id]);
  });
});

describe('what a character carries', () => {
  it.each([membership, generalPointer, chatRow, vaultPointer])('is held for a tier when $what cannot be read', async (fault) => {
    const chat = { id: chatId, equippedInventory: { [wearer]: Object.values(objects) } };
    const held = await during(fault, async () =>
      heldForUnreadTiers(chat, wearer, await loadInventoryPool(repos(), { characterId: wearer, chatId })));
    expect(held).toEqual([objects[fault.tier]]);
  });
});

describe('an act that has to know the whole reach', () => {
  const vault = async () => (await resolveWardrobeLocation('character', wearer, repos()))!;
  const outfitOf = (location: WardrobeLocation) => createItem(location, {
    title: `Regatta day ${crypto.randomUUID().slice(0, 8)}`, types: ['accessories'], componentItemIds: [garments.group.id],
  } as never);

  it('a move does not take a garment from a farther shelf while a nearer one is unread', async () => {
    const outcome = await whileReadsFail(mountIndex(), membership.matches, () => transferWardrobeItem(repos(), 'user-1', {
      itemId: garments.project.id, action: 'copy', sourceCharacterId: wearer, sourceProjectId: projectId, destination: { scope: 'general' },
    } as never));
    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED', name: 'ReachUnreadableError' });
  });

  it('Reset to defaults is refused, and what is carried stays, while the groups are unread', async () => {
    const carried = [objects.group];
    await repos().chats.setEquippedInventory(chatId, wearer, carried);
    const chat = { id: chatId, projectId, participants: [], equippedInventory: { [wearer]: carried } } as never;
    const outcome = await whileReadsFail(mountIndex(), membership.matches, () => resetInventoryToDefaults(repos(), chat, wearer, 'user-1'));
    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    expect((await repos().chats.getEquippedInventory(chatId))[wearer]).toEqual(carried);
  });

  it('whose shelves a kit can reach is not answered from the groups that happened to be read', async () => {
    const outcome = await whileReadsFail(mountIndex(), membership.matches, () => groupLocationsForCharacter(wearer));
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED', name: 'ReachUnreadableError' });
  });

  it('"you are in no groups" is never the answer when the memberships could not be read', async () => {
    const ask = () => executeSelfInventoryTool({ sections: ['vaultAccess.groups'] }, { userId: 'user-1', characterId: wearer, chatId });
    expect((await ask()).vaultAccess?.groups).toMatchObject({ available: true });
    const outcome = await whileReadsFail(mountIndex(), membership.matches, ask);
    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.result?.vaultAccess?.groups).toMatchObject({ available: false, reason: 'error' });
  });

  it('an outfit does not lose the slots of a piece that could not be read', async () => {
    const location = await vault();
    const outfit = await outfitOf(location);
    const edit = { componentItemIds: [garments.group.id, garments.character.id] };
    const lookUp = componentLookupFor as (...args: unknown[]) => ReturnType<typeof componentLookupFor>;
    const outcome = await whileReadsFail(mountIndex(), membership.matches, async () =>
      updateItem(location, outfit, edit, { lookup: await lookUp(repos(), location, edit.componentItemIds) }));
    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED', name: 'ReachUnreadableError' });
  });
});

// Last: it puts the wearer in a second group.
describe('a list of what the groups hold, with one group of two that cannot be read', () => {
  let coxes: string;
  let playedChat: string;
  const context = () => ({ repos: repos() }) as never;
  const stores = async () => (await handleGetGroupStores(playedChat, context())).json();
  const scenarios = async () =>
    (await handleGroupScenarios(new Request(`http://localhost/api/v1/groups?action=scenarios&characterIds=${wearer}`), context())).json();

  beforeAll(async () => {
    coxes = (await repos().groups.create({ name: 'The Coxes' } as never)).id;
    await repos().groupCharacterMembers.addMember(coxes, wearer);
    for (const id of [groupId, coxes]) {
      const shelf = (await resolveScenarioLocation('group', id, repos(), { ensure: true }))!;
      await shelf.create({ filename: 'Race day', name: 'Race day', body: 'The river is high.' } as never);
    }
    playedChat = (await repos().chats.create({
      title: 'The weir', tags: [], contextSummary: null,
      participants: [{ id: crypto.randomUUID(), type: 'CHARACTER', characterId: wearer, controlledBy: 'user', status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
    } as never)).id;
  });
  const storeOf = async (id: string) => (await repos().groups.findByIdRaw(id))!.officialMountPointId!;
  const idsOf = (list: Array<{ id?: string; groupId?: string }>) => list.map((one) => one.groupId ?? one.id).sort();

  it('says that nothing is unread on a sound instance', async () => {
    expect(await scenarios()).toMatchObject({ unread: [], groupScenarios: [{ groupId: coxes }, { groupId }] });
    const answer = await stores();
    expect(idsOf(answer.stores)).toEqual([await storeOf(groupId), await storeOf(coxes)].sort());
    expect(answer.unread).toEqual([]);
  });

  it('gives the scenarios of the sound group and names the other', async () => {
    const answer = await during(groupPointer, scenarios);
    expect(idsOf(answer.groupScenarios)).toEqual([coxes]);
    expect(answer.unread).toEqual([expect.objectContaining({ tier: 'group', ownerId: groupId })]);
  });

  it('gives the scenarios of every group when only the links of one cannot be read', async () => {
    const answer = await during(groupLinks, scenarios);
    expect(idsOf(answer.groupScenarios)).toEqual([groupId, coxes].sort());
    expect(answer.unread).toEqual([]);
  });

  it('does not answer "no scenarios" when the memberships cannot be read', async () => {
    const outcome = await whileReadsFail(mountIndex(), membership.matches, scenarios);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED', name: 'ReachUnreadableError' });
  });

  it('gives the stores that were found and names the group whose stores were not', async () => {
    const official = await storeOf(groupId);
    // Its row and its links: either is enough to find the store.
    const rest = await whileReadsFail(mountIndex(), groupLinks.matches, () => during(groupPointer, stores));
    expect(idsOf(rest.result.stores)).toEqual([await storeOf(coxes)]);
    expect(tiersOf(rest.result.unread)).toEqual(['group']);
    // And the row of the store itself.
    const answer = await during({ what: '', tier: 'group', db: mountIndex, matches: readOf('doc_mount_points', () => official) }, stores);
    expect(idsOf(answer.stores)).toEqual([await storeOf(coxes)]);
    expect(tiersOf(answer.unread)).toEqual(['group']);
  });
});
