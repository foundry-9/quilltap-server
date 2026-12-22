/**
 * Writing a chosen AI stack to the instance.
 *
 * The module lives in `lib/ui/first-run/save-configuration.ts`, which the Angular app shares
 * (5.0 port, spec 2 §5.4); this file re-exports it for the React wizard.
 */

export { existingProfilesFrom, saveStackConfiguration } from '@/lib/ui/first-run/save-configuration'
export type { StackSaveInput } from '@/lib/ui/first-run/save-configuration'
