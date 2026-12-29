/**
 * Document-store naming rules.
 *
 * Store names form one case-insensitive namespace: a store is addressed by
 * name in `qtap://` URIs and in every doc tool, so two stores sharing a name
 * make that name ambiguous. On top of that namespace sit two naming rules for
 * character vaults:
 *
 *  - The vault a character points at is named after that character:
 *    `"<Name> Character Vault"`. Two live characters sharing a name cannot
 *    both hold it, so the later one takes the standard ` (N)` suffix.
 *  - A vault no character points at any more (an earlier vault left behind
 *    by a restore, a re-provision, or a deleted character) is retired to
 *    `"<Name> Version <timestamp> Store"`, freeing the plain name for the live
 *    vault. Only a store still carrying a vault-shaped name is retired; one
 *    the operator has renamed to something of their own is left alone.
 *
 * {@link planStoreNames} turns those rules into a rename list. It is pure, so
 * the boot reconcile, the restore and the tests all share one answer.
 *
 * @module mount-index/store-names
 */

import { nextUniqueMountPointName } from './unique-mount-point-name';

/** The name a character's live vault carries. */
export function characterVaultName(characterName: string): string {
  return `${(characterName || 'Untitled').trim()} Character Vault`;
}

// Any number of ` (N)` suffixes: a restore that meets a taken "… (2)" adds a
// second one.
const VAULT_NAME_PATTERN = /^(.*\S)\s+Character Vault(?:\s+\(\d+\))*$/i;

/**
 * The character name a vault-shaped store name was built from
 * (`"Tester Character Vault (2)"` → `"Tester"`), or null when the name is not
 * vault-shaped. Trailing ` (N)` suffixes are ignored.
 */
export function vaultBaseName(storeName: string): string | null {
  const match = VAULT_NAME_PATTERN.exec(storeName.trim());
  return match ? match[1] : null;
}

/**
 * A compact UTC stamp with no colons, so the name reads cleanly in a
 * `qtap://` authority: `2026-10-09T16:45:06.123Z` → `2026-10-09T164506Z`.
 */
export function storeNameTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.replace(/:/g, '');
  const d = new Date(ms).toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  return `${d.slice(0, 10)}T${d.slice(11, 13)}${d.slice(14, 16)}${d.slice(17, 19)}Z`;
}

/** The name a vault takes once no character points at it. */
export function retiredVaultName(baseName: string, createdAt: string): string {
  return `${baseName.trim()} Version ${storeNameTimestamp(createdAt)} Store`;
}

/** Just enough of a store row to name it. */
export interface StoreNameRow {
  id: string;
  name: string;
  storeType?: string | null;
  createdAt: string;
}

/**
 * What is known of characters that are there and whose rows could not be used,
 * so that none of their vaults is taken for one that nobody has.
 */
export interface UnreadVaultOwners {
  /** Stores that a character points at. One whose owner is not listed keeps its name. */
  linkedStoreIds: ReadonlySet<string>;
  /** Characters left out of the list. */
  count: number;
}

/** Just enough of a character row to name its vault. */
export interface VaultOwnerRow {
  id: string;
  name: string;
  characterDocumentMountPointId?: string | null;
  createdAt: string;
}

export interface StoreRename {
  id: string;
  from: string;
  to: string;
  reason: 'live-vault' | 'retired-vault' | 'collision';
}

/**
 * Fold a store name for comparison. Names are one case-insensitive namespace,
 * so every "is this the same name?" question goes through here.
 */
export function foldStoreName(name: string): string {
  return name.trim().toLowerCase();
}

const lower = foldStoreName;

// ---------------------------------------------------------------------------
// Former names
//
// A store keeps the names it used to carry, so an address written before a
// rename (`qtap://Old Name/notes.md` in a chat, a `mount_point` a character
// remembers) still reaches it — see `matchStoreRef` in `store-ref.ts`. Three
// rules keep that fallback from ever guessing:
//
//  1. A name some store holds NOW is nobody's former name. The current holder
//     always wins the address.
//  2. A former name belongs to one store: the last to give it up.
//  3. A store's own current name is not among its former names.
//
// {@link planFormerNames} is those rules as a pure function. The repository's
// create / rename chokepoints apply it; nothing else writes the column.
// ---------------------------------------------------------------------------

/** Just enough of a store row to keep its former names. */
export interface FormerNameRow {
  id: string;
  name: string;
  formerNames?: ReadonlyArray<string> | null;
}

