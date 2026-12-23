/**
 * How a character the operator plays is named on screen: the port of
 * `useUserCharacterDisplayName` (`hooks/usePersonaDisplayName.ts`). The rule
 * is `lib/ui/user-character-names.ts`, shared with React.
 */

import { computeDuplicateNames, userCharacterName, type UserCharacterBasic } from '@/lib/ui/user-character-names';

import { injectCharactersList } from './characters-list';

const EMPTY_NAMES: ReadonlySet<string> = new Set();

/**
 * Returns a function that names a character the operator plays, adding the
 * title only when two of them share the name. It reads the character list, so
 * a template or `computed` that calls it follows the list. Every caller shares
 * one fetch. Call it in an injection context.
 */
export function injectUserCharacterNames(): (character: UserCharacterBasic | null | undefined) => string {
  const duplicates = injectCharactersList<UserCharacterBasic, Set<string>>(
    { controlledBy: 'user' },
    { select: computeDuplicateNames, staleTime: Infinity },
  );
  return (character) => userCharacterName(character, duplicates.data() ?? EMPTY_NAMES);
}
