/**
 * Where a bundle's files and folders go in a database-backed store when one path
 * would be a file and a folder at once: in the bundle, which an earlier version
 * could make so, or in the store it is brought into. The store refuses such a
 * pair (`assertRoomInStore`, `lib/mount-index/folder-paths.ts`), and an import
 * loses nothing over it: the second to arrive takes the next free name, and the
 * person is told. A folder that has to give way takes what it holds along.
 *
 * The rule is asked of sets, read once for each store, and not of the store for
 * each file: a bundle can bring thousands.
 */

import path from 'path';
import { logger } from '@/lib/logger';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { findInTheWay } from '@/lib/mount-index/folder-paths';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { getRepositories } from '@/lib/repositories/factory';

const moduleLogger = logger.child({ module: 'import:bundled-path-room' });

/** A path and every folder above it. Of a path as the bundle gives it too, whatever it looks like. */
function withFoldersAbove(relativePath: string): string[] {
  const segments = relativePath.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');
  return segments.map((_, depth) => segments.slice(0, depth + 1).join('/'));
}

/** What a document store holds before an import writes into it, keyed by folded path. */
export interface HeldContents {
  inDatabase: boolean;
  files: ReadonlyMap<string, string>;
  folders: ReadonlyMap<string, string>;
}

/**
 * Read a store's row, links and folders once, before anything is written into
 * it. Null when the store has no row. Strict: a read that fails throws, and is
 * never taken for an empty store.
 */
export async function readHeldContents(mountPointId: string): Promise<HeldContents | null> {
  const { docMountPoints, docMountFileLinks, docMountFolders } = getRepositories();
  // Strict: a store that could not be read is not an empty one.
  return withStrictRepositoryFailures(async () => {
    const store = await docMountPoints.findById(mountPointId);
    if (!store) return null;
    const files = new Map((await docMountFileLinks.findByMountPointId(mountPointId)).map((link) => [foldStorePath(link.relativePath), link.id]));
    const folders = new Map((await docMountFolders.findByMountPointId(mountPointId)).map((folder) => [foldStorePath(folder.path), folder.id]));
    moduleLogger.debug('Read what a store holds before an import into it', {
      mountPointId, inDatabase: store.mountType === 'database', files: files.size, folders: folders.size,
    });
    return { inDatabase: store.mountType === 'database', files, folders };
  });
}

export class BundledPathRoom {
  /** Folders of the bundle that were given another name, by their folded path. */
  private readonly renamed = new Map<string, string>();

  private constructor(
    private readonly mountPointId: string,
    private readonly files: Set<string>,
    private readonly folders: Set<string>,
    /** Every path the bundle uses in the store, so that no free name is one that is yet to come. */
    private readonly toCome: Set<string>,
    private readonly warnings: string[],
  ) {}

  /**
   * For one store and what the bundle brings into it. Null for a folder-backed
   * store, where the disk keeps the rule.
   */
  static async of(
    mountPointId: string,
    bundledPaths: Iterable<unknown>,
    warnings: string[],
    held?: HeldContents | null,
  ): Promise<BundledPathRoom | null> {
    const current = held === undefined ? await readHeldContents(mountPointId) : held;
    if (!current || !current.inDatabase) return null;
    const files = new Set(current.files.keys());
    const folders = new Set(current.folders.keys());
    const toCome = new Set<string>();
    for (const bundled of bundledPaths) {
      if (typeof bundled === 'string') for (const at of withFoldersAbove(foldStorePath(bundled))) toCome.add(at);
    }
    return new BundledPathRoom(mountPointId, files, folders, toCome, warnings);
  }

  /**
   * The path at which a file or a folder of the bundle is stored: its own unless
   * there is no room for it. A file the store has at the path is written over, as
   * it was before.
   *
   * @throws when a disguise would leave `Disguises/`, where nothing would keep it
   *   from the characters any more
   */
  async settle(bundled: string, as: 'file' | 'folder'): Promise<string> {
    let at = this.inRenamedFolder(bundled, as);
    for (;;) {
      if ((as === 'file' ? this.files : this.folders).has(foldStorePath(at))) break;
      const inTheWay = await findInTheWay(at, as, {
        file: (p) => this.files.has(foldStorePath(p)),
        folder: (p) => this.folders.has(foldStorePath(p)),
      });
      if (!inTheWay) break;
      const free = this.nextFree(inTheWay.path);
      const moves = { from: inTheWay.path, to: free, reason: inTheWay.reason };
      if (isUnderDisguisesFolder(at) && !isUnderDisguisesFolder(free + at.slice(inTheWay.path.length))) {
        throw new Error(`"${inTheWay.path}" is a file in the store, and a disguise is kept from the characters only in the folder of that name`);
      }
      if (inTheWay.reason === 'folder-there') {
        this.warnings.push(`"${inTheWay.path}" is a folder in the store, so the file of that name was imported as "${free}".`);
      } else {
        this.renamed.set(foldStorePath(inTheWay.path), free);
        this.warnings.push(`"${inTheWay.path}" is a file in the store, so the folder of that name was imported as "${free}".`);
      }
      moduleLogger.warn('One path of an import would be a file and a folder; the second took another name', { mountPointId: this.mountPointId, ...moves });
      at = free + at.slice(inTheWay.path.length);
    }
    return at;
  }

  /** The store has taken it. The folders above a file are made with it. */
  took(relativePath: string, as: 'file' | 'folder'): void {
    if (as === 'file') this.files.add(foldStorePath(relativePath));
    else this.folders.add(foldStorePath(relativePath));
    for (const folder of withFoldersAbove(path.posix.dirname(relativePath))) this.folders.add(foldStorePath(folder));
  }

  private inRenamedFolder(bundled: string, as: 'file' | 'folder'): string {
    let at = bundled;
    for (let depth = 1; ; depth += 1) {
      const segments = at.split('/');
      if (depth > segments.length || (as === 'file' && depth === segments.length)) return at;
      const folder = segments.slice(0, depth).join('/');
      const to = this.renamed.get(foldStorePath(folder));
      if (to !== undefined) at = to + at.slice(folder.length);
    }
  }

  private nextFree(taken: string): string {
    const extension = path.posix.extname(taken);
    const stem = taken.slice(0, taken.length - extension.length);
    for (let n = 2; ; n += 1) {
      const candidate = `${stem} (${n})${extension}`;
      const key = foldStorePath(candidate);
      if (!this.files.has(key) && !this.folders.has(key) && !this.toCome.has(key)) return candidate;
    }
  }
}