/** Trim, drop blanks, and keep the first of any names that fold alike. */
export function cleanFormerNames(names: ReadonlyArray<unknown> | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names ?? []) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    const key = foldStoreName(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/**
 * Work out every store's former names once `renames` are applied, under the
 * three rules above. `stores` is every store as stored now; a rename that only
 * changes capitals gives up no name. Returns the stores whose list changes
 * (id → the new list, oldest first) — empty when nothing does, so a caller
 * with no renames can use it to repair rows that drifted from the rules.
 */
export function planFormerNames(
  stores: ReadonlyArray<FormerNameRow>,
  renames: ReadonlyArray<{ id: string; to: string }> = [],
): Map<string, string[]> {
  const lists = new Map<string, string[]>();
  const currentName = new Map<string, string>();
  for (const store of stores) {
    lists.set(store.id, cleanFormerNames(store.formerNames));
    currentName.set(store.id, store.name);
  }

  for (const rename of renames) {
    const from = currentName.get(rename.id);
    if (from === undefined) continue;
    currentName.set(rename.id, rename.to);
    const gaveUp = foldStoreName(from);
    if (gaveUp === foldStoreName(rename.to)) continue;
    // Rule 2: the name leaves every other store's list and joins this one's,
    // as its newest entry.
    for (const [id, list] of lists) {
      const kept = list.filter((name) => foldStoreName(name) !== gaveUp);
      lists.set(id, id === rename.id ? [...kept, from.trim()] : kept);
    }
  }

  // Rules 1 and 3: nothing held now is a former name.
  const heldNow = new Set(Array.from(currentName.values(), foldStoreName));
  const changed = new Map<string, string[]>();
  for (const store of stores) {
    const next = lists.get(store.id)!.filter((name) => !heldNow.has(foldStoreName(name)));
    if (!sameList(next, store.formerNames ?? [])) changed.set(store.id, next);
  }
  return changed;
}

const byAge =<T extends { createdAt: string; id: string }>(a: T, b: T): number =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * Decide every store's name under the rules above and return the renames
 * needed to get there (empty when the instance already conforms).
 *
 * Order of claim on the namespace:
 *  1. Live vaults, each to its character's vault name. One that already holds
 *     its exact name keeps it; then the older character wins. Each further
 *     namesake takes the lowest free ` (N)`, so the names stay predictable.
 *  2. Every other store, oldest first, keeps its name if it is still free,
 *     otherwise takes the next ` (N)` (the case-insensitive collision repair).
 *     An unlinked vault with a vault-shaped name is retired first — unless a
 *     character with no vault bears that name, since `ensureCharacterVault`
 *     may yet adopt it.
 *
 * `unread` tells of characters that `characters` had to leave out. The vault of
 * one keeps its name, ahead of every claim, because the name it ought to have
 * is not known. When one of them has no vault that can be found, nothing is
 * retired: its name is not known either, and any unlinked vault may be the one
 * it is to adopt.
 */
export function planStoreNames(
  stores: ReadonlyArray<StoreNameRow>,
  characters: ReadonlyArray<VaultOwnerRow>,
  unread: UnreadVaultOwners = { linkedStoreIds: new Set(), count: 0 },
): StoreRename[] {
  const storeIds = new Set(stores.map((s) => s.id));

  // Store id → its owner (the oldest character pointing at it, should a
  // damaged instance have two).
  const ownerByStore = new Map<string, VaultOwnerRow>();
  // Vault names a character without a vault could still adopt.
  const adoptableNames = new Set<string>();
  for (const character of [...characters].sort(byAge)) {
    const pointer = character.characterDocumentMountPointId;
    if (pointer && storeIds.has(pointer)) {
      if (!ownerByStore.has(pointer)) ownerByStore.set(pointer, character);
    } else {
      adoptableNames.add(lower(characterVaultName(character.name)));
    }
  }

  const taken = new Set<string>();
  const finalName = new Map<string, { name: string; reason: StoreRename['reason'] }>();
  const held = unread.count === 0 ? [] : stores.filter((s) => unread.linkedStoreIds.has(s.id) && !ownerByStore.has(s.id));
  const heldIds = new Set(held.map((s) => s.id));
  const mayRetire = held.length >= unread.count;
  const claim = (store: StoreNameRow, name: string, reason: StoreRename['reason']): void => {
    taken.add(lower(name));
    finalName.set(store.id, { name, reason });
  };

  // 0. The vaults of characters that could not be read.
  for (const store of held) claim(store, store.name, 'collision');

  // 1. Live vaults.
  const liveVaults = stores.filter((s) => ownerByStore.has(s.id));
  const holdsCanonical = (s: StoreNameRow): boolean =>
    lower(s.name) === lower(characterVaultName(ownerByStore.get(s.id)!.name));
  liveVaults.sort((a, b) => {
    const held = Number(holdsCanonical(b)) - Number(holdsCanonical(a));
    if (held !== 0) return held;
    return byAge(ownerByStore.get(a.id)!, ownerByStore.get(b.id)!) || byAge(a, b);
  });
  for (const store of liveVaults) {
    const canonical = characterVaultName(ownerByStore.get(store.id)!.name);
    claim(store, nextUniqueMountPointName(taken, canonical), 'live-vault');
  }

  // 2. Everything else, oldest first.
  for (const store of stores.filter((s) => !ownerByStore.has(s.id) && !heldIds.has(s.id)).sort(byAge)) {
    const base = mayRetire && store.storeType === 'character' ? vaultBaseName(store.name) : null;
    if (base !== null && !adoptableNames.has(lower(characterVaultName(base)))) {
      claim(store, nextUniqueMountPointName(taken, retiredVaultName(base, store.createdAt)), 'retired-vault');
      continue;
    }
    const name = taken.has(lower(store.name)) ? nextUniqueMountPointName(taken, store.name.trim()) : store.name;
    claim(store, name, 'collision');
  }

  const renames: StoreRename[] = [];
  for (const store of stores) {
    const decided = finalName.get(store.id)!;
    if (decided.name !== store.name) {
      renames.push({ id: store.id, from: store.name, to: decided.name, reason: decided.reason });
    }
  }
  return renames;
}
