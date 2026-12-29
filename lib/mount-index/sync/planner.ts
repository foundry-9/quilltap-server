/**
 * The sync planner. PURE: two walks, a base, and the options in; a list of
 * actions out. No SQLite, no `fs`, no clock.
 *
 * Everything the sync decides is decided here, which is what makes the
 * decision table testable row by row rather than by running a sync and
 * inspecting a directory afterwards.
 *
 * The rules, in one place:
 *
 *   - **SHA-256 first, timestamps second.** Equal bytes and unequal clocks is
 *     a `touch`, never a copy. This is with the grain of the mount index,
 *     whose scanner already decides "unchanged" purely by sha.
 *   - **A difference is resolved by the newer side**, unless the base shows
 *     both sides moved since the last agreement — that is a `conflict`,
 *     reported and skipped. `--prefer store|disk` overrides both.
 *   - **Edited on one side and deleted on the other is a conflict,** and so is
 *     a vault keystone deleted on disk. `--prefer` with the side that still
 *     has the file copies it back; with the other it stays a conflict, because
 *     no preference deletes an edited file.
 *   - **A deletion propagates only when the base proves it.** With no base —
 *     a first run — an entry missing on one side is created there. The sync
 *     never deletes something it has no record of.
 *   - **What could not be read is not absent.** A disk path that is there and
 *     has no entry (`held`) is left as it is on both sides, with everything
 *     beneath it: no deletion, and no copy written over it.
 *     The same goes for two rows of the store that share a key.
 *   - **A change to the store uses the store's spelling** (`spellAsStore`). Its
 *     index tells accented letters apart by case and the key here does not, so
 *     the disk's spelling could name no file there, or make a second one.
 *   - **A folder that holds something the sync ignores is not removed.** It is
 *     not empty, so the removal could only fail, on every run. It is a `skip`
 *     that names what is in the way.
 *   - **An action carries what the walk saw where it writes or removes**
 *     (`expected…`), and the applier refuses a mismatch: a file saved during the
 *     run is not the one that was planned for. What the run itself changes is
 *     no mismatch, so an action on another member of a hard-link group comes
 *     before the write that reaches the whole group.
 *   - **`createdAt` takes the older of the two.** A file's creation date must
 *     not move later merely because a copy of it was made.
 *
 * @module mount-index/sync/planner
 */

import { CHARACTER_VAULT_KEYSTONES as LAYOUT_KEYSTONES } from '@/lib/characters/vault/layout';
import * as posixPath from 'path/posix';
import { carriesCaption, textFileTypeFor } from '@/lib/mount-index/text-file-types';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import { descriptionSha256, descriptionsEqual, sidecarPathFor } from './sidecar';
import {
  MTIME_TOLERANCE_MS,
  hasSidecar,
  type ManifestEntry,
  type SyncAction,
  type SyncEntry,
  type SyncEntryMap,
  type SyncOptions,
  type SyncSide,
  type WalkedFile,
} from './types';

/**
 * A character vault's keystones, lower-cased: the layout's keystones (every
 * file a populated vault always holds — the overlay treats a vault without its
 * anchor as broken), plus the dressing instructions the wardrobe reads. A sync
 * must never propagate their deletion from disk — an operator who tidied a
 * directory would otherwise hollow the character.
 */
export const CHARACTER_VAULT_KEYSTONES: readonly string[] = [
  ...LAYOUT_KEYSTONES.map((p) => p.toLowerCase()),
  // `WARDROBE_INSTRUCTIONS_PATH` in `character-vault.ts`, spelt here so the
  // planner stays free of the provisioner's imports.
  'wardrobe/instructions.md',
];

/** Paths that are there but have no entry, and how the keys around them stand. */
export class HeldPaths {
  private readonly keys: ReadonlySet<string>;
  /** Folder key → the first path beneath it, spelt as it was given. */
  private readonly ancestors = new Map<string, string>();

  constructor(relativePaths: Iterable<string> = []) {
    const keys = new Set<string>();
    for (const relativePath of relativePaths) {
      const key = relativePath.toLowerCase();
      keys.add(key);
      for (const parent of parentsOf(key)) {
        if (!this.ancestors.has(parent)) this.ancestors.set(parent, relativePath);
      }
    }
    this.keys = keys;
  }

