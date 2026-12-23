/**
 * How the scenario dropdown lists its tiers, shared by the React and Angular
 * selects. Every optgroup is in title order (`lib/scenarios/sort.ts`): the
 * server already sends them sorted, and sorting here too keeps an entry a
 * surface appended locally (a fresh save) in its proper place.
 *
 * Pure and client-safe.
 *
 * @module lib/ui/scenario/scenario-options
 */

import { sortScenarios } from '@/lib/scenarios/sort'
import type { CharacterScenario, GroupScenarioOption, ScenarioOption } from './scenario-selection'

/** A store tier's scenarios in title order. */
export function sortStoreScenarios<T extends ScenarioOption>(scenarios: readonly T[]): T[] {
  return sortScenarios(scenarios, (s) => ({ title: s.name, filename: s.filename, path: s.path }))
}

/** A character's scenarios in title order; they carry no filename, so the title stands in. */
export function sortCharacterScenarios(scenarios: readonly CharacterScenario[]): CharacterScenario[] {
  return sortScenarios(scenarios, (s) => ({ title: s.title, filename: s.title, path: s.id }))
}

/** One group's scenarios, as one optgroup. */
export interface GroupedScenarios {
  groupId: string
  groupName: string
  scenarios: GroupScenarioOption[]
}

/** Group scenarios gathered by group, in the order the groups are first met. */
export function groupScenariosByGroup(scenarios: readonly GroupScenarioOption[]): GroupedScenarios[] {
  const groups = new Map<string, GroupedScenarios>()
  for (const scenario of scenarios) {
    let group = groups.get(scenario.groupId)
    if (!group) {
      group = { groupId: scenario.groupId, groupName: scenario.groupName, scenarios: [] }
      groups.set(scenario.groupId, group)
    }
    group.scenarios.push(scenario)
  }
  return [...groups.values()].map((group) => ({ ...group, scenarios: sortStoreScenarios(group.scenarios) }))
}
