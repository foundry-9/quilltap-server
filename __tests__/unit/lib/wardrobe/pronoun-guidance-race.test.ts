/**
 * Two quick pronoun-guidance changes to one Wardrobe item must both land
 * (#450). `changePronounGuidance` plans its patches inside the folder's write
 * chain, so a second request computes its new list from what the first one
 * wrote rather than from the same old list.
 *
 * Runs the real `changePronounGuidance` → `locationForMount` →
 * `updateManyInMount` chain over an in-memory folder whose reads and writes
 * yield, so two un-awaited calls genuinely overlap.
 */

import { describe, expect, it, beforeEach } from '@jest/globals';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({ getGeneralMountPointId: jest.fn() }));
jest.mock('@/lib/wardrobe/expand-composites', () => ({ detectComponentCycles: jest.fn(() => []) }));

const store: { items: WardrobeItem[] } = { items: [] };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const readMock = jest.fn(async () => {
  await tick();
  return { items: store.items.map((i) => ({ ...i })) };
});
jest.mock('@/lib/wardrobe/vault-readers', () => ({
  readCharacterVaultWardrobe: () => readMock(),
}));

const projectMock = jest.fn(async (_mp: string, _owner: string, items: WardrobeItem[]) => {
  await tick();
  store.items = items.map((i) => ({ ...i }));
});
jest.mock('@/lib/wardrobe/vault-sync', () => ({
  projectVaultWardrobe: (...a: [string, string, WardrobeItem[]]) => projectMock(...a),
}));

import { changePronounGuidance, updateItemImagePrompts } from '@/lib/wardrobe/item-mutations';
import { locationForMount } from '@/lib/wardrobe/location';

const MOUNT = { mountPointId: 'm-race', scope: 'project' as const, characterId: null };
const ORIGIN = { scope: 'project' as const, id: 'proj-1', name: 'Project' };

function item(id: string, extra: Partial<WardrobeItem> = {}): WardrobeItem {
  return {
    id,
    characterId: null,
    title: id,
    description: null,
    types: ['top'],
    componentItemIds: [],
    isDefault: false,
    replace: false,
    folder: '',
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  } as WardrobeItem;
}

beforeEach(() => {
  store.items = [];
  readMock.mockClear();
  projectMock.mockClear();
});

describe('changePronounGuidance under overlapping requests (#450)', () => {
  it('keeps both ticks when two changes to one item overlap', async () => {
    store.items = [item('waistcoat')];
    const location = locationForMount(MOUNT, 'proj-1', ORIGIN);

    const [first, second] = await Promise.all([
      changePronounGuidance(location, {
        itemIds: ['waistcoat'],
        change: { op: 'add', subject: 'she' },
        components: 'none',
      }),
      changePronounGuidance(location, {
        itemIds: ['waistcoat'],
        change: { op: 'add', subject: 'he' },
        components: 'none',
      }),
    ]);

    expect(first.items).toHaveLength(1);
    expect(second.items).toHaveLength(1);
    const stored = store.items.find((i) => i.id === 'waistcoat')!;
    expect([...(stored.pronounGuidance ?? [])].sort()).toEqual(['he', 'she']);
    expect(projectMock).toHaveBeenCalledTimes(2);
  });

  it('a second request that would change nothing after the first writes nothing', async () => {
    store.items = [item('waistcoat')];
    const location = locationForMount(MOUNT, 'proj-1', ORIGIN);

    const [first, second] = await Promise.all([
      changePronounGuidance(location, {
        itemIds: ['waistcoat'],
        change: { op: 'add', subject: 'she' },
        components: 'none',
      }),
      changePronounGuidance(location, {
        itemIds: ['waistcoat'],
        change: { op: 'add', subject: 'she' },
        components: 'none',
      }),
    ]);

    expect(first.items).toHaveLength(1);
    expect(second).toEqual({ items: [], componentsChanged: 0 });
    expect(projectMock).toHaveBeenCalledTimes(1);
    expect(store.items[0].pronounGuidance).toEqual(['she']);
  });

  it('refuses an id gone from the folder, judged inside the chain, writing nothing', async () => {
    store.items = [item('waistcoat')];
    const location = locationForMount(MOUNT, 'proj-1', ORIGIN);
    await expect(
      changePronounGuidance(location, {
        itemIds: ['waistcoat', 'stranger'],
        change: { op: 'add', subject: 'she' },
        components: 'none',
      }),
    ).rejects.toThrow(/stranger/);
    expect(projectMock).not.toHaveBeenCalled();
  });
});

describe('updateItemImagePrompts plans inside the chain', () => {
  it('skips an item that became a composite before the batch ran', async () => {
    store.items = [item('shirt'), item('outfit', { componentItemIds: ['shirt'] })];
    const location = locationForMount(MOUNT, 'proj-1', ORIGIN);
    const written = await updateItemImagePrompts(location, [
      { itemId: 'shirt', imagePrompt: 'white linen shirt' },
      { itemId: 'outfit', imagePrompt: 'should not land' },
    ]);
    expect(written.map((i) => i.id)).toEqual(['shirt']);
    expect(store.items.find((i) => i.id === 'outfit')!.imagePrompt).toBeUndefined();
  });
});
