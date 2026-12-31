/**
 * The one wardrobe route factory behind all four tiers (character vault,
 * group store, project store, Quilltap General).
 *
 * Every tier resolves through the real `resolveWardrobeLocation`; only the
 * folder I/O, store provisioning and the instance setting are mocked. The
 * behaviours worth pinning are the ones whose failure is quiet:
 *
 *   - **`?action=instructions` must not fall through to the item CRUD.**
 *   - **The collection GET honours `?includeArchived`.**
 *   - **Every item read or written carries `origin` and `wear`** — GET, POST
 *     and PUT alike; a POST answers `{ wardrobeItem }` only.
 *   - **Archiving is idempotent.** Re-archiving keeps the original stamp.
 *   - **A component cycle is a 400, not a 500** — on every tier.
 *   - **A PUT checks the item exists before the picture choice.**
 *   - **A character is the requesting user's, or a 404.**
 *   - **An archived character's vault refuses writes with a 409.**
 *   - **An unprovisioned General lists as empty**, not as an error.
 *   - **No GET provisions a store** — a project or group with no store yet
 *     lists as empty, and its instructions read as null.
 *   - **`?action=duplicate` copies through `createItem`**, titled by
 *     `nextCopyTitle`, in the original's folder.
 *   - **The character's `?shared=true` is the wearable pool**, merged on the
 *     server: character > group > project > General, archived items dropped
 *     per tier before shadowing (or the full lists shadowed under
 *     `?includeArchived`), the project tier every linked store official
 *     first, `origin` and `wear` on every item, nothing provisioned.
 */

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler:
    (handler: (req: never, ctx: never, params: never) => Promise<unknown>) => handler,
  withActionDispatch: jest.requireActual('@/lib/api/middleware/actions').withActionDispatch,
}));

jest.mock('@/lib/wardrobe/vault-writes', () => {
  class WardrobeComponentCycleError extends Error {
    constructor(itemId: string) {
      super(`Wardrobe item ${itemId} would create a component cycle`);
      this.name = 'WardrobeComponentCycleError';
    }
  }
  return {
    WardrobeComponentCycleError,
    readMountItems: jest.fn(),
    createInMount: jest.fn(),
    updateInMount: jest.fn(),
    updateManyInMount: jest.fn(),
    guardDeleteInMount: async () => undefined,
    deleteInMount: jest.fn(),
    listFoldersInMount: jest.fn(),
    listFolderPathsInMount: jest.fn(async () => []),
    createFolderInMount: jest.fn(),
    renameFolderInMount: jest.fn(),
    deleteFolderInMount: jest.fn(),
    resolveWardrobeMount: jest.fn(),
  };
});

jest.mock('@/lib/characters/archive-guard', () => {
  class CharacterArchivedError extends Error {
    constructor(characterId: string) {
      super(`Character ${characterId} is archived`);
      this.name = 'CharacterArchivedError';
    }
  }
  return { CharacterArchivedError };
});

jest.mock('@/lib/instance-settings', () => ({ getGeneralMountPointId: jest.fn() }));
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({ ensureOwnerOfficialStore: jest.fn() }));
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn() }));
jest.mock('@/lib/mount-index/general-wardrobe', () => ({ readGeneralWardrobe: jest.fn() }));
jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({
  resolveGroupMountsForCharacter: jest.fn(),
  resolveProjectMountPointIds: jest.fn(),
}));
// The real pool, with its loader a mock: the create path asserts on the call,
// and the merged read (`?shared=true`) runs the actual loader.
jest.mock('@/lib/wardrobe/pool', () => ({
  ...jest.requireActual('@/lib/wardrobe/pool'),
  loadWearablePool: jest.fn(),
}));

jest.mock('@/lib/wardrobe/wardrobe-instructions', () => ({
  readWardrobeInstructionsFile: jest.fn(),
  writeWardrobeInstructionsFile: jest.fn(),
}));

// Pictures: the PUT validates a hand-set `imageFileId` and the DELETE drops the
// item's pictures, both through lib/wardrobe/item-images (tested on its own).
jest.mock('@/lib/wardrobe/item-images', () => {
  class ForeignWardrobeImageError extends Error {}
  return {
    ForeignWardrobeImageError,
    assertItemImageChoice: jest.fn(async () => undefined),
    cleanupItemImages: jest.fn(async () => undefined),
    carryItemImages: jest.fn(async () => ({ fileIdMap: new Map(), pendingMove: { repoints: [] } })),
  };
});

import {
  createWardrobeCollectionHandlers,
  createWardrobeItemHandlers,
} from '@/lib/wardrobe/routes/wardrobe-route-factory';
import {
  WardrobeComponentCycleError,
  createInMount,
  deleteInMount,
  readMountItems,
  resolveWardrobeMount,
  updateInMount,
  updateManyInMount,
  listFoldersInMount,
  listFolderPathsInMount,
  createFolderInMount,
  renameFolderInMount,
  deleteFolderInMount,
} from '@/lib/wardrobe/vault-writes';
import { sqliteError } from '@/__tests__/helpers/sqlite-fault';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { readGeneralWardrobe } from '@/lib/mount-index/general-wardrobe';
import {
  resolveGroupMountsForCharacter,
  resolveProjectMountPointIds,
} from '@/lib/mount-index/tiered-mount-pool';
import { loadWearablePool } from '@/lib/wardrobe/pool';
import {
  readWardrobeInstructionsFile,
  writeWardrobeInstructionsFile,
} from '@/lib/wardrobe/wardrobe-instructions';
import {
  ForeignWardrobeImageError,
  assertItemImageChoice,
  cleanupItemImages,
} from '@/lib/wardrobe/item-images';
import type { WardrobeScope } from '@/lib/wardrobe/location';
import { wardrobeCollectionRoute, wardrobeItemRoute } from '@/lib/api/contract/families/wardrobe'

const mockReadItems = jest.mocked(readMountItems);
const mockCreate = jest.mocked(createInMount);
const mockUpdate = jest.mocked(updateInMount);
const mockUpdateMany = jest.mocked(updateManyInMount);
/** The patches each `updateManyInMount` call wrote, a plan resolved. */
const resolvedPatches: Array<Array<{ id: string; patch: unknown }>> = [];
const mockDelete = jest.mocked(deleteInMount);
const mockResolveMount = jest.mocked(resolveWardrobeMount);
const mockGeneralMount = jest.mocked(getGeneralMountPointId);
const mockEnsureStore = jest.mocked(ensureOwnerOfficialStore);
const mockEnsureFolder = jest.mocked(ensureFolderPath);
const mockReadGeneral = jest.mocked(readGeneralWardrobe);
const mockGroupMounts = jest.mocked(resolveGroupMountsForCharacter);
const mockProjectMounts = jest.mocked(resolveProjectMountPointIds);
const mockLoadPool = jest.mocked(loadWearablePool);
const mockReadInstructions = jest.mocked(readWardrobeInstructionsFile);
const mockWriteInstructions = jest.mocked(writeWardrobeInstructionsFile);
const mockAssertImageChoice = jest.mocked(assertItemImageChoice);
const mockCleanupItemImages = jest.mocked(cleanupItemImages);

const CHAR_ID = 'char-1';
const PROJECT = { id: 'proj-1', name: 'The Estate', officialMountPointId: 'mount-1' };
const GROUP = { id: 'group-1', name: 'The Drones Club', officialMountPointId: 'gmount-1' };
const CHARACTER = {
  id: CHAR_ID,
  name: 'Vivienne',
  characterDocumentMountPointId: 'vault-1',
  archivedAt: null,
};

const PROJECT_ORIGIN = { scope: 'project', id: 'proj-1', name: 'The Estate' };
const GROUP_ORIGIN = { scope: 'group', id: 'group-1', name: 'The Drones Club' };
const CHARACTER_ORIGIN = { scope: 'character', id: CHAR_ID, name: 'Vivienne' };
const GENERAL_ORIGIN = { scope: 'general', id: null, name: 'Quilltap General' };

/** The canonical never-worn summary every read attaches by default. */
const NEVER_WORN = { wearCount: 0, firstWornAt: null, lastWornAt: null, lastWornChatId: null };

let findProject: jest.Mock;
let findGroup: jest.Mock;
let findByIdRaw: jest.Mock;
let removeEquippedItemFromAllChats: jest.Mock;
let deleteByItemIds: jest.Mock;
let findSummaries: jest.Mock;
let findHistory: jest.Mock;
let findChatById: jest.Mock;
let readSharedTiers: jest.Mock;
let findByCharacterId: jest.Mock;

function wardrobeItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'item-1',
    characterId: null,
    title: 'Greatcoat',
    description: null,
    imagePrompt: null,
    types: ['top'],
    componentItemIds: [],
    appropriateness: null,
    isDefault: false,
    replace: false,
    migratedFromClothingRecordId: null,
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const CONFIGS: Record<WardrobeScope, { logTag: string; logIdKey: string }> = {
  character: { logTag: '[Wardrobe v1]', logIdKey: 'characterId' },
  group: { logTag: '[Groups v1]', logIdKey: 'groupId' },
  project: { logTag: '[Projects v1]', logIdKey: 'projectId' },
  general: { logTag: '[Wardrobe Archetypes v1]', logIdKey: 'generalId' },
};

/**
 * The handlers as the `@/lib/api/middleware` mock leaves them: the mock's
 * `createContextParamsHandler` returns the inner handler as is, so it takes
 * the request context as a middle argument and the bare params as the third,
 * where the real handler type takes `{ params: Promise<P> }` second. Described once here, as parts 1 and 2 of the burn-down did.
 */
type AsMocked<H> = {
  [K in keyof H]: H[K] extends (req: infer R, route: { params: Promise<infer P> }) => infer Ret
    ? (req: R, ctx: never, params: P) => Ret
    : H[K];
};

function asMocked<H>(handlers: H): AsMocked<H> {
  return handlers as unknown as AsMocked<H>;
}

function collection(scope: WardrobeScope = 'project') {
  return asMocked(createWardrobeCollectionHandlers<{ id: string }>({
    contract: wardrobeCollectionRoute(),
    scope,
    paramsToId: ({ id }) => (scope === 'general' ? null : id),
    ...CONFIGS[scope],
  }));
}

function item(scope: WardrobeScope = 'project') {
  return asMocked(createWardrobeItemHandlers<{ id: string; itemId: string }>({
    contract: wardrobeItemRoute(),
    scope,
    paramsToId: ({ id }) => (scope === 'general' ? null : id),
    ...CONFIGS[scope],
  }));
}

const OWNER_ID: Record<WardrobeScope, string> = {
  character: CHAR_ID,
  group: 'group-1',
  project: 'proj-1',
  general: '',
};

/**
 * The request shape these handlers read: `url` for `readIncludeArchived`,
 * `url` for the action dispatcher, `method` for its log line, `json()` for
 * the body.
 */
function req(url: string, body?: unknown, method = 'GET') {
  return { url, method, json: async () => body } as never;
}

function ctx(userId = 'user-1') {
  return {
    user: { id: userId },
    repos: {
      projects: { findById: findProject, findByIdRaw: findProject },
      groups: { findById: findGroup, findByIdRaw: findGroup },
      characters: { findByIdRaw },
      chats: { removeEquippedItemFromAllChats, findById: findChatById },
      wardrobeWear: { deleteByItemIds, findSummaries, findHistory },
      wardrobe: { readSharedTiers, findByCharacterId },
    },
  } as never;
}

beforeEach(() => {
  jest.clearAllMocks();
  findProject = jest.fn(async (id: string) => (id === PROJECT.id ? PROJECT : null));
  findGroup = jest.fn(async (id: string) => (id === GROUP.id ? GROUP : null));
  findByIdRaw = jest.fn(async (id: string) => (id === CHAR_ID ? CHARACTER : null));
  removeEquippedItemFromAllChats = jest.fn().mockResolvedValue(undefined);
  deleteByItemIds = jest.fn().mockResolvedValue(undefined);
  findSummaries = jest.fn(async (ids: string[]) => new Map(ids.map((id) => [id, NEVER_WORN])));
  findHistory = jest.fn().mockResolvedValue({ ...NEVER_WORN, wearers: [] });
  findChatById = jest.fn().mockResolvedValue(null);
  readSharedTiers = jest.fn().mockResolvedValue([]);
  findByCharacterId = jest.fn().mockResolvedValue([]);

  mockGeneralMount.mockResolvedValue('general-mount' as never);
  mockEnsureStore.mockImplementation(async (kind: string) =>
    ({ mountPointId: kind === 'group' ? 'gmount-1' : 'mount-1' }) as never,
  );
  mockEnsureFolder.mockResolvedValue(undefined as never);
  mockReadGeneral.mockResolvedValue([] as never);
  mockGroupMounts.mockResolvedValue({ groups: [], unread: [] });
  mockProjectMounts.mockResolvedValue({ mountPointIds: [], unread: [] });
  mockLoadPool.mockResolvedValue({ byId: new Map() } as never);
  mockResolveMount.mockResolvedValue({ mountPointId: 'vault-1', scope: 'character', characterId: CHAR_ID });

  mockReadItems.mockResolvedValue([wardrobeItem()] as never);
  mockCreate.mockImplementation(async (_mount, i) => i as never);
  mockUpdate.mockImplementation(async (_mount, id, patch) =>
    ({ ...wardrobeItem({ id }), ...patch }) as never,
  );
  // The location's `update` is `updateMany` with one patch; route the batch
  // through the single-item mock so the PUT assertions read one call each.
  // A plan (`WardrobePatchPlan`) runs against the folder as read, as it would
  // inside the write chain; `resolvedPatches` records what each call wrote.
  resolvedPatches.length = 0;
  mockUpdateMany.mockImplementation(async (mount, source, opts) => {
    const patches =
      typeof source === 'function'
        ? source((await mockReadItems(mount)) as never)
        : source;
    if (patches.length === 0) return [] as never;
    resolvedPatches.push(patches as Array<{ id: string; patch: unknown }>);
    if (opts?.requireAll) {
      const present = new Set(((await mockReadItems(mount)) as Array<{ id: string }>).map((i) => i.id));
      const missing = patches.map((p) => p.id).filter((id) => !present.has(id));
      if (missing.length > 0) {
        const { WardrobeItemNotInLocationError } = jest.requireActual('@/lib/wardrobe/folders');
        throw new WardrobeItemNotInLocationError(missing);
      }
    }
    const out = [];
    for (const { id, patch } of patches) {
      const updated = await mockUpdate(mount, id, patch);
      if (updated) out.push(updated);
    }
    return out as never;
  });
  mockDelete.mockResolvedValue(['item-1']);
  mockReadInstructions.mockResolvedValue(null as never);
  mockWriteInstructions.mockResolvedValue(undefined as never);
  mockAssertImageChoice.mockResolvedValue(undefined as never);
  mockCleanupItemImages.mockResolvedValue(undefined as never);
});

// ============================================================================
// Collection GET
// ============================================================================

