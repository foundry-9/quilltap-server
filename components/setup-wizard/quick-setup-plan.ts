/**
 * The decisions Quick Setup makes on the operator's behalf.
 *
 * The module lives in `lib/ui/first-run/quick-setup-plan.ts`, which the Angular app shares
 * (5.0 port, spec 2 §5.4); this file re-exports it for the React wizard.
 */

export {
  BUILTIN_EMBEDDING_VALUE,
  defaultEmbeddingValue,
  embeddingOptionsFor,
  firstActiveKeyByProvider,
  quickSetupProviders,
} from '@/lib/ui/first-run/quick-setup-plan'
export type { EmbeddingOption } from '@/lib/ui/first-run/quick-setup-plan'
