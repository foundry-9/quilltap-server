/**
 * Group Document Store Naming
 *
 * A group's own store is the one its row names (`Group.officialMountPointId`).
 * The name convention here, "Group Files: <name>", is what that store is
 * called when it is created, and what `ensure-owner-store.ts` prefers when it
 * adopts a linked store for a group whose pointer is still empty.
 *
 * This module is **client-safe** — it contains only pure functions over
 * already-fetched store rows. The runtime helper that creates / adopts a
 * group's official store lives in `lib/mount-index/ensure-owner-store.ts`
 * and pulls in repository code (Node-only). Keep that split: anything that
 * needs `getRepositories()` MUST NOT live here, or the FileBrowser bundle
 * picks up `child_process`.
 *
 * @module mount-index/group-store-naming
 */

export const GROUP_OWN_STORE_NAME_PREFIX = 'Group Files: ';

export function isGroupOwnStoreName(name: string | null | undefined): boolean {
  return typeof name === 'string' && name.startsWith(GROUP_OWN_STORE_NAME_PREFIX);
}
