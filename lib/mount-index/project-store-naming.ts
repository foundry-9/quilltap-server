/**
 * Project Document Store Naming
 *
 * The Stage 1 migration gives every project's auto-created Scriptorium store
 * the name "Project Files: <project name>". When a project has multiple
 * linked document stores — its own auto-created one plus any the user has
 * manually linked through the Scriptorium UI — we need a way to tell
 * "the project's own store" apart from "manually linked stores" so reads
 * and writes land in the same place the Files card shows.
 *
 * This module is **client-safe** — it contains only pure functions over
 * already-fetched store rows. The runtime helper that creates / adopts a
 * project's official store lives in
 * `lib/mount-index/ensure-owner-store.ts` and pulls in repository code
 * (Node-only). Keep that split: anything that needs `getRepositories()`
 * MUST NOT live here, or the client bundle (`useProjectStoreId` in `components/library/store-ids.ts`) picks up `child_process`.
 *
 * @module mount-index/project-store-naming
 */

export const PROJECT_OWN_STORE_NAME_PREFIX = 'Project Files: ';

export function isProjectOwnStoreName(name: string | null | undefined): boolean {
  return typeof name === 'string' && name.startsWith(PROJECT_OWN_STORE_NAME_PREFIX);
}

export interface StoreLike {
  name: string;
  mountType: 'filesystem' | 'obsidian' | 'database';
  storeType?: 'documents' | 'character';
}

/**
 * Select the project's "own" database-backed document store from a list of
 * linked stores — for display, and for the startup heal.
 *
 * **The project names its own store** (`Project.officialMountPointId`): pass
 * it, and that store is the only answer, whatever it is called. When the named
 * store is not eligible here (folder-backed, or not among `stores`) the answer
 * is null — never a sibling, or an upload and a `doc_write_file` would land in
 * two different stores (#425). Server code that needs the project's store asks
 * `resolveProjectStore` (`lib/mount-index/reach.ts`); this stays client-safe.
 *
 * Only when the project names none (a project from before v4.10 that the
 * startup heal has not reached) does the heal heuristic apply: a
 * database-backed documents store whose name matches the migration's
 * "Project Files: ..." convention, else the first eligible store. Filesystem /
 * obsidian mounts and character stores are ignored either way since they
 * don't participate in the project-store redirect.
 */
export function pickPrimaryProjectStore<T extends StoreLike & { id?: string }>(
  stores: readonly T[],
  officialMountPointId?: string | null,
): T | null {
  const eligible = stores.filter(
    s => s.mountType === 'database' && (s.storeType ?? 'documents') === 'documents'
  );
  if (officialMountPointId) {
    return eligible.find(s => s.id === officialMountPointId) ?? null;
  }
  if (eligible.length === 0) return null;
  return eligible.find(s => isProjectOwnStoreName(s.name)) ?? eligible[0];
}
