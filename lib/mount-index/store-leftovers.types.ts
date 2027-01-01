/**
 * What the store's page is told about the files that cut-off saves left.
 *
 * Types only, and no import from server code, so that the Angular app can name them.
 * What they describe is `store-leftovers.ts`.
 *
 * @module mount-index/store-leftovers.types
 */

/**
 * `unfinished-save`: the new text of a save that was cut off (`.qtwrite`), whole or not.
 * `earlier-text`: the text a document had before such a save (`.qtkeep`).
 */
export type LeftoverKind = 'unfinished-save' | 'earlier-text';

export interface StoreLeftover {
  /** From the store's folder, with `/`. */
  path: string;
  kind: LeftoverKind;
  sizeBytes: number;
  /** When it was last written, in whole milliseconds. */
  mtimeMs: number;
  /** The document it belongs to; null when its name was too long to say. */
  documentPath: string | null;
  /** Whether a file is at that path; null when nobody can say. */
  documentExists: boolean | null;
}

export interface StoreLeftovers {
  leftovers: StoreLeftover[];
  /** How many more were found than are described here. */
  notShown: number;
  /** Folders and files that could not be looked at: there may be more. */
  notRead: number;
  /** When the store's folder was last walked for them (ISO); null for a store that has no folder. */
  lookedAt: string | null;
}

/** One of them as the list gave it, so that another one, or a changed one, is not taken for it. */
export type LeftoverAsListed = Pick<StoreLeftover, 'path' | 'sizeBytes' | 'mtimeMs'>;

export interface LeftoverRemoved {
  mountPointId: string;
  path: string;
}

export interface LeftoverKept extends LeftoverRemoved {
  /** The path of the visible file that has its text now. */
  keptAs: string;
  /** False when that file was made and the hidden one could not be removed, so there are two. */
  leftoverRemoved: boolean;
}
