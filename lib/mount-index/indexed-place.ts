/**
 * Where the index holds a file of a folder-backed store.
 *
 * Scans and the folder watcher skip symbolic links, so a file reached through
 * one, at the end of its path or as a folder along it, has its entry under the
 * path where it really is. A path as typed is therefore not always the path to
 * index: an entry made under it lists the file twice, and the real entry stays
 * behind the bytes (#1135). Nor is it when the disk takes two spellings for one
 * file and the index does not: the index folds ASCII letters only
 * (`sameStorePath`), so a file stored `Café.md` has no entry under `CAFÉ.md`, nor
 * under the same name in another Unicode form.
 *
 * @module mount-index/indexed-place
 */

import path from 'path';
import { promises as fs } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { locateEntry, PathOutsideBaseError, realpathDeepest, resolveInside, resolveInsideDetailed } from '@/lib/paths/resolve-inside';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/locator';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { assertStoreMayBeRead, storeMayBeRead, type StoreReading } from './capabilities';
import { FileOpError } from './file-op-error';
import { foldDiskPath } from './same-disk-file';
import { sameStorePath } from './store-path-fold';

const logger = createServiceLogger('MountIndex:IndexedPlace');

/**
 * A folder that files are looked for in. **Every look in here asks first whether the
 * store may be read** (`storeMayBeRead`): one that is out of sight is not looked at on
 * disk, and a path in it is taken as typed, as if no link and no file were there.
 */
export type StoreFolder = StoreReading & Pick<DocMountPoint, 'basePath'>;
type PlacedStore = StoreFolder & Pick<DocMountPoint, 'id'>;

/** A folder that is in no store (a project's legacy directory), or whose store was asked about already. */
export const openFolder = (basePath: string): StoreFolder =>
  ({ basePath, mountType: 'filesystem', enabled: true, conversionStatus: 'idle', lastScannedAt: null });

export interface IndexedPlace {
  /** The path the index holds the file under. */
  relativePath: string;
  absolutePath: string;
  /**
   * True when `relativePath` is not the path given: that one runs through a
   * symbolic link, or is a spelling the disk takes and the index does not.
   */
  elsewhere: boolean;
}

const relativeTo = (realBase: string, realPath: string): string =>
  path.relative(realBase, realPath).split(path.sep).join('/');

/** Whether a name along the path, the last one included, is a symbolic link. */
async function runsThroughLink(basePath: string, relativePath: string): Promise<boolean> {
  let current = path.resolve(basePath);
  for (const name of relativePath.split('/').filter(Boolean)) {
    current = path.join(current, name);
    const entry = await fs.lstat(current).catch(() => null);
    if (!entry) return false;
    if (entry.isSymbolicLink()) return true;
  }
  return false;
}

/** Whether a path failed to resolve because it leaves the store, or because its links go round in a circle. */
export function leadsNowhere(err: unknown): boolean {
  return err instanceof PathOutsideBaseError || (err as NodeJS.ErrnoException | null)?.code === 'ELOOP';
}

/** Whether the index's fold is the whole of what a disk can fold in a name or a path. */
const isAsciiName = (name: string): boolean => /^[\x20-\x7e]*$/.test(name);

/**
 * The name the disk has for the entry `name` leads to in a folder. An ASCII name
 * is answered as given: the disk's can differ from it only in what the index
 * folds. The entry is not followed, and one that is not there keeps the name
 * given.
 */
export async function nameOnDisk(folder: string, name: string): Promise<string> {
  if (isAsciiName(name) || !(await fs.lstat(path.join(folder, name)).catch(() => null))) return name;
  const listed = await fs.readdir(folder).catch((): string[] => []);
  if (listed.includes(name)) return name;
  const folded = foldDiskPath(name);
  return listed.find((entry) => foldDiskPath(entry) === folded) ?? name;
}

/**
 * The place to index for a file that was written at `relativePath`. A path that
 * the disk spells only in other ASCII letters comes back as it was given, since
 * the index finds its entry by either.
 *
 * @throws PathOutsideBaseError when the path leaves the store
 */
