'use client'

import { useProvidersQuery } from '@/lib/hooks/use-profiles'
import { findProvider } from '@/components/providers/find-provider'
import { EMPTY_PROVIDERS, mapProviders, type ProviderInfo } from '@/lib/ui/provider-mark'

/**
 * The list of available providers with their icon data — a narrowing `select`
 * over the shared providers list (`useProvidersQuery`); a long staleTime keeps
 * its "fetch once, share everywhere" reference-data feel.
 */
export function useProviders() {
  const { data: providers = EMPTY_PROVIDERS, isLoading: loading } = useProvidersQuery<
    Record<string, unknown>,
    ProviderInfo[]
  >({ select: mapProviders, staleTime: Infinity })

  return {
    providers,
    loading,
    getProviderDisplayName(name: string): string {
      return findProvider(providers, name)?.displayName || name
    },
  }
}
