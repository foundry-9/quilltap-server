/**
 * Deleting a character: the request and the toast text. They live in
 * `lib/characters/delete-character.ts`, which the Angular app reads too
 * (5.0 port, L10).
 *
 * @module components/characters/delete-character
 */

export {
  deleteCharacter,
  deletionSummary,
  type CharacterDeleteOptions,
  type CharacterDeleteResult,
} from '@/lib/characters/delete-character'
