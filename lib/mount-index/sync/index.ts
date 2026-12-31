/**
 * `syncMountPoint` — one run of the document-store sync.
 *
 * Reads both sides once, plans, applies, writes the manifest, and reports.
 * The planner holds all the judgement; this module holds the plumbing: the
 * store-type guards, the per-store mutex that stops two runs from interleaving
 * their compare-and-swaps, the byte fetches each action needs, and the
 * bookkeeping that turns an applied plan into the next run's base.
 *
 * The verb never touches `doc_mount_chunks` or an embedding vector. It calls
 * the same write chokepoints every other writer calls, so the store's existing
 * post-write hooks do the indexing — which is also why the engine must live in
 * the server rather than in the CLI: those hooks are TypeScript in `lib/`, and
 * a lock-gated direct-SQLite writer could not run them at all.
 *
 * @module mount-index/sync
 */

import path from 'path';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { getArchivedCharacterVaultMountPointIds } from '@/lib/mount-index/character-vault';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { storeIsFrozen } from '@/lib/mount-index/capabilities';
import { checkPersistentTarget } from '@/lib/mount-index/persistent-target';
import { guardStoreWrite, loadStoreForWrite } from '@/lib/mount-index/store-write-guard';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { processSingleton } from '@/lib/utils/process-singleton';
import {
  applyDiskAction,
  birthtimeIsSettable,
  ensureTargetDirectory,
  readDiskFile,
  resolveInTarget,
  targetExists,
} from './apply-disk';
import { applyStoreAction, readStoreBytes } from './apply-store';
import { baseFromManifest, readManifest, writeManifest } from './manifest';
import { HeldPaths, planSync } from './planner';
import { descriptionSha256, descriptionsEqual, sidecarPathFor } from './sidecar';
import { walkDisk, type DiskWalkResult } from './walk-disk';
import { walkStore, type StoreWalkResult } from './walk-store';
import {
  SYNC_MANIFEST_FILENAME,
  type ManifestEntry,
  type SyncAction,
  type SyncManifest,
  type SyncOptions,
  type SyncReport,
  type SyncSummary,
} from './types';
import { getErrorMessage } from '@/lib/error-utils';
import { policyFor, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { opensWithFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { textCloses } from '@/lib/mount-index/hard-link-names';
import { markdownNameOnDisk } from '@/lib/mount-index/names-on-disk';
import { detectNativeText } from '@/lib/mount-index/path-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import type { WatchRemoval } from '@/lib/files/delete-stored-file';

export class SyncRefusedError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = 'SyncRefusedError';
  }
}

/**
 * One run per store at a time. A second run interleaved with the first would
 * see the first's half-applied writes as "changed since the plan" and report a
 * storm of conflicts — and on the disk side the two would race for the same
 * temp names. One set per process, whichever bundle copy starts the run.
 */
const inFlight = processSingleton('mount-index.sync.inFlight', () => new Set<string>());

/**
 * `watchRemoval` closes the documents open on a file the run deletes from the
 * store (`closingOpenDocuments`). It is handed in, as to every delete, because
 * this module may not import `lib/services`.
 */
export async function syncMountPoint(
  mountPoint: DocMountPoint,
  options: SyncOptions,
  { watchRemoval }: { watchRemoval?: WatchRemoval } = {}
): Promise<SyncReport> {
  const started = Date.now();
  await assertSyncable(mountPoint, options);
  if (storeIsFrozen(mountPoint)) {
    logger.debug('[Sync] The store is frozen; this run only reads it', { mountPointId: mountPoint.id, dryRun: options.dryRun, direction: options.direction });
  }

  if (inFlight.has(mountPoint.id)) {
    throw new SyncRefusedError(
      `A sync of "${mountPoint.name}" is already running`,
      'SYNC_IN_PROGRESS'
    );
  }
  inFlight.add(mountPoint.id);
  try {
    return await runSync(mountPoint, options, started, watchRemoval);
  } finally {
    inFlight.delete(mountPoint.id);
  }
}

// ============================================================================
// Guards
// ============================================================================

/**
 * Whether a run only reads the store: a preview, whichever way it looks, and a
 * run towards the disk, whose plan has no change on the store's side.
 */
const onlyReadsStore = (options: Pick<SyncOptions, 'dryRun' | 'direction'>): boolean =>
  options.dryRun || options.direction === 'to-disk';

