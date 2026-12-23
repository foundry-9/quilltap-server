'use client'

/**
 * The attention strip — a row of chips above the Settings rail, one per
 * condition the page can already know, in a fixed order:
 *
 *  1. a connection, image or embedding profile whose key is missing or whose
 *     provider plugin is absent;
 *  2. the Concierge off duty;
 *  3. memories awaiting an embedding backfill;
 *  4. a failed background task;
 *  5. a plugin that failed to load.
 *
 * Each chip names the condition and links to the card that fixes it. Nothing
 * lit, nothing rendered. The queries are the cards' own (same `queryKeys`, same
 * URLs), so the cache is shared with them. `useAttentionChips` also feeds the
 * default-group rule: `/settings` with no parameters opens the first lit
 * chip's group.
 *
 * @module components/settings/AttentionStrip
 */

import { useMemo } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useApiKeysQuery, useProvidersQuery } from '@/lib/hooks/use-profiles'
import { usePluginsQuery } from '@/lib/hooks/use-plugins'
import {
  attentionChipHref,
  attentionChips,
  findTroubledProfiles,
  type AttentionApiKeyRow,
  type AttentionChip,
  type AttentionConditionId,
  type AttentionProfileRow,
  type AttentionProviderRow,
  type BackfillProgressResponse,
  type TasksQueueStatsResponse,
} from '@/lib/settings/attention'
import { useChatSettingsContext } from '@/components/settings/chat-settings/ChatSettingsProvider'
import { Icon } from '@/components/ui/icon'

export { findTroubledProfiles }
export type { AttentionChip, AttentionConditionId }

export function useAttentionChips(): { chips: AttentionChip[]; ready: boolean } {
  const { settings, loading, connectionProfiles, imageProfiles, embeddingProfiles, loadingProfiles } =
    useChatSettingsContext()

  const apiKeys = useApiKeysQuery<AttentionApiKeyRow>()
  const providers = useProvidersQuery<AttentionProviderRow>({ staleTime: Infinity })
  const backfill = useQuery({
    queryKey: queryKeys.memories.backfillProgress,
    queryFn: ({ signal }) =>
      apiFetch<BackfillProgressResponse>(
        '/api/v1/memories?action=backfill-embeddings',
        { signal },
      ),
  })
  const tasks = useQuery({
    queryKey: queryKeys.system.tasksQueue,
    queryFn: ({ signal }) =>
      apiFetch<TasksQueueStatsResponse>('/api/v1/system/tools?action=tasks-queue', { signal }),
  })
  const plugins = usePluginsQuery()

  const ready =
    !loading &&
    !loadingProfiles &&
    !apiKeys.isLoading &&
    !providers.isLoading &&
    !backfill.isLoading &&
    !tasks.isLoading &&
    !plugins.isLoading

  const chips = useMemo(
    () =>
      attentionChips({
        settings,
        apiKeys: apiKeys.data,
        providers: providers.data,
        connectionProfiles: connectionProfiles as AttentionProfileRow[],
        imageProfiles: imageProfiles as AttentionProfileRow[],
        embeddingProfiles: embeddingProfiles as AttentionProfileRow[],
        backfill: backfill.data,
        tasks: tasks.data,
        plugins: plugins.data,
      }),
    [
      apiKeys.data,
      providers.data,
      connectionProfiles,
      imageProfiles,
      embeddingProfiles,
      settings,
      backfill.data,
      tasks.data,
      plugins.data,
    ],
  )

  return { chips, ready }
}

export function AttentionStrip({
  chips,
  onSelect,
}: {
  chips: AttentionChip[]
  /** Open the chip's card in place (the page owns navigation inside itself). */
  onSelect?: (chip: AttentionChip) => void
}) {
  if (chips.length === 0) return null
  return (
    <ul className="qt-settings-attention" aria-label="Settings that need attention">
      {chips.map((c) => (
        <li key={c.id}>
          <Link
            href={attentionChipHref(c)}
            className="qt-settings-attention-chip"
            data-condition={c.id}
            onClick={(e) => {
              if (!onSelect) return
              e.preventDefault()
              onSelect(c)
            }}
          >
            <Icon name="alert-triangle" className="w-4 h-4" />
            <span>{c.label}</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