describe('collection GET — listing', () => {
  it("project: reads the project's store without provisioning, then answers the list with its mount", async () => {
    const res = await collection('project').GET(req('https://x.test/'), ctx(), { id: 'proj-1' });

    expect(mockEnsureStore).not.toHaveBeenCalled();
    expect(mockEnsureFolder).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      mountPointId: 'mount-1',
      wardrobeItems: [{ ...wardrobeItem(), origin: PROJECT_ORIGIN, wear: NEVER_WORN }],
    });
  });

  it("group: reads the group's store without provisioning and tags items with the group", async () => {
    const res = await collection('group').GET(req('https://x.test/'), ctx(), { id: 'group-1' });

    expect(mockEnsureStore).not.toHaveBeenCalled();
    expect(mockReadItems).toHaveBeenCalledWith({ mountPointId: 'gmount-1', scope: 'group', characterId: null });
    await expect(res.json()).resolves.toEqual({
      mountPointId: 'gmount-1',
      wardrobeItems: [{ ...wardrobeItem(), origin: GROUP_ORIGIN, wear: NEVER_WORN }],
    });
  });

  it('character: reads the vault without provisioning anything', async () => {
    const res = await collection('character').GET(req('https://x.test/'), ctx(), { id: CHAR_ID });

    expect(mockEnsureStore).not.toHaveBeenCalled();
    expect(mockEnsureFolder).not.toHaveBeenCalled();
    expect(mockReadItems).toHaveBeenCalledWith({ mountPointId: 'vault-1', scope: 'character', characterId: CHAR_ID });
    await expect(res.json()).resolves.toEqual({
      mountPointId: 'vault-1',
      wardrobeItems: [{ ...wardrobeItem(), origin: CHARACTER_ORIGIN, wear: NEVER_WORN }],
    });
  });

  it('character: 404s when the character has no vault', async () => {
    findByIdRaw.mockResolvedValue({ ...CHARACTER, characterDocumentMountPointId: null });

    const res = await collection('character').GET(req('https://x.test/'), ctx(), { id: CHAR_ID });

    expect(res.status).toBe(404);
  });

  it('general: lists the General folder with the General origin', async () => {
    const res = await collection('general').GET(req('https://x.test/'), ctx(), { id: '' });

    expect(mockEnsureFolder).not.toHaveBeenCalled();
    await expect(res.json()).resolves.toEqual({
      mountPointId: 'general-mount',
      wardrobeItems: [{ ...wardrobeItem(), origin: GENERAL_ORIGIN, wear: NEVER_WORN }],
    });
  });

  it('general: an unprovisioned General lists as empty, not an error', async () => {
    mockGeneralMount.mockResolvedValue(null as never);

    const res = await collection('general').GET(req('https://x.test/'), ctx(), { id: '' });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ mountPointId: null, wardrobeItems: [] });
    expect(mockReadItems).not.toHaveBeenCalled();
  });

  it("attaches each item's wear summary from one ledger read", async () => {
    mockReadItems.mockResolvedValue([wardrobeItem(), wardrobeItem({ id: 'item-2', title: 'Spats' })] as never);
    const worn = {
      wearCount: 3,
      firstWornAt: '2026-03-14T10:00:00.000Z',
      lastWornAt: '2026-10-04T10:00:00.000Z',
      lastWornChatId: '11111111-1111-4111-8111-111111111111',
    };
    findSummaries.mockResolvedValue(new Map<string, Record<string, unknown>>([['item-1', worn], ['item-2', NEVER_WORN]]));

    const body = await (await collection().GET(req('https://x.test/'), ctx(), { id: 'proj-1' })).json();

    expect(findSummaries).toHaveBeenCalledTimes(1);
    expect(findSummaries).toHaveBeenCalledWith(['item-1', 'item-2']);
    expect(body.wardrobeItems.map((i: { wear: unknown }) => i.wear)).toEqual([worn, NEVER_WORN]);
  });

  it('honours ?includeArchived', async () => {
    mockReadItems.mockResolvedValue([
      wardrobeItem(),
      wardrobeItem({ id: 'item-2', archivedAt: '2026-02-02T00:00:00.000Z' }),
    ] as never);

    const archived = await (
      await collection().GET(req('https://x.test/?includeArchived=true'), ctx(), { id: 'proj-1' })
    ).json();
    expect(archived.wardrobeItems.map((i: { id: string }) => i.id)).toEqual(['item-1', 'item-2']);

    const live = await (await collection().GET(req('https://x.test/'), ctx(), { id: 'proj-1' })).json();
    expect(live.wardrobeItems.map((i: { id: string }) => i.id)).toEqual(['item-1']);
  });

  it('404s when the owner is gone, without provisioning', async () => {
    const res = await collection().GET(req('https://x.test/'), ctx(), { id: 'proj-gone' });

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'Project not found' });
    expect(mockEnsureStore).not.toHaveBeenCalled();
  });

  it.each(['project', 'group'] as const)(
    '%s with no store yet: lists as empty and provisions nothing (a read probe)',
    async (scope) => {
      findProject.mockResolvedValue({ ...PROJECT, officialMountPointId: null });
      findGroup.mockResolvedValue({ ...GROUP, officialMountPointId: null });

      const res = await collection(scope).GET(req('https://x.test/'), ctx(), { id: OWNER_ID[scope] });

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ mountPointId: null, wardrobeItems: [] });
      expect(mockEnsureStore).not.toHaveBeenCalled();
      expect(mockEnsureFolder).not.toHaveBeenCalled();
      expect(mockReadItems).not.toHaveBeenCalled();
    },
  );
});

