/**
 * What an answer says of the document stores, and the places in them, that it
 * could not read.
 *
 * @module mount-index/unread-stores
 */

/** A place that a listing or a search could not read, so that what is in it is missing from the answer. */
export interface UnreadPlace {
  /** The store's name; its id, when the row that has the name could not be read. */
  storeName: string;
  /** The path in the store; `''` for the whole store. */
  at: string;
  reason: 'store-unreachable' | 'store-unreadable' | 'folder-unreadable' | 'file-unreadable' | 'links-in-a-circle';
}

/**
 * The stores in reach that could not be read: empty when there are none, else one
 * line to put at the end of an answer. The id is all there is to name such a store
 * by, because its name is in the row that could not be read.
 */
export function unreadStoresNote(unread: readonly string[]): string {
  if (unread.length === 0) return '';
  const one = unread.length === 1;
  const ids = unread.slice(0, 5).join(', ') + (unread.length > 5 ? ', and others' : '');
  return `(${unread.length} document store${one ? '' : 's'} could not be read, so what ${one ? 'it holds' : 'they hold'} is not in this answer: ${ids}.)`;
}

/** The same, for a list drawn from the tiers of a pool, where the caller has only their number. */
export function unreadPlacesNote(count: number | undefined, holds: string): string {
  if (!count) return '';
  return count === 1
    ? `(One place within your reach could not be read, so any ${holds} it holds are missing here.)`
    : `(${count} places within your reach could not be read, so any ${holds} they hold are missing here.)`;
}
