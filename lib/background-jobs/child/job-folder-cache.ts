/**
 * Per-job folder-ensure memo, and the job's answer to "have I put something in
 * this folder?" (AsyncLocalStorage).
 *
 * Deliberately dependency-free so it can be imported from
 * `lib/mount-index/folder-paths.ts` without dragging the repositories barrel
 * (and its heavy transitive imports) into that module's dependency graph.
 *
 * A fresh map is established once per background job by `runWithJobScope`
 * (which nests `runWithJobFolderCache`). `ensureFolderPath` uses the map to
 * avoid buffering a duplicate `docMountFolders.create` for a folder it already
 * ensured in the same job — in the forked child, repository writes are
 * buffered and reads use a readonly connection, so the existence check can't
 * see a same-job buffered create and the duplicate would violate the
 * (mountPointId, parentId, name) unique index when the parent applies the
 * batch, atomically rolling back the whole job. Outside a job scope (the
 * parent HTTP path) the store is empty and the accessor returns null, where
 * read-your-writes makes the memo unnecessary.
 *
 * `folderHasContents` asks {@link jobFilledFolder} for the same reason: a file
 * the job moved into a folder shows in no read until the job commits. The
 * question whether a path has room for a file or a folder asks {@link jobMoves}
 * (`assertRoomInStore`). The proxy, which knows what it has buffered, supplies
 * the answers.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { processSingleton } from '@/lib/utils/process-singleton';

/** Memo value: the ensured folder's id plus its stored-casing path. */
export interface EnsuredFolderMemo {
  id: string;
  path: string;
  /**
   * The list of folders made for one move alone that this folder is on, while
   * nothing else in the job has asked for it (`ensureFolder`'s `made`, #1120).
   */
  madeForMove?: string[];
}

type JobFilledFolder = (mountPointId: string, folderId: string, folderPath: string) => boolean;

/**
 * What the running job has moved. Until the job commits, every read shows it
 * where it was, and calls the place it went to free.
 */
export interface JobMoves {
  /** Whether the job moved this link or folder away from the path a read has it at. */
  away(id: string, mountPointId: string, atPath: string): boolean;
  /** Whether the job moved a file to the path. */
  fileTo(mountPointId: string, atPath: string): boolean;
  /** The folders the job moved to the path, of whichever store: a folder stays in its own. */
  foldersTo(atPath: string): string[];
}

const NOTHING_MOVED: JobMoves = { away: () => false, fileTo: () => false, foldersTo: () => [] };

interface JobFolderScope {
  ensured: Map<string, EnsuredFolderMemo>;
  filled: JobFilledFolder;
  moves: JobMoves;
}

// Process-wide (#643): a process may evaluate this module more than once, and a
// scope entered through one copy must be visible to every other copy.
const folderCacheStore = processSingleton('jobs.child.folderCache.scope', () => new AsyncLocalStorage<JobFolderScope>());

/**
 * Run `fn` with a fresh per-job folder-ensure memo in scope. Nested inside
 * `runWithJobScope` so every job handler gets one. `filled` answers
 * {@link jobFilledFolder} for the job, and `moves` {@link jobMoves}.
 */
export function runWithJobFolderCache<T>(
  fn: () => Promise<T>,
  filled: JobFilledFolder = () => false,
  moves: JobMoves = NOTHING_MOVED,
): Promise<T> {
  return folderCacheStore.run({ ensured: new Map(), filled, moves }, fn);
}

/** What the running job has moved; nothing outside a job scope, where a move is made at once. */
export function jobMoves(): JobMoves {
  return folderCacheStore.getStore()?.moves ?? NOTHING_MOVED;
}

/**
 * The current job's folder-ensure memo, keyed by `${mountPointId}:${path}` with
 * the path folded as the store compares it (`foldStorePath`) →
 * folder id + stored-casing path. Null outside a job scope.
 */
export function getJobFolderEnsureCache(): Map<string, EnsuredFolderMemo> | null {
  return folderCacheStore.getStore()?.ensured ?? null;
}

/**
 * Whether the running job has moved a file to somewhere under this store
 * folder, or made or moved a folder in it. Those land only when the job
 * commits, and until then every read calls the folder empty, so the check
 * before a folder is deleted asks here too (`folderHasContents`, #1110). False
 * outside a job scope.
 */
export function jobFilledFolder(mountPointId: string, folderId: string, folderPath: string): boolean {
  return folderCacheStore.getStore()?.filled(mountPointId, folderId, folderPath) ?? false;
}