  /** True when `path` is held, or lies beneath a folder that is. */
  covers(path: string): boolean {
    if (this.keys.size === 0) return false;
    const key = path.toLowerCase();
    return this.keys.has('.') || this.keys.has(key) || parentsOf(key).some(parent => this.keys.has(parent));
  }

  /** True when something held lies beneath the folder `path`. */
  isWithin(path: string): boolean {
    return this.firstWithin(path) !== undefined;
  }

  /** A held path beneath the folder `path`, to name in a report. */
  firstWithin(path: string): string | undefined {
    return this.ancestors.get(path.toLowerCase());
  }
}

/** `a/b/c.md` → `a`, `a/b`. */
function parentsOf(key: string): string[] {
  const segments = key.split('/');
  return segments.slice(1).map((_, i) => segments.slice(0, i + 1).join('/'));
}

export interface PlanInput {
  store: SyncEntryMap;
  disk: SyncEntryMap;
  base: Map<string, ManifestEntry>;
  /**
   * What is on disk and in no entry of `disk`, and what in the store shares a key
   * with another row. The caller reports each one.
   */
  held: HeldPaths;
  /**
   * What the sync does not see on disk (dot-entries, leftover temporary files, a
   * sidecar with no partner). Unlike `held` it freezes nothing: it only keeps
   * the folder it is in from being removed.
   */
  ignoredOnDisk: HeldPaths;
  /** The same for the store: dot-paths, and documents with a reserved name. */
  ignoredInStore: HeldPaths;
  /** Description files on disk with no file to describe, by the lower-cased path of that file. */
  orphanSidecars?: ReadonlyMap<string, WalkedFile>;
  options: SyncOptions;
  /** True for a `storeType = 'character'` store: keystone deletions are refused. */
  isCharacterVault: boolean;
  /**
   * Whether this platform can be made to report the creation date the sync
   * asks for (macOS, via the `utimes` two-step). Where it cannot, a disk
   * `createdAt` that disagrees must NOT drive a `touch`: the touch could not
   * change the answer, the next walk would read the same disagreement, and the
   * sync would plan the same futile action every run forever. The manifest
   * carries the value instead, so the comparison stays right even where the
   * filesystem's own answer cannot be.
   */
  canSetDiskBirthtime: boolean;
}

// ============================================================================
// Comparison helpers
// ============================================================================

function timeOf(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** Within {@link MTIME_TOLERANCE_MS} counts as the same instant. */
function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = timeOf(a);
  const y = timeOf(b);
  if (x === null || y === null) return x === y;
  return Math.abs(x - y) <= MTIME_TOLERANCE_MS;
}

/** The older of two creation dates; a side that cannot say never wins. */
function olderCreatedAt(a: string | null | undefined, b: string | null | undefined): string | null {
  const x = timeOf(a);
  const y = timeOf(b);
  if (x === null) return b ?? null;
  if (y === null) return a ?? null;
  return x <= y ? (a ?? null) : (b ?? null);
}

