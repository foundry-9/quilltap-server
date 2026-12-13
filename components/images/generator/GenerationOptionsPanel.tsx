'use client'

/**
 * The options for one picture (#592): every option the selected profile's
 * provider declares for its model, drawn from the plugin's options schema by
 * the same renderer the image profile editor uses, filled from the profile's
 * saved values. A change applies to the next generation only; the profile is
 * never written. Switching profiles starts again from the new profile's
 * values (the caller resets the overrides).
 *
 * @module components/images/generator/GenerationOptionsPanel
 */

import { useMemo } from 'react'
import { useImageOptionsSchema } from '@/lib/hooks/use-image-options-schema'
import { ProviderOptionsPanel } from '@/components/settings/connection-profiles/ProviderOptionsPanel'
import { applyParameterOverrides } from '@/lib/image-gen/parameter-overrides'
import { ErrorAlert } from '@/components/ui/ErrorAlert'
import { apiErrorMessage } from '@/lib/query/fetcher'
import type { ImageProfileRow } from '@/lib/hooks/use-profiles'

interface GenerationOptionsPanelProps {
  profile: ImageProfileRow | null
  /** The values changed from the profile's for this picture; `null` clears one. */
  overrides: Record<string, unknown>
  onOverridesChange: (overrides: Record<string, unknown>) => void
  disabled?: boolean
}

const NO_MODELS: string[] = []

export function GenerationOptionsPanel({ profile, overrides, onOverridesChange, disabled }: GenerationOptionsPanelProps) {
  const optionsSchemaQuery = useImageOptionsSchema(profile?.provider, profile?.modelName)
  const optionsSchema = optionsSchemaQuery.data?.optionsSchema ?? null
  // What will be sent: the profile's saved values with this picture's changes over them.
  const parameters = useMemo(
    () => applyParameterOverrides(profile?.parameters, overrides),
    [profile?.parameters, overrides],
  )
  const changedCount = Object.keys(overrides).length

  if (!profile) return null

  const setParameter = (key: string, value: unknown) => {
    // An emptied field means "not this time": cleared for this call only.
    onOverridesChange({ ...overrides, [key]: value === undefined || value === '' ? null : value })
  }

  return (
    <details className="qt-card p-3" open>
      <summary className="cursor-pointer qt-label flex items-center justify-between gap-2">
        <span>Options for this picture</span>
        {changedCount > 0 && (
          <span className="qt-text-xs qt-text-secondary">
            {changedCount} changed from the profile
          </span>
        )}
      </summary>
      <fieldset className="mt-3 space-y-3" disabled={disabled}>
        {optionsSchemaQuery.isError ? (
          <ErrorAlert
            message={`The provider's bill of image options could not be fetched (${apiErrorMessage(optionsSchemaQuery.error, 'the server did not answer')}).`}
            onRetry={() => { void optionsSchemaQuery.refetch() }}
          />
        ) : optionsSchemaQuery.isLoading ? (
          <p className="qt-text-small qt-text-secondary">Consulting the provider&apos;s bill of options…</p>
        ) : optionsSchema ? (
          <ProviderOptionsPanel
            schema={optionsSchema}
            parameters={parameters}
            fetchedModels={NO_MODELS}
            modelName={profile.modelName}
            onSetParameter={setParameter}
          />
        ) : (
          <p className="qt-text-small qt-text-secondary">
            This provider offers no options beyond the prompt.
          </p>
        )}
        {changedCount > 0 && (
          <button
            type="button"
            className="qt-button qt-button-ghost qt-text-small"
            onClick={() => onOverridesChange({})}
          >
            Restore the profile&apos;s settings
          </button>
        )}
        <p className="qt-text-xs qt-text-secondary">
          Changes here apply to the next picture only; the profile itself is left as it was saved.
        </p>
      </fieldset>
    </details>
  )
}
