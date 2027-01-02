/**
 * Generic vault-folder projection helper shared by the wardrobe sync chain,
 * the full-character writer, and the write overlay.
 *
 * @module database/repositories/vault-overlay/vault-projection
 */

import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/locator';
import {
  DatabaseStoreError,
  guardDocumentWrites,
  writeDatabaseDocument,
  deleteDatabaseDocument,
  moveDatabaseFile,
} from '@/lib/mount-index/database-store';
import { isNameTakenError } from '@/lib/mount-index/database-store-error';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { FixedPathOccupiedError } from '@/lib/mount-index/fixed-path-occupied-error';
import { afterSaving, saveEach } from '@/lib/mount-index/save-each';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { getErrorMessage } from '@/lib/error-utils';
import { parseFrontmatter, updateFrontmatterInContent } from '@/lib/doc-edit/markdown-parser';
import { asOneChange } from '@/lib/process/one-change';
import { besideToolCall } from '@/lib/process/tool-call';

/** Options for {@link projectArrayIntoVaultFolder}. */
export interface ProjectArrayOptions<T = unknown> {
  /**
   * File names (case-insensitive) exempt from both the sweep and the
   * projected name pool. Matched against the file segment at any depth in
   * recursive mode, at the folder's root otherwise.
   */
  preserveFileNames?: readonly string[];
  /**
   * Recursive projection: the mapper may return a `fileName` with `/`
   * separators (a folder path under `folder`), the existing-file listing is
   * recursive, and the sweep deletes stale `.md` at any depth except under
   * `excludeSubfolders` (first segment under `folder`, case-insensitive).
   * Folders themselves are never deleted.
   */
  recursive?: { excludeSubfolders: readonly string[] };
  /**
   * Which existing files the projection owns and may sweep or write over.
   * Without it every stale `.md` is swept; with it, a file it rejects — a note
   * kept beside the items, a file whose JSON is broken — is left alone: not
   * swept, and its name is taken, so an item of that name gets a suffix.
   */
  ownsFile?: (doc: { relativePath: string; content?: string | null }) => boolean;
  /**
   * The extension of the files the projection lists and may sweep. Default
   * `.md` (every markdown caller); the Inventory projects `.json` objects.
   * Only files with this extension are ever considered — the mapper's
   * `content` is written as given, so the serialiser is the mapper's.
   */
  ext?: string;
  /**
   * Each item's current file (a full store-relative path, as the caller's
   * scan read it), or undefined for an item not yet on disk. An item whose
   * current file is still one of its candidate names (its own name or a
   * `-N` suffix of it) keeps that file, so two items whose names collide
   * keep their files on every write instead of trading them. Without it,
   * names are handed out in item order. An item written at another path than
   * its current one was renamed or re-filed, and the documents open on it
   * follow; without this its old file is only a stale one, and they are closed.
   */
  currentPathOf?: (item: T) => string | null | undefined;
  /**
   * The items that are projected as the caller read them, by the very objects. What is
   * written of them is only their file in Quilltap's form, and no change that a tool
   * made ({@link besideToolCall}).
   */
  asRead?: ReadonlySet<T>;
  /** Ask all that the projection asks, and write nothing: for a caller with other things to save first. */
  checkOnly?: boolean;
  /**
   * The files of items that are being deleted (store-relative paths). No other option keeps one of these: it is
   * removed, written over by an item that takes its name, or in
   * {@link ProjectionResult.notRemoved}. They go in the set's order, and the first
   * that cannot be removed keeps those after it.
   */
  removing?: ReadonlySet<string>;
  /**
   * Remove the files of `removing` before anything is written, so that an item
   * naming a deleted one is changed only after it is gone. When one cannot be
   * removed, nothing is written. When a write fails after they are gone, the
   * projection answers with {@link ProjectionResult.notSaved} and does not throw:
   * the items are deleted.
   */
  removeFirst?: boolean;
}

/** A file that a projection was to remove and could not. */
export interface NotRemovedFile {
  relativePath: string;
  error: unknown;
}