export async function indexedPlaceOf(
  store: PlacedStore,
  relativePath: string,
): Promise<IndexedPlace> {
  assertStoreMayBeRead(store);
  const { absolutePath, realBase, realPath } = await resolveInsideDetailed(store.basePath, relativePath, { realpath: true });
  const onDisk = relativeTo(realBase, realPath);
  if (onDisk === relativePath
    || (sameStorePath(onDisk, relativePath) && !(await runsThroughLink(store.basePath, relativePath)))) {
    return { relativePath, absolutePath, elsewhere: false };
  }
  logger.debug('A path runs through a symbolic link, or the disk spells it otherwise; its file is indexed where it really is', {
    mountPointId: store.id,
    relativePath,
    indexedAt: onDisk,
  });
  return { relativePath: onDisk, absolutePath: realPath, elsewhere: true };
}

/**
 * A path of a folder-backed store as the disk has it: every symbolic link
 * followed, and spelled the way the disk spells it. For a question about the
 * file a path leads to, such as whether characters may read it. A name the disk
 * could not be asked about counts as missing, unless `strict` is set.
 *
 * @throws PathOutsideBaseError when the path leaves the store
 * @throws the disk's error, with `strict`
 */
export async function diskPathOf(
  store: StoreFolder,
  relativePath: string,
  { strict = false }: { strict?: boolean } = {},
): Promise<string> {
  if (!storeMayBeRead(store)) return relativePath;
  const { realBase, realPath } = await resolveInsideDetailed(store.basePath, relativePath, { realpath: true, strict });
  return relativeTo(realBase, realPath);
}

/**
 * The path the index holds a directory entry under, for an operation on the
 * entry itself: linked folders are followed, a link at the end is not, and the
 * name is the disk's.
 */
export async function indexedEntryPathOf(
  store: StoreFolder,
  absolutePath: string,
): Promise<string> {
  if (!storeMayBeRead(store)) return relativeTo(path.resolve(store.basePath), absolutePath);
  const { entryPath } = await locateEntry(store.basePath, absolutePath);
  const folder = path.dirname(entryPath);
  const entry = path.join(folder, await nameOnDisk(folder, path.basename(entryPath)));
  return relativeTo(await realpathDeepest(store.basePath), entry);
}

/**
 * {@link indexedEntryPathOf} for a path as typed. One the index would not tell
 * from the entry's own, whose entry is outside the store, or whose links go
 * round in a circle, comes back as it was given.
 */
export async function indexedEntryPathAt(
  store: StoreFolder,
  relativePath: string,
): Promise<string> {
  if (!store.basePath || !storeMayBeRead(store)) return relativePath;
  try {
    // Only the folder's place is asked: the entry can be a link that leaves the store.
    const folder = path.posix.dirname(relativePath);
    const { realBase, realPath } = await resolveInsideDetailed(store.basePath, folder, { realpath: true });
    const own = relativeTo(realBase, path.join(realPath, await nameOnDisk(realPath, path.posix.basename(relativePath))));
    return sameStorePath(own, relativePath) ? relativePath : own;
  } catch (err) {
    if (!leadsNowhere(err)) throw err;
    logger.debug('A path leads nowhere in its store; it is taken as typed', { relativePath, error: getErrorMessage(err) });
    return relativePath;
  }
}

/** The other paths of a store that a path names a file by ({@link pathsThroughLinks}). */
export interface PathsThroughLinks {
  /** Every link followed, the last one too, and the disk's spelling ({@link diskPathOf}). */
  diskRelativePath?: string;
  /** Linked folders followed and a link at the end not ({@link indexedEntryPathAt}). */
  entryRelativePath?: string;
}

/**
 * The other paths a rule that goes by path must ask about, each only when it is
 * another one than was given. Both are needed: a read, a write and a file on disk
 * go by the first, while an upload kept in the database, and a link that is moved
 * or deleted, are at the second. They differ where the path ends in a link, a
 * broken one included. A path that leaves the store on disk has no first one.
 *
 * @throws the `ELOOP` of links that go round in a circle
 */
export async function pathsThroughLinks(
  store: StoreFolder | null,
  relativePath: string,
): Promise<PathsThroughLinks> {
  if (!store?.basePath || store.mountType === 'database') return {};
  const entry = await indexedEntryPathAt(store, relativePath);
  const onDisk = await diskPathOf(store, relativePath).catch((err: unknown) => {
    if (err instanceof PathOutsideBaseError) return relativePath;
    throw err;
  });
  return {
    ...(onDisk === relativePath ? {} : { diskRelativePath: onDisk }),
    ...(entry === relativePath || entry === onDisk ? {} : { entryRelativePath: entry }),
  };
}

