/**
 * Path Resolver for Document Editing Tools
 *
 * Unified path resolution across three scopes:
 * - document_store: files within mounted document stores
 * - project: files in the project's official store
 * - general: files in the instance-wide Quilltap General store
 *
 * All paths are validated against traversal attacks and access control.
 *
 * @module doc-edit/path-resolver
 */

import type { DocEditScope } from './doc-edit-scope.types';
import path from 'path';
import fs from 'fs/promises';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { locateEntry, PathOutsideBaseError, resolveInsideDetailed } from '@/lib/paths/resolve-inside';
import { getFilesDir } from '@/lib/paths';
import { readEach } from '@/lib/database/repositories/read-each';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { STORE_OUT_OF_SIGHT, storeMayBeRead, storeOutOfSight } from '@/lib/mount-index/capabilities';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { projectRosterAdmits, PROJECT_ROSTER_REFUSAL } from '@/lib/projects/roster-access';
import type { DocMountPoint, DocMountPointType } from '@/lib/schemas/mount-index.types';
import {
  isUnderCoreFolder,
  ownVaultCoreRefusal,
  ownVaultPathSegments,
} from '@/lib/characters/vault/core-guard';
import {
  readDatabaseDocument,
  writeDatabaseDocument,
  DatabaseStoreError,
  type DocumentLinkFacts,
} from '@/lib/mount-index/database-store';
import {
  type TieredMountPool,
  resolveTieredMountPool,
  flattenTierPool,
} from '@/lib/mount-index/tiered-mount-pool';
import { projectStoreRefusal, resolveProjectStore } from '@/lib/mount-index/reach';
import { matchStoreRef } from '@/lib/mount-index/store-ref';
import { unreadStoresNote } from '@/lib/mount-index/unread-stores';
import { isUuidShaped } from '@/lib/utils/stable-uuid';
import { isValidUtf8, normaliseRelativePath } from '@/lib/mount-index/path-utils';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { assertBasePathAvailable, BasePathUnavailableError } from '@/lib/mount-index/base-path-availability';
import { moveFileOnDisk, moveFolderOnDisk, type DiskMoveOutcome } from '@/lib/mount-index/move-file-on-disk';
import { writeOverFile } from '@/lib/mount-index/disk-write';
import { foldDiskPath } from '@/lib/mount-index/same-disk-file';
import { findHeldUpload } from '@/lib/mount-index/indexed-place';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { isTextFilePath } from '@/lib/mount-index/text-file-types';

const logger = createServiceLogger('DocEdit:PathResolver');

/**
 * Reserved `mount_point` token meaning "the acting character's own vault."
 * The database already knows which store is a character's vault via
 * `characters.characterDocumentMountPointId`, so a character can address its own
 * vault with this stable literal instead of the vault's (renameable, possibly
 * colliding) name or an opaque UUID. Only resolves when a `characterId` is in
 * the resolution context; operator / non-character contexts fall through to
 * normal name/id matching, leaving any store literally named "self" reachable
 * there. Exported so tool handlers can hand characters the exact same literal.
 */
export const SELF_VAULT_TOKEN = 'self';

/**
 * Resolve the acting character's own vault mount-point ID via the DB link
 * (`characters.characterDocumentMountPointId`). Returns null when there is no
 * character context or the character has no vault. Uses the
 * overlay-free raw read because we only need the pointer and it must survive a
 * broken vault overlay. Shared by the path resolver and the list/grep/blob tool
 * handlers so the reserved self-token names the same store everywhere.
 *
 * @throws when the character cannot be read: "no vault" would leave her own
 *   vault's core unguarded, and `self` naming nothing
 */
export async function resolveSelfVaultMountPointId(
  characterId: string | undefined | null
): Promise<string | null> {
  if (!characterId) return null;
  const acting = await withStrictRepositoryFailures(() => getRepositories().characters.findByIdRaw(characterId));
  // Archived characters keep a live vault (§4.2a prunes in place rather than
  // deleting), so the old "tombstone has no pointer → tools degrade" safety
  // no longer happens on its own. Refuse explicitly: an archived character
  // is read-only and must not reach its own vault through doc_edit or the
  // list/grep/blob handlers. Returning null degrades with the same
  // no-vault sentence those tools have always produced.
  if (acting?.archivedAt) {
    logger.debug('Refusing self-vault resolution for archived character', { characterId });
    return null;
  }
  return acting?.characterDocumentMountPointId ?? null;
}

/**
 * Translate a caller-supplied `mount_point` reference into the literal that
 * should be matched against accessible stores. The reserved self-token
 * (case-insensitive) becomes the acting character's own vault mount-point ID;
 * every other value passes through unchanged. Returns the original reference
 * when there is no character context or the character has no vault, so a store
 * literally named "self" still resolves by name elsewhere. This mirrors the
 * path resolver's self-token handling for the tools that match a mount point by
 * name/ID rather than calling `resolveDocEditPath` (doc_list_files, doc_grep,
 * the blob family).
 */
export async function resolveMountPointRef(
  mountPointRef: string,
  characterId: string | undefined | null
): Promise<string> {
  if (characterId && mountPointRef.toLowerCase() === SELF_VAULT_TOKEN) {
    const ownVaultId = await resolveSelfVaultMountPointId(characterId);
    if (ownVaultId) return ownVaultId;
  }
  return mountPointRef;
}

export type { DocEditScope };

export interface PathResolutionContext {
  /** Current project ID (from chat context) */
  projectId?: string;
  /** Current character ID (from chat context). Used to grant the LLM
   * implicit access to its own character document vault, regardless of
   * whether that vault is linked to the active project. */
  characterId?: string;
  /** Additional character IDs whose vaults should be accessible. Used by
   * the Salon's document-mode handlers to admit every chat participant's
   * vault, not just the single character the LLM is currently speaking as. */
  characterIds?: string[];
  /**
   * The doc-tool opacity covenant, for a character with
   * `systemTransparency !== true`: every PEER vault is hidden, and her OWN
   * vault stays reachable with its core guarded — the root-level files and the
   * managed folders (`lib/characters/vault/core-guard.ts`). The group, project
   * and global tiers are untouched.
   *
   * Resolution refuses the vault root and anything in a core folder here, and
   * marks the result `ownVaultGuarded` so the per-file gates
   * (`assertCharacterMayRead` / `assertCharacterMayWrite`) refuse root-level
   * files — the one part of the rule that depends on whether the caller means
   * a file or a folder.
   *
   * `characterId` must still be supplied alongside it — group membership is
   * derived from `characterId` and from nothing else (bug 152).
   */
  guardOwnVault?: boolean;
  /** Mount point name or ID (required for document_store scope) */
  mountPoint?: string;
  /**
   * Operator UI override. When true, `document_store` resolution may reach ANY
   * enabled mount point, not just the chat-accessible set — backing the
   * "look everywhere" mode of the Document Mode picker/editor, and letting the
   * operator reopen a recent document whose store isn't reachable from the
   * current chat (e.g. a non-participant character's vault). Opt-in and set
   * ONLY by the human operator's HTTP document actions; character tool handlers
   * build their own context and never set it, so their sandbox is unchanged.
   */
  operatorOverride?: boolean;
  /**
   * A pre-built pool that IS the accessible set — used by a tool loop that must
   * see "what this chat could see" before the chat exists (the Scenario
   * Builder; see `resolveScenarioBuilderMountPool`). When set, resolution never
   * consults `characterId` / `projectId` for the pool, and the participant tier
   * is admitted. Mutually exclusive with `operatorOverride`.
   */
  mountPool?: TieredMountPool;
}