/**
 * Whether the store takes a write is the writers' guard's to say. A frozen store
 * takes none, so nothing is synced into it; a run that only reads it goes ahead,
 * as every reader does (#1512). A conversion stops both. The rest is the sync's
 * own. Asked when a run starts, and again before its first change.
 */
async function assertSyncable(mountPoint: DocMountPoint, options: Pick<SyncOptions, 'dryRun' | 'direction'>): Promise<void> {
  if (mountPoint.mountType !== 'database') {
    throw new SyncRefusedError(
      `"${mountPoint.name}" is a ${mountPoint.mountType} store — it already IS a directory ` +
      `(${mountPoint.basePath || 'no base path recorded'}). Sync mirrors database-backed stores only.`,
      'NOT_DATABASE_BACKED'
    );
  }
  try {
    guardStoreWrite(onlyReadsStore(options) ? { ...mountPoint, enabled: true } : mountPoint, 'sync', { door: 'syncMountPoint' });
  } catch (err) {
    if (!(err instanceof FileOpError)) throw err;
    const converting = mountPoint.conversionStatus === 'converting' || mountPoint.conversionStatus === 'deconverting';
    throw new SyncRefusedError(err.message, converting ? 'CONVERSION_IN_PROGRESS' : 'STORE_DISABLED');
  }
  if (mountPoint.scanStatus === 'scanning') {
    throw new SyncRefusedError(
      `"${mountPoint.name}" is being scanned; wait for that to finish`,
      'SCAN_IN_PROGRESS'
    );
  }
  if (mountPoint.storeType === 'character') {
    // An archived character is a tombstone. Its vault is still a live, writable
    // store, so the guards are the only thing stopping a sync from editing it
    // back into existence.
    const archived = await getArchivedCharacterVaultMountPointIds();
    if (archived.includes(mountPoint.id)) {
      throw new SyncRefusedError(
        `"${mountPoint.name}" is an archived character's vault and cannot be synced. ` +
        `Rehydrate the character first.`,
        'CHARACTER_ARCHIVED'
      );
    }
  }
}

// ============================================================================
// The run
// ============================================================================