/**
 * The upload the store keeps in the database at the place a path through a
 * linked folder leads to, or null. Nothing on disk shows it, and nothing in the
 * index is under the path as typed, so whoever asks whether that path is free
 * has to count this too ({@link findUploadHoldingPath}): a file written there is
 * indexed on the upload's own entry, and its bytes would be gone.
 */
async function findUploadBehindLink(
  store: PlacedStore,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  if (store.mountType === 'database') return null;
  const indexedAt = await indexedEntryPathAt(store, relativePath);
  if (sameStorePath(indexedAt, relativePath)) return null;
  const own = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(store.id, indexedAt));
  if (own?.source !== 'database') return null;
  logger.debug('A path through a linked folder leads to an upload kept in the database', {
    mountPointId: store.id, linkId: own.id, relativePath, indexedAt: own.relativePath,
  });
  return own;
}

/**
 * The upload a folder-backed store keeps in the database at a path: filed under
 * the path as typed or, when that runs through a linked folder, under the
 * upload's own ({@link findUploadBehindLink}). Null when there is none, or the
 * store is not folder-backed. Nothing on disk shows such a file, so a read that
 * found no file on disk asks this.
 */
export async function findHeldUpload(
  store: PlacedStore,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  if (store.mountType === 'database') return null;
  const typed = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(store.id, relativePath));
  return typed?.source === 'database' ? typed : findUploadBehindLink(store, relativePath, repos);
}

/**
 * The upload kept in the database whose path is `relativePath` to a disk that
 * ignores letter case and Unicode form (`foldDiskPath`) and not to the index,
 * which folds ASCII letters only. Nothing on disk shows the upload, so the disk
 * cannot be asked how its name is spelled. Null for an ASCII path, without
 * reading the store's links: the index finds an upload there by itself.
 */
async function findUploadSpelledOtherwise(
  relativePath: string,
  linksOfStore: () => Promise<DocMountFileLinkWithContent[]>,
  exceptLinkId?: string,
): Promise<DocMountFileLinkWithContent | null> {
  if (isAsciiName(relativePath)) return null;
  const folded = foldDiskPath(relativePath);
  return (await linksOfStore()).find((link) => link.source === 'database' && link.id !== exceptLinkId
    && !sameStorePath(link.relativePath, relativePath)
    && foldDiskPath(link.relativePath) === folded) ?? null;
}

/**
 * The upload that a new file at a path would take the place of: the one there
 * ({@link findHeldUpload}), or one whose accented name is the same to a disk
 * that ignores letter case and Unicode form (`Café.webp` for `CAFÉ.webp`): on
 * such a disk every read of the upload would then find the new file. For the
 * question whether a path is free, and only for that: a read, a move or a delete
 * must not act on a file of another name. On a disk that tells the two names
 * apart the path counts as taken too, as the index's own fold has it there for
 * `Harbor.webp` and `HARBOR.webp`. `exceptLinkId` is an upload that is itself
 * about to move there.
 */
export async function findUploadHoldingPath(
  store: PlacedStore,
  relativePath: string,
  { exceptLinkId }: { exceptLinkId?: string } = {},
): Promise<DocMountFileLinkWithContent | null> {
  if (store.mountType === 'database') return null;
  const { docMountFileLinks } = getRepositories();
  const held = await findHeldUpload(store, relativePath);
  if (held && held.id !== exceptLinkId) return held;
  if (isAsciiName(relativePath)) return null;
  const respelled = await findUploadSpelledOtherwise(
    await indexedEntryPathAt(store, relativePath), () => withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointId(store.id)), exceptLinkId);
  if (respelled) {
    logger.debug('An upload kept in the database holds a path in another spelling', {
      mountPointId: store.id, linkId: respelled.id, relativePath, upload: respelled.relativePath,
    });
  }
  return respelled;
}

/**
 * Whether the file of a folder-backed store that an index entry names is an
 * upload whose bytes are in the database, with nothing on disk to index. A file
 * that has just been written over one is on disk, though its entry says
 * `database` until it is indexed.
 */
export async function isUploadWithoutFile(mountPointId: string, relativePath: string, absolutePath: string): Promise<boolean> {
  if (absolutePath !== '' && await fs.stat(absolutePath).then(() => true, () => false)) return false;
  return (await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath)))?.source === 'database';
}

