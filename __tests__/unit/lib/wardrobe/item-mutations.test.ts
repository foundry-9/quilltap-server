/**
 * Item mutations (`lib/wardrobe/item-mutations.ts`) — the one way a wardrobe
 * item is created or edited. Pins the composite `types` rule (widen, never
 * narrow — bug 195), the idempotent archive flag (bug 188), the create-body
 * defaults, and which tiers a composite may gather components from.
 */

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const mockLoadWearablePool = jest.fn();
jest.mock('@/lib/wardrobe/pool', () => ({
  loadWearablePool: (...args: unknown[]) => mockLoadWearablePool(...args),
}));

const mockReadGeneralWardrobe = jest.fn();
jest.mock('@/lib/mount-index/general-wardrobe', () => ({
  readGeneralWardrobe: (...args: unknown[]) => mockReadGeneralWardrobe(...args),
}));

const {
  componentLookupFor,
  createItem,
  setItemArchived,
  updateItem,
  validateComponentRefs,
  moveItemsToFolder,
  updateItemImagePrompts,
  changePronounGuidance,
} = require('@/lib/wardrobe/item-mutations') as typeof import('@/lib/wardrobe/item-mutations');
const { buildCompositeTypes } = require('@/lib/wardrobe/composite-types') as typeof import('@/lib/wardrobe/composite-types');
const { resolveWardrobeFolder } = require('@/lib/wardrobe/folders') as typeof import('@/lib/wardrobe/folders');

import type { WardrobeItem, WardrobeItemType } from '@/lib/schemas/wardrobe.types';

const CHAR_ID = 'char-1';
const STAMP = '2026-01-01T00:00:00.000Z';
const ARCHIVED = '2026-02-02T00:00:00.000Z';

function item(id: string, types: WardrobeItemType[], extra: Partial<WardrobeItem> = {}): WardrobeItem {
  return {
    id,
    characterId: CHAR_ID,
    title: id,
    types,
    componentItemIds: [],
    isDefault: false,
    replace: false,
    archivedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  } as WardrobeItem;
}

const shirt = item('shirt', ['top']);
const trousers = item('trousers', ['bottom']);
const boots = item('boots', ['footwear']);
const LOOKUP = new Map([shirt, trousers, boots].map((i) => [i.id, i]));

type Patch = { id: string; patch: Partial<WardrobeItem> };
type PatchSource = Patch[] | ((current: readonly WardrobeItem[]) => Patch[]);

/**
 * Resolve what a fake `updateMany` was given: fixed patches as they are, a
 * plan run against `items` (the folder as the write chain would read it).
 */
function planned(source: PatchSource, items: readonly WardrobeItem[]): Patch[] {
  return typeof source === 'function' ? source(items) : source;
}