export interface ResolvedPath {
  /**
   * Absolute filesystem path. For database-backed document stores this is
   * an empty string — callers must dispatch on `mountType` instead.
   */
  absolutePath: string;
  /** The scope that was resolved */
  scope: DocEditScope;
  /**
   * The store the path is in: any `document_store` path, a `project` path in
   * the project's official store, and every `general` path (Quilltap
   * General). Absent only for a project with no official store yet, which
   * still reads its legacy directory on disk.
   */
  mountPointId?: string;
  /** That store's name (present with `mountPointId`) */
  mountPointName?: string;
  /** That store's backend type (present with `mountPointId`) */
  mountType?: DocMountPointType;
  /**
   * The relative path within the store or area, in canonical form
   * (`canonicaliseDocEditPath`): the spelling the store's index holds.
   */
  relativePath: string;
  /**
   * For a path on disk only (a folder-backed store, or a project's legacy
   * directory), and only when it differs from `relativePath`: the same path as
   * the disk spells it. A disk that ignores letter case or Unicode form opens
   * `CAFÉ.md` as the file stored `Café.md`, while the index, which holds the
   * disk's spelling and folds ASCII only, has no row under the name as typed.
   * Anything that looks a file's policy up by path must try this spelling too
   * (`policyLinkFor`), or the file is read under a name its policy was never
   * asked about. `absolutePath` has the disk's spelling as well, so it does not
   * show that a rename to `CAFÉ.md` changes only letter case; `renameDocument`
   * asks this one (#1109).
   */
  diskRelativePath?: string;
  /**
   * For a path on disk whose last part is a symbolic link, and only then: where
   * the link itself is (the real path of its folder, and its name).
   * `absolutePath` is the file it leads to, which is what a read or a write
   * needs. A move or a delete acts on the link, or it would take away a file
   * nobody named (#1126), so `moveResolvedFile` and `deleteResolvedFile` use this.
   */
  entryPath?: string;
  /**
   * `entryPath` as a path of the store, when it is inside and is not
   * `relativePath` itself (a linked folder leads to it). A rule that goes by path
   * asks about this one too: `diskRelativePath` is where the link leads, which
   * says nothing of the folder the link is in, nor of an upload kept in the
   * database at the link's own path.
   */
  entryRelativePath?: string;
  /**
   * True when `entryPath` is outside the store, reached through a linked folder,
   * though the file it leads to is inside. Such a link can be read through, and
   * is refused a move or a delete.
   */
  entryOutsideBase?: boolean;
  /**
   * True when this is the acting character's own vault resolved under
   * `guardOwnVault`: the per-file gates must then refuse a root-level file
   * (see `lib/characters/vault/core-guard.ts`).
   */
  ownVaultGuarded?: boolean;
}

/** What to do next, for a caller that has the tool. The tool edge adds it (`lib/tools/tool-hint.ts`). */
export interface PathAdvice {
  tool: string;
  sentence: string;
}

export class PathResolutionError extends Error {
  constructor(
    message: string,
    public code: 'INVALID_PATH' | 'ACCESS_DENIED' | 'NOT_FOUND' | 'MISSING_CONTEXT' | 'TRAVERSAL_ATTEMPT' | 'STORE_UNAVAILABLE' | 'PATH_TAKEN',
    /** Set when the store named may be one whose row could not be read: it is not known to be gone. */
    readonly storeUnread = false,
    /**
     * In the order of preference. Kept out of `message`, which names no tool: a
     * person reads it too, and only the tool edge knows what a model was offered.
     */
    readonly advice: readonly PathAdvice[] = [],
  ) {
    super(message);
    this.name = 'PathResolutionError';
  }
}

/**
 * No file is at a path, as far as the caller may know: nothing is there, or what
 * is there is closed to characters. The two must read the same, so both are this
 * one error, with the path in its canonical form.
 */
export class FileNotFoundError extends PathResolutionError {
  constructor(relativePath: string) {
    super(`File not found: ${relativePath}`, 'NOT_FOUND');
  }
}

/**
 * Canonicalise a caller-supplied relative path, once, before anything names a
 * document by it.
 *
 * Paths are canonicalised before the policy lookup: the per-document gates,
 * the Librarian's read-policy check and the store's own readers and writers
 * must all look a document up under one spelling, and the store's is
 * `normaliseRelativePath` (`lib/mount-index/path-utils.ts`) — a leading `./`,
 * repeated or trailing separators and backslashes are folded away. The result
 * is a fixed point of that rule, so a reader that normalises it again arrives
 * at the same string. Every resolution returns this form as `relativePath`; a
 * handler that addresses a store without `resolveDocEditPath` (the blob tools,
 * a listing's folder, the path a search is limited to) calls this itself.
 *
 * Refused: a value that is not a string, an absolute path under either
 * separator (never re-rooted), and any `..` segment under either separator.
 * The store root is `''`, or a refusal when `allowRoot` is false (the caller
 * means a file).
 */
export function canonicaliseDocEditPath(
  relativePath: string,
  opts: { allowRoot?: boolean; scope?: string } = {}
): string {
  const where = opts.scope ? `${opts.scope} scope` : 'a store path';

  // Guard against a missing/malformed path before anything tries to split
  // it. A tool call truncated at the model's output-token limit can arrive
  // with `path` undefined (the arguments JSON was cut off mid-stream); surface
  // a clean, recoverable error rather than a TypeError the model cannot act on.
  if (typeof relativePath !== 'string') {
    logger.warn(`Missing or non-string path in ${where}`, { received: typeof relativePath });
    throw new PathResolutionError(
      `A file path is required, but none was provided (the tool call may have been cut off before its arguments finished generating).`,
      'INVALID_PATH'
    );
  }

  // Both separators are one separator from here on, folded before the store's
  // rule runs so that the result is a fixed point of it: normalising the
  // canonical path again changes nothing.
  const slashed = relativePath.replace(/\\/g, '/');

  // `normaliseRelativePath` strips a leading separator, so an absolute path
  // has to be refused before it runs.
  if (path.isAbsolute(relativePath) || path.isAbsolute(slashed)) {
    logger.warn(`Absolute path refused in ${where}: ${relativePath}`);
    throw new PathResolutionError(
      `Path must be relative, not absolute`,
      'INVALID_PATH'
    );
  }

  const refuseTraversal = (): never => {
    logger.warn(`Traversal segment refused in ${where}: ${relativePath}`);
    throw new PathResolutionError(
      `Path contains traversal segments (..)`,
      'TRAVERSAL_ATTEMPT'
    );
  };

  // Every `..` segment is refused, not folded: `normaliseRelativePath` alone
  // reads `a/../b` as `b`, and a doc tool has no use for one.
  if (slashed.split('/').includes('..')) refuseTraversal();

  let canonical: string;
  try {
    canonical = normaliseRelativePath(slashed, { allowRoot: true });
  } catch (error) {
    // With the root allowed, the store's rule objects only to a path that
    // climbs out of the store.
    if (error instanceof FileOpError) refuseTraversal();
    throw error;
  }

  if (canonical === '' && opts.allowRoot === false) {
    logger.warn(`Store root refused where a file is meant in ${where}: ${relativePath}`);
    throw new PathResolutionError(
      `A file path is required: "${relativePath}" names the store root, not a file.`,
      'INVALID_PATH'
    );
  }

  if (canonical !== relativePath) {
    logger.debug('Canonicalised a doc-edit path', { where, typed: relativePath, canonical });
  }
  return canonical;
}

