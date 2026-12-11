'use client'

import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useProvidersQuery, type ImageProfileRow } from '@/lib/hooks/use-profiles'
import { isProfileUsable, type ProviderKeyFacts } from '@/lib/profiles/usability'
import { pickProfileId } from '@/lib/profiles/pick'
import { ProviderIcon } from '@/components/providers/ProviderIcon'
import { findProvider } from '@/components/providers/find-provider'
import { ProfileOption } from '@/components/ui/ProfileOption'

/** A provider as `GET /api/v1/providers` lists it, as far as the key question reads one. */
interface ProviderKeyRow extends ProviderKeyFacts {
  name: string
  legacyNames?: string[]
}

const NO_PROVIDERS: ProviderKeyRow[] = []


interface ImageProfilePickerProps {
  value?: string | null
  onChange?: (profileId: string | null) => void
  characterId?: string
  userCharacterId?: string
  disabled?: boolean
  /**
   * When nothing is selected yet, select the instance's default profile once
   * the list loads (a one-off image generator). Leave off where an empty
   * value means something — "use the fallback chain" or "none".
   */
  preselectDefault?: boolean
}

export function ImageProfilePicker({
  value,
  onChange,
  characterId,
  userCharacterId,
  disabled,
  preselectDefault,
}: ImageProfilePickerProps) {
  // The server orders the list by tag match for the given characters, so the
  // fetch is keyed on them; the key sits under `imageProfiles.all`, so a profile
  // created or deleted anywhere refreshes this picker.
  const {
    data: profiles = [],
    isLoading: loading,
    error: queryError,
  } = useQuery({
    queryKey: queryKeys.imageProfiles.sorted(characterId, userCharacterId),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams()
      if (characterId) params.set('sortByCharacter', characterId)
      if (userCharacterId) params.set('sortByUserCharacter', userCharacterId)
      const query = params.toString()
      return apiFetch<{ profiles?: ImageProfileRow[] }>(
        `/api/v1/image-profiles${query ? `?${query}` : ''}`,
        { signal },
      )
    },
    select: (data) => data.profiles ?? [],
  })
  const error = queryError ? queryError.message || 'Failed to fetch profiles' : null

  // Provider facts for "does this profile need a key"; until they load, every
  // provider is taken to need one.
  const { data: providers = NO_PROVIDERS } = useProvidersQuery<ProviderKeyRow>({ staleTime: Infinity })

  const preselected = useRef(false)
  useEffect(() => {
    if (!preselectDefault || preselected.current || loading || value) return
    // Usable: the key the list resolved (`apiKey`, present only while its row
    // exists), or a provider that needs none.
    const fallbackId = pickProfileId(profiles, {
      usable: (p) => isProfileUsable({ apiKeyId: p.apiKey?.id ?? null }, findProvider(providers, p.provider)),
      lastResort: 'none',
    })
    if (!fallbackId) return
    preselected.current = true
    onChange?.(fallbackId)
  }, [preselectDefault, loading, value, profiles, providers, onChange])

  if (loading) {
    return (
      <div className="flex items-center gap-2 qt-text-secondary">
        <div className="h-4 w-4 animate-spin rounded-full border-2 border-ring border-r-transparent"></div>
        Loading profiles...
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <select
        aria-label="Image profile"
        value={value || ''}
        onChange={e => onChange?.(e.target.value || null)}
        disabled={disabled}
        className="qt-select disabled:opacity-50"
      >
        <option value="">No image generation</option>
        {profiles.map(profile => (
          <ProfileOption
            key={profile.id}
            profile={profile}
            label={`${profile.name} (${profile.modelName})${profile.isDefault ? ' [Default]' : ''}`}
          />
        ))}
      </select>

      {error && <p className="qt-text-destructive text-sm">{error}</p>}

      {profiles.length === 0 && !loading && !error && (
        <p className="text-sm qt-text-secondary">
          No image profiles available. Create one in Settings first.
        </p>
      )}

      {/* Show selected profile details */}
      {value && profiles.length > 0 && (
        <div className="mt-3 p-3 rounded-md border qt-bg-info/10 qt-border-info">
          {(() => {
            const selected = profiles.find(p => p.id === value)
            if (!selected) return null

            return (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <ProviderIcon provider={selected.provider} />
                  <div>
                    <p className="font-medium text-sm qt-text">{selected.name}</p>
                    <p className="text-xs qt-text-secondary">{selected.modelName}</p>
                  </div>
                </div>
              </div>
            )
          })()}
        </div>
      )}
    </div>
  )
}
