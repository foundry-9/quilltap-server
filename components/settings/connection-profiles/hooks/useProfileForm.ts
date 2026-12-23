'use client'

import { useCallback } from 'react'
import { useAsyncOperation } from '@/hooks/useAsyncOperation'
import { fetchJson } from '@/lib/fetch-helpers'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { useFetchProviderModels, useProviderProbe, type ProviderProbeInput } from '@/lib/hooks/use-provider-models'
import { useProfileDraft } from '@/components/profiles/use-profile-draft'
import { useSaveProfile } from '@/components/profiles/use-save-profile'
import {
  outboundApiKeyId as sharedOutboundApiKeyId,
  outboundBaseUrl as sharedOutboundBaseUrl,
} from '@/components/profiles/provider-facts'
import {
  connectionProfileBody,
  initialFormState,
  outboundSamplingParameters,
  providerRequirements,
  type ApiKey,
  type ProfileFormData,
  type ProviderConfig,
  type ProviderRequirements,
} from '@/lib/ui/profiles/connection-form'
import type { AutoConfigureResult } from '@/lib/services/auto-configure.service'
import type { ModelInfo } from '../../model-selector'

// The draft, the requirements and the save's body are `lib/ui/profiles/connection-form.ts`,
// which the Angular app shares (5.0 port).
export { profileToFormData } from '@/lib/ui/profiles/connection-form'
export type { ProviderRequirements }

/** A probe (`POST /api/v1/models?action=probe`) that passed answers with a line to show. */
export interface ProfileCheckResult {
  message?: string
}

/** `POST /api/v1/models`: the provider's model ids, with details where it gives them. */
export interface FetchModelsResult {
  models?: string[]
  modelsWithInfo?: ModelInfo[]
}

/** `?action=auto-configure`: the catalog's figures and where each came from. */
export interface AutoConfigureResponse {
  suggestions: AutoConfigureResult
}

/**
 * Run a chat probe and give back the line to show, or throw the sentence to
 * show: the server's refusal, or the provider's own failure.
 */
async function runProbe(
  probe: (input: ProviderProbeInput) => Promise<{ ok: boolean; message?: string; error?: string }>,
  input: ProviderProbeInput,
  fallback: string,
): Promise<ProfileCheckResult> {
  let result: { ok: boolean; message?: string; error?: string }
  try {
    result = await probe(input)
  } catch (err) {
    throw new Error(apiErrorMessage(err, fallback))
  }
  if (!result.ok) throw new Error(result.error || fallback)
  return { message: result.message }
}

/**
 * Hook for managing profile form state and operations
 * Handles form submission, connection testing, model fetching, and testing
 *
 * `apiKeys` is the same list the modal's API Key select renders from; the form
 * needs it to tell a key it could currently *show* from one it merely still
 * holds (Bug 76). An empty list means "not loaded", never "no keys exist".
 */
