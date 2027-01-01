/**
 * Regression tests for ensureOwnerOfficialStore FK persistence.
 *
 * The provisioning helpers run BEFORE the store files (properties.json et al.)
 * exist — group/project `create()` writes those only after ensure() returns.
 * They must therefore persist `officialMountPointId` through the RAW
 * `setOfficialMountPointId` setter, never the overlay-applying `update()`,
 * whose closing re-read (`apply*StoreOverlayOne`) would throw
 * `*StoreUnavailableError: properties.json missing`.
 *
 * These tests pin that contract: ensure() calls setOfficialMountPointId and
 * never update(). Regressing to update() reintroduces the create-time 500.
 *
 * The second half is refactor 5.1, S1.P4: an owner whose store, links or row
 * cannot be read has not lost its store, so none is made or adopted. The same
 * on a real instance: `stores-names-and-owners.integration.test.ts`.
 *
 * Strategy: fake repositories — no real database, no document store.
 */

import { describe, it, expect } from '@jest/globals';
import { everyRow } from '../../../helpers/every-row';
import { useFakeRepositories, type Stubs } from '../../../helpers/fake-repositories';
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store';
import type { EveryRow, SkippedRow } from '@/lib/database/repositories/every-row';

const damaged = (id: string): SkippedRow => ({ id, reason: 'invalid', issues: ['scanStatus: Invalid option'] });

/** The repositories of an owner ('groups' | 'projects'), its links and the stores there are. */
function makeRepos(opts: {
  entity: 'groups' | 'projects';
  rawRow: Record<string, unknown> | null;
  links?: Array<{ mountPointId: string }>;
  mountPointsById?: Record<string, unknown>;
  damagedStores?: string[];
  createdMountPointId?: string;
  /** Who points at a store: an owner of the kind under test, unless `in` says another. */
  holders?: Array<{ id: string; mountPointId: string; in?: 'groups' | 'projects' | 'characters' }>;
}) {
  const stores = opts.mountPointsById ?? {};
  const damagedStores = opts.damagedStores ?? [];
  const linksKey = opts.entity === 'groups' ? 'groupDocMountLinks' : 'projectDocMountLinks';
  const holdersIn = (key: string) => ({
    findHoldersOfStores: async (ids: readonly string[]) =>
      (opts.holders ?? []).filter((h) => (h.in ?? opts.entity) === key && ids.includes(h.mountPointId)).map(({ id, mountPointId }) => ({ id, mountPointId })),
    findOwnersWithoutStore: async () => [],
  });
  const repos = useFakeRepositories({
    groups: holdersIn('groups'),
    projects: holdersIn('projects'),
    characters: holdersIn('characters'),
    docMountPoints: {
      findExistingIds: async (ids: readonly string[]) => new Set(ids.filter((id) => id in stores || damagedStores.includes(id))),
      readEvery: async () => ({ rows: Object.values(stores), skipped: damagedStores.map(damaged) }),
      readStoreColumns: async () => [...Object.values(stores), ...damagedStores.map((id) => ({ id, name: `Damaged ${id}`, mountType: 'database', storeType: 'documents' }))],
      create: async () => ({ id: opts.createdMountPointId ?? 'mp-new' }),
    },
    [opts.entity]: {
      ...holdersIn(opts.entity),
      findByIdRaw: async () => opts.rawRow,
      setOfficialMountPointId: async () => undefined,
      update: async () => opts.rawRow,
    },
    [linksKey]: {
      link: async () => undefined,
      readEveryOfOwner: async () => everyRow(opts.links),
      readLinkedStoreIds: async () => [{ linkId: 'link-1', mountPointId: 'mp-1' }],
    },
  } as unknown as Stubs);
  return { repos, entityRepo: repos.mocks[opts.entity], linksRepo: repos.mocks[linksKey], docMountPoints: repos.mocks.docMountPoints };
}