/** How a base directory is named when a path leaves it. */
interface BoundaryWording {
  /** Completes "Path resolution escaped …" in the log. */
  escaped: string;
  /** The refusal the caller reads. */
  refusal: string;
}

const MOUNT_BOUNDARY: BoundaryWording = {
  escaped: 'base directory',
  refusal: 'Path escapes mount point boundary',
};
const PROJECT_MOUNT_BOUNDARY: BoundaryWording = {
  escaped: 'official project mount',
  refusal: 'Path escapes project boundary',
};
const PROJECT_DIRECTORY_BOUNDARY: BoundaryWording = {
  escaped: 'project directory',
  refusal: 'Path escapes project boundary',
};
const GENERAL_BOUNDARY: BoundaryWording = {
  escaped: 'Quilltap General store',
  refusal: 'Path escapes the Quilltap General store',
};

/** The fields of {@link ResolvedPath} that say where a link at the end of the path is. */
type LinkEntry = Pick<ResolvedPath, 'entryPath' | 'entryRelativePath' | 'entryOutsideBase'>;

/** The entry fields of {@link ResolvedPath} for a path whose leaf is a symbolic link; none for any other. */
async function linkEntryAt(
  absolutePath: string,
  realBase: string,
  relativePath: string
): Promise<LinkEntry> {
  const leaf = await fs.lstat(absolutePath).catch(() => null);
  if (!leaf?.isSymbolicLink()) return {};
  const { entryPath, inside } = await locateEntry(realBase, absolutePath);
  logger.debug('A path on disk ends in a symbolic link', { entryPath, outside: !inside });
  if (!inside) return { entryPath, entryOutsideBase: true };
  const entryRelativePath = path.relative(realBase, entryPath).split(path.sep).join('/');
  return { entryPath, ...(entryRelativePath === relativePath ? {} : { entryRelativePath }) };
}

/**
 * Place `relativePath` inside `baseDir` with symlinks resolved on both sides
 * (`resolveInsideDetailed`), or refuse it. A leaf that does not exist yet is
 * resolved through its deepest existing ancestor, so data directories behind a
 * symlink (e.g. `~/iCloud` on macOS) compare correctly, and a link inside the
 * base that points elsewhere is outside it. `diskRelativePath` is there only
 * when the disk spells the path otherwise, and the entry fields only when the
 * leaf is itself a symbolic link ({@link ResolvedPath}).
 */
async function resolveContained(
  baseDir: string,
  relativePath: string,
  boundary: BoundaryWording
): Promise<{ realPath: string } & LinkEntry & Pick<ResolvedPath, 'diskRelativePath'>> {
  try {
    const { absolutePath, realBase, realPath } = await resolveInsideDetailed(baseDir, relativePath, { realpath: true });
    // Both ends come back as the disk spells them, so what lies between them
    // is the disk's spelling of the path inside the base.
    const onDisk = path.relative(realBase, realPath).split(path.sep).join('/');
    const spelledOtherwise = onDisk !== '' && onDisk !== relativePath && !onDisk.startsWith('..');
    return {
      realPath,
      ...(spelledOtherwise ? { diskRelativePath: onDisk } : {}),
      // A path whose real location is the one it spells has no link in it.
      ...(onDisk !== relativePath ? await linkEntryAt(absolutePath, realBase, relativePath) : {}),
    };
  } catch (err) {
    if (!(err instanceof PathOutsideBaseError)) throw err;
    logger.warn(
      `Path resolution escaped ${boundary.escaped}: ${relativePath} -> ${path.resolve(baseDir, relativePath)} (base: ${baseDir})`
    );
    throw new PathResolutionError(boundary.refusal, 'TRAVERSAL_ATTEMPT');
  }
}

/**
 * A path in a mounted store, as a ResolvedPath.
 *
 * A database-backed store has no filesystem path: everything the doc-edit
 * helpers need comes from (mountPointId, relativePath), and callers dispatch
 * on `mountType` to read from disk or from the database. Any other store's
 * path is placed inside the mount's base directory ({@link resolveContained}).
 */
async function resolveInMount(
  scope: DocEditScope,
  mountPoint: Pick<DocMountPoint, 'id' | 'name' | 'mountType' | 'basePath'>,
  relativePath: string,
  boundary: BoundaryWording
): Promise<ResolvedPath> {
  const inStore = {
    scope,
    mountPointId: mountPoint.id,
    mountPointName: mountPoint.name,
    relativePath,
  };
  if (mountPoint.mountType === 'database') {
    return { ...inStore, absolutePath: '', mountType: 'database' };
  }
  const { realPath, diskRelativePath, ...entry } = await resolveContained(mountPoint.basePath, relativePath, boundary);
  if (diskRelativePath) {
    logger.debug('The disk spells this store path differently from the caller', {
      mountPointId: mountPoint.id,
      typed: relativePath,
      onDisk: diskRelativePath,
    });
  }
  return {
    ...inStore,
    absolutePath: realPath,
    mountType: mountPoint.mountType,
    ...(diskRelativePath ? { diskRelativePath } : {}),
    ...entry,
  };
}

/**
 * True when the caller of a resolution is a character: a context that names
 * an acting character (or the chat's characters) and is not the human
 * operator's override. The operator's surfaces — Document Mode, the
 * Scriptorium, Brahma — set `operatorOverride`; a character's doc tools never
 * do.
 */
export function isCharacterCaller(
  context: Pick<PathResolutionContext, 'operatorOverride' | 'characterId' | 'characterIds'>
): boolean {
  if (context.operatorOverride === true) return false;
  return Boolean(context.characterId) || (context.characterIds?.length ?? 0) > 0;
}

/**
 * True when a store path is one a character may never see: anything under a
 * store's `Disguises/` folder, for a character caller. Enumerators drop such
 * entries; the resolver refuses them as not found.
 */
export function isHiddenFromCharacterCaller(
  relativePath: string | null | undefined,
  context: Pick<PathResolutionContext, 'operatorOverride' | 'characterId' | 'characterIds'>
): boolean {
  return isUnderDisguisesFolder(relativePath) && isCharacterCaller(context);
}

/**
 * Resolve a doc-edit path to an absolute filesystem path.
 * Validates security constraints and access control. The `relativePath` it
 * returns is the canonical form ({@link canonicaliseDocEditPath}), never the
 * path as typed.
 *
 * A character caller ({@link isCharacterCaller}) is answered NOT_FOUND for any
 * path under a store's `Disguises/` folder, in every scope — the same answer
 * as a missing file, so the refusal does not confirm the folder exists.
 */
