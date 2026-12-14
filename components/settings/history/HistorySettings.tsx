'use client'

/**
 * The running history's settings card (`instance_settings['history']`): the
 * engine that drafts sweeps, scene closes and standing-facts proposals; the
 * soft cap on each history's standing facts; and how many entries an opening
 * recap's Recent History list carries. The PUT merges over the stored value,
 * so each control sends only its own field.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { useConnectionProfiles } from '@/hooks/useConnectionProfiles'
import { BoundedNumberInstanceSetting } from '@/components/settings/chat-settings/components/BoundedNumberInstanceSetting'
import { HistorySettingsSchema } from '@/lib/schemas/settings.types'

const SETTINGS_URL = '/api/v1/settings/history'
const DEFAULTS = HistorySettingsSchema.parse({})
const CAP = HistorySettingsSchema.shape.standingFactsCapWords.unwrap()
const RECENT = HistorySettingsSchema.shape.recentEntries.unwrap()

interface HistorySettingsResponse {
  profileId?: string | null
  standingFactsCapWords?: number
  recentEntries?: number
}

function HistoryEngineSetting() {
  const queryClient = useQueryClient()
  const { profiles, loading } = useConnectionProfiles()
  const { data, isLoading } = useQuery({
    queryKey: queryKeys.settings.history,
    queryFn: ({ signal }) => apiFetch<HistorySettingsResponse>(SETTINGS_URL, { signal }),
  })

  const save = useMutation({
    mutationFn: (profileId: string | null) =>
      apiFetch<HistorySettingsResponse>(SETTINGS_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId }),
      }),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.settings.history, settings)
      showSuccessToast('The record-keeper’s engine is saved')
    },
    onError: (err) => showErrorToast(apiErrorMessage(err, 'Failed to save the history settings')),
  })

  if (isLoading) return null
  const selected = data?.profileId ?? ''
  const missing = !loading && selected !== '' && !profiles.some(p => p.id === selected)

  return (
    <div className="space-y-2">
      <label htmlFor="history-engine" className="qt-text-label block">
        Drafting profile
      </label>
      <p className="qt-text-small qt-text-muted">
        The model that reads the day&rsquo;s conversations for each history, drafts a closed
        scene&rsquo;s items, and proposes changes to the standing facts. Left to its own devices, each
        conversation is read by its own main engine.
      </p>
      <select
        id="history-engine"
        className="qt-select w-full max-w-md"
        value={selected}
        disabled={save.isPending || loading}
        onChange={e => save.mutate(e.target.value || null)}
      >
        <option value="">Each chat&rsquo;s own profile</option>
        {missing && <option value={selected}>(a profile that has since left the building)</option>}
        {profiles.map(p => (
          <option key={p.id} value={p.id}>
            {p.name} ({p.provider}{p.modelName ? ` • ${p.modelName}` : ''})
          </option>
        ))}
      </select>
    </div>
  )
}

export function HistorySettings() {
  return (
    <div className="space-y-6">
      <HistoryEngineSetting />
      <BoundedNumberInstanceSetting
        queryKey={queryKeys.settings.history}
        url={SETTINGS_URL}
        field="standingFactsCapWords"
        defaultValue={DEFAULTS.standingFactsCapWords}
        min={CAP.minValue ?? 100}
        max={CAP.maxValue ?? undefined}
        loadFailureMessage="Failed to load the history settings"
        saveFailureMessage="Failed to save the history settings"
        successToast="Standing facts cap saved"
        inputId="history-standing-cap"
        loadingText={<>Consulting the archivist&hellip;</>}
        intro={
          <>
            Each history keeps a short file of what is true now, and every character in its scope carries
            that file in every prompt. Proposed changes are asked to stay under this length, and the history
            card raises an eyebrow when they do not.
          </>
        }
        label="Keep each history’s standing facts under"
        unit="words"
        footnote={<>A soft cap: nothing is cut when a file runs long, but the prompt&rsquo;s overall ceiling may trim it.</>}
      />
      <BoundedNumberInstanceSetting
        queryKey={queryKeys.settings.history}
        url={SETTINGS_URL}
        field="recentEntries"
        defaultValue={DEFAULTS.recentEntries}
        min={RECENT.minValue ?? 0}
        max={RECENT.maxValue ?? undefined}
        loadFailureMessage="Failed to load the history settings"
        saveFailureMessage="Failed to save the history settings"
        successToast="Recent History length saved"
        inputId="history-recent-entries"
        loadingText={<>Consulting the archivist&hellip;</>}
        intro={
          <>
            At the start of a conversation, each character is shown the newest entries from the histories
            they share, so they arrive knowing the latest news. Zero leaves the list out.
          </>
        }
        label="Show up to"
        unit="recent entries"
        footnote={<>Entries filed together by one sweep or one closed scene count as one.</>}
      />
    </div>
  )
}
