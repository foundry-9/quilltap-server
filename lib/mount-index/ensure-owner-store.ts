/**
 * Owner Store Lifecycle — server-only.
 *
 * Find / adopt / create the official document store of a project or a group
 * and persist the FK on the owner's row. The two owners differ only in their
 * repository wiring and naming, which is all this module supplies; the
 * find/adopt/create flow itself is `ensure-official-store.ts`.
 *
 * Lives apart from the client-safe naming modules (`project-store-naming.ts`,
 * `group-store-naming.ts`) because it imports the repository factory, which
 * pulls in node-only modules.
 *
 * Used by the startup heal passes (every owner, every boot), the
 * project/group creation hooks, and every route that is about to read or
 * write an owner's store (scenarios, wardrobe) before the next heal pass runs.
 *
 * @module mount-index/ensure-owner-store
 */

import { getRepositories } from '@/lib/repositories/locator';
import { PROJECT_OWN_STORE_NAME_PREFIX, isProjectOwnStoreName } from './project-store-naming';
import { GROUP_OWN_STORE_NAME_PREFIX, isGroupOwnStoreName } from './group-store-naming';
import { builtInStoreNames } from './built-in-store-ids';
import { ensureOfficialStore, findAdoptableLinkedStore, nameOfNewStore } from './ensure-official-store';
import { foldStoreName } from './store-names';

/** A project's or group's official store: a plain documents store. */
const OWNER_STORE_SHAPE = { storeType: 'documents' as const, includePatterns: [] as string[] };

/** The two owners that have an official store. */
export type StoreOwnerKind = 'project' | 'group';

/** The name that the own store of an owner of each kind is made with. */
const OWN_STORE_NAME = {
  project: (name: string) => `${PROJECT_OWN_STORE_NAME_PREFIX}${name}`,
  group: (name: string) => `${GROUP_OWN_STORE_NAME_PREFIX}${name}`,
};

/**
 * Which of these stores somebody other than this owner points at: another project
 * or group, a character, or the setting of a built-in store. A project may be
 * linked to a group's store and the other way round, and each official store
 * holds the settings of one owner.
 *
 * @throws when that cannot be read
 */
async function storesHeldByOthers(kind: StoreOwnerKind, ownerId: string, mountPointIds: readonly string[]): Promise<Set<string>> {
  const repos = getRepositories();
  const [projects, groups, characters, builtIn] = await Promise.all([
    repos.projects.findHoldersOfStores(mountPointIds),
    repos.groups.findHoldersOfStores(mountPointIds),
    repos.characters.findHoldersOfStores(mountPointIds),
    builtInStoreNames(),
  ]);
  const ofOthers = (holders: typeof projects, of: StoreOwnerKind) => holders.filter(({ id }) => of !== kind || id !== ownerId);
  return new Set([
    ...[...ofOthers(projects, 'project'), ...ofOthers(groups, 'group'), ...characters].map(({ mountPointId }) => mountPointId),
    ...mountPointIds.filter((id) => builtIn.has(id)),
  ]);
}

/**
 * The own-store names, folded, of the other projects and groups that have no
 * usable pointer: each will look for a store of that name among its links.
 *
 * @throws when that cannot be read
 */
async function namesOthersLookFor(kind: StoreOwnerKind, ownerId: string, existingStoreIds: readonly string[]): Promise<Set<string>> {
  const repos = getRepositories();
  const [projects, groups] = await Promise.all([
    repos.projects.findOwnersWithoutStore(existingStoreIds),
    repos.groups.findOwnersWithoutStore(existingStoreIds),
  ]);
  const namesOf = (owners: typeof projects, of: StoreOwnerKind) =>
    owners.filter(({ id }) => of !== kind || id !== ownerId).map(({ name }) => foldStoreName(nameOfNewStore(OWN_STORE_NAME[of], name)));
  return new Set([...namesOf(projects, 'project'), ...namesOf(groups, 'group')]);
}

/**
 * Find or create the owner's canonical official document store and return its
 * mount-point ID. Idempotent.
 *
 * Resolution order:
 *   1. `owner.officialMountPointId`, when set and the mount point still exists,
 *      whether or not its row validates.
 *   2. An existing linked database-backed store that is nobody else's and not
 *      built in (the one of the owner's own-store name first, then a name-prefix
 *      match, then any), adopted by writing its id to `owner.officialMountPointId`.
 *   3. Otherwise a fresh `Project Files: <name>` / `Group Files: <name>` store
 *      (collision-safe name), linked and recorded on the owner.
 *
 * Returns `{ mountPointId, created }`, or null when the owner row is missing.
 *
 * @throws when the owner, its store or its links cannot be read, or a row that
 *   decides is damaged; nothing was made or adopted then
 */
export async function ensureOwnerOfficialStore(
  kind: StoreOwnerKind,
  ownerId: string,
  ownerName: string,
): Promise<{ mountPointId: string; created: boolean } | null> {
  const repos = getRepositories();

  if (kind === 'project') {
    return ensureOfficialStore(
      {
        entityLabel: 'project',
        entityLabelCapitalized: 'Project',
        entityIdLogKey: 'projectId',
        storeNameFor: OWN_STORE_NAME.project,
        storeShape: OWNER_STORE_SHAPE,
        findEntityRaw: id => repos.projects.findByIdRaw(id),
        stalePointer: 'heal',
        findAdoptable: (id, ownName) => findAdoptableLinkedStore({
          ownerId: id, links: repos.projectDocMountLinks, linksTable: 'project_doc_mount_links', ownName, isOwnStoreName: isProjectOwnStoreName,
          heldByOthers: ids => storesHeldByOthers('project', id, ids),
          namesOthersLookFor: ids => namesOthersLookFor('project', id, ids),
        }),
        setOfficialMountPointId: (id, mpId) => repos.projects.setOfficialMountPointId(id, mpId),
        link: (id, mpId) => repos.projectDocMountLinks.link(id, mpId),
      },
      ownerId,
      ownerName,
    );
  }

  return ensureOfficialStore(
    {
      entityLabel: 'group',
      entityLabelCapitalized: 'Group',
      entityIdLogKey: 'groupId',
      storeNameFor: OWN_STORE_NAME.group,
      storeShape: OWNER_STORE_SHAPE,
      findEntityRaw: id => repos.groups.findByIdRaw(id),
      stalePointer: 'heal',
      findAdoptable: (id, ownName) => findAdoptableLinkedStore({
        ownerId: id, links: repos.groupDocMountLinks, linksTable: 'group_doc_mount_links', ownName, isOwnStoreName: isGroupOwnStoreName,
        heldByOthers: ids => storesHeldByOthers('group', id, ids),
        namesOthersLookFor: ids => namesOthersLookFor('group', id, ids),
      }),
      setOfficialMountPointId: (id, mpId) => repos.groups.setOfficialMountPointId(id, mpId),
      link: (id, mpId) => repos.groupDocMountLinks.link(id, mpId),
    },
    ownerId,
    ownerName,
  );
}
