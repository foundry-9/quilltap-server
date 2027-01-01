/**
 * What a listing or a search of files on disk could not read. "Could not read" is
 * never "nothing there": a folder or a file that fails costs itself, the walk goes
 * on, and the answer names it ({@link UnreadPlace}). Only the disk saying that
 * nothing is at a path (`isNothingThere`) is left out without a word.
 *
 * @module tools/handlers/doc-edit/unread-places
 */

import { PathResolutionError } from '@/lib/doc-edit/path-resolver';
import { getErrorMessage } from '@/lib/error-utils';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { assertStoreFolderReachable } from '@/lib/mount-index/resolve-fs-absolute';
import { unreadStoresNote, type UnreadPlace } from '@/lib/mount-index/unread-stores';
import { isNothingThere, logger } from './shared';

type NotDone = 'searched' | 'listed';

/** What the files that are in no store are called: a project's directory from before it had one. */
const PROJECT_FILES = 'the project\'s files';
const PROJECT_STORE = 'the project\'s own document store';

/** Places an answer names before it counts the rest. */
const PLACES_NAMED = 10;

function describePlace({ storeName, at, reason }: UnreadPlace): string {
  const store = storeName === PROJECT_FILES ? storeName : `"${storeName}"`;
  if (at === '') {
    const whole = storeName === PROJECT_FILES ? storeName : `the document store ${store}`;
    return reason === 'store-unreachable' ? `${whole} (its folder cannot be reached)` : whole;
  }
  if (reason === 'folder-unreadable') return `the contents of the folder "${at}" in ${store}`;
  return `"${at}" in ${store}${reason === 'links-in-a-circle' ? ' (a symbolic link that goes round in a circle)' : ''}`;
}

/** Whether the caller may know of a file, or of a folder, at a path. */
export type MayBeTold = (relativePath: string, kind: 'file' | 'folder') => boolean;

/** The same for a place of which it is not known what is there. */
export const mayBeToldOfEither = (mayBeTold: MayBeTold, relativePath: string): boolean =>
  mayBeTold(relativePath, 'folder') && mayBeTold(relativePath, 'file');

/** Whether the system refuses to let a name be looked at. That is the doing of the folder it is in, for every name there. */
function isDenied(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'EACCES' || code === 'EPERM';
}

/** The disk under one store, or under a project's legacy directory, as one listing or search reads it. */
export interface DiskLook {
  /**
   * Take note of a failure at a path. `mayBeTold` is whether the caller may know of
   * the place: one it may not is counted in the log and not named. What is in a
   * folder that is named already is not named again.
   */
  note(at: string, reason: 'folder-unreadable' | 'file-unreadable' | 'links-in-a-circle', error: unknown, mayBeTold: boolean): void;
  /**
   * Look at the place where a walk starts, by way of the folders above it. Null, with
   * a {@link note} where it is due, when it cannot be looked at. The note names the
   * first place on the way that failed, and a folder that may not be entered instead
   * of what was asked for in it: the answer is then the same for a file that is
   * closed to the caller, for an open one and for one that is not there.
   */
  startOf<Found>(lookAt: (relativePath: string) => Promise<Found>, at: string, mayBeTold: MayBeTold): Promise<Found | null>;
  /** What the disk answers is in a folder; empty, with a {@link note} where it is due, when it cannot be read. */
  entriesOf<Entry>(reading: Promise<Entry[]>, at: string, mayBeTold: boolean): Promise<Entry[]>;
  /**
   * Asked after the walk, whether the store was there all along. A drive that goes
   * meanwhile makes what is left look gone, or unreadable piece by piece.
   *
   * @throws the sentence of the store, when it is the one that was asked for
   */
  wasThere(): Promise<boolean>;
}

/** The places that one call of a tool could not read, and what it says of them. */
export class UnreadPlaces {
  private places: UnreadPlace[] = [];
  private notNamed = 0;
  /** Ids of the stores in reach whose row could not be read. */
  private stores: readonly string[] = [];
  private projectStore = false;

  constructor(private readonly tool: 'doc_grep' | 'doc_list_files', private readonly notDone: NotDone) {}

  /** The stores in reach whose row could not be read, by id. */
  storesNotRead(ids: readonly string[]): void {
    this.stores = ids;
  }

  /** The project's own store could not be looked up. */
  projectStoreNotRead(): void {
    this.projectStore = true;
  }

  /**
   * Look at a folder-backed store. Null when its folder cannot be reached, which is
   * noted; `askedFor` is whether the call was about this store alone, and then it is
   * a failure, for there is no other answer to give.
   *
   * @throws FileOpError('CONFLICT') with the store's sentence
   */
  async lookAtStore(store: { id: string; name: string; basePath: string }, askedFor: boolean): Promise<DiskLook | null> {
    return (await this.isReachable(store, askedFor)) ? this.look(store.name, store, askedFor) : null;
  }

