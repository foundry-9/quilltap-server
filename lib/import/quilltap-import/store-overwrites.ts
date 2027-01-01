/**
 * The document stores an import overwrites: each is built anew beside the old
 * one, and swapped in once everything the file holds of it has been written
 * (refactor 5.1, S11.P8).
 *
 * A write that fails stops that store's overwrite: what was built goes, the
 * store here stays as it was, and the import says so. A half-filled store must
 * not take the place of a whole one. Only a path that cannot be stored is left
 * out with a warning, as in an import of a new store.
 *
 * @module import/quilltap-import/store-overwrites
 */

import type { StoreSettings } from '@/lib/database/repositories/doc-mount-points.repository';
import type { ExportedDocumentStore } from '@/lib/export/types';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { forgetRemovalsOwedBy } from '@/lib/file-storage/removals-owed';
import { beginStoreBuild, dropStoreBuild, forgetStoreBuild } from '@/lib/mount-index/store-builds';
import { isStoreThere, readStoreToOverwrite, StoreSwapRefusedError, swapStoreContents, type SwapRefusal } from '@/lib/mount-index/swap-store';
import { foldStoreName } from '@/lib/mount-index/store-names';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { DocumentStoreImportCounts, IdMappingState } from './types';

const moduleLogger = logger.child({ module: 'import:store-overwrites' });

const REFUSED: Record<SwapRefusal, string> = {
  conversion: 'is being converted, so it was left as it is. Import the file again when the conversion has finished.',
  frozen: 'is frozen, so it was left as it is. To replace it, unfreeze it in the Scriptorium and import the file again.',
  archived: 'belongs to an archived character, so it was left as it is. To replace it, rehydrate the character and import the file again.',
  scan: 'is being scanned, so it was left as it is. Import the file again when the scan has finished.',
  changed: 'was changed while the import ran, so it was left as it is. Import the file again to replace it.',
  gone: 'was deleted while the import ran, so nothing was imported into it.',
};

/** What an import has stored, each thing once: a file can list a store, and so all it holds, more than once. */
type Stored = Record<'mountPoints' | 'folders' | 'documents' | 'blobs', Set<string>>;

const nothingStored = (): Stored => ({ mountPoints: new Set(), folders: new Set(), documents: new Set(), blobs: new Set() });

interface Build {
  /** The store in the file. An import freezes no store that is here: its switch is not taken over, only spoken of. */
  readonly source: Pick<ExportedDocumentStore, 'id' | 'name'> & Partial<Pick<ExportedDocumentStore, 'enabled'>>;
  /** The store here that is overwritten. */
  readonly here: Pick<DocMountPoint, 'id' | 'name'>;
  settings: StoreSettings;
  /** What the store here held when the build began. */
  readonly readAs: string;
  readonly stored: Stored;
  linkMeta: number;
  /** The file's link ids, in `idMaps.storedFiles` for the links that were built. */
  readonly sourceLinkIds: Set<string>;
  /** How many of the file's records of this store were written, or left out for their path. */
  handled: number;
}

/**
 * **A store that is left alone is never swapped**, and neither is one whose new
 * contents are not all there. Everything that leaves a store alone drops its
 * build as well (`StoreOverwrites.leave`); this is asked besides, just before
 * the swap, so that a build which slipped through costs nobody a file.
 */
export function mayBeSwapped(
  build: { here: { id: string }; handled: number },
  promised: number,
  leftAlone: ReadonlySet<string> | undefined,
): boolean {
  return !leftAlone?.has(build.here.id) && build.handled === promised;
}

/** By its name here, and by the one in the file when that is another. */
function named({ source, here }: Pick<Build, 'source' | 'here'>): string {
  return foldStoreName(source.name) === foldStoreName(here.name)
    ? `Document store "${here.name}"`
    : `Document store "${here.name}" ("${source.name}" in the file)`;
}

/** What is said of a store here that was replaced by one that was frozen where the file was made. */
export function keptOpenWarning(store: string): string {
  return `${store} was frozen where it was exported. An import does not freeze a store that is already here, so it was replaced and is not frozen. Freeze it in the Scriptorium if you want that.`;
}

/** The driver's codes for a value that a column does not take. */
const REFUSED_VALUE = ['SQLITE_CONSTRAINT_NOTNULL', 'SQLITE_CONSTRAINT_CHECK', 'SQLITE_CONSTRAINT_DATATYPE', 'SQLITE_MISMATCH'];