export async function resolveDocEditPath(
  scope: DocEditScope,
  relativePath: string,
  context: PathResolutionContext
): Promise<ResolvedPath> {

  // One spelling from here on: every branch below looks the store up, checks
  // containment and returns `relativePath` in this canonical form.
  const canonicalPath = canonicaliseDocEditPath(relativePath, { scope });

  if (isHiddenFromCharacterCaller(canonicalPath, context)) {
    logger.debug('Path resolver: Disguises/ is closed to characters; answered as not found', {
      scope,
      characterId: context.characterId,
      context: 'disguises',
    });
    throw new FileNotFoundError(canonicalPath);
  }

  const resolved = await resolveInScope(scope, canonicalPath, context);
  // A linked folder, or a link at the end, can lead into Disguises/ from a path
  // that does not name it; so can a linked folder to a link that is in there.
  if (isHiddenFromCharacterCaller(resolved.diskRelativePath, context)
    || isHiddenFromCharacterCaller(resolved.entryRelativePath, context)) {
    logger.debug('Path resolver: a path leads into Disguises/ through a link; answered as not found', {
      scope,
      characterId: context.characterId,
      context: 'disguises',
    });
    throw new FileNotFoundError(canonicalPath);
  }
  return resolved;
}

async function resolveInScope(
  scope: DocEditScope,
  canonicalPath: string,
  context: PathResolutionContext
): Promise<ResolvedPath> {
  if (scope === 'document_store') {
    return await resolveDocumentStorePath(canonicalPath, context);
  } else if (scope === 'project') {
    return await resolveProjectPath(canonicalPath, context);
  } else if (scope === 'general') {
    return await resolveGeneralPath(canonicalPath);
  }

  throw new PathResolutionError(
    `Unknown scope: ${scope}`,
    'INVALID_PATH'
  );
}

function describeCharacters(context: PathResolutionContext): string {
  const ids = new Set<string>();
  if (context.characterId) ids.add(context.characterId);
  if (context.characterIds) {
    for (const id of context.characterIds) ids.add(id);
  }
  return ids.size === 0 ? 'none' : Array.from(ids).join(',');
}

/**
 * Collect the unique set of mount point IDs that the current chat context
 * can reach: every store linked to the active project, plus the active
 * character's own vault (if any). The character vault is always accessible
 * to the LLM acting as that character, even when the vault is not linked
 * to the active project.
 *
 * The instance-wide "Quilltap General" mount (when provisioned) is always
 * included so every character can reach its `Scenarios/` library and any
 * other curated content kept at the household level — regardless of which
 * project the chat lives in, if any.
 */
async function collectAccessibleMountPointIds(
  context: PathResolutionContext
): Promise<string[]> {
  // Operator "look everywhere" override: every store that may be read is reachable.
  // Restricted to human-operator UI document actions (see PathResolutionContext).
  if (context.operatorOverride) {
    const repos = getRepositories();
    // A damaged row counts: the reader of the ids meets it, and names it.
    const { stores, unread } = await repos.docMountPoints.findReadableWithUnread();
    const ids = [...new Set([...stores.map((mp) => mp.id), ...unread])];
    logger.debug('Path resolver: operator override — all stores that may be read accessible', {
      count: ids.length,
      unread: unread.length,
    });
    return ids;
  }

  // A pre-built pool (Scenario Builder) is the accessible set, verbatim. The
  // cast vaults ride in the participant tier; there is no character tier.
  if (context.mountPool) {
    const ids = flattenTierPool(context.mountPool, { includeParticipants: true });
    logger.debug('Path resolver: pre-built mount pool — accessible set supplied by caller', {
      count: ids.length,
    });
    return ids;
  }

  // Standard access set: the responding character's vault, every chat
  // participant's vault, every project-linked store, and Quilltap General.
  // Resolved through the shared tiered-mount-pool helper so the dedup and
  // graceful global-null behaviour stay consistent with knowledge/search/
  // wardrobe. No ownership gate here — the document path resolver grants the
  // LLM access to its own + participant vaults by chat membership, not user
  // ownership.
  // The opacity covenant subtracts the participant (peer) tier and nothing
  // else: her own vault stays in the pool, its core guarded at resolution and
  // by the per-file gates. The character still goes INTO the pool so her group
  // stores resolve (bug 152).
  //
  // The project tier is roster-gated (`roster: 'gated'`): a character off the
  // project's roster sees no project stores (lib/projects/roster-access.ts).
  const peersVisible = !context.guardOwnVault;
  const pool = await resolveTieredMountPool(
    {
      characterId: context.characterId,
      characterIds: peersVisible ? context.characterIds : undefined,
      projectId: context.projectId,
    },
    { includeParticipants: peersVisible, roster: 'gated', outOfSight: 'keep' },
  );
  return flattenTierPool(pool, { includeParticipants: peersVisible });
}

/**
 * Find the store `ref` means (`matchStoreRef`: its name, its id, or a
 * name it used to carry) ANYWHERE, ignoring scope — used only to tell "no
 * such store" apart from "exists, out of scope" in the refusal.
 *
 * **Character vaults are deliberately excluded.** A vault is exactly what the
 * opacity covenant and the cross-character boundary hide, so admitting one
 * exists would leak through the refusal what the access rule withholds — the
 * same reason `assertCharacterMayRead` mirrors the "missing file" shape. A
 * vault therefore keeps the indistinguishable NOT_FOUND. Fails soft: on any
 * lookup error the caller falls back to NOT_FOUND.
 */
async function findReadableMountPointByRef(
  ref: string
): Promise<{ id: string; name: string } | null> {
  try {
    const repos = getRepositories();
    const readable = await repos.docMountPoints.findReadable();
    const match = matchStoreRef(ref, readable)?.store;
    if (!match) return null;
    if (match.storeType === 'character') return null;
    return { id: match.id, name: match.name };
  } catch {
    return null;
  }
}

/**
 * Resolve a path within a mounted document store
 */
