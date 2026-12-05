'use client'

import { useId } from 'react'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { getErrorMessage } from '@/lib/error-utils'
import { WebSearchProviderSelect } from '@/components/web-search/WebSearchProviderSelect'
import { useSaveWebSearchSettings, useWebSearchSettings } from '@/lib/hooks/use-web-search-settings'

/**
 * The instance-wide choice of search provider for the `search_web` tool
 * (`instance_settings['webSearch']`, #433). A project and a chat may each
 * name their own, the narrower winning; a choice that cannot run, or whose
 * search fails, falls through to the next. Covers the `search_web` tool only —
 * a profile's native web search goes through the LLM provider instead.
 */
export function WebSearchSettings() {
  const id = useId()
  const { data, isLoading, isError } = useWebSearchSettings()
  const save = useSaveWebSearchSettings()
  const providers = data?.providers ?? []
  const ready = providers.filter((p) => p.ready)

  if (isLoading) {
    return <div className="qt-text-secondary py-2">Consulting the switchboard&hellip;</div>
  }
  if (isError) {
    return <div className="qt-text-small qt-text-destructive">Failed to load web search settings</div>
  }

  return (
    <div className="space-y-3">
      <p className="qt-text-small qt-text-muted">
        When a character reaches for the <code>search_web</code> tool, some wire service must carry the
        query out into the world. Name the one you favour here. A project may name another for its own
        chats, and a chat for itself &mdash; the nearer choice wins. Should the chosen service be
        missing its key or come back empty-handed, Quilltap quietly tries the next in line rather than
        leave the character in the lurch.
      </p>
      <label htmlFor={`${id}-provider`} className="qt-text-label block">
        Web search provider
      </label>
      <WebSearchProviderSelect
        id={`${id}-provider`}
        value={data?.providerName ?? null}
        onChange={(providerName) =>
          save.mutate(providerName, {
            onSuccess: () => showSuccessToast('Web search provider saved'),
            onError: (err) => {
              console.warn('[WebSearchSettings] Save failed', { error: getErrorMessage(err) })
              showErrorToast(getErrorMessage(err, 'Failed to save web search settings'))
            },
          })
        }
        inheritLabel="Automatic (the first one with a key)"
        disabled={save.isPending}
      />
      {providers.length === 0 ? (
        <p className="qt-text-small">
          No search provider plugin is installed, so there is nothing to choose between.
        </p>
      ) : ready.length === 0 ? (
        <p className="qt-text-small">
          None of the installed providers has an API key yet. Add one under API Keys and it will appear
          here.
        </p>
      ) : null}
      <p className="qt-text-small qt-text-muted">
        This governs the <code>search_web</code> tool alone. A connection profile set to use its
        provider&rsquo;s own native web search goes by that road instead and pays this setting no mind.
      </p>
    </div>
  )
}