function humanGap(aIso: string, bIso: string): string {
  const ms = Math.abs(new Date(aIso).getTime() - new Date(bIso).getTime());
  const mins = Math.round(ms / 60_000);
  if (mins < 1) return 'moments';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours < 24) return rem ? `${hours}h ${rem}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

// ============================================================================
// Plan
// ============================================================================

export function planSync(input: PlanInput): { actions: SyncAction[]; warnings: string[] } {
  const { store, disk, base, held, ignoredOnDisk, ignoredInStore, orphanSidecars, options, isCharacterVault, canSetDiskBirthtime } = input;
  const warnings: string[] = [];
  const actions: SyncAction[] = [];

  const keys = new Set<string>([...store.keys(), ...disk.keys(), ...base.keys()]);

  // Folders first, then files — a `create disk` needs its directory to exist,
  // and the folder ordering below puts parents before children. Deletions are
  // re-sorted at the end, children before parents.
  const folderActions: SyncAction[] = [];
  const fileActions: SyncAction[] = [];
  const deleteActions: SyncAction[] = [];

  /** Paths whose store-side content this plan rewrites; their group siblings are stale on disk. */
  const storeRewrites = new Set<string>();

  // A directory on one side where the other has a file: whatever lies beneath
  // is the conflict's too, and not a set of deletions.
  const clashing = new Set<string>();
  for (const [key, s] of store) {
    const d = disk.get(key);
    if (d && d.kind !== s.kind) clashing.add(key);
  }
  const clashes = new HeldPaths(clashing);

  for (const key of keys) {
    if (held.covers(key)) continue;
    if (clashes.covers(key) && !clashing.has(key)) continue;
    const captionHeld = held.covers(sidecarPathFor(key));

    const s = store.get(key);
    const d = disk.get(key);
    const b = base.get(key);

    // The kinds disagree — one side has a directory where the other has a
    // file. Nothing sensible to do but say so.
    if (s && d && s.kind !== d.kind) {
      fileActions.push(conflictAction(
        s.relativePath, s.kind,
        `a ${s.kind} in the store, a ${d.kind} on disk`
      ));
      continue;
    }

    const kind = (s ?? d ?? null)?.kind ?? (b?.kind ?? 'file');
    const sink = kind === 'folder' ? folderActions : fileActions;

    if (!s && !d) {
      // Gone from both sides; the manifest simply forgets it.
      continue;
    }

    // ---- present on one side only -------------------------------------
    if (s && !d) {
      const storeChanged = !b || b.sha256 !== s.sha256;
      const inTheWay = kind === 'folder' ? ignoredInStore.firstWithin(key) : undefined;
      const orphan = orphanSidecars?.get(key);
      if (!b) {
        pushRestore(sink, 'disk', s, captionHeld, options, orphan);
      } else if (storeChanged && kind === 'file') {
        // Edited in the store, deleted on disk. Either answer discards work.
        if (options.prefer === 'store') pushRestore(sink, 'disk', s, captionHeld, options, orphan);
        else sink.push(conflictAction(
          s.relativePath, kind,
          'edited in the store and deleted on disk; delete it in the store too, or --prefer store to restore it'
        ));
      } else if (!options.propagateDeletes) {
        sink.push(skipAction(s.relativePath, kind, 'deleted on disk (--no-delete)'));
      } else if (isCharacterVault && isKeystone(s.relativePath)) {
        if (options.prefer === 'store') pushRestore(sink, 'disk', s, captionHeld, options, orphan);
        else sink.push(conflictAction(
          s.relativePath, kind,
          'a character vault keystone cannot be deleted by a sync; --prefer store to restore it'
        ));
      } else if (inTheWay !== undefined) {
        sink.push(skipAction(
          s.relativePath, kind,
          `deleted on disk, but in the store it still holds ${inTheWay}, which the sync leaves alone`
        ));
      } else {
        push(sink, removal('store', s, 'deleted on disk since last sync', captionHeld), options);
      }
      continue;
    }

    if (d && !s) {
      const diskChanged = !b || b.sha256 !== d.sha256;
      const inTheWay = kind === 'folder' ? held.firstWithin(key) ?? ignoredOnDisk.firstWithin(key) : undefined;
      if (!b) {
        pushRestore(sink, 'store', d, captionHeld, options);
      } else if (diskChanged && kind === 'file') {
        if (options.prefer === 'disk') pushRestore(sink, 'store', d, captionHeld, options);
        else sink.push(conflictAction(
          d.relativePath, kind,
          'edited on disk and deleted in the store; delete it on disk too, or --prefer disk to restore it'
        ));
      } else if (!options.propagateDeletes) {
        sink.push(skipAction(d.relativePath, kind, 'deleted in the store (--no-delete)'));
      } else if (inTheWay !== undefined) {
        sink.push(skipAction(
          d.relativePath, kind,
          `deleted in the store, but on disk it still holds ${inTheWay}, which the sync leaves alone`
        ));
      } else {
        push(sink, removal('disk', d, 'deleted in the store since last sync', captionHeld), options);
      }
      continue;
    }

    if (!s || !d) continue; // unreachable; satisfies the narrowing

    // ---- present on both sides ----------------------------------------
    if (kind === 'folder') {
      // A folder that exists on both sides has nothing to reconcile: its
      // timestamps are not meaningful (every file written into it moves the
      // directory's mtime) and its contents are separate entries.
      continue;
    }

    const contentEqual = s.sha256 === d.sha256;

    if (!contentEqual) {
      const winner = chooseWinner(s, d, b, options);
      if (winner === 'conflict') {
        fileActions.push(conflictAction(
          s.relativePath, 'file',
          'both sides changed; --prefer to resolve'
        ));
        continue;
      }
      const from = winner === 'store' ? s : d;
      const to: SyncSide = winner === 'store' ? 'disk' : 'store';
      const gap = humanGap(s.lastModified, d.lastModified);
      const reason =
        options.prefer !== 'newer'
          ? `--prefer ${options.prefer}`
          : `${winner} newer by ${gap}`;
      const action = materialise(to, from, olderCreatedAt(s.createdAt, d.createdAt));
      action.kind = 'modify';
      action.reason = reason;
      // The store's path casing is authoritative on the store side; the disk's
      // on the disk side. A pure-case rename follows the content winner.
      action.relativePath = to === 'store' ? d.relativePath : s.relativePath;
      action.linkId = s.linkId;
      if (to === 'store') action.expectedStoreSha256 = s.sha256;
      else action.expectedOnDisk = walkedFile(d);
      push(fileActions, action, options);
      if (to === 'store') storeRewrites.add(key);
    } else {
      // Bytes agree. Timestamps may not.
      const winnerTime = newerTimestamp(s, d, options);
      const targetCreatedAt = olderCreatedAt(s.createdAt, d.createdAt);

      if (!sameInstant(s.lastModified, winnerTime) || !sameInstant(s.createdAt, targetCreatedAt)) {
        push(fileActions, {
          kind: 'touch', side: 'store', relativePath: s.relativePath, entryKind: 'file',
          lastModified: winnerTime, createdAt: targetCreatedAt,
          reason: `mtime ${winnerTime}`,
          linkId: s.linkId, expectedStoreSha256: s.sha256, outcome: 'planned',
        }, options);
      }
      const diskBirthOff =
        canSetDiskBirthtime && d.createdAt !== null && !sameInstant(d.createdAt, targetCreatedAt);
      if (!sameInstant(d.lastModified, winnerTime) || diskBirthOff) {
        push(fileActions, {
          kind: 'touch', side: 'disk', relativePath: d.relativePath, entryKind: 'file',
          lastModified: winnerTime,
          createdAt: canSetDiskBirthtime ? targetCreatedAt : undefined,
          reason: `mtime ${winnerTime}`,
          expectedOnDisk: walkedFile(d), outcome: 'planned',
        }, options);
      }
    }

    // ---- descriptions --------------------------------------------------
    if (!captionHeld) planDescription(s, d, b, options, fileActions, warnings);
  }

  // A store-side rewrite fans out to the writer's hard-link group, so the
  // siblings' disk copies are stale the moment this run lands. Refresh them in
  // the SAME run rather than leaving the operator to invoke the verb twice.
  planGroupFanOut(store, disk, storeRewrites, held, options, fileActions, warnings);

  spellAsStore(store, [...folderActions, ...fileActions]);
  keepFoldersInUse(folderActions, fileActions);

  // Deletions go last, children before parents, so an `rmdir` finds an empty
  // directory. Everything else runs parents-first.
  for (const action of [...folderActions, ...fileActions]) {
    if (action.kind === 'delete' || action.kind === 'rmdir') deleteActions.push(action);
  }
  const creations = [...folderActions, ...fileActions].filter(
    a => a.kind !== 'delete' && a.kind !== 'rmdir'
  );

  // Store-side work runs first. A hard-link fan-out reads the sibling's bytes
  // back out of the store, so the write that produced them must already have
  // landed; nothing else depends on the order across sides.
  creations.sort(storeFirstThen(byPathDepth(1)));
  deleteActions.sort(byPathDepth(-1));

  // The same write gives every other member of the group its bytes. An action
  // that expects a member as the walk saw it runs before that.
  const rewritten = groupsOf(store, storeRewrites);
  const goesFirst = (a: SyncAction): boolean => {
    const group = store.get(a.relativePath.toLowerCase())?.linkGroupId;
    return a.side === 'store' && (a.kind === 'delete' || a.kind === 'touch') && !!group && rewritten.has(group);
  };
  const ordered = [...creations, ...deleteActions];
  actions.push(...ordered.filter(goesFirst), ...ordered.filter(a => !goesFirst(a)));
  return { actions, warnings };
}

// ============================================================================
// Pieces
// ============================================================================

/**
 * A disk-side answer to whether a path will land in the store as a file that
 * may carry a caption. The store walk knows the real `fileType`, but on a
 * first-run adoption there is no store entry yet: every text file becomes a
 * document, which has none, except an SVG, which has one either way.
 */
function willCarryCaption(relativePath: string): boolean {
  return carriesCaption({ relativePath, fileType: textFileTypeFor(relativePath) ?? 'blob' });
}

function isKeystone(relativePath: string): boolean {
  return CHARACTER_VAULT_KEYSTONES.includes(relativePath.toLowerCase());
}

/**
 * Name each store-side action as the store does: by its own path for a file it
 * has, and beneath its own folder for a new one. A path the store's index takes
 * for the same keeps the disk's letter case.
 */
function spellAsStore(store: SyncEntryMap, actions: SyncAction[]): void {
  for (const action of actions) {
    if (action.side !== 'store') continue;
    const asked = action.relativePath;
    const key = asked.toLowerCase();
    const known = [key, ...parentsOf(key).reverse()].map(k => store.get(k)).find(e => e !== undefined);
    if (!known) continue;
    const depth = known.relativePath.split('/').length;
    const spelled = [known.relativePath, ...asked.split('/').slice(depth)].join('/');
    if (sameStorePath(spelled, asked)) continue;
    action.relativePath = spelled;
    action.pathOnDisk = asked;
  }
}

/** Store-side actions before disk-side ones; ties broken by `next`. */
function storeFirstThen(next: (a: SyncAction, b: SyncAction) => number) {
  const rank = (a: SyncAction) => (a.side === 'store' ? 0 : a.side === 'disk' ? 1 : 2);
  return (a: SyncAction, b: SyncAction): number => (rank(a) - rank(b)) || next(a, b);
}

/** Folders before files at the same depth, then shallow-to-deep (or the reverse). */
function byPathDepth(sign: 1 | -1) {
  return (a: SyncAction, b: SyncAction): number => {
    const depth = (p: string) => p.split('/').length;
    const byDepth = (depth(a.relativePath) - depth(b.relativePath)) * sign;
    if (byDepth !== 0) return byDepth;
    if (a.entryKind !== b.entryKind) return a.entryKind === 'folder' ? -1 * sign : 1 * sign;
    return a.relativePath.localeCompare(b.relativePath);
  };
}

function conflictAction(relativePath: string, entryKind: 'file' | 'folder', reason: string): SyncAction {
  return { kind: 'conflict', side: null, relativePath, entryKind, reason, outcome: 'skipped' };
}

function skipAction(relativePath: string, entryKind: 'file' | 'folder', reason: string): SyncAction {
  return { kind: 'skip', side: null, relativePath, entryKind, reason, outcome: 'skipped' };
}

/** `create`/`mkdir` on `side`, taking `from`'s content and clocks. */
function materialise(side: SyncSide, from: SyncEntry, createdAt: string | null): SyncAction {
  return {
    kind: from.kind === 'folder' ? 'mkdir' : 'create',
    side,
    relativePath: from.relativePath,
    entryKind: from.kind,
    lastModified: from.lastModified,
    createdAt,
    sha256: from.sha256,
    sizeBytes: from.sizeBytes,
    linkId: from.linkId,
    outcome: 'planned',
  };
}

/** A disk entry as the applier will look for it. */
function walkedFile(entry: SyncEntry): WalkedFile {
  return { relativePath: entry.relativePath, sha256: entry.sha256 ?? '' };
}

/** The hard-link groups the paths `keys` are in. */
function groupsOf(store: SyncEntryMap, keys: Iterable<string>): Set<string> {
  const groups = [...keys].map(key => store.get(key)?.linkGroupId);
  return new Set(groups.filter((id): id is string => !!id));
}

/** What `side` holds now, for the applier to compare before it deletes the file. */
function expectedOf(side: SyncSide, from: SyncEntry, captionHeld: boolean): Partial<SyncAction> {
  if (from.kind === 'folder') return {}; // a folder goes only when it is empty
  if (side === 'disk') {
    return { expectedOnDisk: walkedFile(from), expectedSidecar: captionHeld ? 'held' : from.sidecar };
  }
  return from.fileId
    ? { expectedStoreLink: { fileId: from.fileId, descriptionUpdatedAt: from.descriptionUpdatedAt ?? null } }
    : {};
}

function removal(side: SyncSide, from: SyncEntry, reason: string, captionHeld: boolean): SyncAction {
  return {
    kind: from.kind === 'folder' ? 'rmdir' : 'delete',
    side,
    relativePath: from.relativePath,
    entryKind: from.kind,
    reason,
    linkId: from.linkId,
    ...expectedOf(side, from, captionHeld),
    outcome: 'planned',
  };
}

/**
 * Copy an entry to the side that has none, with its caption. A binary carries
 * its description along: the both-sides path never sees this entry. The link a
 * caption belongs to does not exist until the create lands, so the store's
 * applier resolves it by path. `orphan` is a description file that lay on disk
 * without its file: the one being restored takes its place.
 */
function pushRestore(
  sink: SyncAction[], side: SyncSide, from: SyncEntry, captionHeld: boolean, options: SyncOptions, orphan?: WalkedFile
): void {
  const createdAt = side === 'disk' ? olderCreatedAt(from.createdAt, null) : olderCreatedAt(null, from.createdAt);
  push(sink, materialise(side, from, createdAt), options);
  const captioned = side === 'disk' ? hasSidecar(from) : willCarryCaption(from.relativePath);
  if (captionHeld || !captioned || (from.description ?? '').length === 0) return;
  push(sink, {
    kind: 'describe', side, relativePath: from.relativePath, entryKind: 'file',
    description: from.description, lastModified: from.descriptionUpdatedAt ?? from.lastModified,
    ...(orphan ? { expectedSidecar: orphan } : {}),
    outcome: 'planned',
  }, options);
}

/**
 * A folder deleted on one side stays on the other while something in it does: a
 * conflict, what this run copies across, or what it leaves alone (a new file
 * that `--direction` holds back). It is not empty, and its removal would only
 * fail, on every run.
 */
function keepFoldersInUse(folderActions: SyncAction[], fileActions: SyncAction[]): void {
  const staying = new HeldPaths(
    [...folderActions, ...fileActions]
      .filter(a => ['conflict', 'create', 'mkdir', 'skip'].includes(a.kind))
      .map(a => a.relativePath)
  );
  folderActions.forEach((action, i) => {
    if (action.kind !== 'rmdir' || !staying.isWithin(action.relativePath)) return;
    folderActions[i] = skipAction(action.relativePath, 'folder', 'deleted on the other side, but something in it stays');
  });
}

/** `--direction` filters the plan; a filtered-out action becomes a `skip` line. */
function push(sink: SyncAction[], action: SyncAction, options: SyncOptions): void {
  if (options.direction === 'both' || action.side === null) {
    sink.push(action);
    return;
  }
  const allowed: SyncSide = options.direction === 'to-disk' ? 'disk' : 'store';
  if (action.side === allowed) {
    sink.push(action);
  } else {
    sink.push(skipAction(action.relativePath, action.entryKind, `--direction ${options.direction}`));
  }
}

function newerTimestamp(s: SyncEntry, d: SyncEntry, options: SyncOptions): string {
  if (options.prefer === 'store') return s.lastModified;
  if (options.prefer === 'disk') return d.lastModified;
  const sm = timeOf(s.lastModified) ?? 0;
  const dm = timeOf(d.lastModified) ?? 0;
  return sm >= dm ? s.lastModified : d.lastModified;
}

/**
 * Which side's content wins, or `conflict`.
 *
 * `--prefer store|disk` is absolute: the operator has said which side is
 * right, and that is the whole point of the flag. Otherwise the base decides
 * whether this is a one-sided edit (resolve by the newer clock) or a genuine
 * divergence (refuse).
 */
function chooseWinner(
  s: SyncEntry,
  d: SyncEntry,
  b: ManifestEntry | undefined,
  options: SyncOptions
): SyncSide | 'conflict' {
  if (options.prefer === 'store') return 'store';
  if (options.prefer === 'disk') return 'disk';

  if (b?.sha256) {
    const storeChanged = s.sha256 !== b.sha256;
    const diskChanged = d.sha256 !== b.sha256;
    if (storeChanged && diskChanged) return 'conflict';
    if (storeChanged) return 'store';
    if (diskChanged) return 'disk';
    // Neither matches the base yet both differ from each other: the base is
    // stale in a way that cannot be reconciled from here.
    return 'conflict';
  }

  // No base — a first run over a directory that already has content. The
  // clocks are all there is.
  const sm = timeOf(s.lastModified) ?? 0;
  const dm = timeOf(d.lastModified) ?? 0;
  if (Math.abs(sm - dm) <= MTIME_TOLERANCE_MS) return 'conflict';
  return sm > dm ? 'store' : 'disk';
}

/**
 * The sidecar half. Text documents are out of scope entirely — their
 * `description` has no disk home and is reported once as a `skip`.
 */
function planDescription(
  s: SyncEntry,
  d: SyncEntry,
  b: ManifestEntry | undefined,
  options: SyncOptions,
  sink: SyncAction[],
  warnings: string[]
): void {
  if (!hasSidecar(s)) {
    if ((s.description ?? '').length > 0) {
      sink.push(skipAction(s.relativePath, 'file', 'description on a text document is not synced'));
    }
    return;
  }

  const storeText = s.description ?? '';
  const diskText = d.description ?? '';
  const diskHasSidecar = d.description !== undefined;

  if (descriptionsEqual(storeText, diskText) && (diskHasSidecar || storeText.length === 0)) {
    return;
  }

  const baseSha = b?.descriptionSha256;
  const storeChanged = baseSha === undefined || descriptionSha256(storeText) !== baseSha;
  const diskChanged = baseSha === undefined || descriptionSha256(diskText) !== baseSha;

  // A sidecar the operator deleted while the store's caption stood still is a
  // deliberate clearing, not a conflict — but only the base can tell the two
  // apart, so with no base an absent sidecar simply takes the store's text.
  if (!diskHasSidecar) {
    if (baseSha !== undefined && !storeChanged && options.propagateDeletes) {
      push(sink, {
        kind: 'describe', side: 'store', relativePath: s.relativePath, entryKind: 'file',
        description: '', reason: 'sidecar deleted on disk (cleared)',
        linkId: s.linkId, expectedStoreCaptionSha256: descriptionSha256(storeText), outcome: 'planned',
      }, options);
    } else if (storeText.length > 0) {
      push(sink, {
        kind: 'describe', side: 'disk', relativePath: d.relativePath, entryKind: 'file',
        description: storeText, lastModified: s.descriptionUpdatedAt ?? s.lastModified,
        expectedSidecar: d.sidecar,
        outcome: 'planned',
      }, options);
    }
    return;
  }

  if (options.prefer === 'store' || (options.prefer === 'newer' && storeChanged && !diskChanged)) {
    push(sink, {
      kind: 'describe', side: 'disk', relativePath: d.relativePath, entryKind: 'file',
      description: storeText, lastModified: s.descriptionUpdatedAt ?? s.lastModified,
      expectedSidecar: d.sidecar,
      outcome: 'planned',
    }, options);
    return;
  }
  if (options.prefer === 'disk' || (options.prefer === 'newer' && diskChanged && !storeChanged)) {
    push(sink, {
      kind: 'describe', side: 'store', relativePath: s.relativePath, entryKind: 'file',
      description: diskText, lastModified: d.descriptionUpdatedAt ?? d.lastModified,
      linkId: s.linkId, expectedStoreCaptionSha256: descriptionSha256(storeText), outcome: 'planned',
    }, options);
    return;
  }

  // Both moved since the base (or there is no base and they simply differ):
  // fall back to the sidecar's own clock, and refuse when even that is a tie.
  const storeAt = timeOf(s.descriptionUpdatedAt) ?? timeOf(s.lastModified) ?? 0;
  const diskAt = timeOf(d.descriptionUpdatedAt) ?? timeOf(d.lastModified) ?? 0;
  if (baseSha !== undefined && storeChanged && diskChanged) {
    sink.push(conflictAction(
      s.relativePath, 'file',
      'the caption changed in the store and in the sidecar; --prefer to resolve'
    ));
    warnings.push(`Caption conflict on ${s.relativePath}`);
    return;
  }
  if (Math.abs(storeAt - diskAt) <= MTIME_TOLERANCE_MS) {
    sink.push(conflictAction(
      s.relativePath, 'file',
      'the caption differs and both sides carry the same clock; --prefer to resolve'
    ));
    return;
  }
  if (storeAt > diskAt) {
    push(sink, {
      kind: 'describe', side: 'disk', relativePath: d.relativePath, entryKind: 'file',
      description: storeText, lastModified: s.descriptionUpdatedAt ?? s.lastModified,
      expectedSidecar: d.sidecar,
      outcome: 'planned',
    }, options);
  } else {
    push(sink, {
      kind: 'describe', side: 'store', relativePath: s.relativePath, entryKind: 'file',
      description: diskText, lastModified: d.descriptionUpdatedAt ?? d.lastModified,
      linkId: s.linkId, expectedStoreCaptionSha256: descriptionSha256(storeText), outcome: 'planned',
    }, options);
  }
}

/**
 * A store write repoints every member of the writer's hard-link group at the
 * new content row, so each sibling's disk copy is stale the instant this run
 * applies. Emit the second `modify disk` now, from the same bytes, so the run
 * converges without a second invocation.
 *
 * Two members of one group edited differently on disk in one run cannot both
 * win — the group is one file — so both are refused, and neither is written.
 * Edited alike, they are one edit, written once.
 */
function planGroupFanOut(
  store: SyncEntryMap,
  disk: SyncEntryMap,
  storeRewrites: Set<string>,
  held: HeldPaths,
  options: SyncOptions,
  sink: SyncAction[],
  warnings: string[]
): void {
  if (storeRewrites.size === 0) return;

  const byGroup = new Map<string, string[]>();
  for (const [key, entry] of store) {
    if (!entry.linkGroupId) continue;
    const members = byGroup.get(entry.linkGroupId) ?? [];
    members.push(key);
    byGroup.set(entry.linkGroupId, members);
  }

  for (const [groupId, members] of byGroup) {
    const written = members.filter(m => storeRewrites.has(m));
    if (written.length === 0) continue;
    const alike = new Set(written.map(key => disk.get(key)?.sha256)).size === 1;
    // One write stands for them all, or none does.
    const dropped = new Set(alike ? written.slice(1) : written);
    for (let i = sink.length - 1; i >= 0; i--) {
      const { kind, side, relativePath } = sink[i];
      if (kind === 'modify' && side === 'store' && dropped.has(relativePath.toLowerCase())) sink.splice(i, 1);
    }
    if (!alike) {
      for (const key of written) {
        const entry = store.get(key)!;
        sink.push(conflictAction(
          entry.relativePath, 'file',
          `two members of one hard-link group changed differently on disk (group ${groupId.slice(0, 8)})`
        ));
      }
      warnings.push(`Hard-link group ${groupId.slice(0, 8)} was edited at more than one of its paths`);
      continue;
    }

    const source = store.get(written[0])!;
    for (const key of members) {
      if (written.includes(key) || held.covers(key)) continue;
      const sibling = store.get(key);
      const onDisk = disk.get(key);
      if (!sibling || !onDisk) continue;
      // It differs from the store already, so it has a verdict of its own: a
      // conflict must not be written over because another path was edited.
      if (onDisk.sha256 !== sibling.sha256) continue;
      // The sibling's store copy is about to become the written bytes; its
      // disk copy must follow, sourced from the path that actually changed.
      push(sink, {
        // The store's spelling, as in any copy to disk: the bytes are read by it,
        // and the applier writes where the walk found the file.
        kind: 'modify', side: 'disk', relativePath: sibling.relativePath, entryKind: 'file',
        reason: `hard-linked to ${source.relativePath}`,
        expectedOnDisk: walkedFile(onDisk),
        lastModified: source.lastModified,
        createdAt: olderCreatedAt(sibling.createdAt, onDisk.createdAt),
        linkId: sibling.linkId,
        outcome: 'planned',
      }, options);
    }
  }
}
