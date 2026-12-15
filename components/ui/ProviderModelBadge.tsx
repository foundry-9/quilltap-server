'use client'

import type { ReactNode } from 'react'
import { ProviderIcon } from '@/components/providers/ProviderIcon'
import { Tooltip } from '@/components/ui/Tooltip'

interface ProviderModelBadgeProps {
  /** Provider name (e.g., 'openai', 'anthropic') */
  provider?: string | null
  /** Model name to display (e.g., 'gpt-4o', 'claude-sonnet-4-20250514') */
  modelName?: string | null
  /** Badge size: 'xs' for under chat avatars, 'sm' for sidebar/cards */
  size?: 'xs' | 'sm'
  /** Optional native-tooltip override (defaults to "provider: modelName"); ignored with `tooltip` */
  title?: string
  /**
   * A full-width row whose name wraps (at most two lines) instead of being cut
   * off at a fixed width: for a card with room to read it in full.
   */
  wrap?: boolean
  /**
   * Contents of a Quilltap tooltip for the badge. When given, the badge sets
   * no native `title`; when absent, the native one is kept.
   */
  tooltip?: ReactNode
}

const sizeConfig = {
  xs: { icon: 'h-3 w-3', text: 'text-[10px]' },
  sm: { icon: 'h-3.5 w-3.5', text: 'text-xs' },
}

/**
 * Reusable badge showing a provider icon and model name.
 * Gracefully returns null when provider is falsy (e.g., old messages or user messages).
 */
export function ProviderModelBadge({ provider, modelName, size = 'xs', title: titleOverride, wrap, tooltip }: ProviderModelBadgeProps) {
  if (!provider) return null

  const { icon: iconClass, text: textClass } = sizeConfig[size]
  const nativeTitle = tooltip ? undefined : titleOverride || `${provider}: ${modelName || 'unknown'}`

  const badge = wrap ? (
    <span className={`qt-model-badge-wrap qt-text-secondary ${textClass}`} title={nativeTitle}>
      <ProviderIcon provider={provider} className={`${iconClass} shrink-0`} />
      {modelName && <span className="qt-model-badge-wrap-name">{modelName}</span>}
    </span>
  ) : (
    <span className={`inline-flex items-center gap-1 qt-text-secondary ${textClass}`} title={nativeTitle}>
      <ProviderIcon provider={provider} className={iconClass} />
      {modelName && <span className="truncate max-w-[8rem]">{modelName}</span>}
    </span>
  )

  if (!tooltip) return badge
  return (
    <Tooltip content={tooltip} anchorClassName={wrap ? 'qt-model-badge-wrap-anchor' : ''}>
      {badge}
    </Tooltip>
  )
}
