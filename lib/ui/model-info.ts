/**
 * What the model selector knows about one model, as the model-list routes send
 * it. Shared by the React selector (`components/settings/model-selector.tsx`)
 * and the Angular one (`web/src/app/ui/model-selector.ts`).
 */

// Model warning types (matching server-side types)
export interface ModelWarning {
  level: 'info' | 'warning' | 'error'
  message: string
  documentationUrl?: string
}

export interface ModelInfo {
  id: string
  displayName?: string
  warnings?: ModelWarning[]
  deprecated?: boolean
  experimental?: boolean
  missingCapabilities?: string[]
  maxOutputTokens?: number
  contextWindow?: number
  /** Whether the model can run a reasoning turn at all. */
  supportsThinking?: boolean
  /** Whether it reasons without the profile asking it to (bug 85). */
  thinksByDefault?: boolean
}