async function runSync(
  mountPoint: DocMountPoint,
  options: SyncOptions,
  started: number,
  watchRemoval?: WatchRemoval
): Promise<SyncReport> {
  const targetPath = path.resolve(options.targetPath);
  const warnings: string[] = [];

  // A mirror written into the container's own layer looks fine until the
  // container is recreated, and a to-store pass from it would then read an
  // empty directory as "everything was deleted". Refused in dry runs too, so
  // the plan says so before anything is attempted.
  const persistence = await checkPersistentTarget(targetPath);
  if (!persistence.persistent) {
    throw new SyncRefusedError(persistence.message, 'TARGET_NOT_PERSISTENT');
  }

  // `--dry-run` changes nothing on either side, and that includes not
  // conjuring the directory: an operator planning a sync against a path they
  // mistyped should be left with the mistyped path absent, not with an empty
  // folder they now have to notice and remove.
  if (options.dryRun) {
    const exists = await targetExists(targetPath);
    if (!exists) warnings.push(`${targetPath} does not exist yet; a real run would create it`);
  } else {
    await ensureTargetDirectory(targetPath);
  }

  const manifest = options.useManifest
    ? await readManifest(targetPath, mountPoint.id, warnings)
    : null;
  const base = baseFromManifest(manifest);

  const storeWalk = await walkStore(mountPoint);
  const diskWalk = await walkDisk(targetPath, mountPoint.excludePatterns ?? []);
  const rootUnreadable = diskWalk.unreadable.find(u => u.relativePath === '.');
  if (rootUnreadable) {
    throw new SyncRefusedError(
      `The target directory could not be read: ${rootUnreadable.reason}. Nothing was changed.`,
      'TARGET_UNREADABLE'
    );
  }
  warnings.push(...storeWalk.warnings, ...diskWalk.warnings);

  // A store path that already uses the sidecar suffix is ambiguous in both
  // directions; it is dropped from the walk and named here instead.
  const reserved: SyncAction[] = storeWalk.reservedPaths.map(relativePath => ({
    kind: 'conflict' as const,
    side: null,
    relativePath,
    entryKind: 'file' as const,
    reason: 'reserved name: the sidecar suffix cannot also be a document',
    outcome: 'skipped' as const,
  }));

  // What is on disk and could not be taken: one line each, and a failure, so
  // the summary and the exit status say the mirror is not whole.
  const notRead: SyncAction[] = diskWalk.unreadable.map(({ relativePath, kind, reason }) => ({
    kind: 'skip' as const,
    side: null,
    relativePath,
    entryKind: kind,
    reason: 'could not be read on disk',
    outcome: 'failed' as const,
    error: `could not be read on disk (${reason}); left as it is on both sides`,
  }));
  const collided: SyncAction[] = diskWalk.collisions.map(relativePath => ({
    kind: 'conflict' as const,
    side: null,
    relativePath,
    entryKind: 'file' as const,
    reason: 'another name on disk differs only by case; left as it is on both sides',
    outcome: 'skipped' as const,
  }));
  // Two rows of the store under one key. Which of them the file on disk is
  // cannot be known, so neither is touched, and nor is that file.
  const twins: SyncAction[] = storeWalk.collisions.map(({ relativePath, kind, twin }) => ({
    kind: 'conflict' as const,
    side: null,
    relativePath,
    entryKind: kind,
    reason: `the store also has the ${twin.kind} ${twin.relativePath}, and a sync cannot keep the two apart; left as it is on both sides`,
    outcome: 'skipped' as const,
  }));
  const held = heldPathsOf(storeWalk, diskWalk);
  // Not seen by the sync, but there: a folder that holds one cannot be removed.
  const ignoredOnDisk = [...diskWalk.ignored, ...diskWalk.orphanSidecars];
  const ignoredInStore = [...storeWalk.ignored, ...storeWalk.reservedPaths, ...storeWalk.collisions.map(c => c.relativePath)];

  const { actions, warnings: planWarnings } = planSync({
    store: storeWalk.entries,
    disk: diskWalk.entries,
    base,
    held: new HeldPaths(held),
    ignoredOnDisk: new HeldPaths(ignoredOnDisk),
    ignoredInStore: new HeldPaths(ignoredInStore),
    orphanSidecars: diskWalk.orphanSidecarFiles,
    options,
    isCharacterVault: mountPoint.storeType === 'character',
    canSetDiskBirthtime: birthtimeIsSettable(),
  });
  warnings.push(...planWarnings);

  const plan = [...reserved, ...notRead, ...collided, ...twins, ...actions];

  logger.debug('[Sync] Planned', {
    mountPointId: mountPoint.id,
    targetPath,
    storeEntries: storeWalk.entries.size,
    diskEntries: diskWalk.entries.size,
    baseEntries: base.size,
    held: held.length,
    storeCollisions: storeWalk.collisions.length,
    ignoredOnDisk: ignoredOnDisk.length,
    ignoredInStore: ignoredInStore.length,
    actions: plan.length,
    dryRun: options.dryRun,
  });

  if (!options.dryRun) {
    // What let a frozen store through is that nothing in it changes.
    if (onlyReadsStore(options) && plan.some((action) => action.side === 'store')) {
      throw new Error('A sync towards the disk planned a change in the store; nothing was changed');
    }
    // Asked again with the row as it is now: the walks can take long, and this
    // is the last moment at which a refusal leaves both sides as they were
    // (a folder made above stays, empty).
    const now = await loadStoreForWrite(mountPoint.id, 'sync', { door: 'syncMountPoint' });
    if (now) await assertSyncable(now, options);
    await applyPlan(mountPoint, targetPath, plan, warnings, watchRemoval);
    if (options.useManifest) {
      await writeManifest(
        targetPath,
        await buildManifest(mountPoint, targetPath, manifest, held)
      );
    }
    if (!birthtimeIsSettable() && plan.some(a => a.side === 'disk' && a.createdAt)) {
      warnings.push(
        `Creation dates are not settable on ${process.platform}; they are recorded in ${SYNC_MANIFEST_FILENAME} instead`
      );
    }
  }

  return {
    storeId: mountPoint.id,
    storeName: mountPoint.name,
    targetPath,
    dryRun: options.dryRun,
    actions: plan,
    summary: summarise(plan),
    warnings,
    elapsedMs: Date.now() - started,
  };
}

/** What is there, on disk or in the store, and no one entry stands for. */
function heldPathsOf(store: StoreWalkResult, disk: DiskWalkResult): string[] {
  return [
    ...disk.unreadable.map(u => u.relativePath), ...disk.collisions, ...disk.notSynced,
    ...store.collisions.map(c => c.relativePath),
  ];
}

/**
 * What closes a file about to be taken into the store as `notes.txt` (or under a
 * name that is not a text file's, `notes.md.bak`): a Markdown
 * name of it in the synced folder, as its text asks. The store keeps the two as
 * separate files, so nothing in it would say so. Names that cannot be looked for
 * close it too: the store cannot ask again.
 */
