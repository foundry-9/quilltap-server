/**
 * One scenario file as a scenarios shelf lists it, and what the shelf sends to
 * change it. Shared by the React and Angular shelves (General's page, a
 * project's card, a group's card): the on-disk shape is the same in every
 * scope, only the store behind the `Scenarios/` folder differs.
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

export interface ScenarioUpdateInput {
  name?: string
  description?: string
  isDefault?: boolean
  /** Omit to leave the file's current archived state untouched. */
  archived?: boolean
  body: string
}

export interface ScenarioCreateInput extends ScenarioUpdateInput {
  filename: string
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
  description?: string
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

/** "Set default" is a PUT with the existing fields and `isDefault: true`. */
export function defaultScenarioInput(current: Scenario): ScenarioUpdateInput {
  return {
    name: current.name,
    ...(current.description !== undefined && { description: current.description }),
    isDefault: true,
    body: current.body,
  }
}

/** Archiving or restoring is a PUT with the existing fields and `archived`. */
export function archivedScenarioInput(current: Scenario, archived: boolean): ScenarioUpdateInput {
  return {
    name: current.name,
    ...(current.description !== undefined && { description: current.description }),
    // An archived scenario can never be the default; drop the claim on the
    // way in rather than leaving a dead `isDefault: true` in the file.
    isDefault: archived ? false : current.isDefault,
    archived,
    body: current.body,
  }
}