/**
 * What the person is told of a record that could not be written. One that lacks
 * a value, or holds one of another kind, fails in Node or in SQLite, whose words
 * are for the log.
 */
export function recordFailureText(error: unknown): string {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  const damaged = name === 'TypeError' || (typeof code === 'string' && REFUSED_VALUE.includes(code));
  return damaged ? 'the record is damaged or incomplete in the file' : publicErrorMessage(error);
}

export class StoreOverwrites {
  /** By the id of the store that is being built. */
  private readonly builds = new Map<string, Build>();
  /** The built stores that will not be swapped in, and are gone. */
  private readonly dropped = new Set<string>();
  /** What was stored elsewhere than in a build, and what was swapped in. */
  private readonly stored = nothingStored();

  constructor(
    private readonly idMaps: IdMappingState,
    private readonly counts: DocumentStoreImportCounts,
    private readonly warnings: string[],
  ) {}

  /**
   * Begin to overwrite a store. Until {@link finish}, `idMaps.mountPoints` leads
   * to the store being built. One that cannot be begun is left alone
   * ({@link leaveAlone}).
   *
   * A store is built once. A file can list one twice (two characters with one
   * vault, exported together): what the second list holds goes into the same
   * build, over the first where both have a path, and its settings win.
   */
  async begin(source: Build['source'], here: DocMountPoint, settings: StoreSettings): Promise<void> {
    if (this.idMaps.storesLeftAlone?.has(here.id)) return;
    const begun = this.buildOf(here.id)?.[1];
    if (begun) {
      begun.settings = settings;
      moduleLogger.debug('A file lists a store again; it goes into the same build', { mountPointId: here.id });
      return;
    }
    try {
      const readAs = readStoreToOverwrite(here.id);
      const builtId = await beginStoreBuild(here.name);
      this.builds.set(builtId, { source, here, settings, readAs, stored: nothingStored(), linkMeta: 0, sourceLinkIds: new Set(), handled: 0 });
      this.idMaps.mountPoints.set(source.id, builtId);
      moduleLogger.debug('Building the new contents of an overwritten store', { mountPointId: here.id, builtId });
    } catch (error) {
      this.leaveAlone(source, here, error);
    }
  }

  private buildOf(mountPointId: string): [builtId: string, build: Build] | undefined {
    return [...this.builds].find(([, { here }]) => here.id === mountPointId);
  }

  /** The name that a store will have once it is swapped in; undefined for one that is not being built. */
  nameToCome(mountPointId: string): string | undefined {
    return this.buildOf(mountPointId)?.[1].settings.name;
  }

  /** The store here stays as it is, and the person is told why. */
  leaveAlone(source: Build['source'], here: Build['here'], error: unknown): void {
    this.warnOf({ source, here }, error);
    this.leave(source, here);
  }

  /**
   * The one way to leave a store alone, for whatever reason. A build of it goes,
   * with everything of the file that resolved into it, and nothing more of the
   * file is written into the store (`idMaps.storesLeftAlone`).
   *
   * What the file says of the store itself is said of the store here, unless
   * that has been deleted: nothing may come to point at a store that is gone (a
   * character keeps the vault it was made with).
   */
  private leave(source: Build['source'], here: Build['here']): void {
    const open = this.buildOf(here.id);
    if (open) {
      const [builtId, build] = open;
      for (const id of build.sourceLinkIds) this.idMaps.storedFiles.delete(id);
      this.builds.delete(builtId);
      this.dropped.add(builtId);
      dropStoreBuild(builtId);
    }
    (this.idMaps.storesLeftAlone ??= new Set()).add(here.id);
    let there = true;
    try {
      there = isStoreThere(here.id);
    } catch (error) {
      moduleLogger.warn('Could not ask whether a store is still there; it is taken to be', { mountPointId: here.id, error: getErrorMessage(error) });
    }
    if (there) this.idMaps.mountPoints.set(source.id, here.id);
    else this.idMaps.mountPoints.delete(source.id);
  }

  /** Is this a store being built? */
  has(mountPointId: string): boolean {
    return this.builds.has(mountPointId);
  }

  /** Was this a store being built, whose overwrite has stopped? */
  isStopped(mountPointId: string): boolean {
    return this.dropped.has(mountPointId);
  }

  /** Something of the file is in a store, under this id. Counted once. */
  count(mountPointId: string, kind: keyof Stored, id: string): void {
    (this.builds.get(mountPointId)?.stored ?? this.stored)[kind].add(id);
  }