describe('ensureOwnerOfficialStore(group) — raw FK write contract', () => {
  it('creates a fresh store and persists the FK via setOfficialMountPointId, not update', async () => {
    const { entityRepo, docMountPoints, linksRepo } = makeRepos({
      entity: 'groups',
      rawRow: { id: 'g1', name: 'Cabal', officialMountPointId: null },
      links: [],
      createdMountPointId: 'mp-1',
    });

    const result = await ensureOwnerOfficialStore('group', 'g1', 'Cabal');

    expect(result).toEqual({ mountPointId: 'mp-1', created: true });
    expect(docMountPoints.create).toHaveBeenCalledTimes(1);
    expect(linksRepo.link).toHaveBeenCalledWith('g1', 'mp-1');
    expect(entityRepo.setOfficialMountPointId).toHaveBeenCalledWith('g1', 'mp-1');
    // The overlay-applying update() must NOT be touched on the provisioning path.
    expect(entityRepo.update).not.toHaveBeenCalled();
  });

  it('adopts an existing linked store via setOfficialMountPointId, not update', async () => {
    const adopted = {
      id: 'mp-existing',
      name: 'Group Files: Cabal',
      mountType: 'database',
      storeType: 'documents',
    };
    const { entityRepo } = makeRepos({
      entity: 'groups',
      rawRow: { id: 'g1', name: 'Cabal', officialMountPointId: null },
      links: [{ mountPointId: 'mp-existing' }],
      mountPointsById: { 'mp-existing': adopted },
    });

    const result = await ensureOwnerOfficialStore('group', 'g1', 'Cabal');

    expect(result).toEqual({ mountPointId: 'mp-existing', created: false, adopted: true });
    expect(entityRepo.setOfficialMountPointId).toHaveBeenCalledWith('g1', 'mp-existing');
    expect(entityRepo.update).not.toHaveBeenCalled();
  });

  it('returns the existing store untouched when the FK is already valid', async () => {
    const { entityRepo } = makeRepos({
      entity: 'groups',
      rawRow: { id: 'g1', name: 'Cabal', officialMountPointId: 'mp-1' },
      mountPointsById: { 'mp-1': { id: 'mp-1' } },
    });

    const result = await ensureOwnerOfficialStore('group', 'g1', 'Cabal');

    expect(result).toEqual({ mountPointId: 'mp-1', created: false });
    expect(entityRepo.setOfficialMountPointId).not.toHaveBeenCalled();
    expect(entityRepo.update).not.toHaveBeenCalled();
  });
});

describe('ensureOwnerOfficialStore(project) — raw FK write contract', () => {
  it('creates a fresh store and persists the FK via setOfficialMountPointId, not update', async () => {
    const { entityRepo, docMountPoints, linksRepo } = makeRepos({
      entity: 'projects',
      rawRow: { id: 'p1', name: 'Saga', officialMountPointId: null },
      links: [],
      createdMountPointId: 'mp-2',
    });

    const result = await ensureOwnerOfficialStore('project', 'p1', 'Saga');

    expect(result).toEqual({ mountPointId: 'mp-2', created: true });
    expect(docMountPoints.create).toHaveBeenCalledTimes(1);
    expect(linksRepo.link).toHaveBeenCalledWith('p1', 'mp-2');
    expect(entityRepo.setOfficialMountPointId).toHaveBeenCalledWith('p1', 'mp-2');
    expect(entityRepo.update).not.toHaveBeenCalled();
  });
});

