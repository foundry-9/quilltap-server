import { useCallback, useMemo } from 'react'
import { useCharactersList } from '@/lib/hooks/use-characters-list'
import { computeDuplicateNames, userCharacterName, type UserCharacterBasic } from '@/lib/ui/user-character-names'

interface UseUserCharacterDisplayNameResult {
  /**
   * Format a character's display name, including title only if disambiguation is needed
   * @param character - The character to format (needs id, name, and optionally title)
   * @returns Formatted display name
   */
  formatCharacterName: (character: UserCharacterBasic | null | undefined) => string

  /**
   * Check if a character name needs disambiguation (has duplicates)
   * @param name - The character name to check
   * @returns true if there are multiple user-controlled characters with this name
   */
  needsDisambiguation: (name: string) => boolean

  /**
   * Whether the character list has loaded
   */
  loading: boolean
}

// Stable empty-Set fallback for the pre-load / error state.
const EMPTY_NAMES: Set<string> = new Set()

/**
 * Hook to format user-controlled character display names, showing titles only when needed for disambiguation.
 * Fetches the user's characters (controlledBy=user) and tracks which names have duplicates.
 * Backed by the shared TanStack Query cache so multiple ChatCard instances share a single fetch.
 */
export function useUserCharacterDisplayName(): UseUserCharacterDisplayNameResult {
  const { data: duplicateNames = EMPTY_NAMES, isLoading: loading } = useCharactersList<
    UserCharacterBasic,
    Set<string>
  >({ controlledBy: 'user' }, { select: computeDuplicateNames, staleTime: Infinity })

  const needsDisambiguation = useCallback(
    (name: string) => duplicateNames.has(name),
    [duplicateNames]
  )

  const formatCharacterName = useCallback(
    (character: UserCharacterBasic | null | undefined): string => userCharacterName(character, duplicateNames),
    [duplicateNames]
  )

  return useMemo(
    () => ({ formatCharacterName, needsDisambiguation, loading }),
    [formatCharacterName, needsDisambiguation, loading]
  )
}