async function resolveDocumentStorePath(
  relativePath: string,
  context: PathResolutionContext
): Promise<ResolvedPath> {
  if (!context.mountPoint) {
    logger.warn('document_store scope requires mountPoint in context');
    // A path alone names no one: every character vault has a `metadata.json`,
    // so a bare filename matches every vault and must never pick one (bug 256).
    throw new PathResolutionError(
      'Mount point is required for document_store scope: a path names no store on its own ' +
        '(every character vault has a metadata.json), so say which store — by name, ID or qtap:// address',
      'MISSING_CONTEXT'
    );
  }

  const hasCharacterContext = Boolean(context.characterId) || (context.characterIds?.length ?? 0) > 0;
  // The operator "look everywhere" override carries its own accessible set
  // (every store that may be read) and so needs neither a project nor a character.
  if (!context.operatorOverride && !context.mountPool && !context.projectId && !hasCharacterContext) {
    logger.warn('document_store scope requires projectId or characterId in context');
    throw new PathResolutionError(
      'Project ID or character ID is required for document_store scope',
      'MISSING_CONTEXT'
    );
  }

  const repos = getRepositories();
  const accessibleIds = await collectAccessibleMountPointIds(context);

  if (accessibleIds.length === 0) {
    throw new PathResolutionError(
      `No document stores accessible in this context`,
      'ACCESS_DENIED'
    );
  }

  let mountPoint = null;
  const needle = context.mountPoint.toLowerCase();

  // Reserved self-token: address the acting character's OWN vault directly via
  // the DB link, rather than its name (see SELF_VAULT_TOKEN). Only a character
  // acting as itself can use it; without a characterId we fall through to normal
  // resolution so a store literally named "self" stays reachable elsewhere.
  // Under `guardOwnVault` the token still names her own vault; its core is
  // guarded below like any other address of it.
  if (context.characterId && needle === SELF_VAULT_TOKEN) {
    const ownVaultId = await resolveSelfVaultMountPointId(context.characterId);
    if (ownVaultId && accessibleIds.includes(ownVaultId)) {
      // Strictly: a row that cannot be read is not "she has no vault".
      mountPoint = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(ownVaultId));
    }
    if (!mountPoint) {
      logger.warn('Self-token resolution failed: no accessible vault for character', {
        characterId: context.characterId,
      });
      throw new PathResolutionError(
        `No personal vault is available to address as "${SELF_VAULT_TOKEN}"`,
        'NOT_FOUND'
      );
    }
  }

  // Which reachable store the reference means — its name, its id, or a name
  // it used to carry — is `matchStoreRef`'s to decide. Only the stores this
  // context may reach are offered, so a former name opens nothing a current
  // one would not.
  // A store that cannot be read costs itself, whoever asks: the path may lie in
  // another.
  let unread: string[] = [];
  if (!mountPoint) {
    const read = await readEach(accessibleIds, (id) => repos.docMountPoints.findById(id));
    unread = read.unread.map(({ key }) => key);
    const hit = matchStoreRef(context.mountPoint, [...read.rows.values()]);
    if (hit) {
      mountPoint = hit.store;
      if (hit.via === 'former-name') {
        logger.debug('Resolved a document store by a name it used to carry', {
          requested: context.mountPoint,
          mountPointId: hit.store.id,
          currentName: hit.store.name,
        });
      }
    }
  }

  if (!mountPoint) {
    // "No such store" and "exists, but out of scope here" are different
    // answers, and collapsing them into one NOT_FOUND is what turned bug 152
    // into eight minutes of guesswork: a model reads NOT_FOUND as a typo and
    // rationally tries another spelling. Say which wall it is, so an
    // unreachable store ends the loop instead of feeding it.
    const existing = await findReadableMountPointByRef(context.mountPoint);
    if (existing) {
      logger.warn(
        `Mount point exists but is out of scope: ${existing.name} (${existing.id}) (project: ${context.projectId ?? 'none'}, characters: ${describeCharacters(context)}, ownVaultGuarded: ${context.guardOwnVault === true})`
      );
      throw new PathResolutionError(
        `The document store "${existing.name}" exists but is not reachable from this conversation. ` +
          `It is not linked to this project, and it is not one of your own group's stores. ` +
          `Retrying with a different spelling will not help.`,
        'ACCESS_DENIED',
        false,
        [
          { tool: 'doc_list_files', sentence: 'Use doc_list_files with no path to see the stores you can reach.' },
          // The research kit has this one in its place.
          { tool: 'list_documents', sentence: 'Use list_documents with no arguments to see the stores you can reach.' },
        ]
      );
    }
    // The person who runs the house is told why a store of theirs does not open.
    // A character is not: to one it is a store that is not there.
    const waiting = context.operatorOverride
      ? matchStoreRef(context.mountPoint, (await repos.docMountPoints.findAll()).filter((store) => !storeMayBeRead(store)))?.store
      : undefined;
    const why = waiting && storeOutOfSight(waiting);
    if (why) {
      logger.warn('Refused a path in a document store that may not be read', { mountPointId: waiting.id, outOfSight: why });
      throw new PathResolutionError(STORE_OUT_OF_SIGHT[why], 'ACCESS_DENIED');
    }
    logger.warn(
      `Mount point not found or not accessible: ${context.mountPoint} (project: ${context.projectId ?? 'none'}, characters: ${describeCharacters(context)}, ownVaultGuarded: ${context.guardOwnVault === true})`
    );
    throw new PathResolutionError(
      `No document store "${context.mountPoint}" is reachable in this context — nothing was read${unread.length > 0 ? `. ${unreadStoresNote(unread)}` : ''}`,
      'NOT_FOUND',
      // A reference by id is one of them or it is not; a name is in the row.
      unread.includes(context.mountPoint) || (unread.length > 0 && !isUuidShaped(context.mountPoint)),
    );
  }

  // A frozen store resolves for whatever is to be done: it is read, and the door
  // of a write refuses (`store-write-guard.ts`).
  const outOfSight = storeOutOfSight(mountPoint);
  if (outOfSight) {
    logger.warn('Refused a path in a document store that may not be read', { mountPointId: mountPoint.id, outOfSight });
    throw new PathResolutionError(STORE_OUT_OF_SIGHT[outOfSight], 'ACCESS_DENIED');
  }

  // The own-vault core guard: the vault root and the core folders are closed
  // to an opaque character whatever she means to do there. Root-level files
  // are refused by the per-file gates, which know a file from a folder.
  const resolved = await resolveInMount('document_store', mountPoint, relativePath, MOUNT_BOUNDARY);
  let ownVaultGuarded = false;
  if (context.guardOwnVault && context.characterId) {
    const ownVaultId = await resolveSelfVaultMountPointId(context.characterId);
    if (ownVaultId && ownVaultId === mountPoint.id) {
      ownVaultGuarded = true;
      // The path as typed, and where it leads on disk when that is another one.
      const closed = [relativePath, resolved.diskRelativePath, resolved.entryRelativePath].some((p) =>
        p !== undefined && (ownVaultPathSegments(p).length === 0 || isUnderCoreFolder(p)));
      if (closed) {
        logger.info('Refused own-vault core path for an opaque character', {
          characterId: context.characterId,
          mountPointId: mountPoint.id,
          relativePath,
        });
        throw new PathResolutionError(ownVaultCoreRefusal(relativePath), 'ACCESS_DENIED');
      }
    }
  }
  const guardFlag = ownVaultGuarded ? { ownVaultGuarded: true } : {};

  return {
    ...resolved,
    ...guardFlag,
  };
}

/**
 * Resolve a path within a project's file storage.
 *
 * `scope: 'project'` is an alias for the project's official document store —
 * the one `resolveProjectStore` (`lib/mount-index/reach.ts`) answers with,
 * which is what Prospero advertises to the LLM — so reads and writes land
 * where the Scriptorium shows them. A project whose official store is missing
 * or may not be read is refused with an error that names the store (#425): the legacy
 * directory is in no store, so a file written there is not indexed, searched
 * or backed up with the project's own. Only a project that names no official
 * store at all (one the project-store cutover and the startup heal have not
 * reached) still resolves to the legacy `<filesDir>/<projectId>/` layout.
 */
async function resolveProjectPath(
  relativePath: string,
  context: PathResolutionContext
): Promise<ResolvedPath> {
  if (!context.projectId) {
    logger.warn('project scope requires projectId in context');
    throw new PathResolutionError(
      'Project ID is required for project scope',
      'MISSING_CONTEXT'
    );
  }

  if (!(await projectRosterAdmits(context.projectId, context.characterId))) {
    logger.info('Project scope refused: character off project roster', {
      projectId: context.projectId,
      characterId: context.characterId,
    });
    throw new PathResolutionError(PROJECT_ROSTER_REFUSAL, 'ACCESS_DENIED');
  }

  const projectStore = await resolveProjectStore(context.projectId, { for: 'read', context: 'doc-edit' });
  if (projectStore.store) {
    logger.debug('project scope resolved through the project official store', {
      projectId: context.projectId,
      mountPointId: projectStore.store.id,
    });
    return resolveInMount('project', projectStore.store, relativePath, PROJECT_MOUNT_BOUNDARY);
  }

  const refusal = projectStoreRefusal(projectStore);
  if (refusal) {
    logger.warn('project scope refused: the project official store cannot be used', {
      projectId: context.projectId,
      status: projectStore.status,
      mountPointId: projectStore.mountPointId,
      storeName: projectStore.storeName,
    });
    throw new PathResolutionError(
      `${refusal}; nothing was done`,
      projectStore.status === 'out-of-sight' ? 'ACCESS_DENIED' : 'NOT_FOUND'
    );
  }

  logger.debug('project scope resolved to the legacy project directory: the project names no official store', {
    projectId: context.projectId,
  });
  const { realPath, ...onDisk } = await resolveContained(
    path.join(getFilesDir(), context.projectId),
    relativePath,
    PROJECT_DIRECTORY_BOUNDARY
  );
  return { absolutePath: realPath, scope: 'project', relativePath, ...onDisk };
}

