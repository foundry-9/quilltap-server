/**
 * How a character the operator plays is named: the plain name, with the title
 * added only when two of them share it. Shared by React's
 * `useUserCharacterDisplayName` (`hooks/usePersonaDisplayName.ts`, where this
 * came from) and the Angular `injectUserCharacterNames`
 * (`web/src/app/data/user-character-names.ts`).
 *
 * Pure and client-safe.
 *
 * @module lib/ui/user-character-names
 */

/** What naming a character needs of it. */
export interface UserCharacterBasic {
  id: string
  name: string
  title?: string | null
}

/**
 * Derive the set of names shared by more than one user-controlled character.
 * Used as the query `select` so the duplicate-name Set is memoised by TanStack
 * Query (referentially stable across renders), which matters because every
 * ChatCard mounts this hook — an unstable Set identity would thrash their memo.
 */
export function computeDuplicateNames(characters: UserCharacterBasic[]): Set<string> {

  const nameCounts = new Map<string, number>()
  for (const character of characters) {
    nameCounts.set(character.name, (nameCounts.get(character.name) || 0) + 1)
  }

  const duplicates = new Set<string>()
  for (const [name, count] of nameCounts) {
    if (count > 1) duplicates.add(name)
  }
  return duplicates
}

/** The name to show; the title joins it only to tell two characters of one name apart. */
export function userCharacterName(
  character: UserCharacterBasic | null | undefined,
  duplicateNames: ReadonlySet<string>,
): string {
  if (!character) return ''

  // Show title only if this name has duplicates and the character has a title
  if (character.title && duplicateNames.has(character.name)) {
    return `${character.name} (${character.title})`
  }

  return character.name
}
