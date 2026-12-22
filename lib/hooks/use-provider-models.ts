'use client'

/**
 * The browser's door to the provider door: a provider's model list and a
 * probe, for any kind of profile, through `POST /api/v1/models` (list) and
 * `POST /api/v1/models?action=probe` (probe).
 *
 * - {@link useProviderModels}: a query, keyed by `queryKeys.providerModels`,
 *   for a list a view shows as it renders (an editor's model picker).
 * - {@link useFetchProviderModels}: the same query fetched now, for a list a
 *   button asks for (Fetch Models); it goes through the same key and request.
 * - {@link useProviderProbe}: a mutation for a probe (Connect, Test Message,
 *   Validate). Probe variables are not kept once it settles.
 * - {@link requestProviderModels} / {@link requestProviderProbe}: the two
 *   requests themselves, for code that is not a component (the setup wizard's
 *   `wizard-api.ts`). The hooks above use them; nothing else in the browser
 *   asks a provider for its models or probes it.
 *
 * A list is asked with a stored key (`apiKeyId`) or none; only a probe takes
 * an unsaved key (`apiKey`), which never enters a query key or the cache.
 *
 * Client code: it imports nothing from `lib/plugins/` but types.
 */

import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import type { ProviderCapability } from '@/lib/schemas/provider-kind'
import type { ModelListSource } from '@/lib/plugins/provider-door'
// The two requests and their types live in `lib/ui/provider-models.ts`, which
// the Angular app shares (5.0 port, spec 2 §5.4).
import {
  requestProviderModels,
  requestProviderProbe,
  type ProviderModelsTarget,
  type ProviderModelsResponse,
  type ProviderProbeInput,
  type ProviderProbeResponse,
} from '@/lib/ui/provider-models'

export type { ProviderCapability, ModelListSource }
export { requestProviderModels, requestProviderProbe }
export type { ProviderModelsTarget, ProviderModelsResponse, ProviderProbeInput, ProviderProbeResponse }

function listKey(capability: ProviderCapability, target: ProviderModelsTarget) {
  return queryKeys.providerModels.list(
    capability,
    target.provider,
    target.apiKeyId || null,
    target.baseUrl || null,
    target.source ?? 'auto',
  )
}

/**
 * A provider's model list for a view to show. `target` null (or
 * `enabled: false`) asks nothing. Not retried, and not refetched when the
 * window regains focus: a list is asked again when the target changes or the
 * caller refetches.
 */
export function useProviderModels(
  capability: ProviderCapability,
  target: ProviderModelsTarget | null,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: target ? listKey(capability, target) : [...queryKeys.providerModels.all, capability, 'none'],
    queryFn: ({ signal }) => requestProviderModels(capability, target as ProviderModelsTarget, signal),
    enabled: !!target && options.enabled !== false,
    retry: false,
    refetchOnWindowFocus: false,
  })
}

/**
 * Fetch a provider's model list now, through the same query key and request
 * as {@link useProviderModels} (a Fetch Models button). Always asks afresh.
 */
export function useFetchProviderModels(capability: ProviderCapability) {
  const queryClient = useQueryClient()
  return useCallback(
    (target: ProviderModelsTarget) =>
      queryClient.fetchQuery({
        queryKey: listKey(capability, target),
        queryFn: ({ signal }) => requestProviderModels(capability, target, signal),
        staleTime: 0,
        retry: false,
      }),
    [queryClient, capability],
  )
}

/** Probe a provider (a mutation). Its variables are dropped once it settles. */
export function useProviderProbe(capability: ProviderCapability) {
  return useMutation({
    mutationFn: (input: ProviderProbeInput) => requestProviderProbe(capability, input),
    gcTime: 0,
    retry: false,
  })
}
