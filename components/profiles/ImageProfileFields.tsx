'use client'

/**
 * The image profile's own fields, drawn inside `ProfileEditorShell` by
 * `ImageProfileEditor`: the model's options (the plugin's schema through the
 * shared `ProviderOptionsPanel`, or the hand-written `ImageProfileParameters`
 * for a plugin without one), the LoRA adapters a model takes, and the
 * Concierge's uncensored flag.
 *
 * @module components/profiles/ImageProfileFields
 */

import { useQuery } from '@tanstack/react-query'
import type { ImageLoraSpec, ImageLoraSupport, ProviderOptionsSchema } from '@quilltap/plugin-sdk'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { ImageProfileParameters } from '@/components/image-profiles/ImageProfileParameters'
import { LoraListEditor } from '@/components/image-profiles/LoraListEditor'
import { ProviderOptionsPanel } from '@/components/settings/connection-profiles/ProviderOptionsPanel'

export interface ImageProfileFieldsProps {
  /** The provider the options are asked for (a legacy name already resolved). */
  provider: string
  /** The provider as the draft holds it (the hand-written panel's switch reads it). */
  draftProvider: string
  modelName: string
  parameters: Record<string, unknown>
  isDangerousCompatible: boolean
  /** The models the model field lists, for an options schema that names them. */
  availableModels: string[]
  onParametersChange: (parameters: Record<string, unknown>) => void
  onDangerousCompatibleChange: (value: boolean) => void
}

export function ImageProfileFields({
  provider,
  draftProvider,
  modelName,
  parameters,
  isDangerousCompatible,
  availableModels,
  onParametersChange,
  onDangerousCompatibleChange,
}: ImageProfileFieldsProps) {
  // Ask the provider's plugin what this model's options look like, and
  // whether it takes LoRA adapters. The schema is the plugin's answer for
  // *this* model — image gateways route to hundreds of models with different
  // legal sizes — so it is server state keyed on provider + model, re-synced
  // whenever either changes and again once a live catalog fetch lands (a
  // live model list invalidates it). A provider without the hook answers with
  // a null schema and the hand-written panel takes over; so does a failed
  // fetch. While the next answer is in flight the previous one stays up only
  // if it came from the same provider: a model switch keeps its panel, but a
  // provider switch drops straight to the hand-written panel rather than
  // render the old provider's schema and LoRA cap against the new one.
  const optionsSchemaQuery = useQuery({
    queryKey: queryKeys.imageProfiles.optionsSchema(provider, modelName),
    queryFn: ({ signal }) => {
      const url = new URL('/api/v1/image-profiles', window.location.origin)
      url.searchParams.set('action', 'options-schema')
      url.searchParams.set('provider', provider)
      if (modelName) {
        url.searchParams.set('model', modelName)
      }
      return apiFetch<{ optionsSchema?: ProviderOptionsSchema | null; loraSupport?: ImageLoraSupport | null }>(
        url.toString(),
        { signal },
      )
    },
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === provider ? previousData : undefined,
    retry: false,
  })
  const optionsSchema: ProviderOptionsSchema | null = optionsSchemaQuery.data?.optionsSchema ?? null
  const loraSupport: ImageLoraSupport | null = optionsSchemaQuery.data?.loraSupport ?? null

  const handleSetParameter = (key: string, value: unknown) => {
    const next = { ...parameters }
    // An empty box means "unset": storing '' would send a blank string to a
    // provider that reads the key's presence, not its truthiness.
    if (value === undefined || value === '') {
      delete next[key]
    } else {
      next[key] = value
    }
    onParametersChange(next)
  }

  const currentLoras: ImageLoraSpec[] = Array.isArray(parameters?.loras) ? (parameters.loras as ImageLoraSpec[]) : []

  const handleLorasChange = (loras: ImageLoraSpec[]) => {
    const next = { ...parameters }
    if (loras.length === 0) {
      delete next.loras
    } else {
      next.loras = loras
    }
    onParametersChange(next)
  }

  return (
    <>
      {/* A plugin that declares an image options schema gets the shared,
          model-aware renderer — the same one the connection-profile editor
          uses. The hand-written switch is only for providers whose plugins
          have not adopted the hook yet. */}
      {optionsSchema ? (
        <ProviderOptionsPanel
          schema={optionsSchema}
          parameters={parameters}
          fetchedModels={availableModels}
          modelName={modelName}
          onSetParameter={handleSetParameter}
        />
      ) : (
        <ImageProfileParameters provider={draftProvider} parameters={parameters} onChange={onParametersChange} />
      )}

      {/* LoRA adapters — shown only when this provider/model declares support */}
      <LoraListEditor
        support={loraSupport}
        loras={currentLoras}
        onChange={handleLorasChange}
        hfToken={typeof parameters?.hf_api_token === 'string' ? parameters.hf_api_token : undefined}
      />

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="isDangerousCompatible"
          checked={isDangerousCompatible}
          onChange={(e) => onDangerousCompatibleChange(e.target.checked)}
          className="qt-checkbox"
        />
        <label htmlFor="isDangerousCompatible" className="text-sm">
          Uncensored-compatible (suitable for dangerous/sensitive content routing)
        </label>
      </div>
    </>
  )
}
