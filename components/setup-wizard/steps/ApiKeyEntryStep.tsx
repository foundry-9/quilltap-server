'use client'

import { useState, useCallback, useId } from 'react'
import { Icon } from '@/components/ui/icon'
import type { WizardState, WizardAction, ProviderInfo } from '../useProviderWizardState'
import { createApiKey, testConnection, updateApiKeyValue } from '../wizard-api'
import { planKeyValidation } from '../key-validation'
import { ProviderTile } from '../ProviderTile'
import { getErrorMessage } from '@/lib/error-utils'

interface ApiKeyEntryStepProps {
  state: WizardState
  dispatch: React.Dispatch<WizardAction>
}

interface ProviderKeyFormState {
  key: string
  baseUrl: string
  validating: boolean
  validated: boolean
  error: string | null
  apiKeyId: string | null
  storedByWizard: boolean
}

export function ApiKeyEntryStep({ state, dispatch }: ApiKeyEntryStepProps) {
  const id = useId()
  const [formStates, setFormStates] = useState<Record<string, ProviderKeyFormState>>(() => {
    const initial: Record<string, ProviderKeyFormState> = {}
    for (const providerId of state.selectedProviders) {
      const provider = state.availableProviders.find((p) => p.id === providerId)
      const existingKey = state.apiKeys[providerId]
      initial[providerId] = {
        key: existingKey?.key || '',
        baseUrl: state.baseUrls[providerId] || provider?.configRequirements.baseUrlDefault || '',
        validating: false,
        validated: existingKey?.validated || false,
        error: existingKey?.error || null,
        apiKeyId: existingKey?.apiKeyId || null,
        storedByWizard: existingKey?.storedByWizard || false,
      }
    }
    return initial
  })

  const getFormState = useCallback(
    (providerId: string): ProviderKeyFormState => {
      return (
        formStates[providerId] || {
          key: '',
          baseUrl: '',
          validating: false,
          validated: false,
          error: null,
          apiKeyId: null,
          storedByWizard: false,
        }
      )
    },
    [formStates]
  )

  const updateFormState = useCallback(
    (providerId: string, updates: Partial<ProviderKeyFormState>) => {
      setFormStates((prev) => ({
        ...prev,
        [providerId]: { ...prev[providerId], ...updates },
      }))
    },
    []
  )

  const handleValidate = useCallback(
    async (provider: ProviderInfo) => {
      const form = getFormState(provider.id)
      const baseUrl = form.baseUrl || undefined
      const label = `${provider.displayName} (Setup Wizard)`
      const plan = planKeyValidation({
        requiresKey: provider.configRequirements.requiresApiKey,
        key: form.key,
        apiKeyId: form.apiKeyId,
        storedByWizard: form.storedByWizard,
      })

      if (plan.kind === 'missing') {
        updateFormState(provider.id, { error: 'API key is required' })
        return
      }

      updateFormState(provider.id, { validating: true, error: null })

      try {
        // Test first; nothing is stored unless the provider accepts the key.
        const testResult = await testConnection({
          provider: provider.id,
          apiKey: plan.kind === 'new' ? plan.key : undefined,
          apiKeyId: plan.kind === 'stored' ? plan.apiKeyId : undefined,
          baseUrl,
        })

        if (!testResult.valid) {
          updateFormState(provider.id, {
            validating: false,
            validated: false,
            error: testResult.error || 'Connection test failed',
          })
          return
        }

        let apiKeyId = plan.kind === 'stored' ? plan.apiKeyId : form.apiKeyId
        let storedByWizard = form.storedByWizard
        if (plan.kind === 'new') {
          if (plan.replaceId) {
            await updateApiKeyValue(plan.replaceId, plan.key)
            apiKeyId = plan.replaceId
            storedByWizard = true
          } else {
            // A key already stored with this value (by another wizard session,
            // or by hand) is reused, not stored twice (#646). This run did not
            // store it, so validating a different key later stores a new one
            // rather than overwriting it.
            const stored = await createApiKey(provider.id, label, plan.key)
            apiKeyId = stored.id
            storedByWizard = !stored.reused
          }
        }

        updateFormState(provider.id, {
          validating: false,
          validated: true,
          error: null,
          apiKeyId,
          storedByWizard,
        })

        // Sync to wizard state
        dispatch({
          type: 'SET_API_KEY',
          providerId: provider.id,
          entry: {
            label,
            key: form.key,
            validated: true,
            apiKeyId: apiKeyId || undefined,
            storedByWizard,
          },
        })

        if (baseUrl) {
          dispatch({ type: 'SET_BASE_URL', providerId: provider.id, url: baseUrl })
        }
      } catch (err) {
        updateFormState(provider.id, {
          validating: false,
          validated: false,
          error: getErrorMessage(err, 'Validation failed'),
        })
      }
    },
    [getFormState, updateFormState, dispatch]
  )

  const selectedProviderInfos = state.selectedProviders
    .map((id) => state.availableProviders.find((p) => p.id === id))
    .filter((p): p is ProviderInfo => p !== undefined)

  return (
    <div className="space-y-6">
      <div>
        <h2 className="qt-heading-2">Configure API Keys</h2>
        <p className="qt-text-muted mt-1">
          Enter your API keys and validate the connection for each selected provider.
        </p>
      </div>

      <div className="space-y-6">
        {selectedProviderInfos.map((provider) => {
          const form = getFormState(provider.id)
          const requiresKey = provider.configRequirements.requiresApiKey
          const requiresBaseUrl = provider.configRequirements.requiresBaseUrl

          return (
            <div key={provider.id} className="qt-card p-5">
              <div className="flex items-center gap-3 mb-4">
                <ProviderTile provider={provider} />
                <h3 className="font-semibold text-lg">{provider.displayName}</h3>
                {form.validated && (
                  <Icon name="check" className="w-5 h-5 qt-text-success ml-auto" />
                )}
              </div>

              <div className="space-y-4">
                {requiresKey && (
                  <div>
                    <label htmlFor={`${id}-key-${provider.id}`} className="qt-text-label block mb-1.5">
                      {provider.configRequirements.apiKeyLabel || 'API Key'}
                    </label>
                    <input
                      id={`${id}-key-${provider.id}`}
                      type="password"
                      value={form.key}
                      onChange={(e) => {
                        updateFormState(provider.id, {
                          key: e.target.value,
                          validated: false,
                          error: null,
                        })
                        dispatch({ type: 'INVALIDATE_API_KEY', providerId: provider.id })
                      }}
                      placeholder="Enter your API key"
                      className="qt-input w-full"
                      disabled={form.validating}
                    />
                  </div>
                )}

                {requiresBaseUrl && (
                  <div>
                    <label htmlFor={`${id}-baseurl-${provider.id}`} className="qt-text-label block mb-1.5">
                      {provider.configRequirements.baseUrlLabel || 'Base URL'}
                    </label>
                    <input
                      id={`${id}-baseurl-${provider.id}`}
                      type="text"
                      value={form.baseUrl}
                      onChange={(e) => {
                        updateFormState(provider.id, {
                          baseUrl: e.target.value,
                          validated: false,
                          error: null,
                        })
                        // The wizard must not go on with the earlier URL or the
                        // earlier validation (#332).
                        dispatch({ type: 'INVALIDATE_API_KEY', providerId: provider.id })
                        dispatch({ type: 'SET_BASE_URL', providerId: provider.id, url: e.target.value })
                      }}
                      placeholder={
                        provider.configRequirements.baseUrlPlaceholder || 'https://...'
                      }
                      className="qt-input w-full"
                      disabled={form.validating}
                    />
                    {provider.configRequirements.baseUrlDefault && !form.baseUrl && (
                      <p className="qt-text-xs qt-text-muted mt-1">
                        Default: {provider.configRequirements.baseUrlDefault}
                      </p>
                    )}
                  </div>
                )}

                {form.error && (
                  <div className="qt-alert qt-alert-error">
                    {form.error}
                  </div>
                )}

                {form.validated && (
                  <div className="qt-alert qt-alert-info">
                    Connection validated successfully.
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => handleValidate(provider)}
                  disabled={form.validating || (requiresKey && !form.key.trim())}
                  className="qt-button qt-button-primary"
                >
                  {form.validating ? (
                    <span className="flex items-center gap-2">
                      <span className="qt-spinner qt-spinner-sm" />
                      Validating...
                    </span>
                  ) : form.validated ? (
                    'Re-validate'
                  ) : (
                    'Validate'
                  )}
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {selectedProviderInfos.length === 0 && (
        <div className="qt-alert qt-alert-warning">
          No providers selected. Go back and select at least one provider.
        </div>
      )}
    </div>
  )
}
