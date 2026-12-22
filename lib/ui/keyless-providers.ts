/**
 * Which providers need no API key, narrowed from the provider list
 * (`GET /api/v1/providers`) for a profile picker's "No API Key" warning.
 * Shared by the React option (`components/ui/ProfileOption.tsx`) and the
 * Angular one (`web/src/app/ui/profile-option.ts`). Pure and client-safe.
 */

import { providerRequiresApiKey, type ApiKeyConfigRequirements } from '@/lib/llm/api-key-support'

export interface ProviderKeyRow {
  name: string
  configRequirements?: ApiKeyConfigRequirements
}

export const keylessProviderNames = (rows: ProviderKeyRow[]): Set<string> =>
  new Set(rows.filter((p) => !providerRequiresApiKey(p.configRequirements)).map((p) => p.name))

export const NO_KEYLESS = new Set<string>()
