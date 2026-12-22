/**
 * What the wizard's Validate button should do with what is in a key field.
 *
 * The module lives in `lib/ui/first-run/key-validation.ts`, which the Angular app shares
 * (5.0 port, spec 2 §5.4); this file re-exports it for the React wizard.
 */

export { planKeyValidation } from '@/lib/ui/first-run/key-validation'
export type { KeyValidationPlan } from '@/lib/ui/first-run/key-validation'