/**
 * Whether nothing is at an entry's path in a store's folder. Not when the disk
 * cannot say, or is not asked (a store that is out of sight). Every file is gone when the folder itself is, so a caller that goes
 * by the answer for good asks for the folder as well (`checkBasePathAvailability`).
 */
export async function isGoneFromDisk(store: PlacedStore, relativePath: string): Promise<boolean> {
  if (!storeMayBeRead(store)) return false;
  try {
    await fs.stat(await resolveInside(store.basePath, relativePath, { realpath: true }));
    return false;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return true;
    logger.debug('An indexed file could not be looked at; it does not count as gone', {
      mountPointId: store.id, relativePath, error: getErrorMessage(err),
    });
    return false;
  }
}

/** The names of the symbolic links directly in a folder of a store; none when the folder cannot be read. */
export async function linksIn(store: StoreFolder, folder: string): Promise<string[]> {
  if (!storeMayBeRead(store)) return [];
  try {
    const { absolutePath } = await resolveInsideDetailed(store.basePath, folder, { realpath: true });
    return (await fs.readdir(absolutePath, { withFileTypes: true })).filter((entry) => entry.isSymbolicLink()).map((entry) => entry.name);
  } catch (err) {
    logger.debug('No folder to look for symbolic links in', { folder, error: getErrorMessage(err) });
    return [];
  }
}

/**
 * The upload filed at a path whose folder has since become a link, so that the
 * path leads on disk to another entry than the upload's. A file there has its own
 * index entry, and the two must never be taken for one: what moves, copies or
 * deletes the upload acts on its row alone. Null for any other path. A failed read
 * of the index throws, or the other file would be taken for the one meant.
 */
export async function findUploadApartFromDisk(
  store: PlacedStore,
  relativePath: string,
): Promise<DocMountFileLinkWithContent | null> {
  if (store.mountType === 'database') return null;
  const typed = await withStrictRepositoryFailures(
    () => getRepositories().docMountFileLinks.findByMountPointAndPath(store.id, relativePath));
  if (typed?.source !== 'database') return null;
  const onDisk = await indexedEntryPathAt(store, relativePath);
  if (sameStorePath(onDisk, relativePath)) return null;
  logger.debug('An upload is filed at a path that leads to another entry on disk', {
    mountPointId: store.id, linkId: typed.id, relativePath, onDisk,
  });
  return typed;
}

/**
 * The upload whose path a file on disk with other bytes has too: another program
 * put it there, and both are kept (S9.P2). The path shows the file, and the index
 * entry at it is the upload's. So whatever moves, copies, links or deletes the file
 * by its path goes on without that entry, or it would take the upload along. A file
 * that cannot be read to compare them, or that is only in the cloud, counts as
 * another one: the upload may be the only copy.
 *
 * Null where there is no upload or no file, where the two have the same bytes (the
 * entry then stands for both), and where the path leads elsewhere on disk
 * ({@link findUploadApartFromDisk}) or nowhere in the store. A failed read of the
 * index throws: to a delete, "no upload" is leave to remove the entry with the file.
 */
export async function findUploadBesideFile(
  store: PlacedStore,
  relativePath: string,
): Promise<DocMountFileLinkWithContent | null> {
  if (store.mountType === 'database') return null;
  const upload = await withStrictRepositoryFailures(
    () => getRepositories().docMountFileLinks.findByMountPointAndPath(store.id, relativePath));
  if (upload?.source !== 'database' || (await findUploadApartFromDisk(store, relativePath))) return null;
  const beside = await hasOtherBytesOnDisk(store, relativePath, upload);
  if (beside) {
    logger.debug('A file on disk has the path of an upload kept in the database, and other bytes', {
      mountPointId: store.id, linkId: upload.id, relativePath,
    });
  }
  return beside ? upload : null;
}

async function hasOtherBytesOnDisk(
  store: StoreFolder,
  relativePath: string,
  { sha256, fileSizeBytes }: Pick<DocMountFileLinkWithContent, 'sha256' | 'fileSizeBytes'>,
): Promise<boolean> {
  if (!storeMayBeRead(store)) return false;
  try {
    const { realPath } = await resolveInsideDetailed(store.basePath, relativePath, { realpath: true });
    const stat = await fs.stat(realPath);
    if (!stat.isFile()) return false;
    if (stat.size !== fileSizeBytes || isEvictedCloudPlaceholder(stat)) return true;
    return sha256OfBuffer(await fs.readFile(realPath)) !== sha256;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (leadsNowhere(err) || code === 'ENOENT' || code === 'ENOTDIR') return false;
    logger.debug('A file at the path of an upload could not be read; it counts as another file', { relativePath, error: getErrorMessage(err) });
    return true;
  }
}