/**
 * Resolve a path within the instance-wide Quilltap General store.
 *
 * `scope: 'general'` is an alias for that store, as `scope: 'project'` is for
 * the project's official one (#402): reads and writes land where the
 * Scriptorium shows them, indexed and searchable, under the per-document
 * settings. It once meant the loose `<filesDir>/_general/` directory, which
 * nothing indexed; the `move-general-doc-files-to-store-v1` migration moved
 * what was left there. The store is provisioned at first boot
 * (`provision-general-mount-v1`); when it is missing the call is
 * refused rather than written anywhere else.
 */
async function resolveGeneralPath(relativePath: string): Promise<ResolvedPath> {
  const generalMountPointId = await getGeneralMountPointId();
  if (!generalMountPointId) {
    logger.warn('general scope refused: no Quilltap General store is recorded for this instance');
    throw new PathResolutionError(
      'The Quilltap General store is not set up on this instance, so the general scope has nowhere to read or write; nothing was done',
      'NOT_FOUND'
    );
  }
  const mountPoint = await getRepositories().docMountPoints.findById(generalMountPointId);
  if (!mountPoint) {
    logger.warn('general scope refused: the Quilltap General store row is missing', { generalMountPointId });
    throw new PathResolutionError(
      'The Quilltap General store could not be found, so the general scope has nowhere to read or write; nothing was done',
      'NOT_FOUND'
    );
  }
  const outOfSight = storeOutOfSight(mountPoint);
  if (outOfSight) {
    logger.warn('general scope refused: the Quilltap General store may not be read', { generalMountPointId, outOfSight });
    throw new PathResolutionError(STORE_OUT_OF_SIGHT[outOfSight], 'ACCESS_DENIED');
  }
  logger.debug('general scope resolved through the Quilltap General store', {
    mountPointId: mountPoint.id,
    relativePath,
  });
  return resolveInMount('general', mountPoint, relativePath, GENERAL_BOUNDARY);
}

function isDatabaseBacked(resolved: ResolvedPath): boolean {
  return resolved.mountType === 'database';
}

/**
 * Read a file and return its content with modification time.
 * Used for the read-then-replace workflow. For database-backed document
 * stores, the bytes are fetched from doc_mount_documents instead of disk.
 *
 * `notUtf8` is set when the file on disk is not valid UTF-8: `content` then
 * holds a replacement character for whatever did not decode, so it may be
 * shown and never written back. (A database document is a string already.)
 */
export async function readFileWithMtime(
  target: ResolvedPath
): Promise<{
  content: string;
  mtime: number;
  size: number;
  notUtf8?: true;
}> {
  if (isDatabaseBacked(target)) {
    if (!target.mountPointId) {
      throw new Error('Database-backed ResolvedPath is missing mountPointId');
    }
    try {
      return await readDatabaseDocument(target.mountPointId, target.relativePath);
    } catch (error) {
      if (error instanceof DatabaseStoreError && error.code === 'NOT_FOUND') {
        // Align with fs.readFile's ENOENT so callers can detect "file
        // doesn't exist" uniformly.
        const notFound: NodeJS.ErrnoException = Object.assign(
          new Error(`ENOENT: database document not found at ${target.relativePath}`),
          { code: 'ENOENT' }
        );
        throw notFound;
      }
      throw error;
    }
  }

  const absolutePath = target.absolutePath;
  try {
    const [bytes, stats] = await Promise.all([
      fs.readFile(absolutePath),
      fs.stat(absolutePath),
    ]);

    return {
      content: bytes.toString('utf-8'),
      mtime: stats.mtime.getTime(),
      size: stats.size,
      ...(isValidUtf8(bytes) ? {} : { notUtf8: true as const }),
    };
  } catch (error) {
    // Nothing there is an answer, not a failure: callers ask before they create.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      logger.debug('readFileWithMtime: nothing at the path', { absolutePath });
      throw error;
    }
    if (error instanceof Error) {
      logger.warn(`Failed to read file ${absolutePath}: ${error.message}`);
      throw error;
    }
    throw error;
  }
}

/**
 * Read the raw bytes of the on-disk file behind a filesystem-backed
 * ResolvedPath, with its mtime. The bytes twin of {@link readFileWithMtime}'s
 * disk branch, for callers (the document core's `readDocumentBytes`) that must
 * hand back exactly what is stored. Database-backed paths have no disk file
 * and are refused. Errors (ENOENT included) bubble.
 */
export async function readResolvedFileBytes(
  resolved: ResolvedPath
): Promise<{ data: Buffer; mtime: number; size: number }> {
  if (isDatabaseBacked(resolved) || !resolved.absolutePath) {
    throw new Error('readResolvedFileBytes needs a filesystem-backed ResolvedPath');
  }
  const [data, stats] = await Promise.all([
    fs.readFile(resolved.absolutePath),
    fs.stat(resolved.absolutePath),
  ]);
  logger.debug('readResolvedFileBytes: read a file on disk', {
    absolutePath: resolved.absolutePath,
    size: data.length,
  });
  return { data, mtime: stats.mtimeMs, size: data.length };
}

/** What {@link statResolvedFile} reports about a path on disk. */
export interface ResolvedFileStat {
  isFile: boolean;
  size: number;
  mtime: Date;
}

/**
 * Stat the on-disk file behind a filesystem-backed ResolvedPath. Returns null
 * when nothing is there (ENOENT / ENOTDIR), so callers probe existence without
 * catching; any other error (permissions, I/O) bubbles rather than reading as
 * "absent". Database-backed paths have no disk file and also give null.
 */