export function useProfileForm(
  providers: ProviderConfig[],
  apiKeys: ApiKey[] = [],
  opening: ProfileFormData = initialFormState,
) {
  const form = useProfileDraft<ProfileFormData>(opening)

  const saveOp = useSaveProfile('connection')
  const connectOp = useAsyncOperation<ProfileCheckResult | undefined>()
  const fetchModelsOp = useAsyncOperation<FetchModelsResult | undefined>()
  const testMessageOp = useAsyncOperation<ProfileCheckResult | undefined>()
  const autoConfigureOp = useAsyncOperation<AutoConfigureResponse | undefined>()
  const fetchProviderModels = useFetchProviderModels('chat')
  const connectProbe = useProviderProbe('chat')
  const testMessageProbe = useProviderProbe('chat')

  // Get provider config requirements - returns defaults if provider not found
  const getProviderRequirements = useCallback(
    (providerName: string): ProviderRequirements => providerRequirements(providers, providerName),
    [providers]
  )

  /**
   * The editor's sampling controls as they are allowed to leave the form.
   * `temperature` / `top_p` are dropped for a provider that declares
   * `capabilities.samplingParameters: false` (the sliders are hidden there).
   * A knob left unset (null, or not a finite number) is omitted, so the
   * provider keeps its own default — a profile made with `parameters: {}` must
   * not come back from an unrelated edit capped at an invented ceiling (#256).
   */
  const samplingParameters = useCallback(
    (): Record<string, number> =>
      outboundSamplingParameters(form.formData, getProviderRequirements(form.formData.provider)),
    [getProviderRequirements, form.formData],
  )

  /**
   * The base URL as it is allowed to leave the form.
   *
   * A provider that does not require one hides the field (the editor shell's
   * address gate), so whatever is still sitting in form state belongs to
   * a provider the user has since moved off — most often the `localhost:11434`
   * that selecting Ollama auto-filled. Sending it points every probe, and the
   * saved row, at the wrong endpoint with nothing on screen to explain it, and
   * no gesture that clears it (Bug 73). The value stays in form state so
   * switching back restores it; it simply never reaches the wire.
   *
   * A provider missing from `providers` is not evidence of anything —
   * the list has not loaded, or its fetch failed — so the stored value is left
   * alone there rather than clearing a working profile on a failed fetch.
   */
  const outboundBaseUrl = useCallback(
    (): string => sharedOutboundBaseUrl(form.formData.provider, form.formData.baseUrl, providers),
    [providers, form.formData.provider, form.formData.baseUrl],
  )

  /**
   * The api key as it is allowed to leave the form. The exact twin of
   * `outboundBaseUrl`, one field over (Bug 76).
   *
   * `handleProviderChange` deliberately never clears `apiKeyId` — the value
   * stays in form state so switching back restores it — but the select cannot
   * express what is stored once the provider moves. On a keyless provider it is
   * not rendered at all; on a different hosted provider its options are
   * filtered to that provider, so the stored id matches nothing and the control
   * reads blank. Sending it anyway had the dialog saying no key was selected
   * while the wire carried one, and the save refused with
   * `API key provider does not match profile provider` — naming a field the
   * dialog does not show, with no gesture on a keyless provider that clears it.
   *
   * So: send only what the select could currently display. Absence is not
   * evidence in either list — a provider list that has not loaded is no reason
   * to judge the provider keyless, and an api-key list that has not loaded is
   * no reason to call a stored id undisplayable.
   *
   * "Keyless" here is `providerAcceptsApiKey`, not `requiresApiKey`: an
   * OpenAI-Compatible profile pointed at a hosted endpoint holds an optional
   * key, and the stricter reading silently dropped it on the way to the wire
   * (Bug 81).
   */
  const outboundApiKeyId = useCallback(
    (): string => sharedOutboundApiKeyId(form.formData.provider, form.formData.apiKeyId, providers, apiKeys),
    [providers, apiKeys, form.formData.provider, form.formData.apiKeyId],
  )

  const buildRequestBody = useCallback(
    () => connectionProfileBody(form.formData, providers, apiKeys),
    [form.formData, providers, apiKeys],
  )

  const handleConnect = useCallback(
    async (onSuccess?: (data: ProfileCheckResult) => void) => {
      const result = await connectOp.execute(async () => {
        // Validate required fields
        if (!form.formData.provider) {
          throw new Error('Provider is required')
        }

        const requirements = getProviderRequirements(form.formData.provider)

        if (requirements.requiresBaseUrl && !form.formData.baseUrl) {
          throw new Error('Base URL is required for this provider')
        }

        // Judged on what may leave, not on what is held: a key the select
        // cannot show is not a key the user chose for this provider, and
        // "API Key is required" is the honest thing to say about a blank
        // control (Bug 76).
        if (requirements.requiresApiKey && !outboundApiKeyId()) {
          throw new Error('API Key is required for this provider')
        }

        // Test the connection (the provider door's chat probe)
        return runProbe(connectProbe.mutateAsync, {
          provider: form.formData.provider,
          apiKeyId: outboundApiKeyId() || undefined,
          baseUrl: outboundBaseUrl() || undefined,
        }, 'Connection test failed')
      })

      if (result && onSuccess) {
        onSuccess(result)
      }

      return result
    },
    [form.formData, connectOp, connectProbe.mutateAsync, getProviderRequirements, outboundBaseUrl, outboundApiKeyId]
  )

  const handleFetchModels = useCallback(
    async (onSuccess?: (data: FetchModelsResult) => void) => {
      const result = await fetchModelsOp.execute(async () => {
        // Validate required fields based on provider
        const requirements = getProviderRequirements(form.formData.provider)
        if (requirements.requiresBaseUrl && !form.formData.baseUrl) {
          throw new Error('Base URL is required for this provider')
        }

        try {
          return await fetchProviderModels({
            provider: form.formData.provider,
            apiKeyId: outboundApiKeyId() || undefined,
            baseUrl: outboundBaseUrl() || undefined,
          })
        } catch (err) {
          throw new Error(apiErrorMessage(err, 'Failed to fetch models'))
        }
      })

      if (result && onSuccess) {
        onSuccess(result)
      }

      return result
    },
    [form.formData, fetchModelsOp, fetchProviderModels, getProviderRequirements, outboundBaseUrl, outboundApiKeyId]
  )

  const handleTestMessage = useCallback(
    async (onSuccess?: (data: ProfileCheckResult) => void) => {
      const result = await testMessageOp.execute(async () => {
        // Validate model name
        if (!form.formData.modelName) {
          throw new Error('Model name is required')
        }

        return runProbe(testMessageProbe.mutateAsync, {
          provider: form.formData.provider,
          apiKeyId: outboundApiKeyId() || undefined,
          baseUrl: outboundBaseUrl() || undefined,
          modelName: form.formData.modelName,
          parameters: samplingParameters(),
        }, 'Test message failed')
      })

      if (result && onSuccess) {
        onSuccess(result)
      }

      return result
    },
    [form.formData, testMessageOp, testMessageProbe.mutateAsync, outboundBaseUrl, outboundApiKeyId, samplingParameters]
  )

  const handleAutoConfigure = useCallback(
    async (onSuccess?: (data: AutoConfigureResponse) => void) => {
      const result = await autoConfigureOp.execute(async () => {
        // Validate required fields
        if (!form.formData.provider) {
          throw new Error('Provider is required')
        }

        if (!form.formData.modelName) {
          throw new Error('Model name is required')
        }

        const fetchResult = await fetchJson<AutoConfigureResponse>('/api/v1/connection-profiles?action=auto-configure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: form.formData.provider,
            modelName: form.formData.modelName,
            // The route decides what the provider's own catalog says.
            baseUrl: outboundBaseUrl() || null,
            apiKeyId: outboundApiKeyId() || null,
          }),
        })

        if (!fetchResult.ok) {
          throw new Error(fetchResult.error || 'Auto-configure failed')
        }

        return fetchResult.data
      })

      if (result && onSuccess) {
        onSuccess(result)
      }

      return result
    },
    [form.formData, autoConfigureOp, outboundBaseUrl, outboundApiKeyId]
  )

  const { save } = saveOp
  const handleSubmit = useCallback(
    async (editingId: string | null, onSuccess?: () => void) => {
      const result = await save(editingId, buildRequestBody())
      if (result && onSuccess) {
        onSuccess()
      }
      return result
    },
    [save, buildRequestBody]
  )

  return {
    form,
    saveOp,
    connectOp,
    fetchModelsOp,
    testMessageOp,
    autoConfigureOp,
    getProviderRequirements,
    buildRequestBody,
    handleConnect,
    handleFetchModels,
    handleTestMessage,
    handleAutoConfigure,
    handleSubmit,
  }
}
