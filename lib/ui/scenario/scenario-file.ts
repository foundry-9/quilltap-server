/**
 * One scenario file as a scenarios shelf lists it, and what the shelf sends to
 * change it. Shared by every scenario shelf (General's page, a project's card,
 * a group's card): the on-disk shape is the same in every scope, only the store
 * behind the `Scenarios/` folder differs.
 *
 * Pure and client-safe.
 *
 * @module lib/ui/scenario/scenario-file
 */

import { withArchivedParam } from './archived-query'

export interface Scenario {
  path: string
  filename: string
  name: string
  description?: string
  isDefault: boolean
  rawIsDefault: boolean
  /** True when the file carries `archived: true`. Absence of the key means active. */
  archived: boolean
  body: string
  lastModified: string
  createdAt: string
  updatedAt: string
}

/** What a shelf's collection route answers a read with. */
export interface ScenarioListResponse {
  mountPointId?: string | null
  scenarios: Scenario[]
  warnings?: string[]
}

/** What every write answers with: the freshly listed scenarios. */
export interface ScenarioMutateResponse {
  scenarios: Scenario[]
  warnings: string[]
}

/** A change to one scenario: a field that is left out stays as the file has it. */
export interface ScenarioUpdateInput {
  name?: string
  /** An empty one removes it. */
  description?: string
  isDefault?: boolean
  archived?: boolean
  body?: string
}

export interface ScenarioCreateInput extends ScenarioUpdateInput {
  filename: string
  body: string
}

/** How a write ended: done, or the sentence to show. */
export type ScenarioWriteResult = { ok: true } | { ok: false; error: string }
/** The same, with the path the file now has. */
export type ScenarioPathResult = { ok: true; path: string } | { ok: false; error: string }

/** What the editor hands back to be saved. */
export interface ScenarioEditorInput {
  /** Only when creating. */
  filename?: string
  name: string
  /** Empty when there is none, so that saving takes an old one away. */
  description: string
  isDefault: boolean
  body: string
}

function encodePathSegment(p: string): string {
  // Strip the Scenarios/ prefix if present and the .md extension; the API
  // accepts the bare filename for ergonomic URLs.
  const stripped = p.replace(/^Scenarios\//, '').replace(/\.md$/i, '')
  return encodeURIComponent(stripped)
}

/** One scenario's address under a shelf's collection route. */
export function scenarioItemUrl(basePath: string, scenarioPath: string, showArchived: boolean, query = ''): string {
  return withArchivedParam(`${basePath}/${encodePathSegment(scenarioPath)}${query}`, showArchived)
}

/** "Set as default" names the flag alone: the listed text may be older than the file's. */
export function defaultScenarioInput(): ScenarioUpdateInput {
  return { isDefault: true }
}

/**
 * Archiving or restoring names `archived` alone, for the same reason. An archived
 * scenario can never be the default, so archiving drops that claim as well.
 */
export function archivedScenarioInput(archived: boolean): ScenarioUpdateInput {
  return archived ? { archived, isDefault: false } : { archived }
}