export async function statResolvedFile(resolved: ResolvedPath): Promise<ResolvedFileStat | null> {
  if (isDatabaseBacked(resolved) || !resolved.absolutePath) return null;
  try {
    const stats = await fs.stat(resolved.absolutePath);
    return { isFile: stats.isFile(), size: stats.size, mtime: stats.mtime };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/**
 * Refuse a write into a folder-backed store whose folder is not there (an
 * unmounted drive, a host path not bound into the container): the `mkdir -p`
 * a write makes would otherwise build the missing tree on the boot disk and
 * call the write a success. The same guard `prepareFsDestination`
 * (`lib/mount-index/file-ops.ts`) puts on the store browser's writes, as a
 * `PathResolutionError('STORE_UNAVAILABLE')`. A path in no store (a project's
 * legacy directory) has nothing to check. Answers with the store's folder.
 */
async function assertStoreFolderReachable(target: ResolvedPath): Promise<string | undefined> {
  const { mountPointId } = target;
  if (!mountPointId || isDatabaseBacked(target)) return undefined;
  const mp = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (!mp?.basePath) return undefined;
  try {
    await assertBasePathAvailable(mp.basePath);
    return mp.basePath;
  } catch (error) {
    if (!(error instanceof BasePathUnavailableError)) throw error;
    logger.warn('Refusing to write into a store whose folder cannot be reached', {
      mountPointId: target.mountPointId,
      relativePath: target.relativePath,
      reason: error.reason,
    });
    throw new PathResolutionError(error.message, 'STORE_UNAVAILABLE');
  }
}

/**
 * Refuse a path whose last part is a symbolic link that is itself outside the
 * store (`ResolvedPath.entryOutsideBase`). For anything that moves or removes
 * what is at the path; a read or a write goes through such a link.
 */
export function assertDiskEntryInStore(resolved: ResolvedPath): void {
  if (resolved.entryOutsideBase) {
    logger.warn('Refusing to move or delete a symbolic link that is outside its store', { relativePath: resolved.relativePath });
    throw new PathResolutionError(
      `${resolved.relativePath} is a symbolic link in a folder outside the store, so it cannot be moved or deleted from here.`,
      'ACCESS_DENIED'
    );
  }
}

/**
 * The directory entry a move or a delete acts on: the symbolic link itself where
 * the path ends in one, and otherwise the file (`ResolvedPath.entryPath`, #1126).
 */
function diskEntryOf(resolved: ResolvedPath): string {
  assertDiskEntryInStore(resolved);
  return resolved.entryPath ?? resolved.absolutePath;
}

/**
 * Move a file between two filesystem-backed ResolvedPaths, creating the
 * destination's parent directory. Never replaces a file (`moveFileOnDisk`): one
 * that arrived after the caller's own check throws with the code `PATH_TAKEN`
 * and nothing moved. Refused when the destination's store folder cannot be
 * reached. A symbolic link at either path is taken as the link it is, never as
 * the file it leads to: one at the source moves, and one at the destination,
 * broken or not, holds the path. Answers how the file was moved; a link that was
 * `copied` (to another device) is a regular file now.
 */
export async function moveResolvedFile(
  from: ResolvedPath,
  to: ResolvedPath
): Promise<Exclude<DiskMoveOutcome, 'destination-taken'>> {
  logger.debug('Moving resolved file', { from: from.relativePath, to: to.relativePath, link: from.entryPath !== undefined });
  const fromEntry = diskEntryOf(from);
  const toEntry = diskEntryOf(to);
  const within = await assertStoreFolderReachable(to);
  await fs.mkdir(path.dirname(toEntry), { recursive: true });
  const outcome = await moveFileOnDisk(fromEntry, toEntry, { within });
  if (outcome === 'destination-taken') {
    logger.debug('Move found the destination held; nothing was moved', { from: from.relativePath, to: to.relativePath });
    throw new PathResolutionError(`Something is already at ${to.relativePath}; nothing was moved.`, 'PATH_TAKEN');
  }
  return outcome;
}

/**
 * {@link moveResolvedFile} for a folder that is in no store (a project's legacy
 * directory), whole, with what `moveFolderOnDisk` does: a symbolic link to a
 * folder moves as the link, the links in the folder still lead where they did,
 * and anything at the destination, a broken link too, is `PATH_TAKEN`. A store's
 * folder is moved by `folder-ops.ts`, which takes its index entries along.
 */
export async function moveResolvedFolder(from: ResolvedPath, to: ResolvedPath): Promise<void> {
  const fromEntry = diskEntryOf(from);
  const held = diskEntryOf(to);
  // The resolver gives the disk's spelling, so a rename that changes only letter
  // case names the source itself; the name asked for is put back.
  const asked = path.posix.basename(to.relativePath);
  const toEntry = foldDiskPath(path.basename(held)) === foldDiskPath(asked) ? path.join(path.dirname(held), asked) : held;
  logger.debug('Moving a resolved folder', { from: from.relativePath, to: to.relativePath, link: from.entryPath !== undefined });
  if ((await moveFolderOnDisk(fromEntry, toEntry)) === 'destination-taken') {
    throw new PathResolutionError(`Something is already at ${to.relativePath}; nothing was moved.`, 'PATH_TAKEN');
  }
}

/** Delete the on-disk file behind a filesystem-backed ResolvedPath: the link, where the path is a symbolic link. */
export async function deleteResolvedFile(resolved: ResolvedPath): Promise<void> {
  logger.debug('Deleting resolved file', { path: resolved.relativePath });
  await fs.unlink(diskEntryOf(resolved));
}

const staleWrite = () =>
  new Error(`File was modified by another process (mtime mismatch). Please reload and try again.`);

/**
 * The precondition of a write to a path with no file on disk. An upload the
 * store keeps in the database is what the writer read there (#1131), so its time
 * is compared as a file's is: a newer upload is not written over. With no upload
 * either, the file was deleted meanwhile, and the write makes it again.
 */
async function assertHeldUploadUnchanged(target: ResolvedPath, expectedMtime: number): Promise<void> {
  const { mountPointId } = target;
  const store = mountPointId ? await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId)) : null;
  const upload = store ? await findHeldUpload(store, target.relativePath) : null;
  if (!upload) return;
  const currentMtime = new Date(upload.lastModified).getTime();
  if (currentMtime === expectedMtime) return;
  logger.warn('Concurrency conflict on an upload kept in the database', {
    mountPointId: target.mountPointId, relativePath: target.relativePath, expectedMtime, currentMtime,
  });
  throw staleWrite();
}

/**
 * One write at a time per file on disk, process-wide, for
 * {@link writeFileWithMtimeCheck}: its mtime check and its write must not
 * interleave with another writer's.
 */
const runFileWriteSerialized = createKeyedLock('doc-edit.fileWriteChains');

/**
 * Write a file with optional mtime-based concurrency check.
 * If expectedMtime is provided and the file's current mtime doesn't match,
 * the write is rejected (file was modified by another process). For
 * database-backed document stores the same check runs against the stored
 * lastModified timestamp.
 *
 * A file on disk has the old text or the new one afterwards, whole, whatever
 * fails (`writeOverFile`, `lib/mount-index/disk-write.ts`). One with hard links is
 * changed under all its names, so the save is refused when one of them is in a store
 * that takes no writes (`guardOtherNames`). Only such a file is looked for elsewhere.
 *
 * With `createOnly` the file is written only when nothing is at the path, and
 * the check and the write are one step (an exclusive create on disk, the
 * write's own transaction in a database store), so a file that arrives in
 * between is never written over. A held path throws with the code
 * `PATH_TAKEN` and nothing written.
 *
 * `mergeBase` goes with a write to a database store that may only be buffered
 * (`DocumentWriteOptions.mergeBase`), and `neverReplace` and `announced` with
 * such a create (`CreateDocumentOptions`); a write to disk lands at once and has
 * no use for either.
 */
