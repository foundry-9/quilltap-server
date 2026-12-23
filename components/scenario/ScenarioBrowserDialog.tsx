'use client'

/**
 * The scenario browser — "Every scene on every shelf".
 *
 * Opened from the scenario dropdown's "Browse all scenarios…" entry, on both
 * the New Chat dialog and the Salon's in-chat control. Lists every scenario in
 * the instance (`GET /api/v1/scenarios?action=everywhere`), grouped by owner —
 * General, projects, groups, characters — searchable across every shelf, with
 * the highlighted scene's full body previewed (`?action=read`, one body at a
 * time, cached per ref).
 *
 * A pick that lies inside the chat's own hierarchy snaps to its native kind,
 * so the dropdown shows it under its usual heading; anything else becomes a
 * `store` selection labelled `Owner › Name`, which the dropdown shows under
 * "Elsewhere" and the server resolves by ref.
 *
 * Fetched on open with `staleTime: 0`; nothing polls.
 */

import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import ReactMarkdown from 'react-markdown'
import { BaseModal } from '@/components/ui/BaseModal'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { withArchivedParam } from '@/components/scenarios/archived-query'
import {
  SCOPE_SECTIONS,
  browserResults,
  isInHierarchy,
  pickToSelection,
  rowKey,
  scenarioMatchesSearch,
  sourceKey,
  type BrowserScenario,
  type BrowserSource,
  type ScenarioHierarchy,
  type ScenarioOwnerScope,
} from '@/lib/ui/scenario/scenario-browser'
import type { ScenarioSelection } from './types'

// The browser's rules are `lib/ui/scenario/scenario-browser.ts`, shared with the Angular app.
export { isInHierarchy, pickToSelection, scenarioMatchesSearch }
export type { BrowserScenario, BrowserSource, ScenarioHierarchy, ScenarioOwnerScope }

export interface ScenarioBrowserDialogProps {
  isOpen: boolean
  onClose: () => void
  hierarchy: ScenarioHierarchy
  onPick: (selection: ScenarioSelection) => void
}

/**
 * One scenario's body by ref (`GET /api/v1/scenarios?action=read`), cached per
 * ref. The one reader behind the browser's preview and the pickers' preview of
 * a `store` selection. Pass null to read nothing.
 */
export function useScenarioRefBody(
  ref: { mountPointId: string; path: string } | null,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: queryKeys.scenarios.ref(ref?.mountPointId ?? '', ref?.path ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<{ scenario: { body: string } }>(
        `/api/v1/scenarios?action=read&mountPointId=${encodeURIComponent(ref!.mountPointId)}&path=${encodeURIComponent(ref!.path)}`,
        { signal },
      ),
    enabled: ref !== null && options.enabled !== false,
    retry: false,
  })
}

