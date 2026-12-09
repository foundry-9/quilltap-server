'use client'

/**
 * WebSearchProviderSelect
 *
 * A native `<select>` of the installed search providers that can run (an active
 * API key, or none needed), for choosing which one the `search_web` tool uses.
 * Used at all three levels (#433): the global setting (Settings → Games &
 * Tools → Web Search Provider), the project page (Model Behavior) and the chat
 * sidebar. The empty value means "inherit" or "automatic" — the caller names it
 * via `inheritLabel`, which may be a function of the providers' display names
 * (the chat sidebar names the provider Inherit gives). A saved choice that can
 * no longer run is shown as passed over, which is what the server does.
 *
 * Callers supply the accessible name: a `<label htmlFor={id}>` or
 * `ariaLabelledBy`.
 */

import { useWebSearchSettings } from '@/lib/hooks/use-web-search-settings'

interface WebSearchProviderSelectProps {
  id?: string
  ariaLabelledBy?: string
  value: string | null | undefined
  onChange: (providerName: string | null) => void
  /** The empty option's label, or a function of a provider name → its display name. */
  inheritLabel: string | ((displayNameOf: (providerName: string) => string) => string)
  disabled?: boolean
  className?: string
  title?: string
}

export function WebSearchProviderSelect({
  id,
  ariaLabelledBy,
  value,
  onChange,
  inheritLabel,
  disabled,
  className = 'qt-select w-full max-w-md',
  title,
}: WebSearchProviderSelectProps) {
  const { data, isLoading } = useWebSearchSettings()
  const providers = data?.providers ?? []
  const selected = value ?? ''
  const selectedProvider = providers.find((p) => p.providerName === selected)
  const selectedUnusable = !isLoading && selected !== '' && !selectedProvider?.ready
  const emptyLabel = typeof inheritLabel === 'function'
    ? inheritLabel((name) => providers.find((p) => p.providerName === name)?.displayName ?? name)
    : inheritLabel

  return (
    <select
      id={id}
      aria-labelledby={ariaLabelledBy}
      className={className}
      value={selected}
      title={title}
      disabled={disabled || isLoading}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">{emptyLabel}</option>
      {selectedUnusable && (
        <option value={selected}>
          {selectedProvider
            ? `${selectedProvider.displayName} — no API key, so passed over`
            : `${selected} — no longer installed, so passed over`}
        </option>
      )}
      {providers.filter((p) => p.ready).map((p) => (
        <option key={p.providerName} value={p.providerName}>
          {p.displayName}
        </option>
      ))}
    </select>
  )
}