export async function writeFileWithMtimeCheck(
  target: ResolvedPath,
  content: string,
  expectedMtime?: number,
  opts: { createOnly?: boolean; neverReplace?: boolean; announced?: boolean; mergeBase?: string | null; linkFacts?: DocumentLinkFacts } = {}
): Promise<{ mtime: number }> {
  if (isDatabaseBacked(target)) {
    if (!target.mountPointId) {
      throw new Error('Database-backed ResolvedPath is missing mountPointId');
    }
    if (opts.createOnly) {
      return await writeDatabaseDocument(target.mountPointId, target.relativePath, content, expectedMtime, {
        createOnly: true,
        ...(opts.neverReplace ? { neverReplace: true } : {}),
        ...(opts.announced ? { announced: true } : {}),
        ...(opts.linkFacts ? { linkFacts: opts.linkFacts } : {}),
      });
    }
    if (opts.mergeBase !== undefined) {
      return await writeDatabaseDocument(target.mountPointId, target.relativePath, content, expectedMtime, {
        mergeBase: opts.mergeBase,
      });
    }
    return await writeDatabaseDocument(
      target.mountPointId,
      target.relativePath,
      content,
      expectedMtime
    );
  }

  const absolutePath = target.absolutePath;
  // The mtime check and the write run as one step per file in this process:
  // two writers holding the same mtime (a Search & Replace and a Document Mode
  // save) are taken in turn, and the second finds the first's mtime (#443). A
  // writer outside Quilltap is still only caught by the check itself.
  return await runFileWriteSerialized(absolutePath, async () => {
    try {
      // Ensure parent directory exists — inside a store only when the store's
      // folder is there to put it in.
      await assertStoreFolderReachable(target);
      const parentDir = path.dirname(absolutePath);
      await fs.mkdir(parentDir, { recursive: true });

      // Verify the file hasn't changed since the writer read it: before the
      // work of the write, and again as the last step before the file changes.
      const assertUnchanged = async (): Promise<void> => {
        if (expectedMtime === undefined) return;
        try {
          const stats = await fs.stat(absolutePath);
          const currentMtime = stats.mtime.getTime();

          if (currentMtime !== expectedMtime) {
            logger.warn(
              `Concurrency conflict on ${absolutePath}: expected mtime ${expectedMtime}, got ${currentMtime}`
            );
            throw staleWrite();
          }
        } catch (statError) {
          if ((statError as NodeJS.ErrnoException)?.code !== 'ENOENT') throw statError;
          await assertHeldUploadUnchanged(target, expectedMtime);
        }
      };
      await assertUnchanged();

      // Write the file. A create-only write fails when anything is already at the path.
      try {
        const { inPlace, mtime } = await writeOverFile(absolutePath, content, {
          createOnly: opts.createOnly,
          check: assertUnchanged,
          beforeOtherNames: async (file) => {
            const { guardOtherNames } = await import('@/lib/mount-index/folder-store-index');
            await guardOtherNames(target.mountPointId, target.relativePath, file);
          },
        });
        logger.debug('Wrote a file on disk', { path: target.relativePath, mountPointId: target.mountPointId, createOnly: opts.createOnly === true, inPlace });
        return { mtime };
      } catch (writeError) {
        if (opts.createOnly && (writeError as NodeJS.ErrnoException)?.code === 'EEXIST') {
          logger.debug('Create-only write found the path held; nothing written', { path: target.relativePath });
          throw new PathResolutionError(`Something is already at ${target.relativePath}; nothing was written.`, 'PATH_TAKEN');
        }
        throw writeError;
      }
    } catch (error) {
      if (error instanceof PathResolutionError && error.code === 'PATH_TAKEN') {
        throw error;
      }
      if (error instanceof Error) {
        logger.warn(`Failed to write file ${absolutePath}: ${error.message}`);
        throw error;
      }
      throw error;
    }
  });
}

export interface AccessibleMountPoint {
  id: string;
  name: string;
  /** Names the store used to carry, so `matchStoreRef` can still find it by one. */
  formerNames: string[];
  basePath: string;
  mountType: DocMountPointType;
  /**
   * True for the acting character's own vault under `guardOwnVault`: an
   * enumerator must drop its core entries (`isOwnVaultEntryHidden`).
   */
  ownVaultGuarded?: boolean;
}

/**
 * What an enumeration may reach. The same shape the resolution side speaks in,
 * deliberately: enumeration and resolution must agree, or a listing advertises
 * a store that a subsequent open refuses — which reads to a model as a broken
 * tool rather than a boundary (bug 153).
 */
export interface AccessibleMountPointsQuery {
  /** Current project ID (from chat context). */
  projectId?: string;
  /** The acting character. Keys the character AND group tiers. */
  characterId?: string;
  /** Peer participants whose vaults are admitted (cross-character reads). */
  extraCharacterIds?: string[];
  /**
   * The doc-tool opacity covenant — hide peer vaults, keep her own with its
   * core guarded. See `PathResolutionContext.guardOwnVault`; callers derive it
   * from `actingCharacterIsOpaqueToVaults` so the two sides cannot disagree.
   * Enumerators filter her own vault's entries with `isOwnVaultEntryHidden`.
   */
  guardOwnVault?: boolean;
  /** A pre-built pool that is the accessible set (see `PathResolutionContext.mountPool`). */
  mountPool?: TieredMountPool;
  /**
   * The operator "look everywhere" override: every store that may be read (see
   * `PathResolutionContext.operatorOverride`). Never combined with `mountPool`.
   */
  operatorOverride?: boolean;
}

/**
 * List all accessible mount points for the current chat context:
 * every store linked to the project, plus the active character's own
 * vault (if any), deduped. Used by doc_list_files, doc_grep, and the
 * blob helpers to enumerate available sources.
 *
 * Shares `collectAccessibleMountPointIds` with `resolveDocumentStorePath`, so
 * whatever this lists is exactly what an open will accept.
 *
 * A store whose row cannot be read costs itself: its id is added to `unread`,
 * which the caller says in its answer (`unreadStoresNote`).
 *
 * @throws when the reach cannot be read, or none of the stores in it, and for
 *   any store that cannot be read when the caller passes no `unread`
 */
export async function getAccessibleMountPoints(
  query: AccessibleMountPointsQuery,
  unread?: string[],
): Promise<AccessibleMountPoint[]> {
  try {
    const repos = getRepositories();
    const { projectId, characterId, extraCharacterIds, guardOwnVault, mountPool, operatorOverride } = query;
    const ids = await collectAccessibleMountPointIds({
      projectId,
      characterId,
      characterIds: extraCharacterIds && extraCharacterIds.length > 0 ? extraCharacterIds : undefined,
      guardOwnVault,
      mountPool,
      operatorOverride,
    });

    if (ids.length === 0) {
      return [];
    }

    const guardedVaultId = guardOwnVault ? await resolveSelfVaultMountPointId(characterId) : null;
    const mountPoints: AccessibleMountPoint[] = [];
    const read = await readEach(ids, (id) => repos.docMountPoints.findById(id));
    if (read.unread.length > 0 && (!unread || read.rows.size === 0)) throw read.unread[0].error;
    unread?.push(...read.unread.map(({ key }) => key));
    for (const mountPoint of read.rows.values()) {
      if (storeMayBeRead(mountPoint)) {
        mountPoints.push({
          id: mountPoint.id,
          name: mountPoint.name,
          formerNames: mountPoint.formerNames ?? [],
          basePath: mountPoint.basePath,
          mountType: mountPoint.mountType,
          ...(guardedVaultId === mountPoint.id ? { ownVaultGuarded: true } : {}),
        });
      }
    }

    return mountPoints;
  } catch (error) {
    if (error instanceof Error) {
      logger.warn(`Failed to get accessible mount points: ${error.message}`);
    }
    throw error;
  }
}

/**
 * Check if a file path points to a text-like file (safe to read/write as text).
 * Rejects binary files like images, PDFs, etc. The list is the one text-file
 * door, `lib/mount-index/text-file-types.ts`, diagram files included (#768).
 */
export function isTextFile(filePath: string): boolean {
  return isTextFilePath(filePath);
}