function makeLocation(overrides: Record<string, unknown> = {}) {
  return {
    scope: 'character' as const,
    id: CHAR_ID,
    mountPointId: 'vault-1',
    characterId: CHAR_ID as string | null,
    origin: { scope: 'character' as const, id: CHAR_ID, name: 'Ada' },
    readItems: jest.fn(async () => [] as WardrobeItem[]),
    findItem: jest.fn(async () => null),
    create: jest.fn(async (i: WardrobeItem) => i),
    update: jest.fn(async (id: string, patch: Partial<WardrobeItem>) => ({ ...item(id, ['top']), ...patch })),
    delete: jest.fn(async () => true),
    writableMountPointId: jest.fn(async () => 'vault-1'),
    // The real resolver over this wardrobe's (fixture) folders.
    resolveFolder: jest.fn(async (requested: string) =>
      resolveWardrobeFolder(['Formal', 'Hats: Summer', 'Accessories/images'], requested),
    ),
    updateMany: jest.fn(async (source: PatchSource) =>
      planned(source, []).map(({ id, patch }) => ({ ...item(id, ['top']), ...patch })),
    ),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('buildCompositeTypes', () => {
  it('unions the components with any designated extras, in canonical slot order', () => {
    expect(buildCompositeTypes([boots, shirt], ['accessories'])).toEqual(['top', 'footwear', 'accessories']);
  });

  it('never narrows below what was designated', () => {
    expect(buildCompositeTypes([shirt], ['top', 'bottom', 'hair'])).toEqual(['top', 'bottom', 'hair']);
  });
});

describe('validateComponentRefs', () => {
  it('splits found from missing, deduplicating', () => {
    expect(validateComponentRefs(LOOKUP, ['shirt', 'ghost', 'shirt', 'boots'])).toEqual({
      components: [shirt, boots],
      missing: ['ghost'],
    });
  });
});

describe('createItem', () => {
  it('applies the create-body defaults and stamps an id', async () => {
    const location = makeLocation();
    const created = await createItem(location as never, {
      title: 'Cravat',
      types: ['accessories'],
      description: '   ',
    } as never);

    expect(location.create).toHaveBeenCalledTimes(1);
    expect(created).toMatchObject({
      title: 'Cravat',
      characterId: CHAR_ID,
      types: ['accessories'],
      componentItemIds: [],
      description: null,
      isDefault: false,
      replace: false,
      archivedAt: null,
      imageFileId: null,
      migratedFromClothingRecordId: null,
    });
    expect(created.id).toMatch(/[0-9a-f-]{36}/);
  });

  it('owns a shared-tier item to no character', async () => {
    const location = makeLocation({ scope: 'project', id: 'p1', characterId: null });
    const created = await createItem(location as never, { title: 'Apron', types: ['top'] } as never);
    expect(created.characterId).toBeNull();
  });

  it("derives a composite's types from its components plus what it designates", async () => {
    const location = makeLocation();
    const created = await createItem(
      location as never,
      { title: 'Riding kit', types: ['accessories'], componentItemIds: ['shirt', 'boots'] } as never,
      { lookup: LOOKUP },
    );
    expect(created.types).toEqual(['top', 'footwear', 'accessories']);
  });

  it("keeps the body's types for a composite when no lookup is given", async () => {
    const location = makeLocation();
    const created = await createItem(
      location as never,
      { title: 'Kit', types: ['top'], componentItemIds: ['shirt', 'boots'] } as never,
    );
    expect(created.types).toEqual(['top']);
  });

  it('preserves identity and history for a transfer', async () => {
    const location = makeLocation();
    const created = await createItem(location as never, { title: 'Coat', types: ['top'] } as never, {
      preserve: { id: 'kept', createdAt: STAMP, updatedAt: STAMP, archivedAt: ARCHIVED, imageFileId: 'f1' },
    });
    expect(created).toMatchObject({ id: 'kept', createdAt: STAMP, archivedAt: ARCHIVED, imageFileId: 'f1' });
  });
});

describe('updateItem — composite types widen, never narrow (bug 195)', () => {
  const kit = item('kit', ['top', 'bottom', 'accessories'], { componentItemIds: ['shirt', 'trousers'] });

  it('keeps every slot the composite already claimed when components change without restating types', async () => {
    const location = makeLocation();
    await updateItem(location as never, kit, { componentItemIds: ['shirt', 'boots'] }, { lookup: LOOKUP });

    const patch = location.update.mock.calls[0][1] as Partial<WardrobeItem>;
    // bottom stays (already claimed), footwear joins (new component), accessories stays (designated).
    expect(patch.types).toEqual(['top', 'bottom', 'footwear', 'accessories']);
    expect(patch.componentItemIds).toEqual(['shirt', 'boots']);
  });

  it('restated types are the new designation, still widened over the components', async () => {
    const location = makeLocation();
    await updateItem(location as never, kit, { types: ['hair'] }, { lookup: LOOKUP });

    const patch = location.update.mock.calls[0][1] as Partial<WardrobeItem>;
    expect(patch.types).toEqual(['top', 'bottom', 'hair']);
  });

  it('leaves types alone for an edit that touches neither components nor types', async () => {
    const location = makeLocation();
    await updateItem(location as never, kit, { description: 'Pressed.' }, { lookup: LOOKUP });

    const patch = location.update.mock.calls[0][1] as Partial<WardrobeItem>;
    expect(patch).toEqual({ description: 'Pressed.' });
  });

  it('does not touch a leaf garment\'s types', async () => {
    const location = makeLocation();
    await updateItem(location as never, shirt, { types: ['top', 'accessories'] }, { lookup: LOOKUP });
    expect((location.update.mock.calls[0][1] as Partial<WardrobeItem>).types).toEqual(['top', 'accessories']);
  });
});

describe('updateItem — the archived flag', () => {
  it('stamps archivedAt when archiving', async () => {
    const location = makeLocation();
    await updateItem(location as never, shirt, { archived: true });
    const patch = location.update.mock.calls[0][1] as Partial<WardrobeItem>;
    expect(typeof patch.archivedAt).toBe('string');
    expect(patch).not.toHaveProperty('archived');
  });

  it('keeps the original stamp when re-archiving', async () => {
    const location = makeLocation();
    await updateItem(location as never, { ...shirt, archivedAt: ARCHIVED }, { archived: true, title: 'Old shirt' });
    expect(location.update.mock.calls[0][1]).toEqual({ title: 'Old shirt' });
  });

  it('clears archivedAt when restoring', async () => {
    const location = makeLocation();
    await updateItem(location as never, { ...shirt, archivedAt: ARCHIVED }, { archived: false });
    expect(location.update.mock.calls[0][1]).toEqual({ archivedAt: null });
  });
});

describe('setItemArchived — idempotent (bug 188)', () => {
  it('archives an active item', async () => {
    const location = makeLocation();
    const result = await setItemArchived(location as never, shirt, true);
    expect(result.changed).toBe(true);
    expect(location.update).toHaveBeenCalledWith('shirt', { archivedAt: expect.any(String) });
  });

  it('returns an already-archived item untouched, keeping its date', async () => {
    const location = makeLocation();
    const archived = { ...shirt, archivedAt: ARCHIVED };
    const result = await setItemArchived(location as never, archived, true);
    expect(result).toEqual({ item: archived, changed: false });
    expect(location.update).not.toHaveBeenCalled();
  });

  it('restoring an active item is a no-op', async () => {
    const location = makeLocation();
    const result = await setItemArchived(location as never, shirt, false);
    expect(result.changed).toBe(false);
    expect(location.update).not.toHaveBeenCalled();
  });

  it('reports no change when the item vanished under it', async () => {
    const location = makeLocation({ update: jest.fn(async () => null) });
    expect(await setItemArchived(location as never, shirt, true)).toEqual({ item: null, changed: false });
  });
});

describe('componentLookupFor', () => {
  it("is the character's whole wearable pool for a vault", async () => {
    const byId = new Map([['sash', item('sash', ['accessories'])]]);
    mockLoadWearablePool.mockResolvedValue({ byId, unread: [] });
    const repos = {} as never;
    const projectTier = { mountPointIds: ['mp-1'], unread: [] };

    const lookup = await componentLookupFor(repos, makeLocation() as never, ['sash', 'gone'], projectTier);

    expect(lookup).toBe(byId);
    expect(mockLoadWearablePool).toHaveBeenCalledWith(repos, CHAR_ID, projectTier);
    expect(mockReadGeneralWardrobe).not.toHaveBeenCalled();
  });

  it('refuses while part of the reach is unread, but only when a named piece was not found (5.1, S1.P17)', async () => {
    const byId = new Map([['sash', item('sash', ['accessories'])]]);
    mockLoadWearablePool.mockResolvedValue({ byId, unread: [{ tier: 'group', ownerId: 'g1', error: 'locked' }] });

    await expect(componentLookupFor({} as never, makeLocation() as never, ['sash'])).resolves.toBe(byId);
    await expect(componentLookupFor({} as never, makeLocation() as never, ['sash', 'cape'])).rejects.toMatchObject({
      name: 'ReachUnreadableError',
      code: 'READ_FAILED',
    });
  });

  it("is the store's own folder plus General for a shared tier, the folder winning", async () => {
    mockReadGeneralWardrobe.mockResolvedValue([item('hat', ['accessories'], { title: 'General hat' })]);
    const location = makeLocation({
      scope: 'group',
      id: 'g1',
      characterId: null,
      readItems: jest.fn(async () => [item('hat', ['accessories'], { title: 'Group hat' }), item('cloak', ['top'])]),
    });

    const lookup = await componentLookupFor({} as never, location as never, []);

    expect(mockReadGeneralWardrobe).toHaveBeenCalledWith(true);
    expect(location.readItems).toHaveBeenCalledWith(true);
    expect(lookup.get('hat')!.title).toBe('Group hat');
    expect(lookup.has('cloak')).toBe(true);
    expect(mockLoadWearablePool).not.toHaveBeenCalled();
  });

  it('is just its own folder for General', async () => {
    const location = makeLocation({
      scope: 'general',
      id: null,
      characterId: null,
      readItems: jest.fn(async () => [item('hat', ['accessories'])]),
    });
    const lookup = await componentLookupFor({} as never, location as never, []);
    expect(mockReadGeneralWardrobe).not.toHaveBeenCalled();
    expect(Array.from(lookup.keys())).toEqual(['hat']);
  });
});

describe('folders', () => {
  it('a create files into an existing folder as stored, and normalises a new one', async () => {
    const location = makeLocation();
    const hand = await createItem(location as never, { title: 'Boater', types: ['accessories'], folder: 'hats: summer' } as never);
    expect(hand.folder).toBe('Hats: Summer');
    const fresh = await createItem(location as never, { title: 'Cape', types: ['top'], folder: 'formal/Rainy: days' } as never);
    expect(fresh.folder).toBe('Formal/Rainy_ days');
    const root = await createItem(location as never, { title: 'Coat', types: ['top'] } as never);
    expect(root.folder).toBe('');
  });

  it('an update naming the folder the item is already in moves nothing — even a hand-made one', async () => {
    const location = makeLocation();
    const hat = { ...item('hat', ['accessories']), folder: 'Accessories/images' };
    await updateItem(location as never, hat, { description: 'Straw.', folder: 'accessories/images' });
    const patch = location.update.mock.calls[0][1] as Partial<WardrobeItem>;
    expect(patch).not.toHaveProperty('folder');
    expect(location.resolveFolder).not.toHaveBeenCalled();
  });

  it('an update that changes folder resolves it', async () => {
    const location = makeLocation();
    await updateItem(location as never, item('coat', ['top']), { folder: 'formal' });
    expect((location.update.mock.calls[0][1] as Partial<WardrobeItem>).folder).toBe('Formal');
  });

  it('moveItemsToFolder files a batch in one updateMany that refuses missing ids', async () => {
    const location = makeLocation();
    const moved = await moveItemsToFolder(location as never, ['a', 'b', 'a'], 'formal');
    expect(location.updateMany).toHaveBeenCalledWith(
      [
        { id: 'a', patch: { folder: 'Formal' } },
        { id: 'b', patch: { folder: 'Formal' } },
      ],
      { requireAll: true },
    );
    expect(moved.map((i) => i.folder)).toEqual(['Formal', 'Formal']);
  });
});

describe('updateItemImagePrompts', () => {
  it('writes clamped cues in one projection, skipping composites and strangers', async () => {
    const outfit = item('outfit', ['top', 'bottom'], { componentItemIds: ['shirt', 'trousers'] });
    const folder = [shirt, boots, outfit];
    const location = makeLocation({
      updateMany: jest.fn(async (source: PatchSource) =>
        planned(source, folder).map(({ id, patch }) => ({ ...item(id, ['top']), ...patch })),
      ),
    });
    const long = Array.from({ length: 60 }, () => 'wool').join(' ');
    const written = await updateItemImagePrompts(location as never, [
      { itemId: 'shirt', imagePrompt: '**white linen shirt**.' },
      { itemId: 'boots', imagePrompt: long },
      { itemId: 'outfit', imagePrompt: 'should not land' },
      { itemId: 'missing', imagePrompt: 'nor this' },
    ]);
    expect(location.updateMany).toHaveBeenCalledTimes(1);
    const patches = planned((location.updateMany as jest.Mock).mock.calls[0][0] as PatchSource, folder) as Array<{
      id: string;
      patch: { imagePrompt: string };
    }>;
    expect(patches.map((p) => p.id)).toEqual(['shirt', 'boots']);
    expect(patches[0].patch.imagePrompt).toBe('white linen shirt');
    expect(patches[1].patch.imagePrompt.length).toBeLessThanOrEqual(200);
    expect(written).toHaveLength(2);
  });

  it('writes nothing when nothing applies', async () => {
    const location = makeLocation();
    expect(await updateItemImagePrompts(location as never, [{ itemId: 'x', imagePrompt: 'y' }])).toEqual([]);
    expect(await updateItemImagePrompts(location as never, [])).toEqual([]);
    // The empty request never reaches the folder; the stranger is planned to nothing.
    expect(location.updateMany).toHaveBeenCalledTimes(1);
    expect(planned((location.updateMany as jest.Mock).mock.calls[0][0] as PatchSource, [])).toEqual([]);
  });
});

describe('changePronounGuidance — the batch door for guidance', () => {
  // The spec's worked example.
  const romp = item('romp', ['top', 'bottom'], { componentItemIds: ['overalls', 'flannel', 'bandana'] });
  const overalls = item('overalls', ['bottom']);
  const flannel = item('flannel', ['top'], { pronounGuidance: ['he', 'she'] });
  const bandana = item('bandana', ['head' as WardrobeItemType], { pronounGuidance: ['she'] });
  const SHE = { op: 'add', subject: 'she' } as const;

  // The plan runs against the folder as read inside the write chain; the
  // fake records what each plan produced (`written`), as the real writer
  // would project it — an empty plan projects nothing.
  function locationWith(items: WardrobeItem[]) {
    const byId = new Map(items.map((i) => [i.id, i]));
    const written: Patch[][] = [];
    const location = makeLocation({
      updateMany: jest.fn(async (source: PatchSource) => {
        const patches = planned(source, items);
        if (patches.length > 0) written.push(patches);
        return patches.map(({ id, patch }) => ({ ...(byId.get(id) as WardrobeItem), ...patch }));
      }),
    });
    return Object.assign(location, { written });
  }
  const patchesOf = (location: { written: Patch[][] }) => location.written[0];

  it('changes a leaf alone, planned inside the write chain rather than from an earlier read', async () => {
    const location = locationWith([overalls, flannel]);
    const result = await changePronounGuidance(location as never, {
      itemIds: ['overalls'],
      change: SHE,
      components: 'none',
    });
    expect(location.readItems).not.toHaveBeenCalled();
    expect(location.updateMany).toHaveBeenCalledWith(expect.any(Function), { requireAll: true });
    expect(location.written).toEqual([[{ id: 'overalls', patch: { pronounGuidance: ['she'] } }]]);
    expect(result.items.map((i) => i.id)).toEqual(['overalls']);
    expect(result.componentsChanged).toBe(0);
  });

  it("leaves an outfit's pieces alone under components: 'none'", async () => {
    const location = locationWith([romp, overalls, flannel, bandana]);
    const result = await changePronounGuidance(location as never, {
      itemIds: ['romp'],
      change: SHE,
      components: 'none',
    });
    expect(patchesOf(location).map((p) => p.id)).toEqual(['romp']);
    expect(result.componentsChanged).toBe(0);
  });

  it("applies the same tick to each piece under 'apply', rewriting none that already has it", async () => {
    const location = locationWith([romp, overalls, flannel, bandana]);
    const result = await changePronounGuidance(location as never, {
      itemIds: ['romp'],
      change: SHE,
      components: 'apply',
    });
    expect(location.written).toHaveLength(1);
    expect(patchesOf(location)).toEqual([
      { id: 'romp', patch: { pronounGuidance: ['she'] } },
      { id: 'overalls', patch: { pronounGuidance: ['she'] } },
    ]);
    expect(result.componentsChanged).toBe(1);
  });

  it('a piece keeps its other sets when one is unticked', async () => {
    const outfit = { ...romp, pronounGuidance: ['he'] } as WardrobeItem;
    const location = locationWith([outfit, overalls, flannel, bandana]);
    await changePronounGuidance(location as never, {
      itemIds: ['romp'],
      change: { op: 'remove', subject: 'he' },
      components: 'apply',
    });
    expect(patchesOf(location)).toEqual([
      { id: 'romp', patch: { pronounGuidance: [] } },
      { id: 'flannel', patch: { pronounGuidance: ['she'] } },
    ]);
  });

  it('reaches a nested outfit and its pieces, archived ones included', async () => {
    const inner = item('inner', ['head' as WardrobeItemType], { componentItemIds: ['bandana', 'cap'] });
    const cap = item('cap', ['head' as WardrobeItemType], { archivedAt: ARCHIVED });
    const outer = item('outer', ['top'], { componentItemIds: ['overalls', 'inner'] });
    const location = locationWith([outer, inner, overalls, bandana, cap]);
    const result = await changePronounGuidance(location as never, {
      itemIds: ['outer'],
      change: SHE,
      components: 'apply',
    });
    expect(patchesOf(location).map((p) => p.id)).toEqual(['outer', 'overalls', 'inner', 'cap']);
    expect(result.componentsChanged).toBe(3);
  });

  it('ignores a component id that is not in this wardrobe', async () => {
    const outfit = item('outfit', ['top'], { componentItemIds: ['overalls', 'from-general'] });
    const location = locationWith([outfit, overalls]);
    await changePronounGuidance(location as never, { itemIds: ['outfit'], change: SHE, components: 'apply' });
    expect(patchesOf(location).map((p) => p.id)).toEqual(['outfit', 'overalls']);
  });

  it('refuses an unknown item id, naming it, and writes nothing', async () => {
    const location = locationWith([overalls]);
    await expect(
      changePronounGuidance(location as never, {
        itemIds: ['overalls', 'stranger'],
        change: SHE,
        components: 'apply',
      }),
    ).rejects.toThrow(/stranger/);
    expect(location.written).toEqual([]);
  });

  it('writes nothing for a change that changes nothing', async () => {
    const location = locationWith([bandana]);
    const result = await changePronounGuidance(location as never, {
      itemIds: ['bandana'],
      change: SHE,
      components: 'none',
    });
    expect(result).toEqual({ items: [], componentsChanged: 0 });
    expect(location.written).toEqual([]);
  });

  it('Everyone clears the list on the outfit and on every piece that had one', async () => {
    const outfit = { ...romp, pronounGuidance: ['she'] } as WardrobeItem;
    const location = locationWith([outfit, overalls, flannel, bandana]);
    const result = await changePronounGuidance(location as never, {
      itemIds: ['romp'],
      change: { op: 'clear' },
      components: 'apply',
    });
    expect(patchesOf(location)).toEqual([
      { id: 'romp', patch: { pronounGuidance: [] } },
      { id: 'flannel', patch: { pronounGuidance: [] } },
      { id: 'bandana', patch: { pronounGuidance: [] } },
    ]);
    expect(result.componentsChanged).toBe(2);
  });
});
