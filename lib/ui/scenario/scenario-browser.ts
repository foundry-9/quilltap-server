/**
 * The scenario browser's rules, shared by the React and Angular dialogs: what
 * `GET /api/v1/scenarios?action=everywhere` lists, which owners the chat's own
 * dropdown already offers, what a pick becomes, and which rows a search shows.
 *
 * Pure and client-safe.
 *
 * @module lib/ui/scenario/scenario-browser
 */

import type { ScenarioSelection } from './scenario-selection'

export type ScenarioOwnerScope = 'general' | 'project' | 'group' | 'character'

/** One row of the instance-wide catalogue (no body). */
export interface BrowserScenario {
  path: string
  scenarioId?: string
  filename: string
  name: string
  description?: string
  isDefault: boolean
  archived: boolean
  excerpt: string
  updatedAt: string
}

/** One owner's shelf. */
export interface BrowserSource {
  scope: ScenarioOwnerScope
  id: string | null
  name: string
  mountPointId: string
  scenarios: BrowserScenario[]
  warnings: string[]
}

/** The owners the chat's picker already offers without browsing. */
export interface ScenarioHierarchy {
  projectId?: string | null
  groupIds?: string[]
  /** The single LLM character, when the room holds exactly one. */
  characterId?: string | null
}

/** One listed scenario and the shelf it stands on. */
export interface BrowserResult {
  source: BrowserSource
  scenario: BrowserScenario
}

export const SCOPE_SECTIONS: Array<{ scope: ScenarioOwnerScope; label: string }> = [
  { scope: 'general', label: 'General' },
  { scope: 'project', label: 'Projects' },
  { scope: 'group', label: 'Groups' },
  { scope: 'character', label: 'Characters' },
]

export const sourceKey = (s: Pick<BrowserSource, 'scope' | 'id'>) => `${s.scope}:${s.id ?? ''}`
export const rowKey = (mountPointId: string, path: string) => `${mountPointId}|${path}`

/** True when the chat's dropdown already offers this owner's shelf. */
export function isInHierarchy(source: Pick<BrowserSource, 'scope' | 'id'>, hierarchy: ScenarioHierarchy): boolean {
  switch (source.scope) {
    case 'general':
      return true
    case 'project':
      return !!source.id && source.id === hierarchy.projectId
    case 'group':
      return !!source.id && (hierarchy.groupIds ?? []).includes(source.id)
    case 'character':
      return !!source.id && source.id === hierarchy.characterId
    default:
      return false
  }
}

/**
 * Turn a browser pick into the selection the dropdown holds: the native kind
 * when the pick is in the chat's hierarchy, a `store` selection otherwise.
 */
export function pickToSelection(
  source: BrowserSource,
  scenario: BrowserScenario,
  hierarchy: ScenarioHierarchy,
): ScenarioSelection {
  if (isInHierarchy(source, hierarchy)) {
    if (source.scope === 'general') return { kind: 'general', path: scenario.path }
    if (source.scope === 'project') return { kind: 'project', path: scenario.path }
    if (source.scope === 'group' && source.id) return { kind: 'group', groupId: source.id, path: scenario.path }
    if (source.scope === 'character' && scenario.scenarioId) {
      return { kind: 'character', scenarioId: scenario.scenarioId }
    }
  }
  return {
    kind: 'store',
    mountPointId: source.mountPointId,
    path: scenario.path,
    label: `${source.name} › ${scenario.name}`,
  }
}

/** Case-insensitive match on name, description, excerpt and owner name. */
export function scenarioMatchesSearch(source: BrowserSource, scenario: BrowserScenario, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [scenario.name, scenario.description ?? '', scenario.excerpt, source.name].some((field) =>
    field.toLowerCase().includes(q),
  )
}

/** The rows on show: the chosen shelf's, or every shelf's while a search is typed. */
export function browserResults(
  sources: readonly BrowserSource[],
  search: string,
  selectedSourceKey: string | null,
): BrowserResult[] {
  const searching = search.trim().length > 0
  const rows: BrowserResult[] = []
  for (const source of sources) {
    if (!searching && selectedSourceKey && sourceKey(source) !== selectedSourceKey) continue
    for (const scenario of source.scenarios) {
      if (scenarioMatchesSearch(source, scenario, search)) rows.push({ source, scenario })
    }
  }
  return rows
}