  /** Look at the directory of a project that has no store. That it is not there says only that it holds nothing. */
  lookAtProjectFiles(): DiskLook {
    return this.look(PROJECT_FILES, null, false);
  }

  private async isReachable(store: { id: string; name: string; basePath: string }, askedFor: boolean): Promise<boolean> {
    try {
      await assertStoreFolderReachable(store, '', `${this.tool}: the folder of a store cannot be reached, so it is not taken for an empty one`);
      return true;
    } catch (error) {
      if (askedFor || !(error instanceof FileOpError)) throw error;
      this.places.push({ storeName: store.name, at: '', reason: 'store-unreachable' });
      return false;
    }
  }

  private look(storeName: string, store: { id: string; name: string; basePath: string } | null, askedFor: boolean): DiskLook {
    /** Any call to the disk that did not answer with a file or a folder. */
    let missed = false;
    let rootUnread = false;
    const foldersUnread = new Set<string>();
    const own = new Set<UnreadPlace>();

    const note: DiskLook['note'] = (at, reason, error, mayBeTold) => {
      missed = true;
      if (isNothingThere(error)) return;
      logger.debug(`${this.tool}: a place on disk could not be read`, { mountPointId: store?.id, at, reason, mayBeTold, error: getErrorMessage(error) });
      if (at === '') rootUnread = true;
      else if (!mayBeTold) {
        this.notNamed += 1;
        return;
      }
      const above = at.split('/').slice(0, -1);
      if (above.some((_, i) => foldersUnread.has(above.slice(0, i + 1).join('/')))) return;
      if (reason === 'folder-unreadable') foldersUnread.add(at);
      const place: UnreadPlace = { storeName, at, reason: at === '' ? 'store-unreadable' : reason };
      own.add(place);
      this.places.push(place);
    };

    return {
      note,
      startOf: async (lookAt, at, mayBeTold) => {
        const names = at.split('/');
        for (let depth = 1; ; depth += 1) {
          const here = names.slice(0, depth).join('/');
          try {
            const found = await lookAt(here);
            if (depth === names.length) return found;
          } catch (error) {
            const above = names.slice(0, depth - 1).join('/');
            if (isDenied(error)) note(above, 'folder-unreadable', error, mayBeTold(above, 'folder'));
            else if (depth < names.length) note(here, 'folder-unreadable', error, mayBeTold(here, 'folder'));
            else note(here, 'file-unreadable', error, mayBeToldOfEither(mayBeTold, here));
            return null;
          }
        }
      },
      entriesOf: async (reading, at, mayBeTold) => {
        try {
          return await reading;
        } catch (error) {
          note(at, 'folder-unreadable', error, mayBeTold);
          return [];
        }
      },
      wasThere: async () => {
        if (!missed || !store) return true;
        if (!(await this.isReachable(store, askedFor))) {
          this.places = this.places.filter((place) => !own.has(place));
          return false;
        }
        if (rootUnread && askedFor) {
          throw new PathResolutionError(`The folder of the document store "${storeName}" could not be read; nothing was ${this.notDone}.`, 'STORE_UNAVAILABLE');
        }
        return !rootUnread;
      },
    };
  }

  /** All of them, for the structured answer; undefined when everything was read. */
  result(): UnreadPlace[] | undefined {
    const all: UnreadPlace[] = [
      ...this.stores.map((id) => ({ storeName: id, at: '', reason: 'store-unreadable' as const })),
      // Among the stores in reach already, when one of those could not be read.
      ...(this.projectStore && this.stores.length === 0 ? [{ storeName: PROJECT_STORE, at: '', reason: 'store-unreadable' as const }] : []),
      ...this.places,
    ];
    if (all.length > 0 || this.notNamed > 0) {
      logger.warn(`${this.tool}: not everything could be read`, { unread: all.length, notNamed: this.notNamed, first: all.slice(0, PLACES_NAMED) });
    }
    return all.length > 0 ? all : undefined;
  }

  /** What the answer says of them at its end; empty when everything was read. */
  note(): string {
    const more = this.places.length - PLACES_NAMED;
    const lines = [
      unreadStoresNote(this.stores),
      this.projectStore && this.stores.length === 0 ? `(The project's own document store could not be looked up, so what it holds may be missing here.)` : '',
      this.places.length > 0
        ? `Could not be read, so not ${this.notDone}: ${this.places.slice(0, PLACES_NAMED).map(describePlace).join('; ')}${more > 0 ? `; and ${more} more` : ''}.`
        : '',
    ].filter(Boolean);
    return lines.length > 0 ? `\n${lines.join('\n')}` : '';
  }
}