describe.each([
  ['group', 'groups', 'groupDocMountLinks'],
  ['project', 'projects', 'projectDocMountLinks'],
] as const)('ensureOwnerOfficialStore(%s) — what cannot be read is not missing (S1.P4)', (kind, entity, linksKey) => {
  const row = (officialMountPointId: string | null) => ({ id: 'o1', name: 'Saga', officialMountPointId });
  const store = { id: 'mp-1', name: 'Files', mountType: 'database', storeType: 'documents' };
  const ensure = () => ensureOwnerOfficialStore(kind, 'o1', 'Saga');
  const expectNothingWritten = (made: ReturnType<typeof makeRepos>) => {
    expect(made.docMountPoints.create).not.toHaveBeenCalled();
    expect(made.entityRepo.setOfficialMountPointId).not.toHaveBeenCalled();
    expect(made.linksRepo.link).not.toHaveBeenCalled();
  };

  it('keeps a store whose row is damaged', async () => {
    const made = makeRepos({ entity, rawRow: row('mp-1'), damagedStores: ['mp-1'] });

    expect(await ensure()).toEqual({ mountPointId: 'mp-1', created: false });
    expectNothingWritten(made);
  });

  it('throws when the store it points at cannot be looked up', async () => {
    const made = makeRepos({ entity, rawRow: row('mp-1'), mountPointsById: { 'mp-1': store } });
    made.repos.failReads('docMountPoints', 'findExistingIds');

    await expect(ensure()).rejects.toMatchObject({ code: 'READ_FAILED' });
    expectNothingWritten(made);
  });

  it('makes a new one when the store is gone', async () => {
    const made = makeRepos({ entity, rawRow: row('mp-gone'), createdMountPointId: 'mp-2' });

    expect(await ensure()).toEqual({ mountPointId: 'mp-2', created: true });
    expect(made.entityRepo.setOfficialMountPointId).toHaveBeenCalledWith('o1', 'mp-2');
  });

  it.each([
    ['the links', linksKey, 'readEveryOfOwner'],
    ['the stores they name', 'docMountPoints', 'readEvery'],
    ['the names that are taken', 'docMountPoints', 'readStoreColumns'],
    ['who points at them among the projects', 'projects', 'findHoldersOfStores'],
    ['who points at them among the groups', 'groups', 'findHoldersOfStores'],
    ['who points at them among the characters', 'characters', 'findHoldersOfStores'],
    ['which projects have no store', 'projects', 'findOwnersWithoutStore'],
    ['which groups have no store', 'groups', 'findOwnersWithoutStore'],
    ['the owner itself', entity, 'findByIdRaw'],
  ] as const)('throws when it cannot read %s', async (what, key, method) => {
    const made = makeRepos({ entity, rawRow: row(null), links: what === 'the names that are taken' ? [] : [{ mountPointId: 'mp-1' }], mountPointsById: { 'mp-1': store } });
    made.repos.failReads(key as 'docMountPoints', method as 'readEvery');

    await expect(ensure()).rejects.toMatchObject({ code: 'READ_FAILED' });
    expectNothingWritten(made);
  });

  it('adopts none while a store it is linked to is damaged, also beside one that would do', async () => {
    const made = makeRepos({
      entity, rawRow: row(null), links: [{ mountPointId: 'mp-1' }, { mountPointId: 'mp-9' }], mountPointsById: { 'mp-1': store }, damagedStores: ['mp-9'],
    });

    await expect(ensure()).rejects.toMatchObject({ code: 'INVALID_ROW', id: 'mp-9' });
    expectNothingWritten(made);
  });

  it('adopts none while one of its links is damaged', async () => {
    const made = makeRepos({ entity, rawRow: row(null), mountPointsById: { 'mp-1': store } });
    made.linksRepo.readEveryOfOwner.mockResolvedValue({ rows: [], skipped: [damaged('link-1')] } as EveryRow<never>);

    await expect(ensure()).rejects.toMatchObject({ code: 'INVALID_ROW', id: 'link-1' });
    expectNothingWritten(made);
  });

  it.each(['groups', 'projects', 'characters'] as const)('never adopts a store that one of the %s points at, and asks once for all of them', async (holder) => {
    const theirs = { ...store, id: 'mp-0', name: kind === 'group' ? 'Group Files: Saga' : 'Project Files: Saga' };
    const made = makeRepos({
      entity, rawRow: row(null), links: [{ mountPointId: 'mp-0' }, { mountPointId: 'mp-1' }], mountPointsById: { 'mp-0': theirs, 'mp-1': store },
      holders: [{ id: 'somebody', mountPointId: 'mp-0', in: holder }],
    });

    expect(await ensure()).toEqual({ mountPointId: 'mp-1', created: false, adopted: true });
    expect(made.repos.mocks[holder].findHoldersOfStores.mock.calls).toEqual([[['mp-0', 'mp-1']]]);
  });

  it('is not held up by a damaged store of somebody else, nor by a link to one that is gone', async () => {
    const made = makeRepos({
      entity, rawRow: row(null), links: [{ mountPointId: 'mp-gone' }, { mountPointId: 'mp-1' }], mountPointsById: { 'mp-1': store }, damagedStores: ['mp-9'],
    });

    expect(await ensure()).toEqual({ mountPointId: 'mp-1', created: false, adopted: true });
    expect(made.docMountPoints.create).not.toHaveBeenCalled();
  });
});