/**
 * The upload that a file just written on disk hides: its accented name is
 * another spelling of the file's, and on this disk the two are one file. Null
 * where the disk keeps the two names apart, since both files can then be read.
 */
export async function findUploadHiddenBy(
  store: PlacedStore,
  written: Pick<IndexedPlace, 'relativePath' | 'absolutePath'>,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  if (!storeMayBeRead(store)) return null;
  const upload = await findUploadSpelledOtherwise(
    written.relativePath, () => withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointId(store.id)));
  if (!upload) return null;
  const identity = (absolutePath: string) => fs.stat(absolutePath, { bigint: true }).catch(() => null);
  const [there, file] = await Promise.all([identity(path.join(store.basePath, upload.relativePath)), identity(written.absolutePath)]);
  return there && file && there.dev === file.dev && there.ino === file.ino ? upload : null;
}

/**
 * What becomes of an upload when Quilltap writes over a path: `none` is there,
 * it is `kept`, or it is `replaced`.
 */
export type UploadUnderWrite = 'none' | 'kept' | 'replaced';

/**
 * What a write by Quilltap to a path does to an upload there, asked before the
 * bytes are written. The path showed the caller one file, and that is the one the
 * write replaces. With a file on disk with other bytes there, it is that file, and
 * the upload is `kept` ({@link findUploadBesideFile}). It is the upload, `replaced`,
 * where nothing is on disk or a file with the same bytes. Only that answer is leave
 * to give the upload's entry to the new file: after `none`, an upload that the
 * index has once the file is written came meanwhile, and nobody asked to replace it.
 *
 * Asked of the place the file will be indexed at: through a linked folder always,
 * and through a link at the end when the write goes through it (`followsLink`)
 * and does not put a new file in its place. An upload under an accented name that
 * the disk takes for this one counts too ({@link findUploadHiddenBy}); with
 * nothing on disk to ask, its spelling is enough.
 *
 * @throws a failed read of the index, since `none` or `replaced` would then be a guess
 */
export async function uploadUnderWrite(
  store: PlacedStore,
  relativePath: string,
  { followsLink }: { followsLink: boolean },
): Promise<UploadUnderWrite> {
  if (store.mountType === 'database') return 'none';
  return withStrictRepositoryFailures(async () => {
    const { docMountFileLinks } = getRepositories();
    const place = followsLink
      ? (await pathsThroughLinks(store, relativePath)).diskRelativePath ?? relativePath
      : await indexedEntryPathAt(store, relativePath);
    const absolutePath = path.join(store.basePath, place);
    const own = await docMountFileLinks.findByMountPointAndPath(store.id, place);
    // An entry that is a file's own is the one the new file takes over.
    if (own && own.source !== 'database') return 'none';
    const upload = own
      ?? ((storeMayBeRead(store) && await fs.stat(absolutePath).then(() => true, () => false))
        ? await findUploadHiddenBy(store, { relativePath: place, absolutePath })
        : await findUploadSpelledOtherwise(place, () => docMountFileLinks.findByMountPointId(store.id)));
    if (!upload) return 'none';
    const answer = (await hasOtherBytesOnDisk(store, place, upload)) ? 'kept' : 'replaced';
    logger.debug('A write goes to the path of an upload kept in the database', {
      mountPointId: store.id, linkId: upload.id, relativePath, place, upload: upload.relativePath, answer,
    });
    return answer;
  });
}

/**
 * The index entry of the file at a path, for a move, a copy or a delete that
 * names the file by it. In a folder-backed store a file named through a linked
 * folder, or in a spelling only the disk takes, has its entry under its own path
 * (#1135), and that one comes before an entry an earlier version left at the
 * path as typed. A symbolic link at the
 * end is not followed, since such an operation is on the link. An upload the
 * store keeps in the database is found only under the path as typed: a caller
 * that has not looked on disk asks {@link findFileEntry}.
 */
