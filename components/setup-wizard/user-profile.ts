/**
 * The operator's own profile, as first-run setup creates it.
 *
 * The module lives in `lib/ui/first-run/user-profile.ts`, which the Angular app shares
 * (5.0 port, spec 2 §5.4); this file re-exports it for the React wizard.
 */

export { ARCHETYPES, DEFAULT_ARCHETYPE_ID, createUserProfile, hasUserCharacter } from '@/lib/ui/first-run/user-profile'
export type { Archetype } from '@/lib/ui/first-run/user-profile'
