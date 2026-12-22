/**
 * What the provider wizard's Save does with each part of the configuration.
 *
 * The module lives in `lib/ui/first-run/profile-plan.ts`, which the Angular app shares
 * (5.0 port, spec 2 §5.4); this file re-exports it for the React wizard.
 */

export { planProfileWrite } from '@/lib/ui/first-run/profile-plan'
export type { DesiredProfile, ExistingProfileRef, ProfileWritePlan } from '@/lib/ui/first-run/profile-plan'
