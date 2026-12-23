/**
 * Filing a scene the Host set: the homes it may go to, the request each home
 * takes, and what the save answers a surface with. Shared by the React and
 * Angular Save dialogs.
 *
 * Pure and client-safe.
 *
 * @module lib/ui/scenario/save-scene
 */

import { compareTitles } from '@/lib/utils/title-sort'
import type { SavedScenarioTarget } from './saved-target'

export interface ScenarioBuilderCastMember {
  id: string
  name: string
}

/**
 * A save target as the Location select spells it: `general`,
 * `project:<id>`, `group:<id>` or `character:<id>`.
 */
export type SaveScenarioTargetKey = 'general' | `project:${string}` | `group:${string}` | `character:${string}`

/** Which scenarios shelf a manager is showing — General, one project's, or one group's. */
export type ScenarioShelf =
  | { kind: 'general' }
  | { kind: 'project'; projectId: string; projectName?: string | null }
  | { kind: 'group'; groupId: string }

/** The home a shelf is, as the Save dialog preselects it. */
export function shelfSaveTarget(shelf: ScenarioShelf): SaveScenarioTargetKey {
  switch (shelf.kind) {
    case 'general':
      return 'general'
    case 'project':
      return `project:${shelf.projectId}`
    case 'group':
      return `group:${shelf.groupId}`
  }
}

export interface NamedRow {
  id: string
  name: string
}

/** Rows in title order, as a new array. */
export function byName(rows: readonly NamedRow[]): NamedRow[] {
  return [...rows].sort((a, b) => compareTitles(a.name, b.name))
}

/** The homes on offer beside General. */
export interface SaveScenarioHomes {
  projects: readonly NamedRow[]
  groups: readonly NamedRow[]
  characters: readonly NamedRow[]
}

/**
 * The home the select shows: the operator's pick, else the preselected one once
 * the lists that offer it have arrived, else General.
 */
export function shownSaveTarget(
  chosen: string | null,
  preselected: SaveScenarioTargetKey | undefined,
  { projects, groups, characters }: SaveScenarioHomes,
): string {
  if (chosen !== null) return chosen
  const offered = new Set<string>([
    'general',
    ...projects.map((p) => `project:${p.id}`),
    ...groups.map((g) => `group:${g.id}`),
    ...characters.map((c) => `character:${c.id}`),
  ])
  return preselected && offered.has(preselected) ? preselected : 'general'
}

/** The create request a home takes; null for a key that names none. */
export function saveSceneRequest(
  target: string,
  scene: { name: string; description: string; body: string },
): { url: string; payload: Record<string, unknown> } | null {
  const fileBody = {
    filename: scene.name,
    name: scene.name,
    ...(scene.description.trim() && { description: scene.description.trim() }),
    body: scene.body,
  }
  if (target === 'general') return { url: '/api/v1/scenarios', payload: fileBody }
  if (target.startsWith('project:')) {
    return { url: `/api/v1/projects/${target.slice('project:'.length)}/scenarios`, payload: fileBody }
  }
  if (target.startsWith('group:')) {
    return { url: `/api/v1/groups/${target.slice('group:'.length)}/scenarios`, payload: fileBody }
  }
  if (target.startsWith('character:')) {
    return {
      url: `/api/v1/characters/${target.slice('character:'.length)}/scenarios`,
      payload: { title: scene.name, content: scene.body },
    }
  }
  return null
}

/** Where the scene now is, from the home it went to and the create route's answer; null when the answer does not say. */
export function savedSceneTarget(
  target: string,
  data: { path?: string; scenario?: { id?: string } },
  scene: { name: string; body: string },
): SavedScenarioTarget | null {
  if (target === 'general' && data.path) return { kind: 'general', path: data.path }
  if (target.startsWith('project:') && data.path) {
    return { kind: 'project', projectId: target.slice('project:'.length), path: data.path }
  }
  if (target.startsWith('group:') && data.path) {
    return { kind: 'group', groupId: target.slice('group:'.length), path: data.path }
  }
  if (target.startsWith('character:') && data.scenario?.id) {
    return {
      kind: 'character',
      characterId: target.slice('character:'.length),
      scenarioId: data.scenario.id,
      title: scene.name,
      content: scene.body,
    }
  }
  return null
}
