/**
 * Type definitions for connection profiles, and the form's blank. They are
 * `lib/ui/profiles/connection-form.ts`, which the Angular app shares (5.0
 * port); they are re-exported here.
 */

export { initialFormState } from '@/lib/ui/profiles/connection-form'
export type {
  ApiKey,
  ConnectionProfile,
  EnrichedTag,
  ProfileFormData,
  ProviderConfig,
  ProviderOptionsSchema,
  Tag,
  ThinkingTurnRule,
} from '@/lib/ui/profiles/connection-form'