  countLinkMeta(mountPointId: string, written: number): void {
    const build = this.builds.get(mountPointId);
    if (build) build.linkMeta += written;
  }

  /** A record of the file is done with: written, or left out for its path. */
  handled(mountPointId: string): void {
    const build = this.builds.get(mountPointId);
    if (build) build.handled += 1;
  }

  /** A file of the bundle has landed: `idMaps.storedFiles` leads to it. */
  landed(mountPointId: string, sourceLinkId: string, linkId: string): void {
    this.idMaps.storedFiles.set(sourceLinkId, linkId);
    this.builds.get(mountPointId)?.sourceLinkIds.add(sourceLinkId);
  }

  /** The stores being built, each with the file's ids of the links in it. */
  open(): Array<{ builtId: string; sourceLinkIds: ReadonlySet<string> }> {
    return [...this.builds].map(([builtId, { sourceLinkIds }]) => ({ builtId, sourceLinkIds }));
  }

  /**
   * A write of `what` failed. For a store being built that is the end of its
   * overwrite, and this answers true; any other store is the caller's business.
   */
  stop(mountPointId: string, what: string, error: unknown): boolean {
    const build = this.builds.get(mountPointId);
    if (!build) return this.dropped.has(mountPointId);
    moduleLogger.warn('The overwrite of a store was stopped: part of its new contents could not be written', {
      mountPointId: build.here.id, builtId: mountPointId, error: getErrorMessage(error),
    });
    this.warnings.push(
      `${named(build)} was left as it was, because its new contents could not be written (${what}: ${recordFailureText(error)}).`,
    );
    this.leave(build.source, build.here);
    return true;
  }

  /**
   * Swap in every store that was built whole, and leave the others alone.
   *
   * @param promised how many records the file holds of a store, by its id there
   */
  async finish(promised: (sourceId: string) => number): Promise<void> {
    for (const [builtId, build] of [...this.builds]) {
      if (!mayBeSwapped(build, promised(build.source.id), this.idMaps.storesLeftAlone)) {
        moduleLogger.error('A store was built that may not be swapped in; it is dropped', { mountPointId: build.here.id, builtId, handled: build.handled });
        if (this.idMaps.storesLeftAlone?.has(build.here.id)) this.leave(build.source, build.here);
        else this.leaveAlone(build.source, build.here, new Error('not everything the file holds of it was written'));
        continue;
      }
      try {
        swapStoreContents(build.here.id, builtId, build.settings, build.readAs);
      } catch (error) {
        this.leaveAlone(build.source, build.here, error);
        continue;
      }
      this.builds.delete(builtId);
      this.idMaps.mountPoints.set(build.source.id, build.here.id);
      // A store this import wrote: its items' pictures follow the bundle's ids.
      this.idMaps.writtenRows.add(build.here.id);
      this.stored.mountPoints.add(build.here.id);
      for (const kind of ['folders', 'documents', 'blobs'] as const) for (const id of build.stored[kind]) this.stored[kind].add(id);
      this.counts.linkMeta += build.linkMeta;
      if (build.source.enabled === false) this.warnings.push(keptOpenWarning(named(build)));
      await this.settle(builtId, build.here.id);
    }
  }

  /** At any end of the import: no build is left behind, and the counts are what was stored. */
  close(): void {
    for (const { source, here } of [...this.builds.values()]) this.leave(source, here);
    for (const kind of Object.keys(this.stored) as Array<keyof Stored>) this.counts[kind] = this.stored[kind].size;
  }

  /** The swap has been saved; what is left can be done again. */
  private async settle(builtId: string, mountPointId: string): Promise<void> {
    try {
      forgetStoreBuild(builtId);
      // What the file brought is not what a removal was owed for.
      forgetRemovalsOwedBy(mountPointId);
      await getRepositories().docMountPoints.refreshStats(mountPointId);
    } catch (error) {
      moduleLogger.warn('An overwritten store was swapped in, but not all of its records were brought up to date', {
        mountPointId, builtId, error: getErrorMessage(error),
      });
    }
  }

  private warnOf(store: Pick<Build, 'source' | 'here'>, error: unknown): void {
    const said = error instanceof StoreSwapRefusedError
      ? REFUSED[error.refusal]
      : `was left as it was, because its new contents could not be put in its place: ${publicErrorMessage(error)}`;
    moduleLogger.warn('Overwrite left a store alone', { mountPointId: store.here.id, error: getErrorMessage(error) });
    this.warnings.push(`${named(store)} ${said}`);
  }
}
