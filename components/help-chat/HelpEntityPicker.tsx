'use client'

/**
 * HelpEntityPicker
 *
 * When a help navigation link contains a parameterised URL (e.g. /aurora/:id?section=prompts),
 * this component fetches the relevant entity list and lets the user pick one.
 * Once selected, the :id param is replaced with the real ID and navigation proceeds.
 */

import { useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch, ApiFetchError } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useCharactersList } from '@/lib/hooks/use-characters-list'
import { useProjectsQuery } from '@/lib/hooks/use-projects'
import { Icon } from '@/components/ui/icon'
import type { ChatListResponse } from '@/lib/api/contract/responses/chats'
import { findParamRoute, hasParamSegments } from '@/lib/help-guide/help-links'

export { hasParamSegments }

const CHATS_URL = '/api/v1/chats'

interface EntityItem {
  id: string
  label: string
}

interface HelpEntityPickerProps {
  /** The parameterised URL template, e.g. /aurora/:id?section=prompts */
  urlTemplate: string
  /** Called with the resolved (real) URL once the user picks an entity */
  onSelect: (resolvedUrl: string) => void
  /** Called when the user dismisses the picker */
  onCancel: () => void
}

export function HelpEntityPicker({ urlTemplate, onSelect, onCancel }: HelpEntityPickerProps) {
  const route = useMemo(() => findParamRoute(urlTemplate), [urlTemplate])
  const [filter, setFilter] = useState('')

  type Row = Record<string, unknown>
  const source = route?.source
  const charactersQuery = useCharactersList<Row>(undefined, { enabled: source === 'characters' })
  const projectsQuery = useProjectsQuery<Row>({ enabled: source === 'projects' })
  const chatsQuery = useQuery({
    queryKey: queryKeys.helpChat.entity(CHATS_URL),
    queryFn: ({ signal }) => apiFetch<ChatListResponse>(CHATS_URL, { signal }),
    select: (data) => data.chats ?? [],
    enabled: source === 'chats',
  })
  const active = source === 'characters' ? charactersQuery : source === 'projects' ? projectsQuery : chatsQuery
  const { data: rows, isLoading, error: loadError } = active

  const items = useMemo(() => {
    if (!route || !rows) return []
    return rows.map((item: Row) => ({
      id: route.getId(item),
      label: route.getLabel(item),
    }))
  }, [route, rows])

  const error = !route ? 'Unknown entity type' : (loadError ? ((loadError as ApiFetchError | null)?.message ?? 'Failed to load') : null)
  const loading = isLoading

  const filtered = useMemo(() => {
    if (!filter) return items
    const lower = filter.toLowerCase()
    return items.filter((i: EntityItem) => i.label.toLowerCase().includes(lower))
  }, [items, filter])

  const handleSelect = (id: string) => {
    if (!route) return
    onSelect(route.buildUrl(urlTemplate, id))
  }

  return (
    <div className="qt-help-entity-picker-backdrop" onClick={onCancel}>
      <div
        className="qt-help-entity-picker"
        onClick={e => e.stopPropagation()}
      >
        <div className="qt-help-entity-picker-header">
          <span>Select a {route?.entityLabel || 'item'}</span>
          <button
            aria-label="Cancel"
            type="button"
            onClick={onCancel}
            className="p-0.5 rounded qt-hover-accent qt-text-secondary transition-colors"
          >
            <Icon name="close" className="w-3.5 h-3.5" />
          </button>
        </div>

        {items.length > 5 && (
          <div className="px-2 pb-1">
            <input
              type="text"
              aria-label="Filter list"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              placeholder={`Filter ${route?.entityLabel?.toLowerCase() || 'item'}s...`}
              className="qt-help-entity-picker-filter"
              autoFocus
            />
          </div>
        )}

        <div className="qt-help-entity-picker-list">
          {loading && (
            <div className="text-xs qt-text-secondary text-center py-3 italic">
              Loading...
            </div>
          )}
          {error && (
            <div className="text-xs qt-text-destructive text-center py-3">
              {error}
            </div>
          )}
          {!loading && !error && filtered.length === 0 && (
            <div className="text-xs qt-text-secondary text-center py-3">
              {filter ? 'No matches' : `No ${route?.entityLabel?.toLowerCase() || 'item'}s found`}
            </div>
          )}
          {filtered.map((item: EntityItem) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              className="qt-help-entity-picker-item"
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
