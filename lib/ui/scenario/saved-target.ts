/**
 * What saving a scene answers with, shared by the React and Angular surfaces
 * that open the Scenario Builder.
 *
 * @module lib/ui/scenario/saved-target
 */

/** Where a scene was filed — enough for a surface to select it in its picker. */
export type SavedScenarioTarget =
  | { kind: 'general'; path: string }
  | { kind: 'project'; projectId: string; path: string }
  | { kind: 'group'; groupId: string; path: string }
  | { kind: 'character'; characterId: string; scenarioId: string; title: string; content: string }
