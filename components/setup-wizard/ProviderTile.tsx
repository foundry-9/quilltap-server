'use client'

import { ProviderIcon } from '@/components/image-profiles/ProviderIcon'
import type { ProviderInfo } from './useProviderWizardState'

interface ProviderTileProps {
  provider: Pick<ProviderInfo, 'id' | 'abbreviation' | 'icon'>
  /** `large` for the provider-selection cards; `small` everywhere else */
  size?: 'small' | 'large'
}

/**
 * The tile beside a provider's name in the setup wizard and Quick Setup: the
 * plugin's icon (or its abbreviation) drawn by `ProviderIcon` on a neutral
 * badge. One component for every place, so no provider is left uncoloured.
 */
export function ProviderTile({ provider, size = 'small' }: ProviderTileProps) {
  const box = size === 'large' ? 'w-10 h-10' : 'w-8 h-8'
  const icon = size === 'large' ? 'h-8 w-8' : 'h-6 w-6'
  return (
    <span
      className={`qt-badge-secondary ${box} p-1 rounded-lg shrink-0`}
      data-provider-tile={provider.id}
      aria-hidden="true"
    >
      <ProviderIcon
        provider={provider.id}
        iconData={provider.icon ?? undefined}
        abbreviation={provider.abbreviation}
        className={icon}
      />
    </span>
  )
}