/** What a projection could not do. */
export interface ProjectionResult {
  /** The files it was to remove that are still there. A delete must not be answered as done with one of its own here. */
  notRemoved: NotRemovedFile[];
  /** With `removeFirst`, what stopped the writes after those files had gone. */
  notSaved?: unknown;
}

/** Throw what kept a file of a deleted item from being removed, when one of `paths` is among those left. */
export function assertFilesRemoved(notRemoved: readonly NotRemovedFile[], paths: Iterable<string>): void {
  const wanted = new Set(Array.from(paths, foldStorePath));
  const left = notRemoved.find(({ relativePath }) => wanted.has(foldStorePath(relativePath)));
  if (left) throw left.error;
}

/**
 * Remove one file of a projection, closing the documents open on it. Answers what
 * kept it from going, or null when it is gone, also when the documents open on it
 * could not be closed after it.
 */
async function removeProjectedFile(mountPointId: string, relativePath: string, meta: Record<string, unknown>): Promise<NotRemovedFile | null> {
  let gone = false;
  try {
    const { deleteClosingDocuments } = await import('@/lib/documents/core');
    // In the job child the delete is buffered, and the parent closes what is
    // still open on the file once the renames have been followed.
    await deleteClosingDocuments({ mountPointId, relativePath }, async () => {
      const deleted = await deleteDatabaseDocument(mountPointId, relativePath);
      gone = true;
      return deleted;
    });
    return null;
  } catch (error) {
    gone ||= error instanceof DatabaseStoreError && error.code === 'NOT_FOUND';
    logger.warn(gone ? 'A vault file is deleted, but not all that follows it was done' : 'Failed to delete a vault file during folder projection', {
      ...meta,
      mountPointId,
      relativePath,
      error: getErrorMessage(error),
    });
    return gone ? null : { relativePath, error };
  }
}

/** `fileName` with a `-n` suffix before its extension (`A/Coat.md` → `A/Coat-2.md`). */
function suffixedName(fileName: string, n: number): string {
  const slash = fileName.lastIndexOf('/');
  const dot = fileName.lastIndexOf('.');
  const hasExt = dot > slash;
  const base = hasExt ? fileName.slice(0, dot) : fileName;
  const ext = hasExt ? fileName.slice(dot) : '';
  return `${base}-${n}${ext}`;
}

/** Whether `name` is `fileName` itself or one of its `-n` suffixes (store case folding). */
function isCandidateName(fileName: string, name: string): boolean {
  const folded = foldStorePath(name);
  if (folded === foldStorePath(fileName)) return true;
  const slash = fileName.lastIndexOf('/');
  const dot = fileName.lastIndexOf('.');
  const hasExt = dot > slash;
  const base = foldStorePath(hasExt ? fileName.slice(0, dot) : fileName);
  const ext = foldStorePath(hasExt ? fileName.slice(dot) : '');
  if (!folded.startsWith(`${base}-`) || !folded.endsWith(ext)) return false;
  const middle = folded.slice(base.length + 1, folded.length - ext.length);
  return /^[1-9][0-9]*$/.test(middle);
}

/**
 * Whether any file is linked at a store path, whatever its content: a document,
 * or an upload kept whole as a blob. A folder's document listing does not show
 * a blob, so a writer picking a free item name asks here as well.
 */