export async function findIndexedEntry(
  store: PlacedStore,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  const typed = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(store.id, relativePath));
  if (store.mountType === 'database' || typed?.source === 'database') return typed;
  const indexedAt = await indexedEntryPathAt(store, relativePath);
  if (sameStorePath(indexedAt, relativePath)) return typed;
  const own = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(store.id, indexedAt));
  if (!own || own.source === 'database') return typed;
  logger.debug('Found the entry of a file named through a linked folder', {
    mountPointId: store.id, linkId: own.id, relativePath, indexedAt: own.relativePath,
  });
  return own;
}

/**
 * {@link findIndexedEntry}, and where a path through a linked folder leads to no
 * file on disk, the upload the store keeps in the database there
 * ({@link findUploadBehindLink}). A file on disk at the path comes first. The
 * caller goes on with the entry's own `relativePath`.
 */
export async function findFileEntry(
  store: PlacedStore,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  const entry = await findIndexedEntry(store, relativePath, repos);
  if (store.mountType === 'database' || entry?.source === 'database') return entry;
  const upload = await findUploadBehindLink(store, relativePath, repos);
  if (!upload) return entry;
  try {
    // The upload's path is where the path as typed leads, so one look answers for both.
    const { absolutePath } = await resolveInsideDetailed(store.basePath, upload.relativePath, { realpath: true });
    return (await fs.stat(absolutePath).then(() => true, () => false)) ? entry : upload;
  } catch (err) {
    // A link there that leaves the store, or leads to itself, is no file on disk.
    if (!leadsNowhere(err)) throw err;
    logger.debug('A link at the path of an upload leads to no file of the store; the upload answers', {
      mountPointId: store.id, linkId: upload.id, relativePath,
    });
    return upload;
  }
}

/**
 * Refuse to make a folder at, or put anything below, the path of an upload a
 * folder-backed store keeps in the database: a directory there would hide the
 * upload from every read. The disk refuses the same below a file it holds
 * (`isPathHeld`), but shows no upload. Each path given is one that is, or is to
 * become, a folder; pass the path as typed and the one the index holds it under.
 *
 * A name with an accented letter is also compared as a disk that ignores letter
 * case and Unicode form does (`foldDiskPath`): the index folds ASCII letters
 * only, and no upload is on disk to ask which spelling it has. On a disk that
 * tells the two names apart this refuses a folder it need not, as the index's
 * own fold does there for `Harbor.webp` and `HARBOR.webp`.
 *
 * @throws FileOpError `INVALID_PATH`
 */
export async function assertNoUploadAlong(
  store: Pick<DocMountPoint, 'id' | 'mountType'>,
  ...folderPaths: string[]
): Promise<void> {
  if (store.mountType === 'database') return;
  const { docMountFileLinks } = getRepositories();
  const asked = new Set<string>();
  let links: Promise<DocMountFileLinkWithContent[]> | null = null;
  const linksOfStore = () => (links ??= withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointId(store.id)));
  for (const folderPath of folderPaths) {
    for (let at = folderPath; at !== '' && at !== '.' && !asked.has(at); at = path.posix.dirname(at)) {
      asked.add(at);
      const found = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(store.id, at));
      const link = found?.source === 'database' ? found : await findUploadSpelledOtherwise(at, linksOfStore);
      if (!link) continue;
      logger.debug('A destination is at or below an upload kept in the database', { mountPointId: store.id, folderPath, uploadLinkId: link.id });
      throw new FileOpError(
        `The destination cannot be made: ${path.posix.basename(link.relativePath)}, which is part of its path, is an uploaded file, not a folder.`,
        'INVALID_PATH',
      );
    }
  }
}

/**
 * {@link assertNoUploadAlong} for a file about to be put at a path: asked of the
 * folders above it, as typed and where they really are, before any of them is
 * made (#1144). A file that is already on disk at the path has its folder, so
 * writing over it hides nothing more and is let through.
 *
 * @throws FileOpError `INVALID_PATH`
 * @throws PathOutsideBaseError when the path leaves the store
 */
export async function assertNoUploadAbove(
  store: PlacedStore,
  relativePath: string,
): Promise<void> {
  if (store.mountType === 'database' || !store.basePath) return;
  if (!storeMayBeRead(store)) return assertNoUploadAlong(store, path.posix.dirname(relativePath));
  const { realBase, realPath } = await resolveInsideDetailed(store.basePath, relativePath, { realpath: true });
  if (await fs.stat(realPath).then(() => true, () => false)) return;
  await assertNoUploadAlong(store, path.posix.dirname(relativePath), path.posix.dirname(relativeTo(realBase, realPath)));
}
