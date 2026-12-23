/**
 * Shared save-dispatch for character field updates. It lives in
 * `lib/ui/character/apply-field-updates.ts`, shared with the Angular app; this
 * file re-exports it for React.
 */

export { applyCharacterFieldUpdates, type CharacterFieldUpdates } from '@/lib/ui/character/apply-field-updates'