async function closedAsHardLink(targetPath: string, relativePath: string, bytes: Buffer): Promise<DocumentPolicy | undefined> {
  if (detectNativeText(relativePath) === 'markdown' || !opensWithFrontmatter(bytes.toString('utf-8', 0, 16))) return undefined;
  const text = bytes.toString('utf-8');
  if (!textCloses(text) || (await markdownNameOnDisk(resolveInTarget(targetPath, relativePath), [targetPath])) === 'no') return undefined;
  logger.debug('A file taken into the store is a hard link of a closed Markdown file', { targetPath, relativePath });
  return policyFor(null, 'markdown', text);
}

/**
 * Run the plan in order, recording each action's outcome on the action itself.
 *
 * A failing action never aborts the run: the rest of the plan is independent
 * of it, and a sync that stopped at the first unwritable file would leave the
 * operator with a directory in a state no manifest describes. Failures are
 * reported and counted, and the CLI's exit code reflects them.
 *
 * Nor does a store that is switched off meanwhile: a run that has begun
 * finishes. One change can be two actions (a file and its description, the two
 * names of a linked file), and a run that stopped between them would leave the
 * next one to settle the second half by clock, which can lose the newer text.
 */
async function applyPlan(
  mountPoint: DocMountPoint,
  targetPath: string,
  plan: SyncAction[],
  warnings: string[],
  watchRemoval?: WatchRemoval
): Promise<void> {
  for (const action of plan) {
    if (action.side === null) continue;
    try {
      const bytes = await bytesFor(mountPoint, targetPath, action);
      if (action.side === 'store') {
        const closedAs = bytes ? await closedAsHardLink(targetPath, action.pathOnDisk ?? action.relativePath, bytes) : undefined;
        const extra = { ...(closedAs ? { closedAs } : {}), ...(watchRemoval && action.kind === 'delete' ? { watchRemoval } : {}) };
        await (Object.keys(extra).length > 0 ? applyStoreAction(mountPoint.id, action, bytes, extra) : applyStoreAction(mountPoint.id, action, bytes));
      } else {
        await applyDiskAction(targetPath, action, bytes);
      }
      action.outcome = 'applied';
      logger.debug('[Sync] Applied', {
        mountPointId: mountPoint.id,
        kind: action.kind,
        side: action.side,
        relativePath: action.relativePath,
      });
    } catch (err) {
      const message = getErrorMessage(err);
      action.outcome = 'failed';
      action.error = publicErrorMessage(err);
      warnings.push(`${action.kind} ${action.side} ${action.relativePath}: ${publicErrorMessage(err)}`);
      logger.warn('[Sync] Action failed', {
        mountPointId: mountPoint.id,
        kind: action.kind,
        side: action.side,
        relativePath: action.relativePath,
        error: message,
      });
    }
  }
}

/**
 * The bytes an action needs, read from the side it is copying FROM. A
 * hard-link fan-out reads the store, which by then holds the written bytes —
 * which is why the planner orders store-side work first.
 */
async function bytesFor(
  mountPoint: DocMountPoint,
  targetPath: string,
  action: SyncAction
): Promise<Buffer | null> {
  if (action.kind !== 'create' && action.kind !== 'modify') return null;

  if (action.side === 'disk') {
    const bytes = await readStoreBytes(mountPoint.id, action.relativePath);
    if (!bytes) throw new Error(`The store has no content at ${action.relativePath}`);
    return bytes;
  }

  return readDiskFile(targetPath, action.pathOnDisk ?? action.relativePath);
}

// ============================================================================
// Manifest
// ============================================================================

/**
 * Re-read the store and re-stat the disk to record what the run actually left,
 * rather than what it meant to leave. A failed action must not be written into
 * the base as though it had succeeded — that is exactly the state that would
 * make the next run delete something.
 *
 * What either walk could not read, or could not tell apart, keeps the record it
 * had (`previous`): it was not compared, so the last agreement still stands, and
 * without it a later run would take the file for a new one and settle an edit on
 * both sides by clock.
 *
 * So does a path the two sides still disagree about (a conflict, an edit that
 * `--direction` left alone, an action that failed), and its caption on its own:
 * the record is what makes the next run report the conflict again instead of
 * letting the newer clock win.
 *
 * And so does a path only one side has. With a record it is a deletion the run
 * did not carry over (`--no-delete`, `--direction`, a removal that failed, a
 * conflict), and without the record the next run would take the file for a new
 * one and copy it back. A file that really is new on one side has no record to
 * keep. The exception is what lies beneath a folder that is a file on the other
 * side: it was displaced, not deleted, and its record is dropped so that
 * clearing the clash brings it back.
 */