export function ScenarioBrowserDialog({ isOpen, onClose, hierarchy, onPick }: ScenarioBrowserDialogProps) {
  const [search, setSearch] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [selectedSourceKey, setSelectedSourceKey] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<ScenarioOwnerScope, boolean>>({
    general: false,
    project: false,
    group: false,
    character: false,
  })
  const [highlight, setHighlight] = useState<{ mountPointId: string; path: string } | null>(null)
  const resultsRef = useRef<HTMLUListElement>(null)

  const { data, isLoading, error } = useQuery({
    queryKey: queryKeys.scenarios.everywhere(showArchived),
    queryFn: ({ signal }) =>
      apiFetch<{ sources: BrowserSource[] }>(
        withArchivedParam('/api/v1/scenarios?action=everywhere', showArchived),
        { signal },
      ),
    enabled: isOpen,
    staleTime: 0,
  })

  const sources = useMemo(() => data?.sources ?? [], [data])

  const results = useMemo(
    () => browserResults(sources, search, selectedSourceKey),
    [sources, search, selectedSourceKey],
  )

  // Only a highlight that is actually listed counts; one filtered away by the
  // search reads as nothing highlighted.
  const highlighted = highlight
    ? results.find((r) => r.source.mountPointId === highlight.mountPointId && r.scenario.path === highlight.path) ?? null
    : null

  const { data: preview, isLoading: previewLoading } = useScenarioRefBody(highlight, {
    enabled: isOpen && highlighted !== null,
  })

  const showAllOwners = search.trim().length > 0 || selectedSourceKey === null

  const handleUse = () => {
    if (!highlighted) return
    onPick(pickToSelection(highlighted.source, highlighted.scenario, hierarchy))
    onClose()
  }

  const moveHighlight = (delta: number) => {
    if (results.length === 0) return
    const index = highlighted ? results.indexOf(highlighted) : -1
    const next = results[Math.min(results.length - 1, Math.max(0, index + delta))]
    setHighlight({ mountPointId: next.source.mountPointId, path: next.scenario.path })
    const el = resultsRef.current?.querySelector<HTMLElement>(
      `[data-row="${CSS.escape(rowKey(next.source.mountPointId, next.scenario.path))}"]`,
    )
    el?.scrollIntoView({ block: 'nearest' })
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      moveHighlight(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      moveHighlight(-1)
    } else if (e.key === 'Enter' && highlighted) {
      e.preventDefault()
      handleUse()
    }
  }

  const footer = (
    <div className="flex gap-2 justify-end">
      <button type="button" onClick={onClose} className="qt-button-secondary">
        Cancel
      </button>
      <button type="button" onClick={handleUse} disabled={!highlighted} className="qt-button-primary">
        Use this scenario
      </button>
    </div>
  )

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Every scene on every shelf"
      maxWidth="4xl"
      showCloseButton={true}
      footer={footer}
    >
      <div onKeyDown={handleKeyDown} className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search every shelf…"
            aria-label="Search scenarios"
            className="qt-input flex-1"
            autoFocus
          />
          <label className="flex items-center gap-2 qt-text-secondary text-sm">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="qt-checkbox"
            />
            Show archived
          </label>
        </div>

        {error ? (
          <p className="qt-text-destructive text-sm">The shelves could not be reached: {error.message}</p>
        ) : isLoading ? (
          <p className="qt-text-secondary text-sm">Dusting the shelves…</p>
        ) : (
          <div className="flex flex-col sm:flex-row gap-3 min-h-0">
            {/* Sources */}
            <nav aria-label="Scenario owners" className="sm:w-56 shrink-0 max-h-48 sm:max-h-[55cqh] overflow-y-auto">
              <button
                type="button"
                onClick={() => setSelectedSourceKey(null)}
                className={`w-full text-left text-sm px-2 py-1 rounded ${selectedSourceKey === null ? 'qt-bg-surface-hover font-medium' : ''}`}
              >
                Every shelf
              </button>
              {SCOPE_SECTIONS.map(({ scope, label }) => {
                const owners = sources.filter((s) => s.scope === scope)
                if (owners.length === 0) return null
                return (
                  <div key={scope} className="mt-2">
                    <button
                      type="button"
                      onClick={() => setCollapsed((c) => ({ ...c, [scope]: !c[scope] }))}
                      aria-expanded={!collapsed[scope]}
                      className="w-full text-left text-xs uppercase tracking-wide qt-text-secondary px-2 py-1"
                    >
                      {collapsed[scope] ? '▸' : '▾'} {label}
                    </button>
                    {!collapsed[scope] && (
                      <ul>
                        {owners.map((owner) => {
                          const key = sourceKey(owner)
                          const empty = owner.scenarios.length === 0
                          return (
                            <li key={key}>
                              <button
                                type="button"
                                onClick={() => setSelectedSourceKey(key)}
                                title={empty ? 'Nothing filed here yet.' : undefined}
                                className={`w-full text-left text-sm px-2 py-1 rounded flex items-center gap-1 ${selectedSourceKey === key ? 'qt-bg-surface-hover font-medium' : ''} ${empty ? 'qt-text-secondary opacity-60' : ''}`}
                              >
                                <span className="truncate flex-1">{owner.name}</span>
                                {isInHierarchy(owner, hierarchy) && (
                                  <span className="qt-badge qt-badge-outline text-xs">in this chat</span>
                                )}
                                <span className="qt-text-secondary text-xs">{owner.scenarios.length}</span>
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                )
              })}
            </nav>

            {/* Results + preview */}
            <div className="flex-1 min-w-0 flex flex-col gap-3">
              {results.length === 0 ? (
                <p className="qt-text-secondary text-sm px-2 py-4">
                  {search.trim()
                    ? 'Nothing on that shelf answers to the name.'
                    : 'Nothing filed here yet.'}
                </p>
              ) : (
                <ul
                  ref={resultsRef}
                  role="listbox"
                  aria-label="Scenarios"
                  className="max-h-60 sm:max-h-[30cqh] overflow-y-auto border qt-border-default rounded-lg"
                >
                  {results.map(({ source, scenario }) => {
                    const isHighlighted =
                      highlighted?.source.mountPointId === source.mountPointId &&
                      highlighted.scenario.path === scenario.path
                    return (
                      <li
                        key={rowKey(source.mountPointId, scenario.path)}
                        data-row={rowKey(source.mountPointId, scenario.path)}
                        role="option"
                        aria-selected={isHighlighted}
                        onClick={() => setHighlight({ mountPointId: source.mountPointId, path: scenario.path })}
                        onDoubleClick={() => {
                          onPick(pickToSelection(source, scenario, hierarchy))
                          onClose()
                        }}
                        className={`px-3 py-2 cursor-pointer border-b qt-border-default last:border-b-0 ${isHighlighted ? 'qt-bg-surface-hover' : ''}`}
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-sm">{scenario.name}</span>
                          {scenario.isDefault && <span className="qt-badge qt-badge-secondary text-xs">default</span>}
                          {scenario.archived && <span className="qt-badge qt-badge-warning text-xs">archived</span>}
                          {showAllOwners && (
                            <span className="qt-text-secondary text-xs ml-auto">{source.name}</span>
                          )}
                        </div>
                        {scenario.description && (
                          <div className="qt-text-secondary text-xs mt-0.5">{scenario.description}</div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}

              {highlighted && (
                <div className="border qt-border-default rounded-lg qt-bg-muted/30 p-3 max-h-60 sm:max-h-[25cqh] overflow-y-auto">
                  <div className="qt-text-secondary text-xs mb-2">
                    {highlighted.source.name} › {highlighted.scenario.name}
                  </div>
                  {previewLoading ? (
                    <p className="qt-text-secondary text-sm">{highlighted.scenario.excerpt}</p>
                  ) : (
                    <div className="prose prose-sm qt-prose-auto max-w-none">
                      <ReactMarkdown>{preview?.scenario.body ?? highlighted.scenario.excerpt}</ReactMarkdown>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </BaseModal>
  )
}
