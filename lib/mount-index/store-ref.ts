/**
 * Matching a store reference to a store.
 *
 * A caller names a document store with a string: the `mount_point` of a doc
 * tool, the authority of a `qtap://` address, a CLI argument. That string is
 * the store's **name** (case-insensitive), its **id**, or a name it **used to
 * carry**. {@link matchStoreRef} is the one place that decides which store a
 * reference means; every resolver, handler and route that takes a reference
 * hands it the stores the caller may reach and gets one answer back. A second
 * copy of `name === needle || id === ref` would not know about former names,
 * and a rename would silently break whatever it guards.
 *
 * The order is fixed:
 *
 *  1. the store that holds the name now;
 *  2. the store with that id;
 *  3. the one store that used to carry the name.
 *
 * Step 3 is what keeps an address written before a rename working. It never
 * guesses: the repository strips a name from every former-names list the
 * moment a store takes it (`planFormerNames`), so a current holder always wins
 * at step 1, and should two stores still claim one former name (rows edited
 * by hand, a merge the rules have not yet repaired) the reference matches
 * neither.
 *
 * Access is not decided here. Pass the stores the caller may reach; a store
 * left out of the list cannot be matched under any of its names.
 *
 * Pure string work with no imports beyond the name fold, so it is safe in a
 * client bundle.
 *
 * @module mount-index/store-ref
 */

import { foldStoreName } from './store-names';

/** Just enough of a store to match a reference against. */
export interface StoreRefTarget {
  id: string;
  name: string;
  formerNames?: ReadonlyArray<string> | null;
}

/** How a reference matched: the current name, the id, or a former name. */
export type StoreRefVia = 'name' | 'id' | 'former-name';

export interface StoreRefMatch<T extends StoreRefTarget> {
  store: T;
  via: StoreRefVia;
}

/**
 * The store `ref` means among `stores`, and how it matched, or null when it
 * names none of them (or names more than one by a former name).
 */
export function matchStoreRef<T extends StoreRefTarget>(
  ref: string | null | undefined,
  stores: ReadonlyArray<T>,
): StoreRefMatch<T> | null {
  if (typeof ref !== 'string') return null;
  const needle = foldStoreName(ref);
  if (!needle) return null;

  const byName = stores.find((store) => foldStoreName(store.name) === needle);
  if (byName) return { store: byName, via: 'name' };

  const byId = stores.find((store) => store.id === ref);
  if (byId) return { store: byId, via: 'id' };

  const formerHolders = stores.filter((store) =>
    (store.formerNames ?? []).some((name) => foldStoreName(name) === needle),
  );
  return formerHolders.length === 1 ? { store: formerHolders[0], via: 'former-name' } : null;
}

/** {@link matchStoreRef}, for a caller that only wants the store. */
export function findStoreByRef<T extends StoreRefTarget>(
  ref: string | null | undefined,
  stores: ReadonlyArray<T>,
): T | null {
  return matchStoreRef(ref, stores)?.store ?? null;
}