export async function isPathLinked(
  mountPointId: string,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<boolean> {
  return !!(await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
}

/**
 * Whether a name is taken for a new item file: by a file ({@link isPathLinked})
 * or by a folder, since one path is not both. A caller that was handed its
 * repositories passes them.
 */
export async function isNameTakenInStore(
  mountPointId: string,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks' | 'docMountFolders'> = getRepositories(),
): Promise<boolean> {
  return (await isPathLinked(mountPointId, relativePath, repos))
    || !!(await repos.docMountFolders.findByMountPointAndPath(mountPointId, relativePath));
}

/**
 * Write a new document at a path, or at the first `-n` name beside it that is free,
 * and answer where. It never replaces anything: each try is create-only, and goes on
 * to the next name when something took this one after the look. For a writer of one
 * file; a whole shelf goes through {@link projectArrayIntoVaultFolder}.
 *
 * `isReserved` keeps it off file names that mean something else in the folder.
 *
 * In the job child the write is made when the job ends. One whose name has been taken
 * by then is left out, and the call it was of is told (`UndoneWork.leftOut`).
 */
export async function writeDocumentAtFreeName(
  mountPointId: string,
  relativePath: string,
  content: string,
  { firstSuffix = 1, isReserved }: { firstSuffix?: number; isReserved?: (fileName: string) => boolean } = {},
): Promise<string> {
  let candidate = relativePath;
  for (let n = firstSuffix; ; n++) {
    const reserved = isReserved?.(candidate.slice(candidate.lastIndexOf('/') + 1)) === true;
    const at = candidate;
    if (!reserved && !(await withStrictRepositoryFailures(() => isNameTakenInStore(mountPointId, at)))) {
      try {
        await writeDatabaseDocument(mountPointId, at, content, undefined, { createOnly: true, neverReplace: true, quiet: true });
        logger.debug('Wrote a new document at a free name', { mountPointId, wanted: relativePath, relativePath: at });
        return at;
      } catch (error) {
        if (!isNameTakenError(error)) throw error;
      }
    }
    logger.debug('The name for a new document is taken; trying the next', { mountPointId, relativePath: at, reserved });
    candidate = suffixedName(relativePath, n);
  }
}

/**
 * Whether a store path holds a file that is not a document: an upload kept
 * whole as a blob (a text file that is not valid UTF-8, say). The readers of a
 * fixed path see documents only, so to them such a path looks empty.
 */
export async function isHeldByNonDocument(mountPointId: string, relativePath: string): Promise<boolean> {
  if (!(await isPathLinked(mountPointId, relativePath))) return false;
  return !(await getRepositories().docMountDocuments.findByMountPointAndPath(mountPointId, relativePath));
}

/**
 * The check before a person's or a tool's save (or clear) of a file whose path
 * Quilltap fixes. A write there would replace an upload its reader never
 * showed, and a delete would remove it, so the first path held by one is
 * refused with a {@link FixedPathOccupiedError} (#1033). Pass every path the
 * save will touch, before anything is written, so a refusal leaves nothing
 * half saved. A writer that picks an item's name takes the next free one
 * instead ({@link projectArrayIntoVaultFolder}).
 */
export async function assertFixedPathsFree(mountPointId: string, relativePaths: readonly string[]): Promise<void> {
  for (const relativePath of relativePaths) {
    if (await isHeldByNonDocument(mountPointId, relativePath)) {
      logger.warn('Refused to write or clear a fixed store file: an upload that is not a document holds its path', {
        mountPointId,
        relativePath,
      });
      throw new FixedPathOccupiedError(mountPointId, relativePath);
    }
  }
  logger.debug('Fixed store paths are free of uploads', { mountPointId, relativePaths });
}

/**
 * For the writers that lay down a whole record (create, restore, the start-up
 * heal, the vault repair), which cannot be refused without leaving the record
 * unreadable: when an upload that is not a document holds the path, rename the
 * upload to the first free `-N` name beside it, bytes and link intact, and
 * return that name. Null when there was nothing to move. Ordinary saves refuse
 * instead ({@link assertFixedPathsFree}).
 */
export async function setAsideUpload(mountPointId: string, relativePath: string): Promise<string | null> {
  if (!(await isHeldByNonDocument(mountPointId, relativePath))) return null;
  let n = 1;
  let target = suffixedName(relativePath, n);
  while (await isNameTakenInStore(mountPointId, target)) target = suffixedName(relativePath, ++n);
  await moveDatabaseFile({ mountPointId, relativePath }, { mountPointId, relativePath: target });
  await followMovedFiles(mountPointId, [{ from: relativePath, to: target }]);
  logger.warn('Renamed an upload that held a path a record cannot do without', {
    mountPointId,
    relativePath,
    renamedTo: target,
  });
  return target;
}

/**
 * Point the documents open on files that now have another path at that path
 * (#1152). A file that takes the path another one leaves goes after it, so that
 * the documents of the two are not mixed. Files that traded paths have no such
 * order: their documents stay at the path they were opened by.
 *
 * In the job child the rows are not saved from here (`rowMover`): the parent
 * calls this again for the renames a projection there reports with its first
 * write (`LinkDocumentInput.renames`, #1159, #1163).
 */
export async function followMovedFiles(mountPointId: string, moves: ReadonlyArray<{ from: string; to: string }>): Promise<void> {
  if (moves.length === 0) return;
  // The document core sits above this module, so it is loaded when it is needed.
  const { sweepChatDocumentsAfterMove } = await import('@/lib/documents/core');
  const leaving = new Set(moves.map(({ from }) => foldStorePath(from)));
  let waiting = [...moves];
  while (waiting.length > 0) {
    const blocked: typeof waiting = [];
    for (const move of waiting) {
      if (leaving.has(foldStorePath(move.to))) {
        blocked.push(move);
        continue;
      }
      await sweepChatDocumentsAfterMove({
        scope: 'document_store',
        mountPoint: mountPointId,
        mountPointId,
        oldFilePath: move.from,
        newFilePath: move.to,
      });
      leaving.delete(foldStorePath(move.from));
    }
    if (blocked.length === waiting.length) {
      logger.debug('Files traded paths; the documents open on them stay where they are', { mountPointId, moves: blocked });
      return;
    }
    waiting = blocked;
  }
}

/** The same for the documents open on files in a folder that was moved within its store. */
export async function followMovedFolder(mountPointId: string, oldFolderPath: string, newFolderPath: string): Promise<void> {
  const { sweepChatDocumentsAfterFolderMove } = await import('@/lib/documents/core');
  await sweepChatDocumentsAfterFolderMove({
    scope: 'document_store',
    mountPoint: mountPointId,
    mountPointId,
    oldFolderPath,
    newFolderPath,
  });
}

/** The frontmatter keys that close a Markdown file to characters or to embedding (`policyFromFrontmatterData`). */
const POLICY_FRONTMATTER_KEYS = ['embed', 'character_read', 'character_write'] as const;

/**
 * A record's rendered file with the policy lines its file had before
 * (`character_read: false` and its siblings, added by hand): a record has no
 * field for them, so rendering it from its fields alone opened a file the person
 * had closed. A key the render sets itself is the render's. Text that is not
 * Markdown with frontmatter is returned as it is.
 */
export function withPolicyLinesOf(previous: string | null | undefined, rendered: string): string {
  if (!previous) return rendered;
  let before: Record<string, unknown> | null;
  let now: Record<string, unknown> | null;
  try {
    before = parseFrontmatter(previous).data;
    now = parseFrontmatter(rendered).data;
  } catch {
    return rendered;
  }
  if (!before) return rendered;
  const kept: Record<string, unknown> = {};
  for (const key of POLICY_FRONTMATTER_KEYS) {
    if (Object.hasOwn(before, key) && before[key] !== null && !(now && Object.hasOwn(now, key))) kept[key] = before[key];
  }
  return Object.keys(kept).length > 0 ? updateFrontmatterInContent(rendered, kept) : rendered;
}

/**
 * Replace a vault folder's contents with a fresh projection of an array.
 * Files corresponding to items in `items` are written; any other files
 * currently in the folder are deleted, so the vault listing matches the
 * incoming array exactly. The documents open on a deleted file are closed, but
 * those of an item whose file only has another path now (`opts.currentPathOf`)
 * follow it there. Naming collisions are disambiguated with
 * `-1`, `-2`, … suffixes — per folder in recursive mode, so `A/Coat.md` and
 * `B/Coat.md` both keep their names.
 *
 * `opts.preserveFileNames` exempts specific file names (case-insensitive)
 * from both the sweep and the projected name pool, so a hand-kept file like
 * `Wardrobe/instructions.md` survives every projection and an item whose
 * title maps to the same name lands on a `-1` suffix instead of overwriting
 * it.
 *
 * `opts.recursive` is off by default; the flat callers (prompts, scenarios)
 * see exactly the top-level behaviour they always have. `opts.ownsFile`
 * narrows the sweep and the writes to the files the caller owns. A file that
 * is not a document (an upload kept as a blob) is never owned: it holds its
 * name, and an item of that name gets a suffix.
 *
 * A Markdown file keeps the policy lines it had ({@link withPolicyLinesOf}): those
 * of the item's current file where the caller says which it is
 * (`opts.currentPathOf`; an item that is new has none, whatever file had its
 * name), else those of the file at the path written.
 *
 * Answers the files it was to remove and could not: whoever deletes an item asks
 * {@link assertFilesRemoved} before it says so, and before it changes what names it.
 */
export function projectArrayIntoVaultFolder<T>(
  mountPointId: string,
  folder: string,
  items: readonly T[],
  mapper: (item: T) => { fileName: string; content: string },
  characterId: string,
  opts?: ProjectArrayOptions<T>,
): Promise<ProjectionResult> {
  // An archived character's vault lets a delete through and no write: the old file of a
  // renamed record must not go when the new one cannot be written (S10.P8).
  return asOneChange(() => projectNow(mountPointId, folder, items, mapper, characterId, opts));
}

/** The body of {@link projectArrayIntoVaultFolder}. */
async function projectNow<T>(
  mountPointId: string,
  folder: string,
  items: readonly T[],
  mapper: (item: T) => { fileName: string; content: string },
  characterId: string,
  opts?: ProjectArrayOptions<T>,
): Promise<ProjectionResult> {
  const repos = getRepositories();
  const preserved = new Set((opts?.preserveFileNames ?? []).map((name) => foldStorePath(name)));
  const recursive = opts?.recursive;
  const excluded = new Set((recursive?.excludeSubfolders ?? []).map((name) => foldStorePath(name)));
  const existing = await repos.docMountDocuments.findManyByMountPointsInFolder(
    [mountPointId],
    folder,
    opts?.ext ?? '.md',
    recursive ? { recursive: true } : undefined,
  );
  const existingByPath = new Map(existing.map((d) => [d.relativePath, d]));
  const removing = new Set(Array.from(opts?.removing ?? [], foldStorePath));

  const mappedItems = items.map((item) => mapper(item));

  // Every folder the projection writes into, created once each before the
  // writes. Flat mode only ever writes into `folder` itself.
  const subfolders = new Map<string, string>();
  for (const mapped of mappedItems) {
    const slash = mapped.fileName.lastIndexOf('/');
    const sub = recursive && slash >= 0 ? mapped.fileName.slice(0, slash) : '';
    if (!subfolders.has(foldStorePath(sub))) subfolders.set(foldStorePath(sub), sub);
  }
  // A folder already holding a document exists; ensure only the others (a
  // write would create them too, but an empty projection target must exist).
  // Flat mode keeps its one unconditional ensure.
  const occupied = new Set(
    existing.map((d) => foldStorePath(d.relativePath.slice(0, d.relativePath.lastIndexOf('/')))),
  );

  // The name pool is keyed by the full folded path under `folder`, so
  // suffixing is per folder. Every path key here is `foldStorePath` — the
  // store's own NOCASE rule (ASCII only) — never `toLowerCase()`: a key that
  // folds more than the store does would call `Café.md` "already written"
  // after a write of `CAFÉ.md` minted a second row, and the sweep would keep
  // the stale file (#224). Preserved names are claimed in every folder the
  // projection writes into (just the root in flat mode).
  const seen = new Set<string>();
  for (const key of subfolders.keys()) {
    for (const name of preserved) seen.add(key ? `${key}/${name}` : name);
  }
  // A file the family does not own keeps its name too: a write would replace
  // it, and nothing keeps the old text.
  if (opts?.ownsFile) {
    const foreign = existing.filter((doc) => !removing.has(foldStorePath(doc.relativePath)) && !opts.ownsFile!(doc));
    for (const doc of foreign) seen.add(foldStorePath(doc.relativePath.slice(folder.length + 1)));
    if (foreign.length > 0) {
      logger.debug('Vault projection leaving files it does not own alone', {
        characterId,
        mountPointId,
        folder,
        paths: foreign.map((doc) => doc.relativePath),
      });
    }
  }
  // An item already sitting at one of its candidate names keeps it: claimed
  // before any name is handed out, so two items whose names collide never
  // trade files (a trade rewrites both, and a failure between the two writes
  // leaves one item's file holding the other and loses the first).
  const assigned: Array<string | null> = mappedItems.map(() => null);
  if (opts?.currentPathOf) {
    let kept = 0;
    const folderPrefix = `${folder}/`;
    items.forEach((item, idx) => {
      const current = opts.currentPathOf!(item);
      if (!current || foldStorePath(current.slice(0, folderPrefix.length)) !== foldStorePath(folderPrefix)) return;
      const currentName = current.slice(folderPrefix.length);
      const key = foldStorePath(currentName);
      if (seen.has(key) || !isCandidateName(mappedItems[idx].fileName, currentName)) return;
      seen.add(key);
      assigned[idx] = currentName;
      if (key !== foldStorePath(mappedItems[idx].fileName)) kept++;
    });
    if (kept > 0) {
      logger.debug('Vault projection kept suffixed items at their current files', {
        characterId,
        mountPointId,
        folder,
        kept,
      });
    }
  }
  // The listing above holds documents only, so a name it does not know is
  // looked up in the store before it is handed out: an upload kept as a blob
  // may be there, and a write would replace it (#960), or a folder, and a write
  // would be refused.
  const documentPaths = new Set(existing.map((d) => foldStorePath(d.relativePath)));
  const heldByNonDocument = async (name: string): Promise<boolean> => {
    const relativePath = `${folder}/${name}`;
    if (documentPaths.has(foldStorePath(relativePath))) return false;
    if (!(await isNameTakenInStore(mountPointId, relativePath))) return false;
    logger.debug('Vault projection leaving a folder, or a file that is not a document, alone', {
      characterId,
      mountPointId,
      relativePath,
    });
    return true;
  };
  for (let idx = 0; idx < mappedItems.length; idx++) {
    if (assigned[idx] !== null) continue;
    const fileName = mappedItems[idx].fileName;
    let candidate = fileName;
    let n = 1;
    while (seen.has(foldStorePath(candidate)) || (await heldByNonDocument(candidate))) {
      seen.add(foldStorePath(candidate));
      candidate = suffixedName(fileName, n);
      n++;
    }
    seen.add(foldStorePath(candidate));
    assigned[idx] = candidate;
  }

  const moves: Array<{ from: string; to: string }> = [];
  if (opts?.currentPathOf) {
    items.forEach((item, idx) => {
      const from = opts.currentPathOf!(item);
      const to = `${folder}/${assigned[idx]}`;
      if (from && foldStorePath(from) !== foldStorePath(to)) moves.push({ from, to });
    });
  }

  // In the job child the writes are buffered, and the parent has the open
  // documents follow the renames once it has made them. The first write tells it
  // of them: a projection that renames anything writes something, while the old
  // path is deleted only when no other record took it (#1159, #1163).
  const existingByFoldedPath = new Map(existing.map((d) => [foldStorePath(d.relativePath), d]));
  const keepsPolicyLines = (opts?.ext ?? '.md').toLowerCase() === '.md';
  let policyLinesKept = 0;
  const files = mappedItems.map((mapped, idx) => {
    const relativePath = `${folder}/${assigned[idx]}`;
    if (!keepsPolicyLines) return { relativePath, content: mapped.content };
    const before = opts?.currentPathOf ? opts.currentPathOf(items[idx]) : relativePath;
    const content = withPolicyLinesOf(before ? existingByFoldedPath.get(foldStorePath(before))?.content : null, mapped.content);
    if (content !== mapped.content) policyLinesKept++;
    return { relativePath, content };
  });
  // Before the first folder or file is made: one of them can be a hard link into a
  // store that takes no write, and the items are saved together or not at all.
  await guardDocumentWrites(mountPointId, files, 'projectArrayIntoVaultFolder');
  if (opts?.checkOnly) return { notRemoved: [] };

  /** Remove the files of the deleted items, but one that `written` holds; stops at the first that stays. */
  const removeDeleted = async (written: ReadonlySet<string>): Promise<NotRemovedFile | null> => {
    for (const relativePath of opts?.removing ?? []) {
      if (written.has(foldStorePath(relativePath))) continue;
      const kept = await removeProjectedFile(mountPointId, relativePath, { characterId, folder });
      if (kept) return kept;
    }
    return null;
  };
  const removeFirst = opts?.removeFirst === true && removing.size > 0;
  if (removeFirst) {
    const kept = await removeDeleted(new Set());
    if (kept) return { notRemoved: [kept] };
  }

  const documents = files.map((file) => ({ ...file, before: existingByFoldedPath.get(foldStorePath(file.relativePath))?.content }));
  try {
    for (const sub of subfolders.values()) {
      const target = sub ? `${folder}/${sub}` : folder;
      if (recursive && occupied.has(foldStorePath(target))) continue;
      await ensureFolderPath(mountPointId, target);
    }
    if (subfolders.size > 1 || (recursive && subfolders.size === 1 && !subfolders.has(''))) {
      logger.debug('Recursive vault projection ensured subfolders', {
        characterId,
        mountPointId,
        folder,
        subfolderCount: subfolders.size,
      });
    }

    await saveEach(documents, async ({ relativePath, content }, idx) => {
      const write = () => (idx === 0 && moves.length > 0
        ? writeDatabaseDocument(mountPointId, relativePath, content, undefined, { renames: moves })
        : writeDatabaseDocument(mountPointId, relativePath, content));
      await (opts?.asRead?.has(items[idx]) ? besideToolCall(write) : write());
    });
    if (policyLinesKept > 0) {
      logger.debug('Vault projection kept the policy lines of files it rendered again', { characterId, mountPointId, folder, files: policyLinesKept });
    }

    // Before the sweep below, which closes what is still open on a file it deletes.
    await followMovedFiles(mountPointId, moves);
  } catch (error) {
    if (!removeFirst) throw error;
    logger.warn('A vault folder could not be written after the files to be deleted had gone', {
      characterId, mountPointId, folder, removed: removing.size, error: getErrorMessage(error),
    });
    return { notRemoved: [], notSaved: error };
  }

  const writtenPaths = new Set(files.map(({ relativePath }) => foldStorePath(relativePath)));
  const changed = documents.filter(({ before, content }) => before !== content).map(({ relativePath }) => relativePath);
  const notRemoved: NotRemovedFile[] = [];
  if (!removeFirst) {
    const kept = await removeDeleted(writtenPaths);
    if (kept) notRemoved.push({ ...kept, error: afterSaving(kept.error, changed) });
  }
  const folderPrefixLength = folder.length + 1;
  const pathsAsRead = new Set(Array.from(opts?.asRead ?? [], (item) => foldStorePath(opts?.currentPathOf?.(item) ?? '')));
  const writtenLower = new Set([...writtenPaths].map((p) => p.toLowerCase()));
  for (const [relPath, doc] of existingByPath) {
    if (writtenPaths.has(foldStorePath(relPath)) || removing.has(foldStorePath(relPath))) continue;
    const fileSegment = foldStorePath(relPath.slice(relPath.lastIndexOf('/') + 1));
    if (preserved.has(fileSegment)) continue;
    if (opts?.ownsFile && !opts.ownsFile(doc)) continue;
    if (recursive) {
      const rest = relPath.slice(folderPrefixLength);
      const firstSlash = rest.indexOf('/');
      if (firstSlash >= 0 && excluded.has(foldStorePath(rest.slice(0, firstSlash)))) continue;
    }
    logger.debug('Vault projection sweeping a stale file', {
      characterId,
      mountPointId,
      relativePath: relPath,
      // A path that only `toLowerCase()` would equate with a written one is a
      // separate row to the store — the stale half of a non-ASCII case-only
      // rename (#224).
      unicodeCaseVariant: writtenLower.has(relPath.toLowerCase()),
    });
    const sweep = () => removeProjectedFile(mountPointId, relPath, { characterId, docId: doc.id });
    const kept = await (pathsAsRead.has(foldStorePath(relPath)) ? besideToolCall(sweep) : sweep());
    if (kept) notRemoved.push({ ...kept, error: afterSaving(kept.error, changed) });
  }
  return { notRemoved };
}
