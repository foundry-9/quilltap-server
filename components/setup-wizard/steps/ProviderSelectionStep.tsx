'use client'

import { useEffect, useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { providersWithCapability, type WizardState, type WizardAction, type ProviderInfo } from '../useProviderWizardState'
import { fetchProviders } from '../wizard-api'
import { ProviderTile } from '../ProviderTile'
import { getErrorMessage } from '@/lib/error-utils'

interface ProviderSelectionStepProps {
  state: WizardState
  dispatch: React.Dispatch<WizardAction>
  /** The existing setup is still being read, and would replace what is chosen here. */
  preloading?: boolean
}

const CAPABILITY_LABELS: Record<string, string> = {
  chat: 'Chat',
  embeddings: 'Embeddings',
  imageGeneration: 'Images',
  webSearch: 'Web Search',
}

export function ProviderSelectionStep({ state, dispatch, preloading = false }: ProviderSelectionStepProps) {
  const [loading, setLoading] = useState(state.availableProviders.length === 0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (state.availableProviders.length > 0) return

    let cancelled = false

    fetchProviders()
      .then((providers) => {
        if (!cancelled) {
          dispatch({ type: 'SET_AVAILABLE_PROVIDERS', providers })
          setLoading(false)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(getErrorMessage(err, 'Failed to load providers'))
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [state.availableProviders.length, dispatch])

  const hasValidChatProvider = providersWithCapability(state, 'chat').length > 0

  const handleToggle = (providerId: string) => {
    dispatch({ type: 'TOGGLE_PROVIDER', providerId })
  }

  const getCapabilities = (provider: ProviderInfo): string[] => {
    const caps: string[] = []
    for (const [key, label] of Object.entries(CAPABILITY_LABELS)) {
      if (provider.capabilities[key as keyof typeof provider.capabilities]) {
        caps.push(label)
      }
    }
    return caps
  }

  if (loading || preloading) {
    return (
      <div className="qt-loading-state py-12">
        <div className="qt-spinner qt-spinner-sm mr-3" />
        <span className="qt-text-muted">Loading available providers...</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="qt-alert qt-alert-error">
        <p>{error}</p>
        <button
          className="qt-button qt-button-secondary mt-2"
          onClick={() => {
            setError(null)
            setLoading(true)
            fetchProviders()
              .then((providers) => {
                dispatch({ type: 'SET_AVAILABLE_PROVIDERS', providers })
              })
              .catch((err) => {
                setError(getErrorMessage(err, 'Failed to load providers'))
              })
              .finally(() => setLoading(false))
          }}
        >
          Retry
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="qt-heading-2">Select Your Providers</h2>
        <p className="qt-text-muted mt-1">
          Choose one or more AI providers to connect. You must select at least one provider
          with chat capability to continue.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {state.availableProviders.map((provider) => {
          const isSelected = state.selectedProviders.includes(provider.id)
          const capabilities = getCapabilities(provider)

          return (
            <button
              key={provider.id}
              type="button"
              onClick={() => handleToggle(provider.id)}
              aria-pressed={isSelected}
              className={`w-full p-4 text-left rounded-lg transition-all ${
                isSelected
                  ? 'qt-option-selected'
                  : 'qt-option-unselected'
              }`}
            >
              <div className="flex items-start gap-3">
                <ProviderTile provider={provider} size="large" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{provider.displayName}</span>
                    {isSelected && (
                      <Icon name="check" className="w-5 h-5 qt-text-brand" />
                    )}
                  </div>
                  <p className="qt-text-muted qt-text-small mt-1">{provider.description}</p>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {capabilities.map((cap) => (
                      <span
                        key={cap}
                        className="qt-text-xs px-2 py-0.5 rounded-full qt-bg-primary/10 qt-text-primary"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </button>
          )
        })}
      </div>

      {state.selectedProviders.length > 0 && !hasValidChatProvider && (
        <div className="qt-alert qt-alert-warning">
          None of your selected providers support chat. Please select at least one chat-capable
          provider to continue.
        </div>
      )}

      {state.selectedProviders.length === 0 && (
        <p className="qt-text-muted qt-text-small text-center">
          Select at least one provider to get started.
        </p>
      )}
    </div>
  )
}