async function buildManifest(
  mountPoint: DocMountPoint,
  targetPath: string,
  previous: SyncManifest | null,
  heldBefore: string[]
): Promise<SyncManifest> {
  const storeWalk = await walkStore(mountPoint);
  const diskWalk = await walkDisk(targetPath, mountPoint.excludePatterns ?? []);
  const held = new HeldPaths([...heldBefore, ...heldPathsOf(storeWalk, diskWalk)]);
  const base = baseFromManifest(previous);

  const entries: Record<string, ManifestEntry> = {};
  for (const [relativePath, entry] of Object.entries(previous?.entries ?? {})) {
    if (held.covers(relativePath)) entries[relativePath] = entry;
  }
  const clashes = new HeldPaths(
    [...storeWalk.entries.keys()].filter(key => {
      const disk = diskWalk.entries.get(key);
      return disk !== undefined && disk.kind !== storeWalk.entries.get(key)?.kind;
    })
  );
  let oneSided = 0;
  const keepRecord = (key: string, relativePath: string) => {
    const last = base.get(key);
    if (last) entries[relativePath] = last;
  };
  const keepOneSided = (key: string, relativePath: string) => {
    if (!base.has(key) || clashes.covers(key)) return;
    keepRecord(key, relativePath);
    oneSided++;
  };
  for (const [key, store] of storeWalk.entries) {
    if (held.covers(key)) continue;
    const disk = diskWalk.entries.get(key);
    // Only what both sides agree on enters the base. An entry present on one
    // side alone keeps the record it had, or stays "new there" with none.
    if (!disk) { keepOneSided(key, store.relativePath); continue; }
    // A folder here and a file there: a conflict for as long as both exist, and
    // with no record, removing either one brings the other across.
    if (disk.kind !== store.kind) continue;
    if (store.kind === 'folder') {
      entries[store.relativePath] = { kind: 'folder', createdAt: store.createdAt };
      continue;
    }
    if (store.sha256 !== disk.sha256) { keepRecord(key, store.relativePath); continue; }
    const captionOpen = held.covers(sidecarPathFor(key)) || !descriptionsEqual(store.description, disk.description);
    const last = base.get(key);
    entries[store.relativePath] = {
      kind: 'file',
      sha256: store.sha256,
      lastModified: store.lastModified,
      createdAt: store.createdAt,
      ...(captionOpen
        ? { descriptionSha256: last?.descriptionSha256, descriptionUpdatedAt: last?.descriptionUpdatedAt }
        : store.description || disk.description
        ? {
            descriptionSha256: descriptionSha256(store.description ?? ''),
            descriptionUpdatedAt: store.descriptionUpdatedAt ?? null,
          }
        : {}),
    };
  }
  for (const [key, disk] of diskWalk.entries) {
    if (!storeWalk.entries.has(key) && !held.covers(key)) keepOneSided(key, disk.relativePath);
  }
  logger.debug('[Sync] Recorded what the run left', {
    mountPointId: mountPoint.id,
    entries: Object.keys(entries).length,
    oneSidedKept: oneSided,
  });

  return {
    version: 1,
    storeId: mountPoint.id,
    storeName: mountPoint.name,
    lastSyncAt: new Date().toISOString(),
    entries,
  };
}

// ============================================================================
// Report
// ============================================================================

function summarise(plan: SyncAction[]): SyncSummary {
  const summary: SyncSummary = {
    created: 0, modified: 0, deleted: 0, touched: 0,
    described: 0, conflicts: 0, skipped: 0, failed: 0,
  };
  for (const action of plan) {
    if (action.outcome === 'failed') { summary.failed++; continue; }
    switch (action.kind) {
      case 'create': case 'mkdir':  summary.created++; break;
      case 'modify':                summary.modified++; break;
      case 'delete': case 'rmdir':  summary.deleted++; break;
      case 'touch':                 summary.touched++; break;
      case 'describe':              summary.described++; break;
      case 'conflict':              summary.conflicts++; break;
      case 'skip':                  summary.skipped++; break;
    }
  }
  return summary;
}

export type { SyncOptions, SyncReport } from './types';
export { SyncOptionsSchema } from './types';