describe('character collection GET ?shared=true — the merged pool', () => {
  const ARCHIVED = '2026-02-02T00:00:00.000Z';
  const pick = (body: { wardrobeItems: Array<Record<string, unknown>> }) =>
    Object.fromEntries(body.wardrobeItems.map((i) => [i.id as string, i]));

  /** Items per shared mount, as `readSharedTiers` would read them. */
  function serveMounts(byMount: Record<string, Array<Record<string, unknown>>>) {
    readSharedTiers.mockImplementation(
      async (mounts: string[], _inc: boolean, originOf: (mp: string) => unknown) =>
        mounts.flatMap((mp) => (byMount[mp] ?? []).map((i) => ({ ...wardrobeItem(i), origin: originOf(mp) }))),
    );
  }

  beforeEach(() => {
    mockLoadPool.mockImplementation(jest.requireActual('@/lib/wardrobe/pool').loadWearablePool);
    mockGroupMounts.mockResolvedValue({
      groups: [{ group: { id: 'group-1', name: 'The Drones Club' }, mountPointIds: ['gmount-1'] }],
      unread: [],
    });
    // The project tier: the official store first, then every linked store.
    mockProjectMounts.mockImplementation(async (projectId) => ({
      mountPointIds: projectId === PROJECT.id ? ['mount-1', 'linked-1'] : [],
      unread: [],
    }));
  });

  it('ranks character > group > project > General, each item tagged with its tier and its wear', async () => {
    findByCharacterId.mockResolvedValue([wardrobeItem({ id: 'coat', title: 'My coat' })]);
    serveMounts({
      'gmount-1': [{ id: 'coat', title: 'Club coat' }, { id: 'livery', title: 'Club livery' }],
      'mount-1': [{ id: 'livery', title: 'Estate livery' }, { id: 'apron', title: 'Estate apron' }],
      'general-mount': [{ id: 'apron', title: 'House apron' }, { id: 'hat', title: 'Hat' }],
    });

    const res = await collection('character').GET(
      req(`https://x.test/?shared=true&projectId=${PROJECT.id}`),
      ctx(),
      { id: CHAR_ID },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mountPointId).toBe('vault-1');
    expect(body.projectId).toBe(PROJECT.id);
    const byId = pick(body);
    expect(Object.keys(byId).sort()).toEqual(['apron', 'coat', 'hat', 'livery']);
    expect(byId.coat).toMatchObject({ title: 'My coat', characterId: CHAR_ID, origin: CHARACTER_ORIGIN });
    expect(byId.livery).toMatchObject({ title: 'Club livery', origin: GROUP_ORIGIN });
    expect(byId.apron).toMatchObject({ title: 'Estate apron', origin: PROJECT_ORIGIN });
    expect(byId.hat).toMatchObject({ title: 'Hat', origin: GENERAL_ORIGIN });
    for (const i of body.wardrobeItems) expect(i.wear).toEqual(NEVER_WORN);
    // One ledger read for the whole merged list.
    expect(findSummaries).toHaveBeenCalledTimes(1);
  });

  it('drops archived items from each tier before shadowing, so a live shared copy surfaces', async () => {
    findByCharacterId.mockResolvedValue([wardrobeItem({ id: 'coat', title: 'My old coat', archivedAt: ARCHIVED })]);
    serveMounts({ 'general-mount': [{ id: 'coat', title: 'House coat' }] });

    const body = await (
      await collection('character').GET(req('https://x.test/?shared=true'), ctx(), { id: CHAR_ID })
    ).json();

    expect(body.wardrobeItems).toHaveLength(1);
    expect(body.wardrobeItems[0]).toMatchObject({ title: 'House coat', origin: GENERAL_ORIGIN, archivedAt: null });
  });

  it('with ?includeArchived, shadows the full per-tier lists as they stand, archived ones flagged', async () => {
    findByCharacterId.mockResolvedValue([wardrobeItem({ id: 'coat', title: 'My old coat', archivedAt: ARCHIVED })]);
    serveMounts({ 'general-mount': [{ id: 'coat', title: 'House coat' }, { id: 'hat', title: 'Hat', archivedAt: ARCHIVED }] });

    const body = await (
      await collection('character').GET(req('https://x.test/?shared=true&includeArchived=true'), ctx(), { id: CHAR_ID })
    ).json();

    const byId = pick(body);
    expect(Object.keys(byId).sort()).toEqual(['coat', 'hat']);
    expect(byId.coat).toMatchObject({ title: 'My old coat', archivedAt: ARCHIVED, origin: CHARACTER_ORIGIN });
    expect(byId.hat).toMatchObject({ archivedAt: ARCHIVED, origin: GENERAL_ORIGIN });
  });

  it('reads every store linked to the project, the official store first', async () => {
    serveMounts({
      'mount-1': [{ id: 'shawl', title: 'Official shawl' }],
      'linked-1': [{ id: 'shawl', title: 'Linked shawl' }, { id: 'cape', title: 'Linked cape' }],
    });

    const body = await (
      await collection('character').GET(req(`https://x.test/?shared=true&projectId=${PROJECT.id}`), ctx(), { id: CHAR_ID })
    ).json();

    expect(mockProjectMounts).toHaveBeenCalledWith(PROJECT.id);
    const projectReads = readSharedTiers.mock.calls.map((c) => c[0][0]).filter((mp) => mp === 'mount-1' || mp === 'linked-1');
    expect(projectReads).toEqual(['mount-1', 'linked-1']);
    const byId = pick(body);
    expect(byId.shawl).toMatchObject({ title: 'Official shawl', origin: PROJECT_ORIGIN });
    expect(byId.cape).toMatchObject({ title: 'Linked cape', origin: PROJECT_ORIGIN });
  });

  it("resolves the project tier from ?chatId, and an explicit ?projectId wins over it", async () => {
    findChatById.mockResolvedValue({ id: 'chat-1', projectId: PROJECT.id });
    serveMounts({ 'mount-1': [{ id: 'apron', title: 'Estate apron' }] });

    const fromChat = await (
      await collection('character').GET(req('https://x.test/?shared=true&chatId=chat-1'), ctx(), { id: CHAR_ID })
    ).json();
    expect(findChatById).toHaveBeenCalledWith('chat-1');
    expect(fromChat.projectId).toBe(PROJECT.id);
    expect(pick(fromChat).apron).toMatchObject({ origin: PROJECT_ORIGIN });

    findChatById.mockClear();
    const explicit = await (
      await collection('character').GET(req('https://x.test/?shared=true&projectId=proj-2&chatId=chat-1'), ctx(), { id: CHAR_ID })
    ).json();
    expect(findChatById).not.toHaveBeenCalled();
    expect(explicit.projectId).toBe('proj-2');
    expect(explicit.wardrobeItems).toEqual([]);
  });

  it('without a project, reads no project store; and it provisions nothing', async () => {
    serveMounts({ 'general-mount': [{ id: 'hat', title: 'Hat' }] });

    const body = await (
      await collection('character').GET(req('https://x.test/?shared=true'), ctx(), { id: CHAR_ID })
    ).json();

    expect(body.projectId).toBeNull();
    expect(mockProjectMounts).not.toHaveBeenCalled();
    expect(pick(body).hat).toMatchObject({ origin: GENERAL_ORIGIN });
    expect(mockEnsureStore).not.toHaveBeenCalled();
    expect(mockEnsureFolder).not.toHaveBeenCalled();
    // The pool reads the vault through its owner, not the location's folder read.
    expect(mockReadItems).not.toHaveBeenCalled();
  });

  it('is a character-tier read only: a project collection ignores ?shared', async () => {
    const res = await collection('project').GET(req('https://x.test/?shared=true'), ctx(), { id: PROJECT.id });

    await expect(res.json()).resolves.toEqual({
      mountPointId: 'mount-1',
      wardrobeItems: [{ ...wardrobeItem(), origin: PROJECT_ORIGIN, wear: NEVER_WORN }],
    });
    expect(mockLoadPool).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Collection POST
// ============================================================================

describe('collection POST — create', () => {
  it('creates the item and answers it alone, with origin and wear', async () => {
    const res = await collection().POST(
      req('https://x.test/', { title: 'Greatcoat', types: ['top'] }, 'POST'),
      ctx(),
      { id: 'proj-1' },
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(['wardrobeItem']);
    expect(body.wardrobeItem).toMatchObject({ title: 'Greatcoat', origin: PROJECT_ORIGIN, wear: NEVER_WORN });
    expect(mockCreate).toHaveBeenCalledWith(
      { mountPointId: 'mount-1', scope: 'project', characterId: null },
      expect.objectContaining({ title: 'Greatcoat' }),
      undefined,
    );
  });

  it('character: writes through the re-resolved vault mount and owns the item', async () => {
    const res = await collection('character').POST(
      req('https://x.test/', { title: 'Cloche', types: ['accessories'] }, 'POST'),
      ctx(),
      { id: CHAR_ID },
    );

    expect(res.status).toBe(201);
    expect(mockResolveMount).toHaveBeenCalledWith(CHAR_ID);
    const stored = mockCreate.mock.calls[0][1] as { characterId: string };
    expect(stored.characterId).toBe(CHAR_ID);
    expect((await res.json()).wardrobeItem.origin).toEqual(CHARACTER_ORIGIN);
  });

  it('stamps a fresh id and timestamps rather than trusting the body', async () => {
    await collection().POST(
      req('https://x.test/', { id: 'attacker-chosen', title: 'Greatcoat', types: ['top'] }, 'POST'),
      ctx(),
      { id: 'proj-1' },
    );

    const stored = mockCreate.mock.calls[0][1] as { id: string; createdAt: string };
    expect(stored.id).not.toBe('attacker-chosen');
    expect(stored.createdAt).toEqual(expect.any(String));
  });

  it('never provisions a store for an invalid body', async () => {
    await expect(
      collection().POST(req('https://x.test/', { title: '' }, 'POST'), ctx(), { id: 'proj-1' }),
    ).rejects.toThrow();
    expect(mockEnsureStore).not.toHaveBeenCalled();
  });

  it("a shared-tier composite takes its components' slots from its folder plus General", async () => {
    mockReadGeneral.mockResolvedValue([wardrobeItem({ id: 'gen-shoes', types: ['footwear'] })] as never);
    mockReadItems.mockResolvedValue([wardrobeItem({ id: 'coat', types: ['top'] })] as never);

    await collection().POST(
      req('https://x.test/', { title: 'Town kit', types: ['top'], componentItemIds: ['coat', 'gen-shoes'] }, 'POST'),
      ctx(),
      { id: 'proj-1' },
    );

    const stored = mockCreate.mock.calls[0][1] as { types: string[] };
    expect([...stored.types].sort()).toEqual(['footwear', 'top']);
    expect(mockLoadPool).not.toHaveBeenCalled();
  });

  it("a character composite looks its components up in the character's wearable pool", async () => {
    mockLoadPool.mockResolvedValue({
      byId: new Map([['gen-shoes', wardrobeItem({ id: 'gen-shoes', types: ['footwear'] })]]),
    } as never);

    await collection('character').POST(
      req('https://x.test/', { title: 'Kit', types: ['top'], componentItemIds: ['gen-shoes'] }, 'POST'),
      ctx(),
      { id: CHAR_ID },
    );

    expect(mockLoadPool).toHaveBeenCalledWith(expect.anything(), CHAR_ID, { mountPointIds: [], unread: [] });
    const stored = mockCreate.mock.calls[0][1] as { types: string[] };
    expect([...stored.types].sort()).toEqual(['footwear', 'top']);
  });

  it.each<WardrobeScope>(['character', 'group', 'project', 'general'])(
    '%s: turns a component cycle into a 400, not a 500',
    async (scope) => {
      mockCreate.mockRejectedValue(new WardrobeComponentCycleError('item-1', [['a', 'b', 'a']]));

      const res = await collection(scope).POST(
        req('https://x.test/', { title: 'Greatcoat', types: ['top'] }, 'POST'),
        ctx(),
        { id: OWNER_ID[scope] },
      );

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({
        error: 'Wardrobe item item-1 would create a component cycle',
      });
    },
  );

  it("409s a create in an archived character's vault", async () => {
    mockResolveMount.mockRejectedValue(new CharacterArchivedError(CHAR_ID));

    const res = await collection('character').POST(
      req('https://x.test/', { title: 'Greatcoat', types: ['top'] }, 'POST'),
      ctx(),
      { id: CHAR_ID },
    );

    expect(res.status).toBe(409);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('500s a create when General is not provisioned', async () => {
    mockGeneralMount.mockResolvedValue(null as never);

    const res = await collection('general').POST(
      req('https://x.test/', { title: 'Greatcoat', types: ['top'] }, 'POST'),
      ctx(),
      { id: '' },
    );

    expect(res.status).toBe(500);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('lets any other writer failure propagate', async () => {
    mockCreate.mockRejectedValue(new Error('store unreachable'));

    await expect(
      collection().POST(
        req('https://x.test/', { title: 'Greatcoat', types: ['top'] }, 'POST'),
        ctx(),
        { id: 'proj-1' },
      ),
    ).rejects.toThrow('store unreachable');
  });
});

// ============================================================================
// ?action=instructions
// ============================================================================

describe('?action=instructions does not fall through to item CRUD', () => {
  it("GET reads the tier's own file", async () => {
    mockReadInstructions.mockResolvedValue('Dress for the season.' as never);

    const res = await collection().GET(req('https://x.test/?action=instructions'), ctx(), { id: 'proj-1' });

    expect(mockReadInstructions).toHaveBeenCalledWith('mount-1');
    expect(mockReadItems).not.toHaveBeenCalled();
    await expect(res.json()).resolves.toEqual({ instructions: 'Dress for the season.' });
  });

  it('POST writes it — createWardrobeSchema never sees the body', async () => {
    const res = await collection().POST(
      req('https://x.test/?action=instructions', { instructions: 'Wear the greatcoat.' }, 'POST'),
      ctx(),
      { id: 'proj-1' },
    );

    expect(mockWriteInstructions).toHaveBeenCalledWith('mount-1', 'Wear the greatcoat.');
    expect(mockCreate).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ instructions: 'Wear the greatcoat.' });
  });

  it('POST ensures the folder before writing — the file lives inside it', async () => {
    await collection().POST(
      req('https://x.test/?action=instructions', { instructions: 'x' }, 'POST'),
      ctx(),
      { id: 'proj-1' },
    );

    expect(mockEnsureFolder).toHaveBeenCalledWith('mount-1', 'Wardrobe');
  });

  it('GET never provisions (#135): a project with no store yet reads null', async () => {
    findProject.mockResolvedValue({ ...PROJECT, officialMountPointId: null });

    const res = await collection().GET(req('https://x.test/?action=instructions'), ctx(), { id: 'proj-1' });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ instructions: null });
    expect(mockEnsureStore).not.toHaveBeenCalled();
    expect(mockEnsureFolder).not.toHaveBeenCalled();
    expect(mockReadInstructions).not.toHaveBeenCalled();
  });

  it('404s on a missing owner before reading a file', async () => {
    const res = await collection().GET(req('https://x.test/?action=instructions'), ctx(), { id: 'proj-gone' });

    expect(res.status).toBe(404);
    expect(mockReadInstructions).not.toHaveBeenCalled();
  });

  it("POST 409s for an archived character's vault", async () => {
    mockResolveMount.mockRejectedValue(new CharacterArchivedError(CHAR_ID));

    const res = await collection('character').POST(
      req('https://x.test/?action=instructions', { instructions: 'x' }, 'POST'),
      ctx(),
      { id: CHAR_ID },
    );

    expect(res.status).toBe(409);
    expect(mockWriteInstructions).not.toHaveBeenCalled();
  });

  it('general: GET reads null and a clearing POST is a no-op while unprovisioned', async () => {
    mockGeneralMount.mockResolvedValue(null as never);

    const get = await collection('general').GET(req('https://x.test/?action=instructions'), ctx(), { id: '' });
    await expect(get.json()).resolves.toEqual({ instructions: null });

    const post = await collection('general').POST(
      req('https://x.test/?action=instructions', { instructions: null }, 'POST'),
      ctx(),
      { id: '' },
    );
    expect(post.status).toBe(200);
    await expect(post.json()).resolves.toEqual({ instructions: null });
    expect(mockReadInstructions).not.toHaveBeenCalled();
    expect(mockWriteInstructions).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Item GET
// ============================================================================

describe('item GET', () => {
  it('finds an archived item too, with origin and wear', async () => {
    mockReadItems.mockResolvedValue([wardrobeItem({ archivedAt: '2026-02-02T00:00:00.000Z' })] as never);

    const res = await item().GET(req('https://x.test/'), ctx(), { id: 'proj-1', itemId: 'item-1' });

    await expect(res.json()).resolves.toEqual({
      wardrobeItem: {
        ...wardrobeItem({ archivedAt: '2026-02-02T00:00:00.000Z' }),
        origin: PROJECT_ORIGIN,
        wear: NEVER_WORN,
      },
    });
  });

  it('never provisions a store for a read', async () => {
    await item().GET(req('https://x.test/'), ctx(), { id: 'proj-1', itemId: 'item-1' });

    expect(mockEnsureStore).not.toHaveBeenCalled();
    expect(mockReadItems).toHaveBeenCalledWith({ mountPointId: 'mount-1', scope: 'project', characterId: null });
  });

  it('404s on an unknown item', async () => {
    const res = await item().GET(req('https://x.test/'), ctx(), { id: 'proj-1', itemId: 'nope' });

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'Project wardrobe item not found' });
  });

  it('404s when the owner has no store yet', async () => {
    findProject.mockResolvedValue({ ...PROJECT, officialMountPointId: null });

    const res = await item().GET(req('https://x.test/'), ctx(), { id: 'proj-1', itemId: 'item-1' });

    expect(res.status).toBe(404);
    expect(mockReadItems).not.toHaveBeenCalled();
  });
});

describe('item GET ?action=wear-history', () => {
  const VIVIENNE = '22222222-2222-4222-8222-222222222222';
  const GONE = '33333333-3333-4333-8333-333333333333';
  const CHAT = '44444444-4444-4444-8444-444444444444';

  const HISTORY = {
    wearCount: 6,
    firstWornAt: '2026-03-14T10:00:00.000Z',
    lastWornAt: '2026-10-04T10:00:00.000Z',
    lastWornChatId: CHAT,
    wearers: [
      { characterId: VIVIENNE, wearCount: 3, firstWornAt: '2026-03-14T10:00:00.000Z', lastWornAt: '2026-10-04T10:00:00.000Z', lastWornChatId: CHAT },
      { characterId: GONE, wearCount: 2, firstWornAt: '2026-04-01T10:00:00.000Z', lastWornAt: '2026-05-01T10:00:00.000Z', lastWornChatId: null },
      { characterId: null, wearCount: 1, firstWornAt: '2026-03-20T10:00:00.000Z', lastWornAt: '2026-03-20T10:00:00.000Z', lastWornChatId: null },
    ],
  };

  function wearHistory(itemId = 'item-1') {
    return item().GET(req('https://x.test/?action=wear-history'), ctx(), { id: 'proj-1', itemId });
  }

  beforeEach(() => {
    findHistory.mockResolvedValue(HISTORY);
    findByIdRaw.mockImplementation(async (id: string) =>
      id === VIVIENNE ? { id: VIVIENNE, name: 'Vivienne', defaultImageId: null } : null,
    );
  });

  it('names wearers through the raw read, labels the missing and the unattributed', async () => {
    findChatById.mockResolvedValue({ id: CHAT, title: 'The Thornfield Dinner' });

    const res = await wearHistory();

    expect(res.status).toBe(200);
    expect(findHistory).toHaveBeenCalledWith('item-1');
    expect(findByIdRaw).toHaveBeenCalledWith(VIVIENNE);
    expect(findByIdRaw).toHaveBeenCalledWith(GONE);
    await expect(res.json()).resolves.toEqual({
      history: HISTORY,
      wearers: [
        { characterId: VIVIENNE, name: 'Vivienne', avatarUrl: null },
        { characterId: GONE, name: 'a departed character', avatarUrl: null },
        { characterId: null, name: 'unattributed', avatarUrl: null },
      ],
      lastWornChat: { id: CHAT, title: 'The Thornfield Dinner' },
    });
  });

  it('costs a label, not a 500, when a wearer read throws', async () => {
    findByIdRaw.mockRejectedValue(new Error('vault unavailable'));

    const res = await wearHistory();

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wearers[0]).toEqual({ characterId: VIVIENNE, name: 'a departed character', avatarUrl: null });
  });

  it('links the last-worn chat only when it still exists', async () => {
    const body = await (await wearHistory()).json();

    expect(findChatById).toHaveBeenCalledWith(CHAT);
    expect(body.lastWornChat).toBeNull();
  });

  it('answers a never-worn item with an empty history and no chat lookup', async () => {
    findHistory.mockResolvedValue({ ...NEVER_WORN, wearers: [] });

    const body = await (await wearHistory()).json();

    expect(body).toEqual({ history: { ...NEVER_WORN, wearers: [] }, wearers: [], lastWornChat: null });
    expect(findChatById).not.toHaveBeenCalled();
  });

  it('404s for an item not in this store, before touching the ledger', async () => {
    const res = await wearHistory('nope');

    expect(res.status).toBe(404);
    expect(findHistory).not.toHaveBeenCalled();
  });

  it('refuses an unknown action rather than serving the item', async () => {
    const res = await item().GET(req('https://x.test/?action=wear-histroy'), ctx(), {
      id: 'proj-1',
      itemId: 'item-1',
    });

    expect(res.status).toBe(400);
  });
});

// ============================================================================
// Item PUT
// ============================================================================

describe('item PUT', () => {
  function put(body: unknown, scope: WardrobeScope = 'project', itemId = 'item-1', userId = 'user-1') {
    return item(scope).PUT(req('https://x.test/', body, 'PUT'), ctx(userId), { id: OWNER_ID[scope], itemId });
  }

  it('answers the updated item with origin and wear', async () => {
    const res = await put({ title: 'Overcoat' });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      wardrobeItem: { ...wardrobeItem({ title: 'Overcoat' }), origin: PROJECT_ORIGIN, wear: NEVER_WORN },
    });
  });

  it('stamps archivedAt when archiving a live item', async () => {
    await put({ archived: true });

    const patch = mockUpdate.mock.calls[0][2] as { archivedAt?: string | null };
    expect(patch.archivedAt).toEqual(expect.any(String));
  });

  it('is idempotent — re-archiving keeps the original stamp', async () => {
    mockReadItems.mockResolvedValue([wardrobeItem({ archivedAt: '2026-02-02T00:00:00.000Z' })] as never);

    await put({ archived: true });

    expect(mockUpdate.mock.calls[0][2]).not.toHaveProperty('archivedAt');
  });

  it('clears the stamp when restoring', async () => {
    mockReadItems.mockResolvedValue([wardrobeItem({ archivedAt: '2026-02-02T00:00:00.000Z' })] as never);

    await put({ archived: false });

    const patch = mockUpdate.mock.calls[0][2] as { archivedAt?: string | null };
    expect(patch.archivedAt).toBeNull();
  });

  it('never touches archivedAt when the body does not mention it', async () => {
    await put({ title: 'Overcoat' });

    const patch = mockUpdate.mock.calls[0][2] as Record<string, unknown>;
    expect(patch).not.toHaveProperty('archivedAt');
    expect(patch).toMatchObject({ title: 'Overcoat' });
  });

  it('404s on an unknown item before writing', async () => {
    const res = await put({ archived: true }, 'project', 'nope');

    expect(res.status).toBe(404);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('checks the item exists before the picture choice — a missing item is a 404, not a 400', async () => {
    mockAssertImageChoice.mockRejectedValue(new ForeignWardrobeImageError('item-1', 'file-1'));

    const res = await put({ imageFileId: '0d2b7c1e-6a3f-4c8e-9b51-2f7e3a9d4c10' }, 'project', 'nope');

    expect(res.status).toBe(404);
    expect(mockAssertImageChoice).not.toHaveBeenCalled();
  });

  it.each<WardrobeScope>(['character', 'group', 'project', 'general'])(
    '%s: turns a component cycle into a 400',
    async (scope) => {
      mockUpdate.mockRejectedValue(new WardrobeComponentCycleError('item-1', [['item-1', 'item-1']]));

      const res = await put({ title: 'Loop' }, scope);

      expect(res.status).toBe(400);
    },
  );

  it('404s when the writer reports the item vanished mid-flight', async () => {
    mockUpdate.mockResolvedValue(null);

    const res = await put({ title: 'Overcoat' });

    expect(res.status).toBe(404);
  });

  it("409s an edit in an archived character's vault", async () => {
    mockResolveMount.mockRejectedValue(new CharacterArchivedError(CHAR_ID));

    const res = await put({ title: 'Overcoat' }, 'character');

    expect(res.status).toBe(409);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("a composite whose components change widens over the slots it claimed", async () => {
    mockReadItems.mockResolvedValue([
      wardrobeItem({ id: 'kit', types: ['top', 'bottom'], componentItemIds: ['coat'] }),
      wardrobeItem({ id: 'coat', types: ['top'] }),
      wardrobeItem({ id: 'boots', types: ['footwear'] }),
    ] as never);

    await put({ componentItemIds: ['coat', 'boots'] }, 'project', 'kit');

    const patch = mockUpdate.mock.calls[0][2] as { types: string[] };
    expect([...patch.types].sort()).toEqual(['bottom', 'footwear', 'top']);
  });
});

// ============================================================================
// Item DELETE
// ============================================================================

describe('item DELETE', () => {
  function del(scope: WardrobeScope = 'project', userId = 'user-1') {
    return item(scope).DELETE(req('https://x.test/', undefined, 'DELETE'), ctx(userId), {
      id: OWNER_ID[scope],
      itemId: 'item-1',
    });
  }

  it('clears equipped references after deleting', async () => {
    const order: string[] = [];
    removeEquippedItemFromAllChats.mockImplementation(async () => {
      order.push('cleanup');
    });
    mockDelete.mockImplementation(async () => {
      order.push('delete');
      return ['item-1'];
    });

    const res = await del();

    expect(order).toEqual(['delete', 'cleanup']);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true });
  });

  it("drops the item's wear-ledger rows after deleting", async () => {
    const order: string[] = [];
    deleteByItemIds.mockImplementation(async () => {
      order.push('ledger');
    });
    mockDelete.mockImplementation(async () => {
      order.push('delete');
      return ['item-1'];
    });

    await del();

    expect(deleteByItemIds).toHaveBeenCalledWith(['item-1']);
    expect(order).toEqual(['delete', 'ledger']);
  });

  it('a refused delete leaves the slots and the ledger alone', async () => {
    mockDelete.mockRejectedValue(sqliteError('SQLITE_IOERR_WRITE'));

    await expect(del()).rejects.toThrow('disk I/O error');

    expect(mockDelete).toHaveBeenCalled();
    expect(removeEquippedItemFromAllChats).not.toHaveBeenCalled();
    expect(deleteByItemIds).not.toHaveBeenCalled();
    expect(mockCleanupItemImages).not.toHaveBeenCalled();
  });

  it('deletes anyway when the ledger cleanup fails', async () => {
    deleteByItemIds.mockRejectedValue(new Error('ledger busy'));

    const res = await del();

    expect(removeEquippedItemFromAllChats).toHaveBeenCalledWith('item-1');
    expect(mockDelete).toHaveBeenCalledWith(
      { mountPointId: 'mount-1', scope: 'project', characterId: null },
      ['item-1'],
      undefined,
    );
    expect(res.status).toBe(200);
  });

  it('deletes anyway when the equipped cleanup fails — a dangling reference is harmless', async () => {
    removeEquippedItemFromAllChats.mockRejectedValue(new Error('chats db busy'));

    const res = await del();

    expect(mockDelete).toHaveBeenCalled();
    expect(res.status).toBe(200);
  });

  it('404s when there was nothing to delete', async () => {
    mockDelete.mockResolvedValue([]);

    const res = await del();

    expect(res.status).toBe(404);
    // It may be in another tier by now, and worn from there.
    expect(removeEquippedItemFromAllChats).not.toHaveBeenCalled();
    expect(deleteByItemIds).not.toHaveBeenCalled();
  });

  it("409s an archived character's item before touching any chat", async () => {
    mockResolveMount.mockRejectedValue(new CharacterArchivedError(CHAR_ID));

    const res = await del('character');

    expect(res.status).toBe(409);
    expect(removeEquippedItemFromAllChats).not.toHaveBeenCalled();
    expect(deleteByItemIds).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

describe('the tier label follows the scope', () => {
  it('says Group for a missing group', async () => {
    const res = await item('group').GET(req('https://x.test/'), ctx(), { id: 'group-gone', itemId: 'item-1' });

    await expect(res.json()).resolves.toEqual({ error: 'Group not found' });
  });

  it('says Archetype wardrobe item for a missing General item', async () => {
    const res = await item('general').GET(req('https://x.test/'), ctx(), { id: '', itemId: 'nope' });

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'Archetype wardrobe item not found' });
  });

  it('500s an item read while General is unprovisioned', async () => {
    mockGeneralMount.mockResolvedValue(null as never);

    const res = await item('general').GET(req('https://x.test/'), ctx(), { id: '', itemId: 'item-1' });

    expect(res.status).toBe(500);
  });
});

describe('item pictures', () => {
  it("PUT refuses an imageFileId that is not one of the item's own pictures, before writing", async () => {
    mockAssertImageChoice.mockRejectedValueOnce(new ForeignWardrobeImageError('item-1', 'file-1'));

    const res = await item().PUT(
      req('https://x.test/', { imageFileId: '0d2b7c1e-6a3f-4c8e-9b51-2f7e3a9d4c10' }, 'PUT'),
      ctx(),
      { id: 'proj-1', itemId: 'item-1' },
    );

    expect(res.status).toBe(400);
    expect(mockAssertImageChoice).toHaveBeenCalledWith(
      expect.anything(),
      'item-1',
      '0d2b7c1e-6a3f-4c8e-9b51-2f7e3a9d4c10',
      // What the item stores now: an unchanged value is not a choice.
      null,
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("PUT passes one of the item's own pictures through", async () => {
    const res = await item().PUT(
      req('https://x.test/', { imageFileId: '1e3c8d2f-7b4a-4d9f-8c62-3a8f4b0e5d21' }, 'PUT'),
      ctx(),
      { id: 'proj-1', itemId: 'item-1' },
    );

    expect(res.status).toBe(200);
    const patch = mockUpdate.mock.calls[0][2] as { imageFileId?: string | null };
    expect(patch.imageFileId).toBe('1e3c8d2f-7b4a-4d9f-8c62-3a8f4b0e5d21');
  });

  it("DELETE drops the item's pictures once the item is gone", async () => {
    const order: string[] = [];
    mockDelete.mockImplementation(async () => {
      order.push('delete');
      return ['item-1'];
    });
    mockCleanupItemImages.mockImplementationOnce(async () => {
      order.push('pictures');
    });

    const res = await item().DELETE(req('https://x.test/', undefined, 'DELETE'), ctx(), {
      id: 'proj-1',
      itemId: 'item-1',
    });

    expect(res.status).toBe(200);
    expect(mockCleanupItemImages).toHaveBeenCalledWith(
      expect.anything(),
      'item-1',
      '[Projects v1]',
      expect.objectContaining({ mountPointId: 'mount-1' }),
    );
    expect(order).toEqual(['delete', 'pictures']);
  });

  it('DELETE leaves the pictures alone when there was nothing to delete', async () => {
    mockDelete.mockResolvedValue([]);
    await item().DELETE(req('https://x.test/', undefined, 'DELETE'), ctx(), { id: 'proj-1', itemId: 'item-1' });
    expect(mockCleanupItemImages).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Folders — ?action=folders / create-folder / rename-folder / delete-folder / move-items
// ============================================================================

describe('folder actions', () => {
  const mockListFolders = jest.mocked(listFoldersInMount);
  const mockCreateFolder = jest.mocked(createFolderInMount);
  const mockRenameFolder = jest.mocked(renameFolderInMount);
  const mockDeleteFolder = jest.mocked(deleteFolderInMount);
  const PROJECT_MOUNT = { mountPointId: 'mount-1', scope: 'project', characterId: null };

  function post(action: string, body: unknown, scope: WardrobeScope = 'project') {
    return collection(scope).POST(
      req(`https://x.test/?action=${action}`, body, 'POST'),
      ctx(),
      { id: OWNER_ID[scope] },
    );
  }

  beforeEach(() => {
    mockListFolders.mockReset();
    mockCreateFolder.mockReset();
    mockRenameFolder.mockReset();
    mockDeleteFolder.mockReset();
  });

  it('GET ?action=folders answers the tier’s folders', async () => {
    const folders = [{ path: 'Formal', name: 'Formal', itemCount: 2 }];
    mockListFolders.mockResolvedValue(folders);

    const res = await collection().GET(req('https://x.test/?action=folders'), ctx(), { id: 'proj-1' });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ folders });
    expect(mockListFolders).toHaveBeenCalledWith(PROJECT_MOUNT);
  });

  it('GET ?action=folders never provisions a store: a project without one has no folders', async () => {
    findProject.mockResolvedValue({ ...PROJECT, officialMountPointId: null });
    const res = await collection().GET(req('https://x.test/?action=folders'), ctx(), { id: 'proj-1' });
    await expect(res.json()).resolves.toEqual({ folders: [] });
    expect(mockEnsureStore).not.toHaveBeenCalled();
    expect(mockEnsureFolder).not.toHaveBeenCalled();
    expect(mockListFolders).not.toHaveBeenCalled();
  });

  it('GET ?action=folders 404s a project that does not exist', async () => {
    findProject.mockResolvedValue(null);
    const res = await collection().GET(req('https://x.test/?action=folders'), ctx(), { id: 'nope' });
    expect(res.status).toBe(404);
  });

  it('move-items into an existing hand-made folder files it as stored, unrespelled', async () => {
    jest.mocked(listFolderPathsInMount).mockResolvedValueOnce(['Hats: Summer']);
    mockReadItems.mockResolvedValue([wardrobeItem({ id: 'a' })] as never);

    const res = await post('move-items', { itemIds: ['a'], folder: 'hats: summer' });

    expect(res.status).toBe(200);
    expect(mockUpdateMany.mock.calls[0][1]).toEqual([{ id: 'a', patch: { folder: 'Hats: Summer' } }]);
  });

  it('GET ?action=folders: an unprovisioned General has no folders', async () => {
    mockGeneralMount.mockResolvedValue(null as never);
    const res = await collection('general').GET(req('https://x.test/?action=folders'), ctx(), { id: '' });
    await expect(res.json()).resolves.toEqual({ folders: [] });
  });

  it('create-folder normalises the path before the writer sees it', async () => {
    mockCreateFolder.mockResolvedValue({ path: 'Formal/Evening', name: 'Evening', itemCount: 0 });

    const res = await post('create-folder', { path: ' /Formal// Evening ' });

    expect(res.status).toBe(200);
    expect(mockCreateFolder).toHaveBeenCalledWith(PROJECT_MOUNT, 'Formal/Evening');
    await expect(res.json()).resolves.toEqual({
      folder: { path: 'Formal/Evening', name: 'Evening', itemCount: 0 },
    });
  });

  it('create-folder refuses the reserved images segment with a 400', async () => {
    const res = await post('create-folder', { path: 'Formal/images' });
    expect(res.status).toBe(400);
    expect(mockCreateFolder).not.toHaveBeenCalled();
  });

  it('rename-folder passes one normalised segment and maps a collision to 409', async () => {
    mockRenameFolder.mockResolvedValue({ path: 'Dress', name: 'Dress', itemCount: 1 });
    const ok = await post('rename-folder', { path: 'Formal', name: ' Dress ' });
    expect(ok.status).toBe(200);
    expect(mockRenameFolder).toHaveBeenCalledWith(PROJECT_MOUNT, 'Formal', 'Dress');

    const slashed = await post('rename-folder', { path: 'Formal', name: 'A/B' });
    expect(slashed.status).toBe(400);

    const { WardrobeFolderConflictError } = jest.requireActual('@/lib/wardrobe/folders');
    mockRenameFolder.mockRejectedValue(new WardrobeFolderConflictError('Dress'));
    const clash = await post('rename-folder', { path: 'Formal', name: 'Dress' });
    expect(clash.status).toBe(409);
  });

  it('delete-folder answers the counts the writer moved, and 404s a missing folder', async () => {
    mockDeleteFolder.mockResolvedValue({ movedItems: 3, movedFolders: 1, parent: '' });
    const res = await post('delete-folder', { path: 'Formal' });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ movedItems: 3, movedFolders: 1 });

    const { WardrobeFolderNotFoundError } = jest.requireActual('@/lib/wardrobe/folders');
    mockDeleteFolder.mockRejectedValue(new WardrobeFolderNotFoundError('Nope'));
    expect((await post('delete-folder', { path: 'Nope' })).status).toBe(404);
  });

  it('move-items files every item in one batch and answers them serialised', async () => {
    mockReadItems.mockResolvedValue([wardrobeItem({ id: 'a' }), wardrobeItem({ id: 'b' })] as never);

    const res = await post('move-items', { itemIds: ['a', 'b', 'a'], folder: 'Formal/' });

    expect(res.status).toBe(200);
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockUpdateMany).toHaveBeenCalledWith(
      PROJECT_MOUNT,
      [
        { id: 'a', patch: { folder: 'Formal' } },
        { id: 'b', patch: { folder: 'Formal' } },
      ],
      { requireAll: true },
    );
    const body = await res.json();
    expect(body.items.map((i: { id: string; folder: string; origin: unknown }) => [i.id, i.folder, i.origin])).toEqual([
      ['a', 'Formal', PROJECT_ORIGIN],
      ['b', 'Formal', PROJECT_ORIGIN],
    ]);
  });

  it('move-items refuses a borrowed id, naming it, before anything moves', async () => {
    mockReadItems.mockResolvedValue([wardrobeItem({ id: 'a' })] as never);

    const res = await post('move-items', { itemIds: ['a', 'from-general'], folder: 'Formal' }, 'character');

    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('from-general');
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('move-items with components: move files the outfit and its same-wardrobe pieces together', async () => {
    mockReadItems.mockResolvedValue([
      wardrobeItem({ id: 'outfit', componentItemIds: ['a', 'from-general'] }),
      wardrobeItem({ id: 'a' }),
    ] as never);

    const res = await post('move-items', { itemIds: ['outfit'], folder: 'Formal', components: 'move' });

    expect(res.status).toBe(200);
    expect(mockUpdateMany.mock.calls[0][1]).toEqual([
      { id: 'outfit', patch: { folder: 'Formal' } },
      { id: 'a', patch: { folder: 'Formal' } },
    ]);
    const body = await res.json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(['outfit']);
    expect(body.componentsCarried).toBe(1);
  });

  it('copy-items files a copy with a fresh id and a (copy) title', async () => {
    mockReadItems.mockResolvedValue([wardrobeItem({ id: 'a', title: 'Cloak' })] as never);
    mockCreate.mockImplementation(async (_mount, i) => i as never);

    const res = await post('copy-items', { itemIds: ['a'], folder: 'Formal' });

    expect(res.status).toBe(200);
    const created = mockCreate.mock.calls[0][1] as { id: string; title: string; folder: string };
    expect(created.id).not.toBe('a');
    expect(created.title).toBe('Cloak (copy)');
    expect(created.folder).toBe('Formal');
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it('copy-items refuses components: move at the schema (the middleware answers 400)', async () => {
    await expect(
      post('copy-items', { itemIds: ['a'], folder: 'Formal', components: 'move' }),
    ).rejects.toThrow(/components/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('item PUT carries a normalised folder', async () => {
    await item().PUT(req('https://x.test/', { folder: 'Formal//Evening' }, 'PUT'), ctx(), {
      id: 'proj-1',
      itemId: 'item-1',
    });
    expect(mockUpdate.mock.calls[0][2]).toMatchObject({ folder: 'Formal/Evening' });
  });

  it('collection POST files a new item in the requested folder, root by default', async () => {
    await collection().POST(
      req('https://x.test/', { title: 'Gown', types: ['top'], folder: 'Formal' }, 'POST'),
      ctx(),
      { id: 'proj-1' },
    );
    const created = mockCreate.mock.calls.at(-1)?.[1] as { folder: string } | undefined;
    expect(created?.folder).toBe('Formal');

    await collection().POST(req('https://x.test/', { title: 'Coat', types: ['top'] }, 'POST'), ctx(), {
      id: 'proj-1',
    });
    expect((mockCreate.mock.calls.at(-1)?.[1] as { folder: string }).folder).toBe('');
  });
});

// ============================================================================
// POST ?action=pronoun-guidance
// ============================================================================

describe('POST ?action=pronoun-guidance', () => {
  const PROJECT_MOUNT = { mountPointId: 'mount-1', scope: 'project', characterId: null };

  function post(body: unknown, scope: WardrobeScope = 'project') {
    return collection(scope).POST(
      req('https://x.test/?action=pronoun-guidance', body, 'POST'),
      ctx(),
      { id: OWNER_ID[scope] },
    );
  }

  it('dispatches to the batch write, never the create, and answers the items with componentsChanged', async () => {
    mockReadItems.mockResolvedValue([
      wardrobeItem({ id: 'outfit', componentItemIds: ['a', 'b', 'from-general'] }),
      wardrobeItem({ id: 'a' }),
      wardrobeItem({ id: 'b', pronounGuidance: ['she'] }),
    ] as never);

    const res = await post({ itemIds: ['outfit'], change: { op: 'add', subject: 'she' }, components: 'apply' });

    expect(res.status).toBe(200);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockUpdateMany).toHaveBeenCalledWith(PROJECT_MOUNT, expect.any(Function), { requireAll: true });
    expect(resolvedPatches).toEqual([
      [
        { id: 'outfit', patch: { pronounGuidance: ['she'] } },
        { id: 'a', patch: { pronounGuidance: ['she'] } },
      ],
    ]);
    const body = await res.json();
    expect(body.componentsChanged).toBe(1);
    expect(body.items.map((i: { id: string; origin: unknown; wear: unknown }) => [i.id, i.origin, i.wear])).toEqual([
      ['outfit', PROJECT_ORIGIN, NEVER_WORN],
      ['a', PROJECT_ORIGIN, NEVER_WORN],
    ]);
  });

  it('leaves the pieces alone by default', async () => {
    mockReadItems.mockResolvedValue([
      wardrobeItem({ id: 'outfit', componentItemIds: ['a'] }),
      wardrobeItem({ id: 'a' }),
    ] as never);

    const res = await post({ itemIds: ['outfit'], change: { op: 'add', subject: 'he' } });

    expect(resolvedPatches[0]).toEqual([{ id: 'outfit', patch: { pronounGuidance: ['he'] } }]);
    expect((await res.json()).componentsChanged).toBe(0);
  });

  it('refuses an id that is not in this tier, naming it, before anything is written', async () => {
    mockReadItems.mockResolvedValue([wardrobeItem({ id: 'a' })] as never);

    const res = await post({ itemIds: ['a', 'from-general'], change: { op: 'clear' } }, 'character');

    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('from-general');
    expect(resolvedPatches).toEqual([]);
  });

  it('validates its body at the schema (the middleware answers 400)', async () => {
    await expect(post({ itemIds: ['a'], change: { op: 'toggle', subject: 'she' } })).rejects.toThrow();
    await expect(post({ itemIds: ['a'], change: { op: 'add', subject: 'xe' } })).rejects.toThrow();
    await expect(post({ itemIds: ['a'], change: { op: 'add' } })).rejects.toThrow();
    await expect(post({ itemIds: [], change: { op: 'clear' } })).rejects.toThrow(/At least one item/);
    await expect(
      post({ itemIds: ['a'], change: { op: 'clear' }, components: 'move' }),
    ).rejects.toThrow(/components/);
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it('404s a project that does not exist, provisioning nothing', async () => {
    findProject.mockResolvedValue(null);
    const res = await post({ itemIds: ['a'], change: { op: 'clear' } });
    expect(res.status).toBe(404);
    expect(mockEnsureStore).not.toHaveBeenCalled();
  });
});

// ============================================================================
// POST ?action=duplicate
// ============================================================================

describe('POST ?action=duplicate', () => {
  const duplicate = (itemId: string, scope: WardrobeScope = 'project') =>
    collection(scope).POST(req('https://x.test/?action=duplicate', { itemId }, 'POST'), ctx(), { id: OWNER_ID[scope] });

  it('copies every field into the same folder through createItem, titled by nextCopyTitle', async () => {
    mockReadItems.mockResolvedValue([
      wardrobeItem({
        id: 'a',
        title: 'Cloak',
        description: 'Velvet',
        imagePrompt: 'a velvet cloak',
        appropriateness: 'evening',
        isDefault: true,
        pronounGuidance: ['she'],
        folder: 'Formal',
        imageFileId: 'pic-1',
      }),
      // An archived sibling still holds its title: the copy steps past it.
      wardrobeItem({ id: 'b', title: 'Cloak (copy)', archivedAt: '2026-02-02T00:00:00.000Z' }),
    ] as never);
    jest.mocked(listFolderPathsInMount).mockResolvedValue(['Formal'] as never);

    const res = await duplicate('a');

    expect(res.status).toBe(201);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const copy = mockCreate.mock.calls[0][1] as Record<string, unknown>;
    expect(copy).toMatchObject({
      title: 'Cloak (copy 2)',
      description: 'Velvet',
      imagePrompt: 'a velvet cloak',
      appropriateness: 'evening',
      isDefault: true,
      types: ['top'],
      componentItemIds: [],
      replace: false,
      pronounGuidance: ['she'],
      folder: 'Formal',
      archivedAt: null,
      imageFileId: null,
    });
    expect(copy.id).not.toBe('a');
    const body = await res.json();
    expect(body.wardrobeItem).toMatchObject({ title: 'Cloak (copy 2)', origin: PROJECT_ORIGIN, wear: NEVER_WORN });
  });

  it('a composite keeps its component ids verbatim; the members are not cloned', async () => {
    mockReadItems.mockResolvedValue([
      wardrobeItem({ id: 'outfit', title: 'Evening', types: ['top', 'bottom'], componentItemIds: ['p1', 'p2'], replace: true }),
      wardrobeItem({ id: 'p1', types: ['top'] }),
      wardrobeItem({ id: 'p2', types: ['bottom'] }),
    ] as never);

    const res = await duplicate('outfit');

    expect(res.status).toBe(201);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0][1]).toMatchObject({
      title: 'Evening (copy)',
      componentItemIds: ['p1', 'p2'],
      replace: true,
    });
  });

  it('404s an item not in this tier, labelled for the tier, creating nothing', async () => {
    const res = await duplicate('nope');

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'Project wardrobe item not found' });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('never provisions a store: a project with no store yet is a 404', async () => {
    findProject.mockResolvedValue({ ...PROJECT, officialMountPointId: null });

    const res = await duplicate('item-1');

    expect(res.status).toBe(404);
    expect(mockEnsureStore).not.toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("409s in an archived character's vault", async () => {
    mockResolveMount.mockRejectedValue(new CharacterArchivedError(CHAR_ID));

    const res = await duplicate('item-1', 'character');

    expect(res.status).toBe(409);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Image-prompt optimizer — every tier
// ============================================================================

describe('image-prompt optimizer actions', () => {
  it.each<WardrobeScope>(['character', 'group', 'project', 'general'])(
    '%s: apply-image-prompts writes the clamped cues in one projection',
    async (scope) => {
      mockReadItems.mockResolvedValue([wardrobeItem({ id: 'item-1' })] as never);
      mockReadGeneral.mockResolvedValue([wardrobeItem({ id: 'item-1' })] as never);
      const res = await collection(scope).POST(
        req('https://x.test/?action=apply-image-prompts', {
          changes: [{ itemId: 'item-1', imagePrompt: '**charcoal wool greatcoat**.' }],
        }, 'POST'),
        ctx(),
        { id: OWNER_ID[scope] },
      );
      expect(res.status).toBe(200);
      expect(mockCreate).not.toHaveBeenCalled();
      expect(mockUpdateMany).toHaveBeenCalledTimes(1);
      expect(resolvedPatches).toEqual([[{ id: 'item-1', patch: { imagePrompt: 'charcoal wool greatcoat' } }]]);
      await expect(res.json()).resolves.toEqual({ updated: 1, itemIds: ['item-1'] });
    },
  );

  it('character: apply-image-prompts refuses an empty change list', async () => {
    await expect(
      collection('character').POST(
        req('https://x.test/?action=apply-image-prompts', { changes: [] }, 'POST'),
        ctx(),
        { id: CHAR_ID },
      ),
    ).rejects.toThrow();
  });
});
