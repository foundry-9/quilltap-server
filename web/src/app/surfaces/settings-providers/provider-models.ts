/**
 * The browser's door to the provider door: a provider's model list and a
 * probe, for any kind of profile. The port of
 * `lib/hooks/use-provider-models.ts`; the two requests are
 * `lib/ui/provider-models.ts`, which both UIs call. Each function is called in
 * an injection context.
 *
 * A list is asked with a stored key (`apiKeyId`) or none; only a probe takes
 * an unsaved key (`apiKey`), which never enters a query key or the cache.
 */

import { inject } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import {
  requestProviderModels,
  requestProviderProbe,
  type ProviderCapability,
  type ProviderModelsTarget,
  type ProviderProbeInput,
} from '@/lib/ui/provider-models';

function listKey(capability: ProviderCapability, target: ProviderModelsTarget) {
  return queryKeys.providerModels.list(
    capability,
    target.provider,
    target.apiKeyId || null,
    target.baseUrl || null,
    target.source ?? 'auto',
  );
}

/**
 * A provider's model list for a view to show, followed as `target` changes;
 * null asks nothing. Not retried, and not refetched when the window regains
 * focus: a list is asked again when the target changes or the caller
 * refetches.
 */
export function injectProviderModels(capability: ProviderCapability, target: () => ProviderModelsTarget | null) {
  return injectQuery(() => {
    const asked = target();
    return {
      queryKey: asked ? listKey(capability, asked) : [...queryKeys.providerModels.all, capability, 'none'],
      queryFn: ({ signal }: { signal: AbortSignal }) => requestProviderModels(capability, asked as ProviderModelsTarget, signal),
      enabled: !!asked,
      retry: false,
      refetchOnWindowFocus: false,
    };
  });
}

/**
 * Fetch a provider's model list now, through the same query key and request
 * as {@link injectProviderModels} (a Fetch Models button). Always asks afresh.
 */
export function injectFetchProviderModels(capability: ProviderCapability) {
  const queryClient = inject(QueryClient);
  return (target: ProviderModelsTarget) =>
    queryClient.fetchQuery({
      queryKey: listKey(capability, target),
      queryFn: ({ signal }) => requestProviderModels(capability, target, signal),
      staleTime: 0,
      retry: false,
    });
}

/** Probe a provider (a mutation). Its variables are dropped once it settles. */
export function injectProviderProbe(capability: () => ProviderCapability) {
  return injectMutation(() => ({
    mutationFn: (input: ProviderProbeInput) => requestProviderProbe(capability(), input),
    gcTime: 0,
    retry: false,
  }));
}
