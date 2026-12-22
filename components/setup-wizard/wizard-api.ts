/**
 * API helper functions for the provider setup wizard: typed wrappers around
 * existing REST endpoints.
 *
 * The module lives in `lib/ui/first-run/wizard-api.ts`, which the Angular app
 * shares (5.0 port, spec 2 §5.4); this file re-exports it for the React wizard.
 */

export {
  createApiKey,
  createConnectionProfile,
  createEmbeddingProfile,
  createImageProfile,
  fetchEmbeddingModels,
  fetchImageModels,
  fetchModels,
  fetchProviders,
  importApiKeyFile,
  listApiKeys,
  loadExistingConfig,
  startBuiltinEmbeddingJobs,
  testConnection,
  testEmbedding,
  testMessage,
  updateApiKeyValue,
  updateChatSettings,
  updateConnectionProfile,
  updateEmbeddingProfile,
  updateImageProfile,
} from '@/lib/ui/first-run/wizard-api'
export type { StoredApiKey, WizardProfileUpdate } from '@/lib/ui/first-run/wizard-api'
