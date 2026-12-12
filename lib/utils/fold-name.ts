/**
 * Fold a name for comparing it as identity, once, the same way everywhere.
 *
 * Refactor 4.17 spec §5.7. Two names are one when their folds are equal: the
 * uniqueness rules of the Wardrobe, the Inventory, the Atlas and Disguises,
 * alias de-duplication, and the client-side name checks all use it, so the
 * client and the server never disagree. It never uses the locale: under a
 * Turkish locale `toLocaleLowerCase` turns "I" into a dotless "ı". Accents are
 * kept ("Café" and "Cafe" are two names). Search matching is not identity and
 * keeps its own folds. `lib/mount-index/item-rules.ts` re-exports it as
 * `foldItemName`. Pure and client-safe.
 */

/** NFC, trimmed, lower-cased without a locale. */
export function foldName(name: string): string {
  return name.normalize('NFC').trim().toLowerCase()
}
